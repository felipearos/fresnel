/**
 * The GitHub issues adapter: today's `gh` calls behind the `Tracker`
 * interface (felipearos/ralph#330).
 *
 * It must behave exactly as the direct calls it replaces, because every
 * existing project runs on it. The census is the one paginated GraphQL read
 * the frontier already made (`readOpenIssuesWithBlockers`, moved here from
 * `frontier/next-tasks.ts`, which re-exports it); the rest are the `gh issue`
 * commands the supervisor, the prompts and the controls run today, pinned to
 * the project's repo with `--repo` so the adapter answers the same from any
 * directory.
 */
import type { IssueComment } from "../claims/block-reason";
import {
  classifyRateLimit,
  parseIncluded,
  retryPolicy,
  withRateLimitRetry,
  type RateLimitSignal,
  type RetryBudget,
} from "../frontier/github-rate-limit";
import { syncClosedIssues, type ClosedCensusDeltaIssue, type ClosedCensusStore } from "./closed-census";
import { BACKLOG_READ_TIMEOUT_MS, CommandError, CommandStoppedError, ghFailure, ghText, type CommandLimits, type GhCall } from "./command";
import { inDoubt, landedComment, landedIssue, RECENT_ISSUES } from "./look-back";
import {
  TrackerIssueNotFoundError,
  wipLabelsOn,
  type Tracker,
  foreignRefKey,
  type ForeignBlocker,
  type ForeignIssueState,
  type ForeignRef,
  type TrackerBlocker,
  type TrackerClosedIssue,
  type TrackerCreatedIssue,
  type TrackerIssue,
  type TrackerOpenIssues,
  type TrackerIssueDetail,
  type TrackerIssueSummary,
  type TrackerLiveIssue,
  type TrackerSubIssue,
  type TrackerTransition,
} from "./types";

/** An open issue as the census query returns it, in the shape `frontier/next-tasks.ts` calls `RawIssue`. */
export interface GithubRawIssue {
  number: number;
  title: string;
  body: string;
  labels: { name: string }[];
  assignees?: { login: string }[];
  author?: { login: string } | null;
  comments?: IssueComment[];
}

export type GithubBlocker = TrackerBlocker;

/** Whether a failed `gh` read was GitHub throttling — see `github-rate-limit.ts`. */
export function classifyGhFailure(
  error: unknown,
  nowSeconds: number = Date.now() / 1000,
): RateLimitSignal | null {
  const message = error instanceof Error ? error.message : String(error);
  const stdout = error instanceof CommandError ? error.stdout : "";
  return classifyRateLimit(message, stdout === "" ? null : parseIncluded(stdout), nowSeconds);
}

/**
 * Native dependencies, INCLUDING closed ones — a closed blocker is what proves
 * a tree is already in progress, so filtering to open at the API would blind
 * the ordering rule.
 *
 * A 404/410 means this repo carries no dependency data, which is a legitimate
 * degradation to prose-only edges. Every other failure is re-thrown: silently
 * returning "no blockers" would promote a blocked ticket into READY NOW, and a
 * tool whose whole value is truthful readiness must not fail in that direction.
 */
export function classifyDependencyFailure(
  message: string,
): "no-dependency-data" | "fatal" {
  return message.includes("HTTP 404") || message.includes("HTTP 410")
    ? "no-dependency-data"
    : "fatal";
}

/** The open-issue census bound; also `gh issue list --limit` before it went to GraphQL. */
export const OPEN_ISSUE_CENSUS_LIMIT = 500;
const GRAPHQL_PAGE = 100;
/**
 * How much of each thread the census carries. The triager reads comments for
 * two things — its own marker, and whether anyone answered it since — and both
 * are at the END of the thread. It costs nothing extra in requests: it rides
 * the census query that was already being made, which is what keeps a triager's
 * poll as cheap as a coder's.
 *
 * A marker older than this tail reads as absent, and the issue comes back to
 * the intake bucket. That is the safe direction — re-triaging an issue costs a
 * marker, where missing one costs a ticket nobody ever looks at — but it does
 * mean an issue with twenty comments since its triage will be offered again.
 */
const COMMENT_TAIL = 20;

/**
 * The open issues and their native blockers in one paginated GraphQL read.
 *
 * It used to be `gh issue list` plus one REST `dependencies/blocked_by` call
 * per open issue: ~120 requests per frontier read against Loggd's backlog,
 * made by four loops and their gates every few minutes on one account. That
 * fan-out is what GitHub throttled on 2026-09-28. This is one request per 100
 * issues, and the blockers come from the same snapshot as the issues.
 *
 * Ordered newest first, like `gh issue list`. A ticket with more blockers than
 * one page carries is left out of `natives`, and `readGithubCensus` reads it
 * the old way rather than trusting a truncated list.
 *
 * `truncated` says the read stopped at `OPEN_ISSUE_CENSUS_LIMIT` with open
 * issues still unread. Newest first means those are the OLDEST, and an old
 * open blocker missing from the census would otherwise read as no blocker.
 */
