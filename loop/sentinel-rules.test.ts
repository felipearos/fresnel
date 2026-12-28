// @vitest-environment node
/**
 * The sentinel's rules, each case with its whole list of messages in order:
 * the config check and the settings form both show these texts.
 */
import { describe, expect, it } from "vitest";

import { SENTINEL_MODES, SENTINEL_RULE_DEFAULTS, SENTINEL_RULE_KEYS, sentinelRuleProblems } from "./sentinel-rules";

type Block = Record<string, unknown>;

/** A block as the settings form sends it: every rule key, a typed non-number as its text, an empty field as "". */
const edit = (patch: Block): Block => ({ ...SENTINEL_RULE_DEFAULTS, ...patch });

const FORM_CASES: [string, Block, string[]][] = [
  ["the defaults", edit({}), []],
  ["a valid edited set", edit({ lookbackHours: 6, minEvents: 1, minUsers: 7, maxPerDay: 5, mode: "file" }), []],
  ["a fractional lookback", edit({ lookbackHours: 1.5 }), []],
  ["a zero lookback", edit({ lookbackHours: 0 }), ["'sentinel.lookbackHours' must be a positive number; got 0"]],
  ["a negative lookback", edit({ lookbackHours: -1 }), ["'sentinel.lookbackHours' must be a positive number; got -1"]],
  ["a typed lookback", edit({ lookbackHours: "a day" }), [`'sentinel.lookbackHours' must be a positive number; got "a day"`]],
  ["an empty lookback", edit({ lookbackHours: "" }), [`'sentinel.lookbackHours' must be a positive number; got ""`]],
  ["zero min events", edit({ minEvents: 0 }), ["'sentinel.minEvents' must be a whole number of at least 1; got 0"]],
  ["one min event", edit({ minEvents: 1 }), []],
  ["fractional min events", edit({ minEvents: 2.5 }), ["'sentinel.minEvents' must be a whole number of at least 1; got 2.5"]],
  ["zero min users", edit({ minUsers: 0 }), ["'sentinel.minUsers' must be a whole number of at least 1; got 0"]],
  ["typed min users", edit({ minUsers: "two" }), [`'sentinel.minUsers' must be a whole number of at least 1; got "two"`]],
  ["zero per day", edit({ maxPerDay: 0 }), ["'sentinel.maxPerDay' must be a whole number of at least 1; got 0"]],
  ["five per day", edit({ maxPerDay: 5 }), []],
  ["observe mode", edit({ mode: "observe" }), []],
  ["file mode", edit({ mode: "file" }), []],
  ["an unknown mode", edit({ mode: "act" }), [`'sentinel.mode' must be 'observe' or 'file'; got "act"`]],
  ["switched off (#789)", edit({ enabled: false }), []],
  ["switched off in file mode", edit({ enabled: false, mode: "file" }), []],
  [
    "switched off with a bad rule",
    edit({ enabled: false, maxPerDay: 0 }),
    ["'sentinel.maxPerDay' must be a whole number of at least 1; got 0"],
  ],
  [
    "several problems at once",
    edit({ lookbackHours: 0, maxPerDay: -2, mode: "loud" }),
    [
      "'sentinel.lookbackHours' must be a positive number; got 0",
      "'sentinel.maxPerDay' must be a whole number of at least 1; got -2",
      `'sentinel.mode' must be 'observe' or 'file'; got "loud"`,
    ],
  ],
];

/** What only a hand-edited file can hold: the form always sends every key, each of its own shape. */
const FILE_CASES: [string, Block, string[]][] = [
  ["an empty block", {}, []],
  ["an enabled that is no boolean", { enabled: "no" }, [`'sentinel.enabled' must be true or false; got "no"`]],
  [
    "every rule bad at once, in document order",
    { mode: null, maxPerDay: null, minUsers: null, minEvents: null, lookbackHours: null, enabled: null },
    [
      "'sentinel.enabled' must be true or false; got null",
      "'sentinel.lookbackHours' must be a positive number; got null",
      "'sentinel.minEvents' must be a whole number of at least 1; got null",
      "'sentinel.minUsers' must be a whole number of at least 1; got null",
      "'sentinel.maxPerDay' must be a whole number of at least 1; got null",
      "'sentinel.mode' must be 'observe' or 'file'; got null",
    ],
  ],
];

describe("the sentinel's rules", () => {
  it.each(FORM_CASES)("%s", (_label, block, problems) => {
    expect(sentinelRuleProblems(block)).toEqual(problems);
  });

  it.each(FILE_CASES)("by hand: %s", (_label, block, problems) => {
    expect(sentinelRuleProblems(block)).toEqual(problems);
  });

  it.each(SENTINEL_MODES)("accepts the mode %s", (mode) => {
    expect(sentinelRuleProblems({ mode })).toEqual([]);
  });

  it("has a default for exactly the rule keys", () => {
    expect(Object.keys(SENTINEL_RULE_DEFAULTS).sort()).toEqual([...SENTINEL_RULE_KEYS].sort());
  });
});
