/**
 * One pull request in full, for the side panel's PR tab: its description,
 * checks, reviewers, labels, commits, files, comments, review threads and
 * timeline, and, read only when the Code tab asks, its patch.
 *
 * Read-only by construction: four `gh` argv shapes (`PULL_DETAIL_SURFACE`,
 * pinned in `read-only.test.ts`), each run in the project's checkout so `gh`
 * resolves the repository from its `origin`. The adapter appends only the PR
 * number, or the REST path that names it; `gh api` is pinned to `GET`.
 *
 * Never thrown: the view is the one read that must answer (`gh pr view`); the
 * timeline and the review comments each degrade to null and a reason of their
 * own, so a rate limit on one costs that section, not the tab, and an unread
 * part never passes for an empty one. Each number is read at most
 * every `ttlMs`, and never twice at once, however many tabs show it
 * (`keyedCache`).
 */
import { pullState, ticketsClosed } from "./adapter";
import { readCheck } from "./check-reading";
import type {
  Env,
  PullActorView,
  PullCheckResult,
  PullCheckView,
  PullCommentView,
  PullCommitView,
  PullDetailView,
  PullDiffView,
  PullEventKind,
  PullEventView,
  PullFileView,
  PullLabelView,
  PullReviewerView,
  PullThreadView,
  PullVerdict,
  ReviewDecision,
} from "./contracts";
import { PULL_DIFF_LIMIT } from "./contracts";
import { createProcessExecutor, guarded, type ExecResult, type Executor } from "./executor";

const VIEW_FIELDS = [
  "number",
  "title",
  "body",
  "url",
  "state",
  "isDraft",
  "author",
  "headRefName",
  "baseRefName",
  "createdAt",
  "updatedAt",
  "mergedAt",
  "closedAt",
  "additions",
  "deletions",
  "changedFiles",
  "reviewDecision",
  "mergeable",
  "mergeStateStatus",
  "labels",
  "assignees",
  "reviewRequests",
  "reviews",
  "latestReviews",
  "comments",
  "commits",
  "files",
  "statusCheckRollup",
  "closingIssuesReferences",
].join(",");

/** The PR tab's command surface — a closed list, asserted by `read-only.test.ts`. */
export const PULL_DETAIL_SURFACE = {
  view: { command: "gh", args: ["pr", "view", "--json", VIEW_FIELDS] },
  diff: { command: "gh", args: ["pr", "diff", "--color", "never"] },
  // `{owner}/{repo}` is filled by `gh` from the checkout's remote.
  timeline: { command: "gh", args: ["api", "--method", "GET", "--paginate", "--slurp"] },
  reviewComments: { command: "gh", args: ["api", "--method", "GET", "--paginate", "--slurp"] },
} as const;

export const timelinePath = (number: number): string => `repos/{owner}/{repo}/issues/${number}/timeline?per_page=100`;
export const reviewCommentsPath = (number: number): string => `repos/{owner}/{repo}/pulls/${number}/comments?per_page=100`;

export interface PullDetailAdapter {
  /** The PR, or a problem when `gh pr view` could not read it. */
  view(number: number): Promise<PullDetailView | { problem: string }>;
  /** The patch, or a problem when `gh pr diff` could not read it. */
  diff(number: number): Promise<PullDiffView | { problem: string }>;
}

/* ---------------------------------------------------------------- narrowing */

type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
// GitHub answers a time it has not got as the zero date.
const time = (value: unknown): string | null => {
  const at = text(value);
  return at === null || at.startsWith("0001-") ? null : at;
};

export function actorOf(value: unknown): PullActorView | null {
  const raw = record(value);
  const login = text(raw?.login);
  if (raw === null || login === null) return null;
  const bot = raw.is_bot === true || raw.type === "Bot" || login.endsWith("[bot]") || login.startsWith("app/");
  return { login: login.replace(/^app\//, ""), bot };
}

const VERDICTS: Record<string, PullVerdict> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
};
export const verdictOf = (value: unknown): PullVerdict | null => VERDICTS[String(value ?? "").toUpperCase()] ?? null;

const DECISIONS: Record<string, ReviewDecision> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  REVIEW_REQUIRED: "review-required",
};

