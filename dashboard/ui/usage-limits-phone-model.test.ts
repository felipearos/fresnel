import { describe, expect, it } from "vitest";

import type { PlanUsageView, UsageBarProviderView } from "../contracts";
import { type LimitRow, type LimitWindow, limitRows, type Tone, windowTone } from "./usage-limits-model";
import { explainingWindow, foldSummary, foldTitle, limitFacts, limitsShown, unreadLine } from "./usage-limits-phone-model";

const NOW = Date.parse("2026-12-03T03:00:00Z");

/** A window whose tone follows its percent, as a current reading's does. */
const win = (label: string, percent: number | null, over: Partial<LimitWindow> = {}): LimitWindow => ({
  label,
  percent,
  tone: percent === null ? "neutral" : windowTone(percent, false),
  reset: null,
  resetsAt: null,
  expectedPercent: null,
  pace: null,
  paceTone: "neutral",
  runsOutAt: null,
  ...over,
});

const row = (provider: string, tone: Tone, windows: LimitWindow[] = [], over: Partial<LimitRow> = {}): LimitRow => ({
  provider,
  plan: null,
  state: { tone, text: "Within limits" },
  windows,
  note: null,
  readFailed: false,
  refusedBy: null,
  source: { kind: "none", text: "" },
  ...over,
});

const saying = (text: string, ...windows: LimitWindow[]): LimitRow => row("claude", "neutral", windows, { state: { tone: "neutral", text } });
const explains = (...windows: LimitWindow[]): string | undefined => explainingWindow(row("claude", "neutral", windows))?.label;
const names = (rows: LimitRow[]): string[] => rows.map((entry) => entry.provider);

describe("explainingWindow", () => {
  const lapsed: Partial<LimitWindow> = { tone: "neutral" };
  const runningOut: Partial<LimitWindow> = { paceTone: "warn" };

  it("takes the spent window that resets last, a known reset over an unknown one", () => {
    const early = win("Session", 100, { resetsAt: "2026-12-03T05:00:00Z" });
    const late = win("Weekly", 100, { resetsAt: "2026-12-07T15:00:00Z" });
    expect(explains(early, late)).toBe("Weekly");
    expect(explains(late, early)).toBe("Weekly");
    expect(explains(win("Unknown", 100), win("Unreadable", 100, { resetsAt: "soon" }), early)).toBe("Session");
    expect(explains(win("Unknown", 100), win("Unreadable", 100, { resetsAt: "soon" }))).toBe("Unknown");
  });

  it("takes the highest window past 90%, the first on a tie, over a run-out", () => {
    expect(explains(win("Pace", 60, runningOut), win("A", 91), win("B", 95), win("C", 95))).toBe("B");
  });

  it("takes the first window that runs out early over a higher one past 75%", () => {
    expect(explains(win("High", 80), win("First", 40, runningOut), win("Second", 70, runningOut))).toBe("First");
  });

  it("takes the highest current window, past 75% or not", () => {
    expect(explains(win("A", 76), win("B", 88), win("C", 10))).toBe("B");
    expect(explains(win("A", 10), win("B", 41), win("Lapsed", 100, lapsed))).toBe("B");
  });

  it("falls back to the highest lapsed window, then to none", () => {
    expect(explains(win("Empty", null), win("A", 20, lapsed), win("B", 97, lapsed))).toBe("B");
    expect(explainingWindow(row("claude", "neutral", [win("Empty", null)]))).toBeNull();
    expect(explainingWindow(row("claude", "neutral"))).toBeNull();
  });
});

