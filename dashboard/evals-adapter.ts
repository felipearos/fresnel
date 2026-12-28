/**
 * The project's eval runs (#801), from the page's side of the process
 * boundary: the harness's `evals/experiments.ts` owns the run directories, their
 * reports and how a run is launched, and this module names its five verbs
 * and narrows what they print. Nothing here imports ralph TypeScript.
 *
 * It asks through the harness (`cli-read.ts`), which never rejects: a timeout,
 * a missing `bun` or a print it cannot read is a view with a `problem`, never
 * a 500. The CLI runs in the project's registered checkout, whose experiment
 * logs hold the runs.
 *
 * The test set (#856) is `evals/evals-set.ts`'s: its view, one case's curation for
 * the edit form, and the four writes. Those writes wait on `gh` and the
 * journal's lock, so they run under a longer timeout than the reads, still
 * inside the local server's idle timeout.
 *
 * The suggestions (#858) are `evals-set.ts suggest`'s: merged PRs ranked by
 * how the loop struggled on them, read through `gh` and the tracker.
 *
 * The recommended-runs inbox (#872) is `evals/evals-inbox.ts`'s: its list, and the
 * add, start and dismiss that change it. Its rows carry a plan's counts and
 * the recommender's reason, never the plan.
 *
 * The improver (#873) is `evals-improve.ts propose`'s, always detached: one
 * model session takes minutes, and its proposal lands in the inbox.
 *
 * The improver's proposals (#874) are `evals-proposals.ts list`'s: each one's
 * goal, kind, status and verdict, never its content, overlay or a diff.
 */
import { isRecord } from "./adapter";
import type { Harness, HarnessAnswer, HarnessSurface } from "./cli-read";
import type {
  EvalAccuracyTallyView, EvalAxis, EvalCalibrationSuggestionView, EvalCalibrationVerdictView, EvalGoalVerdictView, EvalGuardrailConditionView, EvalGuardrailVerdictView, EvalJudgeAccuracyView, EvalPatchesView, EvalRunView, EvalNoiseStatusView, EvalSetCaseDetail, EvalSetGrader, EvalSaturationView, EvalSetRowView, EvalSetView, EvalSetWriteResult, EvalsView, EvalStartResult, EvalStopResult,
  EvalSuggestionsView, EvalSuggestionView, EvalInboxRowView, EvalInboxView, EvalInboxWriteResult, EvalImproveResult, EvalOpenPrResult,
  EvalProposalRowView, EvalProposalSuggestionView, EvalProposalsView,
} from "./contracts";
import { EVAL_AXES } from "./contracts";

/**
 * For every command without a bound of its own. Listing reads every run's
 * report; starting validates the plan and launches. Neither waits on a trial.
 */
export const EVALS_TIMEOUT_MS = 60_000;

/**
 * A write samples its PRs through `gh`, then waits for the journal lock. Both
 * must fit inside `server.ts`'s 255 s `idleTimeout`, or the page is told the
 * write failed while it still commits: the lock wait is cut to 120 s and the
 * whole write to 240 s, as the other long writes are.
 */
export const EVALS_SET_WRITE_TIMEOUT_MS = 240_000;
export const EVALS_SET_LOCK_WAIT_SECONDS = 120;
/**
 * A check runs on the base and on the reference, each a setup and the check
 * itself, each of the four bounded by `--timeout`, before it takes the lock
 * and writes. All of it must fit the 240 s bound, or the page answers a
 * timeout instead of the CLI's reason: 4 × 45 s, a 20 s lock wait (a check
 * waits less than the other writes), and some 40 s for the clone and the
 * commit. A check slower than that is refused as an error, and a SIGTERM at
 * the bound stops it and writes nothing.
 */
export const EVALS_SET_CHECK_RUN_SECONDS = 45;
export const EVALS_SET_CHECK_LOCK_WAIT_SECONDS = 20;

/**
 * `suggest` lists the project's merged PRs and their reviews through `gh` and
 * reads the tracker, so it runs past the other reads' timeout; 120 s still
 * fits inside `server.ts`'s 255 s `idleTimeout`.
 */
export const EVALS_SUGGEST_TIMEOUT_MS = 120_000;

/**
 * Open-pr fetches and pushes a branch and calls `gh` twice in the harness
 * repo, each bounded by the CLI at 120 s; the reads' 60 s would cut it
 * mid-push. 240 s still fits inside `server.ts`'s 255 s `idleTimeout`, as the
 * set writes do.
 */
export const EVALS_PROPOSAL_OPEN_PR_TIMEOUT_MS = 240_000;

const RUNS = { script: "evals/experiments.ts", timeoutMs: EVALS_TIMEOUT_MS };

export const EVALS_SURFACE = {
  runs: { ...RUNS, args: ["runs", "--json"], narrow: narrowEvals },
  start: { ...RUNS, args: ["start", "--json"], narrow: narrowEvalStart },
  stop: { ...RUNS, args: ["stop"], narrow: narrowEvalStop },
  patches: { ...RUNS, args: ["patches", "--json"], narrow: narrowEvalPatches },
  // A diff, not JSON: it is handed on as printed.
  patch: { ...RUNS, args: ["patch"], parse: "text", narrow: (value: unknown): string => String(value) },
} satisfies Record<string, HarnessSurface<unknown>>;

// The reads carry the lock wait too; only a write ever waits on it.
const SET = {
  script: "evals/evals-set.ts",
  timeoutMs: EVALS_TIMEOUT_MS,
  env: { RALPH_EVALS_SET_LOCK_WAIT: String(EVALS_SET_LOCK_WAIT_SECONDS) },
};
const SET_WRITE = { ...SET, timeoutMs: EVALS_SET_WRITE_TIMEOUT_MS, narrow: narrowEvalSetWrite };

