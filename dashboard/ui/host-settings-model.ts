/**
 * The host's time zone (#134), pure: which zone the page shows times in, the
 * zones an operator may pick, and a zone's clock for the picker. No React and
 * no `window`, so the tests pin every rule in node.
 *
 * The stored setting (`HostSettingsView.timeZone`) is an IANA zone or null,
 * and null is Automatic: each viewer's own browser zone.
 */

import type { HostSettingsRequest, HostSettingsView } from "../contracts";
import type { FormFields } from "./form-draft-session";

/** The zone every fallback lands on when the browser names none. */
export const FALLBACK_TIME_ZONE = "UTC";

/**
 * The minus sign offsets are written with: U+2212 (−), not a hyphen, so
 * "UTC−03:00" reads as a signed figure in the picker. Every negative offset
 * this module formats uses it, and the tests pin it.
 */
export const OFFSET_MINUS = "−";

/** The browser's own zone; "UTC" when the engine names none or throws. */
export function browserTimeZone(): string {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone.length > 0 ? zone : FALLBACK_TIME_ZONE;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/** The runtime's spelling of a zone (`america/santiago` → `America/Santiago`), or null when `Intl` rejects it. */
export function canonicalZone(value: string): string | null {
  if (value.length === 0) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * Whether two settings name one zone: both Automatic (null), or two zones this
 * engine resolves to the same ID. Engines spell some zones differently (V8's
 * `Asia/Calcutta` for `Asia/Kolkata`), so a string compare would see a change
 * where there is none.
 */
export function sameZone(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  if (a === b) return true;
  const left = canonicalZone(a);
  return left !== null && left === canonicalZone(b);
}

/** Whether `Intl` accepts the zone: its constructor throws a RangeError on an unknown one. */
export function isKnownTimeZone(value: string): boolean {
  if (value.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone the page shows times in: the stored one when `Intl` accepts it,
 * else the browser's. Automatic (null), a read not yet arrived or failed
 * (undefined), and a zone this browser does not know all fall back, so a bad
 * setting never breaks every timestamp on the page.
 */
export function effectiveTimeZone(stored: string | null | undefined, browser: string): string {
  return typeof stored === "string" && isKnownTimeZone(stored) ? stored : browser;
}

/**
 * The zones the picker offers: the engine's list when it has
 * `Intl.supportedValuesOf` (older engines do not), always with "UTC", which
 * some engines leave out of the list, sorted and without duplicates.
 */
export function timeZoneOptions(): string[] {
  const supportedValuesOf = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  let zones: string[] = [];
  if (typeof supportedValuesOf === "function") {
    try {
      zones = supportedValuesOf("timeZone");
    } catch {
      zones = [];
    }
  }
  return [...new Set([...zones, FALLBACK_TIME_ZONE])].sort();
}

/** Minutes east of UTC as "UTC+05:30" / "UTC−03:00" / "UTC+00:00". */
function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? OFFSET_MINUS : "+";
  const abs = Math.abs(minutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${hh}:${mm}`;
}

/** "GMT-03:00" / "GMT+05:30" / "GMT" (some engines' UTC) as minutes; null when it is not that shape. */
function parseLongOffset(value: string): number | null {
  if (value === "GMT" || value === "UTC") return 0;
  const match = /^(?:GMT|UTC)([+\-−])(\d{1,2})(?::?(\d{2}))?$/.exec(value);
  if (match === null) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? "0");
  return match[1] === "+" ? minutes : -minutes;
}

/** The offset from the zone's wall-clock parts: for engines without `longOffset`. */
function offsetFromParts(zone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour") % 24, part("minute"), part("second"));
  const instant = Math.floor(now.getTime() / 1000) * 1000;
  return Math.round((wall - instant) / 60_000);
}

/** Minutes east of UTC that `zone` keeps at the instant `now` ("UTC−3" → -180). Exported for `wake-time.ts`. */
export function zoneOffsetMinutes(zone: string, now: Date): number {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(now)
      .find((p) => p.type === "timeZoneName")?.value;
    const parsed = name === undefined ? null : parseLongOffset(name);
    if (parsed !== null) return parsed;
  } catch {
    // An engine without `longOffset` throws a RangeError: compute it instead.
  }
  return offsetFromParts(zone, now);
}

/** The zone's wall clock at `now` ("14:05", 24-hour) and its UTC offset ("UTC−03:00"). */
export function zoneClock(zone: string, now: Date): { time: string; offset: string } {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return { time, offset: formatOffset(zoneOffsetMinutes(zone, now)) };
}

/** The time zone form's two shapes: Automatic, or a zone the operator names. */
export type TimeZoneMode = "automatic" | "named";

/** The time zone form: the mode, and the text typed for a named zone. */
export interface TimeZoneForm {
  mode: TimeZoneMode;
  typed: string;
}

/** The form a read seeds: Automatic when the stored zone is null, else that zone named. */
export function timeZoneFormFromView(view: HostSettingsView): TimeZoneForm {
  return view.timeZone === null ? { mode: "automatic", typed: "" } : { mode: "named", typed: view.timeZone };
}

/** The setting the form asks for: null is Automatic, whatever text is left in the field. */
export function wantedZone(form: TimeZoneForm): string | null {
  return form.mode === "automatic" ? null : form.typed.trim();
}

/**
 * 0 when both forms ask for one zone, else 1. Compared by identity, not
 * spelling: an alias or another case of the stored zone is not an edit, so the
 * form does not offer to save what the server already holds.
 */
export function timeZoneChangedCount(a: TimeZoneForm, b: TimeZoneForm): number {
  return sameZone(wantedZone(a), wantedZone(b)) ? 0 : 1;
}

/** Why the form cannot be saved: a named zone this browser's `Intl` does not know. */
export function timeZoneProblems(form: TimeZoneForm): string[] {
  const zone = wantedZone(form);
  if (zone !== null && !isKnownTimeZone(zone)) return ["Not a time zone this browser knows: pick one from the list."];
  return [];
}

/** The time zone form's fields for the form draft session (#331). It has no always-follow field. */
export const hostTimeZoneFields: FormFields<HostSettingsView, TimeZoneForm, HostSettingsRequest, HostSettingsView> = {
  fromView: timeZoneFormFromView,
  changedCount: timeZoneChangedCount,
  problems: timeZoneProblems,
  body: (form) => (timeZoneProblems(form).length > 0 ? null : { timeZone: wantedZone(form) }),
  notSaved: (form) => ({ tone: "bad", text: `Not saved: ${timeZoneProblems(form).join("; ")}` }),
  // An answer without a readable `timeZone` is a refusal, never a save that happened.
  answer: (value) => {
    if (typeof value !== "object" || value === null) return null;
    const zone = (value as { timeZone?: unknown }).timeZone;
    return typeof zone === "string" || zone === null ? (value as HostSettingsView) : null;
  },
  settle: () => ({ landed: true, notice: { tone: "neutral", text: "Saved" } }),
};
