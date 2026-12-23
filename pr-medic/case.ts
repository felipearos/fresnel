#!/usr/bin/env bun
/**
 * The claim's other end: how a pr-medic iteration reads the pull request it
 * holds and lets go of it.
 *
 * The intake gate (`pr-medic/gate.ts`) claims an operator's pull request with
 * `<loop>-wip` and leaves the release to the iteration — `-done` at green,
 * `-blocked` when it is stuck or past `prMedic.maxPushes`. Those writes land
 * on somebody else's pull request, so they are made HERE rather than as raw
 * `gh pr edit` lines in the prompt: each re-reads the pull request first, and
 * refuses the write the reading does not support.
 *
 *   bun pr-medic/case.ts status  <pr> [--json]
 *   bun pr-medic/case.ts done    <pr> --comment-file <f>
 *   bun pr-medic/case.ts blocked <pr> --comment-file <f>
 *   bun pr-medic/case.ts handoff <pr> --comment-file <f>
 *   bun pr-medic/case.ts drop    <pr>
 *   bun pr-medic/case.ts handback <pr>
 *   bun pr-medic/case.ts wait    <pr> --on <n> --comment-file <f>
 *
 * - `status` writes nothing: the head, the base, the merge state, the red,
 *   cancelled and pending required checks, the medic pushes since the
 *   operator's last (`gate.ts`'s `medicPushes`, the count the cap is held to)
 *   and the claim.
 * - `done` is the green handover. It refuses unless every required check on
 *   the head is green, none is still running or was cancelled, and GitHub does
 *   not call the branch conflicting — "green, ready for you to merge" on a red
 *   head is the one comment worse than none. Then it comments and swaps `-wip` for
 *   `-done`. It never merges, enqueues or approves anything: nothing here can.
 * - `blocked` is the stuck path. The comment's first line must start
 *   `blocked:`, which is the line the dashboard reads. Then `-wip` → `-blocked`,
 *   which the gate reads as "never offer this pull request again" until a
 *   human lifts it.
 * - `handoff` is the red that is not the branch's: a confirmed flake or an
 *   open infrastructure incident, which is the ci-doctor's. It comments which
 *   case it is and drops `-wip`, and labels nothing — the pull request is left
 *   as the operator had it. The gate's own known-red reading keeps such a red
 *   from being handed over again; where it cannot, `status` reports the
 *   handoff already said on this head (`handed`), so the next iteration ends
 *   at once instead of saying it twice.
 * - `drop` removes this loop's `-wip` and nothing else, with no comment: for a
 *   pull request that was closed, merged or turned back into a draft under the
 *   medic, which is no longer the medic's to say anything on.
 * - `handback` is for an ADOPTED pull request — an unattended roster loop's
 *   red branch the gate claimed for this medic (#425) — whose owner is back.
 *   It says so once (`adoption.ts`'s `handbackComment`), drops `-wip`, labels
 *   nothing and pushes nothing, so the owner resumes its own branch.
 * - `wait` puts down a pull request that can only go on once another open one,
 *   `<n>`, has closed. It comments why, with a marker naming `<n>`
 *   (`waiting.ts`), and swaps `-wip` for `waits-on-pr`; `merge-rescue` stays
 *   on, since the pull request is still a medic's. It refuses an `<n>` that is
 *   not an open pull request, and one whose own waits lead back here: each
 *   would then wait for the other for good. It runs under the medics' claim
 *   lock, so two medics cannot close such a circle from both ends at once.
 *
 * Every other ending takes `waits-on-pr` off in the edit that drops `-wip`.
 *
 * `status` and `done` tell a cancelled build from a failed one the way the gate
 * does (`settledChecks`, #605): it stands `cancelled` when no other build
 * replaces it, and `pending` while one does.
 *
 * On a pull request its loop handed to the merge queue (`merge-rescue`,
 * `claims/merge-handoff.ts`), `done`, `blocked` and `drop` take that label off
 * too, so the hand-off sweep has it again: it enqueues a green head by itself.
 * `done` there refuses a head the queue has already given back, since nothing
 * would come of enqueueing it again. `handoff` leaves the label on, so a red
 * the doctor does not clear goes back to the loop that opened the PR.
 *
 * Every ending releases the ticket's claim lease the gate took when it
 * adopted a loop's pull request; an operator's pull request holds none.
 *
 * Each write is safe to run twice. A comment carries a marker naming the loop,
 * the verb and the head, and is not posted again for that head; a label
 * already swapped is left as it is.
 *
 * Exit: 0 done (or nothing to do), 1 git or gh could not be asked, 3 refused —
 * the reading does not support the write, or this loop is not a medic — 64 bad
 * usage, 75 GitHub throttled.
 *
 * felipearos/ralph#248
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { CancelProbe } from "../ci/ci-cancelled";
import { buildkiteCancelProbe } from "../ci/ci-queue-probe";
import { DEFAULT_QUEUED_LABEL } from "../ci/merge-wait";
import { enqueuedAt, markersOf } from "../claims/merge-handoff";
import { storePathFromGit, withStore, type MedicWait } from "../ci-doctor/store";
import { classifyRateLimit, RATE_LIMITED_EXIT } from "../frontier/github-rate-limit";
import { withClaimLock } from "../frontier/next-tasks";
import { MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL } from "../frontier/pull-requests";
import { projectRoot } from "../loop/paths";
import { PR_MEDIC_DEFAULTS, loadProjectConfig } from "../loop/project-config";
import { leasePathFromGit } from "../claims/claim-lease";
import { handbackComment, medicClaimLockPath, releaseAdoptedLease, said as saidOn, ticketOf } from "./adoption";
import { agentOwner, checksOf, conflicting, labelsOf, medicPushes, settledChecks, type ChecksRead, type OperatorPr } from "./gate";
import { newestWait, waitMarker, waitOn, type Wait } from "./waiting";

const PREFIX = "pr-medic/case";

export const REFUSED_EXIT = 3;
export const USAGE_EXIT = 64;

/** The marker a medic comment ends with, so a second run does not post it again. */
export const marker = (verb: "done" | "blocked" | "handoff" | "adopt" | "handback", loop: string, head: string): string =>
  `<!-- pr-medic:${verb} ${loop} ${head} -->`;

