#!/usr/bin/env bun
/**
 * The reviewer's intake gate: block until an open pull request that has had
 * no review yet has a head worth reviewing, then hand it over (loggd#3618).
 *
 * Same contract as `sentinel/gate.ts` and `frontier/frontier-gate.ts`, for
 * their reason: a model turn spent learning that nothing changed is a turn
 * the gate could have answered with one `gh pr list`. So the gate asks, and
 * the supervisor spawns an iteration only on a work outcome in its outcome
 * file (the `work available — …` line is the operator's view of it).
 * It honours the control inbox, stops when its supervisor is gone, and an
 * unreachable GitHub is "nothing to do this poll", never a spawn and never a
 * throw out of the poll.
 *
 * Each poll:
 *
 *   1. lists the open pull requests and records each one's head in the store
 *      (`reviewer/store.ts`) until a review of it is published, skipping
 *      drafts, Renovate and Dependabot bumps, and docs-only and tests-only
 *      diffs — none is worth the shared usage windows;
 *   2. publishes the reviews sessions drafted: in `comment` mode it posts
 *      each as one body-only GitHub review listing every finding, tagged
 *      P1–P3 and signed by the reviewers that made it, skipping what is
 *      already on the pull request, and first files each fresh
 *      finding `filesTicket` picks (`reviewer/findings.ts`, #1424) as one
 *      follow-up ticket through the tracker (#347); in `observe` mode
 *      it posts and files nothing and records what it would have. A pull
 *      request that merged at the reviewed head while its panel ran is
 *      published the same way; one closed, or merged at another head, has its
 *      review dropped with a log line (#642);
 *   3. hands over the head that has waited longest, once it has stopped
 *      moving for `settleMinutes`, under the day's cap of reviews.
 *
 * A pull request gets one published review, posted or observed, and no later
 * head of it is handed over. A draft dropped because the head moved, or a head
 * that failed, published nothing, so the next head to settle is due.
 *
 * The gate is the only writer to GitHub, as the sentinel's is the only writer
 * of the tracker: the session runs the panel and drafts, and never posts. The
 * review is advisory and non-blocking (#347) — a COMMENT review with no
 * inline comments, so it opens no review thread, never a status and never
 * REQUEST CHANGES — so nothing it says, no failure here, and no reviewer that
 * ran out of usage, can hold a merge: pull requests merge on green CI. A
 * finding that matters gets read because it is filed as a `needs-triage`
 * ticket, not because a thread waits on an answer.
 *
 * `enabled: false` in the rules switches all of it off: each poll still
 * re-reads the rules from origin, and answers `disabled in config`.
 *
 * Usage:
 *   reviewer/gate.ts <poll-seconds>  wait until a head is due, then exit 0
 *   reviewer/gate.ts --once          one poll; 0 work, 1 none
 */
import { unreadOf } from "../frontier/github-rate-limit";
import { UNNAMED_SOURCE, type Unread } from "../loop/gate-blind";
import { formatDuration, gateMain, pollSeconds, projectHeld, realWorld, type PollAnswer, type WorkFields } from "../loop/gate-runner";
import { createLiveRules, freshestConfig, withLiveRules } from "../loop/live-rules";
import { ownRepoLabels } from "../frontier/repo-route";
import { projectRoot } from "../loop/paths";
import { loadProjectConfig, reviewerRules, type ProjectConfig, type ReviewerRules } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { roleDescriptor } from "../roles/roles";
import { GATE_CALL_TIMEOUT_MS, ghText } from "../tracker/command";
import { createTracker } from "../tracker/index";
import type { Tracker } from "../tracker/types";
import {
  alreadyPosted,
  filesTicket,
  findingKey,
  followUpTicket,
  postedUnfiled,
  summaryBody,
  summaryEntries,
  type ExistingComment,
  type Signer,
} from "./findings";
import {
  dropPull,
  MAX_ATTEMPTS,
  pruneClosed,
  readStore,
  reclaimEnded,
  recordHandover,
  recordPostFailure,
  recordPosted,
  recordSighting,
  reviewsOn,
  storePathFromGit,
  takeLease,
  utcDay,
  withStore,
  type Finding,
  type Holder,
  type PullRecord,
  type PullSighting,
} from "./store";