export const EVALS_SET_SURFACE = {
  view: { ...SET, args: ["view"], narrow: narrowEvalSet },
  show: { ...SET, args: ["show"], narrow: narrowEvalSetCase },
  suggest: { ...SET, args: ["suggest"], timeoutMs: EVALS_SUGGEST_TIMEOUT_MS, narrow: narrowEvalSuggestions },
  add: { ...SET_WRITE, args: ["add"] },
  edit: { ...SET_WRITE, args: ["edit"] },
  retire: { ...SET_WRITE, args: ["retire"] },
  keep: { ...SET_WRITE, args: ["keep"] },
  check: { ...SET_WRITE, args: ["check"], env: { RALPH_EVALS_SET_LOCK_WAIT: String(EVALS_SET_CHECK_LOCK_WAIT_SECONDS) } },
  calibrate: { ...SET_WRITE, args: ["calibrate"] },
} satisfies Record<string, HarnessSurface<unknown>>;

const INBOX = { script: "evals/evals-inbox.ts", timeoutMs: EVALS_TIMEOUT_MS };

export const EVALS_INBOX_SURFACE = {
  list: { ...INBOX, args: ["list"], narrow: narrowEvalInbox },
  add: { ...INBOX, args: ["add"], narrow: narrowEvalInboxAdd },
  start: { ...INBOX, args: ["start"], narrow: narrowEvalInboxStart },
  dismiss: { ...INBOX, args: ["dismiss"], narrow: narrowEvalInboxDismiss },
} satisfies Record<string, HarnessSurface<unknown>>;

const PROPOSALS = { script: "evals/evals-proposals.ts", timeoutMs: EVALS_TIMEOUT_MS };

export const EVALS_PROPOSALS_SURFACE = {
  // List also advances the proposals, so a promising subset run earns its
  // full-set run on this read.
  list: { ...PROPOSALS, args: ["list"], narrow: narrowEvalProposals },
  openPr: { ...PROPOSALS, args: ["open-pr"], timeoutMs: EVALS_PROPOSAL_OPEN_PR_TIMEOUT_MS, narrow: narrowEvalOpenPr },
} satisfies Record<string, HarnessSurface<unknown>>;

export const EVALS_IMPROVE_SURFACE = {
  propose: { script: "evals/evals-improve.ts", timeoutMs: EVALS_TIMEOUT_MS, args: ["propose"], narrow: narrowEvalImprove },
} satisfies Record<string, HarnessSurface<unknown>>;

/** What one call adds after its surface's verb. */
const ARGS = {
  stop: (run: string) => [run, "--json"],
  patch: (run: string, ticket: string, arm: string) => [run, ticket, arm],
  setAdd: (body: EvalSetAddBody) => [
    "--repo", body.repo, ...body.prs.flatMap((pr) => ["--pr", String(pr)]), "--reason", body.reason,
    ...(body.tags ?? []).flatMap((tag) => ["--tag", tag]), ...(body.notes === undefined ? [] : ["--notes", body.notes]), "--by", "dashboard",
  ],
  setEdit: (body: EvalSetEditBody) => [
    body.case,
    ...(body.tags === undefined ? [] : body.tags.length === 0 ? ["--no-tags"] : body.tags.flatMap((tag) => ["--tag", tag])),
    ...(body.notes === undefined ? [] : ["--notes", body.notes]),
  ],
  setCheck: (body: EvalSetCheckBody) => [
    "--case", body.case, ...("test" in body ? ["--test", body.test] : ["--command", body.command]),
    "--timeout", String(EVALS_SET_CHECK_RUN_SECONDS), "--by", "dashboard",
  ],
  setCalibrate: (body: EvalSetCalibrateBody) => [
    "--case", body.case, "--arm", body.arms[0], "--arm", body.arms[1],
    "--axis", body.axis, "--prefer", body.preferred, "--reason", body.reason, "--by", "dashboard",
  ],
  // The plan goes on stdin, as `experiments.ts start --json` takes it; the
  // recommender is the CLI's default, the operator running the dashboard.
  inboxAdd: (reason: string) => ["--reason", reason],
  // The project is named, not left to git.
  proposals: (project: string) => ["--project", project],
  // The proposal id is held to EVAL_PROPOSAL_ID_SHAPE by the route, so it is never flag-like.
  openPr: (proposal: string, project: string) => [proposal, "--project", project],
  // --detach: the model session takes minutes and the command is given 60 s, so
  // the CLI checks the run, starts itself in the background and answers at once.
  propose: (run: string, goal: "quality" | "cost") => ["--run", run, "--goal", goal, "--detach"],
};

/** The reason an add from the page carries when the operator gave none. */
export const EVAL_INBOX_DEFAULT_REASON = "Added from the Run screen";

/** What the add route hands the adapter: `parseEvalSetAdd`'s result. */
export interface EvalSetAddBody { repo: string; prs: number[]; reason: string; tags?: string[]; notes?: string }
/** What the edit route hands the adapter: `parseEvalSetEdit`'s result. */
export interface EvalSetEditBody { case: string; tags?: string[]; notes?: string }
/** What the check route hands the adapter: `parseEvalSetCheck`'s result. */
export type EvalSetCheckBody = { case: string; test: string } | { case: string; command: string };
/** What the calibrate route hands the adapter: `parseEvalSetCalibrate`'s result (#876). */
export interface EvalSetCalibrateBody { case: string; arms: [string, string]; axis: EvalAxis; preferred: string; reason: string }

/**
 * The route never waits on that run for long. The bridge renews its lease
 * (45 s) only between ticks and reads every due key of a tick together, so a
 * read that waits on `gh` would stall every project's push. The route answers
 * the last result at once and refreshes it behind; with none yet, it waits at
 * most this long and then answers `pending`.
 */
export const EVALS_SUGGEST_WAIT_MS = 15_000;

/** How long a result is served before a read starts the next run: merged PRs move slowly. */
export const EVALS_SUGGEST_FRESH_MS = 10 * 60_000;

