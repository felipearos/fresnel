/**
 * What do the checks of a pull request, or of a commit, say? One module
 * answers, so a rule about checks is written once (#603).
 *
 * Ask in two steps: `readPullRequest` reads the pull request and its head's
 * checks, `readCommitChecks` the checks of a commit or branch no pull request
 * is asked about (#607), and `judgeChecks` says what they mean. They are apart
 * because the CI wait looks at the head it was handed before it judges anything
 * on it.
 *
 * Everything needed for a right answer is here: `gh pr view`, the REST
 * fallback for when GraphQL refuses it for its rate limit, the required list
 * from the base branch, repeated names, incomplete pages and cancelled builds.
 * How long to wait, whom to page and what to do about a verdict stay with the
 * caller. No function here throws: a read that fails answers `ok: false`, and
 * a probe that fails leaves a red check red.
 */
import { spawnSync } from "node:child_process";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { loadProjectConfig, parseProjectConfig, readProjectConfigAt } from "../loop/project-config";
import type { CancelProbe, CancelledBuild } from "./ci-cancelled";

export type CheckState = "pass" | "fail" | "pending" | "skip";

export interface Check {
  name: string;
  state: CheckState;
  url: string | null;
}

/** A pull request and the checks reported on its head, as one read of GitHub shows them. */
export interface PullRequestRead {
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedAt: string | null;
  labels: string[];
  head: string;
  checks: Check[];
  /** GitHub's `mergeStateStatus` (DIRTY, CLEAN, BLOCKED, UNKNOWN, …), null when unread. */
  mergeStateStatus?: string | null;
  /** GitHub's `mergeable` (MERGEABLE, CONFLICTING, UNKNOWN), null when unread. */
  mergeable?: string | null;
  /**
   * Set when the read holds only the first page of the head's checks (the
   * REST fallback, past 100 check runs or statuses; `gh pr view` reads every
   * page). A check absent from it may still have reported.
   */
  partial?: boolean;
}

/**
 * A read, and whether it went over REST. `resetAt` is when the GraphQL quota
 * resets, set only when that quota refused the read and REST failed as well.
 */
export type ReadResult =
  | { ok: true; snapshot: PullRequestRead; via?: "rest" }
  | { ok: false; error: string; via?: "rest"; resetAt?: string };

/** The checks reported on one commit. */
export interface CommitChecks {
  checks: Check[];
  /** As on `PullRequestRead`: only the first page was read, so an absent check may still have reported. */
  partial?: boolean;
}

