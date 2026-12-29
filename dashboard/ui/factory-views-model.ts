/**
 * The other ways to read the factory floor: by project, by what needs the
 * operator, by where each ticket stands, and over time. The lanes in
 * `factory-model.ts` answer "how is each kind of agent doing"; these answer
 * "which project is moving, who is on what, and is anything waiting on me".
 *
 * Every view is built from the same per-project snapshots the lanes read, so
 * no view can disagree with another about an agent's state: they all go
 * through `agentState` and `agentCell`.
 *
 * Pure, so the views can be tested without a DOM or a server.
 */
import type { DashboardLoop, FrontierTreeNode, LoopRole, Phase, PullCap, PullState, PullStatusView, TicketLabelEventView, TicketTrailView } from "../contracts";
import { duration } from "./backlog-model";
import { HUMAN_WHY, type NextActor, type TicketActor, ticketActors, yours } from "./blocked-model";
import { capHeld, capOf } from "./cap-model";
import {
  AGENT_STATES,
  AGENT_WORD,
  type AgentCell,
  type AgentState,
  agentCell,
  CELL_STATES,
  type CellState,
  factoryFloor,
  type ProjectRead,
  type ReadOutcome,
  SHIPPED_WINDOW_MS,
} from "./factory-model";
import { hrefOn, issueHref, pullsNameTickets } from "./issue-link";
import { pullHref } from "./repositories";

/** An agent with what it is doing spelled out, for the views that write it instead of hovering it. */
export interface AgentLine extends AgentCell {
  role: LoopRole;
  issue: number | null;
  /** The ticket's title, or the ci-doctor's case subject. */
  title: string | null;
  issueUrl: string | null;
  phase: Phase | null;
  /** A few words: the phase, "PR wait", "between tickets", why it stopped. */
  doing: string;
  /** When it last did anything, as the loop record says. */
  lastAt: string | null;
}

/** Busy agents first, then the ones that are up but quiet, then the dead. */
const AGENT_ORDER: Record<AgentState, number> = { blocked: 0, working: 1, waiting: 2, paused: 3, idle: 4, down: 5 };

/** The supervisor's wait events, as an operator would say them. */
const WAIT_WORD: Record<string, string> = { "pr-wait": "PR wait", "ci-wait": "CI wait", "merge-wait": "merge wait" };

function doing(loop: DashboardLoop, state: AgentState, cap: PullCap | undefined): string {
  if (state === "working") return loop.phase ?? "working";
  if (state === "waiting") {
    const name = loop.lastEvent?.name ?? "";
    return WAIT_WORD[name] ?? name.replace(/-wait$/, " wait");
  }
  if (state === "paused") return "paused";
  if (state === "blocked") return loop.stopReason?.why ?? loop.loopStatus;
  if (state === "idle") return capHeld(loop, cap) ?? (loop.lastEvent?.name === "frontier-wait" ? "nothing to take" : "between tickets");
  if (loop.stopReason !== null) return loop.stopReason.kind;
  return loop.supervisor === "alive" ? loop.loopStatus : "not running";
}

/** `cap`: the project's open pull requests against its cap, which is what an idle coder may be held by (#928). */
export function agentLine(id: string, loop: DashboardLoop, nowMs: number, cap?: PullCap): AgentLine {
  const cell = agentCell(id, loop, nowMs);
  // A live loop between tickets keeps its last issue number; only a busy one is on it.
  const busy = cell.state === "working" || cell.state === "waiting" || cell.state === "blocked";
  const issue = busy ? (loop.case?.issue ?? loop.issue) : null;
  const title = busy ? (loop.case?.subject ?? loop.issueTitle) : null;
  return {
    ...cell,
    role: loop.role,
    issue,
    title,
    issueUrl: issue === null ? null : issueHref(loop.repoUrl, issue),
    phase: cell.state === "working" ? loop.phase : null,
    doing: doing(loop, cell.state, cap),
    lastAt: loop.lastEvent?.at ?? loop.heartbeat,
  };
}

export const byAgentOrder = (a: AgentLine, b: AgentLine): number =>
  AGENT_ORDER[a.state] - AGENT_ORDER[b.state] || a.loop.localeCompare(b.loop);

/** A short age for a chip: `4m`, `2h 5m`, `<1m`; null when unknown. */
export function age(iso: string | null, nowMs: number): string | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return nowMs - at < 60_000 ? "<1m" : duration(nowMs - at);
}

/* ---------------------------------------------------------------- projects */

export interface ProjectSummary {
  id: string;
  /** Copied from the project's read, so a card can tell a first read still pending from one that failed, and say why. */
  outcome: ReadOutcome;
  agents: AgentLine[];
  /** How many agents are in each state. */
  states: Record<AgentState, number>;
  /** The project's tickets by what is happening to them, as the lanes count them. */
  tickets: Record<CellState, number>;
  /** Working or waiting: mid-iteration. */
  busy: number;
  /** Any agent whose supervisor is up. A project with none is dormant and folds away. */
  live: boolean;
}

const zero = <K extends string>(keys: readonly K[]): Record<K, number> =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;

export function projectSummary(read: ProjectRead, nowMs: number): ProjectSummary {
  const { id, dashboard, outcome } = read;
  const agents = (dashboard?.loops ?? []).map((loop) => agentLine(id, loop, nowMs, capOf(read.frontier))).sort(byAgentOrder);
  const states = zero(AGENT_STATES);
  for (const agent of agents) states[agent.state] += 1;
  const tickets = zero(CELL_STATES);
  // The lanes already decide each ticket's state; one project's floor is its tickets.
  for (const lane of factoryFloor([read], nowMs).lanes) for (const cell of lane.cells) tickets[cell.state] += 1;
  return {
    id,
    outcome,
    agents,
    states,
    tickets,
    busy: states.working + states.waiting,
    live: agents.some((agent) => agent.state !== "down"),
  };
}

/**
 * Every project, the live ones first by how much is moving, then the dormant
 * ones. A project the page holds no overview of, still loading or failed,
 * counts as live: nothing says it is dormant, and folding it away would hide
 * a busy project behind a slow read, or the failure itself.
 */
