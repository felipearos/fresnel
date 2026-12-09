// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  fieldProblems,
  formFromView,
  formProblems,
  reviewerChangedCount,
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
});