export interface EvalsAdapter {
  runs(): Promise<EvalsView>;
  /** Every patch the project lets the bridge relay; empty unless it opted in. */
  patches(): Promise<EvalPatchesView>;
  start(plan: Record<string, unknown>): Promise<EvalStartResult>;
  stop(run: string): Promise<EvalStopResult>;
  /** A trial's patch; null with why when there is none. */
  patch(run: string, ticket: string, arm: string): Promise<{ ok: true; text: string } | { ok: false; why: string }>;
  /** The test set, narrowed field by field: it is relayed to the remote store. */
  set(): Promise<EvalSetView>;
  /** One case's curation for the edit form; null with why when there is none. */
  setCase(id: string): Promise<{ ok: true; case: EvalSetCaseDetail } | { ok: false; why: string }>;
  setAdd(body: EvalSetAddBody): Promise<EvalSetWriteResult>;
  setEdit(body: EvalSetEditBody): Promise<EvalSetWriteResult>;
  setRetire(id: string): Promise<EvalSetWriteResult>;
  /** Keep a saturated case (#860): it stays active and its saturation window restarts. */
  setKeep(id: string): Promise<EvalSetWriteResult>;
  /** Attach an operator check; a success carries only the case id and commit back. */
  setCheck(body: EvalSetCheckBody): Promise<EvalSetWriteResult>;
  /** Record an operator's calibration verdict on a case (#876): which of two arms was better on one axis, and why. */
  setCalibrate(body: EvalSetCalibrateBody): Promise<EvalSetWriteResult>;
  /** Merged PRs worth adding as cases, narrowed field by field: they are relayed to the remote store. */
  suggestions(): Promise<EvalSuggestionsView>;
  /** The recommended runs (#872), narrowed field by field: they are relayed to the remote store. */
  inbox(): Promise<EvalInboxView>;
  /** Recommend a plan into the inbox; a plan that would not run is the CLI's refusal. */
  inboxAdd(body: { plan: Record<string, unknown>; reason?: string }): Promise<EvalInboxWriteResult>;
  /** Start an entry's plan; the CLI removes the entry once the run started. */
  inboxStart(id: string): Promise<EvalInboxWriteResult>;
  inboxDismiss(id: string): Promise<EvalInboxWriteResult>;
  /** The improver's proposals (#874), narrowed field by field: they are relayed to the remote store. */
  proposals(): Promise<EvalProposalsView>;
  /** Start the improver on a finished run (#873), detached; a run it cannot read is the CLI's refusal. */
  improvePropose(body: { run: string; goal: "quality" | "cost" }): Promise<EvalImproveResult>;
  /** Open the PR a passed proposal stands for (#875), or answer the one open; a proposal that did not pass is the CLI's refusal. */
  openProposalPr(body: { proposal: string }): Promise<EvalOpenPrResult>;
}

export interface EvalsAdapterConfig {
  harness: Harness;
  /** The project's registered checkout: the CLIs' folder, and the project they read. */
  root: string;
  /**
   * The registry id, as the loops stamp it: the suggestions filter the speed
   * ledger by it and look up a keyed tracker's credential under it.
   */
  project: string;
  /** Milliseconds now; tests move it to age the suggestions. */
  now?: () => number;
}

/** The runners an older harness, one that never prints `judgeRunners`, could judge on. */
const OLDER_JUDGE_RUNNERS = ["claude", "codex"] as const;

const EMPTY: Omit<EvalsView, "problem"> = { runs: [], lineups: [], clerks: [], clerkRepos: [], defaults: { panel: [], trialMinutes: 90, repeats: 2, noiseFloorArms: 3, judgeRunners: [...OLDER_JUDGE_RUNNERS] }, history: { trialSeconds: null, trialTokens: null, trials: 0 }, relayPatches: false };

/** Ends the sentence `ask` starts with the command. It never quotes the print, which may hold a diff or a held-out answer. */
const unexpected = (): Error => new Error("printed an unexpected shape");

const GUARDRAIL_GOALS: readonly EvalGoalVerdictView["goal"][] = ["quality", "cost"];

/** One condition, copied field by field; null when a field is off. */
function guardrailCondition(value: unknown): EvalGuardrailConditionView | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.pass !== "boolean" || typeof value.reason !== "string") return null;
  return { id: value.id, pass: value.pass, reason: value.reason };
}

/** One goal's verdict, copied field by field; null when a field or any of its conditions is off. */
function goalVerdict(value: unknown): EvalGoalVerdictView | null {
  if (!isRecord(value) || !GUARDRAIL_GOALS.includes(value.goal as EvalGoalVerdictView["goal"]) || typeof value.pass !== "boolean" || !Array.isArray(value.conditions)) return null;
  const conditions = (value.conditions as unknown[]).map(guardrailCondition);
  if (conditions.some((condition) => condition === null)) return null;
  return { goal: value.goal as EvalGoalVerdictView["goal"], pass: value.pass, conditions: conditions as EvalGuardrailConditionView[] };
}

/**
 * A run's guardrail verdict (#871), copied field by field like the noise
 * status: the runs view is relayed to the remote store. One missing (an
 * older harness, a run with no verdict) or that does not parse is null,
 * never a partial verdict: a goal whose conditions were dropped could read
 * as a pass it never earned.
 */
function guardrailVerdict(value: unknown): EvalGuardrailVerdictView | null {
  if (!isRecord(value) || typeof value.baseline !== "string" || typeof value.proposal !== "string" || !Array.isArray(value.goals)) return null;
  const goals = (value.goals as unknown[]).map(goalVerdict);
  if (goals.some((goal) => goal === null)) return null;
  return { baseline: value.baseline, proposal: value.proposal, goals: goals as EvalGoalVerdictView[] };
}

/** One tally, copied field by field; null when a field is off or agree exceeds total. */
function accuracyTally(value: unknown): EvalAccuracyTallyView | null {
  if (!isRecord(value) || !count(value.agree) || !count(value.total) || value.agree > value.total) return null;
  const accuracy = value.accuracy;
  if (accuracy !== null && !(typeof accuracy === "number" && Number.isFinite(accuracy))) return null;
  return { agree: value.agree, total: value.total, accuracy };
}

/**
 * A run's judge accuracy (#877), copied field by field like the guardrail
 * verdict: the runs view is relayed to the remote store. One missing (an
 * older harness, a run off the set) or with any part that does not parse is
 * null, never a partial tally: an axis dropped would read as uncalibrated.
 */
function judgeAccuracy(value: unknown): EvalJudgeAccuracyView | null {
  if (!isRecord(value) || !isRecord(value.axes) || !count(value.contested)) return null;
  const overall = accuracyTally(value.overall);
  if (overall === null) return null;
  const axes = {} as Record<EvalAxis, EvalAccuracyTallyView>;
  for (const axis of EVAL_AXES) {
    const tally = accuracyTally(value.axes[axis]);
    if (tally === null) return null;
    axes[axis] = tally;
  }
  return { overall, axes, contested: value.contested };
}

