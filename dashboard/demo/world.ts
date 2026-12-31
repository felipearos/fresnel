/**
 * The demo world (#99): ten fictional projects. `tiny-cli`, worked by one coder
 * loop, `ralph`, simulated from a seed — and beside it four projects the crew
 * engine (`crew.ts`) runs from a `CrewSpec` each: `acme-shop`, worked by one
 * coder and every supporting role the engine has (#101), then the fleet at
 * scale (`fleet.ts`, #102): `storefront` (five coders on GitHub), `pocket`
 * (Linear) and `ledger-api` (Jira). Then `legacy-portal` (#103), the bad day
 * the operator practises the loop controls on: `bad-day.ts` replays it with the operator's commands applied, and
 * `bad-day-facts.ts` turns that replay into raw facts. Then three laid out
 * beside the clock rather than simulated: `kitchen-sink` (`showcase.ts`), the
 * gallery holding every state the page can draw, and `night-batch` (asleep)
 * and `status-page` (its setup PR open), both in `quiet.ts`. Last `new-docs`
 * (#104), a project not set up yet, and any project the operator adds
 * (`onboarding.ts`): each runs nothing until its setup.
 *
 * It answers with RAW FACTS in the shapes the live dashboard's CLIs produce —
 * a `RuntimeSnapshot` and each loop's control read — and never with views: the
 * live pure functions (`aggregateDashboard`, `projectControlView`,
 * `projectHealth`) build those from these facts, so the demo shows exactly
 * what the real page would.
 *
 * Browser-safe on purpose: it imports only `../contracts`, erased types and
 * the demo's own browser-safe modules, and never reads a clock or
 * `Math.random`. The world is its seed, how much simulated time has passed,
 * and the operator's commands and edits, each stamped with the simulated ms
 * it was issued at; every fact is replayed from those, which is what makes one
 * big step and many small ones land on the same world.
 */
import {
  PHASES,
  type CheckoutReport,
  type CiWaitsView,
  type FrontierView,
  type IssueHistoryView,
  type JournalEntryView,
  type Phase,
  type ProjectSetupView,
  type ProjectSleepView,
  type ProjectView,
  type PullStatusView,
  type RuntimeLoop,
  type ReviewerPullsView,
  type ReviewerRules,
  type RuntimeSnapshot,
  type SentinelIssuesView,
  type SentinelRules,
} from "../contracts";
import type { ControlStatusRead } from "../control-adapter";
import type { RawHistory } from "../records";
import { BAD_DAY_ID, type DemoCommand } from "./bad-day";
import { badDayFacts } from "./bad-day-facts";
import { ACME_SHOP, crewFacts, type CrewSpec, type RosterChange } from "./crew";
import { LEDGER_API, POCKET, STOREFRONT } from "./fleet";
import { demoLearnings } from "./learnings";
import { NEW_DOCS, NEW_DOCS_ID, addedSpec, needsSetupFacts } from "./onboarding";
import { SHOWCASE_ID } from "./page-context";
import { NIGHT_BATCH_ID, STATUS_PAGE_ID, nightBatchFacts, statusPageFacts } from "./quiet";
import { showcaseFacts } from "./showcase";
import {
  HISTORY_LIMIT,
  HOUR,
  HOST,
  IDLE_MS,
  JOURNAL_WINDOW,
  LEASE_MS,
  MINUTE,
  NAME_EPOCH_MS,
  PHASE_LABELS,
  PHASE_MS,
  idleControls,
  jitter,
  journalName,
  mulberry32,
  notificationText,
  orchestratorActor,
  runningLoop,
  slugOf,
  stamperOf,
} from "./sim";

/** The seed the demo starts from when nobody picks one. */
export const DEMO_SEED = 1;
/** How many simulated ms pass per real ms by default; the router reads it. */
export const DEMO_SPEED = 10;

