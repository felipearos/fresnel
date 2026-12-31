#!/usr/bin/env bun
/** Durable leases for claims made by the loops (Ralph, Rafa, Remo).
 *
 * The file lives in Git's common directory, rather than in a worktree.  It is
 * therefore shared by linked worktrees and remains available when the
 * checkout that made a claim is removed. The repositories of one project share
 * the home repository's (`projectStatePath`, #917).
 *
 * Subcommands:
 *   status [--json]          print the store and change nothing
 *   heartbeat [--watch]      renew this run's lease, once or until the supervisor goes,
 *                            and with it any lease store the loop's role owns
 *   claim <n> [--label <l>]  claim one issue by number, atomically
 *
 * `claim` exits 0 when it claimed, 3 when the issue was already held, and 1 on
 * a fault. Three codes rather than two because losing a race is not a fault:
 * the caller that asked for a specific issue needs to tell "somebody else has
 * it" from "the claim could not be attempted", and act differently on each.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";

import { wasRunningAt } from "../loop/process-start";
import { membershipOf, sharedStateDir } from "../projects/project-file";
import { renewRoleLeaseStore } from "../roles/role-leases";

export const LEASE_VERSION = 1 as const;
export const DEFAULT_LEASE_SECONDS = 120;
export const DEFAULT_HEARTBEAT_SECONDS = 30;
export const RECONNECT_GRACE_SECONDS = 90;

export interface LeaseAttempt {
  issue: number;
  run: string;
  owner: string;
  loop: string;
  worktree: string;
  branch: string | null;
  claim: string;
  logs: string;
  usageLedger: string;
  claimedAt: string;
  releasedAt: string;
}

export interface LeaseReconnect {
  run: string;
  owner: string;
  pid: number | null;
  host: string;
  worktree: string;
  branch: string | null;
  reconnectedAt: string;
}

export interface ClaimLease {
  version: 1;
  issue: number;
  run: string;
  owner: string;
  loop: string;
  pid: number | null;
  host: string;
  worktree: string;
  branch: string | null;
  claim: string;
  logs: string;
  usageLedger: string;
  claimedAt: string;
  heartbeatAt: string;
  expiresAt: string;
  leaseMs?: number;
  attempt: number;
  history: LeaseAttempt[];
  reconnects?: LeaseReconnect[];
  /** The issue the claiming unit is named by (a routing batch's first ticket).
   *  Absent on a lease claimed alone, and on every lease written before units. */
  unit?: number;
  /** The key of the repository it was claimed in, for a project with several
   *  (#917). Absent, it is the home repository's: so is every lease of a
   *  project of one, and every lease from before that project had a second. */
  repo?: string;
}

export interface LeaseStore {
  version: 1;
  leases: Record<string, ClaimLease>;
}

export type LeaseStatus = "active" | "reconnecting" | "slow" | "dead" | "expired";

export interface LeaseClock {
  nowMs: number;
  leaseMs?: number;
  reconnectGraceMs?: number;
  pidAlive?: (pid: number) => boolean;
}

const iso = (ms: number): string => new Date(ms).toISOString();

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

/**
 * Is the supervisor that holds this lease still running on this machine?
 *
 * The lease's pid means something only on the host that wrote it, so a lease
 * from another host is never judged live here. A pid that exists can still be
 * a stranger that reused the number after the supervisor died; the supervisor
 * was running when it last heartbeat, so a process that started after
 * `heartbeatAt` is not it (`loop/process-start.ts`).
 */
function holderRunsHere(lease: ClaimLease): boolean {
  if (lease.pid === null) return false;
  if (lease.host !== hostname() && lease.host !== process.env.HOSTNAME) return false;
  return pidAlive(lease.pid) && wasRunningAt(lease.pid, lease.heartbeatAt);
}

/**
 * `expiresAt` alone is not enough to call a lease expired. The heartbeat that
 * pushes it forward is one background process per supervisor, and it can go
 * quiet while its supervisor works on: it skips a pulse whenever the store's
 * lock is busy, its output goes to /dev/null, and nothing restarts it if it
 * dies. Two minutes of quiet used to lose the claim for good — `renewLease`
 * refuses an expired lease — and on loggd #1482 (2026-09-27) two loops reaped
 * each other's live claim mid-iteration that way. So a lease past its expiry whose
 * supervisor is still running on this host is `slow`, not `expired`: nobody may
 * take it, and its own heartbeat may still renew it. Once that supervisor is
 * gone the lease is expired, as before.
 */
export function leaseStatus(lease: ClaimLease, clock: LeaseClock): LeaseStatus {
  const now = clock.nowMs;
  if (Date.parse(lease.expiresAt) <= now) {
    const live = lease.pid !== null && (clock.pidAlive ? clock.pidAlive(lease.pid) : holderRunsHere(lease));
    return live ? "slow" : "expired";
  }
  if (lease.pid === null) return "reconnecting";
  const alive = (clock.pidAlive ?? pidAlive)(lease.pid);
  const grace = clock.reconnectGraceMs ?? RECONNECT_GRACE_SECONDS * 1000;
  if (alive) return now - Date.parse(lease.heartbeatAt) > grace ? "slow" : "active";
  return now - Date.parse(lease.heartbeatAt) <= grace ? "reconnecting" : "dead";
}