export const OPEN_ISSUES_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    issues(states: OPEN, first: ${GRAPHQL_PAGE}, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body
        author { login }
        labels(first: 100) { nodes { name } }
        assignees(first: 100) { nodes { login } }
        comments(last: ${COMMENT_TAIL}) { nodes { body createdAt } }
        blockedBy(first: 100) { totalCount nodes { number state repository { nameWithOwner } } }
      }
    }
  }
}`;

interface GraphQlIssue {
  number: number;
  title: string;
  body: string;
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  assignees: { nodes: { login: string }[] };
  /** Optional because a census read from a stub or an older schema may omit it. */
  comments?: { nodes: { body: string; createdAt: string }[] };
  blockedBy: {
    totalCount: number;
    /** `repository` is optional because a stub or an older schema may omit it; absent reads as local. */
    nodes: { number: number; state: string; repository?: { nameWithOwner: string } | null }[];
  };
}

export async function readOpenIssuesWithBlockers(
  io: { gh(args: string[]): Promise<string> },
  repo?: string,
): Promise<{
  raw: GithubRawIssue[];
  natives: Map<number, GithubBlocker[]>;
  /**
   * Native blockers in another repository, by the issue they block (#577).
   * Kept out of `natives`, which every caller reads as local numbers: a
   * foreign #12 there would gate on (or count as progress from) our own #12.
   */
  foreignNatives: Map<number, ForeignBlocker[]>;
  truncated: boolean;
}> {
  const raw: GithubRawIssue[] = [];
  const natives = new Map<number, GithubBlocker[]>();
  const foreignNatives = new Map<number, ForeignBlocker[]>();
  let truncated = false;
  // Without a repo, gh fills the placeholders from the checkout it runs in.
  const [owner, name] = repo === undefined ? ["{owner}", "{repo}"] : repo.split("/");
  let after: string | null = null;
  while (raw.length < OPEN_ISSUE_CENSUS_LIMIT) {
    const args = ["api", "graphql", "--include", "-F", `owner=${owner}`, "-F", `name=${name}`];
    // One line: argv loggers (and people reading `ps`) see one call, not twelve.
    args.push("-f", `query=${OPEN_ISSUES_QUERY.replace(/\s+/g, " ")}`);
    if (after !== null) args.push("-f", `after=${after}`);
    const page = JSON.parse(parseIncluded(await io.gh(args)).body) as {
      data?: {
        repository?: {
          nameWithOwner?: string;
          issues?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GraphQlIssue[] };
        };
      };
    };
    const issues = page.data?.repository?.issues;
    if (issues === undefined) throw new Error("the open-issue census returned no issues connection");
    const own = page.data?.repository?.nameWithOwner?.toLowerCase() ?? null;
    // Without the queried repository's name nothing can be judged foreign,
    // which is how every blocker was read before (house rule 1).
    const isForeign = (repository: { nameWithOwner: string } | null | undefined): boolean =>
      own !== null && repository != null && repository.nameWithOwner.toLowerCase() !== own;
    for (const node of issues.nodes) {
      if (raw.length >= OPEN_ISSUE_CENSUS_LIMIT) {
        // Nodes left on this page: the bound cut the census.
        truncated = true;
        break;
      }
      raw.push({
        number: node.number,
        title: node.title,
        body: node.body,
        labels: node.labels.nodes,
        assignees: node.assignees.nodes,
        author: node.author,
        comments: node.comments?.nodes ?? [],
      });
      if (node.blockedBy.nodes.length >= node.blockedBy.totalCount) {
        const stateOf = (b: { state: string }): "open" | "closed" =>
          b.state.toLowerCase() === "closed" ? "closed" : "open";
        natives.set(
          node.number,
          node.blockedBy.nodes.filter((b) => !isForeign(b.repository)).map((b) => ({ number: b.number, state: stateOf(b) })),
        );
        const foreign = node.blockedBy.nodes
          .filter((b) => isForeign(b.repository))
          .map((b) => ({ repo: b.repository!.nameWithOwner, number: b.number, state: stateOf(b) }));
        if (foreign.length > 0) foreignNatives.set(node.number, foreign);
      }
    }
    // Exactly at the bound with another page waiting: cut, even though this
    // page fit. Exactly at the bound with nothing more is a whole census.
    if (raw.length >= OPEN_ISSUE_CENSUS_LIMIT && issues.pageInfo.hasNextPage) {
      truncated = true;
      break;
    }
    if (!issues.pageInfo.hasNextPage || issues.pageInfo.endCursor === null) break;
    after = issues.pageInfo.endCursor;
  }
  return { raw, natives, foreignNatives, truncated };
}

/**
 * GraphQL's `Int` is 32-bit: a larger number (a pasted id) fails validation of
 * the WHOLE query, and with it every other ref of the pass, so it is refused
 * up front as that ref's own `read failed`.
 */
const GRAPHQL_INT_MAX = 2147483647;

/** What a GitHub owner or repository name may be; anything else never reaches a query string. */
const GITHUB_NAME = /^[\w.-]+$/;

/**
 * The states of issues in other repositories (#577), in ONE aliased GraphQL
 * request however many refs there are: one call per foreign blocker is the
 * fan-out GitHub throttled on 2026-09-28.
 *
 * `gh api graphql` exits non-zero when the response carries `errors`, even
 * beside `data`, so a NOT_FOUND on one alias would otherwise sink every other
 * ref's answer. Such a failure still carries the body on stdout: it is read
 * from there, and only the aliases it names are unreadable. Any other failure
 * (a throttle, the transport, an unparsable body) throws.
 */
export async function readForeignIssueStates(
  read: (args: string[]) => Promise<string>,
  refs: readonly ForeignRef[],
): Promise<Map<string, ForeignIssueState>> {
  const states = new Map<string, ForeignIssueState>();
  const aliases: { alias: string; key: string }[] = [];
  const fields: string[] = [];
  for (const ref of refs) {
    const key = foreignRefKey(ref);
    if (states.has(key) || aliases.some((a) => a.key === key)) continue;
    const [owner, name, ...rest] = ref.repo.split("/");
    if (owner === undefined || name === undefined || rest.length > 0 || !GITHUB_NAME.test(owner) || !GITHUB_NAME.test(name) || !Number.isInteger(ref.number) || ref.number <= 0 || ref.number > GRAPHQL_INT_MAX) {
      states.set(key, { state: "unreadable", reason: "read failed" });
      continue;
    }
    const alias = `f${aliases.length}`;
    aliases.push({ alias, key });
    fields.push(`${alias}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { issueOrPullRequest(number: ${ref.number}) { ... on Issue { state } ... on PullRequest { state } } }`);
  }
  if (aliases.length === 0) return states;

  let stdout: string;
  try {
    stdout = await read(["api", "graphql", "--include", "-f", `query=query { ${fields.join(" ")} }`]);
  } catch (error) {
    if (!(error instanceof CommandError) || error.stdout === "") throw error;
    stdout = error.stdout;
  }
  const response = JSON.parse(parseIncluded(stdout).body) as {
    data?: Record<string, { issueOrPullRequest?: { state?: string } | null } | null> | null;
    errors?: { type?: string; path?: (string | number)[] }[];
  };
  if (response.data == null || typeof response.data !== "object") throw new Error("the foreign issue read returned no data");
  for (const { alias, key } of aliases) {
    const errors = (response.errors ?? []).filter((e) => e.path?.[0] === alias);
    // `issueOrPullRequest`: an upstream PR is a common blocker, and asked for
    // as an issue it reads NOT_FOUND, which would block its ticket forever. A
    // merged PR has cleared it, like a closed issue.
    const state = response.data[alias]?.issueOrPullRequest?.state?.toUpperCase();
    if (errors.length === 0 && (state === "CLOSED" || state === "MERGED")) states.set(key, { state: "closed" });
    else if (errors.length === 0 && state === "OPEN") states.set(key, { state: "open" });
    else if (errors.some((e) => e.type === "NOT_FOUND") || (errors.length === 0 && alias in response.data))
      // A null repository or issue with no error is GitHub hiding what this
      // token may not see, which is the same answer as NOT_FOUND.
      states.set(key, { state: "unreadable", reason: "not found or no access" });
    else states.set(key, { state: "unreadable", reason: "read failed" });
  }
  return states;
}

/**
 * In a project of several repositories on GitHub issues (#924): whose issues
 * the tickets are, and whose pull requests are being read. The two number apart.
 */
export interface IssueHome {
  issues: string;
  pulls: string;
}

/** An issue or a pull request GitHub links to another, as `gh --json` returns it. */
export interface LinkedNumber {
  number: number;
  /** Absent from a stub or an older gh. */
  repository?: { name: string; owner: { login: string } } | null;
}

/**
 * The linked ones that are `repo`'s own (#924). A link crosses repositories, and
 * a project of several numbers its issues and its pull requests in each. One
 * that names no repository is kept: a ticket held for nothing costs a wait.
 */
export const linkedIn = <T extends LinkedNumber>(links: readonly T[], repo: string): T[] =>
  links.filter(({ repository }) => repository == null || `${repository.owner.login}/${repository.name}`.toLowerCase() === repo.toLowerCase());

/** The closed-issue census bound: past it the oldest children fall out, and the frontier reports that. */
export const CLOSED_ISSUE_CENSUS_LIMIT = 1000;

/**
 * How many of a repository's labels one read asks for. `gh label list` sorts
 * oldest first, so a short page drops the newest labels, which are a loop's own.
 */
export const REPOSITORY_LABEL_LIMIT = 1000;

export interface GithubTrackerOptions {
  /** `owner/name`. */
  repo: string;
  /** The login `assign` uses when none is named: `gh` cannot resolve `@me` for assignment. */
  owner: string;
  /**
   * Whether every command names the repo with `--repo` (the default). The
   * frontier runs unpinned, from inside the project's checkout, so its argv
   * stays exactly what it was before the seam and gh resolves the repo from
   * the remote the way it always has.
   */
  pinned?: boolean;
  /**
   * The repository a pull request number is of, for a project of several
   * repositories (#924): the checkout's, which may not be the issues'. Then only
   * its pull requests are linked ones, since a number in another is another's.
   */
  pullsIn?: string;
  /** Writes. Never retried behind the caller's back. */
  gh?: GhCall;
  /** Reads. Defaults to `gh` with the frontier's rate-limit retry and budget. */
  read?: GhCall;
  /**
   * Where `closedIssues` keeps its last answer, so a read only asks for what
   * changed since (#115). Absent, every call is the full read, as before.
   */
  closedCensus?: ClosedCensusStore;
}

/** `gh` with the rate-limit retry every frontier read gets, sharing one budget per adapter. */
function retryingRead(gh: GhCall): GhCall {
  const budget: RetryBudget = { waitedSeconds: 0 };
  const deps = {
    sleep: (seconds: number): Promise<void> => new Promise((done) => setTimeout(done, seconds * 1000)),
    random: Math.random,
  };
  return (args, limits) => withRateLimitRetry(() => gh(args, limits), classifyGhFailure, deps, retryPolicy(), budget);
}

/**
 * The issue number in gh's "that issue does not exist" failure, or null for
 * any other failure. GitHub words it "issue" or "issue or pull request"
 * depending on the command. Only a line gh itself starts with the phrase
 * counts: a label-not-found error echoes the label's name, and a label named
 * after the phrase must not make an existing issue read as missing.
 */
export function missingIssueNumber(message: string): number | null {
  const found = /^(?:GraphQL: )?Could not resolve to an issue(?: or pull request)? with the number of ([0-9]+)/m.exec(message);
  return found === null ? null : Number(found[1]);
}

/**
 * `call` with gh's missing-issue failure raised as `TrackerIssueNotFoundError`.
 * It wraps the call from outside, after any rate-limit retry, so a throttle
 * still surfaces as itself; every other failure is rethrown unchanged.
 *
 * Only a call aimed at one issue (`issue <verb> <n>`) is translated, and only
 * when gh's own text starts with it and names that same number: a failure whose
 * text only quotes the phrase must not read as "no issue".
 */
function namingMissingIssues(
  call: GhCall,
  repo: string,
): GhCall {
  return async (args, limits) => {
    try {
      return await call(args, limits);
    } catch (error) {
      const target = args[0] === "issue" && /^[1-9][0-9]*$/.test(args[2] ?? "") ? Number(args[2]) : null;
      if (target === null) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const command = ghFailure(args, "");
      const said = message.startsWith(command) ? message.slice(command.length) : message;
      if (missingIssueNumber(said) !== target) throw error;
      throw new TrackerIssueNotFoundError(`#${target}`, repo, { cause: error });
    }
  };
}

