#!/usr/bin/env bun
/**
 * The pr-medic's intake gate — block until one of the operator's pull requests
 * is red, ready and the medic's to take, then claim it and hand it over.
 *
 * Same contract as `frontier/frontier-gate.ts` and `ci-doctor/gate.ts`, and for their
 * reason: a supervisor that spawns an iteration to be told every operator PR is
 * green, a draft or somebody else's burns a whole fresh-context turn. So this
 * file answers the question without a model, and hands over at most one PR.
 *
 * **A PR is a case** (felipearos/ralph#246) when all of these hold:
 *
 * - it is open, not a draft, and its head branch matches `prMedic.branches`;
 * - its head branch is under no roster loop's `<loop>/` prefix — an agent's
 *   pull request is that loop's to shepherd — unless that loop is unattended
 *   (#425): then its red or conflicting PR is adopted, glob or not, under the
 *   exclusions below, and handed back once the loop returns;
 * - a required check on its head commit is red, or its build was cancelled and
 *   no other build replaces it (#605), or GitHub says the PR conflicts
 *   (`mergeStateStatus` `DIRTY`);
 * - its head commit is older than `prMedic.quietMinutes` — the operator is
 *   probably still pushing to a younger one;
 * - no medic has labelled it `<loop>-blocked`, and no OTHER medic holds
 *   `<loop>-wip` on it;
 * - the medic's pushes since the operator's last one are below
 *   `prMedic.maxPushes`: commits carrying a `Pr-Medic: <loop>` trailer, counted
 *   back from the head to the newest commit without one;
 * - it does not wait on another pull request: `waits-on-pr` with a marker for
 *   this head (`waiting.ts`) keeps every medic off it until the one it names has
 *   closed or its own head moves. An unread marker counts as a wait. Once the
 *   wait is over the push cap does not hold it back, so that an iteration can
 *   end it `blocked`; without that, nobody would. The claim takes the label off.
 *
 * The oldest such PR is claimed by adding this loop's `-wip` label to it,
 * under a machine-wide lock and after re-reading its labels and head right
 * before the write — the frontier's claim discipline, applied to a PR. The
 * labels are re-read AFTER the write as well, and a claim that finds another
 * medic's `-wip` beside its own takes its own back: two medics on two machines
 * share no lock, and the post-write read is what keeps them from both working
 * one branch. A PR this loop already holds is resumed without a second claim.
 *
 * The hand-over is the case line, `operator PR #<n> on <branch> — <reason>`,
 * and the same work as fields in the outcome file: `watch_pr`, `intake.pr` and
 * `intake.reason` (`red: <checks>` or `cancelled: build <n>`, `conflicting`, or
 * a conflict with a red), which `ralph.sh` exports as `RALPH_INTAKE_PR` and
 * `RALPH_INTAKE_REASON` without parsing a reason whose check names may carry
 * dashes and colons of their own. A PR red only on a confirmed flake or an
 * open infra incident (`pr-medic/known-red.ts`) is not handed over at all: it
 * gets the doctor's capped re-run once per head commit
 * (`ci-doctor/retry.ts`'s `retryHead`, on the doctor's own daily cap), and
 * then the gate waits — that red is the doctor's.
 *
 * Bounded the doctor's way: every `gh` call is charged to this loop's ledger in
 * the ci-health store (`ci-doctor/gh-budget.ts`, twelve an hour), the PR list
 * is one cached read on a ten-minute cadence, and a throttled or unreadable
 * read starts no iteration. What a waiting pull request waits for is remembered
 * in the store, shared by the host's medics; it is read from GitHub only right
 * after a list read, and only with a call to spare beyond one adoption and the
 * hour's remaining list reads (`spareRead`), which is about one read an hour. A
 * read that fails or cannot be paid for leaves the pull request waiting.
 *
 * The wait is the gate runner's (`loop/gate-runner.ts`, #315/#321): it owns
 * the waiting line, the control and supervisor checks, the secret re-read
 * hand-back and the outcome file. This file keeps only its poll: the read
 * cache, the retry lines and the jittered or throttled wait it names.
 *
 * Usage:
 *   pr-medic/gate.ts <poll-seconds>     wait until a PR is claimed, then exit 0
 *   pr-medic/gate.ts --once             one poll, claim included; 0 work, 1 none
 *   pr-medic/gate.ts --once --dry-run   the verdict only: no claim, no retry
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { matchesGlob } from "../executor-guard/diff-guard";
import { classifyRateLimit, unreadOf } from "../frontier/github-rate-limit";
import { UNNAMED_SOURCE, type Unread } from "../loop/gate-blind";
import { withClaimLock } from "../frontier/next-tasks";
import { gateMain, projectHeld, realWorld, type GateDefinition, type PollAnswer, type PollContext, type WorkFields } from "../loop/gate-runner";
import { projectRoot } from "../loop/paths";
import { PR_MEDIC_DEFAULTS, loadProjectConfig, type ProjectConfig } from "../loop/project-config";
import { judgeChecks, parseCheck, relevantChecks, type Check } from "../ci/check-reading";
import type { CancelProbe } from "../ci/ci-cancelled";
import { buildkiteCancelProbe } from "../ci/ci-queue-probe";
import { MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL, WAITS_ON_PR_LABEL } from "../frontier/pull-requests";
import { roleDescriptor } from "../roles/roles";
import { retryDepsFrom } from "../ci-doctor/retry-wiring";
import { jittered, throttleWaitSeconds } from "../ci-doctor/wait-policy";
import { ghRunner, type Gh, type Ran } from "../ci-doctor/gh";
import { affordable, due, ledgerAt, ledgerOf, remaining, spend, type Cadence } from "../ci-doctor/gh-budget";
import { headRetried, retryHead, type HeadRetryResult, type HeadTarget } from "../ci-doctor/retry";
import { readStore, storePathFromGit, withStore, type CiHealthStore, type GhLedger, type MedicWait } from "../ci-doctor/store";
import { spawnSweep } from "../claims/merge-handoff";
import { leaseBlocksClaim, leasePathFromGit, leaseStatus, readLeaseStore } from "../claims/claim-lease";
import type { UnattendedLoop } from "../loop/loop-state";
import {
  adoptComment,
  adoptIdentityFrom,
  adoptionMarker,
  liveUnattendedRunner,
  medicClaimLockPath,
  pickOrphan,
  readUnattended,
  releaseAdoptedLease,
  rescueComment,
  said,
  takeAdoptedLease,
  ticketOf,
  type AdoptIdentity,
  type AdoptResult,
  type Unattended,
} from "./adoption";
import { knownDepsFrom, readKnownRed, type KnownVerdict, type PrHead } from "./known-red";
import { newestWait, waitOn } from "./waiting";

/**
 * The one standing read, `gh pr list` with everything the decision needs.
 * Ten minutes, not the doctor's fifteen and not every poll: at the 300-second
 * poll a read per poll is the whole twelve-an-hour allowance, which would
 * leave nothing for a claim. A stale list is safe because the claim re-reads
 * the one PR it is about to take.
 */
export const OPERATOR_PRS: Cadence = { key: "operator-prs", everySeconds: 600 };

/**
 * How many open pull requests one list reads. Not `100`: `PR_FIELDS` carries
 * `commits`, which `gh` expands to 100 commits with up to 100 authors each, and
 * GitHub's GraphQL refuses a query that MAY touch more than 500,000 nodes — so
 * 100 pull requests (1,000,000) failed every time against the real API, and
 * the gate reported "the open pull requests could not be read" (2026-10-07,
 * the first `--once` on loggd). 40 is 400,000; loggd keeps about ten open.
 */
export const PR_LIST_LIMIT = 40;

/** The most `gh` calls one claim makes: the re-read, the write, the read-back, a take-back. */
export const CLAIM_CALLS = 4;

/**
 * May a wait be read now? Only while the hour still pays, after this call, for
 * one adoption and every list read left in it: a wait learnt late costs an
 * hour, and a list or a claim not made costs every other pull request.
 */
export function spareRead(ledger: GhLedger, nowMs: number): boolean {
  const hourLeftMs = Date.parse(ledger.hourStart) + 3_600_000 - nowMs;
  // The list was just read, and one due as the hour ends is the next hour's.
  const lists = Math.max(0, Math.ceil(hourLeftMs / (OPERATOR_PRS.everySeconds * 1000)) - 1);
  return remaining(ledger, nowMs) - 1 >= CLAIM_CALLS + 1 + lists;
}

