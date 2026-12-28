#!/usr/bin/env bun
/**
 * The review threads on a pull request that still want an answer.
 *
 * Reviewers — Codex's GitHub connector above all — leave their findings as
 * inline review threads, and `gh pr view --comments` does not show those. So a
 * loop that "worked the review findings" from the PR's conversation never saw
 * them: between 2026-10-05 and 10-09 the loggd loops merged PRs with 52 of 74
 * Codex threads unanswered, 11 of them P1. This lists them, so §1 and §5 of
 * `prompt.md` can make answering every one a condition of the merge.
 *
 * A thread is OPEN when it is not resolved and nobody has replied since the
 * reviewer last spoke: its latest comment is not by the account the loop
 * posts as. A thread that account opened itself (the operator's own inline
 * note, written as the same user the loops post as) is open until somebody
 * replies to it. Outdated threads — the code moved under them, usually a
 * rebase — still count: the finding may still hold, and the reply says
 * whether it does.
 *
 *   bun review-threads.ts <pr> [--repo owner/name] [--json]
 *   bun review-threads.ts reply <pr> <comment-id> --repo owner/name --body-file <file>
 *
 * The second form answers a thread. A bare `gh api` that is cut off, or that a
 * gateway answers with a 502, leaves nobody knowing whether the reply is there,
 * and sending it again posts it twice. So this one looks for it, and says so when it still cannot tell (#1252).
 *
 * Exit codes are the contract; the prompt reads them:
 *   0  no open threads; or the reply is posted
 *   1  open threads, listed on stdout
 *   5  unreadable — `gh` failed or answered something unexpected; or the reply was refused
 *   6  the reply may or may not be posted: do not send it again
 *  64  usage
 *  75  GitHub throttled the read; the tool already waited out its budget — retry later
 *
 * GitHub's GraphQL limit is shared by every loop on the account, and its
 * secondary limit answers `API rate limit already exceeded` while
 * `gh api rate_limit` still shows budget (PR #656, #658). As exit 5 that read
 * as "unreadable", and the prompt re-ran it at once into the same throttle.
 * So a throttle is waited out here on the frontier's retry policy, and only
 * when it outlasts that budget does the tool exit 75, which the prompt hands
 * back to the supervisor as a wait.
 *
 * Every read asks for `--include`, because only the response headers tell the
 * hourly quota from a burst limit and say when it resets. Exit 75 then names
 * the spent quota and that time, so nobody has to guess how long to wait (#939).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  isRateLimited,
  parseIncluded,
  RATE_LIMITED_EXIT,
  retryPolicy,
  withRateLimitRetry,
  type RateLimitSignal,
  type RetryBudget,
  type RetryDeps,
} from "../frontier/github-rate-limit";
import { RALPH_HOME } from "../loop/paths";
import { gh as runGh, type CommandLimits, type GhRun } from "../tracker/command";
import { inDoubt, landedComment } from "../tracker/look-back";

export interface ThreadComment {
  author: string | null;
  body: string;
  url: string;
  databaseId: number;
}

export interface ReviewThread {
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  comments: number;
  first: ThreadComment;
  latest: ThreadComment;
}

export interface OpenThread {
  /** The opening comment's id: `pulls/<pr>/comments/<id>/replies` answers it. */
  id: number;
  /** The reviewer's priority badge, `P1`–`P3`, or null when it carries none. */
  priority: string | null;
  title: string;
  path: string;
  line: number | null;
  outdated: boolean;
  reviewer: string | null;
  url: string;
}

/**
 * Codex marks a finding with a `![P1 Badge](…)` image. The Claude PR review
 * (the client repos' `revision-claude.yml`) writes the same shields.io badge,
 * but its comments arrive with the alt text emptied — `![](…/badge/P2-orange…)`
 * — so the badge URL counts as well. Other reviewers carry none.
 */
export function priorityOf(body: string): string | null {
  return (
    /!\[(P[0-3]) Badge\]/.exec(body)?.[1] ??
    /!\[[^\]]*\]\(https:\/\/img\.shields\.io\/badge\/(P[0-3])-/.exec(body)?.[1] ??
    null
  );
}

/** The finding's headline: its first bold run, else its first line of text. */
export function titleOf(body: string): string {
  const bold = /\*\*([^*]+?)\*\*/.exec(body.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<[^>]+>/g, ""));
  const text = bold?.[1]?.trim() || body.split("\n").find((line) => line.trim() !== "")?.trim() || "";
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/** Which threads still want an answer from `self`. Pure; the test table is the contract. */
export function openThreads(threads: ReviewThread[], self: string): OpenThread[] {
  return threads
    .filter((thread) => {
      if (thread.isResolved) return false;
      // The operator's own note, posted as the loops' account: open until a reply.
      if (thread.first.author === self) return thread.comments === 1;
      return thread.latest.author !== self;
    })
    .map((thread) => ({
      id: thread.first.databaseId,
      priority: priorityOf(thread.first.body),
      title: titleOf(thread.first.body),
      path: thread.path,
      line: thread.line,
      outdated: thread.isOutdated,
      reviewer: thread.first.author,
      url: thread.first.url,
    }));
}

