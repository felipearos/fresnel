/**
 * The view logic of Add agent, Create checkout, Delete agent worktree, a new
 * agent's card and Remove project: pure functions of the routes' answers, so
 * the page only paints what these return.
 */
import type {
  AddAgentResult,
  AddStepKey,
  AddStepState,
  AgentsView,
  LoopRole,
  MergeRosterPrResult,
  ReadinessEffect,
  RetryLabelsResult,
  RetryRosterPrResult,
  AgentPreflightView,
  CreateCheckoutResult,
  DeleteAgentResult,
  PendingAgentView,
  ReadinessItem,
  ReadinessState,
  RemoveProjectResult,
  RerunSetupResult,
  RosterPrView,
  StartResult,
  WorktreeSetupRecord,
  WorktreeSetupStepState,
} from "../contracts";

export type Tone = "good" | "warn" | "bad" | "info" | "neutral";

export interface Notice {
  tone: Tone;
  title: string;
  detail: string;
}

/**
 * How a failing readiness item paints, by what it means for Start: one that
 * blocks it is an error, one Start fixes by itself is information, and the
 * rest are warnings. A pass is good whatever its effect, and `unknown` is
 * neutral, because a command that could not run says nothing about the agent.
 */
const FAIL_TONE: Record<ReadinessEffect, Tone> = { blocks: "bad", advisory: "warn", "start-fixes": "info" };

const readinessTone = (state: ReadinessState, effect: ReadinessEffect): Tone =>
  state === "pass" ? "good" : state === "unknown" ? "neutral" : FAIL_TONE[effect];

export interface ReadinessLine {
  key: string;
  label: string;
  state: ReadinessState;
  effect: ReadinessEffect;
  tone: Tone;
  reason: string;
}

const readinessLine = (item: ReadinessItem): ReadinessLine => ({
  key: item.key,
  label: item.label,
  state: item.state,
  effect: item.effect,
  tone: readinessTone(item.state, item.effect),
  reason: item.reason,
});

/** The readiness lines grouped by what they mean for Start, each group in the server's order. */
export interface ReadinessGroups {
  blocks: ReadinessLine[];
  advisory: ReadinessLine[];
  startFixes: ReadinessLine[];
}

export const readinessGroups = (lines: readonly ReadinessLine[]): ReadinessGroups => ({
  blocks: lines.filter((line) => line.effect === "blocks"),
  advisory: lines.filter((line) => line.effect === "advisory"),
  startFixes: lines.filter((line) => line.effect === "start-fixes"),
});

/** The items of an agent's readiness, in the order the server sent them. */
export const readinessLines = (agent: PendingAgentView): ReadinessLine[] => agent.readiness.map(readinessLine);

/** The preflight item, once the card has asked its route for it. */
export const preflightLine = (view: AgentPreflightView): ReadinessLine => readinessLine(view.item);

export interface PendingCard {
  badge: string;
  tone: Tone;
  /**
   * The readiness items, as the card lists them. `preflight` is not among
   * them: it has a route of its own that the card asks for on request, since
   * the agents route is polled every five seconds.
   */
  readiness: ReadinessLine[];
  /** How many items are not a pass, for the summary line; 0 reads as ready. */
  outstanding: number;
  /**
   * Start is always offered: the server fetches the base branch and refuses
   * while the roster PR has not landed, so a merge unlocks it even when no
   * running loop has fetched since.
   */
  canStart: boolean;
  startHint: string;
  /**
   * `label` is the PR with its state, for a one-line link; `title` and
   * `state` are the two halves, for the dialog's status card, which shows
   * the state as a badge beside the title.
   */
  pr: { href: string; label: string; title: string; state: RosterPrView["state"] } | null;
}

const prTitle = (pr: RosterPrView): string => {
  const number = /\/pull\/(\d+)/.exec(pr.url)?.[1];
  return number === undefined ? "PR" : `PR #${number}`;
};

