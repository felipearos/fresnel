#!/usr/bin/env bun
/**
 * A coder's pull request, from the merge queue to the merge, without the coder.
 *
 * Why it exists: the merge wait was the longest part of a ticket, and a loop
 * sat through it although it only had something to do when the queue gave the
 * pull request back. A project that sets `mergeHandoff` lets the coder hand a
 * green, enqueued pull request over and claim its next ticket.
 *
 *   merge-handoff.ts handoff <pr> --issue <n> [--retire <slug>:project|harness]...
 *       run by the coder session once it has enqueued. 0: handed over, so end
 *       the iteration. Anything else: not handed over, so wait for the merge
 *       (`AWAIT_PR <pr> merge`), which is what every project did before.
 *       3 refused, 75 throttled, 1 a write or read failed, 64 usage.
 *   merge-handoff.ts sweep
 *       run by the supervisors between iterations and by the gates while they
 *       wait. Looks after every handed-over pull request until it merges.
 *
 * The hand-off gives up the claim: the ticket keeps no `-wip`, loses
 * `ready-for-agent` and carries `<loop>-done` while it stays open, so no loop
 * can take it and everything it blocks stays blocked. The pull request carries
 * `merge-handoff`, and that label is the whole record of what the sweep
 * watches; what has happened to it is in marker comments on the pull request,
 * so any loop on any host can go on from there.
 *
 * Who owns a handed-over pull request:
 *
 *   in the queue           the queue; nobody pushes
 *   merged                 the sweep: ticket closed and labelled, learnings retired
 *   red, conflicting or    a running pr-medic (`merge-rescue`), at most
 *   out of the queue       MAX_RESCUES times; a head the queue only ran out of
 *                          time on is enqueued once more first
 *   the same, and only     nobody until <n> closes (`waits-on-pr`,
 *   waiting on #<n>        `pr-medic/case.ts wait`), then a medic for an hour;
 *                          a person is told once past STALE_MS
 *   the same, with no      the loop that opened it: the hand-off is undone, and
 *   medic to take it       its gate offers the pull request before any new work
 *   open review threads    the same loop: a medic does not answer reviews
 *   closed unmerged,       a person: the ticket goes `<loop>-blocked`, or the
 *   draft, medic stuck     pull request is reported once
 *
 * The label comes off only when somebody else has it, so a sweep that dies
 * anywhere is finished by the next one. A returned pull request is never handed
 * over again, which is what stops one going round for ever.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { inQueueArgs, methodFromEnv, parseInQueue, DEFAULT_QUEUED_LABEL } from "../ci/merge-wait";
import { isConflicting, judgeCi, parseCheck, relevantChecks, requiredFromBase, type Check, type CiVerdict } from "../ci/pr-wait";
import { storePathFromGit, withStore } from "../ci-doctor/store";
import { classifyRateLimit, RATE_LIMITED_EXIT } from "../frontier/github-rate-limit";
import { doneLabelFor, wipLabelFor } from "./loop-name";
import { READY_LABEL, withClaimLock } from "../frontier/next-tasks";
import { MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL } from "../frontier/pull-requests";
import { defaultNotify, type Notify } from "../loop/backoff";
import { snapshot, type LoopReport } from "../loop/loop-state";
import { RALPH_HOME, projectRoot } from "../loop/paths";
import { loadProjectConfig, mergeHandoffMax, type MergeMethod } from "../loop/project-config";
import { medicClaimLockPath, ticketOf } from "../pr-medic/adoption";
import { newestWait, waitOn, type Wait } from "../pr-medic/waiting";
import { SLUG } from "../records/learnings";
import { ghSync, type GhRun } from "../tracker/command";
import { inDoubt, landedComment } from "../tracker/look-back";
import { commonStatePath, leaseBlocksClaim, leasePathFromGit, readLeaseStore, releaseUnit, withLeaseStoreLockWaiting, writeLeaseStore } from "./claim-lease";
import { HOLD_LABEL } from "./park-store";

const PREFIX = "merge-handoff";

export const REFUSED_EXIT = 3;
export const USAGE_EXIT = 64;

/** How often a medic is asked for one pull request before its own loop takes it back. */
export const MAX_RESCUES = 2;
/** A medic that is running but has not taken the pull request in this long is busy elsewhere. */
export const RESCUE_CLAIM_MS = 60 * 60 * 1000;
/** After an enqueue the queue has not answered yet; "not queued" says nothing until this has passed. */
export const ENQUEUE_GRACE_MS = 10 * 60 * 1000;
/** Past this a queue or a CI run that has not answered is somebody's problem rather than a wait. */
export const STALE_MS = 3 * 60 * 60 * 1000;
export const DEFAULT_SWEEP_SECONDS = 120;

/* --------------------------------------------------------------------------
 * The markers.
 * ----------------------------------------------------------------------- */

export type MarkerKind = "enqueued" | "rescue" | "resumed" | "returned" | "retire" | "notice";
export interface Marker {
  kind: MarkerKind;
  detail: string;
  atMs: number;
}

export const mark = (kind: MarkerKind, detail: string): string => `<!-- ${PREFIX}:${kind} ${detail} -->`;

const MARKER = new RegExp(`<!-- ${PREFIX}:(enqueued|rescue|resumed|returned|retire|notice) ([^>]*?) -->`, "g");

export interface PrComment {
  body?: unknown;
  createdAt?: unknown;
  viewerDidAuthor?: unknown;
}

/**
 * The markers in a pull request's comments, oldest first. Only from comments
 * this login wrote: the repository may be public, and a marker decides who
 * works on the pull request.
 */
export function markersOf(comments: unknown): Marker[] {
  if (!Array.isArray(comments)) return [];
  const markers: Marker[] = [];
  for (const comment of comments as (PrComment | null)[]) {
    if (comment === null || typeof comment !== "object" || typeof comment.body !== "string" || comment.viewerDidAuthor === false) continue;
    const at = typeof comment.createdAt === "string" ? Date.parse(comment.createdAt) : NaN;
    for (const found of comment.body.matchAll(MARKER)) {
      markers.push({ kind: found[1] as MarkerKind, detail: found[2] ?? "", atMs: Number.isNaN(at) ? 0 : at });
    }
  }
  return markers;
}

/**
 * When this login last said anything on the pull request as part of the
 * hand-off or as its medic. The clocks below start here: a medic that worked on
 * it for hours has only just let go of it.
 */
function lastSaid(comments: unknown): number {
  if (!Array.isArray(comments)) return 0;
  const times = (comments as (PrComment | null)[]).map((comment) =>
    typeof comment?.body === "string" && comment.viewerDidAuthor !== false && /<!-- (?:merge-handoff|pr-medic):/.test(comment.body)
      ? Date.parse(String(comment.createdAt))
      : NaN,
  );
  return Math.max(0, ...times.filter((at) => !Number.isNaN(at)));
}

