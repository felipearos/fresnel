/**
 * The triager's re-queue pass (#579): a ticket the triager gave up on because
 * it waited on issues in other repositories goes back to triage, once, when
 * every one of them has closed.
 *
 * Nothing else re-reads a `<triager>-blocked` ticket: the rescue bucket takes
 * only coder blocks. The triager's verdict names what it waited on in its
 * marker's `blockers=` key, and this pass reads it. Shaped like
 * `split-specs.ts`: a pure plan over what the reads returned, then a pass that
 * writes through the `Tracker` and never throws (house rule 1).
 */
import type { IssueComment } from "../claims/block-reason";
import { NEEDS_TRIAGE_LABEL } from "../frontier/next-tasks";
import { foreignRefKey, TrackerUnavailableError, type ForeignIssueState, type ForeignRef, type Tracker } from "../tracker/types";
import { carriesOpMarker, withOpMarker } from "./body";
import {
  BLOCKED_SUFFIX,
  carriesRequeue,
  parseBlockerRef,
  requeueOpId,
  triageMarkerOf,
} from "./triage-marker";

/** The label a re-queued ticket gets back: the triager's intake, the frontier's own constant. */
export { NEEDS_TRIAGE_LABEL };

/** A `<triager>-blocked` ticket as the pass read it. */
export interface BlockedTicket {
  number: number;
  /** Oldest first, as every tracker read lists them. */
  comments: readonly IssueComment[];
}

/** A ticket whose newest marker names blockers, before their states are known. */
export interface RequeueCandidate {
  number: number;
  /** The blockers as the marker wrote them, `owner/repo#n`. */
  blockers: string[];
  refs: ForeignRef[];
  opId: string;
  /**
   * The re-queue comment is already there, the ticket's newest comment: a run
   * that crashed between its writes. The labels are finished, no comment is
   * posted, and the blockers are not read again.
   */
  finish: boolean;
}

export interface RequeuePlan {
  candidates: RequeueCandidate[];
  /** Tickets left alone, with why: one log line each. */
  skipped: { number: number; reason: string }[];
}

/**
 * Which `<triager>-blocked` tickets could be re-queued, read off their
 * comments alone. A ticket whose newest marker names no blockers, or one that
 * will not parse, is not this pass's: a person re-queues it (tickets blocked
 * before `blockers=` existed are not backfilled).
 *
 * A ticket re-queued once already, whose re-queue a newer marker follows, was
 * given up on again after its blockers closed: that is a person's call, and
 * re-queueing it again would spend a triage iteration per pass on it. So is
 * one whose re-queue comment is followed by any other comment: blocked again
 * after the re-queue (`tracker.ts blocked` writes a comment and no marker),
 * or by a person, and lifting that block every pass would undo it forever.
 */
export function planRequeues(tickets: readonly BlockedTicket[]): RequeuePlan {
  const candidates: RequeueCandidate[] = [];
  const skipped: RequeuePlan["skipped"] = [];
  for (const ticket of tickets) {
    let at = ticket.comments.length - 1;
    while (at >= 0 && triageMarkerOf(ticket.comments[at]!) === null) at--;
    const marker = at < 0 ? null : triageMarkerOf(ticket.comments[at]!);
    if (marker === null || marker.blockers.length === 0) continue;
    const refs = marker.blockers.map(parseBlockerRef);
    if (refs.some((ref) => ref === null)) {
      skipped.push({ number: ticket.number, reason: `its marker names a blocker that is not owner/repo#n (${marker.blockers.join(", ")})` });
      continue;
    }
    const opId = requeueOpId(ticket.number, marker.blockers);
    const after = ticket.comments.slice(at + 1);
    const requeuedAt = after.findIndex((comment) => carriesOpMarker(comment.body, opId));
    if (requeuedAt !== -1) {
      // Only the newest comment is a crash between writes: anything after it
      // is the ticket being blocked again, which this pass must not undo.
      if (requeuedAt === after.length - 1) {
        candidates.push({ number: ticket.number, blockers: marker.blockers, refs: refs as ForeignRef[], opId, finish: true });
      } else {
        skipped.push({ number: ticket.number, reason: "blocked again after its re-queue; a person decides" });
      }
      continue;
    }
    if (ticket.comments.some((comment) => carriesRequeue(comment.body))) {
      skipped.push({ number: ticket.number, reason: "re-queued once already and given up on again; a person decides" });
      continue;
    }
    candidates.push({ number: ticket.number, blockers: marker.blockers, refs: refs as ForeignRef[], opId, finish: false });
  }
  return { candidates, skipped };
}

/** Why a candidate's blockers do not all read closed, or null when they do. */
export function stillBlocked(candidate: RequeueCandidate, states: ReadonlyMap<string, ForeignIssueState>): string | null {
  const waiting: string[] = [];
  candidate.refs.forEach((ref, index) => {
    const state = states.get(foreignRefKey(ref));
    // A ref the read did not answer is unreadable, never cleared.
    if (state === undefined) waiting.push(`${candidate.blockers[index]} unreadable`);
    else if (state.state === "open") waiting.push(`${candidate.blockers[index]} open`);
    else if (state.state === "unreadable") waiting.push(`${candidate.blockers[index]} unreadable (${state.reason ?? "read failed"})`);
  });
  return waiting.length === 0 ? null : waiting.join(", ");
}

