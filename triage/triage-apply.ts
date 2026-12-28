#!/usr/bin/env bun
/**
 * `triage/triage-apply.ts` — the only place a triager's writes are made.
 *
 * The triager model reads a unit, decides what to do, and writes the decision
 * to `.ralph/logs/triage-plan-<unit>.json`. It never runs `gh issue edit`,
 * `create` or `close` itself. This tool takes the plan and:
 *
 *   1. VALIDATES it against rules the model cannot bend (`triage/validate.ts`)
 *   2. SIMULATES the frontier the plan would leave (`triage/simulate.ts`)
 *   3. ORDERS the writes so no intermediate state is offerable (`triage/order.ts`)
 *   4. APPLIES them one at a time, paced and idempotent (`triage/apply.ts`)
 *   5. VERIFIES the real frontier still reads, restoring the bodies if not
 *   6. RELEASES the claim and leaves the marker that records the decision
 *      (`triage/release.ts`)
 *
 * A refusal at 1 or 2 makes ZERO GitHub writes. That is the tool's whole
 * contract: a plan is either wholly safe or wholly refused, because a
 * half-applied split is a backlog nobody — human or loop — can reason about.
 *
 *   bun triage-apply.ts --plan .ralph/logs/triage-plan-142.json [--dry-run] [--json]
 *
 * Exit codes: 0 applied (or a clean dry run) · 1 a write failed, or the
 * repository's labels could not be read · 3 refused, nothing written · 6 applied
 * then reverted · 64 usage · 69 the tracker is not connected · 75 rate limited.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { RATE_LIMITED_EXIT, classifyRateLimit } from "../frontier/github-rate-limit";
import type { CensusIssue } from "../frontier/census";
import { frontierOf, parsePlanFences, readProjectCensus } from "../frontier/next-tasks";
import { planLocation } from "../frontier/plan";
import { identityOf } from "../frontier/relations";
import type { JavRoster } from "../models/jav";
import { repoScopeOf } from "../frontier/repo-route";
import { harnessPath, projectRoot } from "../loop/paths";
import { loadProjectConfig, triageRules, type ProjectConfig } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { roleLabels, javDifficultyLabels } from "../loop/preflight";
import { loopsWithRole } from "../models/roster";
import type { IssueComment } from "../claims/block-reason";
import { leasePathFromGit, readLeaseStore, unitLeasesOf } from "../claims/claim-lease";
import { REPOSITORY_LABEL_LIMIT } from "../tracker/github";
import { gh, ghSync, type GhRun } from "../tracker/command";
import { createTracker, TrackerUnavailableError, type Tracker } from "../tracker/index";
import { applySteps, restoreBodies, type ApplyIo, type IssueState } from "./apply";
import { applyKeyedPlan, type KeyedApplyResult } from "./keyed";
import { doneOps, ledgerPath, readLedger } from "./ledger";
import { orderOps } from "./order";
import { parsePlan, type TriagePlan } from "./plan";
import { messageOf, releaseUnit } from "./release";
import { edgeFactsOf, simulate } from "./simulate";
import { triageLimits, validatePlan, type DuplicateState } from "./validate";

export const EXIT = {
  ok: 0,
  failed: 1,
  refused: 3,
  reverted: 6,
  usage: 64,
  unavailable: 69,
  rateLimited: RATE_LIMITED_EXIT,
} as const;

const USAGE = `usage: bun triage-apply.ts --plan <file> [--dry-run] [--json]

  --plan <file>  the plan to apply, as triage-plan-<unit>.json
  --dry-run      validate and simulate only; makes no tracker writes
  --json         print the report as JSON`;

export interface Flags {
  plan: string;
  dryRun: boolean;
  json: boolean;
}

export function parseFlags(argv: string[]): { flags: Flags } | { problem: string } {
  let plan: string | null = null;
  let dryRun = false;
  let json = false;
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--plan") {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) return { problem: "--plan needs a file" };
      plan = value;
      at += 1;
    } else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--json") json = true;
    else return { problem: `unknown argument ${arg}` };
  }
  if (plan === null) return { problem: "--plan is required" };
  return { flags: { plan, dryRun, json } };
}

/** How long between writes. `RALPH_TRIAGE_WRITE_SPACING_MS`, default 1500. */
export function writeSpacingMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.RALPH_TRIAGE_WRITE_SPACING_MS?.trim();
  const value = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : 1500;
}

