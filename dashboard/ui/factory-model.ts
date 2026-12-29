/**
 * The factory floor: every project's agents on one page, one square per
 * agent, in a lane per agent type, with each lane's work counted beside it.
 *
 * An agent is in one of six states, and the split is what an operator scans
 * for: WORKING is mid-iteration on a ticket; WAITING is mid-iteration but
 * parked on something outside it (CI, a merge); IDLE is alive with nothing to
 * take; PAUSED was paused by the operator; BLOCKED has stopped on a problem
 * someone has to look at; DOWN is not running at all.
 *
 * A lane's tasks are still read, cell by cell, so its counts say how much
 * work waits for those agents: QUEUED, WORKING, WAITING (stuck, on a person,
 * or held by a loop that is not moving) and SHIPPED (merged in the last day).
 *
 * Pure, so the lanes can be tested without a DOM or a server.
 */
import type { DashboardLoop, DashboardOverview, FrontierRead, LoopRole } from "../contracts";
import { since } from "./backlog-model";
import { hrefOn, kindOn, refOn } from "./issue-link";
import { pullHref } from "./repositories";
import { readTickets, type Ticket, type Tickets } from "./ticket-read";

export const CELL_STATES = ["queued", "working", "waiting", "shipped"] as const;
export type CellState = (typeof CELL_STATES)[number];

export interface Cell {
  /** Unique across the page: the project, the lane and the task. */
  key: string;
  project: string;
  number: number | null;
  title: string;
  state: CellState;
  /** Why it is in that state, for the hover text. */
  why: string;
  url: string | null;
}

export const AGENT_STATES = ["working", "waiting", "idle", "paused", "blocked", "down"] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export interface AgentCell {
  /** Unique across the page: the project and the loop. */
  key: string;
  project: string;
  loop: string;
  state: AgentState;
  /** What it is doing, line by line: the accessible name of its mark. */
  lines: string[];
  /** The same, in parts, for the hover card. */
  hover: AgentHover;
  /** The loop's own page. */
  href: string;
}

/** An agent's hover card: what it is on, its last event and why it stopped, each absent when it has none. */
export interface AgentHover {
  role: LoopRole;
  /** The ticket's number as its project's tracker writes it, and its title when the loop knows it. */
  ticket: string | null;
  case: string | null;
  phase: string | null;
  last: string | null;
  /** How long since the last event, as `since` says it ("12m"). */
  age: string | null;
  stop: string | null;
}

export interface Lane {
  role: LoopRole;
  agents: number;
  running: number;
  /** One per agent of this type, across every project. */
  agentCells: AgentCell[];
  /** The lane's tasks, for its counts. */
  cells: Cell[];
}

export interface Floor {
  lanes: Lane[];
  tasks: number;
  active: number;
  shipped: number;
  agents: number;
}

/**
 * How a project's overview read stands. `read` is any overview in hand, one
 * kept from before a failed poll included; `failed` is a project that never
 * answered, with the reason, so it is not drawn as one still loading (#638).
 */
export type ReadOutcome = { state: "loading" } | { state: "read" } | { state: "failed"; message: string };

/**
 * One project's read: its overview, null when the page holds none (`outcome`
 * says whether it is still loading or failed), and its full frontier (#67),
 * which the overview leaves the tree and the PRs out of: null until that read
 * lands, drawn as a project with no frontier.
 */
export interface ProjectRead {
  id: string;
  outcome: ReadOutcome;
  dashboard: DashboardOverview | null;
  frontier: FrontierRead | null;
  /**
   * What became of the frontier read, which `outcome` does not cover: a null
   * `frontier` alone cannot tell a project that has none from one still unread.
   * Absent, nobody asked, and it counts as read.
   */
  tickets?: ReadOutcome;
}

/** How far back a merge still counts as shipped on the floor. */
export const SHIPPED_WINDOW_MS = 24 * 3_600_000;

/**
 * The lanes in the order work flows through them: a ticket is triaged, then
 * coded into a PR, the PR is tended until it merges, and a red build after it
 * is the CI doctor's. The clerk's lane is last because its work leaves the
 * flow: it files Slack reports into Jira, which no other lane reads. The
 * verifier's comes after it because its work starts where every other lane's
 * ends: it follows a merged pull request into production.
 */
const ROLE_ORDER: readonly LoopRole[] = ["triager", "coder", "reviewer", "pr-medic", "ci-doctor", "clerk", "verifier", "sentinel"];

/**
 * A loop is working when its supervisor is alive AND it is mid-iteration. A
 * live loop between tickets still carries its last issue number, so the issue
 * alone would call every idle loop busy; `loopStatus` is what the sidebar's
 * running/idle reads.
 */
export const isRunning = (loop: DashboardLoop): boolean => loop.supervisor === "alive" && loop.loopStatus === "running";

