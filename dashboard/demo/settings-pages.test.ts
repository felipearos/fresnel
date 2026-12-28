/**
 * The demo's settings pages (`settings-pages.ts`): the showcase project draws
 * every state the views carry, the other projects differ from each other, and
 * every answer is a pure function of its context: no clock of its own, no
 * stamp ahead of the request, nothing a visitor could mistake for a real
 * repository or person.
 *
 * Pure functions only, so it spawns nothing and needs no `subprocessSuite`.
 */
import { describe, expect, it } from "vitest";

import {
  ADD_STEPS,
  ADD_STEP_STATES,
  CLAUDE_ACCOUNT_NAME_PATTERN,
  CLAUDE_ON_LIMITS,
  CONFIG_CHANGES,
  LOOP_ROLES,
  WORKTREE_USES,
  type ClaudeAccountChoiceView,
  type ClaudeAccountsSource,
  type GateRunState,
  type GateRunStepState,
  type LoopRole,
  type PromptFragmentView,
  type SettingsWorktreeView,
} from "../contracts";
import { SENTINEL_MODES, SENTINEL_RULE_DEFAULTS, SENTINEL_RULE_KEYS } from "../../loop/sentinel-rules";
import { VERIFIER_MODES, VERIFIER_RULE_DEFAULTS } from "../../loop/verifier-rules";
import { gateRunAllSummary, keepPolling } from "../ui/gate-run-model";
import { parseGuide, substituteGuide } from "../ui/guide-model";
import { labelsPage } from "../ui/labels-model";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";
import {
  DEMO_ADD_CYCLE_MS,
  DEMO_GATE_CYCLE_MS,
  demoAddProgress,
  demoAgentGuide,
  demoClaudeAccounts,
  demoGateRun,
  demoLabels,
  demoSentinel,
  demoRepository,
  demoSettings,
  demoSettingsPrompts,
  demoSettingsSuggestions,
  demoVerifier,
  demoWorktreesCheck,
} from "./settings-pages";

const NOW = Date.parse("2026-12-02T15:00:00.000Z");

type Roster = DemoPageContext["roster"];

/** Every role once, and a second coder last: the showcase's last loop is the one whose labels cannot be read. */
const FULL_ROSTER: Roster = [
  { name: "ralph", role: "coder" },
  { name: "tria", role: "triager" },
  { name: "doc", role: "ci-doctor" },
  { name: "medi", role: "pr-medic" },
  { name: "clara", role: "clerk" },
  { name: "veri", role: "verifier" },
  { name: "senti", role: "sentinel" },
  { name: "revi", role: "reviewer" },
  { name: "rafa", role: "coder" },
];

/** The demo's other projects, with rosters like theirs: with and without a verifier and a sentinel. */
const OTHERS: Record<string, Roster> = {
  "tiny-cli": [{ name: "ralph", role: "coder" }],
  "acme-shop": [
    { name: "ralph", role: "coder" },
    { name: "rafa", role: "coder" },
    { name: "tria", role: "triager" },
    { name: "doc", role: "ci-doctor" },
    { name: "senti", role: "sentinel" },
    { name: "veri", role: "verifier" },
  ],
  storefront: [
    { name: "ralph", role: "coder" },
    { name: "tria", role: "triager" },
    { name: "veri", role: "verifier" },
  ],
  pocket: [
    { name: "ralph", role: "coder" },
    { name: "tria", role: "triager" },
  ],
  "ledger-api": [
    { name: "ralph", role: "coder" },
    { name: "senti", role: "sentinel" },
    { name: "veri", role: "verifier" },
  ],
  "legacy-portal": [
    { name: "ralph", role: "coder" },
    { name: "rafa", role: "coder" },
  ],
};

const contextOf = (id: string, roster: Roster, nowMs = NOW): DemoPageContext => ({
  id,
  path: `/home/demo/${id}`,
  repo: `example-org/${id}`,
  baseBranch: id === "pocket" ? "develop" : "main",
  tracker: { kind: "github", prefix: "#", link: `https://github.com/example-org/${id}/issues/{n}` },
  roster,
  nowMs,
});

