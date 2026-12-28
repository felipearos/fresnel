#!/usr/bin/env bun
/**
 * A host-wide quiet window, for the one thing a loop cannot do while its
 * siblings keep the CI box busy: run a heavy local command that an acceptance
 * criterion needs and that CI does not produce.
 *
 * Why it exists: loggd #1604 / PR #1809 (2026-09-29). AC5 asked for a
 * before/after bundle measurement from two production builds. The project's
 * host fence forbids local builds while CI is running on the host, and says to
 * "let CI provide that validation" instead — but CI does not produce that
 * number. The loops themselves keep the host busy: testo found it busy at all
 * seven checks between 08:47 and 10:36, parked the PR as a draft, and no loop
 * touches a stamped draft again. Only the supervisors can make the host go
 * quiet, because only they decide when the loops start their next turns.
 *
 * The flow:
 *
 *   1. The session writes `.ralph/logs/host-lease-request.json` (the ticket,
 *      the command, the acceptance criterion that needs it, why CI cannot
 *      produce it, what the fence showed, and optionally `needs`) and ends
 *      `<ralph>AWAIT_HOST <n></ralph>`.
 *   2. `acquire` validates the request against a policy (below), queues it
 *      FIFO, and waits with no model. At the head of the queue it becomes the
 *      holder and DRAINS: every other supervisor of this project is held
 *      before its next model turn (`turn-begin`), and the holder waits until
 *      none is inside one and no required check is pending on any open PR or
 *      on the base branch, twice running. Then it is GRANTED for a fixed time.
 *   3. `ralph.sh` resumes the same session with the answer (`prompt`), and
 *      `release`s the lease when that turn ends, whatever it ended with.
 *
 * NOT A RESOURCE LOOPS MAY REACH FOR. Holding every other loop still costs the
 * whole fleet its throughput, so the policy is deliberately narrow and every
 * limit is enforced here, not left to the prompt:
 *
 *   - a request names the ticket this loop has claimed, and every field is
 *     filled in; anything else is refused;
 *   - one request per iteration (enforced by `ralph.sh`), one queued request
 *     per run, and a short queue — past it, requests are refused, not piled up;
 *   - a ticket gets RALPH_HOST_LEASE_PER_TICKET grants and
 *     RALPH_HOST_LEASE_ASKS_PER_TICKET asks, ever — a refusal is an ask, so
 *     a loop cannot keep knocking one iteration after another;
 *   - a loop gets one grant per RALPH_HOST_LEASE_LOOP_COOLDOWN_SECONDS;
 *   - the host gets a gap of RALPH_HOST_LEASE_SPACING_SECONDS between one
 *     lease ending and the next starting, so leases cannot run back to back;
 *   - FIFO order: the first request queued is the first served. Nobody races
 *     for it by retrying, because a refused request is not a queue place;
 *   - a drain waits RALPH_HOST_LEASE_TURN_DRAIN_SECONDS for the other loops'
 *     turns. Past it the request yields (#650): the held loops go, and it goes
 *     to the back of the queue for one spacing before it drains again.
 *
 * TWO KINDS (#651). A request's `needs` says how much of the host the work
 * takes. `quiet-host`, the default, is everything above. `device` is for work
 * that needs an emulator or a phone and not a quiet host, such as screenshots:
 * it holds no other loop, pauses no agent and does not wait for CI. It only
 * keeps two loops off the same device, in a queue of its own with no spacing or
 * cooldown, and it is not granted while a `quiet-host` lease is, because that
 * lease was promised a quiet host.
 *
 * Every wait is bounded (queue, drain, grant), and a holder whose supervisor
 * died is cleared on the next read, so a crash never wedges the other loops.
 *
 * The store lives in Git's common directory, beside the claim leases: every
 * worktree of the project, hence every loop on it, sees the same file.
 *
 *   host-lease.ts acquire --ticket N [--claimed N] [--request F]   wait; one JSON result on stdout
 *   host-lease.ts prompt --result F                                the resumed session's message
 *   host-lease.ts release                                          end this run's lease/queue place
 *   host-lease.ts turn-begin | turn-end                            around every model turn
 *   host-lease.ts status [--json]
 *
 * `acquire` always exits 0 with a result; 64 is a usage error. `turn-begin`
 * never fails a turn: a store it cannot read lets the turn through. It exits 3
 * with `HELD_CONTROL_LINE` when, held behind a holder, it finds an operator
 * command in the inbox — the supervisor applies it and asks again.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";

import { hasPendingCommand } from "../loop/control-inbox";
import { controlSliceSeconds, outcomeLine } from "../loop/gate-runner";
import { parseCheck, readCommitChecks, requiredFromBase, type Check } from "../ci/check-reading";
import { projectRoot } from "../loop/paths";
import { sharedStateDir } from "../projects/project-file";
import { buildkiteFence, fenceConfigFrom, pauseMinutes, type Fence, type FenceHold } from "./buildkite-fence";

export const HOST_LEASE_VERSION = 1 as const;

/**
 * `turn-begin`'s line and exit code when it stops waiting because an operator
 * command is in the inbox. The line is the gate runner's control hand-back, so
 * the two cannot drift (#326).
 */
export const HELD_CONTROL_LINE = outcomeLine("host-lease", { kind: "control" });
export const HELD_CONTROL_EXIT = 3;

export const REQUEST_RELATIVE_PATH = ".ralph/logs/host-lease-request.json";

/* --------------------------------------------------------------------------
 * The store.
 * ----------------------------------------------------------------------- */

export interface Party {
  run: string;
  loop: string;
  pid: number;
  host: string;
}

export interface Waiter extends Party {
  ticket: number;
  command: string;
  queuedAt: string;
  /** Set on a request whose drain yielded (#650): it is not promoted before this. */
  notBefore?: string;
}

export interface Holder extends Waiter {
  state: "draining" | "granted";
  since: string;
  drainDeadline: string;
  expiresAt: string | null;
  /**
   * The Buildkite agents this lease paused (`claims/buildkite-fence.ts`, #90),
   * kept here because `release` runs in another process. Absent when the
   * project has no fence or the pause did not take.
   */
  fence?: FenceHold;
  /**
   * When Buildkite's own timeout resumes those agents (#285). Past it the
   * fence names agents this lease no longer holds paused: a later pause of
   * them is somebody else's, never this lease's to resume.
   */
  fenceUntil?: string;
}

/** The loop that has the device (#651). It never drains: it is granted or it waits. */
export interface DeviceHolder extends Waiter {
  since: string;
  expiresAt: string;
}

/**
 * The `device` lease's own holder, queue and per-ticket counts, apart from the
 * quiet host's so that neither kind uses up the other's.
 */
export interface DeviceLane {
  holder: DeviceHolder | null;
  queue: Waiter[];
  tickets: HostLeaseStore["tickets"];
}

export interface Turn {
  loop: string;
  pid: number;
  host: string;
  since: string;
}

export interface HostLeaseStore {
  version: 1;
  holder: Holder | null;
  queue: Waiter[];
  /** Supervisors inside a model turn, by run id. */
  turns: Record<string, Turn>;
  /** Grants and asks per ticket, ever. A refused ask counts too. */
  tickets: Record<string, { grants: number; lastGrantAt: string | null; asks?: number }>;
  /** The last grant per loop, for the cooldown. */
  loops: Record<string, { lastGrantAt: string }>;
  lastReleasedAt: string | null;
  /**
   * The Buildkite agents of leases cleared as lapsed, by run id (#285). The
   * holder entry is the only record of what a lease paused, so a prune that
   * dropped it with the holder left CI paused until Buildkite's own timeout.
   * Kept here for that run's `release` (or its wait's exit) to resume.
   * Optional: a store written before it reads as having none.
   */
  orphanFences?: Record<string, OrphanFence>;
  /** Optional: a store written before #651 reads as having no device lease. */
  device?: DeviceLane;
}