export const PR_FIELDS = "number,isDraft,headRefName,headRefOid,mergeStateStatus,labels,statusCheckRollup,commits";

/**
 * The trailer a medic commit carries. The push fence (felipearos/ralph#247)
 * writes it; this gate only counts it. Any medic's, not only this loop's: the
 * cap is per pull request, and two medics taking turns must not get three
 * pushes each.
 */
export const MEDIC_TRAILER = /^Pr-Medic:[ \t]*\S/im;

export interface PrCommit {
  oid?: string;
  committedDate?: string;
  messageHeadline?: string;
  messageBody?: string;
}

/** One open pull request, as `gh pr list --json $PR_FIELDS` returns it. */
export interface OperatorPr {
  number: number;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  mergeStateStatus?: string;
  labels?: { name: string }[];
  statusCheckRollup?: unknown[];
  commits?: PrCommit[];
}

/** What the decision is judged against: the config and the roster, read once. */
export interface Rules {
  loop: string;
  /** Every roster loop's name — the `<loop>/` prefixes no medic may touch. */
  loops: readonly string[];
  /** The roster's pr-medic loops, this one included, in roster order. */
  medics: readonly string[];
  branches: readonly string[];
  quietMinutes: number;
  maxPushes: number;
  requiredChecks: readonly string[];
  /**
   * The project hands pull requests to the merge queue (`mergeHandoff`). Off,
   * a `merge-rescue` left behind means nothing: the owner shepherds the pull
   * request again, and a medic beside it would be two loops on one branch.
   */
  rescues: boolean;
}

/**
 * The rules out of a loaded config. `branches` has no default and the config
 * refuses a rostered medic without one, so an empty list here is a project
 * with no medic, and matches nothing.
 */
export function rulesFrom(config: ProjectConfig, loop: string, env: Record<string, string | undefined> = {}): Rules {
  return {
    loop,
    loops: config.roster.map((entry) => entry.name),
    medics: config.roster.filter((entry) => entry.role === "pr-medic").map((entry) => entry.name),
    branches: config.prMedic?.branches ?? [],
    quietMinutes: config.prMedic?.quietMinutes ?? PR_MEDIC_DEFAULTS.quietMinutes,
    maxPushes: config.prMedic?.maxPushes ?? PR_MEDIC_DEFAULTS.maxPushes,
    requiredChecks: config.requiredChecks,
    // Both: the file is what the owner goes by after a restart, and the export
    // is what this medic's prompt was rendered with. A medic not yet restarted
    // has no word on rescues in its prompt, so it takes none.
    rescues: config.mergeHandoff !== undefined && (env.RALPH_MERGE_HANDOFF_MAX ?? "") !== "",
  };
}

/* --------------------------------------------------------------------------
 * The pure reading of one pull request.
 * ----------------------------------------------------------------------- */

export const labelsOf = (pr: OperatorPr): string[] =>
  (pr.labels ?? []).map((label) => label?.name).filter((name): name is string => typeof name === "string");

/** The roster loop whose `<loop>/` branches this is, or null. */
export const agentOwner = (branch: string, loops: readonly string[]): string | null =>
  loops.find((loop) => branch.startsWith(`${loop}/`)) ?? null;

/**
 * Does a `prMedic.branches` glob match this branch? The executor guard's
 * matcher, because the config validates the globs in that dialect
 * (`loop/project-config.ts`'s `segmentGlob` is pinned to it) and the push fence
 * matches with it too: a gate that read a glob one way and a fence another
 * would hand the fence a PR it then refuses.
 */
export const operatorBranch = (branch: string, globs: readonly string[]): boolean =>
  globs.some((glob) => matchesGlob(glob, branch));

/** What the head's required checks say, by name; `cancelled` names builds (`build 5953`). */
export interface ChecksRead {
  red: string[];
  pending: string[];
  /** The builds behind the failed checks, when all were only cancelled and nothing replaces them. */
  cancelled: string[];
}

const reportedChecks = (pr: OperatorPr): Check[] =>
  (pr.statusCheckRollup ?? []).map(parseCheck).filter((check): check is Check => check !== null);

/**
 * The required checks on the head commit that are red, and the ones that have
 * not finished. `ci/check-reading.ts`'s reading, so a PR this gate calls red is
 * one `AWAIT_PR … ci` would call red: a required check that has not reported
 * yet is pending, and with no `requiredChecks` every check counts. GitHub alone
 * cannot tell a cancelled build from a failed one; `settledChecks` asks.
 */
export function checksOf(pr: OperatorPr, required: readonly string[]): ChecksRead {
  const relevant = relevantChecks(reportedChecks(pr), required);
  const names = (state: Check["state"]): string[] => [
    ...new Set(relevant.filter((check) => check.state === state).map((check) => check.name)),
  ];
  return { red: names("fail"), pending: names("pending"), cancelled: [] };
}

/** The failed reports of a required check with the build each links to, one string a report. */
const failedReports = (pr: OperatorPr, required: readonly string[]): string[] =>
  reportedChecks(pr)
    .filter((check) => check.state === "fail" && (required.length === 0 || required.includes(check.name)))
    .map((check) => `${check.name} ${check.url}`);

export const conflicting = (pr: OperatorPr): boolean => pr.mergeStateStatus === "DIRTY";

/**
 * `checksOf`, with a red that is only a cancelled build told apart (#605): the
 * check is pending while another build replaces it, and `cancelled` when none
 * does. Without a probe, or when it cannot tell, a red stays red. A conflict is
 * the medic's whatever CI says, so it is not worth a read.
 */
export async function settledChecks(pr: OperatorPr, required: readonly string[], probe?: CancelProbe): Promise<ChecksRead> {
  const seen = checksOf(pr, required);
  if (probe === undefined || conflicting(pr) || seen.red.length === 0) return seen;
  // The red names, not the project's list: `judgeChecks` asks nothing while a
  // judged check is pending, and a red beside a pending check is work here.
  const { verdict, cancelled } = await judgeChecks({ checks: reportedChecks(pr) }, seen.red, probe);
  if (cancelled === null) return seen;
  if (verdict === "running") return { red: [], pending: [...new Set([...seen.red, ...seen.pending])], cancelled: [] };
  return { red: [], pending: seen.pending, cancelled: [...new Set(cancelled.map(({ build }) => `build ${build}`))] };
}

/** The head commit out of the PR's commit list, or null when the list does not carry it. */
export function headCommit(pr: OperatorPr): PrCommit | null {
  const commits = pr.commits ?? [];
  return commits.find((commit) => commit.oid === pr.headRefOid) ?? commits.at(-1) ?? null;
}

/**
 * How many whole minutes ago the head commit was committed, or null when that
 * cannot be read. The committer date, not the push: GitHub's list does not
 * carry a push time, and a rebase or an amend rewrites the committer date,
 * which is the moment the operator last touched the branch.
 */
export function headAgeMinutes(pr: OperatorPr, nowMs: number): number | null {
  const at = Date.parse(headCommit(pr)?.committedDate ?? "");
  if (!Number.isFinite(at)) return null;
  return Math.floor((nowMs - at) / 60_000);
}

const hasTrailer = (commit: PrCommit): boolean => MEDIC_TRAILER.test(commit.messageBody ?? "");

/**
 * Medic pushes since the operator's last: the medic-trailered commits at the
 * top of the branch, back to the newest commit without the trailer. An
 * operator push lands an untrailered commit on top and so clears the count —
 * the spec's "a new operator push clears the count".
 */
export function medicPushes(pr: OperatorPr): number {
  const commits = pr.commits ?? [];
  let count = 0;
  for (let index = commits.length - 1; index >= 0 && hasTrailer(commits[index]!); index--) count++;
  return count;
}

/** `red: a, b`, `cancelled: build 1`, `conflicting`, or `conflicting; red: a` — `RALPH_INTAKE_REASON`. */
export function reasonOf(red: readonly string[], dirty: boolean, cancelled: readonly string[] = []): string {
  const parts = [
    dirty ? "conflicting" : null,
    red.length > 0 ? `red: ${red.join(", ")}` : null,
    cancelled.length > 0 ? `cancelled: ${cancelled.join(", ")}` : null,
  ];
  return parts.filter((part) => part !== null).join("; ");
}