export function pendingCard(agent: PendingAgentView): PendingCard {
  const pr =
    agent.pr === null
      ? null
      : { href: agent.pr.url, label: `${prTitle(agent.pr)} · ${agent.pr.state}`, title: prTitle(agent.pr), state: agent.pr.state };
  const readiness = readinessLines(agent);
  const outstanding = readiness.filter((line) => line.state !== "pass").length;
  if (agent.status === "ready") {
    return {
      badge: "ready",
      tone: "good",
      readiness,
      outstanding,
      canStart: true,
      startHint: "Its roster entry is on the base branch; Start has its checkout moved up to the base branch first.",
      pr,
    };
  }
  return {
    badge: "pending merge",
    tone: agent.pr?.state === "closed" ? "bad" : "warn",
    readiness,
    outstanding,
    canStart: true,
    startHint: "Start is refused until the roster PR merges into the base branch; it checks the base branch afresh.",
    pr,
  };
}

/** The shape a name must have to be sent, and whether it is taken; the roster rules are the server's. */
export function agentNameProblem(name: string, taken: ReadonlySet<string> = new Set()): string | null {
  if (name === "") return "Name the agent.";
  if (!/^[a-z][a-z0-9]*$/.test(name)) return "One lowercase word: a-z, then a-z or 0-9.";
  return taken.has(name) ? `${name} is taken.` : null;
}

/** Every name a new agent cannot take: the roster's, and the agents being set up. */
export const takenNames = (view: AgentsView | null): Set<string> =>
  new Set([...(view?.roster ?? []).map((entry) => entry.name), ...(view?.pending ?? []).map((agent) => agent.name)]);

/**
 * Names Add agent offers, so the field starts filled. Short, one lowercase
 * word, and no one's: a project's own names come from the operator.
 */
export const NAME_POOL = [
  "kip", "nova", "juno", "pax", "ori", "vela", "lumo", "wren", "ivo", "zia",
  "rho", "tess", "odo", "mira", "beck", "sol", "nilo", "ari", "cato", "dax",
] as const;

/**
 * The first pool name not taken, starting `seed` names in, so a reroll moves
 * on. Past the pool, a pool name with a number. Never one that is taken.
 */
export function suggestName(taken: ReadonlySet<string>, seed = 0): string {
  const free = NAME_POOL.filter((name) => !taken.has(name));
  if (free.length > 0) return free[((seed % free.length) + free.length) % free.length]!;
  for (let n = 2; ; n += 1) {
    const name = `${NAME_POOL[((seed % NAME_POOL.length) + NAME_POOL.length) % NAME_POOL.length]}${n}`;
    if (!taken.has(name)) return name;
  }
}

/** How many roster loops hold each role; the agents being set up are not counted. */
export function roleCounts(view: AgentsView | null): Partial<Record<LoopRole, number>> {
  const counts: Partial<Record<LoopRole, number>> = {};
  for (const { role } of view?.roster ?? []) if (role !== null) counts[role] = (counts[role] ?? 0) + 1;
  return counts;
}

/** A role's count as its tile says it. */
export const roleCountText = (count: number | undefined): string =>
  count === undefined || count === 0 ? "none yet" : `${count} on roster`;

/** The labels Create makes for `name`: its own triple. A role's shared vocabulary is the server's to add. */
export const ownLabels = (name: string): string[] => [`${name}-wip`, `${name}-blocked`, `${name}-done`];

/** Whether a setup run has a step that did not pass; a project with no steps has none. */
const setupStopped = (record: WorktreeSetupRecord | null): boolean =>
  record !== null && record.steps.some((step) => step.state !== "passed");

