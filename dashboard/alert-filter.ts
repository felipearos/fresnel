/**
 * Filtering and paging the notification feed, shared by the server's
 * `GET /api/notifications` (which pages every loop's alerts) and the page
 * (which filters a feed itself when the server it reads does not page: the
 * demo, the remote snapshot, an older host). Pure, and imports only the
 * contracts, so both sides can load it.
 */
import type { NotificationView, NotificationsFacet } from "./contracts";

/**
 * Whether a row's text matches what the reader typed: every word, in any
 * order, case-folded. "#123" and "123" both find issue 123. An empty query
 * matches everything.
 */
export function matchesQuery(query: string, ...fields: (string | number | null | undefined)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).map((word) => word.replace(/^#/, "")).filter((word) => word !== "");
  if (words.length === 0) return true;
  const haystack = fields
    .filter((field) => field !== null && field !== undefined)
    .map((field) => String(field).toLowerCase())
    .join(" ");
  return words.every((word) => haystack.includes(word));
}

/** What the feed's filter bar asks for; null loop or kind means every one. */
export interface AlertFilter {
  unreadOnly: boolean;
  loop: string | null;
  kind: string | null;
  query: string;
}

export const NO_ALERT_FILTER: AlertFilter = { unreadOnly: false, loop: null, kind: null, query: "" };

/**
 * The alerts that pass the filter, in the order given. The text matches the
 * subject, the body, the kind, the loop and the ticket number.
 */
export function filterAlerts(alerts: readonly NotificationView[], filter: AlertFilter): NotificationView[] {
  return alerts.filter(
    (alert) =>
      (!filter.unreadOnly || !alert.read) &&
      (filter.loop === null || alert.loop === filter.loop) &&
      (filter.kind === null || alert.kind === filter.kind) &&
      matchesQuery(filter.query, alert.subject, alert.body, alert.kind, alert.loop, alert.ticket),
  );
}

/** The distinct values of one field, most frequent first, for a filter's options. */
export function alertFacet(alerts: readonly NotificationView[], field: "loop" | "kind"): NotificationsFacet[] {
  const counts = new Map<string, number>();
  for (const alert of alerts) counts.set(alert[field], (counts.get(alert[field]) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** One page request of the merged feed. */
export interface AlertPageQuery {
  filter: AlertFilter;
  offset: number;
  limit: number;
}

/** The most alerts one page may ask for. */
export const ALERT_PAGE_MAX = 100;

/** The query string that asks the server for one filtered page. Keys in a fixed order, so equal asks share one URL. */
export function alertQueryString({ filter, offset, limit }: AlertPageQuery): string {
  const params = new URLSearchParams();
  params.set("offset", String(offset));
  params.set("limit", String(limit));
  if (filter.unreadOnly) params.set("unread", "1");
  if (filter.loop !== null) params.set("loop", filter.loop);
  if (filter.kind !== null) params.set("kind", filter.kind);
  if (filter.query.trim() !== "") params.set("q", filter.query.trim());
  return params.toString();
}

const whole = (raw: string | null, fallback: number, min: number, max: number): number => {
  const value = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
};

/**
 * The page a request asks for, or null when it asks for none (no `offset` or
 * `limit`): the bare route keeps its old answer, the newest alerts at most
 * `defaultLimit`. Out-of-range numbers clamp rather than fail.
 */
export function parseAlertQuery(params: URLSearchParams, defaultLimit: number): AlertPageQuery | null {
  if (!params.has("offset") && !params.has("limit")) return null;
  const text = (key: string): string | null => {
    const value = params.get(key)?.trim() ?? "";
    return value === "" ? null : value;
  };
  return {
    filter: { unreadOnly: params.get("unread") === "1", loop: text("loop"), kind: text("kind"), query: text("q") ?? "" },
    offset: whole(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER),
    limit: whole(params.get("limit"), defaultLimit, 1, ALERT_PAGE_MAX),
  };
}
