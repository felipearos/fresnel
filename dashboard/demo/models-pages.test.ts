/**
 * The demo's models pages (`models-pages.ts`): the showcase project draws
 * every state each page has a branch for, one context always gives one
 * answer, and the loops named are the roster's.
 *
 * Pure builders over a context, so nothing is spawned and nothing waits.
 */
import { describe, expect, it } from "vitest";

import { LOOP_ROLES, javRoutedRoles, type LoopRole } from "../contracts";
import { LINEUP_SCHEMAS } from "./lineup-rules";
import { DEMO_CLAUDE_EFFORTS, demoJav, demoLineupCatalog, demoModelUpdates, demoUsage } from "./models-pages";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";

const NOW_MS = Date.parse("2026-03-04T15:00:00.000Z");

/** Four coders and one loop of every other role: the fullest roster a project can carry. */
const FULL_ROSTER: { name: string; role: LoopRole }[] = [
  { name: "ada", role: "coder" },
  { name: "bo", role: "coder" },
  { name: "cy", role: "coder" },
  { name: "dee", role: "coder" },
  ...LOOP_ROLES.filter((role) => role !== "coder").map((role) => ({ name: `the-${role}`, role })),
];

const contextOf = (id: string, roster: DemoPageContext["roster"] = FULL_ROSTER, nowMs = NOW_MS): DemoPageContext => ({
  id,
  path: `/home/demo/${id}`,
  repo: `example-org/${id}`,
  baseBranch: "main",
  tracker: { kind: "github", prefix: "#", link: `https://github.com/example-org/${id}/issues/{n}` },
  roster,
  nowMs,
});

const SHOWCASE = contextOf(SHOWCASE_ID);
const OTHERS = ["storefront", "pocket", "ledger-api", "tiny-cli", "acme-shop", "new-docs"];
const REGISTRY = [SHOWCASE_ID, ...OTHERS];

/** Every answer the module gives for one project, as the router would serialize them. */
const everything = (context: DemoPageContext) => ({
  usage: demoUsage(context, REGISTRY),
  jav: demoJav(context),
});

describe("the showcase's routing", () => {
  const jav = demoJav(SHOWCASE);
  const coders = SHOWCASE.roster.filter((entry) => javRoutedRoles.includes(entry.role)).map((entry) => entry.name);

  it("is on, lists only the loops that take frontier work, and reserves each loop's labels", () => {
    expect(jav.config.enabled).toBe(true);
    expect(jav.own).toBe(true);
    expect(jav.loops).toEqual(coders);
    for (const { name } of SHOWCASE.roster) expect(jav.reserved).toContain(`${name}-wip`);
    for (const label of jav.config.labels) expect(jav.reserved).not.toContain(label);
  });

  it("has every kind of route: several labels, a shared label, the default, a fallback, a stranded label", () => {
    const { routes, labels } = jav.config;
    expect(routes.default?.length).toBeGreaterThanOrEqual(1);
    expect(coders.some((loop) => (routes[loop]?.length ?? 0) > 1)).toBe(true);
    expect(coders.some((loop) => routes[loop]?.length === 1)).toBe(true);
    expect(coders.some((loop) => routes[loop] === undefined)).toBe(true);
    expect(labels.some((label) => coders.filter((loop) => routes[loop]?.includes(label)).length > 1)).toBe(true);
    const taken = new Set(coders.flatMap((loop) => routes[loop] ?? routes.default ?? []));
    expect(labels.some((label) => !taken.has(label))).toBe(true);
  });

  it("carries the harness's refusals: a stranger, a loop that takes no frontier work, a stranded label", () => {
    expect(jav.problems.some((problem) => problem.includes("is not a loop"))).toBe(true);
    expect(jav.problems.some((problem) => problem.includes("never takes frontier work"))).toBe(true);
    expect(jav.problems.some((problem) => problem.startsWith("no loop takes"))).toBe(true);
  });
});