/**
 * Sends one write, once. When this side ended it, `look` reads whether it
 * landed (null: not there). Not there or not readable rejects with the doubt,
 * still as a `CommandStoppedError`, so no caller takes it for a plain failure
 * and sends it again. Every other failure passes unread: gh answered.
 */
async function writeOnce<T>(write: () => Promise<T>, look: (since: number) => Promise<T | null>): Promise<T> {
  // Taken before the write, so whatever it made is never older than this.
  const since = Date.now();
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof CommandStoppedError)) throw error;
    let found: "missing" | "unread" = "missing";
    try {
      const landed = await look(since);
      if (landed !== null) return landed;
    } catch {
      found = "unread";
    }
    const doubt = new CommandStoppedError(inDoubt(error.message, found), "");
    doubt.cause = error;
    throw doubt;
  }
}

interface GhIssueView {
  number: number;
  title: string;
  body: string;
  state: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  author: { login: string } | null;
  url: string;
  /** Null, or an empty string on some gh versions, while the issue is open. */
  closedAt?: string | null;
  /** `COMPLETED`, `NOT_PLANNED` or `DUPLICATE` once closed; null or empty while open. */
  stateReason?: string | null;
  comments: (IssueComment & { author?: { login: string } | null })[];
}

/** Rows per page of the REST listing the closed census's delta reads; GitHub's maximum. */
const DELTA_PAGE_SIZE = 100;