export type CommitReadResult = { ok: true; read: CommitChecks } | { ok: false; error: string };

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
export function parseSnapshot(raw: string): PullRequestRead | null {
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

/** Worst first: the state a name takes when it is reported more than once. */
const WORST_FIRST: readonly CheckState[] = ["fail", "pending", "pass", "skip"];

/** One check per name, in the order first seen, each in its worst reported state. */
function worstByName(checks: readonly Check[]): Map<string, Check> {
  const byName = new Map<string, Check>();
  for (const check of checks) {
    const seen = byName.get(check.name);
    if (seen === undefined || WORST_FIRST.indexOf(check.state) < WORST_FIRST.indexOf(seen.state)) {
      byName.set(check.name, check);
    }
  }
  return byName;
}

/**
 * The checks a verdict is judged on. A required check that has not reported
 * yet is pending, not absent: CI registers its checks some seconds after the
 * push, and "not there" must not read as "nothing to wait for". With no
 * required list, every check counts.
 */
export function relevantChecks(checks: readonly Check[], required: readonly string[]): Check[] {
  const byName = worstByName(checks);
  if (required.length === 0) return [...byName.values()];
  return required.map((name) => byName.get(name) ?? { name, state: "pending" as const, url: null });
}

/** `none`: no check has reported and none is required. */
export type Verdict = "green" | "red" | "running" | "none";

/** What a list of judged checks says. Pure: it knows neither cancelled builds nor incomplete pages. */
export function verdictOf(checks: readonly Check[]): Verdict {
  if (checks.length === 0) return "none";
  if (checks.some((check) => check.state === "pending")) return "running";
  return checks.some((check) => check.state === "fail") ? "red" : "green";
}

export interface ChecksReading {
  verdict: Verdict;
  /** The checks the verdict was judged on: the required ones when a list is given. */
  checks: Check[];
  /**
   * Every check on the head. One whose cancelled build is being replaced is
   * shown as pending on the replacement, or left out once the replacement
   * reports a check of that name itself.
   */
  reported: Check[];
  /** GitHub showed only part of the head's checks, so nothing is proven passed or absent. */
  incomplete: boolean;
  /**
   * The builds behind the failed checks, when every one of them was only
   * cancelled. Null for a real failure, for a probe that could not tell, for a
   * replacement that ended without the check, and once the replacements'
   * own checks make the verdict green.
   * With `running`, another build replaces at least one of them; with `red`, none does.
   */
  cancelled: CancelledBuild[] | null;
}

/** The cancelled build behind each failed check, or null when any of them may be a real failure. */
async function onlyCancelled(failed: readonly Check[], probe: CancelProbe): Promise<Map<Check, CancelledBuild> | null> {
  const builds = new Map<Check, CancelledBuild>();
  for (const check of failed) {
    let build: CancelledBuild | null;
    try {
      build = await probe(check);
    } catch {
      return null;
    }
    if (build === null) return null;
    builds.set(check, build);
  }
  return builds;
}

/**
 * The verdict on one read. `probe` is asked only when the checks are red;
 * without one, a red check stays red.
 */
export async function judgeChecks(
  read: Pick<PullRequestRead, "checks" | "partial">,
  required: readonly string[],
  probe?: CancelProbe,
): Promise<ChecksReading> {
  const checks = relevantChecks(read.checks, required);
  const incomplete = read.partial === true;
  const seen = verdictOf(checks);
  const reading: ChecksReading = {
    // An incomplete page can prove a failure, never that everything passed or
    // that nothing reported: the checks it left out may say otherwise.
    verdict: incomplete && seen !== "red" ? "running" : seen,
    checks,
    reported: read.checks,
    incomplete,
    cancelled: null,
  };
  if (seen !== "red" || probe === undefined) return reading;
  // Every failed report of a judged name is asked about, not only the one that
  // stands for it in `checks`: a real failure may share its name with a cancelled build.
  const failed = read.checks.filter(
    (check) => check.state === "fail" && (required.length === 0 || required.includes(check.name)),
  );
  const builds = await onlyCancelled(failed, probe);
  if (builds === null) return reading;
  const cancelled = [...builds.values()];
  if (cancelled.every((build) => build.replacement === null)) return { ...reading, cancelled };
  const reported: Check[] = [];
  let waiting = false;
  for (const check of read.checks) {
    const next = builds.get(check)?.replacement ?? null;
    if (next === null) {
      reported.push(check);
    } else if (next.url !== null && read.checks.some((own) => own.name === check.name && own.url?.startsWith(`${next.url}/`))) {
      // GitHub Actions keeps the cancelled run's check beside the new run's of
      // the same name, for good. The new one is the answer: the old one would
      // outrank its pass (#985).
    } else if (next.finished && !incomplete) {
      // The new run ended without this check, so nothing will ever report it.
      // An incomplete page cannot say that: the check may be on the part left out.
      return reading;
    } else {
      // GitHub still shows the cancelled build's status while its replacement
      // runs, so the check is pending on the replacement, and links to it.
      waiting = true;
      reported.push({ ...check, state: "pending", url: next.url });
    }
  }
  const judged = relevantChecks(reported, required);
  const left = waiting ? "running" : verdictOf(judged);
  const settled = { ...reading, checks: judged, reported };
  // What is still red here is a cancelled build that nothing replaces.
  if (left === "red") return { ...settled, cancelled: cancelled.filter((build) => build.replacement === null) };
  if (left === "green") return { ...settled, verdict: incomplete ? "running" : "green" };
  return { ...settled, verdict: "running", cancelled };
}

export interface GhResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export type Gh = (args: string[]) => GhResult;

export const runGh = (args: string[], timeoutMs = 30_000): GhResult => {
  // SIGKILL: with the default SIGTERM, a gh that ignores it is waited for until
  // it ends by itself, and a gate's poll with it (#1250).
  const result = spawnSync("gh", args, { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
};

/** stdout of a successful gh call, or why it failed. */
export const callGh = (gh: Gh, args: string[]): { ok: true; stdout: string } | { ok: false; error: string } => {
  const result = gh(args);
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || `gh exited ${result.status}`).trim() };
  }
  return { ok: true, stdout: result.stdout };
};

/** Whether GitHub throttled the call, by the one rule every reader shares (#1251). */
export const isRateLimited = (error: string): boolean => classifyRateLimit(error) !== null;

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
 * The two REST answers about a commit's checks, or null. REST spells statuses
 * and conclusions lowercase; they are uppercased into the GraphQL shape so
 * `parseCheck` stays the only rule table.
 */
