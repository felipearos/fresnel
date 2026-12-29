/**
 * A project's tickets, out of its whole backlog read (#1248). The read holds
 * them as parallel lists (the tree, in flight, blocked, stuck, on a person,
 * the pull requests, the trails, the labels); this module joins them by number,
 * so the pages that read it cannot disagree about a ticket. A page asks here,
 * then filters and words what it got.
 *
 * The one input that is easy to get wrong is the pull requests. Each names the
 * GitHub issues it closes, and those numbers are tickets only where the
 * project keeps its tickets on GitHub (#1281). So a caller says which tracker
 * it is, and never whether the pull requests count.
 *
 * A number means one ticket in a project, however many repositories it has
 * (ADR 0003). Pure, and safe in the browser.
 */
import type { FrontierDroppedReference, FrontierForeignBlocker, FrontierRead, FrontierTreeNode, FrontierView, PullStatusView, TicketFactsView, TicketTrailView, TrackerLinkView, TreeState } from "../contracts";
import { type ActorLoop, type ActorTicket, alive, type TicketActor, whoActs } from "./blocked-model";
import { pullsNameTickets } from "./issue-link";

/** The parts of a backlog read a ticket is made of. */
export type TicketSource = Pick<FrontierRead, "view" | "prs" | "trails" | "tickets">;

export interface TicketContext {
  /**
   * Which tracker the tickets live in (`kindOn`: a read whose snapshot names
   * none is GitHub's). Null is not known yet.
   */
  tracker: TrackerLinkView["kind"] | null;
  /** The project's loops; null is not known yet, which is not the same as none. */
  loops: readonly ActorLoop[] | null;
  nowMs: number;
}

/** What the read ties to a ticket's number, which it can do for a ticket the backlog does not hold. */
export interface TiedToTicket {
  /** Its open pull request, with the repository that one is in. */
  pull: PullStatusView | null;
  /**
   * The merged pull request that names it. Apart from `pull`, because a merged
   * one decides nothing about who acts; a list may still show it on a ticket left open.
   */
  landed: PullStatusView | null;
  /** How it has gone since its claim. Its waits are its pull request's, so they are left out where those do not count. */
  trail: TicketTrailView | null;
  /** Empty when unknown. */
  labels: readonly string[];
}

/** One open ticket or spec, with everything the read says of it. */
export interface Ticket extends TicketActor, TiedToTicket {
  state: TreeState;
  /** Where the tree has it: as one of its tickets, only as the spec that heads a group, or nowhere. */
  place: "ticket" | "spec" | "outside";
  /** The spec it stands under. */
  spec: { number: number; title: string | null } | null;
  /** Who holds it, for a ticket in flight. */
  claim: FrontierView["inFlight"][number] | null;
  /** Whether the loop that claims it runs. A claim whose loop is down is still in flight, but nothing moves it. */
  running: boolean;
  /** The ticket holding its staffing group. */
  heldBy: number | null;
  /** The open tickets it waits behind, in number order, whichever list says so. */
  blockers: readonly number[];
  /**
   * What the blocked list alone gives, in its order: empty for a ticket that is
   * blocked but not in the loops' queue (one still to be triaged, say).
   */
  queueBlockers: readonly number[];
  /**
   * What the tree alone gives, in its order: all but the ticket it is drawn
   * under, which its place already says. Empty outside the tree.
   */
  otherBlockers: readonly number[];
  /**
   * The issues in other repositories that still hold it: open, or unreadable,
   * which the frontier never counts as cleared. It reports closed ones too.
   */
  foreignBlockers: readonly FrontierForeignBlocker[];
  /** What it names under `## Blocked by` or `## Parent` that the frontier does not count. */
  dropped: readonly FrontierDroppedReference[];
  /**
   * The tree's own words on what holds it (the claim, the holder of its group).
   * Apart from `detail`, which only says what a person has to do. Null outside the tree.
   */
  treeDetail: string | null;
  /** How many open tickets wait on it, straight or through another. */
  frees: number;
}

/** A closed ticket or spec the tree still holds. */
export type ClosedTicket = Pick<Ticket, "number" | "title" | "repo" | "spec"> & { place: "ticket" | "spec" };

export interface Tickets {
  /** Every open ticket and spec that any part of the read names, once each. */
  open: readonly Ticket[];
  get(number: number): Ticket | undefined;
  /** Closed tickets are in no list above, but the tree keeps the ones under an open spec. */
  closed(number: number): ClosedTicket | undefined;
  /** The specs that tickets name and the read does not have: nobody knows how they stand. */
  unread: ReadonlySet<number>;
  /** For a number a loop is on, whether or not the backlog holds it. */
  tied(number: number): TiedToTicket;
  /** Whether a ticket tied to no pull request has none: they were read, and they count here. */
  pullsKnown: boolean;
  /**
   * A pull request by its own number, which means the same on every tracker.
   * `repo` as a pull request writes it (`awayRepo`): two repositories can each
   * have one of that number.
   */
  standing(pr: number, repo: string | undefined): PullStatusView | null;
  /** The merged pull requests, each for the ticket it closed, as the read orders them. */
  merged: readonly PullStatusView[];
}

