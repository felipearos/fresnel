import { describe, expect, it } from "vitest";

import type { DailySpendView, SpendWindows } from "../contracts";
import { cacheShare, spendOverview, type SpendRange } from "./spend-model";
import { phoneSpendFigures, tokensSummary } from "./spend-phone-model";
import { calendarDay } from "./time-format";

const TODAY = "2026-12-02";
const tokens = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
const day = (date: string, costUsd: number): DailySpendView => ({ date, models: [{ model: "claude-opus-5", costUsd, tokens }] });
const daily = [day("2026-11-20", 30), day(TODAY, 270)];
const windows: SpendWindows = { last5h: 50, last24h: 10, last7d: 270, total: 400 };

const overview = (range: SpendRange, days: DailySpendView[] = daily) => spendOverview(days, range, TODAY);
const labels = (figures: { label: string }[]) => figures.map((figure) => figure.label);

describe("phoneSpendFigures", () => {
  it.each([
    [1, "Today", "Last 7 days", "$270.00"],
    [7, "Last 7 days", "All logs", "$400.00"],
    [30, "Last 30 days", "Last 7 days", "$270.00"],
    [90, "Last 90 days", "Last 7 days", "$270.00"],
  ] as const)("puts the trailing windows under a %i-day total, the latest first", (range, total, last, value) => {
    const figures = phoneSpendFigures(overview(range), windows);
    expect(figures.total.label).toBe(total);
    expect(figures.row).toEqual([
      { label: "Last 5 hours", value: "$50.00" },
      { label: "Last 24 hours", value: "$10.00" },
      { label: last, value },
    ]);
  });

  it.each([7, 30, 90] as const)("stars the machine's own figures over %i days", (range) => {
    expect(phoneSpendFigures(overview(range), null).row).toEqual([
      { label: "Today", value: "$270.00*" },
      { label: "Busiest day", value: "$270.00*" },
    ]);
  });

  it("says the machine's Today once", () => {
    expect(phoneSpendFigures(overview(1), null)).toEqual({
      total: { label: "Today", value: "$270.00*", average: null },
      row: [],
      above: null,
      hints: [],
    });
  });

  it("gives the total its daily average, but not on Today", () => {
    expect(phoneSpendFigures(overview(30), windows).total).toEqual({ label: "Last 30 days", value: "$300.00", average: "$10.00 a day" });
    expect(phoneSpendFigures(overview(30), null).total).toEqual({ label: "Last 30 days", value: "$300.00*", average: "$10.00* a day" });
    expect(phoneSpendFigures(overview(1), windows).total.average).toBeNull();
  });

  // The 30-day average is $10 a day.
  it.each([
    [14.99, null],
    [15, { text: "Last 24 hours: 1.5× the daily average", tone: "neutral" }],
    [24, { text: "Last 24 hours: 2.4× the daily average", tone: "neutral" }],
    [30, { text: "Last 24 hours: 3.0× the daily average", tone: "warn" }],
  ])("reads $%d in 24 hours against $10 a day", (last24h, above) => {
    const figures = phoneSpendFigures(overview(30), { ...windows, last24h });
    expect(figures.above).toEqual(above);
    // Said once: above the fold or in it.
    expect(labels(figures.hints).includes("Last 24 hours")).toBe(above === null);
  });

  it("compares the machine's today with its average", () => {
    const figures = phoneSpendFigures(overview(30), null);
    expect(figures.above).toEqual({ text: "Today: 27.0× the daily average", tone: "warn" });
    expect(labels(figures.hints)).not.toContain("Today");
  });

  it("has no average to stand out against on Today", () => {
    const figures = phoneSpendFigures(overview(1), { ...windows, last24h: 5_000 });
    expect(figures.above).toBeNull();
    expect(figures.hints).toEqual([{ label: "Last 5 hours", value: "$10.00 an hour" }]);
  });

  it("keeps the other hints for the fold", () => {
    expect(phoneSpendFigures(overview(30), windows).hints).toEqual([
      { label: "Active days", value: "2" },
      { label: "Last 5 hours", value: "$10.00 an hour" },
      { label: "Last 24 hours", value: "Near the daily average" },
      { label: "Last 7 days", value: "90% of the range" },
    ]);
    // $10 on each of the 7 days: today is an average day, and the newest of the tied busiest ones.
    const even = ["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", TODAY].map((date) => day(date, 10));
    expect(phoneSpendFigures(overview(7, even), null).hints).toEqual([
      { label: "Active days", value: "7" },
      { label: "Today", value: "Near the daily average" },
      { label: "Busiest day", value: calendarDay(TODAY) },
    ]);
  });

  it("says once that nothing ran", () => {
    const none: SpendWindows = { last5h: 0, last24h: 0, last7d: 0, total: 0 };
    for (const scope of [none, null]) {
      for (const range of [1, 30] as const) {
        const figures = phoneSpendFigures(overview(range, []), scope);
        expect(figures.total.average).toBeNull();
        expect(figures.above).toBeNull();
        expect(figures.hints).toEqual([{ label: figures.total.label, value: "Nothing ran" }]);
      }
    }
  });
});

describe("tokensSummary", () => {
  const ran = (spent: typeof tokens) => overview(1, [{ date: TODAY, models: [{ model: "claude-opus-5", costUsd: 1, tokens: spent }] }]);

  it("gives the tokens and the input's share from the cache", () => {
    // Output is in the count but is never read from a cache.
    const ov = ran({ input: 7_000_000, output: 11_000_000, cacheRead: 783_200_000, cacheWrite: 9_800_000 });
    expect(cacheShare(ov)).toBeCloseTo(0.979);
    expect(tokensSummary(ov)).toBe("811M tokens · 97.9% from cache");
  });

  it("gives no share when there are no tokens", () => {
    expect(cacheShare(overview(30, []))).toBe(0);
    expect(tokensSummary(overview(30, []))).toBe("0 tokens");
  });
});
