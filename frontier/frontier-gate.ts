#!/usr/bin/env bun
/**
 * The frontier gate — block until there is something for an iteration to do.
 *
 * A supervisor that spawns an iteration into an empty frontier burns a whole
 * fresh-context `claude -p` turn to be told `ALL_BLOCKED`, and then stops. For
 * one loop that is merely wasteful; for a second loop it is fatal, because the
 * frontier prints at most one ticket per spec tree — so while the first loop
 * holds the only unblocked tree, the second loop's frontier is *legitimately*
 * empty and it would spin down instantly, every time, until the backlog widens.
 *
 * So the supervisor asks first, and waits rather than spawning. This file is
 * that question: one poll (`coderPoll`), which the gate runner
 * (`loop/gate-runner.ts`, #315) asks once or waits on, printing the waiting
 * line and every hand-back line for the operator and writing the outcome file
 * `ralph.sh` reads (#325). Its polls are READ-ONLY: the
 * frontier is consulted through `--take-one --dry-run`, which keeps every live
 * re-read and skips only the claim, and the pull requests through
 * `gh pr list`. An idle loop polls for
 * hours, and a claim taken on a poll it then did not act on (a held verdict,
 * a pending control) would fence a ticket off from every sibling for nothing.
 *
 * The one write is the supervisor's gate (`--claim`), and only at the moment
 * it reports a frontier ticket as work: it claims that ticket with a real
 * `--take-one` and reports work only if the claim was won. Without it the
 * spawned session ran its own `--take-one` and often found the ticket already
 * taken by a sibling loop — a whole session spent learning that. The claim is
 * safe to take before the session exists because `next.ts` writes its lease
 * under `RALPH_RUN_ID` and `RALPH_SUPERVISOR_PID`, which `ralph.sh` exports
 * (and heartbeats with `claim-lease.ts heartbeat --watch` for the run): a live
 * supervisor's lease reads `slow`, never `expired`; a supervisor that dies
 * leaves an expired lease the frontier's expired-lease reclaim releases; and a
 * spawn that never starts leaves this loop's own `-wip`, which the next poll
 * reports as "this loop's unfinished claim". A hand-run `--once` without
 * `--claim` is an operator's check and never claims.
 *
 * It does READ one local record: the verdict this loop's supervisor is
 * holding on (`claims/gate-verdict-store.ts`, #771), written after an iteration
 * refuted a "work available" this gate reported. A blocking wait holds on that
 * same verdict instead of waking the loop for it again, hands back once its
 * budget is spent, and releases when the verdict becomes a definite "no work".
 * Writing, clearing and notifying stay the supervisor's; the gate does none.
 *
 * While little is left of the host's GitHub quota, a blocking wait leaves the
 * frontier unasked (`frontier/quota-stand-down.ts`, #1003) and still reports
 * the loop's own pull requests, claims and local work.
 *
 * "Something to do" is not the frontier alone. `prompt.md` §1 puts shepherding
 * a pull request owned by this loop ahead of the frontier, and its priority 1
 * is also where a resumable `<loop>-wip` claim lives — the frontier excludes
 * claimed tickets by design, so neither probe below can see one. Local-only
 * work is a fourth source that may exist before GitHub carries any record.
 * Any one of them is enough to spawn.
 *
 * The shepherd and recovery probes run first only because each is one API
 * call against the frontier's dozen or so, and an idle loop asks these questions
 * on every poll.
 *
 * A probe that cannot answer — the network is down, `gh` is unauthenticated —
 * is a wait, not a spawn. An iteration could not have done the work either,
 * and the alternative is a supervisor that empties its iteration cap into a
 * dead network.
 *
 * Usage:
 *   ralph/frontier-gate.ts <poll-seconds>           wait until there is work, then exit 0
 *   ralph/frontier-gate.ts --once                   report the verdict now; 0 work, 1 none
 *   ralph/frontier-gate.ts <poll-seconds> --claim   as above, claiming a frontier ticket before reporting it
 *   ralph/frontier-gate.ts --once --claim           (the supervisor's gate; never pass it by hand)
 */

import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";

import { loopRoster, type LoopName } from "../claims/loop-name";
import {
  CLAIM_LOCK_TIMEOUT_MS,
  frontierTracker,
  HUMAN_REASONS,
  closableParent,
  parsePlanFences,
  type OpenIssue,
  type PlanFences,
} from "./next-tasks";
import { TrackerUnavailableError, type Tracker } from "../tracker/types";
import { join } from "node:path";

// Moved to the frontier tool (#810) so `--take-one` can claim a closable parent
// itself; re-exported so every importer of the gate keeps compiling. The
// plan fences are not: their importers read `next-tasks.ts` itself (#314).
export { closableParent, type OpenIssue } from "./next-tasks";

// The blocking wait is the gate runner's (#315): this gate answers one poll
// (`coderPoll`) and the runner waits, prints and hands back. Its helpers are
// not re-exported: every module takes them from the runner itself (#326).
import {
  gateMain,
  outcomeLine,
  parseInterval,
  projectHeld,
  realWorld,
  runnerWaitingLine,
  type GateDefinition,
  type PollAnswer,
  type PollContext,
  type WorkFields,
} from "../loop/gate-runner";
import {
  DEFAULT_HOLD_BUDGET_HOURS,
  budgetSpent,
  compactDuration,
  describeSubject,
  gateVerdictPath,
  holdAge,
  holdBudgetHours,
  readHeld,
  sameSubject,
  verdictSubject,
  type HeldVerdict,
} from "../claims/gate-verdict-store";
import { leasePathFromGit, readLeaseStore } from "../claims/claim-lease";
import type { Place } from "../claims/loop-turn";
import { spawnSweep } from "../claims/merge-handoff";
import { RALPH_HOME, projectRoot } from "../loop/paths";
import { loadProjectConfig } from "../loop/project-config";
import type { Unread } from "../loop/gate-blind";
import { failureReason, runProbe, type ProbeRun } from "../loop/probe-run";
import { DEFAULT_ROLE, readOnlyCheckout, roleDescriptor, shepherds, type Role } from "../roles/roles";
import { roleOf } from "../models/roster";
import { capText, isCapUnread, parseCap } from "./pr-cap";
import { adoptedBy, provenance, shepherdable, type PullRequest } from "./pull-requests";
import { planIdentity, planLocation } from "./plan";
import { claimsHere, parentsHere, repoScopeOf } from "./repo-route";
import { isRateLimited, retryPolicy, unreadOf } from "./github-rate-limit";
import { forgetStandDown, standDown } from "./quota-stand-down";
import {
  MARK_ARGS,
  MARK_TIMEOUT_MS,
  ORDER_ENV,
  backlogKey,
  backlogPath,
  codeStamp,
  loadBacklog,
  parseMark,
  type BacklogFacts,
  type BacklogOrder,
  type BacklogTicket,
} from "./shared-backlog";

// Generous rather than tuned: past this many open pull requests the shepherd
// probe could miss the loop's own, which is the exact failure it exists to
// prevent. The repo has never been near it.
const PR_LIMIT = 100;

// The maintenance census. It runs on every poll of a steady idle loop — an
// empty frontier with a non-empty closure list is what `plan.md` ships today —
// so it is one call, not per-issue. It is still small beside the frontier
// probe above it, which pages through the open issues (with their blockers),
// the closed issues and the open pull requests.
const ISSUE_LIMIT = 500;

const dim = (s: string): string => `\x1b[2m${s}\x1b[0m`;

/** The prefix of this gate's printed lines and the outcome file's `gate=`. */
const GATE_NAME = "frontier-gate";

/**
 * One reason the gate would spawn, or the reason it would not. A work verdict
 * carries its fields, set where the verdict is built (#324): the supervisor
 * acts on them, never on the wording of `why`, so a title cannot pass for a
 * claim or a pull request.
 */
export type Verdict =
  /** `place`: a new ticket's, in a project with several repositories (#920); absent is work already begun, or a project of one. */
  | { work: true; why: string; fields: WorkFields; place?: Place }
  | { work: false; why: string }
  | {
      work: false;
      undetermined: true;
      why: string;
      /** GitHub throttled the frontier read; the gate backs off instead of polling on schedule. */
      rateLimited?: true;
      retryAfterSeconds?: number | null;
      /**
       * What could not be read, for the blind-gate alert (#634); absent for a fault of this checkout's own.
       * "not-asked": the frontier was left unasked on purpose (#1003).
       */
      unread?: Unread | "not-asked";
      /** Every probe for work already begun was read and found none, so a sibling repository may have the turn (#920). */
      nothingBegun?: true;
    };

/** The frontier's report that GitHub throttled it (`frontier/github-rate-limit.ts`). */
export interface FrontierRateLimit {
  retryAfterSeconds: number | null;
}

/** What `next-tasks.ts --take-one` prints. Only the fields the gate reads. */
export interface TakeOnePick {
  ticket: number | null;
  title: string | null;
  claimed: boolean;
  obstructed: { number: number; reason: string }[];
  /** Where the ticket comes in the order of the whole project (`placeOf`), only when that has several repositories (#920). */
  place?: Place;
  /** Absent from a frontier that predates it. */
  rateLimited?: boolean;
  retryAfterSeconds?: number | null;
  /**
   * The pick is an open closure parent from the plan's `## Parent closure
   * exceptions`, handed out as a claimed unit (#810). Absent from a frontier
   * that predates it, which reads as an ordinary ticket.
   */
  closure?: boolean;
  /**
   * Per-reason counts of tickets waiting on a person, printed on an empty pick
   * (#811). Parsed JSON, so untrusted: read only through `waitingOnOperatorNote`.
   */
  waitingOnOperator?: unknown;
  /**
   * The unblocked tickets an empty pick could not offer (`HeldTickets`).
   * Untrusted like the field above: read only through `heldTicketsNote`.
   */
  held?: unknown;
  /** The cap on open pull requests, when it withheld every ticket (#921). Untrusted: read only through `parseCap`. */
  cap?: unknown;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

/** How many ungrouped tickets the note names per spec; a whole tree could be ungrouped. */
const UNGROUPED_NAMED = 3;

/**
 * The " — N unblocked but held ..." suffix for an empty frontier, naming the
 * ungrouped tickets that keep a spec to one ticket at a time, or "" when there
 * is nothing to say. A malformed field reads as absent, as in
 * `waitingOnOperatorNote`.
 */
export function heldTicketsNote(field: unknown): string {
  if (typeof field !== "object" || field === null) return "";
  const { total, collapsed } = field as Record<string, unknown>;
  if (!isCount(total) || !Array.isArray(collapsed)) return "";
  const causes: string[] = [];
  for (const entry of collapsed as unknown[]) {
    if (typeof entry !== "object" || entry === null) return "";
    const { spec, held, ungrouped } = entry as Record<string, unknown>;
    if (!isCount(spec) || !isCount(held) || !Array.isArray(ungrouped)) return "";
    if (ungrouped.length === 0 || !ungrouped.every(isCount)) return "";
    const named = ungrouped.slice(0, UNGROUPED_NAMED).map((n) => `#${n}`).join(" ");
    const more = ungrouped.length > UNGROUPED_NAMED ? ` and ${ungrouped.length - UNGROUPED_NAMED} more` : "";
    causes.push(`; ${held} of them under #${spec} because of no staffing group on ${named}${more}`);
  }
  return ` — ${total} unblocked but held behind another ticket in their staffing group${causes.join("")}`;
}

/**
 * The " — N waiting on an operator (reason count, ...)" suffix for an empty
 * frontier, or "" when there is nothing to say. A malformed field (non-object,
 * negative or fractional count, a reason it does not know) is treated as
 * absent: the gate then reads exactly as it did before #811, rather than
 * printing a wrong number.
 */
export function waitingOnOperatorNote(field: unknown): string {
  if (typeof field !== "object" || field === null || Array.isArray(field)) return "";
  const record = field as Record<string, unknown>;
  // A key this gate does not know is a reason from a newer frontier: summing
  // only the known ones would print a confidently low total, so say nothing.
  const known: ReadonlySet<string> = new Set(HUMAN_REASONS);
  if (Object.keys(record).some((key) => !known.has(key))) return "";
  const counts: [string, number][] = [];
  for (const reason of HUMAN_REASONS) {
    // A missing key is a zero: an older frontier may know fewer reasons.
    if (!(reason in record)) continue;
    const value = record[reason];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return "";
    if (value > 0) counts.push([reason, value]);
  }
  const total = counts.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) return "";
  return ` — ${total} waiting on an operator (${counts.map(([reason, count]) => `${reason} ${count}`).join(", ")})`;
}

