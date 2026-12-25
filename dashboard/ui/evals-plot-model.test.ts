import { describe, expect, it } from "vitest";

import type { QualityCostPlot, QualityCostPoint } from "./evals-model";
import { LABEL_HEIGHT, labelWidth, MARK_RADIUS, placePlot, type PlacedPlot, type PlotFrame } from "./evals-plot-model";

const frame: PlotFrame = { width: 326, height: 220, left: 30, right: 16, top: 20, bottom: 40 };

const point = (arm: string, cost: number | null, y: number | null, over: Partial<QualityCostPoint> = {}): QualityCostPoint => ({
  arm, cost, y, quality: y === null ? null : 1 + 4 * y, heldOut: null, heldOutY: null, heldOutLabel: null, costPartial: false, costLabel: "", ...over,
});
const plot = (points: QualityCostPoint[]): QualityCostPlot => {
  const known = points.flatMap((each) => (each.cost === null ? [] : [each.cost]));
  return { unit: "usd", xMax: Math.max(1, ...known), anyKnownCost: known.length > 0, anyUnknownCost: known.length < points.length, points };
};

/** Every label is in the frame, off every mark and off every other label. */
function expectClearLabels(placed: PlacedPlot) {
  const boxes = placed.marks.map(({ number, label }) => ({ x: label.x, y: label.y, half: labelWidth(number) / 2 }));
  boxes.forEach((box, index) => {
    expect(box.x - box.half).toBeGreaterThanOrEqual(0);
    expect(box.x + box.half).toBeLessThanOrEqual(frame.width);
    expect(box.y - LABEL_HEIGHT / 2).toBeGreaterThanOrEqual(0);
    expect(box.y + LABEL_HEIGHT / 2).toBeLessThanOrEqual(frame.height);
    for (const other of boxes.slice(index + 1)) {
      expect(Math.abs(box.x - other.x) >= box.half + other.half || Math.abs(box.y - other.y) >= LABEL_HEIGHT).toBe(true);
    }
    for (const mark of placed.marks) {
      const dx = Math.max(0, Math.abs(mark.x - box.x) - box.half);
      const dy = Math.max(0, Math.abs(mark.y - box.y) - LABEL_HEIGHT / 2);
      expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(MARK_RADIUS);
    }
  });
}

describe("placePlot", () => {
  it("puts known costs on the axis, from the left margin when none is unknown", () => {
    const placed = placePlot(plot([point("a", 2, 1), point("b", 4, 0, { costPartial: true })]), frame);
    expect(placed).toMatchObject({ x0: 30, x1: 310, y0: 180, y1: 20, lane: null, stems: [] });
    expect(placed.marks).toMatchObject([
      { number: 1, kind: "score", x: 170, y: 20, partial: false },
      { number: 2, kind: "score", x: 310, y: 180, partial: true },
    ]);
    // Right of the mark when there is room, left of it at the frame's edge.
    expect(placed.marks[0]!.label).toEqual({ x: 182, y: 20 });
    const edge = placePlot(plot([point("b", 4, 0.5)]), { ...frame, right: 8 });
    expect(edge.marks[0]!.label.x).toBeLessThan(edge.marks[0]!.x);
  });

  it("keeps unknown costs in a lane of their own, each at its own x and clear of the axis", () => {
    const placed = placePlot(plot([point("a", 4, 0.5), point("b", null, 0.5), point("c", null, 0.5), point("d", null, 0.5)]), frame);
    expect(placed.lane).toEqual({ from: 30, to: 94 });
    expect(placed.x0).toBe(94);
    const xs = placed.marks.slice(1).map((mark) => mark.x);
    expect(new Set(xs).size).toBe(3);
    for (const x of xs) {
      expect(x - MARK_RADIUS).toBeGreaterThan(30);
      expect(x + MARK_RADIUS).toBeLessThan(94);
    }
    expectClearLabels(placed);
  });

  it("gives an arm with no score no mark, and the others their own numbers", () => {
    const placed = placePlot(plot([point("a", 1, 0.5), point("b", 2, null), point("c", 4, 0.75)]), frame);
    expect(placed.marks.map((mark) => mark.number)).toEqual([1, 3]);
  });

  it("joins an arm's score and held-out marks under one number", () => {
    const placed = placePlot(plot([point("a", 4, 0.75, { heldOutY: 0.5 }), point("b", 2, null, { heldOutY: 1 })]), frame);
    expect(placed.marks.map((mark) => [mark.number, mark.kind, mark.x, mark.y])).toEqual([
      [1, "score", 310, 60], [1, "held-out", 310, 100], [2, "held-out", 170, 20],
    ]);
    expect(placed.stems).toEqual([{ x: 310, from: 60, to: 100 }]);
  });

  it("keeps the numbers of six arms at nearly one place apart", () => {
    const near = (cost: number, y: number) => Array.from({ length: 6 }, (_, i) => point(`arm-${i}`, cost + i * 0.01, y + i * 0.005, { heldOutY: y - 0.02 }));
    for (const points of [near(4, 0.8), near(4, 0.95), near(0, 0.05), near(2, 0.5)]) {
      const placed = placePlot({ ...plot(points), xMax: 4.05 }, frame);
      expect(placed.marks).toHaveLength(12);
      expectClearLabels(placed);
      expect(placePlot({ ...plot(points), xMax: 4.05 }, frame)).toEqual(placed);
    }
  });

  it("still labels a mark when no place is free", () => {
    const tiny: PlotFrame = { width: 20, height: 14, left: 0, right: 0, top: 0, bottom: 0 };
    const placed = placePlot(plot([point("a", 1, 0.5), point("b", 1, 0.5)]), tiny);
    for (const mark of placed.marks) expect(Number.isFinite(mark.label.x) && Number.isFinite(mark.label.y)).toBe(true);
  });
});
