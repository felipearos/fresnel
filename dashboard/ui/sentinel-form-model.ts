/**
 * The sentinel rules form's state and rules, kept apart from the React so
 * they can be tested without a DOM.
 *
 * `formProblems` asks the harness's own checks, in the rule leaf
 * `loop/sentinel-rules.ts`, so a form cannot accept what the save then refuses,
 * or say it differently. What is the form's own is here: from the typed text
 * to a value, and each field's problem in plain words.
 *
 * A rule added to the leaf must be copied here and in `parseAgentConfig`
 * (`agents-adapter.ts`): a save writes every key, so a forgotten one would
 * put its default over the project's value. `role-rules-round-trip.test.ts`
 * fails by the rule's name, for the verifier and the reviewer too.
 */
import type { ProposeSentinelResult, SentinelRules, SentinelRulesView, SentinelView } from "../contracts";
import { SENTINEL_RULE_DEFAULTS, sentinelRuleProblems } from "../../loop/sentinel-rules";
import type { FormFields } from "./form-draft-session";
import { plainProblems } from "./rule-problems";
import { changedFields, count, rulesSaveNotice, switchNotice, type SaveNotice, type Sensitivity } from "./rules-save-model";

export type { SaveNotice } from "./rules-save-model";

/** What the inputs show. Numbers are held as the typed text so a half-typed value ("1.", "") is representable. */
export interface SentinelForm {
  /** The On/Off switch (#789): saved on its own, at once, never by the rules' Save. */
  enabled: boolean;
  lookbackHours: string;
  minEvents: string;
  minUsers: string;
  maxPerDay: string;
  mode: string;
}

/** The form from the base branch's rules, every key it leaves out filled with its default. */
export function formFromView(rules: SentinelRulesView | null): SentinelForm {
  const block = { ...SENTINEL_RULE_DEFAULTS, ...rules };
  return {
    enabled: block.enabled,
    lookbackHours: String(block.lookbackHours),
    minEvents: String(block.minEvents),
    minUsers: String(block.minUsers),
    maxPerDay: String(block.maxPerDay),
    mode: block.mode,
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
export function formValues(form: SentinelForm): {
  enabled: boolean;
  lookbackHours: number | string;
  minEvents: number | string;
  minUsers: number | string;
  maxPerDay: number | string;
  mode: string;
} {
  return {
    enabled: form.enabled,
    lookbackHours: parsed(form.lookbackHours),
    minEvents: parsed(form.minEvents),
    minUsers: parsed(form.minUsers),
    maxPerDay: parsed(form.maxPerDay),
    mode: form.mode,
  };
}

/** Every reason the harness would refuse these rules, in its words and its order. */
export const formProblems = (form: SentinelForm): string[] => sentinelRuleProblems(formValues(form));

/** The whole rule object to propose, or null while the form has a problem. */
export function rulesFromForm(form: SentinelForm): SentinelRules | null {
  if (formProblems(form).length > 0) return null;
  return formValues(form) as SentinelRules;
}

/** What the sheet says after a save: `rules-save-model.ts`'s words, naming the sentinel. */
export function saveNotice(result: ProposeSentinelResult): SaveNotice {
  return rulesSaveNotice(result, "sentinel");
}

/**
 * What the On/Off switch saves (#789): the base branch's rules as they stand
 * with only `enabled` changed, so a switch never carries a half-edited form
 * along. Null when those rules would be refused, which a rules save fixes first.
 */
export function switchRules(rules: SentinelRulesView | null, enabled: boolean): SentinelRules | null {
  return rulesFromForm({ ...formFromView(rules), enabled });
}

/** The inputs a problem can point at, so the sheet marks the field itself. */
export type SentinelField = "lookbackHours" | "minEvents" | "minUsers" | "maxPerDay" | "mode";

const FIELD_WORDS: Record<SentinelField, string> = {
  lookbackHours: "Enter a number of hours above 0.",
  minEvents: "Enter a whole number, 1 or more.",
  minUsers: "Enter a whole number, 1 or more.",
  maxPerDay: "Enter a whole number, 1 or more.",
  mode: "Pick a mode.",
};

/** Each field's problem in plain words: the same verdict as `formProblems`, said for a person. */
export const fieldProblems = (form: SentinelForm): Partial<Record<SentinelField, string>> => plainProblems(formProblems(form), FIELD_WORDS);

/**
 * The incident bar each sensitivity sets: Balanced is the harness's default,
 * Strict files sooner, Relaxed later. The lookback and the daily cap are how
 * far it looks and how much it may file, not how loud an error must be, so a
 * preset leaves them.
 */
export const SENTINEL_PRESETS: Record<Sensitivity, Pick<SentinelForm, "minEvents" | "minUsers">> = {
  relaxed: { minEvents: "25", minUsers: "5" },
  balanced: { minEvents: String(SENTINEL_RULE_DEFAULTS.minEvents), minUsers: String(SENTINEL_RULE_DEFAULTS.minUsers) },
  strict: { minEvents: "5", minUsers: "1" },
};

export function sentinelPresetOf(form: SentinelForm): Sensitivity | "custom" {
  const values = formValues(form);
  for (const [name, preset] of Object.entries(SENTINEL_PRESETS) as [Sensitivity, Pick<SentinelForm, "minEvents" | "minUsers">][]) {
    const wanted = formValues({ ...form, ...preset });
    if (values.minEvents === wanted.minEvents && values.minUsers === wanted.minUsers) return name;
  }
  return "custom";
}

export const applySentinelPreset = (form: SentinelForm, preset: Sensitivity): SentinelForm => ({ ...form, ...SENTINEL_PRESETS[preset] });

/** Either bar qualifies an issue, as `sentinel/gate.ts` reads them: events OR users. */
export function sentinelPresetSummary(preset: Pick<SentinelForm, "minEvents" | "minUsers">): string {
  return `${count(preset.minEvents, "event")} or ${count(preset.minUsers, "user")}`;
}

/** The rule fields that differ from `base`, `enabled` left out. */
export function sentinelChangedCount(form: SentinelForm, base: SentinelForm): number {
  const { enabled: _a, ...a } = formValues(form);
  const { enabled: _b, ...b } = formValues(base);
  return changedFields(a, b, Object.keys(a) as (keyof typeof a)[]).length;
}

/** A save's settle: it landed unless refused, and the sheet says so in `notice`'s words. */
const settled = (notice: (body: ProposeSentinelResult) => SaveNotice) => (body: ProposeSentinelResult) => ({
  landed: body.outcome !== "refused",
  notice: notice(body),
});

/** The sentinel rules form's fields for the form draft session (#328, #329). */
export const sentinelFields: FormFields<SentinelView, SentinelForm, { rules: SentinelRules }, ProposeSentinelResult> = {
  fromView: (view) => formFromView(view.rules),
  changedCount: sentinelChangedCount,
  problems: formProblems,
  body(form) {
    const rules = rulesFromForm(form);
    return rules === null ? null : { rules };
  },
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${formProblems(form).join("; ")}` }),
  // An answer without an outcome is not one the sheet can read: the session refuses it as empty.
  answer: (value) =>
    typeof value === "object" && value !== null && (value as { outcome?: unknown }).outcome !== undefined ? (value as ProposeSentinelResult) : null,
  settle: settled(saveNotice),
  // The kill switch saves on its own, so a new read's On/Off wins even over an edited draft.
  follows: "enabled",
};

/** The switch's settle: a rules save's landing rule, in the switch's words. */
export const sentinelSwitchSettle = (enabled: boolean) => settled((body) => switchNotice(body, "sentinel", enabled));