/** The whole world: plain, serialisable, and enough to replay every fact. */
export interface DemoWorld {
  readonly seed: number;
  /** Simulated ms since the world was created. */
  readonly elapsedMs: number;
  /** The operator's commands, in the order they were issued; only `legacy-portal` acts on them. */
  readonly commands: readonly DemoCommand[];
  /** The operator's roster and onboarding edits (#104), in the order they were issued. */
  readonly edits: readonly DemoEdit[];
  /**
   * How long the crew engine's seeded projects had already run when the world
   * was created (`CREW_WARM_MS` in the browser, 0 for a world that starts
   * empty). Fixed for the world's life.
   */
  readonly warmMs: number;
}

/**
 * One operator edit to the projects (#104), stamped with the simulated ms it
 * was issued at. An edit naming a project it cannot apply to is ignored.
 */
export type DemoEdit =
  | { kind: "add-agent"; at: number; project: string; name: string }
  | { kind: "remove-agent"; at: number; project: string; name: string }
  | { kind: "start-agent"; at: number; project: string; name: string }
  | { kind: "add-project"; at: number; project: string; path: string; repo: string | null }
  | { kind: "setup"; at: number; project: string }
  /**
   * The operator marked `loop`'s alerts read (#105). `through` is SIMULATED ms
   * (in a project of `fixedAges`, minus the marked alert's age), not the ISO
   * the page sent: every read restamps the alerts against the real clock, so a
   * stored ISO would drift off the alerts it covered. The world itself ignores
   * it; the router folds it into the notification feeds.
   */
  | { kind: "mark-read"; at: number; project: string; loop: string; through: number }
  /**
   * The operator saved `project`'s lineup (#105): `view` is the project's view
   * of `models.json` as the editor sent it. The crew ignores it; the router
   * merges each project's views into the demo's seeded file at every read.
   */
  | { kind: "lineup"; at: number; project: string; view: Record<string, unknown> }
  /**
   * The operator renamed, set or removed a push device (#871, #873). The devices are the
   * host's, so these name no project: the world ignores them, and `push.ts`
   * replays them over its seeded devices. A `push-choose` holds the patch as
   * it was asked: a part it did not name is absent, not a copy of what stood.
   */
  | { kind: "push-rename"; at: number; device: string; name: string }
  | { kind: "push-choose"; at: number; device: string; kinds?: Record<string, boolean>; projects?: string[] | null }
  | { kind: "push-remove"; at: number; device: string }
  /**
   * The operator pressed Update. The harness is the host's too; `pressedAt` is
   * REAL ms, since the page compares it with the answer it was given.
   */
  | { kind: "harness-update"; at: number; pressedAt: number };

export interface DemoProjectFacts {
  project: ProjectView;
  snapshot: RuntimeSnapshot;
  controls: Record<string, ControlStatusRead>;
  /** The project's setup as the onboarding CLI reports it: ready but for `status-page` and a project not set up yet. */
  setup: ProjectSetupView;
  /** The project's sleep as the sleep CLI reports it: only `night-batch` sleeps. */
  sleep: ProjectSleepView;
  /** The ci-doctor's raw ci-health store, as `foldCiHealth` reads it; null where no doctor runs. */
  ciStore: unknown | null;
  /** How long iterations waited on CI and the merge queue, read from the loops' logs; absent where the demo has none to show. */
  ciWaits?: CiWaitsView;
  /** Each roster loop's raw `.ralph/logs/notifications.jsonl` text, "" for a loop that raised nothing. */
  notifications: Record<string, string>;
  /**
   * Set when every stamp is the read's instant less a fixed age, so the alerts
   * stand beside the world's clock instead of ageing on it: the router then
   * dates the read marks by age too, or the alerts would overtake them (#1077).
   */
  fixedAges?: true;
  /** The sentinel's rules and issue store as its CLI prints them; null where no sentinel runs. */
  sentinel: { rules: SentinelRules; issues: SentinelIssuesView } | null;
  /** The reviewer's rules (defaults filled in) and pull store as its CLI prints them; null where no reviewer runs. */
  reviewer: { rules: ReviewerRules; pulls: ReviewerPullsView } | null;
  /** Each roster loop's raw operator history; absent where no command can reach the project (it reads as no records). */
  history?: Record<string, RawHistory>;
  /** Each roster loop's checkout; absent where the demo reports every checkout clean. */
  checkouts?: Record<string, CheckoutReport>;
}

