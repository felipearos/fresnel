/**
 * The backlog a decision is made on, as one value (#612).
 *
 * The loops, the plan apply and the simulation each used to hand the graph
 * builder eight inputs, some matched to an issue by its position in a list. A
 * new fact had to be added in three places, and branch claims (#480) were not:
 * the apply judged its plan on a graph the loops never saw. Now both readers
 * (GitHub's, and Linear's or Jira's) produce a `Census`, every fact about an
 * issue sits on that issue, and `frontierOf` in `frontier/next-tasks.ts` is
 * the only way to a frontier.
 *
 * Its imports from `next-tasks.ts` are types only: that module imports this one.
 */
import type { ClaimLease } from "../claims/claim-lease";
import type { ForeignBlocker, ForeignIssueState } from "../tracker/types";
import type { BranchClaim } from "./branch-claims";
import type { BlockerRef, ClosedIssue, OpenPullRequest, RawIssue } from "./next-tasks";
import type { ProjectIdentity } from "./relations";
import type { RepoScope } from "./repo-route";

/** A native blocker in the project's own repository or tracker. */
export interface LocalBlocker {
  number: number;
  state: "open" | "closed";
}

/** An open issue, with everything the frontier knows about it. */
export interface CensusIssue extends RawIssue {
  /** Native blockers, closed ones included. */
  blockers: LocalBlocker[];
  /** Native blockers in another repository (#577). */
  foreignBlockers: ForeignBlocker[];
  /** The live loop branch that claims it (#480). */
  branch: BranchClaim | null;
  /** The lease its `-wip` label is checked against (#72). */
  lease: ClaimLease | null;
}

export interface Census {
  /** Whose issues these are: what a reference in a body is read against (#22). */
  identity: ProjectIdentity;
  open: CensusIssue[];
  closed: ClosedIssue[];
  openPrs: OpenPullRequest[];
  /**
   * The states of the issues in other repositories that `## Blocked by` prose
   * names, by `foreignRefKey`. A ref missing from it was not read, and reads
   * `unreadable`: never cleared on no evidence.
   */
  foreignStates: ReadonlyMap<string, ForeignIssueState>;
  /**
   * The open-issue read stopped at its bound with issues unread. Whatever is
   * not in `open` may then still be open.
   */
  openCut: boolean;
  /** The issues are another repository's than the pull requests (#924), so no number is both. Absent: they are one's. */
  pullsElsewhere?: boolean;
  /** The project's repositories, by which each ticket is sent to one (#918); null in a project of one. */
  repos: RepoScope | null;
}

/** The claims kept on this host rather than in the tracker. */
export interface HostClaims {
  /** The live loop branches of the open tickets named, by ticket. */
  branches(open: ReadonlySet<number>): Promise<ReadonlyMap<number, BranchClaim>>;
  /** The claim leases, by issue number. */
  leases(): Readonly<Record<string, ClaimLease>>;
}

/**
 * One census issue out of what was read about it.
 *
 * A REST-read blocker in another repository carries its `repo`. It joins the
 * foreign blockers here, so nothing past this point can read it as the local
 * issue that shares its number.
 */
export function censusIssue(
  issue: RawIssue,
  facts: {
    blockers?: readonly BlockerRef[];
    foreignBlockers?: readonly ForeignBlocker[];
    branch?: BranchClaim | null;
    lease?: ClaimLease | null;
  } = {},
): CensusIssue {
  const blockers: LocalBlocker[] = [];
  const foreignBlockers = [...(facts.foreignBlockers ?? [])];
  for (const { repo, number, state } of facts.blockers ?? []) {
    if (repo === undefined) blockers.push({ number, state });
    else foreignBlockers.push({ repo, number, state });
  }
  return { ...issue, blockers, foreignBlockers, branch: facts.branch ?? null, lease: facts.lease ?? null };
}