function labelOf(value: unknown): PullLabelView | null {
  const raw = record(value);
  const name = text(raw?.name);
  if (raw === null || name === null) return null;
  return { name, color: text(raw.color), description: text(raw.description) };
}

/** One entry of `statusCheckRollup`, its result read by `readCheck`; one without a name has nothing to show. */
export function checkOf(value: unknown): PullCheckView | null {
  const raw = record(value);
  if (raw === null) return null;
  const name = text(raw.name) ?? text(raw.context);
  if (name === null) return null;
  return {
    name,
    workflow: text(raw.workflowName),
    result: readCheck(raw),
    url: text(raw.detailsUrl) ?? text(raw.targetUrl),
    startedAt: time(raw.startedAt),
    completedAt: time(raw.completedAt),
  };
}

const CHECK_ORDER: Record<PullCheckResult, number> = { fail: 0, pending: 1, pass: 2, neutral: 3, skipped: 4 };

function commentOf(value: unknown, verdict: PullVerdict | null = null): PullCommentView | null {
  const raw = record(value);
  if (raw === null) return null;
  const id = raw.id ?? raw.node_id;
  return {
    id: String(id ?? ""),
    author: actorOf(raw.author ?? raw.user),
    body: typeof raw.body === "string" ? raw.body : "",
    at: time(raw.createdAt ?? raw.submittedAt ?? raw.created_at ?? raw.submitted_at),
    url: text(raw.url) ?? text(raw.html_url),
    verdict,
  };
}

const byTime = <T extends { at: string | null }>(a: T, b: T): number => (a.at ?? "").localeCompare(b.at ?? "");

/** Each person once: the latest verdict they gave, and whether they are asked (again). */
export function reviewersOf(latest: unknown, requests: unknown): PullReviewerView[] {
  const reviewers = new Map<string, PullReviewerView>();
  for (const entry of list(latest)) {
    const raw = record(entry);
    const actor = actorOf(raw?.author);
    if (raw === null || actor === null) continue;
    reviewers.set(actor.login, { login: actor.login, bot: actor.bot, verdict: verdictOf(raw.state), requested: false, at: time(raw.submittedAt) });
  }
  for (const entry of list(requests)) {
    const raw = record(entry);
    // A team request names the team; a person, their login.
    const login = text(raw?.login) ?? text(raw?.slug) ?? text(raw?.name);
    if (login === null) continue;
    const seen = reviewers.get(login);
    reviewers.set(login, seen ? { ...seen, requested: true } : { login, bot: false, verdict: null, requested: true, at: null });
  }
  return [...reviewers.values()];
}

/** Inline review comments, as the REST list answers them, grouped into threads by their root. */
export function threadsOf(pages: unknown): PullThreadView[] {
  const comments = list(pages).flatMap((page) => (Array.isArray(page) ? page : [page]));
  const roots = new Map<string, PullThreadView>();
  const replies: [string, PullCommentView][] = [];
  for (const entry of comments) {
    const raw = record(entry);
    const comment = commentOf(entry);
    if (raw === null || comment === null) continue;
    const parent = raw.in_reply_to_id;
    if (parent !== undefined && parent !== null) {
      replies.push([String(parent), comment]);
      continue;
    }
    roots.set(comment.id, {
      id: comment.id,
      path: text(raw.path) ?? "",
      line: typeof raw.line === "number" ? raw.line : typeof raw.original_line === "number" ? raw.original_line : null,
      // A comment on a removed line sits on the old file's side, numbered there.
      side: raw.side === "LEFT" ? "left" : "right",
      hunk: text(raw.diff_hunk),
      // GitHub drops a comment's position once its line left the diff.
      outdated: raw.position === null && raw.line === null,
      comments: [comment],
    });
  }
  for (const [parent, comment] of replies) roots.get(parent)?.comments.push(comment);
  return [...roots.values()].sort((a, b) => byTime(a.comments[0]!, b.comments[0]!));
}