export type Assessment =
  | {
      kind: "case";
      pr: OperatorPr;
      reason: string;
      red: string[];
      /** The cancelled builds nothing replaces (`ChecksRead`). */
      cancelled: string[];
      dirty: boolean;
      resumed: boolean;
      /** The roster loop whose `<loop>/` branch this is, or null for the operator's. */
      owner: string | null;
      /**
       * What lets a NEW adoption take the PR from its owner: the owner is
       * unattended, or it handed the PR over and the sweep asked for a medic
       * (`merge-rescue`). Null otherwise.
       */
      adopted: UnattendedLoop | "rescue" | null;
      /** A resumed adoption whose owner is back: hand it back, push nothing. */
      handback: boolean;
    }
  /**
   * `operator` says whether the PR was the operator's at all, for the idle
   * line; `waits`, that only its wait on another pull request keeps it back.
   */
  | { kind: "skip"; pr: number; why: string; operator: boolean; waits?: true };

/** What is known of a pull request labelled `waits-on-pr`. */
export type WaitState =
  /** The pull request it waits for is open. */
  | { kind: "standing"; on: number }
  /** Not known to be over; `on` is null while its marker is unread. */
  | { kind: "unread"; on: number | null }
  /** `mark` is the newest marker, null for none: the claim checks that it still is. */
  | { kind: "ended"; mark: string | null };

/**
 * A labelled pull request's wait, from memory and the list alone. The list wins
 * over a remembered `closed`: a pull request it shows was reopened. One it does
 * not show may be past the list's limit, so its absence ends nothing.
 */
export function waitState(pr: OperatorPr, known: MedicWait | undefined, open: ReadonlySet<number>): WaitState | undefined {
  const labels = labelsOf(pr);
  if (!labels.includes(WAITS_ON_PR_LABEL)) return undefined;
  if (known === undefined || known.head !== pr.headRefOid) return { kind: "unread", on: null };
  const on = waitOn(labels, known.wait, pr.headRefOid);
  if (on !== null && open.has(on)) return { kind: "standing", on };
  if (on !== null && known.closed !== true) return { kind: "unread", on };
  return { kind: "ended", mark: known.wait?.mark ?? null };
}

/**
 * One PR against the rules, in the ticket's order of exclusions. Pure.
 *
 * A PR this loop already holds (`<loop>-wip`, and no other medic's ahead of it
 * in roster order) is RESUMED: the quiet period and the push cap do not apply,
 * because the young head is the medic's own push and the cap is the
 * iteration's to enforce by labelling the PR blocked. It is handed over when
 * it is red, conflicting or green — green is the iteration's cue to release
 * the claim — and waited on only while its checks are still running.
 *
 * A loop's branch is that loop's to shepherd, unless the loop is in
 * `unattended` (#425): then a red or conflicting PR of it is ADOPTED under the
 * operator's exclusions, and the `prMedic.branches` glob is not consulted. A
 * resumed adoption whose owner has come back is handed over as a hand-back.
 * `unattended` null means the read failed: nothing new is adopted and nothing
 * is handed back on a guess.
 *
 * `merge-rescue` on a loop's PR is the other way in (`claims/merge-handoff.ts`):
 * its loop handed it to the merge queue and moved on, so whether that loop is up
 * decides nothing. There, green with no push of the medic's on top is the PR
 * that fell out of the queue, which is work and not the cue to release.
 *
 * `checks` is GitHub's word unless the caller passes a settled reading
 * (`settledChecks`). A cancelled build nothing replaces is ailing like a red:
 * no result is coming unless somebody acts.
 *
 * `waiting` is the PR's wait on another one (`waitState`), absent for none. It
 * never keeps this loop from a claim it already holds.
 */
export function assess(
  pr: OperatorPr,
  rules: Rules,
  nowMs: number,
  unattended: Unattended | null = null,
  checks: ChecksRead = checksOf(pr, rules.requiredChecks),
  waiting?: WaitState,
): Assessment {
  const owner = agentOwner(pr.headRefName, rules.loops);
  // Only the operator's own branch counts in the idle line: a loop's draft is
  // not an operator PR waiting on anything.
  const operator = owner === null && operatorBranch(pr.headRefName, rules.branches);
  const skip = (why: string): Assessment => ({ kind: "skip", pr: pr.number, why, operator });
  if (pr.isDraft) return skip("draft");
  if (owner === null && !operator) return skip(`${pr.headRefName} matches no prMedic.branches glob`);

  const labels = labelsOf(pr);
  const blocked = rules.medics.find((medic) => labels.includes(`${medic}-blocked`));
  if (blocked !== undefined) return skip(`labelled ${blocked}-blocked`);
  // Roster order breaks the one tie a label cannot: two medics' `-wip` on one
  // PR, which only a cross-machine race that the read-back missed can leave.
  const holder = rules.medics.find((medic) => labels.includes(`${medic}-wip`));
  if (holder !== undefined && holder !== rules.loop) return skip(`held by ${holder}-wip`);
  const resumed = holder === rules.loop;

  const { red, pending, cancelled } = checks;
  const dirty = conflicting(pr);
  const ailing = red.length > 0 || cancelled.length > 0 || dirty;
  const rescue = rules.rescues && owner !== null && [MERGE_HANDOFF_LABEL, MERGE_RESCUE_LABEL].every((label) => labels.includes(label));
  const dequeued = rescue && !ailing && medicPushes(pr) === 0;
  const kase = (reason: string, adopted: UnattendedLoop | "rescue" | null = null, handback = false): Assessment => ({
    kind: "case",
    pr,
    reason,
    red,
    cancelled,
    dirty,
    resumed,
    owner,
    adopted,
    handback,
  });
  if (resumed) {
    // A known set without the owner is the owner back: the claim goes home
    // whatever CI says. An unknown set hands nothing back on a guess.
    if (owner !== null && !rescue && unattended !== null && !unattended.has(owner)) return kase(`handback: ${owner} is back`, null, true);
    if (!ailing && pending.length > 0) return skip(`this loop's claim; ${pending.join(", ")} still running`);
    const reason = ailing ? reasonOf(red, dirty, cancelled) : dequeued ? "dequeued" : "green";
    return kase(owner === null ? reason : `adopted from ${owner}; ${reason}`);
  }

  const orphaned = owner === null ? undefined : rescue ? "rescue" as const : unattended?.get(owner);
  if (owner !== null && orphaned === undefined) return skip(`${pr.headRefName} is the ${owner} loop's branch`);
  if (waiting !== undefined && waiting.kind !== "ended") {
    const why = waiting.on === null ? "waits on another pull request, which could not be read yet" : `waits on #${waiting.on}`;
    return { kind: "skip", pr: pr.number, why, operator, waits: true };
  }
  // Any green rescue is work, a medic's push on it or not: the sweep enqueues a
  // green head by itself and asks only once the queue would not keep it.
  if (!ailing && (!rescue || pending.length > 0)) return skip(pending.length > 0 ? `${pending.join(", ")} still running` : "green");

  const age = headAgeMinutes(pr, nowMs);
  if (age === null) return skip("its head commit's time could not be read");
  if (age < rules.quietMinutes) return skip(`pushed ${age}m ago (quiet for ${rules.quietMinutes}m)`);
  const pushes = medicPushes(pr);
  // Not after a wait: it was put down unfinished, and only an iteration can end it `blocked`.
  if (pushes >= rules.maxPushes && waiting === undefined) return skip(`${pushes} medic pushes since the operator's last (cap ${rules.maxPushes})`);
  if (orphaned !== undefined) return kase(`adopted from ${owner}; ${ailing ? reasonOf(red, dirty, cancelled) : "dequeued"}`, orphaned);
  return kase(reasonOf(red, dirty, cancelled));
}

type Case = Extract<Assessment, { kind: "case" }>;

/** The cases in the order they are taken: this loop's own claims, then the oldest PR first. */
export function casesOf(assessed: readonly Assessment[]): Case[] {
  return assessed
    .filter((one): one is Case => one.kind === "case")
    .sort((a, b) => Number(b.resumed) - Number(a.resumed) || a.pr.number - b.pr.number);
}