export interface OrphanFence {
  loop: string;
  pid: number;
  host: string;
  since: string;
  fence: FenceHold;
  /** The holder's `fenceUntil`; absent on a holder recorded without one. */
  until?: string;
}

export const emptyStore = (): HostLeaseStore => ({
  version: 1, holder: null, queue: [], turns: {}, tickets: {}, loops: {}, lastReleasedAt: null,
});

export interface Policy {
  grantSeconds: number;
  drainSeconds: number;
  /** The part of `drainSeconds` a drain may spend on other loops' turns before it yields (#650). */
  turnDrainSeconds: number;
  queueSeconds: number;
  perTicket: number;
  asksPerTicket: number;
  loopCooldownSeconds: number;
  spacingSeconds: number;
  queueMax: number;
  pollSeconds: number;
  /** Consecutive idle reads before a grant. */
  idleReads: number;
}

const KNOBS: Array<[keyof Policy, string, number]> = [
  ["grantSeconds", "RALPH_HOST_LEASE_SECONDS", 3600],
  ["drainSeconds", "RALPH_HOST_LEASE_DRAIN_SECONDS", 5400],
  ["turnDrainSeconds", "RALPH_HOST_LEASE_TURN_DRAIN_SECONDS", 1200],
  ["queueSeconds", "RALPH_HOST_LEASE_QUEUE_SECONDS", 10800],
  ["perTicket", "RALPH_HOST_LEASE_PER_TICKET", 2],
  ["asksPerTicket", "RALPH_HOST_LEASE_ASKS_PER_TICKET", 3],
  ["loopCooldownSeconds", "RALPH_HOST_LEASE_LOOP_COOLDOWN_SECONDS", 21600],
  ["spacingSeconds", "RALPH_HOST_LEASE_SPACING_SECONDS", 1800],
  ["queueMax", "RALPH_HOST_LEASE_QUEUE_MAX", 2],
  ["pollSeconds", "RALPH_HOST_LEASE_POLL_SECONDS", 60],
  ["idleReads", "RALPH_HOST_LEASE_IDLE_READS", 2],
];

export function parsePolicy(env: Record<string, string | undefined>): Policy {
  const policy = {} as Policy;
  for (const [key, name, fallback] of KNOBS) {
    const raw = env[name]?.trim();
    const value = raw ? Number(raw) : fallback;
    if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative whole number; got '${raw}'`);
    policy[key] = value;
  }
  // A zero here would switch a limit off rather than tighten it.
  for (const key of ["perTicket", "asksPerTicket", "queueMax", "pollSeconds", "idleReads", "grantSeconds", "drainSeconds", "turnDrainSeconds", "queueSeconds"] as const) {
    if (policy[key] === 0) throw new Error(`${KNOBS.find(([k]) => k === key)![1]} must be positive`);
  }
  return policy;
}

/* --------------------------------------------------------------------------
 * The request a session writes.
 * ----------------------------------------------------------------------- */

/** What a request may need (#651). The first is what one without the field gets. */
export const LEASE_NEEDS = ["quiet-host", "device"] as const;
export type LeaseNeeds = (typeof LEASE_NEEDS)[number];

export interface LeaseRequest {
  ticket: number;
  /** Absent means `quiet-host`. */
  needs?: LeaseNeeds;
  /** The heavy command(s) the grant is for, and nothing else. */
  command: string;
  /** The acceptance criterion that needs the command's output. */
  criterion: string;
  /** Why no CI job produces that output. */
  whyNotCi: string;
  /** What the project's host fence showed when it refused the command. */
  fenceEvidence: string;
}

const MIN_FIELD = 15;

export function parseRequest(raw: string): LeaseRequest | string {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return "the request is not JSON"; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "the request is not a JSON object";
  const r = value as Record<string, unknown>;
  if (!Number.isInteger(r.ticket) || (r.ticket as number) <= 0) return "the request has no ticket number";
  for (const field of ["command", "criterion", "whyNotCi", "fenceEvidence"] as const) {
    if (typeof r[field] !== "string" || (r[field] as string).trim().length < MIN_FIELD) {
      return `the request's \`${field}\` is missing or too short to say anything`;
    }
  }
  // Refused, never guessed: read as the default, a misspelt `device` would stop
  // CI and every other loop for a few screenshots.
  if (r.needs !== undefined && !(LEASE_NEEDS as readonly unknown[]).includes(r.needs)) {
    return `the request's \`needs\` is ${JSON.stringify(r.needs)}; it must be one of ${LEASE_NEEDS.map((kind) => `\`${kind}\``).join(", ")}`;
  }
  return {
    ticket: r.ticket as number,
    ...(r.needs === undefined ? {} : { needs: r.needs as LeaseNeeds }),
    command: (r.command as string).trim(),
    criterion: (r.criterion as string).trim(),
    whyNotCi: (r.whyNotCi as string).trim(),
    fenceEvidence: (r.fenceEvidence as string).trim(),
  };
}

/* --------------------------------------------------------------------------
 * The policy, pure. `now` is epoch ms; `alive` says whether a party still runs.
 * ----------------------------------------------------------------------- */

const iso = (ms: number): string => new Date(ms).toISOString();
const since = (at: string | null | undefined, now: number): number => (at ? (now - Date.parse(at)) / 1000 : Infinity);

/**
 * Has this holder run out of time? `granted` past `expiresAt`, or `draining`
 * more than five minutes past its drain deadline.
 *
 * Exported because `prune` is not the only thing that needs it: `prune` runs on
 * acquire and release alone, so a READER of the store — `ci-doctor/gate.ts`
 * asking whether the host is busy before a retry — would otherwise take a
 * leaked holder as live for ever, on exactly the quiet host that has no lease
 * traffic to prune it. One predicate, so the reader and the sweeper cannot
 * disagree about what a live lease is.
 */
export function holderLapsed(holder: Holder, now: number): boolean {
  if (holder.state === "granted") return holder.expiresAt !== null && Date.parse(holder.expiresAt) <= now;
  // `draining` by elimination on the type — but `readStore` validates only the
  // version, so a hand-edited store can carry any string here. An unknown
  // state is NOT treated as lapsed: clearing a holder this file does not
  // understand is the one direction that could hand the host to two loops.
  if (holder.state !== "draining") return false;
  return Date.parse(holder.drainDeadline) + 5 * 60_000 <= now;
}

/**
 * Clear what nobody is behind any more: turns and queue places of supervisors
 * that are gone, and a holder that is gone or whose grant ran out. A holder's
 * drain deadline is its own process's to act on; a dead holder is cleared here.
 * Returns what was cleared, for the log.
 */
export function prune(store: HostLeaseStore, now: number, alive: (party: { pid: number; host: string }) => boolean): string[] {
  const cleared: string[] = [];
  for (const [run, turn] of Object.entries(store.turns)) {
    if (!alive(turn)) { delete store.turns[run]; cleared.push(`turn of ${turn.loop} (${run})`); }
  }
  const before = store.queue.length;
  store.queue = store.queue.filter((waiter) => alive(waiter));
  if (store.queue.length !== before) cleared.push(`${before - store.queue.length} queued request(s) of a stopped supervisor`);
  // Nobody is left to release a stopped supervisor's agents, and the store
  // must not grow for ever: Buildkite's pause timeout resumes them.
  for (const [run, orphan] of Object.entries(store.orphanFences ?? {})) {
    // Past Buildkite's timeout its agents resumed on their own: one paused
    // since then is somebody else's, and resuming it would break their hold.
    const expired = orphan.until !== undefined && Date.parse(orphan.until) <= now;
    if (alive(orphan) && !expired) continue;
    delete store.orphanFences![run];
    cleared.push(expired
      ? `the paused Buildkite agent(s) of ${orphan.loop} (${run}), past their pause's own timeout`
      : `${orphan.fence.paused.length} paused Buildkite agent(s) of ${orphan.loop} (${run}), whose supervisor is gone; their pause times out on its own`);
  }
  const holder = store.holder;
  if (holder) {
    const gone = !alive(holder);
    if (gone || holderLapsed(holder, now)) {
      store.holder = null;
      store.lastReleasedAt = iso(now);
      let kept = "";
      // A live supervisor still ends its turn with `release`, or its wait
      // with an exit that resumes: keep what it paused for that. A gone one
      // never will, so its pause is left to time out.
      if (holder.fence && holder.fence.paused.length > 0) {
        if (gone) {
          kept = `; its ${holder.fence.paused.length} paused Buildkite agent(s) time out on their own`;
        } else {
          store.orphanFences = { ...store.orphanFences, [holder.run]: { loop: holder.loop, pid: holder.pid, host: holder.host, since: iso(now), fence: holder.fence, ...(holder.fenceUntil ? { until: holder.fenceUntil } : {}) } };
          kept = `; its ${holder.fence.paused.length} paused Buildkite agent(s) kept for its release to resume`;
        }
      }
      cleared.push(`${holder.state} lease of ${holder.loop} for #${holder.ticket} (${gone ? "supervisor gone" : "past its deadline"})${kept}`);
    }
  }
  if (store.orphanFences && Object.keys(store.orphanFences).length === 0) delete store.orphanFences;
  const device = store.device;
  if (device) {
    const waiting = device.queue.length;
    device.queue = device.queue.filter((waiter) => alive(waiter));
    if (device.queue.length !== waiting) cleared.push(`${waiting - device.queue.length} queued device request(s) of a stopped supervisor`);
    const user = device.holder;
    if (user && (!alive(user) || Date.parse(user.expiresAt) <= now)) {
      device.holder = null;
      cleared.push(`device lease of ${user.loop} for #${user.ticket} (${alive(user) ? "past its deadline" : "supervisor gone"})`);
    }
  }
  return cleared;
}