export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

export interface CaseDeps {
  gh(args: string[]): Ran;
  read(path: string): string;
  /** Release this run's claim lease on an adopted ticket. False when nothing was held. */
  releaseLease(issue: number): boolean;
  /** Was a red check's build only cancelled? Absent, a red stays red. */
  cancelled?: CancelProbe;
  /** Hold the lock the medics claim under, for the whole of `wait`. */
  withLock<T>(critical: () => Promise<T>): Promise<T>;
  nowMs(): number;
  /** Called once `blocked` is accepted, before its first write: a refused one never gets here. */
  accepted?(): void | Promise<void>;
  /** Keep what `wait` wrote in the store. A cache: its failure never fails the verb. */
  remember(pr: number, waiting: MedicWait): Promise<void>;
}

/** What the tool needs to know about the project, read once from its config. */
export interface CaseProject {
  repo: string;
  requiredChecks: readonly string[];
  maxPushes: number;
  /** The roster's pr-medic loops. */
  medics: readonly string[];
  /** Every roster loop: a branch under one's `<loop>/` prefix is that loop's, adopted. */
  loops: readonly string[];
}

/** One pull request, as `gh pr view --json $VIEW_FIELDS` returns it. */
export interface CaseView extends OperatorPr {
  state: string;
  baseRefName: string;
  comments?: { body?: string; createdAt?: string; viewerDidAuthor?: boolean }[];
}

export const VIEW_FIELDS =
  "number,state,isDraft,headRefName,headRefOid,baseRefName,mergeStateStatus,labels,statusCheckRollup,commits,comments";

/** Where the pull request stands: the first of these that holds. */
export type Standing = "closed" | "draft" | "conflicting" | "red" | "cancelled" | "pending" | "green";