export function projectSummaries(reads: readonly ProjectRead[], nowMs: number): { live: ProjectSummary[]; dormant: ProjectSummary[] } {
  const all = reads.map((read) => projectSummary(read, nowMs));
  const rank = (project: ProjectSummary) => [
    project.states.blocked,
    project.busy,
    project.agents.length - project.states.down,
    project.tickets.queued,
  ];
  const order = (a: ProjectSummary, b: ProjectSummary) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let index = 0; index < ra.length; index += 1) if (ra[index] !== rb[index]) return rb[index]! - ra[index]!;
    return a.id.localeCompare(b.id);
  };
  return {
    live: all.filter((project) => project.live || project.outcome.state !== "read").sort(order),
    dormant: all.filter((project) => !project.live && project.outcome.state === "read").sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/* ---------------------------------------------------------------- attention */

export const ATTENTION_GROUPS = ["needs-you", "moving", "waiting", "idle", "down"] as const;
export type AttentionGroup = (typeof ATTENTION_GROUPS)[number];

export interface AttentionItem {
  key: string;
  project: string;
  loop: string;
  state: AgentState;
  /** The ticket, when there is one. */
  issue: number | null;
  title: string;
  /** Why it is in its group, in a few words. */
  why: string;
  /** The loop page. */
  href: string;
  at: string | null;
}

const walk = (nodes: readonly FrontierTreeNode[]): FrontierTreeNode[] =>
  nodes.flatMap((node) => [node, ...walk(node.children)]);

/**
 * Tickets that wait on the operator in one project, for one reason. They are
 * counted, not listed one per line: a project with thirty untriaged reports
 * is one thing to do (run a triager, or triage them), not thirty.
 */
export interface TicketAsk {
  key: string;
  project: string;
  why: string;
  /** `detail` is the ticket's own reason; null for one that waits on a person by its labels, where `why` already says it. */
  tickets: { number: number; title: string; url: string | null; detail: string | null }[];
  /** The project's backlog, where these are worked. */
  href: string;
}

const MIGRATION_ASK = "needs a migration";
const STUCK_ASK = "stuck on a blocked label";
const PARK_ASK = "park ran out";
const PULL_ASK = "a pull request needs a person";
const ASSIGNED_ASK = "assigned to you";

/** The order the reasons are listed in: the ones only a person can clear first. */
const ASK_ORDER = [
  HUMAN_WHY["ready-for-human"],
  HUMAN_WHY["needs-info"],
  HUMAN_WHY["no-repository"],
  MIGRATION_ASK,
  STUCK_ASK,
  ASSIGNED_ASK,
  PULL_ASK,
  PARK_ASK,
  HUMAN_WHY.untriaged,
];

/** Where a reason stands in that order, for a list that mixes the asks of several projects. */
export const askRank = (why: string): number => ASK_ORDER.indexOf(why);

/**
 * Who acts next on every open ticket of one project; empty until both of its
 * reads are in. Its PRs count only where the tickets are GitHub issues: they
 * are tied to tickets by GitHub's closing references, whose numbers are not a
 * Linear or Jira project's tickets.
 */
export function projectActors({ dashboard, frontier }: ProjectRead, nowMs: number): Map<number, TicketActor> {
  const view = frontier?.view ?? null;
  if (dashboard === null || view === null) return new Map();
  return ticketActors(view, pullsNameTickets(dashboard.tracker) ? frontier?.prs : null, dashboard.loops, nowMs, frontier?.tickets);
}

/** The group a ticket of the operator's is asked under; null for a held one, which asks nothing. */
function askWhy({ actor, human, reason }: TicketActor & { actor: NextActor }): string | null {
  if (actor.because === "human") return human === null || human === "held" ? null : HUMAN_WHY[human];
  if (actor.because === "park") return PARK_ASK;
  if (actor.because === "pull") return PULL_ASK;
  if (actor.because === "assigned") return ASSIGNED_ASK;
  return reason?.kind === "migration" ? MIGRATION_ASK : STUCK_ASK;
}

/**
 * Every ticket that waits on the operator, grouped by project and reason: the
 * same tickets as the Backlog's For you and the side panel's Needs you (#942),
 * less the held ones. A held ticket is the operator's own decision, already
 * made, so it asks nothing.
 */
export function ticketAsks(reads: readonly ProjectRead[], nowMs: number): TicketAsk[] {
  const asks: TicketAsk[] = [];
  for (const read of reads) {
    const { id, dashboard } = read;
    const repoUrl = dashboard?.loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null;
    const byWhy = new Map<string, TicketAsk>();
    for (const ticket of yours(projectActors(read, nowMs))) {
      const why = askWhy(ticket);
      if (why === null) continue;
      const ask = byWhy.get(why) ?? { key: `${id}:${why}`, project: id, why, tickets: [], href: `/p/${encodeURIComponent(id)}/backlog` };
      const detail = ticket.actor.because === "human" ? ticket.detail : ticket.actor.line;
      ask.tickets.push({ number: ticket.number, title: ticket.title, url: issueHref(repoUrl, ticket.number), detail });
      byWhy.set(why, ask);
    }
    asks.push(...[...byWhy.values()].sort((x, y) => askRank(x.why) - askRank(y.why)));
  }
  return asks;
}

/**
 * Every agent on the floor, sorted by what the operator should do about it.
 * NEEDS YOU is a blocked agent; one that is merely down is not, since an
 * operator stop and a finished run read down too. The tickets that wait on a
 * person are `ticketAsks`, beside it.
 */
export function attention(reads: readonly ProjectRead[], nowMs: number): Record<AttentionGroup, AttentionItem[]> {
  const groups = Object.fromEntries(ATTENTION_GROUPS.map((group) => [group, [] as AttentionItem[]])) as Record<
    AttentionGroup,
    AttentionItem[]
  >;
  const GROUP_OF: Record<AgentState, AttentionGroup> = {
    blocked: "needs-you",
    working: "moving",
    waiting: "waiting",
    paused: "idle",
    idle: "idle",
    down: "down",
  };
  for (const { id, dashboard, frontier } of reads) {
    if (dashboard === null) continue;
    for (const loop of dashboard.loops) {
      const agent = agentLine(id, loop, nowMs, capOf(frontier));
      groups[GROUP_OF[agent.state]].push({
        key: agent.key,
        project: id,
        loop: agent.loop,
        state: agent.state,
        issue: agent.issue,
        title: agent.title ?? "",
        why: agent.doing,
        href: agent.href,
        at: agent.lastAt,
      });
    }
  }
  // Freshest activity first among the moving; everything else by project, then loop.
  const fresh = (a: AttentionItem, b: AttentionItem) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0);
  const named = (a: AttentionItem, b: AttentionItem) =>
    a.project.localeCompare(b.project) || a.loop.localeCompare(b.loop);
  for (const group of ATTENTION_GROUPS) groups[group].sort(group === "moving" || group === "waiting" ? fresh : named);
  return groups;
}