export type Admission = { ok: true } | { ok: false; why: string };

/** The store's device lane, made on first use. */
function deviceLane(store: HostLeaseStore): DeviceLane {
  return (store.device ??= { holder: null, queue: [], tickets: {} });
}

/** May this request join its kind's queue? Every refusal says which limit it hit. */
export function admit(
  store: HostLeaseStore,
  party: Party,
  request: LeaseRequest,
  claimed: number | null,
  policy: Policy,
  now: number,
): Admission {
  if (claimed === null) return { ok: false, why: "this loop holds no claimed ticket; a host lease is only for the ticket being worked" };
  if (request.ticket !== claimed) return { ok: false, why: `the request names #${request.ticket}, but this loop's claimed ticket is #${claimed}` };
  const parties = [store.holder, ...store.queue, store.device?.holder, ...(store.device?.queue ?? [])];
  if (parties.some((other) => other?.run === party.run)) {
    return { ok: false, why: "this run already holds or is queued for the host lease" };
  }
  const device = request.needs === "device";
  const lane = device ? deviceLane(store) : store;
  const what = device ? "the device" : "the host";
  const key = String(request.ticket);
  const record = lane.tickets[key] ?? { grants: 0, lastGrantAt: null };
  const asks = record.asks ?? 0;
  lane.tickets[key] = { ...record, asks: asks + 1 };
  if (asks >= policy.asksPerTicket) {
    return { ok: false, why: `#${request.ticket} has asked for ${what} ${asks} time(s), the most a ticket may (RALPH_HOST_LEASE_ASKS_PER_TICKET=${policy.asksPerTicket})` };
  }
  const grants = record.grants;
  if (grants >= policy.perTicket) {
    return { ok: false, why: `#${request.ticket} has had ${grants} ${device ? "device" : "host"} lease(s), the most a ticket gets (RALPH_HOST_LEASE_PER_TICKET=${policy.perTicket})` };
  }
  const last = store.loops[party.loop]?.lastGrantAt;
  if (!device && since(last, now) < policy.loopCooldownSeconds) {
    return { ok: false, why: `${party.loop} had a host lease at ${last}; one per ${policy.loopCooldownSeconds}s (RALPH_HOST_LEASE_LOOP_COOLDOWN_SECONDS)` };
  }
  if (lane.queue.length >= policy.queueMax) {
    return { ok: false, why: `${lane.queue.length} request(s) already wait for ${what} (RALPH_HOST_LEASE_QUEUE_MAX=${policy.queueMax})` };
  }
  lane.queue.push({ ...party, ticket: request.ticket, command: request.command, queuedAt: iso(now) });
  return { ok: true };
}

/**
 * Promote the first request in the queue that may drain to a draining holder,
 * if it is `run` and the host is free and past its spacing. One that yielded is
 * passed over until its wait is up, so it blocks nobody behind it (#650).
 * Returns true when `run` now holds the host.
 */
export function promote(store: HostLeaseStore, run: string, policy: Policy, now: number): boolean {
  if (store.holder !== null) return store.holder.run === run;
  const next = store.queue.find((waiter) => waiter.notBefore === undefined || Date.parse(waiter.notBefore) <= now);
  if (next?.run !== run) return false;
  if (since(store.lastReleasedAt, now) < policy.spacingSeconds) return false;
  store.queue = store.queue.filter((waiter) => waiter !== next);
  const { notBefore: _served, ...waiter } = next;
  store.holder = {
    ...waiter, state: "draining", since: iso(now),
    drainDeadline: iso(now + policy.drainSeconds * 1000), expiresAt: null,
  };
  return true;
}

/**
 * Put the draining holder `run` back in the queue, to drain again after
 * `spacingSeconds` (#650). It keeps its `queuedAt` and costs the ticket no ask.
 * `lastReleasedAt` stays as it was: no lease was granted, so there is none to
 * space the next request from. Returns when it may drain again, or null when
 * `run` is not draining.
 */
export function yieldDrain(store: HostLeaseStore, run: string, policy: Policy, now: number): string | null {
  const holder = store.holder;
  if (holder?.run !== run || holder.state !== "draining") return null;
  const { loop, pid, host, ticket, command, queuedAt } = holder;
  const notBefore = iso(now + policy.spacingSeconds * 1000);
  store.holder = null;
  store.queue.push({ run, loop, pid, host, ticket, command, queuedAt, notBefore });
  return notBefore;
}

/**
 * Give `run` the device, if it is first in the device queue, nobody has the
 * device and no `quiet-host` lease is granted (#651). One that is only draining
 * does not stand in the way: it waits for this turn as for any other.
 */
export function grantDevice(store: HostLeaseStore, run: string, policy: Policy, now: number): DeviceHolder | null {
  const lane = store.device;
  if (!lane || lane.holder !== null || lane.queue[0]?.run !== run) return null;
  // Anything but `draining` counts as granted, a hand-edited state included.
  if (store.holder !== null && store.holder.state !== "draining") return null;
  const waiter = lane.queue.shift()!;
  lane.holder = { ...waiter, since: iso(now), expiresAt: iso(now + policy.grantSeconds * 1000) };
  const key = String(waiter.ticket);
  lane.tickets[key] = { ...lane.tickets[key], grants: (lane.tickets[key]?.grants ?? 0) + 1, lastGrantAt: iso(now) };
  return lane.holder;
}