export interface Reading {
  pr: number;
  state: string;
  draft: boolean;
  branch: string;
  base: string;
  head: string;
  merge: string;
  red: string[];
  /** Builds that were cancelled with nothing failed and nothing replacing them: `build 5953`. */
  cancelled: string[];
  pending: string[];
  pushes: number;
  maxPushes: number;
  /** This loop's own labels on the pull request: `-wip`, `-blocked`, `-done`. */
  claim: string[];
  /** Whether this loop already handed this head's red to the doctor (`handoff`). */
  handed: boolean;
  /** The pull request this head was last put down to wait for (`wait`), whether or not it still waits. */
  waited: number | null;
  standing: Standing;
}

/** The pull request read against the project's required checks and push cap. Pure. */
export function reading(
  view: CaseView,
  project: CaseProject,
  loop: string,
  checks: ChecksRead = checksOf(view, project.requiredChecks),
): Reading {
  const { red, pending, cancelled } = checks;
  const labels = labelsOf(view);
  const wait = newestWait(view.comments);
  const standing: Standing =
    view.state !== "OPEN"
      ? "closed"
      : view.isDraft
        ? "draft"
        : conflicting(view)
          ? "conflicting"
          : red.length > 0
            ? "red"
            : cancelled.length > 0
              ? "cancelled"
              : pending.length > 0
                ? "pending"
                : "green";
  return {
    pr: view.number,
    state: view.state,
    draft: view.isDraft,
    branch: view.headRefName,
    base: view.baseRefName,
    head: view.headRefOid,
    merge: view.mergeStateStatus ?? "UNKNOWN",
    red,
    cancelled,
    pending,
    pushes: medicPushes(view),
    maxPushes: project.maxPushes,
    claim: ["wip", "blocked", "done"].map((suffix) => `${loop}-${suffix}`).filter((label) => labels.includes(label)),
    handed: (view.comments ?? []).some((comment) => (comment.body ?? "").includes(marker("handoff", loop, view.headRefOid))),
    waited: wait?.head === view.headRefOid ? wait.on : null,
    standing,
  };
}

const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.join(", "));

/** The human-readable `status`, one fact a line. */
export function statusLines(r: Reading): string[] {
  return [
    `${PREFIX}: #${r.pr} is ${r.standing} — ${r.branch} onto ${r.base}`,
    `  head:    ${r.head}`,
    `  merge:   ${r.merge}`,
    `  red:     ${list(r.red)}`,
    ...(r.cancelled.length > 0 ? [`  cancelled: ${list(r.cancelled)}`] : []),
    `  pending: ${list(r.pending)}`,
    `  pushes:  ${r.pushes} of ${r.maxPushes} medic pushes since the operator's last`,
    `  claim:   ${list(r.claim)}`,
    `  handed:  ${r.handed ? "yes — this head's red was already handed to the ci-doctor" : "no"}`,
    ...(r.waited === null ? [] : [`  waited:  #${r.waited} — this head was put down until it closed`]),
  ];
}

export type Verb = "status" | "done" | "blocked" | "handoff" | "drop" | "handback" | "wait";

export interface CaseRequest {
  verb: Verb;
  pr: number;
  loop: string;
  /** The comment's body, for `done`, `blocked`, `handoff` and `wait`. */
  comment?: string;
  /** The pull request to wait for, for `wait`. */
  on?: number;
  json?: boolean;
}

export interface Verdict {
  exit: number;
  lines: string[];
}

