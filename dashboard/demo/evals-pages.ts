/**
 * The demo's Evals tab: runs, the test set, suggestions, the inbox and the
 * improver's proposals, so every screen of the tab has something to show in
 * the browser-only demo. Fixed facts laid out beside the demo clock, never a
 * simulation: no trial runs here, and every write to `/api/evals/*` is
 * refused with `NotInDemo`.
 *
 * The showcase project draws every state the screens can: each run status,
 * source and kind, every grader, verdict, proposal kind and status, long text,
 * unknown costs, contested axes. Every other project gets one of four smaller
 * profiles picked from its id (`demoEvalsProfile`), so the rail's projects
 * differ and one of them shows the screens empty.
 *
 * One plan per project (`planOf`) feeds every builder, so a run a proposal
 * names is a run the Runs screen lists, and a patch the Patch link asks for is
 * one `/api/evals/patches` holds.
 *
 * Browser-safe: values come from `../contracts` and `./page-context` only.
 */
import { EVAL_AXES } from "../contracts";
import type {
  EvalArmConfigView, EvalArmResolutionView, EvalArmTotalView, EvalAxis, EvalCalibrationSuggestionView, EvalCalibrationVerdictView,
  EvalCaseArmView, EvalCaseView, EvalGuardrailConditionView, EvalGuardrailVerdictView, EvalInboxRowView, EvalInboxView, EvalJudgeAccuracyView,
  EvalJudgeView, EvalNoiseReportView, EvalNoiseStatusView, EvalPatchesView, EvalProposalKind, EvalProposalRowView, EvalProposalStatus,
  EvalProposalSuggestionView, EvalProposalsView, EvalRepeatView, EvalResolvedStageView, EvalRunView, EvalSetCaseDetail, EvalSetGrader,
  EvalSetRowView, EvalSetView, EvalSuggestionView, EvalSuggestionsView, EvalsView,
} from "../contracts";
import { SHOWCASE_ID, agoOf, variantOf } from "./page-context";
import type { DemoPageContext } from "./page-context";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The share of drifted cases past which a noise floor reads stale, as the harness defaults it. */
const STALE_SHARE = 0.2;

/** What a project's Evals tab looks like: the showcase, or one of the four smaller profiles. */
export type DemoEvalsProfile = "showcase" | "empty" | "starting" | "steady" | "drifting";

const PROFILES = ["empty", "starting", "steady", "drifting"] as const satisfies readonly DemoEvalsProfile[];

/**
 * Which profile a project draws. `empty` has no test set and no run yet (the
 * screens' empty states); `starting` is a set a few cases old, mid-setup;
 * `steady` is a healthy set with a fresh noise floor; `drifting` relays no
 * details, its floor is stale and its inbox cannot be read.
 */
export function demoEvalsProfile(context: DemoPageContext): DemoEvalsProfile {
  if (context.id === SHOWCASE_ID) return "showcase";
  // The salt is one that spreads the demo's projects over all four profiles and leaves the one
  // that is not set up yet without a set; a project added later draws whichever it hashes to.
  return PROFILES[drawOf(context, "evals-history-v2", PROFILES.length)]!;
}

/* ---------------------------------------------------------------- helpers */

/**
 * `variantOf` taken through a prime first. Its hash's low bits barely mix, so
 * a small power-of-two modulo alone hands several projects the same draw in
 * lockstep whatever the salt.
 */
const drawOf = (context: DemoPageContext, salt: string, modulo: number): number =>
  modulo <= 0 ? 0 : variantOf(context, salt, 1_000_003) % modulo;

const at = <T>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length]!;
const round2 = (value: number): number => Math.round(value * 100) / 100;
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const mean = (values: readonly number[]): number | null =>
  values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const isNumber = (value: number | null): value is number => value !== null;

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** A commit-like sha that never changes for one project and one salt. */
function shaOf(context: DemoPageContext, salt: string): string {
  let sha = "";
  for (let part = 0; part < 5; part++) sha += variantOf(context, `sha:${salt}:${part}`, 0x1_0000_0000).toString(16).padStart(8, "0");
  return sha;
}

const ownerOf = (context: DemoPageContext): string => context.repo.split("/")[0] ?? "example-org";
const loopsOf = (context: DemoPageContext): string[] => context.roster.map((loop) => loop.name);
const clerksOf = (context: DemoPageContext): string[] => context.roster.filter((loop) => loop.role === "clerk").map((loop) => loop.name);
const ticketOf = (context: DemoPageContext, n: number): string => `${context.tracker.prefix}${n}`;

const PEOPLE = ["demo", "sam", "kai", "noor", "lee"] as const;

/* ------------------------------------------------------------------- arms */

/** `usd` meters dollars and tokens, `tokens` only tokens (a runner with no price), `unknown` neither. */
type CostKind = "usd" | "tokens" | "unknown";

interface ArmSpec extends EvalArmConfigView {
  /** Added to every axis score, so one arm reads better than another across a run. */
  skill: number;
  cost: CostKind;
  /** Dollars per million tokens, for a `usd` arm. */
  rate: number;
  /** How many tokens a trial of this arm uses against the plain one. */
  appetite: number;
  stages: EvalResolvedStageView[];
}

const stage = (name: string, runner: string, model: string, effort: string | null): EvalResolvedStageView => ({ stage: name, runner, model, effort });

const OPUS_STAGES = [stage("orchestrator", "claude", "claude-opus-5-5", "high"), stage("executor", "claude", "claude-opus-5-5", "medium"), stage("review", "claude", "claude-opus-5-5", "medium")];

const ARMS = {
  current: { name: "current", lineup: "live", overlay: null, skill: 0, cost: "usd", rate: 6, appetite: 1, stages: OPUS_STAGES },
  proposal: { name: "proposal", lineup: "live", overlay: ".ralph/evals/overlays/short-coder.md", skill: 0.35, cost: "usd", rate: 6, appetite: 0.8, stages: OPUS_STAGES },
  opus: { name: "opus-coder", lineup: "opus-coder", overlay: null, skill: 0.45, cost: "usd", rate: 9, appetite: 1.3, stages: [stage("orchestrator", "claude", "claude-opus-5-5", "xhigh"), stage("executor", "claude", "claude-opus-5-5", "high")] },
  fast: { name: "fast-coder", lineup: "fast-coder", overlay: null, skill: -0.2, cost: "usd", rate: 3, appetite: 0.7, stages: [stage("orchestrator", "claude", "claude-opus-5", "medium"), stage("executor", "claude", "claude-opus-5", null)] },
  lean: { name: "lean-tokens", lineup: "live", overlay: ".ralph/evals/overlays/lean-tokens.md", skill: -0.45, cost: "usd", rate: 6, appetite: 0.45, stages: OPUS_STAGES },
  deep: { name: "deep-review", lineup: "deep-review", overlay: ".ralph/evals/overlays/two-review-rounds.md", skill: 0.25, cost: "usd", rate: 7, appetite: 1.7, stages: [...OPUS_STAGES, stage("mapper", "claude", "claude-opus-5", "high")] },
  codex: { name: "codex-executor", lineup: "codex-executor", overlay: null, skill: 0.1, cost: "tokens", rate: 0, appetite: 1.1, stages: [stage("orchestrator", "claude", "claude-opus-5-5", "high"), stage("executor", "codex", "gpt-6-luna", "xhigh")] },
  local: { name: "open-weights", lineup: "open-weights", overlay: null, skill: -0.7, cost: "unknown", rate: 0, appetite: 1, stages: [stage("orchestrator", "opencode", "opencode-go/deepseek-v4-flash", null), stage("executor", "opencode", "opencode-go/deepseek-v4-flash", null)] },
} as const satisfies Record<string, ArmSpec>;

/** The identical arms a noise-floor run measures drift between. */
const noiseArms = (count: number): ArmSpec[] =>
  Array.from({ length: count }, (_, index) => ({ ...ARMS.current, name: `floor-${index + 1}`, overlay: null }));

const LINEUPS = ["live", "opus-coder", "fast-coder", "deep-review", "codex-executor", "open-weights"];

const JUDGE_OPUS: EvalJudgeView = { name: "opus", runner: "claude", model: "claude-opus-5-5" };
const JUDGE_CODEX: EvalJudgeView = { name: "luna", runner: "codex", model: "gpt-6-luna" };
const JUDGE_OPEN: EvalJudgeView = { name: "flash", runner: "opencode", model: "opencode-go/deepseek-v4-flash" };
const PANEL = [JUDGE_OPUS, JUDGE_CODEX];

const RULE_INVERSION = "ranking inversion between judge families";
const RULE_SPREAD = "a spread of 2+ points between judge families' mean scores";

/* ------------------------------------------------------------------ cases */

/** Merged work a test set could hold: a kebab id, the PR's title, and the tags an operator would file it under. */
const CASE_POOL: readonly (readonly [id: string, title: string, tags: readonly string[]])[] = [
  ["retry-webhook-backoff", "Retry a failed webhook with backoff instead of dropping it", ["reliability", "webhooks"]],
  ["session-expiry-redirect", "Send an expired session back to the page it came from", ["auth"]],
  ["csv-export-streaming", "Stream the CSV export so a large account does not time out", ["performance", "export"]],
  ["invite-email-case", "Match an invite to its account whatever the email's case", ["auth", "bug"]],
  ["pagination-cursor", "Page the activity feed by cursor, not by offset", ["api", "performance"]],
  ["rate-limit-headers", "Answer a rate-limited request with the headers that say when to retry", ["api"]],
  ["timezone-daily-digest", "Send the daily digest at the reader's morning, not the server's", ["dates", "bug"]],
  ["upload-resume", "Resume an interrupted upload from the last confirmed part", ["uploads", "reliability"]],
  ["search-accent-folding", "Match search terms without their accents", ["search"]],
  ["avatar-cache-bust", "Show a new avatar at once instead of the cached one", ["ui", "bug"]],
  ["role-change-audit", "Record who changed a member's role, and from what", ["audit", "auth"]],
  ["idempotent-payment-intent", "Create a payment intent once however often the request is retried", ["payments", "reliability"]],
  ["empty-state-copy", "Say what to do next on every empty list", ["ui"]],
  ["flaky-clock-test", "Stop the scheduler test depending on the wall clock", ["flaky", "tests"]],
  ["migration-backfill-batches", "Backfill the new column in batches a replica can keep up with", ["migrations", "performance"]],
  ["keyboard-trap-modal", "Keep the tab key inside an open dialog", ["accessibility", "ui"]],
  ["feature-flag-default", "Read a missing feature flag as off, never as an error", ["config", "bug"]],
  ["duplicate-notification", "Send one notification when two workers see the same event", ["reliability", "flaky"]],
  ["long-name-truncation", "Truncate a long project name in the rail without hiding its tail on hover and without pushing the status badge off the row at narrow widths", ["ui"]],
  ["oauth-state-check", "Refuse an OAuth callback whose state does not match", ["auth", "security"]],
  ["bulk-archive-undo", "Let a bulk archive be undone for ten seconds", ["ui"]],
  ["slow-query-index", "Index the lookup the dashboard's slowest query runs", ["performance"]],
  ["locale-number-format", "Format totals in the reader's locale", ["dates", "ui"]],
  ["token-rotation-grace", "Accept the previous API token for an hour after rotation", ["auth", "api"]],
  ["attachment-size-error", "Say why an attachment was refused before the upload starts", ["uploads", "ui"]],
  ["webhook-signature-v2", "Verify the second version of the webhook signature", ["webhooks", "security"]],
  ["stale-cache-after-delete", "Drop a deleted record from the list cache", ["bug", "reliability"]],
  ["cli-exit-codes", "Exit non-zero when a command fails after printing its error", ["cli", "bug"]],
  ["dark-mode-contrast", "Raise the muted text's contrast in the dark theme", ["accessibility", "ui"]],
  ["queue-poison-message", "Park a message that fails five times instead of retrying it forever", ["reliability"]],
  ["export-permissions", "Export only the rows the reader may see", ["security", "export"]],
  ["form-autosave-conflict", "Tell two editors of one form about each other before either loses work", ["ui", "reliability"]],
  ["health-endpoint-depth", "Report each dependency on the health endpoint, not one overall word", ["api"]],
  ["sso-domain-claim", "Let an organisation claim its email domain for single sign-on", ["auth"]],
  ["image-resize-memory", "Resize a large image without holding all of it in memory", ["performance", "uploads"]],
  ["log-redaction", "Redact a token wherever a log line carries one", ["security"]],
  ["report-rounding", "Round a report's totals once, at the end", ["bug", "payments"]],
  ["deep-link-restore", "Open a deep link on the tab it names after sign-in", ["auth", "ui"]],
  ["config-reload-signal", "Reload the configuration on a signal without dropping requests", ["config", "reliability"]],
  ["test-db-isolation", "Give each test file its own schema so suites can run together", ["tests", "flaky"]],
];

