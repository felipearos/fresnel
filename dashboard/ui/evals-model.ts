/**
 * The Evals tab's decisions (#801), pure so they are tested in node: the Run
 * form's state and the plan it sends, the estimate shown before a start, and
 * how a run's numbers are labelled. `evals.tsx` only draws.
 */
import type {
  EvalAccuracyTallyView,
  EvalArmGapView,
  EvalGoalVerdictView,
  EvalGuardrailConditionView,
  EvalJudgeAccuracyView,
  EvalArmResolutionView,
  EvalArmTotalView,
  EvalAxis,
  EvalAxisGapView,
  EvalCaseArmView,
  EvalAxisSpreadView,
  EvalCalibrationSuggestionView,
  EvalCalibrationVerdictView,
  EvalCaseView,
  EvalNoiseSpreadView,
  EvalNoiseStatusView,
  EvalProposalKind,
  EvalProposalRowView,
  EvalProposalStatus,
  EvalProposalSuggestionView,
  EvalRepeatView,
  EvalRunView,
  EvalSetRowView,
  EvalSetView,
  EvalSuggestionsView,
  EvalSuggestionView,
  EvalsView,
} from "../contracts";
import { EVAL_AXES } from "../contracts";

// Thousands of tokens, grouped the en-US way. A number formatter rather than
// toLocaleString, which the time-format guard bans outright.
const thousands = new Intl.NumberFormat("en-US");

export const EVAL_AXIS_LABELS: Record<EvalAxis, string> = {
  correctness: "Correct",
  scope: "Scope",
  tests: "Tests",
  maintainability: "Fit",
  review: "Review",
};

export interface ArmForm { name: string; lineup: string; overlay: string }
export interface JudgeForm { name: string; runner: string; model: string }
export interface RunForm {
  /** Where the cases come from: merged PRs, a clerk's person tickets (a backtest), or the project's test set. */
  source: "pr" | "clerk" | "set";
  prs: string;
  ticket: string;
  repo: string;
  clerk: string;
  /** How many of the clerk's person tickets to replay at most. */
  cap: number;
  /** `YYYY-MM-DD` as a date input gives it, or "" for no lower bound. */
  since: string;
  /** A clerk run's local checkout of each app repo it draws from: repo → path as typed. */
  checkouts: Record<string, string>;
  arms: ArmForm[];
  judges: JudgeForm[];
  repeats: number;
  trialMinutes: number;
  /** Which of the test set's cases a set run replays: every active one, those carrying a tag, or a hand-picked list. */
  setMode: "all" | "tags" | "subset";
  setTags: string[];
  /** Case ids; a stale one (gone or retired) is dropped by `selectSetCases`. */
  setCases: string[];
}

export const MAX_ARMS = 6;
export const MAX_CLERK_CAP = 50;
/** The trial cap's bounds, in minutes: the field's own min and max, checked again before a plan is sent. */
export const MIN_TRIAL_MINUTES = 10;
export const MAX_TRIAL_MINUTES = 240;

/** The form a new run opens with: two arms on the live lineup and the view's default panel. */
export function defaultForm(view: EvalsView | null): RunForm {
  return {
    source: "pr",
    prs: "",
    ticket: "",
    repo: "",
    clerk: view?.clerks?.[0] ?? "",
    cap: 10,
    since: "",
    checkouts: {},
    arms: [{ name: "live", lineup: "live", overlay: "" }, { name: "candidate", lineup: view?.lineups[0] ?? "live", overlay: "" }],
    judges: (view?.defaults.panel ?? [{ name: "opus", runner: "claude", model: "claude-opus-5-6" }]).map((judge) => ({ ...judge })),
    repeats: view?.defaults.repeats ?? 2,
    trialMinutes: view?.defaults.trialMinutes ?? 90,
    setMode: "all",
    setTags: [],
    setCases: [],
  };
}

/**
 * The test set's cases a set form selects, mirroring the harness's
 * `selectCases` (#854): a retired case never; a saturated one still does; a
 * tag filter passes a case carrying ANY listed tag; a subset passes only its
 * ids. The mode decides which list applies, so a list the other mode left
 * behind is not sent and does not count.
 */
export function selectSetCases(cases: readonly EvalSetRowView[], form: Pick<RunForm, "setMode" | "setTags" | "setCases">): EvalSetRowView[] {
  const live = cases.filter((entry) => entry.status !== "retired");
  if (form.setMode === "tags") {
    const tags = new Set(form.setTags);
    return live.filter((entry) => entry.tags.some((tag) => tags.has(tag)));
  }
  if (form.setMode === "subset") {
    const ids = new Set(form.setCases);
    return live.filter((entry) => ids.has(entry.id));
  }
  return live;
}

/** Every tag a non-retired case carries, sorted: the chips the By tag mode offers. */
export function setTagsOffered(cases: readonly EvalSetRowView[]): string[] {
  return [...new Set(cases.filter((entry) => entry.status !== "retired").flatMap((entry) => entry.tags))].sort();
}

/** The set's version as the page shows it: a short sha, or "uncommitted". */
export const setShortVersion = (version: string | null): string => (version === null ? "uncommitted" : version.slice(0, 7));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");
const isArm = (value: unknown): value is ArmForm => isRecord(value) && typeof value.name === "string" && typeof value.lineup === "string" && typeof value.overlay === "string";
const isJudge = (value: unknown): value is JudgeForm =>
  isRecord(value) && typeof value.name === "string" && typeof value.runner === "string" && value.runner !== "" && typeof value.model === "string";

/**
 * A stored form merged over the fallback field by field: a field of the
 * wrong type or shape keeps the fallback's, so a form saved by an older page
 * (or garbage in localStorage) never breaks this one.
 */