export interface Verdict {
  work: boolean;
  why: string;
  /**
   * On work, the pull request and the head the gate leased, for the outcome
   * file (#317): the session reads them from the intake variables rather than
   * parsing them back out of the case text.
   */
  fields?: { pr: number; head: string };
  /** What could not be read, for the blind-gate alert (#634). */
  unread?: Unread;
}

/** `gh`, with an optional stdin; rejects on a non-zero exit. */
export type Gh = (args: string[], input?: string) => Promise<string>;

export interface PollDeps {
  rules: ReviewerRules;
  /** `owner/name`. */
  repo: string;
  storePath: string;
  now: () => Date;
  holder: Holder;
  gh: Gh;
  /**
   * Where a fresh finding is filed as a follow-up ticket in `comment` mode (#347).
   * Null with the reason when no tracker could be built: the review is still
   * posted, and the log line says the tickets were not filed.
   */
  filing?: { tracker: Tracker; /** The label of the reviewed repository, in a project with several (#922). */ repoLabels?: readonly string[] } | { tracker: null; why: string };
  /** Where the gate says what it posted or would have; stdout by default. */
  log?: (line: string) => void;
}

/** Drafts one poll publishes at most, so a backlog of them cannot hold the gate for minutes. */
export const MAX_PUBLISH_PER_POLL = 3;

/** The most pull requests one list reads; loggd has never had a third of that open. */
export const LIST_LIMIT = 100;

/** `gh pr list --json files` stops at this many files per pull request. */
const LISTED_FILES_CAP = 100;

const TITLE_CHARS = 90;

const firstLine = (text: string): string => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const cut = (text: string): string => (text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 1)}…` : text);

/**
 * The case the gate hands over, the line `ralph.sh` exports to the session as
 * `RALPH_INTAKE_CASE`. The full head sha, because the session must review
 * exactly the commit the gate counted and leased. {@link parseCase} reads it.
 */
export const caseText = (record: Pick<PullRecord, "number" | "head" | "title">): string =>
  `reviewer pr #${record.number} @ ${record.head} — ${cut(oneLine(record.title)) || "(untitled)"}`;

const CASE = /^reviewer pr #(\d+) @ ([0-9a-f]{40}) — .*$/;

/** The pull request and head a {@link caseText} names, or null for any other text. */
export function parseCase(text: string): { number: number; head: string } | null {
  const match = CASE.exec(text.trim());
  return match === null ? null : { number: Number(match[1]), head: match[2]! };
}

/** What the gate reads of a pull request, from the list and one at a time. */
const PULL_FIELDS = "number,title,author,headRefOid,headRefName,baseRefName,isDraft,files";

const FULL_SHA = /^[0-9a-f]{40}$/;

/** A pull request as `gh pr list --json` returns it. */
export interface ListedPull {
  number: number;
  title: string;
  author: { login: string } | null;
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  files?: { path: string }[] | null;
}

/** Whether a path matches a rule's pattern. One that does not compile matches nothing, so it never skips a review. */
function pathMatcher(pattern: string): (path: string) => boolean {
  try {
    const compiled = new RegExp(pattern);
    return (path) => compiled.test(path);
  } catch {
    return () => false;
  }
}

/** Why a pull request is not worth a review, or null when it is. */
export function skipReason(pull: ListedPull, rules: ReviewerRules): string | null {
  if (pull.isDraft) return "a draft";
  const login = pull.author?.login ?? "";
  if (rules.skipAuthors.includes(login)) return `opened by ${login}`;
  const prefix = rules.skipBranchPrefixes.find((candidate) => pull.headRefName.startsWith(candidate));
  if (prefix !== undefined) return `a ${prefix.replace(/\/$/, "")} branch`;
  const files = pull.files ?? null;
  if (files !== null && files.length === 0) return "an empty diff";
  // A list at the cap may be cut short, so it cannot prove every path is docs or tests.
  if (files !== null && files.length < LISTED_FILES_CAP) {
    const isDoc = pathMatcher(rules.docsPattern);
    const isTest = pathMatcher(rules.testsPattern);
    if (files.every((file) => isDoc(file.path))) return "a docs-only diff";
    if (files.every((file) => isTest(file.path) || isDoc(file.path))) return "a tests-only diff";
  }
  return null;
}

