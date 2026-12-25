/**
 * A pull request on a phone (#1016): what stands between it and `main`, who
 * acts next, which checks need a look, and the one line each folded part says.
 * `.tsx` has no tests, so these decisions are here. The backlog knows less of a
 * pull request than its full read does, so the sheet says what it can from the
 * row or the per-ticket status until that read arrives.
 */
import { discountLeftoverRules, isQueueCheck } from "../check-reading";
import type { PullCheckView, PullCommentView, PullDetailView, PullRowView, PullState, PullStatusView, PullThreadView } from "../contracts";
import type { NextActor } from "./blocked-model";
import { checksLine, type CheckTally, displayLogin, tallyChecks, visibleText } from "./pull-detail-model";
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

/** More than any row shows, and little enough that a huge comment costs nothing. */
const FIRST_WORDS_CHARS = 1000;

/** Quote and list marks, nested or not, with a task's box. */
const BLOCK_MARKS = /^(?:\s*(?:>|(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]\])?(?=\s|$)))+\s*/;
const RULE = /^([-*_=])(?:[ \t]*\1){2,}[ \t]*$/;
/** An escaped mark, a code span, or a bare link in angle brackets: what no later rule may read as marks. */
const LITERAL = /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)([\s\S]*?[^`])\2(?!`)|<(https?:\/\/[^\s<>]+)>/g;
/** Images and links: the text may hold one pair of brackets, the address one pair of parentheses. */
const IMAGE = /!\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g;
const LINK = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/g;

/**
 * Drops the marks of bold, italic and strike that pair up. Stricter than
 * GitHub on purpose: a mark against a letter or a slash on its outer side
 * (`snake_case_name`, `2*3*4`, a glob) is text, since eating it changes what is said.
 */
function dropEmphasis(text: string): string {
  const runs = [...text.matchAll(/\*+|_+|~~+/g)].map((match) => ({ char: match[0][0]!, at: match.index, size: match[0].length, left: match[0].length }));
  const outside = (char: string): boolean => !/[\p{Script=Latin}\p{N}/]/u.test(char);
  const inside = (char: string): boolean => /[^\s/]/.test(char);
  let open: typeof runs = [];
  for (const run of runs) {
    const before = text.charAt(run.at - 1);
    const after = text.charAt(run.at + run.size);
    if (inside(before) && outside(after)) {
      while (run.left > 0) {
        const at = open.map((opener) => opener.char).lastIndexOf(run.char);
        if (at === -1) break;
        const opener = open[at]!;
        const paired = Math.min(opener.left, run.left);
        opener.left -= paired;
        run.left -= paired;
        // Marks opened inside a pair and never closed there are text.
        open = open.slice(0, opener.left > 0 ? at + 1 : at);
      }
    }
    if (run.left > 0 && outside(before) && inside(after)) open.push(run);
  }
  let plain = "";
  let from = 0;
  for (const run of runs) {
    plain += text.slice(from, run.at) + run.char.repeat(run.left);
    from = run.at + run.size;
  }
  return plain + text.slice(from);
}

/** A comment as one line of plain text, for a row that CSS cuts: its Markdown marks go, their words and all code stay. */
export function firstWords(body: string): string {
  // Code waits outside the text, behind two private-use characters, while the marks around it are dropped.
  const literals: string[] = [];
  const keep = (literal: string): string => `\uE000${literals.push(literal) - 1}\uE001`;

  const lines: string[] = [];
  let fence: { mark: string; quoted: boolean } | null = null;
  // Cut after the hidden markers are gone: one can be longer than the cut and stand before the words.
  for (const line of visibleText(body).slice(0, FIRST_WORDS_CHARS).replace(/[\uE000\uE001]/g, "").split(/\r?\n/)) {
    if (fence !== null) {
      const code: string = fence.quoted ? line.replace(/^[\s>]*>/, "") : line;
      const mark = code.trim();
      if (mark.startsWith(fence.mark) && mark === fence.mark.charAt(0).repeat(mark.length)) fence = null;
      else lines.push("", keep(code), "");
      continue;
    }
    const marks = BLOCK_MARKS.exec(line)?.[0] ?? "";
    const text = line.slice(marks.length).trim();
    const opened = /^(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(text);
    if (opened !== null) fence = { mark: (opened[1] ?? opened[2])!, quoted: marks.includes(">") };
    else if (!RULE.test(text)) lines.push(/^#{1,6}(?:\s|$)/.test(text) ? text.replace(/^#+\s*/, "").replace(/(?:^|\s)#+$/, "") : text);
  }

  return lines
    .join("\n")
    // A paragraph at a time: a mark never pairs with one in another.
    .split(/\n{2,}/)
    .map((paragraph) =>
      dropEmphasis(
        paragraph
          .replace(LITERAL, (_, escaped?: string, _ticks?: string, code?: string, link?: string) => keep(escaped ?? code ?? link ?? ""))
          .replace(IMAGE, "$1")
          .replace(LINK, "$1"),
      ),
    )
    .join(" ")
    .replace(/\uE000(\d+)\uE001/g, (_, at: string) => literals[Number(at)] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The folded comments: how many, who spoke last, and whether they start open. */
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

/* ----------------------------------------------------------------- details */

/** The folded details in one line. */
export function pullDetailsSummary(detail: Pick<PullDetailView, "labels" | "reviewers">): string {
  const labels = detail.labels.length === 0 ? "No labels" : counted(detail.labels.length, "label");
  const reviewers = detail.reviewers.length === 0 ? "no reviewers" : counted(detail.reviewers.length, "reviewer");
  return `${labels} · ${reviewers}`;
}
