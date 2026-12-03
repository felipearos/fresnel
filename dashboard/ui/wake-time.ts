/**
 * A sleep's wake time (#133), pure: a wall-clock time in a named zone to an
 * instant, the wake-time and duration grammars, and how a wake time is
 * shown. `Intl` and `Date` only — no React, no `window`, no Node — because
 * both the dashboard bundle and the root CLI (`loop/project-sleep.ts`) import
 * it, and the two must agree to the minute on when a project wakes.
 */

import { OFFSET_MINUS, zoneOffsetMinutes } from "./host-settings-model";

/** A wall-clock time: month is 1-12, as written, not `Date`'s 0-11. */
export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * The instant a wall-clock time in `zone` names. A zone's offset changes at
 * most once around any one day, so the offsets a day before and a day after
 * are the only candidates: each that maps back to itself is a real reading of
 * the wall time. Two (a fall-back overlap) take the earlier instant; none (a
 * spring-forward gap) read the wall time with the offset from before the jump,
 * which lands the gap's length later — Temporal's "compatible" rule, so a
 * wake time typed into a gap still wakes, just after the clocks move.
 */
export function zonedTimeToInstant(wall: WallTime, zone: string): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second ?? 0);
  const before = zoneOffsetMinutes(zone, new Date(asUtc - DAY_MS));
  const after = zoneOffsetMinutes(zone, new Date(asUtc + DAY_MS));
  const valid = [...new Set([before, after])]
    .map((offset) => asUtc - offset * MINUTE_MS)
    .filter((instant) => asUtc - zoneOffsetMinutes(zone, new Date(instant)) * MINUTE_MS === instant);
  if (valid.length > 0) return new Date(Math.min(...valid));
  return new Date(asUtc - before * MINUTE_MS);
}

/** `90m`, `4h`, `2d` (a positive whole number and a unit) in milliseconds; null for anything else. */
export function parseDuration(text: string): number | null {
  const match = /^([1-9]\d*)([mhd])$/.exec(text.trim());
  if (match === null) return null;
  const unit = match[2] === "m" ? MINUTE_MS : match[2] === "h" ? HOUR_MS : DAY_MS;
  return Number(match[1]) * unit;
}

/** Whether the fields name a real wall time; `Date.UTC` would quietly roll 31 Feb into March. */
function validWall(wall: WallTime): boolean {
  if (wall.month < 1 || wall.month > 12) return false;
  if (wall.hour > 23 || wall.minute > 59 || (wall.second ?? 0) > 59) return false;
  const daysInMonth = new Date(Date.UTC(wall.year, wall.month, 0)).getUTCDate();
  return wall.day >= 1 && wall.day <= daysInMonth;
}

const WAKE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * A wake time an operator typed: an ISO 8601 date-time with an explicit
 * offset (`2026-12-07T08:00-03:00`, `…Z`) is taken as is; a bare one
 * (`2026-12-07T08:00`) is read in `zone`, the host's zone. It must be after
 * `now`: a wake time in the past would wake the project at once, which is
 * not what anyone typing one meant. Never throws — the dialog and the CLI
 * show the error instead.
 */
export function parseWakeTime(
  text: string,
  zone: string,
  now: Date,
): { ok: true; until: Date } | { ok: false; error: string } {
  const trimmed = text.trim();
  const match = WAKE_PATTERN.exec(trimmed);
  if (match === null) {
    return { ok: false, error: `"${trimmed}" is not a date-time like 2026-12-07T08:00 or 2026-12-07T08:00-03:00` };
  }
  const wall: WallTime = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] ?? "0"),
  };
  if (!validWall(wall)) return { ok: false, error: `"${trimmed}" is not a valid date and time` };
  const offsetText = match[8];
  let until: Date;
  if (offsetText === undefined) {
    until = zonedTimeToInstant(wall, zone);
  } else {
    let offset = 0;
    if (offsetText !== "Z") {
      const hours = Number(offsetText.slice(1, 3));
      const minutes = Number(offsetText.slice(4, 6));
      if (hours > 23 || minutes > 59) return { ok: false, error: `"${offsetText}" is not a valid UTC offset` };
      offset = (offsetText[0] === "-" ? -1 : 1) * (hours * 60 + minutes);
    }
    const millis = Number((match[7] ?? "0").padEnd(3, "0"));
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, millis);
    until = new Date(asUtc - offset * MINUTE_MS);
  }
  if (until.getTime() <= now.getTime()) {
    return { ok: false, error: `${formatWake(until, zone)} is not in the future` };
  }
  return { ok: true, until };
}

