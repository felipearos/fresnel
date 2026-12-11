/**
 * The demo's usage and Jav pages, so the pages that say what the factory
 * costs and how its tickets are routed have something to show in the
 * browser-only demo. Fixed facts laid out beside the demo clock, never a
 * simulation: nothing here is read from a log or a harness, and every write
 * to `/api/jav*` is refused with `NotInDemo`. (The lineup editor is
 * `lineup-routes.ts`'s, over `lineup.ts`.)
 *
 * The showcase project carries every state each page can draw; every other
 * project gets a smaller, mostly healthy set picked by `variantOf`, so the
 * projects differ without a random draw.
 *
 * Shaped like the live answers: `usage.ts` for `/api/usage` and
 * `jav.ts --json` for `/api/jav`. Model ids and runner names are the ones
 * `models/models.json` and the harness catalogues use.
 *
 * Also the lineup editor's catalogue and model updates (`/api/lineup/catalog`,
 * `/api/lineup/updates`, #106), over the ids the demo lineup uses.
 *
 * Browser-safe: values from `../contracts`, `./page-context` and
 * `./lineup-rules` only (and erased types from `../../lineup/contracts`).
 */
import {
  javRoutedRoles,
  type AccountUsageView,
  type DailySpendView,
  type JavConfigView,
  type JavView,
  type LoopRole,
  type LoopSpendView,
  type MachineSpendView,
  type ModelSpendView,
  type PlanUsageView,
  type ProjectUsageReport,
  type SpendWindows,
  type TaskCostView,
  type TokenTotals,
  type UsageBarProviderView,
  type UsageBarView,
  type UsageBarWindowView,
} from "../contracts";
import type { HarnessCatalogView, ModelUpdatesView, RunnerCatalogView } from "../../lineup/contracts";
import { LINEUP_SCHEMAS } from "./lineup-rules";
import { SHOWCASE_ID, agoOf, variantOf, type DemoPageContext } from "./page-context";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The harness checkout on the demo host: where `models.json` and `jav.json` would live. */
const HARNESS_ROOT = "/home/demo/fresnel";

const isShowcase = (context: DemoPageContext): boolean => context.id === SHOWCASE_ID;

/** A stamp `aheadMs` after the request's instant: a limit's reset is the one fact that lies ahead. */
const aheadOf = (context: DemoPageContext, aheadMs: number): string => agoOf(context, -aheadMs);

/**
 * `variantOf` drawn through a large prime first. Asked for a small modulus
 * directly, its hash keeps only its low bits, and two project ids that agree
 * there get the same answer for every salt: the projects would pair up.
 */
const pick = (context: DemoPageContext, salt: string, modulo: number): number => variantOf(context, salt, 9_973) % modulo;

const cents = (value: number): number => Math.round(value * 100) / 100;
/** To a tenth of a cent's tenth: fine enough that a sub-cent cost survives. */
const milli = (value: number): number => Math.round(value * 10_000) / 10_000;

/** The roles whose loops write code, and so delegate to a harness that reports no cost. */
const DELEGATING_ROLES: readonly LoopRole[] = ["coder", "ci-doctor", "pr-medic"];

/* -------------------------------------------------------------------- jav */

const EASY = "difficulty:easy";
const MEDIUM = "difficulty:medium";
const HARD = "difficulty:hard";

/** Labels the loops already use for something else, which a difficulty label may not be. */
const FILING_LABELS = ["ready-for-agent", "spec", "ci-health", "bug", "priority:urgent", "learning-fix"];

/**
 * `GET /api/jav`: the project's difficulty routing.
 *
 * The showcase has it on with every kind of route: a loop with several labels,
 * two loops sharing one, the `default` route the rest fall back to, a label
 * nobody takes, and two routes the harness refuses. The others are spread over
 * never set up, on by the shared default, on and specialised, and switched off
 * with its labels kept.
 */
