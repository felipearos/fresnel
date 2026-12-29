/**
 * What the backlog's hover text and its For you list say, kept out of the
 * component so the wording and the joins can be tested without a DOM.
 *
 * Every age here is measured against the dashboard's own read time (`nowMs`),
 * not the browser's clock, so the page and its tooltips agree on "now".
 */
import {
  REPO_NOT_SET_UP,
  type DashboardLoop,
  type FrontierDroppedReference,
  type FrontierForeignBlocker,
  type FrontierRead,
  type FrontierTicket,
  type FrontierTreeGroup,
  type FrontierTreeNode,
  type FrontierView,
  type HumanReason,
  type PullState,
  type PullStatusView,
  type StuckReason,
  type TreeState,
} from "../contracts";
import { actorName, type NextActor, parkText, stuckWord, type TicketActor, yours } from "./blocked-model";
import { capCount, capHolds, capNote } from "./cap-model";
import { issueRef } from "./issue-link";
import { matchesQuery } from "./pager-model";

export type BacklogLoop = Pick<DashboardLoop, "loop" | "role" | "supervisor" | "claims" | "issue" | "phase" | "lastEvent">;

/**
 * A PR's standing in the colours a reader already knows from GitHub and CI:
 * purple merged, green ready (or merging), yellow still being tested, red
 * failing. The word says it too, so the colour is never the only signal.
 */
export const PULL_LOOK: Record<PullState, { word: string; why: string; tone: string }> = {
  merged: { word: "merged", why: "merged", tone: "border-status-done/40 bg-status-done/10 text-status-done" },
  queued: {
    word: "merging",
    why: "green and in the merge queue",
    tone: "border-status-good/40 bg-status-good/10 text-status-good",
  },
  green: {
    word: "ready to merge",
    why: "every check passed",
    tone: "border-status-good/40 bg-status-good/10 text-status-good",
  },
  testing: { word: "testing", why: "checks are still running", tone: "border-status-warn/40 bg-status-warn/10 text-status-warn" },
  failing: { word: "failing", why: "a check failed", tone: "border-status-bad/40 bg-status-bad/10 text-status-bad" },
  open: { word: "no checks", why: "no check has reported yet", tone: "border-border text-muted-foreground" },
};

/**
 * A ticket that waits on the operator rather than a loop. One neutral, strong
 * chip for every reason — the point is to separate "mine" from "theirs" at a
 * glance — with the reason in the word and the longer why on hover.
 */
export const HUMAN_WORD: Record<HumanReason, string> = {
  "ready-for-human": "for you",
  "needs-info": "needs info",
  held: "held by plan",
  untriaged: "to triage",
  "no-repository": "no repository",
};

export const HUMAN_TITLE: Record<HumanReason, string> = {
  "ready-for-human": "Labelled ready-for-human: a person's job, not a loop's.",
  "needs-info": "Labelled needs-info: waiting on an answer before anyone can start.",
  held: "Listed under Out of scope in plan.md: every loop skips it until the hold is lifted.",
  untriaged: "No triage label yet, and no triager runs: label it ready-for-agent or ready-for-human.",
  "no-repository": "No loop takes this until exactly one repository label says where it is built.",
};

export const STATE_WORD: Record<TreeState, string> = {
  done: "done",
  ready: "ready",
  "in-flight": "in flight",
  occupied: "occupied",
  blocked: "blocked",
  open: "open",
};

/** A span as an operator reads it: the two largest units, never seconds past a minute. */
export function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

/** How long ago `iso` was, or null when it is missing or unreadable rather than a made-up zero. */
export function since(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : duration(nowMs - at);
}

/**
 * The claimed tickets a loop is working right now: claimed by a loop whose
 * supervisor is alive. A claim whose loop is down is still in flight on the
 * frontier, but nothing is moving it, and a spinner would say otherwise.
 */
export function runningTickets(view: FrontierView, loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[]): Set<number> {
  const alive = new Set(loops.filter((entry) => entry.supervisor === "alive").map((entry) => entry.loop));
  return new Set(
    view.inFlight.filter((ticket) => ticket.loop !== null && alive.has(ticket.loop)).map((ticket) => ticket.number),
  );
}

/**
 * An in-flight ticket's hover text: who holds it, for how long, and what the
 * loop is doing on it now. The phase and last event are shown only when the
 * loop's current issue IS this ticket: a loop with two claims is working one.
 */
export function inFlightTip(
  ticket: FrontierView["inFlight"][number],
  loops: readonly BacklogLoop[],
  nowMs: number,
): string {
  const loop = ticket.loop === null ? undefined : loops.find((entry) => entry.loop === ticket.loop);
  if (loop === undefined) return `claimed by ${ticket.claim}`;
  const lines: string[] = [];
  lines.push(loop.supervisor === "alive" ? `${loop.loop} is working it` : `claimed by ${loop.loop}, whose loop is not running`);
  const age = since(loop.claims.find((claim) => claim.issue === ticket.number)?.claimedAt, nowMs);
  lines.push(age === null ? "claimed at an unknown time" : `claimed ${age} ago`);
  if (loop.issue === ticket.number) {
    if (loop.phase !== null) lines.push(`phase: ${loop.phase}`);
    if (loop.lastEvent !== null) {
      const what = loop.lastEvent.detail ?? loop.lastEvent.name;
      const when = since(loop.lastEvent.at, nowMs);
      lines.push(when === null ? `last: ${what}` : `last: ${what} (${when} ago)`);
    }
  }
  return lines.join("\n");
}