/* ---------------------------------------------------------------- pipeline */

export const STAGE_COLUMNS = ["queued", "coding", "review", "shipped"] as const;
export type StageColumn = (typeof STAGE_COLUMNS)[number];

export interface TicketChip {
  key: string;
  number: number;
  title: string;
  url: string | null;
  /** The agent on it, when one holds it. */
  agent: { loop: string; state: AgentState; href: string } | null;
  /** Its pull request, once there is one. `known` is whether its labels were read: without them it may be a medic's. */
  pr: { number: number; state: PullState; url: string | null; known: boolean } | null;
  /** Why a queued ticket is not moving: blocked, stuck, on a person. Null when it is simply next. */
  held: string | null;
  /** The kind of hold, so the queue can group its held tickets; null when it is simply next. */
  heldKind: HeldKind | null;
  /** When its PR merged, for a shipped ticket; null otherwise. */
  shippedAt: string | null;
  /** How a claimed ticket has gone since its claim; null when it is not in flight or nothing was read. */
  trail: ChipTrail | null;
  /** Who acts next on it (`whoActs`); null when nothing needs saying, and for a shipped ticket. */
  act: NextActor | null;
  /** Its labels; empty when unknown. */
  labels: readonly string[];
  /** How many open tickets wait on it, straight or through another. */
  frees: number;
  /** The open ticket it waits behind, one of the operator's first; null when none is known. */
  behind: { number: number; yours: boolean } | null;
  /** The operator put it aside themselves, so it asks nothing of them. */
  aside: boolean;
}

/** Why a queued ticket waits, in the order the queue groups them: a person first, since only they can move it. */
export const HELD_KINDS = ["human", "stuck", "blocked", "occupied"] as const;
export type HeldKind = (typeof HELD_KINDS)[number];

/** One line of a chip's trail: an iteration a loop ran, or a wait on the ticket's PR. */
export interface TrailStep {
  kind: "iteration" | "ci" | "merge";
  /** The iteration's number on this ticket, from 1; null for a wait. */
  n: number | null;
  /** When it started: the iteration's start, or the wait's end less its length. */
  startedAt: string;
  /** How long it ran, or has run so far. */
  ms: number;
  /** Still running. */
  live: boolean;
  /** A few words: the loop and how it ended, or the wait's outcome and failed checks. */
  label: string;
  tone: "bad" | "good" | "muted";
  /** How it ended, in words: an iteration's end ("retry later") or a wait's outcome ("red"); null while running. */
  ended: string | null;
  /** The failed checks of a red CI wait; empty otherwise. */
  failed: string[];
  /** The failed build's link, for a red CI wait; null otherwise. */
  url: string | null;
}

/** A ticket's trail as the pipeline's tooltip reads it. */
export interface ChipTrail {
  iterations: number;
  /** CI waits that came back red, each sending the PR back to be fixed; null when unknown. */
  bounces: number | null;
  claimedAt: string | null;
  /** Since the claim, or since the first thing the trail holds. */
  ms: number | null;
  /** Total time waiting on CI and on the merge queue. */
  ciMs: number;
  queueMs: number;
  /** The failed build's link when the latest CI wait went red; null once a later one passed. */
  failedBuild: string | null;
  /** The newest TRAIL_STEPS steps, oldest first; `earlier` counts the ones cut. */
  steps: TrailStep[];
  earlier: number;
  /** Every step, oldest first: the drawer draws the whole trail, the tooltip only `steps`. */
  all: TrailStep[];
}

/** How many steps a chip's tooltip lists before it says how many came before. */
export const TRAIL_STEPS = 8;

const ITERATION_END: Record<string, string> = {
  DONE: "done",
  RETRY_LATER: "retry later",
  ALL_BLOCKED: "blocked",
  AWAIT_HOST: "waits on host",
  NEEDS_TRIAGE: "needs triage",
  "no-sigil": "no sigil",
};

const WAIT_WORDS: Record<string, string> = {
  green: "green",
  red: "red",
  cancelled: "cancelled",
  merged: "merged",
  timeout: "timed out",
  queued: "no agent yet",
  conflicting: "conflict",
  "missing-check": "check missing",
  dequeued: "dequeued",
  closed: "PR closed",
  "no-checks": "no checks",
  "head-mismatch": "head moved",
  unreadable: "unreadable",
};

