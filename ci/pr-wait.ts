#!/usr/bin/env bun
/**
 * Wait on a pull request for the SUPERVISOR, so no model turn is spent doing it.
 *
 * An iteration used to block on CI and on the merge queue inside its own
 * `claude -p` session. Every poll there is a model turn, and every turn
 * re-reads the whole context: on 2026-09-18/19 the four loops spent 571 turns
 * on `sleep N; check`, at ~480K tokens of context each. The work was
 * deterministic, so it moved here. The session ends with
 * `<ralph>AWAIT_PR <pr> ci|merge</ralph>`, `ralph.sh` runs this, and a FRESH
 * session picks the outcome up with none of the implementation context.
 *
 * Two modes, named by the sigil:
 *
 *   ci     the head commit's required checks (`requiredChecks` in the project
 *          config, read at `origin/<RALPH_BASE_BRANCH>` on every wait, #372;
 *          RALPH_REQUIRED_CHECKS, the list exported at loop startup, when that
 *          read fails) until none is pending.
 *          Only the required ones: a merge queue posts check-runs of its own
 *          that stay pending by design, and waiting on those would wait out
 *          the deadline every time. With no list configured, every check
 *          counts. A PR that enters the queue meanwhile (a queue rule that
 *          enqueues settled PRs by itself) switches to merge mode, but only
 *          once a read has shown the pushed commit: a stale read of the
 *          previous, queued head never does. Nor does a queued read of the
 *          pushed commit until it is confirmed: a read since showed it out of
 *          the queue, or it held for the grace polls (#423). A coder that
 *          hands its PRs to the queue (`handsOff`) is woken instead: the wait
 *          ends `green`, since the hand-off needs a session to make it.
 *   merge  the queue, exactly as `ci/merge-wait.ts` judges it — this reuses its
 *          `judge`, so the two cannot disagree about what `dequeued` means.
 *
 * A CI wait that reaches its deadline with a required check still pending
 * asks Buildkite once whether that check's build has a running job
 * (`ci/ci-queue.ts`). When none is running and its jobs wait for an agent slot or
 * a concurrency group, the outcome is `queued`, naming the builds ahead of it,
 * rather than `timeout`. Anything the probe cannot answer leaves `timeout`.
 *
 * A red Buildkite check is asked about too, because a cancelled build is posted
 * to GitHub as a FAILURE (`ci/ci-cancelled.ts`). When every red check is a build
 * that was cancelled before any job failed, the wait goes on if another build
 * of the commit is running, and ends as `cancelled` if none is: nothing will
 * report, so waiting is no use. Anything the probe cannot answer stays `red`.
 *
 * Two CI waits end early, because nothing would change before the deadline;
 * PR #127 waited out seven 25-minute waits on them:
 *
 *   conflicting    the PR conflicts with its base (`mergeStateStatus` DIRTY or
 *                  `mergeable` CONFLICTING) for `--grace` polls with no required
 *                  check running. GitHub Actions runs no pull_request workflow
 *                  on a conflicting PR, so a required check stays absent until
 *                  it is rebased.
 *   missing-check  a required check is absent from the head for
 *                  `--missing-polls` polls after every check that did report
 *                  has settled: CI ran, but not under that name — a head
 *                  older than the base's rename of its checks, or a startup
 *                  list the wait fell back to.
 *
 * Both are judged only after the checks: a green or red head is still that.
 * A conflict is judged before `no-checks`.
 *
 * `--head <sha>` is the commit the session pushed. For a minute after a push
 * GitHub can still report the previous head, whose checks are green; a wait
 * that read those would hand the next session a false green. A head that
 * never matches is its own outcome rather than a guess.
 *
 * The output is one JSON object on stdout — the outcome and the evidence the
 * next session needs (failing checks and their links) — and the exit status is
 * 0 for every outcome, because every outcome is an answer. 64 is a usage
 * error. Progress goes to stderr. Always exits by itself.
 *
 * `gh pr view` is GraphQL, and GraphQL has its own quota. On 2026-11-04 the
 * loops exhausted it while PR #697 sat green: every read failed, the wait gave
 * up as `unreadable`, and REST would have answered all along. So a read that
 * GraphQL refuses for its rate limit is made again over REST (the PR, its head's
 * check-runs and its legacy status contexts), and when that fails too the
 * outcome names when the GraphQL quota resets, so the next session knows the
 * PR was never judged rather than guessing at why.
 *
 * `--method` (default: RALPH_MERGE_METHOD) says what "in the queue" means, as
 * in `ci/merge-wait.ts`: Mergify's `queued` label when none is declared, GitHub's
 * `isInMergeQueue` for `github-queue` (one extra `gh api graphql` read per
 * poll), and never for `direct`, which has no queue.
 */
import { spawnSync } from "node:child_process";