/**
 * A stuck ticket's hover text: the reason the loop wrote and how long it has
 * stood. A parked ticket leads with its park, since what it waits on (or which
 * condition never held) is what decides whether anyone has to act.
 */
export function stuckTip(reason: StuckReason | undefined, nowMs: number): string | undefined {
  const why = reason?.reason ?? (reason?.kind === "unknown" ? "no block reason found on the ticket" : undefined);
  const age = since(reason?.at, nowMs);
  if (reason?.park) {
    const lines = [parkText(reason.park, nowMs)];
    if (why !== undefined) lines.push(why);
    if (age !== null) lines.push(`stuck for ${age}`);
    return lines.join("\n\n");
  }
  if (age === null) return why;
  return why === undefined ? `stuck for ${age}` : `${why}\n\nstuck for ${age}`;
}

/** One row of the For you list: a ticket that waits on the operator, with who acts next and why. */
export type ForYouRow = TicketActor & { actor: NextActor };

/**
 * The tickets waiting on the operator, the ones labelled for a person first; a
 * ticket appears once. Who they are is `whoActs`'s to say, so this list, the
 * factory's and the side panel's hold the same ones (#942).
 */
export function forYouRows(actors: ReadonlyMap<number, TicketActor>): ForYouRow[] {
  const rows = yours(actors);
  const labelled = (row: ForYouRow): boolean => row.actor.because === "human";
  return [...rows.filter(labelled), ...rows.filter((row) => !labelled(row))];
}

/** Whether a loop put the ticket down, by its label or by the block record alone: the first thing `whoActs` asks. */
export const underBlock = (ticket: Pick<TicketActor, "stuck" | "reason">): boolean => ticket.stuck !== null || ticket.reason !== undefined;

export interface ForYouGroup {
  id: "migration" | "stuck" | "pulls" | "decide";
  heading: string;
  items: ForYouRow[];
}

const FOR_YOU_HEADINGS: readonly Omit<ForYouGroup, "items">[] = [
  { id: "migration", heading: "Needs a migration" },
  { id: "stuck", heading: "Stuck" },
  { id: "pulls", heading: "Pull requests" },
  { id: "decide", heading: "To decide" },
];

/** To decide's order: first the tickets one label sets going, last the ones already put off. */
const DECIDE_ORDER: readonly HumanReason[] = ["no-repository", "untriaged", "ready-for-human", "needs-info", "held"];

const decideRank = ({ human }: ForYouRow): number => (human === null ? DECIDE_ORDER.length : DECIDE_ORDER.indexOf(human));

function forYouGroupOf(row: ForYouRow): ForYouGroup["id"] {
  if (underBlock(row)) return row.reason?.kind === "migration" ? "migration" : "stuck";
  return row.actor.because === "pull" ? "pulls" : "decide";
}

/** The operator's tickets by what they ask for, each in exactly one group; an empty group is left out. */
export function forYouGroups(actors: ReadonlyMap<number, TicketActor>): ForYouGroup[] {
  const rows = yours(actors);
  return FOR_YOU_HEADINGS.flatMap(({ id, heading }) => {
    const items = rows.filter((row) => forYouGroupOf(row) === id);
    // The sort is stable, so equal reasons keep the number order of `yours`.
    if (id === "decide") items.sort((a, b) => decideRank(a) - decideRank(b));
    return items.length === 0 ? [] : [{ id, heading, items }];
  });
}

/** One stuck ticket that somebody other than the operator, or a probe, moves on. */
export type WaitingRow = TicketActor & { actor: NextActor };

/** The stuck tickets For you leaves out, in number order: the two together hold every ticket under a block once. */
export const waitingRows = (actors: ReadonlyMap<number, TicketActor>): WaitingRow[] =>
  [...actors.values()]
    .filter((row): row is WaitingRow => underBlock(row) && row.actor !== null && row.actor.who !== "you")
    .sort((a, b) => a.number - b.number);

/** What the waiting tickets wait for, in one line: "3 parked, 1 with the ci-doctor". */
export function waitingSummary(rows: readonly WaitingRow[]): string {
  const doctor = rows.filter((row) => row.actor.who === "doctor").length;
  const parked = rows.length - doctor;
  return [...(parked > 0 ? [`${parked} parked`] : []), ...(doctor > 0 ? [`${doctor} with the ci-doctor`] : [])].join(", ");
}

/** A block's words without the `blocked:` a loop starts them with, which its heading already says. */
export const withoutBlocked = (text: string): string => text.replace(/^blocked:\s*/i, "");

/** What an actor's line says under a heading that already says the ticket is stuck. */
export const actorWords = (actor: NextActor): string => withoutBlocked(actor.line);

/**
 * How `frontier/github-rate-limit.ts:RateLimitedError` starts its message, on
 * any line: the census may print warnings to stderr before it.
 */
const RATE_LIMITED = /^GitHub rate limit\b/m;

/**
 * The line above a backlog that is the last good census, kept because the
 * latest refresh failed; null when the backlog is fresh or there is none. A
 * GitHub throttle is named as one, since it is the usual cause and lifts by
 * itself; `time` formats the kept read's clock time.
 */
export function staleNote(frontier: FrontierRead, time: (iso: string) => string): string | null {
  if (frontier.view === null || !frontier.failedAt) return null;
  return `Stale since ${time(frontier.readAt)}: ${staleCause(frontier.problem)}, retrying on its own.`;
}

const staleCause = (problem: string | null): string => (RATE_LIMITED.test(problem ?? "") ? "GitHub is rate-limiting the read" : "the latest read failed");

