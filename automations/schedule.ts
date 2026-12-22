/**
 * When an automation is due: a five-field cron expression read in an IANA
 * timezone, and the slots it names.
 *
 * Kept apart from `automations.ts` because it is pure: no file, no clock, no
 * process. The tick asks it two things — the next slot after a moment, and the
 * slots that fell due between the last check and now — and everything else
 * (grace, missed runs, the lock) is the tick's business.
 *
 * The grammar is the classic one: `minute hour day-of-month month day-of-week`,
 * each a `*`, a number, a range `a-b`, a list `a,b`, or a step `*\/n` or
 * `a-b/n`. Day-of-week takes 0–7, both 0 and 7 being Sunday. When both day
 * fields are restricted a day matching either one is due, as cron has always
 * done it. Names (`MON`, `JAN`) and `@daily` shorthands are not taken: the page
 * writes the expression, and a hand-written one is easier to read without them.
 *
 * Time is walked in the automation's own timezone, so "weekdays at 08:30" is
 * 08:30 on the wall clock in Santiago across a DST change. A wall-clock minute
 * a DST jump skips never runs that day; one it repeats runs once, at its first
 * occurrence: the walk moves forward in real minutes, so it skips a minute
 * whose wall clock an hour earlier read the same.
 */

export interface CronFields {
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  daysOfMonth: ReadonlySet<number>;
  months: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  /** Whether day-of-month / day-of-week were written as `*` (unrestricted). */
  anyDayOfMonth: boolean;
  anyDayOfWeek: boolean;
}

const RANGES: readonly [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const FIELD_NAMES = ["minute", "hour", "day of month", "month", "day of week"] as const;

function parseField(text: string, index: number): Set<number> {
  const [low, high] = RANGES[index]!;
  const name = FIELD_NAMES[index]!;
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (match === null) throw new Error(`the ${name} field '${text}' is not a number, range, list or step`);
    const step = match[4] === undefined ? 1 : Number(match[4]);
    let from = low;
    let to = high;
    if (match[1] !== "*") {
      from = Number(match[2]);
      // `5/15` is cron for "from 5, every 15": a single start with a step runs to the end.
      to = match[3] === undefined ? (match[4] === undefined ? from : high) : Number(match[3]);
    }
    if (step < 1) throw new Error(`the ${name} field '${text}' has a step of 0`);
    if (from < low || to > high || from > to) {
      throw new Error(`the ${name} field '${text}' is outside ${low}-${high}`);
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

/** Parse a five-field expression; throws with a one-line reason when it is not one. */
export function parseCron(expression: string): CronFields {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`'${expression}' has ${fields.length} fields; a schedule takes five (minute hour day month weekday)`);
  }
  const [minutes, hours, daysOfMonth, months, daysOfWeek] = fields.map((field, index) => parseField(field, index)) as [
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
  ];
  // 7 is Sunday too; fold it so a lookup only ever asks for 0–6.
  if (daysOfWeek.delete(7)) daysOfWeek.add(0);
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    // `*/1` and `1-31` restrict nothing either; cron's either-day rule is for
    // two fields that both narrow the days.
    anyDayOfMonth: daysOfMonth.size === 31,
    anyDayOfWeek: daysOfWeek.size === 7,
  };
}

/** Why `expression` is not a schedule, or null when it is. */
export function cronProblem(expression: string): string | null {
  try {
    parseCron(expression);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Whether `timezone` is one this runtime can read. */
export function isTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone.trim() !== "";
  } catch {
    return false;
  }
}

interface WallClock {
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(at: number, timezone: string): WallClock {
  let format = formatters.get(timezone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
    });
    formatters.set(timezone, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(new Date(at))) parts[part.type] = part.value;
  return {
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAYS[parts.weekday ?? ""] ?? 0,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
  };
}

function dayMatches(fields: CronFields, clock: WallClock): boolean {
  if (!fields.months.has(clock.month)) return false;
  const byDate = fields.daysOfMonth.has(clock.day);
  const byWeekday = fields.daysOfWeek.has(clock.weekday);
  if (fields.anyDayOfMonth && fields.anyDayOfWeek) return true;
  if (fields.anyDayOfMonth) return byWeekday;
  if (fields.anyDayOfWeek) return byDate;
  return byDate || byWeekday;
}

const MINUTE = 60_000;

function repeatsHourBefore(clock: WallClock, at: number, timezone: string): boolean {
  const before = wallClock(at - 60 * MINUTE, timezone);
  return before.day === clock.day && before.hour === clock.hour && before.minute === clock.minute;
}
/** How far the walk looks before it says a schedule never fires (29 Feb needs four years). */
const HORIZON_MS = 4 * 366 * 24 * 60 * MINUTE;

/**
 * The first slot strictly after `after`, or null when none falls within four
 * years (a 30 February, say). Walks forward skipping whole days and hours that
 * cannot match, so even a yearly schedule takes a few thousand steps.
 */
export function nextSlot(fields: CronFields, timezone: string, after: Date): Date | null {
  let at = Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE;
  const end = at + HORIZON_MS;
  while (at <= end) {
    const clock = wallClock(at, timezone);
    if (!dayMatches(fields, clock)) {
      // Towards the next local midnight, never past it. The clocks may still go
      // forward an hour today, so jump all but the last 60 minutes and read the
      // clock again; from 23:00 on, the end of the hour is the end of the day.
      // Landing early is harmless, landing late would lose the slots before it.
      const toMidnight = (23 - clock.hour) * 60 + (60 - clock.minute);
      at += (toMidnight > 60 ? toMidnight - 60 : toMidnight) * MINUTE;
      continue;
    }
    if (!fields.hours.has(clock.hour)) {
      at += (60 - clock.minute) * MINUTE;
      continue;
    }
    if (!fields.minutes.has(clock.minute)) {
      at += MINUTE;
      continue;
    }
    if (repeatsHourBefore(clock, at, timezone)) {
      // The second pass through a wall-clock hour DST fall-back repeats: the
      // first pass already was (or already went by as) this slot.
      at += MINUTE;
      continue;
    }
    return new Date(at);
  }
  return null;
}

/**
 * The newest slot in `(after, upTo]` and how many fell due. A host that slept
 * a week through an hourly schedule has 168; the tick only needs the newest
 * and a count.
 */
export function latestSlotBetween(
  fields: CronFields,
  timezone: string,
  after: Date,
  upTo: Date,
): { slot: Date | null; total: number } {
  let latest: Date | null = null;
  let total = 0;
  for (;;) {
    const slot = nextSlot(fields, timezone, latest ?? after);
    if (slot === null || slot.getTime() > upTo.getTime()) break;
    total += 1;
    latest = slot;
  }
  return { slot: latest, total };
}
