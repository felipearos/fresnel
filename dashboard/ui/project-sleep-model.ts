/**
 * The project's sleep on the page, as pure functions: what the header shows
 * for a read of `GET /api/sleep`, the bodies the toggle posts, and what one
 * toggle's answer means. The view (`project-sleep.tsx`) only draws these.
 *
 * Sleeping is soft, and the words say so: no agent is stopped mid-iteration,
 * each parks at its next iteration boundary until the project is woken.
 */
import { PROJECT_SLEEP_WHY_MAX, type ProjectSleepView } from "../contracts";
import { noticeText, type CommandError, type Result } from "./command-model";
import { settleResult } from "./form-draft-session";
import { browserTimeZone } from "./host-settings-model";
import type { Read } from "./query-reads";
import { formatRelative, formatWake, tomorrowAt, wakeIn, zonedTimeToInstant } from "./wake-time";

/** What the confirmation says before a sleep: the one thing an operator must know first. */
export const SLEEP_EXPLANATION =
  "Every agent finishes what it is doing, then waits before its next iteration until you wake the project.";

export type SleepState =
  /** Nothing to show: still loading, the remote page (no read), or a server without the route. */
  | { kind: "hidden" }
  /** The sleep could not be read; no toggle, since its effect would be a guess. */
  | { kind: "unknown"; problem: string }
  | { kind: "awake" }
  | { kind: "asleep"; since: string; why: string | null; by: string | null; until: string | null; line: string };

/** How an instant reads in the banner; injected so a test does not depend on the host's locale. */
export type FormatInstant = (iso: string) => string;

/** The zone a wake time reads in when a caller names none: the browser's. Components pass `useTimeFormat().zone`. */
const hostZone = browserTimeZone;

/** "wakes Mon 7 Dec, 08:00 · in 3 h 20 m": when a sleep ends by itself, in `zone`. */
export function wakeLine(until: string, zone: string, now: Date): string {
  const instant = new Date(until);
  return `wakes ${formatWake(instant, zone)} · ${formatRelative(instant, now)}`;
}

/** Whether a sleep's wake time has passed: the server wakes it on its next read, the page need not wait. */
const expired = (until: string | null | undefined, now: Date): boolean =>
  until !== null && until !== undefined && new Date(until).getTime() <= now.getTime();

/** "Asleep since <time> — <why> — wakes <when>", the why and the wake left out when not set. */
export function asleepLine(
  view: Pick<ProjectSleepView, "since" | "why"> & { until?: string | null },
  format: FormatInstant,
  zone: string = hostZone(),
  now: Date = new Date(),
): string {
  const since = view.since === null ? "" : ` since ${format(view.since)}`;
  const why = view.why === null ? "" : ` — ${view.why}`;
  const wake = view.until === null || view.until === undefined ? "" : ` — ${wakeLine(view.until, zone, now)}`;
  return `Asleep${since}${why}${wake}`;
}

function stateOf(view: ProjectSleepView, format: FormatInstant, zone: string, now: Date): SleepState {
  if (view.problem !== null) return { kind: "unknown", problem: view.problem };
  if (!view.asleep || view.since === null) return { kind: "awake" };
  // Past its wake time: the next read will agree, so the strip does not linger until then.
  if (expired(view.until, now)) return { kind: "awake" };
  return {
    kind: "asleep",
    since: view.since,
    why: view.why,
    by: view.by,
    until: view.until ?? null,
    line: asleepLine(view, format, zone, now),
  };
}

export function sleepState(
  read: Read<ProjectSleepView>,
  format: FormatInstant,
  zone: string = hostZone(),
  now: Date = new Date(),
): SleepState {
  if (read.state === "loading") return { kind: "hidden" };
  if (read.state === "ready") return stateOf(read.data, format, zone, now);
  // A dashboard older than the route: nothing to offer, and nothing wrong to say.
  if (read.status === 404) return { kind: "hidden" };
  // A failed poll after a good one keeps the last answer: the marker rarely
  // changes, and a blip should not hide an asleep banner.
  if (read.data !== null) return stateOf(read.data, format, zone, now);
  return { kind: "unknown", problem: read.message };
}

