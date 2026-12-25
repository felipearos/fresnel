/**
 * The rules of the phone's Agents view (#1025): every agent of every project
 * in one list, grouped by state, by project or by role. Each agent's line is
 * built once, from the same summaries as the desktop views, and only then
 * grouped, so no grouping can disagree with another about an agent.
 *
 * React-free, so the rules can be tested without a DOM or a server. The root
 * typecheck reads this file without JSX, so it cannot take even a type from a
 * component: a project's and a role's name is the component's to write.
 */
import { type AgentState, factoryFloor, type Lane, type ProjectRead, type ReadOutcome } from "./factory-model";
import { stoppedMs } from "./floor-phone-model";
import { type AgentLine, byAgentOrder, type ProjectSummary, projectSummaries } from "./factory-views-model";

/* ------------------------------------------------------------------- views */

/** The desktop's views, by the names on their tabs. */
export const WIDE_VIEWS = [
  ["overview", "Overview"],
  ["inbox", "Inbox"],
  ["matrix", "Matrix"],
  ["pipeline", "Pipeline"],
  ["timeline", "Timeline"],
  ["lanes", "Lanes"],
] as const;
export type WideView = (typeof WIDE_VIEWS)[number][0];

export type PhoneView = "overview" | "agents" | "pipeline" | "timeline";

export const PHONE_VIEWS: readonly (readonly [PhoneView, string])[] = [
  ["overview", "Overview"],
  ["agents", "Agents"],
  ["pipeline", "Pipeline"],
  ["timeline", "Timeline"],
];

/**
 * The phone's view for the one the page remembers. The desktop remembers its
 * own views in the same place, so each of those opens the phone view that
 * holds what it showed.
 */
export function phoneView(remembered: string): PhoneView {
  if (remembered === "matrix" || remembered === "lanes") return "agents";
  return PHONE_VIEWS.find(([id]) => id === remembered)?.[0] ?? "overview";
}

/** The desktop's view for the one the page remembers: a phone's Agents, which it does not have, opens the Matrix. */
export function wideView(remembered: string): WideView {
  if (remembered === "agents") return "matrix";
  return WIDE_VIEWS.find(([id]) => id === remembered)?.[0] ?? "overview";
}

/* ------------------------------------------------------------------ groups */

export type Grouping = "state" | "project" | "role";

export const GROUPINGS: readonly (readonly [Grouping, string])[] = [
  ["state", "State"],
  ["project", "Project"],
  ["role", "Role"],
];

export const isGrouping = (value: string): value is Grouping => GROUPINGS.some(([id]) => id === value);

export interface AgentGroup {
  /** `state:stopped`, `project:<id>`, `role:<role>`: stable, since a fold is remembered under it. */
  id: string;
  /** The state's name, the project's id or the role. */
  key: string;
  /** Null for a project and a role, whose names the component knows. */
  title: string | null;
  summary: string | null;
  agents: AgentLine[];
  startsOpen: boolean;
  /** The project's read; a group of agents from several projects holds only what was read. */
  outcome: ReadOutcome;
}

const WORD: Record<AgentState, string> = {
  blocked: "Stopped",
  working: "Working",
  waiting: "Waiting",
  idle: "Idle",
  paused: "Paused",
  down: "Down",
};

/** An agent's own state as a row says it: a paused agent says so, though it sits in the Idle group. */
export const agentWord = ({ state }: Pick<AgentLine, "state">): string => WORD[state];

type Order = (a: AgentLine, b: AgentLine) => number;

const byName: Order = (a, b) => a.project.localeCompare(b.project) || a.loop.localeCompare(b.loop);

/** As the Overview's Needs you orders the same agents. */
const longestFirst: Order = (a, b) => stoppedMs(a.lastAt) - stoppedMs(b.lastAt) || byName(a, b);
/** 0 for a time nobody can read, which sorts last. */
const lastMs = ({ lastAt }: AgentLine): number => Date.parse(lastAt ?? "") || 0;
const freshestFirst: Order = (a, b) => lastMs(b) - lastMs(a) || byName(a, b);

