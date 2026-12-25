/**
 * The rules of the phone's Pipeline view of All projects (#1026): one stage at
 * a time, in it one fold per project with tickets there, and in that a row per
 * ticket, what went wrong first. The tickets and their state come from the
 * same rows as the desktop's table, so the two cannot disagree about one.
 *
 * React-free, so the rules can be tested without a DOM or a server. The root
 * typecheck reads this file without JSX, so it cannot take even a type from a
 * component: the words it shares with the desktop's are written out below.
 */
import { duration } from "./backlog-model";
import { actorName } from "./blocked-model";
import { plural } from "./doctor-model";
import type { ProjectRead } from "./factory-model";
import {
  age,
  type HeldKind,
  type PipelineRow,
  queueGroups,
  STAGE_COLUMNS,
  type StageColumn,
  type StageHealth,
  type StatusPart,
  type TicketChip,
  ticketNow,
  ticketVerdict,
  ticketWrong,
} from "./factory-views-model";
import { ticketsOutcome, ticketsPending } from "./floor-phone-model";
import { emptyFloorLine } from "./floor-reads-model";
import type { AddressTab } from "./panel-address";

/* ------------------------------------------------------------------ stages */

const STAGE_TITLE: Record<StageColumn, string> = { queued: "Queued", coding: "Coding", review: "PR and CI", shipped: "Shipped" };

export const STAGES: readonly (readonly [StageColumn, string])[] = STAGE_COLUMNS.map((stage) => [stage, STAGE_TITLE[stage]] as const);

/** The stage the view opens on: a red check is what most often needs a look. */
export const FIRST_STAGE: StageColumn = "review";

/* ------------------------------------------------------------------ ticket */

/** What is wrong with a ticket, worst first. Slow is not trouble: it still moves. */
export type Trouble = "failing" | "stopped" | "stuck";

const TROUBLES: readonly Trouble[] = ["failing", "stopped", "stuck"];

const isShipped = (chip: TicketChip): boolean => chip.pr?.state === "merged" || chip.shippedAt !== null;