/** Every reason the reading does not support `verb`. Empty means it does. */
export function refusals(
  verb: Exclude<Verb, "status">,
  r: Reading,
  loop: string,
  comment: string | undefined,
  owner: string | null = null,
  handedBack = false,
): string[] {
  const problems: string[] = [];
  const holds = r.claim.includes(`${loop}-wip`);
  if (verb === "drop") return problems;
  if (r.standing === "closed") problems.push(`it is ${r.state.toLowerCase()}; drop the claim instead — nothing more is said on it`);
  if (r.standing === "draft") problems.push("it is a draft, which the medic never touches; drop the claim instead");
  if (verb === "done") {
    if (r.standing === "conflicting") problems.push("GitHub calls the branch conflicting (DIRTY), so it is not ready to merge");
    if (r.red.length > 0) problems.push(`required checks are red on ${r.head.slice(0, 12)}: ${r.red.join(", ")}`);
    if (r.cancelled.length > 0) {
      problems.push(`required checks were cancelled on ${r.head.slice(0, 12)}, and no other build replaces them: ${r.cancelled.join(", ")}`);
    }
    if (r.pending.length > 0) problems.push(`required checks are still running on ${r.head.slice(0, 12)}: ${r.pending.join(", ")}`);
  }
  if (verb === "blocked" && !(comment ?? "").trimStart().startsWith("blocked:")) {
    problems.push("the comment's first line must start `blocked:` — it is the line the dashboard reads");
  }
  if (verb === "handback" && owner === null) {
    problems.push(`${r.branch} is no roster loop's branch, so there is no owner to hand it back to`);
  }
  const released = verb === "handoff" ? r.handed : verb === "handback" ? handedBack : r.claim.includes(`${loop}-${verb}`);
  if (!holds && !released) {
    problems.push(`it carries no ${loop}-wip, so it is not this loop's claim to release`);
  }
  return problems;
}

function throttledOrThrow(ran: Ran, what: string): Verdict {
  const message = `${ran.stderr}\n${ran.stdout}`.trim();
  if (classifyRateLimit(message) !== null) return { exit: RATE_LIMITED_EXIT, lines: [`${PREFIX}: GitHub throttled ${what}: ${message}`] };
  throw new Error(`${what} failed: ${message || `exit ${ran.status}`}`);
}

/** What `wait` reads of the other pull requests: enough to tell where each one's own wait leads. */
const HOP_FIELDS = "number,state,isDraft,headRefName,headRefOid,labels,comments";

/** How many standing waits are followed before the chain is refused as too long to vouch for. */
const MAX_WAITS_FOLLOWED = 5;

type Hop = Pick<CaseView, "number" | "state" | "isDraft" | "headRefName" | "headRefOid" | "labels" | "comments">;

/**
 * Why `pr` may not wait on `on`, null when it may, or the verdict of a
 * throttled read. Throws when `on` itself could not be read, which says
 * nothing about it.
 */
function unwaitable(deps: CaseDeps, repo: string, pr: number, on: number): string | Verdict | null {
  const ask = (number: number): Ran => deps.gh(["pr", "view", String(number), "--repo", repo, "--json", HOP_FIELDS]);
  const first = ask(on);
  if (first.status !== 0) {
    if (/Could not resolve to a PullRequest/i.test(`${first.stderr}\n${first.stdout}`)) return `#${on} is not a pull request`;
    return throttledOrThrow(first, `reading #${on}`);
  }
  let hop = JSON.parse(first.stdout) as Hop;
  if (hop.state !== "OPEN") return `#${on} is ${hop.state.toLowerCase()}, so there is nothing to wait for`;
  for (let followed = 1; ; followed += 1) {
    const next = waitOn(labelsOf(hop), newestWait(hop.comments), hop.headRefOid);
    if (next === null) return null;
    if (next === pr) return `#${hop.number} already waits on #${pr}, so the two would wait for each other for good`;
    const ran = ask(next);
    let read: Hop;
    try {
      if (ran.status !== 0) return throttledOrThrow(ran, `reading #${next}`);
      read = JSON.parse(ran.stdout) as Hop;
    } catch (error) {
      // Refused rather than let through: a circle nobody saw is a wait nobody ends.
      return `#${hop.number} waits on #${next}, which could not be read: ${(error as Error).message}`;
    }
    // The wait on a closed pull request is over, so the chain ends here.
    if (read.state !== "OPEN") return null;
    if (followed > MAX_WAITS_FOLLOWED) return `more than ${MAX_WAITS_FOLLOWED} waits stand behind #${on}, too many to rule out a circle`;
    hop = read;
  }
}

/**
 * Whether an ending lost this loop's claim without gaining `label`: `gh` sends
 * the two as two writes. `said` is that this loop's marker for the ending is on
 * this head, which is what tells it from a claim that was never this loop's; a
 * label of any medic's says the case has moved on since.
 */
