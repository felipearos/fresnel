/**
 * The reviewer rules form's state and rules (loggd#3618), kept apart from the
 * React so they can be tested without a DOM.
 *
 * `formProblems` asks the harness's own checks, in the rule leaf
 * `loop/reviewer-rules.ts`, so a form cannot accept what the save then refuses,
 * or say it differently. What is the form's own is here: from the typed text
 * to a value, and each field's problem in plain words.
 */
import type { ProposeReviewerResult, ReviewerRules, ReviewerRulesView, ReviewerView } from "../contracts";
import { REVIEWER_RULE_DEFAULTS, reviewerRuleProblems } from "../../loop/reviewer-rules";
import type { FormFields } from "./form-draft-session";
import { plainProblems } from "./rule-problems";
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
  /** As `docsPattern`, for test files. */
  testsPattern: string;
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
    testsPattern: block.testsPattern,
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

// A type, not an interface: only a type passes as the plain record the harness's check takes.
export type ReviewerFormValues = {
  enabled: boolean;
  mode: string;
  settleMinutes: number | string;
  maxPerDay: number | string;
  skipAuthors: string[];
  skipBranchPrefixes: string[];
  docsPattern: string;
  testsPattern: string;
};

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
    testsPattern: form.testsPattern,
  };
}

/** Every reason the harness would refuse these rules, in its words and its order. */
export const formProblems = (form: ReviewerForm): string[] => reviewerRuleProblems(formValues(form));

/** The whole rule object to save, or null while the form has a problem. */
export function rulesFromForm(form: ReviewerForm): ReviewerRules | null {
  if (formProblems(form).length > 0) return null;
  return formValues(form) as ReviewerRules;
}

export type ReviewerField = "mode" | "settleMinutes" | "maxPerDay" | "skipAuthors" | "skipBranchPrefixes" | "docsPattern" | "testsPattern";

const FIELD_WORDS: Record<ReviewerField, string> = {
  mode: "Pick a mode.",
  settleMinutes: "Enter a whole number, 0 or more.",
  maxPerDay: "Enter a whole number, 1 or more.",
  // The form drops blank lines, so no typed list gets these two.
  skipAuthors: "Leave no line empty.",
  skipBranchPrefixes: "Leave no line empty.",
  docsPattern: "Enter a regular expression that compiles.",
  testsPattern: "Enter a regular expression that compiles.",
};

/** Each field's problem in plain words: the same verdict as `formProblems`, said for a person. */
export const fieldProblems = (form: ReviewerForm): Partial<Record<ReviewerField, string>> => plainProblems(formProblems(form), FIELD_WORDS);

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