describe("the showcase's usage", () => {
  const usage = demoUsage(SHOWCASE, REGISTRY);
  const plan = usage.account?.plan ?? null;
  const bars = usage.usagebar;

  it("is at its plan limit, with a reset still ahead", () => {
    expect(plan?.status).toBe("rejected");
    expect(plan?.fiveHour?.utilization).toBe(1);
    expect(Date.parse(plan?.fiveHour?.resetsAt ?? "")).toBeGreaterThan(NOW_MS);
    expect(plan?.windowsAt).not.toBe(plan?.at);
  });

  it("reads several providers: far from, near, at and past a limit, stale, failed and empty", () => {
    if (bars?.state !== "read") throw new Error("the showcase's UsageBar reading is not read");
    const windows = bars.providers.flatMap((provider) => provider.windows);
    expect(bars.providers.length).toBeGreaterThanOrEqual(5);
    expect(windows.some((window) => window.usedPercent < 50)).toBe(true);
    expect(windows.some((window) => window.usedPercent >= 75 && window.usedPercent < 90)).toBe(true);
    expect(windows.some((window) => window.usedPercent >= 90 && window.usedPercent < 100)).toBe(true);
    expect(windows.some((window) => window.usedPercent === 100 && window.resetsAt !== null && Date.parse(window.resetsAt) > NOW_MS)).toBe(true);
    expect(windows.some((window) => window.usedPercent > 100)).toBe(true);
    expect(windows.some((window) => window.resetsAt !== null && Date.parse(window.resetsAt) <= NOW_MS)).toBe(true);
    expect(windows.some((window) => window.resetsAt === null && window.resetDescription !== null)).toBe(true);
    expect(windows.some((window) => window.pace !== null)).toBe(true);
    expect(bars.providers.some((provider) => provider.stale && provider.error !== null && provider.windows.length > 0)).toBe(true);
    expect(bars.providers.some((provider) => provider.error !== null && provider.windows.length === 0)).toBe(true);
    expect(bars.providers.some((provider) => provider.error === null && provider.windows.length === 0)).toBe(true);
  });

  it("books priced and unpriced models from every runner", () => {
    const models = usage.models.map((entry) => entry.model);
    expect(models.some((model) => model.startsWith("claude-"))).toBe(true);
    expect(models.some((model) => model.startsWith("codex/"))).toBe(true);
    expect(models.some((model) => model.startsWith("opencode-go/"))).toBe(true);
    expect(usage.models.some((entry) => entry.costUsd === null)).toBe(true);
    expect(usage.models.some((entry) => entry.costUsd !== null && entry.costUsd > 0)).toBe(true);
  });

  it("has a loop with no usage yet beside loops that ran", () => {
    expect(usage.loops.some((loop) => loop.runs === 0 && loop.costUsd === 0 && loop.models.length === 0)).toBe(true);
    expect(usage.loops.filter((loop) => loop.runs > 0).length).toBeGreaterThanOrEqual(2);
    expect(usage.loops.some((loop) => loop.unpricedTokens > 0)).toBe(true);
    expect(usage.loops.some((loop) => loop.runs > 0 && loop.unpricedTokens === 0)).toBe(true);
  });

  it("charts ninety days with gaps, ending today, and sums its tiles from them", () => {
    expect(usage.daily.length).toBeGreaterThanOrEqual(60);
    expect(usage.daily.length).toBeLessThan(90);
    const dates = usage.daily.map((day) => day.date);
    expect([...dates].sort()).toEqual(dates);
    expect(new Set(dates).size).toBe(dates.length);
    const charted = usage.daily.reduce((sum, day) => sum + day.models.reduce((cost, model) => cost + (model.costUsd ?? 0), 0), 0);
    expect(usage.spend.total).toBeCloseTo(charted, 1);
    expect(usage.spend.last5h).toBeLessThanOrEqual(usage.spend.last24h);
    expect(usage.spend.last24h).toBeLessThanOrEqual(usage.spend.last7d);
    expect(usage.spend.last7d).toBeLessThanOrEqual(usage.spend.total);
    expect(usage.loops.reduce((sum, loop) => sum + loop.costUsd, 0)).toBeCloseTo(usage.spend.total, 0);
  });

  it("lists more tasks than the table opens with, covering every odd case, newest first", () => {
    const { tasks } = usage;
    expect(tasks.length).toBeGreaterThan(8);
    expect(tasks.some((task) => task.unreported)).toBe(true);
    expect(tasks.some((task) => task.issue === null)).toBe(true);
    expect(tasks.some((task) => task.costUsd === 0)).toBe(true);
    expect(tasks.some((task) => task.costUsd > 0 && task.costUsd < 0.01)).toBe(true);
    expect(tasks.some((task) => task.unpricedTokens > 0)).toBe(true);
    expect(tasks.some((task) => task.iterations > 1)).toBe(true);
    const stages = new Set(tasks.flatMap((task) => task.stages.map((stage) => stage.stage)));
    for (const stage of ["orchestrator", "executor", "mapper", "review.standards", "review.spec", "review.correctness", "code-context"]) {
      expect(stages, stage).toContain(stage);
    }
    const lastAt = tasks.map((task) => Date.parse(task.lastAt));
    expect([...lastAt].sort((left, right) => right - left)).toEqual(lastAt);
    for (const task of tasks) expect(Date.parse(task.firstAt)).toBeLessThan(Date.parse(task.lastAt));
  });

  it("reads the account across the registry, flags the project it could not read, and prices the machine", () => {
    expect(usage.account?.projects).toEqual(REGISTRY);
    expect(usage.account?.unread.length).toBe(1);
    expect(usage.account?.projectSpend.length).toBe(REGISTRY.length - 1);
    expect(usage.account?.spend.total).toBeGreaterThan(usage.spend.total);
    expect(usage.machineSpend?.state).toBe("read");
  });
});