describe("limitsShown", () => {
  it("shows red before amber, the highest percent first, and keeps the order on a tie", () => {
    const rows = [
      row("calm", "good", [win("W", 70)]),
      row("amber-low", "warn", [win("W", 76)]),
      row("red-unread", "bad", [win("W", null)]),
      row("red-a", "bad", [win("W", 95)]),
      row("amber-high", "warn", [win("W", 85)]),
      row("red-spent", "bad", [win("W", 100)]),
      row("red-b", "bad", [win("W", 95)]),
      row("unread", "neutral"),
    ];
    const { shown, rest } = limitsShown(rows);
    expect(names(shown)).toEqual(["red-spent", "red-a", "red-b", "red-unread", "amber-high", "amber-low"]);
    expect(names(rest)).toEqual(["calm", "unread"]);
  });

  it("shows the highest current reading when no provider is in trouble", () => {
    const rows = [
      row("low", "good", [win("W", 12)]),
      row("lapsed", "neutral", [win("W", 97, { tone: "neutral" })]),
      row("high", "good", [win("W", 41)]),
    ];
    const { shown, rest } = limitsShown(rows);
    expect(names(shown)).toEqual(["high"]);
    expect(names(rest)).toEqual(["low", "lapsed"]);
  });

  it("shows the first row when nothing has a current reading", () => {
    const { shown, rest } = limitsShown([row("claude", "neutral"), row("codex", "neutral", [win("W", 97, { tone: "neutral" })])]);
    expect(names(shown)).toEqual(["claude"]);
    expect(names(rest)).toEqual(["codex"]);
  });

  it("is empty with no rows", () => {
    expect(limitsShown([])).toEqual({ shown: [], rest: [] });
  });
});

describe("limitFacts", () => {
  it("names the window and its reset", () => {
    expect(limitFacts(saying("Rate limited", win("Session (5h)", 100, { reset: "Resets in 25m" })))).toBe("Rate limited · Session (5h), resets in 25m");
    expect(limitFacts(saying("Past 75%", win("Monthly", 80, { reset: "Resets on the 1st" })))).toBe("Past 75% · Monthly, resets on the 1st");
  });

  it("leaves the reset out when the state speaks of it, or when none is known", () => {
    const weekly = win("Weekly", 61, { reset: "Resets in 4d 12h", paceTone: "warn" });
    expect(limitFacts(saying("Runs out 2d 6h before reset", weekly))).toBe("Runs out 2d 6h before reset · Weekly");
    const lapsed = win("Weekly", 61, { reset: "Reset since this reading", tone: "neutral" });
    expect(limitFacts(saying("Reset since this reading", lapsed))).toBe("Reset since this reading · Weekly");
    expect(limitFacts(saying("Within limits", win("Weekly", 20)))).toBe("Within limits · Weekly");
  });

  it("is the state alone with no window", () => {
    expect(limitFacts(saying("No reading"))).toBe("No reading");
  });
});

describe("the fold's words", () => {
  it("counts the providers", () => {
    expect(foldTitle(5)).toBe("5 more providers");
    expect(foldTitle(1)).toBe("1 more provider");
  });

  it("counts each row once, a failed read first, and leaves zeros out", () => {
    const failed = row("a", "good", [], { readFailed: true });
    const good = row("b", "good");
    const unread = row("c", "neutral");
    expect(foldSummary([unread, failed, good, failed, unread])).toBe("2 read problems · 1 within limits · 2 no current reading");
    expect(foldSummary([failed])).toBe("1 read problem");
    expect(foldSummary([good, unread])).toBe("1 within limits · 1 no current reading");
    expect(foldSummary([])).toBe("");
  });

  it("says how many projects' logs were not read", () => {
    expect(unreadLine(0)).toBeNull();
    expect(unreadLine(1)).toBe("1 project's logs not read");
    expect(unreadLine(2)).toBe("2 projects' logs not read");
  });
});

