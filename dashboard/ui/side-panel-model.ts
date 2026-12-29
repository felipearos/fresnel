/**
 * The project side panel's model: which tabs are open, and the ticket and PR
 * lists it draws, grouped the way an operator scans them. Pure: the component
 * (`side-panel.tsx`) reads the frontier and hands it here.
 *
 * The tickets come from the frontier census, so they are the project's own
 * tracker's (GitHub, Linear or Jira) without the panel asking which; the PRs
 * from the same open `gh pr list` read that colours the backlog's chips.
 */
import type { FrontierTreeNode, FrontierView, HumanReason, PullRowView, PullState, PullStatusView, TicketFactsView, TreeState } from "../contracts";
import { type ActorLoop, type NextActor, yours } from "./blocked-model";
import { ticketActors } from "./ticket-read";

/* ------------------------------------------------------------------ sizing */

/**
 * The split between the page and the panel, in pixels (react-resizable-panels
 * reads a number as pixels). The panel opens at a width that fits a two-line
 * row with its meta, never narrows below one that still shows a title, and
 * grows to at most 600px: a PR's diff reads at about eighty columns, and a
 * wide screen keeps its room for the page instead of handing it to a side list.
 */
export const PANEL_SIZE = { default: 480, min: 360, max: 600 } as const;
export const PAGE_MIN_SIZE = 420;

/* ------------------------------------------------------------------ pages */

/**
 * The pages that draw tickets or pull requests, and so carry the panel and its
 * toggle: the agents and a loop's page (what each is working), the backlog,
 * CI, notifications (each alert names its ticket or PR), ownership,
 * reconciliation, and the gallery of states, whose detail sheet opens a
 * ticket over itself (#993). Elsewhere (usage, settings, learnings,
 * labels and the rest) the panel and its `]` shortcut are absent.
 */
export const PANEL_PAGES = ["agents", "loop", "backlog", "ci", "notifications", "ownership", "reconciliation", "states"] as const;

export const pageHasPanel = (page: string): boolean => (PANEL_PAGES as readonly string[]).includes(page);

/* -------------------------------------------------------------------- tabs */

export type PanelTab =
  | { kind: "tickets" }
  | { kind: "pulls" }
  | { kind: "ticket"; number: number }
  /** `repo` is the key of its repository, absent for the project's home one (`repositories.ts`). */
  | { kind: "pull"; number: number; repo?: string };

export interface PanelState {
  open: boolean;
  tabs: PanelTab[];
  /** The index of the shown tab; null when every tab is closed. */
  active: number | null;
}

export const INITIAL_PANEL: PanelState = { open: false, tabs: [{ kind: "tickets" }, { kind: "pulls" }], active: 0 };

/** What tells a tab from another: pull request 12 of two repositories are two tabs. */
export const tabKey = (tab: PanelTab): string => `${tab.kind}:${"number" in tab ? tab.number : ""}${tab.kind === "pull" && tab.repo !== undefined ? `:${tab.repo}` : ""}`;

const sameTab = (a: PanelTab, b: PanelTab): boolean => tabKey(a) === tabKey(b);

/** Show `tab`: focus it when it is already open, otherwise add it after the last tab. Opens the panel. */
export function openTab(state: PanelState, tab: PanelTab): PanelState {
  const at = state.tabs.findIndex((open) => sameTab(open, tab));
  if (at >= 0) return { ...state, open: true, active: at };
  return { open: true, tabs: [...state.tabs, tab], active: state.tabs.length };
}

/** Close the tab at `index`; the one to its right (else its left) takes focus if it was shown. */
export function closeTab(state: PanelState, index: number): PanelState {
  if (index < 0 || index >= state.tabs.length) return state;
  const tabs = state.tabs.filter((_, at) => at !== index);
  if (tabs.length === 0) return { ...state, tabs, active: null };
  const active = state.active === null ? null : state.active > index ? state.active - 1 : state.active === index ? Math.min(index, tabs.length - 1) : state.active;
  return { ...state, tabs, active };
}

/** Where focus goes once `closeTab` has run: the shown tab, or the launcher when none is left. */
export const focusAfterClose = (state: PanelState): number | "launcher" => state.active ?? "launcher";