describe("the other projects", () => {
  const reports = OTHERS.map((id) => ({ id, context: contextOf(id) })).map(({ id, context }) => ({ id, ...everything(context) }));

  it("differ from the showcase and from each other", () => {
    const showcase = JSON.stringify(everything(SHOWCASE));
    const seen = new Set(reports.map((report) => JSON.stringify({ ...report, id: null })));
    expect(seen.size).toBe(reports.length);
    expect(seen).not.toContain(showcase);
    for (const key of ["usage", "jav"] as const) {
      expect(new Set(reports.map((report) => JSON.stringify(report[key]))).size, key).toBe(reports.length);
    }
  });

  it("are mostly healthy: no routing problem, a smaller task list", () => {
    for (const report of reports) {
      expect(report.jav.problems, report.id).toEqual([]);
      expect(report.usage.tasks.length, report.id).toBeLessThan(demoUsage(SHOWCASE).tasks.length);
    }
  });

  it("cover between them routing on and off, and more than one plan and reading state", () => {
    expect(new Set(reports.map((report) => report.jav.config.enabled))).toEqual(new Set([true, false]));
    expect(new Set(reports.map((report) => report.usage.account?.plan?.status ?? "none")).size).toBeGreaterThanOrEqual(2);
    expect(new Set(reports.map((report) => report.usage.usagebar?.state)).size).toBeGreaterThanOrEqual(2);
    expect(new Set(reports.map((report) => report.usage.machineSpend?.state)).size).toBeGreaterThanOrEqual(2);
  });
});

describe("every project's answers", () => {
  const contexts = [SHOWCASE, ...OTHERS.map((id) => contextOf(id)), contextOf("solo", [{ name: "ralph", role: "coder" }]), contextOf("empty", [])];

  it("are the same for the same context", () => {
    for (const context of contexts) {
      expect(JSON.stringify(everything(context)), context.id).toBe(JSON.stringify(everything({ ...context, roster: [...context.roster] })));
    }
  });

  it("differ between two project ids on the same roster and clock", () => {
    const [left, right] = [everything(contextOf("storefront")), everything(contextOf("pocket"))];
    expect(JSON.stringify(left.usage)).not.toBe(JSON.stringify(right.usage));
    expect(JSON.stringify(left.jav)).not.toBe(JSON.stringify(right.jav));
  });

  it("give every roster loop a usage row, and name no other loop", () => {
    for (const context of contexts) {
      const names = context.roster.map((entry) => entry.name);
      const usage = demoUsage(context, REGISTRY);
      expect(usage.loops.map((loop) => loop.loop), context.id).toEqual(names);
      for (const task of usage.tasks) expect(names, context.id).toContain(task.loop);
      if (usage.plan !== null) expect(names, context.id).toContain(usage.plan.loop);
      const jav = demoJav(context);
      for (const loop of jav.loops) expect(names, context.id).toContain(loop);
      if (jav.problems.length === 0) for (const loop of Object.keys(jav.config.routes)) expect(["default", ...names]).toContain(loop);
    }
  });

  it("stamp everything from the context's clock: nothing generated after it but a reset", () => {
    for (const context of contexts) {
      for (const nowMs of [NOW_MS, NOW_MS + 400 * 86_400_000]) {
        const usage = demoUsage({ ...context, nowMs }, REGISTRY);
        expect(Date.parse(usage.generatedAt)).toBe(nowMs);
        for (const task of usage.tasks) expect(Date.parse(task.lastAt)).toBeLessThanOrEqual(nowMs);
        if (usage.plan !== null) expect(Date.parse(usage.plan.at)).toBeLessThanOrEqual(nowMs);
      }
    }
  });

  it("name only the demo host, fictional accounts, and no emoji", () => {
    // Pictographs and the selectors that turn a plain symbol into one.
    const emoji = /\p{Extended_Pictographic}|\u{FE0F}|[\u{1F1E6}-\u{1F1FF}]/u;
    for (const context of contexts) {
      const text = JSON.stringify(everything(context));
      expect(emoji.test(text), context.id).toBe(false);
      for (const path of text.match(/\/home\/[a-z0-9_-]+/g) ?? []) expect(path).toBe("/home/demo");
      for (const address of text.match(/[\w.+-]+@[\w-]+\.[a-z.]+/g) ?? []) expect(address).toMatch(/@example\.org$/);
    }
  });
});