/** An open issue carrying this loop's `-wip` label — an unfinished claim. */
export interface ClaimedIssue {
  number: number;
}

/** Work that exists only in this loop's current checkout. */
export interface LocalRecovery {
  branch: string | null;
  ahead: number;
  /** TRACKED modifications only — see `probeLocalRecovery` for why. */
  dirty: boolean;
  /** A finalized squash-merged branch still has commits "ahead" of main. */
  finalizedMergedPullRequest?: boolean;
}

/**
 * This loop's claims minus those whose pull request another roster loop has
 * adopted (#424). The claim's `<loop>-wip` stays on the issue while the medic
 * works its pull request, so without this the gate would resume a claim an
 * iteration must leave alone — and spin. Read from the pull requests already
 * listed, no new call: unreadable (`null`) leaves the claims as they are, and
 * the prompt is the fence then.
 */
export function liveClaims(
  claims: ClaimedIssue[] | null | undefined,
  prs: PullRequest[] | null,
  loop: LoopName,
): ClaimedIssue[] | null | undefined {
  if (prs === null || claims === null || claims === undefined) return claims;
  const adopted = (n: number): boolean =>
    prs.some(
      (pr) =>
        provenance().exec(pr.body ?? "")?.[1]?.toLowerCase() === loop &&
        typeof pr.headRefName === "string" &&
        // `<loop>/<n>` with or without a slug, as `frontier/next-tasks.ts` parses branches.
        (pr.headRefName === `${loop}/${n}` || pr.headRefName.startsWith(`${loop}/${n}-`)) &&
        adoptedBy(pr, loop) !== null,
    );
  return claims.filter((claim) => !adopted(claim.number));
}

/**
 * What `next.ts --recover <n>` answered about one claim: re-leased, or given
 * up with a reason. `null` is "could not tell" — the run failed or printed
 * nothing readable.
 */
export type RecoverAnswer = { recovered: boolean; refusal: string | null } | null;
export type RecoverClaim = (n: number) => Promise<RecoverAnswer>;

/**
 * The recover run's answer, from the last non-empty line of stdout (the
 * launcher may write notes around it, as `parsePick` explains). Anything but
 * a boolean `recovered` is unreadable.
 */
export function parseRecovery(stdout: string): RecoverAnswer {
  const line = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .at(-1);
  if (line === undefined) return null;
  try {
    const parsed = JSON.parse(line) as { recovered?: unknown; refusal?: unknown } | null;
    if (typeof parsed !== "object" || parsed === null || typeof parsed.recovered !== "boolean") return null;
    return { recovered: parsed.recovered, refusal: typeof parsed.refusal === "string" ? parsed.refusal : null };
  } catch {
    return null;
  }
}

/**
 * This loop's claims, each re-leased before the gate resumes it (#275). A
 * restarted supervisor finds its claim by label alone, and no lease names the
 * new run, so once the old run's lease lapses another loop reads the ticket as
 * abandoned and builds it too. Only a definite refusal drops a claim: another
 * loop holds it now, or it is closed or unlabelled, so resuming it would build
 * somebody else's ticket. An unknown answer (null, or a throw) keeps the claim
 * — the behaviour before #275 — since a gate that dropped claims it could not
 * check would walk onto new work and strand its own (house rule 1). Without
 * `recover` (a hand-run gate, which must never write) every claim is kept.
 *
 * One at a time: each run takes the claim lock, and parallel runs would only
 * queue on it or come back busy.
 */
export async function recoverableClaims(
  claims: ClaimedIssue[],
  recover?: RecoverClaim,
  log: (line: string) => void = (line) => console.error(line),
): Promise<ClaimedIssue[]> {
  if (recover === undefined) return claims;
  const kept: ClaimedIssue[] = [];
  for (const [index, claim] of claims.entries()) {
    // Only the claim the gate resumes — the first one kept — is re-leased: a
    // run holds one lease, and `claimLease` drops every other lease of the run,
    // so re-leasing a second claim would move the lease off the one resumed.
    // The rest stay fenced by their label, which no reclaim takes without a lease.
    if (kept.length > 0) return [...kept, ...claims.slice(index)];
    let answer: RecoverAnswer;
    try {
      answer = await recover(claim.number);
    } catch {
      answer = null;
    }
    if (answer !== null && !answer.recovered) {
      log(`frontier-gate: gave up claim #${claim.number} — ${answer.refusal ?? "recovery refused"}`);
      continue;
    }
    kept.push(claim);
  }
  return kept;
}

/**
 * The shepherd answer, shared by `decide` and `probe`. Shared rather than
 * duplicated because `probe` skips the frontier entirely when this hits: with
 * the check written out twice, reordering `decide` would silently turn that
 * short-circuit into an "undetermined" and nothing would fail.
 */
function shepherdVerdict(prs: PullRequest[] | null, loop: LoopName): Verdict | null {
  const pr = prs === null ? null : shepherdable(prs, loop);
  const display = `${loop[0]!.toUpperCase()}${loop.slice(1)}`;
  if (pr === null) return null;
  return { work: true, why: `${display} PR #${pr.number} to shepherd`, fields: { watchPr: pr.number, held: true } };
}

/** Why each unreadable probe could not be read (#633). Absent or null is "no reason known". */
export interface ProbeReasons {
  prs?: string | null;
  claims?: string | null;
  frontier?: string | null;
  localRecovery?: string | null;
}

/** The reason as a verdict's last words, or nothing: with none known the verdict reads as it did before #633. */
const because = (reason: string | null | undefined): string => (reason ? `: ${reason}` : "");

/** What the probes came back with. `null` is always "could not read". */
export interface Probes {
  prs: PullRequest[] | null;
  pick: TakeOnePick | null;
  /**
   * This loop's open `-wip` issues; one entry is enough to spawn. `null` means
   * the probe ran and could not be read, which vetoes a definitive stop below.
   * Left absent entirely (as callers that predate the probe do) it takes no
   * part in the answer at all.
   */
  claims?: ClaimedIssue[] | null;
  /** Local-only state that must wake the iteration before frontier selection. */
  localRecovery?: LocalRecovery | null;
  /** Absent when the frontier answered, since the question is then moot. */
  closableParent?: number | null;
  /** Set when the frontier could not be read because GitHub throttled it. */
  frontierRateLimit?: FrontierRateLimit | null;
  /** Printed with an undetermined verdict only; never part of the decision. */
  reasons?: ProbeReasons;
}

/**
 * The local state an iteration could act on, or `null` for a checkout with
 * nothing in it. Narrowed rather than asserted back: the callers below read
 * its fields, and a `!` there would turn a reordering into a runtime crash.
 */
const strayCheckout = (local: LocalRecovery | null | undefined): LocalRecovery | null =>
  local !== undefined &&
  local !== null &&
  (local.dirty || (local.ahead > 0 && local.finalizedMergedPullRequest !== true))
    ? local
    : null;

/**
 * The same reading, for a role that must leave the checkout clean and detached,
 * means the opposite thing — so it is named rather than acted on.
 *
 * For a coder, uncommitted work or an unpushed commit is the one thing the
 * frontier cannot express and an iteration must see first. For a triager it is
 * a BUG REPORT: its prompt never edits a file, so an iteration woken for one
 * would read the worktree, find nothing it may do, and come back blocked — and
 * a gate that keeps insisting on work the iteration keeps not finding is
 * exactly `BLOCKED_STREAK_LIMIT`, the halt `probeLocalRecovery` describes.
 *
 * The repair is not the gate's either: the gate is read-only, and `ralph.sh`'s
 * `role_invariant` saves the diff and restores the checkout at the end of an
 * iteration — WHENEVER one next runs, which is why the note says that and not
 * "the next iteration". With an empty bucket and a dirty worktree nothing
 * spawns, so the state can persist while the loop idles; what it must not do
 * is vanish, so every verdict below carries this.
 */
function violationNote(local: LocalRecovery | null | undefined, role: Role): string {
  const stray = readOnlyCheckout(role) ? strayCheckout(local) : null;
  if (stray === null) return "";
  const what = stray.dirty
    ? "the worktree dirty"
    : `${stray.ahead} commit(s) on ${stray.branch ?? "detached HEAD"}`;
  return ` (the ${role} left ${what}; its invariant check restores that whenever an iteration next runs)`;
}

/**
 * Turn the probes into one answer. Pure, because this is the whole decision and
 * everything around it is a subprocess.
 *
 * The order mirrors `prompt.md` §1 exactly — shepherd, then frontier, then a
 * closable spec — because the gate's only job is to predict what an iteration
 * would do. Reordering it here would make the gate wait through work, or spawn
 * into none.
 *
 * `null` for a probe means it could not be run or could not be parsed. An
 * undetermined frontier is only reported when nothing definite was found: a
 * readable pull request is enough on its own, and reporting "could not tell"
 * over an answer we already have would be a lie about the state.
 */