/** The tooltip's reading of a ticket trail: counts, totals and the timeline. */
export function chipTrail(trail: TicketTrailView, nowMs: number): ChipTrail {
  const steps: TrailStep[] = [
    ...trail.iterations.map((iteration, index): TrailStep => {
      const start = Date.parse(iteration.startedAt);
      // Only the newest can still be running: an older one with no end record
      // died without one, and ran at most until the next began.
      const next = trail.iterations[index + 1];
      const live = iteration.endedAt === null && next === undefined;
      const end = iteration.endedAt !== null ? Date.parse(iteration.endedAt) : next === undefined ? nowMs : Date.parse(next.startedAt);
      const how =
        iteration.outcome !== null ? (ITERATION_END[iteration.outcome] ?? iteration.outcome.toLowerCase()) : live ? null : "no end recorded";
      return {
        kind: "iteration",
        n: index + 1,
        startedAt: iteration.startedAt,
        ms: Math.max(0, end - start),
        live,
        label: how === null ? iteration.loop : `${iteration.loop} · ${how}`,
        tone: live || iteration.outcome === "DONE" ? "muted" : "bad",
        ended: how,
        failed: [],
        url: null,
      };
    }),
    ...trail.waits.map((wait): TrailStep => {
      const ms = wait.seconds * 1000;
      const word = WAIT_WORDS[wait.outcome] ?? wait.outcome;
      const failed = wait.failed.length > 0 ? ` · ${wait.failed.join(", ")}` : "";
      return {
        kind: wait.mode,
        n: null,
        startedAt: new Date(Date.parse(wait.endedAt) - ms).toISOString(),
        ms,
        live: false,
        label: `${wait.mode === "ci" ? "CI" : "merge queue"} ${word}${failed}`,
        tone: wait.outcome === "red" || wait.outcome === "conflicting" ? "bad" : wait.outcome === "green" || wait.outcome === "merged" ? "good" : "muted",
        ended: word,
        failed: wait.failed,
        url: wait.failedUrl,
      };
    }),
  ].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const first = trail.claimedAt ?? steps[0]?.startedAt ?? null;
  const lastCi = trail.waits.filter((wait) => wait.mode === "ci").at(-1);
  const total = (mode: "ci" | "merge") => trail.waits.filter((wait) => wait.mode === mode).reduce((sum, wait) => sum + wait.seconds * 1000, 0);
  return {
    iterations: trail.iterations.length,
    bounces: trail.bounces,
    claimedAt: trail.claimedAt,
    ms: first === null ? null : Math.max(0, nowMs - Date.parse(first)),
    ciMs: total("ci"),
    failedBuild: lastCi?.outcome === "red" ? lastCi.failedUrl : null,
    queueMs: total("merge"),
    steps: steps.slice(-TRAIL_STEPS),
    earlier: Math.max(0, steps.length - TRAIL_STEPS),
    all: steps,
  };
}

/**
 * What went wrong on a ticket, in one line, or null when nothing did: the
 * drawer shows it only then. Worst first: nobody on it, then the merge queue
 * giving up on it, then CI sending it back, then tries that ended unfinished.
 */
export function ticketWrong(chip: Pick<TicketChip, "pr" | "agent" | "trail">, nowMs: number): StatusPart | null {
  const all = chip.trail?.all ?? [];
  const issues: StatusPart[] = [];
  const live = all.some((step) => step.live);
  const ends = all.map((step) => Date.parse(step.startedAt) + step.ms);
  const quiet = ends.length > 0 ? nowMs - Math.max(...ends) : 0;
  if (!live && chip.agent === null && quiet > STUCK_QUIET_MS) issues.push({ text: `No agent on it for ${duration(quiet)}`, tone: "bad" });
  const merges = all.filter((step) => step.kind === "merge");
  const timeouts = merges.filter((step) => step.ended === "timed out");
  if (timeouts.length > 0) {
    const longest = Math.max(...timeouts.map((step) => step.ms));
    const dequeued = merges.some((step) => step.ended === "dequeued");
    issues.push({ text: `Queue timed out${timeouts.length > 1 ? ` ${timeouts.length}x` : ""} after ${duration(longest)}${dequeued ? ", dequeued" : ""}`, tone: "warn" });
  }
  const reds = all.filter((step) => step.kind === "ci" && step.ended === "red");
  if (reds.length > 0) {
    const checks = [...new Set(reds.flatMap((step) => step.failed))];
    issues.push({ text: `CI red ${reds.length === 1 ? "once" : `${reds.length}x`}${checks.length > 0 ? ` (${checks.join(", ")})` : ""}`, tone: "bad" });
  }
  const retried = all.filter((step) => step.kind === "iteration" && !step.live && step.ended !== "done").length;
  if (retried > 0 && reds.length === 0) issues.push({ text: `${retried === 1 ? "1 try" : `${retried} tries`} ended unfinished`, tone: "warn" });
  if (issues.length === 0) return null;
  return { text: issues.map((issue) => issue.text).join(" · "), tone: issues.some((issue) => issue.tone === "bad") ? "bad" : "warn" };
}

/** Quiet past which a ticket with no agent reads as left alone. */
const STUCK_QUIET_MS = 2 * 3_600_000;

/** One piece of a card's status line, coloured by how it went. */
export interface StatusPart {
  text: string;
  tone: "bad" | "good" | "warn" | "muted" | "info";
}

const PR_NOW: Record<PullState, StatusPart> = {
  queued: { text: "In the merge queue", tone: "info" },
  testing: { text: "Checks running", tone: "warn" },
  failing: { text: "Checks failing", tone: "bad" },
  green: { text: "Checks green, not queued yet", tone: "good" },
  open: { text: "PR open", tone: "muted" },
  merged: { text: "Merged", tone: "good" },
};

/**
 * Where a ticket's PR stands right now. Read from the PR, not the trail,
 * which only learns of a wait once it has ended.
 */
export function ticketNow(pr: TicketChip["pr"]): StatusPart {
  return pr === null ? { text: "No PR yet", tone: "muted" } : PR_NOW[pr.state];
}

/** What a card says of its ticket: one line, one colour. */
export interface CardStatus extends StatusPart {
  /** Who has to move for it to go on: the operator, or somebody while nobody has it. Null while it moves or waits its turn. */
  needs: "you" | "nobody" | null;
}

