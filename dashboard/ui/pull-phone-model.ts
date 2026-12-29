/**
 * A pull request on a phone (#1016): what stands between it and `main`, who
 * acts next, which checks need a look, the order of its review threads, the rows
 * of its timeline, how a line of its patch is laid out, and the one line each folded part says.
 * `.tsx` has no tests, so these decisions are here. The backlog knows less of a
 * pull request than its full read does, so the sheet says what it can from the
 * row or the per-ticket status until that read arrives.
 */
import { discountLeftoverRules, isQueueCheck } from "../check-reading";
import type { PullCheckView, PullCommentView, PullDetailView, PullEventView, PullRowView, PullState, PullStatusView, PullThreadView } from "../contracts";
import type { NextActor } from "./blocked-model";
import { firstWords } from "./first-words";
import { checksLine, type CheckTally, type DiffFile, type DiffLine, displayLogin, tallyChecks, visibleText } from "./pull-detail-model";
import { shortAge, type TicketRow } from "./side-panel-model";
import { splitComments } from "./ticket-phone-model";

/** One pull request, from whichever reads know it: `detail` wins over `row`, and `row` over `status`. */
export interface KnownPull {
  detail: PullDetailView | null;
  row: PullRowView | null;
  status: PullStatusView | null;
}

/* -------------------------------------------------------------- in the way */

export type WayTone = "bad" | "warn" | "good" | "done" | "quiet";
/** Which part of the sheet a row goes to. */
export type WayPart = "checks" | "comments";
export interface WayRow {
  key: string;
  text: string;
  tone: WayTone;
  part: WayPart | null;
}

const way = (key: string, text: string, tone: WayTone, part: WayPart | null = null): WayRow => ({ key, text, tone, part });

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

const DRAFT = way("draft", "Draft", "quiet");
const QUEUED = way("queued", "In the merge queue", "good");
const NO_CHECKS = way("no-checks", "No checks reported", "quiet");
const READY = way("ready", "Ready to merge", "good");
/** All the backlog can say of a green one: it knows nothing of conflicts, branch rules or an unread review. */
const PASSED = way("passed", "Checks passed", "good");

function mergedRow(mergedAt: string | null, nowMs: number): WayRow {
  const age = shortAge(mergedAt, nowMs);
  if (age === null) return way("merged", "Merged", "done");
  return way("merged", age === "now" ? "Merged just now" : `Merged ${age} ago`, "done");
}

/** Every reason an open pull request cannot merge yet, by its full read. */
function reasonsOf(detail: PullDetailView): WayRow[] {
  const rows: WayRow[] = [];
  const queued = detail.state === "queued";
  const tally = tallyChecks(detail.checks);
  // The queue's own check runs for as long as the pull request is queued, so it is not something to wait out.
  const running = tally.pending - (queued ? detail.checks.filter((check) => isQueueCheck(check.name) && check.result === "pending").length : 0);

  if (detail.mergeable === "conflicting" || detail.mergeState === "dirty") rows.push(way("conflicts", `Has conflicts with ${detail.base}`, "bad"));
  if (tally.fail > 0) rows.push(way("failed", `${counted(tally.fail, "check")} failed`, "bad", "checks"));
  if (detail.review === "changes-requested") {
    const who = detail.reviewers.filter((reviewer) => reviewer.verdict === "changes-requested").map((reviewer) => displayLogin(reviewer.login));
    rows.push(way("changes", who.length === 0 ? "Changes requested" : `Changes requested · ${who.join(", ")}`, "bad", "comments"));
  }
  if (detail.draft || detail.mergeState === "draft") rows.push(DRAFT);
  if (running > 0) rows.push(way("running", `${counted(running, "check")} running`, "warn", "checks"));
  if (detail.review === "review-required") rows.push(way("review", "Waits for a review", "warn", "comments"));
  // The queue brings the branch up to date itself.
  if (detail.mergeState === "behind" && !queued) rows.push(way("behind", `Behind ${detail.base}`, "warn"));
  return rows;
}

/** What an open pull request with no reason against it says. */
function standingOf(detail: PullDetailView): WayRow {
  if (detail.state === "queued") return QUEUED;
  if (detail.mergeState === "blocked") return way("blocked", "Blocked by branch rules", "warn");
  if (detail.mergeState === "unstable") return way("unstable", "Mergeable, checks not passing", "warn");
  // A word GitHub adds later lands here too: it must never read as ready.
  if (detail.mergeState !== "clean" && detail.mergeState !== "has_hooks") return way("unknown", "GitHub is still checking whether it can merge", "quiet");
  return detail.checks.length === 0 ? NO_CHECKS : READY;
}

/** The same from the backlog alone. No row goes anywhere: the parts it would go to are not read yet. */
function backlogRows(state: PullState, draft: boolean, review: PullRowView["review"]): WayRow[] {
  const rows: WayRow[] = [];
  if (state === "failing") rows.push(way("failed", "A check failed", "bad"));
  if (review === "changes-requested") rows.push(way("changes", "Changes requested", "bad"));
  if (draft) rows.push(DRAFT);
  if (state === "testing") rows.push(way("running", "Checks running", "warn"));
  if (review === "review-required") rows.push(way("review", "Waits for a review", "warn"));
  if (rows.length > 0) return rows;
  if (state === "queued") return [QUEUED];
  return [state === "green" ? PASSED : NO_CHECKS];
}

