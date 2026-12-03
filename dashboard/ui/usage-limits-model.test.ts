import { describe, expect, it } from "vitest";

import type { PlanUsageView, SpendWindows, UsageBarProviderView, UsageBarView } from "../contracts";
import { spendOverview } from "./spend-model";
import { countdown, durationMs, limitRows, parsePace, planBadge, spendKpis } from "./usage-limits-model";

const NOW = Date.parse("2026-12-03T03:00:00Z");
const nameOf = (provider: string) => ({ claude: "Claude", codex: "Codex" })[provider] ?? provider;

const claude = (over: Partial<UsageBarProviderView> = {}): UsageBarProviderView => ({
  provider: "claude",
  source: "oauth",
  account: null,
  plan: "Claude Max 20x",
  updatedAt: "2026-12-03T02:56:55Z",
  windows: [
    {
      label: "Weekly",
      usedPercent: 61,
      windowMinutes: 10080,
      // 4d 12h after NOW.
      resetsAt: "2026-12-07T15:00:00Z",
      resetDescription: "Dec 7 at 3:00PM",
      pace: "25% in deficit | Expected 36% used | Runs out in 1d 14h",
    },
    { label: "Fable only", usedPercent: 16, windowMinutes: 10080, resetsAt: "2026-12-07T15:00:00Z", resetDescription: null, pace: null },
  ],
  error: null,
  stale: false,
  ...over,
});

const codex: UsageBarProviderView = {
  provider: "codex",
  source: "oauth",
  account: "someone@example.org",
  plan: "free",
  updatedAt: "2026-12-03T02:59:00Z",
  windows: [{ label: "Monthly", usedPercent: 100, windowMinutes: 43200, resetsAt: "2026-12-23T02:32:28Z", resetDescription: null, pace: null }],
  error: null,
  stale: false,
};

const read = (...providers: UsageBarProviderView[]): UsageBarView => ({ state: "read", readAt: "2026-12-03T03:00:00Z", providers });

const harness: PlanUsageView & { project: string } = {
  at: "2026-12-03T02:55:22Z",
  loop: "rene",
  status: "allowed",
  limitingWindow: "seven_day",
  usingOverage: false,
  windowsAt: "2026-12-03T02:55:22Z",
  fiveHour: null,
  sevenDay: { utilization: 0.6, resetsAt: "2026-12-07T15:00:00Z", lapsed: false },
  project: "acme-web",
};

describe("durations", () => {
  it("reads UsageBar's countdown text back", () => {
    expect(durationMs("1d 14h")).toBe(38 * 3_600_000);
    expect(durationMs("20m")).toBe(20 * 60_000);
    expect(durationMs("now")).toBe(0);
    expect(durationMs("soon")).toBeNull();
    expect(countdown(38 * 3_600_000)).toBe("1d 14h");
    expect(countdown(30_000)).toBe("under 1m");
  });
});

describe("parsePace", () => {
  it("splits the verdict, the expected mark and the run-out eta", () => {
    expect(parsePace("25% in deficit | Expected 36% used | Runs out in 1d 14h")).toEqual({
      verdict: "25% in deficit",
      expectedPercent: 36,
      runsOut: true,
      runsOutMs: 38 * 3_600_000,
    });
  });

  it("reads a window that lasts as not running out", () => {
    expect(parsePace("10% in reserve | Expected 40% used | Lasts until reset")).toMatchObject({ runsOut: false, expectedPercent: 40 });
    expect(parsePace("On pace | Expected 50% used | Lasts until reset | 2x headroom")).toMatchObject({ verdict: "On pace", runsOut: false });
  });

  it("reads a session window's projection and a bare verdict", () => {
    expect(parsePace("Pace: 5% in deficit | Projected empty in 40m")).toMatchObject({ runsOut: true, runsOutMs: 40 * 60_000, expectedPercent: null });
    expect(parsePace(null)).toBeNull();
    expect(parsePace("")).toBeNull();
  });
});

describe("planBadge", () => {
  it("drops the provider's own name and capitalises", () => {
    expect(planBadge("Claude Max 20x", "Claude")).toBe("Max 20x");
    expect(planBadge("free", "Codex")).toBe("Free");
    expect(planBadge(null, "Codex")).toBeNull();
  });
});