/** Whether a ticket's last recorded step ended long ago with nothing running since. Without a trail nobody can say. */
export function leftAlone(chip: Pick<TicketChip, "trail">, nowMs: number): boolean {
  const all = chip.trail?.all ?? [];
  if (all.length === 0 || all.some((step) => step.live)) return false;
  return nowMs - Math.max(...all.map((step) => Date.parse(step.startedAt) + step.ms)) > STUCK_QUIET_MS;
}

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The one line under a card's title. It follows `whoActs`, so a card cannot
 * disagree with the lists of what waits for the operator, and is red only for
 * what stays stopped until a person moves: the operator's own blocked tickets,
 * the ones that hold others up, and the ones nobody has. A ticket a medic or a
 * loop will take by itself never is.
 */
export function cardStatus(chip: Omit<TicketChip, "key" | "url" | "title" | "number">, nowMs: number): CardStatus {
  const { act, pr, agent } = chip;
  const say = (text: string, tone: StatusPart["tone"], needs: CardStatus["needs"] = null): CardStatus => ({ text, tone, needs });
  const now = pr === null ? null : PR_CARD[pr.state];
  /** Who has the PR or the ticket, after how the PR stands when that is the news. */
  const on = (who: string): string => (now !== null && pr!.state === "failing" ? `${now.text}, ${who}` : who);

  if (act !== null) {
    if (act.running === false) return say(on(`${act.name} stopped on it`), "bad", "nobody");
    switch (act.who) {
      case "you": {
        if (chip.aside) return say("Put aside", "muted");
        const text = act.because === "assigned" ? "Assigned to you" : act.because === "human" ? "Needs you" : act.because === "pull" ? "PR needs you" : "Blocked, needs you";
        const stopped = chip.frees > 0 || (act.because !== "assigned" && act.because !== "human");
        return say(chip.frees > 0 ? `${text}, holds up ${chip.frees}` : text, stopped ? "bad" : "warn", "you");
      }
      case "nobody":
        return act.next === undefined ? say(on("nobody on it"), "bad", "nobody") : say(on(`${act.next} is next`), "warn");
      case "medic":
        return act.running === null ? say(on("waits for a medic"), "warn") : say(on(`${act.name} is on it`), pr?.state === "failing" ? "warn" : "info");
      case "doctor":
        return say(`Flaky test, ${act.name} is on it`, "warn");
      case "wait":
        return say(sentence(act.line), "muted");
      case "person":
        return say(`${act.name} has it`, "muted");
      case "loop":
        if (act.running === null) return say(`${act.name} has it`, "muted");
        if (agent?.state === "blocked") return say(`${act.name} waits for you`, "bad", "you");
        if (agent?.state === "paused") return say(`${act.name} is paused`, "warn");
        if (now === null) return say(`${act.name} is working`, "info");
        return pr!.state === "failing" ? say(on(`${act.name} is on it`), "warn") : now;
    }
  }
  if (chip.held !== null) {
    if (chip.behind !== null) return say(`Waits for #${chip.behind.number}${chip.behind.yours ? ", which is yours" : ""}`, "muted");
    return say(chip.heldKind === "occupied" ? "Waits its turn" : sentence(chip.held), "muted");
  }
  if (agent !== null) {
    if (agent.state === "blocked") return say(`${agent.loop} waits for you`, "bad", "you");
    return agent.state === "down" ? say(on(`${agent.loop} stopped on it`), "bad", "nobody") : (now ?? say(`${agent.loop} is working`, "info"));
  }
  if (now === null) return say(chip.trail === null ? "Ready" : "No PR yet", "muted");
  // Neither queued nor testing, and no answer above: green, and left where it is.
  if (pr!.known && (pr!.state === "green" || pr!.state === "open") && leftAlone(chip, nowMs)) return say(`${now.text}, nobody on it`, "bad", "nobody");
  return now;
}

const PR_CARD: Record<PullState, CardStatus> = {
  queued: { text: "In the merge queue", tone: "info", needs: null },
  testing: { text: "Checks running", tone: "muted", needs: null },
  failing: { text: "Checks failing", tone: "warn", needs: null },
  green: { text: "Checks green", tone: "good", needs: null },
  open: { text: "PR open", tone: "muted", needs: null },
  merged: { text: "Merged", tone: "good", needs: null },
};

/** Labels that only repeat what a card's line says: the queue's, the claims' and the triage's own. */
const SAID_LABEL = /^(ready-for-agent|ready-for-human|needs-info|needs-triage|hold)$|-(wip|done|blocked)$|^repo:/;

/** The first label that says what a ticket is about, for its card; null when none does. */
export const cardLabel = (labels: readonly string[]): string | null => labels.find((label) => !SAID_LABEL.test(label)) ?? null;

/** A ticket the Pipeline lists above its table. */
export interface StoppedTicket {
  project: string;
  chip: TicketChip;
}

/**
 * The tickets that stay stopped until a person moves, out of every project:
 * the operator's, and the ones nobody has. The ones holding up most others
 * come first, then the stopped ones before the merely assigned.
 */
export function stoppedTickets(rows: readonly PipelineRow[], nowMs: number): { you: StoppedTicket[]; nobody: StoppedTicket[] } {
  const all = rows.flatMap((row) =>
    STAGE_COLUMNS.filter((column) => column !== "shipped").flatMap((column) =>
      row.columns[column].map((chip) => ({ project: row.id, chip, status: cardStatus(chip, nowMs) })),
    ),
  );
  const of = (needs: "you" | "nobody"): StoppedTicket[] =>
    all
      .filter((entry) => entry.status.needs === needs)
      .sort(
        (a, b) =>
          b.chip.frees - a.chip.frees ||
          Number(b.status.tone === "bad") - Number(a.status.tone === "bad") ||
          a.project.localeCompare(b.project) ||
          a.chip.number - b.chip.number,
      )
      .map(({ project, chip }) => ({ project, chip }));
  return { you: of("you"), nobody: of("nobody") };
}

/** Held out of scope by the plan, or triaged for the operator and then put on `hold` by them. */
const isAside = (ticket: TicketActor | undefined, labels: readonly string[]): boolean =>
  ticket?.human === "held" || (ticket?.actor?.because === "human" && labels.includes("hold"));

