// @vitest-environment node
import { describe, expect, it } from "vitest";

import { VERIFIER_RULE_DEFAULTS, VERIFIER_RULE_KEYS } from "../../loop/verifier-rules";
import {
  applyVerifierPreset,
  fieldProblems,
  formFromView,
  formProblems,
  formValues,
  rulesFromForm,
  saveNotice,
  switchRules,
  verifierChangedCount,
  verifierFields,
  verifierPresetOf,
  verifierPresetSummary,
  verifierSwitchSettle,
  VERIFIER_PRESETS,
  type VerifierForm,
} from "./verifier-model";

const DEFAULT_FORM: VerifierForm = {
  enabled: true,
  windowHours: "24",
  checkIns: "1, 6, 24",
  trafficFloor: true,
  revert: { rateFactor: "5", minEvents: "10", minUsers: "2" },
  follow: { loopPrs: true, humanPrs: true },
  mode: "observe",
};

const edit = (patch: Partial<VerifierForm>): VerifierForm => ({ ...DEFAULT_FORM, ...patch });
const revert = (patch: Partial<VerifierForm["revert"]>): VerifierForm => edit({ revert: { ...DEFAULT_FORM.revert, ...patch } });

describe("formFromView", () => {
  it("fills every key from the defaults when there is no block", () => {
    expect(formFromView(null)).toEqual(DEFAULT_FORM);
    expect(formFromView({})).toEqual(DEFAULT_FORM);
  });

  it("keeps the keys the block sets and fills the rest, per nested key", () => {
    expect(formFromView({ windowHours: 6, checkIns: [1, 6], revert: { minUsers: 3 }, follow: { humanPrs: false }, mode: "act" })).toEqual({
      ...DEFAULT_FORM,
      windowHours: "6",
      checkIns: "1, 6",
      revert: { rateFactor: "5", minEvents: "10", minUsers: "3" },
      follow: { loopPrs: true, humanPrs: false },
      mode: "act",
    });
  });
});

describe("formValues", () => {
  it("has one field for each of the harness's rule keys, and no other", () => {
    expect(Object.keys(DEFAULT_FORM).sort()).toEqual([...VERIFIER_RULE_KEYS].sort());
    expect(Object.keys(formValues(DEFAULT_FORM)).sort()).toEqual([...VERIFIER_RULE_KEYS].sort());
  });

  it("sends a typed non-number as its trimmed text and an empty field as an empty string, which the rules then refuse", () => {
    const values = formValues({ ...revert({ rateFactor: " five ", minEvents: "" }), windowHours: "a day", checkIns: "1,, six" });
    expect(values).toMatchObject({ windowHours: "a day", checkIns: [1, "", "six"], revert: { rateFactor: "five", minEvents: "", minUsers: 2 } });
    expect(formValues(edit({ checkIns: "" })).checkIns).toEqual([]);
  });

  it("sends the switch as it stands", () => {
    expect(formValues(edit({ enabled: false })).enabled).toBe(false);
  });
});

describe("formProblems", () => {
  it("accepts the defaults", () => {
    expect(formProblems(DEFAULT_FORM)).toEqual([]);
  });

  it("refuses a window that is not a positive number", () => {
    expect(formProblems(edit({ windowHours: "0", checkIns: "1" }))).toEqual(["'verifier.windowHours' must be a positive number; got 0"]);
    expect(formProblems(edit({ windowHours: "abc", checkIns: "1" }))).toEqual(['\'verifier.windowHours\' must be a positive number; got "abc"']);
    expect(formProblems(edit({ windowHours: "", checkIns: "1" }))).toEqual(['\'verifier.windowHours\' must be a positive number; got ""']);
  });

  it("refuses empty, non-positive, unordered and out-of-window check-ins", () => {
    expect(formProblems(edit({ checkIns: " " }))).toEqual(["'verifier.checkIns' must be a non-empty list of hours after the deploy; got []"]);
    expect(formProblems(edit({ checkIns: "1, -2" }))).toEqual(["'verifier.checkIns[1]' must be a positive number; got -2"]);
    expect(formProblems(edit({ checkIns: "1, x" }))).toEqual(['\'verifier.checkIns[1]\' must be a positive number; got "x"']);
    expect(formProblems(edit({ checkIns: "6, 6" }))).toEqual(["'verifier.checkIns[1]' must come after 6: check-ins are strictly ascending; got 6"]);
    expect(formProblems(edit({ checkIns: "1, 48" }))).toEqual(["'verifier.checkIns[1]' must be within the 24-hour window; got 48"]);
  });

  it("refuses a rate factor of 1 or less and a minimum that is not a whole number of at least 1", () => {
    expect(formProblems(revert({ rateFactor: "1" }))).toEqual(["'verifier.revert.rateFactor' must be a number greater than 1; got 1"]);
    expect(formProblems(revert({ minEvents: "0" }))).toEqual(["'verifier.revert.minEvents' must be a whole number of at least 1; got 0"]);
    expect(formProblems(revert({ minUsers: "1.5" }))).toEqual(["'verifier.revert.minUsers' must be a whole number of at least 1; got 1.5"]);
  });

  it("refuses following nothing and an unknown mode", () => {
    expect(formProblems(edit({ follow: { loopPrs: false, humanPrs: false } }))).toEqual(["'verifier.follow' must follow loop PRs, human PRs or both"]);
    expect(formProblems(edit({ mode: "loud" }))).toEqual(["'verifier.mode' must be 'observe', 'report' or 'act'; got \"loud\""]);
  });
});

