/**
 * The last harness reading, kept for the pages and the reconcile pass (#941).
 *
 * A reading fetches from the network and can take a minute and a half, so
 * nobody waits for one: whoever asks gets the last answer at once, and asking
 * is what starts the next one, at most every ten minutes. It holds no timer;
 * the reconcile pass asks every minute, whether or not a page is open.
 *
 * It also takes the Update button. Getting the new code can take minutes, more
 * than a request may, so a press is answered at once and goes on here; what came
 * of it is in the same view. From then on the agents reload one by one, as each
 * ends its iteration: the reading follows them, every {@link HARNESS_FOLLOW_MS}
 * and with no fetch, until none is left to wait for. Which agents that is comes
 * from the harness's own records, so a restart of the server loses none of it.
 */
import { basename } from "node:path";

import { harnessUpdatable, type HarnessUpdateRun, type HarnessVersionView } from "./contracts";
import type { HarnessUpdateAdapter } from "./harness-update-adapter";
import type { HarnessAnswer, HarnessCheckoutReading, HarnessReading, HarnessVersionAdapter } from "./harness-version-adapter";

/** How long a reading stands before the next one may begin. */
export const HARNESS_REFRESH_MS = 10 * 60_000;
/** The same while an asked agent has not reloaded yet; the reading is then of this machine alone. */
export const HARNESS_FOLLOW_MS = 15_000;
/** And while the only ones left are paused, which can be for days. */
export const HARNESS_FOLLOW_PAUSED_MS = 2 * 60_000;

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
  /**
   * Start an update of what the last reading shows can be updated, and answer
   * at once. A press while one is under way is the same one.
   */
  update(): { ok: true; startedAt: string } | { ok: false; why: string };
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

const worktreesOf = ({ loops }: HarnessLoops): string[] => [...new Set(loops.map(({ worktree }) => worktree))];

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
  updater: HarnessUpdateAdapter;
  loops: () => Promise<HarnessLoops>;
  /** Epoch milliseconds; defaults to `Date.now`. */
  now?: () => number;
}): HarnessVersionKeeper {
  const now = deps.now ?? ((): number => Date.now());
  let view: HarnessVersionView = { readAt: null, problem: null, loops: "unreadable", checkouts: [] };
  let episodes: readonly HarnessEpisode[] = [];
  let beganAt: number | null = null;
  /** When the last reading of any kind began. */
  let lookedAt: number | null = null;
  /** The reading under way; it never rejects. */
  let reading: Promise<void> | null = null;
  /** The worktrees of the last whole reading: listing them costs a process per project, and an update changes none. */
  let known: HarnessLoops | null = null;
  let run: HarnessUpdateRun | null = null;

  const latest = (): HarnessVersionView => ({ ...view, update: run });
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
        loops: found.map(({ worktree, ...loop }) => ({ project: ownerOf(worktree).project, loop: ownerOf(worktree).loop, ...loop })),
      })),
    };
    // The code arrived another way, as with an agent's own start: the next change is a new update, not that one failing.
    if (run !== null && run.endedAt !== null && run.problem !== null && !view.checkouts.some(harnessUpdatable)) run = { ...run, problem: null };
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
      known = listed;
      const answer: HarnessAnswer = await deps.adapter.read(worktreesOf(listed));
      if (answer.ok) settle(answer.reading, listed);
      else fail(answer.why);
    } catch {
      fail("the harness reading failed");
    }
  };
  /** The same with no fetch. One that fails leaves the last view: the next whole reading says it. */
  const follow = async (): Promise<void> => {
    try {
      const listed = known ?? (await deps.loops());
      const answer = await deps.adapter.read(worktreesOf(listed), "follow");
      if (answer.ok) settle(answer.reading, listed);
    } catch {
      // Tried again at the next turn.
    }
  };
  /** One at a time, or an older answer could land on a newer one. */
  const look = (how: () => Promise<void>): Promise<void> => {
    lookedAt = now();
    const taken = (reading ?? Promise.resolve()).then(how).finally(() => {
      if (reading === taken) reading = null;
    });
    reading = taken;
    return taken;
  };
  /** How long until the asked agents are looked at again; null when none is waited for. */
  const followEvery = (): number | null => {
    const waiting = view.checkouts.flatMap(({ loops }) => loops.map(({ reload }) => reload?.state));
    return waiting.includes("asked") ? HARNESS_FOLLOW_MS : waiting.includes("paused") ? HARNESS_FOLLOW_PAUSED_MS : null;
  };
  const refreshWhenDue = (): void => {
    if (reading !== null) return;
    const at = now();
    // `abs`: a clock set back must not hold the next reading off for as long.
    const passed = (since: number | null, ms: number): boolean => since === null || Math.abs(at - since) >= ms;
    const every = followEvery();
    if (passed(beganAt, HARNESS_REFRESH_MS)) {
      beganAt = at;
      void look(refresh);
    } else if (every !== null && passed(lookedAt, every)) void look(follow);
  };

  const updateAll = async (checkouts: readonly string[], startedAt: string): Promise<void> => {
    const answers = await Promise.all(
      checkouts.map((checkout) => deps.updater.update(checkout).catch(() => ({ problem: "The update failed.", failed: [] }))),
    );
    const owner = new Map((known?.loops ?? []).map((entry) => [entry.worktree, entry]));
    // Read before it is said to be over, or the page would offer the same update once more.
    await look(follow);
    run = {
      startedAt,
      endedAt: new Date(now()).toISOString(),
      problem: [...new Set(answers.flatMap(({ problem }) => (problem === null ? [] : [problem])))].join(" ") || null,
      failed: answers.flatMap(({ failed }) =>
        failed.map(({ worktree, loop, why }) => ({
          project: owner.get(worktree)?.project ?? "another project",
          loop: owner.get(worktree)?.loop ?? loop ?? basename(worktree),
          why,
        })),
      ),
    };
  };
  return {
    latest: () => {
      refreshWhenDue();
      return latest();
    },
    owed: () => {
      refreshWhenDue();
      return episodes;
    },
    update: () => {
      if (run !== null && run.endedAt === null) return { ok: true, startedAt: run.startedAt };
      if (view.readAt === null) return { ok: false, why: "Whether there is an update has not been checked yet. Try again in a minute." };
      const checkouts = view.checkouts.filter(harnessUpdatable).map(({ path }) => path);
      if (checkouts.length === 0) return { ok: false, why: "There is nothing to update now." };
      const startedAt = new Date(now()).toISOString();
      run = { startedAt, endedAt: null, problem: null, failed: [] };
      void updateAll(checkouts, startedAt);
      return { ok: true, startedAt };
    },
  };
}