const CASE_REASONS = [
  "The loop needed three attempts and still missed the retry cap; a clear pass or fail on the held-out test.",
  "Small and well specified: any arm that fails it has a real problem.",
  "Reverted once after merge, so the reference is the second, correct fix.",
  "Touches two packages; arms that skip the second one pass the gates and fail the held-out test.",
  "The ticket is terse on purpose: it tells apart arms that read the surrounding code from arms that guess.",
  "A person finished the loop's branch. The reference is what they changed, which is exactly the judgement call this case is here to grade: whether an arm notices that the obvious fix breaks the older clients, says so in the PR, and takes the slower path that keeps both working, rather than shipping the three-line change that every gate accepts and the next release has to undo.",
];

const CASE_NOTES = [
  "",
  "The check runs against a seeded database; give it two minutes.",
  "Flaky before the clock was injected. Keep an eye on its pass rate.",
  "",
  "Judges disagree on scope here: the reference also renames a helper, which is not in the ticket.",
  "",
];

const GRADER_SETS: readonly (readonly EvalSetGrader[])[] = [
  ["held-out tests", "gates"], ["check"], ["held-out tests"], ["check", "gates"], ["held-out tests", "check", "gates"], ["gates"],
];

/** A test-set case as it is committed: the row the view prints plus the curation only a relaying project shares. */
type SetCase = Omit<EvalSetRowView, "reason" | "notes" | "calibration" | "lastRun"> & {
  reason: string;
  notes: string;
  calibration: EvalCalibrationVerdictView[];
  /** Whether a set run has sampled the case; the newest one that could is its `lastRun`. */
  sampled: boolean;
};

const SET_SIZE: Record<DemoEvalsProfile, number> = { showcase: 38, empty: 0, starting: 3, steady: 8, drifting: 11 };

function setCasesOf(context: DemoPageContext, profile: DemoEvalsProfile): SetCase[] {
  const showcase = profile === "showcase";
  // Each project starts elsewhere in the pool, so no two sets list the same cases.
  const offset = showcase ? 0 : drawOf(context, "set-offset", CASE_POOL.length);
  const verdictArms: [string, string] = [ARMS.current.name, ARMS.proposal.name];
  return Array.from({ length: SET_SIZE[profile] }, (_, index): SetCase => {
    const [id, title, tags] = at(CASE_POOL, offset + index);
    const retired = showcase ? index % 9 === 4 : profile !== "starting" && index === 5;
    const saturated = !retired && (showcase ? index % 5 === 2 : profile !== "starting" && index === 3);
    // A steady set is past its setup, so every case has an objective grader; the others keep some on gates alone.
    const graders = profile === "steady" ? at(GRADER_SETS, index % 5) : at(GRADER_SETS, index + (showcase ? 0 : 3));
    const verdicts = retired || profile === "starting" ? 0 : showcase ? (index % 8 === 3 ? 3 : index % 4 === 1 ? 1 : 0) : index === 1 ? 1 : 0;
    const calibration = Array.from({ length: verdicts }, (_, n): EvalCalibrationVerdictView => ({
      arms: verdictArms,
      axis: at(EVAL_AXES, index + n * 2),
      preferred: at(verdictArms, index + n),
      reason: at([
        "The proposal's patch is smaller and still covers the retry path.",
        "The current arm tested the failure case; the other only the happy path.",
        "Both work, but one rewrote a helper the ticket never mentioned.",
      ], index + n),
      by: at(PEOPLE, index + n),
      at: agoOf(context, (2 + index + n * 3) * DAY + 5 * HOUR),
    }));
    return {
      id,
      // One case in seven comes from a second repo, as a set that spans an app and its shared library does.
      repo: showcase && index % 7 === 6 ? `${ownerOf(context)}/acme-shared-ui` : context.repo,
      prs: index % 6 === 4 ? [140 + index * 13, 141 + index * 13] : [140 + index * 13],
      title,
      tags: showcase && index % 10 === 9 ? [] : [...tags],
      graders: [...graders],
      status: retired ? "retired" : saturated ? "saturated" : "active",
      addedAt: agoOf(context, (4 + index * 2) * DAY + (index % 5) * HOUR),
      addedBy: index % 6 === 5 ? "improver" : at(PEOPLE, index),
      sampled: profile !== "starting" && index % 8 !== 7,
      saturation: retired ? null : saturated ? { saturated: true, passes: 3, window: 3 } : index % 4 === 0 ? null : { saturated: false, passes: index % 3, window: 3 },
      calibrations: verdicts,
      reason: at(CASE_REASONS, index),
      notes: at(CASE_NOTES, index),
      calibration,
    };
  });
}

/* ------------------------------------------------------------------- runs */

/** A case a run covered, before any arm ran it. */
interface CaseSeed {
  key: string;
  title: string;
  repo: string;
  prs: number[];
  reference: EvalCaseView["reference"];
  graders: readonly EvalSetGrader[];
}

type RunExtras = Pick<EvalRunView, "analysis" | "noiseFloor" | "judgeAccuracy">;

/** A run as the plan lays it out: what `runView` turns into the contract's row. */
interface RunSpec extends RunExtras {
  id: string;
  kind: EvalRunView["kind"];
  /** How long ago it started, and how long it ran; null while it has not finished. */
  startedAgo: number;
  ranFor: number | null;
  running: boolean;
  stoppedBy: string | null;
  problem: string | null;
  source: EvalRunView["source"];
  arms: readonly ArmSpec[];
  panel: readonly EvalJudgeView[];
  /** False for a run from before the harness recorded what each arm resolved to. */
  resolved: boolean;
  repeats: number;
  seeds: readonly CaseSeed[];
  rule: string;
  /** An outcome fixed for one trial, keyed `<case index>:<arm>`: the rare ones a draw alone might never show. */
  outcomes: Record<string, string>;
  /** A judge that did not answer on one case, keyed `<case index>:<judge>`, with why. */
  absent: Record<string, string>;
  /** Trials whose price was never metered, keyed like `outcomes`. */
  unpriced: readonly string[];
  /** An arm whose every trial passes its case outright: what lets one run clear every guardrail. */
  clean: string | null;
  /** The noise floor as the run found it, which its gaps are judged against; null off a graded set run. */
  floor: EvalNoiseStatusView | null;
  /** `judged` weighs the second arm against the first; `unread` is a verdict with no goal in it, as an older report prints. */
  guard: "none" | "judged" | "unread";
}

const NO_EXTRAS: RunExtras = { analysis: null, noiseFloor: null, judgeAccuracy: null };

function runSpec(spec: Pick<RunSpec, "id" | "kind" | "startedAgo" | "ranFor" | "source" | "arms" | "seeds"> & Partial<RunSpec>): RunSpec {
  return { ...NO_EXTRAS, running: false, stoppedBy: null, problem: null, panel: PANEL, resolved: true, repeats: 0, rule: RULE_INVERSION, outcomes: {}, absent: {}, unpriced: [], clean: null, floor: null, guard: "none", ...spec };
}

const seedOf = (entry: SetCase, reference: EvalCaseView["reference"] = "loop"): CaseSeed =>
  ({ key: entry.id, title: entry.title, repo: entry.repo, prs: entry.prs, reference, graders: entry.graders });

const BETTER = [
  "Covers the failure path with a test the reference lacks.",
  "The smallest change that satisfies the ticket.",
  "Explains the trade-off in the PR body and leaves the unrelated helper alone.",
  "Handles the retry cap the other candidates missed.",
  "Nothing the others did not do at least as well.",
  "Keeps the public signature, so no caller changes.",
];

const JUDGE_REASONS = [
  "Ranked on correctness first: one candidate fails the held-out case the others pass.",
  "The candidates are close; the ranking turns on test coverage of the error path.",
  "Scope decided it: two candidates touched files the ticket does not name.",
  "All candidates are correct. The order follows maintainability and how the review rounds improved each.",
];

const scoresOf = (cell: EvalCaseArmView): number[] => cell.axes.flatMap((judge) => Object.values(judge.scores)).filter(isNumber);

