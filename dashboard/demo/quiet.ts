/**
 * Two demo projects whose state is the PROJECT's own, which no loop of a busy
 * project can show:
 *
 * - `night-batch`: put to sleep by its operator. Its loops are alive and
 *   parked at the boundary they reached, each still holding its ticket, and
 *   the rail draws a moon in place of a health dot.
 * - `status-page`: added and waiting on its setup pull request, the step
 *   between `new-docs` (needs setup) and a project that runs.
 *
 * `night-batch` is the crew engine's world frozen at the moment it fell
 * asleep: simulated up to `FELL_ASLEEP_AT`, stamped as of `ASLEEP_FOR` ago,
 * then each loop rewritten to what a sleeping project's supervisor records.
 * Nothing moves in it, which is the point of a sleep.
 *
 * Browser-safe: it imports only the demo's own browser-safe modules.
 */
import type { RuntimeLoop } from "../contracts";
import { crewFacts, type CrewSpec } from "./crew";
import { needsSetupFacts } from "./onboarding";
import { HOUR, LEASE_MS, MINUTE } from "./sim";
import type { DemoProjectFacts } from "./world";

export const NIGHT_BATCH_ID = "night-batch";
export const STATUS_PAGE_ID = "status-page";

/** How far into its day the project had run when it was put to sleep, in simulated ms. */
const FELL_ASLEEP_AT = 6 * HOUR + 17 * MINUTE;
/** How long ago that was: last night, whenever the visitor looks. */
const ASLEEP_FOR = 9 * HOUR + 40 * MINUTE;
const WHY = "the nightly import runs until 07:00 and the loops must not race it";

const NIGHT_BATCH: CrewSpec = {
  id: NIGHT_BATCH_ID,
  path: `/home/demo/${NIGHT_BATCH_ID}`,
  repoUrl: `https://github.com/example-org/${NIGHT_BATCH_ID}`,
  baseBranch: "trunk",
  tracker: { kind: "github", prefix: "#", link: `https://github.com/example-org/${NIGHT_BATCH_ID}/issues/{n}` },
  // Made-up work on a nightly data pipeline. Fictional by house rule 5.
  titles: [
    "Resume an import from the last committed batch",
    "Skip a row that fails validation and report it",
    "Write the import's summary to the run log",
    "Deduplicate customers by normalised email",
    "Stream the source file instead of loading it whole",
    "Add a dry-run flag to the importer",
    "Alert when an import takes twice its usual time",
    "Partition the events table by month",
    "Backfill the missing country codes",
    "Compress archived batches older than 90 days",
    "Retry a batch once when the warehouse times out",
    "Record each batch's row count and checksum",
  ],
  errors: ["Import aborted: the source file ended mid-row", "Warehouse connection reset during a batch"],
  tests: ["jobs/import.test.ts > resumes after a crash", "jobs/dedupe.test.ts > merges two spellings of one email"],
  coders: ["ada", "bo"],
  medic: null,
  doctor: "doc",
  triager: "tria",
  sentinel: null,
  verifier: null,
  initialReady: 14,
  initialUntriaged: 3,
  openBacklogCap: 18,
  firstIssue: 301,
  firstPr: 701,
  firstBuild: 6001,
};

const STATUS_PAGE: CrewSpec = {
  ...NIGHT_BATCH,
  id: STATUS_PAGE_ID,
  path: `/home/demo/${STATUS_PAGE_ID}`,
  repoUrl: `https://github.com/example-org/${STATUS_PAGE_ID}`,
  baseBranch: "main",
  tracker: { kind: "linear", prefix: "STA-", link: "https://linear.app/example-org/issue/STA-{n}" },
};

/** `night-batch`'s facts: its day up to the sleep, every loop parked since. */
export function nightBatchFacts(seed: number, nowMs: number): DemoProjectFacts {
  const since = new Date(nowMs - ASLEEP_FOR).toISOString();
  const now = new Date(nowMs).toISOString();
  // As of the moment it fell asleep: every stamp the engine writes is that much older.
  const frozen = crewFacts(NIGHT_BATCH, seed, FELL_ASLEEP_AT, nowMs - ASLEEP_FOR);
  const loops: RuntimeLoop[] = frozen.snapshot.loops.map((loop) => {
    const state = loop.state!;
    const presence = loop.presence!;
    // What the supervisor records once per hold (`ralph.sh`'s control-hold): the stage and what holds it.
    const next = state.phase === undefined ? "" : ` before ${state.phase}`;
    const lastEvent = { name: "control-hold", at: since, detail: `sleep${next}: ${WHY}` };
    return {
      ...loop,
      // Alive and polling for the wake, so neither running nor stopped; it waits on nobody but the wake.
      loopStatus: "idle",
      state: { ...state, stage: "paused", heartbeat: now, lastEvent },
      presence: {
        ...presence,
        status: "idle",
        observedAt: now,
        actors: [],
        step: null,
        recent: [{ stage: "orchestrator", label: lastEvent.name, at: since, iteration: presence.iteration?.index ?? null, run: presence.run }],
      },
    };
  });
  const claims = frozen.snapshot.claims!;
  return {
    ...frozen,
    project: { ...frozen.project, addedAt: new Date(nowMs - 60 * 24 * HOUR).toISOString() },
    snapshot: {
      ...frozen.snapshot,
      loops,
      // The parked loops keep their leases alive: a sleeping project gives up no claim.
      claims: { ...claims, leases: (claims.leases ?? []).map((lease) => ({ ...lease, heartbeatAt: now, expiresAt: new Date(nowMs + LEASE_MS).toISOString() })) },
      frontier: { ...frozen.snapshot.frontier!, readAt: now },
    },
    sleep: { asleep: true, since, why: WHY, by: "dashboard", until: null, problem: null },
  };
}

/** `status-page`'s facts: registered, its setup PR open with checks still running. */
export function statusPageFacts(nowMs: number): DemoProjectFacts {
  // Added two hours ago; nothing is simulated until the PR merges, which the demo never does for it.
  const facts = needsSetupFacts(STATUS_PAGE, "github", 0, 2 * HOUR, nowMs);
  return {
    ...facts,
    setup: {
      project: STATUS_PAGE_ID,
      status: "setup-pending",
      baseBranch: STATUS_PAGE.baseBranch,
      pr: {
        number: 3,
        url: `${STATUS_PAGE.repoUrl}/pull/3`,
        checks: { total: 5, passed: 2, failed: 1, pending: 2 },
        recap: {
          loops: ["ralph", "rita", "tria"],
          requiredChecks: ["test", "build", "lint"],
          tracker: { kind: "linear", key: "STA" },
          secrets: { runner: "doppler", project: STATUS_PAGE_ID, config: "dev" },
        },
      },
    },
  };
}
