// @vitest-environment node
import { describe, expect, it } from "vitest";

import type {
  AddAgentResult,
  AgentPreflightView,
  AgentsView,
  CreateCheckoutResult,
  DeleteAgentResult,
  PendingAgentView,
  ReadinessItem,
  RemoveProjectResult,
  RerunSetupResult,
  StartResult,
  WorktreeSetupRecord,
  WorktreeSetupStepView,
} from "../contracts";
import {
  addNotice,
  agentNameProblem,
  checkoutNotice,
  createNeedsHand,
  deleteNotice,
  mergeNotice,
  NAME_POOL,
  nextAction,
  nextStepLine,
  prChecksText,
  readinessGroups,
  retryLabelsNotice,
  retryPrNotice,
  roleCounts,
  roleCountText,
  suggestName,
  takenNames,
  pendingCard,
  preflightLine,
  removeNotice,
  rerunNotice,
  resumeStep,
  setupLines,
  startNotice,
} from "./agents-model";

const pr = { url: "https://github.com/o/r/pull/7", branch: "ralph-roster/add-nova", state: "open" as const };
const agent = (over: Partial<PendingAgentView> = {}): PendingAgentView => ({
  name: "nova",
  worktree: "/w/nova-loop",
  status: "pending-merge",
  pr,
  role: "coder",
  readiness: [],
  ...over,
});

describe("a pending agent's card", () => {
  it("says it waits on the roster PR, links it, and still offers Start for the server to judge", () => {
    expect(pendingCard(agent())).toEqual({
      badge: "pending merge",
      tone: "warn",
      readiness: [],
      outstanding: 0,
      canStart: true,
      startHint: "Start is refused until the roster PR merges into the base branch; it checks the base branch afresh.",
      pr: { href: pr.url, label: "PR #7 · open", title: "PR #7", state: "open" },
    });
  });

  it("unlocks Start once the base branch names it", () => {
    const card = pendingCard(agent({ status: "ready", pr: { ...pr, state: "merged" } }));
    expect(card).toMatchObject({ badge: "ready", tone: "good", canStart: true, pr: { label: "PR #7 · merged" } });
    expect(card.startHint).toContain("moved up to the base branch");
  });

  it("says when no roster PR can be found, and when it was closed unmerged", () => {
    expect(pendingCard(agent({ pr: null })).pr).toBeNull();
    expect(pendingCard(agent({ pr: { ...pr, state: "closed" } }))).toMatchObject({ tone: "bad", pr: { label: "PR #7 · closed" } });
  });
});

describe("the readiness items on a card", () => {
  const items: ReadinessItem[] = [
    { key: "roster-pr", label: "roster PR merged", state: "pass", effect: "blocks", reason: "origin/main lists it in 'loops'" },
    { key: "labels", label: "claim labels exist", state: "fail", effect: "blocks", reason: "the project has no nova-done label" },
    { key: "jav", label: "Jav route exists", state: "unknown", effect: "advisory", reason: "Jav's config could not be read" },
    { key: "worktree", label: "worktree at the base branch", state: "fail", effect: "start-fixes", reason: "behind" },
    { key: "lineup", label: "models.json has a loop block", state: "fail", effect: "advisory", reason: "falls back" },
  ];

  it("paints each of the three states, and counts what is outstanding", () => {
    const card = pendingCard(agent({ readiness: items }));
    expect(card.readiness).toEqual([
      { key: "roster-pr", label: "roster PR merged", state: "pass", effect: "blocks", tone: "good", reason: items[0]!.reason },
      // A failing item paints by what it means for Start: one that blocks it
      // errs, one Start fixes by itself informs, the rest warn.
      { key: "labels", label: "claim labels exist", state: "fail", effect: "blocks", tone: "bad", reason: items[1]!.reason },
      // Unknown is neutral, not a warning: a command that could not run says
      // nothing about the agent either way.
      { key: "jav", label: "Jav route exists", state: "unknown", effect: "advisory", tone: "neutral", reason: items[2]!.reason },
      { key: "worktree", label: "worktree at the base branch", state: "fail", effect: "start-fixes", tone: "info", reason: "behind" },
      { key: "lineup", label: "models.json has a loop block", state: "fail", effect: "advisory", tone: "warn", reason: "falls back" },
    ]);
    expect(card.outstanding).toBe(4);
  });

  it("groups the lines by what they mean for Start, each group in the server's order", () => {
    const groups = readinessGroups(pendingCard(agent({ readiness: items })).readiness);
    expect(groups.blocks.map((line) => line.key)).toEqual(["roster-pr", "labels"]);
    expect(groups.advisory.map((line) => line.key)).toEqual(["jav", "lineup"]);
    expect(groups.startFixes.map((line) => line.key)).toEqual(["worktree"]);
  });

  it("keeps the server's order, and reads an empty list as nothing outstanding", () => {
    const reversed = pendingCard(agent({ readiness: [...items].reverse() }));
    expect(reversed.readiness.map((line) => line.key)).toEqual(["lineup", "worktree", "jav", "labels", "roster-pr"]);
    expect(pendingCard(agent({ readiness: [] })).outstanding).toBe(0);
  });

  it("paints the preflight item the card asked its own route for", () => {
    const view: AgentPreflightView = {
      name: "nova",
      item: { key: "preflight", label: "preflight verdict", state: "fail", effect: "blocks", reason: "preflight denies the start: loop-labels" },
    };
    expect(preflightLine(view)).toEqual({
      key: "preflight",
      label: "preflight verdict",
      state: "fail",
      effect: "blocks",
      tone: "bad",
      reason: "preflight denies the start: loop-labels",
    });
  });
});