export function leaseBlocksClaim(lease: ClaimLease, clock: LeaseClock): boolean {
  return leaseStatus(lease, clock) !== "expired";
}

export function leasePathFromGit(gitDir = process.cwd()): string {
  return projectStatePath("ralph-claim-leases.json", gitDir);
}

function commonDirOf(gitDir: string): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: gitDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * `name` in git's common directory, which every worktree of the checkout
 * shares, so the loops on one host see one file; outside a git checkout,
 * `.<name>` in `gitDir` itself. For what belongs to one repository: its parks,
 * its pull requests. What a whole project shares is `projectStatePath`.
 */
export function commonStatePath(name: string, gitDir = process.cwd()): string {
  const common = commonDirOf(gitDir);
  return common === null ? join(resolve(gitDir), `.${name}`) : join(common, name);
}

/**
 * `commonStatePath` for what every repository of a project shares (#917): its
 * claims and its sleep. The same file, unless the checkout is a project's
 * second or later repository; then it is the home repository's.
 */
export function projectStatePath(name: string, gitDir = process.cwd()): string {
  const common = commonDirOf(gitDir);
  return common === null ? join(resolve(gitDir), `.${name}`) : join(sharedStateDir(common), name);
}

export function readLeaseStore(path: string): LeaseStore {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, leases: {} };
    throw error;
  }
  let value: Partial<LeaseStore>;
  try { value = JSON.parse(raw) as Partial<LeaseStore>; }
  catch { throw new Error(`invalid lease store: ${path}`); }
  if (value.version !== 1 || !value.leases || typeof value.leases !== "object") {
    throw new Error(`unsupported lease store: ${path}`);
  }
  return { version: 1, leases: value.leases };
}

export function writeLeaseStore(path: string, store: LeaseStore): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(temp, path);
}

/**
 * Best-effort lock on the lease store. Claim writers hold the same file through
 * `frontier/next-tasks.ts` (`withClaimLock`), so this writes the same token,
 * `<pid>:<uuid>`, and removes the lock on release only while it still holds
 * that token. `undefined` means the lock was held: the caller retries rather
 * than writing anyway.
 *
 * By default a lock held by somebody else is never broken. With
 * `breakAbandoned`, which only the heartbeat's pulse passes, a lock whose token
 * names a dead pid, or that is empty or unparseable and older than `staleMs`,
 * is removed and the open tried once more (#283): a claim walk or pulse that
 * was SIGKILLed left the file for ever, every pulse after it skipped, and every
 * loop's claim lease lapsed. A lock whose pid is alive is never broken,
 * whatever its age — a clock cannot tell a dead holder from a slow one.
 *
 * Exported for `ci-doctor/case-issue.ts`, which releases the doctor's claim
 * when it hands a case to the coders: the hand-off removes the `-wip` label,
 * and a lease left behind would then make the ticket visible to every coder
 * and claimable by none.
 */
export function withLeaseStoreLock<T>(
  path: string,
  critical: () => T,
  options: { breakAbandoned?: boolean; staleMs?: number; onBreak?: (reason: string) => void } = {},
): T | undefined {
  const lock = join(dirname(path), "next-tasks-claim.lock");
  const token = `${process.pid}:${randomUUID()}`;
  let fd: number | undefined = openLeaseLock(lock, token);
  if (fd === undefined && options.breakAbandoned) {
    const reason = abandonedLeaseLock(lock, options.staleMs ?? LEASE_LOCK_STALE_MS);
    // One more try, never a loop: losing it to a fresh locker is contention,
    // and the caller already knows what to do with `undefined`.
    if (reason !== null) {
      options.onBreak?.(reason);
      fd = openLeaseLock(lock, token);
    }
  }
  if (fd === undefined) return undefined;
  try { return critical(); } finally { closeSync(fd); releaseLeaseLockIfHeldBy(lock, token); }
}

/** As long as `withClaimLock` waits before breaking a lock it cannot read. */
const LEASE_LOCK_STALE_MS = 120_000;

/** Create the lock and write its token at once; `undefined` if it exists or cannot be made. */
function openLeaseLock(lock: string, token: string): number | undefined {
  let fd: number;
  try { fd = openSync(lock, "wx"); } catch { return undefined; }
  // A lock without its token could not be released by its own holder, whose
  // release compares the token: it would shut every other caller out until
  // the age bound. So a write that fails (a full disk) gives the lock back.
  try {
    if (writeSync(fd, token) === Buffer.byteLength(token)) return fd;
  } catch {}
  closeSync(fd);
  try { unlinkSync(lock); } catch {}
  return undefined;
}

