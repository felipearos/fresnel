/**
 * Runs one of a project's gates (`gates` in `.ralph/config.json`) from the
 * Settings page's Run button (#690), in the project's main checkout.
 *
 * Asynchronous by design: the dashboard's Bun server has `idleTimeout: 255`,
 * the most Bun allows, and a project's full test gate can take longer than
 * that on a loaded host. So `start` returns the run's view at once and the
 * page polls `current` for its state; no HTTP request waits on the gate.
 *
 * One run per project at a time, and a second start is refused, not queued:
 * a queued run would start minutes later, unseen, against whatever the
 * checkout then holds, and two test gates at once double the host's load.
 *
 * The gate runs in its own process group (`detached`), and the time limit
 * kills that whole group: a gate like `bun run test` spawns many children,
 * and killing only `bash` would leave them running on the host. A timeout is
 * its own outcome, never a pass or a fail, even when the killed process then
 * reports a non-zero code.
 *
 * Only the output's tail is kept (a ring of lines plus the partial last
 * line), so a chatty gate cannot grow the dashboard's memory.
 *
 * Run all (`startAll`) runs every saved gate in the config's order as one run
 * that holds the project's slot for its whole length, and stops at the first
 * gate that does not pass: a loop's work is not handed off past a red gate,
 * so a later gate's verdict would answer a question nobody asks. The run's
 * `sequence` says where each gate stands. Stop (`stop`) ends the run in flight
 * the way the limit does, killing the gate's whole process group, and settles
 * it `stopped`, its own outcome like `timeout`.
 */
import { spawn } from "node:child_process";
import type { GateRunState, GateRunStepState, GateRunStepView, GateRunView } from "./contracts";

export type { GateRunState, GateRunStepState, GateRunStepView, GateRunView };

export type GateSpec = { name: string; command: string };

/** A run started: its view now, and a promise of its view once it has settled. */
export type GateRunStarted = { started: true; view: GateRunView; done: Promise<GateRunView> };

/** A start refused because a run is in flight for the same key, or there was nothing to run. */
export type GateRunRefused = { started: false; running: { gate: string; startedAt: string } | null; reason: string };

export type GateRunner = {
  start(key: string, cwd: string, gate: GateSpec): GateRunStarted | GateRunRefused;
  /** Every gate of `gates`, in order, as one run that stops at the first gate that does not pass. */
  startAll(key: string, cwd: string, gates: readonly GateSpec[]): GateRunStarted | GateRunRefused;
  /**
   * Stop the run in flight for `key`, and answer once it has settled: its
   * final view, and whether the stop is what ended it. A gate that had
   * already exited, or a Run all past its last gate, settles as it would
   * have, and `stopped` is false; so is a key with nothing in flight.
   */
  stop(key: string): Promise<{ stopped: boolean; run: GateRunView | null }>;
  current(key: string): GateRunView | null;
};

export type GateRunnerOptions = {
  limitMs?: number;
  tailLines?: number;
  now?: () => number;
  /** Grace between the group's SIGTERM and SIGKILL on timeout or stop. */
  killGraceMs?: number;
  /** The run's environment; `process.env` by default. Worktree setup adds the main checkout's path to it. */
  env?: NodeJS.ProcessEnv;
};

const DEFAULT_LIMIT_MS = 20 * 60 * 1000;
const DEFAULT_TAIL_LINES = 40;
const DEFAULT_KILL_GRACE_MS = 2000;
/** A partial line longer than this is cut, so one newline-free stream cannot grow without bound. */
const MAX_PARTIAL_CHARS = 64 * 1024;

// CSI sequences (colours, cursor moves) and OSC sequences (titles, links).
// oxlint-disable-next-line no-control-regex -- ANSI escapes start with ESC, a control character by definition
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export const stripAnsi = (text: string): string => text.replace(ANSI, "");

/**
 * The last `limit` lines of a run's output, in arrival order, plus each
 * stream's unfinished last line: a partial stdout line followed by a stderr
 * chunk must not be glued into one line.
 */
class Tail {
  private lines: string[] = [];
  private partial: Record<"out" | "err", string> = { out: "", err: "" };
  private dropped = false;

  constructor(private readonly limit: number) {}

  push(stream: "out" | "err", chunk: string): void {
    const parts = (this.partial[stream] + chunk).split("\n");
    let rest = parts.pop() ?? "";
    if (rest.length > MAX_PARTIAL_CHARS) rest = rest.slice(-MAX_PARTIAL_CHARS);
    this.partial[stream] = rest;
    for (const line of parts) this.lines.push(line.replace(/\r$/, ""));
    if (this.lines.length > this.limit) {
      this.lines.splice(0, this.lines.length - this.limit);
      this.dropped = true;
    }
  }

  view(): { output: string; truncated: boolean } {
    const partials = [this.partial.out, this.partial.err].filter((line) => line !== "");
    const lines = [...this.lines, ...partials];
    const kept = lines.slice(-this.limit);
    const truncated = this.dropped || kept.length < lines.length;
    return { output: stripAnsi(kept.join("\n")), truncated };
  }
}

