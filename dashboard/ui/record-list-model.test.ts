// @vitest-environment node
import { describe, expect, it } from "vitest";

import { barShare, presentFacts, RECORD_LIST_TEXTS, shownGroups } from "./record-list-model";

const GROUPS = [
  { heading: "Today", items: ["a", "b"] },
  { heading: "Yesterday", items: ["c", "d", "e"] },
  { heading: "Older", items: ["f"] },
];

describe("shownGroups", () => {
  it("cuts across a group boundary, and drops the heading of a group with no shown row", () => {
    expect(shownGroups(GROUPS, 3, false)).toEqual({
      groups: [
        { heading: "Today", items: ["a", "b"] },
        { heading: "Yesterday", items: ["c"] },
      ],
      total: 6,
      hidden: 3,
      foldable: true,
    });
    expect(shownGroups(GROUPS, 2, false).groups.map((group) => group.heading)).toEqual(["Today"]);
  });

  it("shows all when asked, and stays foldable so the button can fold it again", () => {
    expect(shownGroups(GROUPS, 3, true)).toEqual({ groups: GROUPS, total: 6, hidden: 0, foldable: true });
  });

  it("has no button when every item fits", () => {
    for (const first of [6, 7, undefined]) {
      expect(shownGroups(GROUPS, first, false)).toEqual({ groups: GROUPS, total: 6, hidden: 0, foldable: false });
    }
  });

  it("shows all for a first that is no count", () => {
    for (const first of [0, -2, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(shownGroups(GROUPS, first, false)).toEqual({ groups: GROUPS, total: 6, hidden: 0, foldable: false });
    }
    expect(shownGroups(GROUPS, 2.9, false).hidden).toBe(4);
  });

  it("leaves empty groups out and does not count them", () => {
    const groups = [{ heading: "None", items: [] }, { items: ["a", "b"] }, { heading: "None either", items: [] }];
    expect(shownGroups(groups, 1, false)).toEqual({ groups: [{ items: ["a"] }], total: 2, hidden: 1, foldable: true });
    expect(shownGroups([], 5, false)).toEqual({ groups: [], total: 0, hidden: 0, foldable: false });
  });
});

describe("RECORD_LIST_TEXTS", () => {
  it("names the total", () => {
    expect(RECORD_LIST_TEXTS.showAll(12)).toBe("Show all 12");
    expect(RECORD_LIST_TEXTS.showFewer).toBe("Show fewer");
  });
});

describe("presentFacts", () => {
  it("leaves out what draws nothing, and keeps a zero", () => {
    expect(presentFacts(["#12", null, false, undefined, "", true, 0, "rafa"])).toEqual(["#12", 0, "rafa"]);
    expect(presentFacts([null, false])).toEqual([]);
    expect(presentFacts()).toEqual([]);
  });
});

describe("barShare", () => {
  it("keeps the bar between empty and full", () => {
    expect([0, 0.4, 1].map(barShare)).toEqual([0, 0.4, 1]);
    expect([-1, 3, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN].map(barShare)).toEqual([0, 1, 1, 0, 0]);
  });
});