/** One arm's trial on one case. Arm `a` is the merged PR, which ran no trial and so carries no outcome or cost. */
function armCell(context: DemoPageContext, run: RunSpec, seed: CaseSeed, index: number, arm: ArmSpec | null, onSet: boolean): EvalCaseArmView {
  const name = arm?.name ?? "a";
  const draw = (salt: string, modulo: number): number => drawOf(context, `${run.id}/${seed.key}/${name}/${salt}`, modulo);
  const fixed = run.outcomes[`${index}:${name}`];
  const roll = draw("outcome", 20) - Math.round((arm?.skill ?? 0) * 6);
  const clean = arm !== null && run.clean === arm.name;
  const outcome = arm === null ? null : fixed ?? (clean || roll < 17 ? "green-pr" : roll < 19 ? "failed" : "timed-out");
  if (outcome === "not-run") {
    return { arm: name, outcome, gates: null, heldOut: null, findings: null, rounds: null, wallSeconds: null, tokens: null, costUsd: null, axes: [], objective: null, judge: null };
  }
  const green = outcome === null || outcome === "green-pr";
  const hasTests = seed.graders.includes("held-out tests");
  const heldTotal = 2 + (seed.key.length % 4);
  const heldPass = clean ? heldTotal : green ? heldTotal - (draw("held", 6) === 0 ? 1 : 0) : draw("held", heldTotal);
  const rounds = 1 + draw("rounds", 4);
  const timedOut = outcome === "timed-out";
  const tokens = arm === null || arm.cost === "unknown" ? null : Math.round((240_000 + draw("tokens", 2_300_000)) * arm.appetite * (timedOut ? 1.8 : 1));
  // A metered trial that lost its price is what makes its arm's total partial.
  const priced = arm !== null && arm.cost === "usd" && tokens !== null && !run.unpriced.includes(`${index}:${name}`) && draw("priced", 45) !== 0;
  const axes = run.panel.filter((judge) => run.absent[`${index}:${judge.name}`] === undefined).map((judge) => {
    const scores = {} as Record<EvalAxis, number | null>;
    for (const axis of EVAL_AXES) {
      // Judges mostly agree on a trial: they share its wobble and now and then one sees it a point or two apart.
      const own = drawOf(context, `${run.id}/${seed.key}/${name}/${judge.name}/${axis}`, 26);
      const wobble = (draw(`axis:${axis}`, 7) - 3) * 0.4 + (own === 0 ? -1.2 : own === 1 ? 1.2 : own === 2 ? 2 : 0);
      // The review axis asks whether review rounds improved the work: a single head has no answer.
      scores[axis] = axis === "review" && rounds === 1 ? null : clamp(Math.round(3.5 + (arm === null ? 0.4 : arm.skill) + (green ? 0.3 : -1.4) + wobble), 1, 5);
    }
    return { judge: judge.name, scores, better: at(BETTER, draw(`better:${judge.name}`, BETTER.length)) };
  });
  const cell: EvalCaseArmView = {
    arm: name,
    outcome,
    gates: green ? "6/6" : `${2 + draw("gates", 4)}/6`,
    heldOut: hasTests ? `${heldPass}/${heldTotal}` : null,
    findings: arm !== null && draw("findings", 7) === 0 ? null : { P1: green ? 0 : draw("p1", 3), P2: draw("p2", 4), P3: draw("p3", 9) },
    rounds,
    // The reference's time is open to merge, hours to days; a trial's is its run, capped by the trial timeout.
    wallSeconds: arm === null ? 2 * 3600 + draw("open", 70 * 3600) : timedOut ? 90 * 60 : 540 + draw("wall", 4300),
    tokens,
    costUsd: priced ? round2((tokens / 1_000_000) * (arm?.rate ?? 0)) : null,
    axes,
    objective: null,
    judge: null,
  };
  const all = scoresOf(cell);
  cell.judge = all.length === 0 ? null : round2(mean(all) ?? 0);
  if (onSet && arm !== null) {
    // Tests decide a case that has them; a check that has not been run on the trial yet stays pending.
    if (hasTests) cell.objective = heldPass === heldTotal ? "pass" : "fail";
    else if (seed.graders.includes("check")) cell.objective = !clean && draw("check", 5) === 0 ? "pending" : green ? "pass" : "fail";
  }
  return cell;
}

/** Where two judges disagree on an axis, by the run's rule: an inverted pair of arms, or one arm scored two points apart. */
function contestedOf(arms: readonly EvalCaseArmView[], rule: string): EvalCaseView["contested"] {
  const contested: EvalCaseView["contested"] = [];
  for (const axis of EVAL_AXES) {
    const table = arms.map((arm) => ({ arm: arm.arm, scores: arm.axes.map((judge) => judge.scores[axis]) })).filter((row) => row.scores.length >= 2);
    if (rule === RULE_SPREAD) {
      const apart = table.find((row) => row.scores[0] != null && row.scores[1] != null && Math.abs(row.scores[0] - row.scores[1]) >= 2);
      if (apart !== undefined) contested.push({ axis, arms: [apart.arm] });
      continue;
    }
    pairs: for (const x of table) {
      for (const y of table) {
        const [x0, x1, y0, y1] = [x.scores[0], x.scores[1], y.scores[0], y.scores[1]];
        if (x0 == null || x1 == null || y0 == null || y1 == null) continue;
        if (x0 > y0 && x1 < y1) {
          contested.push({ axis, arms: [x.arm, y.arm] });
          break pairs;
        }
      }
    }
  }
  return contested;
}

function caseView(context: DemoPageContext, run: RunSpec, seed: CaseSeed, index: number): EvalCaseView {
  const onSet = run.source.kind === "set";
  const arms = [armCell(context, run, seed, index, null, onSet), ...run.arms.map((arm) => armCell(context, run, seed, index, arm, onSet))];
  const judged = arms.filter((arm) => arm.judge !== null).sort((x, y) => (y.judge ?? 0) - (x.judge ?? 0));
  const ranking: string[][] = [];
  let tierScore: number | null = null;
  for (const arm of judged) {
    // Arms within a tenth of each other tie: the panel does not split what it cannot tell apart.
    if (tierScore !== null && tierScore - (arm.judge ?? 0) < 0.1) ranking[ranking.length - 1]!.push(arm.arm);
    else {
      ranking.push([arm.arm]);
      tierScore = arm.judge ?? 0;
    }
  }
  const hasTests = seed.graders.includes("held-out tests");
  const hasCheck = seed.graders.includes("check");
  return {
    key: seed.key,
    title: seed.title,
    repo: seed.repo,
    prs: seed.prs,
    reference: seed.reference,
    arms,
    ranking: ranking.length === 0 ? null : ranking,
    judges: run.panel.map((judge) => {
      const why = run.absent[`${index}:${judge.name}`];
      return { name: judge.name, runner: judge.runner, status: why === undefined ? "ok" : "unavailable", reason: why ?? at(JUDGE_REASONS, drawOf(context, `${run.id}/${seed.key}/${judge.name}`, JUDGE_REASONS.length)) };
    }),
    contested: contestedOf(arms, run.rule),
    contestedRule: run.panel.length === 0 ? null : run.rule,
    grade: !onSet ? null : hasTests ? { grader: "tests", noEvidence: false } : hasCheck ? { grader: "check", noEvidence: index % 4 === 3 } : { grader: "judge-only", noEvidence: index % 2 === 0 },
  };
}

function totalsOf(run: RunSpec, cases: readonly EvalCaseView[]): EvalArmTotalView[] {
  const onSet = run.source.kind === "set";
  return run.arms.map((arm): EvalArmTotalView => {
    const cells = cases.flatMap((entry) => entry.arms.filter((cell) => cell.arm === arm.name));
    const ran = cells.filter((cell) => cell.outcome !== "not-run");
    const costs = ran.map((cell) => cell.costUsd).filter(isNumber);
    const tokens = ran.map((cell) => cell.tokens).filter(isNumber);
    const held = ran.flatMap((cell) => (cell.heldOut === null ? [] : [cell.heldOut.split("/").map(Number)]));
    const rankings = cases.flatMap((entry) => (entry.ranking !== null && entry.ranking.flat().includes(arm.name) ? [entry.ranking] : []));
    const judges = cells.map((cell) => cell.judge).filter(isNumber);
    const judgeMean = mean(judges);
    return {
      arm: arm.name,
      ran: ran.length,
      green: ran.filter((cell) => cell.outcome === "green-pr").length,
      judged: rankings.length,
      wins: rankings.filter((ranking) => ranking[0]!.includes(arm.name)).length,
      costUsd: costs.length === 0 ? null : round2(costs.reduce((sum, cost) => sum + cost, 0)),
      costPartial: costs.length > 0 && costs.length < ran.length,
      tokens: tokens.length === 0 ? null : tokens.reduce((sum, count) => sum + count, 0),
      medianWallSeconds: median(ran.map((cell) => cell.wallSeconds).filter(isNumber)),
      heldOut: held.length === 0 ? null : `${held.reduce((sum, pair) => sum + (pair[0] ?? 0), 0)}/${held.reduce((sum, pair) => sum + (pair[1] ?? 0), 0)}`,
      objective: !onSet ? null : {
        passed: cells.filter((cell) => cell.objective === "pass").length,
        graded: cells.filter((cell) => cell.objective === "pass" || cell.objective === "fail").length,
        pending: cells.filter((cell) => cell.objective === "pending").length,
      },
      judge: !onSet ? null : { mean: judgeMean === null ? null : round2(judgeMean), cases: judges.length },
    };
  });
}

/** The cases that ran again: those the panel contested or the arms split on, each arm's axes over all its trials. */
function repeatsOf(context: DemoPageContext, run: RunSpec, cases: readonly EvalCaseView[]): EvalRepeatView[] {
  if (run.repeats === 0) return [];
  const again = cases.filter((entry) => entry.contested.length > 0 || new Set(entry.arms.slice(1).map((cell) => cell.outcome)).size > 1).slice(0, 8);
  return again.flatMap((entry) => run.arms.map((arm): EvalRepeatView => {
    const cell = entry.arms.find((candidate) => candidate.arm === arm.name)!;
    const draw = (salt: string, modulo: number): number => drawOf(context, `${run.id}/${entry.key}/${arm.name}/repeat:${salt}`, modulo);
    const notRun = cell.outcome === "not-run";
    const ran = notRun ? 0 : 1 + run.repeats;
    const axes = {} as EvalRepeatView["axes"];
    for (const axis of EVAL_AXES) {
      const first = mean(cell.axes.map((judge) => judge.scores[axis]).filter(isNumber));
      if (first === null) {
        axes[axis] = null;
        continue;
      }
      const low = clamp(Math.floor(first) - draw(`low:${axis}`, 2), 1, 5);
      const high = clamp(Math.ceil(first) + draw(`high:${axis}`, 2), 1, 5);
      axes[axis] = { mean: Math.round(((low + high + first) / 3) * 10) / 10, min: low, max: high };
    }
    const tier = entry.ranking?.findIndex((names) => names.includes(arm.name)) ?? -1;
    return {
      case: entry.key,
      arm: arm.name,
      ran,
      green: notRun ? 0 : clamp((cell.outcome === "green-pr" ? 1 : 0) + draw("green", run.repeats + 1), 0, ran),
      judged: cell.axes.length === 0 ? 0 : ran,
      axes,
      first: {
        outcome: cell.outcome,
        rank: tier < 0 || entry.ranking === null ? null : { position: 1 + entry.ranking.slice(0, tier).flat().length, of: entry.ranking.flat().length, tied: entry.ranking[tier]!.length > 1 },
      },
    };
  }));
}