import {
  DEFAULT_DEQUEUED_LABEL,
  DEFAULT_GRACE_POLLS,
  DEFAULT_QUEUED_LABEL,
  MAX_CONSECUTIVE_FAILURES,
  dequeuedDetail,
  inQueueArgs,
  isQueued,
  judge,
  methodFromEnv,
  parseInQueue,
  parseIsInMergeQueue,
  parseMethod,
  type Labels,
  type Progress,
} from "./merge-wait";
import { projectRoot } from "../loop/paths";
import { MERGE_METHODS, parseProjectConfig, readProjectConfigAt, type MergeMethod } from "../loop/project-config";
import { describeCancelled, type CancelProbe, type CancelledBuild } from "./ci-cancelled";
import { describeQueue, type QueueProbe, type QueueReport } from "./ci-queue";

export type Mode = "ci" | "merge";
export type Outcome =
  | "green"
  | "red"
  | "cancelled"
  | "no-checks"
  | "head-mismatch"
  | "merged"
  | "dequeued"
  | "closed"
  | "timeout"
  | "queued"
  | "conflicting"
  | "missing-check"
  | "unreadable";

export type CheckState = "pass" | "fail" | "pending" | "skip";

export interface Check {
  name: string;
  state: CheckState;
  url: string | null;
}

export interface PrSnapshot {
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedAt: string | null;
  labels: string[];
  head: string;
  checks: Check[];
  /** GitHub's `isInMergeQueue`, read for `github-queue` only; when set it, not the label, decides "queued". */
  inQueue?: boolean;
  /**
   * Why the queue flag could not be read on an open PR in the merge wait.
   * Set, the poll says nothing about the queue: it is neither judged nor
   * counted, and the wait goes on to its deadline.
   */
  queueUnread?: string;
  /** GitHub's `mergeStateStatus` (DIRTY, CLEAN, BLOCKED, UNKNOWN, …), null when unread. */
  mergeStateStatus?: string | null;
  /** GitHub's `mergeable` (MERGEABLE, CONFLICTING, UNKNOWN), null when unread. */
  mergeable?: string | null;
  /**
   * Set when the read holds only the first page of the head's checks (the
   * REST fallback, past 100 check runs or statuses). A check absent from it
   * may still have reported, so a partial read never judges `missing-check`.
   */
  partial?: boolean;
}

export interface WaitResult {
  outcome: Outcome;
  mode: Mode;
  pr: string;
  head: string | null;
  polls: number;
  elapsedSeconds: number;
  /** The checks the verdict was judged on, required ones only when configured. */
  checks: Check[];
  detail: string;
  /** When GitHub's GraphQL quota resets, if an exhausted quota is why the PR went unreadable. */
  resetAt?: string;
  /** On `queued`: the build waiting for an agent, and the builds ahead of it. */
  queue?: QueueReport;
}

export const DEFAULT_CI_TIMEOUT_SECONDS = 1500;
export const DEFAULT_QUEUE_TIMEOUT_SECONDS = 3600;
export const DEFAULT_INTERVAL_SECONDS = 60;
/** Five minutes at the default interval: long past the seconds CI takes to register its checks. */
export const DEFAULT_MISSING_POLLS = 5;

const FAILED_CONCLUSIONS = new Set([
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** One `statusCheckRollup` entry: a CheckRun or a legacy StatusContext. */
export function parseCheck(raw: unknown): Check | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Record<string, unknown>;
  if (entry.__typename === "StatusContext" || ("context" in entry && !("name" in entry))) {
    const name = text(entry.context);
    if (name === null) return null;
    const state = text(entry.state);
    return {
      name,
      state: state === "SUCCESS" ? "pass" : state === "FAILURE" || state === "ERROR" ? "fail" : "pending",
      url: text(entry.targetUrl),
    };
  }
  const name = text(entry.name);
  if (name === null) return null;
  const url = text(entry.detailsUrl);
  if (entry.status !== "COMPLETED") return { name, state: "pending", url };
  const conclusion = text(entry.conclusion);
  if (conclusion === "SUCCESS") return { name, state: "pass", url };
  if (conclusion === "NEUTRAL" || conclusion === "SKIPPED") return { name, state: "skip", url };
  if (conclusion !== null && FAILED_CONCLUSIONS.has(conclusion)) return { name, state: "fail", url };
  return { name, state: "pending", url };
}

/** Label names, or null when one is not a `{ name }` — GraphQL and REST spell labels alike. */
function labelNames(labels: readonly unknown[]): string[] | null {
  const names: string[] = [];
  for (const label of labels) {
    const name = typeof label === "object" && label !== null ? (label as Record<string, unknown>).name : null;
    if (typeof name !== "string") return null;
    names.push(name);
  }
  return names;
}

/** A GraphQL enum value as read, or null for anything that is not a string. */
const enumValue = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** `gh pr view --json state,mergedAt,labels,headRefOid,statusCheckRollup,mergeable,mergeStateStatus`, or null. */
export function parseSnapshot(raw: string): PrSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const { state, mergedAt, labels, headRefOid, statusCheckRollup, mergeable, mergeStateStatus } = parsed as Record<
    string,
    unknown
  >;
  if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED") return null;
  if (!Array.isArray(labels)) return null;
  const names = labelNames(labels);
  if (names === null) return null;
  const checks: Check[] = [];
  for (const entry of Array.isArray(statusCheckRollup) ? statusCheckRollup : []) {
    const check = parseCheck(entry);
    if (check !== null) checks.push(check);
  }
  return {
    state,
    mergedAt: text(mergedAt),
    labels: names,
    head: text(headRefOid) ?? "",
    checks,
    // Absent stays absent: a read that did not ask for them says nothing about a conflict.
    ...(mergeable !== undefined ? { mergeable: enumValue(mergeable) } : {}),
    ...(mergeStateStatus !== undefined ? { mergeStateStatus: enumValue(mergeStateStatus) } : {}),
  };
}

