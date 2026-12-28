/**
 * The release of a triaged unit through the `Tracker` seam (#1261): the claim
 * label comes off every ticket of the unit, the unit's leases are released,
 * and the marker comment records the decision. In that order, marker last.
 *
 * Every step is safe to re-run after a crash at any point: a claim label is
 * removed only when it is carried, and the marker comment carries
 * `opMarker("release-<attempt>")`, looked up before posting, so a re-run never
 * posts a second one.
 *
 * Nothing here is fatal but a tracker that is not connected, which the caller
 * exits on. Any other failure is returned, and the steps after it still run.
 */
import type { IssueComment } from "../claims/block-reason";
import { TrackerUnavailableError, type Tracker } from "../tracker/types";
import { carriesOpMarker, opMarker } from "./body";
import type { TriagePlan } from "./plan";
import { formatTriageMarker, triageBodyHash } from "./triage-marker";

export interface ReleaseUnitOptions {
  /** The other tickets of the unit's batch (#282). The unit itself in here is ignored. */
  mates: readonly number[];
  /** The human sentence before the marker, or null for none. */
  lead: string | null;
  /** Releases every lease of the unit's claim. */
  releaseLeases: (unit: number) => { ok: boolean; stderr: string };
  /** `owed`: a write came just before, so even the first one here waits. */
  spacing: { ms: number; sleep: (ms: number) => Promise<void>; owed: boolean };
}

/** What became of the marker. `body` is the issue body it was hashed from. */
export type ReleaseMarker =
  | { state: "posted"; body: string }
  | { state: "present" }
  | { state: "failed"; error: unknown };

export interface ReleaseUnitResult {
  writes: number;
  /** 1 when this plan's marker was already there. */
  skipped: number;
  /** What went wrong with the labels and the leases. */
  problems: string[];
  /** Apart from `problems`, because the callers treat a missing marker differently. */
  marker: ReleaseMarker;
}

const releaseOpId = (plan: TriagePlan): string => `release-${plan.attempt}`;

/** Whether this plan's release already left its marker among `comments`. */
export const carriesRelease = (comments: readonly IssueComment[], plan: TriagePlan): boolean =>
  comments.some((comment) => carriesOpMarker(comment.body, releaseOpId(plan)));

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The lease release's result, with a throw read as a failure that says why. */
function releaseOutcome(releaseLeases: ReleaseUnitOptions["releaseLeases"], unit: number): { ok: boolean; stderr: string } {
  try {
    return releaseLeases(unit);
  } catch (error) {
    return { ok: false, stderr: messageOf(error) };
  }
}

/** Take the unit's claim off, release its leases, and leave the marker. */
export async function releaseUnit(
  tracker: Tracker,
  plan: TriagePlan,
  options: ReleaseUnitOptions,
): Promise<ReleaseUnitResult> {
  const { spacing } = options;
  const problems: string[] = [];
  let writes = 0;
  let owed = spacing.owed;
  // Spaced, because a burst of writes is what trips a throttle. The wait is
  // owed from the attempt on: one that failed reached the tracker as well.
  const write = async (call: () => Promise<void>): Promise<void> => {
    if (owed) await spacing.sleep(spacing.ms);
    owed = true;
    await call();
    writes += 1;
  };

  const wip = `${plan.loop}-wip`;
  // Each ticket is read before its removal: a label that is not there is not a
  // write to make. One that cannot be read may still carry it, so the removal
  // is tried all the same: the leases go next, and a rerun finds the mates by
  // their leases, so a claim left here would stay on for good.
  const mayCarry = async (ticket: number): Promise<boolean> => {
    try {
      return (await tracker.issue(ticket)).labels.includes(wip);
    } catch (error) {
      if (error instanceof TrackerUnavailableError) throw error;
      return true;
    }
  };
  for (const ticket of new Set([plan.unit, ...options.mates])) {
    try {
      if (await mayCarry(ticket)) await write(() => tracker.removeLabels(ticket, [wip]));
    } catch (error) {
      if (error instanceof TrackerUnavailableError) throw error;
      // Reported rather than swallowed: a `-wip` still on the issue is a claim
      // nobody holds, and the frontier hides the ticket from every loop.
      problems.push(`could not remove ${wip} from ${tracker.ref(ticket)}: ${messageOf(error)}`);
    }
  }

  // Deliberately not fatal: the lease has a TTL, where an aborted release would
  // leave the marker unwritten. A failure is said rather than swallowed: the
  // labels above are already off, and leases left behind them read as held to
  // every coder for the rest of this run.
  const leases = releaseOutcome(options.releaseLeases, plan.unit);
  if (!leases.ok) {
    problems.push(
      `could not release the leases of ${tracker.ref(plan.unit)}'s unit: ${leases.stderr.trim() || "claim-lease.ts failed"}`,
    );
  }

  try {
    // The marker hashes the body AS THE APPLY LEFT IT: hashing the one the
    // triager read would mark a decision current against text that is gone. A
    // body that cannot be read therefore gets no marker at all.
    const after = await tracker.issue(plan.unit);
    if (carriesRelease(after.comments, plan)) return { writes, skipped: 1, problems, marker: { state: "present" } };

    const opId = releaseOpId(plan);
    const marker = formatTriageMarker(
      { attempt: plan.attempt, outcome: plan.outcome, body: triageBodyHash(after.body) },
      {
        loop: plan.loop,
        unit: plan.unit,
        op: opId,
        labels: after.labels,
        ...(plan.blockers === undefined ? {} : { blockers: plan.blockers }),
      },
    );
    const lead = options.lead === null ? "" : `${options.lead}\n\n`;
    await write(() => tracker.comment(plan.unit, `${lead}${marker}\n${opMarker(opId)}`));
    return { writes, skipped: 0, problems, marker: { state: "posted", body: after.body } };
  } catch (error) {
    if (error instanceof TrackerUnavailableError) throw error;
    return { writes, skipped: 0, problems, marker: { state: "failed", error } };
  }
}