/* --------------------------------------------------------------------------
 * The claim.
 * ----------------------------------------------------------------------- */

export type ClaimOutcome = { outcome: "claimed" | "lost" | "unread"; why: string; rateLimited?: boolean };

/** What an adopted claim does beyond the label: the owner's lease, and the comment that says so. */
export interface ClaimAdoption {
  take: () => AdoptResult;
  release: () => void;
  comment: { mark: string; body: string };
  /** A label the live PR must still carry: the sweep takes `merge-rescue` off when it gives the PR back to its owner. */
  requires?: string;
}

const parsed = <T>(ran: Ran): T | null => {
  if (!ran.ok) return null;
  try {
    return JSON.parse(ran.stdout) as T;
  } catch {
    return null;
  }
};

const throttledRan = (ran: Ran): boolean => !ran.ok && classifyRateLimit(ran.stderr || ran.stdout) !== null;

/**
 * Claim one PR for `loop`: re-read, write `<loop>-wip`, read back.
 *
 * The re-read is the frontier's rule — decide from a live read immediately
 * before the write, never from the list — and it runs under `withLock`, the
 * machine-wide claim lock, so two medics on one host are serialised and the
 * second sees the first's label. The read-back is for the race the lock cannot
 * see, two hosts: if another medic's `-wip` is there beside this one, this
 * loop takes its own label back and reports the race lost. Both may then back
 * off, which is the safe failure — the next poll tries again — where both
 * keeping the label is two agents force-pushing one operator's branch.
 *
 * A read-back that fails leaves the label on and reports `unread`, so nothing
 * is spawned this poll; the next poll finds the PR carrying this loop's `-wip`
 * and resumes it, which is the right ending if the claim did land.
 *
 * `cancelledOn` is set for a case that is only a cancelled build (#605), to the
 * required list. The list may be minutes older than Buildkite's answer, so a
 * replacement that has since finished leaves a pull request with no unfinished
 * build whose listed status is still the cancelled one: the claim is made only
 * while GitHub still shows that status.
 *
 * An ADOPTION (#425) also takes the owner's claim lease, inside the lock and
 * before the label, so a refused lease writes no label; a label that does not
 * stick gives the lease back. The adoption comment follows a claim that held,
 * once per head: a failed comment leaves the claim standing.
 *
 * `waited` is the marker of the wait the poll found ended, absent when its list
 * showed none. The list can be older than another medic's `case.ts wait`, so a
 * live `waits-on-pr` with any other marker is a wait this poll knows nothing
 * of, and the claim gives up.
 */
export async function claimPr(
  gh: Gh,
  pr: OperatorPr,
  loop: string,
  medics: readonly string[],
  withLock: <T>(critical: () => Promise<T>) => Promise<T>,
  adopt?: ClaimAdoption,
  cancelledOn?: readonly string[],
  waited?: { mark: string | null },
): Promise<ClaimOutcome> {
  const n = String(pr.number);
  const label = `${loop}-wip`;
  const others = (labels: readonly string[]): string[] =>
    medics.filter((medic) => medic !== loop && (labels.includes(`${medic}-wip`) || labels.includes(`${medic}-blocked`)));
  const unread = (ran: Ran, what: string): ClaimOutcome => ({
    outcome: "unread",
    why: `${what} failed${ran.stderr.trim() === "" ? "" : `: ${ran.stderr.trim().split("\n")[0]}`}`,
    ...(throttledRan(ran) ? { rateLimited: true } : {}),
  });

  return withLock(async () => {
    const fields = [
      "state,isDraft,headRefOid,labels",
      ...(adopt === undefined && waited === undefined ? [] : ["comments"]),
      ...(cancelledOn === undefined ? [] : ["statusCheckRollup"]),
    ];
    const before = await gh(["pr", "view", n, "--json", fields.join(",")]);
    const live = parsed<{
      state?: string;
      isDraft?: boolean;
      headRefOid?: string;
      labels?: { name: string }[];
      comments?: { body?: string }[];
      statusCheckRollup?: unknown;
    }>(before);
    if (live === null) return unread(before, "re-reading the PR");
    if (live.state !== "OPEN" || live.isDraft === true) return { outcome: "lost", why: "no longer open and ready" };
    if (live.headRefOid !== pr.headRefOid) return { outcome: "lost", why: "its head moved since the list was read" };
    if (cancelledOn !== undefined && Array.isArray(live.statusCheckRollup)) {
      const now = failedReports({ ...pr, statusCheckRollup: live.statusCheckRollup }, cancelledOn);
      if (!failedReports(pr, cancelledOn).every((report) => now.includes(report))) {
        return { outcome: "lost", why: "its checks moved since the list was read" };
      }
    }
    const liveLabels = labelsOf({ ...pr, labels: live.labels ?? [] });
    const held = others(liveLabels);
    if (held.length > 0) return { outcome: "lost", why: `claimed by ${held.join(", ")} first` };
    if (adopt?.requires !== undefined && !liveLabels.includes(adopt.requires)) return { outcome: "lost", why: `${adopt.requires} came off it` };
    const waits = liveLabels.includes(WAITS_ON_PR_LABEL);
    if (waits && (waited === undefined || !Array.isArray(live.comments) || (newestWait(live.comments)?.mark ?? null) !== waited.mark)) {
      return { outcome: "lost", why: "it was put down to wait since the list was read" };
    }
    if (adopt !== undefined) {
      const took = adopt.take();
      if (!took.ok) return { outcome: "lost", why: took.why };
    }
    if (!liveLabels.includes(label)) {
      const wrote = await gh(["pr", "edit", n, "--add-label", label, ...(waits ? ["--remove-label", WAITS_ON_PR_LABEL] : [])]);
      if (!wrote.ok) {
        // `gh` sends the two labels as two writes, so the removal may have
        // landed alone, and at the push cap the pull request would never be
        // offered again. A claim that landed after all is resumed either way.
        if (waits && !throttledRan(wrote)) await gh(["pr", "edit", n, "--add-label", WAITS_ON_PR_LABEL]);
        adopt?.release();
        return unread(wrote, `adding ${label}`);
      }
    }
    const after = await gh(["pr", "view", n, "--json", "labels"]);
    const back = parsed<{ labels?: { name: string }[] }>(after);
    if (back === null) return unread(after, "reading the claim back");
    const raced = others(labelsOf({ ...pr, labels: back.labels ?? [] }));
    if (raced.length > 0) {
      // Best effort: a take-back that fails leaves both labels, and `assess`'s
      // roster-order tie-break then gives the PR to exactly one of them.
      // `waits-on-pr` goes back on: were both medics to back off without it, a
      // pull request at the push cap would never be offered again.
      await gh(["pr", "edit", n, "--remove-label", label, ...(waits ? ["--add-label", WAITS_ON_PR_LABEL] : [])]);
      adopt?.release();
      return { outcome: "lost", why: `raced ${raced.join(", ")} for it` };
    }
    if (adopt !== undefined && !said(live.comments, adopt.comment.mark)) {
      await gh(["pr", "comment", n, "--body", adopt.comment.body]);
    }
    return { outcome: "claimed", why: `claimed with ${label}` };
  });
}

/* --------------------------------------------------------------------------
 * One poll.
 * ----------------------------------------------------------------------- */

export interface PollDeps {
  gh: Gh;
  now: () => number;
  storePath: string;
  rules: Rules;
  /** Is this red PR red only on things the doctor knows? (`known-red.ts`) */
  known: (head: PrHead, red: readonly string[], rollup: unknown) => Promise<KnownVerdict>;
  /**
   * The doctor's capped re-run of every failed job at this head, or ABSENT
   * when the gate holds no retry token — then a known-only red is simply left
   * to the doctor, which is how the medic behaves on a project without one.
   */
  retry?: (target: HeadTarget, budget: { afford: (calls: number) => boolean }) => Promise<HeadRetryResult>;
  /** Was a red check's build only cancelled? ABSENT, a red stays red. */
  cancelled?: CancelProbe;
  /** The machine-wide claim lock. */
  withLock: <T>(critical: () => Promise<T>) => Promise<T>;
  /** The verdict only: no claim, no retry. `--once --dry-run`. */
  dryRun?: boolean;
  /** The unattended loops (`adoption.ts`'s `readUnattended`); null when they could not be read. */
  unattended: () => Unattended | null;
  /**
   * What a NEW adoption needs: the claim-lease store, who takes the lease and
   * where. Absent, or with no identity, the gate adopts nothing new; an
   * adoption it already holds is still resumed.
   */
  adoption?: { leasePath: string; identity: AdoptIdentity | null; worktree: string; pidAlive?: (pid: number) => boolean };
}