/**
 * Whether GitHub reads the PR as conflicting with its base. UNKNOWN is never a
 * conflict: GitHub computes mergeability lazily, and a fresh push reads UNKNOWN
 * for a while.
 */
export function isConflicting(snapshot: Pick<PrSnapshot, "mergeStateStatus" | "mergeable">): boolean {
  return snapshot.mergeStateStatus === "DIRTY" || snapshot.mergeable === "CONFLICTING";
}

/**
 * The required checks absent from the head once CI has run without them, or
 * null when that does not hold. Absent means no check of that name at all — a
 * pending one is CI at work. "Run without them" means some check reported and
 * every reported check has settled: a CI that is still working may create a
 * required check late (a job that `needs:` another, a step a pipeline upload
 * adds), and calling that stale would send a session to rewrite a correct
 * list. A check that never settles (a merge queue's own) leaves it null, and
 * the wait runs to its deadline as before. A required check that did report
 * counts as one that ran, so one stale name beside a valid one is caught.
 */
export function absentRequired(checks: readonly Check[], required: readonly string[]): string[] | null {
  if (required.length === 0 || checks.length === 0) return null;
  if (checks.some((check) => check.state === "pending")) return null;
  const names = new Set(checks.map((check) => check.name));
  const absent = required.filter((name) => !names.has(name));
  return absent.length > 0 ? absent : null;
}

/**
 * The checks a CI verdict is judged on. A required check that has not reported
 * yet is pending, not absent: CI registers its checks some seconds after the
 * push, and "not there" must not read as "nothing to wait for".
 */
export function relevantChecks(checks: readonly Check[], required: readonly string[]): Check[] {
  if (required.length === 0) return [...checks];
  return required.map(
    (name) => checks.find((check) => check.name === name) ?? { name, state: "pending" as const, url: null },
  );
}

export type CiVerdict = "green" | "red" | "no-checks" | "wait";

/** What one read of the head commit's checks means. Pure; the test table is the contract. */
export function judgeCi(checks: readonly Check[], polls: number, gracePolls: number): CiVerdict {
  if (checks.length === 0) return polls >= gracePolls ? "no-checks" : "wait";
  if (checks.some((check) => check.state === "pending")) return "wait";
  return checks.some((check) => check.state === "fail") ? "red" : "green";
}

export interface Options {
  pr: string;
  mode: Mode;
  repo: string | null;
  head: string | null;
  required: string[];
  ciTimeoutSeconds: number;
  queueTimeoutSeconds: number;
  intervalSeconds: number;
  gracePolls: number;
  /** CI polls a required check may stay absent while others report; DEFAULT_MISSING_POLLS when absent. */
  missingPolls?: number;
  labels: Labels;
  /** How the PR merges; absent is Mergify, the behaviour from before `mergeMethod`. */
  method?: MergeMethod;
  /** End a CI wait `green` when the queue took the green PR by itself, instead of waiting for its merge. */
  handsOff?: boolean;
  /** Whether `--required` named the list; an explicit list is never replaced by the base's. */
  requiredGiven?: boolean;
}

/**
 * Whether the waiting loop hands a queued PR over rather than waiting for its
 * merge (`mergeHandoff`, `claims/merge-handoff.ts`). Only a coder does; a max of
 * 0 hands over nothing new.
 */
export const handsOffFromEnv = (env: Record<string, string | undefined> = process.env): boolean =>
  (env.RALPH_LOOP_ROLE ?? "coder") === "coder" && Number(env.RALPH_MERGE_HANDOFF_MAX || 0) > 0;

const USAGE =
  "usage: pr-wait.ts <pr> [--mode ci|merge] [--head sha] [--repo owner/name] [--required name]... " +
  "[--ci-timeout s] [--queue-timeout s] [--interval s] [--grace polls] [--missing-polls polls] [--method mergify|github-queue|direct]";

const requiredFromEnv = (env: NodeJS.ProcessEnv): string[] =>
  (env.RALPH_REQUIRED_CHECKS ?? "")
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);

const sameNames = (a: readonly string[], b: readonly string[]): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((name) => right.has(name));
};

/**
 * The required checks committed in `.ralph/config.json` at
 * `origin/<RALPH_BASE_BRANCH>`, read now rather than at loop startup: the list
 * the supervisor exported when it started goes stale the moment the base
 * changes `requiredChecks`, and a wait on a renamed check runs to its deadline
 * (#372). With no base branch, or a config that cannot be read or parsed, the
 * startup list stands, with one line saying why. Never throws.
 */