describe("the name field", () => {
  it("asks for one lowercase word and leaves the roster rules to the server", () => {
    expect(agentNameProblem("")).toBe("Name the agent.");
    expect(agentNameProblem("Nova")).toBe("One lowercase word: a-z, then a-z or 0-9.");
    expect(agentNameProblem("nova-2")).toBe("One lowercase word: a-z, then a-z or 0-9.");
    expect(agentNameProblem("nova2")).toBeNull();
    // A stage name is the server's call, answered as a refusal.
    expect(agentNameProblem("executor")).toBeNull();
  });

  it("says a name is taken before Create is pressed", () => {
    expect(agentNameProblem("rafa", new Set(["rafa"]))).toBe("rafa is taken.");
    expect(agentNameProblem("nova", new Set(["rafa"]))).toBeNull();
  });

  it("takes the roster's names and the agents being set up", () => {
    const view: AgentsView = { project: "p", baseBranch: "main", pending: [agent()], roster: [{ name: "rafa", role: "coder" }], problem: null };
    expect([...takenNames(view)].sort()).toEqual(["nova", "rafa"]);
    expect(takenNames(null).size).toBe(0);
  });

  it("suggests a free pool name, moving on with the seed, and never a taken one", () => {
    expect(suggestName(new Set())).toBe(NAME_POOL[0]);
    expect(suggestName(new Set([NAME_POOL[0]]))).toBe(NAME_POOL[1]);
    expect(suggestName(new Set(), 1)).toBe(NAME_POOL[1]);
    const all = new Set<string>(NAME_POOL);
    const fallback = suggestName(all);
    expect(all.has(fallback)).toBe(false);
    expect(fallback).toMatch(/^[a-z][a-z0-9]*$/);
  });

  it("counts the roster's roles, saying none yet for a gap", () => {
    const view: AgentsView = {
      project: "p",
      baseBranch: "main",
      pending: [agent({ role: "triager" })],
      roster: [
        { name: "rafa", role: "coder" },
        { name: "remo", role: "coder" },
        { name: "tria", role: "triager" },
      ],
      problem: null,
    };
    expect(roleCounts(view)).toEqual({ coder: 2, triager: 1 });
    // A roster whose roles could not be narrowed still names its loops, and counts nothing.
    expect(roleCounts({ ...view, roster: [{ name: "rafa", role: null }] })).toEqual({});
    expect(roleCountText(roleCounts(view)["ci-doctor"])).toBe("none yet");
    expect(roleCountText(2)).toBe("2 on roster");
  });
});