export interface RepositoryNote {
  repo: string;
  text: string;
  /** The few words a phone's one line has room for. */
  short: string;
  problem: string;
  /** Its last good part is still drawn; otherwise its rows are missing. */
  stale: boolean;
}

/** The same for each of a project's repositories (#925): one that did not read costs its own rows, and says so. */
export function repositoryNotes(frontier: FrontierRead, time: (iso: string) => string): RepositoryNote[] {
  if (frontier.view === null) return [];
  return (frontier.repos ?? []).flatMap(({ key, problem, staleSince }): RepositoryNote[] => {
    if (problem === null) return [];
    if (problem === REPO_NOT_SET_UP)
      return [{ repo: key, text: `${key} is not set up yet, so its tickets wait. Set it up in Settings, General.`, short: `${key} not set up`, problem, stale: false }];
    if (staleSince === null)
      return [{ repo: key, text: `${key} could not be read, so what is ready or in flight there is missing. Retrying on its own.`, short: `${key} not read`, problem, stale: false }];
    const at = time(staleSince);
    return [{ repo: key, text: `${key} is stale since ${at}: ${staleCause(problem)}, retrying on its own.`, short: `${key} stale since ${at}`, problem, stale: true }];
  });
}

export interface BacklogNote {
  id: string;
  /** The few words a phone's one line has room for. */
  short: string;
  /** The whole warning, in the words a wide screen draws. */
  text: string;
}

/**
 * Every warning about the backlog, heaviest first, since a phone shows only
 * the first until it is tapped: what stops all new work, then the rows that
 * are missing, then the ones that are only old.
 */
export function backlogNotes(frontier: FrontierRead, time: (iso: string) => string): BacklogNote[] {
  if (frontier.view === null) return [];
  const notes: BacklogNote[] = [];
  const cap = frontier.view.cap;
  const held = capNote(cap);
  if (held !== null && capHolds(cap)) {
    notes.push({ id: "cap", short: `No new claims: ${"unread" in cap ? "pull requests not counted" : capCount(cap)}`, text: held });
  }
  const repos = repositoryNotes(frontier, time);
  for (const { repo, short, text } of [...repos.filter((note) => !note.stale), ...repos.filter((note) => note.stale)]) {
    notes.push({ id: `repo:${repo}`, short, text });
  }
  const stale = staleNote(frontier, time);
  if (stale !== null) notes.push({ id: "stale", short: `Stale since ${time(frontier.readAt)}`, text: stale });
  return notes;
}

/* ----------------------------------------------------- repository filter */

/** Every repository, and the tickets no label places: neither can be a repository's key. */
export const EVERY_REPO = "*";
export const NO_REPO = "?";

/** A choice of the repository filter in words: the two that are no repository's key would read as noise. */
export const repoWord = (choice: string): string => (choice === EVERY_REPO ? "All repositories" : choice === NO_REPO ? "No repository" : choice);

/** What the repository filter offers; empty in a project of one repository, which has nothing to choose. */
export function repoChoices(frontier: FrontierRead): string[] {
  const keys = (frontier.repos ?? []).map((repo) => repo.key);
  if (keys.length < 2) return [];
  const unplaced = frontier.view?.human.some((ticket) => ticket.reason === "no-repository") ?? false;
  return [EVERY_REPO, ...keys, ...(unplaced ? [NO_REPO] : [])];
}

/** Whether a ticket is one of the repository chosen, not one kept only because another ticket hangs under it. */
function keeperOf(view: Pick<FrontierView, "human">, choice: string): (ticket: Pick<FrontierTicket, "number" | "repo">) => boolean {
  if (choice === EVERY_REPO) return () => true;
  if (choice !== NO_REPO) return (ticket) => ticket.repo === choice;
  // A closed or untriaged ticket with no label is no question to anybody, so only the ones asked about are listed.
  const unplaced = new Set(view.human.filter((ticket) => ticket.reason === "no-repository").map((ticket) => ticket.number));
  return (ticket) => unplaced.has(ticket.number);
}

/**
 * The backlog cut to one repository's tickets. In the tree a ticket stays when
 * one nested under it does, as in `filterTree`: a blocker in another repository
 * is still what the match waits for. A spec stays while any of its tickets does.
 */
export function inRepository(view: FrontierView, choice: string): FrontierView {
  if (choice === EVERY_REPO) return view;
  const kept = keeperOf(view, choice);
  const prune = (nodes: readonly FrontierTreeNode[]): FrontierTreeNode[] =>
    nodes.flatMap((node) => {
      const children = prune(node.children);
      return kept(node) || children.length > 0 ? [{ ...node, children }] : [];
    });
  const tree = view.tree.flatMap((group) => {
    const roots = prune(group.roots);
    if (roots.length === 0) return [];
    const rows = (nodes: readonly FrontierTreeNode[]): number => nodes.reduce((sum, node) => sum + 1 + rows(node.children), 0);
    return [{ ...group, roots, total: group.total - rows(group.roots) + rows(roots) }];
  });
  const specs = new Set(tree.flatMap((group) => (group.spec === null ? [] : [group.spec.number])));
  return {
    ...view,
    ready: view.ready.flatMap((group) => {
      const tickets = group.tickets.filter(kept);
      return tickets.length === 0 ? [] : [{ ...group, tickets }];
    }),
    occupied: view.occupied.filter(kept),
    specs: view.specs.filter((spec) => specs.has(spec.number)),
    inFlight: view.inFlight.filter(kept),
    blocked: view.blocked.filter(kept),
    gates: view.gates.filter(kept),
    stuck: view.stuck.filter(kept),
    tree,
    stuckReasons: view.stuckReasons.filter(kept),
    untriaged: view.untriaged.filter(kept),
    human: view.human.filter(kept),
  };
}

