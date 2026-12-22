/**
 * The native `Blocked by` edges a plan's prose implies.
 *
 * A triager writes `## Blocked by` as prose, and GitHub's own dependency graph
 * never heard of it (#567): the frontier gated the ticket, but the issue page
 * showed no blocker. Asking the model for an `add-blocker` beside each section
 * would be one more thing to forget, so the tool derives the edge from the
 * section it is about to write.
 *
 * Pure. The census bodies and the ledger's done ops arrive as facts, and the
 * parse is the frontier's own (`readReferences`), so the native edge and
 * the gate cannot disagree about what a section names.
 */
import { readReferences, type ProjectIdentity } from "../frontier/relations";
import { applySection } from "./body";
import type { LinkBlockerOp, TriageOp, TriagePlan, UnlinkBlockerOp } from "./plan";

export interface EdgeFacts {
  /** The census's: which references in a section are the project's own. */
  identity: ProjectIdentity;
  /** The open-issue census: a number in it is an open issue; closed issues and PRs are absent. */
  bodies: ReadonlyMap<number, string>;
  /** The opIds the ledger says were applied. */
  done: ReadonlySet<string>;
}

export interface DerivedEdges {
  removals: UnlinkBlockerOp[];
  links: LinkBlockerOp[];
}

type SetSectionOp = Extract<TriageOp, { op: "set-section" }>;

/** The edges to take away and to add. Order follows the plan's own. */
export function deriveEdges(plan: TriagePlan, facts: EdgeFacts): DerivedEdges {
  const removals: UnlinkBlockerOp[] = [];
  const links: LinkBlockerOp[] = [];
  const explicit = explicitEdges(plan);
  const sections = sectionsByTicket(plan);
  const blockersIn = (body: string): number[] => readReferences(body, "Blocked by", facts.identity).refs;

  for (const op of plan.ops) {
    if (op.op === "create-issue") {
      for (const blocker of blockersIn(op.body)) {
        if (!facts.bodies.has(blocker)) continue;
        links.push({ op: "link-blocker", opId: linkId(op.opId, blocker), target: op.ref, blocker });
      }
      continue;
    }
    if (op.op !== "set-section" || op.heading !== "Blocked by") continue;

    // Once per TICKET, at its last `Blocked by` op: two ops on one section
    // leave one final section, and an edge for the text in between would gate
    // the ticket on something its body no longer says.
    const edits = sections.get(op.issue)!;
    const blockedBy = edits.filter((edit) => edit.heading === "Blocked by");
    if (blockedBy.at(-1) !== op) continue;
    const before = facts.bodies.get(op.issue);
    if (before === undefined) continue;

    // A done op is not rewritten by a rerun, so the census already shows it,
    // or a later human edit that replaying it here would paper over.
    const after = edits
      .filter((edit) => !facts.done.has(edit.opId))
      .reduce((body, edit) => applySection(body, edit.heading, edit.mode, edit.body), before);
    const named = blockersIn(after);
    const derivable = (blocker: number): boolean =>
      blocker !== op.issue && !explicit.has(edgeKey(op.issue, blocker));

    for (const blocker of named) {
      if (!facts.bodies.has(blocker) || !derivable(blocker)) continue;
      links.push({ op: "link-blocker", opId: linkId(op.opId, blocker), target: op.issue, blocker });
    }

    // With any of the section's edits already applied, the census no longer
    // shows the OLD section. What it names may be an edge a person added since,
    // and that is not this plan's to take away.
    if (blockedBy.some((edit) => facts.done.has(edit.opId))) continue;
    for (const blocker of blockersIn(before)) {
      // Not filtered by the census: a closed former blocker's edge is as stale
      // as an open one's.
      if (named.includes(blocker) || !derivable(blocker)) continue;
      removals.push({ op: "unlink-blocker", opId: unlinkId(op.opId, blocker), issue: op.issue, blocker });
    }
  }
  return { removals, links };
}

// The ids are the replay key, so they rest on the plan alone and never on the
// facts: a rerun reads a different census and must still find its own writes.
const linkId = (opId: string, blocker: number): string => `${opId}.blocked-by.${blocker}`;
const unlinkId = (opId: string, blocker: number): string => `${opId}.unblocked-by.${blocker}`;

const edgeKey = (issue: number, blocker: number): string => `${issue}:${blocker}`;

/** The edges the plan already asks for by number; deriving one too would spend a second write on it. */
function explicitEdges(plan: TriagePlan): Set<string> {
  return new Set(
    plan.ops.flatMap((op) =>
      op.op === "add-blocker" && typeof op.blockedBy === "number" ? [edgeKey(op.issue, op.blockedBy)] : [],
    ),
  );
}

/** Every section edit per ticket, in plan order, whatever its heading: the final body is all of them. */
function sectionsByTicket(plan: TriagePlan): Map<number, SetSectionOp[]> {
  const byTicket = new Map<number, SetSectionOp[]>();
  for (const op of plan.ops) {
    if (op.op !== "set-section") continue;
    const edits = byTicket.get(op.issue);
    if (edits === undefined) byTicket.set(op.issue, [op]);
    else edits.push(op);
  }
  return byTicket;
}