const QUERY = `
query($owner: String!, $name: String!, $pr: Int!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $pr) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 1) { totalCount nodes { ...c } }
          last: comments(last: 1) { nodes { ...c } }
        }
      }
    }
  }
}
fragment c on PullRequestReviewComment { author { login } body url databaseId }
`;

type RawComment = { author: { login: string } | null; body: string; url: string; databaseId: number };
type RawThread = {
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  comments: { totalCount: number; nodes: RawComment[] };
  last: { nodes: RawComment[] };
};

const comment = (raw: RawComment): ThreadComment => ({
  author: raw.author?.login ?? null,
  body: raw.body,
  url: raw.url,
  databaseId: raw.databaseId,
});

/** One page of the GraphQL answer, narrowed. Throws on a shape it does not know. */
export function parsePage(raw: string): {
  viewer: string;
  /** The repository's own name for itself; null when the answer left it out. */
  repo: string | null;
  threads: ReviewThread[];
  next: string | null;
} {
  const parsed = JSON.parse(raw) as {
    data?: {
      viewer?: { login?: string };
      repository?: {
        nameWithOwner?: string;
        pullRequest?: {
          reviewThreads?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawThread[] };
        } | null;
      };
    };
  };
  const viewer = parsed.data?.viewer?.login;
  const page = parsed.data?.repository?.pullRequest?.reviewThreads;
  if (!viewer || !page) throw new Error("no reviewThreads in the answer; is the PR number right?");
  const threads = page.nodes.flatMap((node): ReviewThread[] => {
    const first = node.comments.nodes[0];
    const latest = node.last.nodes[0];
    if (!first || !latest) return [];
    return [
      {
        isResolved: node.isResolved,
        isOutdated: node.isOutdated,
        path: node.path,
        line: node.line ?? node.originalLine,
        comments: node.comments.totalCount,
        first: comment(first),
        latest: comment(latest),
      },
    ];
  });
  const repo = parsed.data?.repository?.nameWithOwner || null;
  return { viewer, repo, threads, next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null };
}

/** A `gh` call that did not work, with what the runner made of it. */
class GhError extends Error {
  constructor(readonly run: GhRun, args: string[]) {
    // The reason of a call this side ended already names the command.
    super(run.outcome === "unknown" ? (run.reason ?? "") : `gh ${args[0]} failed: ${run.reason}`);
    this.name = "GhError";
  }

  /** Where `--include` left the headers. */
  get stdout(): string {
    return this.run.stdout;
  }
}

/** One `gh` call, rejecting when it did not work, as the throttle retry expects. Exported for its test. */
export async function gh(args: string[], limits: CommandLimits = {}): Promise<string> {
  const run = await runGh(args, limits);
  if (run.outcome !== "ok") throw new GhError(run, args);
  return run.stdout;
}

const retryDeps: RetryDeps = {
  sleep: (seconds: number): Promise<void> => new Promise((done) => setTimeout(done, seconds * 1000)),
  random: Math.random,
};

/** One run's patience, shared by all its reads, and what the latest refusal said. */
interface Patience {
  budget: RetryBudget;
  /** The most seconds this run sleeps on a throttle, whatever the policy says. */
  maxWaitSeconds: number;
  /** Set when the latest refusal was a spent hourly quota; `resetsAt` is null when GitHub gave no usable time. */
  spentQuota: { resetsAt: string | null; detail: string } | null;
}

/** An `x-ratelimit-reset` header as a UTC time, or null when it does not name one. */
function resetTime(header: string | undefined): string | null {
  if (header === undefined || !/^\d+$/.test(header)) return null;
  const at = new Date(Number(header) * 1000);
  // toISOString throws on a time Date cannot represent, and a bad header must
  // not turn "throttled" into "unreadable".
  return Number.isNaN(at.getTime()) ? null : at.toISOString().replace(".000Z", "Z");
}

/**
 * Classify a failed read, and note what it said about the hourly quota. The
 * note is rewritten on every refusal, so an earlier one's reset never explains
 * a later one. It is kept here because `RateLimitedError` carries only a wait,
 * and that is a mere backoff step when GitHub named none.
 */
function classifyGhFailure(error: unknown, patience: Patience): RateLimitSignal | null {
  const failed = error instanceof GhError ? error : null;
  const throttle = failed?.run.throttle ?? null;
  patience.spentQuota =
    failed !== null && throttle?.kind === "quota"
      ? { resetsAt: resetTime(parseIncluded(failed.stdout).headers["x-ratelimit-reset"]), detail: failed.message }
      : null;
  return throttle;
}

