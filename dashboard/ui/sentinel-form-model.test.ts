// @vitest-environment node
import { describe, expect, it } from "vitest";

import { SENTINEL_RULE_DEFAULTS, SENTINEL_RULE_KEYS } from "../../loop/sentinel-rules";
import {
  applySentinelPreset,
  fieldProblems,
  formFromView,
  formProblems,
  formValues,
  rulesFromForm,
  saveNotice,
  sentinelChangedCount,
  sentinelPresetOf,
  sentinelFields,
  sentinelPresetSummary,
  sentinelSwitchSettle,
  switchRules,
  type SentinelForm,
} from "./sentinel-form-model";

const DEFAULT_FORM: SentinelForm = {
  enabled: true,
  lookbackHours: "24",
  minEvents: "10",
  minUsers: "2",
  maxPerDay: "5",
  mode: "observe",
};

const edit = (patch: Partial<SentinelForm>): SentinelForm => ({ ...DEFAULT_FORM, ...patch });

describe("formFromView", () => {
  it("fills every key from the defaults when there is no block", () => {
    expect(formFromView(null)).toEqual(DEFAULT_FORM);
    expect(formFromView({})).toEqual(DEFAULT_FORM);
  });

  it("keeps the keys the block sets and fills the rest", () => {
    expect(formFromView({ lookbackHours: 6, minUsers: 3, mode: "file" })).toEqual({ ...DEFAULT_FORM, lookbackHours: "6", minUsers: "3", mode: "file" });
  });
});

describe("formValues", () => {
  it("has one field for each of the harness's rule keys, and no other", () => {
    expect(Object.keys(DEFAULT_FORM).sort()).toEqual([...SENTINEL_RULE_KEYS].sort());
    expect(Object.keys(formValues(DEFAULT_FORM)).sort()).toEqual([...SENTINEL_RULE_KEYS].sort());
  });

  it("sends a typed non-number as its trimmed text and an empty field as an empty string, which the rules then refuse", () => {
    expect(formValues(edit({ lookbackHours: " a day ", minUsers: "" }))).toMatchObject({ lookbackHours: "a day", minUsers: "", minEvents: 10 });
  });

  it("sends the switch as it stands", () => {
    expect(formValues(edit({ enabled: false })).enabled).toBe(false);
  });
});

describe("formProblems", () => {
  it("accepts the defaults", () => {
    expect(formProblems(DEFAULT_FORM)).toEqual([]);
  });

  it("refuses a lookback that is not a positive number", () => {
    expect(formProblems(edit({ lookbackHours: "0" }))).toEqual(["'sentinel.lookbackHours' must be a positive number; got 0"]);
    expect(formProblems(edit({ lookbackHours: "abc" }))).toEqual(['\'sentinel.lookbackHours\' must be a positive number; got "abc"']);
    expect(formProblems(edit({ lookbackHours: "" }))).toEqual(['\'sentinel.lookbackHours\' must be a positive number; got ""']);
    expect(formProblems(edit({ lookbackHours: "1.5" }))).toEqual([]);
  });

  it("refuses a bar or cap that is not a whole number of at least 1", () => {
    expect(formProblems(edit({ minEvents: "0" }))).toEqual(["'sentinel.minEvents' must be a whole number of at least 1; got 0"]);
    expect(formProblems(edit({ minUsers: "1.5" }))).toEqual(["'sentinel.minUsers' must be a whole number of at least 1; got 1.5"]);
    expect(formProblems(edit({ maxPerDay: "many" }))).toEqual(['\'sentinel.maxPerDay\' must be a whole number of at least 1; got "many"']);
  });

  it("refuses an unknown mode", () => {
    expect(formProblems(edit({ mode: "act" }))).toEqual(["'sentinel.mode' must be 'observe' or 'file'; got \"act\""]);
  });
});