const PROJECT_ID = "tiny-cli";
const BASE_BRANCH = "main";
const REPO_URL = "https://github.com/example-org/tiny-cli";
const LOOP = "ralph";
const RUN = `run-${LOOP}-01`;
const WORKTREE = "/home/demo/worktrees/ralph-loop";

/** Issue numbers start here; PR numbers from `FIRST_PR`, so the two never collide in the demo. */
const FIRST_ISSUE = 101;
const FIRST_PR = 201;
/** Open issues filed before the demo began. */
const INITIAL_BACKLOG = 5;
/** A new issue arrives each time a claim would leave fewer than this many ready. */
const READY_FLOOR = 4;
/** Made-up work on a small CLI. Fictional by house rule 5: no real repo, person or company. */
const TITLES: readonly string[] = [
  "Add a --json flag to `tiny list`",
  "Colour the `tiny status` output when stdout is a TTY",
  "Read defaults from ~/.config/tiny/config.toml",
  "Exit non-zero when `tiny check` finds a problem",
  "Show a hint when a subcommand is misspelt",
  "Add `tiny completion` for bash and zsh",
  "Paginate `tiny list` past 100 rows",
  "Respect NO_COLOR in every subcommand",
  "Add a --quiet flag to `tiny sync`",
  "Print elapsed time with `tiny run --timings`",
  "Sort `tiny list` by name with --sort",
  "Document every flag in `tiny help`",
  "Retry `tiny fetch` once on a dropped connection",
  "Add `tiny version --short`",
  "Warn when the config file has an unknown key",
  "Trim trailing whitespace in `tiny fmt`",
];

/**
 * Issue `index`'s title. Titles come in shuffled cycles of the pool, each cycle
 * shuffled from the seed, so a different seed files a different backlog.
 */
function titleOf(seed: number, index: number): string {
  const cycle = Math.floor(index / TITLES.length);
  const random = mulberry32((seed * 7919 + cycle * 104_729) >>> 0);
  const order = TITLES.map((_, position) => position);
  for (let position = order.length - 1; position > 0; position--) {
    const other = Math.floor(random() * (position + 1));
    [order[position], order[other]] = [order[other]!, order[position]!];
  }
  return TITLES[order[index % TITLES.length]!]!;
}

/** One ticket's run through the coder, every boundary in simulated ms. */
interface TicketRun {
  index: number;
  issue: number;
  pr: number;
  title: string;
  claimAt: number;
  /** When each phase starts; the next phase's start (or `mergeAt`) ends it. */
  phaseAt: Record<Phase, number>;
  mergeAt: number;
}

/**
 * Every ticket the coder has claimed by `elapsed`, oldest first, replayed from
 * the seed. One ticket follows the last one's merge, so the schedule never
 * depends on how the caller stepped the clock.
 */
function schedule(seed: number, elapsed: number): TicketRun[] {
  const random = mulberry32(seed);
  const runs: TicketRun[] = [];
  let at = 0;
  for (let index = 0; ; index++) {
    // Draw every duration of the ticket up front, in a fixed order, so the
    // stream of numbers is the same whatever `elapsed` is.
    const idle = jitter(IDLE_MS, random);
    const durations = PHASES.map((phase) => jitter(PHASE_MS[phase], random));
    const claimAt = at + idle;
    if (claimAt > elapsed) return runs;
    const phaseAt = {} as Record<Phase, number>;
    let cursor = claimAt;
    PHASES.forEach((phase, position) => {
      phaseAt[phase] = cursor;
      cursor += durations[position]!;
    });
    runs.push({
      index,
      issue: FIRST_ISSUE + index,
      pr: FIRST_PR + index,
      title: titleOf(seed, index),
      claimAt,
      phaseAt,
      mergeAt: cursor,
    });
    at = cursor;
  }
}

/**
 * When issue `index` was filed. The first few predate the demo; after that one
 * arrives with each claim that would drop the ready backlog under the floor,
 * so the coder never runs dry.
 */