/** What survives between polls: the last PR list, and each head's settled known-red verdict. */
export interface Cached {
  prs: OperatorPr[] | null;
  /** `<pr>@<sha>` → a `known` or `unknown` verdict. A `wait` is never kept. */
  known: Record<string, KnownVerdict>;
  /**
   * Why the last list read made failed (#634), kept until one succeeds: the
   * cached list goes on answering meanwhile, and a medic locked out of GitHub
   * would otherwise look like one with no work.
   */
  failed?: Unread;
}

export const noCache = (): Cached => ({ prs: null, known: {} });

export interface Verdict {
  work: boolean;
  why: string;
  pr: number | null;
  reason: string | null;
  /** The PR was already this loop's, so nothing was claimed. */
  resumed?: boolean;
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
  /** What could not be read, for the blind-gate alert (#634); "not-asked" when no read was made. */
  unread?: Unread | "not-asked";
}

export interface Polled {
  verdict: Verdict;
  cached: Cached;
  /** `gh` calls this poll made, retries' reserved calls included. */
  calls: number;
  /** Every retry this poll attempted, in order. */
  retried: HeadRetryResult[];
}

/** `operator PR #2197 on felipearosr/x — red: buildkite/loggd`: the case `ralph.sh` reads. */
export const caseText = (pr: OperatorPr, reason: string): string =>
  `operator PR #${pr.number} on ${pr.headRefName} — ${reason}`;

export const throttledWhy = (retryAfterSeconds: number | null): string =>
  `GitHub rate-limited the medic's read${retryAfterSeconds === null ? "" : ` (GitHub asked for ${retryAfterSeconds}s)`}`;

/** The idle line's detail: what each operator PR is waiting on, the first few by number. */
export function idleWhy(assessed: readonly Assessment[], notes: readonly string[]): string {
  if (notes.length > 0) return `no operator PR to take — ${notes.join("; ")}`;
  const mine = assessed
    .filter((one): one is Extract<Assessment, { kind: "skip" }> => one.kind === "skip" && one.operator)
    .sort((a, b) => a.pr - b.pr);
  if (mine.length === 0) return "no open operator pull request";
  const shown = mine.slice(0, 5).map((one) => `#${one.pr} ${one.why}`);
  if (mine.length > shown.length) shown.push(`… ${mine.length - shown.length} more`);
  return `no red operator PR to take — ${shown.join("; ")}`;
}

/** A stored wait a poll can use. The store may be hand-edited, and a bad entry is only one more read. */
const usableWait = (entry: MedicWait | null | undefined): entry is MedicWait =>
  typeof entry?.head === "string" &&
  (entry.wait === null ||
    (typeof entry.wait?.mark === "string" && typeof entry.wait.head === "string" && Number.isSafeInteger(entry.wait.on)));

/**
 * Read, decide, settle a red that may be a cancelled build, retry a known-only
 * red, claim the first case left.
 *
 * Every `gh` call goes through `ask`, which charges it to this loop's ledger
 * and refuses it when the hour's allowance is spent; the ledger is written back
 * to the store once, at the end. A lost claim moves on to the next case rather
 * than waiting a whole interval to find it free — bounded by the number of
 * open PRs, so it cannot spin.
 */