export function chipTrouble(chip: TicketChip, nowMs: number): Trouble | null {
  if (isShipped(chip)) return null;
  if (chip.pr?.state === "failing") return "failing";
  if (chip.agent?.state === "blocked") return "stopped";
  if (chip.heldKind === "stuck") return "stuck";
  // Without a trail nobody knows how long it has been quiet, so the verdict would be a guess.
  const inFlight = chip.held === null && chip.trail !== null;
  return inFlight && ticketVerdict(chip, nowMs).text === "Stuck" ? "stuck" : null;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Where a ticket stands, for its row: who acts next when that is known, else the best its PR, hold or trail can say. */
export function standsLine(chip: TicketChip, nowMs: number): StatusPart {
  if (isShipped(chip)) {
    const ago = age(chip.shippedAt, nowMs);
    return { text: ago === null ? "Merged" : `Merged ${ago} ago`, tone: "good" };
  }
  const { act, held, pr, trail } = chip;
  const trouble = chipTrouble(chip, nowMs);
  const next = act === null ? null : `${actorName(act)}: ${act.line}`;
  if (pr?.state === "failing") {
    const failing = ticketNow(pr);
    return next === null ? failing : { ...failing, text: `${failing.text} · ${next}` };
  }
  // The claim's own words are "works on it": the row names the agent already, and of a stopped one they are not true.
  const claimOnly = act !== null && act.because === "claim" && act.running === true;
  if (act !== null && next !== null && !claimOnly) {
    // A held ticket's reason is its trouble; one in flight has to say it.
    const first = trouble !== null && held === null ? `${capital(trouble)} · ` : "";
    return { text: `${first}${next}`, tone: trouble !== null ? "bad" : act.who === "you" ? "warn" : "muted" };
  }
  if (held !== null) return { text: capital(held), tone: trouble !== null ? "bad" : "muted" };
  if (pr !== null) {
    const now = ticketNow(pr);
    // Green checks nobody has acted on for hours are not good news.
    return trouble === null ? now : { text: `${now.text} · ${trouble}`, tone: "bad" };
  }
  const wrong = trail === null ? null : ticketWrong(chip, nowMs);
  if (wrong !== null) return trouble === null ? wrong : { text: trouble === "stopped" ? `Stopped · ${wrong.text}` : wrong.text, tone: "bad" };
  // A stopped agent's ticket is not being coded, whether or not its trail was read.
  if (trouble !== null) return { text: capital(trouble), tone: "bad" };
  if (trail !== null && trail.ms !== null) return { text: `Being coded for ${duration(trail.ms)}`, tone: "muted" };
  return { text: trail !== null || chip.agent !== null ? "Being coded" : "Ready next", tone: "muted" };
}

/* ---------------------------------------------------------------- projects */

export interface StageGroup {
  key: "ready" | HeldKind | "all";
  /** Null for a stage that is one list. */
  title: string | null;
  chips: TicketChip[];
}

export interface StageProject {
  id: string;
  count: number;
  /** The fold's second line; null when the count says it all. */
  summary: string | null;
  /** The keys of its tickets with trouble. */
  troubled: string[];
  startsOpen: boolean;
  groups: StageGroup[];
}

/** Each group of the queue as its heading, and as it reads on from a count. */
const QUEUE_WORDS: Record<"ready" | HeldKind, { title: string; counted: string }> = {
  ready: { title: "Ready next", counted: "ready" },
  human: { title: "On a person", counted: "on a person" },
  stuck: { title: "Stuck", counted: "stuck" },
  blocked: { title: "Blocked behind another", counted: "blocked" },
  occupied: { title: "Behind a pick", counted: "behind a pick" },
};

/** "6 failing · 1 stopped", zeros left out; null when all are. */
function tally(counts: readonly (readonly [number, string])[]): string | null {
  const parts = counts.filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`);
  return parts.length === 0 ? null : parts.join(" · ");
}

function queued(chips: readonly TicketChip[]): Pick<StageProject, "summary" | "groups"> {
  // queueGroups drops a held ticket of no known kind; a ticket missing from the list is worse than one under a loose heading.
  const { ready, held } = queueGroups(chips.map((chip) => (chip.held !== null && chip.heldKind === null ? { ...chip, heldKind: "blocked" } : chip)));
  const kinds = [...(ready.length > 0 ? [{ kind: "ready" as const, chips: ready }] : []), ...held];
  return {
    summary: tally(kinds.map((group) => [group.chips.length, QUEUE_WORDS[group.kind].counted])),
    groups: kinds.map((group) => ({ key: group.kind, title: QUEUE_WORDS[group.kind].title, chips: group.chips })),
  };
}

function inHand(chips: readonly TicketChip[], nowMs: number): Pick<StageProject, "summary" | "groups"> {
  const having = (trouble: Trouble | null) => chips.filter((chip) => chipTrouble(chip, nowMs) === trouble);
  const troubled = TROUBLES.map((trouble) => ({ trouble, chips: having(trouble) }));
  return {
    summary: tally(troubled.map((group) => [group.chips.length, group.trouble])),
    groups: [{ key: "all", title: null, chips: [...troubled.flatMap((group) => group.chips), ...having(null)] }],
  };
}

function shipped(chips: readonly TicketChip[], nowMs: number): Pick<StageProject, "summary" | "groups"> {
  // The list is in the order of the PR numbers, so its first is not always the last to merge.
  const merged = chips.map((chip) => Date.parse(chip.shippedAt ?? "")).filter((ms) => !Number.isNaN(ms));
  const last = merged.length === 0 ? null : age(new Date(Math.max(...merged)).toISOString(), nowMs);
  return { summary: last === null ? null : `last ${last} ago`, groups: [{ key: "all", title: null, chips: [...chips] }] };
}

/**
 * The stage's folds: the projects with trouble first and open, or the first
 * one open when nothing is wrong. `pending` while some project's tickets are
 * still being read: nobody knows yet that nothing is wrong, and a fold opened
 * for that stays open.
 */
export function stageProjects(rows: readonly PipelineRow[], stage: StageColumn, nowMs: number, pending = false): StageProject[] {
  const projects = rows
    .filter((row) => row.columns[stage].length > 0)
    .map((row) => {
      const chips = row.columns[stage];
      return {
        id: row.id,
        count: chips.length,
        troubled: chips.filter((chip) => chipTrouble(chip, nowMs) !== null).map((chip) => chip.key),
        ...(stage === "queued" ? queued(chips) : stage === "shipped" ? shipped(chips, nowMs) : inHand(chips, nowMs)),
      };
    });
  const wrong = projects.filter((project) => project.troubled.length > 0);
  const fine = projects.filter((project) => project.troubled.length === 0);
  return [...wrong, ...fine].map((project, index) => ({ ...project, startsOpen: wrong.length > 0 ? project.troubled.length > 0 : index === 0 && !pending }));
}

/* ------------------------------------------------------------------- stage */

/** The stage's one line across every project, in the words of the desktop's column head. */
export function healthLine(stage: StageColumn, health: StageHealth, nowMs: number): StatusPart {
  const muted = (text: string): StatusPart => ({ text, tone: "muted" });
  switch (stage) {
    case "queued":
      return muted(health.queued.count === 0 ? "nothing queued" : `${health.queued.ready} ready · ${health.queued.held} held`);
    case "coding": {
      const { count, oldestMs, iterations } = health.coding;
      if (count === 0) return muted("nothing in hand");
      return muted(`${oldestMs === null ? "" : `oldest ${duration(oldestMs)} · `}${plural(iterations, "iteration")}`);
    }
    case "review": {
      const { count, failing, ciMs } = health.review;
      if (count === 0) return muted("no open PR");
      const onCi = ciMs > 0 ? ` · ${duration(ciMs)} on CI` : "";
      return failing > 0 ? { text: `${failing} failing${onCi}`, tone: "bad" } : { text: `none failing${onCi}`, tone: "good" };
    }
    case "shipped": {
      if (health.shipped.count === 0) return muted("nothing merged");
      const last = age(health.shipped.lastAt, nowMs);
      return muted(`${health.shipped.perHour.toFixed(1)}/h${last === null ? "" : ` · last ${last} ago`}`);
    }
  }
}

/** The rows worth staging: until a project's tickets are read, its agents on CI would pass for coding. */
export function readRows(rows: readonly PipelineRow[], reads: readonly ProjectRead[]): PipelineRow[] {
  const waits = new Set(reads.filter((read) => ticketsOutcome(read).state === "loading").map(({ id }) => id));
  return rows.filter(({ id }) => !waits.has(id));
}

/** The health line, or what keeps it from being one: a figure of a part of the projects is not the stage's. */
export function stageLine(stage: StageColumn, health: StageHealth, reads: readonly ProjectRead[], nowMs: number): StatusPart {
  if (ticketsPending(reads)) return { text: "Reading the tickets…", tone: "muted" };
  const line = healthLine(stage, health, nowMs);
  if (wholeReads(reads).every(({ outcome }) => outcome.state === "read")) return line;
  return { text: `${line.text} on the projects that were read`, tone: line.tone === "good" ? "muted" : line.tone };
}

/** Whether a ticket missing from the rows has really left them, by its key: its project's tickets were read. */
export function ticketsRead(reads: readonly ProjectRead[], key: string): boolean {
  const project = key.slice(0, key.lastIndexOf(":"));
  return wholeReads(reads).some(({ id, outcome }) => id === project && outcome.state === "read");
}

/** Each read with its tickets' outcome for its own: they may be what the stage lacks. */
const wholeReads = (reads: readonly ProjectRead[]): ProjectRead[] =>
  reads.map((read) => (read.outcome.state === "read" ? { ...read, outcome: ticketsOutcome(read) } : read));

const EMPTY_STAGE: Record<StageColumn, string> = {
  queued: "Nothing queued",
  coding: "Nothing in hand",
  review: "No open PR",
  shipped: "Nothing merged in the last 24 hours",
};

/** What stands for an empty stage. A project whose tickets were not read counts as not read: they may be in it. */
export function emptyStageLine(stage: StageColumn, reads: readonly ProjectRead[]): string {
  return emptyFloorLine(wholeReads(reads), { all: `${EMPTY_STAGE[stage]}.`, some: `${EMPTY_STAGE[stage]} on the projects that were read.` });
}

/**
 * The agents on no ticket, per project that has one: the ones that are up by
 * name, the rest as a count. The bench also has those on a ticket the row
 * shows under another agent, or in the queue: they hold one.
 */
export function offTicket(rows: readonly PipelineRow[]): { project: string; awake: string[]; down: number }[] {
  return rows
    .map((row) => ({ project: row.id, free: row.bench.filter((agent) => agent.issue === null) }))
    .filter(({ free }) => free.length > 0)
    .map(({ project, free }) => {
      const awake = free.filter((agent) => agent.state !== "down").map((agent) => agent.loop);
      return { project, awake, down: free.length - awake.length };
    });
}

/* ------------------------------------------------------------------- sheet */

/** What a second view over a ticket's sheet shows, off the name it was opened by, `tabKey`'s; null for any other name. */
export function sheetTab(view: string | null): AddressTab | null {
  const found = /^(ticket|pull):([1-9]\d*)(?::(.+))?$/.exec(view ?? "");
  if (found === null) return null;
  const [, kind, digits, repo] = found;
  const number = Number(digits);
  if (kind === "ticket") return repo === undefined ? { kind, number } : null;
  return repo === undefined ? { kind: "pull", number } : { kind: "pull", number, repo };
}