const MERGIFY_PAYLOAD = /-\*- Mergify Payload -\*-\s*(\{.*\})\s*-\*- Mergify Payload End -\*-/;

/**
 * When Mergify last gave the pull request back because its own build ran out of
 * time, or null when the last thing it gave it back for was anything else. Read
 * from the JSON Mergify puts in its status comment; one that cannot be read is
 * an ordinary dequeue.
 */
export function queueTimedOutAt(comments: unknown): number | null {
  if (!Array.isArray(comments)) return null;
  let last: { at: number; code: unknown } | null = null;
  for (const comment of comments as (PrComment & { author?: { login?: unknown } | null } | null)[]) {
    if (comment?.author?.login !== "mergify" || typeof comment.body !== "string") continue;
    try {
      const said = JSON.parse(MERGIFY_PAYLOAD.exec(comment.body)?.[1] ?? "null") as { state?: unknown; left_at?: unknown; dequeue_reason?: { code?: unknown } | null } | null;
      const at = said?.state === "dequeued" ? Date.parse(String(said.left_at)) : NaN;
      if (!Number.isNaN(at) && (last === null || at > last.at)) last = { at, code: said?.dequeue_reason?.code };
    } catch {}
  }
  return last?.code === "CHECKS_TIMEOUT" ? last.at : null;
}

/** Whether this hand-off already put `head` in the queue: a medic that ends on the same head has fixed nothing. */
export const enqueuedAt = (markers: readonly Marker[], head: string): number | null =>
  markers.filter((one) => one.kind === "enqueued" && one.detail === head).at(-1)?.atMs ?? null;

/* --------------------------------------------------------------------------
 * One pull request, and what to do about it.
 * ----------------------------------------------------------------------- */

export const PR_FIELDS =
  "number,url,state,closedAt,isDraft,headRefName,headRefOid,mergeable,mergeStateStatus,labels,statusCheckRollup,comments";