/** The runs view, narrowed to what the page draws. */
export function narrowEvals(value: unknown): EvalsView {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.runs)) throw unexpected();
  const defaults = isRecord(value.defaults) ? value.defaults : {};
  const history = isRecord(value.history) ? value.history : {};
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    // The harness wrote these with the same contract; only the envelope is checked here,
    // except the guardrail verdict and the judge accuracy, which are copied field by field.
    runs: value.runs.filter((run): run is EvalRunView => isRecord(run) && typeof run.id === "string" && Array.isArray(run.cases))
      .map((run) => ({ ...run, guardrails: guardrailVerdict(run.guardrails), judgeAccuracy: judgeAccuracy(run.judgeAccuracy) })),
    lineups: Array.isArray(value.lineups) ? value.lineups.filter((name): name is string => typeof name === "string") : [],
    clerks: Array.isArray(value.clerks) ? value.clerks.filter((name): name is string => typeof name === "string") : [],
    clerkRepos: Array.isArray(value.clerkRepos) ? value.clerkRepos.filter((repo): repo is string => typeof repo === "string") : [],
    defaults: {
      panel: Array.isArray(defaults.panel) ? defaults.panel.filter((judge): judge is EvalsView["defaults"]["panel"][number] =>
        isRecord(judge) && typeof judge.runner === "string" && judge.runner !== "" && typeof judge.model === "string" && typeof judge.name === "string") : [],
      trialMinutes: num(defaults.trialMinutes) ?? 90,
      repeats: num(defaults.repeats) ?? 2,
      // The harness's own default arms (eval-noise-floor.ts), for an older harness that never prints it.
      noiseFloorArms: num(defaults.noiseFloorArms) ?? 3,
      // The harness owns the runner list; an older harness that never prints it judged on these two.
      judgeRunners: Array.isArray(defaults.judgeRunners)
        ? defaults.judgeRunners.filter((runner): runner is string => typeof runner === "string" && runner !== "")
        : [...OLDER_JUDGE_RUNNERS],
    },
    history: { trialSeconds: num(history.trialSeconds), trialTokens: num(history.trialTokens), trials: num(history.trials) ?? 0 },
    // Only an explicit true opens patches remotely: an older harness that never prints it relays nothing.
    relayPatches: value.relayPatches === true,
    problem: null,
  };
}

/** The run `start` launched: its id. */
export function narrowEvalStart(value: unknown): EvalStartResult {
  const started = isRecord(value) && isRecord(value.run) ? value.run.id : null;
  if (typeof started !== "string") throw new Error("printed no run");
  return { ok: true, id: started };
}

export function narrowEvalStop(value: unknown): EvalStopResult {
  if (!isRecord(value) || typeof value.stopped !== "boolean") throw unexpected();
  return { stopped: value.stopped, why: typeof value.why === "string" ? value.why : null };
}

/**
 * The relayable patches, narrowed. Any doubt about the print throws, and the
 * adapter reads that as disabled with no patch text, since this is what leaves
 * the host for the remote store.
 */
export function narrowEvalPatches(value: unknown): EvalPatchesView {
  if (!isRecord(value) || value.version !== 1 || typeof value.enabled !== "boolean" || !Array.isArray(value.patches)) throw unexpected();
  if (!value.enabled) return { enabled: false, patches: [], omitted: 0, problem: null };
  const patches: EvalPatchesView["patches"] = [];
  for (const entry of value.patches as unknown[]) {
    if (
      isRecord(entry) && typeof entry.run === "string" && typeof entry.case === "string" && typeof entry.arm === "string" &&
      typeof entry.text === "string" && typeof entry.truncated === "boolean"
    ) {
      patches.push({ run: entry.run, case: entry.case, arm: entry.arm, text: entry.text, truncated: entry.truncated });
    }
  }
  const omitted = typeof value.omitted === "number" && Number.isFinite(value.omitted) ? value.omitted : 0;
  return { enabled: true, patches, omitted, problem: null };
}

const GRADERS: readonly EvalSetGrader[] = ["held-out tests", "check", "gates"];
const CASE_STATUSES: readonly EvalSetRowView["status"][] = ["active", "saturated", "retired"];
const strings = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value] : null;

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * A row's saturation (#860), copied field by field like the rest of it. One
 * missing (an older harness) or that does not parse is null: the page never
 * flags a case saturated on a field it could not read.
 */
function saturation(value: unknown): EvalSaturationView | null {
  if (!isRecord(value) || typeof value.saturated !== "boolean" || !count(value.passes) || !count(value.window)) return null;
  return { saturated: value.saturated, passes: value.passes, window: value.window };
}

const isAxis = (value: unknown): value is EvalAxis => EVAL_AXES.includes(value as EvalAxis);
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** One calibration verdict (#876), copied field by field; null when it does not parse, so the row drops it. */
function calibrationVerdict(value: unknown): EvalCalibrationVerdictView | null {
  if (!isRecord(value)) return null;
  const { arms, axis, preferred, reason, by, at } = value;
  if (!Array.isArray(arms) || arms.length !== 2 || !arms.every(nonEmpty) || arms[0] === arms[1]) return null;
  const [first, second] = arms as [string, string];
  if (!isAxis(axis) || (preferred !== first && preferred !== second) || !nonEmpty(reason) || !nonEmpty(by) || !nonEmpty(at)) return null;
  return { arms: [first, second], axis, preferred, reason, by, at };
}

/** A row's verdicts (#876): only a list is read, and an entry that does not parse is dropped rather than drawn as a guess. */
function calibrationVerdicts(value: unknown): EvalCalibrationVerdictView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(calibrationVerdict).filter((verdict): verdict is EvalCalibrationVerdictView => verdict !== null);
}

/**
 * One calibration suggestion (#876), copied field by field: suggestions are
 * relayed on every project. A contested entry that does not parse is dropped;
 * a suggestion left with none is dropped too, since it would ask about nothing.
 */