const showcase = (nowMs = NOW): DemoPageContext => contextOf(SHOWCASE_ID, FULL_ROSTER, nowMs);
const others = (nowMs = NOW): DemoPageContext[] => Object.entries(OTHERS).map(([id, roster]) => contextOf(id, roster, nowMs));
const everyone = (nowMs = NOW): DemoPageContext[] => [showcase(nowMs), ...others(nowMs)];

/** Every route's answer for one context, as the router would serve them. */
const pagesOf = (context: DemoPageContext) => ({
  settings: demoSettings(context),
  prompts: demoSettingsPrompts(context),
  suggestions: demoSettingsSuggestions(context),
  gateRun: demoGateRun(context),
  check: demoWorktreesCheck(context, `${context.path}-agents`),
  labels: demoLabels(context),
  guide: demoAgentGuide(context),
  progress: context.roster.map((loop) => demoAddProgress(context, loop.name)),
  verifier: demoVerifier(context),
  sentinel: demoSentinel(context),
  accounts: demoClaudeAccounts(context),
});

/** The instants a visitor could land on over several of the showcase's cycles: every 3 s for 20 minutes. */
const instants = (): number[] => Array.from({ length: 400 }, (_, index) => NOW + index * 3000);

describe("the showcase's Settings overview", () => {
  const view = demoSettings(showcase());

  it("lists a worktree in every use and every reconciliation standing", () => {
    const worktrees = view.worktrees!;
    expect(new Set(worktrees.map((entry) => entry.use))).toEqual(new Set(WORKTREE_USES));
    const standings: SettingsWorktreeView["reconciliation"][] = ["orphaned", "prunable", "unattributed", null];
    expect(new Set(worktrees.map((entry) => entry.reconciliation))).toEqual(new Set(standings));
    expect(worktrees.filter((entry) => entry.main)).toHaveLength(1);
    expect(worktrees.some((entry) => entry.branch === null)).toBe(true);
    expect(view.worktreesProblem).toBeNull();
  });

  it("has a page for each repository, one with another merge rule and one that cannot be read (#928)", () => {
    const pages = ["api", "web", "docs"].map((key) => demoSettings(showcase(), key));
    for (const page of pages) expect(page.repos).toEqual([{ key: "api", home: true }, { key: "web", home: false }, { key: "docs", home: false }]);
    expect(pages.map((page) => page.repo)).toEqual(["api", "web", "docs"]);
    expect(pages[0]).toEqual({ ...view, repo: "api" });
    expect(pages[1]!.config!.repo).toBe(`${view.config!.repo}-web`);
    expect(pages[1]!.config!.merge).not.toEqual(view.config!.merge);
    expect(pages[2]!.config).toBeNull();
    expect(pages[2]!.problems).not.toEqual([]);
    expect(demoRepository(showcase(), "nope")).toBeNull();
    // A project of one repository says nothing of repositories.
    for (const context of others()) expect(demoSettings(context)).not.toHaveProperty("repos");
  });

  it("describes the roster it was given", () => {
    const owned = view.worktrees!.filter((entry) => entry.use !== "unowned").map((entry) => entry.loop);
    expect(owned).toEqual(FULL_ROSTER.map((loop) => loop.name));
  });

  it("has a config with several of everything, and a folder of its own", () => {
    const config = view.config!;
    expect(config.repo).toBe(`example-org/${SHOWCASE_ID}`);
    expect(config.gates.length).toBeGreaterThanOrEqual(5);
    expect(new Set(config.gates.map((gate) => gate.name)).size).toBe(config.gates.length);
    expect(config.requiredChecks.length).toBeGreaterThanOrEqual(3);
    expect(config.refuseFiles.length).toBeGreaterThanOrEqual(2);
    expect(config.worktreeSetup.some((step) => step.installsDependencies)).toBe(true);
    expect(config.worktreeSetup.some((step) => !step.installsDependencies)).toBe(true);
    expect(view.problems).toEqual([]);
    expect(view.worktreesDefault).toBe(false);
    expect(view.worktreesDir).not.toBe(view.defaultWorktreesDir);
  });

  it("shows settings PRs both open and merged, each merged one inside the day the strip keeps", () => {
    const prs = view.settingsPrs!;
    expect(new Set(prs.map((pr) => pr.state))).toEqual(new Set(["open", "merged"]));
    for (const pr of prs) {
      if (pr.state === "open") expect(pr.mergedAt).toBeNull();
      else expect(NOW - Date.parse(pr.mergedAt!)).toBeLessThanOrEqual(24 * 3_600_000);
    }
  });

  it("requires a check the repository does not report, which the form warns about", () => {
    const reported = demoSettingsSuggestions(showcase()).checks;
    expect(view.config!.requiredChecks.some((check) => !reported.includes(check))).toBe(true);
    expect(view.config!.requiredChecks.some((check) => reported.includes(check))).toBe(true);
  });
});