function runView(context: DemoPageContext, run: RunSpec): EvalRunView {
  const cases = run.seeds.map((seed, index) => caseView(context, run, seed, index));
  const totals = cases.length === 0 ? [] : totalsOf(run, cases);
  const resolvedArms: Record<string, EvalArmResolutionView> = {};
  for (const arm of run.arms) {
    resolvedArms[arm.name] = { stages: arm.stages, overlayHash: arm.overlay === null ? null : shaOf(context, `overlay:${arm.overlay}`).slice(0, 16) }; // time-format: not-a-time — a hash
  }
  return {
    id: run.id,
    dir: run.id,
    kind: run.kind,
    startedAt: agoOf(context, run.startedAgo),
    finishedAt: run.ranFor === null ? null : agoOf(context, Math.max(0, run.startedAgo - run.ranFor)),
    running: run.running,
    stoppedBy: run.stoppedBy,
    source: run.source,
    arms: run.arms.map(({ name, lineup, overlay }) => ({ name, lineup, overlay })),
    panel: run.panel.map(({ name, runner, model }) => ({ name, runner, model })),
    resolved: run.resolved ? { arms: resolvedArms, seed: `s-${drawOf(context, `seed:${run.id}`, 90_000) + 10_000}` } : null,
    repeats: run.repeats,
    cases,
    totals,
    repeated: repeatsOf(context, run, cases),
    analysis: run.analysis,
    noise: run.floor === null ? null : { ...run.floor, gaps: gapsOf(totals, run.floor) },
    noiseFloor: run.noiseFloor,
    guardrails: run.guard === "none" || run.arms.length < 2 ? null : run.guard === "unread"
      ? { baseline: run.arms[0]!.name, proposal: run.arms[1]!.name, goals: [] }
      : guardrailsOf(cases, run.arms[0]!.name, run.arms[1]!.name, run.floor ?? floorOf(context, "missing", "", 0)),
    judgeAccuracy: run.judgeAccuracy,
    problem: run.problem,
  };
}

/* ------------------------------------------------ what a set run carries */

const condition = (id: string, pass: boolean, reason: string): EvalGuardrailConditionView => ({ id, pass, reason });
const signed = (value: number): string => (value > 0 ? `+${value}` : `${value}`);
const percent = (share: number): string => `${signed(round2(share * 100))}%`;

/** How far a proposal's cost may rise for the quality goal, and how far its tokens must fall for the cost goal. */
const MAX_COST_RISE = 0.1;
const MIN_TOKEN_CUT = 0.1;

type AxisVerdict = EvalNoiseReportView["gaps"][number]["judge"]["verdict"];

/** Each later arm against the first, one axis at a time; a stale or missing floor never says "beyond". */
function gapsOf(totals: readonly EvalArmTotalView[], floor: EvalNoiseStatusView): EvalNoiseReportView["gaps"] {
  const [vs, ...rest] = totals;
  if (vs === undefined) return [];
  const rate = (total: EvalArmTotalView): number | null => (total.objective === null || total.objective.graded === 0 ? null : total.objective.passed / total.objective.graded);
  const verdict = (gap: number | null, spread: number | null): AxisVerdict => {
    if (gap === null) return null;
    if (floor.state === "missing") return "no-floor";
    if (floor.state === "stale") return "stale";
    return spread === null ? null : Math.abs(gap) > spread ? "beyond" : "within";
  };
  const spread = floor.floor?.spread ?? { objective: null, judge: null };
  const base = rate(vs);
  return rest.map((total) => {
    const mine = rate(total);
    const objective = mine === null || base === null ? null : round2(mine - base);
    const judge = total.judge?.mean == null || vs.judge?.mean == null ? null : round2(total.judge.mean - vs.judge.mean);
    return { arm: total.arm, vs: vs.arm, objective: { gap: objective, verdict: verdict(objective, spread.objective) }, judge: { gap: judge, verdict: verdict(judge, spread.judge) } };
  });
}

/**
 * Whether the proposal arm earns a PR against the baseline, per goal, worked
 * out from the run's own cases the way the harness words it: a verdict that
 * disagreed with the tables beside it would read as a bug in the page.
 */
function guardrailsOf(cases: readonly EvalCaseView[], baseline: string, proposal: string, floor: EvalNoiseStatusView): EvalGuardrailVerdictView {
  const pairs = cases.map((entry) => ({ key: entry.key, base: entry.arms.find((cell) => cell.arm === baseline), prop: entry.arms.find((cell) => cell.arm === proposal) }));
  const ran = (cell: EvalCaseArmView | undefined): boolean => cell !== undefined && cell.outcome !== "not-run";
  const decided = (cell: EvalCaseArmView | undefined): boolean => cell?.objective === "pass" || cell?.objective === "fail";
  const missing = pairs.filter((pair) => !ran(pair.base) || !ran(pair.prop)).map((pair) => pair.key);
  const coverage = cases.length === 0
    ? condition("all-cases-ran", false, "no case selected")
    : missing.length === 0
      ? condition("all-cases-ran", true, `all ${cases.length} case(s) ran on both arms`)
      : condition("all-cases-ran", false, `${missing.length} of ${cases.length} case(s) did not run on both arms: ${missing.join(", ")}`);
  const lost = pairs.filter((pair) => pair.base?.objective === "pass" && pair.prop?.objective !== "pass").map((pair) => pair.key);
  const regressions = lost.length === 0
    ? condition("no-regressions", true, "no case the baseline passes is lost")
    : condition("no-regressions", false, `${lost.length} case(s) the baseline passes are lost: ${lost.join(", ")}`);
  const both = pairs.filter((pair) => decided(pair.base) && decided(pair.prop));
  const passRate = (side: "base" | "prop"): number => both.filter((pair) => pair[side]?.objective === "pass").length / both.length;
  const objective = both.length === 0 ? null : round2(passRate("prop") - passRate("base"));
  const scored = pairs.filter((pair) => pair.base?.judge != null && pair.prop?.judge != null);
  const judgeMean = (side: "base" | "prop"): number => round2(mean(scored.map((pair) => pair[side]?.judge ?? 0)) ?? 0);
  const judge = scored.length === 0 ? null : round2(judgeMean("prop") - judgeMean("base"));
  const floorProblem = floor.state === "missing" ? "no noise floor measured — remeasure the noise floor" : floor.state === "stale" ? "noise floor stale — remeasure the noise floor" : null;
  const spread = floor.floor?.spread ?? { objective: null, judge: null };
  const sum = (side: "base" | "prop", read: (cell: EvalCaseArmView) => number | null): number | null => {
    const values = pairs.filter((pair) => ran(pair.base) && ran(pair.prop)).map((pair) => read(pair[side]!));
    return values.length === 0 || values.some((value) => value === null) ? null : values.filter(isNumber).reduce((total, value) => total + value, 0);
  };
  const usd = { base: sum("base", (cell) => cell.costUsd), prop: sum("prop", (cell) => cell.costUsd) };
  const tokens = { base: sum("base", (cell) => cell.tokens), prop: sum("prop", (cell) => cell.tokens) };
  const cost = usd.base !== null && usd.prop !== null ? { measure: "USD", base: usd.base, prop: usd.prop } : tokens.base !== null && tokens.prop !== null ? { measure: "tokens", base: tokens.base, prop: tokens.prop } : null;

  const objectiveUp = floorProblem !== null || spread.objective === null
    ? condition("objective-up", false, floorProblem ?? "noise floor has no objective spread — remeasure the noise floor")
    : objective === null
      ? condition("objective-up", false, "no objective grades to compare")
      : objective > spread.objective
        ? condition("objective-up", true, `objective score ${signed(objective)}, beyond the noise floor ${spread.objective}`)
        : condition("objective-up", false, `objective score ${signed(objective)}, not beyond the noise floor ${spread.objective}`);
  const judgeNotDown = judge === null
    ? condition("judge-not-down", false, "no judge scores to compare")
    : condition("judge-not-down", judge >= 0, judge >= 0 ? `judge score ${signed(judge)}, not down` : `judge score down ${judge}`);
  const costWithin = cost === null || cost.base === 0
    ? condition("cost-within", false, "cost not metered: neither USD nor tokens on every trial")
    : condition("cost-within", cost.prop <= cost.base * (1 + MAX_COST_RISE), `${cost.measure} ${round2(cost.base)} → ${round2(cost.prop)} (${percent(cost.prop / cost.base - 1)}), at most ${percent(MAX_COST_RISE)}`);
  const tokensDown = tokens.base === null || tokens.prop === null || tokens.base === 0
    ? condition("tokens-down", false, "tokens not metered on every trial")
    : condition("tokens-down", tokens.prop <= tokens.base * (1 - MIN_TOKEN_CUT), `tokens ${tokens.base} → ${tokens.prop} (${percent(tokens.prop / tokens.base - 1)}), needs at most ${percent(-MIN_TOKEN_CUT)}`);
  const objectiveNotDown = objective === null
    ? condition("objective-not-down", false, "no objective grades to compare")
    : condition("objective-not-down", objective >= 0, objective >= 0 ? `objective score ${signed(objective)}, not down` : `objective score down ${objective}`);
  const judgeWithinFloor = floorProblem !== null || spread.judge === null
    ? condition("judge-within-floor", false, floorProblem ?? "noise floor has no judge spread — remeasure the noise floor")
    : judge === null
      ? condition("judge-within-floor", false, "no judge scores to compare")
      : judge >= -spread.judge
        ? condition("judge-within-floor", true, `judge score ${signed(judge)}, within the noise floor ${spread.judge}`)
        : condition("judge-within-floor", false, `judge score ${signed(judge)}, down past the noise floor ${spread.judge}`);
  const goal = (name: "quality" | "cost", conditions: EvalGuardrailConditionView[]) => ({ goal: name, pass: conditions.every((entry) => entry.pass), conditions });
  return {
    baseline,
    proposal,
    goals: [
      goal("quality", [coverage, objectiveUp, regressions, judgeNotDown, costWithin]),
      // Copies: the two goals share two conditions, and a reader that edits one goal's must not edit the other's.
      goal("cost", [{ ...coverage }, tokensDown, { ...regressions }, objectiveNotDown, judgeWithinFloor]),
    ],
  };
}