/**
 * Other supervisors still inside a model turn. The one that has the device
 * counts from its grant on: its turn begins a moment later, and a quiet host
 * granted in between would not be quiet (#651).
 */
export function othersInTurn(store: HostLeaseStore, run: string): Turn[] {
  const turns = Object.entries(store.turns).filter(([other]) => other !== run).map(([, turn]) => turn);
  const user = store.device?.holder;
  if (user && user.run !== run && !store.turns[user.run]) turns.push({ loop: user.loop, pid: user.pid, host: user.host, since: user.since });
  return turns;
}

/** Turn the draining holder `run` into a grant. */
export function grant(store: HostLeaseStore, run: string, policy: Policy, now: number): Holder | null {
  const holder = store.holder;
  if (holder?.run !== run || holder.state !== "draining") return null;
  holder.state = "granted";
  holder.expiresAt = iso(now + policy.grantSeconds * 1000);
  const key = String(holder.ticket);
  store.tickets[key] = { ...store.tickets[key], grants: (store.tickets[key]?.grants ?? 0) + 1, lastGrantAt: iso(now) };
  store.loops[holder.loop] = { lastGrantAt: iso(now) };
  return holder;
}

/**
 * Give up whatever `run` holds or waits for, of either kind. Returns true when
 * it held a lease. A device lease leaves `lastReleasedAt` alone: it uses up
 * none of the quiet host's spacing.
 */
export function releaseRun(store: HostLeaseStore, run: string, now: number): boolean {
  store.queue = store.queue.filter((waiter) => waiter.run !== run);
  if (store.device) {
    store.device.queue = store.device.queue.filter((waiter) => waiter.run !== run);
    if (store.device.holder?.run === run) {
      store.device.holder = null;
      return true;
    }
  }
  if (store.holder?.run !== run) return false;
  store.holder = null;
  store.lastReleasedAt = iso(now);
  return true;
}

/**
 * Is `run` held back from starting a model turn? The run that has the device is
 * let past a drain (#651): held, it would keep the device from everyone while
 * the drain waited for it.
 */
export function heldBack(store: HostLeaseStore, run: string): Holder | null {
  const holder = store.holder;
  if (holder === null || holder.run === run) return null;
  return holder.state === "draining" && store.device?.holder?.run === run ? null : holder;
}

/* --------------------------------------------------------------------------
 * The file and its lock.
 * ----------------------------------------------------------------------- */

export function storePathFromGit(cwd = process.cwd()): string {
  const out = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  const common = out.status === 0 ? out.stdout.trim() : "";
  return common ? join(sharedStateDir(common), "ralph-host-lease.json") : join(resolve(cwd), ".ralph-host-lease.json");
}

export function readStore(path: string): HostLeaseStore {
  let raw: string;
  try { raw = readFileSync(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
  const value = JSON.parse(raw) as Partial<HostLeaseStore>;
  if (value.version !== 1) throw new Error(`unsupported host lease store: ${path}`);
  return { ...emptyStore(), ...value } as HostLeaseStore;
}

function writeStore(path: string, store: HostLeaseStore): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(temp, path);
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Read-modify-write under an exclusive lock file. Every critical section is a
 * few milliseconds; a lock older than 30s belongs to a process that died
 * inside one, and is broken.
 */
export async function withStore<T>(path: string, critical: (store: HostLeaseStore) => T): Promise<T> {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    let fd: number | null = null;
    try { fd = openSync(lock, "wx"); } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) unlinkSync(lock); } catch {}
      if (attempt > 200) throw new Error(`the host lease store is locked: ${lock}`);
      await sleep(50);
      continue;
    }
    try {
      const store = readStore(path);
      const result = critical(store);
      writeStore(path, store);
      return result;
    } finally {
      closeSync(fd);
      try { unlinkSync(lock); } catch {}
    }
  }
}

/* --------------------------------------------------------------------------
 * Liveness and identity.
 * ----------------------------------------------------------------------- */

const thisHost = (): string => process.env.HOSTNAME ?? hostname();

/** A party on another host is taken as alive: its pid means nothing here, and its deadlines still bound it. */
export function partyAlive(party: { pid: number; host: string }): boolean {
  if (party.host !== thisHost() && party.host !== hostname()) return true;
  try { process.kill(party.pid, 0); return true; } catch { return false; }
}

export function identity(env = process.env): Party {
  const run = env.RALPH_RUN_ID?.trim();
  const loop = env.RALPH_LOOP_NAME?.trim();
  const pid = Number(env.RALPH_SUPERVISOR_PID ?? process.ppid);
  if (!run || !loop) throw new Error("host-lease needs RALPH_RUN_ID and RALPH_LOOP_NAME");
  return { run, loop, pid: Number.isInteger(pid) && pid > 0 ? pid : process.ppid, host: thisHost() };
}

/* --------------------------------------------------------------------------
 * Is CI idle? Every required check on every open PR, and on the base branch.
 * ----------------------------------------------------------------------- */

export interface CiRead {
  busy: boolean;
  detail: string;
  /** Nothing could be read, so `busy` is the cautious answer and not a finding. */
  unread?: true;
}

/**
 * `gh` calls one `readCi` costs: the open-pull-request list, the base branch's
 * check runs, and its statuses.
 *
 * Named because a caller on a budget has to reserve them before asking —
 * `ci-doctor/gate.ts` spends them on the doctor's own GitHub allowance — and a
 * number spelt at the call site would drift the moment this function grows a
 * fourth read.
 */
export const CI_READ_GH_CALLS = 3;

type Gh = (args: string[]) => { ok: boolean; out: string };

const ghCli: Gh = (args) => {
  // SIGKILL: a gate's poll asks this, and a gh that ignores the default SIGTERM
  // would hold it past the limit (#1250).
  const out = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, killSignal: "SIGKILL" });
  return { ok: out.status === 0, out: out.stdout ?? "" };
};

/** `gh pr list` returns at most this many checks per PR, unlike `gh pr view`, and does not say when it left some out. */
const PR_LIST_CHECKS = 100;

type OpenPull = { number: number; headRefName?: unknown; statusCheckRollup?: unknown } | null;

const UNREADABLE_PULLS: CiRead = { busy: true, detail: "unreadable pull request list", unread: true };

/** The open pull requests, or the busy answer a list that cannot be read stands for. */
function listOpenPulls(repo: string, fields: string, gh: Gh): OpenPull[] | CiRead {
  const prs = gh(["pr", "list", "--repo", repo, "--state", "open", "--limit", "200", "--json", fields]);
  if (!prs.ok) return { busy: true, detail: "could not list open pull requests", unread: true };
  let list: unknown;
  try { list = JSON.parse(prs.out); } catch { return UNREADABLE_PULLS; }
  return Array.isArray(list) ? list as OpenPull[] : UNREADABLE_PULLS;
}

/** One listed pull request's checks, or the busy answer when they are unreadable or may be only a part. */
function pullChecks(pr: OpenPull): Check[] | CiRead {
  const rollup = pr?.statusCheckRollup ?? [];
  if (pr === null || !Array.isArray(rollup)) return UNREADABLE_PULLS;
  if (rollup.length >= PR_LIST_CHECKS) return { busy: true, detail: `GitHub may have shown only part of #${pr.number}'s checks` };
  return rollup.map(parseCheck).filter((check) => check !== null);
}