export function decide(probes: Probes, loop: LoopName = "ralph", role: Role = DEFAULT_ROLE): Verdict {
  const { pick } = probes;
  // Three states, not two. `prs: null` means "the probe ran and could not be
  // read", which every branch below is written around; for a role that opens
  // no pull request the probe was never ASKED, and the two must not be
  // conflated. Read as unreadable, a triager's every poll would carry a
  // caveat about pull requests that cannot exist and then wait undetermined
  // forever on the branch at the end of this function.
  const asked = shepherds(role);
  const prs = asked ? probes.prs : null;

  if (asked) {
    const shepherd = shepherdVerdict(prs, loop);
    if (shepherd !== null) return shepherd;
  }

  // Priority 1 also covers a resumable claim. prompt.md's handoff rails and
  // docs/operations.md "Stop it" leave a killed iteration's `<loop>-wip` in place so the
  // next iteration resumes it — but the frontier tool excludes every `*-wip`
  // ticket as claimed, that fence being what keeps loops off each other's
  // work. Without this probe, a supervisor whose loop holds a half-finished
  // claim and faces an otherwise held or empty frontier would stop forever
  // beside work its own next iteration would have resumed.
  //
  // The probe filters on THIS loop's label only: the other loop's claim is
  // live work an iteration must not take, and reporting it would spawn an
  // iteration that reads it, leaves it alone, and exits blocked — the exact
  // spin the gate exists to prevent.
  // Computed before the first verdict can form, because EVERY answer has to be
  // able to carry it. Three of the ones below are undetermined waits, which
  // are precisely the verdicts that repeat for hours — losing the violation
  // there would lose it in the only state where it accumulates.
  const violation = violationNote(probes.localRecovery, role);
  const reasons = probes.reasons ?? {};

  const claims = liveClaims(probes.claims, prs, loop) ?? null;
  const claim = claims === null ? null : (claims[0] ?? null);
  if (claim !== null) {
    return {
      work: true,
      why: `issue #${claim.number} carries this loop's unfinished claim — an iteration resumes it under §1 priority 1${violation}`,
      fields: { held: true },
    };
  }

  const local = probes.localRecovery;
  const stray = strayCheckout(local);
  if (stray !== null && !readOnlyCheckout(role)) {
    const branch = stray.branch ?? "detached HEAD";
    return {
      work: true,
      why: `local recovery work on ${branch} — inspect it before the frontier`,
      fields: { held: true },
    };
  }

  if (local === null) {
    return { work: false, undetermined: true, why: `local recovery state could not be read${violation}${because(reasons.localRecovery)}` };
  }

  // An unreadable shepherd probe does NOT veto a lower-priority answer, and
  // that is deliberate. This gate is a boolean — "is there anything for an
  // iteration to do" — and it never tells the iteration WHICH work to take:
  // §0 re-lists the pull requests and §1 re-applies its own ordering inside
  // the iteration. So spawning on a known frontier ticket while this probe
  // failed loses nothing; if a stamped pull request does exist, the iteration
  // finds it and shepherds it.
  //
  // Vetoing would cost a great deal. A persistently unreadable `gh pr list` —
  // malformed JSON after a `gh` upgrade, an API hiccup — would block the gate
  // forever while tickets sat ready, turning a cosmetic uncertainty into the
  // exact deadlock this whole file exists to prevent.
  //
  // What the failure must not do is vanish, so it rides along in the report.
  const caveat = asked && prs === null ? " (open PRs unreadable; the iteration re-checks)" : "";
  // Both notes ride on every answer that is not itself about them.
  const notes = caveat + violation;

  if (pick !== null && pick.ticket !== null) {
    const placed = pick.place === undefined ? {} : { place: pick.place };
    // The frontier now hands out a drained closure parent itself (#810); name
    // it the way the census fallback below does, so the report says what the
    // iteration will actually do rather than calling maintenance a ticket.
    if (pick.closure === true) {
      return {
        work: true,
        why: `spec #${pick.ticket} has no open children left — closing it is the task${notes}`,
        // A spec to close: no ticket to race for, not claimed, not held.
        fields: {},
        ...placed,
      };
    }
    const title = pick.title ?? "";
    let named = `frontier ticket #${pick.ticket} — ${title}`.trimEnd();
    // A supervisor started before #324 and the gate verdict record still read
    // a work line ending in `CLAIM_HELD_NOTE` as already claimed (`ralph.sh`
    // reads `claimed=` from the outcome file only, #325). This
    // pick is NOT claimed, so a title that happens to end in those words is
    // quoted to break the suffix; every other title is left exactly as it was.
    if ((named + notes).endsWith(CLAIM_HELD_NOTE)) named = `frontier ticket #${pick.ticket} — "${title}"`;
    return { work: true, why: named + notes, fields: { ticket: pick.ticket }, ...placed };
  }

  // The census fallback: a frontier that predates #810 never offers a closure
  // parent itself, so the gate still asks. Only on a frontier that came back
  // empty WITH NO OBSTRUCTIONS: a held or unreadable frontier is not an empty
  // one, and spawning on maintenance there would take a task §1 would not.
  const closable = probes.closableParent ?? null;
  if (closable !== null && pick !== null && pick.obstructed.length === 0) {
    return {
      work: true,
      why: `spec #${closable} has no open children left — closing it is the task${notes}`,
      fields: {},
    };
  }

  // Throttling is named, not folded into "could not be read": it clears on
  // its own, and the supervisor waits it out with backoff and jitter so loops
  // sharing one account do not come back in lockstep. Still undetermined: it
  // says nothing about the backlog, so it must never read as "no work".
  const throttled = probes.frontierRateLimit ?? null;
  if (pick === null && throttled !== null) {
    // Named `requested` rather than `asked`: that word is already this
    // function's boolean for whether the shepherd probe ran.
    const requested = throttled.retryAfterSeconds === null ? "" : ` (GitHub asked for ${throttled.retryAfterSeconds}s)`;
    return {
      work: false,
      undetermined: true,
      rateLimited: true,
      retryAfterSeconds: throttled.retryAfterSeconds,
      why: `GitHub rate-limited the frontier read${requested}${violation}`,
    };
  }
  if (asked && prs === null && pick === null) {
    // One reason only: both probes usually fail on the same cause, and the line is read at a glance.
    const reason = because(reasons.prs || reasons.frontier);
    return { work: false, undetermined: true, why: `neither probe could be read${violation}${reason}` };
  }
  if (pick === null) {
    return { work: false, undetermined: true, why: `the frontier could not be read${violation}${because(reasons.frontier)}` };
  }

  // Reached only when nothing definite was found. Here the unread half IS the
  // decision — a shepherdable pull request would have been reason enough to
  // spawn — so this waits rather than reporting an empty backlog.
  if (asked && prs === null) {
    return { work: false, undetermined: true, why: `open PRs could not be read${violation}${because(reasons.prs)}` };
  }

  // The two verdicts below are terminal for an ungated supervisor, so they
  // require the recovery probe to have actually answered. A claim list that
  // could not be read might be hiding exactly the stranded work the probe
  // exists to surface; undetermined waits rather than stops.
  if (probes.claims === null) {
    return {
      work: false,
      undetermined: true,
      why: `this loop's claim list could not be read${violation}${because(reasons.claims)}`,
    };
  }

  const cap = parseCap(pick.cap);
  if (cap !== null) return { work: false, why: `no new ticket: ${capText(cap)}${violation}` };

  // Candidates existed but every one was held or raced. That is not an empty
  // frontier, and saying "nothing is ready" would misreport a busy backlog as
  // a drained one — but it is still nothing for THIS supervisor to take.
  if (pick.obstructed.length > 0) {
    const held = pick.obstructed.map((o) => `#${o.number}`).join(" ");
    return { work: false, why: `every frontier candidate is held (${held})${violation}` };
  }

  return { work: false, why: `the frontier is empty${heldTicketsNote(pick.held)}${waitingOnOperatorNote(pick.waitingOnOperator)}${violation}` };
}

/**
 * The line printed on every poll that finds nothing. It carries a wall-clock
 * time and how long the wait has run, because the one thing this output has to
 * prove is that the supervisor is idle rather than dead — and a line with no
 * clock in it proves nothing once it has scrolled past.
 */
export function waitingLine(
  verdict: Verdict,
  state: { poll: number; waitingSince: Date; now: Date; intervalSeconds: number },
): string {
  // The runner's own line (#315), so this export and the live wait cannot drift.
  const { intervalSeconds, ...rest } = state;
  return runnerWaitingLine(GATE_NAME, verdict.why, { ...rest, waitSeconds: intervalSeconds });
}

/**
 * What a blocking poll does with its verdict, given the held-verdict record
 * (#771). Pure, so the sequences are pinned without a process:
 *
 *   report   — work the record does not hold (or no record): spawn, as before
 *   wait     — no work, or an undetermined verdict: today's wait, unchanged
 *   hold     — the held subject again: wait instead of re-spawning on it
 *   budget   — the held subject again, budget spent and not yet notified: hand back once
 *   release  — a definite "no work" while holding: hand back so the supervisor marks it released
 *
 * An undetermined verdict (throttled included) says nothing about the held
 * subject, so it never releases one. A RELEASED record holds nothing: work on
 * any subject is reported (the supervisor's write re-holds a subject that came
 * back, on its original clock), and no work is a plain wait, never a second
 * release.
 */
export type HoldDecision = "report" | "wait" | "hold" | "budget" | "release";

export function holdDecision(
  verdict: Verdict,
  held: HeldVerdict | null,
  now: Date,
  budgetHours: number,
): HoldDecision {
  if (held !== null && held.released) return verdict.work ? "report" : "wait";
  if (verdict.work) {
    if (held === null || !sameSubject(verdictSubject(verdict.why), held)) return "report";
    // Notified once already: keep holding silently rather than handing back a second time.
    return !held.notified && budgetSpent(held, now, budgetHours) ? "budget" : "hold";
  }
  if ("undetermined" in verdict && verdict.undetermined) return "wait";
  return held === null ? "wait" : "release";
}

/**
 * What the budget hand-back names between its dashes: the held subject, since
 * when, and for how long. The runner prints it as `hold budget spent — … —
 * after poll N`.
 */
function heldText(held: HeldVerdict, now: Date): string {
  return `${describeSubject(held)} held since ${held.first} (${compactDuration(holdAge(held, now))})`;
}

/** The hand-back line once a hold's budget is spent; `ralph.sh` reads the poll from the outcome file's `poll=`. */
export function holdBudgetLine(held: HeldVerdict, now: Date, poll: number): string {
  return outcomeLine(GATE_NAME, { kind: "hold-budget", held: heldText(held, now), poll });
}

/** The hand-back when a held verdict turned into a definite "no work". */
export function holdReleasedLine(verdict: Verdict): string {
  // `poll` is not part of this line; the outcome type carries it for the file.
  return outcomeLine(GATE_NAME, { kind: "hold-released", reason: verdict.why, poll: 0 });
}

/** The verdict a holding poll reports in its waiting line, so the log says why work is not taken. */
export function holdingVerdict(verdict: Verdict, held: HeldVerdict): Verdict {
  return {
    work: false,
    why: `holding on an unchanged verdict (${describeSubject(held)}, held since ${held.first}): ${verdict.why}`,
  };
}