describe("a new agent's next step", () => {
  it("merges an open PR whose checks passed, or that has none", () => {
    expect(nextAction(agent({ pr: { ...pr, checks: "passing", mergeable: true } }))).toBe("merge");
    expect(nextAction(agent({ pr: { ...pr, checks: "none", mergeable: true } }))).toBe("merge");
    // A lookup that did not carry checks leaves the call to GitHub.
    expect(nextAction(agent())).toBe("merge");
  });

  it("sends the operator to GitHub while checks run or fail, or the PR conflicts", () => {
    expect(nextAction(agent({ pr: { ...pr, checks: "pending" } }))).toBe("open-pr");
    expect(nextAction(agent({ pr: { ...pr, checks: "failing" } }))).toBe("open-pr");
    expect(nextAction(agent({ pr: { ...pr, checks: "passing", mergeable: false } }))).toBe("open-pr");
    // GitHub has not worked out whether it merges: a merge now would be refused.
    expect(nextAction(agent({ pr: { ...pr, checks: "passing", mergeable: null } }))).toBe("open-pr");
  });

  it("opens the roster PR again when there is none open, and starts once the roster lists it", () => {
    expect(nextAction(agent({ pr: null }))).toBe("retry-pr");
    expect(nextAction(agent({ pr: { ...pr, state: "closed" } }))).toBe("retry-pr");
    expect(nextAction(agent({ status: "ready" }))).toBe("start");
    // Merged on GitHub, but the base branch as last read does not list it yet.
    expect(nextAction(agent({ pr: { ...pr, state: "merged" } }))).toBe("wait");
  });

  it("says the checks in one line", () => {
    expect(prChecksText({ ...pr, checks: "passing", mergeable: true })).toBe("checks passed · mergeable");
    expect(prChecksText({ ...pr, checks: "failing", mergeable: false })).toBe("checks failing · has conflicts");
    expect(prChecksText(pr)).toBe("");
    expect(prChecksText(null)).toBe("");
  });

  it.each<[string, Partial<PendingAgentView>]>([
    ["Merge PR #7, checks passed", { pr: { ...pr, checks: "passing", mergeable: true } }],
    ["Merge PR #7, checks passed", { pr: { ...pr, checks: "passing" } }],
    ["Merge PR #7, no checks", { pr: { ...pr, checks: "none", mergeable: true } }],
    ["Merge PR #7", { pr }],
    ["Merge PR", { pr: { ...pr, url: "https://example.org/change/7" } }],
    ["Open PR #7, checks running", { pr: { ...pr, checks: "pending", mergeable: true } }],
    ["Open PR #7, checks running, has conflicts", { pr: { ...pr, checks: "pending", mergeable: false } }],
    ["Open PR #7, checks failing", { pr: { ...pr, checks: "failing", mergeable: true } }],
    ["Open PR #7, checks failing, has conflicts", { pr: { ...pr, checks: "failing", mergeable: false } }],
    ["Open PR #7, checks passed, has conflicts", { pr: { ...pr, checks: "passing", mergeable: false } }],
    ["Open PR #7, checks passed", { pr: { ...pr, checks: "passing", mergeable: null } }],
    ["Open PR #7, no checks, has conflicts", { pr: { ...pr, checks: "none", mergeable: false } }],
    ["Open PR #7", { pr: { ...pr, mergeable: false } }],
    ["PR #7 merged, waiting for the base branch", { pr: { ...pr, state: "merged", checks: "passing" } }],
    ["Open the roster PR again", { pr: null }],
    ["Open the roster PR again", { pr: { ...pr, state: "closed" } }],
    ["Choose its role, then open the roster PR again", { pr: null, role: null }],
  ])("says the step in one line: %s", (line, over) => {
    expect(nextStepLine(agent(over))).toBe(line);
  });

  it("counts on the Start line only the checks that fail and block it", () => {
    const item = (state: ReadinessItem["state"], effect: ReadinessItem["effect"]): ReadinessItem => ({ key: "labels", label: "claim labels exist", state, effect, reason: "" });
    const line = (...readiness: ReadinessItem[]) => nextStepLine(agent({ status: "ready", readiness }));
    expect(line()).toBe("Start it");
    expect(line(item("pass", "blocks"), item("unknown", "blocks"), item("fail", "advisory"), item("fail", "start-fixes"))).toBe("Start it");
    expect(line(item("fail", "blocks"), item("fail", "advisory"))).toBe("Start it, 1 check fails");
    expect(line(item("fail", "blocks"), item("fail", "blocks"))).toBe("Start it, 2 checks fail");
  });

  it("asks for a hand only when a Create step failed", () => {
    expect(createNeedsHand([{ state: "done" }, { state: "skipped" }])).toBe(false);
    expect(createNeedsHand([{ state: "done" }, { state: "failed" }])).toBe(true);
  });

  it("paints a merge and the retries", () => {
    expect(mergeNotice({ name: "nova", outcome: "merged", pr, why: "merged" }).tone).toBe("good");
    expect(mergeNotice({ name: "nova", outcome: "refused", pr, why: "checks" })).toEqual({ tone: "bad", title: "Merge refused, nothing was merged", detail: "checks" });
    expect(retryLabelsNotice({ name: "nova", outcome: "failed", why: "nova-wip" }).tone).toBe("warn");
    expect(retryPrNotice({ name: "nova", outcome: "opened", pr, why: "opened" }).tone).toBe("good");
  });
});