/**
 * `process.kill(pid, 0)`, with EPERM counted as alive: owned by another user is
 * still alive. Unlike `pidAlive` above, which judges a lease's supervisor and
 * may call such a pid gone, a lock is broken only on proof its holder is gone,
 * as `pidIsAlive` in `frontier/next-tasks.ts` judges the same file.
 */
function lockHolderAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Remove the lock if it is abandoned and still holds what was judged, and say
 * why; null when it is held, gone already, or could not be removed. Same
 * judgement as `lockIsAbandoned` in `frontier/next-tasks.ts`.
 */
function abandonedLeaseLock(lock: string, staleMs: number): string | null {
  let holder: string;
  let mtimeMs: number;
  let ino: number;
  try {
    holder = readFileSync(lock, "utf8");
    ({ mtimeMs, ino } = statSync(lock));
  } catch {
    return null;
  }
  const pid = Number(holder.split(":")[0]);
  if (Number.isInteger(pid) && pid > 0) {
    if (lockHolderAlive(pid)) return null;
    return releaseLeaseLockIfHeldBy(lock, holder) ? `its holder pid ${pid} is not running` : null;
  }
  const ageMs = Date.now() - mtimeMs;
  if (ageMs <= staleMs) return null;
  // A fresh locker's file is empty for the instant between its open and its
  // write, so content cannot tell this lock from one re-taken since the read
  // above: only the same file, still old, is the one that goes.
  try {
    const current = statSync(lock);
    if (current.ino !== ino || Date.now() - current.mtimeMs <= staleMs) return null;
  } catch {
    return null;
  }
  const what = holder.trim() === "" ? "empty" : "unreadable";
  return releaseLeaseLockIfHeldBy(lock, holder, ino)
    ? `it is ${what} and older than ${Math.round(staleMs / 1000)}s (${Math.round(ageMs / 1000)}s)`
    : null;
}

/**
 * Unlink the lock only while it still holds `token` (and, given `ino`, is still
 * that file); whether it is now gone.
 */
function releaseLeaseLockIfHeldBy(lock: string, token: string, ino?: number): boolean {
  try {
    if (readFileSync(lock, "utf8") === token && (ino === undefined || statSync(lock).ino === ino)) unlinkSync(lock);
  } catch {}
  try { statSync(lock); return false; } catch { return true; }
}

/**
 * `withLeaseStoreLock`, waiting a bounded while for the lock to come free.
 *
 * For `release`, whose caller runs it once and moves on: the lock is the one
 * every loop's `--take-one` holds for its whole walk (ten live reads and ten
 * label writes for a routing batch), so a single try routinely meets it held,
 * and a release lost that way left a whole unit's leases renewed by the
 * heartbeat behind tickets whose `-wip` had already come off (#282). Bounded,
 * so a lock left by a crashed process costs a wait, never a hang.
 * About ten seconds: `ralph.sh` runs a plain `release` under `timeout 15`, and
 * the wait has to end inside it.
 */
export function withLeaseStoreLockWaiting<T>(
  path: string,
  critical: () => T,
  options: { attempts?: number; waitMs?: number } = {},
): T | undefined {
  const attempts = options.attempts ?? 50;
  const waitMs = options.waitMs ?? 200;
  for (let attempt = 1; ; attempt++) {
    const outcome = withLeaseStoreLock(path, critical);
    if (outcome !== undefined || attempt >= attempts) return outcome;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  }
}

export interface LeaseClaimInput {
  issue: number;
  run: string;
  loop: string;
  pid: number | null;
  host?: string;
  worktree: string;
  branch: string | null;
  claim?: string;
  logs?: string;
  usageLedger?: string;
  nowMs: number;
  leaseMs?: number;
  /** The issue the unit this claim belongs to is named by; see `ClaimLease.unit`. */
  unit?: number;
  /** See `ClaimLease.repo`; `leaseRepo(worktree)` answers it. */
  repo?: string;
}

/** The `repo` of a claim made in `worktree`: its repository's key, or undefined in a project of one. */
export function leaseRepo(worktree: string): string | undefined {
  const membership = membershipOf(worktree);
  return membership.kind === "member" ? membership.repo.key : undefined;
}

export type ClaimLeaseResult =
  | { outcome: "claimed" | "replaced"; lease: ClaimLease; previous?: ClaimLease }
  | { outcome: "held"; lease: ClaimLease; status: LeaseStatus };