/** How long each kind of probe may run before it counts as unreadable (#633). */
export interface ProbeLimits {
  /** One `gh` or `git` read. */
  readMs: number;
  /** One frontier run, dry run and claim alike. */
  frontierMs: number;
}

/**
 * A `gh` or `git` read is one question, so a minute is a hang. A frontier run
 * is many, and it may first wait out the whole rate-limit budget and then the
 * claim lock before it answers: a limit without both would cut off a run that
 * was working as designed. The five minutes on top are for the reads themselves.
 */
export function probeLimits(env: Record<string, string | undefined>): ProbeLimits {
  return {
    readMs: 60_000,
    frontierMs: retryPolicy(env).budgetSeconds * 1000 + CLAIM_LOCK_TIMEOUT_MS + 300_000,
  };
}

/** What one probe read, or `value: null` and why it could not. */
interface Answer<T> {
  value: T | null;
  reason: string | null;
  /** The wait a throttled tracker read was given. Its reason does not say it in words `unreadOf` knows. */
  throttle?: { retryAfterSeconds: number | null };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * An in-process tracker read (Linear, Jira) held to the same limit as a command.
 * It cannot be killed, only left behind: the poll goes on without its answer.
 */
export async function trackerRead<T>(read: () => Promise<T>, limits: Pick<ProbeLimits, "readMs">): Promise<Answer<T>> {
  let timer: NodeJS.Timeout | undefined;
  const cutOff = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the tracker timed out after ${limits.readMs / 1000}s`)), limits.readMs);
  });
  try {
    return { value: await Promise.race([read(), cutOff]), reason: null };
  } catch (error) {
    const throttle = isRateLimited(error) ? { retryAfterSeconds: error.retryAfterSeconds } : undefined;
    return { value: null, reason: failureReason(messageOf(error)), throttle };
  } finally {
    clearTimeout(timer);
  }
}

/** An entry of a `gh … list --json number,…` answer; anything else would throw where it is read. */
const isNumbered = (entry: unknown): boolean =>
  typeof entry === "object" && entry !== null && typeof (entry as { number?: unknown }).number === "number";

/** One `gh … list --json number,…` read. */
async function ghList<T extends { number: number }>(args: string[], limits: ProbeLimits): Promise<Answer<T[]>> {
  const { ok, stdout, reason } = await runProbe("gh", args, { timeoutMs: limits.readMs });
  if (!ok) return { value: null, reason };
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (Array.isArray(parsed) && parsed.every(isNumbered)) return { value: parsed as T[], reason: null };
  } catch {
    // Falls through to the same reason as JSON of the wrong shape.
  }
  return { value: null, reason: "gh printed no readable JSON" };
}

/**
 * Re-lease claim `n` for this run under the claim lock (#275). A failed run is
 * `null` whatever it printed: its answer, if any, cannot be trusted.
 */
const RECOVER_TIMEOUT_MS = 120_000;

async function recoverClaim(n: number): Promise<RecoverAnswer> {
  // Bounded: the run waits up to a minute for the claim lock and then reads the
  // tracker, and a hung read must not hold the gate on every own-claim poll.
  // A killed run is an unknown answer, which keeps the claim.
  const { ok, stdout } = await runProbe("bun", [join(RALPH_HOME, "frontier", "next.ts"), "--recover", String(n)], {
    timeoutMs: RECOVER_TIMEOUT_MS,
  });
  return ok ? parseRecovery(stdout) : null;
}

/**
 * The frontier's own answer, as JSON. The launcher (`frontier/next.ts`) writes
 * an explanatory note to stderr and `bun run` may prefix the invocation, so
 * the JSON is taken from the last non-empty line of stdout rather than from
 * the whole stream.
 */
export function parsePick(stdout: string): TakeOnePick | null {
  const line = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .at(-1);
  if (line === undefined) return null;
  try {
    const parsed = JSON.parse(line) as TakeOnePick;
    if (typeof parsed !== "object" || parsed === null || !("ticket" in parsed)) return null;
    const obstructed: unknown = parsed.obstructed ?? [];
    // `decide` reads every entry's number: another shape is unreadable, not a crash.
    if (!Array.isArray(obstructed) || !obstructed.every(isNumbered)) return null;
    return { ...parsed, obstructed };
  } catch {
    return null;
  }
}

/** What one frontier run said. */
export interface FrontierOutcome {
  pick: TakeOnePick | null;
  rateLimit: FrontierRateLimit | null;
  /** Why the run could not be read; absent when it could, or when nothing is known. */
  reason?: string;
}

/** `runProbe`'s own words for a frontier run it cut off. */
const CUT_OFF = /^bun timed out after \d+(\.\d+)?m?s$/;

/** The non-empty `error` of a failed run's JSON: the frontier's own words, ahead of whatever stderr ended on. */
function frontierError(parsed: TakeOnePick | null): string | null {
  const error = (parsed as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() !== "" ? failureReason(error) : null;
}

/**
 * What one `--take-one` run said. A failed run is unreadable — its
 * JSON carries `error` and would otherwise look like an empty frontier —
 * unless that JSON says GitHub throttled it, which is an answer of its own.
 *
 * `reason` is `runProbe`'s for a failed run. A timeout keeps it: whatever the
 * run printed before it was cut off is not why it did not answer.
 */
export function frontierOutcome(ok: boolean, stdout: string, reason?: string | null): FrontierOutcome {
  const parsed = parsePick(stdout);
  if (ok) {
    if (parsed !== null) return { pick: parsed, rateLimit: null };
    return { pick: null, rateLimit: null, reason: "the frontier printed no readable JSON" };
  }
  if (parsed?.rateLimited === true) {
    return { pick: null, rateLimit: { retryAfterSeconds: parsed.retryAfterSeconds ?? null } };
  }
  if (!reason) return { pick: null, rateLimit: null };
  return { pick: null, rateLimit: null, reason: CUT_OFF.test(reason) ? reason : (frontierError(parsed) ?? reason) };
}

/**
 * The frontier's argv, built in one place for the dry-run probe and the claim
 * alike: a claim run that fenced differently from the probe it follows could
 * claim a ticket the probe never offered, or one the iteration's own
 * `--exclude` refuses.
 */
function frontierArgs(fences: PlanFences, role: Role, dryRun: boolean, exclude: readonly number[] = []): string[] {
  const args = [join(RALPH_HOME, "frontier", "next.ts"), "--take-one"];
  if (dryRun) args.push("--dry-run");
  // The one fence §1 passes by hand — a durable local list. The rescue limit
  // used to be a second one, counted from the journal, and the gate could not
  // see it: on 2026-09-22 the iterations kept excluding #1099 over rescues the
  // operator had already cleared, the gate kept naming it, and ralph halted on
  // the disagreement. It is now the `<loop>-blocked` label only, which the
  // frontier reads for both of us; open-PR references are the frontier's own
  // fence too. Without this list the gate reports work for a ticket the
  // iteration refuses, spending an Opus turn per cycle learning that — the
  // exact waste it exists to prevent.
  for (const number of fences.outOfScope) args.push("--exclude", String(number));
  // The claim's own extra fence (`ClaimContext.exclude`): empty for every dry
  // run and for a claim with no active hold, so those argv stay as they were.
  for (const number of exclude) args.push("--exclude", String(number));
  // The closure list is a fence for a TRIAGER and a task for a coder, so it is
  // passed for one and not the other. Closing a drained spec is `prompt.md`
  // §1's maintenance job, reached only when the coder's frontier is empty;
  // triaging that same spec — staffing its tree, or taking it into intake for
  // want of a state label — would put `<loop>-wip` on the issue the plan says
  // is somebody else's closure task, and hide it from the coder that would
  // have closed it.
  if (role !== DEFAULT_ROLE) {
    for (const number of fences.closureParents) args.push("--exclude", String(number));
  }
  // Only a non-coder role asks for one, so a coder's argv is byte-identical to
  // what it always was. That is not just tidiness: `frontier/next.ts`
  // materialises its payload from the harness's `origin/main`, so a flag this
  // gate sends before that payload knows it would fail every coder's probe. A
  // role that could send it cannot exist until the roster names one.
  if (role !== DEFAULT_ROLE) args.push("--role", role);
  return args;
}

async function runFrontier(args: string[], limits: ProbeLimits, order?: BacklogOrder): Promise<FrontierOutcome> {
  // In the environment, not a flag: a pinned frontier that predates it ignores it and reads live.
  const env = order === undefined ? undefined : { ...process.env, [ORDER_ENV]: JSON.stringify(order) };
  const { ok, stdout, reason } = await runProbe("bun", args, { timeoutMs: limits.frontierMs, env });
  return frontierOutcome(ok, stdout, reason);
}

async function probeFrontier(fences: PlanFences, role: Role, limits: ProbeLimits, order?: BacklogOrder): Promise<FrontierOutcome> {
  // `--dry-run` is what keeps every poll read-only, and it is not an
  // optimisation: without it each poll would claim a ticket the supervisor may
  // never spawn for. Never remove it from this call site — the one claim the
  // gate takes is `claimFrontier`'s, at report time, under `--claim` only.
  return runFrontier(frontierArgs(fences, role, true), limits, order);
}

/**
 * The marker a won claim adds to the "frontier ticket #N — title" verdict, so
 * the supervisor can tell a ticket this gate already holds from one the
 * session still has to claim. The supervisor acts only on the verdict's
 * fields (`claimed`, `ticket`; #324, #325); this exact suffix is still read by
 * supervisors started before #324 and by the gate verdict record
 * (`claims/gate-verdict-store.ts`): change them together. Appended
 * after the title, so the verdict still matches `^frontier ticket #([0-9]+)`
 * — except on a claimed closure parent, worded `spec #N has no open children
 * left …` on purpose (see `claimVerdict`), marked claimed all the same.
 */
export const CLAIM_HELD_NOTE = " — claim held by this loop";

/**
 * Everything a claim needs from the poll that reported the ticket: the fences
 * the dry run was asked with (the claim must ask the same) and the probes its
 * verdict was formed from (a lost claim is re-read through `decide`).
 */
export interface ClaimContext {
  fences: PlanFences;
  probes: Probes;
  loop: LoopName;
  /** The ticket the dry run offered, named in a lost race. */
  offered: number;
  /**
   * Tickets the claim run alone also excludes: the subject of an active #771
   * hold, which the claim could otherwise walk onto after losing `offered` to
   * a sibling. Never passed to the dry run, whose pick the hold is judged on.
   */
  exclude?: number[];
}

/**
 * The verdict a real `--take-one` produced. Pure, so every outcome is pinned
 * without a process.
 *
 * Won is `claimed` with a ticket, whatever `obstructed` holds: the claim may
 * lose the offered ticket to a sibling and take the next one, and the verdict
 * must name the ticket now HELD, never the one that slipped away. Anything
 * else is not work: a readable loss reads as `decide` would read an empty or
 * held pick, and an unreadable or throttled run is undetermined — a wait, so
 * a flaky claim can never spawn a session onto a ticket nobody holds.
 */
export function claimVerdict(
  outcome: FrontierOutcome,
  context: Omit<ClaimContext, "fences">,
): Verdict {
  const { pick, rateLimit } = outcome;
  if (pick !== null && pick.claimed === true && pick.ticket !== null) {
    // The real take-one can hand out a drained closure parent (#810) when the
    // offered ticket went to a sibling. It is held all the same, but it is
    // maintenance, not a frontier ticket: worded as `decide` words one, and
    // its fields name no ticket, so the supervisor does not take it for a
    // ticket the session must work.
    // The deliberate exception to the `^frontier ticket #` shape
    // `CLAIM_HELD_NOTE` describes: `claims/gate-verdict-store.ts`'s `verdictSubject`
    // reads this wording as a `closable-spec` subject, which the #771 hold
    // record keys on, and §1 treats it as maintenance. It still ends with the
    // marker, which a supervisor from before #324 reading the line reads as
    // claimed (today's reads `claimed=yes` from the outcome file).
    // The plan-violation note rides along as `decide` carries it, ahead of the
    // marker so the line still ends with it.
    const violation = violationNote(context.probes.localRecovery, DEFAULT_ROLE);
    if (pick.closure === true) {
      return {
        work: true,
        why: `spec #${pick.ticket} has no open children left — closing it is the task${violation}${CLAIM_HELD_NOTE}`,
        fields: { claimed: true },
      };
    }
    const named = `frontier ticket #${pick.ticket} — ${pick.title ?? ""}`.trimEnd();
    return { work: true, why: named + violation + CLAIM_HELD_NOTE, fields: { ticket: pick.ticket, claimed: true } };
  }
  const race = `claim race lost for #${context.offered}`;
  if (pick === null) {
    // The claim run's own reason: the dry run before it is another run, and it answered.
    const reasons = { ...context.probes.reasons, frontier: outcome.reason ?? null };
    const verdict = decide(
      { ...context.probes, pick: null, frontierRateLimit: rateLimit, reasons },
      context.loop,
      DEFAULT_ROLE,
    );
    return notWork(verdict, `${verdict.why} (claim run for #${context.offered})`);
  }
  // Ticket and closure normalised away, so `decide` gives its own empty or
  // all-held verdict rather than reporting the unclaimed ticket as work.
  const verdict = decide(
    { ...context.probes, pick: { ...pick, ticket: null, closure: undefined }, frontierRateLimit: null },
    context.loop,
    DEFAULT_ROLE,
  );
  return notWork(verdict, `${race} — ${verdict.why}`);
}

/**
 * `verdict` as a no-work answer worded `why`. A work verdict drops its fields
 * with its `work`: a lost claim names no ticket, claim or pull request.
 */
function notWork(verdict: Verdict, why: string): Verdict {
  return verdict.work ? { work: false, why } : { ...verdict, why };
}

/**
 * Claim the ticket the dry run offered. Never throws: `runProbe` does not,
 * and a failed run is `claimVerdict`'s undetermined wait. A run cut off after it
 * labelled the ticket loses nothing: the session the dry run's verdict spawns,
 * or the next poll, finds the label as this loop's own claim.
 */
export async function claimFrontier(
  context: ClaimContext,
  limits: ProbeLimits = probeLimits(process.env),
): Promise<Verdict> {
  const args = frontierArgs(context.fences, DEFAULT_ROLE, false, context.exclude ?? []);
  return claimVerdict(await runFrontier(args, limits), context);
}

/** `plan.md`'s fences; an unreadable plan fences nothing rather than stalling. */
async function readPlanFences(limits: ProbeLimits): Promise<PlanFences> {
  // Read out of origin/main, matching prompt.md §0's journal rule: a checkout
  // is one loop's view and may lag main mid-ticket — the freshness guard lets
  // exactly that run — while origin/main is every loop's view. The iteration
  // reads main, and a gate that fenced from a stale plan would predict an
  // iteration that no longer exists. Falls back to the working tree when
  // origin/main cannot answer (no repo, no ref), then to fencing nothing.
  const { baseBranch, plan } = planLocation();
  const identity = planIdentity();
  const shown = await runProbe("git", ["show", `origin/${baseBranch}:${plan}`], { timeoutMs: limits.readMs });
  if (shown.ok && shown.stdout.trim() !== "") return parsePlanFences(shown.stdout, identity);
  try {
    return parsePlanFences(await readFile(plan, "utf8"), identity);
  } catch {
    return { outOfScope: [], closureParents: [] };
  }
}

/**
 * The loop this gate answers for. The supervisor exports its name before the
 * first ask, so the recovery probe filters on THAT loop's `-wip` label;
 * defaulting matches `ralph.sh`'s own default, so a hand-run `--once` from a
 * shell without the export still asks a well-defined question.
 */
function currentLoopName(): LoopName {
  const roster = loopRoster();
  const raw = process.env.RALPH_LOOP_NAME ?? roster[0]!;
  if (!roster.includes(raw)) {
    throw new Error(`frontier-gate: RALPH_LOOP_NAME must be one of ${roster.join(", ")}; got '${raw}'`);
  }
  return raw;
}

/**
 * Which tracker the issue probes ask (felipearos/ralph#333): `"github"` for
 * the `gh` calls below, exactly as before; a Linear or Jira tracker; or null
 * when the project's tracker cannot be reached (no credential yet), which a
 * probe reports as a failure so the gate degrades instead of reading GitHub
 * issues the project does not use. A checkout without a readable config keeps
 * the GitHub probes it always ran.
 */
function probeTracker(): Tracker | "github" | null {
  try {
    const tracker = frontierTracker();
    // In a project of several repositories a bare `gh issue` may read another's (#924).
    return tracker.kind === "github" && tracker.issueRepo === undefined ? "github" : tracker;
  } catch (error) {
    return error instanceof TrackerUnavailableError ? null : "github";
  }
}

/**
 * Whether the frontier's issue reads spend GitHub's quota (#1003). A Linear or
 * Jira project's do not, so its loops never stand down for it.
 */
export function readsGithubIssues(tracker: Pick<Tracker, "kind"> | "github" | null): boolean {
  return tracker === "github" || tracker?.kind === "github";
}

/** Why the project's tracker cannot be reached, or null when it can (or is GitHub's). */
function trackerUnavailableReason(): string | null {
  try {
    frontierTracker();
    return null;
  } catch (error) {
    return error instanceof TrackerUnavailableError ? `the project's tracker is not connected: ${error.message}` : null;
  }
}

/** The reads of one probe that failed (#634). */
export interface ReadFailures {
  prs?: Unread;
  claims?: Unread;
  /** The frontier run, or a read that stands in its place. */
  frontier?: Unread;
}

/** The failure an undetermined verdict stands on, in the order `decide` words it. */
export function decisiveFailure({ prs, claims, frontier }: ReadFailures): Unread | undefined {
  return frontier?.throttled !== undefined ? frontier : (prs ?? frontier ?? claims);
}

const TRACKER_NAMES: Record<string, string> = { github: "GitHub", linear: "Linear", jira: "Jira" };

/** The project's tracker as the operator knows it, also when it cannot be reached. */
function trackerName(): string {
  const tracker = probeTracker();
  if (tracker === null) return TRACKER_NAMES[process.env.RALPH_TRACKER_KIND ?? ""] ?? "the issue tracker";
  return tracker === "github" ? "GitHub" : (TRACKER_NAMES[tracker.kind] ?? tracker.kind);
}

/** A tracker that went away between `probeForClaim`'s check and this read, as a failed probe. */
const trackerGone = (): Answer<never> => {
  const why = trackerUnavailableReason();
  return { value: null, reason: why === null ? null : failureReason(why) };
};

/** `null` on failure, like every other probe here — see `Probes`. */
async function probeOpenClaims(loop: LoopName, limits: ProbeLimits): Promise<Answer<ClaimedIssue[]>> {
  const tracker = probeTracker();
  if (tracker === null) return trackerGone();
  if (tracker !== "github") {
    return trackerRead(async () => {
      const issues = await tracker.withLabel(`${loop}-wip`, { state: "open", limit: ISSUE_LIMIT });
      // With several repositories, only the claims made in this one (#918): another's is its own supervisor's to resume.
      const here = await claimsHere(issues, `${loop}-wip`, repoScopeOf(projectRoot()), {
        leases: () => readLeaseStore(leasePathFromGit()).leases,
        labelsOf: async (number) => (await tracker.live(number)).labels,
        say: (line) => console.error(`frontier-gate: ${line}`),
      });
      return here.map(({ number }) => ({ number }));
    }, limits);
  }
  return ghList<ClaimedIssue>(
    ["issue", "list", "--state", "open", "--limit", String(ISSUE_LIMIT), "--label", `${loop}-wip`, "--json", "number"],
    limits,
  );
}

/**
 * The base branch as a remote ref.
 *
 * Resolved rather than hardcoded because `role_invariant` measures "detached at
 * the base" against the project's own base branch, and a gate that measured it
 * against `origin/main` on a project whose base is something else would call
 * the same checkout stray while the invariant called it clean — the two
 * disagreeing forever, which is a `BLOCKED_STREAK_LIMIT` halt.
 *
 * Through `planLocation` (`frontier/plan.ts`), the resolver this file uses already: the
 * supervisor's exports, then the project's committed config, then `main`. The
 * config step is what the env alone cannot cover, and this gate is documented
 * as a hand-run (`docs/operations.md`, `docs/adding-an-agent.md`) with no supervisor exports
 * in sight — where reading the environment only would fail every `rev-list` on
 * a project whose base is not `main` and report the checkout unreadable.
 */
const baseRef = (): string => `origin/${planLocation().baseBranch}`;

/**
 * `null` on failure. An unreadable worktree must never lead to a new claim.
 *
 * `--untracked-files=no`, because "recovery work" means work an iteration can
 * actually finish: uncommitted changes to TRACKED files, or commits that have
 * not reached a pull request. An untracked path is neither. Nothing an
 * iteration does resolves it — it will not commit a stray file it did not
 * write — so counting it as work makes this probe return `dirty` forever while
 * every iteration correctly reports nothing to recover. A gated supervisor
 * then stops on `BLOCKED_STREAK_LIMIT` ("the gate and the iteration disagree
 * persistently") instead of waiting out its poll interval, which is how rafa
 * died beside a ready frontier on 2026-09-15: one stale `ralph/` log directory
 * left in the worktree by a superseded harness layout.
 */
async function probeLocalRecovery(loop: LoopName, limits: ProbeLimits): Promise<Answer<LocalRecovery>> {
  const git = (args: string[]): Promise<ProbeRun> => runProbe("git", args, { timeoutMs: limits.readMs });
  const [status, branch, ahead] = await Promise.all([
    git(["status", "--porcelain", "--untracked-files=no"]),
    git(["branch", "--show-current"]),
    git(["rev-list", "--count", `${baseRef()}..HEAD`]),
  ]);
  const failed = [status, branch, ahead].find((read) => !read.ok);
  if (failed !== undefined) return { value: null, reason: failed.reason };
  const aheadCount = Number.parseInt(ahead.stdout.trim(), 10);
  if (!Number.isFinite(aheadCount) || aheadCount < 0) {
    return { value: null, reason: "git printed no readable commit count" };
  }
  const branchName = branch.stdout.trim() || null;
  let finalizedMergedPullRequest = false;
  if (
    status.stdout.trim() === "" &&
    aheadCount > 0 &&
    branchName?.startsWith(`${loop}/`) === true
  ) {
    const merged = await runProbe(
      "gh",
      ["pr", "list", "--state", "merged", "--head", branchName, "--limit", "1", "--json", "number,labels"],
      { timeoutMs: limits.readMs },
    );
    if (merged.ok) {
      try {
        const mergedPullRequests = JSON.parse(merged.stdout) as {
          labels?: { name: string }[];
        }[];
        finalizedMergedPullRequest = mergedPullRequests.some((pullRequest) =>
          pullRequest.labels?.some((label) => label.name === `${loop}-done`),
        );
      } catch {
        // An unreadable answer is not evidence that local commits are safe.
      }
    }
  }
  return {
    value: {
      branch: branchName,
      ahead: aheadCount,
      dirty: status.stdout.trim() !== "",
      finalizedMergedPullRequest,
    },
    reason: null,
  };
}

/** `null` on failure, like every other probe here — see `Probes`. */
async function probeOpenIssues(limits: ProbeLimits): Promise<Answer<OpenIssue[]>> {
  const tracker = probeTracker();
  if (tracker === null) return trackerGone();
  if (tracker !== "github") {
    // Labels and assignees too (#810): `closableParent` skips a parent some
    // loop holds, so the gate never reports closure work the frontier refuses.
    return trackerRead(
      async () =>
        (await tracker.openIssues()).issues.map(({ number, body, parent, labels, assignees }) => ({
          number,
          body,
          parent,
          labels: Array.isArray(labels) ? labels : [],
          assignees: Array.isArray(assignees) ? assignees : [],
        })),
      limits,
    );
  }
  const { value, reason } = await ghList<GhOpenIssue>(
    ["issue", "list", "--state", "open", "--limit", String(ISSUE_LIMIT), "--json", "number,body,labels,assignees"],
    limits,
  );
  if (value === null) return { value, reason };
  return { value: value.map(openIssueOf), reason: null };
}

const openIssueOf = (issue: GhOpenIssue): OpenIssue => ({
  number: issue.number,
  body: issue.body,
  labels: namesOf(issue.labels, "name"),
  assignees: namesOf(issue.assignees, "login"),
});

/** What the census's `gh issue list` returns; label and assignee shapes are not trusted. */
interface GhOpenIssue {
  number: number;
  body: string | null;
  labels?: unknown;
  assignees?: unknown;
}

/**
 * `[{ name }]` / `[{ login }]` from gh, flattened to strings. An odd shape — a
 * `gh` upgrade, a partial answer — reads as "none", which is the census's
 * answer from before it read them; it must never throw on the supervisor's path.
 */
function namesOf(value: unknown, key: "name" | "login"): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const name = (entry as Record<string, unknown>)[key];
    if (typeof name === "string" && name !== "") names.push(name);
  }
  return names;
}