const step = (over: Partial<WorktreeSetupStepView> = {}): WorktreeSetupStepView => ({
  name: "install",
  command: "bun install",
  state: "passed",
  durationMs: 12_300,
  exitCode: 0,
  output: "",
  truncated: false,
  limitMs: 120_000,
  error: null,
  ...over,
});
const record = (...steps: WorktreeSetupStepView[]): WorktreeSetupRecord => ({ ranAt: "2026-11-04T00:00:00Z", steps });
const stopped = record(step(), step({ name: "env", state: "failed", exitCode: 2, durationMs: 4_000, output: "no .env" }));

describe("answers", () => {
  it("paints each add outcome", () => {
    const base: AddAgentResult = { name: "nova", worktree: "/w", outcome: "added", status: "pending-merge", pr, labels: null, setup: null, why: "ok" };
    expect(addNotice(base)).toEqual({ tone: "good", title: "Added nova", detail: "ok" });
    expect(addNotice({ ...base, outcome: "pr-failed", pr: null })).toMatchObject({ tone: "warn", title: "Added nova, but the roster PR was not opened" });
    expect(addNotice({ ...base, outcome: "refused", pr: null })).toMatchObject({ tone: "bad", title: "Add agent refused, nothing was created" });
  });

  it("warns over an added agent whose setup did not finish, and not over one whose setup passed", () => {
    const base: AddAgentResult = { name: "nova", worktree: "/w", outcome: "added", status: "pending-merge", pr, labels: null, setup: null, why: "env failed" };
    expect(addNotice({ ...base, setup: stopped })).toEqual({ tone: "warn", title: "Added nova, but its setup did not finish", detail: "env failed" });
    expect(addNotice({ ...base, setup: record(step()) })).toMatchObject({ tone: "good", title: "Added nova" });
    expect(addNotice({ ...base, setup: record(step()), labels: "nova-wip" })).toMatchObject({ title: "Added nova, but its labels need a hand" });
    // A roster PR that was not opened is still the headline.
    expect(addNotice({ ...base, outcome: "pr-failed", pr: null, setup: stopped }).title).toBe("Added nova, but the roster PR was not opened");
  });

  it("paints each delete outcome", () => {
    const base: DeleteAgentResult = { name: "rafa", worktree: "/w", outcome: "deleted", pr, why: "gone" };
    expect(deleteNotice(base)).toEqual({ tone: "good", title: "Retired rafa", detail: "gone" });
    expect(deleteNotice({ ...base, pr: null, closedPr: "closed" })).toMatchObject({ tone: "good", title: "Cancelled rafa" });
    expect(deleteNotice({ ...base, pr: null, closedPr: "failed" })).toMatchObject({ tone: "warn", title: "Cancelled rafa, but its roster PR is still open" });
    // A failed close leaves the branch too; the open PR is the headline.
    expect(deleteNotice({ ...base, pr: null, closedPr: "failed", branchLeft: true }).title).toBe("Cancelled rafa, but its roster PR is still open");
    expect(deleteNotice({ ...base, pr: null, closedPr: "none", branchLeft: true }).title).toBe("Cancelled rafa, but its roster branch is still on origin");
    expect(deleteNotice({ ...base, pr: null, closedPr: "none", branchLeft: null }).tone).toBe("warn");
    expect(deleteNotice({ ...base, outcome: "pr-failed" }).tone).toBe("warn");
    expect(deleteNotice({ ...base, outcome: "refused" })).toMatchObject({ tone: "bad", title: "Refused, nothing was removed" });
  });

  it("paints each create-checkout outcome", () => {
    const base: CreateCheckoutResult = { name: "rafa", worktree: "/w", outcome: "created", labels: null, setup: null, why: "at /w" };
    expect(checkoutNotice(base)).toEqual({ tone: "good", title: "Created rafa's checkout", detail: "at /w" });
    // A checkout whose labels are missing still cannot be started, so it warns.
    expect(checkoutNotice({ ...base, labels: "rafa-wip" })).toMatchObject({
      tone: "warn",
      title: "Created rafa's checkout, but its labels need a hand",
    });
    expect(checkoutNotice({ ...base, outcome: "incomplete" })).toMatchObject({ tone: "warn", title: "rafa's worktree is there, but it was not finished" });
    expect(checkoutNotice({ ...base, outcome: "incomplete", setup: stopped })).toMatchObject({
      tone: "warn",
      title: "rafa's worktree is there, but its setup did not finish",
    });
    expect(checkoutNotice({ ...base, outcome: "incomplete", setup: record(step()) }).title).toBe("rafa's worktree is there, but it was not finished");
    expect(checkoutNotice({ ...base, outcome: "refused", why: "not on the roster" })).toEqual({
      tone: "bad",
      title: "Create checkout refused, nothing was created",
      detail: "not on the roster",
    });
  });

  it("paints a start and a project removal", () => {
    const start: StartResult = { loop: "nova", action: "start", worktree: "/w", outcome: "refused", pid: null, why: "pending", at: "" };
    expect(startNotice(start)).toEqual({ tone: "warn", title: "Start refused, nothing was started", detail: "pending" });
    expect(startNotice({ ...start, outcome: "started", pid: 9 }).tone).toBe("good");
    const removed: RemoveProjectResult = { project: "p", outcome: "refused", why: "running", running: ["/a"] };
    expect(removeNotice(removed)).toEqual({ tone: "bad", title: "Remove refused, p stays registered", detail: "running\n/a" });
    expect(removeNotice({ ...removed, outcome: "removed", running: [] }).tone).toBe("good");
  });
});