/**
 * The references the frontier dropped, by ticket: built once per view, read per
 * row. An absent field reads as none: the hosted remote page renders the
 * snapshot an older host dashboard stored, which may predate it.
 */
export const droppedByNumber = (view: FrontierView): Map<number, FrontierDroppedReference[]> =>
  new Map((view.dropped ?? []).map((ticket) => [ticket.number, ticket.references]));

/** The chip's word on a ticket with dropped references. */
export const droppedWord = (references: readonly FrontierDroppedReference[]): string =>
  references.length === 1 ? "ignored ref" : "ignored refs";

/**
 * The chip's hover text: each dropped reference and why, and what that means.
 * Said per heading, because a dropped parent is no blocker: it changes which
 * spec the ticket is grouped under, not whether it looks free.
 */
export function droppedTip(references: readonly FrontierDroppedReference[]): string {
  const lines = references.map((ref) => `${ref.heading}: ${ref.reference} — ${ref.reason}`);
  const notes: string[] = [];
  if (references.some((ref) => ref.heading === "Blocked by")) {
    notes.push("A dropped blocker is not counted, so this ticket may only look unblocked.");
  }
  if (references.some((ref) => ref.heading === "Parent")) {
    notes.push("A dropped parent is not counted, so this ticket is not grouped under that spec.");
  }
  return [lines.join("\n"), ...notes].join("\n\n");
}

/**
 * Where a blocker in another repository lives on GitHub, the one tracker the
 * frontier reads them from (#577): `owner/repo#n` is that repository's issue
 * `n`. A reference in any other shape has no page this can name, so it stays
 * text rather than becoming a link that guesses.
 */
export function foreignBlockerHref(reference: string): string | null {
  const match = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(reference);
  if (match === null) return null;
  return `https://github.com/${match[1]}/${match[2]}/issues/${match[3]}`;
}

/**
 * The foreign blockers that still hold a ticket: open, or unreadable, which
 * the frontier never counts as cleared. The frontier's report carries closed
 * ones too, and a closed issue is no longer a reason the ticket waits.
 */
export const holdingForeign = (blockers: readonly FrontierForeignBlocker[]): FrontierForeignBlocker[] =>
  blockers.filter((blocker) => blocker.state !== "closed");

/**
 * Each Blocked row's blockers in another repository, by ticket. The frontier
 * puts them on its flat rows, not on the tree's nodes, so a tree row reads
 * them here; a view from a frontier that predates them yields none.
 */
export const foreignByNumber = (view: Pick<FrontierView, "blocked">): Map<number, FrontierForeignBlocker[]> =>
  new Map(
    (view.blocked ?? []).flatMap((row) =>
      row.foreignBlockers && row.foreignBlockers.length > 0 ? [[row.number, row.foreignBlockers] as const] : [],
    ),
  );

/**
 * What follows a foreign blocker's reference: its state, and for an
 * unreadable one why, since "unreadable" alone does not say whether the
 * issue is gone, private to this host's token, or the read merely failed.
 */
export function foreignBlockerState(blocker: Pick<FrontierForeignBlocker, "state" | "reason">): string {
  if (blocker.state === "unreadable" && blocker.reason) return `unreadable: ${blocker.reason}`;
  return blocker.state;
}

/**
 * Every ticket and spec the by-spec tree draws a row for, which is what a
 * blocker's number can jump to. Finished specs fold away under their own
 * section, so their rows are left out and their numbers link to the tracker.
 */
export function drawnIssues(view: Pick<FrontierView, "tree">): Set<number> {
  const drawn = new Set<number>();
  const walk = (nodes: FrontierTreeNode[]) => {
    for (const node of nodes) {
      drawn.add(node.number);
      walk(node.children);
    }
  };
  for (const group of view.tree) {
    if (group.complete) continue;
    if (group.spec) drawn.add(group.spec.number);
    walk(group.roots);
  }
  return drawn;
}

/* ----------------------------------------------------------- tree filter */

/**
 * Which tickets the By spec tree draws. Most of a long-running spec's rows are
 * closed, so "open" (the default) is what makes the tree fit on a screen;
 * "blocked" and "you" are the two questions an operator brings to it.
 */
export type TreeShow = "all" | "open" | "blocked" | "you";

export const TREE_SHOWS: readonly TreeShow[] = ["open", "blocked", "you", "all"];

export const SHOW_LABEL: Record<TreeShow, string> = { open: "Open", blocked: "Blocked", you: "For you", all: "All" };

/** One filter that hides tickets now, as a phone names it beside the search. */
export interface BacklogFilter {
  id: "repo" | "show";
  label: string;
}

/**
 * The filters that are not at their default. By state does not read `show`, so
 * there it hides nothing and is not named. Nor is Group by, which only chooses
 * between the two views.
 */
export function activeBacklogFilters({ repo, show, mode }: { repo: string; show: TreeShow; mode: "tree" | "buckets" }): BacklogFilter[] {
  const filters: BacklogFilter[] = [];
  if (repo !== EVERY_REPO) filters.push({ id: "repo", label: repoWord(repo) });
  if (show !== "open" && mode === "tree") filters.push({ id: "show", label: `Show: ${SHOW_LABEL[show]}` });
  return filters;
}