/** The tab a key moves to from `index`: the arrows wrap around, Home and End jump; null for any other key. */
export function tabKeyTarget(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Parse what `localStorage` kept, falling back to the initial state on anything unexpected. */
export function restorePanel(saved: string | null): PanelState {
  if (saved === null) return INITIAL_PANEL;
  try {
    const value = JSON.parse(saved) as Partial<PanelState>;
    const tabs = Array.isArray(value.tabs) ? value.tabs.filter(isTab) : [];
    const active = typeof value.active === "number" && value.active >= 0 && value.active < tabs.length ? value.active : tabs.length > 0 ? 0 : null;
    return { open: value.open === true, tabs, active };
  } catch {
    return INITIAL_PANEL;
  }
}

function isTab(value: unknown): value is PanelTab {
  if (value === null || typeof value !== "object") return false;
  const tab = value as Record<string, unknown>;
  if (tab.kind === "tickets" || tab.kind === "pulls") return true;
  if (tab.kind === "pull" && tab.repo !== undefined && typeof tab.repo !== "string") return false;
  return (tab.kind === "ticket" || tab.kind === "pull") && Number.isInteger(tab.number);
}

/* ----------------------------------------------------------------- tickets */

/** Where a ticket stands, in the order the panel groups them: what needs the operator first. */
export const TICKET_GROUPS = ["needs-you", "blocked", "in-flight", "ready", "waiting"] as const;
export type TicketGroup = (typeof TICKET_GROUPS)[number];

export const TICKET_GROUP_WORD: Record<TicketGroup, string> = {
  "needs-you": "Needs you",
  blocked: "Blocked",
  "in-flight": "In flight",
  ready: "Ready",
  waiting: "Waiting",
};

export interface TicketRow {
  number: number;
  title: string;
  group: TicketGroup;
  state: TreeState;
  /** The loop working it, for a ticket in flight. */
  loop: string | null;
  /** Who or what holds it, as the frontier says it. */
  detail: string | null;
  human: HumanReason | null;
  /** The `<loop>-blocked` label it carries. */
  stuck: string | null;
  blockers: number[];
  /** Its parent spec, when it has one. */
  spec: { number: number; title: string | null } | null;
  pull: PullStatusView | null;
  /** Who acts next on it (`whoActs`); null when nothing needs saying. */
  act: NextActor | null;
  /** The key of the repository that builds it, in a project of several; absent when no label says. */
  repo?: string;
}

const repoOf = (ticket: { repo?: string }): { repo?: string } => (ticket.repo === undefined ? {} : { repo: ticket.repo });

function groupOf(state: TreeState, stuck: boolean, act: NextActor | null): TicketGroup {
  if (act?.who === "you") return "needs-you";
  if (state === "blocked" || stuck) return "blocked";
  if (state === "in-flight") return "in-flight";
  if (state === "ready" || state === "occupied") return "ready";
  return "waiting";
}

/**
 * Every open ticket the frontier's tree holds, then any in flight outside it,
 * then any of the operator's in neither, so "Needs you" holds the same tickets
 * as the other two lists of them (#942). Once each, grouped and in that order.
 * Closed ones are left out.
 */
export function ticketRows(
  view: FrontierView,
  pulls: readonly PullStatusView[] | null | undefined,
  loops: readonly ActorLoop[],
  nowMs: number,
  facts?: readonly TicketFactsView[] | null,
): TicketRow[] {
  const actors = ticketActors(view, pulls, loops, nowMs, facts);
  const loopOf = new Map(view.inFlight.map((ticket) => [ticket.number, ticket.loop]));
  const blockers = new Map(view.blocked.map((ticket) => [ticket.number, ticket.blockers]));
  const pullOf = new Map((pulls ?? []).map((pull) => [pull.issue, pull]));
  /** Who acts on a ticket, and the group that puts it in. A block record alone makes it stuck: its label may not have been read. */
  const placed = (number: number, state: TreeState, stuck: string | null): Pick<TicketRow, "group" | "act"> => {
    const found = actors.get(number);
    const act = found?.actor ?? null;
    return { group: groupOf(state, stuck !== null || found?.reason !== undefined, act), act };
  };
  const seen = new Set<number>();
  const rows: TicketRow[] = [];
  for (const group of view.tree) {
    const spec = group.spec === null ? null : { number: group.spec.number, title: group.spec.title };
    // A spec is the group's header, not one of its roots, but an open spec is a ticket too.
    if (group.spec !== null && group.spec.state !== null && group.spec.state !== "done" && !seen.has(group.spec.number)) {
      seen.add(group.spec.number);
      rows.push({
        number: group.spec.number,
        title: group.spec.title ?? "",
        ...placed(group.spec.number, group.spec.state, group.spec.stuck),
        state: group.spec.state,
        loop: loopOf.get(group.spec.number) ?? null,
        detail: group.spec.detail,
        human: null,
        stuck: group.spec.stuck,
        blockers: blockers.get(group.spec.number) ?? group.spec.blockers,
        spec: null,
        pull: pullOf.get(group.spec.number) ?? null,
      });
    }
    const walk = (node: FrontierView["tree"][number]["roots"][number]): void => {
      if (node.state !== "done" && !seen.has(node.number)) {
        seen.add(node.number);
        rows.push({
          number: node.number,
          title: node.title,
          ...placed(node.number, node.state, node.stuck),
          state: node.state,
          loop: loopOf.get(node.number) ?? null,
          detail: node.detail,
          human: node.human,
          stuck: node.stuck,
          blockers: blockers.get(node.number) ?? node.otherBlockers,
          spec: spec !== null && spec.number !== node.number ? spec : null,
          pull: pullOf.get(node.number) ?? null,
          ...repoOf(node),
        });
      }
      node.children.forEach(walk);
    };
    group.roots.forEach(walk);
  }
  for (const { number, title, loop, claim, repo } of view.inFlight) {
    if (seen.has(number)) continue;
    seen.add(number);
    const { stuck = null, human = null } = actors.get(number) ?? {};
    rows.push({
      number, title, ...placed(number, "in-flight", stuck), state: "in-flight", loop, detail: claim, human, stuck, blockers: [], spec: null,
      pull: pullOf.get(number) ?? null, ...repoOf({ repo }),
    });
  }
  for (const { number, title, stuck, human, repo } of yours(actors)) {
    if (seen.has(number)) continue;
    const state = blockers.has(number) ? "blocked" : "open";
    rows.push({
      number, title, ...placed(number, state, stuck), state, loop: null, detail: null, human, stuck, blockers: blockers.get(number) ?? [], spec: null,
      pull: pullOf.get(number) ?? null, ...repoOf({ repo }),
    });
  }
  return TICKET_GROUPS.flatMap((group) => rows.filter((row) => row.group === group));
}

/** The title of a closed ticket the tree still holds, or null: `ticketRows` leaves those out. */
export function doneTicketTitle(view: FrontierView, number: number): string | null {
  const find = (nodes: readonly FrontierTreeNode[]): string | null => {
    for (const node of nodes) {
      if (node.number === number && node.state === "done") return node.title;
      const below = find(node.children);
      if (below !== null) return below;
    }
    return null;
  };
  for (const { spec, roots } of view.tree) {
    if (spec?.number === number && spec.state === "done") return spec.title;
    const title = find(roots);
    if (title !== null) return title;
  }
  return null;
}

/* --------------------------------------------------------------------- PRs */

/**
 * The loop on a pull request: the one whose ticket in flight it closes, or
 * whose ticket its branch names (`rafa/612-…`), which is all a Linear or Jira
 * project has (`linked` false: the numbers a PR closes there are GitHub
 * issues, not its tickets). Null when no loop is on it now.
 */
export function loopOfPull(pull: Pick<PullRowView, "number" | "head" | "closes" | "repo">, tickets: readonly TicketRow[], linked: boolean): string | null {
  const flying = tickets.filter((ticket) => ticket.loop !== null);
  const ticket =
    (linked ? flying.find((row) => (row.pull?.pr === pull.number && row.pull.repo === pull.repo) || pull.closes.includes(row.number)) : undefined) ??
    // The slug is optional, as it is to the harness.
    flying.find((row) => `${pull.head}-`.startsWith(`${row.loop}/${row.number}-`));
  return ticket?.loop ?? null;
}

export const PULL_GROUPS = ["failing", "review", "ready", "testing", "unchecked", "drafts"] as const;
export type PullGroup = (typeof PULL_GROUPS)[number];

export const PULL_GROUP_WORD: Record<PullGroup, string> = {
  failing: "Failing",
  review: "Needs review",
  ready: "Ready to merge",
  testing: "Testing",
  unchecked: "No checks",
  drafts: "Drafts",
};

/**
 * What a PR waits on. Green checks make it ready only once its review allows
 * it: a PR with changes requested, or a required review not yet given, needs
 * review instead. A PR with no checks reported is not testing.
 */
export function pullGroupOf(pull: Pick<PullRowView, "state" | "draft" | "review">): PullGroup {
  if (pull.draft) return "drafts";
  const by: Record<PullState, PullGroup> = {
    failing: "failing",
    green: "ready",
    queued: "ready",
    merged: "ready",
    testing: "testing",
    open: "unchecked",
  };
  const group = by[pull.state];
  if (group === "ready" && pull.state !== "queued" && (pull.review === "changes-requested" || pull.review === "review-required")) return "review";
  return group;
}

/** The open PRs grouped by what they need, each group in `gh`'s order (newest first). */
export function pullGroups(pulls: readonly PullRowView[]): { group: PullGroup; rows: PullRowView[] }[] {
  return PULL_GROUPS.map((group) => ({ group, rows: pulls.filter((pull) => pullGroupOf(pull) === group) })).filter(
    (entry) => entry.rows.length > 0,
  );
}

/** Whether any of a row's fields contains `query` (case-insensitive); an empty query matches every row. */
export function matches(query: string, ...fields: (string | number | null)[]): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return fields.some((field) => field !== null && String(field).toLowerCase().includes(needle));
}

/** A row's age: `4m`, `3h`, `2d`; null when unknown. Coarse on purpose: one unit fits a row. */
export function shortAge(iso: string | null, nowMs: number): string | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
