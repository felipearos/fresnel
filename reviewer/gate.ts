#!/usr/bin/env bun
/**
 * The reviewer's intake gate: block until an open pull request has a head
 * worth reviewing, then hand it over (loggd#3618).
 *
 * Same contract as `sentinel/gate.ts` and `frontier/frontier-gate.ts`, for
 * their reason: a model turn spent learning that nothing changed is a turn
 * the gate could have answered with one `gh pr list`. So the gate asks, and
 * the supervisor spawns an iteration only on its `work available — …` line.
 * It honours the control inbox, stops when its supervisor is gone, and an
 * unreachable GitHub is "nothing to do this poll", never a spawn and never a
 * throw out of the poll.
 *
 * Each poll:
 *
 *   1. lists the open pull requests and records each one's head in the store
 *      (`reviewer/store.ts`), skipping drafts, Renovate and Dependabot bumps
 *      and docs-only diffs — none is worth the shared usage windows;
 *   2. publishes the reviews sessions drafted: in `comment` mode it posts
 *      each as one GitHub review of inline comments, every finding tagged
 *      P1–P3 and signed by the reviewers that made it, skipping what an
 *      earlier head's review already posted; in `observe` mode it posts
 *      nothing and records what it would have posted;
 *   3. hands over the head that has waited longest, once it has stopped
 *      moving for `settleMinutes`, under the day's cap of reviews.
 *
 * The gate is the only writer to GitHub, as the sentinel's is the only writer
 * of the tracker: the session runs the panel and drafts, and never posts. The
 * review is advisory — a COMMENT review, never a status and never REQUEST
 * CHANGES — so no failure here, and no reviewer that ran out of usage, can
 * hold a merge. The one thing it does that a merge waits on is open threads,
 * which is the point: Mergify's rule that every review thread is resolved is
 * how a P1 gets read.
 *
 * `enabled: false` in the rules switches all of it off: each poll still
 * re-reads the rules from origin, and answers `disabled in config`.
 *
 * Usage:
 *   reviewer/gate.ts <poll-seconds>  wait until a head is due, then exit 0
 *   reviewer/gate.ts --once          one poll; 0 work, 1 none
 */
import { execFile } from "node:child_process";

import {
  controlSliceSeconds,
  formatDuration,
  gateResume,
  secretRereadDue,
  secretRereadLine,
  sleepInSlices,
  supervisorGone,
  supervisorPidFrom,
} from "../frontier/frontier-gate";
import { hasPendingControl } from "../loop/control-inbox";
import { createLiveRules, freshestConfig, withLiveRules } from "../loop/live-rules";
import { projectRoot } from "../loop/paths";
import { loadProjectConfig, reviewerRules, type ProjectConfig, type ReviewerRules } from "../loop/project-config";
import { roleDescriptor } from "../roles/roles";
import {
  alreadyPosted,
  commentBody,
  findingKey,
  placeFindings,
  reviewBody,
  type ExistingComment,
  type Signer,
} from "./findings";
import {
  MAX_ATTEMPTS,
  pullFree,
  pruneClosed,
  readStore,
  recordFailure,
  recordHandover,
  recordPostFailure,
  recordPosted,
  recordSighting,
  reviewsOn,
  storePathFromGit,
  takeLease,
  utcDay,
  withStore,
  type Holder,
  type PullRecord,
  type PullSighting,
} from "./store";