/**
 * Whether one ticket passes the state half of the filter, on its own. `mine`
 * is the operator's tickets (`yours`), so "you" draws what For you lists (#942).
 */
export function showsNode(node: Pick<FrontierTreeNode, "number" | "state" | "stuck">, show: TreeShow, mine: ReadonlySet<number>): boolean {
  switch (show) {
    case "all":
      return true;
    case "open":
      return node.state !== "done";
    case "blocked":
      return node.state === "blocked" || node.stuck !== null;
    case "you":
      return node.state !== "done" && mine.has(node.number);
  }
}

/**
 * Whether a spec's own heading passes the filter: its state (a spec still in
 * the open tree is open unless it says otherwise) and the text typed.
 */
function showsSpec(spec: NonNullable<FrontierTreeGroup["spec"]>, query: string, show: TreeShow, mine: ReadonlySet<number>): boolean {
  return showsNode({ number: spec.number, state: spec.state ?? "open", stuck: spec.stuck }, show, mine) && matchesQuery(query, spec.number, spec.title);
}

/**
 * The tree cut to what passes the filter. A ticket stays when it passes both
 * halves (its state and the text typed), or when a ticket nested under it
 * does, so a match never draws without the chain of blockers above it. A
 * spec whose own number or title matches the text lets every child through
 * the text half. A group with nothing left is dropped, unless its spec
 * itself passes: a spec with no child tickets yet still draws, and so does one
 * that itself waits on the operator, whatever its children do.
 */
export function filterTree(groups: readonly FrontierTreeGroup[], query: string, show: TreeShow, mine: ReadonlySet<number>): FrontierTreeGroup[] {
  if (show === "all" && query.trim() === "") return [...groups];
  const kept: FrontierTreeGroup[] = [];
  for (const group of groups) {
    const specHit = group.spec !== null && query.trim() !== "" && matchesQuery(query, group.spec.number, group.spec.title);
    const prune = (nodes: readonly FrontierTreeNode[]): FrontierTreeNode[] =>
      nodes.flatMap((node) => {
        const children = prune(node.children);
        const hit = showsNode(node, show, mine) && (specHit || matchesQuery(query, node.number, node.title));
        return hit || children.length > 0 ? [{ ...node, children }] : [];
      });
    const roots = prune(group.roots);
    if (roots.length > 0 || (group.spec !== null && (group.roots.length === 0 || show === "you") && showsSpec(group.spec, query, show, mine))) {
      kept.push({ ...group, roots });
    }
  }
  return kept;
}

/**
 * How many tickets pass the filter on their own: what a filter chip counts.
 * Not the tickets kept only to give a match the chain of blockers above it, and
 * not the spec headings, but for a spec that itself waits on the operator: For
 * you lists it, and the two counts must agree.
 */
export function matchCount(groups: readonly FrontierTreeGroup[], query: string, show: TreeShow, mine: ReadonlySet<number>): number {
  let count = 0;
  for (const group of groups) {
    const specHit = group.spec !== null && query.trim() !== "" && matchesQuery(query, group.spec.number, group.spec.title);
    if (show === "you" && group.spec !== null && showsSpec(group.spec, query, show, mine)) count += 1;
    const walk = (nodes: readonly FrontierTreeNode[]) => {
      for (const node of nodes) {
        if (showsNode(node, show, mine) && (specHit || matchesQuery(query, node.number, node.title))) count += 1;
        walk(node.children);
      }
    };
    walk(group.roots);
  }
  return count;
}

/**
 * How many results the filter leaves, as a phone's filter sheet says it: the
 * tickets, and the specs that have none yet, whose folds are drawn too.
 */
export const resultCount = (groups: readonly FrontierTreeGroup[], query: string, show: TreeShow, mine: ReadonlySet<number>): number =>
  matchCount(groups, query, show, mine) +
  // For you counts the specs already.
  (show === "you" ? 0 : groups.filter(({ spec, roots }) => spec !== null && roots.length === 0 && showsSpec(spec, query, show, mine)).length);

/** Every ticket and spec number the filtered tree still draws. */
export function treeNumbers(groups: readonly FrontierTreeGroup[]): Set<number> {
  const numbers = new Set<number>();
  const walk = (nodes: readonly FrontierTreeNode[]) => {
    for (const node of nodes) {
      numbers.add(node.number);
      walk(node.children);
    }
  };
  for (const group of groups) {
    if (group.spec) numbers.add(group.spec.number);
    walk(group.roots);
  }
  return numbers;
}

/** Top-level standalone rows a page of the tree draws. */
export const STANDALONE_PER_PAGE = 25;

/** The parentless tickets of the (filtered) open tree, as one list. */
export function standaloneRoots(groups: readonly FrontierTreeGroup[]): FrontierTreeNode[] {
  return groups.filter((group) => !group.complete && group.spec === null).flatMap((group) => group.roots);
}

/** The index of the root whose subtree holds `issue`, or -1. */
export function rootIndexOf<N extends { number: number; children: readonly N[] }>(roots: readonly N[], issue: number): number {
  const holds = (node: N): boolean => node.number === issue || node.children.some(holds);
  return roots.findIndex(holds);
}

/** A ticket where the page draws it; `held` when it hangs under the ticket holding its group, not under a blocker. */
export type DrawnNode = Omit<FrontierTreeNode, "children"> & { held: boolean; children: DrawnNode[] };

/** A list of tickets and all that hang under them. */
export const countNodes = (nodes: readonly FrontierTreeNode[]): number => nodes.reduce((sum, node) => sum + 1 + countNodes(node.children), 0);

