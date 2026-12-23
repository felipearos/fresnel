/**
 * A census out of one list of issues, for the frontier's and the triager's
 * suites (#612). A test states the facts its rule is about, each on the issue
 * it belongs to; everything it leaves out reads as "nothing there".
 */
import { censusIssue, type Census, type HostClaims } from "../frontier/census";
import { frontierOf, type BlockerRef, type RawIssue, type Ticket } from "../frontier/next-tasks";
import type { ClaimLease } from "../claims/claim-lease";
import type { BranchClaim } from "../frontier/branch-claims";
import type { ForeignBlocker } from "../tracker/types";

export interface IssueFixture extends Omit<Partial<RawIssue>, "labels"> {
  number: number;
  /** Open unless it says so. A closed one lands in `Census.closed`. */
  state?: "open" | "closed";
  /** Label names, or the rows GitHub returns. */
  labels?: readonly (string | { name: string })[];
  /** Native blockers. A bare number takes its state from the list: closed when listed as closed, else open. */
  blockers?: readonly (number | BlockerRef)[];
  foreignBlockers?: readonly ForeignBlocker[];
  branch?: BranchClaim;
  lease?: ClaimLease;
}

/** The facts that belong to the read, or to pull requests and foreign issues, rather than to one issue. */
export type CensusFacts = Partial<Pick<Census, "identity" | "openPrs" | "foreignStates" | "openCut" | "repos">>;

export function censusOf(issues: readonly IssueFixture[], facts: CensusFacts = {}): Census {
  const closedNumbers = new Set(issues.filter((issue) => issue.state === "closed").map((issue) => issue.number));
  return {
    // A repository nobody named: an `owner/name#n` slug then counts as ours.
    identity: facts.identity ?? { kind: "github", repository: null },
    open: issues
      .filter((issue) => issue.state !== "closed")
      .map(({ state: _state, blockers = [], foreignBlockers = [], branch, lease, labels = [], ...issue }) =>
        censusIssue(
          {
            title: `Ticket ${issue.number}`,
            body: "",
            ...issue,
            labels: labels.map((label) => (typeof label === "string" ? { name: label } : label)),
          },
          {
            blockers: blockers.map((ref) =>
              typeof ref === "number" ? { number: ref, state: closedNumbers.has(ref) ? "closed" : "open" } : ref,
            ),
            foreignBlockers,
            branch: branch ?? null,
            lease: lease ?? null,
          },
        ),
      ),
    closed: issues
      .filter((issue) => issue.state === "closed")
      .map(({ number, title = `Ticket ${number}`, body = "" }) => ({ number, title, body })),
    openPrs: facts.openPrs ?? [],
    foreignStates: facts.foreignStates ?? new Map(),
    openCut: facts.openCut ?? false,
    repos: facts.repos ?? null,
  };
}

/** The ticket graph of a list of issues, through the one door production uses. */
export const ticketsOf = (issues: readonly IssueFixture[], facts: CensusFacts = {}): Map<number, Ticket> =>
  frontierOf(censusOf(issues, facts)).tickets;

/** A host with no live loop branch and no lease, for a test that drives a census reader. */
export const NO_HOST_CLAIMS: HostClaims = { branches: async () => new Map(), leases: () => ({}) };