export function sightingOf(pull: ListedPull, rules: ReviewerRules): PullSighting {
  return {
    number: pull.number,
    title: pull.title,
    author: pull.author?.login ?? "",
    base: pull.baseRefName,
    head: pull.headRefOid,
    skip: skipReason(pull, rules),
  };
}

/**
 * One poll. Never throws: whatever goes wrong inside is the poll's answer,
 * "nothing to do", with the reason — a gate that threw would be a non-verdict
 * exit, which the supervisor retries and then stops on.
 */
export async function poll(deps: PollDeps): Promise<Verdict> {
  try {
    return await pollOnce(deps);
  } catch (error) {
    const detail = (error as Error)?.message ?? String(error);
    return { work: false, why: `the poll failed: ${firstLine(detail)}`, unread: unreadOf(UNNAMED_SOURCE, detail) };
  }
}

export const DISABLED_WHY = "disabled in config — not reviewing pull requests";

async function pollOnce(deps: PollDeps): Promise<Verdict> {
  // Off means off: no list, no post, no handover.
  if (!deps.rules.enabled) return { work: false, why: DISABLED_WHY };

  let pulls: ListedPull[];
  try {
    const out = await deps.gh([
      "pr", "list", "-R", deps.repo, "--state", "open", "--limit", String(LIST_LIMIT),
      "--json", PULL_FIELDS,
    ]);
    pulls = JSON.parse(out) as ListedPull[];
    if (!Array.isArray(pulls)) throw new Error("not a list");
  } catch (error) {
    const detail = (error as Error)?.message ?? String(error);
    return { work: false, why: `could not list open pull requests: ${firstLine(detail)}`, unread: unreadOf("GitHub", detail) };
  }

  const now = deps.now();
  const listed = new Set(pulls.map((pull) => pull.number));
  await withStore(deps.storePath, (store) => {
    for (const pull of pulls) {
      if (!FULL_SHA.test(pull.headRefOid ?? "")) continue;
      recordSighting(store, sightingOf(pull, deps.rules), now);
    }
    // Before the prune: a session that ended leaving only its automatic draft
    // has a review to publish, and the prune keeps a record by its state.
    reclaimEnded(store, deps.holder, now);
    // A full list may be cut short, so a pull request missing from it has not
    // been shown to be closed.
    if (pulls.length < LIST_LIMIT) pruneClosed(store, listed);
  });

  const published = await publishDrafts(deps, listed);
  const handed = await handOver(deps, listed);
  if (handed.work || published === 0) return handed;
  return { work: false, why: `${handed.why}; published ${published} review${published === 1 ? "" : "s"}` };
}

/**
 * Take the head that has waited longest. The read, the checks and the write
 * all run inside `withStore`: checking outside the lock is the race that
 * would hand one head to two panels. Only a pull request this poll `listed`
 * is known to be open, so no other is handed over.
 */
async function handOver(deps: PollDeps, listed: ReadonlySet<number>): Promise<Verdict> {
  const now = deps.now();
  const nowMs = now.getTime();
  const settleMs = deps.rules.settleMinutes * 60_000;
  return withStore(deps.storePath, (store): Verdict => {
    const open = Object.entries(store.pulls).filter(([, record]) => listed.has(record.number));
    const due = open
      .filter(([, record]) => record.state === "seen" && record.attempts < MAX_ATTEMPTS)
      .sort(([, a], [, b]) => Date.parse(a.headSeenAt) - Date.parse(b.headSeenAt) || a.number - b.number);
    if (due.length === 0) {
      return { work: false, why: `no pull request head is waiting for a review (${open.length} open)` };
    }
    const settledDue = due.filter(([, record]) => nowMs - Date.parse(record.headSeenAt) >= settleMs);
    if (settledDue.length === 0) {
      const [, next] = due[0]!;
      const left = Math.max(0, Math.ceil((settleMs - (nowMs - Date.parse(next.headSeenAt))) / 1000));
      return { work: false, why: `#${next.number} is settling — its head is reviewed once it stops moving (${formatDuration(left)} left)` };
    }
    const day = utcDay(now);
    if (reviewsOn(store, day) >= deps.rules.maxPerDay) {
      return { work: false, why: `the day's cap of ${deps.rules.maxPerDay} reviews is reached (${day}, UTC)` };
    }
    for (const [key, record] of settledDue) {
      if (!takeLease(store, key, deps.holder, nowMs)) continue;
      recordHandover(store, key, now);
      return { work: true, why: caseText(record), fields: { pr: record.number, head: record.head } };
    }
    return { work: false, why: `every pull request due a review is held by another reviewer (${settledDue.length})` };
  });
}