export type StateGroup = "stopped" | "working" | "waiting" | "idle" | "down";

/** The id of a group by state, for a counter that opens one. */
export const stateGroupId = (group: StateGroup): string => `state:${group}`;

/** The groups by state, in order; idle takes the paused, as `attention` groups them. */
const STATE_GROUPS: readonly { key: StateGroup; title: string; states: readonly AgentState[]; order: Order; startsOpen: boolean }[] = [
  { key: "stopped", title: "Stopped", states: ["blocked"], order: longestFirst, startsOpen: true },
  { key: "working", title: "Working", states: ["working"], order: freshestFirst, startsOpen: true },
  { key: "waiting", title: "Waiting on CI or merge", states: ["waiting"], order: freshestFirst, startsOpen: false },
  { key: "idle", title: "Idle", states: ["idle", "paused"], order: byName, startsOpen: false },
  { key: "down", title: "Down", states: ["down"], order: byName, startsOpen: false },
];

function stateGroups(agents: readonly AgentLine[]): AgentGroup[] {
  return STATE_GROUPS.map(({ key, title, states, order, startsOpen }): AgentGroup => ({
    id: stateGroupId(key),
    key,
    title,
    summary: null,
    agents: agents.filter(({ state }) => states.includes(state)).sort(order),
    startsOpen,
    outcome: { state: "read" },
  })).filter((group) => group.agents.length > 0);
}

/** Only what needs the operator opens a project or a role by itself. */
const holdsStopped = (agents: readonly AgentLine[]): boolean => agents.some(({ state }) => state === "blocked");

/** A project that was not read says so: "No agents" would be a zero nobody checked. */
function projectLine({ outcome, busy, agents }: ProjectSummary): string {
  if (outcome.state === "loading") return "Reading…";
  if (outcome.state === "failed") return "Could not be read";
  return agents.length === 0 ? "No agents" : `${busy} of ${agents.length} working`;
}

const projectGroup = (project: ProjectSummary): AgentGroup => ({
  id: `project:${project.id}`,
  key: project.id,
  title: null,
  summary: projectLine(project),
  agents: project.agents,
  startsOpen: holdsStopped(project.agents),
  outcome: project.outcome,
});

/** Its agents are counted from their own lines, as a project's are: the lane's own figure takes a paused one for working. */
function laneLine({ cells }: Lane, agents: readonly AgentLine[]): string {
  const busy = agents.filter(({ state }) => state === "working" || state === "waiting").length;
  const queued = cells.filter(({ state }) => state === "queued").length;
  const inWork = cells.filter(({ state }) => state === "working").length;
  return [
    `${busy} of ${agents.length} working`,
    ...(queued > 0 ? [`${queued} queued`] : []),
    ...(inWork > 0 ? [`${inWork} in work`] : []),
  ].join(" · ");
}

function roleGroups(lanes: readonly Lane[], agents: readonly AgentLine[]): AgentGroup[] {
  const lines = new Map(agents.map((agent) => [agent.key, agent]));
  return lanes
    // A lane also shows for its tasks alone; this list is of agents.
    .filter((lane) => lane.agents > 0)
    .map((lane) => {
      const own = lane.agentCells
        .flatMap(({ key }) => lines.get(key) ?? [])
        .sort((a, b) => byAgentOrder(a, b) || a.project.localeCompare(b.project));
      return {
        id: `role:${lane.role}`,
        key: lane.role,
        title: null,
        summary: laneLine(lane, own),
        agents: own,
        startsOpen: holdsStopped(own),
        outcome: { state: "read" },
      };
    });
}

/** Every agent of the reads, each in exactly one group. */
export function agentGroups(reads: readonly ProjectRead[], grouping: Grouping, nowMs: number): AgentGroup[] {
  const { live, dormant } = projectSummaries(reads, nowMs);
  const projects = [...live, ...dormant];
  if (grouping === "project") return projects.map(projectGroup);
  const agents = projects.flatMap((project) => project.agents);
  return grouping === "state" ? stateGroups(agents) : roleGroups(factoryFloor(reads, nowMs).lanes, agents);
}