/**
 * Issues of any state updated since `since`, from the REST listing, not
 * `--search`: search answers from an index that lags writes, so a child
 * closed seconds ago could be missing and its spec staffed in the gap. The
 * listing reads what the full read reads. It returns pull requests too,
 * which are dropped here.
 *
 * Paged by hand rather than with `--paginate`, which reads every page before
 * anyone can count them: once the listing reaches the census bound the delta
 * is no cheaper than the full read it falls back to, so it stops there and
 * throws, and the caller reads in full (#115).
 */
async function readClosedCensusDelta(
  read: (args: string[]) => Promise<string>,
  apiRepo: string,
  since: string,
  limit: number,
): Promise<ClosedCensusDeltaIssue[]> {
  const rows: ClosedCensusDeltaIssue[] = [];
  const pages = Math.ceil(limit / DELTA_PAGE_SIZE);
  for (let page = 1; page <= pages; page++) {
    const listing = JSON.parse(
      await read(["api", `repos/${apiRepo}/issues?state=all&since=${since}&per_page=${DELTA_PAGE_SIZE}&page=${page}`]),
    ) as unknown;
    if (!Array.isArray(listing)) throw new Error("closed-census: the issue listing is not a list");
    for (const row of listing as { number: number; title: string; body: string | null; state: string; pull_request?: unknown }[]) {
      if (row.pull_request != null) continue;
      rows.push({ number: row.number, title: row.title, body: row.body ?? "", state: row.state });
    }
    if (listing.length < DELTA_PAGE_SIZE) return rows;
  }
  throw new Error(`closed-census: ${limit} or more issues and pull requests changed since ${since}`);
}

/** Aliases per summary query, and per sub-issue list query (each list asks for a page of nodes). */
const SUB_ISSUE_SUMMARY_CHUNK = 100;
const SUB_ISSUE_LIST_CHUNK = 50;
const SUB_ISSUE_PAGE = 100;