/**
 * Only checks that have REPORTED count, unlike `pr-wait`'s view of one PR: a
 * PR with no CI run at all (an idle draft) is not load on the host. That is
 * also why this does not ask `judgeChecks`, which answers whether a commit
 * passed: it reads a required check that never reported as pending, and a name
 * that both failed and is running again as failed, though that run is load.
 * A read that fails, or that shows only part of the checks, is busy — the
 * conservative answer, and the drain deadline bounds it.
 */
export function readCi(repo: string, base: string, required: readonly string[], gh: Gh = ghCli): CiRead {
  const counts = (name: string): boolean => required.length === 0 || required.includes(name);
  const pending: string[] = [];
  const list = listOpenPulls(repo, "number,statusCheckRollup", gh);
  if (!Array.isArray(list)) return list;
  for (const pr of list) {
    const checks = pullChecks(pr);
    if (!Array.isArray(checks)) return checks;
    for (const check of checks) {
      if (check.state === "pending" && counts(check.name)) pending.push(`#${pr?.number} ${check.name}`);
    }
  }
  const onBase = readCommitChecks(base, repo, (args) => {
    const got = gh(args);
    return { status: got.ok ? 0 : 1, stdout: got.out, stderr: "" };
  });
  if (!onBase.ok) return { busy: true, detail: `could not read ${base}'s checks` };
  if (onBase.read.partial === true) return { busy: true, detail: `GitHub showed only part of ${base}'s checks` };
  for (const check of onBase.read.checks) {
    if (check.state === "pending" && counts(check.name)) pending.push(`${base} ${check.name}`);
  }
  return pending.length > 0
    ? { busy: true, detail: `pending: ${pending.slice(0, 6).join(", ")}${pending.length > 6 ? ` and ${pending.length - 6} more` : ""}` }
    : { busy: false, detail: "no required check pending on any open PR or on " + base };
}

/**
 * Unreadable merge-queue reads in a row before the lease pauses anyway, as it
 * did before it asked (#660). One hiccup must not strand a build, and GitHub
 * being down must not cost the lease a grant that never needed GitHub.
 */
const MERGE_QUEUE_UNREAD_READS = 3;

/** Mergify tests a batch on a draft pull request from such a branch, and closes it when the batch ends. */
const MERGE_QUEUE_BRANCH = "mergify/merge-queue/";

/**
 * Is a merge-queue build unfinished? What the lease asks before it pauses the
 * CI agents (#660).
 *
 * Unlike `readCi`, a required check that has not reported counts: the queue has
 * just opened the pull request and its build is about to start, so a pause now
 * would strand it. A name that failed and is running again is pending, as
 * there. Ordinary pull requests are not looked at: their builds have no
 * deadline and simply wait for the agents.
 */
export function readMergeQueue(repo: string, required: readonly string[], gh: Gh = ghCli): CiRead {
  const list = listOpenPulls(repo, "number,headRefName,statusCheckRollup", gh);
  if (!Array.isArray(list)) return list;
  const unfinished: string[] = [];
  for (const pr of list) {
    // Without its branch there is no telling whether the queue made it.
    if (typeof pr?.headRefName !== "string") return UNREADABLE_PULLS;
    if (!pr.headRefName.startsWith(MERGE_QUEUE_BRANCH)) continue;
    const checks = pullChecks(pr);
    if (!Array.isArray(checks)) return checks;
    const pending = new Set(checks.filter((check) => check.state === "pending").map((check) => check.name));
    const reported = new Set(checks.map((check) => check.name));
    const waiting = required.length > 0
      ? required.filter((name) => pending.has(name) || !reported.has(name))
      : reported.size === 0 ? ["no check has reported yet"] : [...pending];
    if (waiting.length > 0) unfinished.push(`merge-queue build #${pr.number} is unfinished (${waiting.join(", ")})`);
  }
  return unfinished.length > 0
    ? { busy: true, detail: unfinished.join(", ") }
    : { busy: false, detail: "no merge-queue build is unfinished" };
}

/**
 * Is anybody really using the host lease? The question a reader asks, as
 * against `prune`, which asks it in order to clear.
 *
 * Only a LIVE holder and LIVE waiters count. `prune` runs on acquire and
 * release alone, so on a host with no lease traffic a leaked holder would
 * otherwise read as in-use for ever — and the one caller
 * (`ci-doctor/gate.ts`'s retry) exists precisely for the quiet host.
 */
export function leaseInUse(
  store: HostLeaseStore,
  now: number,
  alive: (party: { pid: number; host: string }) => boolean = partyAlive,
): CiRead {
  const holder = store.holder;
  if (holder !== null && alive(holder) && !holderLapsed(holder, now)) {
    return { busy: true, detail: `host lease held by ${holder.loop} for #${holder.ticket}` };
  }
  const waiting = store.queue.filter((waiter) => alive(waiter));
  return waiting.length > 0
    ? { busy: true, detail: `${waiting.length} waiting for the host lease` }
    : { busy: false, detail: "no live host-lease holder and nobody queued" };
}

/* --------------------------------------------------------------------------
 * acquire: the supervisor's wait.
 * ----------------------------------------------------------------------- */

export type AcquireOutcome = "granted" | "refused" | "queue-timeout" | "drain-timeout" | "unreadable";

export interface AcquireResult {
  outcome: AcquireOutcome;
  ticket: number | null;
  /** The kind asked for; absent on a request that could not be read. */
  needs?: LeaseNeeds;
  command: string | null;
  expiresAt: string | null;
  detail: string;
}

export interface AcquireDeps {
  path: string;
  party: Party;
  policy: Policy;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  alive: (party: { pid: number; host: string }) => boolean;
  ci: () => CiRead;
  /**
   * The project's CI fence, when it has one (#90): once no other loop is
   * inside a turn, the holder pauses these agents and drains on them instead
   * of on the checks, since paused agents leave every queued check pending.
   * It first waits for `mergeQueue` below to read clear (#660).
   */
  fence?: Fence;
  /**
   * Is a merge-queue build unfinished? Read before the pause, and only with a
   * fence (#660): a build whose jobs cannot start runs into the queue's own
   * timeout, and its pull request is dequeued though nothing failed.
   * A caller without a fence, such as the backtest, pauses nothing and has none.
   */
  mergeQueue?: () => CiRead;
  log: (line: string) => void;
}

/**
 * The `device` lease's wait (#651): a place in the device queue, and nothing
 * else. It reads no CI, touches no agent and holds no other loop.
 */
async function acquireDevice(
  deps: AcquireDeps, queuedAt: number, result: (outcome: AcquireOutcome, detail: string, expiresAt?: string | null) => AcquireResult,
): Promise<AcquireResult> {
  const { path, party, policy, log } = deps;
  try {
    for (;;) {
      const now = deps.now();
      const view = await withStore(path, (store) => {
        prune(store, now, deps.alive).forEach((line) => log(`cleared ${line}`));
        const granted = grantDevice(store, party.run, policy, now);
        const user = store.device?.holder ?? null;
        const place = store.device?.queue.findIndex((w) => w.run === party.run) ?? -1;
        const behind = user ? `${user.loop} has the device for #${user.ticket}`
          : place > 0 ? "an earlier request goes first"
          : `${store.holder?.loop} has a quiet host for #${store.holder?.ticket}`;
        return { granted, place, behind };
      });
      if (view.granted) {
        log(`device granted until ${view.granted.expiresAt}`);
        return result("granted", "no other loop has the device lease", view.granted.expiresAt);
      }
      if (view.place < 0) return result("refused", "this request left the device queue (released by its own supervisor, or cleared as stale)");
      if ((now - queuedAt) / 1000 >= policy.queueSeconds) {
        await withStore(path, (store) => releaseRun(store, party.run, deps.now()));
        return result("queue-timeout", `waited ${policy.queueSeconds}s in the device queue: ${view.behind}`);
      }
      log(`place ${view.place + 1} in the device queue; ${view.behind}`);
      await deps.sleep(policy.pollSeconds * 1000);
    }
  } catch (error) {
    try { await withStore(path, (store) => releaseRun(store, party.run, deps.now())); } catch {}
    return result("unreadable", error instanceof Error ? error.message : String(error));
  }
}

