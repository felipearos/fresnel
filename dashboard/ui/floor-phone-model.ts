/**
 * What the All projects page says on a phone (#1024): one list of what needs
 * the operator, one status and a few facts per project, and the floor's counts.
 * Everything comes from the same summaries, attention groups and asks as the
 * desktop views, so the two cannot disagree about an agent or a ticket.
 *
 * React-free, so the rules can be tested without a DOM or a server. The root
 * typecheck reads this file without JSX, so it cannot take even a type from a
 * component: the two it shares with one are written out below.
 */
import { HUMAN_WHY } from "./blocked-model";
import type { ProjectRead } from "./factory-model";
import { askRank, attention, type AttentionItem, type ProjectSummary, projectSummary, type TicketAsk, ticketAsks } from "./factory-views-model";

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/* --------------------------------------------------------------- needs you */

export type NeedsRow = { kind: "agent"; key: string; item: AttentionItem } | { kind: "ask"; key: string; ask: TicketAsk };

/** When an agent stopped; a time nobody can read sorts after every known one. */
function stoppedAt({ at }: AttentionItem): number {
  const ms = Date.parse(at ?? "");
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
}

/**
 * Stopped agents first, the longest stopped on top whatever their project: a
 * phone shows only the first few rows, and that one has cost the most. Then
 * the tickets, by how much their reason needs a person.
 */
export function needsRows(reads: readonly ProjectRead[], nowMs: number): NeedsRow[] {
  // Both sorts are stable: ties keep attention()'s project and loop order, and ticketAsks()'s order of the reads.
  const agents = [...attention(reads, nowMs)["needs-you"]].sort((a, b) => stoppedAt(a) - stoppedAt(b));
  const asks = [...ticketAsks(reads, nowMs)].sort((a, b) => askRank(a.why) - askRank(b.why));
  return [
    ...agents.map((item): NeedsRow => ({ kind: "agent", key: item.key, item })),
    ...asks.map((ask): NeedsRow => ({ kind: "ask", key: ask.key, ask })),
  ];
}

/**
 * The reasons that do not read on from "N tickets", as one ticket and as
 * several. The desktop writes them in a column of their own, so they are
 * reworded here and not at their source; the rest read on as they are.
 */
const ASK_WORDS: Record<string, { one: string; many: string }> = {
  [HUMAN_WHY["needs-info"]]: { one: "waits on its reporter", many: "wait on their reporters" },
  [HUMAN_WHY["no-repository"]]: { one: "does not say which repository builds it", many: "do not say which repository builds them" },
  "needs a migration": { one: "needs a migration", many: "need a migration" },
  "a pull request needs a person": { one: "has a pull request that needs a person", many: "have pull requests that need a person" },
  "park ran out": { one: "whose park ran out", many: "whose park ran out" },
};

/** "5 tickets stuck on a blocked label", "1 ticket waits on its reporter". */
export function askTitle({ why, tickets }: Pick<TicketAsk, "why" | "tickets">): string {
  const words = ASK_WORDS[why];
  const said = words === undefined ? why : tickets.length === 1 ? words.one : words.many;
  return `${plural(tickets.length, "ticket")} ${said}`;
}

/* ---------------------------------------------------------------- projects */

/** A `RecordStatus` of record-row.tsx, in the tones a project can have. */
export type ProjectStatus = { tone: "good" | "warn" | "bad" | "info" | "quiet"; label: string };

/** The one status a project's row has room for: the first that applies, so what needs the operator hides what does not. */
export function projectStatus(project: ProjectSummary, { asleep, old }: { asleep: boolean; old: boolean }): ProjectStatus {
  if (project.outcome.state === "failed") return { tone: "warn", label: "Not read" };
  if (project.outcome.state === "loading") return { tone: "quiet", label: "Reading…" };
  if (project.states.blocked > 0) return { tone: "bad", label: `${project.states.blocked} stopped` };
  if (asleep) return { tone: "info", label: "Asleep" };
  if (old) return { tone: "warn", label: "Old read" };
  if (project.busy > 0) return { tone: "good", label: "Working" };
  return { tone: "quiet", label: "Idle" };
}

/** What this reads of project-sleep.tsx's `KnownSleep`: null awake, undefined unread. */
type SleepUntil = { until: string | null } | null | undefined;

/** Asleep now. Past its wake time the next read says awake; the row need not wait for it. */
export function isAsleep(sleep: SleepUntil, nowMs: number): boolean {
  if (sleep == null) return false;
  return sleep.until === null || !(Date.parse(sleep.until) <= nowMs);
}

/** A project's line of facts; none for one never read, whose zeros would be a claim nobody checked. */
export function projectFacts(project: ProjectSummary): string[] {
  if (project.outcome.state !== "read") return [];
  const { queued, shipped } = project.tickets;
  return [
    project.agents.length === 0 ? "No agents" : `${project.busy} of ${project.agents.length} working`,
    ...(queued > 0 ? [`${queued} queued`] : []),
    ...(shipped > 0 ? [`${shipped} shipped`] : []),
  ];
}

/* ------------------------------------------------------------------- floor */

export interface FloorCounts {
  stopped: number;
  /** Tickets that wait on the operator, not the asks they are grouped in. */
  tickets: number;
  working: number;
  waiting: number;
  idle: number;
  queued: number;
  shipped: number;
}

export function floorCounts(reads: readonly ProjectRead[], nowMs: number): FloorCounts {
  const groups = attention(reads, nowMs);
  const projects = reads.map((read) => projectSummary(read, nowMs));
  return {
    stopped: groups["needs-you"].length,
    tickets: ticketAsks(reads, nowMs).reduce((sum, ask) => sum + ask.tickets.length, 0),
    working: groups.moving.length,
    waiting: groups.waiting.length,
    idle: groups.idle.length,
    queued: projects.reduce((sum, project) => sum + project.tickets.queued, 0),
    shipped: projects.reduce((sum, project) => sum + project.tickets.shipped, 0),
  };
}

/** The one line over the notes: how many projects they name. One that never answered is in both lists, and counts once. */
export function notesLine(reads: readonly ProjectRead[], failed: readonly string[]): string | null {
  const unread = new Set([...failed, ...reads.filter(({ outcome }) => outcome.state === "failed").map(({ id }) => id)]);
  return unread.size === 0 ? null : `${plural(unread.size, "project")} not read`;
}