/** The verdict that settled a proposal, on the run it earned: the goal's conditions, with the one that lost it when it failed. */
function settledConditions(goal: "quality" | "cost", pass: boolean, cases: number): EvalGuardrailConditionView[] {
  const coverage = condition("all-cases-ran", true, `all ${cases} case(s) ran on both arms`);
  const regressions = pass || goal === "cost"
    ? condition("no-regressions", true, "no case the baseline passes is lost")
    : condition("no-regressions", false, "2 case(s) the baseline passes are lost: retry-webhook-backoff, flaky-clock-test");
  if (goal === "quality") {
    return [
      coverage,
      condition("objective-up", pass, pass ? "objective score +0.17, beyond the noise floor 0.08" : "objective score +0.04, not beyond the noise floor 0.08"),
      regressions,
      condition("judge-not-down", true, "judge score +0.21, not down"),
      condition("cost-within", true, "USD 46.2 → 41.85 (-9.42%), at most +10%"),
    ];
  }
  return [
    coverage,
    condition("tokens-down", pass, pass ? "tokens 9412800 → 7247900 (-23%), needs at most -10%" : "tokens 9412800 → 9036300 (-4%), needs at most -10%"),
    regressions,
    condition("objective-not-down", true, "objective score 0, not down"),
    condition("judge-within-floor", true, "judge score -0.06, within the noise floor 0.19"),
  ];
}

function accuracyOf(counts: readonly (readonly [agree: number, total: number])[], contested: number): EvalJudgeAccuracyView {
  const tally = (agree: number, total: number) => ({ agree, total, accuracy: total === 0 ? null : round2(agree / total) });
  const axes = {} as EvalJudgeAccuracyView["axes"];
  EVAL_AXES.forEach((axis, index) => {
    const [agree, total] = counts[index] ?? [0, 0];
    axes[axis] = tally(agree, total);
  });
  return {
    overall: tally(counts.reduce((sum, pair) => sum + pair[0], 0), counts.reduce((sum, pair) => sum + pair[1], 0)),
    axes,
    contested,
  };
}

/** An analyst's read with ideas in it, about the two arms the run compared. */
const ideasOf = (base: string, other: string): NonNullable<EvalRunView["analysis"]> => ({
  status: "ok",
  summary: `Both arms pass most cases. ${other} keeps to the ticket's scope more often: it stops short of rewriting helpers the ticket does not name. It loses time on cases with a database check, where it re-runs the whole suite after each edit.`,
  improvements: [
    { knob: "prompt", target: "coder.md", change: "Tell the coder to run only the tests of the files it touched until the last round.", arm: other, evidence: ["migration-backfill-batches: 4 full-suite runs", "slow-query-index: 71m against a 38m median"] },
    { knob: "lineup", target: "review", change: "Drop the review stage to medium effort; it found no P1 at high that it missed at medium.", arm: base, evidence: ["every case: the same P1 count at both efforts"] },
    { knob: "prompt", target: "inspector.md", change: "Ask the inspector to name the retry cap when the ticket mentions retries.", arm: other, evidence: ["retry-webhook-backoff: held-out tests short on both arms", "queue-poison-message: failed on the cap"] },
  ],
});

const ANALYSES = {
  clean: {
    status: "ok",
    summary: "Nothing here points at a knob to turn: where the arms differ, they differ by model and price, not by anything a prompt or a stage's effort would change. The analyst found no change the numbers support.",
    improvements: [],
  },
  long: {
    status: "ok",
    summary: "Across the clerk's sample the lean arm is cheaper on every case and worse on the ones that matter. On tickets a person wrote in one line it guesses at the intent, ships a change that passes every gate, and the judges mark it down on correctness because the merged PR did something else entirely; on tickets with a clear acceptance list the two arms are indistinguishable and the lean one costs under half. The split is the ticket, not the model: nothing here says the lean prompt is wrong, only that it should not be used where the ticket is thin. The batch cap stopped the run with five of the sample unrun, all of them from the thin-ticket half, so the true gap is likely wider than these totals show.",
    improvements: [
      { knob: "routing", target: "difficulty", change: "Route one-line tickets to the current lineup and keep the lean overlay for tickets with an acceptance list.", arm: "lean-tokens", evidence: ["thin tickets: correctness 2.4 against 3.9", "listed tickets: 3.8 against 3.9 at 44% of the tokens"] },
    ],
  },
  unavailable: { status: "unavailable", reason: "the analyst timed out after 600s; rescore the run to try again" },
} as const satisfies Record<string, NonNullable<EvalRunView["analysis"]>>;

/* ------------------------------------------------------------- the plans */

/** Everything one project's Evals tab is built from. */
interface Plan {
  profile: DemoEvalsProfile;
  /** Whether the project relays eval patches, and with them the set's and the proposals' details. */
  relay: boolean;
  version: string | null;
  cases: SetCase[];
  /** Newest first, as the harness lists them. */
  runs: RunSpec[];
  noiseFloor: EvalNoiseStatusView;
}

const RELAYS: Record<DemoEvalsProfile, boolean> = { showcase: true, empty: false, starting: true, steady: true, drifting: false };

function floorOf(context: DemoPageContext, state: EvalNoiseStatusView["state"], runId: string, agoMs: number): EvalNoiseStatusView {
  if (state === "missing") return { state, floor: null, drift: null, staleShare: STALE_SHARE };
  const floor = { version: shaOf(context, state === "fresh" ? "set" : "set-before"), measuredAt: agoOf(context, agoMs), runId, spread: { objective: 0.08, judge: 0.19 } };
  return { state, floor, drift: state === "fresh" ? { added: 0, retired: 0, share: 0 } : { added: 7, retired: 2, share: 0.29 }, staleShare: STALE_SHARE };
}

const setSource = (version: string | null, tags: string[], cases: string[], unrunnable: { id: string; reason: string }[] = []): EvalRunView["source"] =>
  ({ kind: "set", version, tags, cases, unrunnable });

function showcaseRuns(context: DemoPageContext, cases: readonly SetCase[], version: string, floor: EvalNoiseStatusView): RunSpec[] {
  const active = cases.filter((entry) => entry.status !== "retired" && entry.sampled);
  const seeds = (from: number, count: number, reference: EvalCaseView["reference"] = "loop"): CaseSeed[] => active.slice(from, from + count).map((entry) => seedOf(entry, reference));
  const before = shaOf(context, "set-before");
  const pair = [ARMS.current, ARMS.proposal];
  const clerk = clerksOf(context)[0] ?? loopsOf(context)[0] ?? "intake";
  const references: EvalCaseView["reference"][] = ["person", "loop", "mixed", null];
  // The same floor before the set outgrew it: what the runs of the days before were judged against.
  const fresh: EvalNoiseStatusView = { ...floor, state: "fresh", drift: { added: 0, retired: 0, share: 0 } };
  const picked = active.slice(0, 8).map((entry) => entry.id);
  return [
    // Running, with results: three of its seven runnable picks reported.
    runSpec({
      id: "eval-59", kind: "eval", startedAgo: 47 * MINUTE, ranFor: null, running: true, arms: pair, seeds: seeds(0, 3), repeats: 2,
      source: setSource(version, ["auth", "reliability"], picked, [{ id: picked[7]!, reason: "its base commit is no longer reachable: the branch was force-pushed after the case was added" }]),
      floor,
    }),
    // Running a noise-floor measurement: its floor is not stored until the end.
    runSpec({
      id: "eval-58", kind: "eval", startedAgo: 2 * HOUR + 10 * MINUTE, ranFor: null, running: true, arms: noiseArms(3), seeds: seeds(3, 2),
      source: setSource(version, [], []), noiseFloor: { measuredAt: agoOf(context, 2 * HOUR + 10 * MINUTE), stored: false, spread: null },
    }),
    // Starting: the report is not written yet.
    runSpec({
      id: "eval-60", kind: "eval", startedAgo: 4 * MINUTE, ranFor: null, running: true, arms: [ARMS.opus, ARMS.fast], seeds: [],
      source: { kind: "pr", repo: context.repo, prs: [912], ticket: ticketOf(context, 905) },
    }),
    // The night's full-set A/B: everything a finished set run can carry.
    runSpec({
      id: "nightly-31", kind: "nightly", startedAgo: 9 * HOUR, ranFor: 5 * HOUR + 12 * MINUTE, arms: pair, seeds: seeds(0, 12), repeats: 2,
      source: setSource(version, [], []), analysis: ideasOf(ARMS.current.name, ARMS.proposal.name), floor: fresh, guard: "judged", clean: ARMS.proposal.name,
      judgeAccuracy: accuracyOf([[5, 6], [3, 4], [2, 2], [1, 3], [0, 0]], 2),
      outcomes: { [`4:${ARMS.current.name}`]: "failed", [`7:${ARMS.current.name}`]: "timed-out" },
    }),
    // Six lineups on one plot, each judged against the floor; guardrails that did not pass, and an analyst with nothing to add.
    runSpec({
      id: "eval-56", kind: "eval", startedAgo: 1 * DAY + 3 * HOUR, ranFor: 11 * HOUR + 40 * MINUTE, seeds: seeds(2, 10),
      arms: [ARMS.current, ARMS.proposal, ARMS.opus, ARMS.fast, ARMS.lean, ARMS.deep],
      source: setSource(version, ["performance", "reliability", "bug"], []), analysis: ANALYSES.clean, floor: fresh, guard: "judged",
      judgeAccuracy: accuracyOf([], 3),
    }),
    // A PR run across runners: one arm metered in tokens only, one not metered at all, and no analysis.
    runSpec({
      id: "eval-55", kind: "eval", startedAgo: 2 * DAY + 2 * HOUR, ranFor: 96 * MINUTE, arms: [ARMS.opus, ARMS.codex, ARMS.local], panel: [JUDGE_OPUS, JUDGE_CODEX, JUDGE_OPEN],
      seeds: [{ key: "pr-877", title: "Collapse the two notification queues into one, keeping delivery order per recipient", repo: context.repo, prs: [877, 881], reference: "person", graders: ["held-out tests"] }],
      source: { kind: "pr", repo: context.repo, prs: [877, 881], ticket: null }, analysis: ANALYSES.unavailable, rule: RULE_SPREAD,
      outcomes: { [`0:${ARMS.local.name}`]: "failed" },
    }),
    // A backtest over a clerk's sample that hit its batch cap, with a judge out on two cases and a partial cost.
    runSpec({
      id: "backtest-12", kind: "backtest", startedAgo: 3 * DAY + 5 * HOUR, ranFor: 7 * HOUR, stoppedBy: "batch-cap", arms: [ARMS.current, ARMS.lean], panel: [JUDGE_OPUS, JUDGE_CODEX, JUDGE_OPEN],
      seeds: Array.from({ length: 9 }, (_, index): CaseSeed => ({
        key: `${clerk}-${640 + index * 7}`, title: at(SUGGESTION_TITLES, index + 9), repo: index % 4 === 3 ? `${ownerOf(context)}/acme-web` : context.repo,
        prs: [640 + index * 7], reference: at(references, index), graders: index % 2 === 0 ? ["held-out tests"] : ["gates"],
      })),
      source: { kind: "clerk", clerk }, analysis: ANALYSES.long, rule: RULE_SPREAD, repeats: 1,
      absent: { "1:flash": "timed out after 600s", "6:luna": "answered with no ranking: its reply was not the JSON the panel asks for" },
      outcomes: { [`8:${ARMS.lean.name}`]: "not-run", [`5:${ARMS.lean.name}`]: "failed" },
      unpriced: [`2:${ARMS.lean.name}`, `3:${ARMS.lean.name}`],
    }),
    // The noise-floor measurement the set's floor comes from.
    runSpec({
      id: "eval-54", kind: "eval", startedAgo: 3 * DAY, ranFor: 8 * HOUR, arms: noiseArms(3), seeds: seeds(0, 8),
      source: setSource(before, [], []), noiseFloor: { measuredAt: agoOf(context, 3 * DAY), stored: true, spread: { objective: 0.08, judge: 0.19 } },
    }),
    // A floor measurement stopped by hand: resumable, nothing stored.
    runSpec({
      id: "eval-53", kind: "eval", startedAgo: 5 * DAY, ranFor: null, stoppedBy: "operator", arms: noiseArms(2), seeds: seeds(0, 3),
      source: setSource(before, [], []), noiseFloor: { measuredAt: agoOf(context, 5 * DAY), stored: false, spread: null },
    }),
    // Stopped on a problem the page prints.
    runSpec({
      id: "eval-52", kind: "eval", startedAgo: 6 * DAY + 4 * HOUR, ranFor: null, arms: pair, seeds: [], problem: "report.json is not valid JSON: Unexpected end of JSON input (the host restarted mid-write); start the same plan again to resume",
      source: { kind: "pr", repo: context.repo, prs: [803], ticket: ticketOf(context, 798) },
    }),
    // Finished with nothing to show: every pick was unrunnable.
    runSpec({
      id: "eval-51", kind: "eval", startedAgo: 7 * DAY, ranFor: 3 * MINUTE, arms: pair, seeds: [],
      source: setSource(before, [], picked.slice(0, 2), [
        { id: picked[0]!, reason: "its repository has no local checkout on this host" },
        { id: picked[1]!, reason: "the reference PR's merge commit could not be fetched" },
      ]),
    }),
    // An older nightly from before the floor existed: no panel, so held-out tests alone place the arms.
    runSpec({
      id: "nightly-30", kind: "nightly", startedAgo: 9 * DAY, ranFor: 4 * HOUR, arms: pair, panel: [], resolved: false, seeds: seeds(0, 6),
      source: setSource(null, [], []), guard: "unread", floor: floorOf(context, "missing", "", 0),
      judgeAccuracy: accuracyOf([], 0),
    }),
    // One arm against the merged PR: nothing to plot, and a trial that timed out.
    runSpec({
      id: "eval-50", kind: "eval", startedAgo: 12 * DAY, ranFor: 95 * MINUTE, arms: [ARMS.deep],
      seeds: [{ key: "pr-756", title: "Fix the off-by-one in the invoice period", repo: context.repo, prs: [756], reference: "loop", graders: ["gates"] }],
      source: { kind: "pr", repo: context.repo, prs: [756], ticket: ticketOf(context, 750) }, outcomes: { [`0:${ARMS.deep.name}`]: "timed-out" },
    }),
    // A long backtest: the large numbers.
    runSpec({
      id: "backtest-11", kind: "backtest", startedAgo: 19 * DAY, ranFor: 2 * DAY + 3 * HOUR, arms: [ARMS.current, ARMS.opus, ARMS.codex], repeats: 3,
      seeds: Array.from({ length: 14 }, (_, index): CaseSeed => ({ key: `pr-${500 + index * 11}`, title: at(SUGGESTION_TITLES, index), repo: context.repo, prs: [500 + index * 11], reference: at(references, index + 1), graders: ["held-out tests", "gates"] })),
      source: { kind: "pr", repo: context.repo, prs: Array.from({ length: 14 }, (_, index) => 500 + index * 11), ticket: null }, analysis: ideasOf(ARMS.current.name, ARMS.opus.name),
    }),
  ];
}