export function claimLease(store: LeaseStore, input: LeaseClaimInput): ClaimLeaseResult {
  const key = String(input.issue);
  const existing = store.leases[key];
  // The run already holding the lease may claim it again: after merging a
  // partial PR its ticket stays open, and the heartbeat keeps that lease live
  // for as long as the supervisor runs — refusing the holder fenced the ticket
  // from every loop, the holder included. A re-claim is the same attempt.
  const own = existing !== undefined && existing.run === input.run && existing.loop === input.loop;
  if (existing && !own && leaseBlocksClaim(existing, { nowMs: input.nowMs })) {
    return { outcome: "held", lease: existing, status: leaseStatus(existing, { nowMs: input.nowMs }) };
  }
  const previous = own ? undefined : existing;
  const attempt = own ? existing.attempt : (previous?.attempt ?? 0) + 1;
  const claimedAt = iso(input.nowMs);
  const lease: ClaimLease = {
    version: LEASE_VERSION,
    issue: input.issue,
    run: input.run,
    owner: `${input.loop}@${input.host ?? hostname()}`,
    loop: input.loop,
    pid: input.pid,
    host: input.host ?? hostname(),
    worktree: resolve(input.worktree),
    branch: input.branch,
    claim: input.claim ?? `${input.loop}-wip`,
    logs: input.logs ?? ".ralph/logs",
    usageLedger: input.usageLedger ?? ".ralph/logs/usage-ledger.tsv",
    claimedAt,
    heartbeatAt: claimedAt,
    expiresAt: iso(input.nowMs + (input.leaseMs ?? DEFAULT_LEASE_SECONDS * 1000)),
    leaseMs: input.leaseMs ?? DEFAULT_LEASE_SECONDS * 1000,
    attempt,
    history: [
      ...(existing?.history ?? []),
      ...(previous ? [{
        issue: previous.issue, run: previous.run, owner: previous.owner, loop: previous.loop,
        worktree: previous.worktree, branch: previous.branch, claimedAt: previous.claimedAt,
        claim: previous.claim, logs: previous.logs, usageLedger: previous.usageLedger,
        releasedAt: claimedAt,
      }] : []),
    ],
    reconnects: existing?.reconnects ?? [],
    ...(input.unit !== undefined ? { unit: input.unit } : {}),
    ...(input.repo !== undefined ? { repo: input.repo } : {}),
  };
  store.leases[key] = lease;
  // A run works one unit at a time, so claiming the next one ends every other
  // lease it holds. Those tickets already shipped or were parked — their
  // `-done` / `-blocked` label says which — and a lease left in place was
  // renewed by the heartbeat for the rest of the run, so the dashboard showed
  // every ticket the run had ever touched as an active claim. A unit's own
  // tickets are the exception: a triager claims a routing batch one ticket at
  // a time, and ending the batch's earlier leases left their `-wip` labels
  // with no lease behind them, which the frontier reads as claimed forever.
  for (const [other, held] of Object.entries(store.leases)) {
    if (other === key || held.run !== input.run || held.loop !== input.loop) continue;
    if (input.unit !== undefined && held.unit === input.unit) continue;
    delete store.leases[other];
  }
  return { outcome: previous ? "replaced" : "claimed", lease, ...(previous ? { previous } : {}) };
}

/**
 * Drop a lease this run holds, so the next claimant does not wait out its TTL.
 *
 * Pure, and deliberately narrow: only a lease whose run AND loop match is
 * removed. A lease is a claim, and releasing somebody else's is the one thing
 * the whole store exists to prevent. A lease that is not there is not an
 * error — a release after an expiry is the normal case, not a fault.
 */
export function releaseLease(
  store: LeaseStore,
  issue: number,
  identity: { run: string; loop: string },
): { store: LeaseStore; released: boolean } {
  const key = String(issue);
  const held = store.leases[key];
  if (held === undefined || held.run !== identity.run || held.loop !== identity.loop) {
    return { store, released: false };
  }
  const leases = { ...store.leases };
  delete leases[key];
  return { store: { version: 1, leases }, released: true };
}

/**
 * Every lease of this run and loop that belongs to `unit`: the ticket the unit
 * is named by and every ticket claimed with it. Pure.
 */
export function unitLeasesOf(store: LeaseStore, unit: number, identity: { run: string; loop: string }): ClaimLease[] {
  return Object.values(store.leases).filter((lease) =>
    lease.run === identity.run && lease.loop === identity.loop && (lease.issue === unit || lease.unit === unit));
}

/**
 * Drop every lease of this run's `unit` (see `unitLeasesOf`), under the same
 * run-and-loop rule as `releaseLease`: another run's claim is never touched.
 * Pure; `released` lists the issues dropped, in ascending order.
 */
export function releaseUnit(
  store: LeaseStore,
  unit: number,
  identity: { run: string; loop: string },
): { store: LeaseStore; released: number[] } {
  const released = unitLeasesOf(store, unit, identity).map((lease) => lease.issue).sort((a, b) => a - b);
  if (released.length === 0) return { store, released };
  const leases = { ...store.leases };
  for (const issue of released) delete leases[String(issue)];
  return { store: { version: 1, leases }, released };
}

/**
 * The leases a run is working: its current lease and, when that lease belongs
 * to a unit, every lease of the same unit — a triager holds its whole routing
 * batch at once, and renewing only the latest ticket let the rest lapse while
 * their `-wip` labels stayed on. Pure.
 */
export function workingLeasesOf(store: LeaseStore, identity: { run: string; loop: string }): ClaimLease[] {
  const current = currentLeaseOf(store, identity);
  if (current === null) return [];
  if (current.unit === undefined) return [current];
  const unit = unitLeasesOf(store, current.unit, identity);
  return unit.includes(current) ? unit : [current, ...unit];
}

