/**
 * A project's Gates settings on a phone (#1041): the mark on a gate's row, a
 * steady id for each row of the draft, and what a command field may hold.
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

type GateRows = readonly { name: string; command: string }[];

/**
 * An id per row of the draft, which has none of its own: a name changes with
 * every letter typed, and an open sheet must stay on its gate. Each pass
 * claims ids of the last list, the surest match first, over every row before
 * the next pass: a row being renamed must not take the id of the gate whose
 * name it equals for a moment.
 */
export function gateIds(last: { gates: GateRows; ids: readonly string[] } | null, gates: GateRows): string[] {
  const lastGates = last?.gates ?? [];
  const lastIds = last?.ids ?? [];
  const claimed = new Set<number>();
  const ids: (string | undefined)[] = gates.map(() => undefined);
  const pass = (match: (name: string, index: number) => number): void => {
    gates.forEach(({ name }, index) => {
      if (ids[index] !== undefined) return;
      const from = match(name, index);
      if (from < 0 || from >= lastGates.length || claimed.has(from)) return;
      claimed.add(from);
      ids[index] = lastIds[from];
    });
  };
  pass((name, index) => (lastGates[index]?.name === name ? index : -1));
  pass((name) => lastGates.findIndex((gate, from) => gate.name === name && !claimed.has(from)));
  // A rename. In a shorter list the unclaimed id is the removed row's, and goes with it.
  if (gates.length >= lastGates.length) pass((_, index) => index);

  const taken = new Set(lastIds);
  return ids.map((id, index) => {
    if (id !== undefined) return id;
    const base = gates[index]?.name.trim() || `row-${index}`;
    let fresh = base;
    for (let n = 2; taken.has(fresh); n += 1) fresh = `${base}~${n}`;
    taken.add(fresh);
    return fresh;
  });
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

/** Under "Add a gate": how many the project's scripts offer, or null for none. */
export function addGateDetail(offers: number): string | null {
  return offers === 0 ? null : `${offers} found in package.json`;
}
