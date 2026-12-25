/**
 * A ticket on a phone (#1015): the pull requests tied to it, the word for how
 * it ended, its comments with the newest first in reach, and the one line its
 * folded details say. `.tsx` has no tests, so these decisions are here; the
 * desktop panel (`pull-detail.tsx`) takes its linked pull requests from here
 * too, so both name the same ones.
 */
import type { PullRowView, PullState, PullStatusView, PullVerdict, TicketDetailView } from "../contracts";
import { displayLogin, pullsNamed, visibleText } from "./pull-detail-model";
import type { Repositories } from "./repositories";
import { shortAge, tabKey } from "./side-panel-model";

/* ----------------------------------------------------------- pull requests */

/** A PR the ticket is tied to, from whichever read knows it, each number once. */
export interface TicketPull {
  number: number;
  /** The key of its repository; absent for the project's home one. */
  repo?: string;
  /** The open list's row, when it is open. */
  row: PullRowView | null;
  /** Where it stands when only the per-ticket status knows it (merged, most often). */
  state: PullStatusView["state"] | null;
  /** As its row or the per-ticket status says; false when neither knows it. */
  draft: boolean;
}

export function linkedPulls({
  number,
  pulls,
  status,
  urls,
  repoUrl,
  repos,
}: {
  /** The ticket's. */
  number: number;
  /** The open PRs, when a PR names the tickets it closes on this tracker; null elsewhere. */
  pulls: readonly PullRowView[] | null;
  /** The newest PR the backlog ties to it, open or merged. */
  status: PullStatusView | null;
  /** The PR links the tracker keeps on the ticket. */
  urls: readonly string[];
  repoUrl: string | null;
  repos: Repositories;
}): TicketPull[] {
  // By tab: two repositories can each have a pull request of the same number.
  const byTab = new Map<string, TicketPull>();
  const add = (pull: TicketPull): void => {
    const key = tabKey({ kind: "pull", ...pull });
    if (!byTab.has(key)) byTab.set(key, pull);
  };
  for (const pull of pulls ?? []) if (pull.closes.includes(number)) add({ number: pull.number, repo: pull.repo, row: pull, state: pull.state, draft: pull.draft });
  if (status !== null) add({ number: status.pr, repo: status.repo, row: null, state: status.state, draft: status.draft });
  for (const { number: pr, repo } of pullsNamed(urls, repoUrl, repos)) {
    const row = pulls?.find((pull) => pull.number === pr && pull.repo === repo) ?? null;
    add({ number: pr, repo, row, state: null, draft: row?.draft ?? false });
  }
  return [...byTab.values()];
}

/** What a PR's row says of it: its state as a word, and the checks to word through `CHECK_LOOK`. Null is not known, or nothing to say. */
export function pullFacts(pull: TicketPull): { state: string | null; checks: PullState | null } {
  // A PR known by its link alone has no state of its own, but its row may.
  const state = pull.state ?? pull.row?.state ?? null;
  if (state === null) return { state: null, checks: null };
  if (state === "merged") return { state: "Merged", checks: null };
  return { state: pull.draft ? "Draft" : "Open", checks: state };
}

/* ------------------------------------------------------------------ header */

/** How a closed ticket ended, and how long ago when the tracker says. */
export function closedWord(detail: Pick<TicketDetailView, "closedAs" | "closedAt"> | null, nowMs: number): string {
  const word = detail?.closedAs === "canceled" ? "Cancelled" : "Done";
  const age = shortAge(detail?.closedAt ?? null, nowMs);
  if (age === null) return word;
  return age === "now" ? `${word} just now` : `${word} ${age} ago`;
}

/* ---------------------------------------------------------------- comments */

/**
 * The newest comment, drawn open, and the ones before it, newest first. The
 * input is oldest first. A comment holding only the loops' hidden markers
 * would draw as an empty card, so it is only counted; a review without words
 * still says its verdict, so it is shown.
 */
export function splitComments<T extends { body: string; verdict?: PullVerdict | null }>(comments: readonly T[]): { latest: T | null; earlier: T[]; markers: number } {
  const shown = comments.filter(({ body, verdict = null }) => (verdict !== null && verdict !== "commented") || visibleText(body) !== "");
  const [latest = null, ...earlier] = [...shown].reverse();
  return { latest, earlier, markers: comments.length - shown.length };
}

export function earlierWord(count: number, open: boolean): string {
  if (open) return "Hide earlier comments";
  return `Show ${count} earlier ${count === 1 ? "comment" : "comments"}`;
}

/* ----------------------------------------------------------------- details */

/** The folded details in one line; without the full read, whose ticket it is. */
export function detailsSummary(detail: Pick<TicketDetailView, "labels" | "assignees"> | null, loop: string | null): string {
  if (detail === null) return loop ?? "Unclaimed";
  const count = detail.labels.length;
  const labels = count === 0 ? "No labels" : `${count} ${count === 1 ? "label" : "labels"}`;
  const people = detail.assignees.length === 0 ? "unassigned" : detail.assignees.map(displayLogin).join(", ");
  return `${labels} · ${people}`;
}
