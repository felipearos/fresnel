/**
 * Where a phone's quality-vs-cost plot puts its marks (#1053), pure so it is
 * tested in node. One SVG user unit is one CSS px here, so a 12 px number and a
 * 6 px mark have the size this file reckons with; the component only draws.
 */
import type { QualityCostPlot } from "./evals-model";

/** The drawing's size, and the margins its axes sit in. */
export interface PlotFrame { width: number; height: number; left: number; right: number; top: number; bottom: number }

export interface PlotMark {
  /** The arm's place in the plot's points, from 1: the same on both of its marks and in the list under the plot. */
  number: number;
  kind: "score" | "held-out";
  x: number;
  y: number;
  partial: boolean;
  /** The centre of the number's text. */
  label: { x: number; y: number };
}

export interface PlacedPlot {
  /** The known-cost axis, from cost 0 to the plot's largest. */
  x0: number;
  x1: number;
  /** The pixel of quality 0 (the bottom) and of quality 1 (the top). */
  y0: number;
  y1: number;
  /** Where the arms with an unknown cost sit, left of the axis; null when every cost is known. */
  lane: { from: number; to: number } | null;
  marks: PlotMark[];
  /** The line joining an arm's score to its held-out mark. */
  stems: { x: number; from: number; to: number }[];
}

export const LANE_WIDTH = 64;
export const MARK_RADIUS = 6;
export const LABEL_HEIGHT = 12;
const DIGIT_WIDTH = 8;
/** Air between a mark and its number. */
const LABEL_GAP = 2;
/** How much further out each next try sits, and how many there are. */
const RING_STEP = 6;
const RINGS = 8;

interface Point { x: number; y: number }
interface Box { left: number; right: number; top: number; bottom: number }

export const labelWidth = (number: number): number => String(number).length * DIGIT_WIDTH;

const boxAt = (centre: Point, width: number): Box => ({
  left: centre.x - width / 2,
  right: centre.x + width / 2,
  top: centre.y - LABEL_HEIGHT / 2,
  bottom: centre.y + LABEL_HEIGHT / 2,
});

const overlap = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/** How much of a mark a box covers, reckoned on the mark's square; 0 when the box misses the circle itself. */
function markOverlap(box: Box, mark: Point): number {
  const dx = mark.x - Math.min(Math.max(mark.x, box.left), box.right);
  const dy = mark.y - Math.min(Math.max(mark.y, box.top), box.bottom);
  if (Math.hypot(dx, dy) >= MARK_RADIUS) return 0;
  return overlap(box, { left: mark.x - MARK_RADIUS, right: mark.x + MARK_RADIUS, top: mark.y - MARK_RADIUS, bottom: mark.y + MARK_RADIUS });
}

/** The places a mark's number may take, best first: right, left, above, below, the diagonals, then the same further out. */
function labelPlaces(mark: Point, width: number): Point[] {
  const places: Point[] = [];
  for (let ring = 0; ring < RINGS; ring += 1) {
    const out = MARK_RADIUS + LABEL_GAP + ring * RING_STEP;
    const across = out + width / 2;
    const up = out + LABEL_HEIGHT / 2;
    // A diagonal's nearest corner sits `out` from the mark's centre, as a side's edge does.
    const corner = out * Math.SQRT1_2;
    const acrossCorner = corner + width / 2;
    const upCorner = corner + LABEL_HEIGHT / 2;
    for (const [dx, dy] of [
      [across, 0], [-across, 0], [0, -up], [0, up],
      [acrossCorner, -upCorner], [-acrossCorner, -upCorner], [acrossCorner, upCorner], [-acrossCorner, upCorner],
    ] as const) places.push({ x: mark.x + dx, y: mark.y + dy });
  }
  return places;
}

/** The first free place inside the frame, else the one that covers least. */
function placeLabel(mark: Point, width: number, frame: PlotFrame, marks: readonly Point[], taken: readonly Box[]): Point {
  const places = labelPlaces(mark, width);
  const inside = places.filter((place) => {
    const box = boxAt(place, width);
    return box.left >= 0 && box.right <= frame.width && box.top >= 0 && box.bottom <= frame.height;
  });
  let best: { place: Point; covered: number } | null = null;
  // A frame too small for any place still gets a number, cut by its edge.
  for (const place of inside.length > 0 ? inside : places) {
    const box = boxAt(place, width);
    const covered = marks.reduce((sum, other) => sum + markOverlap(box, other), 0) + taken.reduce((sum, other) => sum + overlap(box, other), 0);
    if (covered === 0) return place;
    if (best === null || covered < best.covered) best = { place, covered };
  }
  return best?.place ?? { x: mark.x, y: mark.y };
}

export function placePlot(plot: QualityCostPlot, frame: PlotFrame): PlacedPlot {
  const lane = plot.anyUnknownCost ? { from: frame.left, to: frame.left + LANE_WIDTH } : null;
  const x0 = lane?.to ?? frame.left;
  const x1 = frame.width - frame.right;
  const y0 = frame.height - frame.bottom;
  const y1 = frame.top;
  const yOf = (quality: number) => y0 - quality * (y0 - y1);

  const drawn = plot.points
    .map((point, index) => ({ point, number: index + 1 }))
    .filter(({ point }) => point.y !== null || point.heldOutY !== null);
  const unknown = drawn.filter(({ point }) => point.cost === null);
  // The lane's own edges stay a mark's radius clear, so no unknown cost touches the axis and reads as zero.
  const laneX = (place: number) => frame.left + MARK_RADIUS + ((place + 0.5) / unknown.length) * (LANE_WIDTH - 2 * MARK_RADIUS);

  const bare: Omit<PlotMark, "label">[] = [];
  const stems: PlacedPlot["stems"] = [];
  for (const arm of drawn) {
    const { point, number } = arm;
    const x = point.cost === null ? laneX(unknown.indexOf(arm)) : x0 + (point.cost / plot.xMax) * (x1 - x0);
    if (point.y !== null) bare.push({ number, kind: "score", x, y: yOf(point.y), partial: point.costPartial });
    if (point.heldOutY !== null) bare.push({ number, kind: "held-out", x, y: yOf(point.heldOutY), partial: point.costPartial });
    if (point.y !== null && point.heldOutY !== null) stems.push({ x, from: yOf(point.y), to: yOf(point.heldOutY) });
  }

  // Labels go after every mark has its place: a number must also miss the marks of the arms after it.
  const taken: Box[] = [];
  const marks = bare.map((mark): PlotMark => {
    const width = labelWidth(mark.number);
    const label = placeLabel(mark, width, frame, bare, taken);
    taken.push(boxAt(label, width));
    return { ...mark, label };
  });
  return { x0, x1, y0, y1, lane, marks, stems };
}
