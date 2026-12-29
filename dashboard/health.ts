/**
 * Project health: how the switcher sees the projects the operator is not
 * looking at.
 *
 * Only the selected project gets the full snapshot (`gh` issues, frontier,
 * claims, usage tails, timeline). Every other one is read locally: the
 * adapter's local read (`loop-state status --json` and the cached project
 * config) and `controls status --json` per roster worktree. Never `gh`. A poll
 * gets an answer up to `HEALTH_TTL_MS` old; only the change stream reads past
 * that cache, at most every `HEALTH_PRODUCER_MIN_MS` (`liveHealth`).
 *
 * `projectHealth` is the pure half; `readProjectHealth` gathers its inputs
 * through injected reads, and a project that cannot be read is `unknown` with
 * its reason, never a failed response.
 */
import type {
  HealthProblemKind,
  Liveness,
  LocalSnapshot,
  LoopStatus,
  NeedsYouReason,
  ProjectHealth,
  ProjectHealthView,
  ProjectSleepView,
  Stage,
} from "./contracts";
import type { ControlStatusRead } from "./control-adapter";
import { supervisorShown } from "./crew-view";

/** How long one project's health is served before it is read again. */
export const HEALTH_TTL_MS = 30_000;

/** How many `controls status` reads run at once for one project. */
const CONTROL_READS_AT_ONCE = 4;

/** One roster loop's checkout, as the health read sees it. */
export interface HealthLoop {
  loop: string;
  /** The repository of the checkout, by key; absent in a project of one. */
  repo?: string;
  loopStatus: LoopStatus;
  control: ControlStatusRead;
  supervisor: Liveness;
  stage: Stage | null;
  lastEvent: string | null;
}

/**
 * Why a loop waits on the operator, if it does. An approval hold asks a
 * question; a failed stop wants a look; a block wants unblocking. A pause the
 * operator placed is theirs already and waits on nothing new.
 */
export function needsYouFor(loop: HealthLoop): NeedsYouReason | null {
  const hold = loop.control.kind === "record" ? loop.control.record.hold : null;
  if (hold?.kind === "approval") return "approval";
  if (loop.loopStatus === "failed") return "errored";
  if (loop.loopStatus === "blocked" && hold?.kind !== "pause") return "blocked";
  return null;
}

/** A loop status that says the dashboard cannot vouch for the loop. */
const DEGRADED_STATUSES: readonly LoopStatus[] = ["stale", "orphaned", "unknown"];

/** Fold one project's loops into its health. Pure: the read time is an argument. */
export function projectHealth(project: string, loops: readonly HealthLoop[], readAt: string): ProjectHealthView {
  const crew = byLoop(loops);
  const needs = crew.flatMap(({ loop, supervisors }) => {
    const reason = supervisors.map(needsYouFor).find((each) => each !== null) ?? null;
    return reason === null ? [] : [{ loop, reason }];
  });
  const running = crew.filter(({ supervisors }) => supervisors.some((loop) => loop.loopStatus === "running")).length;
  const degraded = loops.some(
    (loop) => DEGRADED_STATUSES.includes(loop.loopStatus) || loop.control.kind === "unreadable",
  );
  const health: ProjectHealth =
    needs.length > 0 ? "needs-you" : degraded ? "degraded" : running > 0 ? "running" : "idle";
  const agents = crew.map(({ supervisors }) => {
    const { loop, loopStatus, supervisor, stage, lastEvent } = supervisors[0]!;
    return { loop, loopStatus, supervisor, stage, lastEvent };
  });
  return { project, readAt, health, needsYou: needs.length, needs, loops: crew.length, running, agents, problem: null };
}

/**
 * One entry per agent, whatever number of repositories it has a supervisor in
 * (#927), with the supervisor its row reads first. In a project of one
 * repository two checkouts of one name stay two, as before.
 */
function byLoop(loops: readonly HealthLoop[]): { loop: string; supervisors: HealthLoop[] }[] {
  const crew: { loop: string; supervisors: HealthLoop[] }[] = [];
  for (const loop of loops) {
    const same = loop.repo === undefined ? undefined : crew.find((entry) => entry.loop === loop.loop);
    if (same === undefined) crew.push({ loop: loop.loop, supervisors: [loop] });
    else same.supervisors.push(loop);
  }
  return crew.map(({ loop, supervisors }) => {
    const shown = supervisorShown(supervisors.map((entry) => ({ entry, loopStatus: entry.loopStatus, supervisor: entry.supervisor, state: entry.stage === null ? null : { stage: entry.stage } })));
    return { loop, supervisors: [...supervisors].sort((a, b) => Number(b === shown?.entry) - Number(a === shown?.entry)) };
  });
}

