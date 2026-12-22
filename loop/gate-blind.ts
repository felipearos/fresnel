/**
 * Which loops on this host cannot read what their gate polls, and since when
 * (#634).
 *
 * A gate that cannot read its source waits and asks again, which is right for
 * a short outage. Nothing limited how long that went on in silence: on
 * 2026-12-11 a ci-doctor's gate answered "Buildkite could not be read" 127
 * times in ten and a half hours while its loop looked alive. The gate runner
 * notes every poll of a blocking wait here, and the poll that passes the limit
 * (`RALPH_GATE_BLIND_ALERT_SECONDS`) gets back the one alert to send. The loop
 * keeps waiting either way.
 *
 * The record is a file per host, not a variable in the gate, for two reasons:
 * a gate restarts in the middle of a wait (a secret re-read, an operator
 * command), and a lost network blinds every loop at once, which must page once.
 * Loops share an alert when their source and their cause are the same.
 *
 * Only a gap longer than a poll can explain ends a record without a readable
 * poll: a suspended host, a sleeping project or a dead loop made no polls in
 * that time, so nothing is known about it.
 *
 * `notePoll` works on a Store value alone: no file, no clock.
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** What a poll says when it could not read its source. */
export interface Unread {
  /** The service, as the operator knows it: `GitHub`, `Buildkite`, `Sentry`. */
  source: string;
  /**
   * The error as the reader gave it. It is only ever classified (`causeOf`),
   * never quoted, so a token or a private name in it reaches no message.
   */
  detail: string;
  /** The service throttled the read; `retryAfterSeconds` is null when it named no time. */
  throttled?: { retryAfterSeconds: number | null };
}

/** One loop's blindness. Times are epoch milliseconds. */
export interface BlindRecord {
  loop: string;
  /** From when the blindness counts: a throttle's own window is left out. */
  since: number;
  /** Which source, and why it cannot be read (`key`), from when that has been so. */
  source: string;
  key: string | null;
  keySince: number;
  /** The keys the operator has been told about, by this loop or by another. */
  told: string[];
  /** The throttle this loop is inside, until the reset it named first. */
  throttle: { until: number } | null;
  /** No poll by then means the loop stopped polling. */
  nextBy: number;
}

export interface Store {
  version: 1;
  loops: Record<string, BlindRecord>;
}

export interface Alert {
  key: string;
  source: string;
  cause: string;
  since: number;
  /** Every loop blind to this now, the one that raises it first. */
  loops: string[];
}

export interface Poll {
  /** The loop's worktree, which no two loops share. */
  id: string;
  loop: string;
  /** The project, for a cause that is one project's credential. */
  project: string;
  /** Null: the poll read its source, whatever it found there. "not-asked": it made no read. */
  unread: Unread | "not-asked" | null;
  now: number;
  /** How long the gate waits before it asks again. */
  waitSeconds: number;
  limitSeconds: number;
}

/** For a poll that failed before anything could say which service it was asking. */
export const UNNAMED_SOURCE = "the source it polls";

export const DEFAULT_LIMIT_SECONDS = 3600;

/** `RALPH_GATE_BLIND_ALERT_SECONDS`; anything but a positive whole number is the default. */
export function blindLimitSeconds(raw: string | undefined): number {
  return raw !== undefined && /^[1-9]\d*$/.test(raw.trim()) ? Number(raw.trim()) : DEFAULT_LIMIT_SECONDS;
}

/**
 * How late a poll may be before the loop counts as having stopped polling. A
 * poll is noted when it ends, so this must outlast the slowest one: the coder's
 * takes up to about 15 minutes with every read hung to its limit (#633), and
 * about 28 with the longest rate-limit budget in use.
 */
const LATE_MS = 30 * 60_000;

export const THROTTLED_CAUSE = "it still refuses reads as rate limited, past the reset it named";

/**
 * In order: a status the service answered with says more than the words around
 * it. Fixed phrases, because they are both the message and what decides that
 * two loops share one cause.
 */