export function addNotice(result: AddAgentResult): Notice {
  switch (result.outcome) {
    case "added":
      // A setup that stopped leaves a worktree the agent cannot work in yet,
      // which outweighs a label the preflight would name anyway.
      if (setupStopped(result.setup)) {
        return { tone: "warn", title: `Added ${result.name}, but its setup did not finish`, detail: result.why };
      }
      // A label it could not create is a start the preflight will deny, so it
      // is a warning even though everything else worked.
      return result.labels === null
        ? { tone: "good", title: `Added ${result.name}`, detail: result.why }
        : { tone: "warn", title: `Added ${result.name}, but its labels need a hand`, detail: result.why };
    case "pr-failed":
      return { tone: "warn", title: `Added ${result.name}, but ${result.repos === undefined ? "the roster PR was not opened" : "not to the project's roster"}`, detail: result.why };
    case "refused":
      return { tone: "bad", title: "Add agent refused, nothing was created", detail: result.why };
  }
}

export function deleteNotice(result: DeleteAgentResult): Notice {
  // A project of several repositories takes an agent off its own roster, with no PR (#927).
  if (result.repos !== undefined && result.outcome !== "refused") {
    return result.outcome === "deleted"
      ? { tone: "good", title: `Retired ${result.name}`, detail: result.why }
      : { tone: "warn", title: `${result.name} is not fully removed`, detail: result.why };
  }
  switch (result.outcome) {
    case "deleted":
      // An open PR first: it can still be merged, which outweighs a branch left behind.
      if (result.closedPr === "failed") {
        return { tone: "warn", title: `Cancelled ${result.name}, but its roster PR is still open`, detail: result.why };
      }
      if (result.branchLeft === true) {
        return { tone: "warn", title: `Cancelled ${result.name}, but its roster branch is still on origin`, detail: result.why };
      }
      if (result.branchLeft === null) {
        return { tone: "warn", title: `Cancelled ${result.name}, but whether its roster branch is gone is unknown`, detail: result.why };
      }
      if (result.closedPr === "closed" || result.closedPr === "none") {
        return { tone: "good", title: `Cancelled ${result.name}`, detail: result.why };
      }
      return { tone: "good", title: `Retired ${result.name}`, detail: result.why };
    case "pr-failed":
      return { tone: "warn", title: `Removed ${result.name}'s worktree, but the roster PR was not opened`, detail: result.why };
    case "refused":
      return { tone: "bad", title: "Refused, nothing was removed", detail: result.why };
  }
}

export function checkoutNotice(result: CreateCheckoutResult): Notice {
  switch (result.outcome) {
    case "created":
      // A label it could not create is a start the preflight will deny, the
      // same reason `addNotice` warns over one.
      return result.labels === null
        ? { tone: "good", title: `Created ${result.name}'s checkout`, detail: result.why }
        : { tone: "warn", title: `Created ${result.name}'s checkout, but its labels need a hand`, detail: result.why };
    case "incomplete":
      return setupStopped(result.setup)
        ? { tone: "warn", title: `${result.name}'s worktree is there, but its setup did not finish`, detail: result.why }
        : { tone: "warn", title: `${result.name}'s worktree is there, but it was not finished`, detail: result.why };
    case "refused":
      return { tone: "bad", title: "Create checkout refused, nothing was created", detail: result.why };
  }
}

export function rerunNotice(result: RerunSetupResult): Notice {
  switch (result.outcome) {
    case "passed":
      return { tone: "good", title: `Setup passed in ${result.name}'s worktree`, detail: result.why };
    case "failed":
      return { tone: "warn", title: `${result.name}'s setup did not finish`, detail: result.why };
    case "refused":
      return { tone: "bad", title: "Rerun setup refused, nothing was run", detail: result.why };
  }
}

export interface SetupLine {
  name: string;
  state: WorktreeSetupStepState;
  tone: Tone;
  summary: string;
  /** The output's tail; "" when the step printed nothing or never ran. */
  output: string;
}

const SETUP_TONE: Record<WorktreeSetupStepState, Tone> = { passed: "good", failed: "bad", timeout: "bad", skipped: "neutral" };

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

