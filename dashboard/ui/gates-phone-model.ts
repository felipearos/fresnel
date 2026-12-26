/**
 * A project's Gates settings on a phone (#1041): the mark on a gate's row and
 * what a command field may hold.
 * Pure; the phone's Gates page draws it.
 */
import type { GateRunView } from "../contracts";
import { gateRunStatus } from "./gate-run-model";
import type { RowState } from "./settings-form-model";

/** The tones of a `RecordRow`'s mark; kept local, so this module stays free of React. */
type MarkTone = "good" | "warn" | "bad" | "info" | "quiet";

interface Mark {
  tone: MarkTone;
  label: string;
}

/** The gate's state in the project's last run, or null when that run is not this gate's. */
function runMark(run: GateRunView | null, gate: string): Mark | null {
  const state = run?.sequence?.find((step) => step.gate === gate)?.state ?? (run?.gate === gate ? run.state : undefined);
  if (state === undefined) return null;
  if (state === "queued") return { tone: "quiet", label: "Waiting" };
  if (state === "skipped") return { tone: "quiet", label: "Skipped" };
  return gateRunStatus(state);
}

/** An edit comes before the last run, which ran the saved command and not the one in the row. */
export function gateMark({ row, run, gate, problem }: { row: RowState; run: GateRunView | null; gate: string; problem: boolean }): Mark | null {
  const mark: Mark | null =
    row === "new" ? { tone: "info", label: "New" } : row === "changed" ? { tone: "warn", label: "Edited" } : runMark(run, gate);
  return problem ? { tone: "bad", label: mark?.label ?? "Has a problem" } : mark;
}

/** A row's value for a list of names: how many, then which, since the end is cut on a narrow screen. */
export function listValue(values: readonly string[]): string {
  return values.length === 0 ? "None" : `${values.length}: ${values.join(", ")}`;
}

/**
 * What a command field may hold: one line, as the harness takes it. The field
 * wraps, so Enter would add a line: null says to ignore the key. A pasted
 * command of several lines is joined with spaces instead of refused.
 */
export function commandText(text: string, inputType?: string): string | null {
  if (inputType === "insertLineBreak" || inputType === "insertParagraph") return null;
  // Only an odd backslash continues the line: a pair is an escaped backslash, part of the command.
  const lines = text.replace(/(\\*)(?:\r\n|[\n\r])/g, (_, slashes: string) => `${slashes.slice(slashes.length % 2)}\n`);
  return lines.replace(/[ \t]*(?:\n[ \t]*)+/g, (found: string, at: number) => (at === 0 || at + found.length === lines.length ? "" : " "));
}

/** Under "Add gate": how many the project's scripts offer, or null for none. */
export function addGateDetail(offers: number): string | null {
  return offers === 0 ? null : `${offers} found in package.json`;
}