export async function acquire(request: LeaseRequest | string, claimed: number | null, deps: AcquireDeps): Promise<AcquireResult> {
  const { path, party, policy, log } = deps;
  const result = (outcome: AcquireOutcome, detail: string, expiresAt: string | null = null): AcquireResult => ({
    outcome, detail, expiresAt,
    ticket: typeof request === "string" ? null : request.ticket,
    ...(typeof request === "string" ? {} : { needs: request.needs ?? LEASE_NEEDS[0] }),
    command: typeof request === "string" ? null : request.command,
  });
  if (typeof request === "string") return result("refused", request);

  const admission = await withStore(path, (store) => {
    prune(store, deps.now(), deps.alive).forEach((line) => log(`cleared ${line}`));
    return admit(store, party, request, claimed, policy, deps.now());
  });
  if (!admission.ok) return result("refused", admission.why);
  const device = request.needs === "device";
  log(`queued for the ${device ? "device" : "host"}: #${request.ticket} — ${request.command}`);

  const queuedAt = deps.now();
  if (device) return acquireDevice(deps, queuedAt, result);
  let drainingSince: number | null = null;
  let idleStreak = 0;
  // The fence is tried once, when the drain first finds no other loop inside a
  // turn and no merge-queue build it would strand; null means it was not tried
  // yet, false that it is absent or did not take.
  let fenced: FenceHold | false | null = deps.fence ? null : false;
  // Clear merge-queue reads still wanted before the pause: none until a build
  // is seen, then `idleReads` in a row, since the queue opens its next batch
  // some seconds after one ends and one clear read can fall in between.
  let queueReadsLeft = 0;
  let queueUnread = 0;
  const unfence = async (): Promise<void> => {
    if (!deps.fence || !fenced || fenced.paused.length === 0) return;
    const hold = fenced;
    // A prune may have moved this run's fence to the orphans: this exit
    // resumes it, so the later `release` must not find it again. And an
    // agent a newer holder took over is draining for that lease now, not
    // this one's to resume.
    let paused = hold.paused;
    try {
      paused = await withStore(path, (store) => {
        if (store.orphanFences?.[party.run]) {
          delete store.orphanFences[party.run];
          if (Object.keys(store.orphanFences).length === 0) delete store.orphanFences;
        }
        const taken = store.holder && store.holder.run !== party.run ? store.holder.fence?.paused ?? [] : [];
        return hold.paused.filter((agent) => !taken.includes(agent));
      });
    } catch (error) {
      log(`could not read the lease store before resuming (${error instanceof Error ? error.message : String(error)}); resuming every agent this lease paused`);
    }
    if (paused.length === 0) return;
    const problems = await deps.fence.resume(paused);
    problems.forEach((line) => log(`could not resume: ${line} (its pause times out on its own)`));
    if (problems.length === 0) log(`resumed ${paused.length} Buildkite agent(s)`);
  };
  try {
    for (;;) {
      const now = deps.now();
      const view = await withStore(path, (store) => {
        prune(store, now, deps.alive).forEach((line) => log(`cleared ${line}`));
        const holds = promote(store, party.run, policy, now);
        const place = store.queue.findIndex((w) => w.run === party.run);
        const notBefore = store.queue[place]?.notBefore;
        return {
          holds, holder: store.holder, others: othersInTurn(store, party.run), place,
          retryAt: notBefore !== undefined && Date.parse(notBefore) > now ? notBefore : null,
        };
      });
      if (!view.holds) {
        if (view.place < 0) {
          // A wait that wakes past its own drain deadline finds its holder
          // pruned: the agents it paused are still paused.
          await unfence();
          return result("refused", "this request left the queue (released by its own supervisor, or cleared as stale)");
        }
        if ((now - queuedAt) / 1000 >= policy.queueSeconds) {
          await withStore(path, (store) => releaseRun(store, party.run, deps.now()));
          const behind = view.holder ? `${view.holder.loop} (#${view.holder.ticket})`
            : view.retryAt ? "another loop's long turn" : "the spacing between leases";
          return result("queue-timeout", `waited ${policy.queueSeconds}s in the queue behind ${behind}`);
        }
        log(`place ${view.place + 1} in the queue${view.holder ? `; ${view.holder.loop} holds the host for #${view.holder.ticket}`
          : view.retryAt ? `; it yielded to a long turn and drains again after ${view.retryAt}` : "; the host is spacing leases"}`);
        await deps.sleep(policy.pollSeconds * 1000);
        continue;
      }
      drainingSince ??= now;
      const turns = view.others.map((turn) => turn.loop).join(", ");
      // Its own, shorter deadline (#650): most turns end within minutes, so one
      // that outlasts this is unusual and nothing says how much longer it runs.
      // Read before the whole drain's, so a poll that wakes past both yields.
      if (view.others.length > 0 && (now - drainingSince) / 1000 >= policy.turnDrainSeconds) {
        const retryAt = await withStore(path, (store) => yieldDrain(store, party.run, policy, deps.now()));
        await unfence();
        if (retryAt === null) return result("refused", "the lease was cleared while it drained");
        // Read here too: with no spacing the next pass drains again at once,
        // and would never reach the queue's own check above.
        if ((now - queuedAt) / 1000 >= policy.queueSeconds) {
          await withStore(path, (store) => releaseRun(store, party.run, deps.now()));
          return result("queue-timeout", `waited ${policy.queueSeconds}s in the queue behind another loop's long turn (${turns})`);
        }
        fenced = deps.fence ? null : false;
        drainingSince = null;
        idleStreak = 0;
        log(`yielded: ${turns} still inside a turn after ${policy.turnDrainSeconds}s; the other loops are released, and this request drains again after ${retryAt}`);
        // A whole poll even when the spacing is 0, so the held loops get their
        // turn before this request can hold them again.
        await deps.sleep(policy.pollSeconds * 1000);
        continue;
      }
      if ((now - drainingSince) / 1000 >= policy.drainSeconds) {
        await withStore(path, (store) => releaseRun(store, party.run, deps.now()));
        await unfence();
        return result("drain-timeout", `the host did not go quiet within ${policy.drainSeconds}s; the other loops were released`);
      }
      if (view.others.length > 0) {
        idleStreak = 0;
        log(`draining: ${turns} still inside a turn; they start no new one`);
        await deps.sleep(policy.pollSeconds * 1000);
        continue;
      }
      // Only now, with every other loop held out of a turn (#649): the lease
      // cannot be granted before that, so an earlier pause would idle CI for a
      // whole turn and gain nothing. None can start one from here on, since
      // `turn-begin` refuses while this run is the holder.
      if (fenced === null && deps.fence) {
        // A merge-queue build still needs the agents (#660). Read again on every
        // pass, so the drain deadline above is what bounds a queue that never
        // empties. The agents are asked last: only a wait needs their answer.
        const queue = deps.mergeQueue?.() ?? { busy: false, detail: "no merge queue to read" };
        queueUnread = queue.unread ? queueUnread + 1 : 0;
        if (queue.busy && !queue.unread) queueReadsLeft = policy.idleReads;
        else if (!queue.busy && queueReadsLeft > 0) queueReadsLeft--;
        const wait = queue.unread ? queueUnread < MERGE_QUEUE_UNREAD_READS : queueReadsLeft > 0;
        if (wait && await deps.fence.takingJobs()) {
          idleStreak = 0;
          log(`draining: ${queue.detail}; ${queue.unread ? `the CI agents are not paused yet (unreadable ${queueUnread}/${MERGE_QUEUE_UNREAD_READS})`
            : queue.busy ? "the CI agents are paused once it ends" : "the CI agents are paused if no other one starts"}`);
          await deps.sleep(policy.pollSeconds * 1000);
          continue;
        }
        if (queue.unread) log(`could not read the merge queue (${queue.detail}); pausing the CI agents anyway`);
        const minutes = pauseMinutes(policy.drainSeconds, policy.grantSeconds);
        const pausedAt = deps.now();
        const hold = await deps.fence.pause(`host lease: ${party.loop} for #${request.ticket}`, minutes);
        if (typeof hold === "string") {
          fenced = false;
          log(`could not pause the CI agents (${hold}); draining on the checks instead`);
        } else {
          fenced = hold;
          const kept = await withStore(path, (store) => {
            if (store.holder?.run !== party.run) return false;
            // An agent a lapsed lease paused shows here as already paused, so
            // this lease would never resume it, while that run's late
            // `release` would unpause it under this drain. Take it over.
            for (const [run, orphan] of Object.entries(store.orphanFences ?? {})) {
              const adopted = orphan.fence.paused.filter((agent) => hold.agents.includes(agent) && !hold.paused.includes(agent));
              if (adopted.length === 0) continue;
              hold.paused.push(...adopted);
              orphan.fence.paused = orphan.fence.paused.filter((agent) => !adopted.includes(agent));
              if (orphan.fence.paused.length === 0) delete store.orphanFences![run];
              log(`took over ${adopted.length} Buildkite agent(s) ${orphan.loop} left paused`);
            }
            if (store.orphanFences && Object.keys(store.orphanFences).length === 0) delete store.orphanFences;
            store.holder.fence = hold;
            store.holder.fenceUntil = iso(pausedAt + minutes * 60_000);
            return true;
          });
          log(`paused ${hold.paused.length} Buildkite agent(s)${hold.agents.length > hold.paused.length ? ` (${hold.agents.length - hold.paused.length} already paused)` : ""}; draining on their running jobs`);
          if (!kept) {
            await unfence();
            return result("refused", "the lease was cleared while it drained");
          }
        }
      }
      const ci = deps.fence && fenced ? await deps.fence.busy(fenced.agents) : deps.ci();
      idleStreak = ci.busy ? 0 : idleStreak + 1;
      if (idleStreak < policy.idleReads) {
        log(`draining: ${ci.detail} (idle ${idleStreak}/${policy.idleReads})`);
        await deps.sleep(policy.pollSeconds * 1000);
        continue;
      }
      // Read again with the grant: a loop may have been given the device since
      // this pass began, and its turn is let past the drain (#651).
      const holder = await withStore(path, (store) => {
        const others = othersInTurn(store, party.run);
        return others.length > 0 ? others : grant(store, party.run, policy, deps.now());
      });
      if (Array.isArray(holder)) {
        idleStreak = 0;
        log(`draining: ${holder.map((turn) => turn.loop).join(", ")} began a turn with the device`);
        await deps.sleep(policy.pollSeconds * 1000);
        continue;
      }
      if (holder === null) {
        await unfence();
        return result("refused", "the lease was cleared while it drained");
      }
      log(`granted until ${holder.expiresAt}`);
      return result("granted", `other loops are held before their next turn and ${ci.detail}`, holder.expiresAt);
    }
  } catch (error) {
    try { await withStore(path, (store) => releaseRun(store, party.run, deps.now())); } catch {}
    try { await unfence(); } catch {}
    return result("unreadable", error instanceof Error ? error.message : String(error));
  }
}

