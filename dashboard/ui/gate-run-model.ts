/**
 * The Settings page's gate Run (#690), as the page draws it: a run's state
 * label and tone, its duration and exit code in words, whether a Run button
 * is offered and why not, and whether the page keeps polling. Pure, so every
 * state the server can answer is tested without React.
 */
import type { GateRunStepState, GateRunStepView, GateRunView } from "../contracts";

/** The shell's tone words; kept as a local union so this module stays free of React. */
export type GateRunTone = "good" | "warn" | "bad" | "info";

/** How often the page re-reads a run in flight. */
export const GATE_RUN_POLL_MS = 2000;

// A timeout is its own outcome: the command never answered, which says
// something different from a command that answered "no", so it is worded and
// coloured apart from a failure. A stop is the operator's, never the gate's.
const STATUS: Record<GateRunStepState, { label: string; tone: GateRunTone }> = {
  running: { label: "Running", tone: "info" },
  passed: { label: "Passed", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  timeout: { label: "Timed out", tone: "warn" },
  stopped: { label: "Stopped", tone: "warn" },
  queued: { label: "Queued", tone: "info" },
  skipped: { label: "Skipped", tone: "info" },
};

export function gateRunStatus(state: GateRunStepState): { label: string; tone: GateRunTone } {
  // An unknown state from a newer server still draws as something rather than crashing the row.
  return STATUS[state] ?? { label: String(state), tone: "info" };
}

/** `850 ms`, `12.3 s`, `2 min 5 s`, `1 h 3 min`: precise where a gate is quick, coarse where it is slow. */
export function formatGateDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)} s`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 3600) {
    const rest = seconds % 60;
    return rest === 0 ? `${Math.floor(seconds / 60)} min` : `${Math.floor(seconds / 60)} min ${rest} s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

export interface GateRunResult {
  label: string;
  tone: GateRunTone;
  /** "exit 1", "no exit code" when the process never exited on its own; null while running, queued or skipped. */
  exit: string | null;
  /** Null while running, queued or skipped. */
  duration: string | null;
  /** When the run started; null for a gate of a Run all that never started. */
  started: string | null;
  /** The gate failed or timed out: its output opens by itself. A stop is not a failure. */
  failed: boolean;
  /** Why the run never started (a spawn error), else null. */
  error: string | null;
  /** The output tail; empty when the command printed nothing. */
  output: string;
  truncated: boolean;
}

/** "exit 1", or why there is none: past the limit, stopped, or never exited on its own. */
function exitWords(state: GateRunStepState, exitCode: number | null, limitMs: number): string {
  if (exitCode !== null) return `exit ${exitCode}`;
  if (state === "timeout") return `stopped after ${formatGateDuration(limitMs)}`;
  if (state === "stopped") return "stopped from the page";
  return "no exit code";
}

const settledStep = (state: GateRunStepState): boolean => state !== "running" && state !== "queued" && state !== "skipped";

/**
 * The project's run as a row draws it, or null when the run is not this
 * gate's. A Run all is every listed gate's: each row reads its own step, and
 * the output (one tail for the whole run) shows on the row the run is on.
 */
export function gateRunResult(run: GateRunView | null, gate: string, format: (iso: string) => string): GateRunResult | null {
  if (run === null) return null;
  const step: GateRunStepView | undefined = run.sequence?.find((entry) => entry.gate === gate);
  if (step === undefined && run.gate !== gate) return null;
  const state: GateRunStepState = step?.state ?? run.state;
  const exitCode = step === undefined ? run.exitCode : step.exitCode;
  const durationMs = step === undefined ? run.durationMs : step.durationMs;
  const settled = settledStep(state);
  const own = run.gate === gate;
  return {
    ...gateRunStatus(state),
    exit: settled ? exitWords(state, exitCode, run.limitMs) : null,
    duration: !settled || durationMs === null ? null : formatGateDuration(durationMs),
    started: state === "queued" || state === "skipped" ? null : startedOn(run.startedAt, format),
    failed: state === "failed" || state === "timeout",
    error: own ? run.error : null,
    output: own ? run.output : "",
    truncated: own && run.truncated,
  };
}

/**
 * A Run all's line above the gates: how far it got. Null for a single gate's
 * run, which its own row says all of.
 */