const CAUSES: { cause: string; scope?: "login" | "project"; pattern: RegExp }[] = [
  {
    cause: "it refused the login",
    scope: "login",
    pattern: /\b(?:HTTP|status|answered|Buildkite) 401\b|refused the (?:api )?(?:key|token|credential)|invalid or revoked|bad credentials|unauthori[sz]ed|not logged in|gh auth login|authentication (?:failed|required)|invalid (?:api |auth )?token|token (?:is|has) (?:invalid|expired)/i,
  },
  { cause: "it refused access", scope: "project", pattern: /\b(?:HTTP|status|answered|Buildkite) 40[34]\b|forbidden|permission denied|resource not accessible|could not resolve to a/i },
  { cause: "there is no credential for it", scope: "project", pattern: /\bis not set\b|no credential|not connected|no token|missing token/i },
  { cause: "it answered with a server error", pattern: /\b(?:HTTP|status|answered|Buildkite) 5\d\d\b|bad gateway|service unavailable|server error|server misbehaving/i },
  {
    cause: "it could not be reached",
    pattern:
      /\b(?:get|post) "https?:\/\/[^"]+":|timed? ?out|timeout|deadline exceeded|error connecting|unable to connect|connection (?:refused|reset|closed)|could not be reached|certificate|getaddrinfo|could not resolve host|no such host|\bdns\b|unreachable|dial tcp|fetch failed|socket|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|aborted/i,
  },
];

const UNKNOWN_CAUSE = "the reason was not recognised; the supervisor log has it";

/**
 * Why a read failed, and who else that can be true for: every loop of the
 * host, this project's, or this loop alone. Sharing an alert too widely hides
 * a second fault behind the first.
 */
function causeOf(unread: Unread, poll: Poll): { cause: string; scope: string[] } {
  if (unread.throttled !== undefined) return { cause: THROTTLED_CAUSE, scope: [] };
  const found = CAUSES.find(({ pattern }) => pattern.test(unread.detail));
  const cause = found?.cause ?? UNKNOWN_CAUSE;
  if (unread.source === UNNAMED_SOURCE) return { cause, scope: [poll.id] };
  // A host has one GitHub login; every other credential, and what a login may
  // see, is a project's own.
  const own = found === undefined || found.scope === "project" || (found.scope === "login" && unread.source !== "GitHub");
  return { cause, scope: own ? [poll.project] : [] };
}

export const emptyStore = (): Store => ({ version: 1, loops: {} });