export interface HandedOff {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  /** From the branch, `<loop>/<n>-…`; null when it names neither. */
  owner: string | null;
  ticket: number | null;
  head: string;
  labels: string[];
  conflicting: boolean;
  /** GitHub has not computed mergeability yet. */
  mergeUnknown: boolean;
  ci: CiVerdict;
  red: string[];
  markers: Marker[];
  comments: number;
  /** When it was closed, as GitHub words it: what tells one closing from the next. */
  closedAt: string | null;
  /** `lastSaid`. */
  lastSaidMs: number;
  /** When the newest check still running started; 0 when none says. */
  checksSinceMs: number;
  /** When the newest required check on the head started, finished or not; 0 when none says. */
  newestCheckMs: number;
  /** The newest wait a medic wrote on it, whether or not it still stands. */
  wait: Wait | null;
  /** `queueTimedOutAt`. */
  timedOutAt: number | null;
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** One `gh … --json PR_FIELDS` object, or null when it is not one. */
export function parseHandedOff(raw: unknown, required: readonly string[]): HandedOff | null {
  if (typeof raw !== "object" || raw === null) return null;
  const pr = raw as Record<string, unknown>;
  const state = pr.state;
  const head = text(pr.headRefOid);
  const branch = text(pr.headRefName);
  if (typeof pr.number !== "number" || head === null || branch === null || !Array.isArray(pr.labels)) return null;
  if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED") return null;
  const labels = (pr.labels as { name?: unknown }[]).map((label) => label?.name).filter((name): name is string => typeof name === "string");
  const rollup = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  const checks = relevantChecks(rollup.map(parseCheck).filter((check): check is Check => check !== null), required);
  const newestStart = (among: readonly Check[]): number => {
    const names = new Set(among.map((check) => check.name));
    const started = rollup
      .filter((entry) => names.has(parseCheck(entry)?.name ?? ""))
      .map((entry) => Date.parse(String((entry as { startedAt?: unknown }).startedAt)))
      .filter((at) => !Number.isNaN(at));
    return Math.max(0, ...started);
  };
  const owner = /^([a-z][a-z0-9]*)\//.exec(branch)?.[1] ?? null;
  const mergeStateStatus = text(pr.mergeStateStatus);
  const mergeable = text(pr.mergeable);
  return {
    number: pr.number,
    url: text(pr.url) ?? `#${pr.number}`,
    state,
    isDraft: pr.isDraft === true,
    owner,
    ticket: owner === null ? null : ticketOf(branch, owner),
    head,
    labels,
    conflicting: isConflicting({ mergeStateStatus, mergeable }),
    mergeUnknown: mergeable === "UNKNOWN" || mergeStateStatus === "UNKNOWN",
    ci: judgeCi(checks, 1, 1),
    red: checks.filter((check) => check.state === "fail").map((check) => check.name),
    markers: markersOf(pr.comments),
    comments: Array.isArray(pr.comments) ? pr.comments.length : 0,
    closedAt: text(pr.closedAt),
    lastSaidMs: lastSaid(pr.comments),
    checksSinceMs: newestStart(checks.filter((check) => check.state === "pending")),
    newestCheckMs: newestStart(checks),
    wait: newestWait(pr.comments),
    timedOutAt: queueTimedOutAt(pr.comments),
  };
}

/** A pr-medic on the roster, as far as this host can tell. */
export interface MedicView {
  name: string;
  /** Its supervisor: running, not running, or unreadable. */
  running: boolean | null;
}

/** The pull request another one waits for: still open, or when it closed. */
export interface Blocker {
  open: boolean;
  /** 0 when it is open or GitHub does not say. */
  closedAtMs: number;
}

export interface JudgeContext {
  nowMs: number;
  medics: readonly MedicView[];
  /** Whether the pull request is in the queue; null when that could not be read. */
  queued: boolean | null;
  /** Whether that loop still holds a live lease on the ticket; null when the store could not be read. */
  holds: (medic: string) => boolean | null;
  /** Asked only about a green pull request outside the queue: it costs a read. */
  openThreads: () => boolean | null;
  /** Null when it could not be read. Asked only about a pull request a medic put down: it costs a read. */
  blocker: (pr: number) => Blocker | null;
}

export type Action =
  | { do: "wait"; why: string }
  | { do: "settle" }
  | { do: "closed" }
  /** `again`: the queue ran out of time on this head, so it gets one more go. */
  | { do: "enqueue"; again?: true }
  /** Ask the pr-medic. */
  | { do: "rescue"; reason: string }
  /** Its wait on `on` ended at a time nothing records: the medic's hour starts now. */
  | { do: "resume"; on: number }
  /** The queue has it again, so nobody need take it. */
  | { do: "unrescue" }
  /** Back to the loop that opened it; `strip` is a stopped medic's name. */
  | { do: "return"; reason: string; strip?: string }
  /** Tell a person, once per `key`. */
  | { do: "notice"; key: string; why: string };

/** The table in the module header, for one pull request. Pure. */
export function judge(pr: HandedOff, context: JudgeContext): Action {
  const { nowMs, medics } = context;
  const has = (label: string): boolean => pr.labels.includes(label);
  const wait = (why: string): Action => ({ do: "wait", why });
  const notice = (key: string, why: string): Action =>
    pr.markers.some((one) => one.kind === "notice" && one.detail === key) ? wait(why) : { do: "notice", key, why };

  if (pr.state === "MERGED") return { do: "settle" };
  if (pr.state === "CLOSED") return { do: "closed" };

  const holder = medics.find((medic) => has(wipLabelFor(medic.name)));
  if (holder !== undefined) {
    // Only a medic known to be gone is relieved: two loops on one branch is
    // the failure to avoid, and an unreadable answer is not "gone".
    if (holder.running !== false) return wait(`${holder.name} is working on it`);
    const holds = context.holds(holder.name);
    // Nothing in the sweep repairs the store, so waiting quietly would be for ever.
    if (holds === null) return notice(`leases ${pr.head}`, `${holder.name} took it and then stopped, and whether its claim lease still stands could not be read; repair the lease store, or take ${holder.name}-wip off`);
    if (holds) return wait(`${holder.name} is working on it`);
    return { do: "return", reason: `${holder.name} took it and then stopped`, strip: holder.name };
  }
  // A return that failed half way: it was announced, so it is finished rather
  // than judged again from a clock that announcement restarted.
  if (pr.markers.some((one) => one.kind === "returned")) return { do: "return", reason: "an earlier return did not finish" };
  const stuck = medics.find((medic) => has(`${medic.name}-blocked`));
  if (stuck !== undefined) return notice(`blocked ${pr.head}`, `${stuck.name} is blocked on it; take ${stuck.name}-blocked off to have it looked at again`);
  if (pr.isDraft) return notice(`draft ${pr.head}`, "it is a draft, which no queue merges; ready it to go on");
  // A person put `hold` there and knows.
  if (has(HOLD_LABEL)) return wait(`it carries ${HOLD_LABEL}`);

  const longer = (sinceMs: number): boolean => nowMs - Math.max(pr.lastSaidMs, sinceMs) > STALE_MS;
  if (context.queued === null) return wait("whether it is queued could not be read");
  if (context.queued) {
    if (has(MERGE_RESCUE_LABEL) || has(WAITS_ON_PR_LABEL)) return { do: "unrescue" };
    return longer(0) ? notice(`queued ${pr.head}`, "it has been in the merge queue for over 3 hours") : wait("in the merge queue");
  }

  const asked = pr.markers.filter((one) => one.kind === "rescue");
  /** The wait a medic put it down with since a medic was last asked for, still standing or not. */
  const put = pr.wait !== null && pr.wait.atMs > (asked.at(-1)?.atMs ?? 0) ? pr.wait : null;
  const rescue = (reason: string): Action => {
    if (!medics.some((medic) => medic.running === true)) return { do: "return", reason: `${reason}, and no pr-medic is running` };
    if (has(MERGE_RESCUE_LABEL)) {
      let sinceMs = asked.at(-1)?.atMs ?? 0;
      if (put !== null) {
        // Read for a wait a push ended too: where both happened, the later one
        // is when a medic could first take it.
        const blocker = context.blocker(put.on);
        if (blocker === null) return wait(`${reason}; whether #${put.on}, which it waits for, is still open could not be read`);
        if (blocker.open && waitOn(pr.labels, put, pr.head) !== null) {
          const why = `#${pr.number} waits for #${put.on} to merge or close`;
          return nowMs - put.atMs > STALE_MS ? notice(`waits-on ${put.on} ${pr.head}`, `${why}, and has for over 3 hours`) : wait(why);
        }
        const resumed = pr.markers.filter((one) => one.kind === "resumed" && one.atMs >= put.atMs).at(-1)?.atMs ?? 0;
        // A label taken off by hand, or a push that started no check, as on a
        // branch that still conflicts, leaves no time to count the hour from.
        if (blocker.open && resumed === 0 && pr.newestCheckMs <= put.atMs) return { do: "resume", on: put.on };
        // The hour a medic has to come was no hour while none could take it.
        sinceMs = Math.max(put.atMs, blocker.closedAtMs, pr.newestCheckMs, resumed);
      }
      if (nowMs - sinceMs <= RESCUE_CLAIM_MS) return wait(`${reason}; waiting for a pr-medic`);
      return { do: "return", reason: `${reason}, and no pr-medic took it within an hour` };
    }
    if (asked.length >= MAX_RESCUES) return { do: "return", reason: `${reason} again, after ${asked.length} rescues` };
    return { do: "rescue", reason };
  };
  const ailing = [...(pr.conflicting ? ["conflicting"] : []), ...(pr.ci === "red" ? [`red: ${pr.red.join(", ")}`] : [])];
  if (ailing.length > 0) return rescue(ailing.join("; "));
  if (pr.ci === "wait" || pr.mergeUnknown) {
    // Every merge to the base makes mergeability unknown for a while, the one
    // this waited for included, and a pushed head has no checks at first: after
    // a long wait neither is a check that never finished.
    const running = pr.ci === "wait" && pr.checksSinceMs > 0;
    if (put !== null && !running && has(MERGE_RESCUE_LABEL) && longer(0)) return rescue("GitHub has not judged its head yet");
    return longer(pr.checksSinceMs) ? { do: "return", reason: "its checks have not finished in over 3 hours" } : wait("its checks are running");
  }

  // Green, and not in the queue.
  const threads = context.openThreads();
  if (threads === null) return wait("its review threads could not be read");
  if (threads) return { do: "return", reason: "it has open review threads" };
  const enqueued = enqueuedAt(pr.markers, pr.head);
  if (enqueued === null) return { do: "enqueue" };
  if (nowMs - enqueued < ENQUEUE_GRACE_MS) return wait("enqueued; the queue has not answered yet");
  // The queue's build said nothing about the change, so a medic would push only
  // to get a new head and pay for its CI. Once per head, and never beside a
  // medic already asked.
  const goes = pr.markers.filter((one) => one.kind === "enqueued" && one.detail === pr.head).length;
  if (goes === 1 && !has(MERGE_RESCUE_LABEL) && pr.timedOutAt !== null && pr.timedOutAt >= enqueued) return { do: "enqueue", again: true };
  return rescue("dequeued");
}

/* --------------------------------------------------------------------------
 * What both commands reach the world through.
 * ----------------------------------------------------------------------- */

/** One finished harness script. */
export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

export interface HandoffDeps {
  gh: (args: string[]) => GhRun;
  /** `bun $RALPH_HOME/<script> <args>`, as `loop` when one is named. */
  harness: (script: string, args: string[], loop?: string) => Ran;
  notify: Notify;
  nowMs: () => number;
  log: (line: string) => void;
  method: MergeMethod;
  /** The names a green pull request needs, as the CI wait judges them. */
  required: readonly string[];
  /** The roster's loops of each kind. */
  coders: readonly string[];
  medics: readonly string[];
  /** Whether that loop's supervisor runs on this host; null when that cannot be read. */
  running: (loop: string) => boolean | null;
  /** Whether `loop` holds a live lease on the ticket; null when the store could not be read. */
  holds: (loop: string, ticket: number) => boolean | null;
  /** Drop this run's own lease on the ticket. */
  releaseLease: (ticket: number) => void;
  /** Tell the medics' gate that the pull request this one waits for has closed. Best effort. */
  rememberClosed: (pr: number, head: string, wait: Wait) => Promise<void>;
  /** The lock a pr-medic claims under, so a claim and a return never cross. */
  withClaimLock: <T>(critical: () => Promise<T>) => Promise<T>;
}

/** A call GitHub or the tracker throttled, told apart because the caller ends differently on it. */
class Throttled extends Error {}

const must = (ran: GhRun | Ran, what: string): string => {
  const isGh = "outcome" in ran;
  if (isGh ? ran.outcome === "ok" : ran.status === 0) return ran.stdout;
  const said = (isGh ? (ran.reason ?? "") : ran.stderr.trim() || ran.stdout.trim() || `exit ${ran.status}`).split("\n")[0];
  const throttled = isGh ? ran.throttle !== null : ran.status === RATE_LIMITED_EXIT || classifyRateLimit(`${ran.stderr}\n${ran.stdout}`) !== null;
  throw new (throttled ? Throttled : Error)(`${what}: ${said}`);
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const parseJson = (raw: string, what: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${what}: gh printed something other than JSON`);
  }
};

/**
 * Comments on a pull request, once. When this side ended the call, the comments
 * are read once: there is `ok`, and anything else stays `unknown` with the doubt
 * as its reason. Never a throttle, even when the look was throttled: a throttled
 * call is made again, and that would say it twice (#1251).
 */
export function postComment(deps: Pick<HandoffDeps, "gh" | "nowMs">, pr: number, body: string, repo?: string): GhRun {
  const on = [String(pr), ...(repo === undefined ? [] : ["--repo", repo])];
  // Taken before the write, so the comment it made is never older than this.
  const since = deps.nowMs();
  const ran = deps.gh(["pr", "comment", ...on, "--body", body]);
  if (ran.outcome !== "unknown") return ran;
  let saw: "missing" | "unread" = "unread";
  try {
    const read = deps.gh(["pr", "view", ...on, "--json", "comments"]);
    if (read.outcome === "ok") {
      const { comments } = JSON.parse(read.stdout) as { comments: { body: string; createdAt?: string }[] };
      if (landedComment(comments, body, since)) return { outcome: "ok", stdout: "", reason: null, throttle: null };
      saw = "missing";
    }
  } catch {
    // An answer that is not the JSON asked for says nothing about the comment.
  }
  return { ...ran, reason: inDoubt(ran.reason ?? "", saw) };
}

const comment = (deps: HandoffDeps, pr: number, body: string): void => {
  must(postComment(deps, pr, body), `commenting on #${pr}`);
};

const unlabel = (deps: HandoffDeps, pr: HandedOff, labels: readonly string[], add?: string): void => {
  const remove = labels.filter((label) => pr.labels.includes(label));
  must(
    deps.gh(["pr", "edit", String(pr.number), ...(add === undefined ? [] : ["--add-label", add]), ...remove.flatMap((label) => ["--remove-label", label])]),
    `labelling #${pr.number}`,
  );
};

/** The pull request as it is now, every comment included, where a list is a search index and a hundred comments. */
function readPr(deps: HandoffDeps, number: number): HandedOff | null {
  const what = `reading #${number}`;
  return parseHandedOff(parseJson(must(deps.gh(["pr", "view", String(number), "--json", PR_FIELDS]), what), what), deps.required);
}

/** Whether the queue has it: Mergify's label, or GitHub's own answer. */
function queued(deps: HandoffDeps, pr: HandedOff): boolean | null {
  if (deps.method !== "github-queue") return pr.labels.includes(DEFAULT_QUEUED_LABEL);
  if (pr.state !== "OPEN") return false;
  const ran = deps.gh(inQueueArgs(String(pr.number), null));
  return ran.outcome === "ok" ? parseInQueue(ran.stdout) : null;
}

const isClosed = (blocker: Blocker | null): boolean => blocker?.open === false;

/** What `judge` asks of the pull request another one waits for. */
function readBlocker(deps: HandoffDeps, pr: number): Blocker | null {
  const ran = deps.gh(["pr", "view", String(pr), "--json", "state,closedAt"]);
  try {
    const { state, closedAt } = JSON.parse(ran.outcome === "ok" ? ran.stdout : "null") as { state?: unknown; closedAt?: unknown };
    if (state === "OPEN") return { open: true, closedAtMs: 0 };
    if (state !== "CLOSED" && state !== "MERGED") return null;
    const at = Date.parse(String(closedAt));
    return { open: false, closedAtMs: Number.isNaN(at) ? 0 : at };
  } catch {
    return null;
  }
}

function openThreads(deps: HandoffDeps, pr: number): boolean | null {
  const status = deps.harness("review/review-threads.ts", [String(pr)]).status;
  return status === 0 ? false : status === 1 ? true : null;
}

/* --------------------------------------------------------------------------
 * handoff
 * ----------------------------------------------------------------------- */

export interface HandoffRequest {
  pr: number;
  issue: number;
  loop: string;
  /** `<slug>:project|harness`: the learnings this pull request fixes, retired once it merges. */
  retire: readonly string[];
  /** `mergeHandoffMax`'s answer. */
  max: number | null;
}

/** Why this pull request cannot be handed over, or null. */
function refusal(deps: HandoffDeps, request: HandoffRequest, pr: HandedOff, inQueue: boolean | null): string | null {
  const { loop, issue } = request;
  if (pr.state !== "OPEN") return `it is ${pr.state.toLowerCase()}`;
  if (pr.isDraft) return "it is a draft";
  if (pr.owner !== loop || pr.ticket !== issue) return `its branch is not ${loop}/${issue}-…`;
  if (pr.labels.includes(MERGE_HANDOFF_LABEL)) return null;
  const barred = pr.labels.find((label) => label === HOLD_LABEL || (label.endsWith("-wip") && label !== wipLabelFor(loop)));
  if (barred !== undefined) return `it carries ${barred}`;
  if (pr.markers.some((one) => one.kind === "returned")) return "it was handed over before and came back";
  if (pr.conflicting) return "it conflicts with its base";
  if (pr.ci === "red") return `its checks are red: ${pr.red.join(", ")}`;
  if (pr.ci === "wait") return "its required checks have not all passed yet";
  if (inQueue === null) return "whether it is queued could not be read";
  const threads = openThreads(deps, pr.number);
  if (threads !== false) return threads === null ? "its review threads could not be read" : "it has open review threads";
  return null;
}

/**
 * After the label write failed: whether the pull request is off this loop's
 * hands all the same. GitHub may have taken a write it answered with an error,
 * and a loop that then waits for the merge beside the sweep is two owners.
 *
 * On it: handed over. Not on it: not. Unreadable: taken off again, so the loop
 * may keep it. When that fails too nobody knows, and letting go is the one safe
 * answer: with the label on the sweep has it, and without it the pull request is
 * an ordinary one of the loop's, which its gate offers before any new work.
 */
function landedAnyway(deps: HandoffDeps, number: number): boolean {
  const read = deps.gh(["pr", "view", String(number), "--json", "labels"]);
  try {
    const { labels } = JSON.parse(read.outcome === "ok" ? read.stdout : "null") as { labels: { name?: unknown }[] };
    return labels.some((label) => label.name === MERGE_HANDOFF_LABEL);
  } catch {}
  if (deps.gh(["pr", "edit", String(number), "--remove-label", MERGE_HANDOFF_LABEL]).outcome === "ok") return false;
  deps.log(`#${number}: whether ${MERGE_HANDOFF_LABEL} went on could not be read or undone, so this loop lets go of it; its gate offers it again if it did not.`);
  return true;
}

/**
 * Hand one pull request over. The order is what makes a failure anywhere safe:
 * the label that starts the sweep goes on last, so until everything before it
 * has happened the pull request is still an ordinary one its loop shepherds,
 * and a second run repeats only what is missing.
 */
export function handOff(deps: HandoffDeps, request: HandoffRequest): number {
  const { pr: number, issue, loop, max } = request;
  const refuse = (why: string): number => {
    deps.log(`#${number} is not handed over: ${why}. Wait for the merge: AWAIT_PR ${number} merge`);
    return REFUSED_EXIT;
  };
  if (max === null) return refuse("this project has no mergeHandoff");
  if (!deps.coders.includes(loop)) return refuse(`${loop} is no coder on this project's roster`);
  try {
    const pr = readPr(deps, number);
    if (pr === null) return refuse("GitHub's answer about it could not be read");
    const no = refusal(deps, request, pr, queued(deps, pr));
    if (no !== null) return refuse(no);
    if (!pr.labels.includes(MERGE_HANDOFF_LABEL)) {
      const open = parseJson(
        must(deps.gh(["pr", "list", "--state", "open", "--label", MERGE_HANDOFF_LABEL, "--limit", "100", "--json", "headRefName"]), "listing the hand-offs"),
        "listing the hand-offs",
      );
      if (!Array.isArray(open)) return refuse("the open hand-offs could not be read");
      const mine = (open as { headRefName?: unknown }[]).filter((one) => typeof one?.headRefName === "string" && one.headRefName.startsWith(`${loop}/`)).length;
      if (mine >= max) return refuse(`${loop} already has ${mine} handed-over pull request${mine === 1 ? "" : "s"} open (mergeHandoff.maxOpen is ${max})`);

      // Created rather than assumed, and an existing label's refusal ignored:
      // if one is truly missing the label write below fails and says so.
      deps.gh(["label", "create", MERGE_HANDOFF_LABEL, "--color", "5319E7", "--description", "With the merge queue; its loop has moved on"]);
      deps.gh(["label", "create", MERGE_RESCUE_LABEL, "--color", "D93F0B", "--description", "Left the merge queue; a pr-medic may take it"]);
      if (enqueuedAt(pr.markers, pr.head) === null) {
        comment(deps, number, [
          `**${loop}** has handed this pull request to the merge queue and is moving on to its next ticket.`,
          "",
          `If it leaves the queue, goes red or conflicts, a pr-medic takes it, or ${loop} again when none is running. #${issue} is closed once it merges.`,
          "",
          mark("enqueued", pr.head),
          ...request.retire.map((entry) => mark("retire", entry)),
        ].join("\n"));
      }
    }
    must(deps.harness("tracker/tracker.ts", ["handoff", String(issue), "--loop", loop, "--pr", pr.url]), `handing off #${issue}`);
    deps.releaseLease(issue);
    if (!pr.labels.includes(MERGE_HANDOFF_LABEL)) {
      try {
        unlabel(deps, pr, [], MERGE_HANDOFF_LABEL);
      } catch (error) {
        if (!landedAnyway(deps, number)) throw error;
      }
    }
    deps.log(`#${number} is handed over: the queue has it, #${issue} is released, and ${loop} is free for its next ticket.`);
    return 0;
  } catch (error) {
    deps.log(`#${number} is not handed over: ${message(error)}. Wait for the merge: AWAIT_PR ${number} merge`);
    return error instanceof Throttled ? RATE_LIMITED_EXIT : 1;
  }
}

/* --------------------------------------------------------------------------
 * sweep
 * ----------------------------------------------------------------------- */

const LIST_LIMIT = 50;
/** `gh pr list` returns at most this many comments of one pull request, and the markers may be past them. */
const LISTED_COMMENTS = 100;

const push = async (deps: HandoffDeps, kind: "pr-merged" | "ticket-blocked", occurrence: string, subject: string, body: string, ticket: number | null): Promise<void> => {
  try {
    await deps.notify([
      "push", "--kind", kind, "--occurrence", occurrence, "--subject", subject, "--body", body,
      "--priority", kind === "pr-merged" ? "normal" : "high", ...(ticket === null ? [] : ["--ticket", String(ticket)]),
    ]);
  } catch (error) {
    // The labels already say it; a lost push is not worth a second one every sweep.
    deps.log(`${subject}: the push failed: ${message(error)}`);
  }
};

/** What the coder's step 7 did after a merge, less what the coder did before it left. */
async function settle(deps: HandoffDeps, pr: HandedOff): Promise<void> {
  const { owner, ticket } = pr;
  if (owner !== null && ticket !== null) {
    must(deps.harness("tracker/tracker.ts", ["done", String(ticket), "--loop", owner, "--pr", pr.url], owner), `closing #${ticket}`);
  }
  for (const entry of new Set(pr.markers.filter((one) => one.kind === "retire").map((one) => one.detail))) {
    const [slug, scope] = entry.split(":");
    if (!slug || (scope !== "project" && scope !== "harness")) continue;
    // Best effort, as it is in the session: an entry left open is a small loss.
    const ran = deps.harness("records/publish-journal.ts", ["--close", slug, "--pr", String(pr.number), "--scope", scope], owner ?? undefined);
    if (ran.status !== 0) deps.log(`#${pr.number}: the learning ${slug} could not be retired`);
  }
  unlabel(deps, pr, [MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL], owner === null || !deps.coders.includes(owner) ? undefined : doneLabelFor(owner));
  await push(deps, "pr-merged", `pr-merged:${pr.number}`, `PR #${pr.number} merged${ticket === null ? "" : ` for #${ticket}`}`, pr.url, ticket);
}

/** Closed without merging: a person dropped the work or has to say what becomes of the ticket. */
async function closed(deps: HandoffDeps, pr: HandedOff): Promise<void> {
  const { owner, ticket } = pr;
  // This closing, by its time: the ticket's own thread is the record that it was
  // answered, so labels that will not come off cannot have it said again, nor
  // block a ticket a person has since freed.
  const event = `${pr.url} was closed without merging${pr.closedAt === null ? "" : ` at ${pr.closedAt}`}`;
  if (owner !== null && ticket !== null) {
    const issue = parseJson(must(deps.harness("tracker/tracker.ts", ["view", String(ticket), "--json"], owner), `reading #${ticket}`), `reading #${ticket}`) as { state?: unknown; comments?: unknown } | null;
    const answered = Array.isArray(issue?.comments) && (issue.comments as (PrComment | null)[]).some((one) => typeof one?.body === "string" && one.body.includes(event));
    // Closed along with its pull request, it needs no answer.
    if (issue?.state !== "closed" && !answered) {
      must(deps.harness("tracker/tracker.ts", ["blocked", String(ticket), "--loop", owner], owner), `blocking #${ticket}`);
      must(deps.harness("tracker/tracker.ts", ["label", "remove", String(ticket), doneLabelFor(owner)], owner), `unlabelling #${ticket}`);
      must(
        deps.harness("tracker/tracker.ts", ["comment", String(ticket), "--body",
          `blocked: ${event}, after ${owner} handed it to the merge queue. Reopen it, or take ${owner}-blocked off and add ${READY_LABEL} to have the ticket built again.`], owner),
        `commenting on #${ticket}`,
      );
      await push(deps, "ticket-blocked", `merge-handoff:closed:${pr.number}`, `PR #${pr.number} was closed without merging`, `${pr.url}\n#${ticket} waits for you.`, ticket);
    }
  }
  unlabel(deps, pr, [MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL]);
}

/**
 * Undo the hand-off, so the loop that opened the pull request shepherds it as
 * it would any of its own. The ticket gets `ready-for-agent` back but no
 * `-wip`: its loop may hold another ticket by now, and two claims stop a loop.
 * The open pull request is what keeps every other loop off it.
 */
async function giveBack(deps: HandoffDeps, pr: HandedOff, reason: string, strip: string | undefined): Promise<string | null> {
  const { owner, ticket } = pr;
  const done = await deps.withClaimLock(async () => {
    // Under the lock a medic claims with, from a live read: a medic that took
    // the pull request since the list was read keeps it.
    const live = parseJson(must(deps.gh(["pr", "view", String(pr.number), "--json", "state,labels"]), `re-reading #${pr.number}`), `re-reading #${pr.number}`) as {
      state?: unknown;
      labels?: { name?: unknown }[];
    };
    const labels = (live.labels ?? []).map((label) => label.name).filter((name): name is string => typeof name === "string");
    const taken = deps.medics.find((medic) => labels.includes(wipLabelFor(medic)) && (medic !== strip || deps.running(medic) !== false));
    if (!labels.includes(MERGE_HANDOFF_LABEL)) return "somebody gave it back already";
    if (labels.includes(WAITS_ON_PR_LABEL) && !pr.labels.includes(WAITS_ON_PR_LABEL)) return "a medic has just put it down to wait on another pull request";
    if (live.state !== "OPEN" || taken !== undefined) return taken === undefined ? "it is no longer open" : `${taken} has it now`;
    if (!pr.markers.some((one) => one.kind === "returned")) {
      comment(deps, pr.number, `This pull request goes back to **${owner ?? "whoever opened it"}**: ${reason}.\n\n${mark("returned", pr.head)}`);
    }
    if (owner !== null && ticket !== null) {
      must(deps.harness("tracker/tracker.ts", ["label", "add", String(ticket), READY_LABEL], owner), `labelling #${ticket}`);
      must(deps.harness("tracker/tracker.ts", ["label", "remove", String(ticket), doneLabelFor(owner)], owner), `unlabelling #${ticket}`);
    }
    unlabel(deps, { ...pr, labels }, [MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL, ...(strip === undefined ? [] : [wipLabelFor(strip)])]);
    return null;
  });
  if (done !== null) return done;
  // Its loop is what picks it up from here; one that is not running will not.
  if (owner === null || !deps.coders.includes(owner) || deps.running(owner) !== true) {
    await push(deps, "ticket-blocked", `merge-handoff:returned:${pr.number}`, `PR #${pr.number} needs ${owner ?? "somebody"}, which is not running`, `${reason}\n${pr.url}`, ticket);
  }
  return null;
}

/**
 * Puts a pull request in this project's queue, as the coder's prompt spells it;
 * Mergify has its own command for a head it already gave back. Sent once: when
 * this side ended the call, the queue is asked whether it has it.
 */
function enqueue(deps: HandoffDeps, pr: number, again: boolean): void {
  const what = `enqueueing #${pr}`;
  if (deps.method !== "github-queue") {
    must(postComment(deps, pr, again ? "@mergifyio requeue" : "@mergifyio queue"), what);
    return;
  }
  const ran = deps.gh(["pr", "merge", String(pr)]);
  if (ran.outcome !== "unknown") {
    must(ran, what);
    return;
  }
  let saw: "missing" | "unread" = "unread";
  try {
    const live = readPr(deps, pr);
    // The queue may have merged it already, and then it is no longer in it.
    const there = live === null ? null : live.state === "MERGED" || queued(deps, live);
    if (there === true) return;
    if (there === false) saw = "missing";
  } catch {
    // Not even a throttled look may read as one: the doubt is about the write.
  }
  throw new Error(`${what}: ${inDoubt(ran.reason ?? "", saw)}`);
}

async function act(deps: HandoffDeps, pr: HandedOff, action: Action): Promise<string> {
  switch (action.do) {
    case "wait":
      return action.why;
    case "settle":
      await settle(deps, pr);
      return "merged; its ticket is closed";
    case "closed":
      await closed(deps, pr);
      return "closed without merging; its ticket is a person's now";
    case "enqueue":
      // The marker first: a queue command that fails is then a dequeue ten
      // minutes on, where the other order could post it on every sweep.
      comment(deps, pr.number, `Back in the merge queue at ${pr.head.slice(0, 12)}${action.again ? ", unchanged: its last try there ran out of time" : ""}.\n\n${mark("enqueued", pr.head)}`);
      enqueue(deps, pr.number, action.again === true);
      return action.again ? "the queue timed out on it; enqueued once more" : "green again; enqueued";
    case "rescue":
      comment(deps, pr.number, `This pull request needs a pr-medic: ${action.reason}.\n\n${mark("rescue", pr.head)}`);
      unlabel(deps, pr, [], MERGE_RESCUE_LABEL);
      return `${action.reason}; asked for a pr-medic`;
    case "resume":
      comment(deps, pr.number, `This pull request no longer waits for #${action.on}, so a pr-medic has an hour from now to take it.\n\n${mark("resumed", pr.head)}`);
      return `no longer waits for #${action.on}; waiting for a pr-medic`;
    case "unrescue":
      unlabel(deps, pr, [MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL]);
      return "back in the merge queue; no rescue needed";
    case "return": {
      const kept = await giveBack(deps, pr, action.reason, action.strip);
      return kept === null ? `returned to ${pr.owner ?? "whoever opened it"}: ${action.reason}` : `not returned: ${kept}`;
    }
    case "notice":
      comment(deps, pr.number, `This pull request needs a person: ${action.why}.\n\n${mark("notice", action.key)}`);
      await push(deps, "ticket-blocked", `merge-handoff:${action.key}:${pr.number}`, `PR #${pr.number} needs you`, `${action.why}\n${pr.url}`, pr.ticket);
      return `${action.why}; said so`;
  }
}

/** One pass over every handed-over pull request. One that fails is logged and left for the next pass. */
export async function sweep(deps: HandoffDeps): Promise<void> {
  const listed = parseJson(
    must(deps.gh(["pr", "list", "--state", "all", "--label", MERGE_HANDOFF_LABEL, "--limit", String(LIST_LIMIT), "--json", PR_FIELDS]), "listing the hand-offs"),
    "listing the hand-offs",
  );
  if (!Array.isArray(listed)) throw new Error("listing the hand-offs: not a list");
  if (listed.length === 0) return;
  const medics: MedicView[] = deps.medics.map((name) => ({ name, running: deps.running(name) }));
  for (const raw of listed) {
    let pr = parseHandedOff(raw, deps.required);
    if (pr === null) {
      deps.log(`one hand-off could not be read: ${JSON.stringify(raw).slice(0, 120)}`);
      continue;
    }
    const { number, ticket } = pr;
    let blocker: Blocker | null = null;
    const verdict = (one: HandedOff): Action =>
      judge(one, {
        nowMs: deps.nowMs(),
        medics,
        queued: queued(deps, one),
        holds: (medic) => ticket !== null && deps.holds(medic, ticket),
        openThreads: () => openThreads(deps, number),
        blocker: (other) => (blocker = readBlocker(deps, other)),
      });
    try {
      let action: Action | null = pr.comments >= LISTED_COMMENTS ? null : verdict(pr);
      if (action?.do !== "wait") {
        // The list comes from GitHub's search index, which can lag behind the
        // labels by minutes: nothing is written on its word alone, or a pull
        // request already given back would be enqueued under its owner.
        const live = readPr(deps, number);
        if (live === null) throw new Error("GitHub's answer about it could not be read");
        if (!live.labels.includes(MERGE_HANDOFF_LABEL)) {
          deps.log(`#${number}: no longer handed over`);
          continue;
        }
        pr = live;
        blocker = null;
        action = verdict(pr);
      }
      // The gate can spare about one read an hour to learn this, and the hour a
      // medic has is already running.
      if (pr.wait !== null && isClosed(blocker) && waitOn(pr.labels, pr.wait, pr.head) !== null) await deps.rememberClosed(number, pr.head, pr.wait);
      deps.log(`#${number}: ${await act(deps, pr, action)}`);
    } catch (error) {
      deps.log(`#${number}: left for the next sweep: ${message(error)}`);
      if (error instanceof Throttled) return;
    }
  }
}

/* --------------------------------------------------------------------------
 * The real world.
 * ----------------------------------------------------------------------- */

/**
 * Whether `loop`'s supervisor runs, from the clone's worktrees. A live
 * supervisor with no readable record could be anybody's, so it makes every
 * loop not otherwise seen unknown rather than stopped.
 */
export function runningIn(reports: readonly Pick<LoopReport, "state" | "supervisor">[], loop: string): boolean | null {
  const mine = reports.filter((report) => report.state?.owner.loop === loop);
  if (mine.some((report) => report.supervisor === "alive")) return true;
  if (mine.some((report) => report.supervisor === "unknown")) return null;
  return reports.some((report) => report.state === null && report.supervisor === "alive") ? null : false;
}

const GH_TIMEOUT_MS = 60_000;
/** Longer than the journal lock's own wait. */
const HARNESS_TIMEOUT_MS = 150_000;

export function liveDeps(root: string, env: NodeJS.ProcessEnv): HandoffDeps {
  const config = loadProjectConfig(root);
  // A sweep acts for the loop that opened the pull request, never for the run
  // it happens to be in, so what it records must not name that run.
  const actingFor = (loop: string): NodeJS.ProcessEnv => {
    const rest: NodeJS.ProcessEnv = { ...env, RALPH_LOOP_NAME: loop };
    for (const name of ["RALPH_RUN_ID", "RALPH_ITERATION", "RALPH_SESSION_ID"]) delete rest[name];
    return rest;
  };
  return {
    gh: (args) => ghSync(args, { cwd: root, env, timeoutMs: GH_TIMEOUT_MS }),
    harness: (script, args, loop) => {
      const out = spawnSync(process.execPath, [join(RALPH_HOME, script), ...args], {
        cwd: root, env: loop === undefined ? env : actingFor(loop), encoding: "utf8", timeout: HARNESS_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
      });
      return { status: out.status ?? 1, stdout: out.stdout ?? "", stderr: out.stderr || (out.error?.message ?? "") };
    },
    notify: defaultNotify(env, root),
    nowMs: () => Date.now(),
    log: (line) => console.log(`${PREFIX}: ${line}`),
    method: config.mergeMethod ?? methodFromEnv(env),
    required: requiredFromBase({ ...env, RALPH_BASE_BRANCH: env.RALPH_BASE_BRANCH ?? config.baseBranch }, root, PREFIX),
    coders: config.roster.filter((entry) => entry.role === "coder").map((entry) => entry.name),
    medics: config.roster.filter((entry) => entry.role === "pr-medic").map((entry) => entry.name),
    running: (loop) => {
      try {
        // The two ages only name a loop's status, which is not read here.
        return runningIn(snapshot(root, { nowMs: Date.now(), loopStaleAfterMs: STALE_MS, worktreeStaleAfterMs: STALE_MS }).loops, loop);
      } catch {
        return null;
      }
    },
    holds: (loop, ticket) => {
      try {
        const lease = readLeaseStore(leasePathFromGit(root)).leases[String(ticket)];
        return lease !== undefined && lease.loop === loop && leaseBlocksClaim(lease, { nowMs: Date.now() });
      } catch {
        return null;
      }
    },
    releaseLease: (ticket) => {
      const run = env.RALPH_RUN_ID?.trim() ?? "";
      const loop = env.RALPH_LOOP_NAME?.trim() ?? "";
      if (run === "" || loop === "") return;
      try {
        // Best effort: a lease left behind lapses by itself, and the labels
        // already keep every loop off the ticket.
        const path = leasePathFromGit(root);
        withLeaseStoreLockWaiting(path, () => {
          const result = releaseUnit(readLeaseStore(path), ticket, { run, loop });
          if (result.released.length > 0) writeLeaseStore(path, result.store);
        }, { attempts: 10, waitMs: 200 });
      } catch {}
    },
    rememberClosed: async (pr, head, wait) => {
      try {
        await withStore(storePathFromGit(root), (store) => {
          store.medicWaits = { ...store.medicWaits, [String(pr)]: { ...store.medicWaits?.[String(pr)], head, wait, closed: true } };
        });
      } catch {}
    },
    withClaimLock: (critical) => withClaimLock(medicClaimLockPath(root), critical),
  };
}

/** A whole number of seconds, else the default: a malformed setting must not stop the sweep. */
const sweepSeconds = (env: NodeJS.ProcessEnv): number => {
  const raw = env.RALPH_MERGE_HANDOFF_SWEEP_SECONDS?.trim() ?? "";
  return /^\d+$/.test(raw) ? Number(raw) : DEFAULT_SWEEP_SECONDS;
};

/**
 * One sweep for the whole host per interval, however many supervisors and gates
 * ask: they share the clone's git directory. Whoever comes second leaves at
 * once, since the first is doing the same work. The stamp goes on before the
 * sweep, so a sweep that fails is not repeated by every loop in turn.
 */
export async function sweepOnce(path: string, seconds: number, nowMs: number, run: () => Promise<void>): Promise<"swept" | "fresh" | "busy"> {
  const fresh = (): boolean => {
    if (!existsSync(path)) return false;
    const last = Number(readFileSync(path, "utf8").trim());
    // A mark in the future is a clock that ran ahead, not a reason to stop.
    return Number.isFinite(last) && last <= nowMs && nowMs - last < seconds * 1000;
  };
  if (fresh()) return "fresh";
  let entered = false;
  try {
    return await withClaimLock(`${path}.lock`, async () => {
      entered = true;
      if (fresh()) return "fresh" as const;
      writeFileSync(path, `${nowMs}\n`);
      await run();
      return "swept" as const;
    }, { timeoutMs: 0 });
  } catch (error) {
    if (entered) throw error;
    return "busy";
  }
}

const SWEEP_TIMEOUT_MS = 180_000;

/**
 * The sweep as a gate runs it, in a process of its own so a read that hangs
 * cannot hold the gate. Best effort: whatever happens is a log line.
 */
export function spawnSweep(env: NodeJS.ProcessEnv, root: string, log: (line: string) => void, spawn: typeof spawnSync = spawnSync): void {
  try {
    if (mergeHandoffMax(env, root) === null) return;
    const out = spawn("bun", [join(RALPH_HOME, "claims/merge-handoff.ts"), "sweep"], {
      cwd: root, env, encoding: "utf8", timeout: SWEEP_TIMEOUT_MS, stdio: ["ignore", "pipe", "inherit"],
    });
    for (const line of String(out.stdout ?? "").split("\n")) if (line.trim() !== "") log(line);
    if (out.error) log(`${PREFIX}: the sweep failed: ${out.error.message}`);
    else if (out.status !== 0) log(`${PREFIX}: the sweep exited ${out.status ?? out.signal}; going on.`);
  } catch (error) {
    log(`${PREFIX}: the sweep failed: ${message(error)}`);
  }
}

const USAGE = "usage: merge-handoff.ts handoff <pr> --issue <n> [--retire <slug>:project|harness]... | sweep";

export function parseHandoffArgs(argv: readonly string[]): { pr: number; issue: number; retire: string[] } | null {
  let pr: number | null = null;
  let issue: number | null = null;
  const retire: string[] = [];
  const whole = (value: string | undefined): number | null => (value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : null);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--issue") issue = whole(argv[(index += 1)]);
    else if (arg === "--retire") {
      const entry = argv[(index += 1)] ?? "";
      const [slug = "", scope, ...more] = entry.split(":");
      if (!SLUG.test(slug) || (scope !== "project" && scope !== "harness") || more.length > 0) return null;
      retire.push(entry);
    } else if (pr === null && whole(arg) !== null) pr = whole(arg);
    else return null;
  }
  return pr === null || issue === null ? null : { pr, issue, retire };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [verb, ...rest] = argv;
  const args = verb === "handoff" ? parseHandoffArgs(rest) : null;
  if (args === null && !(verb === "sweep" && rest.length === 0)) {
    console.error(USAGE);
    return USAGE_EXIT;
  }
  const root = projectRoot(process.cwd(), env);
  const max = mergeHandoffMax(env, root);
  if (args !== null) return handOff(liveDeps(root, env), { ...args, max, loop: env.RALPH_LOOP_NAME?.trim() ?? "" });
  if (max === null) return 0;
  await sweepOnce(commonStatePath("ralph-merge-handoff-swept", root), sweepSeconds(env), Date.now(), () => sweep(liveDeps(root, env)));
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error: unknown) => {
      console.error(`${PREFIX}: ${message(error)}`);
      process.exitCode = 1;
    },
  );
}