export interface PipelineRow {
  id: string;
  columns: Record<StageColumn, TicketChip[]>;
  /** Agents not on any ticket in the row: the idle, the down, and the non-coder roles between cases. */
  bench: AgentLine[];
}

/**
 * Each project's tickets by the stage they stand at. A claimed ticket is in
 * CODING until it has an open pull request, then in REVIEW (the PR, its CI and
 * the merge) until the PR merges; a merge in the last day is SHIPPED. The
 * agent holding a ticket rides on its chip, so the row reads who is pushing
 * what, and an agent on no ticket sits on the bench. On a Linear or Jira
 * project no PR is tied to a ticket, so a claimed one stays in CODING.
 */
export function pipeline(reads: readonly ProjectRead[], nowMs: number): PipelineRow[] {
  const rows: PipelineRow[] = [];
  for (const read of reads) {
    const { id, dashboard, frontier } = read;
    if (dashboard === null) continue;
    // The tree and the PRs are the full frontier's (#67); the overview has neither.
    const view = frontier?.view ?? null;
    const repoUrl = dashboard.loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null;
    // From this project's own read: the floor draws every project, and the page's repositories are one's.
    const pullUrl = (pull: PullStatusView) => pullHref(repoUrl, pull.pr, pull.repo, frontier?.repos ?? []);
    const loops = new Map(dashboard.loops.map((loop) => [loop.loop, loop]));
    // On Linear or Jira a PR closes GitHub numbers, not these tickets, so no card may take one by its number.
    const prs = pullsNameTickets(dashboard.tracker) ? (frontier?.prs ?? []) : [];
    const openPr = new Map(prs.filter((pull) => pull.state !== "merged").map((pull) => [pull.issue, pull]));
    const columns = Object.fromEntries(STAGE_COLUMNS.map((column) => [column, [] as TicketChip[]])) as Record<StageColumn, TicketChip[]>;
    const actors = projectActors(read, nowMs);
    const labelsOf = new Map((frontier?.tickets ?? []).map((ticket) => [ticket.number, ticket.labels]));
    const nodes = new Map((view?.tree ?? []).flatMap((group) => walk(group.roots)).map((node) => [node.number, node]));
    const blockersOf = new Map((view?.blocked ?? []).map((ticket) => [ticket.number, ticket.blockers]));
    const isYours = (number: number): boolean => actors.get(number)?.actor?.who === "you";
    const behindOf = (number: number): TicketChip["behind"] => {
      const blockers = blockersOf.get(number) ?? [];
      const first = blockers.find(isYours) ?? blockers[0];
      return first === undefined ? null : { number: first, yours: isYours(first) };
    };
    const trails = new Map((frontier?.trails ?? []).map((trail) => [trail.issue, trail]));
    const trailOf = (number: number) => {
      const trail = trails.get(number);
      if (trail === undefined) return null;
      // The trail's waits are tied to the ticket by the same number; its iterations are its own.
      return chipTrail(pullsNameTickets(dashboard.tracker) ? trail : { ...trail, waits: [], bounces: null }, nowMs);
    };
    const seen = new Set<number>();
    const onTicket = new Set<string>();

    const holder = (loopName: string | null) => {
      const loop = loopName === null ? undefined : loops.get(loopName);
      if (loop === undefined) return null;
      const line = agentLine(id, loop, nowMs);
      return { loop: line.loop, state: line.state, href: line.href };
    };
    const chip = (
      number: number,
      title: string,
      agent: TicketChip["agent"],
      held: string | null,
      heldKind: HeldKind | null = null,
    ): TicketChip => {
      const pull = openPr.get(number);
      return {
        key: `${id}:${number}`,
        number,
        title,
        // This project's own tracker: the page draws several, and the shell knows one.
        url: hrefOn(dashboard.tracker, repoUrl, number),
        agent,
        pr: pull === undefined ? null : { number: pull.pr, state: pull.state, url: pullUrl(pull), known: pull.labels !== undefined },
        held,
        heldKind,
        shippedAt: null,
        trail: held === null ? trailOf(number) : null,
        act: actors.get(number)?.actor ?? null,
        labels: labelsOf.get(number) ?? [],
        frees: nodes.get(number)?.frees ?? 0,
        behind: behindOf(number),
        aside: isAside(actors.get(number), labelsOf.get(number) ?? []),
      };
    };

    const titles = new Map<number, string>();
    if (view !== null) {
      for (const ticket of view.inFlight) {
        const agent = holder(ticket.loop);
        if (agent !== null) onTicket.add(agent.loop);
        columns[openPr.has(ticket.number) ? "review" : "coding"].push(chip(ticket.number, ticket.title, agent, null));
        seen.add(ticket.number);
      }
      for (const node of view.tree.flatMap((group) => walk(group.roots))) {
        titles.set(node.number, node.title);
        if (node.state === "done" || node.state === "in-flight" || seen.has(node.number)) continue;
        seen.add(node.number);
        const held = node.stuck
          ? `stuck (${node.stuck})`
          : node.human
            ? HUMAN_WHY[node.human]
            : node.state === "blocked"
              ? "blocked behind another ticket"
              : node.state === "occupied"
                ? "waits behind a pick"
                : null;
        const heldKind: HeldKind | null = node.stuck
          ? "stuck"
          : node.human
            ? "human"
            : node.state === "blocked"
              ? "blocked"
              : node.state === "occupied"
                ? "occupied"
                : null;
        columns.queued.push(chip(node.number, node.title, null, held, heldKind));
      }
    }
    // A non-coder working a ticket the tree does not hold (a PR it tends, a CI case) still rides a chip.
    for (const loop of dashboard.loops) {
      const line = agentLine(id, loop, nowMs);
      if (onTicket.has(line.loop) || line.issue === null || seen.has(line.issue)) continue;
      if (line.state !== "working" && line.state !== "waiting" && line.state !== "blocked") continue;
      onTicket.add(line.loop);
      seen.add(line.issue);
      columns[openPr.has(line.issue) ? "review" : "coding"].push(
        chip(line.issue, line.title ?? `#${line.issue}`, { loop: line.loop, state: line.state, href: line.href }, null),
      );
    }
    for (const pull of prs) {
      if (pull.state !== "merged" || pull.mergedAt === null) continue;
      if (nowMs - Date.parse(pull.mergedAt) > SHIPPED_WINDOW_MS || seen.has(pull.issue)) continue;
      seen.add(pull.issue);
      columns.shipped.push({
        key: `${id}:${pull.issue}`,
        number: pull.issue,
        title: titles.get(pull.issue) ?? `PR #${pull.pr}`,
        url: hrefOn(dashboard.tracker, repoUrl, pull.issue),
        agent: null,
        pr: { number: pull.pr, state: "merged", url: pullUrl(pull), known: pull.labels !== undefined },
        held: null,
        heldKind: null,
        shippedAt: pull.mergedAt,
        trail: null,
        act: null,
        labels: [],
        frees: 0,
        behind: null,
        aside: false,
      });
    }
    // Next-up first in the queue; newest first among the shipped, as the PR numbers order them.
    columns.queued.sort((a, b) => Number(a.held !== null) - Number(b.held !== null) || a.number - b.number);
    columns.shipped.sort((a, b) => (b.pr?.number ?? 0) - (a.pr?.number ?? 0));
    for (const column of ["coding", "review"] as const) columns[column].sort((a, b) => a.number - b.number);

    const bench = dashboard.loops
      .filter((loop) => !onTicket.has(loop.loop))
      .map((loop) => agentLine(id, loop, nowMs, capOf(frontier)))
      .sort(byAgentOrder);
    rows.push({ id, columns, bench });
  }
  const moving = (row: PipelineRow) => row.columns.coding.length + row.columns.review.length;
  const size = (row: PipelineRow) => STAGE_COLUMNS.reduce((sum, column) => sum + row.columns[column].length, 0);
  const alive = (row: PipelineRow) => row.bench.some((agent) => agent.state !== "down") || moving(row) > 0;
  return rows
    .filter((row) => size(row) > 0 || alive(row))
    .sort((a, b) => moving(b) - moving(a) || size(b) - size(a) || a.id.localeCompare(b.id));
}