/** What stands between a pull request and `main`, worst first; one row saying where it stands when nothing does. Empty when nothing was read. */
export function inTheWay({ detail, row, status, nowMs }: KnownPull & { nowMs: number }): WayRow[] {
  if (detail !== null) {
    if (detail.status === "merged") return [mergedRow(detail.mergedAt, nowMs)];
    if (detail.status === "closed") return [way("closed", "Closed without merging", "quiet")];
    const reasons = reasonsOf(detail);
    return reasons.length > 0 ? reasons : [standingOf(detail)];
  }
  const known = row ?? status;
  if (known === null) return [];
  if (known.state === "merged") return [mergedRow(status?.mergedAt ?? null, nowMs)];
  return backlogRows(known.state, known.draft, row?.review ?? null);
}

/* ------------------------------------------------------------------ header */

/** The age on the status line: since it merged or closed, or since its last change while it is open. */
export function pullAge({ detail, row, status }: KnownPull, nowMs: number): string | null {
  if (detail !== null) {
    const ended = { merged: detail.mergedAt, closed: detail.closedAt, open: detail.updatedAt };
    return shortAge(ended[detail.status], nowMs);
  }
  // An open one's status carries no time of its last change.
  return shortAge(row !== null ? row.updatedAt : (status?.mergedAt ?? null), nowMs);
}

/** Who acts next: the actor of a ticket the PR closes, only when that ticket's own pull request is this one. */
export function pullActor(pull: { number: number; repo?: string; ended: boolean }, closes: readonly number[], tickets: readonly TicketRow[] | null): NextActor | null {
  // An older backlog read can still tie its ticket to it, but nobody has to act on one that ended.
  if (pull.ended) return null;
  const actors = closes.flatMap((number) =>
    (tickets ?? []).flatMap((ticket) =>
      // The repository too: two of them can each have a pull request of the same number.
      ticket.number === number && ticket.act !== null && ticket.pull?.pr === pull.number && ticket.pull.repo === pull.repo ? [ticket.act] : [],
    ),
  );
  return actors.find((act) => act.who === "you") ?? actors[0] ?? null;
}

/* ------------------------------------------------------------------ checks */

/** The checks that need a look (failed, then running), and the rest, each in the order given. */
export function splitChecks(checks: readonly PullCheckView[]): { first: PullCheckView[]; rest: PullCheckView[] } {
  // Read as `tallyChecks` counts them, so the list and its summary agree on a merge queue's leftover rule.
  const readings = discountLeftoverRules(checks.map((check) => ({ name: check.name, reading: check.result }))).map((check) => check.reading);
  const failed = checks.filter((_, at) => readings[at] === "fail");
  const running = checks.filter((_, at) => readings[at] === "pending");
  return { first: [...failed, ...running], rest: checks.filter((_, at) => readings[at] !== "fail" && readings[at] !== "pending") };
}

/** The checks in one line: "All 14 passed" when there is nothing else to say of them. */
export function checksSummary(tally: CheckTally): string {
  const onlyPassed = tally.fail + tally.pending + tally.other === 0;
  return onlyPassed && tally.pass > 1 ? `All ${tally.pass} passed` : checksLine(tally);
}

/** The button over `rest`, a tally's passed and skipped. */
export function restWord(tally: CheckTally, open: boolean): string {
  const kinds = [tally.pass > 0 ? "passed" : null, tally.other > 0 ? "skipped" : null].filter((kind) => kind !== null);
  return `${open ? "Hide" : "Show"} ${tally.pass + tally.other} ${kinds.join(" and ")}`;
}

/* ---------------------------------------------------------------- comments */

/** The threads as given, those whose line is no longer in the diff last. */
export function orderThreads(threads: readonly PullThreadView[]): PullThreadView[] {
  return [...threads.filter((thread) => !thread.outdated), ...threads.filter((thread) => thread.outdated)];
}

/** How many answered a thread: its first comment is the one they answer. */
export function repliesWord(thread: Pick<PullThreadView, "comments">): string {
  const replies = Math.max(0, thread.comments.length - 1);
  if (replies === 0) return "No replies";
  return `${replies} ${replies === 1 ? "reply" : "replies"}`;
}