export async function poll(deps: PollDeps, cached: Cached): Promise<Polled> {
  const now = deps.now();
  const { rules } = deps;
  let ledger: GhLedger = ledgerAt(ledgerOf(readStore(deps.storePath), rules.loop), now);
  let calls = 0;
  let rateLimited = false;
  let retryAfterSeconds: number | null = null;
  const retried: HeadRetryResult[] = [];
  const next: Cached = { prs: cached.prs, known: { ...cached.known }, ...(cached.failed === undefined ? {} : { failed: cached.failed }) };

  /** One charged call; a cadence read with an answer in hand waits for its interval. */
  const ask = async (args: string[], cadence?: Cadence, cold = false): Promise<Ran | null> => {
    if (!affordable(ledger, 1, now)) return null;
    if (cadence !== undefined && !cold && !due(ledger, cadence, now)) return null;
    ledger = spend(ledger, 1, now);
    calls += 1;
    const ran = await deps.gh(args);
    if (!ran.ok) {
      const signal = classifyRateLimit(ran.stderr || ran.stdout);
      if (signal !== null) {
        rateLimited = true;
        retryAfterSeconds = signal.retryAfterSeconds ?? retryAfterSeconds;
      }
      return ran;
    }
    // Stamped only on success, as the doctor's gate does: one throttled read
    // must not blind the gate for a whole cadence.
    if (cadence !== undefined) ledger = spend(ledger, 0, now, cadence);
    return ran;
  };

  // The adoption this loop holds, if any: one at a time (#425). `undefined`
  // leaves the stored record as it is; `null` clears it.
  let held = readStore(deps.storePath).medicAdoptions?.[rules.loop] ?? null;
  let record: { pr: number; head: string; issue: number } | null | undefined;

  // Read before the list, so an entry the list contradicts is out of date and
  // not one that `case.ts wait` wrote after it. `waits` is this poll's copy: an
  // entry is replaced, never edited, so a changed one is a different object.
  const storedWaits: Record<string, MedicWait> = readStore(deps.storePath).medicWaits ?? {};
  const waits = new Map(Object.entries(storedWaits).filter(([, entry]) => usableWait(entry)));

  /** Write back the waits this poll changed, but for one somebody else has read or put down anew since. */
  const storeWaits = (open: CiHealthStore): void => {
    const changed = [...new Set([...Object.keys(storedWaits), ...waits.keys()])].filter((key) => waits.get(key) !== storedWaits[key]);
    if (changed.length === 0) return;
    const merged = { ...open.medicWaits };
    for (const key of changed) {
      const [current, before, mine] = [merged[key], storedWaits[key], waits.get(key)];
      if (current?.head !== before?.head || current?.wait?.mark !== before?.wait?.mark) continue;
      if (mine === undefined) delete merged[key];
      else merged[key] = mine;
    }
    open.medicWaits = merged;
  };

  const finish = async (verdict: Verdict): Promise<Polled> => {
    await withStore(deps.storePath, (open) => {
      open.gh = { ...open.gh, [rules.loop]: ledger };
      storeWaits(open);
      if (record !== undefined) {
        const rest = { ...open.medicAdoptions };
        delete rest[rules.loop];
        open.medicAdoptions = record === null ? rest : { ...rest, [rules.loop]: record };
      }
    });
    const unread = verdict.work ? undefined : listUnread();
    return { verdict: unread === undefined ? verdict : { ...verdict, unread }, cached: next, calls, retried };
  };
  /** A throttle remembered from an earlier poll is not a new refusal, so a poll that made no read says nothing. */
  const listUnread = (): Unread | "not-asked" | undefined => {
    if (next.failed !== undefined) return next.failed.throttled !== undefined && !rateLimited ? "not-asked" : next.failed;
    // A throttled claim or view: no iteration starts on it either.
    if (rateLimited) return unreadOf("GitHub", "", { retryAfterSeconds });
    return next.prs === null ? "not-asked" : undefined;
  };
  const wait = (why: string): Verdict => ({ work: false, why, pr: null, reason: null });
  const throttled = (): Verdict => ({
    ...wait(throttledWhy(retryAfterSeconds)),
    rateLimited: true,
    retryAfterSeconds,
  });

  // `cold` for the doctor's reason: the cadence mark is in the store and the
  // answer in this process, so a restarted gate would otherwise hold neither.
  const listed = await ask(["pr", "list", "--state", "open", "--limit", String(PR_LIST_LIMIT), "--json", PR_FIELDS], OPERATOR_PRS, cached.prs === null);
  let relisted = false;
  if (listed !== null) {
    const prs = parsed<OperatorPr[]>(listed);
    if (Array.isArray(prs)) {
      next.prs = prs;
      relisted = true;
      delete next.failed;
    } else {
      next.failed = unreadOf("GitHub", listed.ok ? "the answer was not a list" : listed.stderr || listed.stdout);
    }
  }
  // A throttled poll starts no iteration, whatever the cache holds: the claim
  // is a GitHub write and would be the next call to be refused.
  if (rateLimited) return finish(throttled());
  if (next.prs === null) return finish(wait("the open pull requests could not be read"));

  // Asked only when a listed PR is on a loop's branch: the read spawns a bun
  // process, and a poll with nothing a loop owns has no use for its answer.
  let unattended: Unattended | null = new Map();
  if (next.prs.some((pr) => agentOwner(pr.headRefName, rules.loops) !== null)) {
    try {
      unattended = deps.unattended();
    } catch {
      unattended = null;
    }
  }
  const prs = next.prs;
  const open = new Set(prs.map((pr) => pr.number));
  if (relisted) {
    const labelled = new Set(prs.filter((pr) => labelsOf(pr).includes(WAITS_ON_PR_LABEL)).map((pr) => String(pr.number)));
    for (const [key, { closed, ...entry }] of waits) {
      if (!labelled.has(key)) waits.delete(key);
      // Reopened: forgotten, or it would count as closed again once the list is too long to show it.
      else if (closed === true && entry.wait !== null && open.has(entry.wait.on)) waits.set(key, entry);
    }
  }
  const waitOf = (pr: OperatorPr): WaitState | undefined => waitState(pr, waits.get(String(pr.number)), open);
  const judge = (pr: OperatorPr, checks?: ChecksRead): Assessment => assess(pr, rules, now, unattended, checks, waitOf(pr));
  const notes: string[] = [];

  const identity = deps.adoption?.identity ?? null;
  /**
   * Release this run's adopted lease. False only when the release FAILED (a
   * busy lock, an unusable store): the caller then keeps the record, so the
   * next poll tries again — a lease forgotten here is renewed by the
   * heartbeat for the rest of the run and blocks every later adoption.
   */
  const release = (issue: number): boolean =>
    deps.adoption === undefined || identity === null || releaseAdoptedLease(deps.adoption.leasePath, issue, identity) !== "failed";

  /**
   * Let go of the held adoption of `pr`, listed and open: release the lease
   * and remove this loop's `-wip`. Both or neither: a half-done release keeps
   * the record, so the next poll finishes it before anything new is adopted.
   * A dry run only says what it would do.
   */
  const letGo = async (pr: OperatorPr, what: string): Promise<"throttled" | "done"> => {
    if (held === null) return "done";
    if (deps.dryRun === true) {
      notes.push(`${what} — would release the adoption`);
      return "done";
    }
    const released = release(held.issue);
    const removed = await ask(["pr", "edit", String(pr.number), "--remove-label", `${rules.loop}-wip`]);
    if (rateLimited) return "throttled";
    if (released && removed?.ok === true) {
      record = null;
      held = null;
    }
    notes.push(`${what} — ${held === null ? "adoption released" : "its release is not finished yet"}`);
    return "done";
  };

  // The iteration ended the adoption once the PR it names lost this loop's
  // `-wip`. `case.ts` releases the lease too; releasing again is harmless.
  const named = held === null ? undefined : next.prs.find((one) => one.number === held!.pr);
  if (held !== null && named !== undefined && !labelsOf(named).includes(`${rules.loop}-wip`)) {
    if (deps.dryRun !== true && release(held.issue)) record = null;
    held = null;
  } else if (held !== null && named !== undefined && named.isDraft) {
    // An adoption turned into a draft: `assess` skips every draft, so no
    // iteration would ever drop this claim, and its `-wip` is what keeps the
    // returning owner off its own branch (`frontier/frontier-gate.ts`'s `adoptedBy`).
    // The draft is the operator's call; the medic lets go of it.
    if (await letGo(named, `#${named.number} is a draft`) === "throttled") return finish(throttled());
  } else if (
    held !== null &&
    named !== undefined &&
    agentOwner(named.headRefName, rules.loops) === null &&
    !operatorBranch(named.headRefName, rules.branches)
  ) {
    // The operator removed the adopted PR's owner from the roster: the branch
    // is no loop's now, `assess` skips it before it reads the holder, and
    // `push.ts` refuses a push to it, so keeping the adoption could never
    // finish it — the medic would say "already adopting" forever. It lets go,
    // and the PR is the operator's (#288). A branch a `prMedic.branches` glob
    // now matches is kept: `assess` already resumed it as this loop's claim,
    // and releasing it here would start an iteration on a PR with no `-wip`.
    if (await letGo(named, `#${named.number} ${named.headRefName}'s owner left the roster`) === "throttled") return finish(throttled());
  }

  // A PR the list no longer shows may be closed, or merely past the list's
  // limit, so absence proves nothing: only a re-read that says it is not
  // OPEN ends the adoption. Otherwise its `-wip` and lease would outlive it,
  // and with one adoption at a time the medic would never adopt again.
  if (held !== null && named === undefined) {
    const n = held.pr;
    const viewed = await ask(["pr", "view", String(n), "--json", "state"]);
    if (rateLimited) return finish(throttled());
    const live = viewed === null ? null : parsed<{ state?: unknown }>(viewed);
    const state = live !== null && typeof live === "object" ? live.state : undefined;
    if (typeof state === "string" && state !== "OPEN") {
      if (deps.dryRun === true) {
        notes.push(`#${n} closed — would release the adoption`);
      } else {
        const released = release(held.issue);
        // Best effort: the claim is over whatever the label says, and a
        // closed PR's stray label blocks nothing.
        const removed = await ask(["pr", "edit", String(n), "--remove-label", `${rules.loop}-wip`]);
        if (released) record = null;
        notes.push(
          `#${n} closed — ${released ? "adoption released" : "its lease could not be released yet"}${removed?.ok === true ? "" : `; ${rules.loop}-wip could not be removed`}`,
        );
        if (rateLimited) return finish(throttled());
      }
      held = null;
    }
  }

  /**
   * Learn what the waiting pull requests wait for, as far as the hour allows.
   * The one read longest ago goes first, and a failed read counts as one, so a
   * pull request that can never be read does not keep the others waiting.
   */
  const readWaits = async (): Promise<void> => {
    const askedAt = (pr: OperatorPr): number => waits.get(String(pr.number))?.asked ?? 0;
    const waiting = prs
      .filter((pr) => {
        const judged = judge(pr);
        return judged.kind === "skip" && judged.waits === true && waitOf(pr)?.kind === "unread";
      })
      .sort((a, b) => askedAt(a) - askedAt(b) || a.number - b.number);
    /** Each pull request waited for that was read this poll, and whether it is closed. */
    const read = new Map<number, boolean>();
    for (const pr of waiting) {
      const key = String(pr.number);
      let state = waitOf(pr);
      if (state?.kind === "unread" && state.on === null) {
        if (!spareRead(ledger, now)) continue;
        const ran = await ask(["pr", "view", key, "--json", "headRefOid,comments"]);
        const live = ran === null ? null : parsed<{ headRefOid?: unknown; comments?: unknown }>(ran);
        // Kept under the head it was read at: when that is not the listed one, it decides nothing yet.
        if (typeof live?.headRefOid === "string" && Array.isArray(live.comments)) {
          waits.set(key, { head: live.headRefOid, wait: newestWait(live.comments), asked: now });
        } else {
          // No head is "", so an entry that only says when it was asked is never taken for a reading.
          waits.set(key, { ...(waits.get(key) ?? { head: "", wait: null }), asked: now });
        }
        if (rateLimited) return;
        state = waitOf(pr);
      }
      if (state?.kind !== "unread" || state.on === null) continue;
      if (!read.has(state.on)) {
        // Not the end of the round: a later one may wait on a pull request already read.
        if (!spareRead(ledger, now)) continue;
        const ran = await ask(["pr", "view", String(state.on), "--json", "state"]);
        const live = ran === null ? null : parsed<{ state?: unknown }>(ran);
        read.set(state.on, live?.state === "CLOSED" || live?.state === "MERGED");
      }
      waits.set(key, { ...waits.get(key)!, asked: now, ...(read.get(state.on) === true ? { closed: true } : {}) });
      if (rateLimited) return;
    }
  };
  // Only beside a fresh list: an old one says neither which heads are current
  // nor which pull requests are open.
  if (relisted) await readWaits();
  if (rateLimited) return finish(throttled());

  const assessed = prs.map((pr) => judge(pr));
  for (const one of assessed) if (one.kind === "skip" && one.waits === true) notes.push(`#${one.pr} ${one.why}`);

  // One orphan per poll, and none while this loop already holds one: the
  // supervisor's heartbeat renews one lease per run. An orphan that cannot be
  // claimed this poll — its owner's lease still blocks, or its red is a known
  // flake whose one retry is spent — is left out BEFORE the pick, or it would
  // be picked every poll and starve every other orphan.
  const leases = (() => {
    if (deps.adoption === undefined) return null;
    try {
      return readLeaseStore(deps.adoption.leasePath);
    } catch {
      return null;
    }
  })();
  const pidAlive = deps.adoption?.pidAlive;
  let adoptable: OperatorPr[] = [];
  for (const one of assessed) {
    if (one.kind !== "case" || one.adopted === null || one.owner === null) continue;
    const ticket = ticketOf(one.pr.headRefName, one.owner);
    if (ticket === null) {
      notes.push(`#${one.pr.number} ${one.pr.headRefName} names no issue — not adopted`);
      continue;
    }
    const lease = leases?.leases[String(ticket)];
    const ours = lease !== undefined && identity !== null && lease.run === identity.run && lease.loop === identity.loop;
    const clock = { nowMs: now, ...(pidAlive ? { pidAlive } : {}) };
    if (lease !== undefined && !ours && leaseBlocksClaim(lease, clock)) {
      notes.push(`#${one.pr.number} ${lease.loop}'s lease on #${ticket} is still ${leaseStatus(lease, clock)} — not adopted`);
      continue;
    }
    if (next.known[`${one.pr.number}@${one.pr.headRefOid}`]?.kind === "known" && headRetried(readStore(deps.storePath), one.pr.number, one.pr.headRefOid)) {
      continue;
    }
    adoptable.push(one.pr);
  }
  let orphan: OperatorPr | null = null;
  if (adoptable.length > 0) {
    if (held !== null) notes.push(`already adopting #${held.pr} — no second adoption`);
    else if (deps.adoption === undefined || identity === null) notes.push("no adoption identity — nothing adopted");
    else orphan = pickOrphan(adoptable);
  }
  const queue = casesOf(assessed.filter((one) => one.kind !== "case" || one.adopted === null || one.pr === orphan));

  /**
   * The case judged again with its cancelled builds told from failed ones. Two
   * cases are not asked about: a hand-back, which happens whatever CI says, and
   * a head already known to be red on a job that failed.
   */
  const settle = async (kase: Case): Promise<Assessment> => {
    if (kase.handback || next.known[`${kase.pr.number}@${kase.pr.headRefOid}`]?.kind === "known") return kase;
    return judge(kase.pr, await settledChecks(kase.pr, rules.requiredChecks, deps.cancelled));
  };

  // Settled one at a time, as each comes up: a case behind the one handed over
  // costs no Buildkite read.
  for (let listedCase = queue.shift(); listedCase !== undefined; listedCase = queue.shift()) {
    const { pr } = listedCase;
    const kase = await settle(listedCase);
    if (kase.kind === "skip") {
      notes.push(`#${pr.number} ${kase.why}`);
      if (pr === orphan) {
        // Still running, so it adopts nothing: the poll's one pick goes to the next orphan.
        adoptable = adoptable.filter((one) => one !== pr);
        orphan = pickOrphan(adoptable);
        const again = casesOf([...queue, ...assessed.filter((one) => one.kind === "case" && one.pr === orphan)]);
        queue.splice(0, queue.length, ...again);
      }
      continue;
    }
    // Only a red that is nothing else: a conflict is the medic's whatever CI
    // says, and a resumed claim was judged when it was taken.
    if (!kase.resumed && !kase.dirty && kase.red.length > 0) {
      const key = `${pr.number}@${pr.headRefOid}`;
      const known =
        next.known[key] ?? (await deps.known({ pr: pr.number, sha: pr.headRefOid, branch: pr.headRefName }, kase.red, pr.statusCheckRollup ?? []));
      if (known.kind !== "wait") next.known[key] = known;
      if (known.kind === "wait") {
        notes.push(`#${pr.number} ${known.why}`);
        continue;
      }
      if (known.kind === "known") {
        if (headRetried(readStore(deps.storePath), pr.number, pr.headRefOid)) {
          notes.push(`#${pr.number} ${known.why}; its head had its one retry — the doctor's now`);
          continue;
        }
        if (deps.dryRun === true || deps.retry === undefined) {
          notes.push(`#${pr.number} ${known.why}; ${deps.dryRun === true ? "would retry it" : "no retry token — the doctor's"}`);
          continue;
        }
        const result = await deps.retry(known.target, { afford: (n) => affordable(ledger, n, now) });
        ledger = spend(ledger, result.ghCalls, now);
        calls += result.ghCalls;
        retried.push(result);
        notes.push(`#${pr.number} ${known.why}; retry ${result.outcome}`);
        continue;
      }
    }

    const work: Verdict = { work: true, why: caseText(pr, kase.reason), pr: pr.number, reason: kase.reason };
    if (kase.resumed) {
      // A restarted medic resumes its adoption by the `-wip` label alone, but
      // the lease it took names the dead run and lapses, leaving a label with
      // no lease (#289, the medic's #275): take it again under this run. A
      // handback is about to give the PR back, and an operator PR has no lease.
      if (deps.dryRun !== true && kase.owner !== null && !kase.handback && deps.adoption !== undefined && identity !== null) {
        const ticket = ticketOf(pr.headRefName, kase.owner);
        const lease = ticket === null ? undefined : leases?.leases[String(ticket)];
        const ours = lease !== undefined && lease.run === identity.run && lease.loop === identity.loop;
        if (ticket !== null && !ours) {
          const { leasePath, worktree, pidAlive } = deps.adoption;
          const taken = takeAdoptedLease(leasePath, {
            issue: ticket,
            identity,
            worktree,
            branch: pr.headRefName,
            nowMs: now,
            ...(pidAlive ? { pidAlive } : {}),
            resume: true,
          });
          // Another loop's live lease: that loop is on the ticket, so the
          // medic must not work it too. This loop's previous run's lease is
          // taken over by the resume, and any other refusal is the store's,
          // which does not stop a resume (house rule 1).
          if (!taken.ok && taken.heldBy !== undefined && taken.heldBy !== identity.loop) {
            notes.push(`#${pr.number} ${taken.why} — not resumed`);
            continue;
          }
          if (!taken.ok) notes.push(`#${pr.number} resumed without its lease: ${taken.why}`);
        }
      }
      // A claim whose read-back failed holds the lease but wrote no record:
      // write it now, so the closed-PR release above can find it.
      if (deps.dryRun !== true && kase.owner !== null && held?.pr !== pr.number) {
        const issue = ticketOf(pr.headRefName, kase.owner);
        if (issue !== null) record = { pr: pr.number, head: pr.headRefOid, issue };
      }
      return finish({ ...work, resumed: true });
    }
    if (deps.dryRun === true) return finish(work);
    const adopting = kase.adopted !== null && kase.owner !== null ? kase.adopted : null;
    if (!affordable(ledger, CLAIM_CALLS + (adopting === null ? 0 : 1), now)) {
      notes.push(`#${pr.number} no GitHub allowance left this hour to claim it`);
      break;
    }
    const counted: Gh = async (args) => {
      ledger = spend(ledger, 1, now);
      calls += 1;
      return deps.gh(args);
    };
    let adopt: ClaimAdoption | undefined;
    let stranded = false;
    let issue: number | null = null;
    if (adopting !== null && deps.adoption !== undefined && identity !== null) {
      const { leasePath, worktree, pidAlive } = deps.adoption;
      const ticket = ticketOf(pr.headRefName, kase.owner!)!;
      issue = ticket;
      adopt = {
        take: () =>
          takeAdoptedLease(leasePath, {
            issue: ticket,
            identity,
            worktree,
            branch: pr.headRefName,
            nowMs: now,
            ...(pidAlive ? { pidAlive } : {}),
          }),
        release: () => {
          stranded = releaseAdoptedLease(leasePath, ticket, identity) === "failed";
        },
        comment: {
          mark: adoptionMarker("adopt", rules.loop, pr.headRefOid),
          body: adopting === "rescue"
            ? rescueComment({ medic: rules.loop, owner: kase.owner!, reason: kase.reason, head: pr.headRefOid })
            : adoptComment({
                medic: rules.loop,
                owner: kase.owner!,
                stopKind: adopting.stopKind,
                downSince: adopting.downSince,
                nowMs: now,
                head: pr.headRefOid,
              }),
        },
        ...(adopting === "rescue" ? { requires: MERGE_RESCUE_LABEL } : {}),
      };
    }
    const over = waitOf(pr);
    const waited = over?.kind === "ended" ? { mark: over.mark } : undefined;
    const claim = await claimPr(counted, pr, rules.loop, rules.medics, deps.withLock, adopt, kase.cancelled.length > 0 ? rules.requiredChecks : undefined, waited);
    if (claim.rateLimited === true) {
      rateLimited = true;
      return finish(throttled());
    }
    // Over with the claim, or found out of date by it. A poll whose list showed
    // no wait did not go by the entry, which may be the wait it just ran into.
    if (claim.outcome === "claimed" || (claim.outcome === "lost" && waited !== undefined)) waits.delete(String(pr.number));
    if (claim.outcome === "claimed") {
      if (issue !== null) record = { pr: pr.number, head: pr.headRefOid, issue };
      return finish(work);
    }
    // A lost claim whose lease could not be given back: record it anyway, so
    // the next poll finds the PR without this loop's `-wip` and releases again.
    if (stranded && issue !== null) record = { pr: pr.number, head: pr.headRefOid, issue };
    notes.push(`#${pr.number} ${claim.why}`);
    // An unreadable claim is a fault of the read, not of this PR, and the
    // next PR's claim would read the same way: wait rather than walk on.
    if (claim.outcome === "unread") break;
  }
  return finish(wait(idleWhy(assessed, notes)));
}

