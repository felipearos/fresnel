/**
 * The Reviewer panel's derivations (#293).
 *
 * What the reviewer has done with the open pull requests, read from its pull
 * store through `GET /api/reviewer`: one row per pull request, newest first,
 * and today's reviews against the cap. `.tsx` has no tests, so every string
 * this panel draws is decided here, as `sentinel-model.ts` does for its panel.
 */
import type { REVIEWER_PULL_STATES, ReviewerPanelView, ReviewerPullRow, ReviewerPullState, ReviewerRunView } from "../contracts";
import { since } from "./backlog-model";
import type { FoldLine } from "./fold-model";
import { OFF_CARD } from "./rules-save-model";

/**
 * Every state's label, keyed by the contract's list: a state added to
 * `REVIEWER_PULL_STATES` without a label here is a type error, not a blank cell.
 */
export const REVIEWER_STATE_LABELS: { readonly [state in (typeof REVIEWER_PULL_STATES)[number]]: string } = {
  seen: "seen",
  reviewing: "reviewing",
  drafted: "drafted",
  posted: "posted",
  observed: "observed (would have posted)",
  skipped: "skipped",
  failed: "failed",
};

/** A state this dashboard has no contract for still draws, as this word. */
export const UNKNOWN_STATE = "unknown";

/** The label a state draws as; null is a state the CLI could not name to this dashboard. */
export const stateLabel = (state: ReviewerPullState | null): string => (state === null ? UNKNOWN_STATE : REVIEWER_STATE_LABELS[state]);

/** The head as a reader compares it with GitHub's: its first seven characters. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** One reviewer's run on the draft, as the row lists it. */
export interface ReviewerRunLine {
  key: string;
  name: string;
  /** `claude/opus`: the runner and the model it ran. */
  via: string;
  ok: boolean;
  /** `answered`, `answered: 2 findings`, or `no answer: <why>`. */
  outcome: string;
}

/** One pull request as the panel draws it. */
export interface ReviewerRow {
  key: string;
  /** `#12`. */
  ref: string;
  title: string;
  /** The pull request on GitHub, or null when the repo's URL is not known. */
  href: string | null;
  number: number;
  /** The head's short sha. */
  head: string;
  state: ReviewerPullState | null;
  stateLabel: string;
  /** Why it was skipped, or null. */
  skipped: string | null;
  /** `2 attempts`, or null before any attempt. */
  attempts: string | null;
  /** `3 inline · 1 outside the diff · review 4711`, or null with nothing posted or recorded. */
  posted: string | null;
  /** The draft's reviewers; null when there is no draft, and then no list is drawn. */
  runs: ReviewerRunLine[] | null;
  /** `updated 3h ago`, or `updated at an unknown time`. */
  updated: string;
  updatedAt: string;
}

export interface ReviewerPanel {
  /** `Off: disabled in config`, the observe-mode sentence, `Comment mode: reviews are posted`, or null with no rules. */
  headline: string | null;
  /** `3 of 40 reviews today (UTC)`, or null with no rules to name a cap. */
  today: string | null;
  /** Why the store could not be read; null whenever the rows below are real. */
  problem: string | null;
  /** The sentence for an empty store, or null when there is something to show. */
  empty: string | null;
  rows: ReviewerRow[];
}

/**
 * Observe mode posts nothing; the panel is where an operator reads what it
 * would have posted before switching to comment mode, so the headline says so.
 */
export const OBSERVE_HEADLINE = "Observe mode: nothing is posted. An observed row is the review comment mode would have posted.";
export const COMMENT_HEADLINE = "Comment mode: reviews are posted to the pull request";

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The review's counts, with its id only once GitHub gave one. */
function postedLine(pull: ReviewerPullRow): string | null {
  if (pull.posted === null || (pull.state !== "posted" && pull.state !== "observed")) return null;
  const parts = [`${pull.posted.inline} inline`, `${pull.posted.outside} outside the diff`];
  if (pull.posted.reviewId !== null) parts.push(`review ${pull.posted.reviewId}`);
  return parts.join(" · ");
}

