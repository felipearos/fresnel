// @vitest-environment node
/**
 * The reviewer's rules, each case with its whole list of messages in order:
 * the config check and the settings form both show these texts.
 */
import { describe, expect, it } from "vitest";

import { REVIEWER_MODES, REVIEWER_RULE_DEFAULTS, REVIEWER_RULE_KEYS, reviewerRuleProblems } from "./reviewer-rules";

type Block = Record<string, unknown>;

/** A block as the settings form sends it: every rule key, a typed non-number as its text, an empty field as "". */
const edit = (patch: Block): Block => ({ ...REVIEWER_RULE_DEFAULTS, ...patch });

const FORM_CASES: [string, Block, string[]][] = [
  ["the defaults", edit({}), []],
  ["comment mode", edit({ mode: "comment" }), []],
  ["an unknown mode", edit({ mode: "file" }), [`'reviewer.mode' must be 'observe' or 'comment'; got "file"`]],
  // Zero is a rule, not a mistake: review a head as soon as it is pushed.
  ["a zero settle window", edit({ settleMinutes: 0 }), []],
  ["a negative settle window", edit({ settleMinutes: -1 }), ["'reviewer.settleMinutes' must be a whole number of at least 0; got -1"]],
  ["a fractional settle window", edit({ settleMinutes: 1.5 }), ["'reviewer.settleMinutes' must be a whole number of at least 0; got 1.5"]],
  ["a typed settle window", edit({ settleMinutes: "soon" }), [`'reviewer.settleMinutes' must be a whole number of at least 0; got "soon"`]],
  ["zero per day", edit({ maxPerDay: 0 }), ["'reviewer.maxPerDay' must be a whole number of at least 1; got 0"]],
  ["an empty daily cap", edit({ maxPerDay: "" }), [`'reviewer.maxPerDay' must be a whole number of at least 1; got ""`]],
  ["switched off", edit({ enabled: false }), []],
  [
    "several problems at once",
    edit({ mode: "loud", settleMinutes: -2, maxPerDay: 0 }),
    [
      `'reviewer.mode' must be 'observe' or 'comment'; got "loud"`,
      "'reviewer.settleMinutes' must be a whole number of at least 0; got -2",
      "'reviewer.maxPerDay' must be a whole number of at least 1; got 0",
    ],
  ],
  ["a custom author list", edit({ skipAuthors: ["acme-bot", "renovate[bot]"] }), []],
  ["custom branch prefixes", edit({ skipBranchPrefixes: ["bump/", "release-"] }), []],
  ["empty lists", edit({ skipAuthors: [], skipBranchPrefixes: [] }), []],
  [
    "a docs pattern that does not compile",
    edit({ docsPattern: "(" }),
    [`'reviewer.docsPattern' must be a regular expression over a changed path; got "("`],
  ],
  ["an empty docs pattern", edit({ docsPattern: "" }), [`'reviewer.docsPattern' must be a regular expression over a changed path; got ""`]],
  ["a custom docs pattern", edit({ docsPattern: "^site/" }), []],
  [
    "a tests pattern that does not compile",
    edit({ testsPattern: "(" }),
    [`'reviewer.testsPattern' must be a regular expression over a changed path; got "("`],
  ],
  ["an empty tests pattern", edit({ testsPattern: "" }), [`'reviewer.testsPattern' must be a regular expression over a changed path; got ""`]],
  ["a custom tests pattern", edit({ testsPattern: "^spec/" }), []],
  [
    "several problems at once, the pattern among them",
    edit({ mode: "loud", maxPerDay: 0, docsPattern: "[" }),
    [
      `'reviewer.mode' must be 'observe' or 'comment'; got "loud"`,
      "'reviewer.maxPerDay' must be a whole number of at least 1; got 0",
      `'reviewer.docsPattern' must be a regular expression over a changed path; got "["`,
    ],
  ],
];

/** What only a hand-edited file can hold: the form always sends every key, and drops a blank line from a list. */
const FILE_CASES: [string, Block, string[]][] = [
  ["an empty block", {}, []],
  ["an enabled that is no boolean", { enabled: "no" }, [`'reviewer.enabled' must be true or false; got "no"`]],
  ["a blank author", { skipAuthors: ["acme-bot", "  "] }, [`'reviewer.skipAuthors' must be a list of non-empty strings; got ["acme-bot","  "]`]],
  ["an empty branch prefix", { skipBranchPrefixes: [""] }, [`'reviewer.skipBranchPrefixes' must be a list of non-empty strings; got [""]`]],
  ["an author that is no string", { skipAuthors: [3] }, ["'reviewer.skipAuthors' must be a list of non-empty strings; got [3]"]],
  [
    "skip lists that are no lists",
    { skipAuthors: "acme-bot", skipBranchPrefixes: {} },
    [
      `'reviewer.skipAuthors' must be a list of non-empty strings; got "acme-bot"`,
      "'reviewer.skipBranchPrefixes' must be a list of non-empty strings; got {}",
    ],
  ],
  ["a docs pattern that is no string", { docsPattern: 3 }, ["'reviewer.docsPattern' must be a regular expression over a changed path; got 3"]],
  ["a tests pattern that is no string", { testsPattern: 3 }, ["'reviewer.testsPattern' must be a regular expression over a changed path; got 3"]],
  [
    "every rule bad at once, in document order",
    { testsPattern: null, docsPattern: null, skipBranchPrefixes: null, skipAuthors: null, maxPerDay: null, settleMinutes: null, mode: null, enabled: null },
    [
      "'reviewer.enabled' must be true or false; got null",
      "'reviewer.mode' must be 'observe' or 'comment'; got null",
      "'reviewer.settleMinutes' must be a whole number of at least 0; got null",
      "'reviewer.maxPerDay' must be a whole number of at least 1; got null",
      "'reviewer.skipAuthors' must be a list of non-empty strings; got null",
      "'reviewer.skipBranchPrefixes' must be a list of non-empty strings; got null",
      "'reviewer.docsPattern' must be a regular expression over a changed path; got null",
      "'reviewer.testsPattern' must be a regular expression over a changed path; got null",
    ],
  ],
];

describe("the reviewer's rules", () => {
  it.each(FORM_CASES)("%s", (_label, block, problems) => {
    expect(reviewerRuleProblems(block)).toEqual(problems);
  });

  it.each(FILE_CASES)("by hand: %s", (_label, block, problems) => {
    expect(reviewerRuleProblems(block)).toEqual(problems);
  });

  it.each(REVIEWER_MODES)("accepts the mode %s", (mode) => {
    expect(reviewerRuleProblems({ mode })).toEqual([]);
  });

  it("reviews at most eighty pull requests a day by default", () => {
    expect(REVIEWER_RULE_DEFAULTS.maxPerDay).toBe(80);
  });

  it("has a default for exactly the rule keys", () => {
    expect(Object.keys(REVIEWER_RULE_DEFAULTS).sort()).toEqual([...REVIEWER_RULE_KEYS].sort());
  });
});