/** A legacy inline review comment as `gh api …/pulls/<n>/comments` returns it. */
interface ListedComment {
  path: string;
  line: number | null;
  original_line: number | null;
  body: string;
}

/** A review as `gh api …/pulls/<n>/reviews --jq '.[] | {body}'` returns it. */
interface ListedReview {
  body: string | null;
}

const jsonLines = <T>(out: string): T[] =>
  out.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);

/**
 * A drafted pull request the open list did not carry (#642): null when its
 * review is still of the code that merged (or is open), so it is published,
 * else why it is not. An answer that cannot be read throws, and the caller
 * counts it as a failed post and keeps the record.
 */
async function unpublishable(deps: PollDeps, record: PullRecord): Promise<{ why: string; openPull: ListedPull | null } | null> {
  const out = await deps.gh(["pr", "view", String(record.number), "-R", deps.repo, "--json", `state,${PULL_FIELDS}`]);
  const pull = JSON.parse(out) as ListedPull & { state?: string };
  if (!FULL_SHA.test(pull.headRefOid ?? "")) throw new Error("gh pr view named no head");
  const moved = pull.headRefOid !== record.head;
  const head = pull.headRefOid.slice(0, 7);
  switch (pull.state) {
    case "CLOSED": return { why: "it was closed without merging", openPull: null };
    case "MERGED": return moved ? { why: `it merged at another head, ${head}`, openPull: null } : null;
    case "OPEN": return moved ? { why: `it moved to ${head}`, openPull: pull } : null;
    default: throw new Error(`gh pr view answered an unknown state: ${JSON.stringify(pull.state)}`);
  }
}

/**
 * Publish every drafted review, up to the poll's limit. `comment` mode posts
 * it; `observe` mode records what it would have posted, after the same reads,
 * so switching the mode later changes only the one write. A pull request not
 * in `listed` has its state read first; see {@link unpublishable}.
 */
async function publishDrafts(deps: PollDeps, listed: ReadonlySet<number>): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(`${PREFIX}: ${line}`));
  const drafted = Object.values(readStore(deps.storePath).pulls)
    .filter((record) => record.state === "drafted" && record.draft !== null && record.draft.head === record.head)
    .slice(0, MAX_PUBLISH_PER_POLL);
  let published = 0;
  for (const record of drafted) {
    const key = String(record.number);
    try {
      const refusal = listed.has(record.number) ? null : await unpublishable(deps, record);
      if (refusal !== null) {
        const dropped = await withStore(deps.storePath, (store) => {
          const current = store.pulls[key];
          if (current === undefined || current.head !== record.head || current.state !== "drafted") return false;
          // Still open, only missing from a full list: a sighting like any other.
          if (refusal.openPull !== null) recordSighting(store, sightingOf(refusal.openPull, deps.rules), deps.now());
          else dropPull(store, key);
          return true;
        });
        // Another gate that got here first has said so already.
        if (dropped) log(`#${record.number} @ ${record.head.slice(0, 7)}: dropped its review of ${plural(record.draft!.findings.length, "finding")} — ${refusal.why}`);
        continue;
      }
      const outcome = await publishOne(deps, record);
      await withStore(deps.storePath, (store) => {
        const current = store.pulls[key];
        if (current === undefined) return;
        if (current.head !== record.head) {
          // Another gate saw a push while this ran and reset the record. The
          // review is out all the same, and it is the only one this pull
          // request gets, so the reviewed head goes back, unless another
          // session has the new one already.
          if (current.state !== "seen" && current.state !== "skipped") return;
          store.pulls[key] = { ...record, title: current.title, author: current.author, base: current.base };
        } else if (current.state !== "drafted") return;
        recordPosted(store, key, outcome.posted, outcome.keys, deps.rules.mode);
      });
      published += 1;
      log(outcome.line);
    } catch (error) {
      const gaveUp = await withStore(deps.storePath, (store) => {
        const current = store.pulls[key];
        if (current === undefined || current.head !== record.head) return false;
        return recordPostFailure(store, key, deps.now()).state === "failed";
      });
      // The last attempt says so: a merged pull request's record goes on the next poll, and its review with it.
      const last = gaveUp ? " — giving up on it" : "";
      log(`could not publish the review of #${record.number}: ${firstLine((error as Error)?.message ?? String(error))}${last}`);
    }
  }
  return published;
}