const EVENT_KINDS: Record<string, PullEventKind> = {
  committed: "committed",
  commented: "commented",
  reviewed: "reviewed",
  labeled: "labeled",
  unlabeled: "unlabeled",
  review_requested: "review-requested",
  assigned: "assigned",
  renamed: "renamed",
  head_ref_force_pushed: "force-pushed",
  ready_for_review: "ready",
  convert_to_draft: "draft",
  "cross-referenced": "referenced",
  merged: "merged",
  closed: "closed",
  reopened: "reopened",
  head_ref_deleted: "head-deleted",
  review_dismissed: "review-dismissed",
  base_ref_changed: "base-changed",
};

/** The issue timeline, as `gh api --paginate --slurp` answers it, narrowed to what the Timeline tab draws. */
export function timelineOf(pages: unknown): PullEventView[] {
  const events = list(pages).flatMap((page) => (Array.isArray(page) ? page : [page]));
  const out: PullEventView[] = [];
  for (const entry of events) {
    const raw = record(entry);
    const kind = EVENT_KINDS[String(raw?.event ?? "")];
    if (raw === null || kind === undefined) continue;
    const event: PullEventView = {
      kind,
      at: time(raw.created_at ?? raw.submitted_at),
      actor: actorOf(raw.actor ?? raw.user),
      text: null,
      url: text(raw.html_url),
      verdict: null,
      label: null,
      subject: null,
      ref: null,
    };
    if (kind === "committed") {
      const author = record(raw.author);
      const committer = record(raw.committer);
      event.at = time(committer?.date ?? author?.date);
      const name = text(author?.name);
      event.actor = name === null ? null : { login: name, bot: false };
      event.text = (text(raw.message) ?? "").split("\n")[0] ?? "";
      event.ref = text(raw.sha)?.slice(0, 7) ?? null;
    } else if (kind === "commented" || kind === "reviewed") {
      event.text = typeof raw.body === "string" && raw.body.trim() !== "" ? raw.body : null;
      if (kind === "reviewed") event.verdict = verdictOf(raw.state);
    } else if (kind === "labeled" || kind === "unlabeled") {
      event.label = labelOf(raw.label);
    } else if (kind === "review-requested") {
      event.subject = text(record(raw.requested_reviewer)?.login) ?? text(record(raw.requested_team)?.name);
    } else if (kind === "assigned") {
      event.subject = text(record(raw.assignee)?.login);
    } else if (kind === "renamed") {
      event.text = text(record(raw.rename)?.to);
    } else if (kind === "referenced") {
      const issue = record(record(raw.source)?.issue);
      event.ref = issue?.number === undefined ? null : String(issue.number);
      event.text = text(issue?.title);
      event.url = text(issue?.html_url);
    } else if (kind === "merged" || kind === "closed") {
      const sha = text(raw.commit_id);
      event.ref = sha === null ? null : sha.slice(0, 7);
    }
    out.push(event);
  }
  return out.sort(byTime);
}

