// @vitest-environment node
import { describe, expect, it } from "vitest";

import { plainProblems, problemField } from "./rule-problems";

describe("problemField", () => {
  it.each([
    ["'sentinel.maxPerDay' must be a whole number of at least 1; got 0", "maxPerDay"],
    ["'verifier.revert.minUsers' must be a whole number of at least 1; got 0", "minUsers"],
    ["'verifier.checkIns[12]' must be a positive number; got \"x\"", "checkIns"],
    ["'verifier.follow' must follow loop PRs, human PRs or both", "follow"],
    ["unknown key 'verifier.bogus'", null],
    ["'verifier' must be an object", null],
  ])("reads %s as %s", (problem, field) => {
    expect(problemField(problem)).toBe(field);
  });
});

describe("plainProblems", () => {
  const words = { mode: "Pick a mode.", maxPerDay: "Enter a whole number, 1 or more." };

  it("gives the words of the fields with a problem, and of no other", () => {
    expect(plainProblems([], words)).toEqual({});
    expect(plainProblems(["'sentinel.mode' must be 'observe' or 'file'; got \"act\""], words)).toEqual({ mode: "Pick a mode." });
  });
});