describe("the showcase's prompts", () => {
  const view = demoSettingsPrompts(showcase());

  it("names all three fragments: one read, one unreadable, one missing", () => {
    const kinds: PromptFragmentView["kind"][] = ["prompt", "coder", "plan"];
    expect(view.fragments.map((fragment) => fragment.kind)).toEqual(kinds);
    expect(view.fragments.filter((fragment) => fragment.text !== null)).toHaveLength(1);
    expect(view.fragments.filter((fragment) => fragment.missing)).toHaveLength(1);
    expect(view.fragments.filter((fragment) => fragment.problem !== null && !fragment.missing)).toHaveLength(1);
  });

  it("renders every role once, as the first roster loop holding it, with one render that failed", () => {
    expect(view.renders.map((render) => render.role).sort()).toEqual([...LOOP_ROLES].sort());
    for (const render of view.renders) {
      expect(FULL_ROSTER.find((loop) => loop.role === render.role)!.name).toBe(render.loop);
      // Exactly one of the two, as the live render answers.
      expect(render.prompt === null).toBe(render.error !== null);
    }
    expect(view.renders.filter((render) => render.error !== null)).toHaveLength(1);
    const coder = view.renders.find((render) => render.role === "coder")!;
    expect(coder.prompt!.split("\n").length).toBeGreaterThan(40);
  });
});

describe("the showcase's suggestions", () => {
  it("offers an install step, gates the config lacks, env files and check names", () => {
    const view = demoSettingsSuggestions(showcase());
    const has = demoSettings(showcase()).config!.gates.map((gate) => gate.name);
    expect(view.packageManager).not.toBeNull();
    expect(view.install).not.toBeNull();
    expect(view.gates.length).toBeGreaterThanOrEqual(3);
    for (const gate of view.gates) expect(has).not.toContain(gate.name);
    expect(view.envFiles.length).toBeGreaterThanOrEqual(2);
    expect(view.checks).toEqual([...view.checks].sort());
    expect(view.checksProblem).toBeNull();
  });
});

