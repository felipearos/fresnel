/**
 * The one way to run `gh` from TypeScript: `gh`, and `ghSync` for a caller that
 * cannot await. Both always end, never throw, and say whether the call worked,
 * failed, or was ended by this side, and whether GitHub throttled it (#1251).
 *
 * `ghText` is the same call for a caller that wants the text or a throw: the
 * tracker, and what builds on it.
 *
 * It must not reach the frontier, which imports it: `command.test.ts` pins that.
 */
import { classifyRateLimit, parseIncluded, type RateLimitSignal } from "../frontier/github-rate-limit";
import {
  boundedRun,
  boundedRunSync,
  isStopped,
  stoppedReason,
  type BoundedRun,
  type BoundedRunOptions,
  type RunEnd,
  type Stopped,
} from "../loop/bounded-run";

/** A failed command, with what it printed: `gh api --include` puts the headers there. */
export class CommandError extends Error {
  constructor(
    message: string,
    readonly stdout: string,
  ) {
    super(message);
  }
}

/**
 * A call this side ended. Its own class because a write may have landed and a
 * read must not be asked again at once, which a caller that goes on after an
 * ordinary failure has to tell apart.
 */
export class CommandStoppedError extends CommandError {}

/** How long a call may take before it is ended: a `gh` that never answers must not hold a gate for ever (#1250). */
export const COMMAND_TIMEOUT_MS = 120_000;

/** What a gate gives each call of its own: a poll makes several, and Stop is heard only between polls. */
export const GATE_CALL_TIMEOUT_MS = 60_000;

/** The most one stream may print. Sized for a whole backlog's issues with their bodies in one answer. */
const COMMAND_MAX_BYTES = 64 * 1024 * 1024;

/**
 * For the reads that page through a whole backlog with its bodies in one call.
 * Kept well under the limit the coder's gate puts on a whole frontier run
 * (`probeLimits`), so a slow read fails with its own reason and not the gate's.
 */
export const BACKLOG_READ_TIMEOUT_MS = 240_000;

export interface CommandLimits {
  timeoutMs?: number;
  /** How long the command gets to end after SIGTERM before SIGKILL. */
  graceMs?: number;
}

export interface GhOptions extends CommandLimits {
  cwd?: string;
  /** The child's whole environment; this process's when left out. */
  env?: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed. */
  input?: string;
  /** The most one stream may print before the call is ended. */
  maxBytes?: number;
}

/** What one `gh` call came to. */
export interface GhRun {
  /** `unknown`: this side ended the call, so a write may have landed. Repeat it only when it sets a state. */
  outcome: "ok" | "failed" | "unknown";
  /** As printed; empty when `unknown`. */
  stdout: string;
  /** Null exactly when `ok`. */
  reason: string | null;
  /** Set when GitHub refused the call for its rate limit. */
  throttle: RateLimitSignal | null;
}

/** `gh` as the tracker and the frontier call it; a call may ask for another limit. */
export type GhCall = (args: string[], limits?: CommandLimits) => Promise<string>;

/**
 * The failure of a call this side ended. It names the binary and its first two
 * args, and quotes neither the rest of the argv nor what was printed so far.
 * Callers read a failure with `classifyRateLimit`, and an issue body that says
 * "rate limit exceeded" would make a timeout read as a throttle, which is
 * retried. The call may have been a write that landed, so it must not be
 * repeated.
 */
export const stoppedMessage = (bin: string, args: readonly string[], end: Stopped): string =>
  `${[bin, ...args.slice(0, 2)].join(" ")} failed: ${stoppedReason(end)}; if it was a write, it may have landed`;

/** Why a command that printed nothing on stderr failed. */
function silentReason(end: Exclude<RunEnd, Stopped>): string {
  if (end.how === "not-started") return end.message;
  return end.code === null ? `killed by ${end.signal}` : `exited with status ${end.code}`;
}

/**
 * The line that shows the throttle in a body, for a failure with nothing on
 * stderr. A pretty-printed JSON body opens with "{", which would hide the
 * throttle from a caller that classifies the reason.
 */
function throttleLine(body: string): string {
  const lines = body.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.find((line) => classifyRateLimit(line) !== null) ?? lines[0] ?? "";
}

/** What a finished run means: the one reading both forms share. */
function readRun(args: readonly string[], { stdout, stderr, end }: BoundedRun): GhRun {
  if (isStopped(end)) {
    // Nothing it printed: a partial answer must not be read, least of all as a throttle.
    return { outcome: "unknown", stdout: "", reason: stoppedMessage("gh", args, end), throttle: null };
  }
  if (end.how === "exited" && end.code === 0) return { outcome: "ok", stdout, reason: null, throttle: null };
  const printed = stdout === "" ? null : parseIncluded(stdout);
  // GitHub's reason is on stderr. The body is read for one only when stderr has
  // none, or when the headers show a refusal: the body of a partial GraphQL
  // answer (HTTP 200) or of a job log holds other people's words, which may
  // speak of a rate limit without there being one (#1252).
  const bodyIsReason = stderr.trim() === "" || (printed?.status ?? 0) >= 400;
  const response = printed === null || bodyIsReason ? printed : { ...printed, body: "" };
  const throttle = classifyRateLimit(stderr, response);
  const shown = throttle === null ? "" : throttleLine(response?.body ?? "");
  return { outcome: "failed", stdout, reason: stderr.trim() || shown || silentReason(end), throttle };
}

const bounded = ({ timeoutMs = COMMAND_TIMEOUT_MS, maxBytes = COMMAND_MAX_BYTES, ...rest }: GhOptions): BoundedRunOptions => ({
  timeoutMs,
  maxBytes,
  ...rest,
});

/** Runs `gh`. Never rejects: the outcome says whether it worked, failed, or was ended by this side. */
export const gh = async (args: string[], options: GhOptions = {}): Promise<GhRun> =>
  readRun(args, await boundedRun("gh", args, bounded(options)));

/** `gh` for a caller that cannot await. Never throws. It blocks, and ends a late call with SIGKILL at once. */
export const ghSync = (args: string[], options: GhOptions = {}): GhRun =>
  readRun(args, boundedRunSync("gh", args, bounded(options)));

/**
 * How a failed call reads. The first three args name it without dragging in an
 * issue body passed as `--body`: behind one, a caller that prints the first
 * line would lose the reason, and one that classifies the message could read a
 * throttle out of somebody's words.
 */
export const ghFailure = (args: readonly string[], reason: string): string => `gh ${args.slice(0, 3).join(" ")} failed: ${reason}`;

/** The failure of a call that is not `ok`, named once: the reason of one this side ended names it already. */
export const ghProblem = (args: readonly string[], { outcome, reason }: GhRun): string =>
  outcome === "unknown" ? (reason ?? "") : ghFailure(args, reason ?? "");

/**
 * `gh` for a caller that wants stdout or a throw, as a tracker does. It rejects
 * with a `CommandError`, which keeps the stdout a rate-limit classifier reads,
 * or a `CommandStoppedError` when this side ended the call. The limits one call
 * asks for win over `options`.
 */
export const ghText = (options: GhOptions = {}): GhCall => async (args, limits) => {
  const run = await gh(args, { ...options, ...limits });
  if (run.outcome === "ok") return run.stdout;
  if (run.outcome === "unknown") throw new CommandStoppedError(ghProblem(args, run), "");
  throw new CommandError(ghProblem(args, run), run.stdout);
};