/** The words for an agent's state, as the hover text and the legend say them. */
export const AGENT_WORD: Record<AgentState, string> = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
  paused: "paused",
  blocked: "blocked",
  down: "down",
};

/**
 * One agent's state. Down first: a dead supervisor's last record says nothing
 * about now. A wait inside an iteration is named by its event (`pr-wait`,
 * `ci-wait`), which is how the supervisor marks handing the clock to CI.
 */
export function agentState(
  loop: Pick<DashboardLoop, "supervisor" | "stage" | "loopStatus"> & { lastEvent: { name: string } | null },
): AgentState {
  if (loop.supervisor !== "alive" || loop.stage === "stopped") return "down";
  if (["stale", "orphaned", "completed", "unknown"].includes(loop.loopStatus)) return "down";
  if (["blocked", "failed", "interrupted"].includes(loop.loopStatus)) return "blocked";
  if (loop.stage === "paused") return "paused";
  if (loop.loopStatus === "running") return loop.lastEvent?.name.endsWith("-wait") ? "waiting" : "working";
  return "idle";
}

/** `tracker`: the loop's own project's, not the page's: the floor draws several projects at once. */
export function agentCell(id: string, loop: DashboardLoop, tracker: DashboardOverview["tracker"], nowMs: number): AgentCell {
  const state = agentState(loop);
  const busy = state === "working" || state === "waiting" || state === "blocked";
  const age = loop.lastEvent === null ? null : since(loop.lastEvent.at, nowMs);
  const hover: AgentHover = {
    role: loop.role,
    ticket: busy && loop.issue !== null ? `${refOn(tracker, loop.issue)}${loop.issueTitle ? ` ${loop.issueTitle}` : ""}` : null,
    case: busy && loop.case !== null ? loop.case.subject : null,
    phase: state === "working" ? loop.phase : null,
    last: loop.lastEvent === null ? null : (loop.lastEvent.detail ?? loop.lastEvent.name),
    age,
    stop: (state === "blocked" || state === "down") && loop.stopReason !== null ? loop.stopReason.why : null,
  };
  const lines = [`${loop.loop} · ${id}`, AGENT_WORD[state]];
  if (hover.ticket !== null) lines.push(hover.ticket);
  if (hover.case !== null) lines.push(`case: ${hover.case}`);
  if (hover.phase !== null) lines.push(`phase: ${hover.phase}`);
  if (hover.last !== null) lines.push(`last: ${hover.last}${age === null ? "" : ` (${age} ago)`}`);
  if (hover.stop !== null) lines.push(hover.stop);
  return {
    key: `${id}:${loop.loop}`,
    project: id,
    loop: loop.loop,
    state,
    lines,
    hover,
    href: `/p/${encodeURIComponent(id)}/loops/${encodeURIComponent(loop.loop)}`,
  };
}

const STATE_ORDER: Record<CellState, number> = { working: 0, waiting: 1, queued: 2, shipped: 3 };

/** One project's tickets, judged by its own tracker and roster: the floor draws several projects at once. */
export const projectTickets = ({ dashboard, frontier }: Pick<ProjectRead, "dashboard" | "frontier">, nowMs: number): Tickets =>
  readTickets(frontier, {
    tracker: dashboard === null ? null : kindOn(dashboard.tracker),
    loops: dashboard?.loops ?? null,
    nowMs,
  });

/** What is happening to an open ticket, and why. `working` holds the loops that are mid-iteration. */
function coderState({ state, stuck, human, claim, running, treeDetail }: Ticket, working: ReadonlySet<string>): Pick<Cell, "state" | "why"> {
  const loop = claim?.loop ?? null;
  if (state === "in-flight" && loop !== null && working.has(loop)) return { state: "working", why: `${loop} is working it` };
  if (stuck) return { state: "waiting", why: `stuck (${stuck})` };
  if (human) return { state: "waiting", why: "waits on you" };
  if (state === "in-flight") {
    if (loop === null) return { state: "waiting", why: `claimed by ${treeDetail ?? "someone"}` };
    return { state: "waiting", why: running ? `claimed by ${loop}, which is between iterations` : `claimed by ${loop}, whose loop is not running` };
  }
  return { state: "queued", why: state === "blocked" ? "blocked behind another ticket" : state === "occupied" ? "waits behind a pick" : "not started" };
}