describe("the showcase's gate run", () => {
  // Spelled as a record so a state added to the contract fails to compile here until the demo shows it.
  const RUN_STATES = Object.keys({ running: true, passed: true, failed: true, timeout: true, stopped: true } satisfies Record<GateRunState, true>);
  const STEP_STATES = Object.keys({
    running: true,
    passed: true,
    failed: true,
    timeout: true,
    stopped: true,
    queued: true,
    skipped: true,
  } satisfies Record<GateRunStepState, true>);
  const runs = instants().map((nowMs) => ({ nowMs, run: demoGateRun(showcase(nowMs)).run! }));

  it("passes through every state of a run and of a gate as its cycles go by", () => {
    expect(new Set(runs.map(({ run }) => run.state))).toEqual(new Set(RUN_STATES));
    expect(new Set(runs.flatMap(({ run }) => run.sequence!.map((step) => step.state)))).toEqual(new Set(STEP_STATES));
    expect(runs.some(({ run }) => run.error !== null)).toBe(true);
    expect(runs.some(({ run }) => run.truncated)).toBe(true);
    // A gate that never started printed nothing: its run holds only the line that names the gate.
    for (const { run } of runs) if (run.error !== null) expect(run.output.split("\n")).toHaveLength(1);
  });

  it("is a Run all over the config's own gates, in order", () => {
    const gates = demoSettings(showcase()).config!.gates;
    for (const { run } of runs) {
      expect(run.sequence!.map(({ gate, command }) => ({ name: gate, command }))).toEqual(gates);
      expect(gates.map((gate) => gate.name)).toContain(run.gate);
      expect(gateRunAllSummary(run)).not.toBeNull();
    }
  });

  it("keeps each view the shape the live runner answers", () => {
    for (const { nowMs, run } of runs) {
      const steps = run.sequence!;
      const states = steps.map((step) => step.state);
      if (run.state === "running") {
        expect(keepPolling(run)).toBe(true);
        expect(run.durationMs).toBeNull();
        expect(run.exitCode).toBeNull();
        expect(states.filter((state) => state === "running")).toHaveLength(1);
        expect(states).not.toContain("skipped");
        expect(steps.find((step) => step.state === "running")!.gate).toBe(run.gate);
      } else {
        expect(states).not.toContain("running");
        expect(states).not.toContain("queued");
        // The run started, and ended, before the request.
        expect(Date.parse(run.startedAt) + run.durationMs!).toBeLessThanOrEqual(nowMs);
        expect(steps.find((step) => step.gate === run.gate)!.state).toBe(run.state);
      }
      // A gate behind the one a run stopped on never ran.
      const firstUnpassed = states.findIndex((state) => state !== "passed");
      if (firstUnpassed !== -1) for (const state of states.slice(firstUnpassed + 1)) expect(["queued", "skipped"]).toContain(state);
      expect(run.output.split("\n").length).toBeLessThanOrEqual(40);
      if (run.state === "timeout") expect(steps.find((step) => step.state === "timeout")!.durationMs).toBeGreaterThanOrEqual(run.limitMs);
    }
  });

  it("holds one run from its start to the next cycle: its start never moves while it is polled", () => {
    const cycleStart = Math.ceil(NOW / DEMO_GATE_CYCLE_MS) * DEMO_GATE_CYCLE_MS;
    const starts = [0, 5_000, 60_000, DEMO_GATE_CYCLE_MS - 1].map((into) => demoGateRun(showcase(cycleStart + into)).run!.startedAt);
    expect(new Set(starts).size).toBe(1);
  });
});

describe("the showcase's folder check", () => {
  const context = showcase();
  const settings = demoSettings(context);

  it("refuses a relative path, a folder inside the checkout and one that cannot be created", () => {
    expect(demoWorktreesCheck(context, "agents").problem).toContain("must be an absolute path");
    expect(demoWorktreesCheck(context, `${context.path}/agents`).problem).toContain("inside this project's own checkout");
    expect(demoWorktreesCheck(context, "/etc/agents").problem).toContain("is not writable");
    for (const folder of ["agents", `${context.path}/agents`, "/etc/agents"]) expect(demoWorktreesCheck(context, folder).willCreate).toBe(false);
  });

  it("takes a folder that exists and one the next Add agent creates", () => {
    expect(demoWorktreesCheck(context, settings.worktreesDir)).toMatchObject({ problem: null, willCreate: false });
    expect(demoWorktreesCheck(context, `${settings.worktreesDir}/`)).toMatchObject({ problem: null, willCreate: false });
    expect(demoWorktreesCheck(context, "/home/demo/somewhere/new")).toMatchObject({ folder: "/home/demo/somewhere/new", problem: null, willCreate: true });
  });

  it("counts the worktrees the Settings page lists in the folder in effect", () => {
    const inFolder = settings.worktrees!.filter((entry) => !entry.main && entry.path.startsWith(`${settings.worktreesDir}/`));
    expect(inFolder.length).toBeGreaterThan(0);
    expect(demoWorktreesCheck(context, "/home/demo/elsewhere").staying).toBe(inFolder.length);
  });
});