describe("limitRows", () => {
  it("warns when the pace runs out before the reset, though the bar is under 75%", () => {
    const [row] = limitRows({ usagebar: read(claude()), harnessPlan: harness, across: "project", codexTokens: false, nameOf, nowMs: NOW });
    expect(row!.plan).toBe("Max 20x");
    // Read at 02:56:55, runs out 1d 14h later; resets Dec 7 15:00: 2d 22h early.
    expect(row!.state).toEqual({ tone: "warn", text: "Runs out 2d 22h before reset" });
    // The eta counts from UsageBar's read, three minutes before the page's clock.
    expect(row!.windows[0]).toMatchObject({ percent: 61, tone: "good", expectedPercent: 36, pace: "Out in 1d 13h at this pace", paceTone: "warn" });
    expect(row!.source.kind).toBe("usagebar");
  });

  it("lets a red bar outrank an early run-out", () => {
    const hot = claude({ windows: [{ ...claude().windows[0]!, usedPercent: 92 }] });
    const [row] = limitRows({ usagebar: read(hot), harnessPlan: null, across: "project", codexTokens: false, nameOf, nowMs: NOW });
    expect(row!.state).toEqual({ tone: "bad", text: "Nearly used up" });
  });

  it("drops the run-out warning once the window has reset", () => {
    const later = Date.parse("2026-12-08T00:00:00Z");
    const [row] = limitRows({ usagebar: read(claude()), harnessPlan: null, across: "project", codexTokens: false, nameOf, nowMs: later });
    expect(row!.windows[0]).toMatchObject({ paceTone: "neutral", pace: null, tone: "neutral" });
    // Every window has reset since the reading: nothing current says the plan is healthy.
    expect(row!.state).toEqual({ tone: "neutral", text: "Reset since this reading" });
  });

  it("draws Claude once: UsageBar's reading wins over the harness's", () => {
    const rows = limitRows({ usagebar: read(claude(), codex), harnessPlan: harness, across: "project", codexTokens: true, nameOf, nowMs: NOW });
    expect(rows.map((row) => row.provider)).toEqual(["claude", "codex"]);
  });

  it("says a spent window is a reached limit", () => {
    const rows = limitRows({ usagebar: read(codex), harnessPlan: null, across: "project", codexTokens: false, nameOf, nowMs: NOW });
    const row = rows.find((entry) => entry.provider === "codex")!;
    expect(row.state).toEqual({ tone: "bad", text: "Limit reached" });
    expect(row.windows[0]).toMatchObject({ tone: "bad", reset: "Resets in 19d 23h" });
  });

  it("falls back to the harness reading when UsageBar has no Claude windows", () => {
    const rows = limitRows({ usagebar: read(claude({ windows: [] })), harnessPlan: harness, across: "project", codexTokens: false, nameOf, nowMs: NOW });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ plan: "Max 20x", state: { tone: "good", text: "Within limits" }, source: { kind: "harness", loop: "rene", project: "acme-web" } });
    expect(rows[0]!.windows.map((window) => [window.label, window.percent])).toEqual([
      ["5-hour", null],
      ["7-day", 60],
    ]);
  });

  it("prefers a newer harness reading to a stale UsageBar one, and keeps UsageBar's error", () => {
    const stale = claude({ stale: true, error: "Rate limited.", updatedAt: "2026-12-03T01:00:00Z" });
    const [row] = limitRows({ usagebar: read(stale), harnessPlan: harness, across: "project", codexTokens: false, nameOf, nowMs: NOW });
    expect(row).toMatchObject({ plan: "Max 20x", source: { kind: "harness" }, note: { tone: "warn", text: "UsageBar: Rate limited." } });
    expect(row!.windows.map((window) => window.label)).toEqual(["5-hour", "7-day"]);
  });

  it("keeps a stale UsageBar reading over a newer status event that carries older or no figures", () => {
    const stale = claude({ stale: true, error: "Rate limited.", updatedAt: "2026-12-03T01:00:00Z" });
    for (const windowsAt of ["2026-12-03T00:30:00Z", null]) {
      const [row] = limitRows({
        usagebar: read(stale),
        harnessPlan: { ...harness, windowsAt, ...(windowsAt === null ? { fiveHour: null, sevenDay: null } : {}) },
        across: "project",
        codexTokens: false,
        nameOf,
        nowMs: NOW,
      });
      expect(row!.source.kind).toBe("usagebar");
      expect(row!.windows.map((window) => window.percent)).toEqual([61, 16]);
    }
  });

  it("lets a loop's newer rate limit show over UsageBar's fresh figures", () => {
    const fresh = claude({ windows: [claude().windows[1]!], updatedAt: "2026-12-03T02:00:00Z" });
    const [row] = limitRows({
      usagebar: read(fresh),
      harnessPlan: { ...harness, status: "rejected", at: "2026-12-03T02:55:22Z" },
      across: "project",
      codexTokens: false,
      nameOf,
      nowMs: NOW,
    });
    expect(row).toMatchObject({ source: { kind: "usagebar" }, state: { tone: "bad", text: "Rate limited" } });
    expect(row!.note).toEqual({ tone: "bad", text: 'rene reported "Rate limited" after UsageBar\'s reading.' });
    // An older one does not.
    const [older] = limitRows({
      usagebar: read(fresh),
      harnessPlan: { ...harness, status: "rejected", at: "2026-12-03T01:00:00Z" },
      across: "project",
      codexTokens: false,
      nameOf,
      nowMs: NOW,
    });
    expect(older!.state).toEqual({ tone: "good", text: "Within limits" });
  });

  it("uses the harness reading alone with no UsageBar reader, and its rejected status", () => {
    const rows = limitRows({
      usagebar: undefined,
      harnessPlan: { ...harness, status: "rejected", usingOverage: true },
      across: "loop",
      codexTokens: false,
      nameOf,
      nowMs: NOW,
    });
    expect(rows[0]!.state).toEqual({ tone: "bad", text: "Limit reached · on overage" });
  });

  it("shows a harness status it does not know as sent, never as healthy", () => {
    const rows = limitRows({ usagebar: undefined, harnessPlan: { ...harness, status: "throttled" }, across: "loop", codexTokens: false, nameOf, nowMs: NOW });
    expect(rows[0]!.state).toEqual({ tone: "neutral", text: "throttled" });
  });

  it("rounds a fractional UsageBar percentage", () => {
    const [row] = limitRows({
      usagebar: read(claude({ windows: [{ ...claude().windows[1]!, usedPercent: 33.3333 }] })),
      harnessPlan: null,
      across: "project",
      codexTokens: false,
      nameOf,
      nowMs: NOW,
    });
    expect(row!.windows[0]!.percent).toBe(33);
  });

  it("keeps a forecast on a stale reading but greys its bars", () => {
    const [row] = limitRows({
      usagebar: read(claude({ stale: true, error: "Rate limited." })),
      harnessPlan: null,
      across: "project",
      codexTokens: false,
      nameOf,
      nowMs: NOW,
    });
    expect(row!.windows[0]!.tone).toBe("neutral");
    expect(row!.state.tone).toBe("warn");
    expect(row!.note).toEqual({ tone: "warn", text: "Rate limited. Showing the last reading." });
  });

  it("says there is no reading, and lists Codex only when the loops ran it", () => {
    const none = limitRows({ usagebar: undefined, harnessPlan: null, across: "loop", codexTokens: false, nameOf, nowMs: NOW });
    expect(none).toHaveLength(1);
    expect(none[0]).toMatchObject({ provider: "claude", state: { tone: "neutral", text: "No reading" }, source: { kind: "none" } });
    expect(none[0]!.source).toMatchObject({ text: expect.stringContaining("any loop's logs") });
    const withCodex = limitRows({ usagebar: undefined, harnessPlan: null, across: "loop", codexTokens: true, nameOf, nowMs: NOW });
    expect(withCodex.map((row) => row.provider)).toEqual(["claude", "codex"]);
  });
});