/** A ticket while the lists are still being read into it. */
interface Draft extends ActorTicket {
  number: number;
  title: string;
  repo?: string;
  /** The tree's; null outside it, where the flat lists say it. */
  state: TreeState | null;
  /** Which of the queue's two lists has it, for a ticket outside the tree. */
  queue: "ready" | "occupied" | null;
  place: Ticket["place"];
  spec: Ticket["spec"];
  claim: Ticket["claim"];
  blockers: Set<number>;
  queueBlockers: readonly number[];
  otherBlockers: readonly number[];
  foreignBlockers: readonly FrontierForeignBlocker[];
  treeDetail: string | null;
  heldBy: number | null;
  frees: number;
}

/** What the project's pull requests, trails and facts say of any number. */
function tiedIn(source: TicketSource | null, pullsCount: boolean): Pick<Tickets, "tied" | "merged" | "pullsKnown" | "standing"> & { facts: ReadonlyMap<number, TicketFactsView> } {
  const prs = pullsCount ? (source?.prs ?? []) : [];
  const pulls = new Map(prs.filter((pull) => pull.state !== "merged").map((pull) => [pull.issue, pull]));
  const merged = prs.filter((pull) => pull.state === "merged");
  // Two repositories can each have merged one: the first, as a list drawn from `merged` takes it.
  const landed = new Map<number, PullStatusView>();
  for (const pull of merged) if (!landed.has(pull.issue)) landed.set(pull.issue, pull);
  const trails = new Map((source?.trails ?? []).map((trail) => [trail.issue, trail]));
  const facts = new Map((source?.tickets ?? []).map((ticket) => [ticket.number, ticket]));
  const trailOf = (number: number): TicketTrailView | null => {
    const trail = trails.get(number);
    if (trail === undefined) return null;
    // The server ties a wait to a ticket by the same number; the iterations are the ticket's own.
    return pullsCount ? trail : { ...trail, waits: [], bounces: null };
  };
  return {
    facts,
    tied: (number) => ({
      pull: pulls.get(number) ?? null,
      landed: landed.get(number) ?? null,
      trail: trailOf(number),
      labels: facts.get(number)?.labels ?? [],
    }),
    merged,
    pullsKnown: pullsCount && source?.prs != null,
    standing: (pr, repo) => source?.prs?.find((pull) => pull.pr === pr && pull.repo === repo) ?? null,
  };
}

/**
 * The tickets of one project's read; none while it is not in. Where two lists
 * disagree the tree wins, then the flat lists; a ticket the tree has closed is
 * closed whatever else names it. While the tracker or the roster is not known
 * the pull requests decide nothing: they may be another tracker's, and without
 * the roster a medic at work reads as nobody.
 */
