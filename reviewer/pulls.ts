/**
 * The reviewer's pull request store as a JSON view (#293): what the
 * dashboard's reviewer panel draws. The dashboard never imports ralph
 * TypeScript, so this CLI's stdout is the whole contract. Modelled on
 * `sentinel/issues.ts`.
 *
 *   bun reviewer/pulls.ts --json
 *
 * It is a read: no lock, no write (`withStore` is the writer). A missing or
 * empty store is an empty view; an unreadable one is exit 1 with the reason on
 * stderr, so the panel can say why it is degraded instead of claiming the
 * reviewer saw nothing.
 *
 * The view carries each reviewer run's outcome and finding count, never the
 * findings' bodies: the view is relayed to the remote dashboard, and a
 * finding quotes the project's code.
 *
 * A record that cannot be a pull request (not an object, no numeric number)
 * is skipped, never thrown on: one hand-edited record must not blank the
 * whole panel.
 */
import { projectRoot } from "../loop/paths";
import { REVIEWER_MODES, type ReviewerMode } from "../loop/project-config";
import {
  emptyStore,
  loadStore,
  PULL_STATES,
  type PullState,
  type ReviewerStore,
  reviewsOn,
  storePathFromGit,
  utcDay,
} from "./store";

// The view's own version, apart from the store file's REVIEWER_STORE_VERSION.
export const REVIEWER_PULLS_VIEW_VERSION = 1 as const;

export interface ReviewerPostedView {
  at: string;
  head: string;
  reviewId: number | null;
  inline: number;
  outside: number;
}

export interface ReviewerRunView {
  name: string;
  runner: string;
  model: string;
  ok: boolean;
  why: string | null;
  findings: number;
}

export interface ReviewerPullRow {
  number: number;
  title: string;
  author: string;
  /** The full head sha; the panel shortens it. */
  head: string;
  /**
   * Unlike the sentinel view, which drops a record in an unknown state, this
   * keeps the row and reads the state as null: a pull request the reviewer
   * holds must not vanish from the panel because a newer gate wrote a state
   * this view does not know yet. The raw string is not passed through, so
   * the dashboard only ever sees a state it has a contract for.
   */
  state: PullState | null;
  /** Why it was skipped, when `state` is `skipped`. */
  skipped: string | null;
  attempts: number;
  updatedAt: string;
  mode: ReviewerMode | null;
  posted: ReviewerPostedView | null;
  /** The draft's reviewer runs; null when there is no draft. */
  runs: ReviewerRunView[] | null;
}

export interface ReviewerPullsView {
  version: typeof REVIEWER_PULLS_VIEW_VERSION;
  pulls: ReviewerPullRow[];
  today: { day: string; reviews: number };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
const strOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

function postedView(value: unknown): ReviewerPostedView | null {
  if (!isObject(value)) return null;
  return {
    at: str(value.at),
    head: str(value.head),
    reviewId: typeof value.reviewId === "number" && Number.isFinite(value.reviewId) ? value.reviewId : null,
    inline: num(value.inline),
    outside: num(value.outside),
  };
}

function runsView(draft: unknown): ReviewerRunView[] | null {
  if (!isObject(draft)) return null;
  if (!Array.isArray(draft.runs)) return [];
  const runs: ReviewerRunView[] = [];
  for (const run of draft.runs as unknown[]) {
    if (!isObject(run)) continue;
    runs.push({
      name: str(run.name),
      runner: str(run.runner),
      model: str(run.model),
      ok: run.ok === true,
      why: strOrNull(run.why),
      findings: num(run.findings),
    });
  }
  return runs;
}

function pullRow(value: unknown): ReviewerPullRow | null {
  if (!isObject(value)) return null;
  const { number, state, mode } = value;
  if (typeof number !== "number" || !Number.isFinite(number)) return null;
  return {
    number,
    title: str(value.title),
    author: str(value.author),
    head: str(value.head),
    state: (PULL_STATES as readonly unknown[]).includes(state) ? (state as PullState) : null,
    skipped: strOrNull(value.skipped),
    attempts: num(value.attempts),
    updatedAt: str(value.updatedAt),
    mode: (REVIEWER_MODES as readonly unknown[]).includes(mode) ? (mode as ReviewerMode) : null,
    posted: postedView(value.posted),
    runs: runsView(value.draft),
  };
}

export function reviewerPullsView(store: ReviewerStore, now: Date): ReviewerPullsView {
  const pulls: ReviewerPullRow[] = [];
  for (const value of Object.values(store.pulls as Record<string, unknown>)) {
    const row = pullRow(value);
    if (row !== null) pulls.push(row);
  }
  const day = utcDay(now);
  // A malformed ledger entry reads as no reviews rather than a non-number.
  const reviews = reviewsOn(store, day);
  return {
    version: REVIEWER_PULLS_VIEW_VERSION,
    // Newest pull request first.
    pulls: pulls.sort((a, b) => b.number - a.number),
    today: { day, reviews: num(reviews) },
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length !== 1 || argv[0] !== "--json") {
    console.error("usage: bun reviewer/pulls.ts --json");
    process.exitCode = 64;
  } else {
    const path = storePathFromGit(projectRoot());
    const loaded = loadStore(path);
    if (loaded.kind === "unreadable") {
      console.error(`reviewer-pulls: the pull store at ${path} is unreadable (${loaded.why})`);
      process.exitCode = 1;
    } else {
      const store: ReviewerStore = loaded.kind === "ok" ? loaded.store : emptyStore();
      console.log(JSON.stringify(reviewerPullsView(store, new Date())));
    }
  }
}