/** How one gate's process ended. */
type GateOutcome = { state: Exclude<GateRunState, "running">; exitCode: number | null; error: string | null };

/** One gate's process in flight: its outcome to come, and a way to stop it. */
type GateProcess = { outcome: Promise<GateOutcome>; stop(): void };

/** A signal to the whole group; a group already gone is not an error. */
const signalGroup = (pid: number | undefined, signal: NodeJS.Signals): void => {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: the group has exited.
  }
};

/**
 * Run one gate under `bash -c` in its own process group, its output into
 * `tail`. The limit and a stop both end it the same way: SIGTERM to the group,
 * SIGKILL past the grace, settled then whether or not the pipes closed.
 */
function runGate(
  cwd: string,
  gate: GateSpec,
  tail: Tail,
  options: { env: NodeJS.ProcessEnv; limitMs: number; killGraceMs: number },
): GateProcess {
  let ending: "timeout" | "stopped" | null = null;
  let endGroup: (why: "timeout" | "stopped") => void = (why) => {
    // Before the spawn has run, a stop is only remembered.
    ending ??= why;
  };
  const outcome = new Promise<GateOutcome>((resolve) => {
    let settled = false;
    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let closeGrace: ReturnType<typeof setTimeout> | undefined;
    let child: ReturnType<typeof spawn> | undefined;

    const settle = (result: GateOutcome): void => {
      if (settled) return;
      settled = true;
      // Every timer goes with the run: a group kill fired after it settled
      // could reach an unrelated group that has since taken the pid.
      clearTimeout(limitTimer);
      clearTimeout(killTimer);
      clearTimeout(closeGrace);
      // Nothing more is read: a process that left the group (`setsid`, a
      // detached helper) may hold the pipes open for good, and must not hold
      // the run, or the project's Run, with it.
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      resolve(result);
    };

    // How the gate ends once it has exited (or the limit or a stop has passed).
    const finish = (): void => {
      // A gate that shrugged off the stop and passed anyway passed: the stop
      // did not end it. (A timeout stays a timeout whatever the gate says.)
      if (ending === "stopped" && exited?.code === 0) settle({ state: "passed", exitCode: 0, error: null });
      else if (ending !== null) settle({ state: ending, exitCode: null, error: null });
      else if (exited?.code === 0) settle({ state: "passed", exitCode: 0, error: null });
      else settle({ state: "failed", exitCode: exited?.signal ? null : (exited?.code ?? null), error: null });
    };

    try {
      child = spawn("bash", ["-c", gate.command], {
        cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
    } catch (caught) {
      settle({ state: "failed", exitCode: null, error: `could not start gate '${gate.name}': ${caught instanceof Error ? caught.message : String(caught)}` });
      return;
    }
    const spawned = child;

    // Decoded per stream, so a multibyte character split across two reads
    // (vitest's check marks) is not turned into replacement characters.
    spawned.stdout?.setEncoding("utf8");
    spawned.stderr?.setEncoding("utf8");
    spawned.stdout?.on("data", (chunk: string) => tail.push("out", chunk));
    spawned.stderr?.on("data", (chunk: string) => tail.push("err", chunk));

    spawned.on("error", (caught) => {
      // A spawn failure (missing cwd, no bash) emits `error` and no `close`
      // with a code; a kill failure after spawn also lands here and is not fatal.
      if (spawned.pid === undefined) settle({ state: "failed", exitCode: null, error: `could not start gate '${gate.name}': ${caught.message}` });
    });

    spawned.on("exit", (code, signal) => {
      exited = { code, signal };
      // Children left in the group (a backgrounded `&`) die with the gate.
      signalGroup(spawned.pid, "SIGKILL");
      // `close` waits for the pipes, so the tail holds the last output; but
      // a process outside the group can hold them open forever, so the run
      // settles a short grace after the exit whether or not they close.
      if (!settled) closeGrace = setTimeout(finish, options.killGraceMs);
    });
    spawned.on("close", finish);

    endGroup = (why) => {
      // A gate that has exited ends on its own exit: a stop that lands in the
      // grace before `close` must not turn a pass into a stop.
      if (settled || ending !== null || exited !== null) return;
      ending = why;
      clearTimeout(limitTimer);
      signalGroup(spawned.pid, "SIGTERM");
      // The limit bounds the run itself, not only the gate: past the grace
      // the group is killed and the run settles, closed pipes or not.
      killTimer = setTimeout(() => {
        signalGroup(spawned.pid, "SIGKILL");
        finish();
      }, options.killGraceMs);
    };
    // A stop that came before the spawn ends the group now.
    if (ending !== null) {
      const why = ending;
      ending = null;
      endGroup(why);
    }
    limitTimer = setTimeout(() => endGroup("timeout"), options.limitMs);
  });
  return { outcome, stop: () => endGroup("stopped") };
}

export function createGateRunner(options: GateRunnerOptions = {}): GateRunner {
  const limitMs = options.limitMs ?? DEFAULT_LIMIT_MS;
  const tailLines = Math.max(1, options.tailLines ?? DEFAULT_TAIL_LINES);
  const now = options.now ?? Date.now;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const env = options.env ?? process.env;

  const running = new Map<string, { view: () => GateRunView; stop: () => void; done: Promise<GateRunView> }>();
  const finished = new Map<string, GateRunView>();

  /** The refusal while `key` holds a run; null when its slot is free. */
  const busy = (key: string): GateRunRefused | null => {
    const inFlight = running.get(key);
    if (inFlight === undefined) return null;
    const view = inFlight.view();
    return {
      started: false,
      running: { gate: view.gate, startedAt: view.startedAt },
      reason: `gate '${view.gate}' is already running for this project (started ${view.startedAt}); wait for it to finish`,
    };
  };

  /**
   * Run `gates` in order as one run under `key`, stopping at the first that
   * does not pass. `all` says whether the view carries the sequence: a single
   * Run's view stays the shape it always had.
   */
  const launch = (key: string, cwd: string, gates: readonly GateSpec[], all: boolean): GateRunStarted => {
    const startedMs = now();
    const startedAt = new Date(startedMs).toISOString();
    const tail = new Tail(tailLines);
    const steps: GateRunStepView[] = gates.map((gate) => ({ gate: gate.name, command: gate.command, state: "queued", startedAt: null, durationMs: null, exitCode: null }));
    let at = 0;
    let current: GateProcess | null = null;
    let stopped = false;

    const sequence = (): { sequence?: GateRunStepView[] } => (all ? { sequence: steps.map((step) => ({ ...step })) } : {});
    const gateAt = (): GateSpec => gates[Math.min(at, gates.length - 1)]!;
    const live = (): GateRunView => ({
      gate: gateAt().name,
      command: gateAt().command,
      startedAt,
      limitMs,
      state: "running",
      durationMs: null,
      exitCode: null,
      ...tail.view(),
      error: null,
      ...sequence(),
    });
    // Assigned below, before anything can ask: the run's promise needs the handle to release its slot.
    let settledRun: Promise<GateRunView>;
    const handle = {
      view: live,
      stop: () => {
        stopped = true;
        current?.stop();
      },
      get done(): Promise<GateRunView> {
        return settledRun;
      },
    };
    running.set(key, handle);

    const done = (async (): Promise<GateRunView> => {
      let last: GateOutcome = { state: "passed", exitCode: 0, error: null };
      for (; at < gates.length; at++) {
        const gate = gates[at]!;
        const step = steps[at]!;
        if (stopped) {
          last = { state: "stopped", exitCode: null, error: null };
          break;
        }
        // Run all says which gate each stretch of the tail belongs to.
        if (all) tail.push("out", `--- ${gate.name}: ${gate.command}\n`);
        step.state = "running";
        const gateStartMs = now();
        step.startedAt = new Date(gateStartMs).toISOString();
        current = runGate(cwd, gate, tail, { env, limitMs, killGraceMs });
        if (stopped) current.stop();
        last = await current.outcome;
        current = null;
        step.state = last.state;
        step.durationMs = now() - gateStartMs;
        step.exitCode = last.exitCode;
        if (last.state !== "passed") break;
      }
      // Gates never reached are skipped, not queued: the run is over.
      for (const step of steps) if (step.state === "queued") step.state = "skipped";
      const view: GateRunView = {
        gate: gateAt().name,
        command: gateAt().command,
        startedAt,
        limitMs,
        state: last.state,
        durationMs: now() - startedMs,
        exitCode: last.exitCode,
        ...tail.view(),
        error: last.error,
        ...sequence(),
      };
      finished.set(key, view);
      // Released on every path, so the next start for this key succeeds.
      if (running.get(key) === handle) running.delete(key);
      return view;
    })();
    settledRun = done;

    return { started: true, view: live(), done };
  };

  const start = (key: string, cwd: string, gate: GateSpec): GateRunStarted | GateRunRefused => busy(key) ?? launch(key, cwd, [gate], false);

  const startAll = (key: string, cwd: string, gates: readonly GateSpec[]): GateRunStarted | GateRunRefused => {
    const refused = busy(key);
    if (refused !== null) return refused;
    if (gates.length === 0) return { started: false, running: null, reason: "the config has no gates to run" };
    return launch(key, cwd, gates, true);
  };

  const stop = async (key: string): Promise<{ stopped: boolean; run: GateRunView | null }> => {
    const inFlight = running.get(key);
    if (inFlight === undefined) return { stopped: false, run: finished.get(key) ?? null };
    inFlight.stop();
    // Bounded: the stop kills the group past the grace, and the run settles then, pipes or not.
    const run = await inFlight.done;
    return { stopped: run.state === "stopped", run };
  };

  const current = (key: string): GateRunView | null => running.get(key)?.view() ?? finished.get(key) ?? null;

  return { start, startAll, stop, current };
}
