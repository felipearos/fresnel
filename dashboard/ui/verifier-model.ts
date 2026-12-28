/**
 * The verifier settings form's state and rules, kept apart from the React so
 * they can be tested without a DOM.
 *
 * `formProblems` asks the harness's own checks, in the rule leaf
 * `loop/verifier-rules.ts`, so a form cannot accept what the save then refuses,
 * or say it differently. What is the form's own is here: from the typed text
 * to a value, and each field's problem in plain words.
 */
import type { ProposeVerifierResult, VerifierRules, VerifierRulesView, VerifierView } from "../contracts";
import { VERIFIER_RULE_DEFAULTS, verifierRuleProblems } from "../../loop/verifier-rules";
import type { FormFields } from "./form-draft-session";
import { plainProblems, problemField } from "./rule-problems";
import { changedFields, count, rulesSaveNotice, switchNotice, type SaveNotice, type Sensitivity } from "./rules-save-model";

export type { SaveNotice } from "./rules-save-model";

/**
 * What the inputs show. Numbers are held as the typed text so a half-typed
 * value ("1.", "") is representable; the check-ins are one comma-separated
 * string.
 */
export interface VerifierForm {
  /** The On/Off switch (#789): saved on its own, at once, never by the rules' Save. */
  enabled: boolean;
  windowHours: string;
  checkIns: string;
  trafficFloor: boolean;
  revert: { rateFactor: string; minEvents: string; minUsers: string };
  follow: { loopPrs: boolean; humanPrs: boolean };
  mode: string;
}

/** The form from the base branch's rules, every key it leaves out filled with its default. */
export function formFromView(rules: VerifierRulesView | null): VerifierForm {
  const block = rules ?? {};
  const revert = { ...VERIFIER_RULE_DEFAULTS.revert, ...block.revert };
  const follow = { ...VERIFIER_RULE_DEFAULTS.follow, ...block.follow };
  return {
    enabled: block.enabled ?? VERIFIER_RULE_DEFAULTS.enabled,
    windowHours: String(block.windowHours ?? VERIFIER_RULE_DEFAULTS.windowHours),
    checkIns: (block.checkIns ?? VERIFIER_RULE_DEFAULTS.checkIns).join(", "),
    trafficFloor: block.trafficFloor ?? VERIFIER_RULE_DEFAULTS.trafficFloor,
    revert: { rateFactor: String(revert.rateFactor), minEvents: String(revert.minEvents), minUsers: String(revert.minUsers) },
    follow: { loopPrs: follow.loopPrs, humanPrs: follow.humanPrs },
    mode: block.mode ?? VERIFIER_RULE_DEFAULTS.mode,
  };
}

/**
 * One input's value as the harness would receive it: a finite number, or the
 * typed text, trimmed, when it does not read as one. The text, not NaN: JSON has no
 * NaN, and the harness would be judging a string.
 */
function parsed(text: string): number | string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : trimmed;
}

/** The rule object the form stands for, with any input that is not a number left as its text. */
export function formValues(form: VerifierForm): {
  enabled: boolean;
  windowHours: number | string;
  checkIns: (number | string)[];
  trafficFloor: boolean;
  revert: { rateFactor: number | string; minEvents: number | string; minUsers: number | string };
  follow: { loopPrs: boolean; humanPrs: boolean };
  mode: string;
} {
  return {
    enabled: form.enabled,
    windowHours: parsed(form.windowHours),
    checkIns: form.checkIns.trim() === "" ? [] : form.checkIns.split(",").map(parsed),
    trafficFloor: form.trafficFloor,
    revert: { rateFactor: parsed(form.revert.rateFactor), minEvents: parsed(form.revert.minEvents), minUsers: parsed(form.revert.minUsers) },
    follow: { ...form.follow },
    mode: form.mode,
  };
}

/** Every reason the harness would refuse these rules, in its words and its order. */
export const formProblems = (form: VerifierForm): string[] => verifierRuleProblems(formValues(form));

/** The whole rule object to propose, or null while the form has a problem. */
export function rulesFromForm(form: VerifierForm): VerifierRules | null {
  if (formProblems(form).length > 0) return null;
  return formValues(form) as VerifierRules;
}

/** What the sheet says after a save: `rules-save-model.ts`'s words, naming the verifier. */
export function saveNotice(result: ProposeVerifierResult): SaveNotice {
  return rulesSaveNotice(result, "verifier");
}

/**
 * What the On/Off switch saves (#789): the base branch's rules as they stand
 * with only `enabled` changed, so a switch never carries a half-edited form
 * along. Null when those rules would be refused, which a rules save fixes first.
 */
export function switchRules(rules: VerifierRulesView | null, enabled: boolean): VerifierRules | null {
  return rulesFromForm({ ...formFromView(rules), enabled });
}

/** The inputs a problem can point at, so the sheet marks the field itself. */
export type VerifierField = "windowHours" | "checkIns" | "rateFactor" | "minEvents" | "minUsers" | "follow" | "mode";