export function requiredFromBase(env: NodeJS.ProcessEnv, root: string): string[] {
  const fromEnv = requiredFromEnv(env);
  const base = env.RALPH_BASE_BRANCH?.trim();
  if (!base) return fromEnv;
  const ref = `origin/${base}`;
  let fromBase: string[];
  try {
    fromBase = parseProjectConfig(readProjectConfigAt(root, ref)).requiredChecks;
  } catch (error) {
    // One line: a strict-parse failure lists its problems on lines of their own.
    const message = (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ").trim();
    console.error(`pr-wait: cannot read requiredChecks at ${ref} (${message}); waiting on the loop's startup list`);
    return fromEnv;
  }
  if (!sameNames(fromBase, fromEnv)) {
    console.error(
      `pr-wait: requiredChecks at ${ref} is [${fromBase.join(", ")}]; ` +
        `the loop started with [${fromEnv.join(", ")}]; waiting on the base's list`,
    );
  }
  return fromBase;
}

/** The list a wait judges on: `--required` when given, else the base's. */
export function resolveRequired(options: Options, env: NodeJS.ProcessEnv, root: string): string[] {
  return options.requiredGiven ? options.required : requiredFromBase(env, root);
}

/** Parsed options, or the usage error as a string. */
export function parseArgs(argv: string[]): Options | string {
  const options: Options = {
    pr: "",
    mode: "ci",
    repo: process.env.RALPH_PROJECT_REPO?.trim() || null,
    head: null,
    required: [],
    ciTimeoutSeconds: DEFAULT_CI_TIMEOUT_SECONDS,
    queueTimeoutSeconds: DEFAULT_QUEUE_TIMEOUT_SECONDS,
    intervalSeconds: DEFAULT_INTERVAL_SECONDS,
    gracePolls: DEFAULT_GRACE_POLLS,
    labels: { queued: DEFAULT_QUEUED_LABEL, dequeued: DEFAULT_DEQUEUED_LABEL },
    method: methodFromEnv(),
    handsOff: handsOffFromEnv(),
  };
  let requiredGiven = false;
  const number = (flag: string, value: string | undefined): number | string => {
    const parsed = Number(value);
    if (value === undefined || value === "" || !Number.isFinite(parsed) || parsed < 0) {
      return `${flag} needs a non-negative number, got ${value === undefined ? "nothing" : JSON.stringify(value)}`;
    }
    return parsed;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    const take = (): string | undefined => {
      i += 1;
      return value;
    };
    switch (arg) {
      case "--mode":
        if (value !== "ci" && value !== "merge") return `--mode must be ci or merge, got ${JSON.stringify(value)}`;
        options.mode = value;
        take();
        break;
      case "--head":
        if (!value) return "--head needs a commit sha";
        options.head = take()!;
        break;
      case "--repo":
        if (!value) return "--repo needs owner/name";
        options.repo = take()!;
        break;
      case "--method": {
        const method = value === undefined || value.trim() === "" ? null : parseMethod(value);
        if (method === null) return `--method must be one of ${MERGE_METHODS.join(", ")}, got ${JSON.stringify(value)}`;
        options.method = method;
        take();
        break;
      }
      case "--required":
        if (!value) return "--required needs a check name";
        options.required.push(take()!);
        requiredGiven = true;
        break;
      case "--ci-timeout":
      case "--queue-timeout":
      case "--interval":
      case "--grace":
      case "--missing-polls": {
        const parsed = number(arg, value);
        if (typeof parsed === "string") return parsed;
        take();
        if (arg === "--ci-timeout") options.ciTimeoutSeconds = parsed;
        else if (arg === "--queue-timeout") options.queueTimeoutSeconds = parsed;
        else if (arg === "--interval") options.intervalSeconds = parsed;
        else if (arg === "--grace") options.gracePolls = parsed;
        else options.missingPolls = parsed;
        break;
      }
      default:
        if (arg.startsWith("-")) return `unknown flag ${arg}`;
        if (options.pr !== "") return `one pull request at a time, got ${options.pr} and ${arg}`;
        options.pr = arg;
    }
  }
  if (options.pr === "") return "which pull request? pass its number";
  if (requiredGiven) options.requiredGiven = true;
  else options.required = requiredFromEnv(process.env);
  return options;
}

/**
 * A read, and whether it went over REST. `resetAt` is when the GraphQL quota
 * resets, set only when that quota refused the read and REST failed as well.
 */
export type Read =
  | { ok: true; snapshot: PrSnapshot; via?: "rest" }
  | { ok: false; error: string; via?: "rest"; resetAt?: string };

export interface GhResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export type Gh = (args: string[]) => GhResult;

export const runGh: Gh = (args) => {
  const result = spawnSync("gh", args, { encoding: "utf8", timeout: 30_000 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
};

/** stdout of a successful gh call, or why it failed. */
const call = (gh: Gh, args: string[]): { ok: true; stdout: string } | { ok: false; error: string } => {
  const result = gh(args);
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || `gh exited ${result.status}`).trim() };
  }
  return { ok: true, stdout: result.stdout };
};

/** GraphQL's primary and secondary rate limits, as gh reports them. */
export const isRateLimited = (error: string): boolean => /rate limit|submitted too quickly/i.test(error);