export interface Verdict {
  work: boolean;
  why: string;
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

/** Why a pull request is not worth a review, or null when it is. */
export function skipReason(pull: ListedPull, rules: ReviewerRules): string | null {
  if (pull.isDraft) return "a draft";
  const login = pull.author?.login ?? "";
  if (rules.skipAuthors.includes(login)) return `opened by ${login}`;
  const prefix = rules.skipBranchPrefixes.find((candidate) => pull.headRefName.startsWith(candidate));
  if (prefix !== undefined) return `a ${prefix.replace(/\/$/, "")} branch`;
  const files = pull.files ?? null;
  if (files !== null && files.length === 0) return "an empty diff";
  // A list at the cap may be cut short, so it cannot prove every path is docs.
  if (files !== null && files.length < LISTED_FILES_CAP) {
    let docs: RegExp;
    try {
      docs = new RegExp(rules.docsPattern);
    } catch {
      return null;
    }
    if (files.every((file) => docs.test(file.path))) return "a docs-only diff";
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
    return { work: false, why: `the poll failed: ${firstLine((error as Error)?.message ?? String(error))}` };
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
      "--json", "number,title,author,headRefOid,headRefName,baseRefName,isDraft,files",
    ]);
    pulls = JSON.parse(out) as ListedPull[];
    if (!Array.isArray(pulls)) throw new Error("not a list");
  } catch (error) {
    return { work: false, why: `could not list open pull requests: ${firstLine((error as Error)?.message ?? String(error))}` };
  }

  const now = deps.now();
  await withStore(deps.storePath, (store) => {
    for (const pull of pulls) {
      if (!/^[0-9a-f]{40}$/.test(pull.headRefOid ?? "")) continue;
      recordSighting(store, sightingOf(pull, deps.rules), now);
    }
    pruneClosed(store, new Set(pulls.map((pull) => pull.number)));
  });

  const published = await publishDrafts(deps);
  const handed = await handOver(deps);
  if (handed.work || published === 0) return handed;
  return { work: false, why: `${handed.why}; published ${published} review${published === 1 ? "" : "s"}` };
}

/**
 * Take the head that has waited longest. The read, the checks and the write
 * all run inside `withStore`: checking outside the lock is the race that
 * would hand one head to two panels.
 */
async function handOver(deps: PollDeps): Promise<Verdict> {
  const now = deps.now();
  const nowMs = now.getTime();
  const settleMs = deps.rules.settleMinutes * 60_000;
  return withStore(deps.storePath, (store): Verdict => {
    // A session that ended holding a head without drafting it: its lease
    // lapsed, or it is this loop's own — the gate runs only between this
    // loop's iterations, so its own lease on a head still `reviewing` is a
    // session that is over. Another attempt, or `failed` past the cap, so one
    // broken head cannot eat every poll.
    for (const [key, record] of Object.entries(store.pulls)) {
      if (record.state !== "reviewing" || !pullFree(store.leases, key, deps.holder, nowMs)) continue;
      recordFailure(store, key, now);
      delete store.leases[key];
    }
    const due = Object.entries(store.pulls)
      .filter(([, record]) => record.state === "seen" && record.attempts < MAX_ATTEMPTS)
      .sort(([, a], [, b]) => Date.parse(a.headSeenAt) - Date.parse(b.headSeenAt) || a.number - b.number);
    if (due.length === 0) {
      const open = Object.keys(store.pulls).length;
      return { work: false, why: `no pull request head is waiting for a review (${open} open)` };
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
      return { work: true, why: caseText(record) };
    }
    return { work: false, why: `every pull request due a review is held by another reviewer (${settledDue.length})` };
  });
}

/** A pull request file as `gh api …/pulls/<n>/files` returns it. */
interface ListedFile {
  filename: string;
  patch?: string | null;
}

/** A review comment as `gh api …/pulls/<n>/comments` returns it. */
interface ListedComment {
  path: string;
  line: number | null;
  original_line: number | null;
  body: string;
}

const jsonLines = <T>(out: string): T[] =>
  out.split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as T);

/**
 * Publish every drafted review, up to the poll's limit. `comment` mode posts
 * it; `observe` mode records what it would have posted, after the same reads,
 * so switching the mode later changes only the one write.
 */