/**
 * Hang each occupied ticket under the ticket holding its staffing group,
 * when that holder is a root of the same spec. The script nests by
 * dependency only; on a page, "behind #1095" reads better as a subtree than
 * as eight repeated notes. The relation is carried on the node (`held`), so
 * the row can draw it differently from a blocking edge.
 */
export function nestHeld(roots: readonly FrontierTreeNode[]): DrawnNode[] {
  const drawn = new Map<number, DrawnNode>();
  const asDrawn = (node: FrontierTreeNode): DrawnNode => {
    const copy: DrawnNode = { ...node, held: false, children: node.children.map(asDrawn) };
    drawn.set(copy.number, copy);
    return copy;
  };
  const top = roots.map(asDrawn);
  const kept: DrawnNode[] = [];
  for (const node of top) {
    const holder = node.heldBy === null ? undefined : drawn.get(node.heldBy);
    if (holder !== undefined && holder !== node && top.includes(holder)) {
      holder.children.push({ ...node, held: true });
    } else {
      kept.push(node);
    }
  }
  return kept;
}

/* ------------------------------------------------- one row, on a phone */

/**
 * The open tickets that hold each ticket or spec, in number order; one that
 * nothing holds has no entry. Built once per view, read per row and by the
 * ticket's sheet, so the two cannot name different blockers.
 */
export function openBlockers(view: FrontierView): Map<number, number[]> {
  const holders = new Map<number, Set<number>>();
  const closed = new Set<number>();
  const hold = (issue: number, by: readonly number[]): void => {
    const known = holders.get(issue) ?? new Set<number>();
    for (const number of by) known.add(number);
    holders.set(issue, known);
  };
  const walk = (node: FrontierTreeNode, parent: FrontierTreeNode | null): void => {
    if (node.state === "done") closed.add(node.number);
    hold(node.number, node.otherBlockers);
    // The frontier nests a ticket only under one that blocks it, and leaves
    // that one out of `otherBlockers`. The holder of a staffing group is none.
    if (parent !== null && parent.number !== node.heldBy) hold(node.number, [parent.number]);
    for (const child of node.children) walk(child, node);
  };
  for (const { spec, roots } of view.tree) {
    if (spec?.state === "done") closed.add(spec.number);
    if (spec !== null) hold(spec.number, spec.blockers);
    for (const root of roots) walk(root, null);
  }
  for (const row of view.blocked) hold(row.number, row.blockers);
  return new Map(
    [...holders].flatMap(([issue, by]) => {
      const open = [...by].filter((number) => !closed.has(number)).sort((a, b) => a - b);
      return open.length === 0 ? [] : [[issue, open] as const];
    }),
  );
}

/** Whether tickets name a spec that is in neither the open nor the closed tickets read: then nobody knows how it stands. */
export const unreadSpec = ({ state, title }: Pick<NonNullable<FrontierTreeGroup["spec"]>, "state" | "title">): boolean => state === null && title === null;

/** What a row reads of its ticket: a tree node is one, and the page can make one of a spec. */
export type RowTicket = Pick<FrontierTreeNode, "number" | "stuck" | "heldBy" | "frees" | "detail"> & { state: TreeState };

/** What the rows look their tickets up in, each map by ticket number and built once per view. */
export interface RowSources {
  actors: ReadonlyMap<number, TicketActor>;
  /** `runningTickets`. */
  running: ReadonlySet<number>;
  /** Null when the PRs are unknown, or close another tracker's tickets. */
  prs: ReadonlyMap<number, PullStatusView> | null;
  /** `openBlockers`. */
  blockers: ReadonlyMap<number, readonly number[]>;
  /** `foreignByNumber`. */
  foreign: ReadonlyMap<number, readonly FrontierForeignBlocker[]>;
  nowMs: number;
}

export type TicketMark = "yours" | "running" | "claimed" | "ready" | "occupied" | "blocked" | "merging" | "merged" | "closed" | "open";

/** The one mark a row wears. The operator's own outranks the state, so a ticket looks here as it does in For you. */
export function ticketMark({ number, state }: Pick<RowTicket, "number" | "state">, { actors, running, prs }: RowSources): TicketMark {
  const pull = prs?.get(number);
  if (state === "done") return pull?.state === "merged" ? "merged" : "closed";
  if (actors.get(number)?.actor?.who === "you") return "yours";
  if (pull?.state === "queued") return "merging";
  if (state === "in-flight") return running.has(number) ? "running" : "claimed";
  return state;
}

/** Where an open PR stands, in the words of its chip; null for one that has merged. */
const pullStanding = (pull: PullStatusView | undefined): { pr: string; word: string } | null =>
  pull === undefined || pull.state === "merged" ? null : { pr: `PR #${pull.pr}`, word: PULL_LOOK[pull.state].word };

/**
 * The one fact a row has room for, or null when its mark says it all. The
 * first that applies wins: what the operator has to do, then what holds the
 * ticket, then who moves it on, and last what it would set free.
 */