/** One label edit, in words: what a claim, a block or a hand-off did to the ticket. */
export interface LabelStep {
  at: string;
  label: string;
  tone: "bad" | "good" | "muted";
}

/** How close two edits must be to read as one move (a block takes the claim off and puts the block on). */
const SAME_MOVE_MS = 2 * 60_000;

const LOOP_LABEL = /^(.+)-(wip|blocked)$/;

/**
 * A ticket's label edits as the loops' moves, oldest first: `<loop>-wip` on is
 * a claim, `<loop>-blocked` on a block (the claim coming off beside it says
 * nothing more), and the triage labels in words. Any other label reads as
 * itself, put on or taken off.
 */
export function labelSteps(events: readonly TicketLabelEventView[]): LabelStep[] {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const near = (event: TicketLabelEventView, label: string, action: "added" | "removed") =>
    sorted.some((other) => other.label === label && other.action === action && Math.abs(Date.parse(other.at) - Date.parse(event.at)) <= SAME_MOVE_MS);
  return sorted.flatMap((event): LabelStep[] => {
    const loop = LOOP_LABEL.exec(event.label);
    const on = event.action === "added";
    const step = (label: string, tone: LabelStep["tone"] = "muted"): LabelStep[] => [{ at: event.at, label, tone }];
    if (loop !== null) {
      const [, who, kind] = loop;
      if (kind === "wip") {
        if (on) return step(`${who} claimed it`);
        // Taken off beside a block or a hand-back: the other edit says it.
        if (near(event, `${who}-blocked`, "added")) return [];
        if (near(event, "ready-for-agent", "added")) return step(`${who} handed it on`);
        return step(`${who} let it go`);
      }
      return on ? step(`${who} blocked it`, "bad") : step(`${who}'s block lifted`, "good");
    }
    if (event.label === "ready-for-agent") return on ? step("ready for an agent", "good") : near(event, "needs-triage", "added") ? [] : step("taken out of the queue");
    if (event.label === "needs-triage") return on ? step("needs triage") : near(event, "ready-for-agent", "added") ? [] : step("triaged");
    return step(`${on ? "+" : "−"} ${event.label}`);
  });
}

/** What a stage column's header says across every project: its count and the one figure that tells its health. */
export interface StageHealth {
  queued: { count: number; ready: number; held: number };
  coding: { count: number; oldestMs: number | null; iterations: number };
  review: { count: number; failing: number; bounces: number; ciMs: number };
  shipped: { count: number; lastAt: string | null; perHour: number };
}

export function stageHealth(rows: readonly PipelineRow[]): StageHealth {
  const all = (column: StageColumn) => rows.flatMap((row) => row.columns[column]);
  const queued = all("queued");
  const coding = all("coding");
  const review = all("review");
  const shipped = all("shipped");
  const claimed = coding.map((chip) => chip.trail?.ms ?? null).filter((ms): ms is number => ms !== null);
  const lastAt = shipped.reduce<string | null>(
    (last, chip) => (chip.shippedAt !== null && (last === null || Date.parse(chip.shippedAt) > Date.parse(last)) ? chip.shippedAt : last),
    null,
  );
  return {
    queued: { count: queued.length, ready: queued.filter((chip) => chip.held === null).length, held: queued.filter((chip) => chip.held !== null).length },
    coding: {
      count: coding.length,
      oldestMs: claimed.length === 0 ? null : Math.max(...claimed),
      iterations: coding.reduce((sum, chip) => sum + (chip.trail?.iterations ?? 0), 0),
    },
    review: {
      count: review.length,
      failing: review.filter((chip) => chip.pr?.state === "failing").length,
      bounces: review.reduce((sum, chip) => sum + (chip.trail?.bounces ?? 0), 0),
      ciMs: review.reduce((sum, chip) => sum + (chip.trail?.ciMs ?? 0), 0),
    },
    shipped: { count: shipped.length, lastAt, perHour: shipped.length / (SHIPPED_WINDOW_MS / 3_600_000) },
  };
}