export const halfWritten = (said: boolean, labels: readonly string[], label: string, medics: readonly string[]): boolean =>
  said &&
  !labels.includes(label) &&
  !medics.some((medic) => ["wip", "blocked", "done"].some((suffix) => labels.includes(`${medic}-${suffix}`)));

/** The same for `blocked`. A wait written since is somebody having taken the case on. */
export const halfBlocked = (view: Pick<CaseView, "comments" | "headRefOid" | "labels">, project: CaseProject, loop: string): boolean => {
  const labels = labelsOf(view as CaseView);
  // Only this login's word counts: anybody can paste a marker.
  const own = (view.comments ?? []).filter((comment) => comment.viewerDidAuthor !== false);
  const said = saidOn(own, marker("blocked", loop, view.headRefOid));
  return !labels.includes(WAITS_ON_PR_LABEL) && halfWritten(said, labels, `${loop}-blocked`, project.medics);
};

/** `wait`, whole. The caller holds the medics' claim lock. */
async function putDown(deps: CaseDeps, project: CaseProject, request: CaseRequest, on: number): Promise<Verdict> {
  const { loop, pr } = request;
  const view = deps.gh(["pr", "view", String(pr), "--repo", project.repo, "--json", VIEW_FIELDS]);
  if (view.status !== 0) return throttledOrThrow(view, `reading #${pr}`);
  const pulled = JSON.parse(view.stdout) as CaseView;
  const r = reading(pulled, project, loop);
  const newest = newestWait(pulled.comments);
  const mine = newest !== null && newest.loop === loop && newest.head === r.head ? newest : null;
  const wip = `${loop}-wip`;

  const owner = agentOwner(r.branch, project.loops);
  const ticket = owner === null ? null : ticketOf(r.branch, owner);
  const release = (): string => (ticket !== null && deps.releaseLease(ticket) ? `; lease on #${ticket} released` : "");

  // An earlier run got as far as the labels. Asked before any refusal: by now
  // the other pull request may have closed, and the lease must go all the same.
  if (mine !== null && labelsOf(pulled).includes(WAITS_ON_PR_LABEL) && !r.claim.includes(wip)) {
    return { exit: 0, lines: [`${PREFIX}: #${pr} already waits on #${mine.on}${release()}.`] };
  }

  const half = halfWritten(mine !== null && mine.on === on, labelsOf(pulled), WAITS_ON_PR_LABEL, project.medics);

  const problems = refusals("wait", half ? { ...r, claim: [wip] } : r, loop, request.comment);
  if (on === pr) problems.push("a pull request cannot wait on itself");
  if (problems.length === 0) {
    const why = unwaitable(deps, project.repo, pr, on);
    if (typeof why === "string") problems.push(why);
    else if (why !== null) return why;
  }
  if (problems.length > 0) {
    return { exit: REFUSED_EXIT, lines: [`${PREFIX}: refused wait on #${pr}:`, ...problems.map((problem) => `  - ${problem}`)] };
  }

  // Created rather than assumed, and an existing label's refusal ignored: if
  // it is truly missing the edit below fails and says so.
  deps.gh(["label", "create", WAITS_ON_PR_LABEL, "--repo", project.repo, "--color", "FBCA04", "--description", "A pr-medic put it down until another pull request closes"]);

  // The comment before the labels, as for the other endings: the label alone
  // would not say what is waited for.
  const said = mine !== null && mine.on === on;
  let wait: Wait;
  if (said) {
    wait = mine;
  } else {
    const nowMs = deps.nowMs();
    wait = { mark: waitMarker(loop, r.head, on, nowMs), loop, head: r.head, on, atMs: nowMs };
    const body = `${(request.comment ?? "").trimEnd()}\n\n${wait.mark}\n`;
    const commented = deps.gh(["pr", "comment", String(pr), "--repo", project.repo, "--body", body]);
    if (commented.status !== 0) return throttledOrThrow(commented, `commenting on #${pr}`);
  }
  // One edit, so a run that dies does not leave the pull request free for a
  // medic to claim, nor with a claim nobody works.
  const drop = r.claim.includes(wip) ? ["--remove-label", wip] : [];
  const edited = deps.gh(["pr", "edit", String(pr), "--repo", project.repo, "--add-label", WAITS_ON_PR_LABEL, ...drop]);
  if (edited.status !== 0) return throttledOrThrow(edited, `labelling #${pr} ${WAITS_ON_PR_LABEL}`);
  try {
    await deps.remember(pr, { head: r.head, wait });
  } catch {
    // The label and the comment are the record; the gate reads them again.
  }
  return {
    exit: 0,
    lines: [`${PREFIX}: #${pr} waits on #${on} at ${r.head.slice(0, 12)}; ${wip} dropped${said ? " (its comment was already there)" : ""}${release()}.`],
  };
}