function setupSummary(step: WorktreeSetupRecord["steps"][number]): string {
  const took = step.durationMs === null ? "" : ` after ${seconds(step.durationMs)}`;
  switch (step.state) {
    case "passed":
      return `passed${step.durationMs === null ? "" : ` in ${seconds(step.durationMs)}`}`;
    case "timeout":
      // The limit, not the measured time: it is the number the config names.
      return `timed out after ${Math.round(step.limitMs / 1000)}s`;
    case "skipped":
      return "skipped: an earlier step did not pass";
    case "failed":
      if (step.error !== null) return `could not start: ${step.error}`;
      return step.exitCode === null ? `failed${took}` : `failed with exit code ${step.exitCode}${took}`;
  }
}

/** A setup run's steps, in config order, as the page lists them; none for a project without steps. */
export const setupLines = (record: WorktreeSetupRecord | null): SetupLine[] =>
  (record?.steps ?? []).map((step) => ({
    name: step.name,
    state: step.state,
    tone: SETUP_TONE[step.state],
    summary: setupSummary(step),
    output: step.output,
  }));

export function startNotice(result: StartResult): Notice {
  switch (result.outcome) {
    case "started":
      return { tone: "good", title: `Started ${result.loop}`, detail: result.why };
    case "already-running":
      return { tone: "neutral", title: "Already running, nothing launched", detail: result.why };
    case "refused":
      return { tone: "warn", title: "Start refused, nothing was started", detail: result.why };
    case "failed":
    case "not-for-this-loop":
      return { tone: "bad", title: "Start failed", detail: result.why };
  }
}

export function removeNotice(result: RemoveProjectResult): Notice {
  if (result.outcome === "removed") return { tone: "good", title: `Removed ${result.project}`, detail: result.why };
  return {
    tone: "bad",
    title: `Remove refused, ${result.project} stays registered`,
    detail: [result.why, ...result.running].join("\n"),
  };
}

/**
 * The Add agent dialog's steps, in order: `create` makes the agent (name,
 * role and what Create makes, on one screen), `merge` waits on or merges its
 * roster PR, `start` checks readiness and starts it.
 */
export const FLOW_STEPS = ["create", "merge", "start"] as const;
export type FlowStep = (typeof FLOW_STEPS)[number];

export const FLOW_STEP_LABELS: Record<FlowStep, string> = {
  create: "Create",
  merge: "Merge PR",
  start: "Start",
};

/** The steps in a project whose roster is its own: there is no PR to merge (#927). */
export const CREW_FLOW_STEPS: readonly FlowStep[] = ["create", "start"];

/** Add agent's steps as its checklist names them. */
export const ADD_STEP_LABELS: Record<AddStepKey, string> = {
  worktree: "Worktree",
  setup: "Setup steps",
  labels: "Labels",
  pr: "Roster PR",
};

export const ADD_STEP_TONE: Record<AddStepState, Tone> = {
  waiting: "neutral",
  running: "info",
  done: "good",
  failed: "bad",
  skipped: "neutral",
};

/** The fix a failed Create step offers, by step; the worktree's has none: a refused Create made nothing to fix. */
export const ADD_STEP_FIX: Partial<Record<AddStepKey, string>> = {
  setup: "Rerun setup",
  labels: "Retry labels",
  pr: "Retry PR",
};

/** Whether a finished Create left any step for the operator to fix before going on. */
export const createNeedsHand = (steps: readonly { state: AddStepState }[]): boolean => steps.some((step) => step.state === "failed");

/** The roster PR's checks, as one line beside it; "" when the read did not carry them. */
export function prChecksText(pr: RosterPrView | null): string {
  if (pr === null || pr.checks === undefined) return "";
  const checks = { passing: "checks passed", pending: "checks running", failing: "checks failing", none: "no checks" }[pr.checks];
  const mergeable = pr.mergeable === true ? " · mergeable" : pr.mergeable === false ? " · has conflicts" : "";
  return `${checks}${mergeable}`;
}