/** The A/B a smaller project runs: each picks its own pair of arms. */
const PAIRS: readonly (readonly [ArmSpec, ArmSpec])[] = [[ARMS.current, ARMS.proposal], [ARMS.opus, ARMS.fast], [ARMS.current, ARMS.lean]];

function smallRuns(context: DemoPageContext, profile: DemoEvalsProfile, cases: readonly SetCase[], version: string | null): RunSpec[] {
  if (profile === "empty") return [];
  const pair = at(PAIRS, drawOf(context, "evals-pair", PAIRS.length));
  // Run numbers start somewhere else on each project, so their ids differ too.
  const first = 3 + drawOf(context, "evals-run-base", 40);
  const id = (offset: number, kind = "eval"): string => `${kind}-${first + offset}`;
  const active = cases.filter((entry) => entry.status !== "retired" && entry.sampled).map((entry) => seedOf(entry));
  const prRun = (offset: number, agoMs: number, pr: number, title: string): RunSpec => runSpec({
    id: id(offset), kind: "eval", startedAgo: agoMs, ranFor: 70 * MINUTE + drawOf(context, `ran:${offset}`, 50) * MINUTE, arms: pair,
    seeds: [{ key: `pr-${pr}`, title, repo: context.repo, prs: [pr], reference: "loop", graders: ["held-out tests"] }],
    source: { kind: "pr", repo: context.repo, prs: [pr], ticket: ticketOf(context, pr - 6) }, analysis: ANALYSES.clean,
  });
  if (profile === "starting") {
    return [
      runSpec({ id: id(1), kind: "eval", startedAgo: 6 * MINUTE, ranFor: null, running: true, arms: pair, seeds: [], source: { kind: "pr", repo: context.repo, prs: [88], ticket: null } }),
      prRun(0, 2 * DAY, 73, at(SUGGESTION_TITLES, first)),
    ];
  }
  const floorId = id(1);
  if (profile === "steady") {
    return [
      runSpec({
        id: id(3, "nightly"), kind: "nightly", startedAgo: 7 * HOUR, ranFor: 3 * HOUR + 20 * MINUTE, arms: pair, seeds: active, source: setSource(version, [], []), repeats: 1,
        analysis: ideasOf(pair[0].name, pair[1].name), floor: floorOf(context, "fresh", floorId, 4 * DAY), guard: "judged",
        // A project trying the improver's overlay is the healthy case: its proposal clears the guardrails.
        clean: pair[1] === ARMS.proposal ? pair[1].name : null,
        judgeAccuracy: accuracyOf([[1, 1]], 0),
      }),
      prRun(2, 2 * DAY + 4 * HOUR, 310 + first, at(SUGGESTION_TITLES, first + 2)),
      runSpec({
        id: floorId, kind: "eval", startedAgo: 4 * DAY, ranFor: 6 * HOUR, arms: noiseArms(3), seeds: active, source: setSource(version, [], []),
        noiseFloor: { measuredAt: agoOf(context, 4 * DAY), stored: true, spread: { objective: 0.08, judge: 0.19 } },
      }),
      prRun(0, 8 * DAY, 280 + first, at(SUGGESTION_TITLES, first + 5)),
    ];
  }
  // Drifting: a set run judged against a floor the set has outgrown, and a run somebody stopped.
  return [
    runSpec({
      id: id(3), kind: "eval", startedAgo: 1 * DAY + 2 * HOUR, ranFor: 4 * HOUR + 30 * MINUTE, arms: pair, seeds: active.slice(0, 7), source: setSource(version, [], []),
      analysis: ANALYSES.unavailable,
      floor: floorOf(context, "stale", floorId, 16 * DAY), guard: "judged",
    }),
    runSpec({ id: id(2), kind: "eval", startedAgo: 3 * DAY, ranFor: null, stoppedBy: "operator", arms: pair, seeds: active.slice(0, 2), source: setSource(version, ["bug"], []) }),
    runSpec({
      id: floorId, kind: "eval", startedAgo: 16 * DAY, ranFor: 5 * HOUR, arms: noiseArms(3), seeds: active.slice(0, 5), source: setSource(shaOf(context, "set-before"), [], []),
      noiseFloor: { measuredAt: agoOf(context, 16 * DAY), stored: true, spread: { objective: 0.08, judge: 0.19 } },
    }),
    { ...prRun(0, 21 * DAY, 190 + first, at(SUGGESTION_TITLES, first + 1)), kind: "backtest", id: id(0, "backtest"), stoppedBy: "batch-cap" },
  ];
}

const newestFirst = (runs: RunSpec[]): RunSpec[] => runs.sort((x, y) => x.startedAgo - y.startedAgo);

function planOf(context: DemoPageContext): Plan {
  const profile = demoEvalsProfile(context);
  const cases = setCasesOf(context, profile);
  const version = cases.length === 0 ? null : shaOf(context, "set");
  if (profile === "showcase") {
    const noiseFloor = floorOf(context, "stale", "eval-54", 3 * DAY);
    return { profile, relay: true, version, cases, noiseFloor, runs: newestFirst(showcaseRuns(context, cases, version ?? "", noiseFloor)) };
  }
  const runs = newestFirst(smallRuns(context, profile, cases, version));
  const floorRun = runs.find((run) => run.noiseFloor?.stored === true);
  const state = profile === "steady" ? "fresh" : profile === "drifting" ? "stale" : "missing";
  return { profile, relay: RELAYS[profile], version, cases, runs, noiseFloor: floorOf(context, state, floorRun?.id ?? "", profile === "steady" ? 4 * DAY : 16 * DAY) };
}

/** The set runs that finished, newest first: what a case's `lastRun` and a proposal's runs point at. */
const setRunsOf = (plan: Plan): RunSpec[] => plan.runs.filter((run) => run.source.kind === "set" && run.seeds.length > 0);

/* -------------------------------------------------------------- GET views */

/** `GET /api/evals`: the project's runs, newest first, and what the Run screen starts from. */
export function demoEvals(context: DemoPageContext): EvalsView {
  const plan = planOf(context);
  const runs = plan.runs.map((run) => runView(context, run));
  const trials = runs.flatMap((run) => run.cases.flatMap((entry) => entry.arms.filter((cell) => cell.arm !== "a" && cell.outcome !== "not-run")));
  const trialSeconds = median(trials.map((cell) => cell.wallSeconds).filter(isNumber));
  const trialTokens = median(trials.map((cell) => cell.tokens).filter(isNumber));
  return {
    runs,
    lineups: plan.profile === "showcase" ? LINEUPS : LINEUPS.slice(0, 2 + drawOf(context, "evals-lineups", 3)),
    clerks: clerksOf(context),
    clerkRepos: plan.profile === "showcase" ? [`${ownerOf(context)}/acme-web`, `${ownerOf(context)}/acme-shared-ui`] : [],
    defaults: {
      panel: plan.profile === "showcase" ? [JUDGE_OPUS, JUDGE_CODEX, JUDGE_OPEN] : PANEL,
      trialMinutes: 90,
      repeats: 2,
      noiseFloorArms: 3,
      judgeRunners: ["claude", "codex", "opencode"],
    },
    history: { trialSeconds: trialSeconds === null ? null : Math.round(trialSeconds), trialTokens: trialTokens === null ? null : Math.round(trialTokens), trials: trials.length },
    relayPatches: plan.relay,
    problem: null,
  };
}

