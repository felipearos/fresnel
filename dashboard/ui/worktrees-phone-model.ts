/**
 * A project's Worktrees settings on a phone (#1042): the setup steps' marks,
 * order and time, and the words of the clean-up and "Add step" rows. Pure; the
 * phone's Worktrees page draws it. The wide page moves and adds steps with
 * `movedStep` and `blankStep` too.
 */
import { SETUP_DEFAULT_SECONDS, setupBudget, type RowState, type SetupForm } from "./settings-form-model";

/** The tones a step's mark takes; kept local, so this module stays free of React. */
type MarkTone = "warn" | "bad" | "info";

interface Mark {
  tone: MarkTone;
  label: string;
}

type SetupStep = SetupForm["steps"][number];

/** What the draft did to the step. A problem turns the mark bad and a warning amber; both keep its label. */
export function stepMark({ row, problem, warning }: { row: RowState; problem: boolean; warning: boolean }): Mark | null {
  const mark: Mark | null = row === "new" ? { tone: "info", label: "New" } : row === "changed" ? { tone: "warn", label: "Edited" } : null;
  if (problem) return { tone: "bad", label: mark?.label ?? "Has a problem" };
  return warning ? { tone: "warn", label: mark?.label ?? "Has a warning" } : mark;
}

/** A step to fill in; a new object each time, since `draftRowIds` tells unnamed steps apart by it. */
export const blankStep = (): SetupStep => ({ name: "", command: "", timeoutSeconds: "", installsDependencies: false });

/** How much of the time all the steps share is left, or how far they are over it. */
export function setupTimeLine(form: SetupForm): { text: string; over: boolean } {
  const { total, max, over } = setupBudget(form);
  return { text: over ? `${total - max} s over the ${max} s limit` : `${max - total} s left of ${max} s`, over };
}

/** The steps with one moved a place. The objects stay the same ones: `draftRowIds` follows a moved step by them. */
export function movedStep(steps: SetupForm["steps"], index: number, by: -1 | 1): SetupForm["steps"] {
  const step = steps[index];
  const other = steps[index + by];
  if (step === undefined || other === undefined) return steps;
  const moved = [...steps];
  moved[index] = other;
  moved[index + by] = step;
  return moved;
}

/** The step's own limit; a blank one is the default, as the harness reads it. */
export function stepLimit({ timeoutSeconds }: Pick<SetupStep, "timeoutSeconds">): string {
  return `${timeoutSeconds.trim() || SETUP_DEFAULT_SECONDS} s`;
}

/** The row that offers to clean up the worktrees whose folder is gone. */
export function cleanUpRow(count: number): { title: string; detail: string } {
  return count === 1
    ? { title: "1 worktree folder is gone", detail: "Git still has it registered" }
    : { title: `${count} worktree folders are gone`, detail: "Git still has them registered" };
}

/** Under "Add step": how many steps the page suggests, or null for none. */
export function addStepDetail(presets: number): string | null {
  return presets === 0 ? null : `${presets} suggested`;
}
