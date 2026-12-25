/**
 * All that the page's read knows of one open ticket or spec, for a sheet that
 * writes out what a desktop keeps in hover text (#1002). Kept out of the
 * component, like `backlog-model.ts`, so it can be tested without a DOM.
 */
import type {
  FrontierDroppedReference,
  FrontierForeignBlocker,
  FrontierTreeGroup,
  FrontierTreeNode,
  FrontierView,
  PullStatusView,
  TreeState,
} from "../contracts";
import { type BacklogLoop, droppedByNumber, foreignByNumber, holdingForeign, HUMAN_TITLE, inFlightTip, openBlockers, since, unreadSpec, withoutBlocked } from "./backlog-model";
import { type NextActor, parkText, personEnds, type TicketActor } from "./blocked-model";
import { trackerKind } from "./issue-link";
import { awayRepo } from "./repositories";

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
  blockers: number[];
  foreignBlockers: FrontierForeignBlocker[];
  /** The ticket holding its staffing group. */
  heldBy: number | null;
  frees: number;
  /** The spec it belongs to; null for a spec and for a standalone ticket. */
  spec: { number: number; title: string | null } | null;
  dropped: FrontierDroppedReference[];
}

export interface FactSources {
  view: FrontierView;
  actors: ReadonlyMap<number, TicketActor>;
  loops: readonly BacklogLoop[];
  prs: readonly PullStatusView[] | null;
  nowMs: number;
}

type TreeSpec = NonNullable<FrontierTreeGroup["spec"]>;

/** Where the tree has a ticket. */
interface Place {
  /** Its own heading, when it is a spec. */
  heading: TreeSpec | null;
  node: FrontierTreeNode | null;
  /** The spec of the group its node is in. */
  spec: TreeSpec | null;
}

function placeOf(issue: number, view: FrontierView): Place {
  const place: Place = { heading: null, node: null, spec: null };
  const walk = (node: FrontierTreeNode, spec: TreeSpec | null): void => {
    if (node.number === issue) Object.assign(place, { node, spec });
    for (const child of node.children) walk(child, spec);
  };
  for (const { spec, roots } of view.tree) {
    if (spec?.number === issue) place.heading = spec;
    for (const root of roots) walk(root, spec);
  }
  return place;
}

/** In the tree's own order, where a claim outranks a blocker and a blocker the rest. */
function flatState(issue: number, view: FrontierView): TreeState {
  const lists = (tickets: readonly { number: number }[]): boolean => tickets.some((ticket) => ticket.number === issue);
  if (lists(view.inFlight)) return "in-flight";
  if (lists(view.blocked)) return "blocked";
  if (lists(view.occupied)) return "occupied";
  return view.ready.some((group) => lists(group.tickets)) ? "ready" : "open";
}

/**
 * The PR a block names is the one its reason is about, so it wins over the one
 * that closes the ticket. Under a park a person ends, the park's comes first, as
 * in the line that says what to take off it (`whoActs`).
 */
function pullOf({ number, reason, repo }: TicketActor, prs: readonly PullStatusView[] | null): TicketPullFact | null {
  const park = reason?.park ?? null;
  const named = (park !== null && personEnds(park) ? park.pr : null) ?? reason?.pr ?? park?.pr ?? null;
  if (named === null) {
    // A PR names the GitHub issues it closes, whose numbers mean nothing on another tracker.
    const closing = trackerKind() === "github" ? prs?.find((pull) => pull.issue === number) : undefined;
    return closing === undefined ? null : pullFact(closing.pr, closing.repo, closing);
  }
  // By PR and repository, not by ticket: two tickets can name one PR, and two
  // repositories can each have a PR of that number.
  const away = awayRepo(repo);
  return pullFact(named, away, prs?.find((pull) => pull.pr === named && pull.repo === away) ?? null);
}

const pullFact = (pr: number, repo: string | undefined, standing: PullStatusView | null): TicketPullFact => ({
  pr,
  ...(repo === undefined ? {} : { repo }),
  standing,
});

/** The block's reason, or null when the actor's line already says it: a live park's line has the park's summary instead. */
function unsaidReason({ reason, actor }: TicketActor): string | null {
  const words = withoutBlocked(reason?.reason ?? "");
  return words === "" || actor?.line.includes(words) ? null : words;
}

const freesOf = (issue: number, view: FrontierView, node: FrontierTreeNode | null): number =>
  node?.frees ?? view.ready.flatMap((group) => group.tickets).find((ticket) => ticket.number === issue)?.frees ?? 0;

/** Everything known of one open ticket, or null when the read has no such ticket. */
export function ticketFacts(issue: number, { view, actors, loops, prs, nowMs }: FactSources): TicketFacts | null {
  const ticket = actors.get(issue);
  if (ticket === undefined) return null;
  const { title, repo, actor, human, reason } = ticket;
  const { heading, node, spec } = placeOf(issue, view);
  const claimed = view.inFlight.find((entry) => entry.number === issue);
  return {
    number: issue,
    title,
    repo,
    actor,
    state: heading?.state ?? node?.state ?? flatState(issue, view),
    why: actor?.because === "human" && human !== null ? HUMAN_TITLE[human] : null,
    reason: unsaidReason(ticket),
    stuckFor: since(reason?.at, nowMs),
    park: reason?.park ? parkText(reason.park, nowMs) : null,
    migration: reason?.migration ?? null,
    pull: pullOf(ticket, prs),
    claim: claimed === undefined ? null : inFlightTip(claimed, loops, nowMs),
    blockers: openBlockers(view).get(issue) ?? [],
    foreignBlockers: holdingForeign(foreignByNumber(view).get(issue) ?? node?.foreignBlockers ?? []),
    heldBy: view.occupied.find((entry) => entry.number === issue)?.heldBy ?? node?.heldBy ?? null,
    frees: freesOf(issue, view, node),
    spec: heading !== null || spec === null ? null : { number: spec.number, title: spec.title },
    dropped: droppedByNumber(view).get(issue) ?? [],
  };
}

/**
 * What the read still knows of a ticket or spec that has closed, for a row
 * that shows it: where it was, and the PR that closed it. Of a spec the read
 * only knows by number (`unreadSpec`) it says no state. Null for one that is
 * open, or that the tree does not have.
 */
export function closedFacts(issue: number, { view, prs }: Pick<FactSources, "view" | "prs">): TicketFacts | null {
  const { heading, node, spec } = placeOf(issue, view);
  // The read has no state of a spec that has closed.
  if ((heading === null ? node?.state : (heading.state ?? "done")) !== "done") return null;
  const closing = trackerKind() === "github" ? prs?.find((pull) => pull.issue === issue) : undefined;
  return {
    number: issue,
    title: heading?.title ?? node?.title ?? "",
    repo: node?.repo,
    actor: null,
    state: heading !== null && unreadSpec(heading) ? null : "done",
    why: null,
    reason: null,
    stuckFor: null,
    park: null,
    migration: null,
    pull: closing === undefined ? null : pullFact(closing.pr, closing.repo, closing),
    claim: null,
    blockers: [],
    foreignBlockers: [],
    heldBy: null,
    frees: 0,
    spec: heading !== null || spec === null ? null : { number: spec.number, title: spec.title },
    dropped: [],
  };
}
