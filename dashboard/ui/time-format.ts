/**
 * The ONE place the dashboard UI formats absolute times (#135): every page
 * shows a stamp in the host's global Time zone setting (#134), so a time read
 * on one page matches the same time on another and on a teammate's screen.
 * Pure: no React and no `window`; `useTimeFormat()` in `use-reads.ts` binds it
 * to the effective zone.
 *
 * Not here: the intake page keeps `chile-time.ts` (its reporters work on
 * Chile's clock whatever the host says), and relative times ("3 min ago")
 * have no zone, so they are not formatted here.
 */

import { FALLBACK_TIME_ZONE, isKnownTimeZone } from "./host-settings-model";

/** An absolute moment: an ISO string, epoch milliseconds, or a Date. */
export type Instant = string | number | Date;

export interface TimeFormat {
  /** The zone actually used: the one asked for, or UTC when `Intl` rejected it. */
  zone: string;
  /** Full date and time with the zone named, so a screenshot is never ambiguous. */
  stamp(i: Instant): string;
  /** "Nov 4, 08:00": short month, day, hour and minute. */
  dayTime(i: Instant): string;
  /** "Nov 4": the short month and day, for a row with no room for the year. */
  day(i: Instant): string;
  /** The date alone. */
  date(i: Instant): string;
  /** Hour and minute. */
  time(i: Instant): string;
  /** Hour, minute and second. */
  timeSeconds(i: Instant): string;
  /** Hour, minute and second on a 24-hour clock ("13:05:09"). */
  clock24(i: Instant): string;
  /** A calendar date "2026-11-04" → "Nov 4"; not an instant, so no zone moves it. */
  calendarDay(yyyyMmDd: string): string;
}

/** What a number or Date that is no moment at all shows. */
const NO_TIME = "—";

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// A calendar day is formatted at its UTC midnight in UTC, so neither the
// viewer's zone nor the host's can push it onto the day before or after.
const calendarDayFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

/** A calendar date "2026-11-04" → "Nov 4"; anything that is no calendar day goes back as it came. */
export function calendarDay(yyyyMmDd: string): string {
  const match = CALENDAR_DAY.exec(yyyyMmDd);
  if (match === null) return yyyyMmDd;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  // "2026-02-31" would roll into March: that is no calendar day, so leave it.
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return yyyyMmDd;
  return calendarDayFormat.format(ms);
}

/** The three forms a short moment is written with: `TimeFormat` in the shell, Chile's clock on the intake. */
export interface ShortClock {
  date(at: Date): string;
  time(at: Date): string;
  dayTime(at: Date): string;
}

/** "16:17", or with its day when that is not today: where there is no room for a full stamp. */
export const shortTime = (at: Date, now: Date, clock: ShortClock): string => (clock.date(at) === clock.date(now) ? clock.time(at) : clock.dayTime(at));

export function timeFormat(zone: string, locale?: string): TimeFormat {
  const used = isKnownTimeZone(zone) ? zone : FALLBACK_TIME_ZONE;
  // Built once per call, not per format: a page formats hundreds of stamps a render.
  const make = (options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: used });
  const stampFormat = make({
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
  const dayTimeFormat = make({ month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const dayFormat = make({ month: "short", day: "numeric" });
  const dateFormat = make({ year: "numeric", month: "numeric", day: "numeric" });
  const timeOnlyFormat = make({ hour: "2-digit", minute: "2-digit" });
  const timeSecondsFormat = make({ hour: "numeric", minute: "2-digit", second: "2-digit" });
  const clock24Format = make({ hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

  // An unparseable string goes back as it came, so a stamp the reader cannot
  // parse still shows what the source wrote; a bad number or Date shows a dash.
  const formatWith = (format: Intl.DateTimeFormat) => (i: Instant): string => {
    const ms = i instanceof Date ? i.getTime() : typeof i === "number" ? i : Date.parse(i);
    if (!Number.isFinite(ms)) return typeof i === "string" ? i : NO_TIME;
    try {
      return format.format(ms);
    } catch {
      return typeof i === "string" ? i : NO_TIME;
    }
  };

  return {
    zone: used,
    stamp: formatWith(stampFormat),
    dayTime: formatWith(dayTimeFormat),
    day: formatWith(dayFormat),
    date: formatWith(dateFormat),
    time: formatWith(timeOnlyFormat),
    timeSeconds: formatWith(timeSecondsFormat),
    clock24: formatWith(clock24Format),
    calendarDay,
  };
}
