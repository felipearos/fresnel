/**
 * The reviewer rules form's state and rules (loggd#3618), kept apart from the
 * React so they can be tested without a DOM.
 *
 * `formProblems` is a hand-kept copy of the rule part of
 * `loop/project-config.ts`'s `reviewerConfigProblems`, message for message:
 * the page may not import the harness, and a form that accepts what the save
 * route then refuses (or says it differently) is two rules.
 * `reviewer-form-parity.test.ts` runs both over the same cases.
 */
import { REVIEWER_MODES, REVIEWER_RULE_DEFAULTS, type ProposeReviewerResult, type ReviewerRules, type ReviewerRulesView, type ReviewerView } from "../contracts";
import type { FormFields } from "./form-draft-session";
import { changedFields, rulesSaveNotice, switchNotice, type SaveNotice } from "./rules-save-model";

export type { SaveNotice } from "./rules-save-model";

/** What the inputs show. Numbers are held as the typed text so a half-typed value is representable. */
export interface ReviewerForm {
  /** The On/Off switch: saved on its own, at once, never by the rules' Save. */
  enabled: boolean;
  mode: string;
  settleMinutes: string;
  maxPerDay: string;
  /** One author per line, as typed; `formValues` drops blank lines. */
  skipAuthors: string;
  /** One head branch prefix per line, as typed. */
  skipBranchPrefixes: string;
  /** The regular expression as typed: what is typed is what is saved. */
  docsPattern: string;
}

/** The form from the base branch's rules, every key it leaves out filled with its default. */
export function formFromView(rules: ReviewerRulesView | null): ReviewerForm {
  const block = { ...REVIEWER_RULE_DEFAULTS, ...rules };
  return {
    enabled: block.enabled,
    mode: block.mode,
    settleMinutes: String(block.settleMinutes),
    maxPerDay: String(block.maxPerDay),
    skipAuthors: block.skipAuthors.join("\n"),
    skipBranchPrefixes: block.skipBranchPrefixes.join("\n"),
    docsPattern: block.docsPattern,
  };
}

/** One input's value as the harness would receive it: a finite number, or the trimmed text when it is not one. */
function parsed(text: string): number | string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : trimmed;
}

/** A one-entry-per-line list: each line trimmed, blank lines dropped, so the form never sends an empty item. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export interface ReviewerFormValues {
  enabled: boolean;
  mode: string;
  settleMinutes: number | string;
  maxPerDay: number | string;
  skipAuthors: string[];
  skipBranchPrefixes: string[];
  docsPattern: string;
}

/**
 * Every rule key, always: the save replaces the whole block and drops what it
 * omits, so a save that changed only the mode must still carry the lists.
 */
export function formValues(form: ReviewerForm): ReviewerFormValues {
  return {
    enabled: form.enabled,
    mode: form.mode,
    settleMinutes: parsed(form.settleMinutes),
    maxPerDay: parsed(form.maxPerDay),
    skipAuthors: lines(form.skipAuthors),
    skipBranchPrefixes: lines(form.skipBranchPrefixes),
    docsPattern: form.docsPattern,
  };
}

const wholeAtLeast = (value: unknown, min: number): boolean => typeof value === "number" && Number.isInteger(value) && value >= min;

const nonEmptyList = (list: string[]): boolean => list.every((item) => item.trim() !== "");