describe("rulesFromForm", () => {
  it("turns a valid form into the whole rule object", () => {
    expect(rulesFromForm(formFromView(null))).toEqual(SENTINEL_RULE_DEFAULTS);
    expect(rulesFromForm(edit({ lookbackHours: "12", minEvents: "4", minUsers: "1", maxPerDay: "3", mode: "file" }))).toEqual({
      enabled: true,
      lookbackHours: 12,
      minEvents: 4,
      minUsers: 1,
      maxPerDay: 3,
      mode: "file",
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

  it("names the sentinel when the rules were committed", () => {
    const committed = saveNotice({ outcome: "committed", commit: { branch: "main", sha: "0123456789abcdef", subject: "s" } });
    expect(committed).toEqual({ tone: "good", text: "Saved to main (0123456). The sentinel picks it up on its next poll." });
  });
});

describe("switchRules (#789)", () => {
  it("sends the base branch's rules as they stand, every default spelled, with only `enabled` changed", () => {
    expect(switchRules({ lookbackHours: 6, mode: "file" }, false)).toEqual({ ...SENTINEL_RULE_DEFAULTS, lookbackHours: 6, mode: "file", enabled: false });
    expect(switchRules({ enabled: false, minUsers: 4 }, true)).toEqual({ ...SENTINEL_RULE_DEFAULTS, minUsers: 4, enabled: true });
    expect(switchRules(null, false)).toEqual({ ...SENTINEL_RULE_DEFAULTS, enabled: false });
  });

  it("sends nothing when the base branch's rules would be refused", () => {
    expect(switchRules({ maxPerDay: 0 }, false)).toBeNull();
  });

  it("is seeded from the base branch's `enabled`, on when absent", () => {
    expect(formFromView({ enabled: false }).enabled).toBe(false);
    expect(formFromView({}).enabled).toBe(true);
  });
});

describe("fieldProblems", () => {
  it("reaches the same verdict as formProblems, in plain words", () => {
    const cases = [DEFAULT_FORM, edit({ lookbackHours: "0" }), edit({ minEvents: "1.5" }), edit({ maxPerDay: "" }), edit({ mode: "loud" })];
    for (const form of cases) expect(Object.keys(fieldProblems(form)).length > 0).toBe(formProblems(form).length > 0);
    expect(fieldProblems(edit({ minEvents: "1.5" }))).toEqual({ minEvents: "Enter a whole number, 1 or more." });
  });
});

describe("sensitivity presets", () => {
  it("reads the defaults as Balanced, sets only the incident bar, and stays valid", () => {
    expect(sentinelPresetOf(DEFAULT_FORM)).toBe("balanced");
    expect(sentinelPresetOf(edit({ minUsers: "9" }))).toBe("custom");
    for (const preset of ["relaxed", "balanced", "strict"] as const) {
      const form = applySentinelPreset(edit({ maxPerDay: "3" }), preset);
      expect(sentinelPresetOf(form)).toBe(preset);
      expect(form.maxPerDay).toBe("3");
      expect(formProblems(form)).toEqual([]);
    }
  });
});

describe("sentinelChangedCount", () => {
  it("counts changed rule fields by value, never the switch", () => {
    expect(sentinelChangedCount(edit({ enabled: false, lookbackHours: "24.0" }), DEFAULT_FORM)).toBe(0);
    expect(sentinelChangedCount(applySentinelPreset(DEFAULT_FORM, "strict"), DEFAULT_FORM)).toBe(2);
  });
});

describe("sentinelPresetSummary", () => {
  it("says either bar qualifies, as the gate reads them", () => {
    expect(sentinelPresetSummary({ minEvents: "10", minUsers: "1" })).toBe("10 events or 1 user");
  });
});

// The fields the form draft session (#329) is handed; the session's own rules are `form-draft-session.test.ts`'s.
describe("sentinelFields", () => {
  const view = { baseBranch: "main", rostered: true, configured: true, rules: { mode: "file" as const }, pending: null, configChanges: "commit" as const };

  it("reads the view's rules into the session's form", () => {
    expect(sentinelFields.fromView(view)).toEqual(edit({ mode: "file" }));
    expect(sentinelFields.fromView({ ...view, rules: null })).toEqual(DEFAULT_FORM);
  });

  it("counts changed rules, never the switch, and follows the switch", () => {
    expect(sentinelFields.changedCount(edit({ enabled: false }), DEFAULT_FORM)).toBe(0);
    expect(sentinelFields.changedCount(edit({ mode: "file", maxPerDay: "9" }), DEFAULT_FORM)).toBe(2);
    expect(sentinelFields.follows).toBe("enabled");
  });

  it("builds no body for a form with problems, and says why in the sheet's words", () => {
    expect(sentinelFields.body(edit({ maxPerDay: "0" }))).toBeNull();
    expect(sentinelFields.body(DEFAULT_FORM)).toEqual({ rules: rulesFromForm(DEFAULT_FORM) });
    expect(sentinelFields.problems(edit({ mode: "loud" }))).toEqual(formProblems(edit({ mode: "loud" })));
    expect(sentinelFields.notSaved(edit({ mode: "loud" }))).toEqual({
      tone: "bad",
      text: "Not saved: 'sentinel.mode' must be 'observe' or 'file'; got \"loud\"",
    });
  });

  it("reads only an answer that carries an outcome", () => {
    for (const value of [null, undefined, "", 0, {}, { outcome: undefined }, { why: "x" }]) expect(sentinelFields.answer(value)).toBeNull();
    const refused = { outcome: "refused", why: "no" };
    expect(sentinelFields.answer(refused)).toBe(refused);
  });

  it("lands every answer but a refusal, the switch in its own words", () => {
    const committed = { outcome: "committed" as const, commit: { branch: "main", sha: "abcdef1234", subject: "s" } };
    expect(sentinelFields.settle({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(sentinelFields.settle(committed)).toEqual({ landed: true, notice: saveNotice(committed) });
    expect(sentinelSwitchSettle(false)({ outcome: "refused", why: "no" }).landed).toBe(false);
    expect(sentinelSwitchSettle(false)(committed)).toEqual({
      landed: true,
      notice: { tone: "good", text: "Switched off on main (abcdef1). The sentinel stops on its next poll." },
    });
  });
});