function calibrationSuggestion(value: unknown): EvalCalibrationSuggestionView | null {
  if (!isRecord(value)) return null;
  const { id, title, contested, run, calibrations } = value;
  if (typeof id !== "string" || typeof title !== "string" || typeof run !== "string" || !count(calibrations) || !Array.isArray(contested)) return null;
  const axes = contested.flatMap((entry) => {
    if (!isRecord(entry) || !isAxis(entry.axis)) return [];
    const arms = strings(entry.arms);
    return arms === null ? [] : [{ axis: entry.axis, arms }];
  });
  if (axes.length === 0) return null;
  return { id, title, contested: axes, run, calibrations };
}

/** The set's suggestions (#876): missing (a harness older than #876) or not a list is none. */
function calibrationSuggestions(value: unknown): EvalCalibrationSuggestionView[] {
  if (!Array.isArray(value)) return [];
  return value.map(calibrationSuggestion).filter((suggestion): suggestion is EvalCalibrationSuggestionView => suggestion !== null);
}

/** One row, copied field by field so nothing undeclared reaches the remote store; null when a required field is off. */
function setRow(value: unknown, details: boolean): EvalSetRowView | null {
  if (!isRecord(value)) return null;
  const { id, repo, prs, title, tags, graders, status, addedAt, addedBy, lastRun } = value;
  const tagList = strings(tags);
  if (
    typeof id !== "string" || typeof repo !== "string" || typeof title !== "string" || typeof addedAt !== "string" || typeof addedBy !== "string" ||
    !Array.isArray(prs) || !prs.every((pr) => typeof pr === "number" && Number.isSafeInteger(pr)) || tagList === null || !Array.isArray(graders) ||
    !CASE_STATUSES.includes(status as EvalSetRowView["status"])
  ) return null;
  const run = isRecord(lastRun) && typeof lastRun.run === "string" && typeof lastRun.startedAt === "string" ? { run: lastRun.run, startedAt: lastRun.startedAt } : null;
  // The verdicts carry the operator's reasons, so they are read only with details on; the count always.
  const calibration = details ? calibrationVerdicts(value.calibration) : undefined;
  return {
    id, repo, prs: [...(prs as number[])], title, tags: tagList,
    // A grader kind this page does not know is dropped, not drawn as a guess.
    graders: graders.filter((grader): grader is EvalSetGrader => GRADERS.includes(grader as EvalSetGrader)),
    status: status as EvalSetRowView["status"], addedAt, addedBy, lastRun: run,
    saturation: saturation(value.saturation),
    calibrations: count(value.calibrations) ? value.calibrations : 0,
    ...(details && typeof value.reason === "string" ? { reason: value.reason } : {}),
    ...(details && typeof value.notes === "string" ? { notes: value.notes } : {}),
    ...(calibration === undefined ? {} : { calibration }),
  };
}

/** No floor: what an older harness, or a status that does not parse, reads as. 0.2 is eval-noise-floor.ts's default stale share. */
const NO_FLOOR: EvalNoiseStatusView = { state: "missing", floor: null, drift: null, staleShare: 0.2 };
const FLOOR_STATES: readonly EvalNoiseStatusView["state"][] = ["fresh", "stale", "missing"];
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const spreadValue = (value: unknown): number | null | undefined => (value === null ? null : finite(value) ? value : undefined);

/**
 * The set's noise-floor status, copied field by field like the rows: it is
 * relayed to the remote store. One that does not parse is no floor, so the
 * page never vouches for a floor it could not read.
 */
function noiseStatus(value: unknown): EvalNoiseStatusView {
  if (!isRecord(value) || !FLOOR_STATES.includes(value.state as EvalNoiseStatusView["state"]) || !finite(value.staleShare)) return NO_FLOOR;
  const state = value.state as EvalNoiseStatusView["state"];
  if (state === "missing") return { ...NO_FLOOR, staleShare: value.staleShare };
  const { floor, drift } = value;
  if (!isRecord(floor) || !isRecord(floor.spread) || !isRecord(drift)) return NO_FLOOR;
  const objective = spreadValue(floor.spread.objective);
  const judge = spreadValue(floor.spread.judge);
  if (
    typeof floor.version !== "string" || typeof floor.measuredAt !== "string" || typeof floor.runId !== "string" || objective === undefined || judge === undefined ||
    !finite(drift.added) || !finite(drift.retired) || !finite(drift.share)
  ) return NO_FLOOR;
  return {
    state,
    floor: { version: floor.version, measuredAt: floor.measuredAt, runId: floor.runId, spread: { objective, judge } },
    drift: { added: drift.added, retired: drift.retired, share: drift.share },
    staleShare: value.staleShare,
  };
}

/** The test-set view. */
export function narrowEvalSet(value: unknown): EvalSetView {
  if (!isRecord(value) || (value.version !== null && typeof value.version !== "string") || typeof value.details !== "boolean" || !Array.isArray(value.cases)) throw unexpected();
  const details = value.details === true;
  const cases = (value.cases as unknown[]).map((row) => setRow(row, details)).filter((row): row is EvalSetRowView => row !== null);
  return {
    version: value.version as string | null, details, cases, noiseFloor: noiseStatus(value.noiseFloor),
    calibrationSuggestions: calibrationSuggestions(value.calibrationSuggestions), problem: null,
  };
}

/** One case's curation, for the edit form; the rest of the case the CLI printed is left behind. */
export function narrowEvalSetCase(value: unknown): EvalSetCaseDetail {
  const found = isRecord(value) && isRecord(value.case) ? value.case : null;
  const tags = strings(found?.tags);
  if (found === null || typeof found.id !== "string" || tags === null || typeof found.reason !== "string" || typeof found.notes !== "string") throw unexpected();
  return { id: found.id, tags, reason: found.reason, notes: found.notes };
}