interface Report {
  unit: number;
  outcome: "applied" | "dry-run" | "refused" | "rate-limited" | "reverted" | "failed";
  writes: number;
  skipped: number;
  refusals: string[];
  created: Record<string, number>;
  problem: string | null;
}

const CALL_TIMEOUT_MS = 120_000;

/** `git` and the harness's own CLIs; every `gh` call goes through `tracker/command.ts`. */
const run = (command: "git" | "bun", args: string[]): { ok: boolean; stdout: string; stderr: string } => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: CALL_TIMEOUT_MS,
    // A frontier answer or a plan can pass the 1 MB default, which kills the child.
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error === undefined ? "" : String(result.error)),
  };
};

/** For the reads whose callers, `validatePlan`'s callbacks, cannot await. */
const readGh = (args: string[]): GhRun => ghSync(args, { timeoutMs: CALL_TIMEOUT_MS });

const io: ApplyIo = {
  gh: (args) => gh(args, { timeoutMs: CALL_TIMEOUT_MS }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => new Date().toISOString(),
};

/** The rule file's text at `origin/<baseBranch>`, never the working tree. */
const ruleReader =
  (baseBranch: string) =>
  (path: string): string | null => {
    const shown = run("git", ["show", `origin/${baseBranch}:${path}`]);
    return shown.ok ? shown.stdout : null;
  };

const duplicateReader = (issue: number): DuplicateState => {
  const read = readGh(["issue", "view", String(issue), "--json", "state,stateReason"]);
  if (read.outcome !== "ok") return { state: "unknown" };
  try {
    const parsed = JSON.parse(read.stdout) as { state?: string; stateReason?: string | null };
    if (parsed.state === "OPEN") return { state: "open" };
    // GitHub reports a plain close as `COMPLETED`, and older closes as null,
    // which `gh` also shows for "closed before state reasons existed". Both are
    // a real close; only NOT_PLANNED says nothing was done about it.
    return { state: "closed", completed: parsed.stateReason !== "NOT_PLANNED" };
  } catch {
    return { state: "unknown" };
  }
};

/**
 * One issue's comments in full, past the census's 20-comment tail.
 *
 * The rescue cap and window are counted off `op=unblock` markers that may be
 * months old, and a count read off a truncated tail reads as zero — which fails
 * OPEN into a third rescue. One extra read per unblock op, on the pattern
 * `readStuckReasons` already uses for block records. Null on any fault, which
 * `validate.ts` turns into a refusal.
 */
export const commentReader = (issue: number): IssueComment[] | null => {
  const read = readGh(["issue", "view", String(issue), "--json", "comments"]);
  if (read.outcome !== "ok") return null;
  try {
    return (JSON.parse(read.stdout) as { comments?: IssueComment[] }).comments ?? [];
  } catch {
    return null;
  }
};

/**
 * The repository's labels, or why they could not be read. Never an empty set
 * for a failed read: that would refuse a sound plan, telling the triager that
 * labels the repository has do not exist.
 */
const existingLabels = (): { labels: Set<string> } | { why: string; rateLimited: boolean } => {
  const read = readGh(["label", "list", "--limit", String(REPOSITORY_LABEL_LIMIT), "--json", "name"]);
  if (read.outcome !== "ok") {
    return { why: read.reason ?? "gh label list failed without saying why", rateLimited: read.throttle !== null };
  }
  try {
    const names = (JSON.parse(read.stdout) as { name: unknown }[]).map((label) => label.name);
    if (names.every((name) => typeof name === "string")) return { labels: new Set(names) };
  } catch {
    // Not JSON, or not a list: the same answer as a list of something else.
  }
  return { why: "gh label list returned something that is not a list of labels", rateLimited: false };
};

/**
 * Every label the triager role may apply, plus this loop's own claim triple.
 *
 * `roster` reaches Jav, whose route targets are the routable loops, so it must
 * carry the roles: handing it bare names would read every loop as a coder here
 * while the frontier and preflight read the same file with roles, and the
 * triager would go on applying a label no coder takes.
 */
export function allowedLabelsFor(loop: string, roster: JavRoster): Set<string> {
  const jav = javDifficultyLabels(roster);
  const labels = roleLabels("triager", "why" in jav ? [] : jav.labels);
  return new Set([...labels, `${loop}-wip`, `${loop}-blocked`, `${loop}-done`]);
}

/** The project's difficulty labels, or none when the Jav block will not read. */
const javLabelsOf = (roster: JavRoster): string[] => {
  const jav = javDifficultyLabels(roster);
  return "why" in jav ? [] : jav.labels;
};

const stateFromCensus = (open: readonly CensusIssue[]): Map<number, IssueState> =>
  new Map(
    open.map((issue) => [
      issue.number,
      { body: issue.body, labels: new Set(issue.labels.map((label) => label.name)) },
    ]),
  );

export type FrontierVerdict = "reads" | "unreadable" | "inconclusive";

/**
 * What a `next.ts --dry-run --json` run says about the backlog the apply left.
 *
 * Three answers, not two. A non-zero exit is NOT by itself "the frontier cannot
 * read this": the census is a GitHub read, and a throttled or transiently
 * failing one says nothing about the plan. Reverting on that would undo a
 * correct apply because GitHub was busy — so only a run that got far enough to
 * fail on the BACKLOG counts as `unreadable`.
 */
export function frontierVerdict(result: { ok: boolean; stdout: string; stderr: string }): FrontierVerdict {
  if (result.ok) return "reads";
  const message = `${result.stderr}\n${result.stdout}`;
  if (classifyRateLimit(message) !== null) return "inconclusive";
  // Could not ask the question at all, as opposed to answering it badly.
  if (/could not (read|resolve|reach)|not a git repository|command not found|ENOENT/i.test(message)) {
    return "inconclusive";
  }
  return "unreadable";
}

const frontierReads = (): FrontierVerdict =>
  frontierVerdict(run("bun", [harnessPath("frontier/next.ts"), "--dry-run", "--json"]));

async function main(argv: string[]): Promise<number> {
  const parsedFlags = parseFlags(argv);
  if ("problem" in parsedFlags) {
    console.error(`triage-apply: ${parsedFlags.problem}\n${USAGE}`);
    return EXIT.usage;
  }
  const { flags } = parsedFlags;

  let text: string;
  try {
    text = readFileSync(flags.plan, "utf8");
  } catch (error) {
    console.error(`triage-apply: could not read ${flags.plan}: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT.usage;
  }

  const parsed = parsePlan(text, flags.plan);
  if ("problems" in parsed) return refuse(parsed.problems, 0, flags);
  const plan = parsed.plan;

  const config = loadProjectConfig();
  if (config.tracker.kind !== "github") return applyKeyed(plan, config, config.tracker.scopeLabel, flags);
  const identity = identityOf(config);
  // Names for the plan's own checks, which compare and list them; the roster
  // with its roles for Jav, whose route targets are the routable loops.
  const roster = config.roster.map((entry) => entry.name);
  const { baseBranch } = planLocation();
  const planText = run("git", ["show", `origin/${baseBranch}:${config.plan}`]);
  const fences = parsePlanFences(planText.ok ? planText.stdout : "", identity);

  const census = await readProjectCensus();
  // Asked the way the loops ask, so a plan is judged on the graph they see.
  const { tickets } = frontierOf(census);

  // Read once, so the cap, the simulation and the apply all derive the same
  // native edges (#567).
  const appliedOps = new Set(doneOps(readLedger(ledgerPath(plan.unit))).keys());

  const existing = existingLabels();
  if ("why" in existing) {
    const problem = `the repository's labels could not be read, nothing written: ${existing.why}`;
    return report(
      {
        unit: plan.unit,
        outcome: existing.rateLimited ? "rate-limited" : "failed",
        writes: 0,
        skipped: 0,
        refusals: [],
        created: {},
        problem,
      },
      flags,
      `triage-apply: ${problem}`,
      existing.rateLimited ? EXIT.rateLimited : EXIT.failed,
    );
  }

  const problems = validatePlan({
    plan,
    identity,
    tickets,
    owner: config.owner,
    roster,
    loop: process.env.RALPH_LOOP_NAME?.trim() || null,
    existingLabels: existing.labels,
    allowedLabels: allowedLabelsFor(plan.loop, config.roster),
    // An unreadable Jav block yields no difficulty labels, which costs a
    // rescue only the re-ROUTE route: a re-spec still earns an unblock, and a
    // plan that thinks it re-routed is refused for changing nothing. The
    // alternative — failing the whole apply on a Jav fault — would stop every
    // other kind of plan over a knob a rescue may not even use.
    coders: loopsWithRole("coder", config.roster),
    javLabels: javLabelsOf(config.roster),
    fullComments: commentReader,
    appliedOps,
    fences,
    limits: triageLimits(),
    readRule: ruleReader(baseBranch),
    duplicateTarget: duplicateReader,
  });
  if (problems.length > 0) return refuse(problems, plan.unit, flags);

  const simulation = simulate(census, plan, appliedOps);
  if (!simulation.ok) return refuse(simulation.refusals, plan.unit, flags);

  const steps = orderOps(plan, edgeFactsOf(census, appliedOps));
  if (flags.dryRun) {
    return report(
      { unit: plan.unit, outcome: "dry-run", writes: 0, skipped: 0, refusals: [], created: {}, problem: null },
      flags,
      `triage-apply: #${plan.unit} would make ${steps.length} writes`,
    );
  }

  // Built before the first write, so nothing but the release itself can fail
  // between the plan's writes and the claim coming off.
  const tracker = createTracker(config, { projectId: currentProjectId(projectRoot()) });
  const applied = await applySteps({
    plan,
    steps,
    io,
    ledger: ledgerPath(plan.unit),
    spacingMs: writeSpacingMs(),
    state: stateFromCensus(census.open),
    repoLabels: repoScopeOf(projectRoot())?.repos.map((repo) => repo.label) ?? [],
  });
  const created = Object.fromEntries(applied.created);

  if (applied.outcome !== "applied") {
    return report(
      {
        unit: plan.unit,
        outcome: applied.outcome,
        writes: applied.performed,
        skipped: applied.skipped,
        refusals: [],
        created,
        problem: applied.problem,
      },
      flags,
      `triage-apply: ${applied.problem ?? applied.outcome}`,
      applied.outcome === "rate-limited" ? EXIT.rateLimited : EXIT.failed,
    );
  }

  // The frontier is the acceptance test for the whole apply: the simulation
  // predicted it from the census this run read, and anything that changed since
  // could still make it throw. A backlog no loop can select from is the one
  // outcome worth undoing writes for.
  const verdict = frontierReads();
  if (verdict === "unreadable") {
    const restored = await restoreBodies(applied.beforeImages, { io, spacingMs: writeSpacingMs() });
    return report(
      {
        unit: plan.unit,
        outcome: "reverted",
        writes: applied.performed,
        skipped: applied.skipped,
        refusals: [],
        created,
        problem: `the frontier could not read the result; restored ${restored.restored.length} bodies, ${restored.failed.length} failed`,
      },
      flags,
      "triage-apply: reverted — the frontier could not read the result",
      EXIT.reverted,
    );
  }

  const released = await releaseUnit(tracker, plan, {
    mates: batchMatesOf(plan.unit),
    lead: null,
    releaseLeases: releaseUnitLeases,
    // Owed: the plan's own writes came just before.
    spacing: { ms: writeSpacingMs(), sleep: io.sleep, owed: true },
  });
  const releaseProblems = [
    // Said out loud rather than silently treated as green: the writes stand,
    // but nothing has confirmed the backlog still reads.
    ...(verdict === "inconclusive" ? ["the frontier check could not run; the result is unverified"] : []),
    ...released.problems,
    // Not a failed apply, even when throttled: the plan's writes all landed.
    ...(released.marker.state === "failed"
      ? [`could not leave the triage marker on ${tracker.ref(plan.unit)}: ${messageOf(released.marker.error)}`]
      : []),
  ];

  const problem = releaseProblems.length === 0 ? null : releaseProblems.join("; ");
  const summary = `triage-apply: #${plan.unit} applied — ${applied.performed} writes, ${applied.skipped} already done`;
  return report(
    {
      unit: plan.unit,
      outcome: "applied",
      writes: applied.performed,
      skipped: applied.skipped,
      refusals: [],
      created,
      problem,
    },
    flags,
    problem === null ? summary : `${summary}\n  - ${problem}`,
  );
}

/**
 * A Linear or Jira project's plan: the Slack intake, through the tracker seam.
 *
 * Dispatched before the GitHub census is read at all — a keyed project's
 * tickets are not GitHub issues, and `triage/keyed.ts` reads the one issue the
 * plan names instead.
 */
async function applyKeyed(
  plan: TriagePlan,
  config: ProjectConfig,
  scopeLabel: string | null,
  flags: Flags,
): Promise<number> {
  let tracker: Tracker;
  let result: KeyedApplyResult;
  try {
    tracker = createTracker(config, { projectId: currentProjectId(projectRoot()) });
    result = await applyKeyedPlan(plan, {
      tracker,
      rules: { scopeLabel, apps: config.appLabels ?? null, loop: process.env.RALPH_LOOP_NAME?.trim() || null, autoReady: triageRules(config).autoReady },
      dryRun: flags.dryRun,
      releaseLease: releaseUnitLeases,
      batchMates: batchMatesOf(plan.unit),
      sleep: io.sleep,
      spacingMs: writeSpacingMs(),
    });
  } catch (error) {
    if (!(error instanceof TrackerUnavailableError)) throw error;
    return report(
      { unit: plan.unit, outcome: "failed", writes: 0, skipped: 0, refusals: [], created: {}, problem: error.message },
      flags,
      `triage-apply: the tracker is not connected: ${error.message}`,
      EXIT.unavailable,
    );
  }

  if (result.outcome === "refused") return refuse(result.refusals, plan.unit, flags);
  const body: Report = { unit: plan.unit, ...result, created: {} };
  if (result.outcome === "dry-run") {
    return report(body, flags, `triage-apply: ${tracker.ref(plan.unit)} would make ${result.writes} writes`);
  }
  if (result.outcome !== "applied") {
    return report(
      body,
      flags,
      `triage-apply: ${result.problem ?? result.outcome}`,
      result.outcome === "rate-limited" ? EXIT.rateLimited : EXIT.failed,
    );
  }
  const summary = `triage-apply: ${tracker.ref(plan.unit)} applied — ${result.writes} writes, ${result.skipped} already done`;
  return report(body, flags, result.problem === null ? summary : `${summary}\n  - ${result.problem}`);
}

/** Release every lease of `unit` this run holds, through the CLI. Not a tracker write. */
const releaseUnitLeases = (unit: number): { ok: boolean; stderr: string } =>
  run("bun", [harnessPath("claims/claim-lease.ts"), "release", String(unit), "--unit"]);

/**
 * The other tickets this run's unit claimed, read from the lease store each
 * claim wrote (#282).
 *
 * Empty on any fault — no run or loop in the environment, an unreadable store:
 * the unit's own release still runs, and a mate's lease still lapses on its TTL,
 * where a throw here would leave the marker unwritten (house rule 1).
 */
function batchMatesOf(unit: number): number[] {
  // Read exactly as `claim-lease.ts` reads them, so both name one identity.
  const runId = process.env.RALPH_RUN_ID;
  const loop = process.env.RALPH_LOOP_NAME;
  if (!runId || !loop) return [];
  try {
    return unitLeasesOf(readLeaseStore(leasePathFromGit()), unit, { run: runId, loop })
      .map((lease) => lease.issue)
      .filter((issue) => issue !== unit);
  } catch {
    return [];
  }
}

function refuse(refusals: string[], unit: number, flags: Flags): number {
  return report(
    { unit, outcome: "refused", writes: 0, skipped: 0, refusals, created: {}, problem: null },
    flags,
    ["triage-apply: refused, nothing written", ...refusals.map((line) => `  - ${line}`)].join("\n"),
    EXIT.refused,
  );
}

function report(body: Report, flags: Flags, human: string, code: number = EXIT.ok): number {
  if (flags.json) console.log(JSON.stringify(body, null, 2));
  else if (code === EXIT.ok) console.log(human);
  else console.error(human);
  return code;
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(`triage-apply: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = EXIT.failed;
    });
}

export { main };