async function publishDrafts(deps: PollDeps): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(`${PREFIX}: ${line}`));
  const drafted = Object.values(readStore(deps.storePath).pulls)
    .filter((record) => record.state === "drafted" && record.draft !== null && record.draft.head === record.head)
    .slice(0, MAX_PUBLISH_PER_POLL);
  let published = 0;
  for (const record of drafted) {
    const key = String(record.number);
    try {
      const outcome = await publishOne(deps, record);
      await withStore(deps.storePath, (store) => {
        const current = store.pulls[key];
        // The head moved while this ran: the record was reset, and this
        // review is of code that is gone. Leave the new head alone.
        if (current === undefined || current.head !== record.head || current.state !== "drafted") return;
        recordPosted(store, key, outcome.posted, outcome.keys, deps.rules.mode);
      });
      published += 1;
      log(outcome.line);
    } catch (error) {
      await withStore(deps.storePath, (store) => {
        const current = store.pulls[key];
        if (current !== undefined && current.head === record.head) recordPostFailure(store, key, deps.now());
      });
      log(`could not publish the review of #${record.number}: ${firstLine((error as Error)?.message ?? String(error))}`);
    }
  }
  return published;
}

async function publishOne(
  deps: PollDeps,
  record: PullRecord,
): Promise<{ posted: { at: string; head: string; reviewId: number | null; inline: number; outside: number }; keys: string[]; line: string }> {
  const draft = record.draft!;
  const at = deps.now().toISOString();
  const pulls = `repos/${deps.repo}/pulls/${record.number}`;
  const files = jsonLines<ListedFile>(await deps.gh(["api", "--paginate", `${pulls}/files`, "--jq", ".[] | {filename, patch}"]));
  const comments = jsonLines<ListedComment>(
    await deps.gh(["api", "--paginate", `${pulls}/comments`, "--jq", ".[] | {path, line, original_line, body}"]),
  );
  const existing: ExistingComment[] = comments.map((comment) => ({
    path: comment.path,
    line: comment.line ?? comment.original_line ?? null,
    body: comment.body ?? "",
  }));
  const postedKeys = new Set(record.postedKeys);
  const fresh = draft.findings.filter((finding) => !alreadyPosted(finding, existing, postedKeys));
  const patches = new Map(files.map((file) => [file.filename, file.patch ?? ""]));
  const { inline, outside } = placeFindings(fresh, patches);
  const panel: Signer[] = draft.runs.map((run) => ({ name: run.name, model: run.model }));
  const keys = fresh.map((finding) => findingKey(finding));
  const repeated = draft.findings.length - fresh.length;
  const counts = `${inline.length} inline, ${outside.length} outside the diff${repeated > 0 ? `, ${repeated} already posted` : ""}`;

  if (fresh.length === 0) {
    return {
      posted: { at, head: record.head, reviewId: null, inline: 0, outside: 0 },
      keys,
      line: `#${record.number} @ ${record.head.slice(0, 7)}: nothing new to post (${draft.findings.length} finding${draft.findings.length === 1 ? "" : "s"}, ${counts})`,
    };
  }
  const review = {
    commit_id: record.head,
    event: "COMMENT",
    body: reviewBody({ head: record.head, runs: draft.runs, inline: inline.length, outside, panel }),
    comments: inline.map((finding) => ({ path: finding.path, line: finding.line, side: "RIGHT", body: commentBody(finding, panel) })),
  };
  if (deps.rules.mode !== "comment") {
    return {
      posted: { at, head: record.head, reviewId: null, inline: inline.length, outside: outside.length },
      keys: [],
      line: `#${record.number} @ ${record.head.slice(0, 7)}: observe mode — would post ${counts}`,
    };
  }
  const out = await deps.gh(["api", "-X", "POST", `${pulls}/reviews`, "--input", "-"], JSON.stringify(review));
  let reviewId: number | null = null;
  try {
    const id = (JSON.parse(out) as { id?: unknown }).id;
    reviewId = typeof id === "number" ? id : null;
  } catch {
    // Posted; GitHub's answer just was not JSON. The id is for the record only.
  }
  return {
    posted: { at, head: record.head, reviewId, inline: inline.length, outside: outside.length },
    keys,
    line: `#${record.number} @ ${record.head.slice(0, 7)}: posted review ${reviewId ?? "?"} — ${counts}`,
  };
}

/* --------------------------------------------------------------------------
 * The loop.
 * ----------------------------------------------------------------------- */