function parseCommitChecks(runsRaw: string, statusRaw: string): CommitChecks | null {
  const runs = json(runsRaw);
  const status = json(statusRaw);
  if (runs === null || status === null) return null;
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
  // many there are. A truncated page is kept because it can prove a failure;
  // it proves neither a pass nor a required check absent.
  const runsTotal = typeof runs.total_count === "number" ? runs.total_count : 0;
  const statusTotal = typeof status.total_count === "number" ? status.total_count : 0;
  const partial = runsTotal > runs.check_runs.length || statusTotal > status.statuses.length;
  return { checks, ...(partial ? { partial } : {}) };
}

/** The REST pull request without its checks, or null. */
function parseRestPull(pullRaw: string): Omit<PullRequestRead, "checks" | "partial"> | null {
  const pull = json(pullRaw);
  if (pull === null) return null;
  const head = (pull.head as Record<string, unknown> | null | undefined)?.sha;
  if (typeof head !== "string" || head === "") return null;
  const mergedAt = text(pull.merged_at);
  const state = mergedAt !== null ? "MERGED" : pull.state === "closed" ? "CLOSED" : pull.state === "open" ? "OPEN" : null;
  if (state === null || !Array.isArray(pull.labels)) return null;
  const names = labelNames(pull.labels);
  if (names === null) return null;
  // REST spells mergeable_state lowercase, and mergeable as a boolean: false
  // is a conflict, null is GitHub still computing it.
  const mergeStateStatus = upper(pull.mergeable_state);
  const mergeable =
    pull.mergeable === false ? "CONFLICTING" : pull.mergeable === true ? "MERGEABLE" : "UNKNOWN";
  return { state, mergedAt, labels: names, head, mergeStateStatus, mergeable };
}

/** The REST answers, as one snapshot, or null. */
export function parseRestSnapshot(pullRaw: string, runsRaw: string, statusRaw: string): PullRequestRead | null {
  const pull = parseRestPull(pullRaw);
  const read = parseCommitChecks(runsRaw, statusRaw);
  return pull === null || read === null ? null : { ...pull, ...read };
}

// gh api fills {owner}/{repo} from the checkout's remote, as `gh pr view` does without --repo.
const repoPath = (repo: string | null): string => `repos/${repo ?? "{owner}/{repo}"}`;

const UNPARSEABLE_COMMIT = "unparseable gh api output for the commit's checks";
const UNPARSEABLE_PR = "unparseable gh api output for the PR's checks";

/**
 * The checks on a commit, named by its sha or by a branch or tag, over REST:
 * `gh pr view` has no counterpart for a commit. Never throws.
 */
export function readCommitChecks(ref: string, repo: string | null, gh: Gh = runGh): CommitReadResult {
  let commit: string;
  try {
    // A branch name may hold a slash, which would otherwise split the path.
    commit = `${repoPath(repo)}/commits/${encodeURIComponent(ref)}`;
  } catch {
    // encodeURIComponent throws on a lone surrogate.
    return { ok: false, error: "the commit ref is not valid text" };
  }
  const runs = callGh(gh, ["api", `${commit}/check-runs?per_page=100`]);
  if (!runs.ok) return runs;
  const status = callGh(gh, ["api", `${commit}/status?per_page=100`]);
  if (!status.ok) return status;
  const read = parseCommitChecks(runs.stdout, status.stdout);
  return read === null ? { ok: false, error: UNPARSEABLE_COMMIT } : { ok: true, read };
}

/** The same snapshot over REST, which has its own quota. */
export function readRestSnapshot(pr: string, repo: string | null, gh: Gh = runGh): ReadResult {
  const got = callGh(gh, ["api", `${repoPath(repo)}/pulls/${pr}`]);
  if (!got.ok) return { ok: false, error: got.error, via: "rest" };
  const sha = (json(got.stdout)?.head as Record<string, unknown> | null | undefined)?.sha;
  if (typeof sha !== "string" || sha === "") {
    return { ok: false, error: `unparseable gh api output: ${got.stdout.trim().slice(0, 200)}`, via: "rest" };
  }
  const commit = readCommitChecks(sha, repo, gh);
  if (!commit.ok) {
    // Whoever asked about a pull request is told about the pull request.
    return { ok: false, error: commit.error === UNPARSEABLE_COMMIT ? UNPARSEABLE_PR : commit.error, via: "rest" };
  }
  const pull = parseRestPull(got.stdout);
  if (pull === null) return { ok: false, error: UNPARSEABLE_PR, via: "rest" };
  return { ok: true, snapshot: { ...pull, ...commit.read }, via: "rest" };
}

