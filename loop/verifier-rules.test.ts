// @vitest-environment node
/**
 * The verifier's rules, each case with its whole list of messages in order:
 * the config check and the settings form both show these texts.
 */
import { describe, expect, it } from "vitest";

import { VERIFIER_MODES, VERIFIER_RULE_DEFAULTS, VERIFIER_RULE_KEYS, verifierRuleProblems } from "./verifier-rules";

type Block = Record<string, unknown>;

/** A block as the settings form sends it: every rule key, a typed non-number as its text, an empty field as "". */
const edit = (patch: Block): Block => ({ ...VERIFIER_RULE_DEFAULTS, ...patch });
const revert = (patch: Block): Block => edit({ revert: { ...VERIFIER_RULE_DEFAULTS.revert, ...patch } });

const FORM_CASES: [string, Block, string[]][] = [
  ["the defaults", edit({}), []],
  ["a valid short window", edit({ windowHours: 6, checkIns: [1, 3, 6], mode: "act" }), []],
  ["a valid edited revert rule", revert({ rateFactor: 1.5, minEvents: 1, minUsers: 7 }), []],
  ["one follow box", edit({ follow: { loopPrs: false, humanPrs: true } }), []],
  ["a zero window", edit({ windowHours: 0, checkIns: [1] }), ["'verifier.windowHours' must be a positive number; got 0"]],
  ["a typed window", edit({ windowHours: "a day", checkIns: [1] }), [`'verifier.windowHours' must be a positive number; got "a day"`]],
  ["an empty window", edit({ windowHours: "", checkIns: [1] }), [`'verifier.windowHours' must be a positive number; got ""`]],
  ["no check-ins", edit({ checkIns: [] }), ["'verifier.checkIns' must be a non-empty list of hours after the deploy; got []"]],
  ["a negative check-in", edit({ checkIns: [1, -6, 24] }), ["'verifier.checkIns[1]' must be a positive number; got -6"]],
  ["a typed check-in", edit({ checkIns: [1, "six"] }), [`'verifier.checkIns[1]' must be a positive number; got "six"`]],
  ["an empty check-in", edit({ checkIns: [1, "", 6] }), [`'verifier.checkIns[1]' must be a positive number; got ""`]],
  [
    "check-ins out of order",
    edit({ checkIns: [6, 1, 24] }),
    ["'verifier.checkIns[1]' must come after 6: check-ins are strictly ascending; got 1"],
  ],
  ["a repeated check-in", edit({ checkIns: [1, 1] }), ["'verifier.checkIns[1]' must come after 1: check-ins are strictly ascending; got 1"]],
  [
    "a check-in past the window",
    edit({ windowHours: 12, checkIns: [1, 6, 24] }),
    ["'verifier.checkIns[2]' must be within the 12-hour window; got 24"],
  ],
  ["a rate factor of 1", revert({ rateFactor: 1 }), ["'verifier.revert.rateFactor' must be a number greater than 1; got 1"]],
  ["a typed rate factor", revert({ rateFactor: "five" }), [`'verifier.revert.rateFactor' must be a number greater than 1; got "five"`]],
  ["zero min events", revert({ minEvents: 0 }), ["'verifier.revert.minEvents' must be a whole number of at least 1; got 0"]],
  ["fractional min users", revert({ minUsers: 1.5 }), ["'verifier.revert.minUsers' must be a whole number of at least 1; got 1.5"]],
  ["typed min events", revert({ minEvents: "ten" }), [`'verifier.revert.minEvents' must be a whole number of at least 1; got "ten"`]],
  ["following nothing", edit({ follow: { loopPrs: false, humanPrs: false } }), ["'verifier.follow' must follow loop PRs, human PRs or both"]],
  ["an unknown mode", edit({ mode: "loud" }), [`'verifier.mode' must be 'observe', 'report' or 'act'; got "loud"`]],
  ["switched off (#789)", edit({ enabled: false }), []],
  ["switched off with a bad rule", edit({ enabled: false, windowHours: 0, checkIns: [1] }), ["'verifier.windowHours' must be a positive number; got 0"]],
];

const SHORT_WINDOW = "'verifier.checkIns' must be set when 'verifier.windowHours' is under 24: the default check-ins (1, 6, 24 hours) pass a 6-hour window";