/**
 * The most seconds one run sleeps on a throttle, whatever the frontier's
 * budget says. The model runs this tool through a Bash call whose default
 * timeout is 120 s; the frontier's default budget is 120 s of sleep alone, so
 * a throttle that spent it would be killed before it could exit 75, and the
 * model would see a bare timeout and re-run into the same throttle.
 */
const MAX_WAIT_SECONDS = 60;

/** A reply sleeps less: its post and its look have to fit in the same 120 s. */
const REPLY_MAX_WAIT_SECONDS = 40;

/**
 * One `gh` call that rides out a throttle, which is a refusal, so a write may
 * be sent again after it. The budget is the whole run's, so
 * all the thread pages together wait at most the policy's budget, never once
 * per call.
 */
function ghPatiently(args: string[], patience: Patience, limits?: CommandLimits): Promise<string> {
  const policy = retryPolicy(process.env);
  const capped = { ...policy, budgetSeconds: Math.min(policy.budgetSeconds, patience.maxWaitSeconds) };
  return withRateLimitRetry(
    () => gh(args, limits),
    (error) => classifyGhFailure(error, patience),
    retryDeps,
    capped,
    patience.budget,
  );
}

async function readThreads(
  pr: number,
  asked: string | null,
  patience: Patience,
): Promise<{ viewer: string; repo: string; threads: ReviewThread[] }> {
  // Without a repo, gh fills the placeholders from the checkout it runs in,
  // which saves a `gh repo view`: a call that shows no headers when throttled.
  const [owner, name] = asked === null ? ["{owner}", "{repo}"] : asked.split("/");
  let repo = asked;
  const threads: ReviewThread[] = [];
  let viewer = "";
  let after: string | null = null;
  // A PR with more than a few hundred threads is not one a loop should merge
  // on its own anyway; the cap only keeps a malformed cursor from looping.
  for (let page = 0; page < 10; page++) {
    const args = ["api", "graphql", "--include", "-f", `query=${QUERY}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `pr=${pr}`];
    if (after !== null) args.push("-F", `after=${after}`);
    const read = parsePage(parseIncluded(await ghPatiently(args, patience)).body);
    viewer = read.viewer;
    repo ??= read.repo;
    threads.push(...read.threads);
    after = read.next;
    if (after === null) break;
  }
  // The reply commands are built on this name; without it they would be wrong.
  if (repo === null) throw new Error("no nameWithOwner in the answer; pass --repo owner/name");
  return { viewer, repo, threads };
}

/** The exit status for a reply that may or may not be posted. */
const REPLY_IN_DOUBT_EXIT = 6;

/**
 * With `REPLY_MAX_WAIT_SECONDS` and the grace each call gets to end, under the
 * two minutes a model's Bash call lasts by default.
 */
const REPLY_LIMITS: CommandLimits = { timeoutMs: 45_000 };
const LOOK_LIMITS: CommandLimits = { timeoutMs: 20_000 };

export interface Reply {
  pr: number;
  /** The thread's opening comment. */
  thread: number;
  repo: string;
  file: string;
}

/** Whether the reply is in the thread after all; `unread` when that cannot be read either. */
async function lookForReply(comments: string, thread: number, body: string, since: number): Promise<"landed" | "missing" | "unread"> {
  try {
    // Newest first: the reply is seconds old.
    const rows = JSON.parse(await gh(["api", `${comments}?sort=created&direction=desc&per_page=100`], LOOK_LIMITS)) as {
      in_reply_to_id?: number;
      body: string;
      created_at?: string;
    }[];
    const replies = rows.filter((row) => row.in_reply_to_id === thread).map((row) => ({ body: row.body, createdAt: row.created_at }));
    return landedComment(replies, body, since) ? "landed" : "missing";
  } catch {
    return "unread";
  }
}

/**
 * Whether GitHub turned the reply down, so it is surely not posted. Only a 4xx
 * says that: a 5xx or a dropped connection can follow a reply that was stored.
 */
function refused(run: GhRun): boolean {
  const status = parseIncluded(run.stdout).status ?? Number(/\(HTTP (\d{3})\)/.exec(run.reason ?? "")?.[1]);
  return run.outcome === "failed" && status >= 400 && status < 500;
}

/** Posts one reply, and looks for it unless GitHub took or refused it. Never sends it twice. */
async function postReply({ pr, thread, repo, file }: Reply, patience: Patience): Promise<number> {
  const body = readFileSync(file, "utf8");
  const comments = `repos/${repo}/pulls/${pr}/comments`;
  const since = Date.now();
  try {
    await ghPatiently(["api", "--include", `${comments}/${thread}/replies`, "-F", `body=@${file}`], patience, REPLY_LIMITS);
  } catch (error) {
    if (!(error instanceof GhError) || refused(error.run)) throw error;
    const look = await lookForReply(comments, thread, body, since);
    if (look !== "landed") {
      console.error(`review-threads: ${inDoubt(error.message, look)}. Do not send this reply again.`);
      return REPLY_IN_DOUBT_EXIT;
    }
  }
  console.log(`replied to thread ${thread} on PR #${pr}`);
  return 0;
}

const REPLY_USAGE = "usage: review-threads.ts reply <pr> <comment-id> --repo owner/name --body-file <file>";

/** The arguments after `reply`, or the usage error as a string. */
export function parseReplyArgs(argv: string[]): Reply | string {
  const numbers: number[] = [];
  let repo: string | undefined;
  let file: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--repo") repo = argv[++i];
    else if (arg === "--body-file") file = argv[++i];
    else if (/^[1-9]\d*$/.test(arg)) numbers.push(Number(arg));
    else return `unexpected argument: ${arg}\n${REPLY_USAGE}`;
  }
  const [pr, thread, ...rest] = numbers;
  if (pr === undefined || thread === undefined || rest.length > 0 || !file) return REPLY_USAGE;
  if (repo === undefined || !REPO.test(repo)) return `--repo needs owner/name\n${REPLY_USAGE}`;
  return { pr, thread, repo, file };
}

export function render(pr: number, repo: string, open: OpenThread[]): string {
  if (open.length === 0) return `PR #${pr}: no open review threads`;
  const lines = [`PR #${pr}: ${open.length} open review thread${open.length === 1 ? "" : "s"}`];
  for (const thread of open) {
    const where = `${thread.path}${thread.line === null ? "" : `:${thread.line}`}`;
    lines.push(
      `  ${thread.priority ?? "--"} ${where}${thread.outdated ? " (outdated)" : ""} — ${thread.title}`,
      `     by ${thread.reviewer ?? "unknown"} · ${thread.url}`,
      `     reply: bun ${join(RALPH_HOME, "review/review-threads.ts")} reply ${pr} ${thread.id} --repo ${repo} --body-file <file>`,
    );
  }
  return lines.join("\n");
}

const REPO = /^[^/\s]+\/[^/\s]+$/;

export function parseArgs(argv: string[]): { pr: number; repo: string | null; json: boolean } | string {
  let pr: number | null = null;
  let repo: string | null = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") json = true;
    else if (arg === "--repo") {
      repo = argv[++i] ?? null;
      if (repo === null || !REPO.test(repo)) return "--repo needs owner/name";
    } else if (/^\d+$/.test(arg) && pr === null) pr = Number(arg);
    else return `unexpected argument: ${arg}`;
  }
  if (pr === null) return "usage: review-threads.ts <pr> [--repo owner/name] [--json]";
  return { pr, repo, json };
}