/** Whether the pattern is one the harness compiles: non-empty, and `new RegExp` accepts it. */
function compiles(pattern: string): boolean {
  if (pattern === "") return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Every reason the harness would refuse these rules, in its words and its order. */
export function formProblems(form: ReviewerForm): string[] {
  const problems: string[] = [];
  const values = formValues(form);
  if (!(REVIEWER_MODES as readonly string[]).includes(values.mode)) {
    problems.push(`'reviewer.mode' must be 'observe' or 'comment'; got ${JSON.stringify(values.mode)}`);
  }
  if (!wholeAtLeast(values.settleMinutes, 0)) {
    problems.push(`'reviewer.settleMinutes' must be a whole number of at least 0; got ${JSON.stringify(values.settleMinutes)}`);
  }
  if (!wholeAtLeast(values.maxPerDay, 1)) {
    problems.push(`'reviewer.maxPerDay' must be a whole number of at least 1; got ${JSON.stringify(values.maxPerDay)}`);
  }
  // Unreachable once blank lines are dropped; kept so the copy matches the harness check for check.
  for (const key of ["skipAuthors", "skipBranchPrefixes"] as const) {
    if (!nonEmptyList(values[key])) {
      problems.push(`'reviewer.${key}' must be a list of non-empty strings; got ${JSON.stringify(values[key])}`);
    }
  }
  if (!compiles(values.docsPattern)) {
    problems.push(`'reviewer.docsPattern' must be a regular expression over a changed path; got ${JSON.stringify(values.docsPattern)}`);
  }
  return problems;
}

/** The whole rule object to save, or null while the form has a problem. */
export function rulesFromForm(form: ReviewerForm): ReviewerRules | null {
  if (formProblems(form).length > 0) return null;
  return formValues(form) as ReviewerRules;
}

export type ReviewerField = "mode" | "settleMinutes" | "maxPerDay" | "skipAuthors" | "skipBranchPrefixes" | "docsPattern";

/** Each field's problem in plain words: the same verdict as `formProblems`, said for a person. */
export function fieldProblems(form: ReviewerForm): Partial<Record<ReviewerField, string>> {
  const out: Partial<Record<ReviewerField, string>> = {};
  const values = formValues(form);
  if (!(REVIEWER_MODES as readonly string[]).includes(values.mode)) out.mode = "Pick a mode.";
  if (!wholeAtLeast(values.settleMinutes, 0)) out.settleMinutes = "Enter a whole number, 0 or more.";
  if (!wholeAtLeast(values.maxPerDay, 1)) out.maxPerDay = "Enter a whole number, 1 or more.";
  if (!nonEmptyList(values.skipAuthors)) out.skipAuthors = "Leave no line empty.";
  if (!nonEmptyList(values.skipBranchPrefixes)) out.skipBranchPrefixes = "Leave no line empty.";
  if (!compiles(values.docsPattern)) out.docsPattern = "Enter a regular expression that compiles.";
  return out;
}

/** What the sheet says after a save: `rules-save-model.ts`'s words, naming the reviewer. */
export const saveNotice = (result: ProposeReviewerResult): SaveNotice => rulesSaveNotice(result, "reviewer");

/** What the On/Off switch saves: the base branch's rules with only `enabled` changed. */
export function switchRules(rules: ReviewerRulesView | null, enabled: boolean): ReviewerRules | null {
  return rulesFromForm({ ...formFromView(rules), enabled });
}

/** The rule fields that differ from `base`, `enabled` left out. */
export function reviewerChangedCount(form: ReviewerForm, base: ReviewerForm): number {
  const { enabled: _a, ...a } = formValues(form);
  const { enabled: _b, ...b } = formValues(base);
  return changedFields(a, b, Object.keys(a) as (keyof typeof a)[]).length;
}

/** Whether a save landed: anything but a refusal reached the base branch or a PR. */
const settled = (notice: (body: ProposeReviewerResult) => SaveNotice) => (body: ProposeReviewerResult) => ({
  landed: body.outcome !== "refused",
  notice: notice(body),
});

/** The reviewer rules form's fields for the form draft session (#328). */
export const reviewerFields: FormFields<ReviewerView, ReviewerForm, { rules: ReviewerRules }, ProposeReviewerResult> = {
  fromView: (view) => formFromView(view.rules),
  changedCount: reviewerChangedCount,
  problems: formProblems,
  body(form) {
    const rules = rulesFromForm(form);
    return rules === null ? null : { rules };
  },
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${formProblems(form).join("; ")}` }),
  // An answer without an outcome is not one the sheet can read: the session refuses it as empty.
  answer: (value) =>
    typeof value === "object" && value !== null && (value as { outcome?: unknown }).outcome !== undefined ? (value as ProposeReviewerResult) : null,
  settle: settled(saveNotice),
  // The kill switch saves on its own, so a new read's On/Off wins even over an edited draft.
  follows: "enabled",
};

/** The switch's settle: a rules save's landing rule, in the switch's words. */
export const reviewerSwitchSettle = (enabled: boolean) => settled((body) => switchNotice(body, "reviewer", enabled));
