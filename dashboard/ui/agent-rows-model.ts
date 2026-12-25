/**
 * The Agents page's rows on a phone (#996): who needs the operator, who works,
 * and who is off, with the two lines each row draws. Pure, and free of the UI
 * module that owns the tone words (`shell-parts.tsx`): the root typecheck has
 * no JSX. `since` stays ISO, so this model never reads the clock.
 */
import { PHASES, ROLE_PANELS } from "../contracts";
import type { ControlView, DashboardLoop, LoopRole, LoopStatus, PullCap } from "../contracts";
import { capHeld } from "./cap-model";
import { cardLead } from "./ci-health-model";
import { retryLine } from "./retry-model";

export type AgentGroup = "needs" | "running" | "off";
export type NeedKind = "decision" | "failed" | "orphaned" | "interrupted" | "blocked" | "stale" | "unknown" | "paused";

export interface AgentRow {
  entry: DashboardLoop;
  group: AgentGroup;
  /** Why it needs the operator; null outside "needs". */
  need: NeedKind | null;
  /** The word at the right of line one. */
  state: string;
  tone: "good" | "warn" | "bad" | "info" | "neutral";
  /** ISO; its age is drawn after `state`. Null outside "needs". */
  since: string | null;
  /** Line two. */
  line: string;
  /** Line two may take two lines: a decision's question cut short cannot be answered. */
  long: boolean;
}

export interface AgentRows {
  needs: AgentRow[];
  running: AgentRow[];
  off: AgentRow[];
}

const NEED_TONE: Record<NeedKind, AgentRow["tone"]> = {
  decision: "warn",
  failed: "bad",
  orphaned: "bad",
  interrupted: "warn",
  blocked: "warn",
  stale: "warn",
  unknown: "neutral",
  paused: "warn",
};

const NO_CHECKOUT = "No checkout";

const capitalised = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The attempt of a retry still to come, or null when nothing will bring the agent back by itself. */
function plannedAttempt(entry: DashboardLoop): string | null {
  const retry = retryLine(entry.retry);
  return retry === null || retry.next.kind === "spent" ? null : retry.attempt;
}

function needOf(entry: DashboardLoop, control: ControlView | null): NeedKind | null {
  // Only a live supervisor can act on an answer or a resume: a hold a dead one left behind is not what needs doing.
  if (entry.supervisor === "alive") {
    if (control?.hold?.kind === "approval") return "decision";
    // The observer calls a paused loop blocked, or still running; the operator's own pause is the truer word.
    if (control === null ? entry.stage === "paused" : control.hold?.kind === "pause") return "paused";
  }
  switch (entry.loopStatus) {
    case "failed":
    case "orphaned":
    case "interrupted":
    case "blocked":
    case "stale":
    case "unknown":
      return entry.loopStatus;
    default:
      return null;
  }
}

function sinceOf(entry: DashboardLoop, control: ControlView | null, need: NeedKind): string | null {
  const own =
    need === "decision" || need === "paused"
      ? control?.hold?.since
      : need === "failed" || need === "blocked" || need === "interrupted"
        ? entry.stopReason?.at
        : undefined;
  return own ?? entry.heartbeat ?? entry.lastEvent?.at ?? null;
}

function runningState(entry: DashboardLoop): string {
  if (entry.stage === "iteration" && entry.phase !== null && ROLE_PANELS[entry.role].phases) {
    return `${capitalised(entry.phase)} ${PHASES.indexOf(entry.phase) + 1}/${PHASES.length}`;
  }
  return capitalised(entry.stage ?? entry.loopStatus);
}

function lineOf(entry: DashboardLoop, control: ControlView | null, need: NeedKind | null, about: { cap?: PullCap; off?: string | null }): string {
  if (need === "decision" && control?.hold) return control.pendingApprovals[0]?.question ?? control.hold.why;
  const attempt = need === "failed" ? plannedAttempt(entry) : null;
  if (attempt !== null) return `retrying, attempt ${attempt}`;
  if ((need === "failed" || need === "blocked") && entry.stopReason !== null) return entry.stopReason.why;
  const lead = cardLead(entry);
  if (lead !== null) return lead;
  if (need === "interrupted" && entry.stopReason !== null) return entry.stopReason.why;
  if (about.off) return about.off;
  return `${entry.role} · ${capHeld(entry, about.cap) === null ? "no ticket" : "takes no new ticket"}`;
}