function coderCells(id: string, dashboard: DashboardOverview, frontier: FrontierRead | null, repoUrl: string | null, nowMs: number): Cell[] {
  if (!frontier?.view) return [];
  const tickets = projectTickets({ dashboard, frontier }, nowMs);
  const working = new Set(dashboard.loops.filter(isRunning).map((loop) => loop.loop));
  const cells = new Map<number, Cell>();
  for (const ticket of tickets.open) {
    // A spec is no coder's work, and the lane never counted what only the flat lists name.
    if (ticket.place !== "ticket") continue;
    const { number, title } = ticket;
    cells.set(number, { key: `${id}:coder:${number}`, project: id, number, title, ...coderState(ticket, working), url: hrefOn(dashboard.tracker, repoUrl, number) });
  }
  // Shipped is read from the merged PRs, not the tree: the tree keeps closed
  // tickets only while their spec is open, and a day's merges outlive that.
  for (const pull of tickets.merged) {
    if (pull.mergedAt === null) continue;
    if (nowMs - Date.parse(pull.mergedAt) > SHIPPED_WINDOW_MS || cells.has(pull.issue)) continue;
    const closed = tickets.closed(pull.issue);
    cells.set(pull.issue, {
      key: `${id}:coder:${pull.issue}`,
      project: id,
      number: pull.issue,
      title: (closed?.place === "ticket" && closed.title) || `PR #${pull.pr}`,
      state: "shipped",
      why: `merged in PR #${pull.pr}`,
      url: pullHref(repoUrl, pull.pr, pull.repo, frontier.repos ?? []),
    });
  }
  return [...cells.values()];
}

/** The triager's queue is counts, not tickets: one unnamed cell per ticket in each bucket. */
function triagerCells(id: string, dashboard: DashboardOverview): Cell[] {
  const triage = dashboard.frontier?.view?.triage;
  if (!triage) return [];
  return Object.entries(triage).flatMap(([bucket, count]) =>
    Array.from({ length: count }, (_, index) => ({
      key: `${id}:triager:${bucket}:${index}`,
      project: id,
      number: null,
      title: `${bucket} queue`,
      state: "queued" as const,
      why: `waiting in the ${bucket} queue`,
      url: null,
    })),
  );
}

/** What each running loop holds right now, in its own lane. */
function heldCells(id: string, { loops, tracker }: DashboardOverview, repoUrl: string | null): Cell[] {
  return loops.flatMap((loop): Cell[] => {
    if (loop.role === "coder" || !isRunning(loop)) return [];
    if (loop.case !== null) {
      return [{
        key: `${id}:${loop.role}:case:${loop.case.key}`,
        project: id,
        number: loop.case.issue,
        title: loop.case.subject,
        state: "working",
        why: `${loop.loop} is on this ${loop.case.kind} case`,
        url: loop.case.issue === null ? null : hrefOn(tracker, repoUrl, loop.case.issue),
      }];
    }
    if (loop.issue === null) return [];
    return [{
      key: `${id}:${loop.role}:${loop.issue}`,
      project: id,
      number: loop.issue,
      title: loop.issueTitle ?? `#${loop.issue}`,
      state: "working",
      why: `${loop.loop} is working it`,
      url: hrefOn(tracker, repoUrl, loop.issue),
    }];
  });
}

/**
 * Every project's cells, laned by agent type. A lane shows when any project
 * runs an agent of that type or has work for one. Within a lane the cells of
 * all projects share one grid, each project's in issue order, so a cell stays
 * where it is while its state changes under it.
 */
export function factoryFloor(projects: readonly ProjectRead[], nowMs: number): Floor {
  const lanes = new Map<LoopRole, Lane>(
    ROLE_ORDER.map((role) => [role, { role, agents: 0, running: 0, agentCells: [], cells: [] }]),
  );
  for (const { id, dashboard, frontier } of projects) {
    if (dashboard === null) continue;
    const repoUrl = dashboard.loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null;
    for (const loop of dashboard.loops) {
      const lane = lanes.get(loop.role)!;
      lane.agents += 1;
      lane.agentCells.push(agentCell(id, loop, dashboard.tracker, nowMs));
      if (isRunning(loop)) lane.running += 1;
    }
    const byNumber = (a: Cell, b: Cell) =>
      (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER) || STATE_ORDER[a.state] - STATE_ORDER[b.state];
    lanes.get("coder")!.cells.push(...coderCells(id, dashboard, frontier, repoUrl, nowMs).sort(byNumber));
    const held = heldCells(id, dashboard, repoUrl);
    const triager = lanes.get("triager")!;
    triager.cells.push(...held.filter((cell) => cell.key.startsWith(`${id}:triager:`)), ...triagerCells(id, dashboard));
    for (const role of ["ci-doctor", "pr-medic"] as const) {
      lanes.get(role)!.cells.push(...held.filter((cell) => cell.key.startsWith(`${id}:${role}:`)));
    }
  }
  const shown = [...lanes.values()].filter((lane) => lane.agents > 0 || lane.cells.length > 0);
  const cells = shown.flatMap((lane) => lane.cells);
  return {
    lanes: shown,
    tasks: cells.length,
    active: cells.filter((cell) => cell.state === "working").length,
    shipped: cells.filter((cell) => cell.state === "shipped").length,
    agents: shown.reduce((sum, lane) => sum + lane.agents, 0),
  };
}