export interface QueueGroups {
  ready: TicketChip[];
  held: { kind: HeldKind; chips: TicketChip[] }[];
}

/** A project's queue split into what a loop can take next and what waits, by why it waits. */
export function queueGroups(chips: readonly TicketChip[]): QueueGroups {
  return {
    ready: chips.filter((chip) => chip.held === null),
    held: HELD_KINDS.map((kind) => ({ kind, chips: chips.filter((chip) => chip.heldKind === kind) })).filter((group) => group.chips.length > 0),
  };
}

/** Merges per slice of the shipped window, oldest slice first: the shipped column's sparkline. */
export function shipBuckets(chips: readonly TicketChip[], nowMs: number, buckets = 12): number[] {
  const counts: number[] = Array.from({ length: buckets }, () => 0);
  const slice = SHIPPED_WINDOW_MS / buckets;
  for (const chip of chips) {
    if (chip.shippedAt === null) continue;
    const ago = nowMs - Date.parse(chip.shippedAt);
    if (!(ago >= 0 && ago <= SHIPPED_WINDOW_MS)) continue;
    const index = buckets - 1 - Math.min(buckets - 1, Math.floor(ago / slice));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts;
}

/* ---------------------------------------------------------------- timeline */

/**
 * What the timeline remembers of one poll: only the agents doing something,
 * since an idle or dead agent draws no bar. Keys are `project:loop`.
 */
export interface Sample {
  at: number;
  agents: Record<string, { state: AgentState; phase: Phase | null; issue: number | null }>;
}

/** The states a track draws; the rest are gaps. */
const TRACKED: ReadonlySet<AgentState> = new Set(["working", "waiting", "blocked", "paused"]);

export function sampleOf(reads: readonly ProjectRead[], nowMs: number): Sample {
  const agents: Sample["agents"] = {};
  for (const { id, dashboard } of reads) {
    for (const loop of dashboard?.loops ?? []) {
      const line = agentLine(id, loop, nowMs);
      if (TRACKED.has(line.state)) agents[line.key] = { state: line.state, phase: line.phase, issue: line.issue };
    }
  }
  return { at: nowMs, agents };
}

/** The samples inside the window, oldest first, with a new one appended. */
export function remember(history: readonly Sample[], sample: Sample, windowMs: number): Sample[] {
  return [...history.filter((entry) => entry.at >= sample.at - windowMs && entry.at < sample.at), sample];
}

export interface Segment {
  from: number;
  to: number;
  state: AgentState;
  phase: Phase | null;
  issue: number | null;
}

export interface Track {
  key: string;
  project: string;
  loop: string;
  href: string;
  segments: Segment[];
}

/**
 * The agents' bars, from the polls the page has kept. A bar runs from the poll
 * that first saw a state to the poll that saw it change; a gap between polls
 * longer than `maxGapMs` (the page was closed, the machine slept) ends it
 * there rather than drawing a guess across the hole.
 */
export function tracks(history: readonly Sample[], nowMs: number, maxGapMs: number): Track[] {
  const byKey = new Map<string, Segment[]>();
  const open = new Map<string, Segment>();
  const close = (key: string, to: number) => {
    const segment = open.get(key);
    if (segment === undefined) return;
    segment.to = Math.min(to, segment.to + maxGapMs);
    open.delete(key);
  };
  for (const sample of history) {
    for (const key of open.keys()) {
      const segment = open.get(key)!;
      const now = sample.agents[key];
      const same = now !== undefined && now.state === segment.state && now.phase === segment.phase && now.issue === segment.issue;
      if (!same || sample.at - segment.to > maxGapMs) close(key, sample.at);
    }
    for (const [key, now] of Object.entries(sample.agents)) {
      const segment = open.get(key);
      if (segment !== undefined) {
        segment.to = sample.at;
        continue;
      }
      const fresh: Segment = { from: sample.at, to: sample.at, ...now };
      open.set(key, fresh);
      byKey.set(key, [...(byKey.get(key) ?? []), fresh]);
    }
  }
  for (const key of open.keys()) close(key, nowMs);
  return [...byKey.entries()]
    .map(([key, segments]) => {
      const [project, loop] = [key.slice(0, key.lastIndexOf(":")), key.slice(key.lastIndexOf(":") + 1)];
      return { key, project, loop, href: `/p/${encodeURIComponent(project)}/loops/${encodeURIComponent(loop)}`, segments };
    })
    .sort((a, b) => a.project.localeCompare(b.project) || a.loop.localeCompare(b.loop));
}

/** Where the timeline's axis starts, its five ticks (the last is now), and when the page started watching. */
export function timelineAxis(history: readonly Sample[], nowMs: number, windowMs: number): { firstMs: number; fromMs: number; ticks: number[] } {
  const firstMs = history[0]?.at ?? nowMs;
  // The axis spans what the page has seen, up to the window: a fresh page is not a long empty bar.
  const fromMs = Math.max(nowMs - windowMs, Math.min(firstMs, nowMs - 10 * 60_000));
  const ticks = Array.from({ length: 5 }, (_, index) => fromMs + ((nowMs - fromMs) * index) / 4);
  return { firstMs, fromMs, ticks };
}

/** A segment's place on the axis, in percent of its width. */
export function segmentPlace(segment: Pick<Segment, "from" | "to">, fromMs: number, toMs: number): { left: number; width: number } {
  const span = Math.max(toMs - fromMs, 1);
  const start = Math.max(segment.from, fromMs);
  return {
    left: ((start - fromMs) / span) * 100,
    // A segment seen by one poll still gets a sliver, so a short phase is not invisible.
    width: Math.max(((segment.to - start) / span) * 100, 0.4),
  };
}

/** What a segment is called: a working agent's phase, else its state. */
export const segmentWord = ({ state, phase }: Pick<Segment, "state" | "phase">): string =>
  state === "working" ? (phase ?? "working") : AGENT_WORD[state];