/* --------------------------------------------------------------------------
 * CLI.
 * ----------------------------------------------------------------------- */

const PREFIX = "pr-medic-gate";

export const verdictLine = (verdict: Verdict): string =>
  `${PREFIX}: ${verdict.work ? "work available" : "nothing to do"} — ${verdict.why}`;

export const retryLine = (result: HeadRetryResult): string => `${PREFIX}: retry ${result.outcome} — ${result.why}`;

/** From the role descriptor, as the doctor's is: `roles/roles.ts` says how long a role's gate waits. */
export const DEFAULT_POLL_SECONDS = roleDescriptor("pr-medic").pollSeconds;

function wire(root: string, loop: string, env: NodeJS.ProcessEnv, dryRun: boolean): PollDeps {
  // Loaded strictly: the config validator is what refuses a medic with no
  // `prMedic.branches`, and a gate that guessed a blast radius here would be
  // the harness choosing whose branches an agent pushes to. A throw is exit 2,
  // which the supervisor retries and then stops on with the reason logged.
  const config = loadProjectConfig(root);
  const storePath = storePathFromGit(root);
  const lockPath = medicClaimLockPath(root);
  const known = knownDepsFrom(env, storePath);
  const retry = retryDepsFrom(root, env);
  return {
    gh: ghRunner,
    now: () => Date.now(),
    storePath,
    rules: rulesFrom(config, loop, env),
    known: (head, red, rollup) => readKnownRed(known, head, red, rollup),
    cancelled: buildkiteCancelProbe(env),
    ...(retry === undefined ? {} : { retry: (target, { afford }) => retryHead({ ...retry, afford }, target) }),
    withLock: (critical) => {
      mkdirSync(dirname(lockPath), { recursive: true });
      return withClaimLock(lockPath, critical);
    },
    dryRun,
    unattended: () => readUnattended(liveUnattendedRunner(root)),
    adoption: { leasePath: leasePathFromGit(root), identity: adoptIdentityFrom(env), worktree: root },
  };
}