/** `gh pr view --json …` narrowed, with the timeline and threads read beside it (null when unread). */
export function narrowPullDetail(
  value: unknown,
  extra: Pick<PullDetailView, "timeline" | "threads" | "problems" | "readAt">,
  /** Whose issues the tickets are, in a project of several repositories on GitHub issues (#924). */
  issueRepo: string | null = null,
): PullDetailView | null {
  const raw = record(value);
  if (raw === null || typeof raw.number !== "number") return null;
  const rollup = list(raw.statusCheckRollup);
  const reviewComments: PullCommentView[] = [];
  for (const entry of list(raw.reviews)) {
    const review = record(entry);
    const verdict = verdictOf(review?.state);
    // A review left only inline comments has no summary of its own to show.
    if (review === null || typeof review.body !== "string" || review.body.trim() === "") continue;
    const comment = commentOf(entry, verdict);
    if (comment !== null) reviewComments.push(comment);
  }
  const issueComments = list(raw.comments).flatMap((entry) => {
    const comment = commentOf(entry);
    return comment === null ? [] : [comment];
  });
  const state = String(raw.state ?? "OPEN").toUpperCase();
  return {
    number: raw.number,
    title: text(raw.title) ?? "",
    body: typeof raw.body === "string" ? raw.body : "",
    url: text(raw.url),
    status: state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : "open",
    state: state === "MERGED" ? "merged" : pullState(rollup),
    draft: raw.isDraft === true,
    author: actorOf(raw.author),
    head: text(raw.headRefName) ?? "",
    base: text(raw.baseRefName) ?? "",
    createdAt: time(raw.createdAt),
    updatedAt: time(raw.updatedAt),
    mergedAt: time(raw.mergedAt),
    closedAt: time(raw.closedAt),
    additions: count(raw.additions),
    deletions: count(raw.deletions),
    changedFiles: count(raw.changedFiles),
    review: DECISIONS[String(raw.reviewDecision ?? "")] ?? null,
    mergeable: text(raw.mergeable)?.toLowerCase() ?? null,
    mergeState: text(raw.mergeStateStatus)?.toLowerCase() ?? null,
    labels: list(raw.labels).flatMap((entry) => {
      const label = labelOf(entry);
      return label === null ? [] : [label];
    }),
    assignees: list(raw.assignees).flatMap((entry) => {
      const actor = actorOf(entry);
      return actor === null ? [] : [actor];
    }),
    reviewers: reviewersOf(raw.latestReviews, raw.reviewRequests),
    checks: rollup
      .flatMap((entry) => {
        const check = checkOf(entry);
        return check === null ? [] : [check];
      })
      .sort((a, b) => CHECK_ORDER[a.result] - CHECK_ORDER[b.result] || a.name.localeCompare(b.name)),
    commits: list(raw.commits).flatMap((entry): PullCommitView[] => {
      const commit = record(entry);
      const oid = text(commit?.oid);
      if (commit === null || oid === null) return [];
      return [
        {
          oid,
          headline: text(commit.messageHeadline) ?? "",
          body: typeof commit.messageBody === "string" ? commit.messageBody : "",
          authors: list(commit.authors).flatMap((author) => {
            const name = text(record(author)?.login) ?? text(record(author)?.name);
            return name === null ? [] : [name];
          }),
          at: time(commit.committedDate ?? commit.authoredDate),
        },
      ];
    }),
    files: list(raw.files).flatMap((entry): PullFileView[] => {
      const file = record(entry);
      const path = text(file?.path);
      return file === null || path === null ? [] : [{ path, additions: count(file.additions), deletions: count(file.deletions) }];
    }),
    comments: [...issueComments, ...reviewComments].sort(byTime),
    threads: extra.threads,
    timeline: extra.timeline,
    closes: ticketsClosed(list(raw.closingIssuesReferences), issueRepo).flatMap((entry) => {
      const issue = record(entry);
      return typeof issue?.number === "number" ? [issue.number] : [];
    }),
    problems: extra.problems,
    readAt: extra.readAt,
  };
}

/* ------------------------------------------------------------------ adapter */

const firstLine = (result: ExecResult, what: string): string =>
  (result.stderr.trim().split("\n")[0] ?? "").trim() || `${what} exited ${String(result.status)}`;

const parsed = (result: ExecResult): unknown => {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
};

/**
 * One `gh api --paginate --slurp` part, narrowed, or null and why. Exit 0
 * without a JSON array is unread too: narrowed, it would pass for an empty list.
 */
function readPart<T>(result: ExecResult, what: string, narrow: (pages: unknown[]) => T[]): { items: T[] | null; problem: string | null } {
  if (result.status !== 0) return { items: null, problem: firstLine(result, what) };
  const pages = parsed(result);
  if (!Array.isArray(pages)) return { items: null, problem: `${what} answered something other than a JSON array` };
  return { items: narrow(pages), problem: null };
}

/**
 * Answers keyed by number, each read at most every `ttlMs`: callers that
 * arrive while a read is out share it, the answer is stamped when it lands,
 * and an answer `keep` refuses (a failure) is not kept, so the next caller
 * asks again. Holds at most `limit` answers, dropping the oldest.
 */
