/**
 * What the All projects page knows of each project's read, and what it says
 * about the ones it could not read. A project whose first read failed used to
 * reach the views as the same null overview as one still loading, and the
 * reason was dropped (#638); here every read ends in one outcome, and the
 * banner and the empty views take their words from it.
 *
 * React-free, so the rules can be tested without a DOM or a server.
 */
import type { DashboardOverview, FrontierRead } from "../contracts";
import type { ProjectRead, ReadOutcome } from "./factory-model";
import type { Read } from "./query-reads";

/** What the page last held of a project, null for what it never held. */
export interface KeptRead {
  dashboard: DashboardOverview | null;
  frontier: FrontierRead | null;
}

function outcomeOf(read: Read<DashboardOverview> | undefined, dashboard: DashboardOverview | null): ReadOutcome {
  // An overview in hand wins over a failed poll: the page still has the project to draw.
  if (dashboard !== null) return { state: "read" };
  if (read?.state === "error") return { state: "failed", message: read.message };
  return { state: "loading" };
}

/**
 * One project's read as the views take it. A failed or rebound read keeps what
 * the page last held: the Query layer forgets an entry nobody has held for a
 * minute, and a blip is not an empty project.
 */
export function projectRead(
  id: string,
  read: Read<DashboardOverview> | undefined,
  frontierRead: Read<FrontierRead | null> | undefined,
  kept: KeptRead,
): ProjectRead {
  const data = read === undefined || read.state === "loading" ? null : read.data;
  const dashboard = data ?? kept.dashboard;
  // A ready null is an answer (a project with no frontier) and replaces the
  // kept one; an error's null only says nothing was ever read.
  const frontierAnswered = frontierRead?.state === "ready" || (frontierRead?.state === "error" && frontierRead.data !== null);
  return {
    id,
    outcome: outcomeOf(read, dashboard),
    dashboard,
    frontier: frontierAnswered ? frontierRead.data : kept.frontier,
  };
}

/**
 * The banner's sentences, none when there is nothing to say. `failing` are the
 * projects whose overview or frontier read failed last. One that never
 * answered gets its own line with the reason instead of a place in the first
 * sentence, which promises an earlier read the page does not have.
 */
export function floorNotes(reads: readonly ProjectRead[], failing: readonly string[]): string[] {
  const unread = new Map<string, string>();
  for (const { id, outcome } of reads) if (outcome.state === "failed") unread.set(id, outcome.message);
  const stale = failing.filter((id) => !unread.has(id));
  const notes = [...unread].map(([id, message]) => `${id} could not be read: ${message}`);
  if (stale.length === 0) return notes;
  return [
    `Not read: ${stale.join(", ")}. Anything this page shows of ${stale.length === 1 ? "it" : "them"} is from an earlier read.`,
    ...notes,
  ];
}

/**
 * What a view with nothing to draw says. `all` is a claim about every project,
 * so it is only said once every one was read; `some` is for a floor read in part.
 */
export function emptyFloorLine(reads: readonly ProjectRead[], words: { all: string; some: string }): string {
  const count = (state: ReadOutcome["state"]) => reads.filter(({ outcome }) => outcome.state === state).length;
  const read = count("read");
  if (read === reads.length) return words.all;
  if (read > 0) return words.some;
  return count("loading") > 0 ? "Reading every project…" : "No project could be read.";
}