/** `waits` is what a sent command waits on (`waitingLine`): it leads line two, since its answer was not read yet. */
export function agentRow(
  entry: DashboardLoop,
  control: ControlView | null,
  about: { cap?: PullCap; off?: string | null; waits?: string | null },
): AgentRow {
  // With no checkout there is nothing to act on, so its status is not news.
  const need = entry.present ? needOf(entry, control) : null;
  const waits = about.waits ?? null;
  const said = lineOf(entry, control, need, about);
  // A question stays: it may be a new one, asked after the command was sent.
  const line = waits === null ? said : need === "decision" ? `${waits} · ${said}` : waits;
  const row = { entry, need, line, long: need === "decision" };
  if (need !== null) return { ...row, group: "needs", state: capitalised(need), tone: NEED_TONE[need], since: sinceOf(entry, control, need) };
  const idle = entry.loopStatus === "idle";
  // A process that cannot be read (no /proc) is not a dead one: the status then goes by the heartbeat, and says it works.
  if (entry.present && (entry.supervisor === "alive" || (entry.supervisor === "unknown" && entry.loopStatus === "running"))) {
    return { ...row, group: "running", state: runningState(entry), tone: idle ? "info" : "good", since: null };
  }
  return { ...row, group: "off", state: entry.present ? capitalised(entry.loopStatus) : NO_CHECKOUT, tone: idle ? "info" : "neutral", since: null };
}

/** Most in need of a person first: a failure that will be retried comes after one that will not. */
const NEED_ORDER = ["decision", "failed", "retrying", "orphaned", "interrupted", "blocked", "stale", "unknown", "paused"] as const;

const needRank = (row: AgentRow): number =>
  NEED_ORDER.findIndex((kind) => kind === (row.need === "failed" && plannedAttempt(row.entry) !== null ? "retrying" : row.need));

/** A time to sort by; one that is missing or malformed goes last. */
function sinceMs(row: AgentRow): number {
  const at = row.since === null ? Number.NaN : Date.parse(row.since);
  return Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at;
}

export function agentRows(
  loops: readonly DashboardLoop[],
  about: { controlOf(loop: string): ControlView | null; cap?: PullCap; offOf?(role: LoopRole): string | null; waitsOf?(loop: string): string | null },
): AgentRows {
  const rows = loops.map((entry) =>
    agentRow(entry, about.controlOf(entry.loop), { cap: about.cap, off: about.offOf?.(entry.role), waits: about.waitsOf?.(entry.loop) }),
  );
  const of = (group: AgentGroup) => rows.filter((row) => row.group === group);
  const running = of("running");
  // The sort is stable, so what it leaves equal keeps the roster's order.
  return {
    needs: of("needs").sort((a, b) => needRank(a) - needRank(b) || sinceMs(a) - sinceMs(b)),
    running: [...running.filter((row) => row.entry.role === "coder"), ...running.filter((row) => row.entry.role !== "coder")],
    off: of("off"),
  };
}

/** `1 completed, 1 idle`: what the folded group of agents that are off holds. */
export function offSummary(rows: readonly AgentRow[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const word = row.state === NO_CHECKOUT ? "with no checkout" : row.state.toLowerCase();
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].map(([word, count]) => `${count} ${word}`).join(", ");
}

/**
 * The statuses behind each of the summary's counts. They go by `loopStatus`,
 * as the counts do (`toneOf` in `shell-parts.tsx`), so a count above zero
 * always has an agent to go to, whichever group its row is in.
 */
const COUNTED: Record<"failing" | "attention" | "unknown", readonly LoopStatus[]> = {
  failing: ["failed", "orphaned"],
  attention: ["interrupted", "blocked", "stale"],
  unknown: ["unknown"],
};

/** The first agent on the page that one of the summary's counts is about, by name. */
export function firstWith(rows: AgentRows, what: "failing" | "attention" | "unknown"): string | null {
  const page = [...rows.needs, ...rows.running, ...rows.off];
  return page.find((row) => COUNTED[what].includes(row.entry.loopStatus))?.entry.loop ?? null;
}

/** Whether a list cut to its `first` rows still shows this agent. */
export const shownFor = (rows: readonly AgentRow[], loop: string, first: number): boolean =>
  rows.slice(0, first).some((row) => row.entry.loop === loop);