describe("rulesFromForm", () => {
  it("turns a valid form into the whole rule object", () => {
    expect(rulesFromForm(formFromView(null))).toEqual(VERIFIER_RULE_DEFAULTS);
    expect(rulesFromForm(edit({ windowHours: "12", checkIns: "1,3, 12", revert: { rateFactor: "2.5", minEvents: "4", minUsers: "1" }, mode: "act" }))).toEqual({
      ...VERIFIER_RULE_DEFAULTS,
      windowHours: 12,
      checkIns: [1, 3, 12],
      revert: { rateFactor: 2.5, minEvents: 4, minUsers: 1 },
      mode: "act",
    });
  });

  it("is null while the form has a problem", () => {
    expect(rulesFromForm(edit({ mode: "loud" }))).toBeNull();
  });
});

describe("saveNotice", () => {
  it("links the PR when proposed and carries the reason otherwise", () => {
    expect(saveNotice({ outcome: "proposed", pr: { url: "https://github.com/o/r/pull/9", branch: "b", state: "open" } })).toMatchObject({
      tone: "good",
      url: "https://github.com/o/r/pull/9",
    });
    expect(saveNotice({ outcome: "refused", why: "a PR is open" })).toEqual({ tone: "bad", text: "Not saved: a PR is open" });
    expect(saveNotice({ outcome: "pr-failed", why: "gh failed" }).tone).toBe("warn");
  });
});

describe("switchRules (#789)", () => {
  it("sends the base branch's rules as they stand, nested defaults filled, with only `enabled` changed", () => {
    expect(switchRules({ windowHours: 6, checkIns: [1, 6], revert: { minUsers: 3 } }, false)).toEqual({
      ...VERIFIER_RULE_DEFAULTS,
      windowHours: 6,
      checkIns: [1, 6],
      revert: { ...VERIFIER_RULE_DEFAULTS.revert, minUsers: 3 },
      enabled: false,
    });
    expect(switchRules({ enabled: false }, true)).toEqual({ ...VERIFIER_RULE_DEFAULTS, enabled: true });
  });

  it("sends nothing when the base branch's rules would be refused", () => {
    expect(switchRules({ follow: { loopPrs: false, humanPrs: false } }, false)).toBeNull();
  });
});

describe("fieldProblems", () => {
  const cases: VerifierForm[] = [
    DEFAULT_FORM,
    edit({ windowHours: "0", checkIns: "1" }),
    edit({ checkIns: " " }),
    edit({ checkIns: "1, x" }),
    edit({ checkIns: "6, 6" }),
    edit({ checkIns: "1, 48" }),
    revert({ rateFactor: "1" }),
    revert({ minEvents: "0" }),
    revert({ minUsers: "1.5" }),
    edit({ follow: { loopPrs: false, humanPrs: false } }),
    edit({ mode: "loud" }),
  ];

  it("reaches the same verdict as formProblems on every case", () => {
    for (const form of cases) {
      expect(Object.keys(fieldProblems(form)).length > 0, JSON.stringify(form)).toBe(formProblems(form).length > 0);
    }
  });

  it("points at the field and says it in plain words, with no config path", () => {
    expect(fieldProblems(edit({ checkIns: "1, 48" }))).toEqual({ checkIns: "48 h is past the 24 h watch window." });
    expect(fieldProblems(edit({ checkIns: "6, 6" }))).toEqual({ checkIns: "Each check-in must come after the one before: 6 h follows 6 h." });
    expect(fieldProblems(edit({ checkIns: "" }))).toEqual({ checkIns: "List at least one hour after the deploy, e.g. 1, 6, 24." });
    expect(fieldProblems(edit({ checkIns: "1, x, 48" }))).toEqual({ checkIns: "\"x\" isn't a number of hours above 0." });
    // A refused window is no window to hold a check-in to.
    expect(fieldProblems(edit({ windowHours: "0" }))).toEqual({ windowHours: "Enter a number of hours above 0." });
    expect(fieldProblems(revert({ minUsers: "1.5", minEvents: "" }))).toEqual({
      minEvents: "Enter a whole number, 1 or more.",
      minUsers: "Enter a whole number, 1 or more.",
    });
    expect(fieldProblems(revert({ rateFactor: "1" })).rateFactor).toContain("above 1");
    expect(fieldProblems(edit({ follow: { loopPrs: false, humanPrs: false } }))).toEqual({ follow: "Follow loop PRs, human PRs or both." });
    for (const form of cases) for (const text of Object.values(fieldProblems(form))) expect(text).not.toMatch(/verifier\./);
  });
});