function filedAt(index: number, runs: readonly TicketRun[]): number | null {
  if (index < INITIAL_BACKLOG) return -(INITIAL_BACKLOG - index) * 3 * 60 * MINUTE;
  const trigger = runs[index - READY_FLOOR];
  return trigger === undefined ? null : trigger.claimAt;
}

export function createWorld(seed: number, commands: readonly DemoCommand[] = [], edits: readonly DemoEdit[] = [], warmMs = 0): DemoWorld {
  return { seed: Number.isFinite(seed) ? Math.trunc(seed) : DEMO_SEED, elapsedMs: 0, commands, edits, warmMs: Number.isFinite(warmMs) && warmMs > 0 ? warmMs : 0 };
}

/** The world `simMs` later. Pure; a negative or non-finite step is no step, since time never runs back. */
export function advance(world: DemoWorld, simMs: number): DemoWorld {
  const step = Number.isFinite(simMs) && simMs > 0 ? simMs : 0;
  return { seed: world.seed, elapsedMs: world.elapsedMs + step, commands: world.commands, edits: world.edits, warmMs: world.warmMs };
}

export function elapsedOf(world: DemoWorld): number {
  return world.elapsedMs;
}

/**
 * The crew engine's projects, in rail order. The busy `storefront` leads the
 * rail, so a first visit (which opens the first project) lands on a factory at
 * work rather than on `tiny-cli`'s single coder.
 */
const CREW_SPECS = [STOREFRONT, ACME_SHOP, POCKET, LEDGER_API] as const;

/**
 * How long the crew engine's seeded projects have already run when the
 * browser's world is created (`DemoWorld.warmMs`): a first visit opens on two
 * weeks of merges, CI history, triage and verifier watches, not on iteration
 * 1 of an empty day. The engine replays them from this much earlier, so every
 * stamp before the visit reads as that much older; the world's own clock,
 * commands and edits still start at 0. An onboarding project is not warmed:
 * it starts when it is set up. A warmed project runs at its spec's calmer
 * `redRates`; a world that starts empty keeps the engine's defaults, which
 * show every path within its first minutes.
 */
export const CREW_WARM_MS = 14 * 24 * HOUR;

/** Every demo project's id, in rail order, without replaying any of them. */
export const DEMO_PROJECT_IDS: readonly string[] = [...CREW_SPECS.map((spec) => spec.id), PROJECT_ID, BAD_DAY_ID, SHOWCASE_ID, NIGHT_BATCH_ID, STATUS_PAGE_ID, NEW_DOCS_ID];

/** A project that starts unset (#104): `new-docs` or one the operator added, with when it was added and how. */
interface Onboarded {
  spec: CrewSpec;
  source: ProjectView["source"];
  /** Simulated ms the project was added at: 0 for the seeded `new-docs`. */
  addedAt: number;
}

/** The edits whose time has come: an edit stamped past the world's age has not happened yet. */
const pastEdits = (world: DemoWorld): DemoEdit[] => world.edits.filter((edit) => edit.at <= world.elapsedMs);

/** The most projects an operator adds to one demo world: each set-up one is a crew every global poll replays. */
export const DEMO_MAX_ADDED_PROJECTS = 5;

/** The projects the operator added, in add order: an id already taken, or one past the cap, is ignored. */
function addedProjects(world: DemoWorld): Onboarded[] {
  const taken = new Set(DEMO_PROJECT_IDS);
  const added: Onboarded[] = [];
  for (const edit of pastEdits(world)) {
    if (added.length >= DEMO_MAX_ADDED_PROJECTS) break;
    if (edit.kind !== "add-project" || edit.project === "" || taken.has(edit.project)) continue;
    taken.add(edit.project);
    added.push({ spec: addedSpec(edit.project, edit.path, edit.repo), source: edit.repo === null ? "local" : "github", addedAt: edit.at });
  }
  return added;
}

/** Every onboarding project: `new-docs`, then the added ones. */
const onboardedOf = (world: DemoWorld): Onboarded[] => [{ spec: NEW_DOCS, source: "local", addedAt: 0 }, ...addedProjects(world)];