export function readTickets(source: TicketSource | null, { tracker, loops, nowMs }: TicketContext): Tickets {
  const { facts, ...ties } = tiedIn(source, pullsNameTickets(tracker) && loops !== null);
  const drafts = new Map<number, Draft>();
  const closed = new Map<number, ClosedTicket>();
  const unread = new Set<number>();

  const draft = ({ number, title, repo }: { number: number; title: string | null; repo?: string }): Draft => {
    const found: Draft = drafts.get(number) ?? {
      number,
      title: "",
      state: null,
      queue: null,
      place: "outside",
      spec: null,
      stuck: null,
      reason: undefined,
      human: null,
      detail: null,
      claim: null,
      behind: false,
      blockers: new Set(),
      queueBlockers: [],
      otherBlockers: [],
      foreignBlockers: [],
      treeDetail: null,
      heldBy: null,
      frees: 0,
      pull: undefined,
    };
    // A spec's title can be unknown where a flat list has it.
    if (found.title === "") found.title = title ?? "";
    if (repo !== undefined) found.repo ??= repo;
    drafts.set(number, found);
    return found;
  };

  const visit = (node: FrontierTreeNode, group: Ticket["spec"], above: number | null): void => {
    const spec = group !== null && group.number !== node.number ? group : null;
    if (node.state === "done") {
      const { number, title, repo } = node;
      closed.set(number, { number, title, ...(repo === undefined ? {} : { repo }), spec, place: "ticket" });
    } else {
      const found = draft(node);
      if (found.place !== "ticket") {
        found.place = "ticket";
        found.state = node.state;
        found.spec = spec;
        found.otherBlockers = node.otherBlockers;
        found.foreignBlockers = node.foreignBlockers ?? [];
        found.heldBy = node.heldBy;
        found.treeDetail = node.detail;
        found.frees = node.frees;
      }
      found.stuck ??= node.stuck;
      found.human ??= node.human;
      if (node.human === "no-repository") found.detail ??= node.detail;
      found.behind ||= node.state === "blocked";
      for (const number of node.otherBlockers) found.blockers.add(number);
      // The tree draws a ticket under one that blocks it, and leaves that one out of
      // `otherBlockers`. The holder of a staffing group blocks nothing.
      if (above !== null && above !== node.heldBy) found.blockers.add(above);
    }
    for (const child of node.children) visit(child, group, node.number);
  };

  const view = source?.view ?? null;
  for (const { spec, roots } of view?.tree ?? []) {
    // The frontier gives a closed spec its title and no state; one it could not read has neither.
    if (spec !== null && (spec.state === "done" || (spec.state === null && spec.title !== null))) {
      if (!closed.has(spec.number)) closed.set(spec.number, { number: spec.number, title: spec.title ?? "", spec: null, place: "spec" });
    } else if (spec !== null && spec.state === null) {
      unread.add(spec.number);
    } else if (spec !== null) {
      const found = draft(spec);
      if (found.place === "outside") {
        found.place = "spec";
        found.state = spec.state;
        found.otherBlockers = spec.blockers;
        found.treeDetail = spec.detail;
      }
      found.stuck ??= spec.stuck;
      found.behind ||= spec.state === "blocked";
      for (const number of spec.blockers) found.blockers.add(number);
    }
    for (const root of roots) visit(root, spec === null ? null : { number: spec.number, title: spec.title }, null);
  }
  for (const entry of view?.inFlight ?? []) draft(entry).claim = entry;
  for (const entry of view?.blocked ?? []) {
    const found = draft(entry);
    found.stuck ??= entry.stuck;
    found.behind = true;
    found.queueBlockers = entry.blockers;
    // The frontier puts them on this row, and none on the tree's.
    if (entry.foreignBlockers !== undefined && entry.foreignBlockers.length > 0) found.foreignBlockers = entry.foreignBlockers;
    for (const number of entry.blockers) found.blockers.add(number);
  }
  for (const entry of view?.stuck ?? []) draft(entry).stuck ??= entry.label;
  for (const entry of view?.human ?? []) {
    const found = draft(entry);
    found.human ??= entry.reason;
    found.detail ??= entry.detail ?? null;
  }
  for (const entry of view?.stuckReasons ?? []) draft(entry).reason = entry;
  // Last, so the tickets only these lists name come after the others. To the rest they add what the tree left out.
  for (const entry of view?.occupied ?? []) {
    const found = draft(entry);
    found.queue = "occupied";
    found.heldBy ??= entry.heldBy;
  }
  for (const entry of (view?.ready ?? []).flatMap((group) => group.tickets)) {
    const found = draft(entry);
    if (found.queue === null) found.queue = "ready";
    found.stuck ??= entry.stuck;
    if (found.place !== "ticket") found.frees = entry.frees;
  }
  for (const entry of [...(view?.gates ?? []), ...(view?.specs ?? [])]) draft(entry);

  const dropped = new Map((view?.dropped ?? []).map((entry) => [entry.number, entry.references]));
  const up = new Set((loops ?? []).filter(alive).map((loop) => loop.loop));
  const open = [...drafts.values()].filter((entry) => !closed.has(entry.number)).map((entry): Ticket => {
    const { number, title, repo, stuck, reason, human, detail, claim, behind, queue, spec, place, queueBlockers, otherBlockers, treeDetail, heldBy, frees } = entry;
    const tied = ties.tied(number);
    return {
      number,
      title,
      ...(repo === undefined ? {} : { repo }),
      state: entry.state ?? (claim !== null ? "in-flight" : behind ? "blocked" : (queue ?? "open")),
      place,
      spec,
      stuck,
      reason,
      human,
      detail,
      claim,
      running: claim !== null && claim.loop !== null && up.has(claim.loop),
      heldBy,
      blockers: [...entry.blockers].filter((blocker) => !closed.has(blocker)).sort((a, b) => a - b),
      queueBlockers,
      otherBlockers,
      foreignBlockers: entry.foreignBlockers.filter((blocker) => blocker.state !== "closed"),
      dropped: dropped.get(number) ?? [],
      treeDetail,
      frees,
      ...tied,
      actor: whoActs({ ...entry, mine: facts.get(number)?.mine ?? false, pull: tied.pull ?? undefined }, loops ?? [], nowMs),
    };
  });
  const byNumber = new Map(open.map((ticket) => [ticket.number, ticket]));
  return { open, get: (number) => byNumber.get(number), closed: (number) => closed.get(number), unread, ...ties };
}
