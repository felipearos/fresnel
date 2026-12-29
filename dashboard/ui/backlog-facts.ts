/**
 * All that the page's read knows of one open ticket or spec, for a sheet that
 * writes out what a desktop keeps in hover text (#1002). Kept out of the
 * component, like `backlog-model.ts`, so it can be tested without a DOM.
 */
import type { FrontierDroppedReference, FrontierForeignBlocker, PullStatusView, TreeState } from "../contracts";
import { type BacklogLoop, HUMAN_TITLE, inFlightTip, shownPull, since, withoutBlocked } from "./backlog-model";
import { type NextActor, parkText, personEnds, type TicketActor } from "./blocked-model";
import { awayRepo } from "./repositories";
import type { Ticket, Tickets } from "./ticket-read";

export interface TicketPullFact {
  pr: number;
  /** Absent for the home repository, as in `PullStatusView`. */
  repo?: string;
  /** Null when the read does not know where the PR stands. */
  standing: PullStatusView | null;
}

export interface TicketFacts {
  number: number;
  title: string;
  repo: string | undefined;
  actor: NextActor | null;
  /** Null for a spec that tickets name and the read does not have. */
  state: TreeState | null;
  /** The long why of a ticket that waits on a person who never blocked it. */
  why: string | null;
  /** The block's own words, when the actor's line does not hold them. */
  reason: string | null;
  stuckFor: string | null;
  park: string | null;
  /** The migration file to apply. */
  migration: string | null;
  pull: TicketPullFact | null;
  /** Who holds it, for how long and what the loop is doing, one per line. */
  claim: string | null;
  /** The open tickets that hold it, in number order. */
  blockers: readonly number[];
  foreignBlockers: readonly FrontierForeignBlocker[];
  /** The ticket holding its staffing group. */
  heldBy: number | null;
  frees: number;
  /** The spec it belongs to; null for a spec and for a standalone ticket. */
  spec: { number: number; title: string | null } | null;
  dropped: readonly FrontierDroppedReference[];
}

export interface FactSources {
  tickets: Tickets;
  loops: readonly BacklogLoop[];
  nowMs: number;
}

/**
 * The PR a block names is the one its reason is about, so it wins over the one
 * that closes the ticket. Under a park a person ends, the park's comes first, as
 * in the line that says what to take off it (`whoActs`).
 */
function pullOf(ticket: Ticket, tickets: Tickets): TicketPullFact | null {
  const { reason, repo } = ticket;
  const park = reason?.park ?? null;
  const named = (park !== null && personEnds(park) ? park.pr : null) ?? reason?.pr ?? park?.pr ?? null;
  if (named === null) return closingFact(shownPull(ticket));
  const away = awayRepo(repo);
  return pullFact(named, away, tickets.standing(named, away));
}

const pullFact = (pr: number, repo: string | undefined, standing: PullStatusView | null): TicketPullFact => ({
  pr,
  ...(repo === undefined ? {} : { repo }),
  standing,
});

const closingFact = (pull: PullStatusView | null): TicketPullFact | null => (pull === null ? null : pullFact(pull.pr, pull.repo, pull));

/** The block's reason, or null when the actor's line already says it: a live park's line has the park's summary instead. */
function unsaidReason({ reason, actor }: TicketActor): string | null {
  const words = withoutBlocked(reason?.reason ?? "");
  return words === "" || actor?.line.includes(words) ? null : words;
}

/** Everything known of one open ticket, or null when the read has no such ticket. */
export function ticketFacts(issue: number, { tickets, loops, nowMs }: FactSources): TicketFacts | null {
  const ticket = tickets.get(issue);
  if (ticket === undefined) return null;
  const { title, repo, actor, state, human, reason, claim, blockers, foreignBlockers, heldBy, frees, spec, dropped } = ticket;
  return {
    number: issue,
    title,
    repo,
    actor,
    state,
    why: actor?.because === "human" && human !== null ? HUMAN_TITLE[human] : null,
    reason: unsaidReason(ticket),
    stuckFor: since(reason?.at, nowMs),
    park: reason?.park ? parkText(reason.park, nowMs) : null,
    migration: reason?.migration ?? null,
    pull: pullOf(ticket, tickets),
    claim: claim === null ? null : inFlightTip(claim, loops, nowMs),
    blockers,
    foreignBlockers,
    heldBy,
    frees,
    spec,
    dropped,
  };
}

/**
 * What the read still knows of a ticket or spec that has closed, for a row
 * that shows it: where it was, and the PR that closed it. Of a spec the read
 * only knows by number (`Tickets.unread`) it says no state. Null for one that
 * is open, or that the tree does not have.
 */
export function closedFacts(issue: number, tickets: Tickets): TicketFacts | null {
  const closed = tickets.closed(issue);
  if (closed === undefined && !tickets.unread.has(issue)) return null;
  const { pull, landed } = tickets.tied(issue);
  return {
    number: issue,
    title: closed?.title ?? "",
    repo: closed?.repo,
    actor: null,
    state: closed === undefined ? null : "done",
    why: null,
    reason: null,
    stuckFor: null,
    park: null,
    migration: null,
    pull: closingFact(landed ?? pull),
    claim: null,
    blockers: [],
    foreignBlockers: [],
    heldBy: null,
    frees: 0,
    spec: closed?.spec ?? null,
    dropped: [],
  };
}