function probePullRequests(limits: ProbeLimits): Promise<Answer<PullRequest[]>> {
  return ghList<PullRequest>(
    [
      "pr",
      "list",
      "--state",
      "open",
      "--limit",
      String(PR_LIMIT),
      "--json",
      "number,isDraft,body,labels,headRefName",
    ],
    limits,
  );
}

/**
 * All probes, cheapest first, each skipped once an earlier one has
 * settled the answer. An idle loop asks this on every poll, so the shepherd
 * list (one API call) runs before the frontier (a dozen or so), and the maintenance
 * census (one more) runs only when the frontier came back empty.
 */
/**
 * Which bucket this loop's intake reads, from the ROSTER rather than from
 * `RALPH_LOOP_ROLE`: the gate is also run by hand (`--once`, step 11 of adding
 * an agent), and a role read from an environment the operator did not set would
 * silently probe the coder's bucket.
 *
 * Resolved ONCE per process, and never inside the poll loop. `roleOf`'s default
 * roster is `projectRosterEntries()`, which re-reads and re-validates the
 * project's `config.json` and THROWS on a bad one — and a throw out of the poll
 * loop leaves the supervisor printing "the intake gate failed to start" and
 * stopping. A gate that has already been waiting for hours must not die because
 * the operator was mid-save on a file it only needs the answer to once.
 *
 * A name the roster does not carry cannot reach here: `currentLoopName` refuses
 * it first. So the fallbacks cover an unreadable roster, where the coder's
 * bucket is the answer that changes nothing — `probeFrontier` sends no
 * `--role` for it.
 */
