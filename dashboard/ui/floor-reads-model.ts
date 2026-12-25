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

/** What Matrix and Lanes say with no agent to draw; one place, so the two cannot drift apart. */
export const NO_AGENTS = { all: "No agents on any project.", some: "No agents on the projects that were read." };

function outcomeOf(read: Read<DashboardOverview> | undefined, dashboard: DashboardOverview | null, kept: ReadOutcome | undefined): ReadOutcome {
  // An overview in hand wins over a failed poll: the page still has the project to draw.
  if (dashboard !== null) return { state: "read" };
  if (read?.state === "error") return { state: "failed", message: read.message };
  // A change to the project list rebinds every read, and the Query layer drops
  // an error with no data behind it: the last reason stands until the new read
  // settles, or the card would go back to "Reading…".
  if (kept?.state === "failed") return kept;
  return { state: "loading" };
}

/** The same for the tickets. A frontier with no view is unknown, never an empty backlog, however well the request went. */
function ticketsOf(read: Read<FrontierRead | null> | undefined, answered: boolean, frontier: FrontierRead | null, kept: ReadOutcome | undefined): ReadOutcome {
  if (answered) return frontier !== null && frontier.view === null ? { state: "failed", message: frontier.problem ?? "no reason given" } : { state: "read" };
  if (kept?.state === "read") return kept;
  if (read?.state === "error") return { state: "failed", message: read.message };
  return kept ?? { state: "loading" };
}

/**
 * One project's read as the views take it. A failed or rebound read keeps what
 * the page last held: the Query layer forgets an entry nobody has held for a
 * minute, and a blip is not an empty project. `kept` is what this returned for
 * the project last time, undefined the first time.
 */
export function projectRead(
  id: string,
  read: Read<DashboardOverview> | undefined,
  frontierRead: Read<FrontierRead | null> | undefined,
  kept: ProjectRead | undefined,
): ProjectRead {
  const data = read === undefined || read.state === "loading" ? null : read.data;
  const dashboard = data ?? kept?.dashboard ?? null;
  // A ready null is an answer (a project with no frontier) and replaces the
  // kept one; an error's null only says nothing was ever read.
  const frontierAnswered = frontierRead?.state === "ready" || (frontierRead?.state === "error" && frontierRead.data !== null);
  const frontier = frontierAnswered ? frontierRead.data : (kept?.frontier ?? null);
  return {
    id,
    outcome: outcomeOf(read, dashboard, kept?.outcome),
    dashboard,
    frontier,
    tickets: ticketsOf(frontierRead, frontierAnswered, frontier, kept?.tickets),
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