/**
 * Which kind of unreadable a failed local read is. The reason crosses a
 * process boundary as text (`project-config` exits with a message), so this
 * matches the phrases `loop/project-config.ts` and the adapter's roster read write; anything it does not know is
 * `unreadable` and keeps its raw reason, never a wrong plain one.
 */
export function problemKindOf(problem: string): HealthProblemKind {
  // The adapter's roster read, which looks at the folder once the config read failed.
  if (/the project folder .* does not exist/.test(problem)) return "missing";
  // `loadProjectConfig`'s missing-file message, through the roster read's wrapper.
  if (/opts in to the harness|\.ralph\/config\.json \(ENOENT\)/.test(problem)) return "not-set-up";
  // `parseProjectConfig`: a file that is there but does not validate or parse.
  if (/config\.json is (invalid|not valid JSON)/.test(problem)) return "invalid-config";
  return "unreadable";
}

/** A project that could not be read: nothing is claimed about its loops. */
export function unknownHealth(
  project: string,
  readAt: string,
  problem: string,
  problemKind: HealthProblemKind = problemKindOf(problem),
): ProjectHealthView {
  return { project, readAt, health: "unknown", needsYou: 0, needs: [], loops: 0, running: 0, problem, problemKind };
}

/** A sleep read as the health carries it: absent when it could not be read, null while awake. */
export function healthSleep(view: ProjectSleepView): ProjectHealthView["sleep"] {
  if (view.problem !== null) return undefined;
  if (!view.asleep) return null;
  // Asleep with no "since" is a marker the page cannot read: unknown, not awake.
  return view.since === null ? undefined : { since: view.since, why: view.why, until: view.until };
}

/** The health with its sleep attached, when one was read; a sleep that fails costs only the moon. */
async function withSleep(view: ProjectHealthView, sleep: (() => Promise<ProjectSleepView>) | undefined): Promise<ProjectHealthView> {
  if (sleep === undefined) return view;
  const read = await sleep().catch(() => null);
  const carried = read === null ? undefined : healthSleep(read);
  return carried === undefined ? view : { ...view, sleep: carried };
}

/**
 * Read one project's health: its local snapshot, then the control record of
 * each roster loop's checkout. Checkouts git reports gone or prunable are
 * reconciliation, not loops, and are not read.
 */
export async function readProjectHealth({
  project,
  local,
  controlStatus,
  sleep,
  now = () => Date.now(),
}: {
  project: string;
  local: () => Promise<LocalSnapshot>;
  controlStatus: (worktree: string) => Promise<ControlStatusRead>;
  /** The project's sleep, for the rail's moon; cached by the caller, since the marker rarely changes. */
  sleep?: () => Promise<ProjectSleepView>;
  now?: () => number;
}): Promise<ProjectHealthView> {
  let snapshot: LocalSnapshot;
  try {
    snapshot = await local();
  } catch (error) {
    return unknownHealth(project, new Date(now()).toISOString(), error instanceof Error ? error.message : String(error));
  }
  const targets = snapshot.loops.filter(
    (entry): entry is typeof entry & { identity: string } =>
      entry.identity !== null && entry.worktreeStatus !== "orphaned" && entry.worktreeStatus !== "prunable",
  );
  const loops: HealthLoop[] = [];
  for (let offset = 0; offset < targets.length; offset += CONTROL_READS_AT_ONCE) {
    const batch = targets.slice(offset, offset + CONTROL_READS_AT_ONCE);
    loops.push(
      ...(await Promise.all(
        batch.map(async (entry) => ({
          loop: entry.identity,
          ...(entry.repo === undefined ? {} : { repo: entry.repo }),
          loopStatus: entry.loopStatus,
          supervisor: entry.supervisor,
          stage: entry.state?.stage ?? null,
          lastEvent: entry.state?.lastEvent?.name ?? null,
          control: await controlStatus(entry.worktree).catch(
            (error: unknown): ControlStatusRead => ({
              kind: "unreadable",
              why: error instanceof Error ? error.message : String(error),
            }),
          ),
        })),
      )),
    );
  }
  return withSleep(projectHealth(project, loops, new Date(now()).toISOString()), sleep);
}