/** What only a hand-edited file can hold: the form always sends every key, each of its own shape. */
const FILE_CASES: [string, Block, string[]][] = [
  ["an empty block", {}, []],
  ["a short window without check-ins", { windowHours: 6 }, [SHORT_WINDOW]],
  ["a window as long as the last default check-in", { windowHours: 24 }, []],
  // The refused window is the one problem: there is no window to hold the default check-ins to.
  ["a refused window without check-ins", { windowHours: -1 }, ["'verifier.windowHours' must be a positive number; got -1"]],
  ["a check-in past the default window", { checkIns: [1, 25] }, ["'verifier.checkIns[1]' must be within the 24-hour window; got 25"]],
  ["check-ins that are no list", { checkIns: 6 }, ["'verifier.checkIns' must be a non-empty list of hours after the deploy; got 6"]],
  ["a traffic floor that is no boolean", { trafficFloor: "yes" }, [`'verifier.trafficFloor' must be true or false; got "yes"`]],
  ["a revert that is no object", { revert: 5 }, ["'verifier.revert' must be an object of 'rateFactor', 'minEvents' and 'minUsers'; got 5"]],
  ["a revert that is a list", { revert: [5] }, ["'verifier.revert' must be an object of 'rateFactor', 'minEvents' and 'minUsers'; got [5]"]],
  ["an empty revert", { revert: {} }, []],
  ["an unknown revert key", { revert: { minErrors: 1 } }, ["unknown key 'verifier.revert.minErrors'"]],
  [
    "revert thresholds that are booleans",
    { revert: { rateFactor: true, minEvents: true, minUsers: false } },
    [
      "'verifier.revert.rateFactor' must be a number greater than 1; got true",
      "'verifier.revert.minEvents' must be a whole number of at least 1; got true",
      "'verifier.revert.minUsers' must be a whole number of at least 1; got false",
    ],
  ],
  ["a follow that is no object", { follow: "all" }, [`'verifier.follow' must be an object of 'loopPrs' and 'humanPrs'; got "all"`]],
  ["a follow that is null", { follow: null }, ["'verifier.follow' must be an object of 'loopPrs' and 'humanPrs'; got null"]],
  ["an unknown follow key", { follow: { botPrs: true } }, ["unknown key 'verifier.follow.botPrs'"]],
  ["a follow box that is no boolean", { follow: { loopPrs: "yes" } }, [`'verifier.follow.loopPrs' must be true or false; got "yes"`]],
  ["one follow box off, the other left out", { follow: { loopPrs: false } }, []],
  ["an enabled that is no boolean", { enabled: "no" }, [`'verifier.enabled' must be true or false; got "no"`]],
  [
    "every rule bad at once, in document order",
    { mode: 1, enabled: 0, follow: 1, revert: 1, trafficFloor: 1, checkIns: 1, windowHours: 0 },
    [
      "'verifier.windowHours' must be a positive number; got 0",
      "'verifier.checkIns' must be a non-empty list of hours after the deploy; got 1",
      "'verifier.trafficFloor' must be true or false; got 1",
      "'verifier.revert' must be an object of 'rateFactor', 'minEvents' and 'minUsers'; got 1",
      "'verifier.follow' must be an object of 'loopPrs' and 'humanPrs'; got 1",
      "'verifier.enabled' must be true or false; got 0",
      "'verifier.mode' must be 'observe', 'report' or 'act'; got 1",
    ],
  ],
];

describe("the verifier's rules", () => {
  it.each(FORM_CASES)("%s", (_label, block, problems) => {
    expect(verifierRuleProblems(block)).toEqual(problems);
  });

  it.each(FILE_CASES)("by hand: %s", (_label, block, problems) => {
    expect(verifierRuleProblems(block)).toEqual(problems);
  });

  it.each(VERIFIER_MODES)("accepts the mode %s", (mode) => {
    expect(verifierRuleProblems({ mode })).toEqual([]);
  });

  it("has a default for exactly the rule keys", () => {
    expect(Object.keys(VERIFIER_RULE_DEFAULTS).sort()).toEqual([...VERIFIER_RULE_KEYS].sort());
  });
});
