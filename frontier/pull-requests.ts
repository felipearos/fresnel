/**
 * The pull requests the loops open, read off `gh pr list`: whose they are (the
 * provenance stamp, an adopting loop's `-wip` label) and which one an
 * iteration would shepherd. Not a gate: the coder's gate, other roles' gates,
 * the claim race and triage all read these, so they live beside the frontier's
 * other non-gate modules rather than in `frontier-gate.ts`, which no non-gate
 * module or other role's gate borrows from (#314).
 */

import { mergeHandoffMax } from "../loop/project-config";
import { doneLabelFor, loopRoster, type LoopName } from "../claims/loop-name";

/**
 * On a pull request its coder handed to the merge queue
 * (`claims/merge-handoff.ts`): the queue has it, the sweep watches it, and the
 * coder that opened it is on another ticket.
 */
export const MERGE_HANDOFF_LABEL = "merge-handoff";

/** Beside `merge-handoff`: the queue gave it back, and a pr-medic may take it whoever's branch it is on. */
export const MERGE_RESCUE_LABEL = "merge-rescue";

/** A pr-medic put it down until another open pull request closes; the marker comment says which (`pr-medic/waiting.ts`). */
export const WAITS_ON_PR_LABEL = "waits-on-pr";

/**
 * The marker `prompt.md` §5.3 writes into every pull request body this loop
 * opens. It is the only evidence a pull request belongs to one of the loops —
 * the `ralph/*`, `rafa/*`, `remo/*` and `rulo/*` branch prefixes are naming conventions parallel
 * agents share, and every pull request here is authored by the same human
 * account. The captured loop name is the durable owner: later iterations of
 * that same loop may resume the pull request, while the other loop continues
 * to its own claim or frontier instead of becoming a second shepherd.
 *
 * Ownership is loop-wide rather than run-specific. A supervisor restart mints
 * a new run id, but must still recover the pull request its worktree owns.
 */
/** Built from the project's roster when first needed, like the claim labels. */
export const provenance = (): RegExp => new RegExp(`🤖 (${loopRoster().join("|")}) loop`, "i");

/** What `gh pr list` returns for the shepherd probe. */
export interface PullRequest {
  number: number;
  isDraft: boolean;
  body: string | null;
  /** `[{ name, ... }]` from gh; absent from callers that predate #424. */
  labels?: unknown;
  /** Absent from callers that predate #424. */
  headRefName?: string;
}

/**
 * The other roster loop whose `<name>-wip` label a pull request carries, or
 * `null`. An adopting loop (the medic, #424) labels the pull request it takes
 * over; the stamping loop must then leave it alone rather than become a second
 * shepherd. Matched against the roster, never a bare `*-wip`, so an unrelated
 * label cannot fence a loop off its own work. Read defensively and never
 * throws: this is on the supervisor's gate path, and an odd label shape means
 * "not adopted", which is the behaviour before the label existed.
 */
export function adoptedBy(pr: PullRequest, loop: LoopName): string | null {
  const labels = pr.labels;
  if (!Array.isArray(labels)) return null;
  let roster: readonly string[];
  try {
    roster = loopRoster();
  } catch {
    return null;
  }
  for (const label of labels) {
    const name: unknown = label !== null && typeof label === "object" ? (label as { name?: unknown }).name : null;
    if (typeof name !== "string" || !name.toLowerCase().endsWith("-wip")) continue;
    const owner = name.slice(0, -"-wip".length).toLowerCase();
    if (owner !== loop && roster.includes(owner)) return owner;
  }
  return null;
}

/**
 * Does a pull request carry `name` (case-insensitive)? Read as defensively as
 * `adoptedBy`: an absent, non-array or malformed `labels` means "not labelled"
 * and never throws, since this too sits on the supervisor's gate path.
 */
export function hasLabel(pr: PullRequest, name: string): boolean {
  const labels = pr.labels;
  if (!Array.isArray(labels)) return false;
  return labels.some((label) => {
    const value: unknown = label !== null && typeof label === "object" ? (label as { name?: unknown }).name : null;
    return typeof value === "string" && value.toLowerCase() === name.toLowerCase();
  });
}

/**
 * Is there a pull request an iteration would shepherd? A stamped *draft* is a
 * deliberate blocked handoff (`prompt.md` §1) — spawning an iteration for one
 * would produce an iteration that reads it, leaves it alone, and exits, which
 * is the exact spin the gate exists to prevent. An open PR carrying the loop's
 * `-done` label is the same: on a `merge: "human"` project it was handed to a
 * person to merge (`tracker.ts handoff`), and the loop has nothing left to do
 * on it until someone takes the label off to hand it back.
 *
 * One carrying `merge-handoff` is looked after by the hand-off sweep, which
 * takes the label off when it gives the pull request back. Only while the
 * project opts in, though: without the setting nothing sweeps, so a label left
 * by a project that turned it off must not keep the owner away.
 *
 * Among several candidates, one labelled `migration-applied` comes first: the
 * operator applied its migration by hand and readied it (#432, #433), and
 * until it merges production is ahead of `main`, which reds every other pull
 * request — so it must not wait behind an ordinary one in `gh pr list` order.
 * Otherwise the first match, as before.
 */
export function shepherdable(
  prs: PullRequest[],
  loop: LoopName,
  handingOff: () => boolean = () => mergeHandoffMax() !== null,
): PullRequest | null {
  const candidates = prs.filter((pr) => {
    if (pr.isDraft) return false;
    if (hasLabel(pr, doneLabelFor(loop))) return false;
    if (adoptedBy(pr, loop) !== null) return false;
    if (hasLabel(pr, MERGE_HANDOFF_LABEL) && handingOff()) return false;
    const owner = provenance().exec(pr.body ?? "")?.[1]?.toLowerCase();
    return owner === loop;
  });
  return candidates.find((pr) => hasLabel(pr, "migration-applied")) ?? candidates[0] ?? null;
}