describe("over limitRows", () => {
  const provider = (name: string, over: Partial<UsageBarProviderView> = {}): UsageBarProviderView => ({
    provider: name,
    source: "oauth",
    account: null,
    plan: null,
    updatedAt: "2026-12-03T02:59:00Z",
    windows: [],
    error: null,
    stale: false,
    ...over,
  });
  const usageWindow = (label: string, usedPercent: number, resetsAt: string, pace: string | null = null): UsageBarProviderView["windows"][number] => ({
    label,
    usedPercent,
    windowMinutes: 10080,
    resetsAt,
    resetDescription: null,
    pace,
  });
  const plan: PlanUsageView = {
    at: "2026-12-03T02:59:30Z",
    loop: "rene",
    status: "allowed",
    limitingWindow: null,
    usingOverage: false,
    windowsAt: "2026-12-03T02:59:30Z",
    fiveHour: null,
    sevenDay: { utilization: 0.6, resetsAt: "2026-12-07T15:00:00Z", lapsed: false },
  };
  const rowsOf = (providers: UsageBarProviderView[], harnessPlan: PlanUsageView | null): LimitRow[] =>
    limitRows({
      usagebar: { state: "read", readAt: "2026-12-03T03:00:00Z", providers },
      harnessPlan,
      across: "project",
      codexTokens: false,
      nameOf: (name) => name,
      nowMs: NOW,
    });

  it("explains each state from the window it was worded from", () => {
    const rows = rowsOf(
      [
        provider("claude", {
          windows: [
            usageWindow("Fable only", 80, "2026-12-07T15:00:00Z"),
            usageWindow("Weekly", 61, "2026-12-07T15:00:00Z", "25% in deficit | Expected 36% used | Runs out in 1d 14h"),
          ],
        }),
        provider("codex", { windows: [usageWindow("Session", 100, "2026-12-03T03:25:00Z")] }),
        provider("gemini", { error: "Not signed in." }),
      ],
      null,
    );
    const { shown, rest } = limitsShown(rows);
    expect(shown.map(limitFacts)).toEqual(["Limit reached · Session, resets in 25m", "Runs out 2d 22h before reset · Weekly"]);
    expect(foldSummary(rest)).toBe("1 read problem");
    expect(rows.map((entry) => entry.readFailed)).toEqual([false, false, true]);
  });

  it("explains a refusal by the window the loop named, though it has reset since and another reads higher", () => {
    const refused: PlanUsageView = { ...plan, status: "rejected", limitingWindow: "five_hour", fiveHour: { utilization: 1, resetsAt: "2026-12-03T02:59:45Z", lapsed: true } };
    const [own] = rowsOf([], refused);
    expect(limitFacts(own!)).toBe("Rate limited · 5-hour, reset since this reading");
    // The same over UsageBar's own windows, which it names in other words.
    const windows = [
      { ...usageWindow("Weekly", 61, "2026-12-07T15:00:00Z") },
      { ...usageWindow("Session", 60, "2026-12-03T05:00:00Z"), windowMinutes: 300 },
    ];
    const [read] = rowsOf([provider("claude", { windows })], refused);
    expect(limitFacts(read!)).toBe("Rate limited · Session, resets in 2h 0m");
    // A window that is spent says it better than the status does.
    const [spent] = rowsOf([provider("claude", { windows: [{ ...windows[0]!, usedPercent: 100 }, windows[1]!] })], refused);
    expect(limitFacts(spent!)).toBe("Rate limited · Weekly, resets in 4d 12h");
  });

  it("explains a refusal that names no window by the highest current one", () => {
    const [claude] = rowsOf(
      [provider("claude", { updatedAt: "2026-12-03T02:00:00Z", windows: [usageWindow("Session", 5, "2026-12-03T05:00:00Z"), usageWindow("Weekly", 61, "2026-12-07T15:00:00Z")] })],
      { ...plan, status: "rejected" },
    );
    expect(claude!.state.tone).toBe("bad");
    expect(limitFacts(claude!)).toBe("Rate limited · Weekly, resets in 4d 12h");
  });

  it("keeps the failed read on a Claude row filled from the harness", () => {
    const [claude] = rowsOf([provider("claude", { error: "Rate limited." })], plan);
    expect(claude).toMatchObject({ readFailed: true, state: { tone: "good" }, source: { kind: "harness" } });
    expect(foldSummary([claude!])).toBe("1 read problem");
    expect(rowsOf([provider("claude")], plan)[0]!.readFailed).toBe(false);
  });
});