export function intakeRole(loop: LoopName): Role {
  try {
    return roleOf(loop) ?? DEFAULT_ROLE;
  } catch {
    return DEFAULT_ROLE;
  }
}

export async function probe(
  role: Role = intakeRole(currentLoopName()),
  limits: ProbeLimits = probeLimits(process.env),
): Promise<Verdict> {
  return (await probeForClaim(role, limits)).verdict;
}

/**
 * `probe`, plus what a claim would need when its verdict is one the gate may
 * claim. `claim` is set ONLY for a coder's frontier ticket formed with both
 * the pull request list and the loop's claim list readable: an unreadable one
 * could be hiding work the session must see first, so the gate keeps today's
 * verdict (and caveat) and leaves the claim to the session. A shepherd, an
 * own-claim, a local-recovery, a closure or a census verdict is never claimed.
 *
 * `standDown` answers when the GitHub quota resets if the frontier must stay
 * unasked until then (#1003), or null. Exported for the suite.
 */
export async function probeForClaim(
  role: Role,
  limits: ProbeLimits,
  options: {
    recover?: RecoverClaim;
    standDown?: () => Promise<string | null>;
    /** What `probeWaiting` hands on. With `facts`, the answer counts only when it is "nothing to do". */
    backlog?: { order: BacklogOrder; facts?: BacklogFacts };
  } = {},
): Promise<{ verdict: Verdict; claim: ClaimContext | null }> {
  const shared = options.backlog?.facts;
  const failures: ReadFailures = {};
  // An undetermined verdict is one a failed read left open. With no failure the
  // fault was local (Git): the reads before it answered, so nothing is unread.
  const plain = (verdict: Verdict) => {
    const unread = "undetermined" in verdict ? decisiveFailure(failures) : undefined;
    return { verdict: unread === undefined ? verdict : { ...verdict, unread }, claim: null };
  };
  const loop = currentLoopName();
  // Not asked at all for a role that opens no pull request: the API call would
  // be spent, every poll, to learn that a thing which cannot exist does not.
  // `decide` is told the role for the same reason — see `asked` there.
  const asks = shepherds(role);
  const reasons: ProbeReasons = {};
  let prs: PullRequest[] | null = null;
  if (asks) {
    ({ value: prs, reason: reasons.prs } =
      shared === undefined ? await probePullRequests(limits) : { value: shared.pulls.slice(0, PR_LIMIT), reason: null });
    // Pull requests are GitHub's whatever the tracker.
    if (prs === null) failures.prs = unreadOf("GitHub", reasons.prs ?? "");
    const shepherd = shepherdVerdict(prs, loop);
    if (shepherd !== null) return plain(shepherd);
  }

  // A Linear or Jira project whose tracker this host cannot reach (no
  // credential yet, or a refused one) has no claims or frontier to read. Say
  // why and wait: the operator reconnects it from the dashboard, and a halt
  // here would stop the loop overnight over a fix nothing in it can make.
  const unavailable = trackerUnavailableReason();
  if (unavailable !== null) {
    failures.frontier = unreadOf(trackerName(), unavailable);
    return plain({ work: false, undetermined: true, why: unavailable });
  }

  // Recovery second, also one API call: when it answers, the frontier cannot
  // express that work (it excludes claimed tickets by design), so the
  // expensive probes are skipped entirely. `null` claims fall through — the
  // unreadable case only matters when a stop verdict is about to form, and
  // `decide` handles it there.
  // Claims whose pull request another loop adopted (#424) are not this loop's
  // work: only live ones short-circuit, the rest fall through to the frontier.
  // A claiming gate re-leases each one first (#275); a refused one is dropped,
  // and with none left the gate goes on as if the label had not been there.
  // A backlog cut at its bound may be missing an old claim, which the list by label still finds.
  const labelled =
    shared === undefined || shared.openCut ? await probeOpenClaims(loop, limits) : { value: claimsIn(shared, loop), reason: null };
  reasons.claims = labelled.reason;
  if (labelled.value === null) failures.claims = unreadOf(trackerName(), labelled.reason ?? "", labelled.throttle);
  const live = liveClaims(labelled.value, prs, loop) ?? null;
  const claims = live !== null && live.length > 0 ? await recoverableClaims(live, options.recover) : live;
  if (claims !== null && claims.length > 0) return plain(decide({ prs, pick: null, claims }, loop, role));

  // A power cut can leave the only copy of work in this checkout, before a
  // claim or branch was pushed. Wake an iteration for it before asking the
  // frontier for anything new. If Git cannot describe the checkout, wait: a
  // new claim is the unsafe answer to an unreadable recovery state.
  const { value: localRecovery, reason: unreadCheckout } = await probeLocalRecovery(loop, limits);
  reasons.localRecovery = unreadCheckout;
  if (localRecovery === null) return plain(decide({ prs, pick: null, claims, localRecovery, reasons }, loop, role));
  const localVerdict = decide({ prs, pick: null, claims, localRecovery }, loop, role);
  if (localVerdict.work) return plain(localVerdict);

  // Only here, past every probe for work already begun: a low quota holds back
  // new work, never this loop's own (#1003). Undetermined, because an unasked
  // frontier says nothing about a held subject; never `rateLimited`, because the
  // reads left are few and cheap, and the usual interval finds own work sooner.
  if (options.standDown !== undefined && readsGithubIssues(probeTracker())) {
    const resetAt = await options.standDown();
    if (resetAt !== null) {
      const why = `GitHub quota low — not looking for new work until ${resetAt}`;
      const failure = decisiveFailure(failures);
      const unread = failure === undefined ? { unread: "not-asked" as const, nothingBegun: true as const } : { unread: failure };
      return { verdict: { work: false, undetermined: true, why, ...unread }, claim: null };
    }
  }

  const fences = await readPlanFences(limits);
  const { pick, rateLimit: frontierRateLimit, reason: unreadFrontier } = await probeFrontier(fences, role, limits, options.backlog?.order);
  reasons.frontier = unreadFrontier;
  if (pick === null) {
    // A Linear or Jira frontier reads GitHub's pull requests too: with those
    // just refused, GitHub is what stopped it.
    const source = failures.prs === undefined && !isCapUnread(unreadFrontier ?? null) ? trackerName() : "GitHub";
    failures.frontier = unreadOf(source, unreadFrontier ?? "", frontierRateLimit ?? undefined);
  }
  if (frontierRateLimit !== null) {
    return plain(decide({ prs, pick, claims, localRecovery, frontierRateLimit }, loop, role));
  }
  // A shared reading offered what the live look at the ticket refused: it is out of date, so it settles nothing.
  if (shared !== undefined && pick !== null && pick.obstructed.length > 0) {
    return plain({ work: false, undetermined: true, why: "the shared reading of the backlog is out of date" });
  }
  if (pick !== null && pick.ticket !== null) {
    const probes: Probes = { prs, pick, claims, localRecovery, reasons };
    const verdict = decide(probes, loop, role);
    const claimable =
      verdict.work && role === DEFAULT_ROLE && prs !== null && claims !== null && pick.closure !== true;
    return { verdict, claim: claimable ? { fences, probes, loop, offered: pick.ticket } : null };
  }

  // Only a frontier that came back definitively empty makes §1's maintenance
  // question live, and only then is the census worth its API call.
  const frontierIsEmpty = pick !== null && pick.obstructed.length === 0;
  if (!frontierIsEmpty || fences.closureParents.length === 0) {
    return plain(decide({ prs, pick, claims, localRecovery, reasons }, loop, role));
  }

  const { value: open, reason: unreadCensus, throttle }: Answer<OpenIssue[]> =
    shared === undefined ? await probeOpenIssues(limits) : { value: shared.open.map(({ issue }) => openIssueOf(issue)), reason: null };
  if (open === null) {
    failures.frontier = unreadOf(trackerName(), unreadCensus ?? "", throttle);
    const why = `the open-issue census could not be read${because(unreadCensus)}`;
    return plain({ work: false, undetermined: true, why });
  }
  return plain(decide(
    {
      prs,
      pick,
      claims,
      localRecovery,
      reasons,
      // Out-of-scope parents excluded, as the frontier's own closure pick
      // excludes them (#810): a verdict the iteration's `--exclude` refuses
      // would hold the gate on work no iteration can take.
      // Those of another repository too (#918), for the same reason.
      closableParent: closableParent(
        parentsHere(fences.closureParents, open, repoScopeOf(projectRoot())).filter((n) => !fences.outOfScope.includes(n)),
        open,
        planIdentity(),
      ),
    },
    loop,
    role,
  ));
}