export function keyedCache<T>(
  read: (key: number) => Promise<T>,
  options: { ttlMs: number; now: () => number; keep: (value: T) => boolean; limit?: number },
): (key: number) => Promise<T> {
  const done = new Map<number, { at: number; value: T }>();
  const inFlight = new Map<number, Promise<T>>();
  const limit = options.limit ?? 200;
  return (key) => {
    const held = done.get(key);
    if (held !== undefined && options.now() - held.at < options.ttlMs) return Promise.resolve(held.value);
    const out = inFlight.get(key);
    if (out !== undefined) return out;
    const mine = read(key)
      .then((value) => {
        // Expired answers are dropped as new ones land, so the map never holds dead weight for long.
        for (const [held, entry] of done) if (options.now() - entry.at >= options.ttlMs) done.delete(held);
        if (options.keep(value)) {
          done.delete(key);
          done.set(key, { at: options.now(), value });
          if (done.size > limit) done.delete(done.keys().next().value!);
        }
        return value;
      })
      .finally(() => {
        if (inFlight.get(key) === mine) inFlight.delete(key);
      });
    inFlight.set(key, mine);
    return mine;
  };
}

export function createPullDetailAdapter(options: {
  /** The project's checkout: `gh` reads its repository from there. */
  root: string;
  /** Whose issues the project's tickets are, when it says (#924). Asked on each read: the project can change. */
  issueRepo?: () => string | null;
  env?: Env;
  exec?: Executor;
  timeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
}): PullDetailAdapter {
  const exec = guarded(options.exec ?? createProcessExecutor({ timeoutMs: options.timeoutMs ?? 30_000 }));
  const env = options.env ?? (process.env as Env);
  const now = options.now ?? Date.now;
  // Short: it only joins tabs and polls that ask at once, so Refresh is never far behind.
  const ttlMs = options.ttlMs ?? 3_000;
  const run = (command: string, args: string[]): Promise<ExecResult> => exec({ command, args, cwd: options.root, env });

  const views = keyedCache((number: number) => readView(number), { ttlMs, now, keep: (answer) => "number" in answer });
  // Patches are big: only the few last opened are held.
  const diffs = keyedCache((number: number) => readDiff(number), { ttlMs, now, keep: (answer) => !("problem" in answer), limit: 8 });

  const readView = async (number: number): Promise<PullDetailView | { problem: string }> => {
    const { view, timeline, reviewComments } = PULL_DETAIL_SURFACE;
    const [viewResult, timelineResult, commentsResult] = await Promise.all([
      run(view.command, [...view.args, String(number)]),
      run(timeline.command, [...timeline.args, timelinePath(number)]),
      run(reviewComments.command, [...reviewComments.args, reviewCommentsPath(number)]),
    ]);
    if (viewResult.status !== 0) return { problem: firstLine(viewResult, "gh pr view") };
    const events = readPart(timelineResult, "gh api timeline", timelineOf);
    const threads = readPart(commentsResult, "gh api comments", threadsOf);
    const detail = narrowPullDetail(parsed(viewResult), {
      timeline: events.items,
      threads: threads.items,
      problems: { timeline: events.problem, threads: threads.problem },
      readAt: new Date(now()).toISOString(),
    }, options.issueRepo?.() ?? null);
    return detail ?? { problem: "gh pr view answered something other than a pull request" };
  };

  const readDiff = async (number: number): Promise<PullDiffView | { problem: string }> => {
    const { diff } = PULL_DETAIL_SURFACE;
    const result = await run(diff.command, [...diff.args, String(number)]);
    if (result.status !== 0) {
      // Past the executor's buffer the patch never reaches the cut below; say so, not the node error.
      if (/maxBuffer/i.test(result.stderr)) return { number, diff: "", truncated: true };
      return { problem: firstLine(result, "gh pr diff") };
    }
    if (result.stdout.length <= PULL_DIFF_LIMIT) return { number, diff: result.stdout, truncated: false };
    // Cut at the last file that fits whole, so no file is drawn half-read as if complete.
    const head = result.stdout.slice(0, PULL_DIFF_LIMIT);
    const lastFile = head.lastIndexOf("\ndiff --git ");
    // A first file too big to fit leaves nothing whole to draw; the tab says so and links out.
    return { number, diff: lastFile > 0 ? head.slice(0, lastFile + 1) : "", truncated: true };
  };

  return { view: views, diff: diffs };
}