/** The folded comments: how many, who spoke last, and whether they start open: once changes were requested, or when the threads could not be read. */
export function commentsFold(
  detail: Pick<PullDetailView, "comments" | "threads" | "review">,
  nowMs: number,
): { count: number | undefined; summary: string; startsOpen: boolean; tone: "warn" | undefined } {
  // Open, so that what is missing is seen: a count without the threads would read as all there is.
  if (detail.threads === null) return { count: undefined, summary: "Review comments could not be read", startsOpen: true, tone: "warn" };

  const { latest, earlier, markers } = splitComments(detail.comments);
  const shown = latest === null ? [] : [latest, ...earlier];
  const count = shown.length + detail.threads.length;
  const startsOpen = detail.review === "changes-requested";
  if (count === 0) return { count, summary: markers > 0 ? "Only hidden markers" : "No comments yet", startsOpen, tone: undefined };

  const timeOf = (comment: PullCommentView): number => {
    const at = Date.parse(comment.at ?? "");
    return Number.isNaN(at) ? -Infinity : at;
  };
  const all = [...shown, ...detail.threads.flatMap((thread) => thread.comments)];
  const newest = all.reduce<PullCommentView | null>((best, comment) => (best === null || timeOf(comment) > timeOf(best) ? comment : best), null);
  const author = newest?.author ? displayLogin(newest.author.login) : "someone";
  const age = shortAge(newest?.at ?? null, nowMs);
  return { count, summary: age === null ? author : `${author} · ${age}`, startsOpen, tone: undefined };
}

/* ---------------------------------------------------------------- timeline */

/** How many events the timeline starts with: what happened last is what a phone is opened for. */
export const FIRST_EVENTS = 10;

/** One row of the timeline: an event, or a run of commits, newest first. */
export interface TimelineRow {
  /** Its oldest event's own, so that an open row stays open wherever another event lands, and when older ones are shown. */
  key: string;
  events: PullEventView[];
}

/** What tells one event from the others. Two can be alike, as when one label comes and goes in a second. */
const eventId = ({ kind, at, ref, url, actor, label, subject }: PullEventView): string => JSON.stringify([kind, at, ref, url, actor?.login, label?.name, subject]);

/** The timeline's rows, newest first, out of `events`, oldest first: the last `FIRST_EVENTS` of them, or `all`. */
export function timelineRows(events: readonly PullEventView[], all: boolean): TimelineRow[] {
  const from = all ? 0 : Math.max(0, events.length - FIRST_EVENTS);
  const rows: TimelineRow[] = [];
  // Not the place in the list: a commit pushed late lands among older events, by the time it was made.
  const seen = new Map<string, number>();
  let key = "";
  events.forEach((event, at) => {
    const inRun = event.kind === "committed" && events[at - 1]?.kind === "committed";
    const own = eventId(event);
    const twins = seen.get(own) ?? 0;
    seen.set(own, twins + 1);
    // Followed before the cut too: a run cut in two keeps the key it has when it is whole.
    if (!inRun) key = `${own} ${twins}`;
    if (at < from) return;
    const newest = rows[0];
    if (inRun && newest !== undefined) newest.events.unshift(event);
    else rows.unshift({ key, events: [event] });
  });
  return rows;
}

/** A body this short is drawn whole: it takes about the three lines an excerpt would. */
const WHOLE_CHARS = 100;
const WHOLE_LINES = 3;

/** The plain text a long body is cut to three lines of, or null when it is drawn whole. */
export function excerptOf(body: string): string | null {
  const text = visibleText(body);
  if (text.length <= WHOLE_CHARS && text.split("\n").filter((line) => line.trim() !== "").length <= WHOLE_LINES) return null;
  // No words, such as an image alone: there is nothing to cut.
  return firstWords(body) || null;
}

/* -------------------------------------------------------------------- code */

/** How many review threads a file has, for a screen reader: the row shows an icon and the number. */
export const threadsWord = (count: number): string => counted(count, "thread");

/** The one number a line shows: the old file's on a removed line, else the new one's. Null on a note. */
export const lineNumber = (line: Pick<DiffLine, "kind" | "old" | "new">): number | null => (line.kind === "del" ? line.old : line.new);

/** How many digits the longest number of a file has, so that its column is no wider than that. */
export function numberDigits({ hunks }: Pick<DiffFile, "hunks">): number {
  let highest = 0;
  for (const { lines } of hunks) {
    for (const line of lines) highest = Math.max(highest, lineNumber(line) ?? 0);
  }
  return String(highest).length;
}

/** Columns from one tab stop to the next. The lines set the same `tab-size`. */
const TAB = 2;
/** A line nested deeper than this still wraps here: a phone would have no room left beside its indent. */
const MAX_HANG = 16;

/** The white space a line starts with, and how many columns in its wrapped rows go on. */
export function lineHang(text: string): { lead: string; hang: number } {
  const lead = /^[ \t]*/.exec(text)![0];
  let column = 0;
  // A tab goes to the next stop, so after a space it is worth less than a whole one.
  for (const char of lead) column += char === "\t" ? TAB - (column % TAB) : 1;
  return { lead, hang: Math.min(column, MAX_HANG) };
}

/* ----------------------------------------------------------------- details */

/** The folded details in one line. */
export function pullDetailsSummary(detail: Pick<PullDetailView, "labels" | "reviewers">): string {
  const labels = detail.labels.length === 0 ? "No labels" : counted(detail.labels.length, "label");
  const reviewers = detail.reviewers.length === 0 ? "no reviewers" : counted(detail.reviewers.length, "reviewer");
  return `${labels} · ${reviewers}`;
}