export function restoreForm(stored: unknown, fallback: RunForm): RunForm {
  if (!isRecord(stored)) return fallback;
  const pick = <K extends keyof RunForm>(key: K, valid: (value: unknown) => boolean): RunForm[K] =>
    valid(stored[key]) ? (stored[key] as RunForm[K]) : fallback[key];
  const string = (value: unknown) => typeof value === "string";
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  return {
    source: pick("source", (value) => value === "pr" || value === "clerk" || value === "set"),
    prs: pick("prs", string),
    ticket: pick("ticket", string),
    repo: pick("repo", string),
    clerk: pick("clerk", string),
    cap: pick("cap", number),
    since: pick("since", string),
    checkouts: pick("checkouts", (value) => isRecord(value) && Object.values(value).every((path) => typeof path === "string")),
    arms: pick("arms", (value) => Array.isArray(value) && value.length > 0 && value.every(isArm)),
    judges: pick("judges", (value) => Array.isArray(value) && value.length > 0 && value.every(isJudge)),
    repeats: pick("repeats", number),
    trialMinutes: pick("trialMinutes", number),
    setMode: pick("setMode", (value) => value === "all" || value === "tags" || value === "subset"),
    setTags: pick("setTags", isStrings),
    setCases: pick("setCases", isStrings),
  };
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `12, #13 14` → [12, 13, 14]; null when anything else is in it. */
export function parsePrs(text: string): number[] | null {
  const parts = text.split(/[\s,]+/).filter(Boolean).map((part) => part.replace(/^#/, ""));
  if (parts.length === 0 || parts.some((part) => !/^[1-9]\d*$/.test(part))) return null;
  return [...new Set(parts.map(Number))];
}

/** An OpenCode model id: `provider/model`, the form the harness's panel parser takes. */
const OPENCODE_MODEL = /^[^/\s]+\/\S+$/;

/**
 * The plan the form sends, or the first thing wrong with it. Only what the
 * page can judge is judged here; whether it would run is the harness's
 * answer, which the start shows as a refusal.
 */
export function buildPlan(form: RunForm, clerkRepos: readonly string[] = [], set: EvalSetView | null = null): { ok: true; plan: Record<string, unknown> } | { ok: false; why: string } {
  if (form.source === "set") {
    if (set === null) return { ok: false, why: "The test set has not loaded yet." };
    if (set.problem !== null) return { ok: false, why: `The test set could not be read: ${set.problem}` };
    if (form.setMode === "tags" && form.setTags.length === 0) return { ok: false, why: "Pick at least one tag." };
    if (form.setMode === "subset" && form.setCases.length === 0) return { ok: false, why: "Pick at least one case." };
    const selected = selectSetCases(set.cases, form);
    if (selected.length === 0) return { ok: false, why: "The selection holds no case to run: a retired case never runs, and a picked one may be gone." };
    const shared = sharedPlan(form);
    if (!shared.ok) return shared;
    // Only the mode's own list is sent; a subset sends the ids still offered,
    // so the run starts exactly the cases the estimate counted.
    const source = form.setMode === "tags" ? { kind: "set", tags: form.setTags } : form.setMode === "subset" ? { kind: "set", cases: selected.map((entry) => entry.id) } : { kind: "set" };
    return { ok: true, plan: { source, ...shared.plan } };
  }
  if (form.source === "clerk") {
    // A clerk plan carries no `source` key: the harness reads `clerk` + `sample` as a backtest.
    const clerk = form.clerk.trim();
    if (clerk === "") return { ok: false, why: "Choose the clerk whose person tickets to replay." };
    if (!Number.isInteger(form.cap) || form.cap < 1 || form.cap > MAX_CLERK_CAP) return { ok: false, why: `The ticket cap is a whole number from 1 to ${MAX_CLERK_CAP}.` };
    const since = form.since.trim();
    if (since !== "" && !isDate(since)) return { ok: false, why: "Since is a date (YYYY-MM-DD); leave it empty for no lower bound." };
    // The harness clones a clerk run's trials from a local checkout of each
    // app repo the sample draws from, and refuses the plan without one.
    const sources: Record<string, string> = {};
    for (const repo of clerkRepos) {
      const path = (form.checkouts[repo] ?? "").trim();
      if (!path.startsWith("/")) return { ok: false, why: `Name an absolute path to a checkout of ${repo} on the machine.` };
      sources[repo] = path;
    }
    const shared = sharedPlan(form);
    if (!shared.ok) return shared;
    return { ok: true, plan: { clerk, sample: { cap: form.cap, ...(since === "" ? {} : { since: `${since}T00:00:00Z` }) }, ...(clerkRepos.length === 0 ? {} : { sources }), ...shared.plan } };
  }
  const prs = parsePrs(form.prs);
  if (prs === null) return { ok: false, why: "Name the merged PR numbers to replay, e.g. 2731 or 2731, 2740." };
  if (prs.length > 10) return { ok: false, why: "At most 10 PRs: one ticket's work." };
  const ticket = form.ticket.trim();
  if (ticket !== "" && !/^(?:#\d+|[A-Z][A-Z0-9_]*-\d+)$/.test(ticket)) return { ok: false, why: "The ticket is #<number> on GitHub or a key such as OA-12; leave it empty to use the issue the PR closes." };
  const shared = sharedPlan(form);
  if (!shared.ok) return shared;
  const repo = form.repo.trim();
  if (repo !== "" && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, why: "The repo is owner/name; leave it empty for the project's." };
  return {
    ok: true,
    plan: {
      source: { kind: "pr", prs, ...(ticket === "" ? {} : { ticket }), ...(repo === "" ? {} : { repo }) },
      ...shared.plan,
    },
  };
}

/** A real calendar date in `YYYY-MM-DD`, so `2026-02-30` is refused rather than sent. */
function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text; // time-format: utc-day validation — validates a YYYY-MM-DD input, never shown
}

/** The arms, repeats, caps and judge panel every plan carries, whatever its source. */
function sharedPlan(form: RunForm): { ok: true; plan: Record<string, unknown> } | { ok: false; why: string } {
  if (form.arms.length < 1) return { ok: false, why: "Add at least one arm." };
  if (form.arms.length > MAX_ARMS) return { ok: false, why: `At most ${MAX_ARMS} arms.` };
  const names = new Set<string>();
  for (const arm of form.arms) {
    if (!KEBAB.test(arm.name) || arm.name === "a") return { ok: false, why: `Arm "${arm.name}": a name in lowercase-kebab-case, not "a" (the reference's).` };
    if (names.has(arm.name)) return { ok: false, why: `Two arms are named ${arm.name}.` };
    names.add(arm.name);
    if (arm.overlay.trim() !== "" && !arm.overlay.trim().startsWith("/")) return { ok: false, why: `Arm ${arm.name}: the overlay is an absolute path to a directory of prompt files.` };
  }
  if (!Number.isInteger(form.trialMinutes) || form.trialMinutes < MIN_TRIAL_MINUTES || form.trialMinutes > MAX_TRIAL_MINUTES) return { ok: false, why: `The trial cap is ${MIN_TRIAL_MINUTES} to ${MAX_TRIAL_MINUTES} minutes.` };
  if (form.judges.length === 0) return { ok: false, why: "Add at least one judge." };
  const judges = new Set<string>();
  for (const judge of form.judges) {
    if (judge.model.trim() === "") return { ok: false, why: "Every judge names a model." };
    const name = judge.name.trim() || judge.model.trim();
    // The harness refuses it too; refused here so neither Start nor the Inbox sends a plan it would reject.
    if (judge.runner === "opencode" && !OPENCODE_MODEL.test(judge.model.trim())) return { ok: false, why: `Judge ${name}: OpenCode names a model provider/model.` };
    if (judges.has(name)) return { ok: false, why: `Two judges are named ${name}; name one.` };
    judges.add(name);
  }
  return {
    ok: true,
    plan: {
      arms: form.arms.map((arm) => ({ name: arm.name, lineup: arm.lineup, ...(arm.overlay.trim() === "" ? {} : { overlay: arm.overlay.trim() }) })),
      repeats: form.repeats,
      caps: { trialMinutes: form.trialMinutes },
      scoring: {
        judge: {
          panel: form.judges.map((judge) => ({ runner: judge.runner, model: judge.model.trim(), ...(judge.name.trim() === "" ? {} : { name: judge.name.trim() }) })),
        },
      },
    },
  };
}

/**
 * What a start will cost, before it is started: one trial per arm and case,
 * and up to `repeats` more each if the arms disagree. A PR plan is one case;
 * a clerk plan is up to `cap` tickets, so its counts are ceilings; a set plan
 * is exactly the cases it selects. Time is the project's median trial when it
 * has run any, else the cap; tokens only from history.
 */
export function estimate(form: RunForm, history: EvalsView["history"] | null, setCases: readonly EvalSetRowView[] = []): { text: string; trials: number; worst: number } {
  const clerk = form.source === "clerk";
  const set = form.source === "set";
  const cases = clerk ? form.cap : set ? selectSetCases(setCases, form).length : 1;
  const arms = form.arms.length;
  const trials = cases * arms;
  const worst = trials * (1 + form.repeats);
  const per = history?.trialSeconds ?? null;
  const hours = (count: number, seconds: number) => `${(count * seconds / 3600).toFixed(count * seconds >= 36_000 ? 0 : 1)} h`;
  const time = per === null
    ? `up to ${hours(trials, form.trialMinutes * 60)} (${hours(worst, form.trialMinutes * 60)} with repeats) at the ${form.trialMinutes}-minute cap`
    : `about ${hours(trials, per)} (${hours(worst, per)} with repeats), from this project's median trial`;
  const tokens = history?.trialTokens == null ? "" : `; about ${thousands.format(Math.round(trials * history.trialTokens / 1000))}k tokens`;
  const judges = form.judges.length * cases;
  // The sample may hold fewer tickets than the cap, so a clerk's counts are "up to".
  const count = clerk
    ? `up to ${trials} trial${trials === 1 ? "" : "s"} (${cases} ticket${cases === 1 ? "" : "s"} × ${arms} arm${arms === 1 ? "" : "s"})`
    : set
    ? `${trials} trial${trials === 1 ? "" : "s"} (${cases} case${cases === 1 ? "" : "s"} × ${arms} arm${arms === 1 ? "" : "s"})`
    : `${trials} trial${trials === 1 ? "" : "s"}`;
  return {
    trials,
    worst,
    text: `${count}, up to ${worst} if the arms disagree: ${time}${tokens}. Then ${judges} judge call${judges === 1 ? "" : "s"} and one analyst call. Trials wait for the live loops' host lease and a Claude window under the usage guard.`,
  };
}

export const durationLabel = (seconds: number | null): string => {
  if (seconds === null) return "—";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

export const costLabel = (usd: number | null, partial = false): string =>
  usd === null ? "unknown" : `${partial ? "≥ " : ""}$${usd.toFixed(2)}`;

export const tokensLabel = (tokens: number | null): string =>
  tokens === null ? "—" : tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;

/**
 * What an inbox entry (#872) would use if started: its worst-case trials at
 * this project's median trial, tokens and time, as `estimate` reckons a form.
 * A set plan's trials are only known at start, and a project with no run yet
 * has no median to multiply.
 */
export function inboxCost(trials: number | null, history: EvalsView["history"] | null): string {
  if (trials === null) return "trials picked from the test set at start";
  const count = `up to ${trials} trial${trials === 1 ? "" : "s"}`;
  const parts = [
    history?.trialTokens == null ? null : `about ${tokensLabel(trials * history.trialTokens)} tokens`,
    history?.trialSeconds == null ? null : `about ${durationLabel(trials * history.trialSeconds)}`,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? `${count}; no run yet to estimate usage from` : `${count}: ${parts.join(", ")}, from this project's median trial`;
}

/** `inboxCost` for a phone's inbox row: the trials and the time. The tokens are left to the sheet, which has the room. */
export function inboxShortCost(trials: number | null, history: EvalsView["history"] | null): string {
  if (trials === null) return "trials picked at start";
  const count = `up to ${trials} trial${trials === 1 ? "" : "s"}`;
  return history?.trialSeconds == null ? count : `${count}, about ${durationLabel(trials * history.trialSeconds)}`;
}

/** `a` is the merged PR; every other arm by its own name. */
export const armLabel = (arm: string, run: Pick<EvalCaseView, "reference">): string =>
  arm !== "a" ? arm : run.reference === "loop" ? "reference (loop)" : run.reference === "mixed" ? "reference" : "reference (person)";

/** A run's one-line source: `acme/app #12, #13`, the clerk it sampled, or the test set's version. */
export function sourceLabel(run: EvalRunView): string {
  if (run.source.kind === "clerk") return `clerk ${run.source.clerk}'s person tickets`;
  if (run.source.kind === "set") return `Test set ${setShortVersion(run.source.version)}`;
  return `${run.source.repo} ${run.source.prs.map((pr) => `#${pr}`).join(", ")}`;
}

/** `owner/name` out of the address the loops report for the project's repository. */
export const repoSlug = (url: string | null | undefined): string | null => /([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url ?? "")?.[1] ?? null;

/** Pull requests a list names before it is cut to a count. */
const TITLE_PRS = 3;

/**
 * A run's source as a phone's title: the repo is named only when it is not the
 * project's own, and a long list of PRs is cut to its first three and a count.
 */
export function sourceTitle(run: EvalRunView, ownRepo: string | null): string {
  if (run.source.kind !== "pr") return sourceLabel(run);
  const { repo, prs } = run.source;
  const more = prs.length > TITLE_PRS ? ` +${prs.length - TITLE_PRS}` : "";
  const list = `${prs.slice(0, TITLE_PRS).map((pr) => `#${pr}`).join(", ")}${more}`;
  const own = ownRepo !== null && repo.toLowerCase() === ownRepo.toLowerCase();
  return `${own ? (prs.length === 1 ? "PR" : "PRs") : repo} ${list}`;
}

/** A model with its runner named only when it is not the default one: `claude-opus-5-6`, `codex gpt-5.5`. */
const modelWithRunner = (runner: string, model: string): string => (runner === "claude" ? model : `${runner} ${model}`);

/** An arm's recorded resolution by own key: `constructor` is a valid arm name and must not read the prototype's. */
export function armResolutionFor(run: Pick<EvalRunView, "resolved">, arm: string): EvalArmResolutionView | undefined {
  const arms = run.resolved?.arms;
  return arms !== undefined && Object.hasOwn(arms, arm) ? arms[arm] : undefined;
}

/** An arm's resolved models, one line per stage and one for its overlay: `coder claude-opus-5-6 (high)`, `overlay 3f2a1b9c`. */
export function modelLines(resolution: EvalArmResolutionView | undefined): string[] {
  if (resolution === undefined) return [];
  const parts = resolution.stages.map((stage) => `${stage.stage} ${modelWithRunner(stage.runner, stage.model)}${stage.effort === null ? "" : ` (${stage.effort})`}`);
  if (resolution.overlayHash !== null) parts.push(`overlay ${resolution.overlayHash.slice(0, 8)}`);
  return parts;
}

/** An arm's resolved models on one line (#816): `coder claude-opus-5-6 (high) · executor codex gpt-5.5 · overlay 3f2a1b9c`. */
export function modelsLabel(resolution: EvalArmResolutionView | undefined): string | null {
  const lines = modelLines(resolution);
  return lines.length === 0 ? null : lines.join(" · ");
}

/** The run's judges, a line each: `opus (claude-opus-5-6)`, `gpt (codex gpt-5.5)`. */
export const panelLines = (run: Pick<EvalRunView, "panel">): string[] =>
  run.panel.map((judge) => `${judge.name} (${modelWithRunner(judge.runner, judge.model)})`);

/** The run's panel and seed (#816): `Panel opus (claude-opus-5-6), gpt (codex gpt-5.5) · seed s-1`; null when it has neither. */
export function runConfigLabel(run: Pick<EvalRunView, "panel" | "resolved">): string | null {
  const parts: string[] = [];
  if (run.panel.length > 0) parts.push(`Panel ${panelLines(run).join(", ")}`);
  const seed = run.resolved?.seed ?? null;
  if (seed !== null) parts.push(`seed ${seed}`);
  return parts.length === 0 ? null : parts.join(" · ");
}

export type RunStatus = { label: string; tone: "live" | "ok" | "warn" | "muted" };

/** Whether a goal's guardrail failed, which outranks a win. */
export const guardrailFailed = (run: EvalRunView): boolean => run.guardrails?.goals.some((goal) => !goal.pass) === true;

/** Where a run is, before any wording: the one reading `runStatus` and `runMark` label. */
function runState(run: EvalRunView): "starting" | "running" | "stopped" | "resumable" | "batch-cap" | "finished" {
  if (run.running) return run.cases.length === 0 ? "starting" : "running";
  if (run.problem !== null) return "stopped";
  if (run.finishedAt === null) return "resumable";
  return run.stoppedBy === "batch-cap" ? "batch-cap" : "finished";
}

const RUN_STATUS: Record<ReturnType<typeof runState>, RunStatus> = {
  starting: { label: "Starting", tone: "live" },
  running: { label: "Running", tone: "live" },
  stopped: { label: "Stopped", tone: "warn" },
  resumable: { label: "Stopped, resumable", tone: "warn" },
  "batch-cap": { label: "Hit the batch cap", tone: "warn" },
  finished: { label: "Finished", tone: "ok" },
};

export const runStatus = (run: EvalRunView): RunStatus => ({ ...RUN_STATUS[runState(run)] });

/** Whether an arm's score on an axis is one the judge families contested. */
export const contestedFor = (entry: EvalCaseView, arm: string, axis: EvalAxis): boolean =>
  entry.contested.some((contested) => contested.axis === axis && contested.arms.includes(arm));

/** The panel's ranking as text, best first: `opus > reference = sonnet`. */
export function rankingLabel(entry: EvalCaseView): string | null {
  if (entry.ranking === null) return null;
  return entry.ranking.map((tier) => tier.map((arm) => armLabel(arm, entry)).join(" = ")).join(" > ");
}

const decimal = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(1));

/**
 * An arm's axis over its repeated trials (#821): `3.7 (3–4)`, the mean then its
 * range; the value alone with no spread. Undefined is a snapshot from a host
 * that predates #821 (the remote page can be newer than the bridge): a dash.
 */
export function spreadLabel(spread: EvalAxisSpreadView | null | undefined): string {
  if (spread == null) return "—";
  return spread.min === spread.max ? decimal(spread.mean) : `${decimal(spread.mean)} (${decimal(spread.min)}–${decimal(spread.max)})`;
}

/*
 * A test-set run's two scores (#855) are labelled apart and drawn in separate
 * cells: nothing here adds, averages or otherwise combines the objective
 * result with the judge score. Undefined is a snapshot from a host that
 * predates #855, read as absent.
 */

/** Whether the run's totals carry either score, so the page adds the Objective and Judge score columns. */
export const runHasGrades = (run: Pick<EvalRunView, "totals">): boolean =>
  run.totals.some((total) => total.objective != null || total.judge != null);

/** Whether the case carries a grade, so its arm table adds the Objective and Judge score columns. */
export const caseHasGrade = (entry: Pick<EvalCaseView, "grade">): boolean => entry.grade != null;

/** An arm's objective tally: `1/1`, `0/1 · 1 check pending`, or a dash with nothing graded or pending. */
export function objectiveTotalLabel(objective: EvalArmTotalView["objective"] | undefined): string {
  if (objective == null) return "—";
  const parts = [
    ...(objective.graded > 0 ? [`${objective.passed}/${objective.graded}`] : []),
    ...(objective.pending > 0 ? [`${objective.pending} ${objective.pending === 1 ? "check" : "checks"} pending`] : []),
  ];
  return parts.length === 0 ? "—" : parts.join(" · ");
}

/** An arm's mean judge score and the cases it is over: `4.11 over 4 cases`; a dash with none. */
export function judgeTotalLabel(judge: EvalArmTotalView["judge"] | undefined): string {
  if (judge == null || judge.mean === null) return "—";
  return `${judge.mean.toFixed(2)} over ${judge.cases} ${judge.cases === 1 ? "case" : "cases"}`;
}

/** The case's grader as a small label: `tests`, `check`, `judge-only`, `judge-only · no evidence` (or `check · no evidence`); null with none. */
export function graderLabel(grade: EvalCaseView["grade"] | undefined): string | null {
  if (grade == null) return null;
  return grade.noEvidence ? `${grade.grader} · no evidence` : grade.grader;
}

/** The cases with the contested ones first, each group in the read's order. */
export const caseOrder = (cases: readonly EvalCaseView[]): EvalCaseView[] =>
  [...cases.filter((entry) => entry.contested.length > 0), ...cases.filter((entry) => entry.contested.length === 0)];

/** What a case says under its title: its PRs, who the panel put first, and its grader; each left out when it has none. */
export function caseFacts(entry: EvalCaseView): string[] {
  const facts: string[] = [];
  if (entry.prs.length > 0) facts.push(entry.prs.map((pr) => `#${pr}`).join(", "));
  const first = (entry.ranking?.[0] ?? []).map((arm) => armLabel(arm, entry));
  if (first.length > 0) facts.push(first.length === 1 ? `${first[0]} won` : `tied: ${first.join(", ")}`);
  const grader = graderLabel(entry.grade);
  if (grader !== null) facts.push(`grader: ${grader}`);
  return facts;
}

/** Where the panel contested the case, in words; null where it did not. */
export function contestedLine(entry: EvalCaseView): string | null {
  if (entry.contested.length === 0) return null;
  const where = entry.contested.map((contested) => `${EVAL_AXIS_LABELS[contested.axis]} (${contested.arms.map((arm) => armLabel(arm, entry)).join(" vs ")})`);
  return `Contested by ${entry.contestedRule} — read the diffs: ${where.join("; ")}`;
}

/** Whether the panel contested a score of this arm: the ones to read first. */
export const armContested = (entry: Pick<EvalCaseView, "contested">, arm: string): boolean =>
  entry.contested.some((contested) => contested.arms.includes(arm));

/** What an arm came to on a case, on one line; an old run or one off the test set has no judge score, so its mean is taken here the same way. */
export function caseArmFacts(arm: EvalCaseArmView): string {
  const facts = [arm.outcome ?? "merged"];
  if (arm.gates !== null) facts.push(`gates ${arm.gates}`);
  if (arm.heldOut !== null) facts.push(`held-out ${arm.heldOut}`);
  const scores = arm.axes.flatMap((judge) => EVAL_AXES.map((axis) => judge.scores[axis])).filter((score): score is number => score !== null);
  const score = arm.judge ?? (scores.length === 0 ? null : scores.reduce((sum, each) => sum + each, 0) / scores.length);
  if (score !== null) facts.push(`score ${judgeScoreLabel(score)}`);
  return facts.join(" · ");
}

/** An arm's totals on one line: `10/10 green, 3/10 panel wins, 1h 32m`. */
export function armFacts(total: EvalArmTotalView): string {
  const facts = [`${total.green}/${total.ran} green`];
  if (total.judged > 0) facts.push(`${total.wins}/${total.judged} panel wins`);
  if (total.medianWallSeconds !== null) facts.push(durationLabel(total.medianWallSeconds));
  return facts.join(", ");
}

/** One arm's objective result on a case, or a dash where it has none. */
export const objectiveLabel = (objective: EvalCaseArmView["objective"] | undefined): string => objective ?? "—";

/** One arm's judge score on a case to 2 decimals, as report.md prints it, or a dash where none scored it. */
export const judgeScoreLabel = (judge: EvalCaseArmView["judge"] | undefined): string => (judge == null ? "—" : judge.toFixed(2));

const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** The first trial's verdict for a repeated arm (#821): its outcome and where the panel ranked it, `green-pr, tied 1st of 3`. */
export function firstTrialLabel(entry: Pick<EvalRepeatView, "first">): string {
  // Absent from a snapshot pushed before #821, as `spreadLabel` reads.
  const first = (entry.first as EvalRepeatView["first"] | undefined) ?? { outcome: null, rank: null };
  const rank = first.rank;
  return `${first.outcome ?? "—"}, ${rank === null ? "not judged" : `${rank.tied ? "tied " : ""}${ordinal(rank.position)} of ${rank.of}`}`;
}

/** One arm on the quality-vs-cost plot (#826). */
export interface QualityCostPoint {
  arm: string;
  /** The panel's mean score (1–5) over every judge, axis and case; null when no judge scored the arm. */
  quality: number | null;
  /** `quality` as a 0..1 fraction of the scale: (score - 1) / 4. */
  y: number | null;
  /** The held-out pass rate, 0..1; null when the arm has none. */
  heldOut: number | null;
  /** The held-out rate on the plot's 0..1 quality axis: equal to `heldOut`, named beside `y` so the drawing reads both marks alike. */
  heldOutY: number | null;
  heldOutLabel: string | null;
  /** In the plot's unit; null is UNKNOWN, never zero. */
  cost: number | null;
  costPartial: boolean;
  costLabel: string;
}

export interface QualityCostPlot {
  unit: "usd" | "tokens";
  xMax: number;
  /** False when no arm has a cost: the axis then has no scale worth ticking. */
  anyKnownCost: boolean;
  anyUnknownCost: boolean;
  points: QualityCostPoint[];
}

/** `"3/4"` → 0.75; null when absent, unparsable or out of nothing. */
function heldOutRate(heldOut: string | null): number | null {
  const match = heldOut === null ? null : /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(heldOut);
  if (match === null) return null;
  const pass = Number(match[1]);
  const total = Number(match[2]);
  return total === 0 || pass > total ? null : pass / total;
}

/**
 * Each arm of a finished run with quality against cost (#826). It reads only `run.totals` and
 * the per-case panel scores, so the plot shows the same numbers the tables do; an arm whose cost
 * is unknown keeps a null cost, because placing it at zero would draw it as the cheapest arm.
 */
export function qualityCostPlot(run: EvalRunView): QualityCostPlot | null {
  if (run.running || run.totals.length < 2) return null;
  const withCost = run.totals.filter((total) => total.costUsd !== null || total.tokens !== null);
  // Dollars only when every arm with a figure has dollars: mixing units on one axis would misplace arms.
  const unit = withCost.length > 0 && withCost.every((total) => total.costUsd !== null) ? "usd" : "tokens";
  const points = run.totals.map((total): QualityCostPoint => {
    const scores: number[] = [];
    for (const entry of run.cases) {
      for (const arm of entry.arms) {
        if (arm.arm !== total.arm) continue;
        for (const judge of arm.axes) {
          for (const score of Object.values(judge.scores)) if (score !== null) scores.push(score);
        }
      }
    }
    const quality = scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length;
    const heldOut = heldOutRate(total.heldOut);
    const cost = unit === "usd" ? total.costUsd : total.tokens;
    const costPartial = unit === "usd" && cost !== null && total.costPartial;
    return {
      arm: total.arm,
      quality,
      y: quality === null ? null : (quality - 1) / 4,
      heldOut,
      heldOutY: heldOut,
      heldOutLabel: total.heldOut,
      cost,
      costPartial,
      costLabel: cost === null ? "unknown" : unit === "usd" ? costLabel(cost, costPartial) : tokensLabel(cost),
    };
  });
  // A run nobody scored has nothing to plot on the quality axis: an empty frame says less than the tables.
  if (points.every((point) => point.y === null && point.heldOutY === null)) return null;
  const known = points.flatMap((point) => (point.cost === null ? [] : [point.cost]));
  const max = known.length === 0 ? 0 : Math.max(...known);
  return { unit, xMax: max > 0 ? max : 1, anyKnownCost: known.length > 0, anyUnknownCost: known.length < points.length, points };
}

/** One line of the numbered list under the plot: its number, and `proposal, 4.3 of 5, held-out 83%, $35.89`. */
export function plotLine(point: QualityCostPoint, index: number, unit: QualityCostPlot["unit"]): { number: string; text: string } {
  const parts = [point.arm];
  if (point.quality !== null) parts.push(`${point.quality.toFixed(1)} of 5`);
  else parts.push(point.heldOut === null ? "not scored" : "no panel score");
  if (point.heldOut !== null) parts.push(`held-out ${percent(point.heldOut)}`);
  parts.push(point.cost === null ? "cost unknown" : unit === "usd" ? point.costLabel : `${point.costLabel} tokens`);
  return { number: String(index + 1), text: parts.join(", ") };
}

/**
 * Whether a trial's Patch link opens: a patch is the project's code, so the
 * local page always opens it and the remote page only when the project set
 * `relayEvalPatches` and the bridge relays the patches to the hosted store.
 */
export const patchOpens = (remote: boolean, relayPatches: boolean): boolean => !remote || relayPatches;

// The Test set screen (#856).

/** `a, b ,, a` → ["a", "b"]: the tags a comma-separated field names, once each. */
export function parseTags(text: string): string[] {
  return [...new Set(text.split(",").map((tag) => tag.trim()).filter(Boolean))];
}

export interface CaseAddForm { repo: string; prs: string; reason: string; tags: string; notes: string }

/** The repo a new case opens on: the first one the set already holds, so a one-repo project types none. */
export const defaultCaseRepo = (view: Pick<EvalSetView, "cases"> | null): string => view?.cases[0]?.repo ?? "";

const REPO_SHAPE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * The add command's body, or the first thing wrong with the form. Whether the
 * PRs are merged and make a new case is `evals-set.ts add`'s answer, shown as
 * its refusal.
 */
export function buildCaseAdd(form: CaseAddForm): { ok: true; body: { repo: string; prs: number[]; reason: string; tags?: string[]; notes?: string } } | { ok: false; why: string } {
  const repo = form.repo.trim();
  if (!REPO_SHAPE.test(repo)) return { ok: false, why: "The repository is owner/name." };
  const prs = parsePrs(form.prs);
  if (prs === null) return { ok: false, why: "Name the merged PR numbers, e.g. 2731 or 2731, 2740." };
  const reason = form.reason.trim();
  if (reason === "") return { ok: false, why: "Say why this case belongs in the set." };
  const tags = parseTags(form.tags);
  const notes = form.notes.trim();
  return { ok: true, body: { repo, prs, reason, ...(tags.length === 0 ? {} : { tags }), ...(notes === "" ? {} : { notes }) } };
}

export interface CaseEditForm { tags: string; notes: string }

/** The edit form as it opens on a case: its tags as comma text and its notes, blank when unknown. */
export const caseEditForm = (current: { tags: string[]; notes?: string }): CaseEditForm => ({ tags: current.tags.join(", "), notes: current.notes ?? "" });

/**
 * The edit command's body: only the fields that changed. When the page does
 * not know the notes (a remote summary-only project), a blank notes field
 * means "leave them", so it is sent only when the operator typed something.
 */
export function buildCaseEdit(
  current: { id: string; tags: string[]; notes?: string },
  form: CaseEditForm,
  notesKnown: boolean,
): { ok: true; body: { case: string; tags?: string[]; notes?: string } } | { ok: false; why: "nothing changed" } {
  const tags = parseTags(form.tags);
  const tagsChanged = tags.join("\n") !== current.tags.join("\n");
  const notes = form.notes.trim();
  const notesChanged = notesKnown ? notes !== (current.notes ?? "").trim() : notes !== "";
  if (!tagsChanged && !notesChanged) return { ok: false, why: "nothing changed" };
  return { ok: true, body: { case: current.id, ...(tagsChanged ? { tags } : {}), ...(notesChanged ? { notes } : {}) } };
}

/** The attach-check form: a test file in the case's repo, or a shell command. */
export interface CaseCheckForm { kind: "test" | "command"; value: string }

/**
 * The attach-check command's body. It mirrors the server's rules (a relative
 * test path with no `..` segment, nothing starting with `--`) so the button
 * explains a refusal before a round trip that runs nothing.
 */
export function buildCaseCheck(
  id: string,
  form: CaseCheckForm,
): { ok: true; body: { case: string; test: string } | { case: string; command: string } } | { ok: false; why: string } {
  const value = form.value.trim();
  if (value === "") return { ok: false, why: form.kind === "test" ? "Name a test file." : "Name a command." };
  if (value.startsWith("--")) return { ok: false, why: form.kind === "test" ? "The test path may not start with --." : "The command may not start with --." };
  if (form.kind === "command") return { ok: true, body: { case: id, command: value } };
  if (value.startsWith("/")) return { ok: false, why: "The test path must be relative to the case's repository, not absolute." };
  if (value.split(/[\\/]/).includes("..")) return { ok: false, why: "The test path may not leave the case's repository with a .. segment." };
  return { ok: true, body: { case: id, test: value } };
}

/** `acme/app#12, #13`: the case's repository and PRs. */
export const caseLabel = (row: Pick<EvalSetRowView, "repo" | "prs">): string => `${row.repo}${row.prs.map((pr) => `#${pr}`).join(", ")}`;

/** The run that last sampled the case, and its day in the page's zone (`day` is `tf.date`); "never" before any. */
export const lastRunLabel = (row: Pick<EvalSetRowView, "lastRun">, day: (iso: string) => string): string =>
  row.lastRun === null ? "never" : `${row.lastRun.run} · ${day(row.lastRun.startedAt)}`;

/**
 * Why a case is suggested for retirement (#860): every arm passed it in its
 * last `window` set runs, so it no longer tells arms apart. Null when it is
 * not saturated, or already retired (nothing left to suggest).
 */
export function saturationNote(row: Pick<EvalSetRowView, "status"> & { saturation?: EvalSetRowView["saturation"] }): string | null {
  // A remote snapshot pushed by a dashboard older than #860 has no field at all: no flag, never a throw.
  if (row.status === "retired" || !row.saturation?.saturated) return null;
  const { window } = row.saturation;
  const runs = `${window} set run${window === 1 ? "" : "s"}`;
  return `Saturated: every arm passed it in its last ${runs}, so it no longer tells arms apart. Retire it, or keep it to clear this until ${window} more run${window === 1 ? "" : "s"}.`;
}

/** A test-set case's standing in one word, for a phone's row; null for an active case, which needs no mark. */
export function caseMark(row: Parameters<typeof saturationNote>[0]): ProposalMark | null {
  if (row.status === "retired") return { label: "Retired", tone: "quiet" };
  return row.status === "saturated" || saturationNote(row) !== null ? { label: "Saturated", tone: "warn" } : null;
}

/** What a test-set case says under its title on a phone: its PRs, its tags when it has any, and the day it last ran (`day` is `tf.date`). */
export function setCaseFacts(row: Pick<EvalSetRowView, "prs" | "tags" | "lastRun">, day: (iso: string) => string): string[] {
  return [
    row.prs.map((pr) => `#${pr}`).join(", "),
    ...(row.tags.length > 0 ? [row.tags.join(", ")] : []),
    row.lastRun === null ? "never run" : `run ${day(row.lastRun.startedAt)}`,
  ];
}

/** The header's set version: the commit's short sha, or that nothing is committed yet. */
export const setVersionLabel = (view: Pick<EvalSetView, "version">): string =>
  view.version === null ? "No case committed yet" : `Set version ${view.version.slice(0, 7)}`;

// The Suggestions screen (#858).

/** The longest reason the add form drafts: enough for every reason a ranker gives, short enough to edit. */
export const SUGGESTION_REASON_MAX = 280;

/**
 * The add form a suggestion opens: its repository and PR, and a reason drafted
 * from why it ranks, which the operator edits before committing it.
 */
export function suggestionAddForm(suggestion: Pick<EvalSuggestionView, "repo" | "pr" | "reasons">): Partial<CaseAddForm> {
  const drafted = suggestion.reasons.map((reason) => reason.text.trim()).filter(Boolean).join("; ");
  const reason = drafted.length <= SUGGESTION_REASON_MAX ? drafted : `${drafted.slice(0, SUGGESTION_REASON_MAX - 1).trimEnd()}…`;
  return { repo: suggestion.repo, prs: String(suggestion.pr), reason };
}

/** Which signals were not read and why, so a thin ranking says why it is thin; null when every source was read. */
export function missingLine(missing: EvalSuggestionsView["missing"]): string | null {
  if (missing.length === 0) return null;
  return `Not read: ${missing.map((entry) => `${entry.source} — ${entry.why}`).join("; ")}`;
}

/** `acme/app#2731`: the suggestion's PR. */
export const suggestionLabel = (suggestion: Pick<EvalSuggestionView, "repo" | "pr">): string => `${suggestion.repo}#${suggestion.pr}`;

const SIGNAL_WORDS: Record<string, string> = {
  blocked: "blocked",
  parked: "parked",
  reverted: "reverted",
  reviewRounds: "many review rounds",
  doctor: "needed a doctor",
  slow: "slow",
  finishedByPerson: "finished by a person",
};

/** A ranker's signal in plain words. One this page does not know yet keeps its own name rather than vanishing. */
export const signalWord = (signal: string): string => (Object.hasOwn(SIGNAL_WORDS, signal) ? SIGNAL_WORDS[signal] ?? signal : signal);

/** How many signals a phone's suggestion row names before it only counts them. */
const SIGNALS_NAMED = 2;

/** Why a suggestion ranks, for a phone's row: `reverted, many review rounds +5`; null when it gives no reason. */
export function signalsLine(reasons: EvalSuggestionView["reasons"]): string | null {
  if (reasons.length === 0) return null;
  const named = reasons.slice(0, SIGNALS_NAMED).map((reason) => signalWord(reason.signal)).join(", ");
  return reasons.length > SIGNALS_NAMED ? `${named} +${reasons.length - SIGNALS_NAMED}` : named;
}

/** The bounds of a noise-floor run's identical arms: a spread needs two, and a run holds at most `MAX_ARMS`. */
export const MIN_NOISE_FLOOR_ARMS = 2;

/**
 * No floor, as a page with no read shows it. 0.2 restates eval-noise-floor.ts's
 * DEFAULT_STALE_SHARE: the dashboard cannot import harness code.
 */
export const NO_NOISE_FLOOR: EvalNoiseStatusView = { state: "missing", floor: null, drift: null, staleShare: 0.2 };

/** The arm count the Measure noise floor card opens with: the project's `noiseFloorArms`, else 3 before the view is in. */
export const defaultNoiseFloorArms = (view: Pick<EvalsView, "defaults"> | null): number => view?.defaults?.noiseFloorArms ?? 3;

/**
 * The form a noise-floor run is: every active case of the set, `n`
 * identical arms on the live lineup with no overlay, and no repeats, since
 * the identical arms disagreeing is the measurement. Its panel and cap are
 * the view's defaults, so `estimate` counts it as the Run card would.
 */
export function noiseFloorForm(view: EvalsView | null, n: number): RunForm {
  const count = Number.isInteger(n) && n > 0 ? n : 0;
  return {
    ...defaultForm(view),
    source: "set",
    arms: Array.from({ length: count }, (_, i) => ({ name: `live-${i + 1}`, lineup: "live", overlay: "" })),
    repeats: 0,
    setMode: "all",
    setTags: [],
    setCases: [],
  };
}

/**
 * The plan Measure noise floor sends, or why not: the whole-set plan
 * `buildPlan` makes of `noiseFloorForm`, stamped with when the floor is
 * measured (passed in so it is testable). An `n` outside 2..MAX_ARMS is
 * refused here, as the harness would refuse it.
 */
export function noiseFloorPlan(view: EvalsView | null, set: EvalSetView | null, n: number, measuredAt: string): { ok: true; plan: Record<string, unknown> } | { ok: false; why: string } {
  if (!Number.isInteger(n) || n < MIN_NOISE_FLOOR_ARMS || n > MAX_ARMS) return { ok: false, why: `A noise floor runs ${MIN_NOISE_FLOOR_ARMS} to ${MAX_ARMS} identical arms.` };
  const built = buildPlan(noiseFloorForm(view, n), [], set);
  if (!built.ok) return built;
  return { ok: true, plan: { ...built.plan, noiseFloor: { measuredAt } } };
}

/** A spread as ±x, two decimals; "—" when there was nothing to compare. */
const plusMinus = (value: number | null): string => (value === null ? "—" : `±${value.toFixed(2)}`);

/** A floor's spread on both axes, objective and judge apart. */
export const noiseSpreadLabel = (spread: EvalNoiseSpreadView): string => `objective ${plusMinus(spread.objective)}, judge ${plusMinus(spread.judge)}`;

const percent = (share: number): string => `${Math.round(share * 100)}%`;

/**
 * Whether the set's latest noise floor still describes it, in a sentence (the
 * Test set card and a run's noise line); `day` (the page's `tf.date`) writes
 * the measured day in the global zone.
 */
export function noiseStatusLabel(status: EvalNoiseStatusView | undefined, forRun: boolean, day: (iso: string) => string): string {
  // Undefined is a snapshot from a host that predates #859, read as no floor.
  if (status == null || status.state === "missing" || status.floor === null) return "Not measured yet: gaps between arms are not judged";
  if (status.state === "stale") {
    const drift = status.drift ?? { added: 0, retired: 0, share: 0 };
    // A run's drift is counted against the cases it ran, so a slice of the set reads stale too.
    if (forRun) return `Stale for this run: it ran ${drift.added} case(s) the floor never measured and left out ${drift.retired} it did (${percent(drift.share)} of its cases, over ${percent(status.staleShare)})`;
    return `Stale: ${drift.added} added, ${drift.retired} retired since it was measured (${percent(drift.share)} of its cases, over ${percent(status.staleShare)})`;
  }
  return `Measured ${day(status.floor.measuredAt)} on ${setShortVersion(status.floor.version)}: ${noiseSpreadLabel(status.floor.spread)}`;
}

/**
 * One axis of an arm's gap against the floor: the signed gap and its
 * verdict. A stale or missing floor never says "beyond"; no gap is "—".
 */
export function gapLabel(axis: EvalAxisGapView): string {
  if (axis.gap === null) return "—";
  const gap = `${axis.gap > 0 ? "+" : ""}${axis.gap.toFixed(2)}`;
  if (axis.verdict === "beyond" || axis.verdict === "within") return `${gap} ${axis.verdict}`;
  if (axis.verdict === "stale") return `${gap} (floor stale)`;
  if (axis.verdict === "no-floor") return `${gap} (no floor)`;
  return gap;
}

/** One arm's gap line: `<arm> vs <vs>: objective … · judge …`. */
export const armGapLabel = (gap: EvalArmGapView): string => `${gap.arm} vs ${gap.vs}: objective ${gapLabel(gap.objective)} · judge ${gapLabel(gap.judge)}`;

/** A goal's guardrail headline (#871): whether the proposal earns a PR for it. */
export const goalVerdictLabel = (goal: EvalGoalVerdictView): string =>
  `${goal.goal === "quality" ? "Quality" : "Cost"} goal: ${goal.pass ? "pass" : "fail"}`;

/** A goal's conditions with the failed ones first, each group in the verdict's order. */
export const guardrailConditions = (goal: EvalGoalVerdictView): EvalGuardrailConditionView[] =>
  [...goal.conditions.filter((condition) => !condition.pass), ...goal.conditions.filter((condition) => condition.pass)];

/** One condition of a goal, with the reason the verdict gives, so a fail names what lost it. */
export const guardrailConditionLabel = (condition: EvalGuardrailConditionView): string =>
  `${condition.pass ? "pass" : "fail"} · ${condition.id}: ${condition.reason}`;

/**
 * A judge-accuracy tally (#877): with no verdicts counted it says so, never
 * "0%" or "100%", which would read as a measured panel.
 */
export function accuracyLabel(tally: EvalAccuracyTallyView): string {
  if (tally.total === 0) return "no calibration yet";
  const share = tally.accuracy ?? tally.agree / tally.total;
  return `${Math.round(share * 100)}% (${tally.agree} of ${tally.total} ${tally.total === 1 ? "verdict" : "verdicts"})`;
}

/** The overall line: with every verdict on a contested axis the panel is calibrated but unscored, never "no calibration yet". */
export const judgeAccuracyHeadline = (accuracy: EvalJudgeAccuracyView): string =>
  accuracy.overall.total === 0 && accuracy.contested > 0 ? "no verdict counted" : accuracyLabel(accuracy.overall);

/** One line per axis the calibration verdicts reached, `<axis>: <label>`; an axis with none is left out. */
export const accuracyAxisLines = (accuracy: EvalJudgeAccuracyView): string[] =>
  EVAL_AXES.filter((axis) => accuracy.axes[axis].total > 0).map((axis) => `${axis}: ${accuracyLabel(accuracy.axes[axis])}`);

/** The verdicts left out because their axis was contested, or null when none were. */
export const contestedExcludedLabel = (contested: number): string | null =>
  contested > 0 ? `${contested} ${contested === 1 ? "verdict" : "verdicts"} on contested axes excluded` : null;

/** What a noise-floor run's card says of its floor: the spread it stored, still running, or stopped short. */
export function floorRunLabel(floor: NonNullable<EvalRunView["noiseFloor"]>, running: boolean): string {
  if (floor.stored && floor.spread !== null) return noiseSpreadLabel(floor.spread);
  if (running) return "running";
  return "no floor stored: the run stopped before the end or was not scored (a rescore of a finished run stores it)";
}

/**
 * The test-set case a Results case's calibration verdict lands on (#876). A
 * set run's case key is the set's id; any other run's case is the set row of
 * the same repo (GitHub names are case-insensitive) and the same PRs in any
 * order. Null when the set holds no such case: the verdict has nowhere to go.
 */
export function calibrationCaseId(
  run: Pick<EvalRunView, "source">,
  entry: Pick<EvalCaseView, "key" | "repo" | "prs">,
  rows: readonly Pick<EvalSetRowView, "id" | "repo" | "prs">[],
): string | null {
  if (run.source.kind === "set") return entry.key;
  const repo = entry.repo.toLowerCase();
  const prs = [...entry.prs].sort((x, y) => x - y).join(",");
  const match = rows.find((row) => row.repo.toLowerCase() === repo && [...row.prs].sort((x, y) => x - y).join(",") === prs);
  return match?.id ?? null;
}

/** The "I disagree" form (#876): which two arms, on which axis, which was better and why. */
export interface CalibrationForm { axis: EvalAxis; armA: string; armB: string; preferred: string; reason: string }

/**
 * The form a case opens on: its first contested axis and pair, where the
 * panel disagreed and a verdict matters most; else the first axis and the
 * first two arms. The preferred arm starts on the first of the pair.
 */
export function calibrationDefaults(entry: Pick<EvalCaseView, "arms" | "contested">): CalibrationForm {
  const arms = entry.arms.map((arm) => arm.arm);
  const contested = entry.contested.find((item) => item.arms.length >= 1);
  // Under the spread rule a contested entry names one arm: pair it with the
  // first other arm the case ran, so the form still opens on the contested axis.
  const named = contested === undefined ? [] : [...new Set(contested.arms)];
  const pair = [...named, ...arms.filter((arm) => !named.includes(arm))].slice(0, 2);
  const first = pair[0] ?? "";
  return { axis: contested?.axis ?? EVAL_AXES[0], armA: first, armB: pair[1] ?? "", preferred: first, reason: "" };
}

/** The calibrate command's body, or why the form is not ready to send. */
export function calibrationBody(caseId: string, form: CalibrationForm):
  { ok: true; body: { case: string; arms: [string, string]; axis: EvalAxis; preferred: string; reason: string } } | { ok: false; why: string } {
  if (form.armA === "" || form.armB === "") return { ok: false, why: "Pick the two arms you compared." };
  if (form.armA === form.armB) return { ok: false, why: "Compare two different arms." };
  if (form.preferred !== form.armA && form.preferred !== form.armB) return { ok: false, why: "Pick which of the two arms was better." };
  const reason = form.reason.trim();
  if (reason === "") return { ok: false, why: "Say why that arm was better." };
  return { ok: true, body: { case: caseId, arms: [form.armA, form.armB], axis: form.axis, preferred: form.preferred, reason } };
}

/** A row's verdict count, "2 verdicts"; null at none, so nothing is drawn. */
export const calibrationCountLabel = (count: number): string | null =>
  count <= 0 ? null : `${count} verdict${count === 1 ? "" : "s"}`;

/** One verdict in words: the preferred arm over the other. */
export const calibrationVerdictLabel = (verdict: Pick<EvalCalibrationVerdictView, "arms" | "preferred">): string => {
  const other = verdict.arms[0] === verdict.preferred ? verdict.arms[1] : verdict.arms[0];
  return `${verdict.preferred} over ${other}`;
};

/** The axes the panel contested on a case and between which arms: `Fit (a vs b); Review (a vs c)`. */
export const calibrationAxes = (suggestion: Pick<EvalCalibrationSuggestionView, "contested">): string =>
  suggestion.contested.map((item) => `${EVAL_AXIS_LABELS[item.axis]} (${item.arms.join(" vs ")})`).join("; ");

/** How a proposal's status badge reads: an outcome colours it, a step on the way stays neutral. */
export type ProposalTone = "good" | "bad" | "neutral";

const PROPOSAL_STATUS: Record<EvalProposalStatus, { label: string; tone: ProposalTone }> = {
  // A fresh proposal has only its recommended subset run, which waits in the Inbox for a Start click.
  proposed: { label: "Subset run waiting in the Inbox", tone: "neutral" },
  "subset-run": { label: "Subset run", tone: "neutral" },
  "full-run": { label: "Full-set run", tone: "neutral" },
  passed: { label: "Passed", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  // A test-set proposal (#878) waits on an operator's Confirm on the Test set screen; nothing writes it to the set before.
  suggested: { label: "Suggested — confirm on Test set", tone: "neutral" },
  confirmed: { label: "Confirmed in the set", tone: "good" },
};

/** The kinds the improver proposes for the test set itself (#878): confirmed by an operator, never by a PR. */
export const TEST_SET_PROPOSAL_KINDS: readonly EvalProposalKind[] = ["case", "check", "retire-suggestion"];
export const isTestSetProposal = (kind: EvalProposalKind): boolean => TEST_SET_PROPOSAL_KINDS.includes(kind);
const isPromptProposal = (kind: EvalProposalKind): boolean => kind === "judge-prompt" || kind === "analyst-prompt";

/**
 * A proposal's status badge (#874): its short label and whether it is an
 * outcome. A fresh judge or analyst prompt has no subset run: its re-judge on
 * the calibrated cases settles it (#878), so its label says that instead.
 */
export const proposalStatus = (status: EvalProposalStatus, kind?: EvalProposalKind): { label: string; tone: ProposalTone } =>
  status === "proposed" && kind !== undefined && isPromptProposal(kind)
    ? { label: "Awaiting its re-judge", tone: "neutral" }
    : PROPOSAL_STATUS[status];

/**
 * Whether a proposal's row offers Open PR (#875): only a passed verdict earns
 * a PR, so a failed or unsettled one has no action. A test-set proposal never
 * does (#878): an operator confirms it on the Test set screen instead.
 */
export const proposalOpensPr = (row: Pick<EvalProposalRowView, "status" | "kind">): boolean =>
  row.status === "passed" && !isTestSetProposal(row.kind);

/** What of a proposal says where it stands. */
type ProposalStanding = Pick<EvalProposalRowView, "status" | "kind" | "reason" | "runs">;

/**
 * Whether the operator dismissed the proposal's run from the Inbox. Its status
 * stays `proposed` or `full-run`, and only the reason `evals/eval-proposals.ts`
 * words says it; reworded there, the proposal would read as waiting again.
 */
const wasDismissed = (row: ProposalStanding): boolean =>
  (row.status === "proposed" || row.status === "full-run") && (row.reason ?? "").endsWith("was dismissed from the inbox");

/** A run in the Inbox that nobody started: the subset run of a proposed one, or the full-set run a promising subset earned. */
const waitsInInbox = (row: ProposalStanding): boolean =>
  !wasDismissed(row) && ((row.status === "proposed" && !isPromptProposal(row.kind)) || (row.status === "full-run" && row.runs.full === null));

/**
 * The screen where a proposal's next step waits on the operator, if one does: a
 * run in the Inbox, a suggested set change on the Test set. A fresh prompt has
 * none: its re-judge is a command on the machine.
 */
export function proposalNextTab(row: ProposalStanding): EvalsTab | null {
  if (waitsInInbox(row)) return "inbox";
  return row.status === "suggested" && isTestSetProposal(row.kind) ? "set" : null;
}

export interface ProposalGroups<Row> { ready: Row[]; waiting: Row[]; testing: Row[]; settled: Row[] }

const isSettled = (row: ProposalStanding): boolean => row.status === "passed" || row.status === "failed" || row.status === "confirmed" || wasDismissed(row);

/** The proposals by what they ask of the operator: open a PR, act on another screen, or nothing. Each row is in one group, in the read's order. */
export function proposalGroups<Row extends ProposalStanding>(rows: readonly Row[]): ProposalGroups<Row> {
  const groups: ProposalGroups<Row> = { ready: [], waiting: [], testing: [], settled: [] };
  for (const row of rows) {
    // Ready is asked before settled: a passed proposal still owed its PR is not done.
    const group = proposalOpensPr(row) ? "ready" : proposalNextTab(row) !== null ? "waiting" : isSettled(row) ? "settled" : "testing";
    groups[group].push(row);
  }
  return groups;
}

/** The settled group's count by outcome: `2 passed, 3 failed, 1 confirmed, 1 dismissed`, zeros left out. */
export const settledSummary = (rows: readonly ProposalStanding[]): string =>
  (["passed", "failed", "confirmed", "dismissed"] as const)
    .map((status) => ({ status, count: rows.filter((row) => (status === "dismissed" ? wasDismissed(row) : row.status === status)).length }))
    .filter(({ count }) => count > 0)
    .map(({ status, count }) => `${count} ${status}`)
    .join(", ");

export type ProposalMark = { label: string; tone: "info" | "good" | "bad" | "warn" | "done" | "quiet" };

const PROPOSAL_MARK: Record<EvalProposalStatus, ProposalMark> = {
  proposed: { label: "In Inbox", tone: "info" },
  "subset-run": { label: "Subset run", tone: "info" },
  "full-run": { label: "Full run", tone: "info" },
  passed: { label: "Passed", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  suggested: { label: "To confirm", tone: "warn" },
  confirmed: { label: "Confirmed", tone: "done" },
};

/** `proposalStatus` in one or two words, for a phone's row. */
export function proposalMark(row: ProposalStanding): ProposalMark {
  if (wasDismissed(row)) return { label: "Dismissed", tone: "quiet" };
  if (waitsInInbox(row)) return PROPOSAL_MARK.proposed;
  return row.status === "proposed" ? { label: "Re-judge", tone: "info" } : PROPOSAL_MARK[row.status];
}

/** The mark in full, for a phone's sheet: `proposalStatus`, told apart where one status covers a run that waits, one that goes and one that was dismissed. */
export function proposalStanding(row: ProposalStanding): string {
  if (wasDismissed(row)) return "Dismissed from the Inbox";
  if (row.status === "full-run" && waitsInInbox(row)) return "Full-set run waiting in the Inbox";
  return proposalStatus(row.status, row.kind).label;
}

const PROPOSAL_KIND_LABEL: Record<EvalProposalKind, string> = {
  "prompt-overlay": "Prompt overlay",
  lineup: "Lineup",
  "judge-prompt": "Judge prompt",
  "analyst-prompt": "Analyst prompt",
  case: "New case",
  check: "New check",
  "retire-suggestion": "Retire suggestion",
};

/** What the proposal aims at and what it changes, as the row's headline. */
export const proposalLabel = (row: Pick<EvalProposalRowView, "goal" | "kind">): string =>
  `${row.goal === "quality" ? "Quality" : "Cost"} · ${PROPOSAL_KIND_LABEL[row.kind]}`;

/** The label with its target when the project sends one: `Quality · New case: add acme/app#820`. */
export const proposalTitle = (row: Pick<EvalProposalRowView, "goal" | "kind" | "target">): string =>
  row.target ? `${proposalLabel(row)}: ${row.target}` : proposalLabel(row);

/**
 * What a test-set suggestion asks of the operator, in one line (#878): the
 * row's target with its reason, or its check; the CLI's target alone when it
 * sent no suggestion, and a plain "no details" on a summary-only project.
 */
export function suggestionLine(row: Pick<EvalProposalRowView, "kind" | "target" | "suggestion">): string {
  const suggestion = row.suggestion;
  if (suggestion === undefined) return row.target ?? `${PROPOSAL_KIND_LABEL[row.kind].toLowerCase()} (no details on this project)`;
  if (suggestion.kind === "case") {
    const tags = suggestion.tags.length > 0 ? ` [${suggestion.tags.join(", ")}]` : "";
    return `add case ${suggestion.repo}#${suggestion.prs.join(", #")}${tags} — ${suggestion.reason}`;
  }
  if (suggestion.kind === "check") {
    return `add check to ${suggestion.case}: test ${suggestion.test}`;
  }
  return `retire ${suggestion.case} — ${suggestion.reason}`;
}

/** Why the improver suggests it, without the target a phone's row already shows; a check's reason is the test it adds. */
export function suggestionWhy(row: Pick<EvalProposalRowView, "suggestion">): string | null {
  const suggestion = row.suggestion;
  if (suggestion === undefined) return null;
  return suggestion.kind === "check" ? `test ${suggestion.test}` : suggestion.reason;
}

/**
 * What Confirm on a test-set suggestion sends (#878): the same command and
 * body the Test set screen's own add, check or retire would, so the set's
 * guards (the check's fail-on-base, pass-on-reference acceptance among them)
 * hold. Null when the row carries no suggestion: nothing to confirm with.
 */
export function suggestionConfirm(suggestion: EvalProposalSuggestionView | undefined):
  | { path: "/api/evals/set/add"; body: { repo: string; prs: number[]; reason: string; tags?: string[] }; refused: string; done: string }
  | { path: "/api/evals/set/check"; body: { case: string; test: string }; refused: string; done: string }
  | { path: "/api/evals/set/retire"; body: { case: string }; refused: string; done: string }
  | null {
  if (suggestion === undefined) return null;
  if (suggestion.kind === "case") {
    const { repo, prs, reason, tags } = suggestion;
    return { path: "/api/evals/set/add", body: { repo, prs, reason, ...(tags.length === 0 ? {} : { tags }) }, refused: "Not added", done: "Added. It shows in the set below." };
  }
  if (suggestion.kind === "check") {
    // A test file only, never a command: see EvalProposalSuggestionView.
    return { path: "/api/evals/set/check", body: { case: suggestion.case, test: suggestion.test }, refused: "Not attached", done: "Attached. Set runs grade this case on its check." };
  }
  return { path: "/api/evals/set/retire", body: { case: suggestion.case }, refused: "Not retired", done: "Retired. No run samples it from now on." };
}

/**
 * The verdict that settled a proposal, compactly: a headline plus one line per
 * condition with its reason, so a fail names what lost it. Null until a run settled it.
 */
export function proposalVerdictSummary(verdict: EvalProposalRowView["verdict"]): { headline: string; conditions: { pass: boolean; label: string }[] } | null {
  if (verdict === null) return null;
  const failed = verdict.conditions.filter((condition) => !condition.pass).length;
  const headline = verdict.pass
    ? `pass · ${verdict.conditions.length} condition${verdict.conditions.length === 1 ? "" : "s"}`
    : `fail · ${failed} of ${verdict.conditions.length} condition${verdict.conditions.length === 1 ? "" : "s"} failed`;
  return { headline, conditions: verdict.conditions.map((condition) => ({ pass: condition.pass, label: guardrailConditionLabel(condition) })) };
}

/** How much of its verdict a proposal met: `5 of 5 conditions`; null when there is nothing to count. */
export function conditionsMet(verdict: EvalProposalRowView["verdict"]): string | null {
  if (verdict === null || verdict.conditions.length === 0) return null;
  const total = verdict.conditions.length;
  return `${verdict.conditions.filter((condition) => condition.pass).length} of ${total} condition${total === 1 ? "" : "s"}`;
}

/** The summary's conditions with the failed ones first: on a phone, what lost it must not be below the fold. */
export function verdictConditions(verdict: EvalProposalRowView["verdict"]): { pass: boolean; label: string }[] {
  const conditions = proposalVerdictSummary(verdict)?.conditions ?? [];
  return [...conditions.filter((condition) => !condition.pass), ...conditions.filter((condition) => condition.pass)];
}


/**
 * An arm name as the operator types it, slugged on the fly: lowercase, and a
 * run of anything else one dash. A trailing dash stays so `short-coder` can be
 * typed through `short-`; the field's own problem says when it is left there.
 */
export const slugArmName = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "");

/** One arm in a line, for a list whose fields are folded: `candidate, codex, short-coder overlay`. */
export function armLine(arm: ArmForm): string {
  const overlay = arm.overlay.trim().replace(/\/+$/, "").split("/").pop() ?? "";
  return `${arm.name.trim() || "Unnamed"}, ${arm.lineup}, ${overlay === "" ? "no overlay" : `${overlay} overlay`}`;
}

/** Each arm's own problems, by field, in form order: what `sharedPlan` refuses, said beside the field. */
export function armProblems(arms: readonly ArmForm[]): { name?: string; overlay?: string }[] {
  const seen = new Set<string>();
  return arms.map((arm) => {
    const problems: { name?: string; overlay?: string } = {};
    if (arm.name === "a") problems.name = "\"a\" is the reference's name";
    else if (!KEBAB.test(arm.name)) problems.name = arm.name.replace(/^-+|-+$/g, "") === "" ? "Name the arm" : `lowercase-kebab, e.g. ${slugArmName(arm.name).replace(/-+$/, "")}`;
    else if (seen.has(arm.name)) problems.name = `Another arm is named ${arm.name}`;
    seen.add(arm.name);
    if (arm.overlay.trim() !== "" && !arm.overlay.trim().startsWith("/")) problems.overlay = "An absolute path, e.g. /home/…/overlays/name";
    return problems;
  });
}

/**
 * Each judge's own problems: a family the harness can judge on (when its
 * `judgeRunners` are known), a model, and a name (or, unnamed, a model) no
 * earlier judge has. A judge restored from an older form may be on a runner
 * this harness does not offer: it stays in the picker, marked, until changed.
 */
export function judgeProblems(judges: readonly JudgeForm[], judgeRunners: readonly string[] | null = null): { runner?: string; model?: string; name?: string }[] {
  const seen = new Set<string>();
  return judges.map((judge) => {
    const problems: { runner?: string; model?: string; name?: string } = {};
    if (judgeRunners !== null && !judgeRunners.includes(judge.runner)) problems.runner = "This harness cannot judge on it; pick another";
    const model = judge.model.trim();
    if (model === "") problems.model = "Name a model";
    // The harness refuses it too; said here so the form does not wait for the start to find out.
    else if (judge.runner === "opencode" && !OPENCODE_MODEL.test(model)) problems.model = "OpenCode names a model provider/model";
    const name = judge.name.trim() || model;
    if (name !== "" && seen.has(name)) problems.name = `Another judge is named ${name}; name this one`;
    if (name !== "") seen.add(name);
    return problems;
  });
}

/** A prompt overlay an earlier run used: its path, its folder's name and the newest run that used it. */
export interface KnownOverlay { path: string; name: string; run: string }

/** Every overlay the project's runs used, once each, newest run first: the arm's overlay picker offers these. */
export function knownOverlays(view: Pick<EvalsView, "runs"> | null): KnownOverlay[] {
  const found = new Map<string, KnownOverlay>();
  for (const run of view?.runs ?? []) {
    for (const arm of run.arms) {
      const path = arm.overlay?.trim() ?? "";
      if (path === "" || found.has(path)) continue;
      found.set(path, { path, name: path.replace(/\/+$/, "").split("/").pop() ?? path, run: run.id });
    }
  }
  return [...found.values()];
}

/** Whether any arm or judge field carries a problem of its own: Start then points at the fields instead of repeating them. */
export const hasFieldProblems = (problems: readonly object[]): boolean => problems.some((entry) => Object.keys(entry).length > 0);

/** The judge models to suggest: the default panel's first, then any a past run's panel used. */
export function knownJudgeModels(view: Pick<EvalsView, "runs" | "defaults"> | null): string[] {
  const models = [...(view?.defaults.panel ?? []), ...(view?.runs ?? []).flatMap((run) => run.panel)].map((judge) => judge.model.trim());
  return [...new Set(models.filter((model) => model !== ""))];
}

/** The display names of the runners the page knows; any other shows as the harness names it. */
const JUDGE_FAMILY_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };

/**
 * The judge Family picker's items: the harness's `judgeRunners` in its order,
 * plus the judge's current runner when the list lacks it, so the picker is never blank.
 */
export function judgeFamilies(judgeRunners: readonly string[], current: string): { value: string; label: string }[] {
  const runners = judgeRunners.includes(current) || current === "" ? [...judgeRunners] : [...judgeRunners, current];
  return [...new Set(runners)].map((value) => ({ value, label: JUDGE_FAMILY_LABELS[value] ?? value }));
}

/** The folded Judging & limits section's one line: `opus · 2 repeats · 90-min cap`. */
export function judgingSummary(form: Pick<RunForm, "judges" | "repeats" | "trialMinutes">): string {
  const panel = form.judges.map((judge) => judge.name.trim() || judge.model.trim() || "unnamed").join(", ") || "no judge";
  const repeats = form.repeats === 0 ? "no repeats" : `${form.repeats} repeat${form.repeats === 1 ? "" : "s"}`;
  return `${panel} · ${repeats} · ${form.trialMinutes}-min cap`;
}

/** Hours to one decimal, whole hours from ten up: the estimate's own rounding. */
const hoursFigure = (seconds: number): string => (seconds / 3600).toFixed(seconds >= 36_000 ? 0 : 1);

/** A token count in the estimate's short form: `~3.1M`, `~850k`. */
const tokensFigure = (tokens: number): string =>
  tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${thousands.format(Math.round(tokens / 1000))}k`;

/**
 * The estimate as figures to scan: trials, hours, tokens and judge calls,
 * each a range from the first trial to every repeat (a repeat is judged
 * again). Same numbers as `estimate`, whose sentence stays the chips' tooltip.
 */
export function estimateChips(form: RunForm, history: EvalsView["history"] | null, setCases: readonly EvalSetRowView[] = []): string[] {
  const { trials, worst } = estimate(form, history, setCases);
  const range = (low: string, high: string) => (low === high ? low : `${low}–${high}`);
  const upTo = form.source === "clerk" ? "up to " : "";
  const chips = [`${upTo}${range(String(trials), String(worst))} trial${worst === 1 ? "" : "s"}`];
  const per = history?.trialSeconds ?? null;
  if (per === null) chips.push(`≤ ${range(hoursFigure(trials * form.trialMinutes * 60), hoursFigure(worst * form.trialMinutes * 60))} h at the cap`);
  else chips.push(`${range(hoursFigure(trials * per), hoursFigure(worst * per))} h`);
  if (history?.trialTokens != null) chips.push(`${range(tokensFigure(trials * history.trialTokens), tokensFigure(worst * history.trialTokens))} tokens`);
  const cases = form.source === "clerk" ? form.cap : form.source === "set" ? selectSetCases(setCases, form).length : 1;
  const judges = form.judges.length * cases;
  const judgesWorst = judges * (1 + form.repeats);
  chips.push(`${range(String(judges), String(judgesWorst))} judge call${judgesWorst === 1 ? "" : "s"}`);
  return chips;
}

/**
 * What a running run's card can honestly say about its progress. A run's
 * cases come from its report, which is written as the run ends, so an empty
 * list is no measure of trials done: it names the cases planned (a PR run is
 * one case; a hand-picked set run, its picks less the unrunnable) and says
 * when results appear. A report already holding cases (a resumed run) counts
 * them against the plan. Null once the run ends.
 */
export function runProgress(run: Pick<EvalRunView, "running" | "cases" | "source">): { done: number; total: number | null; label: string } | null {
  if (!run.running) return null;
  const done = run.cases.length;
  const source = run.source;
  let total: number | null = null;
  if (source.kind === "pr") total = 1;
  else if (source.kind === "set" && source.cases.length > 0) {
    const unrunnable = new Set(source.unrunnable.map((entry) => entry.id));
    total = Math.max(done, source.cases.filter((id) => !unrunnable.has(id)).length);
  }
  const cases = (n: number) => `case${n === 1 ? "" : "s"}`;
  if (done === 0) {
    const planned = total === null ? "" : `${total} ${cases(total)} planned · `;
    return { done, total, label: `${planned}results show once the run's report is written` };
  }
  return { done, total, label: total === null ? `${done} ${cases(done)} reported` : `${done} of ${total} ${cases(total)} reported` };
}

/** `runProgress` in a few words, for a row: `3 of 7 cases`, `2 cases reported`, `1 case planned`; null when it has no count. */
export function progressLabel(run: Pick<EvalRunView, "running" | "cases" | "source">): string | null {
  const progress = runProgress(run);
  if (progress === null) return null;
  const { done, total } = progress;
  const count = total ?? done;
  const cases = `case${count === 1 ? "" : "s"}`;
  if (done === 0) return total === null ? null : `${total} ${cases} planned`;
  return total === null ? `${done} ${cases} reported` : `${done} of ${total} ${cases}`;
}

/** An arm's mean panel score per axis over every case and judge; an axis nobody scored is left out. */
function axisMeans(run: Pick<EvalRunView, "cases">, arm: string): Partial<Record<EvalAxis, number>> {
  const means: Partial<Record<EvalAxis, number>> = {};
  for (const axis of EVAL_AXES) {
    const scores = run.cases.flatMap((entry) => entry.arms.filter((entry) => entry.arm === arm).flatMap((entry) => entry.axes.map((judge) => judge.scores[axis])))
      .filter((score): score is number => score !== null);
    if (scores.length > 0) means[axis] = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
  return means;
}

/** The smallest quality gap the headline calls a win: below it the arms read as tied. */
const HEADLINE_TIE = 0.05;

/** Who a finished run's panel scored higher, as data: the one decision the headline, the short answer and the mark word. */
export type RunDecision =
  /** `within`: the noise floor called the gap, else it is under `HEADLINE_TIE`. */
  | { winner: null; challenger: QualityCostPoint; base: QualityCostPoint; within: boolean }
  | {
    winner: QualityCostPoint;
    loser: QualityCostPoint;
    /** The noise floor says the gap is more than noise. */
    beyond: boolean;
    /** The axes the winner scores lower on. */
    trails: EvalAxis[];
    /** The winner's cost against the loser's, in whole percent; null when unknown. */
    cost: { unit: "usd" | "tokens"; change: number; partial: boolean } | null;
  };

/**
 * The pair is the guardrails' when present, else the first arm against the
 * best-scored other one. A gap under 0.05, or one the noise floor calls within,
 * is no winner. Null while running or when fewer than two arms carry a panel
 * score.
 */
export function runDecision(run: EvalRunView): RunDecision | null {
  const plot = qualityCostPlot(run);
  if (plot === null) return null;
  const point = (arm: string) => plot.points.find((entry) => entry.arm === arm && entry.quality !== null);
  const scored = plot.points.filter((entry) => entry.arm !== "a" && entry.quality !== null);
  // With guardrails the pair is theirs alone: another pair beside their verdict would credit it to arms they never compared.
  let base = run.guardrails == null ? undefined : point(run.guardrails.baseline);
  let challenger = run.guardrails == null ? undefined : point(run.guardrails.proposal);
  if (run.guardrails == null) {
    base = scored.find((entry) => entry.arm === run.arms[0]?.name) ?? scored[0];
    challenger = scored.filter((entry) => entry.arm !== base?.arm).sort((x, y) => (y.quality ?? 0) - (x.quality ?? 0))[0];
  }
  if (base === undefined || challenger === undefined) return null;
  const diff = (challenger.quality ?? 0) - (base.quality ?? 0);
  const gap = run.noise?.gaps.find((entry) => (entry.arm === challenger.arm && entry.vs === base.arm) || (entry.arm === base.arm && entry.vs === challenger.arm));
  const verdict = gap?.judge.verdict;
  if (Math.abs(diff) < HEADLINE_TIE) return { winner: null, challenger, base, within: false };
  if (verdict === "within") return { winner: null, challenger, base, within: true };
  const [winner, loser] = diff > 0 ? [challenger, base] : [base, challenger];
  const winnerAxes = axisMeans(run, winner.arm);
  const loserAxes = axisMeans(run, loser.arm);
  const trails = EVAL_AXES.filter((axis) => winnerAxes[axis] !== undefined && loserAxes[axis] !== undefined && loserAxes[axis]! - winnerAxes[axis]! >= HEADLINE_TIE);
  return { winner, loser, beyond: verdict === "beyond", trails, cost: pairCost(run, winner.arm, loser.arm) };
}

/**
 * The pair's own totals decide the cost, not the plot's run-wide unit: dollars
 * when both arms have them; else tokens, which across differently priced models
 * are no cost, so the wording says tokens; else unknown.
 */
function pairCost(run: EvalRunView, winner: string, loser: string): { unit: "usd" | "tokens"; change: number; partial: boolean } | null {
  const totalOf = (arm: string) => run.totals.find((entry) => entry.arm === arm);
  const mine = totalOf(winner);
  const theirs = totalOf(loser);
  const pct = (own: number, other: number) => Math.round(((own - other) / other) * 100);
  if (mine?.costUsd != null && theirs?.costUsd != null && theirs.costUsd > 0) {
    return { unit: "usd", change: pct(mine.costUsd, theirs.costUsd), partial: mine.costPartial || theirs.costPartial };
  }
  if (mine?.tokens != null && theirs?.tokens != null && theirs.tokens > 0) {
    return { unit: "tokens", change: pct(mine.tokens, theirs.tokens), partial: false };
  }
  return null;
}

/**
 * `runDecision` in one sentence: which arm the panel scored higher, by how much
 * and at what cost against the other, with the noise floor's word on the gap
 * and the guardrails' verdict when the run has them. An axis the winner trails
 * on is named, so a mixed result never reads as a clean win.
 */
export function runHeadline(run: EvalRunView): { text: string; tone: "ok" | "warn" | "muted" } | null {
  const decision = runDecision(run);
  if (decision === null) return null;
  const q = (entry: QualityCostPoint) => (entry.quality ?? 0).toFixed(1);
  const guard = run.guardrails == null || run.guardrails.goals.length === 0 ? "" : ` Guardrails: ${run.guardrails.goals.map((goal) => `${goal.goal} ${goal.pass ? "pass" : "fail"}`).join(", ")}.`;
  if (decision.winner === null) {
    const { challenger, base, within } = decision;
    const text = within
      ? `No clear winner: ${challenger.arm} ${q(challenger)} against ${base.arm} ${q(base)} is within the noise floor.${guard}`
      : `No clear winner on quality: ${challenger.arm} ${q(challenger)}, ${base.arm} ${q(base)}.${guard}`;
    return { text, tone: "muted" };
  }
  const { winner, loser, beyond, trails } = decision;
  const noise = beyond ? ", beyond the noise floor" : "";
  const mixed = trails.length === 0 ? "" : `, though it trails on ${trails.map((axis) => EVAL_AXIS_LABELS[axis]).join(", ")}`;
  let cost = " (cost unknown)";
  if (decision.cost !== null) {
    const { unit, change, partial } = decision.cost;
    if (unit === "usd") cost = `${change === 0 ? " at the same cost" : ` at ${Math.abs(change)}% ${change < 0 ? "lower" : "higher"} cost`}${partial ? " (partial)" : ""}`;
    else cost = change === 0 ? " with the same tokens (cost unknown)" : ` with ${Math.abs(change)}% ${change < 0 ? "fewer" : "more"} tokens (cost unknown)`;
  }
  return {
    text: `${winner.arm} beats ${loser.arm} on quality (${q(winner)} vs ${q(loser)}${noise})${cost}${mixed}.${guard}`,
    tone: trails.length > 0 ? "warn" : "ok",
  };
}

/** `runDecision` in a few words, for a phone's row: `proposal beats current, 27% lower cost`. */
export function runAnswer(run: EvalRunView): string | null {
  const decision = runDecision(run);
  if (decision === null) return null;
  if (decision.winner === null) return `No clear winner: ${decision.challenger.arm}, ${decision.base.arm}`;
  const beats = `${decision.winner.arm} beats ${decision.loser.arm}`;
  if (decision.cost === null) return beats;
  const { unit, change, partial } = decision.cost;
  const [less, more, noun] = unit === "usd" ? ["lower", "higher", "cost"] : ["fewer", "more", "tokens"];
  const figure = change === 0 ? `same ${noun}` : `${Math.abs(change)}% ${change < 0 ? less : more} ${noun}`;
  return `${beats}, ${figure}${partial ? " (partial)" : ""}`;
}

export type RunMark = { label: string; tone: "info" | "good" | "warn" | "quiet" };

/**
 * The one mark a run carries in a phone's list. The first that applies wins,
 * so a run that did not end, or whose guardrails failed, never reads as a win.
 */
export function runMark(run: EvalRunView): RunMark {
  const state = runState(run);
  if (state === "starting") return { label: "Starting", tone: "info" };
  if (state === "running") return { label: "Running", tone: "info" };
  if (state === "stopped") return { label: "Stopped", tone: "warn" };
  if (state === "resumable") return { label: "Resumable", tone: "warn" };
  if (guardrailFailed(run)) return { label: "Guardrails fail", tone: "warn" };
  if (state === "batch-cap") return { label: "Batch cap", tone: "warn" };
  const decision = runDecision(run);
  if (decision === null) return { label: "Finished", tone: "quiet" };
  if (decision.winner === null) return { label: "No winner", tone: "warn" };
  return decision.trails.length > 0 ? { label: "Mixed", tone: "warn" } : { label: "Win", tone: "good" };
}

/** "I disagree": the picked arm becomes the better one, compared against the other side of the pair, or the first other arm. */
export function pickBetter(form: CalibrationForm, arm: string, arms: readonly string[]): CalibrationForm {
  const others = [form.armA, form.armB, ...arms].filter((entry) => entry !== "" && entry !== arm);
  return { ...form, armA: arm, armB: others[0] ?? "", preferred: arm };
}

/** "I disagree" with 3+ arms: which arm the better one is compared against; never the better one itself. */
export const pickAgainst = (form: CalibrationForm, arm: string): CalibrationForm =>
  arm === form.preferred ? form : { ...form, armB: arm };

/** One step of the Test set's setup checklist. */
export interface SetupStep { key: "cases" | "checks" | "noise" | "run"; label: string; detail: string | null; state: "done" | "partial" | "todo" }

/** How many active cases a set wants before its numbers mean much. */
export const SETUP_MIN_CASES = 5;

/**
 * The order a new test set is made useful in: enough
 * cases, each graded objectively (held-out tests or a check, not gates
 * alone), a fresh noise floor, and a first A/B set run. Null once every step is
 * done, so an established set shows no checklist.
 */
export function setupChecklist(view: EvalSetView, runs: readonly Pick<EvalRunView, "source" | "noiseFloor">[] | null): SetupStep[] | null {
  const active = view.cases.filter((entry) => entry.status !== "retired");
  const graded = active.filter((entry) => entry.graders.some((grader) => grader === "check" || grader === "held-out tests")).length;
  const steps: SetupStep[] = [
    { key: "cases", label: `Add at least ${SETUP_MIN_CASES} cases`, detail: active.length >= SETUP_MIN_CASES ? `${active.length}` : `${active.length} so far`, state: active.length >= SETUP_MIN_CASES ? "done" : active.length > 0 ? "partial" : "todo" },
    { key: "checks", label: "Grade each case by tests or a check", detail: `${graded} of ${active.length}`, state: active.length > 0 && graded === active.length ? "done" : graded > 0 ? "partial" : "todo" },
    { key: "noise", label: "Measure the noise floor", detail: view.noiseFloor?.state === "stale" ? "stale" : null, state: view.noiseFloor?.state === "fresh" ? "done" : "todo" },
    // A noise-floor measurement is a set run too (identical arms) and sets a case's lastRun, so the
    // first A/B is read off the runs: a set run that is not a floor measurement. Unread runs: not done yet.
    { key: "run", label: "Run a first A/B over the set", detail: null, state: (runs ?? []).some((run) => run.source.kind === "set" && run.noiseFloor == null) ? "done" : "todo" },
  ];
  return steps.every((step) => step.state === "done") ? null : steps;
}

/** The checklist in a line, for a phone; `few` while the set has too few cases, since no later step means much before that. */
export const setupSummary = (steps: readonly Pick<SetupStep, "key" | "state">[]): { line: string; few: boolean } => ({
  line: `${steps.filter((step) => step.state === "done").length} of ${steps.length} done`,
  few: steps.some((step) => step.key === "cases" && step.state !== "done"),
});

/** The improver's test-set suggestions still to confirm, in the read's order. */
export const suggestedForSet = <Row extends Pick<EvalProposalRowView, "kind" | "status">>(proposals: readonly Row[]): Row[] =>
  proposals.filter((row) => isTestSetProposal(row.kind) && row.status === "suggested");

const saturatedCount = (cases: EvalSetView["cases"]): number => cases.filter((row) => saturationNote(row) !== null).length;

export interface SetNeeds {
  suggested: number;
  calibrate: number;
  saturated: number;
  noise: { value: "fresh" | "stale" | "not measured"; warn: boolean };
}

/** What the Test set asks of the operator, one figure each, for a phone's rows. */
export function setNeeds(view: Pick<EvalSetView, "cases" | "calibrationSuggestions" | "noiseFloor">, proposals: readonly Pick<EvalProposalRowView, "kind" | "status">[]): SetNeeds {
  // Undefined is a snapshot from a host that predates #859, read as no floor.
  const state = view.noiseFloor?.state ?? "missing";
  return {
    suggested: suggestedForSet(proposals).length,
    calibrate: view.calibrationSuggestions.length,
    saturated: saturatedCount(view.cases),
    noise: { value: state === "missing" ? "not measured" : state, warn: state !== "fresh" },
  };
}

/** What waits on the operator in the Test set: the improver's set suggestions, the cases to calibrate, the saturated cases. */
export const attentionCount = (view: Pick<EvalSetView, "cases" | "calibrationSuggestions"> | null, proposals: readonly Pick<EvalProposalRowView, "kind" | "status">[]): number =>
  suggestedForSet(proposals).length + (view?.calibrationSuggestions.length ?? 0) + saturatedCount(view?.cases ?? []);

/** The passed proposals still waiting on Open PR: the Proposals tab's count. */
export const openablePrCount = (proposals: readonly Pick<EvalProposalRowView, "kind" | "status">[]): number =>
  proposals.filter((row) => proposalOpensPr(row)).length;

/** The Evals tab's screens, which a run link, a fresh start or a status link switch between. */
export type EvalsTab = "runs" | "set" | "suggestions" | "inbox" | "proposals";