/** This loop's open claims in a shared reading, as `probeOpenClaims` lists them. */
const claimsIn = (facts: BacklogFacts, loop: LoopName): ClaimedIssue[] =>
  facts.open
    .filter(({ issue }) => namesOf(issue.labels, "name").some((name) => name.toLowerCase() === `${loop}-wip`))
    .map(({ issue }) => ({ number: issue.number }));

/** The shared reading a poll may use, and what it may keep in its place. Null: neither, so the poll reads live. */
async function askBacklog(code: string): Promise<{ facts: BacklogFacts | null; ticket: BacklogTicket; settled: boolean; askedAt: number } | null> {
  // GitHub alone, and one repository: a keyed tracker has no mark, and with several the pull requests are another's (#924).
  if (probeTracker() !== "github") return null;
  try {
    const root = projectRoot();
    const { repo } = loadProjectConfig(root);
    const key = backlogKey({ env: process.env, repo, identity: planIdentity(root), code });
    const askedAt = Date.now();
    const asked = await runProbe("gh", MARK_ARGS, { timeoutMs: MARK_TIMEOUT_MS });
    const answer = asked.ok ? parseMark(asked.stdout) : null;
    if (answer === null) return null;
    const ticket = { path: backlogPath(key, root), key, mark: answer.mark };
    return { facts: loadBacklog(ticket, { now: askedAt }), ticket, settled: answer.settled, askedAt };
  } catch {
    return null;
  }
}

/**
 * `probeForClaim` for a poll of a waiting loop, which asks GitHub for the
 * backlog only when it changed since a loop of this host last read it
 * (`frontier/shared-backlog.ts`).
 *
 * A shared reading may only say that there is nothing to do. Work, or a doubt,
 * is asked again live: the reading can be a little old, and a session started
 * for a pull request that has merged since costs more than the read it saves.
 */
export async function probeWaiting(
  role: Role,
  limits: ProbeLimits,
  options: {
    recover?: RecoverClaim;
    standDown?: () => Promise<string | null>;
    /** `codeStamp` of the code this gate runs. */
    code: string;
  },
): Promise<Probed> {
  const { code, ...live } = options;
  const asked = await askBacklog(code);
  if (asked === null) return probeForClaim(role, limits, live);
  const { facts, ticket, settled, askedAt } = asked;
  if (facts !== null) {
    // Without `recover`, which writes, and `standDown`: this answer costs none of the quota.
    const { verdict } = await probeForClaim(role, limits, { backlog: { order: { ...ticket, do: "use", askedAt }, facts } });
    if (!verdict.work && !("undetermined" in verdict)) return { verdict, claim: null, sharing: true };
  }
  const probed = await probeForClaim(role, limits, settled ? { ...live, backlog: { order: { ...ticket, do: "keep", askedAt } } } : live);
  return { ...probed, sharing: true };
}

/**
 * The wait of a loop that shares its reading: the interval, give or take a
 * tenth. The loop that finds the reading out of date is seconds slower than the
 * ones it saves the work, so on a fixed interval it slides back onto the next
 * loop, and loops that poll together race for the same ticket.
 */
const spreadWait = (intervalSeconds: number, random: () => number = Math.random): number =>
  Math.max(1, Math.round(intervalSeconds * (0.9 + random() * 0.2)));

/**
 * The line the gate ends on when an operator command is waiting, printed for
 * the operator (and for supervisors from before #325, which matched it). The
 * outcome file's `outcome=control` sends `ralph.sh` back to its control
 * checkpoint instead of starting an iteration — the checkpoint is the only
 * place a command is applied.
 */
export const CONTROL_PENDING_LINE = outcomeLine(GATE_NAME, { kind: "control" });

/**
 * The wait after a poll GitHub throttled. Four loops on one account were
 * throttled together on 2026-09-28 and came back together on the same 300s
 * beat. So the wait grows with consecutive throttled polls (the poll
 * interval, doubling, capped at `maxSeconds`), is never shorter than what
 * GitHub asked for, and carries ±25% jitter so the loops drift apart.
 */
export function rateLimitWaitSeconds(
  state: { streak: number; intervalSeconds: number; retryAfterSeconds: number | null; maxSeconds: number },
  random: () => number = Math.random,
): number {
  const asked = state.retryAfterSeconds ?? 0;
  const floor = Math.max(state.intervalSeconds, asked);
  const grown = Math.min(Math.max(state.maxSeconds, asked), floor * 2 ** Math.max(0, state.streak - 1));
  return Math.max(asked, 1, Math.round(grown * (0.75 + random() * 0.5)));
}

/** `RALPH_GATE_RATE_LIMIT_MAX_SECONDS` (1800): the longest throttled-poll wait. */
export function rateLimitMaxSeconds(raw: string | undefined): number {
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : 1800;
}

/** What a role's own gate runs around the frontier gate's polls (`triage/gate.ts`). */
export interface FrontierGateHooks {
  /** Runs before every probe, `--once` included. A throw is logged, never the end of the gate. */
  beforePoll?: () => Promise<void>;
}

/** What a dry run came to. `sharing`: it went through `probeWaiting`'s shared reading, used or made. */
export interface Probed {
  verdict: Verdict;
  claim: ClaimContext | null;
  sharing?: true;
}

/** Everything one coder poll reads or does outside itself, injectable so its suite runs in process. */
export interface CoderPollDeps {
  /** `--claim` was passed: only the supervisor's gate claims. */
  claiming: boolean;
  /**
   * The read-only dry run (`probeForClaim`). `askAnyway`: whatever the GitHub quota says (#1003).
   * `waiting`: this loop has waited out a poll already and holds nothing, so a shared reading will do (`probeWaiting`).
   */
  probe: (askAnyway: boolean, waiting: boolean) => Promise<Probed>;
  /** The real `--take-one` (`claimFrontier`). */
  claim: (context: ClaimContext) => Promise<Verdict>;
  /** The #771 hold record (`readHeld`). */
  readHeld: () => HeldVerdict | null;
  /** The park sweep (`parkSweep`), a no-op unless the supervisor asked for it. */
  parkSweep: () => void;
  /** The wrapping gate's step (the triager's hand-off pass). */
  beforePoll?: () => Promise<void>;
  holdBudgetHours: number;
  throttleCapSeconds: number;
  now: () => Date;
  /** The jitter of `rateLimitWaitSeconds` and `spreadWait`. */
  random?: () => number;
  log: (line: string) => void;
}

/**
 * One poll of the coder's gate: what the gate's own loop did between two
 * waits, now answered to the runner (#323), which waits, prints the waiting
 * line and every hand-back line, and writes the outcome file `ralph.sh`
 * reads. Keeps the throttled streak in
 * its closure, so one poll function serves one run.
 */
