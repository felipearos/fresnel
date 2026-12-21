/**
 * What the backlog's hover text and its For you list say, kept out of the
 * component so the wording and the joins can be tested without a DOM.
 *
 * Every age here is measured against the dashboard's own read time (`nowMs`),
 * not the browser's clock, so the page and its tooltips agree on "now".
 */
import type {
  DashboardLoop,
  FrontierDroppedReference,
  FrontierForeignBlocker,
  FrontierRead,
  FrontierTreeGroup,
  FrontierTreeNode,
  FrontierView,
  HumanReason,
  StuckReason,
} from "../contracts";
import { parkLive, parkText } from "./blocked-model";
import { matchesQuery } from "./pager-model";

export type BacklogLoop = Pick<DashboardLoop, "loop" | "supervisor" | "claims" | "issue" | "phase" | "lastEvent">;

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

/**
 * Whether a block reason says a person has to act: the loop finished what it
 * could and wrote that the rest is a human's (an on-device pass, a manual
 * check). Such a ticket is the operator's as much as a `ready-for-human` one.
 */
const HUMAN_WORDS = /\b(needs?|requires?|waits? (on|for)) (a |an )?(human|person|operator|manual)\b|\bmanual(ly)? (pass|check|test|step|verification)\b/i;

export const needsHuman = (reason: StuckReason): boolean => reason.reason !== null && HUMAN_WORDS.test(reason.reason);

/**
 * Whether a stuck ticket is the operator's: a live park keeps it off whatever
 * its reason says (a probe watches it), a spent one puts it on (the condition
 * never held), and without a park the reason's words decide. One rule for the
 * For you list and the Stuck panel's chip, so the two cannot disagree.
 */
export const forPerson = (reason: StuckReason, nowMs: number): boolean =>
  reason.park === null ? needsHuman(reason) : !parkLive(reason.park, nowMs);

/** One row of the For you list: labelled for a person, or stuck on a step only a person can take. */
export type ForYouRow =
  | { number: number; title: string; kind: "human"; reason: HumanReason }
  | { number: number; title: string; kind: "stuck"; stuck: StuckReason };

/**
 * The tickets waiting on the operator, labelled ones first; a ticket appears
 * once. A live park keeps a stuck ticket off the list whatever its reason says
 * — a probe watches it, nobody waits on a person yet — and a spent one puts it
 * on, since the condition never held and only a person can move it now.
 */
export function forYouRows(view: FrontierView, nowMs: number): ForYouRow[] {
  const rows: ForYouRow[] = view.human.map((ticket) => ({
    number: ticket.number,
    title: ticket.title,
    kind: "human",
    reason: ticket.reason,
  }));
  const listed = new Set(rows.map((row) => row.number));
  for (const reason of view.stuckReasons) {
    if (listed.has(reason.number)) continue;
    if (!forPerson(reason, nowMs)) continue;
    listed.add(reason.number);
    rows.push({ number: reason.number, title: reason.title, kind: "stuck", stuck: reason });
  }
  return rows;
}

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
  const cause = RATE_LIMITED.test(frontier.problem ?? "") ? "GitHub is rate-limiting the read" : "the latest read failed";
  return `Stale since ${time(frontier.readAt)}: ${cause}, retrying every minute.`;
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

/** Whether one ticket passes the state half of the filter, on its own. */
export function showsNode(node: Pick<FrontierTreeNode, "state" | "stuck" | "human">, show: TreeShow): boolean {
  switch (show) {
    case "all":
      return true;
    case "open":
      return node.state !== "done";
    case "blocked":
      return node.state === "blocked" || node.stuck !== null;
    case "you":
      return node.human !== null && (node.state === "open" || node.state === "ready" || node.state === "occupied");
  }
}

/**
 * Whether a spec's own heading passes the filter: its state (a spec still in
 * the open tree is open unless it says otherwise; a person never works one,
 * so it never passes "you") and the text typed.
 */
function showsSpec(spec: NonNullable<FrontierTreeGroup["spec"]>, query: string, show: TreeShow): boolean {
  const state = show === "you" ? false : showsNode({ state: spec.state ?? "open", stuck: spec.stuck, human: null }, show);
  return state && matchesQuery(query, spec.number, spec.title);
}

/**
 * The tree cut to what passes the filter. A ticket stays when it passes both
 * halves (its state and the text typed), or when a ticket nested under it
 * does, so a match never draws without the chain of blockers above it. A
 * spec whose own number or title matches the text lets every child through
 * the text half. A group with nothing left is dropped, unless its spec
 * itself passes: a spec with no child tickets yet still draws.
 */
export function filterTree(groups: readonly FrontierTreeGroup[], query: string, show: TreeShow): FrontierTreeGroup[] {
  if (show === "all" && query.trim() === "") return [...groups];
  const kept: FrontierTreeGroup[] = [];
  for (const group of groups) {
    const specHit = group.spec !== null && query.trim() !== "" && matchesQuery(query, group.spec.number, group.spec.title);
    const prune = (nodes: readonly FrontierTreeNode[]): FrontierTreeNode[] =>
      nodes.flatMap((node) => {
        const children = prune(node.children);
        const hit = showsNode(node, show) && (specHit || matchesQuery(query, node.number, node.title));
        return hit || children.length > 0 ? [{ ...node, children }] : [];
      });
    const roots = prune(group.roots);
    if (roots.length > 0 || (group.spec !== null && group.roots.length === 0 && showsSpec(group.spec, query, show))) {
      kept.push({ ...group, roots });
    }
  }
  return kept;
}

/**
 * How many tickets pass the filter on their own: what a filter chip counts.
 * Not the spec headings, and not the tickets kept only to give a match the
 * chain of blockers above it.
 */
export function matchCount(groups: readonly FrontierTreeGroup[], query: string, show: TreeShow): number {
  let count = 0;
  for (const group of groups) {
    const specHit = group.spec !== null && query.trim() !== "" && matchesQuery(query, group.spec.number, group.spec.title);
    const walk = (nodes: readonly FrontierTreeNode[]) => {
      for (const node of nodes) {
        if (showsNode(node, show) && (specHit || matchesQuery(query, node.number, node.title))) count += 1;
        walk(node.children);
      }
    };
    walk(group.roots);
  }
  return count;
}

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