/** When the project's first setup since it was added took effect, or null while it still needs setup. */
function setupAtOf(world: DemoWorld, project: Onboarded): number | null {
  const setup = pastEdits(world).find((edit) => edit.kind === "setup" && edit.project === project.spec.id && edit.at >= project.addedAt);
  return setup?.at ?? null;
}

/** Every project id in rail order: the seeded ones, then those the operator added. */
export function projectIdsOf(world: DemoWorld): string[] {
  return [...DEMO_PROJECT_IDS, ...addedProjects(world).map((project) => project.spec.id)];
}

/**
 * Whether the project takes add-agent and remove-agent edits now: the crew
 * projects always, an onboarding project once set up, every other project (and
 * an unknown id) never.
 */
export function rosterEditable(world: DemoWorld, projectId: string): boolean {
  if (CREW_SPECS.some((spec) => spec.id === projectId)) return true;
  const project = onboardedOf(world).find((entry) => entry.spec.id === projectId);
  return project !== undefined && setupAtOf(world, project) !== null;
}

/**
 * The project's agent edits from `from` on, walked in log order as the Add
 * agent dialog walks them: an add makes the agent pending (on no roster,
 * claiming nothing), a start puts a pending agent on the roster from that
 * moment, and a remove takes a pending agent out of pending or a rostered
 * coder off the roster. A start of a name that is not pending is ignored.
 */
function agentEditsOf(edits: readonly DemoEdit[], projectId: string, from: number): { changes: RosterChange[]; pending: string[] } {
  const changes: RosterChange[] = [];
  const pending: string[] = [];
  for (const edit of edits) {
    if (!("project" in edit) || edit.project !== projectId || edit.at < from || !("name" in edit)) continue;
    const waiting = pending.indexOf(edit.name);
    switch (edit.kind) {
      case "add-agent":
        if (waiting < 0) pending.push(edit.name);
        break;
      case "start-agent":
        if (waiting < 0) break;
        pending.splice(waiting, 1);
        changes.push({ at: edit.at, name: edit.name, change: "add" });
        break;
      case "remove-agent":
        if (waiting >= 0) pending.splice(waiting, 1);
        else changes.push({ at: edit.at, name: edit.name, change: "remove" });
        break;
    }
  }
  return { changes, pending };
}

/** The project's started and removed agents as the crew engine's roster changes, from `from` on. */
const rosterChangesOf = (world: DemoWorld, projectId: string, from = 0): RosterChange[] => agentEditsOf(world.edits, projectId, from).changes;

/**
 * The project's pending agents now (#104): added and not started, nor
 * removed since, in add order. None on a project that takes no roster edits
 * — `tiny-cli`, `legacy-portal`, one not set up, an unknown id — and, on an
 * onboarded project, none added before its setup.
 */
export function pendingAgentsOf(world: DemoWorld, projectId: string): string[] {
  if (CREW_SPECS.some((spec) => spec.id === projectId)) return agentEditsOf(pastEdits(world), projectId, 0).pending;
  const project = onboardedOf(world).find((entry) => entry.spec.id === projectId);
  const setupAt = project === undefined ? null : setupAtOf(world, project);
  return setupAt === null ? [] : agentEditsOf(pastEdits(world), projectId, setupAt).pending;
}

/**
 * An onboarding project's facts: the empty needs-setup read until its setup,
 * then the crew engine simulating it from the setup time on, its added time
 * kept as the project's.
 */
function onboardedFacts(world: DemoWorld, project: Onboarded, nowMs: number): DemoProjectFacts {
  const elapsed = world.elapsedMs;
  const setupAt = setupAtOf(world, project);
  if (setupAt === null) return needsSetupFacts(project.spec, project.source, project.addedAt, elapsed, nowMs);
  // Shifted onto the setup time: the stamper maps sim ms relative to elapsed, so stamps stay on the world's clock.
  const changes = rosterChangesOf(world, project.spec.id, setupAt).map((change) => ({ ...change, at: change.at - setupAt }));
  const facts = crewFacts(project.spec, world.seed, elapsed - setupAt, nowMs, changes);
  return { ...facts, project: { ...facts.project, addedAt: stamperOf(elapsed, nowMs)(project.addedAt), source: project.source } };
}