/** One suggestion, copied field by field so nothing undeclared reaches the remote store; null when a required field is off. */
function suggestionRow(value: unknown): EvalSuggestionView | null {
  if (!isRecord(value)) return null;
  const { repo, pr, title, url, mergedAt, tickets, score, reasons } = value;
  if (
    typeof repo !== "string" || typeof pr !== "number" || !Number.isSafeInteger(pr) || typeof title !== "string" || typeof url !== "string" ||
    typeof mergedAt !== "string"
  ) return null;
  return {
    repo, pr, title, url, mergedAt,
    tickets: Array.isArray(tickets) ? tickets.filter((ticket): ticket is number => typeof ticket === "number" && Number.isSafeInteger(ticket)) : [],
    score: typeof score === "number" && Number.isFinite(score) ? score : 0,
    // A signal this page does not know is kept as its text: the text says it plainly either way.
    reasons: Array.isArray(reasons)
      ? reasons.filter((reason) => isRecord(reason) && typeof reason.signal === "string" && typeof reason.text === "string")
        .map((reason) => ({ signal: reason.signal as string, text: reason.text as string }))
      : [],
  };
}

/** The suggestions. */
export function narrowEvalSuggestions(value: unknown): EvalSuggestionsView {
  if (!isRecord(value) || (value.version !== null && typeof value.version !== "string") || !Array.isArray(value.suggestions)) throw unexpected();
  const suggestions = (value.suggestions as unknown[]).map(suggestionRow).filter((row): row is EvalSuggestionView => row !== null);
  const missing = Array.isArray(value.missing)
    ? (value.missing as unknown[]).filter((entry) => isRecord(entry) && typeof entry.source === "string" && typeof entry.why === "string")
      .map((entry) => ({ source: (entry as Record<string, unknown>).source as string, why: (entry as Record<string, unknown>).why as string }))
    : [];
  return { version: value.version as string | null, suggestions, missing, problem: null };
}

/**
 * One inbox row, copied field by field so nothing undeclared reaches the
 * remote store: a plan, a diff or a path the CLI printed beside it is left
 * behind. Null when a required field is off; the list drops it.
 */
function inboxRow(value: unknown): EvalInboxRowView | null {
  if (!isRecord(value)) return null;
  const { id, source, arms, repeats, trials, recommendedBy, reason, addedAt } = value;
  const armList = strings(arms);
  if (
    typeof id !== "string" || typeof source !== "string" || armList === null || !count(repeats) ||
    (trials !== null && !count(trials)) || !isRecord(recommendedBy) ||
    (recommendedBy.kind !== "agent" && recommendedBy.kind !== "person") || typeof recommendedBy.name !== "string" ||
    typeof reason !== "string" || typeof addedAt !== "string"
  ) return null;
  return {
    id, source, arms: armList, repeats, trials: trials as number | null,
    recommendedBy: { kind: recommendedBy.kind, name: recommendedBy.name }, reason, addedAt,
  };
}

/** The inbox. */
export function narrowEvalInbox(value: unknown): EvalInboxView {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries)) throw unexpected();
  return { entries: (value.entries as unknown[]).map(inboxRow).filter((row): row is EvalInboxRowView => row !== null), problem: null };
}

const PROPOSAL_KINDS: readonly EvalProposalRowView["kind"][] = [
  "prompt-overlay", "lineup", "judge-prompt", "analyst-prompt", "case", "check", "retire-suggestion",
];
const PROPOSAL_STATUSES: readonly EvalProposalRowView["status"][] = [
  "proposed", "subset-run", "full-run", "passed", "failed", "suggested", "confirmed",
];
const runId = (value: unknown): value is string | null => value === null || typeof value === "string";

/** A proposal's verdict, copied field by field; undefined when it does not parse, never a partial verdict. */
function proposalVerdict(value: unknown): EvalProposalRowView["verdict"] | undefined {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.pass !== "boolean" || !Array.isArray(value.conditions)) return undefined;
  const conditions = (value.conditions as unknown[]).map(guardrailCondition);
  if (conditions.some((condition) => condition === null)) return undefined;
  return { pass: value.pass, conditions: conditions as EvalGuardrailConditionView[] };
}

const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * A test-set proposal's suggestion, copied field by field and only when it
 * matches the row's kind; undefined when off, so the row stays without it.
 */
function proposalSuggestion(value: unknown, kind: EvalProposalRowView["kind"]): EvalProposalSuggestionView | undefined {
  if (!isRecord(value) || value.kind !== kind) return undefined;
  if (kind === "case") {
    const { repo, prs, reason, tags } = value;
    if (
      typeof repo !== "string" || typeof reason !== "string" || !stringList(tags) || !Array.isArray(prs) || prs.length === 0 ||
      !prs.every((pr) => Number.isInteger(pr) && (pr as number) > 0)
    ) return undefined;
    return { kind, repo, prs: [...(prs as number[])], reason, tags: [...tags] };
  }
  if (kind === "check") {
    const { case: id, test, command } = value;
    // A test file only: a suggestion naming a command would put a model-written command one Confirm away from the host.
    if (typeof id !== "string" || typeof test !== "string" || command !== undefined) return undefined;
    return { kind, case: id, test };
  }
  if (kind === "retire-suggestion") {
    const { case: id, reason } = value;
    if (typeof id !== "string" || typeof reason !== "string") return undefined;
    return { kind, case: id, reason };
  }
  return undefined;
}

/**
 * One proposal row, copied field by field so nothing undeclared reaches the
 * remote store: content, an overlay path, files, a plan or a diff the CLI
 * printed beside it is left behind. Rationale, answers, a test-set target
 * and its suggestion are copied only when present and the print says the
 * project relays patches (`details`), so a CLI that over-shares on a
 * summary-only project still relays a summary.
 * Null when a required field is off; the list drops it.
 */