export function gateRunAllSummary(run: GateRunView | null): string | null {
  const steps = run?.sequence;
  if (run === null || steps === undefined || steps.length === 0) return null;
  const passed = steps.filter((step) => step.state === "passed").length;
  const of = `${passed} of ${steps.length} passed`;
  if (run.state === "running") return `Run all: ${of}, running ${run.gate}`;
  if (run.state === "passed") return `Run all: every gate passed`;
  return `Run all: ${of}, ${gateRunStatus(run.state).label.toLowerCase()} at ${run.gate}`;
}

/**
 * Whether a gate's Run is offered. The command's own lock (the remote page)
 * comes first; then one run at a time per project — the server refuses a
 * second anyway, but the button says why before it is pressed.
 */
export function gateRunAvailability(
  run: GateRunView | null,
  command: { disabled: boolean; why: string | null; pending: boolean },
): { disabled: boolean; why: string | null } {
  if (command.disabled) return { disabled: true, why: command.why };
  if (run !== null && run.state === "running") return { disabled: true, why: `gate '${run.gate}' is running` };
  if (command.pending) return { disabled: true, why: "starting a run" };
  return { disabled: false, why: null };
}

/** The page re-reads only while a run is in flight; a settled one never changes again. */
export function keepPolling(run: GateRunView | null): boolean {
  return run !== null && run.state === "running";
}

/** The start stamp in the page's formatter (the global zone); a missing or unreadable one is a dash. */
function startedOn(startedAt: string | null, format: (iso: string) => string): string {
  return startedAt === null || !Number.isFinite(Date.parse(startedAt)) ? "-" : format(startedAt);
}

/** A run in flight's clock, `m:ss` since it started, ticking on the page. */
export function formatGateElapsed(startedAt: string, now: number): string {
  const start = Date.parse(startedAt);
  const seconds = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * When `gate`'s own run began: in a Run all, the step's start, so a row's
 * timer does not count the gates before it; else the run's.
 */
export function gateRunningSince(run: GateRunView, gate: string): string {
  return run.sequence?.find((step) => step.gate === gate)?.startedAt ?? run.startedAt;
}

/**
 * What a gate's row says while another gate runs: the server takes one run
 * per project at a time. A gate a Run all will reach reads its own step
 * (queued) instead.
 */
export function gateWaitingFor(run: GateRunView | null, gate: string): string | null {
  if (run === null || run.state !== "running" || run.gate === gate) return null;
  if (run.sequence?.some((step) => step.gate === gate)) return null;
  return `Waits for ${run.gate}`;
}

/** The last run ended badly: the nav flags the Gates band, and the row opens its output. */
export function gateRunFailed(run: GateRunView | null): boolean {
  return run !== null && (run.state === "failed" || run.state === "timeout");
}

/** Whole seconds since `startedAt`: a ticking line with tenths would only flicker. An unreadable or future start is 0 s. */
function elapsedWords(startedAt: string, now: number): string {
  const start = Date.parse(startedAt);
  const seconds = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  return seconds < 60 ? `${seconds} s` : formatGateDuration(seconds * 1000);
}

/**
 * The project's last run in one line, for the phone's row that opens the
 * gates. `known`: a read has answered, so no run means none yet; `problem`:
 * the read failed.
 */
export function gateRunLine({ run, known, problem, now }: {
  run: GateRunView | null;
  known: boolean;
  problem: string | null;
  now: number;
}): { text: string; tone: GateRunTone | "quiet" } {
  if (run === null) {
    if (known) return { text: "Not run yet", tone: "quiet" };
    return { text: problem === null ? "Reading the last run" : "Last run unknown", tone: "quiet" };
  }
  const { label, tone } = gateRunStatus(run.state);
  if (run.state === "running") return { text: `${label} ${run.gate}, ${elapsedWords(gateRunningSince(run, run.gate), now)}`, tone };
  const steps = run.sequence ?? [];
  if (steps.length === 0) return { text: `${run.gate} ${label.toLowerCase()}`, tone };
  const of = `${steps.filter((step) => step.state === "passed").length} of ${steps.length} passed`;
  return { text: run.state === "passed" ? of : `${label} at ${run.gate}, ${of}`, tone };
}