/**
 * The projects as the dashboard's adapter would read them at real time
 * `nowMs`. Every timestamp is stamped `nowMs - (elapsed - eventSimMs)`, so an
 * event's age reads in simulated time while the clock stays the caller's.
 *
 * `only` replays just the project with that id (none for an unknown id): a
 * read scoped to one project must not pay for replaying the busy
 * `storefront`, which at the age cap costs more than all the others together.
 */
export function factsOf(world: DemoWorld, nowMs: number, only?: string): DemoProjectFacts[] {
  const wanted = (id: string): boolean => only === undefined || id === only;
  const crew = CREW_SPECS.filter((spec) => wanted(spec.id)).map((spec) =>
    // The roster edits are stamped on the world's clock; the engine's runs `warmMs` ahead of it.
    crewFacts(
      world.warmMs > 0 ? spec : { ...spec, redRates: undefined },
      world.seed,
      world.elapsedMs + world.warmMs,
      nowMs,
      rosterChangesOf(world, spec.id).map((change) => ({ ...change, at: change.at + world.warmMs })),
    ),
  );
  const badDay = wanted(BAD_DAY_ID) ? [legacyFacts(world, nowMs)] : [];
  // Fixed facts beside the clock: the gallery of every state, the sleeping project and the one waiting on its setup PR.
  const fixed = [
    ...(wanted(SHOWCASE_ID) ? [showcaseFacts(nowMs)] : []),
    ...(wanted(NIGHT_BATCH_ID) ? [nightBatchFacts(world.seed, nowMs)] : []),
    ...(wanted(STATUS_PAGE_ID) ? [statusPageFacts(nowMs)] : []),
  ].map((facts): DemoProjectFacts => ({ ...facts, fixedAges: true }));
  const onboarded = onboardedOf(world).filter((project) => wanted(project.spec.id)).map((project) => onboardedFacts(world, project, nowMs));
  const tiny = wanted(PROJECT_ID) ? [tinyFacts(world, nowMs)] : [];
  // Every project reads its learnings; `kitchen-sink` brings its own, an entry in every state.
  return [...crew, ...tiny, ...badDay, ...fixed, ...onboarded].map((facts) =>
    facts.snapshot.learnings === undefined ? { ...facts, snapshot: { ...facts.snapshot, learnings: demoLearnings(facts.project.id, nowMs) } } : facts,
  );
}

/** `legacy-portal`'s facts: the bad day replayed with the operator's commands, its history and checkouts beside them. */
function legacyFacts(world: DemoWorld, nowMs: number): DemoProjectFacts {
  const { facts, history, checkouts } = badDayFacts(world.seed, world.elapsedMs, world.commands, nowMs);
  return { ...facts, history, checkouts };
}