/** A unified diff a trial could have produced for the case: enough to read as a patch, never a real project's code. */
function patchText(seed: CaseSeed, arm: string, green: boolean, variant: number): string {
  const file = `src/${seed.key}.ts`;
  const helper = seed.key.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
  const lines = [
    `diff --git a/${file} b/${file}`,
    "index 3f2a1b9..8c4d7e2 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -12,9 +12,${14 + variant} @@ export async function ${helper}(input: Input): Promise<Result> {`,
    "   const attempt = input.attempt ?? 0;",
    "-  if (attempt > 0) return { ok: false, why: \"already tried\" };",
    `+  // ${seed.title}.`,
    "+  if (attempt >= MAX_ATTEMPTS) return { ok: false, why: `gave up after ${attempt} attempts` };",
    ...(variant % 2 === 0 ? ["+  const wait = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);", "+  await input.sleep(wait);"] : ["+  await input.sleep(BASE_DELAY_MS * (attempt + 1));"]),
    "   const result = await input.send();",
    "-  return result;",
    `+  return result.ok ? result : ${helper}({ ...input, attempt: attempt + 1 });`,
    " }",
  ];
  if (green) {
    lines.push(
      `diff --git a/src/${seed.key}.test.ts b/src/${seed.key}.test.ts`,
      "new file mode 100644",
      "index 0000000..5b1e9aa",
      "--- /dev/null",
      `+++ b/src/${seed.key}.test.ts`,
      "@@ -0,0 +1,9 @@",
      "+import { expect, it } from \"vitest\";",
      `+import { ${helper} } from "./${seed.key}";`,
      "+",
      `+it("${arm}: stops at the cap", async () => {`,
      "+  let sent = 0;",
      `+  const result = await ${helper}({ send: async () => ({ ok: false, why: \`try \${++sent}\` }), sleep: async () => {} });`,
      "+  expect(result.ok).toBe(false);",
      "+  expect(sent).toBe(MAX_ATTEMPTS);",
      "+});",
    );
  }
  return `${lines.join("\n")}\n`;
}

/** How many trial patches fit the relayed snapshot before the bridge starts leaving the oldest out. */
const PATCH_BUDGET = 70;

/**
 * `GET /api/evals/patches`: every trial's patch the project relays, newest run
 * first, keyed by the run's `dir`, the case's `key` and the arm, which is what
 * the Patch link's `?run=&case=&arm=` asks the `eval-patch` projection for.
 * Disabled and empty on a project that does not relay them.
 */
export function demoEvalPatches(context: DemoPageContext): EvalPatchesView {
  const plan = planOf(context);
  if (!plan.relay) return { enabled: false, patches: [], omitted: 0, problem: null };
  const all = plan.runs.flatMap((run) => run.seeds.flatMap((seed, index) => run.arms.flatMap((arm) => {
    const cell = armCell(context, run, seed, index, arm, run.source.kind === "set");
    if (cell.outcome === "not-run") return [];
    const cut = drawOf(context, `${run.id}/${seed.key}/${arm.name}/cut`, 13) === 0;
    const text = patchText(seed, arm.name, cell.outcome === "green-pr", drawOf(context, `${run.id}/${seed.key}/${arm.name}/patch`, 6));
    // A cut patch ends mid-hunk, where the relay's size budget fell.
    return [{ run: run.id, case: seed.key, arm: arm.name, text: cut ? text.slice(0, Math.floor(text.length * 0.6)) : text, truncated: cut }];
  })));
  return { enabled: true, patches: all.slice(0, PATCH_BUDGET), omitted: Math.max(0, all.length - PATCH_BUDGET), problem: null };
}

/** `GET /api/evals/set`: the committed test set; reasons, notes and verdicts only where the project relays details. */
export function demoEvalSet(context: DemoPageContext): EvalSetView {
  const plan = planOf(context);
  const setRuns = setRunsOf(plan);
  const cases = plan.cases.map((entry): EvalSetRowView => {
    const { reason, notes, calibration, sampled, ...row } = entry;
    const last = sampled ? setRuns.find((run) => run.seeds.some((seed) => seed.key === entry.id)) ?? setRuns.at(-1) : undefined;
    const lastRun = last === undefined ? null : { run: last.id, startedAt: agoOf(context, last.startedAgo) };
    return plan.relay ? { ...row, lastRun, reason, notes, calibration } : { ...row, lastRun };
  });
  // The newest finished set run's contested cases are the ones worth an operator's verdict, uncalibrated first.
  const newest = setRuns.find((run) => !run.running && run.panel.length > 0);
  const contested = newest === undefined ? [] : newest.seeds.flatMap((seed, index): EvalCalibrationSuggestionView[] => {
    const entry = caseView(context, newest, seed, index);
    const row = plan.cases.find((candidate) => candidate.id === seed.key);
    return entry.contested.length === 0 || row === undefined ? [] : [{ id: seed.key, title: seed.title, contested: entry.contested, run: newest.id, calibrations: row.calibrations }];
  });
  return {
    version: plan.version,
    details: plan.relay,
    cases,
    noiseFloor: plan.noiseFloor,
    calibrationSuggestions: contested.sort((x, y) => x.calibrations - y.calibrations),
    problem: null,
  };
}

/**
 * `GET /api/evals/set/case?id=`: what the edit form fills in. The live route
 * reads the case off the host, so it answers on every project, relaying or
 * not; null is an id the set does not hold.
 */
export function demoEvalSetCase(context: DemoPageContext, id: string): EvalSetCaseDetail | null {
  const found = planOf(context).cases.find((entry) => entry.id === id);
  return found === undefined ? null : { id: found.id, tags: found.tags, reason: found.reason, notes: found.notes };
}

/** Merged PRs the loops struggled on, none of them in a test set yet. */
const SUGGESTION_TITLES = [
  "Stop the importer creating a duplicate when a row is retried",
  "Hold a scheduled send when the recipient's quota is spent",
  "Show the plan's renewal date in the account's own timezone",
  "Recover the editor's draft after the tab is restored",
  "Merge two contacts without losing either one's history",
  "Refuse a webhook URL that resolves to a private address",
  "Keep the sort order when a table's filter changes",
  "Close the websocket cleanly when the session ends",
  "Cap the number of saved filters per member",
  "Carry the referrer through the sign-up flow",
  "Skip archived projects in the weekly summary",
  "Validate a coupon against the cart's currency",
  "Retry the search index update when the node is busy",
  "Let an admin transfer ownership of a workspace",
  "Mark an invoice as void instead of deleting it",
  "Fall back to the default template when a custom one fails to render, and tell the workspace's owner which template it was and why it failed",
  "Preserve line breaks in a pasted comment",
  "Rate-limit password reset emails per address",
  "Show which integration posted a message",
  "Batch the nightly usage roll-up by account",
  "Honour the reduced-motion setting in the onboarding tour",
  "Detect a renamed column in an uploaded spreadsheet",
  "Lock a report while its export is running",
  "Expire a share link when its file is deleted",
  "Queue outgoing mail when the provider is down",
  "Group repeated errors into one alert",
];

type Signal = "blocked" | "parked" | "reverted" | "reviewRounds" | "doctor" | "slow" | "finishedByPerson";

const SIGNALS: readonly (readonly [signal: Signal, weight: number, texts: readonly string[]])[] = [
  ["blocked", 3, ["blocked twice before it merged", "blocked once, waiting on another ticket"]],
  ["parked", 2.5, ["parked twice for an answer nobody gave for a day", "parked once: the ticket's acceptance list contradicted itself"]],
  ["reverted", 5, ["reverted two days after merge, then merged again", "its first merge was reverted within the hour"]],
  ["reviewRounds", 1.5, ["6 review rounds, 3 past the threshold", "9 review rounds: the same finding came back four times"]],
  ["doctor", 2, ["the CI doctor repaired its checks 3 times", "one CI repair, on a test the PR itself added"]],
  ["slow", 1, ["41h from claim to hand-off, against a 6h median", "took 3 iterations where the median ticket takes 1"]],
  ["finishedByPerson", 4, ["a person pushed the last 3 commits", "a person rewrote the fix after the loop's PR was approved"]],
];

const SUGGESTION_COUNT: Record<DemoEvalsProfile, number> = { showcase: 26, empty: 4, starting: 0, steady: 5, drifting: 6 };

/**
 * `GET /api/evals/suggestions`: merged PRs ranked by how the loops struggled
 * on them. A `starting` project is still on its first read (`pending`), and a
 * `drifting` one names the signal sources it could not read.
 */
export function demoEvalSuggestions(context: DemoPageContext): EvalSuggestionsView {
  const plan = planOf(context);
  if (plan.profile === "starting") return { version: plan.version, suggestions: [], missing: [], problem: null, pending: true };
  const showcase = plan.profile === "showcase";
  const offset = showcase ? 0 : drawOf(context, "suggestion-offset", SUGGESTION_TITLES.length);
  const suggestions = Array.from({ length: SUGGESTION_COUNT[plan.profile] }, (_, index): EvalSuggestionView => {
    const pr = 930 - index * 9 - drawOf(context, `suggestion-pr:${index}`, 5);
    // The showcase walks every signal, alone and together; the first row carries all of them, one row none.
    const count = showcase ? (index === 0 ? SIGNALS.length : index === 25 ? 0 : 1 + (index % 4)) : 1 + drawOf(context, `suggestion-count:${index}`, 2);
    const reasons = Array.from({ length: count }, (_, n) => at(SIGNALS, index + n * (showcase ? 1 : 3)));
    // Some of the showcase's merged work landed in a second repository; the row's link goes where the row says.
    const repo = showcase && index % 8 === 5 ? `${ownerOf(context)}/acme-shared-ui` : context.repo;
    return {
      repo,
      pr,
      title: at(SUGGESTION_TITLES, offset + index),
      url: `https://github.com/${repo}/pull/${pr}`,
      mergedAt: agoOf(context, (1 + index * 2) * DAY + (index % 7) * HOUR + 20 * MINUTE),
      tickets: index % 5 === 3 ? [] : index % 5 === 1 ? [pr - 12, pr - 11] : [pr - 7],
      score: round2(reasons.reduce((sum, [, weight]) => sum + weight, 0) + (index % 3) * 0.25),
      reasons: reasons.map(([signal, , texts]) => ({ signal, text: at(texts, index) })),
    };
  }).sort((x, y) => y.score - x.score);
  const missing = showcase
    ? [{ source: "journal", why: "3 entries from before the journal named a PR were skipped" }]
    : plan.profile === "drifting"
      ? [{ source: "speed", why: "no ledger yet: no loop has handed off a PR since it was added" }, { source: "parks", why: "the park store is locked by a running loop" }]
      : [];
  return { version: plan.version, suggestions, missing, problem: null };
}