export function demoJav(context: DemoPageContext): JavView {
  const loops = context.roster.filter((entry) => javRoutedRoles.includes(entry.role)).map((entry) => entry.name);
  const base = {
    path: `${HARNESS_ROOT}/jav.json`,
    project: context.id,
    loops,
    reserved: [...FILING_LABELS, ...context.roster.flatMap(({ name }) => [`${name}-wip`, `${name}-blocked`, `${name}-done`])],
  };
  const offer = loops.length === 0 ? "default" : `${loops.join(", ")}, or default`;

  if (isShowcase(context)) {
    const research = "difficulty:research";
    const stranger = "rex";
    const support = context.roster.find((entry) => !javRoutedRoles.includes(entry.role));
    const routes: Record<string, string[]> = { default: [EASY, MEDIUM] };
    if (loops[0] !== undefined) routes[loops[0]] = [MEDIUM, HARD];
    if (loops[1] !== undefined) routes[loops[1]] = [EASY];
    if (loops[2] !== undefined) routes[loops[2]] = [EASY, MEDIUM, HARD];
    // Two refused targets: a name nobody knows, and a loop whose role takes no frontier work.
    routes[stranger] = [HARD];
    if (support !== undefined) routes[support.name] = [EASY];
    // Without a coder routed to it, the hard label is stranded beside the research one.
    const stranded = loops.length === 0 ? [HARD, research] : [research];
    return {
      ...base,
      exists: true,
      own: true,
      config: { enabled: true, labels: [EASY, MEDIUM, HARD, research], routes },
      problems: [
        `'${stranger}' is not a loop (${offer})`,
        ...(support === undefined ? [] : [`'${support.name}' is a ${support.role}, which never takes frontier work; route targets are ${offer}`]),
        ...stranded.map((label) => `no loop takes '${label}', so its tickets would never be picked`),
      ],
    };
  }

  const starter: JavConfigView = { enabled: true, labels: [EASY, MEDIUM, HARD], routes: { default: [EASY, MEDIUM, HARD] } };
  const specialised: Record<string, string[]> = { default: [EASY, MEDIUM] };
  // The first coder is the one trusted with the hard tickets; with one coder it takes them all.
  if (loops[0] !== undefined) specialised[loops[0]] = loops.length === 1 ? [EASY, MEDIUM, HARD] : [MEDIUM, HARD];
  const variant = loops.length === 0 ? 0 : pick(context, "jav", 4);
  // Never set up: no file, and the page opens on the starter offer.
  if (variant === 0) return { ...base, exists: false, own: false, config: { enabled: false, labels: [], routes: {} }, problems: [] };
  // On through the harness's shared block: a save would give the project its own.
  if (variant === 1) return { ...base, exists: true, own: false, config: starter, problems: [] };
  return {
    ...base,
    exists: true,
    own: true,
    // The last variant switched it off and kept the routing for when it comes back.
    config: { enabled: variant === 2, labels: [EASY, MEDIUM, HARD], routes: specialised },
    problems: [],
  };
}

/* ------------------------------------------------------------------ usage */

/** Token columns in the proportions a loop's iteration really has: mostly cache reads. */
const tokensOf = (output: number): TokenTotals => ({
  input: Math.round(output / 30),
  output,
  cacheRead: output * 140,
  cacheWrite: output * 3,
});

const allTokens = (tokens: TokenTotals): number => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

/** A model's share of a day at full level: dollars, or null for a harness that reports no cost, and output tokens. */
type MixEntry = readonly [model: string, costUsd: number | null, output: number];

const CLAUDE_MIX: readonly MixEntry[] = [
  ["claude-opus-5-5", 22, 160_000],
  ["claude-sonnet-5-5", 6.5, 70_000],
];
const OPENCODE_MIX: MixEntry = ["opencode-go/deepseek-v4-flash", null, 30_000];
const CODEX_MIX: MixEntry = ["codex/gpt-6-luna", null, 52_000];

/** Which runners a project's loops booked: everything on the showcase, one of three benches elsewhere. */
function mixOf(context: DemoPageContext): readonly MixEntry[] {
  if (isShowcase(context)) return [...CLAUDE_MIX, ["claude-haiku-5-5", 0.4, 12_000], OPENCODE_MIX, CODEX_MIX, ["opencode-go/glm-5.3", null, 9_000]];
  return [[...CLAUDE_MIX, CODEX_MIX], [...CLAUDE_MIX, OPENCODE_MIX], CLAUDE_MIX][pick(context, "usage-mix", 3)]!;
}

/**
 * The calendar date of an instant, `YYYY-MM-DD`, in the zone the page runs
 * in: the Spend panel buckets by the reader's own day, and in the demo the
 * reader's browser is the host.
 */
