/**
 * What the Usage page's Spend section says on a phone (#1035), decided here so
 * the component only draws. Every figure is one `spendKpis` gives the desktop's
 * strip, put in the phone's order, so the two never disagree. Pure.
 */
import type { SpendWindows } from "../contracts";
import type { SpendOverview } from "./spend-model";
import { compactTokens, pct } from "./usage-format";
import { aboveAverage, dailyAverage, dailyAverageText, spendKpis, todayCost, type Tone } from "./usage-limits-model";

export interface SpendFigure {
  label: string;
  value: string;
}

export interface PhoneSpendFigures {
  /** The range's total; `average` is null on Today and when nothing ran. */
  total: SpendFigure & { average: string | null };
  /** The figures under the total, the most recent first. */
  row: SpendFigure[];
  /** The last day's spend, when it stands out against the range's average. */
  above: { text: string; tone: Tone } | null;
  /** What the strip's hints say that nothing above does, for the detail fold. */
  hints: SpendFigure[];
}

/** The section's figures. Null `windows` is this machine, whose costs are estimates and carry a star. */
export function phoneSpendFigures(ov: SpendOverview, windows: SpendWindows | null): PhoneSpendFigures {
  const machine = windows === null;
  const [total, ...rest] = spendKpis(ov, windows, machine);
  // The strip narrows from the range to the last hours; the phone starts at the latest.
  const row = rest.reverse();
  const ran = ov.activeDays.length > 0;
  const averaged = ran && ov.range > 1;

  const lastDay = row.find((kpi) => kpi.label === (machine ? "Today" : "Last 24 hours"));
  const standsOut = aboveAverage(machine ? todayCost(ov) : windows.last24h, dailyAverage(ov), ov.range);
  const above = lastDay !== undefined && standsOut ? { text: `${lastDay.label}: ${lastDay.hint}`, tone: lastDay.hintTone } : null;

  const hints: SpendFigure[] = [];
  // The total's hint holds two facts: the average is beside the total, so only the days are left.
  if (averaged) hints.push({ label: "Active days", value: String(ov.activeDays.length) });
  else if (total!.hint !== null) hints.push({ label: total!.label, value: total!.hint });
  for (const kpi of row) {
    if (kpi.hint !== null && !(above !== null && kpi === lastDay)) hints.push({ label: kpi.label, value: kpi.hint });
  }

  return {
    total: { label: total!.label, value: total!.value, average: averaged ? dailyAverageText(ov, machine) : null },
    row: row.map(({ label, value }) => ({ label, value })),
    above,
    hints,
  };
}

/** The share of the input that came from the cache, 0 to 1; 0 when nothing was read. */
export function cacheShare(ov: SpendOverview): number {
  const observed = ov.cacheRead + ov.input + ov.cacheWrite;
  return observed > 0 ? ov.cacheRead / observed : 0;
}

/** `811M tokens · 97.9% from cache`; with no tokens there is no share to give. */
export function tokensSummary(ov: SpendOverview): string {
  const tokens = `${compactTokens(ov.tokens)} tokens`;
  return ov.tokens > 0 ? `${tokens} · ${pct(cacheShare(ov))} from cache` : tokens;
}
