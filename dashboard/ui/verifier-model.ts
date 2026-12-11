/**
 * The verifier settings form's state and rules, kept apart from the React so
 * they can be tested without a DOM.
 *
 * `formProblems` is a hand-kept copy of the rule part of `loop/project-config.ts`'s
 * `verifierProblems`, message for message: the page may not import the
 * harness, and a form that accepts what the proposal route then refuses (or
 * says it differently) is two rules. `verifier-form-parity.test.ts` runs both
 * over the same cases.
 */
import {
  VERIFIER_MODES,
  VERIFIER_RULE_DEFAULTS,
  type ProposeVerifierResult,
  type VerifierRules,
  type VerifierRulesView,
  type VerifierView,
} from "../contracts";
import type { FormFields } from "./form-draft-session";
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

const isPositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Every reason the harness would refuse these rules, in its words and its order. */
export function formProblems(form: VerifierForm): string[] {
  const problems: string[] = [];
  const values = formValues(form);

  const windowOk = isPositive(values.windowHours);
  if (!windowOk) problems.push(`'verifier.windowHours' must be a positive number; got ${JSON.stringify(values.windowHours)}`);
  // The harness's "checkIns must be set under 24 hours" rule is not copied:
  // the form always sends its check-ins, so it cannot fire from here.
  const checkIns = values.checkIns;
  if (checkIns.length === 0) {
    problems.push(`'verifier.checkIns' must be a non-empty list of hours after the deploy; got ${JSON.stringify(checkIns)}`);
  } else {
    const window = windowOk ? (values.windowHours as number) : null;
    for (const [index, hours] of checkIns.entries()) {
      if (!isPositive(hours)) {
        problems.push(`'verifier.checkIns[${index}]' must be a positive number; got ${JSON.stringify(hours)}`);
        continue;
      }
      const previous = checkIns[index - 1];
      if (index > 0 && isPositive(previous) && hours <= previous) {
        problems.push(`'verifier.checkIns[${index}]' must come after ${previous}: check-ins are strictly ascending; got ${hours}`);
      }
      if (window !== null && hours > window) {
        problems.push(`'verifier.checkIns[${index}]' must be within the ${window}-hour window; got ${hours}`);
      }
    }
  }

  const { rateFactor } = values.revert;
  if (!(isPositive(rateFactor) && rateFactor > 1)) {
    problems.push(`'verifier.revert.rateFactor' must be a number greater than 1; got ${JSON.stringify(rateFactor)}`);
  }
  for (const key of ["minEvents", "minUsers"] as const) {
    const value = values.revert[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      problems.push(`'verifier.revert.${key}' must be a whole number of at least 1; got ${JSON.stringify(value)}`);
    }
  }

  if (!values.follow.loopPrs && !values.follow.humanPrs) problems.push("'verifier.follow' must follow loop PRs, human PRs or both");

  if (!(VERIFIER_MODES as readonly string[]).includes(values.mode)) {
    problems.push(`'verifier.mode' must be 'observe', 'report' or 'act'; got ${JSON.stringify(values.mode)}`);
  }
  return problems;
}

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

/**
 * Each field's first problem, in plain words, for the sheet to show under the
 * field. `formProblems` stays the harness's own sentences (the parity test
 * pins them); this is the same judgement said for a person filling the form,
 * and `verifier-model.test.ts` holds the two to the same verdict.
 */
export function fieldProblems(form: VerifierForm): Partial<Record<VerifierField, string>> {
  const out: Partial<Record<VerifierField, string>> = {};
  const values = formValues(form);
  const windowOk = isPositive(values.windowHours);
  if (!windowOk) out.windowHours = "Enter a number of hours above 0.";
  const checkIns = values.checkIns;
  if (checkIns.length === 0) {
    out.checkIns = "List at least one hour after the deploy, e.g. 1, 6, 24.";
  } else {
    for (const [index, hours] of checkIns.entries()) {
      if (!isPositive(hours)) {
        out.checkIns = `${JSON.stringify(hours)} isn't a number of hours above 0.`;
        break;
      }
      const previous = checkIns[index - 1];
      if (index > 0 && isPositive(previous) && hours <= previous) {
        out.checkIns = `Each check-in must come after the one before: ${hours} h follows ${previous} h.`;
        break;
      }
      if (windowOk && hours > (values.windowHours as number)) {
        out.checkIns = `${hours} h is past the ${values.windowHours as number} h watch window.`;
        break;
      }
    }
  }
  const { rateFactor } = values.revert;
  if (!(isPositive(rateFactor) && rateFactor > 1)) out.rateFactor = "Enter a number above 1, e.g. 5 for five times the usual rate.";
  for (const key of ["minEvents", "minUsers"] as const) {
    const value = values.revert[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) out[key] = "Enter a whole number, 1 or more.";
  }
  if (!values.follow.loopPrs && !values.follow.humanPrs) out.follow = "Follow loop PRs, human PRs or both.";
  if (!(VERIFIER_MODES as readonly string[]).includes(values.mode)) out.mode = "Pick a mode.";
  return out;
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
