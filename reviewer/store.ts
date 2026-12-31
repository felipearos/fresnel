/**
 * The reviewer's pull request store (loggd#3618): one record per open pull
 * request the gate has seen, with the head commit it is at or was reviewed
 * at, the review drafted for that head and what was posted. A record
 * outlives its pull request while a review of it is unpublished, or while the
 * open list is too long to show that it closed (#642).
 *
 * It lives in git's common directory, beside the sentinel's issue store, so
 * every worktree of the project shares one. It is NOT a cache: a record
 * forgotten is a pull request reviewed twice — two runs of every reviewer out of the
 * shared usage windows — so an unreadable file is refused on write rather
 * than replaced by an empty store.
 *
 * A pull request gets one published review. Until it has it, a record follows
 * its pull request's HEAD: a new push resets it to `seen`, with no draft and
 * no attempts, because a draft for the old head is a review of code that is no
 * longer there. Once a review is published (`posted`, or `observed` in observe
 * mode) the record stays at the head that was reviewed, whatever is pushed.
 *
 * Leases follow the sentinel's rules (`sentinel/store.ts`): two gates on one
 * host never hand one pull request to two sessions, a lease names the
 * supervisor, and the heartbeat (`roles/role-leases.ts`) renews it while the
 * session runs.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";

import { changeLocked } from "../loop/locked-file";
import type { ReviewerMode } from "../loop/reviewer-rules";

export const REVIEWER_STORE_VERSION = 1 as const;

export const STORE_RELATIVE_PATH = "ralph/reviewer-pulls.json";

/** How long a pull request lease is good for; the supervisor's heartbeat renews it while the session runs. */
export const PULL_LEASE_SECONDS = 120;

/**
 * Sessions one head may be handed before the gate gives up on it. A panel
 * that failed twice is most likely out of usage; the next push tries again
 * (a failed head published nothing, so the pull request is still owed one),
 * and the review is advisory, so nothing waits on it.
 */
export const MAX_ATTEMPTS = 2;

/** How many times posting one draft may fail before the gate stops trying. */
export const MAX_POST_FAILURES = 3;

/**
 * - `seen`: the gate knows the head and has not handed it over.
 * - `reviewing`: a session holds it.
 * - `drafted`: a review is recorded and waits for the gate.
 * - `posted`: comment mode posted it. `observed`: observe mode recorded it.
 *   Both are final for the pull request: no later head is reviewed.
 * - `skipped`: a draft, a bump, or a docs-only or tests-only diff; `skipped` says which.
 * - `failed`: every session or every post attempt failed for this head.
 */
export const PULL_STATES = ["seen", "reviewing", "drafted", "posted", "observed", "skipped", "failed"] as const;
export type PullState = (typeof PULL_STATES)[number];