/** `tiny-cli`'s facts: one coder, replayed from its schedule. */
function tinyFacts(world: DemoWorld, nowMs: number): DemoProjectFacts {
  const elapsed = world.elapsedMs;
  const stamp = stamperOf(elapsed, nowMs);
  const now = stamp(elapsed);
  const runs = schedule(world.seed, elapsed);
  const last = runs.at(-1);
  // The ticket in hand: claimed and not yet merged. Between tickets there is none.
  const active = last !== undefined && last.mergeAt > elapsed ? last : null;
  const merged = runs.filter((run) => run.mergeAt <= elapsed);
  const phase: Phase | null =
    active === null ? null : ([...PHASES].reverse().find((name) => active.phaseAt[name] <= elapsed) ?? "select");

  const history: IssueHistoryView[] = [
    ...(active === null
      ? []
      : [
          {
            issue: active.issue,
            // The PR opens as the finish phase starts and waits there on CI.
            state: phase === "finish" ? ("pr" as const) : ("active" as const),
            pr: phase === "finish" ? active.pr : null,
            draft: false,
            title: active.title,
            detail: phase === "finish" ? "waiting on CI" : null,
            block: null,
            at: stamp(phase === "finish" ? active.phaseAt.finish : active.claimAt),
          },
        ]),
    ...merged
      .slice()
      .reverse()
      .map((run): IssueHistoryView => ({
        issue: run.issue,
        state: "merged",
        pr: run.pr,
        draft: false,
        title: run.title,
        detail: null,
        block: null,
        at: stamp(run.mergeAt),
      })),
  ].slice(0, HISTORY_LIMIT);

  // The newest entries only, as the live adapter reads no more than its window of journal files.
  const journal: JournalEntryView[] = merged.slice(-JOURNAL_WINDOW).map((run) => {
    const at = stamp(run.mergeAt);
    // Named from simulated time on a fixed epoch, not from the drifting stamp:
    // a live journal file keeps its name, and the page keys rows by it.
    return { name: journalName(NAME_EPOCH_MS + run.mergeAt, run.issue), at, issue: run.issue, loop: LOOP, title: run.title, outcome: "merged" };
  });

  const lastEvent =
    active === null
      ? last === undefined
        ? { name: "loop.started", at: stamp(0) }
        : { name: "pr.merged", at: stamp(last.mergeAt), detail: `PR #${last.pr}` }
      : phase === "finish"
        ? { name: "pr.opened", at: stamp(active.phaseAt.finish), detail: `PR #${active.pr}` }
        : { name: "phase.started", at: stamp(active.phaseAt[phase!]), detail: phase! };

  const branch = active === null ? null : `${LOOP}/${active.issue}-${slugOf(active.title)}`;
  const iteration = { index: runs.length === 0 ? 1 : active === null ? runs.length + 1 : runs.length, max: null };

  const loop: RuntimeLoop = runningLoop({
    name: LOOP,
    run: RUN,
    worktree: WORKTREE,
    repoUrl: REPO_URL,
    now,
    branch,
    // Between tickets the supervisor sits at its gate, choosing the next one.
    stage: active === null ? "gate" : "iteration",
    iteration,
    lastEvent,
    phase,
    lastIterationEndAt: merged.length === 0 ? null : stamp(merged.at(-1)!.mergeAt),
    issue: active?.issue ?? null,
    history,
    actors:
      active === null
        ? []
        : [
            orchestratorActor({
              invocation: `inv-${active.issue}`,
              startedAt: stamp(active.claimAt),
              lastAction: phase === "finish" ? "waiting on CI" : `${PHASE_LABELS[phase!].toLowerCase()} #${active.issue}`,
              now,
            }),
          ],
    step: active === null ? null : { stage: "orchestrator", action: PHASE_LABELS[phase!] },
    phaseView:
      phase === null
        ? { index: 0, total: PHASES.length, label: "Waiting" }
        : { index: PHASES.indexOf(phase) + 1, total: PHASES.length, label: PHASE_LABELS[phase] },
    journal,
    triage: null,
  });

  const snapshot: RuntimeSnapshot = {
    roster: [{ name: LOOP, role: "coder" }],
    loops: [loop],
    reconciliation: { orphaned: [], prunable: [] },
    // A lease and a label for the claim, so both sources agree and it reads ok.
    claims: {
      leases:
        active === null
          ? []
          : [
              {
                issue: active.issue,
                run: RUN,
                loop: LOOP,
                owner: `${LOOP}@${HOST}`,
                host: HOST,
                worktree: WORKTREE,
                branch,
                claimedAt: stamp(active.claimAt),
                heartbeatAt: now,
                expiresAt: stamp(elapsed + LEASE_MS),
              },
            ],
      github: active === null ? [] : [{ issue: active.issue, title: active.title, loop: LOOP }],
    },
    frontier: { readAt: now, view: frontierView(world.seed, runs, active), problem: null, prs: pullsOf(merged, active, phase, stamp) },
    tracker: { kind: "github", prefix: "#", link: `${REPO_URL}/issues/{n}` },
    plugins: [],
  };

  const controls: Record<string, ControlStatusRead> = { [LOOP]: idleControls(LOOP, RUN) };

  // The PR opens as the finish phase starts and lands at the merge, each an alert on the coder.
  const alerts = runs.flatMap((run) => [
    ...(run.phaseAt.finish <= elapsed
      ? [{ at: run.phaseAt.finish, kind: "pr-opened", subject: `PR #${run.pr} opened`, body: `PR #${run.pr} for #${run.issue}: ${run.title}`, priority: "normal" as const, ticket: run.issue, iteration: run.index + 1 }]
      : []),
    ...(run.mergeAt <= elapsed
      ? [{ at: run.mergeAt, kind: "pr-merged", subject: `PR #${run.pr} merged`, body: `PR #${run.pr} for #${run.issue} landed on ${BASE_BRANCH}.`, priority: "normal" as const, ticket: run.issue, iteration: run.index + 1 }]
      : []),
  ]);
  const notifications = { [LOOP]: notificationText(RUN, alerts, stamp) };

  const project: ProjectView = { id: PROJECT_ID, path: "/home/demo/tiny-cli", addedAt: stamp(0), source: "local" };
  const setup: ProjectSetupView = { project: PROJECT_ID, status: "ready", baseBranch: BASE_BRANCH, pr: null };
  const sleep: ProjectSleepView = { asleep: false, since: null, why: null, by: null, until: null, problem: null };
  return { project, snapshot, controls, setup, sleep, ciStore: null, notifications, sentinel: null, reviewer: null };
}