/** A cached read, and a way to hand it a fresher value read elsewhere. */
export type CachedRead<T> = (() => Promise<T>) & {
  /** Serve `value` as if just read: a fresh TTL from now. */
  prime(value: T): void;
  /** Forget the cached answer: the next caller reads afresh (a write this page made). */
  invalidate(): void;
  /** Bumped by every prime and invalidate: a value read before a bump is older than what the cache knows. */
  version(): number;
};

/**
 * Serve one read for `ttlMs`: callers that arrive while it is fresh get the
 * same answer, and callers that arrive while it is in flight share it. A read
 * that throws is not kept, so the next caller asks again. `prime` (#729) lets
 * the change stream's own uncached read replace a stale answer, so the page's
 * refresh after the stream names the change sees it, not the old one for 30s.
 */
export function cachedRead<T>(read: () => Promise<T>, ttlMs: number, now: () => number = () => Date.now()): CachedRead<T> {
  let cached: { at: number; value: T } | null = null;
  let inFlight: Promise<T> | null = null;
  let primed = 0;
  const served = () => {
    if (cached !== null && now() - cached.at < ttlMs) return Promise.resolve(cached.value);
    if (inFlight !== null) return inFlight;
    const primedAtStart = primed;
    const mine: Promise<T> = read()
      .then((value) => {
        // A prime while this read was out is newer than it: keep the prime.
        if (primed === primedAtStart) cached = { at: now(), value };
        return value;
      })
      .finally(() => {
        // An invalidate may have let a newer read start meanwhile: leave that one.
        if (inFlight === mine) inFlight = null;
      });
    inFlight = mine;
    return mine;
  };
  return Object.assign(served, {
    prime(value: T): void {
      primed += 1;
      cached = { at: now(), value };
    },
    invalidate(): void {
      // Counted like a prime, so a read already out cannot cache its older answer.
      primed += 1;
      cached = null;
      // A read already out predates the write: the next caller starts its own.
      inFlight = null;
    },
    version: () => primed,
  });
}

/** The least time between two stream reads of one project's health (#729): the page's old poll. */
export const HEALTH_PRODUCER_MIN_MS = 5_000;

/**
 * One project's health two ways (#729): `health`, the 30s cached read the
 * switcher asks, and `producer`, the uncached read the change stream hashes.
 * The producer reads the local snapshot once and primes the cache with what it
 * found, so the page's refresh after the stream names the change is served
 * the new health. A local read that throws throws out of the producer — the
 * hub keeps its last hash — and primes nothing. Its value carries each
 * loop's `worktree`, the dirs whose files can move the health.
 */
export function liveHealth({
  project,
  local,
  controlStatus,
  sleep,
  ttlMs = HEALTH_TTL_MS,
  minIntervalMs = HEALTH_PRODUCER_MIN_MS,
  now = () => Date.now(),
}: {
  project: string;
  local: () => Promise<LocalSnapshot>;
  controlStatus: (worktree: string) => Promise<ControlStatusRead>;
  sleep?: () => Promise<ProjectSleepView>;
  ttlMs?: number;
  minIntervalMs?: number;
  now?: () => number;
}): {
  health: CachedRead<ProjectHealthView>;
  producer: {
    compute: () => Promise<{ health: ProjectHealthView; loops: { worktree: string }[] }>;
    minIntervalMs: number;
  };
} {
  const health = cachedRead(() => readProjectHealth({ project, local, controlStatus, sleep, now }), ttlMs, now);
  return {
    health,
    producer: {
      // One read costs the loop-state CLI and a `controls status` per loop:
      // a busy project's health is re-read no oftener than the old poll did.
      minIntervalMs,
      compute: async () => {
        const startedAt = health.version();
        const snapshot = await local();
        const view = await readProjectHealth({ project, local: async () => snapshot, controlStatus, sleep, now });
        // A sleep or wake while this read was out invalidated the cache: what
        // was read may predate it, so it is not primed over the change.
        if (health.version() === startedAt) health.prime(view);
        return { health: view, loops: snapshot.loops.map((loop) => ({ worktree: loop.worktree })) };
      },
    },
  };
}