/**
 * The ticket a run is working on: its most recently claimed lease, or null.
 * Any other lease the run still holds is a ticket it has moved past, unless
 * it shares this one's unit (`workingLeasesOf`).
 */
export function currentLeaseOf(store: LeaseStore, identity: { run: string; loop: string }): ClaimLease | null {
  let current: ClaimLease | null = null;
  for (const lease of Object.values(store.leases)) {
    if (lease.run !== identity.run || lease.loop !== identity.loop) continue;
    if (current === null || Date.parse(lease.claimedAt) > Date.parse(current.claimedAt)) current = lease;
  }
  return current;
}

export function renewLease(
  store: LeaseStore,
  issue: number,
  identity: { run: string; loop: string; pid?: number | null },
  nowMs: number,
  details: { worktree?: string; branch?: string | null } = {},
): ClaimLease | null {
  const lease = store.leases[String(issue)];
  if (lease?.run !== identity.run || lease.loop !== identity.loop) return null;
  if (identity.pid !== undefined && lease.pid !== identity.pid) return null;
  if (leaseStatus(lease, { nowMs }) === "expired") return null;
  const duration = lease.leaseMs && lease.leaseMs > 0 ? lease.leaseMs : DEFAULT_LEASE_SECONDS * 1000;
  lease.heartbeatAt = iso(nowMs);
  lease.expiresAt = iso(nowMs + duration);
  if (details.worktree) lease.worktree = resolve(details.worktree);
  if (details.branch !== undefined) lease.branch = details.branch;
  return lease;
}

/**
 * Reconnect a restarted supervisor in the same checkout without starting an attempt.
 *
 * `resume` is Resume work after a Stop now (`RALPH_RESUME_WORK=1`): the kill
 * kept the claim, and its lease may have lapsed while the operator looked at
 * what the iteration left. A lapsed lease still in the store has not been
 * taken — a claim by another run replaces it, and `abandon` deletes it — so
 * the same loop resuming in the same worktree may pick it back up. An
 * ordinary restart past the expiry may not, and neither may a resume for any
 * ticket but the one it resumes: the caller passes `resume` for that one.
 *
 * A supervisor that reloaded (`loop/reload.sh`) is the same process under a new
 * run id: its pid is alive, so none of the statuses above ever comes up, and
 * without `sameProcess` its own claim would read as another run's, held by
 * nobody who renews it.
 */
export function reconnectLease(
  store: LeaseStore,
  issue: number,
  identity: { run: string; loop: string; pid: number | null; host: string; worktree: string; branch: string | null },
  nowMs: number,
  clock: Omit<LeaseClock, "nowMs"> & { resume?: boolean } = {},
): ClaimLease | null {
  const lease = store.leases[String(issue)];
  if (lease?.loop !== identity.loop || resolve(lease.worktree) !== resolve(identity.worktree)) return null;
  const status = leaseStatus(lease, { ...clock, nowMs });
  const sameProcess =
    identity.pid !== null && lease.pid === identity.pid && lease.host === identity.host && lease.run !== identity.run;
  const reconnectable =
    status === "reconnecting" || status === "dead" ||
    (status === "expired" ? clock.resume === true : sameProcess);
  if (!reconnectable) return null;
  lease.reconnects = [...(lease.reconnects ?? []), {
    run: lease.run, owner: lease.owner, pid: lease.pid, host: lease.host,
    worktree: lease.worktree, branch: lease.branch, reconnectedAt: iso(nowMs),
  }];
  const duration = lease.leaseMs && lease.leaseMs > 0 ? lease.leaseMs : DEFAULT_LEASE_SECONDS * 1000;
  lease.run = identity.run;
  lease.owner = `${identity.loop}@${identity.host}`;
  lease.pid = identity.pid;
  lease.host = identity.host;
  lease.heartbeatAt = iso(nowMs);
  lease.expiresAt = iso(nowMs + duration);
  return lease;
}

/* --------------------------------------------------------------------------
 * Operator recovery.
 * ----------------------------------------------------------------------- */

export type ReclaimVerdict =
  | { ok: true; lease: ClaimLease }
  | { ok: false; outcome: "already" | "held"; why: string };

/**
 * May operator recovery take this claim?
 *
 * The single rule, and the reason it is a rule rather than a heuristic: only
 * an EXPIRED lease may be reclaimed. `leaseBlocksClaim` already treats every
 * other state — active, slow, reconnecting, even dead — as blocking a claim,
 * because a supervisor whose heartbeat is late is overwhelmingly more likely
 * to be inside a long turn than to be gone. Recovery that could override that
 * would let one command hand a ticket to two loops at once, and a lease nobody
 * may take is worth much more than a recovery that is quick.
 *
 * `dead` is the tempting exception and it is refused too: the pid check that
 * produces it runs on THIS machine, and a lease written by a loop on another
 * host has a pid that means nothing here. Waiting for expiry costs at most the
 * lease duration and is right on every host.
 *
 * `release` is the exception that proves the rule. A run giving up its OWN
 * claim is not recovery — it is the owner leaving, which is always allowed and
 * is the whole difference between releasing and abandoning. And it is only
 * ever that: a run releasing somebody else's claim is refused even once the
 * claim has expired, because taking a lapsed claim that is not yours is
 * recovery, and recovery is `abandon`.
 */