/**
 * Where each ticket's PR stands, as the live adapter reads it beside the
 * frontier: the PR in hand while it waits on CI, and every merged one with
 * when it landed. Without it the backlog cannot mark a shipped ticket merged.
 */
function pullsOf(
  merged: readonly TicketRun[],
  active: TicketRun | null,
  phase: Phase | null,
  stamp: (simMs: number) => string,
): PullStatusView[] {
  return [
    ...(active !== null && phase === "finish"
      ? [{ issue: active.issue, pr: active.pr, state: "testing" as const, draft: false, mergedAt: null }]
      : []),
    ...merged.map((run) => ({ issue: run.issue, pr: run.pr, state: "merged" as const, draft: false, mergedAt: stamp(run.mergeAt) })),
  ];
}

/** The backlog as `frontier/next-tasks.ts` would draw it: every open, unclaimed issue ready, the claim in flight. */
function frontierView(seed: number, runs: readonly TicketRun[], active: TicketRun | null): FrontierView {
  const ready: { number: number; title: string }[] = [];
  // Every issue filed so far that no ticket has claimed yet.
  for (let index = runs.length; ; index++) {
    if (filedAt(index, runs) === null) break;
    ready.push({ number: FIRST_ISSUE + index, title: titleOf(seed, index) });
  }
  const done = runs.filter((run) => run !== active);
  return {
    ready: ready.map((ticket) => ({
      spec: null,
      staffingGroup: null,
      waiting: 0,
      tickets: [{ ...ticket, frees: 0, stuck: null }],
    })),
    occupied: [],
    specs: [],
    inFlight:
      active === null ? [] : [{ number: active.issue, title: active.title, loop: LOOP, claim: `${LOOP}-wip`, queued: false }],
    blocked: [],
    gates: [],
    stuck: [],
    tree: [
      ...(active === null ? [] : [{ number: active.issue, title: active.title, state: "in-flight" as const, detail: `${LOOP}-wip` }]),
      ...ready.map((ticket) => ({ ...ticket, state: "ready" as const, detail: null })),
      ...done.slice(-3).map((run) => ({ number: run.issue, title: run.title, state: "done" as const, detail: null })),
    ].map((node) => ({
      spec: null,
      under: null,
      subSpecs: [],
      total: 1,
      complete: false,
      specStillOpen: false,
      roots: [{ ...node, stuck: null, otherBlockers: [], heldBy: null, frees: 0, human: null, children: [] }],
    })),
    stuckReasons: [],
    untriaged: [],
    triage: { staffing: 0, routing: 0, intake: 0, oversize: 0, rescue: 0 },
    human: [],
    dropped: [],
  };
}