/** The whole tool. Rejects only when gh could not be asked at all. */
export async function run(deps: CaseDeps, project: CaseProject, request: CaseRequest): Promise<Verdict> {
  const { loop, pr } = request;
  if (!project.medics.includes(loop)) {
    return {
      exit: REFUSED_EXIT,
      lines: [`${PREFIX}: '${loop}' is not a pr-medic on this project's roster (${project.medics.length === 0 ? "it has none" : project.medics.join(", ")})`],
    };
  }
  if (request.verb === "wait") {
    const { on } = request;
    if (on === undefined) return { exit: USAGE_EXIT, lines: [`${PREFIX}: wait needs --on <n>, the pull request to wait for`] };
    // The first read too: a claim or another medic's wait between it and the
    // writes would make them answer a pull request that has moved on.
    return deps.withLock(() => putDown(deps, project, request, on));
  }
  const view = deps.gh(["pr", "view", String(pr), "--repo", project.repo, "--json", VIEW_FIELDS]);
  if (view.status !== 0) return throttledOrThrow(view, `reading #${pr}`);
  const pulled = JSON.parse(view.stdout) as CaseView;
  // Only these two read what CI says; the other verbs must not wait on Buildkite.
  const readsChecks = request.verb === "status" || request.verb === "done";
  const r = reading(pulled, project, loop, await settledChecks(pulled, project.requiredChecks, readsChecks ? deps.cancelled : undefined));

  if (request.verb === "status") {
    return { exit: 0, lines: request.json === true ? [JSON.stringify(r)] : statusLines(r) };
  }

  const verb = request.verb;
  const owner = agentOwner(r.branch, project.loops);
  const handedBack = saidOn(pulled.comments, marker("handback", loop, r.head));
  const half = verb === "blocked" && halfBlocked(pulled, project, loop);
  const problems = refusals(verb, half ? { ...r, claim: [`${loop}-wip`] } : r, loop, request.comment, owner, handedBack);
  const labels = labelsOf(pulled);
  const rescue = labels.includes(MERGE_RESCUE_LABEL);
  if (verb === "done" && rescue && !labels.includes(DEFAULT_QUEUED_LABEL) && enqueuedAt(markersOf(pulled.comments), r.head) !== null) {
    problems.push(`the merge queue already gave ${r.head.slice(0, 12)} back, so releasing it changes nothing: push a fix, a rebase or an empty commit first`);
  }
  const unrescue = rescue ? ["--remove-label", MERGE_RESCUE_LABEL] : [];
  // A medic that ends the case ends the wait an earlier claim left on it.
  const unwait = labels.includes(WAITS_ON_PR_LABEL) ? ["--remove-label", WAITS_ON_PR_LABEL] : [];
  if (problems.length > 0) {
    return { exit: REFUSED_EXIT, lines: [`${PREFIX}: refused ${verb} on #${pr}:`, ...problems.map((problem) => `  - ${problem}`)] };
  }

  // Only once the labels say the case is over: a write that failed leaves
  // the claim, and the lease that fences the ticket, held for the next run.
  const ticket = owner === null ? null : ticketOf(r.branch, owner);
  const release = (): string => (ticket !== null && deps.releaseLease(ticket) ? `; lease on #${ticket} released` : "");

  const wip = `${loop}-wip`;
  if (verb === "drop") {
    if (!r.claim.includes(wip)) return { exit: 0, lines: [`${PREFIX}: nothing to drop — #${pr} carries no ${wip}${release()}.`] };
    const edited = deps.gh(["pr", "edit", String(pr), "--repo", project.repo, "--remove-label", wip, ...unrescue, ...unwait]);
    if (edited.status !== 0) return throttledOrThrow(edited, `removing ${wip} from #${pr}`);
    return { exit: 0, lines: [`${PREFIX}: dropped ${wip} from #${pr}${release()}.`] };
  }

  if (verb === "handback") {
    // `refusals` refused a branch with no owner, so `owner` is set here.
    const back = owner ?? "its owner";
    if (!handedBack) {
      const body = `${handbackComment({ medic: loop, owner: back, head: r.head })}\n`;
      const commented = deps.gh(["pr", "comment", String(pr), "--repo", project.repo, "--body", body]);
      if (commented.status !== 0) return throttledOrThrow(commented, `commenting on #${pr}`);
    }
    if (r.claim.includes(wip)) {
      const edited = deps.gh(["pr", "edit", String(pr), "--repo", project.repo, "--remove-label", wip, ...unwait]);
      if (edited.status !== 0) return throttledOrThrow(edited, `removing ${wip} from #${pr}`);
    }
    return {
      exit: 0,
      lines: [`${PREFIX}: #${pr} handed back to ${back} at ${r.head.slice(0, 12)}; ${wip} dropped${handedBack ? " (its comment was already there)" : ""}${release()}.`],
    };
  }

  if (verb === "blocked") await deps.accepted?.();

  // The comment first, then the labels: a run that stops between the two
  // leaves the claim held, so the next iteration resumes it and this command
  // finishes the swap without saying it twice.
  const mark = marker(verb, loop, r.head);
  const said = (pulled.comments ?? []).some((comment) => (comment.body ?? "").includes(mark));
  if (!said) {
    const body = `${(request.comment ?? "").trimEnd()}\n\n${mark}\n`;
    const commented = deps.gh(["pr", "comment", String(pr), "--repo", project.repo, "--body", body]);
    if (commented.status !== 0) return throttledOrThrow(commented, `commenting on #${pr}`);
  }
  if (verb === "handoff") {
    if (r.claim.includes(wip)) {
      const edited = deps.gh(["pr", "edit", String(pr), "--repo", project.repo, "--remove-label", wip, ...unwait]);
      if (edited.status !== 0) return throttledOrThrow(edited, `removing ${wip} from #${pr}`);
    }
    return {
      exit: 0,
      lines: [`${PREFIX}: #${pr}'s red at ${r.head.slice(0, 12)} handed to the ci-doctor; ${wip} dropped${said ? " (its comment was already there)" : ""}${release()}.`],
    };
  }
  const target = `${loop}-${verb}`;
  if (r.claim.includes(wip) || !r.claim.includes(target)) {
    const args = ["pr", "edit", String(pr), "--repo", project.repo, "--add-label", target];
    if (r.claim.includes(wip)) args.push("--remove-label", wip);
    args.push(...unrescue, ...unwait);
    const edited = deps.gh(args);
    if (edited.status !== 0) return throttledOrThrow(edited, `labelling #${pr} ${target}`);
  }
  return {
    exit: 0,
    lines: [`${PREFIX}: #${pr} released to ${target} at ${r.head.slice(0, 12)}${said ? " (its comment was already there)" : ""}${release()}.`],
  };
}