describe("the showcase's labels", () => {
  const view = demoLabels(showcase());
  const page = labelsPage(view);

  it("has labels the repository has, labels it lacks, and labels no loop needs", () => {
    expect(page.missing).toBeGreaterThanOrEqual(3);
    expect(page.needed.filter((label) => label.onRepo === true).length).toBeGreaterThan(10);
    expect(page.other.length).toBeGreaterThanOrEqual(5);
    expect(view.problems.length).toBeGreaterThan(0);
    // With and without a description, among those it has.
    const present = view.labels.filter((label) => label.onRepo === true);
    expect(present.some((label) => label.description === null)).toBe(true);
    expect(present.some((label) => label.description !== null)).toBe(true);
    for (const label of present) expect(label.color).toMatch(/^[0-9a-f]{6}$/);
    for (const label of view.labels.filter((entry) => entry.onRepo === false)) expect(label.color).toBeNull();
  });

  it("names each label once, used by roster loops in every role", () => {
    const names = view.labels.map((label) => label.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    const users = view.labels.flatMap((label) => label.usedBy);
    for (const user of users) expect(FULL_ROSTER).toContainEqual({ name: user.loop, role: user.role });
    expect(new Set(users.map((user) => user.role))).toEqual(new Set<LoopRole>(LOOP_ROLES));
    // A label two roles need lists both loops.
    expect(view.labels.some((label) => new Set(label.usedBy.map((user) => user.role)).size > 1)).toBe(true);
  });
});

describe("the guide", () => {
  it("parses into the checklist, twelve steps and the troubleshooting table, rewritten for the project", () => {
    const context = showcase();
    const view = demoAgentGuide(context);
    const guide = parseGuide(view.markdown);
    expect(view.problem).toBeNull();
    expect(guide.examples).not.toBeNull();
    expect(guide.checklist!.rows).toHaveLength(12);
    expect(guide.steps.map((step) => step.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(guide.troubleshooting!.rows.length).toBeGreaterThanOrEqual(5);
    expect(view.values).toEqual({
      project: context.id,
      repo: context.repo,
      baseBranch: context.baseBranch,
      root: context.path,
      worktrees: demoSettings(context).worktreesDir,
    });
    const step = substituteGuide(guide.steps[3]!.body, guide.examples, view.values, "zed");
    expect(step).toContain(`${view.values!.worktrees}/zed-loop`);
    expect(step).not.toContain("acme-app");
    expect(step).not.toContain("nova");
  });
});

describe("the showcase's Add agent progress", () => {
  const runs = instants().map((nowMs) => ({ nowMs, progress: demoAddProgress(showcase(nowMs), "zed").progress! }));

  it("passes through every state of a step as its cycles go by, steps always in order", () => {
    expect(new Set(runs.flatMap(({ progress }) => progress.steps.map((step) => step.state)))).toEqual(new Set(ADD_STEP_STATES));
    for (const { progress } of runs) {
      expect(progress.name).toBe("zed");
      expect(progress.steps.map((step) => step.key)).toEqual([...ADD_STEPS]);
    }
    expect(new Set(runs.map(({ progress }) => progress.finished))).toEqual(new Set([true, false]));
  });

  it("leaves no step waiting or running once the run has answered", () => {
    for (const { progress } of runs) {
      const open = progress.steps.filter((step) => step.state === "waiting" || step.state === "running");
      if (progress.finished) expect(open).toEqual([]);
      else expect(open.length).toBeGreaterThan(0);
      for (const step of progress.steps) if (step.state === "waiting" || step.state === "running") expect(step.detail).toBe("");
    }
  });

  it("ends a cycle with the run finished, so the next one starts fresh", () => {
    const cycleStart = Math.ceil(NOW / DEMO_ADD_CYCLE_MS) * DEMO_ADD_CYCLE_MS;
    expect(demoAddProgress(showcase(cycleStart), "zed").progress!.finished).toBe(false);
    expect(demoAddProgress(showcase(cycleStart + DEMO_ADD_CYCLE_MS - 1), "zed").progress!.finished).toBe(true);
  });
});

describe("the verifier's and sentinel's rules", () => {
  it("spells every rule on the showcase, with a rules PR open", () => {
    const verifier = demoVerifier(showcase());
    expect(Object.keys(verifier.rules!).sort()).toEqual(Object.keys(VERIFIER_RULE_DEFAULTS).sort());
    expect(verifier).toMatchObject({ rostered: true, configured: true, pending: { state: "open" } });
    const sentinel = demoSentinel(showcase());
    expect(Object.keys(sentinel.rules!).sort()).toEqual([...SENTINEL_RULE_KEYS].sort());
    expect(sentinel).toMatchObject({ rostered: true, configured: true, pending: { state: "open" } });
  });

  it("gives a rostered sentinel the rules the demo's Sentinel panel runs on", () => {
    // `crew.ts`: the defaults, filing, capped at 50 a day.
    const panel = { ...SENTINEL_RULE_DEFAULTS, enabled: true, mode: "file", maxPerDay: 50 };
    const rostered = everyone().filter((context) => context.roster.some((loop) => loop.role === "sentinel"));
    expect(rostered.length).toBeGreaterThan(1);
    for (const context of rostered) expect({ ...SENTINEL_RULE_DEFAULTS, ...demoSentinel(context).rules }).toEqual(panel);
  });

  it("says rostered exactly when the roster has the role, and saves the same way on both forms", () => {
    for (const context of everyone()) {
      const verifier = demoVerifier(context);
      const sentinel = demoSentinel(context);
      expect(verifier.rostered).toBe(context.roster.some((loop) => loop.role === "verifier"));
      expect(sentinel.rostered).toBe(context.roster.some((loop) => loop.role === "sentinel"));
      expect(verifier.configChanges).toBe(sentinel.configChanges);
      expect(verifier.baseBranch).toBe(context.baseBranch);
      for (const view of [verifier, sentinel]) {
        expect(view.rules === null).toBe(!view.configured);
        // A loop with the role always has its block: the config is refused without one.
        if (view.rostered) expect(view.configured).toBe(true);
      }
    }
  });

  it("covers every mode, both ways a save lands, and a project with nothing connected, across the projects", () => {
    const verifiers = everyone().map(demoVerifier);
    const sentinels = everyone().map(demoSentinel);
    expect(new Set(verifiers.map((view) => view.rules?.mode ?? VERIFIER_RULE_DEFAULTS.mode))).toEqual(new Set(VERIFIER_MODES));
    expect(new Set(sentinels.flatMap((view) => (view.rules?.mode === undefined ? [] : [view.rules.mode])))).toEqual(new Set(SENTINEL_MODES));
    expect(new Set(verifiers.map((view) => view.configChanges))).toEqual(new Set(CONFIG_CHANGES));
    expect(verifiers.some((view) => !view.configured)).toBe(true);
    expect(sentinels.some((view) => !view.configured && view.pending === null)).toBe(true);
    expect(sentinels.some((view) => !view.configured && view.pending !== null)).toBe(true);
    expect(sentinels.some((view) => view.rules?.enabled === false)).toBe(true);
  });
});

describe("the Claude accounts", () => {
  const view = demoClaudeAccounts(showcase());

  it("shows an account in each state on the showcase", () => {
    const limited = (account: (typeof view.accounts)[number]): boolean => account.limitedUntil !== null && Date.parse(account.limitedUntil) > NOW;
    expect(view.accounts.some((account) => account.loggedIn && !limited(account) && account.limitedUntil === null)).toBe(true);
    expect(view.accounts.some((account) => account.loggedIn && limited(account))).toBe(true);
    // A limit that has already reset.
    expect(view.accounts.some((account) => account.limitedUntil !== null && !limited(account))).toBe(true);
    expect(view.accounts.some((account) => !account.loggedIn)).toBe(true);
    expect(view.accounts.some((account) => account.loggedIn && account.email === null)).toBe(true);
    expect(view.accounts.some((account) => account.email !== null && account.organization === null)).toBe(true);
    expect(view.detected.some((entry) => entry.registeredAs === null && entry.loggedIn)).toBe(true);
    expect(view.detected.some((entry) => entry.registeredAs === null && !entry.loggedIn)).toBe(true);
    expect(view.detected.some((entry) => entry.registeredAs !== null)).toBe(true);
    expect(view.detected.some((entry) => entry.configDir.endsWith("/.claude"))).toBe(true);
    expect(view.problems.length).toBeGreaterThan(0);
    expect(view.problem).toBeNull();
  });

  it("runs the showcase's loops under every verdict and every limit policy", () => {
    const verdicts: ClaudeAccountChoiceView["verdict"][] = ["default", "run", "wait", "stop"];
    expect(new Set(view.loops.map((loop) => loop.choice.verdict))).toEqual(new Set(verdicts));
    expect(new Set(view.loops.flatMap((loop) => (loop.rule === null ? [] : [loop.rule.onLimit])))).toEqual(new Set(CLAUDE_ON_LIMITS));
    expect(view.loops.some((loop) => loop.own)).toBe(true);
    expect(view.loops.some((loop) => !loop.own)).toBe(true);
    // An override that holds no rule: pinned to the machine's login.
    expect(view.loops.some((loop) => loop.own && loop.rule === null)).toBe(true);
  });

  it("covers every source of a rule across the projects", () => {
    const sources: ClaudeAccountsSource[] = ["override", "override-project", "config-loop", "config", "none"];
    const seen = everyone().flatMap((context) => {
      const accounts = demoClaudeAccounts(context);
      return [accounts.project!.source, ...accounts.loops.map((loop) => loop.source)];
    });
    expect(new Set(seen)).toEqual(new Set(sources));
    expect(others().some((context) => demoClaudeAccounts(context).accounts.length === 0)).toBe(true);
  });

  it("is consistent: a row per roster loop, rules over registered accounts, a held loop held by a spent account", () => {
    for (const context of everyone()) {
      const accounts = demoClaudeAccounts(context);
      const names = accounts.accounts.map((account) => account.name);
      expect(accounts.loops.map((loop) => loop.loop)).toEqual(context.roster.map((loop) => loop.name));
      for (const name of names) expect(name).toMatch(CLAUDE_ACCOUNT_NAME_PATTERN);
      for (const target of [accounts.project!, ...accounts.loops]) {
        for (const name of target.rule?.use ?? []) expect(names).toContain(name);
        expect(target.choice.account === null).toBe(target.choice.verdict === "default");
        if (target.choice.verdict === "wait" || target.choice.verdict === "stop") {
          const held = accounts.accounts.find((account) => account.name === target.choice.account)!;
          expect(Date.parse(held.limitedUntil!)).toBeGreaterThan(context.nowMs);
          // The page reads the reset time out of the detail's words.
          expect(target.choice.detail).toContain(held.limitedUntil!);
        }
        if (target.choice.verdict === "run") {
          const on = accounts.accounts.find((account) => account.name === target.choice.account)!;
          expect(on.loggedIn).toBe(true);
          expect(on.limitedUntil === null || Date.parse(on.limitedUntil) <= context.nowMs).toBe(true);
        }
      }
    }
  });
});

describe("the other projects", () => {
  it("are mostly healthy, and between them show what the showcase cannot hold at once", () => {
    const pages = others().map(pagesOf);
    // A run that never happened, one that passed, one that failed; a single gate's run and a Run all.
    expect(pages.some((page) => page.gateRun.run === null)).toBe(true);
    expect(pages.some((page) => page.gateRun.run?.state === "passed")).toBe(true);
    expect(pages.some((page) => page.gateRun.run?.state === "failed")).toBe(true);
    expect(pages.some((page) => page.gateRun.run !== null && page.gateRun.run.sequence === undefined)).toBe(true);
    expect(pages.every((page) => page.gateRun.run?.state !== "running")).toBe(true);
    // Reads that failed whole.
    expect(pages.some((page) => page.settings.worktrees === null && page.settings.worktreesProblem !== null && page.check.staying === null)).toBe(true);
    expect(pages.some((page) => page.settings.settingsPrs === null)).toBe(true);
    expect(pages.some((page) => page.settings.settingsPrs?.length === 0)).toBe(true);
    expect(pages.some((page) => page.suggestions.checksProblem !== null && page.suggestions.checks.length === 0)).toBe(true);
    expect(pages.some((page) => page.labels.labels.length > 0 && page.labels.labels.every((label) => label.onRepo === null))).toBe(true);
    // Choices a project may make.
    expect(pages.some((page) => page.suggestions.packageManager === null && page.suggestions.install === null)).toBe(true);
    expect(new Set(pages.map((page) => page.suggestions.packageManager)).size).toBeGreaterThanOrEqual(3);
    expect(pages.some((page) => page.prompts.fragments.length === 0)).toBe(true);
    expect(pages.some((page) => page.settings.config!.worktreeSetup.length === 0)).toBe(true);
    expect(pages.some((page) => page.settings.config!.displayName === null)).toBe(true);
    expect(pages.some((page) => page.settings.config!.owner === null)).toBe(true);
    expect(pages.some((page) => page.settings.checkout.addedAt === null)).toBe(true);
    expect(pages.every((page) => page.settings.worktreesDefault)).toBe(true);
    // Healthy on the whole: a readable config everywhere, and most labels where they should be.
    expect(pages.every((page) => page.settings.config !== null && page.settings.problems.length === 0)).toBe(true);
    expect(pages.filter((page) => labelsPage(page.labels).missing === 0).length).toBeGreaterThan(pages.length / 2);
  });

  it("describe their own roster, repository and base branch", () => {
    for (const context of others()) {
      const page = pagesOf(context);
      const names = context.roster.map((loop) => loop.name);
      expect(page.settings.config).toMatchObject({ repo: context.repo, baseBranch: context.baseBranch });
      if (page.settings.worktrees !== null) {
        expect(page.settings.worktrees.filter((entry) => entry.loop !== null).map((entry) => entry.loop)).toEqual(names);
      }
      expect(page.prompts.renders.map((render) => render.role)).toEqual([...new Set(context.roster.map((loop) => loop.role))]);
      for (const render of page.prompts.renders) expect(render.prompt).toContain(context.repo);
      expect(page.labels.repo).toBe(context.repo);
      for (const loop of context.roster) expect(page.labels.labels.map((label) => label.name)).toContain(`${loop.name}-wip`);
      // A roster loop's run is the one that added it, long over; nobody else has one.
      for (const { progress } of page.progress) expect(progress).toMatchObject({ finished: true });
      expect(demoAddProgress(context, "nobody").progress).toBeNull();
      // A run's gates are the config's.
      const gates = page.settings.config!.gates.map((gate) => gate.name);
      if (page.gateRun.run !== null) expect(gates).toContain(page.gateRun.run.gate);
      for (const offered of page.suggestions.gates) expect(gates).not.toContain(offered.name);
    }
  });
});

describe("every answer", () => {
  it("is the same for the same context", () => {
    for (const context of everyone()) expect(JSON.stringify(pagesOf(context))).toBe(JSON.stringify(pagesOf({ ...context, roster: [...context.roster] })));
  });

  it("differs from project to project, route by route", () => {
    const pages = everyone().map(pagesOf);
    for (const key of Object.keys(pages[0]!) as (keyof ReturnType<typeof pagesOf>)[]) {
      const answers = new Set(pages.map((page) => JSON.stringify(page[key])));
      // The showcase and the six others: at least five different answers to every route.
      expect(answers.size, key).toBeGreaterThanOrEqual(5);
    }
  });

  /** Every string under `value`, with the key it sits at. */
  const strings = (value: unknown, key = ""): { key: string; text: string }[] => {
    if (typeof value === "string") return [{ key, text: value }];
    if (Array.isArray(value)) return value.flatMap((entry) => strings(entry, key));
    if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([name, entry]) => strings(entry, name));
    return [];
  };
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  /** Over a few of the showcase's cycles, and at one instant for everyone else. */
  const sampled = (): { context: DemoPageContext; page: ReturnType<typeof pagesOf> }[] =>
    [...instants().filter((_, index) => index % 7 === 0).map((nowMs) => showcase(nowMs)), ...others()].map((context) => ({ context, page: pagesOf(context) }));

  it("stamps nothing after the request, except when a spent account comes back", () => {
    let stamps = 0;
    for (const { context, page } of sampled()) {
      for (const { key, text } of strings(page)) {
        if (!ISO.test(text)) continue;
        stamps += 1;
        // `limitedUntil` is the one field that may lie ahead: a limit resets in the future.
        if (key !== "limitedUntil") expect(Date.parse(text), `${context.id} ${key}`).toBeLessThanOrEqual(context.nowMs);
      }
    }
    expect(stamps).toBeGreaterThan(100);
  });

  it("holds no emoji", () => {
    for (const { page } of sampled()) expect(JSON.stringify(page)).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("names only the demo's fictional host, organisation and people", () => {
    for (const { context, page } of sampled()) {
      for (const { text } of strings(page)) {
        for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) expect(email).toMatch(/@example\.org$/);
        for (const url of text.match(/https?:\/\/\S+/g) ?? []) expect(url.startsWith(`https://github.com/${context.repo}/`), url).toBe(true);
        for (const path of text.match(/\/home\/[\w-]+/g) ?? []) expect(path).toBe("/home/demo");
      }
    }
  });
});