const resumedLine = (verdict: Verdict, loop: string): string =>
  `${PREFIX}: PR #${verdict.pr} already carries ${loop}-wip — resuming this loop's claim`;

export interface PrMedicGateOptions {
  /** One read-and-decide; the real one is `poll(deps, cached)`. */
  poll: (cached: Cached) => Promise<Polled>;
  /** This loop's name, for the resumed line. */
  loop: string;
  /** The jitter's source; injectable so a test can pin the wait. */
  random?: () => number;
}

/**
 * The medic's gate on the runner (#321). Its poll keeps what the runner
 * knows nothing about: the read cache one poll hands the next, and the last
 * set of retry lines printed.
 */
export function prMedicGate(options: PrMedicGateOptions): GateDefinition {
  const random = options.random ?? Math.random;
  let cached = noCache();
  let lastRetry: string | null = null;
  return {
    name: PREFIX,
    defaultPollSeconds: DEFAULT_POLL_SECONDS,
    poll: async (context: PollContext): Promise<PollAnswer> => {
      let polled: Polled;
      try {
        polled = await options.poll(cached);
      } catch (error) {
        // A single ask reports it broken (exit 2), as it always has.
        if (context.once) throw error;
        // In a wait the runner would log this too, but wait its bare interval:
        // the jitter is what keeps medics off each other's beat.
        const message = error instanceof Error ? error.message : String(error);
        const first = message.split("\n").find((text) => text.trim() !== "")?.trim() ?? "";
        return { kind: "idle", reason: `the poll failed: ${first}`, waitSeconds: jittered(context.intervalSeconds, random), unread: { source: UNNAMED_SOURCE, detail: message } };
      }
      cached = polled.cached;
      const retries = polled.retried.map(retryLine);
      const lines: string[] = [];
      if (context.once) {
        lines.push(...retries);
      } else {
        // Only when the answer changes, for the doctor's reason: a busy host
        // says `busy` every poll, and repeating it buries the lines that matter.
        const joined = retries.join("\n");
        if (joined !== "" && joined !== lastRetry) lines.push(...retries);
        lastRetry = joined === "" ? lastRetry : joined;
      }
      const { verdict } = polled;
      if (verdict.work) {
        if (verdict.resumed === true) lines.push(resumedLine(verdict, options.loop));
        // Every work verdict sets both today. Were one missing, the work would
        // go out with no fields: the session would get no RALPH_INTAKE_PR or
        // RALPH_INTAKE_REASON and the supervisor would watch no PR, since it
        // reads only the outcome file's fields, never the case text (#325).
        if (verdict.pr === null || verdict.reason === null) return { kind: "work", case: verdict.why, lines };
        const fields: WorkFields = { watchPr: verdict.pr, intake: { pr: String(verdict.pr), reason: verdict.reason } };
        return { kind: "work", case: verdict.why, fields, lines };
      }
      const waitSeconds =
        verdict.rateLimited === true
          ? throttleWaitSeconds(verdict.retryAfterSeconds ?? null)
          : jittered(context.intervalSeconds, random);
      return { kind: "idle", reason: verdict.why, waitSeconds, lines, ...(verdict.unread === undefined ? {} : { unread: verdict.unread }) };
    },
  };
}

async function main(): Promise<void> {
  // Anchored like the other gates: unanchored, every `gh` call answers for
  // whatever directory this was invoked from.
  process.chdir(projectRoot());
  const root = process.cwd();
  const argv = process.argv.slice(2);
  if (await projectHeld(PREFIX, argv, root, DEFAULT_POLL_SECONDS)) return;
  const loop = process.env.RALPH_LOOP_NAME?.trim() || "medi";
  // A dry run is the gate's wiring, not the runner's: no claim, no retry.
  const deps = wire(root, loop, process.env, argv.includes("--once") && argv.includes("--dry-run"));
  // While it waits the medic also sweeps the hand-offs: with every coder deep in
  // an iteration, nobody else would see that one of them needs a medic.
  const waiting = !argv.includes("--once");
  await gateMain(
    prMedicGate({
      poll: (cached) => {
        if (waiting) spawnSweep(process.env, root, (line) => console.log(line));
        return poll(deps, cached);
      },
      loop,
    }),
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