export function rowFact(ticket: RowTicket, { actors, prs, blockers, foreign, nowMs }: RowSources): string | null {
  const { number, state, stuck, heldBy, frees, detail } = ticket;
  const pull = prs?.get(number);
  if (state === "done") return pull?.state === "merged" ? `merged in PR #${pull.pr}` : null;

  const entry = actors.get(number);
  const actor = entry?.actor ?? null;
  if (actor?.who === "you") return actorWords(actor);

  const holding = [...(blockers.get(number) ?? []).map(issueRef), ...holdingForeign(foreign.get(number) ?? []).map((blocker) => blocker.reference)];
  if (holding.length > 0) return `blocked by ${holding.join(", ")}`;
  if (heldBy !== null) return `held by ${issueRef(heldBy)}`;
  if (actor?.who === "nobody") return actor.line;

  const open = pullStanding(pull);
  const standing = open === null ? null : `${open.pr} ${open.word}`;
  if (pull?.state === "failing" || pull?.state === "testing") return standing;
  // A block record can outlive its label, and is a block all the same.
  if (underBlock({ stuck, reason: entry?.reason })) return stuckWord(stuck ?? "blocked", entry?.reason, nowMs);
  if (actor !== null) return actor.who === "wait" ? actor.line : `${actorName(actor)} ${actor.line}`;
  // A claim that is only its PR says less than where that PR stands.
  if (state === "in-flight" && detail && detail !== `PR #${pull?.pr}`) return detail;
  if (standing !== null) return standing;
  return frees > 0 ? `frees ${frees} ${frees === 1 ? "ticket" : "tickets"}` : null;
}

/**
 * The fact of a row in flight: who works on the ticket and where its pull
 * request stands, before what blocks it, which its sheet says. `rowFact` when
 * nobody has claimed it. What the operator has to do still stands alone.
 */
export function inFlightFact(ticket: RowTicket, sources: RowSources): string | null {
  const fact = rowFact(ticket, sources);
  const actor = sources.actors.get(ticket.number)?.actor ?? null;
  // A closed ticket's fact is how it ended: a PR still open on it is no news.
  if (ticket.state === "done" || actor?.who === "you") return fact;

  // Whoever holds a claim, a medic too: one that only may take the PR does not work on it.
  const worker = actor?.because === "claim" ? actor : null;
  const working = worker && `${actorName(worker)} ${worker.line}`;
  const open = pullStanding(sources.prs?.get(ticket.number));
  if (open === null) return working ?? fact;

  const standing = `${open.pr} ${open.word}`;
  // The name alone: the line is cut at its end, where the standing is.
  if (worker?.line === "works on it") return `${actorName(worker)}, ${standing}`;
  const said = working ?? fact;
  if (said === null || said === standing) return standing;
  // Only a whole number names the PR: "PR #51" says nothing of PR #5.
  const named = new RegExp(`${open.pr}(?!\\d)`).test(said);
  return `${said}, ${named ? open.word : standing}`;
}

/** One row of By state: the ticket as `rowFact` reads it, and what the row shows beside that. */
export interface StateRow {
  ticket: RowTicket;
  title: string;
  repo?: string;
  /** Said when `rowFact` has nothing. */
  otherwise?: string;
}

export interface StateRowGroup {
  /** Absent for tickets of no spec that come first, where there is no other group to tell them from. */
  heading?: string;
  items: StateRow[];
}

/** The folds of By state, each in the view's order. */
export interface StateRows {
  ready: StateRowGroup[];
  inFlight: StateRow[];
  occupied: StateRow[];
  blocked: StateRow[];
  gates: StateRow[];
  specsAndStuck: StateRow[];
  /** Open tickets and specs that none of the lists above has, such as one to triage. For you lists most of them, so they are drawn only in a search, which hides For you. */
  others: StateRow[];
}

/**
 * What the tree says of each ticket, by number. A ticket can be a spec's
 * heading and a node too: the heading wins, as in the ticket's sheet, and the
 * node says what a heading has no field for.
 */
function treeTickets(view: Pick<FrontierView, "tree">): Map<number, Partial<RowTicket>> {
  const found = new Map<number, Partial<RowTicket>>();
  const walk = ({ number, state, stuck, heldBy, frees, detail, children }: FrontierTreeNode): void => {
    found.set(number, { state, stuck, heldBy, frees, detail });
    children.forEach(walk);
  };
  for (const { roots } of view.tree) roots.forEach(walk);
  for (const { spec } of view.tree) {
    if (spec === null) continue;
    const node = found.get(spec.number);
    found.set(spec.number, {
      ...node,
      state: spec.state ?? node?.state ?? "open",
      stuck: spec.stuck ?? node?.stuck ?? null,
      detail: spec.detail ?? node?.detail ?? null,
    });
  }
  return found;
}

/**
 * The rows of By state on a phone. The tree knows more of a ticket than its
 * list does, so a row starts from the tree and the list fills in the rest:
 * then a ticket reads the same here as in By spec. `choice` is the repository
 * the view is cut to.
 */