function localDay(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** One charted day and how many days back it is, so the trailing windows can be summed from the same series. */
interface DayPoint {
  back: number;
  day: DailySpendView;
}

/**
 * `days` of daily spend ending today: a weekday rhythm, quiet weekends, a
 * slower start and the odd day with nothing at all. Today is always present,
 * so the "today" range is never empty.
 */
function dailySeries(context: DemoPageContext, days: number, scale: number, mix: readonly MixEntry[], salt: string): DayPoint[] {
  const phase = pick(context, salt, 11);
  const points: DayPoint[] = [];
  for (let back = days - 1; back >= 0; back -= 1) {
    if (back > 0 && (back + phase) % 11 === 7) continue;
    const ms = context.nowMs - back * DAY;
    const weekend = new Date(ms).getDay() % 6 === 0;
    const wave = 0.55 + 0.45 * Math.sin((back + phase) / 6) + (weekend ? -0.4 : 0.15);
    const ramp = back > days * 0.66 ? 0.5 : 1;
    const level = Math.max(0.08, wave * ramp) * scale;
    points.push({
      back,
      day: {
        date: localDay(ms),
        models: mix.map(([model, costUsd, output]): ModelSpendView => ({
          model,
          costUsd: costUsd === null ? null : cents(costUsd * level),
          tokens: tokensOf(Math.round(output * level)),
        })),
      },
    });
  }
  return points;
}

const dayCost = (day: DailySpendView): number => day.models.reduce((sum, model) => sum + (model.costUsd ?? 0), 0);

/** The trailing windows, summed from the charted days so the tiles and the chart cannot disagree. */
function windowsOf(points: readonly DayPoint[]): SpendWindows {
  const within = (days: number) => points.filter((point) => point.back < days).reduce((sum, point) => sum + dayCost(point.day), 0);
  const today = within(1);
  const yesterday = within(2) - today;
  return {
    last5h: cents(today * 0.3),
    last24h: cents(today + yesterday * 0.55),
    last7d: cents(within(7)),
    total: cents(within(Number.POSITIVE_INFINITY)),
  };
}

/** Every model's spend over the last `days` days, in the mix's order. */
function modelsOver(points: readonly DayPoint[], days: number): ModelSpendView[] {
  const totals = new Map<string, ModelSpendView>();
  for (const point of points) {
    if (point.back >= days) continue;
    for (const entry of point.day.models) {
      const tally = totals.get(entry.model) ?? { model: entry.model, costUsd: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
      if (entry.costUsd !== null) tally.costUsd = cents((tally.costUsd ?? 0) + entry.costUsd);
      for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const) tally.tokens[field] += entry.tokens[field];
      totals.set(entry.model, tally);
    }
  }
  return [...totals.values()];
}

/** How much of the project's spend a loop of each role books: coders carry it. */
const ROLE_WEIGHT: Record<LoopRole, number> = {
  coder: 1,
  "pr-medic": 0.25,
  "ci-doctor": 0.2,
  triager: 0.12,
  verifier: 0.1,
  clerk: 0.08,
  sentinel: 0.05,
  reviewer: 0.05,
};

/** The loop that has booked nothing yet, if the project has one: it was added after the last run. */
function idleLoopOf(context: DemoPageContext): string | null {
  const coders = context.roster.filter((entry) => entry.role === "coder");
  if (isShowcase(context)) {
    // The newest coder when there is one to spare, else the last loop on the roster.
    if (coders.length > 1) return coders[coders.length - 1]!.name;
    return context.roster.length > 1 ? context.roster[context.roster.length - 1]!.name : null;
  }
  return coders.length > 2 && pick(context, "usage-idle-kind", 3) === 0 ? coders[coders.length - 1]!.name : null;
}

/** One row per roster loop, the project's totals shared out by role. */
function loopSpend(context: DemoPageContext, spend: SpendWindows, mix: readonly MixEntry[]): LoopSpendView[] {
  const idle = idleLoopOf(context);
  let coderRank = 0;
  const weights = context.roster.map((entry) => {
    if (entry.name === idle) return 0;
    // Each later coder a little lighter, so no two rows read the same.
    if (entry.role === "coder") return Math.max(0.4, 1 - 0.14 * coderRank++);
    return ROLE_WEIGHT[entry.role];
  });
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  const pricedRate = mix.reduce((sum, [, costUsd]) => sum + (costUsd ?? 0), 0);
  return context.roster.map((entry, index): LoopSpendView => {
    const share = whole === 0 ? 0 : weights[index]! / whole;
    const costUsd = cents(spend.total * share);
    if (share === 0) return { loop: entry.name, costUsd: 0, last7d: 0, runs: 0, unpricedTokens: 0, models: [] };
    // Only a loop that writes code delegates to a harness that reports no cost.
    const delegates = DELEGATING_ROLES.includes(entry.role);
    const models = mix.flatMap(([model, rate, output]): ModelSpendView[] => {
      if (rate === null) return delegates ? [{ model, costUsd: null, tokens: tokensOf(Math.round((costUsd / pricedRate) * output)) }] : [];
      const modelCost = cents((costUsd * rate) / pricedRate);
      return [{ model, costUsd: modelCost, tokens: tokensOf(Math.round((costUsd / pricedRate) * output)) }];
    });
    return {
      loop: entry.name,
      costUsd,
      last7d: cents(spend.last7d * share),
      runs: Math.round(costUsd / 3.4) + 1,
      unpricedTokens: models.filter((model) => model.costUsd === null).reduce((sum, model) => sum + allTokens(model.tokens), 0),
      models,
    };
  });
}

/** What one task's fixture says: who ran it, how long ago, what each stage cost, and what was odd about it. */
interface TaskFixture {
  /** Index into the loops that have run anything, wrapped. */
  loop: number;
  /** Offset from the project's first demo issue; null for runs no ledger label names an issue for. */
  issue: number | null;
  agoHours: number;
  stages: [stage: string, costUsd: number][];
  iterations?: number;
  /** Output tokens booked on a harness that reports no cost. */
  unpriced?: number;
  unreported?: boolean;
}

/**
 * Every case the task table draws: a task still waiting on its cost, unpriced
 * delegate tokens, a run that cost nothing, a sub-cent one, runs with no
 * issue, and more rows than the table shows before "Show all".
 */
const SHOWCASE_TASKS: readonly TaskFixture[] = [
  { loop: 0, issue: 40, agoHours: 0.03, stages: [["executor", 5.29], ["review.spec", 1.86]], iterations: 2, unpriced: 61_000, unreported: true },
  { loop: 1, issue: 37, agoHours: 0.4, stages: [["orchestrator", 14.1], ["executor", 4.62]], iterations: 3 },
  {
    loop: 2,
    issue: 35,
    agoHours: 1.1,
    stages: [["orchestrator", 31.8], ["executor", 8.9], ["mapper", 1.4], ["review.standards", 2.2], ["review.spec", 2.6], ["review.correctness", 6.3]],
    iterations: 5,
    unpriced: 14_000,
  },
  { loop: 3, issue: 34, agoHours: 3.5, stages: [["orchestrator", 2.1], ["code-context", 0.74]] },
  { loop: 0, issue: 31, agoHours: 9, stages: [["orchestrator", 6.4], ["executor", 0.92], ["review.correctness", 3.1]], iterations: 2 },
  { loop: 1, issue: null, agoHours: 14, stages: [["orchestrator", 0.62]] },
  { loop: 2, issue: 28, agoHours: 26, stages: [["orchestrator", 8.4], ["executor", 1.4]] },
  { loop: 4, issue: 27, agoHours: 31, stages: [["executor", 0.004]] },
  { loop: 0, issue: 22, agoHours: 52, stages: [["orchestrator", 0]], unpriced: 4_000 },
  { loop: 1, issue: 19, agoHours: 70, stages: [["orchestrator", 11.7], ["executor", 3.3], ["review.standards", 1.1]], iterations: 4 },
  { loop: 3, issue: 12, agoHours: 122, stages: [["orchestrator", 19.4], ["mapper", 0.8], ["review.spec", 2.9]], iterations: 2, unpriced: 220_000 },
  { loop: 2, issue: null, agoHours: 160, stages: [["orchestrator", 0.31], ["mapper", 0.09]] },
];

const QUIET_TASKS: readonly TaskFixture[] = [
  { loop: 0, issue: 14, agoHours: 0.6, stages: [["orchestrator", 9.8], ["executor", 2.4], ["review.spec", 1.2]], iterations: 2 },
  { loop: 1, issue: 12, agoHours: 5, stages: [["orchestrator", 6.1], ["executor", 1.1]], unpriced: 38_000 },
  { loop: 0, issue: 9, agoHours: 23, stages: [["orchestrator", 12.3], ["executor", 3.7], ["review.correctness", 2.2]], iterations: 3 },
  { loop: 2, issue: 7, agoHours: 49, stages: [["orchestrator", 4.4]] },
];

function tasksOf(context: DemoPageContext, busy: readonly string[], mix: readonly MixEntry[]): TaskCostView[] {
  if (busy.length === 0) return [];
  const firstIssue = 100 + pick(context, "usage-issue", 700);
  const unpricedModel = mix.find(([, costUsd]) => costUsd === null)?.[0] ?? null;
  const fixtures = isShowcase(context) ? SHOWCASE_TASKS : QUIET_TASKS.slice(0, 3 + pick(context, "usage-tasks", 2));
  return fixtures.map((fixture): TaskCostView => {
    // Not rounded to cents: a sub-cent task is one of the cases the table words differently.
    const costUsd = milli(fixture.stages.reduce((sum, [, cost]) => sum + cost, 0));
    // A harness that reports no cost can only have booked tokens where the project runs one.
    const unpriced = unpricedModel === null ? 0 : (fixture.unpriced ?? 0);
    const models: ModelSpendView[] = [
      { model: "claude-opus-5-5", costUsd: milli(costUsd * 0.8), tokens: tokensOf(Math.round(costUsd * 6_000)) },
      { model: "claude-sonnet-5-5", costUsd: milli(costUsd * 0.2), tokens: tokensOf(Math.round(costUsd * 2_500)) },
      ...(unpriced === 0 || unpricedModel === null ? [] : [{ model: unpricedModel, costUsd: null, tokens: tokensOf(unpriced) }]),
    ];
    return {
      loop: busy[fixture.loop % busy.length]!,
      issue: fixture.issue === null ? null : firstIssue + fixture.issue,
      costUsd,
      runs: fixture.stages.length,
      iterations: fixture.iterations ?? 1,
      unpricedTokens: unpriced === 0 ? 0 : allTokens(tokensOf(unpriced)),
      unreported: fixture.unreported ?? false,
      firstAt: agoOf(context, (fixture.agoHours + 1.5 * (fixture.iterations ?? 1)) * HOUR),
      lastAt: agoOf(context, fixture.agoHours * HOUR),
      stages: fixture.stages.map(([stage, cost]) => ({ stage, costUsd: cost })),
      models,
    };
  });
}

/** What the newest rate-limit reading said, one per state the plan card draws. */
type PlanMode = "ok" | "warning" | "spent" | "overage" | "lapsed" | "bare" | "none";

function planOf(context: DemoPageContext, mode: PlanMode, loop: string | undefined): PlanUsageView | null {
  if (mode === "none" || loop === undefined) return null;
  const reading = (
    agoSeconds: number,
    status: string,
    limitingWindow: string | null,
    fiveHour: PlanUsageView["fiveHour"],
    sevenDay: PlanUsageView["sevenDay"],
    extra: Partial<PlanUsageView> = {},
  ): PlanUsageView => ({
    at: agoOf(context, agoSeconds * 1_000),
    loop,
    status,
    limitingWindow,
    usingOverage: false,
    windowsAt: agoOf(context, agoSeconds * 1_000),
    fiveHour,
    sevenDay,
    ...extra,
  });
  const live = (utilization: number, resetsInMs: number) => ({ utilization, resetsAt: aheadOf(context, resetsInMs), lapsed: false });
  switch (mode) {
    case "ok":
      return reading(40, "allowed", null, live(0.18, 150 * MINUTE), live(0.34, 3.5 * DAY));
    case "warning":
      return reading(40, "allowed_warning", "seven_day", live(0.42, 134 * MINUTE), live(0.81, 2.2 * DAY));
    case "spent":
      // The limit is gone and comes back in 25 minutes. The refusal itself is
      // a bare status event, so the figures are the reading before it.
      return reading(12, "rejected", "five_hour", live(1, 25 * MINUTE), live(0.93, 1.1 * DAY), { windowsAt: agoOf(context, 4 * MINUTE) });
    case "overage":
      return reading(20, "rejected", "seven_day", live(0.71, 95 * MINUTE), live(1, 1.4 * DAY), { usingOverage: true });
    case "lapsed":
      return reading(8.5 * 3_600, "allowed", null, { utilization: 0.66, resetsAt: agoOf(context, 3.4 * HOUR), lapsed: true }, live(0.52, 2.4 * DAY));
    case "bare":
      // A status event with no window figures at all: the card has a verdict and two empty meters.
      return reading(90, "allowed", null, null, null, { windowsAt: null });
  }
}

const usageWindow = (
  context: DemoPageContext,
  label: string,
  usedPercent: number,
  windowMinutes: number | null,
  resetsInMs: number | null,
  extra: Partial<UsageBarWindowView> = {},
): UsageBarWindowView => ({
  label,
  usedPercent,
  windowMinutes,
  resetsAt: resetsInMs === null ? null : aheadOf(context, resetsInMs),
  resetDescription: null,
  pace: null,
  ...extra,
});

const WEEK_MINUTES = 10_080;

/** The machine's UsageBar reading: the host's providers, each with the limit windows its tray shows. */
function usageBarOf(context: DemoPageContext): UsageBarView {
  const bar = (label: string, used: number, minutes: number | null, resetsInMs: number | null, extra?: Partial<UsageBarWindowView>) =>
    usageWindow(context, label, used, minutes, resetsInMs, extra);
  const provider = (name: string, windows: UsageBarWindowView[], extra: Partial<UsageBarProviderView> = {}): UsageBarProviderView => ({
    provider: name,
    source: "oauth",
    account: "demo@example.org",
    plan: null,
    updatedAt: agoOf(context, MINUTE),
    windows,
    error: null,
    stale: false,
    ...extra,
  });

  if (isShowcase(context)) {
    return {
      state: "read",
      readAt: agoOf(context, 50_000),
      providers: [
        // At its limit: the session window is spent and resets in 25 minutes, the week is nearly gone.
        provider(
          "claude",
          [
            bar("Session (5h)", 100, 300, 25 * MINUTE, { pace: "Ran out | Expected 62% used | Back in 25m" }),
            bar("Weekly", 93, WEEK_MINUTES, 1.1 * DAY, { pace: "Ahead of pace | Expected 84% used | Runs out in 9h" }),
            bar("Sonnet", 12, WEEK_MINUTES, 1.1 * DAY),
          ],
          { plan: "max" },
        ),
        // Far from its limits, on pace.
        provider(
          "codex",
          [
            bar("Session (5h)", 18, 300, 200 * MINUTE, { pace: "On pace | Expected 21% used | Lasts until reset" }),
            bar("Weekly", 41, WEEK_MINUTES, 4.6 * DAY, { pace: "Behind pace | Expected 48% used | Lasts until reset" }),
          ],
          { plan: "pro", account: "ops@example.org", updatedAt: agoOf(context, 90_000) },
        ),
        // Under 75%, yet on pace to run dry days before the reset: the row warns, the bar stays green.
        provider("amp", [bar("Weekly", 58, WEEK_MINUTES, 3.5 * DAY, { pace: "22% in deficit | Expected 36% used | Runs out in 1d 6h" })], {
          plan: "amp free",
          updatedAt: agoOf(context, 2 * MINUTE),
        }),
        // Near a limit, and a window that only says when it resets in words.
        provider("opencodego", [bar("Monthly", 78, 43_200, null, { resetDescription: "on the 1st" }), bar("Daily requests", 76, 1_440, 6.5 * HOUR)], {
          source: "api-key",
          account: "example-org",
          plan: "go",
        }),
        // Past its allowance: a provider that reports overage reads above 100.
        provider("zai", [bar("Tokens (5h)", 112, 300, 48 * MINUTE), bar("Weekly", 64, WEEK_MINUTES, 3 * DAY)], {
          source: "api-key",
          account: "example-org",
          plan: "coding-pro",
        }),
        // Rate limited on its last read: the bars are the last good reading's, greyed.
        provider("copilot", [bar("Premium requests", 55, 43_200, 11 * DAY), bar("Chat", 8, 43_200, 11 * DAY)], {
          plan: "business",
          updatedAt: agoOf(context, 47 * MINUTE),
          error: "GitHub answered 429: rate limited. Trying again in 15 minutes.",
          stale: true,
        }),
        // A window whose reset has passed since the reading was taken.
        provider("cursor", [bar("Included usage", 97, 43_200, -20 * MINUTE)], { plan: "ultra", updatedAt: agoOf(context, 31 * MINUTE) }),
        // Never signed in: an error and no bars.
        provider("gemini", [], { account: null, updatedAt: null, error: "Not signed in. Run `gemini` once to log in." }),
        // Enabled, read, and nothing to meter.
        provider("openrouter", [], { source: "api-key", account: "example-org", plan: "pay-as-you-go" }),
      ],
    };
  }

  const variant = pick(context, "usagebar-view", 5);
  if (variant === 3) return { state: "reading" };
  if (variant === 4) return { state: "unavailable", readAt: agoOf(context, 2 * MINUTE), why: "codexbar is not installed on this host" };
  const session = 14 + pick(context, "usagebar-session", 40);
  const weekly = 22 + pick(context, "usagebar-weekly", 45);
  return {
    state: "read",
    readAt: agoOf(context, 40_000),
    providers: [
      provider(
        "claude",
        [
          bar("Session (5h)", session, 300, (60 + 20 * variant) * MINUTE, { pace: "On pace | Expected 40% used | Lasts until reset" }),
          bar("Weekly", weekly, WEEK_MINUTES, (2 + variant) * DAY),
        ],
        { plan: "max" },
      ),
      provider("codex", [bar("Session (5h)", Math.round(session / 2), 300, 3 * HOUR), bar("Weekly", Math.round(weekly * 0.7), WEEK_MINUTES, 5 * DAY)], {
        plan: "pro",
      }),
    ],
  };
}

/** A stand-in context for another project, so its share of the account is its own and stable. */
const asProject = (context: DemoPageContext, id: string): DemoPageContext => ({ ...context, id });

const scaled = (spend: SpendWindows, by: number): SpendWindows => ({
  last5h: cents(spend.last5h * by),
  last24h: cents(spend.last24h * by),
  last7d: cents(spend.last7d * by),
  total: cents(spend.total * by),
});

/**
 * `GET /api/usage`: the project's spend, the account's plan and the
 * machine's UsageBar reading.
 *
 * `projectIds` is the demo host's registry: the projects the account view
 * reads across. The showcase is at its limit, with a reset 25 minutes out,
 * runs every runner and has a loop that has booked nothing; the others are
 * mostly healthy, each on its own plan state.
 */
export function demoUsage(context: DemoPageContext, projectIds: readonly string[] = [context.id]): ProjectUsageReport {
  const showcase = isShowcase(context);
  const mix = mixOf(context);
  // The showcase has the full ninety days; elsewhere a project may be weeks old.
  const days = showcase ? 90 : [90, 45, 21, 90][pick(context, "usage-age-state", 4)]!;
  const scale = showcase ? 1 : 0.35 + pick(context, "usage-scale", 80) / 100;
  const points = dailySeries(context, days, scale, mix, "usage-phase");
  const spend = windowsOf(points);
  const loops = loopSpend(context, spend, mix);
  const busy = loops.filter((loop) => loop.runs > 0).map((loop) => loop.loop);
  const tasks = tasksOf(context, busy, mix);

  const modes: readonly PlanMode[] = ["lapsed", "ok", "overage", "warning", "bare", "none"];
  const plan = planOf(context, showcase ? "spent" : modes[pick(context, "usage-plan-view", modes.length)]!, busy[0]);

  const registry = projectIds.includes(context.id) ? [...projectIds] : [context.id, ...projectIds];
  // One project's logs unreadable on the showcase, so the reading is flagged as possibly older.
  const unread = showcase ? [{ project: registry.find((id) => id !== context.id) ?? "acme-archive", why: "its logs directory could not be read: permission denied" }] : [];
  const read = registry.filter((id) => !unread.some((entry) => entry.project === id));
  const projectSpend = read.map((id) => ({
    project: id,
    spend: id === context.id ? spend : scaled(spend, 0.3 + pick(asProject(context, id), "account-share", 12) / 10),
  }));
  const sum = (field: keyof SpendWindows) => cents(projectSpend.reduce((total, entry) => total + entry.spend[field], 0));
  const accountSpend: SpendWindows = { last5h: sum("last5h"), last24h: sum("last24h"), last7d: sum("last7d"), total: sum("total") };
  // Every project's days merged: this project's own rhythm at the account's size.
  const accountScale = spend.total === 0 ? scale : (scale * accountSpend.total) / spend.total;
  const account: AccountUsageView = {
    scope: "all-projects",
    plan: plan === null ? null : { ...plan, project: context.id },
    projects: registry,
    unread,
    spend: accountSpend,
    projectSpend,
    daily: dailySeries(context, days, accountScale, mix, "usage-phase").map((point) => point.day),
  };

  // The machine's spend is every session on the host at list prices, so it is larger than the loops' own.
  const machineVariant = showcase ? 0 : pick(context, "usage-machine-kind", 4);
  const machineSpend: MachineSpendView =
    machineVariant === 2
      ? { state: "reading" }
      : machineVariant === 3
        ? { state: "unavailable", readAt: agoOf(context, 6 * MINUTE), why: "codexbar cost timed out after 300s" }
        : { state: "read", readAt: agoOf(context, 9 * MINUTE), daily: dailySeries(context, 90, accountScale * 2.6, [...CLAUDE_MIX, CODEX_MIX], "usage-machine-phase").map((point) => point.day) };

  const runs = loops.reduce((total, loop) => total + loop.runs, 0);
  return {
    generatedAt: agoOf(context, 0),
    plan,
    spend,
    loops,
    tasks,
    models: modelsOver(points, 7),
    daily: points.map((point) => point.day),
    sources: { files: context.roster.length * 6 + points.length, results: runs, ledgerRows: runs * 6 + tasks.length },
    account,
    usagebar: usageBarOf(context),
    machineSpend,
  };
}

/* ---------------------------------------------------------------- lineup */

/**
 * Every Claude alias the demo's lineup rules accept, with the id it resolves
 * to: read from the rules rather than repeated, so the picker offers every
 * family the demo's validation takes and a bumped id moves the catalogue and
 * the updates panel together.
 */
const DEMO_CLAUDE_ALIASES: Readonly<Record<string, string>> = { ...LINEUP_SCHEMAS.coder.aliasTargets };

/** `claude-opus-5-5` → `Opus 5.5`: the label the live catalogue gives an id. */
function claudeLabel(id: string): string {
  const [family = id, ...version] = id.replace(/^claude-/, "").split("-");
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version.join(".")}`.trim();
}

/** The Claude efforts the demo host's catalogue offers, in the live catalogue's order. */
export const DEMO_CLAUDE_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * `GET /api/lineup/catalog`: what each harness on the demo host offers, for
 * every runner the lineup rules know (`LINEUP_SCHEMAS.coder.runners`). Only
 * the ids the demo itself uses, each one the demo's validation accepts: a
 * Claude id or alias, an OpenCode id with its provider, a Codex id without.
 * Pure: the router passes the world's clock, and `?refresh` changes nothing.
 */
export function demoLineupCatalog(nowMs: number): HarnessCatalogView {
  // Every effort the live catalogue offers a Claude model with the xhigh and
  // max capabilities (`harness-catalog.ts`): the demo's lineup rules accept any
  // effort on a stage that takes one, so offering fewer would hide what a demo
  // lineup may already set (the evals' Opus arm runs at xhigh).
  const claudeEfforts = [...DEMO_CLAUDE_EFFORTS];
  const claude: RunnerCatalogView = {
    available: true,
    reason: null,
    source: "demo: baked model catalog",
    version: "2.4.1 (Claude Code)",
    models: [
      ...Object.entries(DEMO_CLAUDE_ALIASES).map(([alias, target]) => ({ id: alias, label: `alias for ${target}` })),
      ...[...new Set(Object.values(DEMO_CLAUDE_ALIASES))].map((id) => ({ id, label: claudeLabel(id), efforts: claudeEfforts })),
    ],
    efforts: claudeEfforts,
    aliases: { ...DEMO_CLAUDE_ALIASES },
  };
  // The ids the usage page books for these harnesses (`OPENCODE_MIX`, `CODEX_MIX`),
  // spelled as models.json names them: Codex's without its `codex/` prefix.
  const opencode: RunnerCatalogView = {
    available: true,
    reason: null,
    source: "demo: opencode models",
    version: "1.9.0",
    models: [{ id: OPENCODE_MIX[0] }, { id: "opencode-go/glm-5.3" }],
    efforts: [],
    aliases: {},
  };
  const codex: RunnerCatalogView = {
    available: true,
    reason: null,
    source: "demo: codex models",
    version: "codex-cli 0.98.0",
    models: [{ id: CODEX_MIX[0].replace(/^codex\//, ""), efforts: ["low", "medium", "high"] }],
    efforts: ["low", "medium", "high"],
    aliases: {},
  };
  return { fetchedAt: new Date(nowMs).toISOString(), runners: { claude, opencode, codex } };
}

/**
 * `GET /api/lineup/updates`: every demo block already runs the latest Claude
 * ids, so no agent is listed. The answer route stays refused in the demo, and
 * an empty list keeps the panel from offering buttons that could not work.
 */
export function demoModelUpdates(root: string, project: string): ModelUpdatesView {
  return {
    root,
    project,
    latest: { ...DEMO_CLAUDE_ALIASES },
    latestSource: "demo: baked model catalog",
    agents: [],
  };
}