export function coderPoll(deps: CoderPollDeps): (context: PollContext) => Promise<PollAnswer> {
  let throttledStreak = 0;
  /**
   * The last poll was offered a ticket and only waited for the loop's turn
   * (#920). It may have been the one ask an hour of a low quota allows (#1003),
   * so the next poll asks again rather than leave the ticket for another hour.
   */
  let waitedForTurn = false;

  /** What the dry run could not read (#634). Never the claim run: a poll that got that far read its source. */
  const unreadIn = (probed: Verdict): { unread?: Unread | "not-asked"; nothingBegun?: true } =>
    "undetermined" in probed && probed.unread !== undefined
      ? { unread: probed.unread, ...(probed.nothingBegun ? { nothingBegun: true } : {}) }
      : {};

  /**
   * One step a role's gate adds before a probe. Best-effort by contract: the
   * gate is the only thing keeping an idle loop alive, so a step that throws
   * is one log line and the probe runs as usual.
   */
  const beforePoll = async (): Promise<void> => {
    try {
      await deps.beforePoll?.();
    } catch (error) {
      deps.log(`${GATE_NAME}: before-poll step failed: ${messageOf(error)}`);
    }
  };

  /** The dry run's verdict replaces an unread claim's, so this line is the only trace of why it failed. */
  const logUnreadClaim = (verdict: Verdict): void => {
    deps.log(`${GATE_NAME}: ${verdict.why}; the session claims instead.`);
  };

  const answered = (verdict: Verdict): PollAnswer =>
    verdict.work
      ? { kind: "work", case: verdict.why, fields: verdict.fields }
      : { kind: "idle", reason: verdict.why };

  /** The loop's turn, before the claim (#920): why this supervisor waits for a sibling's, or null. */
  const turnFor = (context: PollContext, verdict: Verdict): string | null =>
    verdict.work ? (context.turn?.(verdict.place ?? null) ?? null) : null;

  const once = async (context: PollContext): Promise<PollAnswer> => {
    await beforePoll();
    const probed = await deps.probe(false, false);
    const wait = turnFor(context, probed.verdict);
    if (wait !== null) return { kind: "idle", reason: wait };
    if (!deps.claiming || probed.claim === null) return answered(probed.verdict);
    const verdict = await deps.claim(probed.claim);
    // A claim run that could not answer (the claim lock busy, a throttle, bad
    // output) is not "nothing to do": `--once`'s exit 1 stops an ungated run as
    // completed. Fall back to the dry run's verdict and let the session claim,
    // as it did before #5. Only a lost race is a definite no.
    if (!verdict.work && "undetermined" in verdict && verdict.undetermined) {
      logUnreadClaim(verdict);
      return answered(probed.verdict);
    }
    return answered(verdict);
  };

  const blocking = async (context: PollContext): Promise<PollAnswer> => {
    // Best-effort like the before-poll step: `parkSweep` logs its own
    // failures, and anything that escapes it must not cost the poll.
    try {
      deps.parkSweep();
    } catch (error) {
      deps.log(`${GATE_NAME}: park sweep failed: ${messageOf(error)}`);
    }
    await beforePoll();
    // Re-read every poll: the supervisor releases, clears or replaces the record
    // between gates. Read before the probe so the hold decision is made before
    // any claim: a held subject must not be claimed, which is why the claim
    // waits for a "report" rather than riding on every poll.
    const held = deps.readHeld();
    // The first poll after an iteration reads live: what that iteration merged may have freed a ticket.
    const { verdict: probed, claim, sharing } = await deps.probe(waitedForTurn, context.poll > 1 && (held === null || held.released));
    waitedForTurn = false;
    const now = deps.now();
    let decision = holdDecision(probed, held, now, deps.holdBudgetHours);
    let polled = probed;
    if (decision === "report") {
      const wait = turnFor(context, probed);
      waitedForTurn = wait !== null;
      if (wait !== null) return { kind: "idle", reason: wait };
    }
    // A hold names a kind as well as a number. When the dry run offers another
    // kind of work on the held number (a held closure whose parent is now an
    // ordinary ticket), a number-fenced claim would exclude the very work on
    // offer and wait on it for ever. Skip the claim: report the dry run's
    // verdict unmarked and let the session claim, as it did before #5.
    const sameNumberAsHeld =
      held !== null && !held.released && verdictSubject(probed.why)?.ticket === held.ticket;
    if (decision === "report" && deps.claiming && claim !== null && !sameNumberAsHeld) {
      // The claim also fences off the subject an active hold keeps this loop
      // off: the dry run's ticket is not the held one ("report" says so), but
      // the real take-one may lose it to a sibling and walk onto the next,
      // which can be. Only the claim run is fenced; the dry run must still see
      // the held subject, or the hold would read as released.
      const fenced = held !== null && !held.released ? { ...claim, exclude: [held.ticket] } : claim;
      polled = await deps.claim(fenced);
      if (!polled.work) {
        // A claim run that could not answer (non-zero exit, unreadable output,
        // the claim lock busy) is not a lost race. Waiting on it would wait
        // forever if it kept failing while the dry run kept offering work — a
        // stuck loop. Report the dry run's verdict instead, unmarked, so the
        // session claims as it did before #5 and `ralph.sh`'s
        // `lost_claim_race` covers it, as `--once` does. A throttled claim
        // run and a definite lost race are no-work polls: wait the usual
        // interval (or the throttle backoff) and ask again. Never a release,
        // though — neither says whether a held subject went away.
        const undetermined = "undetermined" in polled && polled.undetermined;
        const throttled = "rateLimited" in polled && polled.rateLimited === true;
        if (undetermined && !throttled) {
          logUnreadClaim(polled);
          polled = probed;
        } else decision = "wait";
      }
    }
    // The fields of the verdict whose `why` is reported: the claim's, or the
    // dry run's when the claim was skipped or could not answer. "report" is
    // only ever reached with a work verdict in `polled` (see above).
    if (decision === "report" && polled.work) return { kind: "work", case: polled.why, fields: polled.fields };
    if (decision === "budget" && held !== null) return { kind: "hold-budget", held: heldText(held, now) };
    if (decision === "release") return { kind: "hold-released", reason: probed.why };
    // A hold is a no-work poll in every other respect: same wait, same wakes.
    const verdict = decision === "hold" && held !== null ? holdingVerdict(probed, held) : polled;
    const throttled = "rateLimited" in verdict && verdict.rateLimited === true;
    throttledStreak = throttled ? throttledStreak + 1 : 0;
    if (!throttled) {
      const spread = sharing ? { waitSeconds: spreadWait(context.intervalSeconds, deps.random) } : {};
      return { kind: "idle", reason: verdict.why, ...spread, ...unreadIn(probed) };
    }
    const waitSeconds = rateLimitWaitSeconds(
      {
        streak: throttledStreak,
        intervalSeconds: context.intervalSeconds,
        retryAfterSeconds: verdict.retryAfterSeconds ?? null,
        maxSeconds: deps.throttleCapSeconds,
      },
      deps.random,
    );
    return { kind: "idle", reason: verdict.why, waitSeconds, ...unreadIn(probed) };
  };

  return (context) => (context.once ? once(context) : blocking(context));
}

/** The coder's gate on the runner: `frontier-gate`, polled by `coderPoll`. */
export function coderGate(deps: CoderPollDeps, defaultPollSeconds: number): GateDefinition {
  return { name: GATE_NAME, defaultPollSeconds, poll: coderPoll(deps) };
}

/** How long one park sweep may run before the gate gives up on it and polls. */
const PARK_SWEEP_TIMEOUT_MS = 120_000;

/**
 * The park sweep (#775), run before each poll of a BLOCKING gate when the
 * supervisor asks for it (`RALPH_PARK_SWEEP_IN_GATE=1`): a ticket whose park
 * wakes during a long wait must reach the probe that follows, not the next
 * iteration's. Spawned rather than imported, so a sweep that crashes or hangs
 * stays out of the gate process; and best-effort like `beforePoll` — a spawn
 * error, a timeout or a non-zero exit is one log line, never the end of the
 * gate. Here rather than in a role's hooks, so every role's gate runs it.
 */
export function parkSweep(
  env: NodeJS.ProcessEnv,
  root: string,
  spawn: typeof spawnSync = spawnSync,
): void {
  if (env.RALPH_PARK_SWEEP_IN_GATE !== "1") return;
  try {
    const result = spawn("bun", [join(RALPH_HOME, "claims/park-probe.ts"), "sweep"], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: PARK_SWEEP_TIMEOUT_MS,
      // Its stderr goes where the gate's does: into the supervisor log.
      stdio: ["ignore", "pipe", "inherit"],
    });
    for (const line of String(result.stdout ?? "").split("\n")) {
      if (line.trim() !== "") console.log(line);
    }
    if (result.error) {
      console.log(`frontier-gate: park sweep failed: ${result.error.message}`);
    } else if (result.status !== 0) {
      const how = result.status === null ? `signal ${result.signal ?? "unknown"}` : `status ${result.status}`;
      console.log(`frontier-gate: park sweep exited with ${how}; polling anyway.`);
    }
  } catch (error) {
    console.log(`frontier-gate: park sweep failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * The gate itself, for `main` and for a role's gate that wraps it. With no
 * hooks it is exactly the coder's gate.
 */
export async function runFrontierGate(argv: string[], hooks: FrontierGateHooks = {}): Promise<void> {
  // Anchored like `ralph.sh` and `status.sh` (both `cd` to the project root), so
  // the plan and every `gh`/`git` probe resolve wherever this is invoked from.
  // Unanchored, a run from another directory reports "nothing to do" — the
  // same words an empty frontier gets — for what is really a broken probe.
  process.chdir(projectRoot());

  // Only the supervisor passes it: a hand-run gate is a check and must never claim.
  const claiming = argv.includes("--claim");
  // Re-leasing an own claim writes a lease, so a hand-run check never does it.
  // `--recover-own` asks for it without `--claim`: a usage drain withholds new
  // claims but still resumes the claim it holds, which needs its lease (#275).
  const recovering = claiming || argv.includes("--recover-own");

  const once = argv.includes("--once");
  // Validated here, before the runner: its own reading falls back to the
  // default on a bad value, and a gate polling on an interval nobody asked for
  // must fail loudly instead (`main` prints it, exit 2).
  const interval = once ? roleDescriptor(DEFAULT_ROLE).pollSeconds : parseInterval(argv[0], GATE_NAME);
  const root = process.cwd();
  if (await projectHeld(GATE_NAME, argv, root, interval)) return;
  // Once, outside the poll: see `intakeRole`.
  const role = intakeRole(currentLoopName());
  const limits = probeLimits(process.env);
  // Now, while the files on disk are still the code this process runs. Unreadable, nothing is shared.
  let code: string | null = null;
  try {
    code = codeStamp(RALPH_HOME);
  } catch {
    // A checkout in the middle of an update: every poll of this gate reads live.
  }
  const probeOptions = recovering ? { recover: recoverClaim } : {};
  const deps: CoderPollDeps = {
    claiming,
    probe: async (askAnyway, waiting) => {
      // Not for a single ask: its "nothing to do" ends an ungated run as completed.
      const held = once || askAnyway ? {} : { standDown: () => standDown({ root }) };
      const probed = await (waiting && code !== null ? probeWaiting(role, limits, { ...probeOptions, ...held, code }) : probeForClaim(role, limits, { ...probeOptions, ...held }));
      // Work is a break in the stand-down. Not after a single ask, which may be a hand-run check.
      if (!once && probed.verdict.work) await forgetStandDown({ root });
      return probed;
    },
    claim: (context) => claimFrontier(context, limits),
    readHeld: () => readHeld(gateVerdictPath(process.env, root)),
    parkSweep: () => {
      parkSweep(process.env, root);
      // Beside it, and on the same terms: only while the supervisor's own ask waits.
      if (process.env.RALPH_PARK_SWEEP_IN_GATE === "1") spawnSweep(process.env, root, (line) => console.log(line));
    },
    beforePoll: hooks.beforePoll,
    // A malformed budget falls back to the default rather than stopping the gate.
    holdBudgetHours: holdBudgetHours(process.env.RALPH_GATE_HOLD_BUDGET_HOURS) ?? DEFAULT_HOLD_BUDGET_HOURS,
    throttleCapSeconds: rateLimitMaxSeconds(process.env.RALPH_GATE_RATE_LIMIT_MAX_SECONDS),
    now: () => new Date(),
    log: (line) => console.log(line),
  };
  await gateMain(coderGate(deps, interval), argv, realWorld(root));
}

async function main(): Promise<void> {
  await runFrontierGate(process.argv.slice(2));
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(dim(error instanceof Error ? error.message : String(error)));
    process.exitCode = 2;
  }
}