export async function main(argv: string[]): Promise<number> {
  const options = argv[0] === "reply" ? parseReplyArgs(argv.slice(1)) : parseArgs(argv);
  if (typeof options === "string") {
    console.error(options);
    return 64;
  }
  const maxWaitSeconds = "thread" in options ? REPLY_MAX_WAIT_SECONDS : MAX_WAIT_SECONDS;
  const patience: Patience = { budget: { waitedSeconds: 0 }, maxWaitSeconds, spentQuota: null };
  try {
    if ("thread" in options) return await postReply(options, patience);
    const { viewer, repo, threads } = await readThreads(options.pr, options.repo, patience);
    const open = openThreads(threads, viewer);
    console.log(options.json ? JSON.stringify({ pr: options.pr, repo, self: viewer, open }) : render(options.pr, repo, open));
    return open.length === 0 ? 0 : 1;
  } catch (error) {
    if (isRateLimited(error)) {
      // Not "unreadable": the read is fine, GitHub asked us to come back later.
      if (patience.spentQuota !== null) {
        // Worded here, not from error.message: its wait is a backoff step when
        // the reset is unknown, and nonsense when the header was.
        const { resetsAt, detail } = patience.spentQuota;
        const when = resetsAt === null ? "GitHub gave no usable reset time" : `it resets at ${resetsAt}`;
        console.error(`review-threads: GitHub's hourly quota is spent; ${when}. Retry later: ${detail}`);
        return RATE_LIMITED_EXIT;
      }
      // The message already carries the wait the retry gave up on.
      console.error(`review-threads: GitHub throttled the call and the wait outlasted its budget. ${error.message}`);
      return RATE_LIMITED_EXIT;
    }
    console.error(`review-threads: ${error instanceof Error ? error.message : String(error)}`);
    return 5;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