function proposalRow(value: unknown, details: boolean): EvalProposalRowView | null {
  if (!isRecord(value)) return null;
  const { id, run, goal, kind, status, reason, createdAt, runs, rationale, answers } = value;
  const verdict = proposalVerdict(value.verdict);
  if (
    typeof id !== "string" || typeof run !== "string" || !GUARDRAIL_GOALS.includes(goal as EvalProposalRowView["goal"]) ||
    !PROPOSAL_KINDS.includes(kind as EvalProposalRowView["kind"]) || !PROPOSAL_STATUSES.includes(status as EvalProposalRowView["status"]) ||
    verdict === undefined || (reason !== null && typeof reason !== "string") || typeof createdAt !== "string" ||
    !isRecord(runs) || !runId(runs.subset) || !runId(runs.full)
  ) return null;
  const row: EvalProposalRowView = {
    id, run, goal: goal as EvalProposalRowView["goal"], kind: kind as EvalProposalRowView["kind"], status: status as EvalProposalRowView["status"],
    verdict, reason: reason as string | null, createdAt, runs: { subset: runs.subset, full: runs.full },
  };
  if (!details) return row;
  if (typeof rationale === "string") row.rationale = rationale;
  if (Array.isArray(answers)) {
    row.answers = (answers as unknown[])
      .filter((answer): answer is Record<string, unknown> =>
        isRecord(answer) && typeof answer.knob === "string" && typeof answer.target === "string" && typeof answer.change === "string")
      .map((answer) => ({ knob: answer.knob as string, target: answer.target as string, change: answer.change as string }));
  }
  if (typeof value.target === "string") row.target = value.target;
  // A malformed suggestion is dropped, not the row: the operator still sees the proposal, without a Confirm.
  const suggestion = proposalSuggestion(value.suggestion, row.kind);
  if (suggestion !== undefined) row.suggestion = suggestion;
  return row;
}

/** The proposals. */
export function narrowEvalProposals(value: unknown): EvalProposalsView {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.proposals)) throw unexpected();
  // Only an explicit true says the rows may carry details, as relayPatches is read.
  const details = value.details === true;
  return {
    details,
    proposals: (value.proposals as unknown[]).map((row) => proposalRow(row, details)).filter((row): row is EvalProposalRowView => row !== null),
    problems: Array.isArray(value.problems) ? (value.problems as unknown[]).filter((problem): problem is string => typeof problem === "string") : [],
    problem: null,
  };
}

/**
 * An open-pr's print as the page's result, copied field by field so nothing
 * else the CLI printed is relayed. Its refusal is already redacted by the CLI,
 * as every `evals-proposals` error is.
 */
export function narrowEvalOpenPr(value: unknown): EvalOpenPrResult {
  if (
    !isRecord(value) || value.version !== 1 || (value.kind !== "opened" && value.kind !== "exists") ||
    typeof value.number !== "number" || !Number.isInteger(value.number) || value.number <= 0 ||
    typeof value.url !== "string" || typeof value.proposal !== "string" || typeof value.autoMerge !== "boolean"
  ) throw unexpected();
  return { ok: true, kind: value.kind, number: value.number, url: value.url, proposal: value.proposal, autoMerge: value.autoMerge };
}

/** The entry an inbox add wrote. */
export function narrowEvalInboxAdd(value: unknown): EvalInboxWriteResult {
  const entry = isRecord(value) && value.version === 1 ? inboxRow(value.entry) : null;
  if (entry === null) throw unexpected();
  return { ok: true, entry };
}

/** The run an inbox start launched, and the entry it removed. */
export function narrowEvalInboxStart(value: unknown): EvalInboxWriteResult {
  if (!isRecord(value) || value.version !== 1 || typeof value.removed !== "string" || !isRecord(value.run) || typeof value.run.id !== "string") throw unexpected();
  return { ok: true, run: value.run.id, removed: value.removed };
}

/** The entry an inbox dismiss removed. */
export function narrowEvalInboxDismiss(value: unknown): EvalInboxWriteResult {
  if (!isRecord(value) || value.version !== 1 || typeof value.removed !== "string") throw unexpected();
  return { ok: true, removed: value.removed };
}

/**
 * A detached propose's print as the page's result, copied field by field so
 * nothing else the CLI printed is relayed.
 */
export function narrowEvalImprove(value: unknown): EvalImproveResult {
  if (
    !isRecord(value) || value.ok !== true || value.started !== true || typeof value.run !== "string" ||
    (value.goal !== "quality" && value.goal !== "cost")
  ) throw unexpected();
  return { ok: true, started: true, run: value.run, goal: value.goal };
}

/**
 * `{sha, case}` from a write, as the page's result. Add, edit, retire, keep and
 * calibrate print the case itself; check prints only its id, beside the two
 * outcomes the page does not need.
 */
export function narrowEvalSetWrite(value: unknown): EvalSetWriteResult {
  const id = !isRecord(value) ? null : isRecord(value.case) ? value.case.id : value.case;
  if (!isRecord(value) || typeof value.sha !== "string" || typeof id !== "string") throw unexpected();
  return { ok: true, id, sha: value.sha };
}

/**
 * The CLI reads a value that starts with `--` as a missing value and has no
 * `--flag=value` form, so such text is refused here rather than passed on to
 * be refused as a usage error, or worse, read as the next flag.
 */
function flagLike(body: { tags?: string[]; notes?: string; reason?: string; test?: string; command?: string }): string | null {
  if (body.reason?.startsWith("--")) return "the reason may not start with --";
  if (body.test?.startsWith("--")) return "the test path may not start with --";
  if (body.command?.startsWith("--")) return "the command may not start with --";
  if (body.notes?.startsWith("--")) return "the notes may not start with --";
  if (body.tags?.some((tag) => tag.startsWith("--"))) return "a tag may not start with --";
  return null;
}

/** A write's result as its narrow read it, or its refusal. */
const orRefused = <T>(answer: HarnessAnswer<T>): T | { ok: false; why: string } => (answer.ok ? answer.value : { ok: false, why: answer.why });