describe("sensitivity presets", () => {
  it("reads the defaults as Balanced, and a hand-set bar as custom", () => {
    expect(verifierPresetOf(DEFAULT_FORM)).toBe("balanced");
    expect(verifierPresetOf(revert({ rateFactor: "5.0" }))).toBe("balanced");
    expect(verifierPresetOf(revert({ minUsers: "7" }))).toBe("custom");
  });

  it("sets only the regression bar, and every preset is a valid rule set", () => {
    for (const preset of ["relaxed", "balanced", "strict"] as const) {
      const form = applyVerifierPreset(edit({ windowHours: "12", checkIns: "1, 12" }), preset);
      expect(verifierPresetOf(form)).toBe(preset);
      expect(form.windowHours).toBe("12");
      expect(formProblems(form)).toEqual([]);
    }
  });
});

it("spells a preset's bar with singular nouns where it should", () => {
  expect(verifierPresetSummary(VERIFIER_PRESETS.strict)).toBe("3× the usual rate, and 5 events or 1 user");
});

describe("verifierChangedCount", () => {
  it("counts changed rule fields by value, never the switch", () => {
    expect(verifierChangedCount(DEFAULT_FORM, DEFAULT_FORM)).toBe(0);
    expect(verifierChangedCount(edit({ checkIns: "1,6,24", windowHours: "24.0" }), DEFAULT_FORM)).toBe(0);
    expect(verifierChangedCount(edit({ enabled: false }), DEFAULT_FORM)).toBe(0);
    expect(verifierChangedCount(applyVerifierPreset(edit({ mode: "act" }), "strict"), DEFAULT_FORM)).toBe(4);
  });
});

// The fields the form draft session (#329) is handed; the session's own rules are `form-draft-session.test.ts`'s.
describe("verifierFields", () => {
  const view = { baseBranch: "main", rostered: true, configured: true, rules: { mode: "act" as const }, pending: null, configChanges: "commit" as const };

  it("reads the view's rules into the session's form", () => {
    expect(verifierFields.fromView(view)).toEqual(edit({ mode: "act" }));
    expect(verifierFields.fromView({ ...view, rules: null })).toEqual(DEFAULT_FORM);
  });

  it("counts changed rules, never the switch, and follows the switch", () => {
    expect(verifierFields.changedCount(edit({ enabled: false }), DEFAULT_FORM)).toBe(0);
    expect(verifierFields.changedCount(edit({ mode: "act", windowHours: "6" }), DEFAULT_FORM)).toBe(2);
    expect(verifierFields.follows).toBe("enabled");
  });

  it("builds no body for a form with problems, and says why in the sheet's words", () => {
    expect(verifierFields.body(revert({ minEvents: "0" }))).toBeNull();
    expect(verifierFields.body(DEFAULT_FORM)).toEqual({ rules: rulesFromForm(DEFAULT_FORM) });
    expect(verifierFields.problems(edit({ mode: "loud" }))).toEqual(formProblems(edit({ mode: "loud" })));
    expect(verifierFields.notSaved(edit({ mode: "loud" }))).toEqual({
      tone: "bad",
      text: "Not saved: 'verifier.mode' must be 'observe', 'report' or 'act'; got \"loud\"",
    });
  });

  it("reads only an answer that carries an outcome", () => {
    for (const value of [null, undefined, "", 0, {}, { outcome: undefined }, { why: "x" }]) expect(verifierFields.answer(value)).toBeNull();
    const refused = { outcome: "refused", why: "no" };
    expect(verifierFields.answer(refused)).toBe(refused);
  });

  it("lands every answer but a refusal, the switch in its own words", () => {
    const committed = { outcome: "committed" as const, commit: { branch: "main", sha: "abcdef1234", subject: "s" } };
    expect(verifierFields.settle({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(verifierFields.settle(committed)).toEqual({ landed: true, notice: saveNotice(committed) });
    expect(verifierSwitchSettle(false)({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(verifierSwitchSettle(false)(committed)).toEqual({
      landed: true,
      notice: { tone: "good", text: "Switched off on main (abcdef1). The verifier stops on its next poll." },
    });
  });
});