const PREFIX = "reviewer-gate";

export const verdictLine = (verdict: Verdict): string =>
  `${PREFIX}: ${verdict.work ? "work available" : "nothing to do"} — ${verdict.why}`;

/** Matched by `ralph.sh`, which goes back to its control checkpoint instead of spawning. */
export const CONTROL_PENDING_LINE = `${PREFIX}: control command waiting — handing back to the supervisor`;

export function waitingLine(
  verdict: Verdict,
  state: { poll: number; waitingSince: Date; now: Date; waitSeconds: number },
): string {
  const idle = Math.max(0, Math.round((state.now.getTime() - state.waitingSince.getTime()) / 1000));
  const at = state.now.toISOString().replace(/\.\d+Z$/, "Z");
  return `${PREFIX}: ${verdict.why} at ${at} — waiting ${state.waitSeconds}s (poll ${state.poll}, idle ${formatDuration(idle)})`;
}

export const DEFAULT_POLL_SECONDS = roleDescriptor("reviewer").pollSeconds;

export function pollSeconds(argv: string | undefined): number {
  if (argv !== undefined && /^\d+$/.test(argv) && Number(argv) >= 1) return Number(argv);
  return DEFAULT_POLL_SECONDS;
}

/** A bounded `gh` that can take stdin: a hung call fails the poll rather than hanging it. */
export function boundedGh(root: string, timeoutMs = 60_000): Gh {
  return (args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile("gh", args, { cwd: root, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${firstLine(String(stderr)) || error.message}`));
        else resolve(String(stdout));
      });
      if (input !== undefined) child.stdin?.end(input);
      else child.stdin?.end();
    });
}

export function wire(root: string, env: NodeJS.ProcessEnv = process.env, config: ProjectConfig = loadProjectConfig(root)): PollDeps {
  return {
    rules: reviewerRules(config),
    repo: config.repo,
    storePath: storePathFromGit(root),
    now: () => new Date(),
    holder: { run: env.RALPH_RUN_ID || "manual", loop: env.RALPH_LOOP_NAME || "reviewer" },
    gh: boundedGh(root),
  };
}

async function main(): Promise<void> {
  process.chdir(projectRoot());
  const root = process.cwd();
  const argv = process.argv.slice(2);
  const start = freshestConfig(root, "reviewer");
  let deps = wire(root, process.env, start.config);
  const interval = pollSeconds(argv.find((arg) => !arg.startsWith("--")));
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
  const fresh = (): Promise<PollDeps> =>
    withLiveRules(live, deps, (config) => wire(root, process.env, config), (line) => console.log(`${PREFIX}: ${line}`));

  if (argv.includes("--once")) {
    deps = await fresh();
    const verdict = await poll(deps);
    console.log(verdictLine(verdict));
    process.exitCode = verdict.work ? 0 : 1;
    return;
  }

  const { waitingSince, firstPoll } = gateResume(process.env, new Date());
  const supervisorPid = supervisorPidFrom(process.env, process.ppid);
  const slice = controlSliceSeconds(process.env.RALPH_CONTROL_POLL_SECONDS);

  for (let count = firstPoll; ; count++) {
    deps = await fresh();
    const verdict = await poll(deps);
    if (verdict.work) {
      console.log(verdictLine(verdict));
      return;
    }
    console.log(waitingLine(verdict, { poll: count, waitingSince, now: new Date(), waitSeconds: interval }));
    if (secretRereadDue(process.env, count)) {
      console.log(secretRereadLine(PREFIX, interval, count));
      return;
    }
    const woke = await sleepInSlices(interval, slice, () => {
      if (supervisorGone(supervisorPid)) return "orphaned" as const;
      return hasPendingControl(root) ? ("control" as const) : null;
    });
    if (woke === "orphaned") {
      console.log(`${PREFIX}: supervisor ${supervisorPid} is gone — stopping.`);
      return;
    }
    if (woke === "control") {
      console.log(CONTROL_PENDING_LINE);
      return;
    }
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