describe("the lineup editor's catalogue and model updates (#106)", () => {
  const schema = LINEUP_SCHEMAS.coder;

  it("lists every runner the lineup rules know, each available with models the demo's validation accepts", () => {
    const catalog = demoLineupCatalog(NOW_MS);
    expect(catalog.fetchedAt).toBe(new Date(NOW_MS).toISOString());
    expect(Object.keys(catalog.runners).sort()).toEqual([...schema.runners].sort());
    for (const runner of schema.runners) {
      const entry = catalog.runners[runner]!;
      expect(entry).toMatchObject({ available: true, reason: null });
      expect(entry.source).toContain("demo");
      expect(entry.version).toEqual(expect.any(String));
      expect(entry.models.length).toBeGreaterThan(0);
      for (const { id } of entry.models) {
        expect(id).toMatch(new RegExp(schema.modelId.pattern));
        const prefix = schema.modelId.providerPrefix[runner];
        if (runner === "claude") expect(id.startsWith(schema.claudeIdPrefix ?? "claude-") || schema.aliases.includes(id)).toBe(true);
        if (prefix === "required") expect(id).toContain("/");
        if (prefix === "forbidden") expect(id).not.toContain("/");
      }
    }
    // Every alias the rules accept is offered, resolving where the rules say, and so is its target id.
    const claude = catalog.runners.claude!;
    expect(claude.aliases).toEqual(schema.aliasTargets);
    const ids = claude.models.map((model) => model.id);
    for (const [alias, target] of Object.entries(schema.aliasTargets)) expect(ids).toEqual(expect.arrayContaining([alias, target]));
    expect(claude.models.find((model) => model.id === "claude-fable-5-2")?.label).toBe("Fable 5.2");
  });

  it("offers Claude every effort the live catalogue can, xhigh and max among them, on each model that takes one", () => {
    const claude = demoLineupCatalog(NOW_MS).runners.claude!;
    expect(claude.efforts).toEqual([...DEMO_CLAUDE_EFFORTS]);
    expect(claude.efforts).toEqual(expect.arrayContaining(["xhigh", "max"]));
    // Claude is a runner the rules pass an effort to, so the editor's effort field is live for it.
    expect(Object.values(schema.effortRunnersFor ?? {}).some((runners) => runners.includes("claude"))).toBe(true);
    for (const model of claude.models.filter((entry) => entry.id.startsWith(schema.claudeIdPrefix ?? "claude-"))) {
      expect(model.efforts, model.id).toEqual([...DEMO_CLAUDE_EFFORTS]);
    }
  });

  it("names the demo's lineup root and lists no agent, as every block is on the latest model", () => {
    const updates = demoModelUpdates("/home/demo/ralph", "tiny-cli");
    expect(updates).toMatchObject({ root: "/home/demo/ralph", project: "tiny-cli", agents: [] });
    expect(updates.latest).toEqual(schema.aliasTargets);
  });
});