// GitHub fails a whole aliased query for one bad alias (a deleted or
// transferred issue, a sub-issue the token cannot see), which would leave every
// issue in its chunk unknown on every pass. A failed chunk is halved until the
// bad alias stands alone; when both halves fail too, it is an outage, not one
// issue, and the rest of the chunk is left unknown rather than read one by one.

interface SubIssueNode {
  number: number;
  state: string;
  repository?: { nameWithOwner: string } | null;
}

/**
 * Native sub-issues for many issues, in two batched GraphQL steps (#575).
 *
 * The split-spec pass asks every 10 minutes, for each unfenced open spec and
 * every closed `spec-drained` one: up to a thousand issues. A node list per
 * issue would cost GraphQL points by the page asked, whether or not the issue
 * has sub-issues, so the first step reads only each issue's sub-issue count,
 * a hundred issues per query, and only the few with a count read their list.
 *
 * `sameRepo` is the repository a sub-issue's number belongs to, or null when
 * unpinned (gh resolves the repo itself and every sub-issue reads as ours).
 */
export async function readSubIssues(
  readJson: <T>(args: string[]) => Promise<T>,
  owner: string,
  name: string,
  sameRepo: string | null,
  numbers: readonly number[],
): Promise<Map<number, TrackerSubIssue[] | null>> {
  const answer = new Map<number, TrackerSubIssue[] | null>();
  const valid: number[] = [];
  for (const number of new Set(numbers)) {
    // Interpolated into the query text, so only a positive integer goes in.
    if (Number.isSafeInteger(number) && number > 0) valid.push(number);
    else answer.set(number, null);
  }
  const chunks = (list: number[], size: number): number[][] =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, at) => list.slice(at * size, (at + 1) * size));
  // Set by a call that had to be ended (#1250). GitHub is not answering, so
  // neither that chunk's halves nor the chunks after it are asked: each would
  // wait out the whole limit again, inside a gate's poll.
  let unanswered = false;
  const query = async <T>(chunk: number[], fields: string): Promise<Record<string, T | null> | null> => {
    if (unanswered) return null;
    const aliases = chunk.map((number) => `i${number}: issue(number: ${number}) { ${fields} }`).join(" ");
    const text = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${aliases} } }`;
    try {
      const page = await readJson<{ data?: { repository?: Record<string, T | null> | null } }>([
        "api",
        "graphql",
        "-F",
        `owner=${owner}`,
        "-F",
        `name=${name}`,
        "-f",
        `query=${text}`,
      ]);
      return page.data?.repository ?? null;
    } catch (error) {
      // A failed chunk is unknown for its issues, never "none", and never a
      // throw out of a pass that must not stop (house rule 1).
      if (error instanceof CommandStoppedError) unanswered = true;
      return null;
    }
  };

  // Halve a chunk that failed, until its bad alias stands alone. Sequential,
  // and it stops at a level where every half fails: that is an outage.
  const split = async <T>(failed: number[], fields: string, known: Record<string, T | null>): Promise<void> => {
    if (failed.length === 1) return;
    const halves = [failed.slice(0, failed.length >> 1), failed.slice(failed.length >> 1)];
    const answers: (Record<string, T | null> | null)[] = [];
    for (const half of halves) answers.push(await query<T>(half, fields));
    if (answers.every((answer) => answer === null)) return;
    for (const [at, answer] of answers.entries()) {
      if (answer !== null) Object.assign(known, answer);
      else await split(halves[at]!, fields, known);
    }
  };
  const settle = async <T>(chunk: number[], fields: string): Promise<Record<string, T | null>> => {
    const whole = await query<T>(chunk, fields);
    if (whole !== null) return whole;
    const known: Record<string, T | null> = {};
    await split(chunk, fields, known);
    return known;
  };

  const listed: number[] = [];
  for (const chunk of chunks(valid, SUB_ISSUE_SUMMARY_CHUNK)) {
    const repository = await settle<{ subIssuesSummary?: { total: number } | null }>(chunk, "subIssuesSummary { total }");
    for (const number of chunk) {
      const total = repository[`i${number}`]?.subIssuesSummary?.total;
      if (typeof total !== "number") answer.set(number, null);
      else if (total === 0) answer.set(number, []);
      else listed.push(number);
    }
  }
  const home = sameRepo?.toLowerCase() ?? null;
  for (const chunk of chunks(listed, SUB_ISSUE_LIST_CHUNK)) {
    const repository = await settle<{ subIssues?: { totalCount: number; nodes: (SubIssueNode | null)[] } | null }>(
      chunk,
      `subIssues(first: ${SUB_ISSUE_PAGE}) { totalCount nodes { number state repository { nameWithOwner } } }`,
    );
    for (const number of chunk) {
      const list = repository[`i${number}`]?.subIssues;
      // A list longer than one page is unknown rather than read short.
      if (list == null || list.nodes.length < list.totalCount) {
        answer.set(number, null);
        continue;
      }
      let unknown = false;
      const subIssues: TrackerSubIssue[] = [];
      for (const node of list.nodes) {
        // A null node comes with a partial error: that sub-issue is unknown.
        if (node == null) {
          unknown = true;
          continue;
        }
        const state = node.state.toUpperCase() === "CLOSED" ? "closed" : "open";
        const foreign = home !== null && node.repository?.nameWithOwner !== undefined && node.repository.nameWithOwner.toLowerCase() !== home;
        if (!foreign) subIssues.push({ number: node.number, state });
        // An open sub-issue elsewhere is unfinished work under this issue that
        // no number here can name: unknown. A closed one there changes nothing.
        else if (state === "open") unknown = true;
      }
      answer.set(number, unknown ? null : subIssues);
    }
  }
  return answer;
}

export function createGithubTracker(options: GithubTrackerOptions): Tracker {
  const { repo } = options;
  const pinned = options.pinned ?? true;
  const repoFlag = pinned ? ["--repo", repo] : [];
  const apiRepo = pinned ? repo : "{owner}/{repo}";
  const rawGh = options.gh ?? ghText();
  // The retry wraps the raw gh, and the missing-issue translation wraps the
  // retry: classifying after the retry keeps a throttle a throttle.
  const gh = namingMissingIssues(rawGh, repo);
  const read = namingMissingIssues(options.read ?? retryingRead(rawGh), repo);
  const readJson = async <T>(args: string[], limits?: CommandLimits): Promise<T> => JSON.parse(await read(args, limits)) as T;
  const onIssue = (verb: string, number: number, ...rest: string[]): string[] => [
    "issue",
    verb,
    String(number),
    ...repoFlag,
    ...rest,
  ];

  const commentsOf = async (number: number): Promise<IssueComment[]> =>
    (await readJson<{ comments: IssueComment[] }>(onIssue("view", number, "--json", "comments"))).comments;

  const labelsOf = async (number: number): Promise<string[]> =>
    (await readJson<{ labels: { name: string }[] }>(onIssue("view", number, "--json", "labels"))).labels.map(
      (label) => label.name,
    );

  /**
   * The REST read for a ticket whose blockers overflowed the census page. A
   * 404/410 is a repo without dependency data; anything else is re-thrown,
   * because "no blockers" would promote a blocked ticket.
   */
  const restBlockers = async (number: number): Promise<TrackerBlocker[]> => {
    try {
      const body = parseIncluded(
        await read([
          "api",
          "--include",
          `repos/${apiRepo}/issues/${number}/dependencies/blocked_by`,
          "--jq",
          "[.[] | {number, state, repository_url}]",
        ]),
      ).body;
      const rows = JSON.parse(body || "[]") as { number: number; state: string; repository_url?: string | null }[];
      // A blocker in another repository is not ours to number (#577). Without
      // a repository to compare against, it reads as local, as it always did.
      const own = repo === "" ? null : `/repos/${repo.toLowerCase()}`;
      const local = rows.filter(
        (blocker) => own === null || typeof blocker.repository_url !== "string" || blocker.repository_url.toLowerCase().endsWith(own),
      );
      return local.map((blocker) => ({
        number: blocker.number,
        state: blocker.state.toLowerCase() === "closed" ? "closed" : "open",
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (classifyDependencyFailure(message) === "no-dependency-data") return [];
      throw error;
    }
  };

  const addLabels = async (number: number, labels: readonly string[]): Promise<void> => {
    if (labels.length === 0) return;
    await gh(onIssue("edit", number, "--add-label", labels.join(",")));
  };
  // `gh` fails removing a label that is not there, so only the present ones go.
  const removeLabels = async (number: number, labels: readonly string[], present?: readonly string[]): Promise<void> => {
    const carried = present ?? (await labelsOf(number));
    const removable = labels.filter((label) => carried.includes(label));
    if (removable.length === 0) return;
    await gh(onIssue("edit", number, "--remove-label", removable.join(",")));
  };
  const none: TrackerTransition = { movedTo: null, warning: null };

  const { pullsIn } = options;
  const elsewhere = pullsIn !== undefined && pullsIn.toLowerCase() !== repo.toLowerCase();

  return {
    kind: "github",
    ...(pullsIn === undefined ? {} : { issueRepo: repo }),
    ref: (number) => `${elsewhere ? repo : ""}#${number}`,
    url: (number) => `https://github.com/${repo}/issues/${number}`,

    foreignIssueStates: (refs) => readForeignIssueStates(read, refs),

    async openIssues(): Promise<TrackerOpenIssues> {
      // `blockers` holds local numbers only: a blocker in another repository
      // is left out rather than misread as ours (#577). The frontier reads
      // those through `readOpenIssuesWithBlockers`'s `foreignNatives` itself.
      const { raw, natives, truncated } = await readOpenIssuesWithBlockers({ gh: read }, pinned ? repo : undefined);
      // A ticket with more blockers than one census page carries is read the
      // old way rather than trusted truncated. They are rare, so one at a time.
      for (const issue of raw) {
        if (!natives.has(issue.number)) natives.set(issue.number, await restBlockers(issue.number));
      }
      const issues = raw.map((issue): TrackerIssue => ({
        number: issue.number,
        title: issue.title,
        body: issue.body,
        labels: issue.labels.map((label) => label.name),
        assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
        author: issue.author?.login ?? null,
        parent: null,
        blockers: natives.get(issue.number)!,
        comments: issue.comments ?? [],
      }));
      return { issues, cut: truncated };
    },

    closedIssues: () => {
      const full = (): Promise<TrackerClosedIssue[]> =>
        readJson<TrackerClosedIssue[]>([
          "issue",
          "list",
          ...repoFlag,
          "--state",
          "closed",
          "--limit",
          String(CLOSED_ISSUE_CENSUS_LIMIT),
          "--json",
          "number,title,body",
        ], { timeoutMs: BACKLOG_READ_TIMEOUT_MS });
      const store = options.closedCensus;
      if (store === undefined) return full();
      return syncClosedIssues({
        store,
        // Unpinned, gh picks the repository from GH_REPO before the checkout's
        // remote, and the cache sits in the checkout: a run under another
        // GH_REPO must not read this one's census as its own.
        scope: pinned ? repo : (process.env.GH_REPO ?? ""),
        full,
        delta: (since) => readClosedCensusDelta(read, apiRepo, since, CLOSED_ISSUE_CENSUS_LIMIT),
        limit: CLOSED_ISSUE_CENSUS_LIMIT,
      });
    },

    async issue(number): Promise<TrackerIssueDetail> {
      const view = await readJson<GhIssueView>(
        onIssue("view", number, "--json", "number,title,body,state,labels,assignees,author,url,closedAt,stateReason,comments"),
      );
      return {
        number: view.number,
        title: view.title,
        body: view.body,
        state: view.state.toUpperCase() === "CLOSED" ? "closed" : "open",
        status: view.state.toUpperCase(),
        labels: view.labels.map((label) => label.name),
        assignees: view.assignees.map((assignee) => assignee.login),
        author: view.author?.login ?? null,
        url: view.url,
        closedAt: view.closedAt || null,
        // A closed issue with no reason (closed before GitHub recorded one, or by a merge) was finished.
        closedAs:
          view.state.toUpperCase() !== "CLOSED"
            ? null
            : view.stateReason === "NOT_PLANNED" || view.stateReason === "DUPLICATE"
              ? "canceled"
              : "completed",
        // GitHub links PRs itself, but `live()` reads those; the detail view lists none.
        pullRequests: [],
        comments: view.comments.map((comment) => ({
          body: comment.body,
          createdAt: comment.createdAt,
          author: comment.author?.login ?? null,
        })),
      };
    },

    async live(number): Promise<TrackerLiveIssue> {
      const view = await readJson<{
        assignees: { login: string }[];
        labels: { name: string }[];
        closedByPullRequestsReferences?: LinkedNumber[];
        state?: string;
      }>(onIssue("view", number, "--json", "assignees,labels,closedByPullRequestsReferences,state"));
      const linked = view.closedByPullRequestsReferences ?? [];
      return {
        assignees: view.assignees.map((assignee) => assignee.login),
        labels: view.labels.map((label) => label.name),
        linkedPullRequests: (pullsIn === undefined ? linked : linkedIn(linked, pullsIn)).map((ref) => ref.number),
        // A view without a state (an older gh, a stub) reads as open: the
        // claim then decides on the fields it always had, never a refusal.
        state: view.state?.toUpperCase() === "CLOSED" ? "closed" : "open",
        // Deliberately "" unlike issue(): GitHub has no workflow status beyond
        // open and closed, and the claim's refusal names only a real status.
        status: "",
      };
    },

    async labelHistory(number) {
      // The issue's own events, not its timeline: only label edits are wanted,
      // and one `--jq` line per event keeps every page's output parseable.
      const printed = await read([
        "api",
        "--paginate",
        `repos/${apiRepo}/issues/${number}/events?per_page=100`,
        "--jq",
        '.[] | select(.event == "labeled" or .event == "unlabeled") | {label: .label.name, action: (if .event == "labeled" then "added" else "removed" end), actor: .actor.login, at: .created_at}',
      ]);
      return printed
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as { label: string; action: "added" | "removed"; actor: string | null; at: string })
        .map((event) => ({ label: event.label, action: event.action, actor: event.actor ?? null, at: event.at }));
    },

    subIssues(numbers) {
      const [owner, name] = pinned ? repo.split("/") : ["{owner}", "{repo}"];
      return readSubIssues(readJson, owner!, name!, pinned ? repo : null, numbers);
    },

    async comments(number) {
      return (await commentsOf(number)).map((comment) => ({ body: comment.body, createdAt: comment.createdAt }));
    },

    withLabel: (label, { state = "open", limit = 100, updatedSince } = {}) =>
      readJson<TrackerIssueSummary[]>([
        "issue",
        "list",
        ...repoFlag,
        "--state",
        state,
        "--label",
        label,
        "--limit",
        String(limit),
        // GitHub's search qualifier takes a second-precision UTC time, not milliseconds.
        ...(updatedSince === undefined ? [] : ["--search", `updated:>=${new Date(updatedSince).toISOString().replace(/\.\d{3}Z$/, "Z")}`]),
        "--json",
        "number,title",
      ]),

    addLabels,
    async removeLabels(number, labels) {
      // Read outside `writeOnce`: a read that was stopped wrote nothing, so there is no doubt to look into.
      const carried = await labelsOf(number);
      await writeOnce<true>(
        async () => {
          await removeLabels(number, labels, carried);
          return true;
        },
        async () => {
          const left = await labelsOf(number);
          return labels.some((label) => left.includes(label)) ? null : true;
        },
      );
    },

    async assign(number, login = options.owner) {
      await gh(onIssue("edit", number, "--add-assignee", login));
    },

    async comment(number, body) {
      await writeOnce<true>(
        async () => {
          await gh(onIssue("comment", number, "--body", body));
          return true;
        },
        async (since) => (landedComment(await commentsOf(number), body, since) ? true : null),
      );
    },

    async create(issue): Promise<TrackerCreatedIssue> {
      // `issue.state` is ignored: GitHub issues have no workflow states, which
      // the interface calls out, so it is not a warning either.
      const made = (number: number): TrackerCreatedIssue => ({ number, url: `https://github.com/${repo}/issues/${number}`, ...none });
      const write = async (): Promise<TrackerCreatedIssue> => {
        const printed = await gh([
          "issue",
          "create",
          ...repoFlag,
          "--title",
          issue.title,
          "--body",
          issue.body,
          ...(issue.labels === undefined || issue.labels.length === 0 ? [] : ["--label", issue.labels.join(",")]),
        ]);
        // `gh issue create` prints the new issue's URL and nothing else.
        const created = /\/issues\/([0-9]+)\s*$/.exec(printed.trim());
        if (created === null) throw new Error(`gh issue create printed no issue URL: ${printed.trim().slice(0, 200)}`);
        return made(Number(created[1]));
      };
      const { marker } = issue;
      // Nothing in the body to know the issue by, so there is nothing to look for.
      if (marker === undefined) return write();
      return writeOnce(write, async (since) => {
        // The plain list, not `--search`: the search index lags a write by
        // seconds to minutes, and would say a landed issue is missing.
        const recent = await readJson<{ number: number; body: string; createdAt: string }[]>([
          "issue",
          "list",
          ...repoFlag,
          "--state",
          "all",
          "--limit",
          String(RECENT_ISSUES),
          "--json",
          "number,body,createdAt",
        ]);
        const landed = landedIssue(recent, marker, since);
        return landed === null ? null : made(landed.number);
      });
    },

    async editBody(number, body) {
      await gh(onIssue("edit", number, "--body", body));
    },

    async cancel(number) {
      const { state } = await readJson<{ state: string }>(onIssue("view", number, "--json", "state"));
      // Closing a closed issue fails, exactly as `done` has to allow for.
      if (state.toUpperCase() !== "CLOSED") await gh(onIssue("close", number, "--reason", "not planned"));
      return none;
    },

    async reopen(number) {
      const { state } = await readJson<{ state: string }>(onIssue("view", number, "--json", "state"));
      // Reopening an open issue fails, the mirror of `cancel`'s guard.
      if (state.toUpperCase() === "CLOSED") await gh(onIssue("reopen", number));
      return none;
    },

    async findByBodyMarker(marker, { state = "all", limit = 25 } = {}): Promise<TrackerIssueSummary[]> {
      const found = await readJson<{ number: number; title: string; body: string }[]>([
        "issue",
        "list",
        ...repoFlag,
        "--state",
        state,
        "--search",
        `${marker} in:body`,
        "--limit",
        String(limit),
        "--json",
        "number,title,body",
      ]);
      // GitHub's issue search tokenises and folds case, so it answers with near
      // misses too: the exact substring is checked here, not trusted from the index.
      // Its order is relevance, not recency, so "newest first" is made true here
      // as well — issue numbers rise with creation.
      return found
        .filter((issue) => issue.body.includes(marker))
        .sort((a, b) => b.number - a.number)
        .map(({ number, title }) => ({ number, title }));
    },

    async claim(number, claimLabel) {
      await addLabels(number, [claimLabel]);
      return none;
    },

    async done(number, doneLabel) {
      const view = await readJson<{ state: string; labels: { name: string }[] }>(
        onIssue("view", number, "--json", "state,labels"),
      );
      const labels = view.labels.map((label) => label.name);
      // The merge usually closed it through `Closes #n`; closing again would fail.
      if (view.state.toUpperCase() !== "CLOSED") await gh(onIssue("close", number));
      await removeLabels(number, wipLabelsOn(labels), labels);
      await addLabels(number, [doneLabel]);
      return none;
    },

    async handoff(number, doneLabel, claimLabel) {
      const labels = await labelsOf(number);
      // Only the caller's claim (#274); removeLabels skips it when absent, since gh 404s on that.
      await removeLabels(number, [claimLabel], labels);
      await addLabels(number, [doneLabel]);
      return none;
    },

    async blocked(number, stuckLabel, claimLabel) {
      const labels = await labelsOf(number);
      // Stuck label first, claim second (#279): writes are not retried, so a
      // failed second write must leave the ticket fenced, never with neither.
      await addLabels(number, [stuckLabel]);
      await removeLabels(number, [claimLabel], labels);
      return none;
    },

    async ensureLabels(labels) {
      const existing = new Set(
        (await readJson<{ name: string }[]>(["label", "list", ...repoFlag, "--limit", String(REPOSITORY_LABEL_LIMIT), "--json", "name"])).map(
          (label) => label.name,
        ),
      );
      const created: string[] = [];
      const missing: string[] = [];
      for (const label of labels) {
        if (existing.has(label)) continue;
        try {
          await gh(["label", "create", label, ...repoFlag]);
          created.push(label);
        } catch {
          missing.push(label);
        }
      }
      return { created, missing };
    },

    classifyFailure: (error, nowSeconds) => classifyGhFailure(error, nowSeconds),
  };
}