/** The comment that re-queues a ticket: its first line says so and names each closed blocker. */
export function requeueComment(candidate: RequeueCandidate, triager: string): string {
  return withOpMarker(
    [
      `Re-queued for triage: every cross-repo blocker has closed (${candidate.blockers.join(", ")}).`,
      "",
      `The ${triager} loop gave up on this ticket while it waited on them. \`${triager}${BLOCKED_SUFFIX}\` comes off and \`${NEEDS_TRIAGE_LABEL}\` goes on, so the triager decides it again.`,
    ].join("\n"),
    candidate.opId,
  );
}

export interface RequeueDeps {
  tracker: Tracker;
  /** The triager loop's name; its `<name>-blocked` is the label the pass reads and lifts. */
  triager: string;
  log: (line: string) => void;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * One pass. Never throws: a failed read ends the pass with one log line, and
 * a failed write on one ticket is logged and the pass goes on to the next.
 *
 * Writes in this order: the comment (with its op marker), then
 * `needs-triage` on, then the block label off. The comment first, so a crash
 * after it leaves the marker the next pass finishes from without a second
 * comment; the block last, so the ticket stays listed until it is done.
 * Two hosts racing past the check could both comment; the label writes are
 * idempotent, and the lock in the gate makes even that rare.
 */
export async function requeueBlockedPass({ tracker, triager, log }: RequeueDeps): Promise<void> {
  try {
    await runPass(tracker, triager, log);
  } catch (error) {
    try {
      log(`requeue-blocked: pass failed: ${message(error)}`);
    } catch {
      // A log that cannot be written must not end the gate.
    }
  }
}

async function runPass(tracker: Tracker, triager: string, log: (line: string) => void): Promise<void> {
  if (tracker.foreignIssueStates === undefined) {
    log("requeue-blocked: this tracker reads no cross-repo issues; pass skipped");
    return;
  }
  const blockedLabel = `${triager}${BLOCKED_SUFFIX}`;

  let tickets: BlockedTicket[];
  try {
    const listed = await tracker.withLabel(blockedLabel, { state: "open", limit: 200 });
    tickets = [];
    for (const { number } of listed) {
      tickets.push({ number, comments: await tracker.comments(number) });
    }
  } catch (error) {
    log(`requeue-blocked: pass skipped, tracker read failed: ${message(error)}`);
    return;
  }

  const plan = planRequeues(tickets);
  for (const { number, reason } of plan.skipped) log(`requeue-blocked: skipped ${tracker.ref(number)}: ${reason}`);
  if (plan.candidates.length === 0) return;

  const toRead = plan.candidates.filter((candidate) => !candidate.finish).flatMap((candidate) => candidate.refs);
  let states = new Map<string, ForeignIssueState>();
  if (toRead.length > 0) {
    try {
      const unique = [...new Map(toRead.map((ref) => [foreignRefKey(ref), ref])).values()];
      states = await tracker.foreignIssueStates(unique);
    } catch (error) {
      // Every ref reads unreadable, which re-queues nothing; crash finishes still run.
      log(`requeue-blocked: cross-repo read failed, nothing re-queued this pass: ${message(error)}`);
    }
  }

  let labelReady = false;
  for (const candidate of plan.candidates) {
    const ref = tracker.ref(candidate.number);
    try {
      if (!candidate.finish) {
        const waiting = stillBlocked(candidate, states);
        if (waiting !== null) {
          log(`requeue-blocked: left ${ref} blocked: ${waiting}`);
          continue;
        }
      }
      // Re-read the ticket itself: a person may have re-queued or closed it
      // since the listing, and a comment on it then would be noise.
      const live = await tracker.live(candidate.number);
      if (live.state !== "open") {
        log(`requeue-blocked: skipped ${ref}: closed since the listing`);
        continue;
      }
      const hasBlock = live.labels.includes(blockedLabel);
      const hasTriage = live.labels.includes(NEEDS_TRIAGE_LABEL);
      if (!candidate.finish && !hasBlock) {
        log(`requeue-blocked: skipped ${ref}: no longer carries ${blockedLabel}`);
        continue;
      }
      if (!labelReady && !hasTriage) {
        const { missing } = await tracker.ensureLabels([NEEDS_TRIAGE_LABEL]);
        if (missing.length > 0) {
          log(`requeue-blocked: pass ended, could not create label ${missing.join(", ")}`);
          return;
        }
        labelReady = true;
      }
      if (!candidate.finish) await tracker.comment(candidate.number, requeueComment(candidate, triager));
      // needs-triage before the block comes off: a crash between the two
      // leaves the block on, so the next pass still lists the ticket and
      // finishes it. The other order would leave a ticket carrying neither,
      // which no pass lists again.
      if (!hasTriage) await tracker.addLabels(candidate.number, [NEEDS_TRIAGE_LABEL]);
      if (hasBlock) await tracker.removeLabels(candidate.number, [blockedLabel]);
      log(
        candidate.finish
          ? `requeue-blocked: finished re-queueing ${ref} (labels completed, no second comment)`
          : `requeue-blocked: re-queued ${ref} for triage (blockers closed: ${candidate.blockers.join(", ")})`,
      );
    } catch (error) {
      if (error instanceof TrackerUnavailableError) {
        log(`requeue-blocked: pass ended, tracker unavailable: ${error.message}`);
        return;
      }
      log(`requeue-blocked: failed to re-queue ${ref}: ${message(error)}`);
    }
  }
}