export function createEvalsAdapter(config: EvalsAdapterConfig): EvalsAdapter {
  const { root } = config;
  // The CLIs find the project from RALPH_PROJECT (paths.ts projectRoot), and
  // are not told of a state root: the place names a folder, not a `root`.
  const at = config.harness.at({ folder: root, config: root, id: config.project });
  const now = config.now ?? Date.now;
  // One suggest run at a time per project, its last answer served while the
  // next one runs: see EVALS_SUGGEST_WAIT_MS.
  let suggested: { at: number; view: EvalSuggestionsView } | null = null;
  let suggesting: Promise<EvalSuggestionsView> | null = null;
  // Bumped by every add: a run that started before an add read the set
  // without it, so its answer would bring the added PR back.
  let generation = 0;
  const refreshSuggestions = (): Promise<EvalSuggestionsView> => {
    const started = generation;
    suggesting ??= at.ask(EVALS_SET_SURFACE.suggest)
      .then((answer) => {
        const view: EvalSuggestionsView = answer.ok ? answer.value : { version: null, suggestions: [], missing: [], problem: answer.why };
        const last = suggested;
        if (started !== generation) {
          // Serve what we had (the add already dropped its PR from it), and
          // leave it stale so the next read starts a run that sees the add.
          suggested = { at: Number.NEGATIVE_INFINITY, view: last?.view ?? view };
          return suggested.view;
        }
        // A run that failed keeps the last good list on screen, with why it
        // could not be refreshed, rather than blanking it until the next run.
        const kept = view.problem !== null && last !== null && last.view.problem === null
          ? { ...last.view, problem: `Not refreshed: ${view.problem}` }
          : view;
        suggested = { at: now(), view: kept };
        return kept;
      })
      .finally(() => { suggesting = null; });
    return suggesting;
  };
  return {
    async runs() {
      const answer = await at.ask(EVALS_SURFACE.runs);
      return answer.ok ? answer.value : { ...EMPTY, problem: answer.why };
    },
    async patches() {
      const answer = await at.ask(EVALS_SURFACE.patches);
      // Fails closed: these leave the host for the remote store.
      return answer.ok ? answer.value : { enabled: false, patches: [], omitted: 0, problem: answer.why };
    },
    start: async (plan) => orRefused(await at.ask(EVALS_SURFACE.start, { input: JSON.stringify(plan) })),
    async stop(id) {
      const answer = await at.ask(EVALS_SURFACE.stop, { args: ARGS.stop(id) });
      return answer.ok ? answer.value : { stopped: false, why: answer.why };
    },
    async patch(id, ticket, arm) {
      const answer = await at.ask(EVALS_SURFACE.patch, { args: ARGS.patch(id, ticket, arm) });
      return answer.ok ? { ok: true, text: answer.value } : { ok: false, why: answer.why };
    },
    async set() {
      const answer = await at.ask(EVALS_SET_SURFACE.view);
      return answer.ok ? answer.value : { version: null, details: false, cases: [], noiseFloor: NO_FLOOR, calibrationSuggestions: [], problem: answer.why };
    },
    async setCase(id) {
      const answer = await at.ask(EVALS_SET_SURFACE.show, { args: [id] });
      return answer.ok ? { ok: true, case: answer.value } : { ok: false, why: answer.why };
    },
    async setAdd(body) {
      const refused = flagLike(body);
      if (refused !== null) return { ok: false, why: refused };
      const added = orRefused(await at.ask(EVALS_SET_SURFACE.add, { args: ARGS.setAdd(body) }));
      // The added PRs are held now: drop them from the served suggestions at
      // once, and age the rest so the next read starts a fresh run.
      if (added.ok) generation += 1;
      if (added.ok && suggested !== null) {
        const held = new Set(body.prs);
        const sameRepo = (repo: string) => repo.toLowerCase() === body.repo.toLowerCase();
        suggested = {
          at: Number.NEGATIVE_INFINITY,
          view: { ...suggested.view, suggestions: suggested.view.suggestions.filter((row) => !(sameRepo(row.repo) && held.has(row.pr))) },
        };
      }
      return added;
    },
    async setEdit(body) {
      const refused = flagLike(body);
      if (refused !== null) return { ok: false, why: refused };
      return orRefused(await at.ask(EVALS_SET_SURFACE.edit, { args: ARGS.setEdit(body) }));
    },
    setRetire: async (id) => orRefused(await at.ask(EVALS_SET_SURFACE.retire, { args: [id] })),
    setKeep: async (id) => orRefused(await at.ask(EVALS_SET_SURFACE.keep, { args: [id] })),
    async setCheck(body) {
      const refused = flagLike(body);
      if (refused !== null) return { ok: false, why: refused };
      return orRefused(await at.ask(EVALS_SET_SURFACE.check, { args: ARGS.setCheck(body) }));
    },
    async setCalibrate(body) {
      const refused = flagLike(body);
      if (refused !== null) return { ok: false, why: refused };
      return orRefused(await at.ask(EVALS_SET_SURFACE.calibrate, { args: ARGS.setCalibrate(body) }));
    },
    async inbox() {
      const answer = await at.ask(EVALS_INBOX_SURFACE.list);
      return answer.ok ? answer.value : { entries: [], problem: answer.why };
    },
    async inboxAdd(body) {
      const reason = body.reason ?? EVAL_INBOX_DEFAULT_REASON;
      const refused = flagLike({ reason });
      if (refused !== null) return { ok: false, why: refused };
      return orRefused(await at.ask(EVALS_INBOX_SURFACE.add, { args: ARGS.inboxAdd(reason), input: JSON.stringify(body.plan) }));
    },
    inboxStart: async (id) => orRefused(await at.ask(EVALS_INBOX_SURFACE.start, { args: [id] })),
    inboxDismiss: async (id) => orRefused(await at.ask(EVALS_INBOX_SURFACE.dismiss, { args: [id] })),
    async proposals() {
      const answer = await at.ask(EVALS_PROPOSALS_SURFACE.list, { args: ARGS.proposals(root) });
      return answer.ok ? answer.value : { details: false, proposals: [], problems: [], problem: answer.why };
    },
    openProposalPr: async (body) => orRefused(await at.ask(EVALS_PROPOSALS_SURFACE.openPr, { args: ARGS.openPr(body.proposal, root) })),
    improvePropose: async (body) => orRefused(await at.ask(EVALS_IMPROVE_SURFACE.propose, { args: ARGS.propose(body.run, body.goal) })),
    async suggestions() {
      const last = suggested;
      if (last !== null && now() - last.at < EVALS_SUGGEST_FRESH_MS) return last.view;
      const fresh = refreshSuggestions();
      if (last !== null) return last.view;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pending = new Promise<EvalSuggestionsView>((resolve) => {
        timer = setTimeout(() => resolve({ version: null, suggestions: [], missing: [], problem: null, pending: true }), EVALS_SUGGEST_WAIT_MS);
      });
      try {
        return await Promise.race([fresh, pending]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