/* --------------------------------------------------------------------------
 * The resumed session's message.
 * ----------------------------------------------------------------------- */

export function resumePrompt(result: AcquireResult): string {
  if (result.needs === "device") return devicePrompt(result);
  if (result.outcome === "granted") {
    return [
      `Host lease GRANTED for #${result.ticket} until ${result.expiresAt}. The supervisor resumed this same session.`,
      `Every other loop on this project is held before its next model turn, and ${result.detail}.`,
      `Check the project's host fence once more. If it is clear, run only what your request named — ${result.command} — and nothing else heavy, then record the result where the ticket needs it and continue the work.`,
      "If the fence still shows CI work, do not run it: something outside the loops is using the host. Take the blocked path in §6 and say so.",
      "The lease is released when this turn ends, whatever it ends with. Do not end with AWAIT_HOST again in this iteration: it will be refused.",
      "End with one of the endings in §6, per the HARD RAIL.",
    ].join("\n\n");
  }
  return [
    `Host lease NOT granted (${result.outcome}): ${result.detail}. The supervisor resumed this same session.`,
    "Do not run the fenced command, and do not end with AWAIT_HOST again in this iteration: it will be refused.",
    result.outcome === "refused"
      ? "Take the blocked path in §6. Quote this refusal in the stuck comment, so a human can see which limit was hit."
      : "Take the blocked path in §6, and say in the stuck comment that the host never went quiet long enough.",
    "End with one of the endings in §6, per the HARD RAIL.",
  ].join("\n\n");
}

function devicePrompt(result: AcquireResult): string {
  if (result.outcome === "granted") {
    return [
      `Device lease GRANTED for #${result.ticket} until ${result.expiresAt}. The supervisor resumed this same session.`,
      `Of the loops on this project, only this one has the device now: ${result.detail}. The host is NOT quiet: the other loops and CI keep running, so nothing you time or measure here is a valid result.`,
      "The project's own host rules still apply, and this lease lifts none of them. Read them and check the host fence once more: if they forbid an emulator, or this command, while CI is running and CI is running, do not run it. Take the blocked path in §6 and say so.",
      `Otherwise run only what your request named — ${result.command} — then record the result where the ticket needs it and continue the work.`,
      "The lease is released when this turn ends, whatever it ends with. Do not end with AWAIT_HOST again in this iteration: it will be refused.",
      "End with one of the endings in §6, per the HARD RAIL.",
    ].join("\n\n");
  }
  return [
    `Device lease NOT granted (${result.outcome}): ${result.detail}. The supervisor resumed this same session.`,
    "Do not use the device, and do not end with AWAIT_HOST again in this iteration: it will be refused.",
    "Take the blocked path in §6, and quote this answer in the stuck comment.",
    "End with one of the endings in §6, per the HARD RAIL.",
  ].join("\n\n");
}

/* --------------------------------------------------------------------------
 * CLI.
 * ----------------------------------------------------------------------- */

const flag = (argv: string[], name: string): string | undefined => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};

/** Resumes Buildkite agents; returns one line per agent it could not reach. */
export type ResumeAgents = (paused: string[]) => Promise<string[]>;

/**
 * Release `party`'s lease and resume the agents it paused: from the holder
 * entry while it still holds, else from the orphans a prune moved them to
 * when its grant ran out before its turn ended (#285). Never throws, and so
 * never fails `release`: an agent this cannot reach resumes when its pause
 * times out, and without the token (`resume` null: a project that dropped
 * the fence while a lease held) that is the only way.
 */
