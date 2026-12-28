/**
 * Running a tracker's CLI (`gh`) from TypeScript. Moved out of
 * `frontier/next-tasks.ts` so the GitHub adapter and the frontier share one
 * runner and one failure shape.
 */
import { execFile } from "node:child_process";

import { boundedRun, isStopped, stoppedReason, type RunEnd, type Stopped } from "../loop/bounded-run";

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
 * One binary, one convention: the failing command in the message, so a caller
 * reading a stack knows which invocation produced it. The output cap is
 * `boundedRun`'s 32 MB, sized for the full issue list with bodies.
 */
export async function run(
  bin: string,
  args: string[],
  { timeoutMs = COMMAND_TIMEOUT_MS, graceMs }: CommandLimits = {},
): Promise<string> {
  const { stdout, stderr, end } = await boundedRun(bin, args, { timeoutMs, graceMs });
  if (isStopped(end)) throw new CommandStoppedError(stoppedMessage(bin, args, end), "");
  if (end.how === "exited" && end.code === 0) return stdout;
  throw new CommandError(`${bin} ${args.join(" ")} failed: ${stderr || silentReason(end)}`, stdout);
}

const firstLine = (text: string): string => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";

/**
 * A bounded `gh` run in the project: a hung call fails the poll rather than
 * hanging it. It rejects on a failure, as the tracker adapter expects of its
 * runner, with the stdout its rate-limit classifier reads, and takes stdin
 * when given (the reviewer posts its review body through it). The verifier's,
 * the sentinel's and the reviewer's gates share it (#314).
 */
export function boundedGh(root: string, timeoutMs = 60_000): (args: string[], input?: string) => Promise<string> {
  return (args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile("gh", args, { cwd: root, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        // The reviewer's message shape, kept for all three gates: the first
        // three args name the call without dragging in an issue body passed as
        // `--body`, and gh's first non-blank stderr line is the reason a
        // caller's own `firstLine` would otherwise lose behind that body.
        if (error) reject(new CommandError(`gh ${args.slice(0, 3).join(" ")} failed: ${firstLine(String(stderr)) || error.message}`, String(stdout)));
        else resolve(String(stdout));
      });
      if (input !== undefined) child.stdin?.end(input);
      else child.stdin?.end();
    });
}

/**
 * `boundedGh` as a tracker's `gh`. Not `boundedGh` itself: its second argument
 * is stdin, where a tracker passes the limit one call asks for. It keeps what
 * `boundedGh` does at the limit: SIGTERM alone, until #1251 moves both onto
 * `boundedRun`.
 */
export const boundedTrackerGh = (root: string): GhCall => (args, limits) => boundedGh(root, limits?.timeoutMs)(args);
