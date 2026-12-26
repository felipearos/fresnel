/**
 * The Usage page's Limits card and Spend figures, decided here so the
 * components only draw. Pure: the clock is an argument.
 *
 * Limits are one row per provider. UsageBar's reading wins for a provider it
 * reads; the harness's own Claude reading (the newest `rate_limit_event` in
 * the loops' logs) fills in when UsageBar has no Claude windows, so the same
 * weekly limit is never drawn twice from two sources.
 */
import type { PlanUsageView, SpendWindows, UsageBarProviderView, UsageBarView, UsageWindowView } from "../contracts";
import type { SpendOverview } from "./spend-model";
import { calendarDay } from "./time-format";
import { usd } from "./usage-format";

export type Tone = "good" | "warn" | "bad" | "neutral";

/* ------------------------------------------------------------- durations */

/** `2d 4h`, `3h 20m`, `14m`, `under 1m`: UsageBar's countdown. */
export function countdown(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(secs / 86_400);
  const h = Math.floor((secs % 86_400) / 3_600);
  const m = Math.floor((secs % 3_600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return "under 1m";
}

/** `1d 14h` → ms; `now` → 0; null when no unit reads. */
export function durationMs(text: string): number | null {
  if (/^\s*now\s*$/i.test(text)) return 0;
  let ms = 0;
  let matched = false;
  for (const [unit, size] of [
    ["d", 86_400_000],
    ["h", 3_600_000],
    ["m", 60_000],
  ] as const) {
    const match = new RegExp(`(\\d+)\\s*${unit}\\b`).exec(text);
    if (match) {
      ms += Number(match[1]) * size;
      matched = true;
    }
  }
  return matched ? ms : null;
}

/* ------------------------------------------------------------------ pace */

export interface Pace {
  /** `25% in deficit`, `10% in reserve`, `On pace`. */
  verdict: string;
  /** Where usage would be by now at an even pace, 0–100. */
  expectedPercent: number | null;
  /** UsageBar says the window runs dry before it resets. */
  runsOut: boolean;
  /** How long until it does, when UsageBar said. */
  runsOutMs: number | null;
}

/**
 * UsageBar's pace summary: `<verdict> | Expected N% used | <eta>`, where the
 * eta is `Runs out in 1d 14h` (or `Projected empty in …` for a session
 * window) when the window will not last, else `Lasts until reset`.
 */
export function parsePace(summary: string | null): Pace | null {
  if (summary === null || summary.trim() === "") return null;
  const parts = summary.replace(/^Pace:\s*/i, "").split(/\s+[|·]\s+/);
  const expected = /Expected\s+(\d+(?:\.\d+)?)%\s+used/i.exec(summary);
  const eta = parts.find((part) => /^(Runs out|Projected empty)/i.test(part)) ?? null;
  const when = eta === null ? null : eta.replace(/^(Runs out|Projected empty)\s*(in\s+)?/i, "");
  return {
    verdict: parts[0] ?? "",
    expectedPercent: expected ? Math.min(100, Math.max(0, Number(expected[1]))) : null,
    runsOut: eta !== null,
    runsOutMs: when === null ? null : durationMs(when),
  };
}

/* ---------------------------------------------------------------- limits */

export interface LimitWindow {
  label: string;
  /** 0–100, or null when there is no reading for the window. */
  percent: number | null;
  tone: Tone;
  /** `Resets in 4d 12h`, `Resets Dec 7 at 3:00PM`, … */
  reset: string | null;
  resetsAt: string | null;
  /** The pace tick on the bar. */
  expectedPercent: number | null;
  /** `Out in 1d 14h at this pace`, `On pace`, `10% in reserve`. */
  pace: string | null;
  paceTone: Tone;
  /** When UsageBar's pace says the window runs dry (epoch ms), when it does before the reset. */
  runsOutAt: number | null;
}

export interface LimitRow {
  provider: string;
  /** The plan badge: `Max 20x`, `Free`. */
  plan: string | null;
  state: { tone: Tone; text: string };
  windows: LimitWindow[];
  /** A read problem to show under the row. */
  note: { tone: Tone; text: string } | null;
  /** The provider's latest read failed, whatever the figures shown instead. */
  readFailed: boolean;
  /** The window a loop was refused by, when it named one of these: the reason for the state whatever the percentages say. */
  refusedBy: LimitWindow | null;
  /** Where the figures came from, for the row's footnote. */
  source:
    | { kind: "usagebar"; updatedAt: string | null; account: string | null }
    | { kind: "harness"; at: string; loop: string; project: string | null; windowsAt: string | null; limitingWindow: string | null }
    | { kind: "none"; text: string };
}

export function windowTone(percent: number, lapsed: boolean): Tone {
  if (lapsed) return "neutral";
  if (percent >= 90) return "bad";
  if (percent >= 75) return "warn";
  return "good";
}

function resetText(resetsAt: string | null, description: string | null, nowMs: number): string | null {
  if (resetsAt !== null) {
    const ms = Date.parse(resetsAt) - nowMs;
    return ms <= 0 ? "Reset since this reading" : `Resets in ${countdown(ms)}`;
  }
  return description === null ? null : `Resets ${description}`;
}

/** "Claude Max 20x" → "Max 20x": the row already names the provider. */
export function planBadge(plan: string | null, providerName: string): string | null {
  if (plan === null || plan.trim() === "") return null;
  let text = plan.charAt(0).toUpperCase() + plan.slice(1);
  if (text.toLowerCase().startsWith(`${providerName.toLowerCase()} `)) text = text.slice(providerName.length + 1);
  return text;
}

function usagebarWindow(
  window: UsageBarProviderView["windows"][number],
  stale: boolean,
  readAtMs: number,
  nowMs: number,
): LimitWindow {
  const percent = Math.round(Math.min(100, Math.max(0, window.usedPercent)));
  const resetAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
  const lapsed = resetAt !== null && resetAt <= nowMs;
  const pace = parsePace(window.pace);
  let paceText: string | null = null;
  let paceTone: Tone = "neutral";
  // UsageBar's eta counts from its own read, not from this page's clock.
  const runsOutAt = pace?.runsOut && pace.runsOutMs !== null ? readAtMs + pace.runsOutMs : null;
  // A window that has reset since, or whose eta now lands past the reset, no longer runs out early.
  const runsOutEarly = pace?.runsOut === true && !lapsed && (runsOutAt === null || resetAt === null || runsOutAt < resetAt);
  if (pace !== null) {
    if (runsOutEarly) {
      paceText = runsOutAt === null ? "Runs out before reset at this pace" : `Out in ${countdown(runsOutAt - nowMs)} at this pace`;
      // A carried-forward reading still forecasts: the bar greys, the warning stays.
      paceTone = "warn";
    } else if (!pace.runsOut && pace.verdict !== "") {
      paceText = pace.verdict.charAt(0).toUpperCase() + pace.verdict.slice(1);
    }
  }
  return {
    label: window.label,
    percent,
    // A carried-forward reading is greyed, as UsageBar greys stale bars.
    tone: stale ? "neutral" : windowTone(percent, lapsed),
    reset: resetText(window.resetsAt, window.resetDescription, nowMs),
    resetsAt: window.resetsAt,
    expectedPercent: pace?.expectedPercent ?? null,
    pace: paceText,
    paceTone,
    runsOutAt: runsOutEarly ? runsOutAt : null,
  };
}

function harnessWindow(label: string, window: UsageWindowView | null, nowMs: number): LimitWindow {
  if (window === null) {
    return { label, percent: null, tone: "neutral", reset: null, resetsAt: null, expectedPercent: null, pace: null, paceTone: "neutral", runsOutAt: null };
  }
  const percent = Math.min(100, Math.max(0, Math.round(window.utilization * 100)));
  return {
    label,
    percent,
    tone: windowTone(percent, window.lapsed),
    reset: resetText(window.resetsAt, null, nowMs),
    resetsAt: window.resetsAt,
    expectedPercent: null,
    pace: null,
    paceTone: "neutral",
    runsOutAt: null,
  };
}

/**
 * The row's one-line state, worst first: a spent window, a window past 90%,
 * then a pace that runs dry before the reset (the case a bare percentage
 * reads as healthy), then a window past 75%.
 */
function rowState(
  windows: LimitWindow[],
  extra: { rejected?: string; warning?: string; unknown?: string; overage?: boolean; stale?: boolean },
): {
  tone: Tone;
  text: string;
} {
  const live = windows.filter((window) => window.percent !== null && window.tone !== "neutral");
  if (live.some((window) => (window.percent ?? 0) >= 100) || extra.rejected !== undefined) {
    return { tone: "bad", text: extra.rejected ?? "Limit reached" };
  }
  if (live.some((window) => window.tone === "bad")) return { tone: "bad", text: "Nearly used up" };
  for (const window of windows) {
    if (window.paceTone !== "warn") continue;
    const resetAt = window.resetsAt === null ? null : Date.parse(window.resetsAt);
    if (resetAt !== null && window.runsOutAt !== null) {
      return { tone: "warn", text: `Runs out ${countdown(resetAt - window.runsOutAt)} before reset` };
    }
    return { tone: "warn", text: "Runs out before reset" };
  }
  if (live.some((window) => window.tone === "warn")) return { tone: "warn", text: "Past 75%" };
  if (extra.warning !== undefined) return { tone: "warn", text: extra.warning };
  if (extra.unknown !== undefined) return { tone: "neutral", text: extra.unknown };
  if (extra.stale) return { tone: "neutral", text: "Last reading" };
  if (windows.every((window) => window.percent === null)) return { tone: "neutral", text: "No reading" };
  // Every figure is from a window that has reset since: nothing current says the plan is healthy.
  if (live.length === 0) return { tone: "neutral", text: "Reset since this reading" };
  return { tone: "good", text: extra.overage ? "Within limits · on overage" : "Within limits" };
}

function usagebarRow(provider: UsageBarProviderView, providerName: string, nowMs: number): LimitRow {
  const readAt = provider.updatedAt === null ? Number.NaN : Date.parse(provider.updatedAt);
  const readAtMs = Number.isNaN(readAt) ? nowMs : readAt;
  const windows = provider.windows.map((window) => usagebarWindow(window, provider.stale, readAtMs, nowMs));
  let note: LimitRow["note"] = null;
  if (provider.error !== null) note = { tone: "warn", text: provider.stale ? `${provider.error} Showing the last reading.` : provider.error };
  else if (windows.length === 0) note = { tone: "neutral", text: "No limit windows reported." };
  return {
    provider: provider.provider,
    plan: planBadge(provider.plan, providerName),
    state: rowState(windows, { stale: provider.stale }),
    windows,
    note,
    readFailed: provider.error !== null,
    refusedBy: null,
    source: { kind: "usagebar", updatedAt: provider.updatedAt, account: provider.account },
  };
}

const WINDOW_MINUTES: Record<string, number> = { five_hour: 300, seven_day: 10_080 };

/** The harness status's say in a row's state: a rejection, a warning, or a status this page does not know. */
function harnessStatus(plan: PlanUsageView): { rejected?: string; warning?: string; unknown?: string } {
  if (plan.status === "rejected") return { rejected: plan.usingOverage ? "Limit reached · on overage" : "Rate limited" };
  if (plan.status === "allowed_warning") return { warning: "Nearing a limit" };
  // A status the harness sent that this page does not know is shown as sent, never as healthy.
  if (plan.status !== "allowed") return { unknown: plan.status };
  return {};
}

function harnessRow(plan: PlanUsageView & { project?: string }, nowMs: number): LimitRow {
  const windows = [harnessWindow("5-hour", plan.fiveHour, nowMs), harnessWindow("7-day", plan.sevenDay, nowMs)];
  return {
    provider: "claude",
    plan: null,
    state: rowState(windows, { ...harnessStatus(plan), overage: plan.usingOverage }),
    windows,
    note: null,
    readFailed: false,
    refusedBy: plan.status !== "rejected" ? null : plan.limitingWindow === "five_hour" ? windows[0]! : plan.limitingWindow === "seven_day" ? windows[1]! : null,
    source: {
      kind: "harness",
      at: plan.at,
      loop: plan.loop,
      project: plan.project ?? null,
      windowsAt: plan.windowsAt,
      limitingWindow: plan.limitingWindow,
    },
  };
}

/**
 * Every provider's row. `harnessPlan` is the account's Claude reading (or the
 * project's, on a server with no registry); `codexTokens` says the loops ran
 * Codex, so a Codex row with no limit reading is worth a line.
 */
export function limitRows({
  usagebar,
  harnessPlan,
  across,
  codexTokens,
  nameOf,
  nowMs,
}: {
  usagebar: UsageBarView | undefined;
  harnessPlan: (PlanUsageView & { project?: string }) | null;
  /** Whose logs the harness reading was looked for in. */
  across: "loop" | "project";
  codexTokens: boolean;
  nameOf: (provider: string) => string;
  nowMs: number;
}): LimitRow[] {
  const rows: LimitRow[] = [];
  const read = usagebar?.state === "read" ? usagebar.providers : [];
  for (const provider of read) rows.push(usagebarRow(provider, nameOf(provider.provider), nowMs));

  const claude = rows.find((row) => row.provider === "claude");
  const claudeRead = read.find((provider) => provider.provider === "claude");
  const after = (iso: string | null, than: string | null): boolean => iso !== null && (than === null || Date.parse(iso) > Date.parse(than));
  // A carried-forward UsageBar reading gives way to newer window figures from the loops' own logs;
  // a bare status event carries no figures, so it never replaces them.
  const harnessNewer =
    claudeRead !== undefined && claudeRead.stale && harnessPlan !== null && after(harnessPlan.windowsAt, claudeRead.updatedAt);
  if (claude === undefined || claude.windows.length === 0 || harnessNewer) {
    const row: LimitRow =
      harnessPlan === null
        ? {
            provider: "claude",
            plan: null,
            state: { tone: "neutral", text: "No reading" },
            windows: [],
            note: null,
            readFailed: false,
            refusedBy: null,
            source: { kind: "none", text: `No rate-limit reading in any ${across}'s logs yet. Claude reports one as a loop runs.` },
          }
        : harnessRow(harnessPlan, nowMs);
    if (claude === undefined) rows.unshift(row);
    // UsageBar knows the plan's name and why its read failed; the harness knows the windows.
    else {
      rows[rows.indexOf(claude)] = {
        ...row,
        plan: claude.plan,
        note: claudeRead?.error ? { tone: "warn", text: `UsageBar: ${claudeRead.error}` } : row.note,
        readFailed: claude.readFailed,
      };
    }
  } else if (claudeRead !== undefined && harnessPlan !== null && harnessPlan.status !== "allowed" && after(harnessPlan.at, claudeRead.updatedAt)) {
    // UsageBar's figures stay, but a loop's newer rate-limit status (a model-specific or
    // overage limit UsageBar's windows may not show) must not hide behind them.
    const status = harnessStatus(harnessPlan);
    const state = rowState(claude.windows, { ...status, stale: claudeRead.stale });
    const said = status.rejected ?? status.warning ?? status.unknown ?? harnessPlan.status;
    // UsageBar names its windows for people, so the refusal's one is found by its length.
    const minutes = harnessPlan.status !== "rejected" ? null : (WINDOW_MINUTES[harnessPlan.limitingWindow ?? ""] ?? null);
    const refused = minutes === null ? -1 : claudeRead.windows.findIndex((window) => window.windowMinutes === minutes);
    rows[rows.indexOf(claude)] = {
      ...claude,
      state,
      refusedBy: claude.windows[refused] ?? null,
      note: claude.note ?? { tone: state.tone === "bad" ? "bad" : "warn", text: `${harnessPlan.loop} reported "${said}" after UsageBar's reading.` },
    };
  }

  if (codexTokens && !rows.some((row) => row.provider === "codex")) {
    rows.push({
      provider: "codex",
      plan: null,
      state: { tone: "neutral", text: "No reading" },
      windows: [],
      note: null,
      readFailed: false,
      refusedBy: null,
      source: { kind: "none", text: "The harness records Codex tokens, not Codex plan limits. Enable Codex in UsageBar to see them here." },
    });
  }
  return rows;
}

/* ----------------------------------------------------------------- spend */

export interface SpendKpi {
  label: string;
  value: string;
  hint: string | null;
  hintTone: Tone;
}

export const rangeLabel = (days: number): string => (days === 1 ? "Today" : `Last ${days} days`);

/** One average everywhere: per calendar day of the range, as the chart's average line. */
export const dailyAverage = (ov: SpendOverview): number => ov.costUsd / ov.range;

/** The daily average in words: `$10.00 a day`, starred for an estimate. */
export const dailyAverageText = (ov: SpendOverview, estimate: boolean): string => `${usd(dailyAverage(ov))}${estimate ? "*" : ""} a day`;

/** What the range's last day cost: today, when the range ends today. */
export const todayCost = (ov: SpendOverview): number => ov.days[ov.days.length - 1]?.totalCost ?? 0;

/**
 * The strip at the top of the Spend card: the range's total first, then the
 * trailing windows the runners report, each with the hint that gives it a
 * scale. With no trailing windows (the machine's cost view) the strip reads
 * the range itself.
 */
export function spendKpis(ov: SpendOverview, windows: SpendWindows | null, estimate = false): SpendKpi[] {
  const active = ov.activeDays.length;
  const perDay = dailyAverage(ov);
  const star = estimate ? "*" : "";
  const kpis: SpendKpi[] = [
    {
      label: rangeLabel(ov.range),
      value: `${usd(ov.costUsd)}${star}`,
      hint:
        active === 0
          ? "Nothing ran"
          : ov.range === 1
            ? null
            : `${active} active day${active === 1 ? "" : "s"} · ${dailyAverageText(ov, estimate)}`,
      hintTone: "neutral",
    },
  ];
  if (windows === null) {
    // Today's range is today: a busiest day and a today figure would repeat it.
    if (ov.range === 1) return kpis;
    const busiest = ov.activeDays.reduce<SpendOverview["activeDays"][number] | null>(
      (top, day) => (top === null || day.totalCost > top.totalCost ? day : top),
      null,
    );
    const today = todayCost(ov);
    kpis.push(
      { label: "Busiest day", value: busiest === null ? "—" : `${usd(busiest.totalCost)}${star}`, hint: busiest === null ? null : calendarDay(busiest.date), hintTone: "neutral" },
      { label: "Today", value: `${usd(today)}${star}`, ...againstAverage(today, perDay, ov.range) },
    );
    return kpis;
  }
  if (ov.range === 7) {
    kpis.push({ label: "All logs", value: usd(windows.total), hint: null, hintTone: "neutral" });
  } else {
    const share = ov.range > 7 && ov.costUsd > 0 ? `${Math.round((windows.last7d / ov.costUsd) * 100)}% of the range` : null;
    kpis.push({ label: "Last 7 days", value: usd(windows.last7d), hint: share, hintTone: "neutral" });
  }
  kpis.push(
    { label: "Last 24 hours", value: usd(windows.last24h), ...againstAverage(windows.last24h, perDay, ov.range) },
    { label: "Last 5 hours", value: usd(windows.last5h), hint: windows.last5h > 0 ? `${usd(windows.last5h / 5)} an hour` : null, hintTone: "neutral" },
  );
  return kpis;
}

/** Whether a day's spend stands out: 1.5 times the range's daily average or more. A one-day range has no average to compare with. */
export const aboveAverage = (value: number, perDay: number, range: number): boolean => range > 1 && perDay > 0 && value / perDay >= 1.5;

/** A day's spend against the range's daily average: a spike of 3× or more is worth a look. */
function againstAverage(value: number, perDay: number, range: number): Pick<SpendKpi, "hint" | "hintTone"> {
  if (range <= 1 || perDay <= 0) return { hint: null, hintTone: "neutral" };
  const ratio = value / perDay;
  if (aboveAverage(value, perDay, range)) return { hint: `${ratio.toFixed(1)}× the daily average`, hintTone: ratio >= 3 ? "warn" : "neutral" };
  if (ratio <= 0.5) return { hint: "Below the daily average", hintTone: "neutral" };
  return { hint: "Near the daily average", hintTone: "neutral" };
}