export function stateRows(view: FrontierView, choice: string = EVERY_REPO): StateRows {
  const tree = treeTickets(view);
  const row = ({ number, title, repo }: FrontierTicket, state: TreeState, listed: Partial<RowTicket> = {}, otherwise?: string): StateRow => {
    const known = tree.get(number);
    return {
      ticket: {
        number,
        state: known?.state ?? state,
        stuck: known?.stuck ?? listed.stuck ?? null,
        heldBy: known?.heldBy ?? listed.heldBy ?? null,
        frees: known?.frees ?? listed.frees ?? 0,
        detail: known?.detail ?? listed.detail ?? null,
      },
      title,
      ...(repo === undefined ? {} : { repo }),
      ...(otherwise === undefined ? {} : { otherwise }),
    };
  };

  const ready: StateRowGroup[] = [];
  let afterStandalone = false;
  for (const { spec, staffingGroup, waiting, tickets } of view.ready) {
    const items = tickets.map((ticket) => row(ticket, "ready", { frees: ticket.frees, stuck: ticket.stuck }));
    const last = ready.at(-1);
    if (spec !== null) {
      const heading = [spec.title, issueRef(spec.number), staffingGroup, waiting > 0 && `${waiting} behind this one`].filter(Boolean).join(" · ");
      ready.push({ heading, items });
    } else if (last !== undefined && afterStandalone) {
      last.items.push(...items);
    } else {
      // Under a spec's group they need a heading, or they read as that spec's.
      ready.push(last === undefined ? { items } : { heading: "Standalone", items });
    }
    afterStandalone = spec === null;
  }

  const rows: StateRows = {
    ready,
    // The list decides here: the tree's word on a spec that another repository builds can miss its claim.
    inFlight: view.inFlight.map((claimed) => {
      const { ticket, ...rest } = row(claimed, "in-flight", { detail: claimed.claim });
      return { ...rest, ticket: { ...ticket, state: "in-flight" } };
    }),
    occupied: view.occupied.map((ticket) => row(ticket, "occupied", { heldBy: ticket.heldBy })),
    blocked: view.blocked.map((ticket) => row(ticket, "blocked", { stuck: ticket.stuck })),
    gates: view.gates.map((ticket) => row(ticket, "open")),
    specsAndStuck: [
      ...view.specs.map((spec) => row(spec, "open", {}, `parent of ${spec.children} ${spec.children === 1 ? "ticket" : "tickets"}`)),
      ...view.stuck.map((ticket) => row(ticket, "open", { stuck: ticket.label })),
    ],
    others: [],
  };
  return { ...rows, others: unlistedRows(view, rows, choice) };
}

const listed = ({ ready, inFlight, occupied, blocked, gates, specsAndStuck, others }: StateRows): Set<number> =>
  new Set([...ready.flatMap(({ items }) => items), ...inFlight, ...occupied, ...blocked, ...gates, ...specsAndStuck, ...others].map(({ ticket }) => ticket.number));

/** How many tickets the lists of By state hold. A gate is often a blocked ticket or a spec too, so a ticket in two lists counts once. */
export const countStateRows = (rows: StateRows): number => listed(rows).size;

/** The open tickets and specs of the tree that no list of By state has. */
function unlistedRows(view: Pick<FrontierView, "tree" | "human">, rows: StateRows, choice: string): StateRow[] {
  const seen = listed(rows);
  const kept = keeperOf(view, choice);
  const found: StateRow[] = [];
  const add = ({ number, state, stuck, heldBy, frees, detail }: RowTicket, title: string, repo?: string): void => {
    if (state === "done" || seen.has(number)) return;
    seen.add(number);
    found.push({ ticket: { number, state, stuck, heldBy, frees, detail }, title, ...(repo === undefined ? {} : { repo }) });
  };
  const walk = (node: FrontierTreeNode): void => {
    if (kept(node)) add(node, node.title, node.repo);
    node.children.forEach(walk);
  };
  for (const { spec, roots } of view.tree) {
    // Its state is null when it has closed, or was not read. It has no repository: it stays while a ticket of it does.
    if (spec !== null && spec.state !== null) {
      add({ number: spec.number, state: spec.state, stuck: spec.stuck, heldBy: null, frees: 0, detail: spec.detail }, spec.title ?? issueRef(spec.number));
    }
    roots.forEach(walk);
  }
  return found;
}

/**
 * By state cut to the text typed. A ready group with no match goes with its
 * heading: a heading over nothing reads as a spec with no ready ticket.
 */
export function searchStateRows(rows: StateRows, query: string): StateRows {
  if (query.trim() === "") return rows;
  const hits = (items: readonly StateRow[]): StateRow[] => items.filter(({ ticket, title }) => matchesQuery(query, ticket.number, title));
  return {
    ready: rows.ready.map((group) => ({ ...group, items: hits(group.items) })).filter(({ items }) => items.length > 0),
    inFlight: hits(rows.inFlight),
    occupied: hits(rows.occupied),
    blocked: hits(rows.blocked),
    gates: hits(rows.gates),
    specsAndStuck: hits(rows.specsAndStuck),
    others: hits(rows.others),
  };
}

/**
 * How far a spec's tickets are, in the one line of its fold. `total` counts
 * closed tickets the tree no longer draws, so done is what is left of it. The
 * operator's tickets count as theirs alone, not as blocked or ready too. A spec
 * whose work is all in its sub-specs says that.
 */
export function treeProgress(roots: readonly FrontierTreeNode[], total: number, mine: ReadonlySet<number>, subSpecs = 0): string {
  let open = 0;
  let forYou = 0;
  let blocked = 0;
  let ready = 0;
  const walk = (nodes: readonly FrontierTreeNode[]): void => {
    for (const node of nodes) {
      walk(node.children);
      if (node.state === "done") continue;
      open += 1;
      if (mine.has(node.number)) forYou += 1;
      else if (node.state === "blocked") blocked += 1;
      else if (node.state === "ready") ready += 1;
    }
  };
  walk(roots);
  const parts: [number, string][] = [
    [open, "open"],
    [Math.max(total - open, 0), "done"],
    [forYou, "for you"],
    [blocked, "blocked"],
    [ready, "ready"],
  ];
  const said = parts.filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`);
  if (said.length > 0) return said.join(" · ");
  return subSpecs === 0 ? "no tickets yet" : `${subSpecs} ${subSpecs === 1 ? "sub-spec" : "sub-specs"}`;
}