describe("a setup rerun", () => {
  it("paints each outcome", () => {
    const base: RerunSetupResult = { name: "rafa", worktree: "/w", outcome: "passed", setup: record(step()), why: "all passed" };
    expect(rerunNotice(base)).toEqual({ tone: "good", title: "Setup passed in rafa's worktree", detail: "all passed" });
    expect(rerunNotice({ ...base, outcome: "failed", setup: stopped, why: "env" })).toEqual({ tone: "warn", title: "rafa's setup did not finish", detail: "env" });
    expect(rerunNotice({ ...base, outcome: "refused", worktree: null, setup: null, why: "running" })).toEqual({
      tone: "bad",
      title: "Rerun setup refused, nothing was run",
      detail: "running",
    });
  });
});

describe("setup steps", () => {
  it("lists nothing without a record or without steps", () => {
    expect(setupLines(null)).toEqual([]);
    expect(setupLines(record())).toEqual([]);
  });

  it("says how each step ended, in config order", () => {
    const lines = setupLines(
      record(
        step(),
        step({ name: "env", state: "failed", exitCode: 2, durationMs: 4_000, output: "no .env\n" }),
        step({ name: "seed", state: "timeout", exitCode: null, durationMs: 120_400 }),
        step({ name: "spawn", state: "failed", exitCode: null, durationMs: 3, error: "ENOENT" }),
        step({ name: "late", state: "skipped", exitCode: null, durationMs: null }),
      ),
    );
    expect(lines.map(({ name, state, summary }) => ({ name, state, summary }))).toEqual([
      { name: "install", state: "passed", summary: "passed in 12.3s" },
      { name: "env", state: "failed", summary: "failed with exit code 2 after 4.0s" },
      { name: "seed", state: "timeout", summary: "timed out after 120s" },
      { name: "spawn", state: "failed", summary: "could not start: ENOENT" },
      { name: "late", state: "skipped", summary: "skipped: an earlier step did not pass" },
    ]);
    expect(lines[1]!.output).toBe("no .env\n");
    expect(lines.map((line) => line.tone)).toEqual(["good", "bad", "bad", "bad", "neutral"]);
  });
});

describe("resuming a new agent's setup", () => {
  it("lands on Merge PR while it has not merged", () => {
    expect(resumeStep(agent())).toBe("merge");
  });

  it("lands on Start once the roster lists it", () => {
    expect(resumeStep(agent({ status: "ready" }))).toBe("start");
  });
});
