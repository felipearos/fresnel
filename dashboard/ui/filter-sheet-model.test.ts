// @vitest-environment node
import { describe, expect, it } from "vitest";

import { activeFilters, choicesOf, FILTER_SHEET_TEXTS, type FilterGroup } from "./filter-sheet-model";

const CHOICES = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed", count: 2 },
  { value: "running", label: "Running", count: 0 },
];
const base = { id: "group", label: "Group", choices: CHOICES, onChange: () => {} };
const one = (value: string): FilterGroup => ({ ...base, kind: "one", value, rest: "all" });
const many = (...value: string[]): FilterGroup => ({ ...base, kind: "many", value });
const sort = (value: string): FilterGroup => ({ ...base, kind: "sort", value });

describe("activeFilters", () => {
  it("counts a single choice unless it is the one that filters nothing", () => {
    expect(activeFilters([one("all")])).toBe(0);
    expect(activeFilters([one("failed")])).toBe(1);
  });

  it("counts a group once, however many of its choices are picked", () => {
    expect(activeFilters([many()])).toBe(0);
    expect(activeFilters([many("failed")])).toBe(1);
    expect(activeFilters([many("failed", "running")])).toBe(1);
  });

  it("never counts a sort", () => {
    expect(activeFilters([sort("failed")])).toBe(0);
  });

  it("adds the groups up, and counts a chosen value the data no longer has", () => {
    expect(activeFilters([])).toBe(0);
    expect(activeFilters([one("gone"), many("failed", "running"), sort("running"), one("all"), many()])).toBe(2);
  });
});

describe("choicesOf", () => {
  it("is the group's own choices while each chosen value is among them", () => {
    for (const group of [one("failed"), many(), many("running", "failed"), sort("running")]) {
      expect(choicesOf(group)).toEqual(CHOICES);
    }
  });

  it("adds a chosen value the data no longer has at the end, for every kind", () => {
    for (const group of [one("gone"), many("failed", "gone"), sort("gone")]) {
      expect(choicesOf(group)).toEqual([...CHOICES, { value: "gone", label: "gone" }]);
    }
  });

  it("adds each missing one once, in the order they were chosen", () => {
    expect(choicesOf(many("old", "failed", "gone", "old")).slice(CHOICES.length)).toEqual([
      { value: "old", label: "old" },
      { value: "gone", label: "gone" },
    ]);
  });
});

describe("FILTER_SHEET_TEXTS", () => {
  it("puts the number in the words", () => {
    expect(FILTER_SHEET_TEXTS.active(3)).toBe("3 active");
    expect(FILTER_SHEET_TEXTS.show(12)).toBe("Show 12");
  });
});