/** When the exhausted GraphQL quota resets, as ISO; `rate_limit` does not count against any quota. Null when unknown or not exhausted. */
export function graphqlResetAt(gh: Gh = runGh): string | null {
  const got = callGh(gh, ["api", "rate_limit"]);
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

/** The pull request through `gh pr view`, or over REST when GraphQL is rate limited. */
export function readPullRequest(pr: string, repo: string | null, gh: Gh = runGh): ReadResult {
  const args = ["pr", "view", pr, "--json", "state,mergedAt,labels,headRefOid,statusCheckRollup,mergeable,mergeStateStatus"];
  if (repo !== null) args.push("--repo", repo);
  const got = callGh(gh, args);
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

/** Check names as they are compared: trimmed, with blanks dropped. */
const checkNames = (names: readonly string[]): string[] => names.map((name) => name.trim()).filter(Boolean);

/**
 * The required checks the loop started with.
 *
 * Trimmed because every reader matches a check name exactly: an untrimmed name
 * matches no check, so nothing is ever pending on it and the host lease reads a
 * busy host as idle, the one answer that must never be wrong by accident.
 */
export const requiredFromEnv = (env: NodeJS.ProcessEnv): string[] => checkNames((env.RALPH_REQUIRED_CHECKS ?? "").split("\n"));

const sameNames = (a: readonly string[], b: readonly string[]): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((name) => right.has(name));
};

/** An error on one line: a strict-parse failure lists its problems on lines of their own. */
const oneLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s*\n\s*/g, " ").trim();

/**
 * What `requiredFromBase` last said per root and ref, without the reader's
 * prefix. A gate polls for days and one log read asks several times, so a line
 * is said when it changes, not on every read.
 */
const lastSaid = new Map<string, string>();

/** The list to use when the base's cannot be read, and what to call it. */
function requiredWithoutBase(env: NodeJS.ProcessEnv, root: string): { required: string[]; source: string } {
  const fromEnv = requiredFromEnv(env);
  if (fromEnv.length > 0) return { required: fromEnv, source: "using the loop's startup list" };
  try {
    return { required: checkNames(loadProjectConfig(root).requiredChecks), source: "using the project's own config" };
  } catch {
    return { required: [], source: "the loop has no startup list and the project's own config is unreadable, so using no list" };
  }
}

/**
 * The project's required checks, for every reader that needs them: the list
 * committed in `.ralph/config.json` at `origin/<RALPH_BASE_BRANCH>`, read now
 * rather than at loop startup. The list the supervisor exported when it started
 * goes stale the moment the base changes `requiredChecks`, and a wait on a
 * renamed check runs to its deadline (#372, #608). An empty list there is an
 * answer: the base requires nothing.
 *
 * When the base's config cannot be read or parsed, the startup list stands, and
 * with no startup list (a run by hand) the project's own config, with one line
 * saying why and which. With no base branch set the same order holds, silently.
 *
 * `reader` starts the line, so a log says who fell back; the ship prompt sends
 * a session to look for `pr-wait:`. Always stderr: several callers print JSON
 * on stdout. Never throws.
 */
export function requiredFromBase(env: NodeJS.ProcessEnv, root: string, reader: string): string[] {
  const base = env.RALPH_BASE_BRANCH?.trim();
  if (!base) return requiredWithoutBase(env, root).required;
  const ref = `origin/${base}`;
  const key = `${root}\0${ref}`;
  const say = (line: string): void => {
    if (lastSaid.get(key) === line) return;
    lastSaid.set(key, line);
    console.error(`${reader}: ${line}`);
  };
  let fromBase: string[];
  try {
    fromBase = checkNames(parseProjectConfig(readProjectConfigAt(root, ref)).requiredChecks);
  } catch (error) {
    const { required, source } = requiredWithoutBase(env, root);
    say(`cannot read requiredChecks at ${ref} (${oneLine(error)}); ${source}`);
    return required;
  }
  const fromEnv = requiredFromEnv(env);
  // A loop that started with no required checks has an empty list to differ
  // from; a run by hand has none, so nothing changed under it.
  if (env.RALPH_REQUIRED_CHECKS !== undefined && !sameNames(fromBase, fromEnv)) {
    say(
      `requiredChecks at ${ref} is [${fromBase.join(", ")}]; ` +
        `the loop started with [${fromEnv.join(", ")}]; using the base's list`,
    );
  } else {
    // Nothing to say: a failure that comes back after this is news again.
    lastSaid.delete(key);
  }
  return fromBase;
}