/** Note one poll, and return the alert the operator is owed, if any. */
export function notePoll(store: Store, poll: Poll): Alert | null {
  const { id, now, unread } = poll;
  for (const [key, record] of Object.entries(store.loops)) if (now > record.nextBy) delete store.loops[key];
  if (unread === null) {
    delete store.loops[id];
    return null;
  }

  const waitMs = poll.waitSeconds * 1000;
  const nextBy = now + waitMs + Math.max(waitMs, LATE_MS);
  if (unread === "not-asked") {
    // Still polling, still not known to read again.
    const known = store.loops[id];
    if (known !== undefined) known.nextBy = Math.max(known.nextBy, nextBy);
    return null;
  }

  // A gate that names another source got past the one before it, so that
  // episode is over: its time is not this source's, and what was told about it
  // must not silence its next outage.
  if (store.loops[id] !== undefined && store.loops[id].source !== unread.source) delete store.loops[id];
  const mine: BlindRecord = (store.loops[id] ??= {
    loop: poll.loop, source: unread.source, since: now, key: null, keySince: now, told: [], throttle: null, nextBy: now,
  });
  mine.nextBy = nextBy;

  /** Leave time out of the count, or put it back. */
  const shift = (ms: number): void => {
    mine.since += ms;
    mine.keySince += ms;
  };
  if (unread.throttled !== undefined) {
    if (mine.throttle === null) {
      // Its first named reset is the one it is held to: a service that names a
      // new one on every poll would otherwise never count.
      const until = now + (unread.throttled.retryAfterSeconds ?? poll.waitSeconds) * 1000;
      mine.throttle = { until };
      mine.nextBy = Math.max(mine.nextBy, until + LATE_MS);
      shift(until - now);
    }
    if (now < mine.throttle.until) return null;
  } else if (mine.throttle !== null) {
    if (now < mine.throttle.until) shift(now - mine.throttle.until);
    mine.throttle = null;
  }

  const { cause, scope } = causeOf(unread, poll);
  const key = [unread.source, cause, ...scope].join("|");
  if (mine.key !== key) {
    // The first cause has held since the blindness began.
    mine.keySince = mine.key === null ? mine.since : now;
    mine.key = key;
  }
  if (mine.told.includes(key)) return null;
  const others = Object.entries(store.loops).filter(([other]) => other !== id).map(([, record]) => record);
  // Blind to it now, not only once: one that has moved on to another cause no
  // longer speaks for this one.
  if (others.some((record) => record.key === key && record.told.includes(key))) {
    mine.told.push(key);
    return null;
  }
  // Before the first alert every unreadable poll counts, whatever its cause, or
  // an outage that alternates between two would never be told. After it, only a
  // cause that has itself held for the limit is news.
  const from = mine.told.length === 0 ? mine.since : mine.keySince;
  if (now - from < poll.limitSeconds * 1000) return null;
  const same = others.filter((record) => record.key === key);
  // Marked on all of them, so the one that raised it may recover first without
  // the rest raising it again.
  for (const record of [mine, ...same]) if (!record.told.includes(key)) record.told.push(key);
  return { key, source: unread.source, cause, since: from, loops: [poll.loop, ...same.map((record) => record.loop)] };
}

/* --------------------------------------------------------------------------
 * The file and its lock.
 * ----------------------------------------------------------------------- */

/** Beside the runner usage-limit marks, which are per host for the same reason. */
export function blindStorePath(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "ralph", "gate-blind.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isRecord(value: unknown): value is BlindRecord {
  if (!isObject(value)) return false;
  const { loop, source, since, key, keySince, told, throttle, nextBy } = value;
  return typeof loop === "string" && typeof source === "string" && [since, keySince, nextBy].every(Number.isFinite)
    && (key === null || typeof key === "string")
    && Array.isArray(told) && told.every((entry) => typeof entry === "string")
    && (throttle === null || (isObject(throttle) && Number.isFinite(throttle.until)));
}

/** A missing or damaged file, or record, is no record: the count starts again. */
export function readStore(path: string): Store {
  const store = emptyStore();
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(value) || value.version !== 1 || !isObject(value.loops)) return store;
    for (const [id, record] of Object.entries(value.loops)) if (isRecord(record)) store.loops[id] = record;
  } catch {
    // Nothing recorded yet, or nothing readable: the next write repairs it.
  }
  return store;
}

const LOCK_TRIES = 100;
const LOCK_STALE_MS = 30_000;

/**
 * Note one poll in the file, under a lock file, since the loops of a host poll
 * at the same time. Throws when it cannot; the runner logs that and waits on.
 */
export async function notePollInFile(path: string, poll: Poll): Promise<Alert | null> {
  // The usual poll: it did not fail, and nothing is recorded about it.
  if ((poll.unread === null || poll.unread === "not-asked") && readStore(path).loops[poll.id] === undefined) return null;
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  for (let attempt = 0; ; attempt++) {
    let fd: number;
    try {
      fd = openSync(lock, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= LOCK_TRIES) throw error;
      try {
        // Held for milliseconds, so an old one is a process that died in it.
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch {
        // Released in between.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    try {
      const store = readStore(path);
      const alert = notePoll(store, poll);
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
      renameSync(temp, path);
      return alert;
    } finally {
      closeSync(fd);
      try {
        unlinkSync(lock);
      } catch {
        // Broken as stale by another loop.
      }
    }
  }
}