export function reclaimVerdict(
  lease: ClaimLease | undefined,
  nowMs: number,
  what: "abandon" | "release",
  owner: { run: string } | null = null,
): ReclaimVerdict {
  if (lease === undefined) {
    return { ok: false, outcome: "already", why: "no claim lease is held for that issue" };
  }
  const status = leaseStatus(lease, { nowMs });
  if (what === "release" && owner !== null) {
    if (lease.run === owner.run) return { ok: true, lease };
    return {
      ok: false,
      outcome: "held",
      why:
        status === "expired"
          ? `issue #${lease.issue} is claimed by run ${lease.run}, not ${owner.run}; it expired at ${lease.expiresAt}, so abandon takes it back`
          : `issue #${lease.issue} is claimed by run ${lease.run}, not ${owner.run}, until ${lease.expiresAt}`,
    };
  }
  if (status === "expired") return { ok: true, lease };
  return {
    ok: false,
    outcome: "held",
    why: `issue #${lease.issue} is held by ${lease.owner} (run ${lease.run}, ${status}) until ${lease.expiresAt}`,
  };
}

export type ReclaimOutcome =
  | { outcome: "reclaimed"; lease: ClaimLease }
  | { outcome: "already" | "held" | "busy"; why: string };

/**
 * Take one claim out of the store, under the verdict above and under the lock.
 *
 * Here rather than in the caller because it is this file's data: the store's
 * shape, its lock and the policy deciding who may take a lease are one thing,
 * and a recovery command that reached in to `delete store.leases[...]` itself
 * would be a second place that has to be right about all three.
 *
 * `busy` is not a refusal. The lock is held by the claim writer or by a
 * heartbeat, both of which finish in milliseconds, so the caller retries
 * rather than forcing a write past whoever is mid-update.
 */
export function reclaimClaim(
  path: string,
  issue: number,
  what: "abandon" | "release",
  nowMs: number,
  owner: { run: string } | null = null,
): ReclaimOutcome {
  const done = withLeaseStoreLock(path, (): ReclaimOutcome => {
    const store = readLeaseStore(path);
    const verdict = reclaimVerdict(store.leases[String(issue)], nowMs, what, owner);
    if (!verdict.ok) return { outcome: verdict.outcome, why: verdict.why };
    delete store.leases[String(issue)];
    writeLeaseStore(path, store);
    return { outcome: "reclaimed", lease: verdict.lease };
  });
  return done ?? { outcome: "busy", why: "the lease store was busy; will retry" };
}

export function currentGitDetails(cwd = process.cwd()): { worktree: string; branch: string | null } {
  const run = (args: string[]): string | null => {
    try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; }
    catch { return null; }
  };
  return { worktree: run(["rev-parse", "--show-toplevel"]) ?? resolve(cwd), branch: run(["symbolic-ref", "--quiet", "--short", "HEAD"]) };
}

/**
 * `status [--json]`: print the lease store, and nothing else.
 *
 * The read-only projection the operator dashboard consumes across its process
 * boundary. It takes no lock and needs no run identity, because it changes
 * nothing; `RALPH_STATE_ROOT` picks the checkout whose git common directory
 * holds the store, as it does for `loop-state status`.
 */
function runStatus(argv: string[]): void {
  const path = leasePathFromGit(process.env.RALPH_STATE_ROOT ?? process.cwd());
  const leases = Object.values(readLeaseStore(path).leases).sort((a, b) => a.issue - b.issue);
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ version: LEASE_VERSION, path, leases }, null, 2));
    return;
  }
  for (const lease of leases) {
    console.log(`#${lease.issue}\t${lease.loop}\t${lease.run}\texpires ${lease.expiresAt}`);
  }
}

/** How large the heartbeat's log may grow before it is rotated to `<log>.1`. */
export const HEARTBEAT_LOG_MAX_BYTES = 256 * 1024;

/**
 * The watcher's own record of what it did not do: a pulse skipped because the
 * lock was busy, a pulse that threw, the reason it stopped. It used to write
 * nowhere, so when the watcher went quiet mid-iteration on loggd #1482 nothing
 * said why.
 *
 * Bounded by rotation: past `maxBytes` the file becomes `<log>.1`, replacing
 * the previous one, so a watcher that fails every pulse for days holds at most
 * twice the limit on disk. Every line goes through `redact` first. Logging
 * never throws — a heartbeat that died of its own diagnostics would be the
 * failure it exists to explain.
 */
