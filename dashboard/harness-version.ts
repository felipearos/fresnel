/**
 * The last harness reading, kept for the pages and the reconcile pass (#941).
 *
 * A reading fetches from the network and can take a minute and a half, so
 * nobody waits for one: whoever asks gets the last answer at once, and asking
 * is what starts the next one, at most every ten minutes. It holds no timer;
 * the reconcile pass asks every minute, whether or not a page is open.
 */
import { basename } from "node:path";

import type { HarnessVersionView } from "./contracts";
import type { HarnessAnswer, HarnessCheckoutReading, HarnessReading, HarnessVersionAdapter } from "./harness-version-adapter";

/** How long a reading stands before the next one may begin. */
export const HARNESS_REFRESH_MS = 10 * 60_000;

/** One loop worktree of a registered project. */
export interface HarnessLoopWorktree {
  project: string;
  loop: string;
  worktree: string;
}

export interface HarnessLoops {
  loops: HarnessLoopWorktree[];
  /** False when a project could not be listed, so a loop may be missing. */
  complete: boolean;
}

/** One oldest missing commit of one checkout, which the operator is owed a notification about. */
export interface HarnessEpisode {
  checkout: string;
  commit: string;
  oldestAt: string;
  count: number;
  update: { command: string } | { why: string };
  /** The projects whose repository is the harness's own, in the order the loops were listed. */
  ownProjects: string[];
}

export interface HarnessVersionKeeper {
  /** The last view, at once; starts the next reading when it is due. */
  latest(): HarnessVersionView;
  /** What the last reading says the operator is owed; starts the next reading when it is due. */
  owed(): readonly HarnessEpisode[];
}

/**
 * Every loop worktree of the registered projects. A project that cannot be
 * read leaves the list incomplete instead of ending it.
 */
export async function harnessLoopsFrom(
  projects: readonly { project: string; read: () => Promise<{ loops: readonly { identity: string | null; worktree: string }[] }> }[],
): Promise<HarnessLoops> {
  const read = await Promise.all(
    projects.map(async ({ project, read: local }) => {
      try {
        const { loops } = await local();
        return loops.map(({ identity, worktree }) => ({ project, loop: identity ?? basename(worktree), worktree }));
      } catch {
        return null;
      }
    }),
  );
  return { loops: read.flatMap((loops) => loops ?? []), complete: read.every((loops) => loops !== null) };
}

const episodeOf = ({ path, owed, own, missing, update }: HarnessCheckoutReading, projectOf: (worktree: string) => string): HarnessEpisode[] =>
  !owed || missing === null || update === null
    ? []
    : [{
        checkout: path,
        commit: missing.oldestCommit,
        oldestAt: missing.oldestAt,
        count: missing.count,
        update,
        ownProjects: [...new Set(own.map(projectOf))],
      }];

export function createHarnessVersionKeeper(deps: {
  adapter: Pick<HarnessVersionAdapter, "read">;
  loops: () => Promise<HarnessLoops>;
  /** Epoch milliseconds; defaults to `Date.now`. */
  now?: () => number;
}): HarnessVersionKeeper {
  const now = deps.now ?? ((): number => Date.now());
  let view: HarnessVersionView = { readAt: null, problem: null, loops: "unreadable", checkouts: [] };
  let episodes: readonly HarnessEpisode[] = [];
  let beganAt: number | null = null;
  let running = false;

  const settle = (reading: HarnessReading, { loops, complete }: HarnessLoops): void => {
    // The first project to list a worktree keeps it.
    const byWorktree = new Map([...loops].reverse().map((entry) => [entry.worktree, entry]));
    // The adapter lets through only worktrees it was asked about.
    const ownerOf = (worktree: string): HarnessLoopWorktree => byWorktree.get(worktree)!;
    view = {
      readAt: new Date(now()).toISOString(),
      problem: null,
      // The loop that was not found may be one of the project nobody could list.
      loops: reading.loops === "none" && !complete ? "unreadable" : reading.loops,
      // Field by field: what is owed is the watchdog's, not the page's.
      checkouts: reading.checkouts.map(({ path, state, reason, missing, update, loops: found }) => ({
        path,
        state,
        reason,
        missing: missing === null ? null : { count: missing.count, oldestAt: missing.oldestAt, subjects: missing.subjects, more: missing.more },
        update,
        loops: found.map(({ worktree, harness }) => ({ project: ownerOf(worktree).project, loop: ownerOf(worktree).loop, harness })),
      })),
    };
    episodes = reading.checkouts.flatMap((checkout) => episodeOf(checkout, (worktree) => ownerOf(worktree).project));
  };
  const fail = (problem: string): void => {
    view = { readAt: new Date(now()).toISOString(), problem, loops: "unreadable", checkouts: [] };
    episodes = [];
  };

  const refresh = async (): Promise<void> => {
    try {
      // The registry itself may be unreadable: the CLI then answers for the starter's checkout.
      const listed = await deps.loops().catch((): HarnessLoops => ({ loops: [], complete: false }));
      const answer: HarnessAnswer = await deps.adapter.read([...new Set(listed.loops.map(({ worktree }) => worktree))]);
      if (answer.ok) settle(answer.reading, listed);
      else fail(answer.why);
    } catch {
      fail("the harness reading failed");
    } finally {
      running = false;
    }
  };
  const refreshWhenDue = (): void => {
    const at = now();
    // `abs`: a clock set back must not hold the next reading off for as long.
    if (running || (beganAt !== null && Math.abs(at - beganAt) < HARNESS_REFRESH_MS)) return;
    running = true;
    beganAt = at;
    void refresh();
  };
  return {
    latest: () => {
      refreshWhenDue();
      return view;
    },
    owed: () => {
      refreshWhenDue();
      return episodes;
    },
  };
}