const json = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const upper = (value: unknown): string | null => (typeof value === "string" ? value.toUpperCase() : null);

/**
 * The REST answers, as one snapshot, or null. REST spells statuses and
 * conclusions lowercase; they are uppercased into the GraphQL shape so
 * `parseCheck` stays the only rule table.
 */
export function parseRestSnapshot(pullRaw: string, runsRaw: string, statusRaw: string): PrSnapshot | null {
  const pull = json(pullRaw);
  const runs = json(runsRaw);
  const status = json(statusRaw);
  if (pull === null || runs === null || status === null) return null;
  const head = (pull.head as Record<string, unknown> | null | undefined)?.sha;
  if (typeof head !== "string" || head === "") return null;
  const mergedAt = text(pull.merged_at);
  const state = mergedAt !== null ? "MERGED" : pull.state === "closed" ? "CLOSED" : pull.state === "open" ? "OPEN" : null;
  if (state === null || !Array.isArray(pull.labels)) return null;
  const names = labelNames(pull.labels);
  if (names === null) return null;
  if (!Array.isArray(runs.check_runs) || !Array.isArray(status.statuses)) return null;
  const checks: Check[] = [];
  for (const raw of runs.check_runs) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const check = parseCheck({
      __typename: "CheckRun",
      name: entry.name,
      status: upper(entry.status),
      conclusion: upper(entry.conclusion),
      detailsUrl: entry.details_url,
    });
    if (check !== null) checks.push(check);
  }
  for (const raw of status.statuses) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const check = parseCheck({
      __typename: "StatusContext",
      context: entry.context,
      state: upper(entry.state),
      targetUrl: entry.target_url,
    });
    if (check !== null) checks.push(check);
  }
  // One page holds 100 check runs and 100 statuses; `total_count` says how
  // many there are. A truncated page is kept for green/red, but cannot prove
  // a required check absent.
  const runsTotal = typeof runs.total_count === "number" ? runs.total_count : 0;
  const statusTotal = typeof status.total_count === "number" ? status.total_count : 0;
  const partial = runsTotal > runs.check_runs.length || statusTotal > status.statuses.length;
  // REST spells mergeable_state lowercase, and mergeable as a boolean: false
  // is a conflict, null is GitHub still computing it.
  const mergeStateStatus = upper(pull.mergeable_state);
  const mergeable =
    pull.mergeable === false ? "CONFLICTING" : pull.mergeable === true ? "MERGEABLE" : "UNKNOWN";
  return { state, mergedAt, labels: names, head, checks, mergeStateStatus, mergeable, ...(partial ? { partial } : {}) };
}

/** The same snapshot over REST, which has its own quota. */
export function readRestSnapshot(pr: string, repo: string | null, gh: Gh = runGh): Read {
  // gh api fills {owner}/{repo} from the checkout's remote, as `gh pr view` does without --repo.
  const base = `repos/${repo ?? "{owner}/{repo}"}`;
  const pull = call(gh, ["api", `${base}/pulls/${pr}`]);
  if (!pull.ok) return { ok: false, error: pull.error, via: "rest" };
  const sha = (json(pull.stdout)?.head as Record<string, unknown> | null | undefined)?.sha;
  if (typeof sha !== "string" || sha === "") {
    return { ok: false, error: `unparseable gh api output: ${pull.stdout.trim().slice(0, 200)}`, via: "rest" };
  }
  const runs = call(gh, ["api", `${base}/commits/${sha}/check-runs?per_page=100`]);
  if (!runs.ok) return { ok: false, error: runs.error, via: "rest" };
  const status = call(gh, ["api", `${base}/commits/${sha}/status`]);
  if (!status.ok) return { ok: false, error: status.error, via: "rest" };
  const snapshot = parseRestSnapshot(pull.stdout, runs.stdout, status.stdout);
  if (snapshot === null) return { ok: false, error: "unparseable gh api output for the PR's checks", via: "rest" };
  return { ok: true, snapshot, via: "rest" };
}