/** The instant `ms` after `now`: the "sleep for 4h" form. */
export function wakeIn(ms: number, now: Date): Date {
  return new Date(now.getTime() + ms);
}

/** `instant`'s calendar date in `zone`, which near midnight is not its UTC date. */
function zonedDate(instant: Date, zone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** The day after `now`'s date in `zone`, at `hour:minute` there: the "until tomorrow 08:00" form. */
export function tomorrowAt(hour: number, minute: number, zone: string, now: Date): Date {
  const today = zonedDate(now, zone);
  // Date.UTC rolls day 32 into the next month, so this is calendar arithmetic, not 24 h of it.
  const next = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  return zonedTimeToInstant(
    { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour, minute },
    zone,
  );
}

/** "Mon 7 Dec, 08:00": the wake time as the dialog and the sleep banner show it, in `zone`. */
export function formatWake(instant: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  // Assembled by hand: engines disagree on en-GB's separators ("Mon 7 Dec, 08:00" vs "Mon, 7 Dec at 08:00").
  return `${part("weekday")} ${part("day")} ${part("month")}, ${part("hour")}:${part("minute")}`;
}

/** "in 3 h 20 m", "in 2 d 4 h": how far off the wake is, in its two largest units. */
export function formatRelative(instant: Date, now: Date): string {
  const minutes = Math.floor((instant.getTime() - now.getTime()) / MINUTE_MS);
  if (minutes < 1) return "in less than a minute";
  const units: [number, string][] = [
    [Math.floor(minutes / (24 * 60)), "d"],
    [Math.floor(minutes / 60) % 24, "h"],
    [minutes % 60, "m"],
  ];
  const first = units.findIndex(([value]) => value > 0);
  const shown = units.slice(first, first + 2).filter(([value]) => value > 0);
  return `in ${shown.map(([value, unit]) => `${value} ${unit}`).join(" ")}`;
}

/** Offset minutes as hours, with minutes only when there are some: `3` / `5:30` / `05:30`. */
function offsetDigits(minutes: number, padHours: boolean): string {
  const abs = Math.abs(minutes);
  const hours = String(Math.floor(abs / 60));
  const hh = padHours ? hours.padStart(2, "0") : hours;
  const mm = abs % 60;
  return mm === 0 ? hh : `${hh}:${String(mm).padStart(2, "0")}`;
}

/** "America/Santiago, UTC−3": which clock a wake time is read on, with the offset it keeps at `at`. */
export function zoneLabel(zone: string, at: Date): string {
  const offset = zoneOffsetMinutes(zone, at);
  if (offset === 0) return `${zone}, UTC+0`;
  return `${zone}, UTC${offset < 0 ? OFFSET_MINUS : "+"}${offsetDigits(offset, false)}`;
}

/** "2026-12-07 08:00 -03": the CLI's wake line, ASCII only so it pastes into a terminal and a log. */
export function cliWakeStamp(instant: Date, zone: string): string {
  const offset = zoneOffsetMinutes(zone, instant);
  const wall = new Date(instant.getTime() + offset * MINUTE_MS);
  const pad = (value: number): string => String(value).padStart(2, "0");
  const date = `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`;
  const time = `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`;
  return `${date} ${time} ${offset < 0 ? "-" : "+"}${offsetDigits(offset, true)}`;
}
