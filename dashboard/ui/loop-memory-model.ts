/**
 * The loops' shared memory limit as a form (#957), pure: Default, Off, or a
 * memory and a swap size the operator types. The rule for a good size is
 * `../loop-memory`'s, the one the server stores with, so the page never offers
 * a value the save would refuse.
 */
import type { HostSettingsRequest, HostSettingsView, LoopMemory } from "../contracts";
import { DEFAULT_LOOP_MEMORY, loopMemoryProblems, readLoopMemory } from "../loop-memory";
import type { FormFields } from "./form-draft-session";

/** The form's three shapes: the default sizes, no limit, or sizes the operator names. */
export type LoopMemoryMode = "default" | "off" | "custom";

/** Each mode in words, for the select and for the page that only shows the setting. */
export const LOOP_MEMORY_LABELS: Record<LoopMemoryMode, string> = {
  default: `Default (${DEFAULT_LOOP_MEMORY.high} memory, ${DEFAULT_LOOP_MEMORY.swap} swap)`,
  off: "Off (no limit)",
  custom: "Custom",
};

/** What the limit does. */
export const LOOP_MEMORY_EFFECT = "Past the limit, the loops slow down.";
/** When a change to it is felt. */
export const LOOP_MEMORY_APPLIES = "A change applies when a loop next starts; running loops share whatever limit was set last.";

/** The loop memory form: the mode, and the text typed for a custom limit. */
export interface LoopMemoryForm {
  mode: LoopMemoryMode;
  high: string;
  swap: string;
}

/** The form a read seeds. Default and Off hold the default sizes, so choosing Custom starts from something valid. */
export function loopMemoryFormFromView(view: HostSettingsView): LoopMemoryForm {
  // A host still on an older version answers without the field, whatever the
  // type says: its loops have no setting, which is what Default means.
  const stored = (view as Partial<HostSettingsView>).loopMemory ?? null;
  if (stored === null) return { mode: "default", ...DEFAULT_LOOP_MEMORY };
  if (stored === "off") return { mode: "off", ...DEFAULT_LOOP_MEMORY };
  return { mode: "custom", high: stored.high, swap: stored.swap };
}

/** The setting the form asks for: only Custom reads the typed text, trimmed. */
export function wantedLoopMemory(form: LoopMemoryForm): LoopMemory | null {
  if (form.mode === "default") return null;
  if (form.mode === "off") return "off";
  return { high: form.high.trim(), swap: form.swap.trim() };
}

/**
 * The limit that is set, in one line. For the stored form, never the draft: it
 * goes under fields that may hold sizes nobody saved yet.
 */
export function loopMemoryNow(stored: LoopMemoryForm): string {
  const limit = wantedLoopMemory(stored) ?? DEFAULT_LOOP_MEMORY;
  return limit === "off" ? "Now set: no limit." : `Now set: ${limit.high} memory, ${limit.swap} swap, for all loops together.`;
}

/** 0 when both forms ask for one setting, else 1: text left under Default or Off is not an edit. */
export function loopMemoryChangedCount(a: LoopMemoryForm, b: LoopMemoryForm): number {
  const left = wantedLoopMemory(a);
  const right = wantedLoopMemory(b);
  if (left === null || right === null || left === "off" || right === "off") return left === right ? 0 : 1;
  return left.high === right.high && left.swap === right.swap ? 0 : 1;
}

/** Each field's own problem, null when it has none, so the page can mark the input that is wrong. */
export function loopMemoryFieldProblems(form: LoopMemoryForm): { high: string | null; swap: string | null } {
  const wanted = wantedLoopMemory(form);
  if (wanted === null || wanted === "off") return { high: null, swap: null };
  // The rule judges a pair: a good value in the other place leaves only this field's sentence.
  return {
    high: loopMemoryProblems({ ...DEFAULT_LOOP_MEMORY, high: wanted.high })[0] ?? null,
    swap: loopMemoryProblems({ ...DEFAULT_LOOP_MEMORY, swap: wanted.swap })[0] ?? null,
  };
}

/** Why the form cannot be saved: a custom size out of range or not a size. */
export function loopMemoryFormProblems(form: LoopMemoryForm): string[] {
  const { high, swap } = loopMemoryFieldProblems(form);
  return [high, swap].filter((problem) => problem !== null);
}

/** The loop memory form's fields for the form draft session (#331). It has no always-follow field. */
export const loopMemoryFields: FormFields<HostSettingsView, LoopMemoryForm, HostSettingsRequest, HostSettingsView> = {
  fromView: loopMemoryFormFromView,
  changedCount: loopMemoryChangedCount,
  problems: loopMemoryFormProblems,
  // Only this section's field: the server merges, so a stale time zone is never written back.
  body: (form) => (loopMemoryFormProblems(form).length > 0 ? null : { loopMemory: wantedLoopMemory(form) }),
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${loopMemoryFormProblems(form).join(" ")}` }),
  // An answer without a readable `loopMemory` (an older host drops the field) is a refusal, never a save that happened.
  answer: (value) => {
    if (typeof value !== "object" || value === null) return null;
    const stored = (value as { loopMemory?: unknown }).loopMemory;
    return stored === null || readLoopMemory(stored) !== null ? (value as HostSettingsView) : null;
  },
  settle: () => ({ landed: true, notice: { tone: "neutral", text: "Saved" } }),
};