export const SEVERITIES = ["P1", "P2", "P3"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** One finding as the review posts it. */
export interface Finding {
  severity: Severity;
  /** Repository-relative path. */
  path: string;
  /** A line of the file at the head, or null when the finding has no single line. */
  line: number | null;
  title: string;
  body: string;
  /** The reviewers (by name) that made it: two when two agreed. */
  reviewers: string[];
}

/** How one reviewer's run went, for the review's summary and the logs. */
export interface ReviewerRun {
  name: string;
  runner: string;
  model: string;
  axes: string[];
  ok: boolean;
  /** Why it produced nothing usable, when `ok` is false. */
  why: string | null;
  findings: number;
}

export interface Draft {
  /** The head the panel reviewed; a draft for any other head is never posted. */
  head: string;
  /** ISO. */
  at: string;
  /** `auto` is `review.ts run`'s mechanical merge; `session` is the one the session wrote. */
  source: "auto" | "session";
  findings: Finding[];
  runs: ReviewerRun[];
}

export interface PostedReview {
  at: string;
  head: string;
  /** GitHub's review id, or null when nothing new needed posting. */
  reviewId: number | null;
  inline: number;
  /** Findings listed in the review's body: every finding since #347, which posts none inline. */
  outside: number;
}

export interface PullRecord {
  number: number;
  title: string;
  author: string;
  base: string;
  /** The latest head seen, until a review is published; then the head that was reviewed. */
  head: string;
  /** When the gate first saw this head: the settle window counts from here. ISO. */
  headSeenAt: string;
  state: PullState;
  /** Why it was skipped, when `state` is `skipped`. */
  skipped: string | null;
  /** Sessions handed this head. */
  attempts: number;
  /** Failed posts of this head's draft. */
  postFailures: number;
  draft: Draft | null;
  /** The mode the draft was recorded under. */
  mode: ReviewerMode | null;
  /** Null on a `posted` record only when an older store did not keep it. */
  posted: PostedReview | null;
  /** Finding keys already posted on this pull request: any at all means it had its review. */
  postedKeys: string[];
  /** ISO. */
  updatedAt: string;
}

export interface Lease {
  run: string;
  loop: string;
  pid: number;
  host: string;
  expiresAt: string;
}

export interface DayLedger {
  /** Heads handed to a session that UTC day. */
  reviews: number;
}

export interface ReviewerStore {
  version: typeof REVIEWER_STORE_VERSION;
  pulls: Record<string, PullRecord>;
  leases: Record<string, Lease>;
  days: Record<string, DayLedger>;
}

export const emptyStore = (): ReviewerStore => ({ version: REVIEWER_STORE_VERSION, pulls: {}, leases: {}, days: {} });

/** How many UTC days of the ledger are kept. */
export const DAY_LEDGER_DAYS = 14;

export const pullKey = (number: number): string => String(number);

export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** Has this head been dealt with, one way or another? */
export const settled = (record: PullRecord): boolean =>
  record.state === "posted" || record.state === "observed" || record.state === "skipped" || record.state === "failed";

/** The pull request as the gate saw it on one poll. */
export interface PullSighting {
  number: number;
  title: string;
  author: string;
  base: string;
  head: string;
  /** Why it is not worth a review, or null when it is. */
  skip: string | null;
}

/** Has this pull request had its one review? */
const published = (record: PullRecord): boolean => record.state === "posted" || record.state === "observed";

/**
 * Record a sighting. A new head resets the record unless its review is
 * published; otherwise only its title and skip reason are refreshed. A skip
 * lifted (a draft marked ready) puts the head back to `seen`, and the settle
 * window starts then.
 */
export function recordSighting(store: ReviewerStore, sighting: PullSighting, now: Date): PullRecord {
  const key = pullKey(sighting.number);
  const at = now.toISOString();
  const existing = store.pulls[key];
  if (existing !== undefined) {
    existing.postedKeys ??= [];
    // Older stores reset a published record on a push and left only its keys,
    // so keys on an unpublished record mean the pull request had its review.
    // At the same head a session or a draft still in flight is left to end.
    const idle = existing.state === "seen" || existing.state === "skipped";
    if (!published(existing) && existing.postedKeys.length > 0 && (idle || existing.head !== sighting.head)) {
      existing.state = "posted";
      existing.skipped = null;
      // Never published, so it must not read as the review that was.
      existing.draft = null;
      existing.updatedAt = at;
    }
  }
  if (existing === undefined || (existing.head !== sighting.head && !published(existing))) {
    const record: PullRecord = {
      number: sighting.number,
      title: sighting.title,
      author: sighting.author,
      base: sighting.base,
      head: sighting.head,
      headSeenAt: at,
      state: sighting.skip === null ? "seen" : "skipped",
      skipped: sighting.skip,
      attempts: 0,
      postFailures: 0,
      draft: null,
      mode: null,
      posted: null,
      postedKeys: [],
      updatedAt: at,
    };
    store.pulls[key] = record;
    return record;
  }
  existing.title = sighting.title;
  existing.author = sighting.author;
  existing.base = sighting.base;
  if (sighting.skip !== null && (existing.state === "seen" || existing.state === "skipped")) {
    existing.state = "skipped";
    existing.skipped = sighting.skip;
    existing.updatedAt = at;
  } else if (sighting.skip === null && existing.state === "skipped") {
    existing.state = "seen";
    existing.skipped = null;
    existing.headSeenAt = at;
    existing.updatedAt = at;
  }
  return existing;
}

/** Forget one pull request: its record and its lease. */
export function dropPull(store: ReviewerStore, key: string): void {
  delete store.pulls[key];
  delete store.leases[key];
}

/**
 * Drop the records and leases of pull requests no longer open, except those
 * whose review is still to come (#642). Pull requests merge without waiting
 * for the reviewer, so one often merges while its panel runs: a `drafted`
 * record is kept for the gate to publish or refuse, and so is one another
 * live holder is still reviewing. Call it after {@link reclaimEnded}, which
 * turns a review whose session is over into `drafted`, `seen` or `failed`.
 */
export function pruneClosed(store: ReviewerStore, open: ReadonlySet<number>): number[] {
  const dropped: number[] = [];
  for (const [key, record] of Object.entries(store.pulls)) {
    if (open.has(record.number) || record.state === "drafted" || record.state === "reviewing") continue;
    dropPull(store, key);
    dropped.push(record.number);
  }
  return dropped;
}

function dayEntry(store: ReviewerStore, day: string): DayLedger {
  const entry = store.days[day] ?? { reviews: 0 };
  store.days[day] = entry;
  // Keep the ledger short: only the last DAY_LEDGER_DAYS days are ever read.
  const days = Object.keys(store.days).sort();
  for (const old of days.slice(0, Math.max(0, days.length - DAY_LEDGER_DAYS))) delete store.days[old];
  return entry;
}

export const reviewsOn = (store: ReviewerStore, day: string): number => store.days[day]?.reviews ?? 0;

/** The gate handed `key` to a session: count the attempt and the day. */
export function recordHandover(store: ReviewerStore, key: string, now: Date): PullRecord {
  const record = store.pulls[key];
  if (record === undefined) throw new Error(`no reviewer record for pull request ${key}`);
  record.state = "reviewing";
  record.attempts += 1;
  record.updatedAt = now.toISOString();
  dayEntry(store, utcDay(now)).reviews += 1;
  return record;
}

/**
 * A review of `head`. Refused for any other head: the pull request moved
 * while the panel ran, and the gate reset the record for the new head.
 *
 * Not `final` is `review.ts run`'s automatic draft: recorded, but the head
 * stays `reviewing`, so the gate does not post it while the session is still
 * merging. `final` hands it to the gate. A session that ends without the
 * final step leaves the automatic draft, and the gate takes that one
 * (`recordFailure`).
 */
export function recordDraft(
  store: ReviewerStore,
  key: string,
  draft: Draft,
  mode: ReviewerMode,
  now: Date,
  options: { final: boolean } = { final: true },
): PullRecord {
  const record = store.pulls[key];
  if (record === undefined) throw new Error(`no reviewer record for pull request #${key}`);
  if (record.head !== draft.head) {
    throw new Error(`pull request #${key} is at ${record.head.slice(0, 7)} now, not ${draft.head.slice(0, 7)}; the draft is for a head that is gone`);
  }
  if (record.state === "posted" || record.state === "observed") {
    throw new Error(`pull request #${key} at ${record.head.slice(0, 7)} is already ${record.state}`);
  }
  record.draft = draft;
  record.mode = mode;
  if (options.final) record.state = "drafted";
  record.updatedAt = now.toISOString();
  return record;
}

/**
 * A session for this head ended without handing a review over: the automatic
 * draft when `run` recorded one (the merge step is a refinement, not a
 * requirement), else back to `seen` for another session, or `failed` past
 * the cap.
 */
export function recordFailure(store: ReviewerStore, key: string, now: Date): PullRecord {
  const record = store.pulls[key];
  if (record === undefined) throw new Error(`no reviewer record for pull request #${key}`);
  if (record.state === "reviewing" && record.draft !== null && record.draft.head === record.head) record.state = "drafted";
  // An older store's repeat review that came to nothing: the pull request had
  // its review, and `seen` would be handed over again in this same poll.
  else if (record.state === "reviewing" && (record.postedKeys ?? []).length > 0) record.state = "posted";
  else if (record.state === "reviewing") record.state = record.attempts >= MAX_ATTEMPTS ? "failed" : "seen";
  record.updatedAt = now.toISOString();
  return record;
}

/**
 * Take back every head whose session ended holding it: its lease lapsed, or
 * it is `holder`'s own — a gate runs only between its loop's iterations, so
 * its own lease on a head still `reviewing` is a session that is over.
 * {@link recordFailure} decides what each becomes, so one broken head cannot
 * eat every poll.
 */
export function reclaimEnded(store: ReviewerStore, holder: Holder, now: Date): void {
  for (const [key, record] of Object.entries(store.pulls)) {
    if (record.state !== "reviewing" || !pullFree(store.leases, key, holder, now.getTime())) continue;
    recordFailure(store, key, now);
    delete store.leases[key];
  }
}

export function recordPosted(store: ReviewerStore, key: string, posted: PostedReview, keys: readonly string[], mode: ReviewerMode): PullRecord {
  const record = store.pulls[key];
  if (record === undefined) throw new Error(`no reviewer record for pull request #${key}`);
  record.state = mode === "comment" ? "posted" : "observed";
  record.posted = posted;
  record.postedKeys = [...new Set([...record.postedKeys, ...keys])];
  record.updatedAt = posted.at;
  return record;
}

export function recordPostFailure(store: ReviewerStore, key: string, now: Date): PullRecord {
  const record = store.pulls[key];
  if (record === undefined) throw new Error(`no reviewer record for pull request #${key}`);
  record.postFailures += 1;
  if (record.postFailures >= MAX_POST_FAILURES) record.state = "failed";
  record.updatedAt = now.toISOString();
  return record;
}

/* --------------------------------------------------------------------------
 * Pull request leases: the sentinel's rules, copied for the reason
 * `sentinel/store.ts` copies the verifier's.
 * ----------------------------------------------------------------------- */

/** Who a lease would name. `run` and `loop` together are the owner. */
export interface Holder {
  run: string;
  loop: string;
  pid?: number;
  host?: string;
}

type Alive = (holder: { pid: number; host: string }) => boolean;

const thisHost = (): string => process.env.HOSTNAME ?? hostname();

/** `roles/role-leases.ts#holderAlive`, copied; change that and change this with it. */
function holderAlive(holder: { pid: number; host: string }): boolean {
  if (holder.host !== thisHost() && holder.host !== hostname()) return true;
  try { process.kill(holder.pid, 0); return true; } catch { return false; }
}

/** The SUPERVISOR's pid: the gate exits on handover, and the session is the supervisor's child. */
function supervisorPid(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.RALPH_SUPERVISOR_PID?.trim();
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : process.ppid || process.pid;
}

const holderOf = (holder: Holder): Required<Holder> => ({
  run: holder.run,
  loop: holder.loop,
  pid: holder.pid ?? supervisorPid(),
  host: holder.host ?? thisHost(),
});

/** Is `key` free for `holder` to take? Pure, so the gate can skip held ones before locking. */
export function pullFree(
  leases: Record<string, Lease>,
  key: string,
  holder: Holder,
  nowMs: number,
  alive: Alive = holderAlive,
): boolean {
  const lease = leases[key];
  if (lease === undefined) return true;
  if (lease.run === holder.run && lease.loop === holder.loop) return true;
  const expires = Date.parse(lease.expiresAt);
  if (Number.isFinite(expires) && expires <= nowMs) return true;
  return !alive({ pid: lease.pid, host: lease.host });
}

/** Take the lease on `key` inside the store's critical section; false when another holder has it. */
export function takeLease(
  store: ReviewerStore,
  key: string,
  holder: Holder,
  nowMs: number,
  options: { leaseSeconds?: number; alive?: Alive } = {},
): boolean {
  const who = holderOf(holder);
  if (!pullFree(store.leases, key, who, nowMs, options.alive ?? holderAlive)) return false;
  store.leases[key] = { ...who, expiresAt: new Date(nowMs + (options.leaseSeconds ?? PULL_LEASE_SECONDS) * 1000).toISOString() };
  return true;
}

export function releaseLease(store: ReviewerStore, key: string): void {
  delete store.leases[key];
}

/* --------------------------------------------------------------------------
 * The file and its lock.
 * ----------------------------------------------------------------------- */

export function storePathFromGit(cwd = process.cwd()): string {
  const out = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  const common = out.status === 0 ? out.stdout.trim() : "";
  return common ? join(common, STORE_RELATIVE_PATH) : join(resolve(cwd), ".ralph-reviewer-pulls.json");
}

export type Loaded = { kind: "ok"; store: ReviewerStore } | { kind: "missing" } | { kind: "unreadable"; why: string };

const isRecord = (value: unknown): boolean => typeof value === "object" && value !== null && !Array.isArray(value);

export function loadStore(path: string): Loaded {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { kind: "missing" };
  }
  if (raw.trim() === "") return { kind: "missing" };
  try {
    const value = JSON.parse(raw) as Partial<ReviewerStore>;
    if (value?.version !== REVIEWER_STORE_VERSION) {
      return { kind: "unreadable", why: `version ${JSON.stringify(value?.version)}, expected ${REVIEWER_STORE_VERSION}` };
    }
    if (!isRecord(value.pulls)) return { kind: "unreadable", why: "'pulls' is not an object" };
    if (value.leases !== undefined && !isRecord(value.leases)) return { kind: "unreadable", why: "'leases' is not an object" };
    if (value.days !== undefined && !isRecord(value.days)) return { kind: "unreadable", why: "'days' is not an object" };
    return {
      kind: "ok",
      store: { version: REVIEWER_STORE_VERSION, pulls: value.pulls as Record<string, PullRecord>, leases: value.leases ?? {}, days: value.days ?? {} },
    };
  } catch (error) {
    return { kind: "unreadable", why: `not JSON: ${(error as Error).message}` };
  }
}

/** The store, or an empty one when missing or unreadable — for reporting and the heartbeat's preview only. */
export function readStore(path: string): ReviewerStore {
  const loaded = loadStore(path);
  return loaded.kind === "ok" ? loaded.store : emptyStore();
}

/**
 * Read-modify-write under the store's lock. Keep the critical section short,
 * with no network inside it: every other gate waits for it. An unreadable
 * store throws: overwriting it would have every head reviewed again.
 */
export function withStore<T>(path: string, critical: (store: ReviewerStore) => T): Promise<T> {
  return changeLocked(path, () => {
    const loaded = loadStore(path);
    if (loaded.kind === "unreadable") {
      throw new Error(`the reviewer store at ${path} is unreadable (${loaded.why}); refusing to overwrite it — fix or move the file by hand`);
    }
    const store = loaded.kind === "ok" ? loaded.store : emptyStore();
    return { result: critical(store), store };
  });
}