/** The words of every field whose problem is always the same one. */
const FIELD_WORDS: Record<Exclude<VerifierField, "checkIns">, string> = {
  windowHours: "Enter a number of hours above 0.",
  rateFactor: "Enter a number above 1, e.g. 5 for five times the usual rate.",
  minEvents: "Enter a whole number, 1 or more.",
  minUsers: "Enter a whole number, 1 or more.",
  follow: "Follow loop PRs, human PRs or both.",
  mode: "Pick a mode.",
};

/** A check-in problem in plain words, naming the hours it is about: the harness's sentence says which one and why. */
function checkInWords(problem: string, form: VerifierForm): string {
  const { checkIns, windowHours } = formValues(form);
  const item = /^'verifier\.checkIns\[(\d+)\]' must (be a positive number|come after)?/.exec(problem);
  if (item === null) return "List at least one hour after the deploy, e.g. 1, 6, 24.";
  const index = Number(item[1]);
  const hours = checkIns[index];
  if (item[2] === "be a positive number") return `${JSON.stringify(hours)} isn't a number of hours above 0.`;
  if (item[2] === "come after") return `Each check-in must come after the one before: ${hours} h follows ${checkIns[index - 1]} h.`;
  return `${hours} h is past the ${windowHours} h watch window.`;
}

/**
 * Each field's first problem, in plain words, for the sheet to show under the
 * field: the same verdict as `formProblems`, said for a person.
 */
export function fieldProblems(form: VerifierForm): Partial<Record<VerifierField, string>> {
  const problems = formProblems(form);
  const checkIn = problems.find((problem) => problemField(problem) === "checkIns");
  return { ...plainProblems(problems, FIELD_WORDS), ...(checkIn === undefined ? {} : { checkIns: checkInWords(checkIn, form) }) };
}

/**
 * The regression bar each sensitivity sets. Balanced is the harness's
 * default; Strict calls a regression sooner, Relaxed later. The window and
 * check-ins are when it looks, not how loud a regression must be, so a
 * preset leaves them as they are.
 */
export const VERIFIER_PRESETS: Record<Sensitivity, VerifierForm["revert"]> = {
  relaxed: { rateFactor: "10", minEvents: "25", minUsers: "5" },
  balanced: {
    rateFactor: String(VERIFIER_RULE_DEFAULTS.revert.rateFactor),
    minEvents: String(VERIFIER_RULE_DEFAULTS.revert.minEvents),
    minUsers: String(VERIFIER_RULE_DEFAULTS.revert.minUsers),
  },
  strict: { rateFactor: "3", minEvents: "5", minUsers: "1" },
};

/** Which preset the form's regression bar matches, by value ("5" and "5.0" are one), or "custom". */
export function verifierPresetOf(form: VerifierForm): Sensitivity | "custom" {
  const values = formValues(form).revert;
  for (const [name, preset] of Object.entries(VERIFIER_PRESETS) as [Sensitivity, VerifierForm["revert"]][]) {
    const wanted = formValues({ ...form, revert: preset }).revert;
    if (JSON.stringify(values) === JSON.stringify(wanted)) return name;
  }
  return "custom";
}

export const applyVerifierPreset = (form: VerifierForm, preset: Sensitivity): VerifierForm => ({ ...form, revert: { ...VERIFIER_PRESETS[preset] } });

/** One line per preset, the numbers it sets, so the choice is never a guess. */
export function verifierPresetSummary(revert: VerifierForm["revert"]): string {
  return `${revert.rateFactor}× the usual rate, and ${count(revert.minEvents, "event")} or ${count(revert.minUsers, "user")}`;
}

/** The rule fields that differ from `base`, `enabled` left out: the unsaved count the sheet shows. */
export function verifierChangedCount(form: VerifierForm, base: VerifierForm): number {
  const flat = (f: VerifierForm) => {
    const v = formValues(f);
    return { windowHours: v.windowHours, checkIns: v.checkIns, trafficFloor: v.trafficFloor, ...v.revert, ...v.follow, mode: v.mode };
  };
  const a = flat(form);
  return changedFields(a, flat(base), Object.keys(a) as (keyof typeof a)[]).length;
}

/** A save's settle: it landed unless refused, and the sheet says so in `notice`'s words. */
const settled = (notice: (body: ProposeVerifierResult) => SaveNotice) => (body: ProposeVerifierResult) => ({
  landed: body.outcome !== "refused",
  notice: notice(body),
});

/** The verifier rules form's fields for the form draft session (#328, #329). */
export const verifierFields: FormFields<VerifierView, VerifierForm, { rules: VerifierRules }, ProposeVerifierResult> = {
  fromView: (view) => formFromView(view.rules),
  changedCount: verifierChangedCount,
  problems: formProblems,
  body(form) {
    const rules = rulesFromForm(form);
    return rules === null ? null : { rules };
  },
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${formProblems(form).join("; ")}` }),
  // An answer without an outcome is not one the sheet can read: the session refuses it as empty.
  answer: (value) =>
    typeof value === "object" && value !== null && (value as { outcome?: unknown }).outcome !== undefined ? (value as ProposeVerifierResult) : null,
  settle: settled(saveNotice),
  // The kill switch saves on its own, so a new read's On/Off wins even over an edited draft.
  follows: "enabled",
};

/** The switch's settle: a rules save's landing rule, in the switch's words. */
export const verifierSwitchSettle = (enabled: boolean) => settled((body) => switchNotice(body, "verifier", enabled));
