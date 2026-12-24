/**
 * The notice about the harness the loops run (#941), as a pure function: from
 * `GET /api/harness-version` and a clock, nothing to show or what to draw.
 * The view (`harness-notice.tsx`) only draws it.
 *
 * Three things raise it: a checkout that is missing merged changes, a loop
 * that started before its checkout's last update, and a check that could not
 * be made. That no running loop was found, or that one loop's start could not
 * be told, is said inside it and never raises it.
 */
import type { HarnessCheckoutView, HarnessVersionView } from "../contracts";
import { plural } from "./doctor-model";
import { shortAge } from "./side-panel-model";

export interface HarnessLoop {
  project: string;
  loop: string;
}

export interface HarnessCheckoutNotice {
  path: string;
  /** Whether it is missing changes, how many and since when, or why that is not known. */
  status: string;
  /** Newest first; empty unless it is behind. */
  subjects: string[];
  /** "and 4 more"; null when every subject is listed. */
  more: string | null;
  /** The command that updates it with the words before it, or why there is none; null unless it is behind. */
  update: { lead: string; command: string } | { why: string } | null;
  /** The loops that started before the last update, and what to do about them. */
  old: { text: string; loops: HarnessLoop[] } | null;
  /** The loops whose start could not be told. */
  unsure: { text: string; loops: HarnessLoop[] } | null;
}

export interface HarnessNoticeView {
  /** The one line of the closed notice. */
  line: string;
  /** Why the whole reading failed; null otherwise. */
  problem: string | null;
  /** No running loop was found, or they could not be read; null when some were found. */
  loops: string | null;
  checkouts: HarnessCheckoutNotice[];
}

const AGE_UNIT: Record<string, string> = { m: "minute", h: "hour", d: "day" };

/** `shortAge` in words, for a sentence: "2 days ago"; null when the date is not one. */
function agoWords(iso: string, nowMs: number): string | null {
  const short = shortAge(iso, nowMs);
  if (short === null) return null;
  const unit = AGE_UNIT[short.slice(-1)];
  return unit === undefined ? "just now" : `${plural(Number(short.slice(0, -1)), unit)} ago`;
}

/** ", the oldest from 2 days ago"; empty when the date cannot be read. */
function oldestWords(count: number, oldestAt: string, nowMs: number): string {
  const ago = agoWords(oldestAt, nowMs);
  if (ago === null) return "";
  // The one change is its own oldest.
  const which = count === 1 ? "" : "the oldest ";
  return ago === "just now" ? `, ${which}merged just now` : `, ${which}from ${ago}`;
}

type Missing = NonNullable<HarnessCheckoutView["missing"]>;

const missingWords = (missing: Missing, nowMs: number): string =>
  `missing ${plural(missing.count, "merged change")}${oldestWords(missing.count, missing.oldestAt, nowMs)}`;

const pick = (checkout: HarnessCheckoutView, harness: "old" | "unknown"): HarnessLoop[] =>
  checkout.loops.filter((entry) => entry.harness === harness).map(({ project, loop }) => ({ project, loop }));

function statusOf(checkout: HarnessCheckoutView, nowMs: number): string {
  if (checkout.missing !== null) return `It is ${missingWords(checkout.missing, nowMs)}.`;
  if (checkout.state === "unknown") {
    return `Could not check whether it is missing merged changes${checkout.reason === null ? "" : `: ${checkout.reason}`}.`;
  }
  return "It has every merged change.";
}

function updateOf({ update, loops }: HarnessCheckoutView): HarnessCheckoutNotice["update"] {
  if (update === null) return null;
  if ("why" in update) return { why: `A pull cannot update it: ${update.why}.` };
  return { lead: loops.length === 0 ? "To update it, run:" : "Restarting one of its loops updates it. To update it by hand, run this, then restart its loops:", command: update.command };
}

function checkoutNotice(checkout: HarnessCheckoutView, nowMs: number): HarnessCheckoutNotice {
  const old = pick(checkout, "old");
  const unsure = pick(checkout, "unknown");
  return {
    path: checkout.path,
    status: statusOf(checkout, nowMs),
    subjects: checkout.missing?.subjects ?? [],
    more: checkout.missing === null || checkout.missing.more === 0 ? null : `and ${checkout.missing.more} more`,
    update: updateOf(checkout),
    old:
      old.length === 0
        ? null
        : {
            text:
              old.length === 1
                ? "1 loop started before the last update and needs a restart to pick it up:"
                : `${old.length} loops started before the last update and need a restart to pick it up:`,
            loops: old,
          },
    unsure:
      unsure.length === 0
        ? null
        : { text: `Could not tell which version ${unsure.length === 1 ? "this loop runs" : "these loops run"}:`, loops: unsure },
  };
}

const NOT_CHECKED = "Could not check whether the harness is missing merged changes.";

function lineOf(view: HarnessVersionView, oldLoops: number, nowMs: number): string {
  const behind = view.checkouts.flatMap(({ missing }) => (missing === null ? [] : [missing]));
  const unknown = view.checkouts.filter(({ state }) => state === "unknown").length;
  const said: string[] = [];
  if (behind.length === 1) {
    said.push(`The harness${view.loops === "found" ? " the loops run" : ""} is ${missingWords(behind[0]!, nowMs)}.`);
  } else if (behind.length > 1) {
    // Not summed: two checkouts are mostly missing the same changes.
    const oldest = behind.reduce((a, b) => (Date.parse(b.oldestAt) < Date.parse(a.oldestAt) ? b : a));
    said.push(`${behind.length} harness checkouts are missing merged changes${oldestWords(behind.length, oldest.oldestAt, nowMs)}.`);
  }
  if (oldLoops > 0) said.push(oldLoops === 1 ? "1 loop runs an older harness and needs a restart." : `${oldLoops} loops run an older harness and need a restart.`);
  if (view.problem !== null || (unknown > 0 && behind.length === 0)) said.push(NOT_CHECKED);
  else if (unknown > 0) said.push(`Could not check ${plural(unknown, "other checkout")}.`);
  return said.join(" ");
}

const LOOPS_NOTE: Record<HarnessVersionView["loops"], string | null> = {
  found: null,
  none: "No running loop was found.",
  unreadable: "Could not tell which loops are running.",
};

/** What the notice draws for a reading; null when there is nothing to show. */
export function harnessNotice(view: HarnessVersionView | null, nowMs: number): HarnessNoticeView | null {
  // `readAt` is null until the server has taken its first reading.
  if (view === null || view.readAt === null) return null;
  const oldLoops = view.checkouts.reduce((sum, checkout) => sum + pick(checkout, "old").length, 0);
  if (view.problem === null && oldLoops === 0 && view.checkouts.every(({ state }) => state === "current")) return null;
  return {
    line: lineOf(view, oldLoops, nowMs),
    problem: view.problem === null ? null : `The check failed: ${view.problem}.`,
    loops: LOOPS_NOTE[view.loops],
    checkouts: view.checkouts.map((checkout) => checkoutNotice(checkout, nowMs)),
  };
}