export function heartbeatLogger(
  path: string,
  options: { maxBytes?: number; redact?: (line: string) => string; now?: () => Date } = {},
): (message: string) => void {
  const maxBytes = options.maxBytes ?? HEARTBEAT_LOG_MAX_BYTES;
  const redactLine = options.redact ?? ((line: string) => line);
  const now = options.now ?? (() => new Date());
  return (message: string): void => {
    try {
      const line = `${now().toISOString()} ${redactLine(message.replace(/\s*\n\s*/g, " "))}\n`;
      mkdirSync(dirname(path), { recursive: true });
      let size = 0;
      try { size = statSync(path).size; } catch {}
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) renameSync(path, `${path}.1`);
      appendFileSync(path, line);
    } catch {}
  };
}

/** The runner-failure redactor, or none when it cannot load: the lines are the watcher's own. */
async function loadRedactor(): Promise<(line: string) => string> {
  try {
    const { buildRedactor, loadSignalConfig } = await import("../runners/runner-failure");
    return buildRedactor(process.env, loadSignalConfig());
  } catch {
    return (line) => line;
  }
}

/** How `claim` reports an issue somebody else already holds. Not a fault — see the header. */
export const CLAIM_REFUSED_EXIT = 3;

/**
 * `claim <n> [--label <label>]`: claim one issue by number, for a caller whose
 * intake found the issue somewhere other than the frontier.
 *
 * The work is `claimByNumberWithLock` in `frontier/next-tasks.ts`, which holds
 * the same claim lock and writes the same lease every other claim path does.
 * It is reached through a DYNAMIC import: `next-tasks.ts` imports this module,
 * so a static import here would close a cycle. Importing it runs nothing —
 * its CLI is behind `import.meta.main`.
 *
 * Note that this reaches the CHECKOUT's copy, where `frontier/next.ts`
 * deliberately pins its payload to the harness's `origin/main`. A harness parked
 * on a branch can therefore make the two claim paths disagree — the same
 * staleness that launcher exists to remove, and the same exposure `heartbeat`
 * already has.
 *
 * No run identity is required, unlike `heartbeat`: `leaseClaim` falls back to
 * `<loop>-manual-<pid>` for a claim made by hand.
 */