const INBOX_REASONS = [
  "The short coder overlay passed its subset run; the full set decides whether it earns a PR.",
  "",
  "Three PRs this week needed a person to finish them. Worth knowing whether the deep-review lineup would have caught them.",
  "The set gained seven cases since the floor was measured.",
  "Cheaper executor: same gates on the last ten tickets, about a third fewer tokens. A set run would say whether the judges agree, and whether the cases with a database check, where the executor does most of the work and the orchestrator only reads its summary, still pass on their held-out tests when the summary is all the orchestrator gets to see.",
  "Asked for by the team after the retry regression.",
];

const INBOX_COUNT: Record<DemoEvalsProfile, number> = { showcase: 14, empty: 0, starting: 1, steady: 2, drifting: 0 };

/**
 * `GET /api/evals/inbox`: the runs recommended to the operator, oldest first.
 * A `drifting` project's inbox cannot be read, so the page shows why instead.
 */
export function demoEvalInbox(context: DemoPageContext): EvalInboxView {
  const plan = planOf(context);
  if (plan.profile === "drifting") {
    return { entries: [], problem: "evals-inbox.ts list exited 1: inbox.json is not valid JSON at line 14 (a half-written entry); remove the entry or restore the file from the last commit" };
  }
  const loops = loopsOf(context);
  const clerks = clerksOf(context);
  const count = INBOX_COUNT[plan.profile];
  const entries = Array.from({ length: count }, (_, index): EvalInboxRowView => {
    const kind = index % 5;
    const tags = at(CASE_POOL, index * 3)[2];
    const arms = kind === 3 ? [ARMS.current.name, ARMS.proposal.name, ARMS.opus.name, ARMS.lean.name] : index % 4 === 1 ? [ARMS.opus.name, ARMS.fast.name] : [ARMS.current.name, ARMS.proposal.name];
    const repeats = index % 3;
    const cases = kind === 0 ? 1 : 20 + index * 2;
    // A set plan's cases are picked at start, so its trials are unknown until then.
    const overSet = kind === 1 || kind === 2 || (kind === 4 && clerks.length === 0);
    const source = kind === 0 ? `PR #${870 + index * 3}` : kind === 3 ? `PR #${840 + index}, #${841 + index}` : overSet ? (kind === 1 ? `test set (tags: ${tags.join(", ")})` : "test set") : `clerk ${at(clerks, index)}, up to ${cases} cases`;
    // The improver and the loops recommend as agents; people by name.
    const agent = index % 2 === 0;
    const name = !agent ? at(PEOPLE, index) : index % 4 === 0 || loops.length === 0 ? "improver" : at(loops, index);
    return {
      id: `rec-${shaOf(context, `inbox:${index}`).slice(0, 8)}`,
      source,
      arms,
      repeats,
      trials: overSet ? null : (kind === 3 ? 2 : cases) * arms.length * (1 + repeats),
      recommendedBy: { kind: agent ? "agent" : "person", name },
      reason: at(INBOX_REASONS, index + (plan.profile === "showcase" ? 0 : drawOf(context, "inbox-reason", INBOX_REASONS.length))),
      addedAt: agoOf(context, (count - index) * 9 * HOUR + 35 * MINUTE),
    };
  });
  return { entries, problem: null };
}

/** Every kind at every status it can reach, with a verdict where a run settled it: the showcase's rows, newest first. */
const SHOWCASE_PROPOSALS: readonly (readonly [kind: EvalProposalKind, status: EvalProposalStatus, goal: "quality" | "cost"])[] = [
  ["prompt-overlay", "proposed", "quality"],
  ["judge-prompt", "proposed", "quality"],
  ["case", "suggested", "quality"],
  ["lineup", "subset-run", "cost"],
  ["check", "suggested", "quality"],
  ["prompt-overlay", "full-run", "quality"],
  ["retire-suggestion", "suggested", "cost"],
  ["lineup", "passed", "cost"],
  ["prompt-overlay", "passed", "quality"],
  ["analyst-prompt", "proposed", "cost"],
  ["case", "confirmed", "quality"],
  ["lineup", "failed", "cost"],
  ["judge-prompt", "passed", "quality"],
  ["prompt-overlay", "failed", "quality"],
  ["check", "confirmed", "quality"],
  ["analyst-prompt", "failed", "quality"],
  ["retire-suggestion", "confirmed", "cost"],
  ["lineup", "full-run", "quality"],
  ["judge-prompt", "failed", "cost"],
  ["prompt-overlay", "subset-run", "cost"],
  ["case", "suggested", "cost"],
  ["analyst-prompt", "passed", "cost"],
  ["retire-suggestion", "suggested", "quality"],
  ["lineup", "proposed", "quality"],
];

const SMALL_PROPOSALS: Record<Exclude<DemoEvalsProfile, "showcase">, typeof SHOWCASE_PROPOSALS> = {
  empty: [],
  starting: [],
  steady: [["prompt-overlay", "passed", "quality"], ["case", "confirmed", "quality"], ["lineup", "subset-run", "cost"]],
  drifting: [["retire-suggestion", "suggested", "cost"], ["prompt-overlay", "failed", "quality"], ["lineup", "full-run", "cost"], ["check", "suggested", "quality"]],
};

const RATIONALES = [
  "The coder spends a third of its tokens re-reading files it already summarised. A shorter prompt that trusts the summary should cost less and change nothing the judges score.",
  "Two judges split on scope whenever the reference renames a helper. Telling them the ticket's acceptance list is the scope should bring them together.",
  "The run's failures cluster on tickets that mention retries without a cap. One case that pins the cap would have caught all four.",
  "",
  "The executor stage did the work on every case; the orchestrator's effort setting never changed an outcome in this run or the two before it, so the proposal drops it one step and keeps everything else, including the review stage that caught both of the P1 findings the run recorded, exactly as the live lineup has it.",
];

const isSetKind = (kind: EvalProposalKind): boolean => kind === "case" || kind === "check" || kind === "retire-suggestion";

/**
 * `GET /api/evals/proposals`: the improver's proposals, newest first. The
 * rationale, answers and a test-set proposal's suggestion only where the
 * project relays details; the rows that could not be advanced print beside them.
 */
export function demoEvalProposals(context: DemoPageContext): EvalProposalsView {
  const plan = planOf(context);
  const rows = plan.profile === "showcase" ? SHOWCASE_PROPOSALS : SMALL_PROPOSALS[plan.profile];
  const setRuns = setRunsOf(plan);
  const runIds = (setRuns.length > 0 ? setRuns : plan.runs).map((run) => run.id);
  // A proposal names a case of the set; a project with none never has a proposal, but the fallback keeps the builder total.
  const caseId = (index: number): string => (plan.cases.length === 0 ? at(CASE_POOL, index)[0] : at(plan.cases, index).id);
  const proposals = rows.map(([kind, status, goal], index): EvalProposalRowView => {
    const settled = status === "passed" || status === "failed";
    // The showcase has a full-set run nobody started yet, and a subset run the operator dismissed.
    const showcase = plan.profile === "showcase";
    const unstarted = showcase && index === 5;
    const dismissed = showcase && index === 23;
    const onSet = isSetKind(kind);
    const prompt = kind === "judge-prompt" || kind === "analyst-prompt";
    // A proposal that failed its subset run never earns the full one.
    const subset = onSet || prompt || status === "proposed" ? null : at(runIds, index + 1);
    const full = onSet || prompt || unstarted || !(status === "full-run" || status === "passed" || (status === "failed" && index % 2 === 0)) ? null : at(runIds, index);
    const pool = at(CASE_POOL, 39 - index);
    const suggestion: EvalProposalSuggestionView = kind === "check"
      ? { kind, case: caseId(index), test: `src/${caseId(index)}.test.ts` }
      : kind === "retire-suggestion"
        ? { kind, case: caseId(index + 2), reason: "every arm passed it in each of the last five set runs" }
        : { kind: "case", repo: context.repo, prs: [820 + index * 4], reason: `The loops needed a person on this one: ${pool[1].toLowerCase()}.`, tags: index % 2 === 0 ? [...pool[2]] : [] };
    const row: EvalProposalRowView = {
      id: `prop-${shaOf(context, `proposal:${index}`).slice(0, 8)}`,
      run: at(runIds, index),
      goal,
      kind,
      status,
      verdict: settled ? { pass: status === "passed", conditions: settledConditions(goal, status === "passed", 8 + (index % 5)) } : null,
      reason: status === "failed"
        ? (full === null && !prompt ? "the subset run did not pass its guardrails, so no full-set run was started" : index % 3 === 0 ? "the full-set run stopped (batch-cap)" : "the guardrails failed on the full set")
        : status === "confirmed" ? `confirmed by ${at(PEOPLE, index)}`
          : unstarted ? "the subset run was promising"
            : dismissed ? `its subset run (inbox entry rec-${shaOf(context, "inbox:dismissed").slice(0, 8)}) was dismissed from the inbox` : null,
      createdAt: agoOf(context, (index + 1) * 11 * HOUR + (index % 4) * 17 * MINUTE),
      runs: { subset, full },
    };
    if (!plan.relay) return row;
    const rationale = at(RATIONALES, index);
    if (onSet) {
      // One suggested row carries its target alone, as a harness that printed no suggestion would send it.
      const bare = plan.profile === "showcase" && index === 20;
      return { ...row, rationale, target: suggestion.kind === "case" ? `add ${suggestion.repo}#${suggestion.prs.join(", #")}` : suggestion.kind === "check" ? `check ${suggestion.case}` : `retire ${suggestion.case}`, ...(bare ? {} : { suggestion }) };
    }
    return {
      ...row,
      rationale,
      answers: kind === "lineup"
        ? [{ knob: "lineup", target: "orchestrator", change: "effort high to medium" }, { knob: "lineup", target: "executor", change: "claude-opus-5-5 to gpt-6-luna on codex" }]
        : index % 6 === 5 ? [] : [{ knob: "prompt", target: kind === "judge-prompt" ? "the judges' instructions" : kind === "analyst-prompt" ? "the analyst's instructions" : "coder.md", change: "Name the ticket's acceptance list as the whole scope." }],
    };
  });
  const problems = plan.profile === "showcase"
    ? [
      `${proposals[3]?.id ?? "prop"}: its subset run ${proposals[3]?.runs.subset ?? "eval"} has no report.json yet`,
      `${proposals[17]?.id ?? "prop"}: the full-set run was stopped by an operator and not resumed; start it again from the Inbox to settle the proposal`,
    ]
    : [];
  return { details: plan.relay, proposals, problems, problem: null };
}
