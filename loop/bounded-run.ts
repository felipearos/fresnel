/**
 * One run of a command that always ends, whatever the child does with its
 * signals and its pipes: a gate waits on it with nobody watching (#633, #1250).
 *
 * It says how the run ended and leaves the wording to the caller: a probe
 * redacts its reason, a tracker call keeps what `gh` printed.
 *
 * Two forms, one result: `boundedRun`, and `boundedRunSync` for a caller that
 * cannot await.
 *
 * It imports only node builtins. `tracker/command.ts` runs on it, and importing
 * `probe-run.ts` there instead would close an import cycle through the frontier.
 */
import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from "node:child_process";

export interface BoundedRunOptions {
  timeoutMs: number;
  /** How long a child gets to end after SIGTERM before SIGKILL. The synchronous form sends SIGKILL at once. */
  graceMs?: number;
  /** The most one stream may print. */
  maxBytes?: number;
  cwd?: string;
  /** The child's whole environment, as `spawn` takes it; this process's when left out. */
  env?: NodeJS.ProcessEnv;
  /** Written to the child's stdin, which is then closed. Without it stdin is empty. */
  input?: string;
}

/** This side ended the run, so what the child did or printed is not its answer. */
export type Stopped = { how: "timed-out"; timeoutMs: number } | { how: "printed-too-much"; maxBytes: number };

export type RunEnd =
  | { how: "exited"; code: number | null; signal: NodeJS.Signals | null }
  | { how: "not-started"; message: string }
  | Stopped;

export interface BoundedRun {
  stdout: string;
  stderr: string;
  end: RunEnd;
}

/** Whether this side ended the run: the child may have done its work all the same. */
export const isStopped = (end: RunEnd): end is Stopped => end.how === "timed-out" || end.how === "printed-too-much";

const DEFAULT_GRACE_MS = 5000;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

const duration = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${ms / 1000}s`);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Why this side ended the run, to follow the command's name. */
export const stoppedReason = (end: Stopped): string =>
  end.how === "timed-out"
    ? `timed out after ${duration(end.timeoutMs)}`
    : `printed more than ${end.maxBytes / 1024 / 1024} MB`;

/** Runs `command` for at most `timeoutMs` plus `graceMs`. Never rejects. */
export function boundedRun(
  command: string,
  args: string[],
  { timeoutMs, graceMs = DEFAULT_GRACE_MS, maxBytes = DEFAULT_MAX_BYTES, cwd, env, input }: BoundedRunOptions,
): Promise<BoundedRun> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    /** Set once this side ends the run; it outranks whatever the child then reports. */
    let stopped: Stopped | null = null;
    let timeout: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;

    const settle = (end: RunEnd): void => {
      clearTimeout(timeout);
      clearTimeout(grace);
      resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), end });
    };

    let running: ChildProcess;
    try {
      running = spawn(command, args, { cwd, env, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (error) {
      settle({ how: "not-started", message: messageOf(error) });
      return;
    }
    // Before anything touches the streams: out of file descriptors, spawn gives a
    // child without them and says why in an event, which nobody hearing it
    // would turn into an uncaught exception.
    running.on("error", (error) => settle(stopped ?? { how: "not-started", message: messageOf(error) }));
    running.on("close", (code, signal) => settle(stopped ?? { how: "exited", code, signal }));

    const stop = (end: Stopped): void => {
      if (stopped !== null) return;
      stopped = end;
      clearTimeout(timeout);
      running.kill("SIGTERM");
      grace = setTimeout(() => {
        running.kill("SIGKILL");
        // A grandchild can hold the pipes open for good, so `close` is not
        // waited for, and nothing of the child may keep this process alive.
        running.stdin?.destroy();
        running.stdout?.destroy();
        running.stderr?.destroy();
        running.unref();
        settle(end);
      }, graceMs);
    };

    const collect = (chunks: Buffer[]) => {
      let size = 0;
      return (chunk: Buffer): void => {
        size += chunk.length;
        if (size > maxBytes) stop({ how: "printed-too-much", maxBytes });
        else chunks.push(chunk);
      };
    };
    running.stdout?.on("data", collect(stdout));
    running.stderr?.on("data", collect(stderr));
    // A child may exit without reading its input. Its exit is the answer, and an
    // EPIPE nobody hears would be an uncaught exception.
    running.stdin?.on("error", () => {});
    running.stdin?.end(input);
    timeout = setTimeout(() => stop({ how: "timed-out", timeoutMs }), timeoutMs);
  });
}

/** How a synchronous run ended. The error is read first: a grandchild holding the pipes gives status 0 and ETIMEDOUT. */
function syncEnd({ error, status, signal }: SpawnSyncReturns<Buffer>, timeoutMs: number, maxBytes: number): RunEnd {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ETIMEDOUT") return { how: "timed-out", timeoutMs };
  if (code === "ENOBUFS") return { how: "printed-too-much", maxBytes };
  // Node reports EPIPE for a child that ran and did not read its input; Bun does not.
  const ranUnread = code === "EPIPE" && (status !== null || signal !== null);
  if (error && !ranUnread) return { how: "not-started", message: messageOf(error) };
  return { how: "exited", code: status, signal };
}

/**
 * `boundedRun` for a caller that cannot await. Never throws. It blocks, so no
 * timer can follow a SIGTERM up: the child is killed at the limit, without grace.
 */
export function boundedRunSync(
  command: string,
  args: string[],
  { timeoutMs, maxBytes = DEFAULT_MAX_BYTES, cwd, env, input }: BoundedRunOptions,
): BoundedRun {
  try {
    const ran = spawnSync(command, args, {
      cwd,
      env,
      input,
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: maxBytes,
    });
    // A command that did not start has no streams, whatever the types say.
    const text = (stream: Buffer | null | undefined): string => stream?.toString("utf8") ?? "";
    return { stdout: text(ran.stdout), stderr: text(ran.stderr), end: syncEnd(ran, timeoutMs, maxBytes) };
  } catch (error) {
    // spawnSync throws on a NUL in an argument.
    return { stdout: "", stderr: "", end: { how: "not-started", message: messageOf(error) } };
  }
}