describe("spendKpis", () => {
  const tokens = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
  const daily = [
    { date: "2026-11-20", models: [{ model: "claude-opus-5", costUsd: 30, tokens }] },
    { date: "2026-12-02", models: [{ model: "claude-opus-5", costUsd: 270, tokens }] },
  ];
  const windows: SpendWindows = { last5h: 50, last24h: 200, last7d: 270, total: 400 };

  it("leads with the range, then the trailing windows with their scale", () => {
    const kpis = spendKpis(spendOverview(daily, 30, "2026-12-02"), windows);
    expect(kpis.map((kpi) => kpi.label)).toEqual(["Last 30 days", "Last 7 days", "Last 24 hours", "Last 5 hours"]);
    expect(kpis[0]).toMatchObject({ value: "$300.00", hint: "2 active days · $10.00 a day" });
    expect(kpis[1]!.hint).toBe("90% of the range");
    // $200 against $10 a day.
    expect(kpis[2]).toMatchObject({ hint: "20.0× the daily average", hintTone: "warn" });
    expect(kpis[3]!.hint).toBe("$10.00 an hour");
  });

  it("swaps the 7-day figure for all logs when the range is 7 days", () => {
    const kpis = spendKpis(spendOverview(daily, 7, "2026-12-02"), windows);
    expect(kpis[1]).toMatchObject({ label: "All logs", value: "$400.00" });
  });

  it("reads the range itself for the machine's estimate", () => {
    const kpis = spendKpis(spendOverview(daily, 30, "2026-12-02"), null, true);
    expect(kpis.map((kpi) => kpi.label)).toEqual(["Last 30 days", "Busiest day", "Today"]);
    expect(kpis[0]).toMatchObject({ value: "$300.00*", hint: "2 active days · $10.00* a day" });
    expect(kpis[1]).toMatchObject({ value: "$270.00*", hint: expect.stringMatching(/Dec\s+2/) });
    expect(kpis[2]).toMatchObject({ value: "$270.00*", hint: "27.0× the daily average", hintTone: "warn" });
    // Today's range is today: one figure, not three of the same.
    expect(spendKpis(spendOverview(daily, 1, "2026-12-02"), null, true).map((kpi) => kpi.label)).toEqual(["Today"]);
  });
});