async function runClaim(argv: string[]): Promise<void> {
  const number = Number(argv[0]);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`claim needs an issue number, not ${argv[0] === undefined ? "nothing" : `"${argv[0]}"`}`);
  }
  const flag = argv.indexOf("--label");
  const label = flag === -1 ? undefined : argv[flag + 1];
  if (flag !== -1 && (label === undefined || label.startsWith("--"))) {
    throw new Error("--label needs a label");
  }
  const { claimByNumberWithLock } = await import("../frontier/next-tasks");
  const outcome = await claimByNumberWithLock(number, { label });
  if (!outcome.claimed) {
    console.error(`claim-lease: #${outcome.number} refused — ${outcome.refusal ?? "unknown"}`);
    process.exitCode = CLAIM_REFUSED_EXIT;
    return;
  }
  console.log(`claim-lease: claimed #${outcome.number} with ${outcome.label}`);
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "status") { runStatus(process.argv.slice(3)); return; }
  if (command === "claim") { await runClaim(process.argv.slice(3)); return; }
  const path = leasePathFromGit();
  const run = process.env.RALPH_RUN_ID;
  const loop = process.env.RALPH_LOOP_NAME;
  // Named for the command the caller actually ran: `release` reaches this too,
  // and a refusal naming `heartbeat` sends them looking at the wrong thing.
  if (!run || !loop) throw new Error(`${command ?? "this command"} needs RALPH_RUN_ID and RALPH_LOOP_NAME`);
  if (command === "release") {
    const issue = Number(process.argv[3]);
    if (!Number.isInteger(issue) || issue <= 0) throw new Error("release needs an issue number");
    if (process.argv.includes("--unit")) {
      const released = withLeaseStoreLockWaiting(path, () => {
        const result = releaseUnit(readLeaseStore(path), issue, { run, loop });
        if (result.released.length > 0) writeLeaseStore(path, result.store);
        return result.released;
      });
      if (released === undefined) throw new Error("claim-lease: the lease store was locked; try again");
      if (released.length === 0) console.log(`claim-lease: no lease to release for #${issue}`);
      for (const each of released) console.log(`claim-lease: released #${each}`);
      return;
    }
    const outcome = withLeaseStoreLockWaiting(path, () => {
      const result = releaseLease(readLeaseStore(path), issue, { run, loop });
      if (result.released) writeLeaseStore(path, result.store);
      return result.released;
    });
    if (outcome === undefined) throw new Error("claim-lease: the lease store was locked; try again");
    console.log(`claim-lease: ${outcome ? "released" : "no lease to release for"} #${issue}`);
    return;
  }
  if (command === "heartbeat") {
    // Resume work after a Stop now: this run may pick the interrupted ticket's
    // lapsed claim back up — that one ticket, never the store's other old
    // leases for this worktree, which are never deleted and would all revive.
    const resumeIssue = process.env.RALPH_RESUME_WORK === "1" ? Number(process.env.RALPH_RESUME_ISSUE) : NaN;
    const watch = process.argv.includes("--watch");
    // Only the watcher logs: the one-shot renewals at each state boundary are
    // many, and the supervisor already records those boundaries itself.
    const logPath = process.env.RALPH_LEASE_HEARTBEAT_LOG?.trim();
    const log = watch && logPath
      ? heartbeatLogger(logPath, { redact: await loadRedactor() })
      : (message: string): void => { console.error(`claim-lease: ${message}`); };
    if (watch) log(`watching for run ${run} (loop ${loop}, supervisor pid ${process.env.RALPH_SUPERVISOR_PID ?? "unset"}, lease store ${path})`);
    const pulse = (): void => {
      const supervisorPid = Number(process.env.RALPH_SUPERVISOR_PID);
      if (!Number.isInteger(supervisorPid) || supervisorPid <= 0 || !pidAlive(supervisorPid)) {
        if (watch) log(`stopping: supervisor pid ${process.env.RALPH_SUPERVISOR_PID ?? "unset"} is not running`);
        process.exit(0);
      }
      // One failed pulse must not end the watcher: an exception thrown out of
      // a timer kills the process, and with its output discarded and nothing
      // to restart it, every later pulse of the run was lost with it.
      try {
        const done = withLeaseStoreLock(path, (): true => {
          const current = readLeaseStore(path);
          const details = currentGitDetails();
          const identity = {
            run, loop, pid: supervisorPid,
            host: process.env.HOSTNAME ?? hostname(), ...details,
          };
          let renewed = 0;
          const working = new Set(workingLeasesOf(current, { run, loop }).map((lease) => lease.issue));
          for (const lease of Object.values(current.leases)) {
            if ((working.has(lease.issue) && renewLease(current, lease.issue, { run, loop, pid: supervisorPid }, Date.now(), details)) ||
                reconnectLease(current, lease.issue, identity, Date.now(), { resume: lease.issue === resumeIssue })) renewed++;
          }
          if (renewed > 0) writeLeaseStore(path, current);
          return true;
        }, {
          // The one caller that breaks an abandoned lock: a holder SIGKILLed
          // mid-walk otherwise skips every pulse after it, and every loop's
          // claim lease lapses (#283).
          breakAbandoned: true,
          onBreak: (reason) => log(`broke the lease store lock ${join(dirname(path), "next-tasks-claim.lock")}: ${reason}`),
        });
        if (done === undefined && watch) log(`pulse skipped: the lease store lock is busy (${join(dirname(path), "next-tasks-claim.lock")})`);
      } catch (error) {
        log(`heartbeat pulse failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        if (!watch) process.exitCode = 1;
      }
    };
    // The role's own lease store, if it declares one (`roles/role-leases.ts`). The
    // ci-doctor's case lease expires in 120s and this beat is the only thing
    // that says its holder is still there, so it rides on the same pulse and
    // has exactly the claim lease's lifetime: this run's. Two things end it,
    // and neither is a clock — the watcher exits with the supervisor, and a
    // lease the role has released is no longer this run's to renew. A role
    // that registers no store answers null here and reads nothing, which is
    // every coder's beat.
    const role = process.env.RALPH_LOOP_ROLE?.trim() || null;
    let renewingRole = false;
    const roleBeat = async (): Promise<void> => {
      // The store's lock is held for milliseconds, so an overlap means the
      // last beat is still waiting on somebody else. Skipping is right —
      // whoever holds it is about to let this one through.
      if (role === null || renewingRole) return;
      renewingRole = true;
      try {
        const done = await renewRoleLeaseStore(role, { run, loop, pid: Number(process.env.RALPH_SUPERVISOR_PID) });
        if (done && watch && (done.renewed.length > 0 || done.pruned.length > 0)) {
          log(`${role}: renewed ${done.renewed.length} and pruned ${done.pruned.length} lease(s) in ${done.what} (${done.path})`);
        }
      } catch (error) {
        // Same rule as the claim pulse above: one failure must not end the
        // watcher, and the one-shot caller learns of it through its exit code.
        log(`role lease renewal failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        if (!watch) process.exitCode = 1;
      } finally {
        renewingRole = false;
      }
    };
    pulse();
    if (watch) {
      const seconds = Number(process.env.RALPH_LEASE_HEARTBEAT_SECONDS ?? DEFAULT_HEARTBEAT_SECONDS);
      // `.catch` on the floating promise as well as inside it: `log` writes to
      // a file for a watcher, and a throw from THAT would escape as an
      // unhandled rejection and take down the process this guard exists to
      // keep alive.
      const beat = (): void => { void roleBeat().catch(() => {}); };
      beat();
      setInterval(() => { pulse(); beat(); }, (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_HEARTBEAT_SECONDS) * 1000);
      return;
    }
    await roleBeat();
    return;
  }
  throw new Error("expected claim, heartbeat or status");
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`claim-lease: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