/** When the dialog's sleep ends by itself: never, after a while, tomorrow morning, or at a typed time. */
export type WakeChoice =
  | { kind: "never" }
  | { kind: "in"; hours: 1 | 4 | 8 }
  | { kind: "tomorrow" }
  /** `local` is a datetime-local value, "YYYY-MM-DDTHH:MM", read in the page's zone. */
  | { kind: "at"; local: string };

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The instant a wake choice names, read in `zone`; null sleeps until woken. Never throws. */
export function wakeInstant(
  choice: WakeChoice,
  zone: string,
  now: Date,
): { ok: true; until: Date | null } | { ok: false; error: string } {
  if (choice.kind === "never") return { ok: true, until: null };
  if (choice.kind === "in") return { ok: true, until: wakeIn(choice.hours * 3_600_000, now) };
  if (choice.kind === "tomorrow") return { ok: true, until: tomorrowAt(8, 0, zone, now) };
  const match = LOCAL_PATTERN.exec(choice.local.trim());
  if (match === null) return { ok: false, error: "Pick a date and time to wake at." };
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59) {
    return { ok: false, error: "That is not a valid date and time." };
  }
  const until = zonedTimeToInstant({ year, month, day, hour, minute }, zone);
  if (until.getTime() <= now.getTime()) return { ok: false, error: `${formatWake(until, zone)} has already passed.` };
  return { ok: true, until };
}

/** What the dialog says the choice means before it is confirmed: the instant, or why it cannot be sent. */
export function wakePreview(choice: WakeChoice, zone: string, now: Date): string {
  const wake = wakeInstant(choice, zone, now);
  if (!wake.ok) return wake.error;
  if (wake.until === null) return "Sleeps until you wake it";
  return `Wakes ${formatWake(wake.until, zone)} (${formatRelative(wake.until, now)})`;
}

/** The body a sleep posts; a blank reason is left out rather than sent empty, and so is a wake time not set. */
export function sleepBody(why: string, until: Date | null = null): { asleep: true; why?: string; until?: string } {
  const reason = why.trim().replace(/\s+/g, " ");
  return {
    asleep: true,
    ...(reason === "" ? {} : { why: reason }),
    ...(until === null ? {} : { until: until.toISOString() }),
  };
}

export const WAKE_BODY = { asleep: false } as const;

/** Why the reason cannot be sent as typed, or null. The route is the judge; this saves a round trip. */
export function whyHint(why: string): string | null {
  const length = why.trim().replace(/\s+/g, " ").length;
  return length > PROJECT_SLEEP_WHY_MAX ? `Keep the reason under ${PROJECT_SLEEP_WHY_MAX} characters (it is ${length}).` : null;
}

/** The toggle's answer as a `ProjectSleepView`, or null when it is not one the page can read. */
function readProjectSleepView(value: unknown): ProjectSleepView | null {
  return typeof value === "object" && value !== null ? (value as ProjectSleepView) : null;
}

/**
 * One toggle's answer: ok only when the CLI ran and the project is now in the
 * state asked for. A view carrying a `problem` is a 200 the page must still
 * show as a failure, since the marker may not have been written. Null is a
 * cancelled request: the operator's own doing, nothing to show.
 *
 * `wantedUntil` is the wake time a timed sleep sent. A sleep already standing
 * is kept as it is, so an answer with another wake time (or none) means the
 * one asked for was not set: changing it takes a wake first.
 */
export function settleToggle(
  wanted: boolean,
  result: Result<ProjectSleepView | null, CommandError>,
  wantedUntil: string | null = null,
): null | { ok: true } | { ok: false; message: string } {
  // Cancelled, refused and empty are told apart by the shared settle step (#336), not here.
  const settled = settleResult(result, readProjectSleepView);
  if (settled === null) return null;
  if (!settled.ok) return { ok: false, message: noticeText(settled.error) };
  const view = settled.answer;
  if (view.problem !== null) return { ok: false, message: view.problem };
  if (view.asleep !== wanted) return { ok: false, message: `The project is still ${view.asleep ? "asleep" : "awake"}.` };
  if (wantedUntil !== null && (view.until === null || Date.parse(view.until) !== Date.parse(wantedUntil))) {
    return {
      ok: false,
      message: `The project was already asleep, ${view.until === null ? "with no wake time" : "with another wake time"}, and that sleep was kept. Wake it first to set a new wake time.`,
    };
  }
  return { ok: true };
}
