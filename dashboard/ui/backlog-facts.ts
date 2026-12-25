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
import { type BacklogLoop, droppedByNumber, foreignByNumber, holdingForeign, HUMAN_TITLE, inFlightTip, since, withoutBlocked } from "./backlog-model";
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
  state: TreeState;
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

/** Where the tree has a ticket, and which tickets it says are closed. */
interface Place {
  /** Its own heading, when it is a spec. */
  heading: TreeSpec | null;
  node: FrontierTreeNode | null;
  /** The node it hangs under. */
  parent: FrontierTreeNode | null;
  /** The spec of the group its node is in. */
  spec: TreeSpec | null;
  closed: ReadonlySet<number>;
}

function placeOf(issue: number, view: FrontierView): Place {
  const closed = new Set<number>();
  const place: Place = { heading: null, node: null, parent: null, spec: null, closed };
  const walk = (node: FrontierTreeNode, parent: FrontierTreeNode | null, spec: TreeSpec | null): void => {
    if (node.state === "done") closed.add(node.number);
    if (node.number === issue) Object.assign(place, { node, parent, spec });
    for (const child of node.children) walk(child, node, spec);
  };
  for (const { spec, roots } of view.tree) {
    if (spec?.state === "done") closed.add(spec.number);
    if (spec?.number === issue) place.heading = spec;
    for (const root of roots) walk(root, null, spec);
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

function blockersOf(issue: number, view: FrontierView, { heading, node, parent, closed }: Place): number[] {
  const numbers = new Set([
    ...(view.blocked.find((row) => row.number === issue)?.blockers ?? []),
    ...(node?.otherBlockers ?? []),
    // The frontier nests a ticket only under one that blocks it, and leaves
    // that one out of `otherBlockers`. The holder of a staffing group is none.
    ...(parent !== null && parent.number !== node?.heldBy ? [parent.number] : []),
    ...(heading?.blockers ?? []),
  ]);
  return [...numbers].filter((number) => !closed.has(number)).sort((a, b) => a - b);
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
  const place = placeOf(issue, view);
  const { heading, node, spec } = place;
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
    blockers: blockersOf(issue, view, place),
    foreignBlockers: holdingForeign(foreignByNumber(view).get(issue) ?? node?.foreignBlockers ?? []),
    heldBy: view.occupied.find((entry) => entry.number === issue)?.heldBy ?? node?.heldBy ?? null,
    frees: freesOf(issue, view, node),
    spec: heading !== null || spec === null ? null : { number: spec.number, title: spec.title },
    dropped: droppedByNumber(view).get(issue) ?? [],
  };
}