/** When the exhausted GraphQL quota resets, as ISO; `rate_limit` does not count against any quota. Null when unknown or not exhausted. */
export function graphqlResetAt(gh: Gh = runGh): string | null {
  const got = call(gh, ["api", "rate_limit"]);
  if (!got.ok) return null;
  const resources = json(got.stdout)?.resources as Record<string, unknown> | null | undefined;
  const graphql = resources?.graphql as Record<string, unknown> | null | undefined;
  // A secondary limit refuses reads with quota left, and lifts in about a
  // minute: naming the quota's hourly reset then would send the next session
  // to wait out a block that is already gone.
  if (graphql?.remaining !== 0) return null;
  const reset = graphql.reset;
  if (typeof reset !== "number" || !Number.isFinite(reset)) return null;
  const date = new Date(reset * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().replace(/\.000Z$/, "Z");
}

export function readSnapshot(
  pr: string,
  repo: string | null,
  gh: Gh = runGh,
  method: MergeMethod = "mergify",
  mode: Mode = "merge",
): Read {
  if (method !== "github-queue") return readPrSnapshot(pr, repo, gh);
  // The queue is read BEFORE the state, so the state is the later of the two
  // reads: a PR the queue merges between them reads MERGED, never "open and
  // out of the queue", which `judge` would call dequeued.
  const queue = call(gh, inQueueArgs(pr, repo));
  const got = readPrSnapshot(pr, repo, gh);
  if (!got.ok) return got;
  // A merged or closed PR is judged on its state; the queue read adds nothing.
  if (got.snapshot.state !== "OPEN") return got;
  // While CI runs only the queue itself counts: a pending auto-merge request
  // survives a push, so counting it would switch a CI wait to merge mode on
  // its very first read and leave the pushed commit's CI unjudged (#423).
  // The merge wait keeps counting it (see `parseInQueue`).
  const parse = mode === "ci" ? parseIsInMergeQueue : parseInQueue;
  const inQueue = queue.ok ? parse(queue.stdout) : null;
  if (inQueue !== null) return { ...got, snapshot: { ...got.snapshot, inQueue } };
  const error = queue.ok
    ? `unparseable gh api graphql output: ${queue.stdout.trim().slice(0, 200)}`
    : `merge queue read: ${queue.error}`;
  // While CI runs the queue flag only decides when to switch to the merge
  // wait, so an unread one is "not yet": the CI wait goes on over REST when
  // GraphQL is rate limited, as it does for every other method. It still
  // carries `queueUnread`, so the CI wait does not take the guess for a read
  // that showed the PR out of the queue (#423).
  if (mode === "ci") return { ...got, snapshot: { ...got.snapshot, inQueue: false, queueUnread: error } };
  // In the merge wait a guess could call a queued PR dequeued, so the poll
  // is left unjudged. Nor is it a failed read: the state was read, and a
  // GraphQL rate limit (the state then read over REST) would otherwise give
  // up on a queued PR after a few minutes instead of at the queue deadline.
  return { ...got, snapshot: { ...got.snapshot, queueUnread: error } };
}

function readPrSnapshot(pr: string, repo: string | null, gh: Gh): Read {
  const args = ["pr", "view", pr, "--json", "state,mergedAt,labels,headRefOid,statusCheckRollup,mergeable,mergeStateStatus"];
  if (repo !== null) args.push("--repo", repo);
  const got = call(gh, args);
  if (!got.ok) {
    if (!isRateLimited(got.error)) return got;
    const rest = readRestSnapshot(pr, repo, gh);
    if (rest.ok) return rest;
    const resetAt = graphqlResetAt(gh);
    return resetAt === null ? rest : { ...rest, resetAt };
  }
  const snapshot = parseSnapshot(got.stdout);
  if (snapshot === null) return { ok: false, error: `unparseable gh output: ${got.stdout.trim().slice(0, 200)}` };
  return { ok: true, snapshot };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A probe that never answers: the wait's outcomes as they were before `queued`. */
const noProbe: QueueProbe = async () => null;

/** Likewise: a red check stays red. */
const noCancelProbe: CancelProbe = async () => null;

/** The cancelled build behind each red check, or null when any of them may be a real failure. */
async function onlyCancelled(failed: readonly Check[], probe: CancelProbe): Promise<Map<string, CancelledBuild> | null> {
  const builds = new Map<string, CancelledBuild>();
  for (const check of failed) {
    const build = await probe(check).catch(() => null);
    if (build === null) return null;
    builds.set(check.name, build);
  }
  return builds;
}

export async function wait(
  options: Options,
  read: typeof readSnapshot = readSnapshot,
  probe: QueueProbe = noProbe,
  cancelProbe: CancelProbe = noCancelProbe,
): Promise<WaitResult> {
  const method: MergeMethod = options.method ?? "mergify";
  const started = Date.now();
  let mode: Mode = options.mode;
  let deadline = started + (mode === "ci" ? options.ciTimeoutSeconds : options.queueTimeoutSeconds) * 1000;
  const queue: Progress = { polls: 0, sawQueued: false };
  let ciPolls = 0;
  let mismatchPolls = 0;
  let sawOwnHead = false;
  let sawOwnUnqueued = false;
  let queuedPolls = 0;
  let conflictPolls = 0;
  let missingPolls = 0;
  const missingLimit = options.missingPolls ?? DEFAULT_MISSING_POLLS;
  let failures = 0;
  let last: PrSnapshot | null = null;
  const elapsed = (): number => Math.round((Date.now() - started) / 1000);
  const result = (outcome: Outcome, detail: string): WaitResult => ({
    outcome,
    mode,
    pr: options.pr,
    head: last?.head || null,
    polls: queue.polls + ciPolls,
    elapsedSeconds: elapsed(),
    checks: last === null ? [] : relevantChecks(last.checks, options.required),
    detail,
  });

  for (;;) {
    const got = read(options.pr, options.repo, undefined, method, mode);
    if (got.via === "rest") {
      console.error(`pr-wait: #${options.pr} GraphQL is rate limited — ${got.ok ? "read over REST" : "REST failed too"}`);
    }
    if (!got.ok) {
      failures += 1;
      console.error(`pr-wait: #${options.pr} unreadable (${failures}/${MAX_CONSECUTIVE_FAILURES}): ${got.error}`);
      if (failures >= MAX_CONSECUTIVE_FAILURES) {
        if (got.resetAt !== undefined) {
          return {
            ...result(
              "unreadable",
              `GitHub's GraphQL quota is exhausted until ${got.resetAt} and the REST read failed too: ${got.error}`,
            ),
            resetAt: got.resetAt,
          };
        }
        return result("unreadable", `gh failed ${failures} times in a row: ${got.error}`);
      }
    } else {
      failures = 0;
      // `direct` has no queue, so nothing on the PR can mean it is in one.
      let snapshot = method === "direct" ? { ...got.snapshot, inQueue: false } : got.snapshot;
      last = snapshot;
      if (snapshot.state === "MERGED") return result("merged", `merged ${snapshot.mergedAt ?? ""}`.trim());
      if (snapshot.state === "CLOSED") return result("closed", `#${options.pr} was closed without merging`);

      // Only the pushed commit's place in the queue counts: a stale read of the
      // previous, queued head would skip judging the new commit's CI (#291).
      // A stale read can only come before the pushed head was first seen; a
      // queued head that differs after that is the queue's own update of the
      // branch, which still means the PR is in the queue.
      const ownHead = options.head === null || snapshot.head === options.head;
      if (ownHead) sawOwnHead = true;
      // Nor does a queued read of the pushed head switch by itself while it
      // may be left over from the previous head (#423). Under github-queue the
      // queue is read before the PR, so a push between the two reads pairs
      // the pushed head with the old head's place in the queue; under Mergify
      // `headRefOid` moves on the push but the `queued` label goes seconds
      // later. Either clears within a poll or two. So the signal counts once
      // a read since the pushed head was seen showed the PR out of the queue
      // (the push took it out; queued again is a real re-queue, or the
      // queue's own update of the branch), or once it has held `gracePolls`
      // reads. Until then the poll is judged as CI of the pushed head.
      // An unread queue (guessed "not queued" so CI goes on) proves nothing
      // either way: it neither confirms nor resets the count.
      const queueRead = snapshot.queueUnread === undefined;
      const queuedNow = (ownHead || sawOwnHead) && isQueued(snapshot, options.labels);
      if (mode === "ci" && sawOwnHead && !queuedNow && queueRead) sawOwnUnqueued = true;
      if (queueRead) queuedPolls = queuedNow ? queuedPolls + 1 : 0;
      const confirmed = options.head === null || sawOwnUnqueued || queuedPolls >= options.gracePolls;
      // A queued read not yet confirmed is judged as CI, but its green is
      // held: a really queued PR has green checks, and ending the CI wait
      // there would hand a fresh session a PR that is already in the queue.
      // A stale signal clears, or a real one confirms, within `gracePolls`.
      const holdGreen = mode === "ci" && queuedNow && !confirmed;
      if (mode === "ci" && queuedNow && confirmed) {
        // Judged on the pushed commit only: the queue's own update of the
        // branch is not what the session would hand over.
        if (options.handsOff === true && ownHead && judgeCi(relevantChecks(snapshot.checks, options.required), 0, 1) === "green") {
          ciPolls += 1;
          return result("green", "every judged check passed, and the PR is already in the merge queue");
        }
        mode = "merge";
        conflictPolls = 0;
        missingPolls = 0;
        deadline = Date.now() + options.queueTimeoutSeconds * 1000;
        console.error(`pr-wait: #${options.pr} entered the queue — waiting for the merge instead`);
      }

      if (mode === "merge" && snapshot.queueUnread !== undefined) {
        console.error(`pr-wait: #${options.pr} queue unread, ${elapsed()}s → wait (${snapshot.queueUnread})`);
      } else if (mode === "merge") {
        queue.polls += 1;
        if (isQueued(snapshot, options.labels)) queue.sawQueued = true;
        const verdict = judge(snapshot, queue, options.labels, options.gracePolls);
        console.error(`pr-wait: #${options.pr} merge poll ${queue.polls}, ${elapsed()}s → ${verdict}`);
        if (verdict === "dequeued") {
          return result(
            "dequeued",
            dequeuedDetail(method, queue.sawQueued, queue.polls, {
              left: "left the queue: its build failed or it was removed; read the queue's comment on the PR",
              never: `never entered the queue within ${queue.polls} polls; its queue conditions did not hold`,
            }),
          );
        }
      } else if (options.head !== null && snapshot.head !== options.head) {
        mismatchPolls += 1;
        conflictPolls = 0;
        missingPolls = 0;
        console.error(`pr-wait: #${options.pr} head is ${snapshot.head.slice(0, 12)}, expected ${options.head.slice(0, 12)}`);
        if (mismatchPolls >= options.gracePolls) {
          return result(
            "head-mismatch",
            `the PR head is ${snapshot.head} but the pushed commit was ${options.head}; was the push made?`,
          );
        }
      } else {
        ciPolls += 1;
        let checks = relevantChecks(snapshot.checks, options.required);
        const verdict = judgeCi(checks, ciPolls, options.gracePolls);
        const pending = checks.filter((check) => check.state === "pending").map((check) => check.name);
        console.error(
          `pr-wait: #${options.pr} ci poll ${ciPolls}, ${elapsed()}s → ${verdict}${pending.length ? ` (pending: ${pending.join(", ")})` : ""}`,
        );
        if (verdict === "green" && !holdGreen) return result("green", "every judged check passed");
        if (verdict === "red") {
          const failed = checks.filter((check) => check.state === "fail");
          const cancelled = await onlyCancelled(failed, cancelProbe);
          if (cancelled === null) return result("red", `failed: ${failed.map((check) => check.name).join(", ")}`);
          const builds = [...cancelled.values()];
          if (builds.every((build) => build.replacement === null)) return result("cancelled", describeCancelled(builds));
          // GitHub still shows the cancelled build's status while its
          // replacement runs, so the check is pending on the replacement: the
          // deadline then reports a timeout, or a queue behind that build.
          const replaced = (check: Check): Check => {
            const next = cancelled.get(check.name)?.replacement;
            return check.state === "fail" && next ? { ...check, state: "pending", url: next.url } : check;
          };
          snapshot = { ...snapshot, checks: snapshot.checks.map(replaced) };
          last = snapshot;
          checks = relevantChecks(snapshot.checks, options.required);
          console.error(
            `pr-wait: #${options.pr} build ${builds.map(({ build }) => build).join(", ")} was cancelled and another build of the commit is running → wait`,
          );
        }
        // Still waiting: end early when nothing will change before the deadline.
        // A conflict is judged before `no-checks`: with no required list, a
        // conflicting PR that runs no workflow has no checks at all, and its
        // answer is a rebase, not a pipeline to diagnose. Only while no judged
        // check is really running: a CI that builds the branch whatever its
        // merge state (Buildkite) gets to finish rather than be thrown away.
        const running = checks.some(
          (check) => check.state === "pending" && snapshot.checks.some((reported) => reported.name === check.name),
        );
        conflictPolls = isConflicting(snapshot) && !running ? conflictPolls + 1 : 0;
        if (conflictPolls > 0 && conflictPolls >= options.gracePolls) {
          return result(
            "conflicting",
            `the PR conflicts with its base (mergeStateStatus ${snapshot.mergeStateStatus ?? "unread"}, ` +
              `mergeable ${snapshot.mergeable ?? "unread"}) and no required check is running: ` +
              "rebase it onto the base",
          );
        }
        if (verdict === "no-checks") return result("no-checks", `no checks reported on the head after ${ciPolls} polls`);
        // A partial read cannot prove a check absent; it neither judges nor counts.
        const absent = snapshot.partial === true ? null : absentRequired(snapshot.checks, options.required);
        missingPolls = absent === null ? 0 : missingPolls + 1;
        if (absent !== null && missingPolls >= missingLimit) {
          const reported = snapshot.checks.map((check) => check.name);
          return result(
            "missing-check",
            `required check(s) ${absent.join(", ")} never reported on the head after ${missingPolls} polls, ` +
              `while ${reported.join(", ")} did; a head behind the base's requiredChecks needs a rebase, ` +
              "and a `pr-wait:` line in the supervisor log says when the wait fell back to the startup list",
          );
        }
      }
    }

    if (Date.now() >= deadline) {
      // A CI deadline with checks still pending is either a slow build or one
      // no agent has started. The second is the host's queue, not this PR,
      // and saying so here spares the next session reading `docker logs` for
      // it. A probe that cannot tell answers null, and the outcome stays
      // `timeout` as before.
      if (mode === "ci" && last !== null) {
        const pending = relevantChecks(last.checks, options.required).filter((check) => check.state === "pending");
        const report = pending.length > 0 ? await probe(pending).catch(() => null) : null;
        if (report !== null) {
          console.error(`pr-wait: #${options.pr} build ${report.build} is queued behind ${report.ahead.length} build(s)`);
          return { ...result("queued", describeQueue(report, elapsed())), queue: report };
        }
      }
      return result(
        "timeout",
        mode === "ci"
          ? `checks still pending after ${options.ciTimeoutSeconds}s`
          : `still not merged after ${options.queueTimeoutSeconds}s in the queue`,
      );
    }
    await sleep(options.intervalSeconds * 1000);
  }
}

export async function main(argv: string[]): Promise<number> {
  const options = parseArgs(argv);
  if (typeof options === "string") {
    console.error(`pr-wait: ${options}\n${USAGE}`);
    return 64;
  }
  // The list exported at loop startup goes stale when the base changes
  // `requiredChecks` while the loop runs, so read the base's now (#372).
  options.required = resolveRequired(options, process.env, projectRoot());
  // Loaded here, not at the top: the probe reads Buildkite through `ci/bk-log.ts`,
  // which imports this file, and every other importer of this file (the
  // supervisor's helpers among them) should not load the Buildkite client.
  const { buildkiteCancelProbe, buildkiteQueueProbe } = await import("./ci-queue-probe");
  console.log(JSON.stringify(await wait(options, readSnapshot, buildkiteQueueProbe(), buildkiteCancelProbe())));
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`pr-wait: ${message}`);
      console.log(JSON.stringify({ outcome: "unreadable", detail: message }));
      process.exitCode = 0;
    },
  );
}
