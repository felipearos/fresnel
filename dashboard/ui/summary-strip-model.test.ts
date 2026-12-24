// @vitest-environment node
import { describe, expect, it } from "vitest";

import { nextChoice, shownCounters, STRIP_CUT, STRIP_GAP, STRIP_GAP_MAX, stripGap } from "./summary-strip-model";

const COUNTERS = [
  { id: "running", count: 3 },
  { id: "waiting", count: 0 },
  { id: "failed", count: 1 },
  { id: "odd", count: -1 },
  { id: "unread", count: Number.NaN },
];

describe("shownCounters", () => {
  it("leaves out what counts nothing, in the page's order", () => {
    for (const chosen of [undefined, null, "failed", "gone"]) {
      expect(shownCounters(COUNTERS, chosen).map(({ id }) => id)).toEqual(["running", "failed"]);
    }
  });

  it("keeps the chosen one at zero, in its place", () => {
    expect(shownCounters(COUNTERS, "waiting").map(({ id }) => id)).toEqual(["running", "waiting", "failed"]);
  });
});

describe("nextChoice", () => {
  it("chooses, changes and clears", () => {
    expect(nextChoice(null, "failed")).toBe("failed");
    expect(nextChoice("running", "failed")).toBe("failed");
    expect(nextChoice("failed", "failed")).toBeNull();
  });
});

describe("stripGap", () => {
  it("keeps to its documented sizes", () => {
    expect([STRIP_GAP, STRIP_GAP_MAX, STRIP_CUT]).toEqual([8, 24, 16]);
  });

  it("is the base gap when everything fits, to the pixel", () => {
    expect(stripGap([100, 100, 100], 316)).toBe(8);
    expect(stripGap([100, 100, 100], 900)).toBe(8);
  });

  it("is the base gap with no room or no widths", () => {
    for (const room of [0, -5, Number.NaN]) expect(stripGap([100, 100], room)).toBe(8);
    expect(stripGap([], 300)).toBe(8);
  });

  it("stays at the base gap when that already cuts an item well", () => {
    expect(stripGap([100, 100, 100], 250)).toBe(8);
  });

  it("widens to a real cut when the base gap puts the edge between two items", () => {
    // At 8 the second item ends exactly at the edge; at 24 it hides 16 px.
    expect(stripGap([100, 100, 100], 208)).toBe(24);
    // At 8 the edge is inside the gap after the second item; at 24 it hides 12 px.
    expect(stripGap([100, 100, 100], 212)).toBe(24);
  });

  it("takes the smallest gap that reaches the full cut", () => {
    // The third item hides 6 px at 8, and two more with every px of gap.
    expect(stripGap([100, 100, 100, 100], 310)).toBe(13);
  });

  it("weighs the visible part as well as the hidden one", () => {
    // The second item is 20 px wide: 10 shown and 10 hidden is the best it can do.
    expect(stripGap([100, 20, 100], 122)).toBe(12);
  });

  it("is the base gap when no gap can cut an item", () => {
    expect(stripGap([100, 100], 104)).toBe(8);
  });
});