export async function releaseLease(
  path: string, party: Party, now: number, resume: ResumeAgents | null, log: (line: string) => void,
): Promise<void> {
  let released: { held: boolean; fence: FenceHold | undefined };
  try {
    released = await withStore(path, (store) => {
      let fence = store.holder?.run === party.run ? store.holder.fence : undefined;
      const orphan = store.orphanFences?.[party.run];
      if (orphan) {
        // Both at once only if a store was edited by hand; resume them all.
        fence = fence
          ? { agents: [...new Set([...fence.agents, ...orphan.fence.agents])], paused: [...new Set([...fence.paused, ...orphan.fence.paused])] }
          : orphan.fence;
        delete store.orphanFences![party.run];
        if (Object.keys(store.orphanFences!).length === 0) delete store.orphanFences;
      }
      return { held: releaseRun(store, party.run, now), fence };
    });
  } catch (error) {
    log(`could not release: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (released.held) log(`released by ${party.loop}`);
  const hold = released.fence;
  if (!hold || hold.paused.length === 0) return;
  if (!resume) {
    log(`left ${hold.paused.length} Buildkite agent(s) paused: no RALPH_HOST_LEASE_BUILDKITE_TOKEN to resume them; their pause times out on its own`);
    return;
  }
  try {
    const problems = await resume(hold.paused);
    problems.forEach((line) => log(`could not resume: ${line} (its pause times out on its own)`));
    if (problems.length === 0) log(`resumed ${hold.paused.length} Buildkite agent(s)`);
  } catch (error) {
    log(`could not resume the Buildkite agents: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const USAGE =
  "usage: host-lease.ts acquire --ticket N [--claimed N] [--request F] | prompt --result F | release | turn-begin | turn-end | status [--json]";

export async function main(argv: string[], env = process.env): Promise<number> {
  const [command, ...rest] = argv;
  const path = storePathFromGit(env.RALPH_STATE_ROOT ?? process.cwd());
  const log = (line: string): void => { console.error(`host-lease: ${line}`); };

  if (command === "status") {
    const store = readStore(path);
    if (rest.includes("--json")) { console.log(JSON.stringify({ path, ...store }, null, 2)); return 0; }
    const holder = store.holder;
    console.log(holder
      ? `${holder.state} by ${holder.loop} for #${holder.ticket}${holder.expiresAt ? ` until ${holder.expiresAt}` : ` (drain deadline ${holder.drainDeadline})`}`
      : "no host lease held");
    for (const waiter of store.queue) console.log(`queued: ${waiter.loop} for #${waiter.ticket} since ${waiter.queuedAt}`);
    const user = store.device?.holder;
    console.log(user ? `device: granted to ${user.loop} for #${user.ticket} until ${user.expiresAt}` : "device: no lease held");
    for (const waiter of store.device?.queue ?? []) console.log(`device: queued: ${waiter.loop} for #${waiter.ticket} since ${waiter.queuedAt}`);
    return 0;
  }

  if (command === "prompt") {
    const file = flag(rest, "result");
    if (!file) { console.error(USAGE); return 64; }
    let result: AcquireResult;
    try { result = JSON.parse(readFileSync(file, "utf8")) as AcquireResult; }
    catch { result = { outcome: "unreadable", ticket: null, command: null, expiresAt: null, detail: "the supervisor's wait produced no result" }; }
    process.stdout.write(resumePrompt(result));
    return 0;
  }

  const party = identity(env);

  if (command === "acquire") {
    const ticket = Number(flag(rest, "ticket"));
    if (!Number.isInteger(ticket) || ticket <= 0) { console.error(USAGE); return 64; }
    const claimedRaw = Number(flag(rest, "claimed"));
    const claimed = Number.isInteger(claimedRaw) && claimedRaw > 0 ? claimedRaw : null;
    const policy = parsePolicy(env);
    let request: LeaseRequest | string;
    try {
      request = parseRequest(readFileSync(flag(rest, "request") ?? REQUEST_RELATIVE_PATH, "utf8"));
    } catch {
      request = `no request file at ${flag(rest, "request") ?? REQUEST_RELATIVE_PATH}`;
    }
    if (typeof request !== "string" && request.ticket !== ticket) {
      request = `the sigil names #${ticket} but the request names #${request.ticket}`;
    }
    const repo = env.RALPH_PROJECT_REPO?.trim() ?? "";
    const base = env.RALPH_BASE_BRANCH?.trim() || "main";
    const root = projectRoot(process.cwd(), env);
    // Resolved on each read: a drain can last hours, and the base may change
    // its required checks meanwhile (#608).
    const required = (): string[] => requiredFromBase(env, root, "host-lease");
    const fenceConfig = fenceConfigFrom(env);
    const noRepo: CiRead = { busy: true, detail: "RALPH_PROJECT_REPO is not set", unread: true };
    const result = await acquire(request, claimed, {
      path, party, policy, log,
      now: Date.now, sleep, alive: partyAlive,
      ci: () => (repo ? readCi(repo, base, required()) : noRepo),
      mergeQueue: () => (repo ? readMergeQueue(repo, required()) : noRepo),
      ...(fenceConfig ? { fence: buildkiteFence(fenceConfig) } : {}),
    });
    console.log(JSON.stringify(result));
    return 0;
  }

  if (command === "release") {
    const config = fenceConfigFrom(env);
    await releaseLease(path, party, Date.now(), config ? (paused) => buildkiteFence(config).resume(paused) : null, log);
    return 0;
  }

  if (command === "turn-begin") {
    // Held back while another run holds the host, then registered in the same
    // critical section, so a holder can never miss a turn that slipped past.
    // The hold can last hours (a drain plus a grant), so like every other
    // supervisor wait it looks at the control inbox between slices and hands
    // an operator command back to the checkpoint rather than sleeping on it.
    const root = env.RALPH_PROJECT ?? process.cwd();
    // The slice is the supervisor's control poll interval
    // (`RALPH_CONTROL_POLL_SECONDS`), read by the gate runner's
    // `controlSliceSeconds` (#326), but capped at 15 s where the other waits
    // honour it as configured: this one slice is also how often the hold
    // re-locks the shared lease store. A host that raised the interval would
    // get a coarser hand-back than it has today, and an absurd value would
    // park the loop past the hold itself.
    const slice = Math.min(15, controlSliceSeconds(env.RALPH_CONTROL_POLL_SECONDS));
    let said = false;
    for (;;) {
      const holder = await withStore(path, (store) => {
        prune(store, Date.now(), partyAlive);
        const blocking = heldBack(store, party.run);
        if (blocking === null) store.turns[party.run] = { loop: party.loop, pid: party.pid, host: party.host, since: iso(Date.now()) };
        return blocking;
      });
      if (holder === null) return 0;
      if (!said) {
        console.log(`${party.loop}: held before its next turn — ${holder.loop} has the host for #${holder.ticket} (${holder.state}); no model runs meanwhile.`);
        said = true;
      }
      await sleep(slice * 1000);
      // Only while held: a turn that is not held registered and returned above,
      // and the checkpoint right before it already answered the inbox, so a
      // turn must never be refused for what is sitting there.
      if (hasPendingCommand(root)) {
        console.log(HELD_CONTROL_LINE);
        return HELD_CONTROL_EXIT;
      }
    }
  }

  if (command === "turn-end") {
    await withStore(path, (store) => { delete store.turns[party.run]; });
    return 0;
  }

  console.error(USAGE);
  return 64;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(`host-lease: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
