// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  fieldProblems,
  formFromView,
  formProblems,
  reviewerChangedCount,
  reviewerFields,
  reviewerSwitchSettle,
  rulesFromForm,
  saveNotice,
  switchRules,
  type ReviewerForm,
} from "./reviewer-form-model";

const DEFAULT_FORM: ReviewerForm = { enabled: true, mode: "observe", settleMinutes: "5", maxPerDay: "40" };
const edit = (patch: Partial<ReviewerForm>): ReviewerForm => ({ ...DEFAULT_FORM, ...patch });

describe("the reviewer form", () => {
  it("fills every key from the defaults when there is no block, and keeps the keys a block sets", () => {
    expect(formFromView(null)).toEqual(DEFAULT_FORM);
    expect(formFromView({ mode: "comment", settleMinutes: 0 })).toEqual(edit({ mode: "comment", settleMinutes: "0" }));
  });

  it("sends numbers, and nothing while a field has a problem", () => {
    expect(rulesFromForm(edit({ mode: "comment", maxPerDay: " 12 " }))).toEqual({ enabled: true, mode: "comment", settleMinutes: 5, maxPerDay: 12 });
    expect(rulesFromForm(edit({ maxPerDay: "0" }))).toBeNull();
    expect(formProblems(edit({ settleMinutes: "x" }))).toEqual(["'reviewer.settleMinutes' must be a whole number of at least 0; got \"x\""]);
    expect(fieldProblems(edit({ mode: "", settleMinutes: "-1", maxPerDay: "1.5" }))).toEqual({
      mode: "Pick a mode.",
      settleMinutes: "Enter a whole number, 0 or more.",
      maxPerDay: "Enter a whole number, 1 or more.",
    });
  });

  it("counts changed rules, never the switch, and switches only `enabled`", () => {
    expect(reviewerChangedCount(edit({ enabled: false, maxPerDay: "40.0" }), DEFAULT_FORM)).toBe(0);
    expect(reviewerChangedCount(edit({ mode: "comment", settleMinutes: "9" }), DEFAULT_FORM)).toBe(2);
    expect(switchRules({ mode: "comment" }, false)).toEqual({ enabled: false, mode: "comment", settleMinutes: 5, maxPerDay: 40 });
  });

  it("names the reviewer after a save", () => {
    const notice = saveNotice({ outcome: "committed", commit: { branch: "main", sha: "abcdef1234", subject: "s" } });
    expect(notice).toEqual({ tone: "good", text: "Saved to main (abcdef1). The reviewer picks it up on its next poll." });
  });

  it("reads the view's rules into the session's form", () => {
    const view = { baseBranch: "main", rostered: true, configured: true, rules: { mode: "comment" as const }, pending: null, configChanges: "commit" as const };
    expect(reviewerFields.fromView(view)).toEqual(edit({ mode: "comment" }));
    expect(reviewerFields.fromView({ ...view, rules: null })).toEqual(DEFAULT_FORM);
  });

  it("builds no body for a form with problems, and says why in the sheet's words", () => {
    expect(reviewerFields.body(edit({ maxPerDay: "0" }))).toBeNull();
    expect(reviewerFields.body(DEFAULT_FORM)).toEqual({ rules: { enabled: true, mode: "observe", settleMinutes: 5, maxPerDay: 40 } });
    expect(reviewerFields.notSaved(edit({ settleMinutes: "x" }))).toEqual({
      tone: "bad",
      text: "Not saved: 'reviewer.settleMinutes' must be a whole number of at least 0; got \"x\"",
    });
  });

  it("reads only an answer that carries an outcome", () => {
    for (const value of [null, undefined, "", 0, {}, { outcome: undefined }, { why: "x" }]) expect(reviewerFields.answer(value)).toBeNull();
    const refused = { outcome: "refused", why: "no" };
    expect(reviewerFields.answer(refused)).toBe(refused);
  });

  it("lands every answer but a refusal", () => {
    const committed = { outcome: "committed" as const, commit: { branch: "main", sha: "abcdef1234", subject: "s" } };
    expect(reviewerFields.settle({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(reviewerFields.settle(committed)).toEqual({ landed: true, notice: saveNotice(committed) });
    expect(reviewerSwitchSettle(false)({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(reviewerSwitchSettle(false)(committed)).toEqual({
      landed: true,
      notice: { tone: "good", text: "Switched off on main (abcdef1). The reviewer stops on its next poll." },
    });
  });
});