/**
 * What a new agent's card and dialog offer as their next step. `merge` once
 * its open roster PR can go (checks passed or none, and GitHub has said it
 * merges cleanly); `open-pr` while it cannot, to look at it on GitHub;
 * `retry-pr` when there is no open PR to merge; `wait` once it merged but
 * the base branch as last read does not list it yet (a refresh fetches it);
 * `start` once the base branch lists it.
 */
export type NextAction = "merge" | "open-pr" | "retry-pr" | "wait" | "start";

export function nextAction(agent: Pick<PendingAgentView, "status" | "pr">): NextAction {
  if (agent.status === "ready") return "start";
  const { pr } = agent;
  if (pr === null || pr.state === "closed") return "retry-pr";
  if (pr.state === "merged") return "wait";
  const green = pr.checks === undefined || pr.checks === "passing" || pr.checks === "none";
  // Undefined: the lookup did not ask, so GitHub decides on the merge. Null:
  // GitHub is still working it out, and a merge now would only be refused.
  return green && pr.mergeable !== false && pr.mergeable !== null ? "merge" : "open-pr";
}

/** `, checks running, has conflicts` after a PR's title; "mergeable" is left out, since the step itself says it. */
const prChecksSuffix = (pr: RosterPrView | null): string => {
  const checks = prChecksText(pr).replace(" · mergeable", "").replace(" · ", ", ");
  return checks === "" ? "" : `, ${checks}`;
};

/** A new agent's next step as the one line its row on a phone has room for. */
export function nextStepLine(agent: PendingAgentView): string {
  const title = pendingCard(agent).pr?.title ?? "PR";
  switch (nextAction(agent)) {
    case "merge":
      return `Merge ${title}${prChecksSuffix(agent.pr)}`;
    case "open-pr":
      return `Open ${title}${prChecksSuffix(agent.pr)}`;
    case "wait":
      return `${title} merged, waiting for the base branch`;
    case "retry-pr":
      // The roster entry carries the role, so a PR cannot be opened without one.
      return agent.role === null ? "Choose its role, then open the roster PR again" : "Open the roster PR again";
    case "start": {
      // Only a fail counts: an unknown item says nothing about the agent.
      const failing = readinessGroups(readinessLines(agent)).blocks.filter((line) => line.state === "fail").length;
      return failing === 0 ? "Start it" : `Start it, ${failing} ${failing === 1 ? "check fails" : "checks fail"}`;
    }
  }
}

/** Which step of the flow a pending agent is on, for its card's progress bar. */
export const agentStage = (agent: Pick<PendingAgentView, "status">): FlowStep => (agent.status === "ready" ? "start" : "merge");

export function mergeNotice(result: MergeRosterPrResult): Notice {
  return result.outcome === "merged"
    ? { tone: "good", title: `Merged ${result.name}'s roster PR`, detail: "Start unlocks as soon as the base branch is read again." }
    : { tone: "bad", title: "Merge refused, nothing was merged", detail: result.why };
}

export function retryLabelsNotice(result: RetryLabelsResult): Notice {
  switch (result.outcome) {
    case "created":
      return { tone: "good", title: `${result.name}'s labels are there`, detail: result.why };
    case "failed":
      return { tone: "warn", title: `Some of ${result.name}'s labels are still missing`, detail: result.why };
    case "refused":
      return { tone: "bad", title: "Retry refused, nothing was created", detail: result.why };
  }
}

export function retryPrNotice(result: RetryRosterPrResult): Notice {
  return result.outcome === "opened"
    ? { tone: "good", title: `Opened ${result.name}'s roster PR`, detail: result.why }
    : { tone: "bad", title: "Roster PR not opened", detail: result.why };
}

/**
 * Where reopening a new agent's setup lands: on its roster PR while that has
 * not merged, and on readiness once it has. The dialog can be closed at any
 * step after Create, so this is read from the server's answer, never kept.
 */
export const resumeStep = (agent: PendingAgentView): FlowStep => agentStage(agent);