/** The project as this tool reads it. */
export function caseProject(root: string): CaseProject {
  const config = loadProjectConfig(root);
  return {
    repo: config.repo,
    requiredChecks: config.requiredChecks,
    maxPushes: config.prMedic?.maxPushes ?? PR_MEDIC_DEFAULTS.maxPushes,
    medics: config.roster.filter((entry) => entry.role === "pr-medic").map((entry) => entry.name),
    loops: config.roster.map((entry) => entry.name),
  };
}

const USAGE = [
  "usage: bun pr-medic/case.ts status  <pr> [--json]",
  "       bun pr-medic/case.ts done    <pr> --comment-file <f>",
  "       bun pr-medic/case.ts blocked <pr> --comment-file <f>",
  "       bun pr-medic/case.ts handoff <pr> --comment-file <f>",
  "       bun pr-medic/case.ts drop    <pr>",
  "       bun pr-medic/case.ts handback <pr>",
  "       bun pr-medic/case.ts wait    <pr> --on <n> --comment-file <f>",
].join("\n");

export function parseArgs(argv: readonly string[]): { verb: Verb; pr: number; commentFile: string | null; json: boolean; on?: number } | null {
  const [verb, ...rest] = argv;
  if (verb !== "status" && verb !== "done" && verb !== "blocked" && verb !== "handoff" && verb !== "drop" && verb !== "handback" && verb !== "wait") return null;
  let pr: number | null = null;
  let commentFile: string | null = null;
  let json = false;
  let on: number | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === "--comment-file" && rest[index + 1] !== undefined) {
      commentFile = rest[index + 1] as string;
      index += 1;
    } else if (arg === "--on" && verb === "wait" && on === undefined && /^[1-9]\d*$/.test(rest[index + 1] ?? "")) {
      on = Number(rest[index + 1]);
      index += 1;
    } else if (arg === "--json" && verb === "status") {
      json = true;
    } else if (/^[1-9]\d*$/.test(arg) && pr === null) {
      pr = Number(arg);
    } else {
      return null;
    }
  }
  if (pr === null) return null;
  const needsComment = verb === "done" || verb === "blocked" || verb === "handoff" || verb === "wait";
  if (needsComment !== (commentFile !== null)) return null;
  if (verb === "wait" && on === undefined) return null;
  return { verb, pr, commentFile, json, ...(on === undefined ? {} : { on }) };
}