const runLine = (run: ReviewerRunView, index: number): ReviewerRunLine => ({
  key: `${index}:${run.name}`,
  name: run.name,
  via: `${run.runner}/${run.model}`,
  ok: run.ok,
  outcome: run.ok
    ? run.findings > 0
      ? `answered: ${plural(run.findings, "finding", "findings")}`
      : "answered"
    : `no answer: ${run.why ?? "no reason was reported"}`,
});

const row = (pull: ReviewerPullRow, now: Date, repoUrl: string | null): ReviewerRow => {
  const age = since(pull.updatedAt, now.getTime());
  return {
    key: String(pull.number),
    ref: `#${pull.number}`,
    title: pull.title,
    // A pull request is always GitHub's, whatever tracker the tickets live in.
    href: repoUrl === null ? null : `${repoUrl}/pull/${pull.number}`,
    number: pull.number,
    head: shortSha(pull.head),
    state: pull.state,
    stateLabel: stateLabel(pull.state),
    skipped: pull.skipped,
    attempts: pull.attempts > 0 ? plural(pull.attempts, "attempt", "attempts") : null,
    posted: postedLine(pull),
    runs: pull.runs === null ? null : pull.runs.map(runLine),
    updated: age === null ? "updated at an unknown time" : `updated ${age} ago`,
    updatedAt: pull.updatedAt,
  };
};

/**
 * The panel, or null when no loop is a reviewer: with no reviewer nobody is
 * reading the pull requests, and "nothing reviewed yet" would read as a
 * question answered rather than one nobody is asking (`sentinelPanel`'s reason).
 */
export function reviewerPanel(view: ReviewerPanelView, now: Date, repoUrl: string | null): ReviewerPanel | null {
  // Not rostered WITH a problem is a config the dashboard could not read: it
  // cannot tell whether there is a reviewer, so it says so rather than vanishing.
  if (!view.rostered && view.problem === null) return null;
  const rules = view.rules;
  // No count is shown when the store could not be read: unknown is not zero.
  const today = rules === null || view.pulls === null ? null : `${view.pulls.today.reviews} of ${rules.maxPerDay} reviews today (UTC)`;
  // Off outranks the mode, as on the sentinel's card: a switched-off reviewer posts nothing in either.
  const headline = rules === null ? null : !rules.enabled ? OFF_CARD : rules.mode === "observe" ? OBSERVE_HEADLINE : COMMENT_HEADLINE;
  if (view.pulls === null) {
    return {
      headline,
      today,
      problem: view.rostered
        ? `The reviewer's pull store could not be read: ${view.problem ?? "no reason was reported"}`
        : `The dashboard cannot tell whether this project has a reviewer: ${view.problem ?? "no reason was reported"}`,
      empty: null,
      rows: [],
    };
  }
  const pulls = view.pulls.pulls;
  return {
    headline,
    today,
    problem: null,
    empty: pulls.length === 0 ? "No pull request reviewed yet" : null,
    // The CLI already lists them newest first.
    rows: pulls.map((pull) => row(pull, now, repoUrl)),
  };
}

/** The closed panel's line: today's reviews against the cap, then what went wrong. */
export function reviewerLine(view: ReviewerPanelView, panel: ReviewerPanel): FoldLine {
  // A null store always comes with a problem; asking for both keeps an unread count from reading as zero.
  if (panel.problem !== null || view.pulls === null) return { summary: "Could not be read", tone: "warn", failed: true };
  const rules = view.rules;
  if (rules?.enabled === false) return { summary: OFF_CARD, failed: false };
  const { pulls, today } = view.pulls;
  const troubles: string[] = [];
  if (rules !== null && today.reviews >= rules.maxPerDay) troubles.push("cap reached");
  const failed = pulls.filter((pull) => pull.state === "failed").length;
  if (failed > 0) troubles.push(`${failed} failed`);
  // Not `panel.today`: its "(UTC)" is a detail a closed line has no room for.
  const base =
    rules !== null ? `${today.reviews} of ${rules.maxPerDay} reviews today` : (panel.empty ?? plural(pulls.length, "pull request", "pull requests"));
  const summary = [base, ...troubles].join(", ");
  return troubles.length > 0 ? { summary, tone: "warn", failed: false } : { summary, failed: false };
}
