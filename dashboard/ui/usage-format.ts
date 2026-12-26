import type { UsageBarView } from "../contracts";

// Built once: Intl.NumberFormat rather than Number#toLocaleString, so the
// time-format guard can ban toLocaleString outright (syntax cannot tell a
// Date receiver from a number).
const usd3 = new Intl.NumberFormat(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const usd2 = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdWhole = new Intl.NumberFormat();

export function usd(value: number): string {
  if (value === 0) return "$0.000";
  if (value > 0 && value < 0.0005) return "<$0.001";
  if (value < 1) return `$${usd3.format(value)}`;
  if (value < 10_000) return `$${usd2.format(value)}`;
  return `$${usdWhole.format(Math.round(value))}`;
}

const TOKEN_UNITS = [
  [1_000_000_000, "B"],
  [1_000_000, "M"],
  [1_000, "k"],
] as const;

/**
 * Token counts the way the Usage page prints them: `950`, `1.2k`, `48M`,
 * `1.4B`. `exact` keeps one decimal at any size, for chart ticks that must
 * read as the gridline they label (`12.5M`, not `13M`).
 */
export function compactTokens(value: number, { exact = false }: { exact?: boolean } = {}): string {
  // The largest unit the value reaches; bumped below when rounding reaches
  // the next one, so 999,999 reads as 1M rather than 1000k.
  let unit = TOKEN_UNITS.find(([divisor]) => value >= divisor);
  if (unit === undefined) {
    const rounded = Math.round(value);
    if (rounded < 1_000) return String(rounded);
    unit = TOKEN_UNITS[2];
  }
  const decimals = (scaled: number) => (exact || scaled < 10 ? 1 : 0);
  let scaled = value / unit[0];
  if (Number(scaled.toFixed(decimals(scaled))) >= 1_000 && unit !== TOKEN_UNITS[0]) {
    unit = TOKEN_UNITS[TOKEN_UNITS.indexOf(unit) - 1]!;
    scaled = value / unit[0];
  }
  return `${scaled.toFixed(decimals(scaled)).replace(/\.0$/, "")}${unit[1]}`;
}

/** A fraction as a percentage with one decimal: `97.9%`. */
export const pct = (fraction: number): string => `${(Number.isFinite(fraction) ? fraction * 100 : 0).toFixed(1)}%`;

/** How long, in words: `under a minute`, `14m`, `3h 20m`, `2d 4h`. */
export function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

/** How long before `nowMs`: `just now`, `14m ago`. */
export const ago = (iso: string, nowMs: number): string => {
  const ms = nowMs - Date.parse(iso);
  return ms < 60_000 ? "just now" : `${span(ms)} ago`;
};

/* The sentences the Limits card and the phone's section and sheet (#1034) both say: one source, so the two never drift. */

/** Whose logs the account's Claude reading was looked for in. */
export const newestAcross = (projects: readonly string[]): string =>
  `Claude's reading is the newest across ${projects.length} project${projects.length === 1 ? "" : "s"}: ${projects.join(", ") || "none"}`;

/** Why UsageBar adds no rows; null when it does, or is still reading. */
export function usagebarSentence(usagebar: UsageBarView | undefined): string | null {
  if (usagebar?.state === "unavailable") {
    return `UsageBar is not available: ${usagebar.why}. Install UsageBar and enable providers to see every provider's limits here.`;
  }
  if (usagebar?.state === "read" && usagebar.providers.length === 0) {
    return "UsageBar has no provider enabled; enable one there to see its limits here.";
  }
  return null;
}

/** When UsageBar was read, for the phone's heading; null when it was not, which `usagebarSentence` says. */
export function usagebarReadText(usagebar: UsageBarView | undefined, nowMs: number): string | null {
  if (usagebar?.state === "read") return `Read ${ago(usagebar.readAt, nowMs)}`;
  return usagebar?.state === "reading" ? "Reading UsageBar…" : null;
}

/** What projects whose logs could not be read mean for the Claude reading. */
export const unreadSentence = (count: number): string =>
  `Not read: ${count === 1 ? "1 project's logs" : `${count} projects' logs`}, so the Claude reading may be older than the newest one.`;