export function liveDeps(cwd: string, env: NodeJS.ProcessEnv = process.env): CaseDeps {
  return {
    gh: (args) => {
      const out = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
      return { status: out.status ?? 1, stdout: out.stdout ?? "", stderr: out.stderr ?? (out.error?.message ?? "") };
    },
    read: (path) => readFileSync(path, "utf8"),
    cancelled: buildkiteCancelProbe(env),
    withLock: (critical) => {
      const lockPath = medicClaimLockPath(projectRoot(cwd, env));
      mkdirSync(dirname(lockPath), { recursive: true });
      return withClaimLock(lockPath, critical);
    },
    nowMs: () => Date.now(),
    remember: (pr, waiting) =>
      withStore(storePathFromGit(projectRoot(cwd, env)), (store) => {
        store.medicWaits = { ...store.medicWaits, [String(pr)]: waiting };
      }),
    releaseLease: (issue) => {
      const run = env.RALPH_RUN_ID?.trim() ?? "";
      const loop = env.RALPH_LOOP_NAME?.trim() ?? "";
      if (run === "" || loop === "") return false;
      try {
        // A failed release is not this tool's to retry: the gate's record of
        // the adoption outlives the `-wip` this ending removed, and the gate
        // releases again on its next poll.
        return releaseAdoptedLease(leasePathFromGit(cwd), issue, { run, loop }) === "released";
      } catch {
        return false;
      }
    },
  };
}

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  deps?: CaseDeps,
): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return USAGE_EXIT;
  }
  const loop = env.RALPH_LOOP_NAME?.trim() ?? "";
  const live = deps ?? liveDeps(cwd, env);
  try {
    let comment: string | undefined;
    if (args.commentFile !== null) {
      comment = live.read(args.commentFile);
      if (comment.trim() === "") {
        console.error(`${PREFIX}: ${args.commentFile} is empty; the comment is the whole value of the release`);
        return USAGE_EXIT;
      }
    }
    const verdict = await run(live, caseProject(projectRoot(cwd, env)), { verb: args.verb, pr: args.pr, loop, comment, json: args.json, on: args.on });
    (verdict.exit === 0 ? console.log : console.error)(verdict.lines.join("\n"));
    return verdict.exit;
  } catch (error) {
    console.error(`${PREFIX}: ${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