/** The label a finding's follow-up ticket is filed under, so the triager reads it. */
export const FOLLOW_UP_LABEL = "needs-triage";

/**
 * File one finding as its follow-up ticket, the way `sentinel/file.ts` files a
 * report: search for its token first and adopt a hit, so a retry after a
 * failed post files nothing twice; refuse when the label cannot exist. A
 * tracker error propagates, and the post that waits on it fails with it.
 */
async function fileFollowUp(tracker: Tracker, ticket: { title: string; body: string; token: string }, repoLabels: readonly string[]): Promise<{ number: number; created: boolean }> {
  const found = await tracker.findByBodyMarker(ticket.token);
  if (found[0] !== undefined) return { number: found[0].number, created: false };
  const { missing } = await tracker.ensureLabels([FOLLOW_UP_LABEL]);
  if (missing.includes(FOLLOW_UP_LABEL)) {
    throw new Error(`the tracker has no '${FOLLOW_UP_LABEL}' label and could not create it; refusing to file a follow-up ticket`);
  }
  const created = await tracker.create({ title: ticket.title, body: ticket.body, labels: [FOLLOW_UP_LABEL, ...repoLabels], marker: ticket.token });
  return { number: created.number, created: true };
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

async function publishOne(
  deps: PollDeps,
  record: PullRecord,
): Promise<{ posted: { at: string; head: string; reviewId: number | null; inline: number; outside: number }; keys: string[]; line: string }> {
  const draft = record.draft!;
  const at = deps.now().toISOString();
  const pulls = `repos/${deps.repo}/pulls/${record.number}`;
  // Older pull requests carry the inline comments an earlier reviewer posted;
  // newer ones carry our summary reviews. Both say what was already posted.
  const comments = jsonLines<ListedComment>(
    await deps.gh(["api", "--paginate", `${pulls}/comments`, "--jq", ".[] | {path, line, original_line, body}"]),
  );
  const reviews = jsonLines<ListedReview>(await deps.gh(["api", "--paginate", `${pulls}/reviews`, "--jq", ".[] | {body}"]));
  const existing: ExistingComment[] = comments.map((comment) => ({
    path: comment.path,
    line: comment.line ?? comment.original_line ?? null,
    body: comment.body ?? "",
  }));
  // Our summary reviews, read back entry by entry, so a reworded finding is
  // caught near its old line as on a legacy comment.
  for (const review of reviews) existing.push(...summaryEntries(review.body ?? ""));
  const postedKeys = new Set(record.postedKeys);
  const filing = deps.filing ?? { tracker: null, why: "no tracker wired" };
  // A finding an earlier head only commented on, which now earns a ticket, is
  // posted once more: that entry names the ticket, which is how the next head
  // knows it is filed. Not without a tracker, or every head would repeat it.
  const earnsTicket = (finding: Finding): boolean =>
    filing.tracker !== null && filesTicket(finding, draft.runs) && postedUnfiled(finding, existing);
  const fresh = draft.findings.filter((finding) => !alreadyPosted(finding, existing, postedKeys) || earnsTicket(finding));
  // By key, so what is counted below is tickets: two findings of one key (same
  // file and title words, lines apart) are one ticket, since its token is the
  // key and a second filing would only adopt the first.
  const toFile = new Map<string, Finding>();
  for (const finding of fresh) {
    const key = findingKey(finding);
    if (!toFile.has(key) && filesTicket(finding, draft.runs)) toFile.set(key, finding);
  }
  const panel: Signer[] = draft.runs.map((run) => ({ name: run.name, model: run.model }));
  const keys = fresh.map((finding) => findingKey(finding));
  const repeated = draft.findings.length - fresh.length;
  const counts = `${plural(fresh.length, "finding")}${repeated > 0 ? `, ${repeated} already posted` : ""}`;
  const where = `#${record.number} @ ${record.head.slice(0, 7)}`;

  if (fresh.length === 0) {
    return {
      posted: { at, head: record.head, reviewId: null, inline: 0, outside: 0 },
      keys,
      line: `${where}: nothing new to post (${plural(draft.findings.length, "finding")}, ${repeated} already posted)`,
    };
  }
  if (deps.rules.mode !== "comment") {
    // Observe writes nothing anywhere: not the review, and not a ticket — not
    // even the tracker search that would precede one.
    return {
      posted: { at, head: record.head, reviewId: null, inline: 0, outside: fresh.length },
      keys: [],
      line: `${where}: observe mode — would post one review of ${counts} and file ${plural(toFile.size, "ticket")}`,
    };
  }

  // The tickets first: the review names each one, and a tracker error fails
  // the whole publish so the next poll retries it, the token keeping the
  // retry from filing twice.
  const tickets = new Map<string, string>();
  let filed = 0;
  let ticketsNote: string | null = null;
  let ticketsLine = "";
  if (toFile.size > 0) {
    if (filing.tracker === null) {
      ticketsNote = `${plural(toFile.size, "finding")} ${toFile.size === 1 ? "was not filed as a ticket" : "were not filed as tickets"}: ${filing.why}.`;
      ticketsLine = `; ${plural(toFile.size, "ticket")} not filed: ${filing.why}`;
    } else {
      for (const [key, finding] of toFile) {
        const ticket = followUpTicket(finding, { repo: deps.repo, pr: record.number, head: record.head, panel });
        const outcome = await fileFollowUp(filing.tracker, ticket, filing.repoLabels ?? []);
        if (outcome.created) filed += 1;
        tickets.set(key, filing.tracker.ref(outcome.number));
      }
      ticketsLine = `; tickets ${[...tickets.values()].join(", ")} (${filed} filed, ${tickets.size - filed} adopted)`;
    }
  }
  const review = {
    commit_id: record.head,
    event: "COMMENT",
    body: summaryBody({ head: record.head, runs: draft.runs, findings: fresh, panel, tickets, ticketsNote }),
  };
  const out = await deps.gh(["api", "-X", "POST", `${pulls}/reviews`, "--input", "-"], JSON.stringify(review));
  let reviewId: number | null = null;
  try {
    const id = (JSON.parse(out) as { id?: unknown }).id;
    reviewId = typeof id === "number" ? id : null;
  } catch {
    // Posted; GitHub's answer just was not JSON. The id is for the record only.
  }
  return {
    // The record's shape predates the summary review: no inline comment, every finding in the body.
    posted: { at, head: record.head, reviewId, inline: 0, outside: fresh.length },
    keys,
    line: `${where}: posted review ${reviewId ?? "?"} — ${counts}${ticketsLine}`,
  };
}

/* --------------------------------------------------------------------------
 * The loop.
 * ----------------------------------------------------------------------- */

const PREFIX = "reviewer-gate";

export const DEFAULT_POLL_SECONDS = roleDescriptor("reviewer").pollSeconds;

/**
 * A poll's verdict as the gate runner reads it: work hands the case over with
 * its pull request and head as intake fields (#317), anything else waits. No
 * `watchPr`: the pull request is someone else's work under review, and the
 * supervisor's backoff must not watch it as this loop's own.
 */
export function answerOf(verdict: Verdict): PollAnswer {
  if (!verdict.work) return { kind: "idle", reason: verdict.why, ...(verdict.unread === undefined ? {} : { unread: verdict.unread }) };
  if (verdict.fields === undefined) return { kind: "work", case: verdict.why };
  const fields: WorkFields = { intake: { pr: String(verdict.fields.pr), head: verdict.fields.head } };
  return { kind: "work", case: verdict.why, fields };
}

export function wire(root: string, env: NodeJS.ProcessEnv = process.env, config: ProjectConfig = loadProjectConfig(root)): PollDeps {
  return {
    rules: reviewerRules(config),
    repo: config.repo,
    storePath: storePathFromGit(root),
    now: () => new Date(),
    holder: { run: env.RALPH_RUN_ID || "manual", loop: env.RALPH_LOOP_NAME || "reviewer" },
    gh: (args, input) => ghText({ cwd: root, timeoutMs: GATE_CALL_TIMEOUT_MS, input })(args),
    filing: filingOf(root, env, config),
  };
}

/**
 * The tracker a finding is filed in. An unconnected Linear or Jira is not a wire
 * failure: the review still posts, and its log line says why no ticket was
 * filed. GitHub's adapter gets the bounded `gh`, so a hung call fails rather
 * than hangs.
 */
function filingOf(root: string, env: NodeJS.ProcessEnv, config: ProjectConfig): NonNullable<PollDeps["filing"]> {
  try {
    return { tracker: createTracker(config, { projectId: currentProjectId(root, env), github: { gh: ghText({ cwd: root, timeoutMs: GATE_CALL_TIMEOUT_MS }) } }), repoLabels: ownRepoLabels(root, env) };
  } catch (error) {
    return { tracker: null, why: firstLine((error as Error)?.message ?? String(error)) };
  }
}

async function main(): Promise<void> {
  process.chdir(projectRoot());
  const root = process.cwd();
  const argv = process.argv.slice(2);
  if (await projectHeld(PREFIX, argv, root, DEFAULT_POLL_SECONDS)) return;
  const start = freshestConfig(root, "reviewer");
  let deps = wire(root, process.env, start.config);
  // The runner reads the same interval for its wait; the live rules need it
  // too, so a fetch of origin is never more frequent than a poll.
  const interval = pollSeconds(argv.find((arg) => !arg.startsWith("--")), DEFAULT_POLL_SECONDS);
  // Every poll reads the rules from origin first, so a merged switch to
  // `comment` (or `enabled: false`) applies on the next poll with no restart.
  const live = createLiveRules({
    root,
    role: "reviewer",
    baseBranch: process.env.RALPH_BASE_BRANCH?.trim() || start.config.baseBranch,
    extract: reviewerRules,
    initial: { config: start.config, rules: deps.rules, source: start.source },
    minFetchIntervalMs: interval * 1000,
  });
  // The config the deps were last wired from: the tracker is rebuilt from it
  // when it was unavailable, since the live rules rewire only on a change.
  let wiredConfig = start.config;
  const fresh = async (): Promise<PollDeps> => {
    const next = await withLiveRules(
      live,
      deps,
      (config) => {
        wiredConfig = config;
        return wire(root, process.env, config);
      },
      (line) => console.log(`${PREFIX}: ${line}`),
    );
    // A tracker that could not be built at start (a credential not yet on
    // the host, a flaky first call) is tried again every poll, rather than
    // leaving findings unfiled until the rules happen to change.
    if (next.filing?.tracker === null) return { ...next, filing: filingOf(root, process.env, wiredConfig) };
    return next;
  };

  // The wait, the control hand-back, every printed line and the outcome file
  // `ralph.sh` reads are the
  // runner's (#315); the gate only answers one poll, on freshly read rules.
  await gateMain(
    {
      name: PREFIX,
      defaultPollSeconds: DEFAULT_POLL_SECONDS,
      poll: async () => {
        deps = await fresh();
        return answerOf(await poll(deps));
      },
    },
    argv,
    realWorld(root),
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
