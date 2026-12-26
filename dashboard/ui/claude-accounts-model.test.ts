// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ClaudeAccountsLoopView, ClaudeAccountsTargetView, ClaudeAccountsView, ClaudeAccountView } from "../contracts";
import {
  accountCounts,
  accountMark,
  accountOptions,
  agentCounts,
  agentNeed,
  agentOrder,
  agentRow,
  allAgentsRow,
  accountsByNeed,
  accountState,
  accountWho,
  attentionCount,
  choiceLine,
  defaultOnLimit,
  ENV,
  FIRST_AGENTS,
  firstWaiters,
  formAfterAccountPick,
  formChanged,
  formFromTarget,
  inheritedPolicyLine,
  INHERIT,
  keptOrder,
  limitChoices,
  limitOptions,
  loginCommand,
  NEXT_ANY,
  normalizeName,
  type RemovalGroup,
  removalGroups,
  removalImpact,
  removalLine,
  requestFromForm,
  restoreRequest,
  savedLine,
  spentAlerts,
  switchedLine,
  timeLeft,
  unregistered,
} from "./claude-accounts-model";

const account = (name: string, email: string | null = null): ClaudeAccountView => ({
  name,
  configDir: `/home/dev/.claude-${name}`,
  loggedIn: true,
  email,
  organization: null,
  limitedUntil: null,
});
const A = account("acme-a", "a@example.org");
const B = account("acme-b");
const C = account("acme-c");
const TWO = [A, B];
const THREE = [A, B, C];
const run = { verdict: "run" as const, account: "acme-a", detail: "" };
const target = (rule: ClaudeAccountsTargetView["rule"], source: ClaudeAccountsTargetView["source"]): ClaudeAccountsTargetView => ({ rule, source, choice: run });

const NOW = Date.parse("2026-11-25T12:00:00Z");
const context = (project: ClaudeAccountsTargetView | null = null) => ({ project, detected: [], now: NOW });

describe("the dropdown options", () => {
  it("offers inheriting first, then each account with who it is", () => {
    expect(accountOptions(TWO, false, context()).map((option) => option.value)).toEqual([INHERIT, "acme-a", "acme-b"]);
    expect(accountOptions(TWO, true, context()).map((option) => option.value)).toEqual([INHERIT, ENV, "acme-a", "acme-b"]);
    expect(accountOptions(TWO, false, context())[1]!.label).toBe("acme-a · a@example.org");
  });

  it("names the account every inherited option resolves to", () => {
    const project = { rule: { use: ["acme-b"], onLimit: "wait" as const }, source: "config" as const, choice: { ...run, account: "acme-b" } };
    const found = [{ configDir: "/home/dev/.claude", suggestedName: "claude", loggedIn: true, email: "dev@example.org", organization: null, registeredAs: null }];
    const loopOptions = accountOptions(TWO, true, { project, detected: found, now: NOW });
    expect(loopOptions[0]!.label).toBe("Same as All agents (acme-b)");
    expect(loopOptions[1]!.label).toBe("Machine login · /home/dev/.claude · dev@example.org");
    expect(accountOptions(TWO, false, context(project))[0]!.label).toBe("Project config (acme-b)");
    expect(accountOptions(TWO, false, context(null))[0]!.label).toBe("Machine login");
    expect(accountOptions(TWO, true, context(null))[0]!.label).toBe("Same as All agents (machine login)");
    const ownConfig = { rule: { use: ["acme-a"], onLimit: "stop" as const }, source: "config-loop" as const, choice: run };
    expect(accountOptions(TWO, true, { ...context(project), self: ownConfig })[0]!.label).toBe("Project config (acme-a)");
    expect(inheritedPolicyLine(true, project, TWO, { account: INHERIT, onLimit: "wait" }, ownConfig)).toBe("From project config: stop");
  });

  it("disables an account that is not logged in and marks a spent one", () => {
    const out = { ...B, loggedIn: false };
    const spent = { ...C, limitedUntil: "2026-11-25T14:14:00Z" };
    const options = accountOptions([A, out, spent], false, context());
    expect(options[2]).toEqual({ value: "acme-b", label: "acme-b · not logged in", disabled: true });
    expect(options[3]).toEqual({ value: "acme-c", label: "acme-c · out of usage, 2 h 14 m" });
  });

  it("offers waiting, switching to each other account, any of them, and stopping", () => {
    expect(limitOptions(TWO, "acme-a").map((option) => option.value)).toEqual(["wait", "next:acme-b", "stop"]);
    expect(limitOptions(THREE, "acme-a").map((option) => option.value)).toEqual(["wait", "next:acme-b", "next:acme-c", NEXT_ANY, "stop"]);
  });
});

describe("the default policy", () => {
  it("switches when there is another account, and waits only when there is none", () => {
    expect(defaultOnLimit([A], "acme-a")).toBe("wait");
    expect(defaultOnLimit(TWO, "acme-a")).toBe("next:acme-b");
    expect(defaultOnLimit(THREE, "acme-a")).toBe(NEXT_ANY);
  });

  it("never defaults to switching to an account that is not logged in", () => {
    expect(defaultOnLimit([A, { ...B, loggedIn: false }], "acme-a")).toBe("wait");
    expect(defaultOnLimit([A, B, { ...C, loggedIn: false }], "acme-a")).toBe("next:acme-b");
    const D = { ...account("acme-d"), loggedIn: false };
    expect(defaultOnLimit([A, B, C, D], "acme-a")).toBe("next:acme-b");
  });

  it("applies to a fresh pick, and a change between accounts keeps the policy set", () => {
    expect(formAfterAccountPick({ account: INHERIT, onLimit: "wait" }, "acme-a", THREE)).toEqual({ account: "acme-a", onLimit: NEXT_ANY });
    expect(formAfterAccountPick({ account: "acme-a", onLimit: "stop" }, "acme-b", THREE)).toEqual({ account: "acme-b", onLimit: "stop" });
    expect(formAfterAccountPick({ account: "acme-a", onLimit: "next:acme-b" }, "acme-b", TWO)).toEqual({ account: "acme-b", onLimit: "next:acme-a" });
  });

  it("shows what an inheriting row follows instead of a dash", () => {
    const project = target({ use: ["acme-a", "acme-b", "acme-c"], onLimit: "next" }, "override-project");
    expect(inheritedPolicyLine(true, project, THREE, { account: INHERIT, onLimit: "wait" })).toBe("Same as All agents: switch to any other");
    expect(inheritedPolicyLine(true, target({ use: ["acme-a"], onLimit: "stop" }, "config"), THREE, { account: INHERIT, onLimit: "wait" })).toBe("Same as All agents: stop");
    expect(inheritedPolicyLine(true, null, THREE, { account: ENV, onLimit: "wait" })).toBe("Machine login: no switching");
    expect(inheritedPolicyLine(false, target({ use: ["acme-a", "acme-b"], onLimit: "next" }, "config"), THREE, { account: INHERIT, onLimit: "wait" })).toBe(
      "From project config: switch to acme-b",
    );
  });
});

describe("a row's form", () => {
  it("shows a rule from the committed config as the inherited choice", () => {
    expect(formFromTarget(target({ use: ["acme-a"], onLimit: "wait" }, "config"), false, false, TWO)).toEqual({ account: INHERIT, onLimit: "wait" });
    expect(formFromTarget(target({ use: ["acme-a"], onLimit: "stop" }, "override-project"), true, false, TWO)).toEqual({ account: INHERIT, onLimit: "wait" });
  });

  it("reads this host's override back into the dropdowns", () => {
    expect(formFromTarget(target({ use: ["acme-a"], onLimit: "stop" }, "override-project"), false, false, TWO)).toEqual({ account: "acme-a", onLimit: "stop" });
    expect(formFromTarget(target({ use: ["acme-b", "acme-a"], onLimit: "next" }, "override"), true, true, TWO)).toEqual({ account: "acme-b", onLimit: "next:acme-a" });
    expect(formFromTarget(target({ use: ["acme-a", "acme-c", "acme-b"], onLimit: "next" }, "override"), true, true, THREE)).toEqual({
      account: "acme-a",
      onLimit: NEXT_ANY,
    });
    expect(formFromTarget(target(null, "override"), true, true, TWO)).toEqual({ account: ENV, onLimit: "wait" });
  });

  it("turns a pick into the request that writes it", () => {
    expect(requestFromForm("*", { account: INHERIT, onLimit: "wait" }, TWO)).toEqual({ action: "unassign", target: "*" });
    expect(requestFromForm("ralph", { account: ENV, onLimit: "wait" }, TWO)).toEqual({ action: "assign-env", target: "ralph" });
    expect(requestFromForm("ralph", { account: "acme-a", onLimit: "stop" }, TWO)).toEqual({ action: "assign", target: "ralph", use: ["acme-a"], onLimit: "stop" });
    expect(requestFromForm("*", { account: "acme-b", onLimit: "next:acme-a" }, TWO)).toEqual({ action: "assign", target: "*", use: ["acme-b", "acme-a"], onLimit: "next" });
    expect(requestFromForm("*", { account: "acme-c", onLimit: NEXT_ANY }, THREE)).toEqual({
      action: "assign",
      target: "*",
      use: ["acme-c", "acme-a", "acme-b"],
      onLimit: "next",
    });
  });

  it("round-trips every option through the request and back", () => {
    for (const primary of THREE) {
      for (const option of limitOptions(THREE, primary.name)) {
        const form = { account: primary.name, onLimit: option.value };
        const request = requestFromForm("ralph", form, THREE);
        if (request.action !== "assign") throw new Error("expected an assign");
        expect(formFromTarget(target({ use: request.use, onLimit: request.onLimit }, "override"), true, true, THREE)).toEqual(form);
      }
    }
  });

  it("counts a limit change only once an account is picked", () => {
    expect(formChanged({ account: INHERIT, onLimit: "wait" }, { account: INHERIT, onLimit: "stop" })).toBe(false);
    expect(formChanged({ account: "acme-a", onLimit: "wait" }, { account: "acme-a", onLimit: "stop" })).toBe(true);
    expect(formChanged({ account: INHERIT, onLimit: "wait" }, { account: "acme-a", onLimit: "wait" })).toBe(true);
  });
});

describe("what a row runs on now", () => {
  const format = (iso: string) => `<${iso}>`;
  it("says the account, the wait and the stop with its reset", () => {
    expect(choiceLine({ verdict: "default", account: null, detail: "" }, format)).toEqual({ text: "Runs on the machine login", tone: "neutral" });
    expect(choiceLine({ verdict: "run", account: "acme-a", detail: "" }, format)).toEqual({ text: "Runs on acme-a", tone: "good" });
    expect(choiceLine({ verdict: "wait", account: "acme-a", detail: "waiting for acme-a to reset at 2026-11-25T15:00:00Z" }, format)).toEqual({
      text: "Waiting for acme-a until <2026-11-25T15:00:00Z>",
      tone: "warn",
    });
    expect(choiceLine({ verdict: "stop", account: "acme-a", detail: "acme-a is at its usage limit until 2026-11-25T15:00:00Z and onLimit is stop" }, format).tone).toBe("bad");
  });
});

describe("found accounts", () => {
  it("lists only the unregistered ones", () => {
    const found = { configDir: "/x", suggestedName: "x", loggedIn: true, email: null, organization: null };
    expect(unregistered([{ ...found, registeredAs: "x" }, { ...found, configDir: "/y", registeredAs: null }]).map((entry) => entry.configDir)).toEqual(["/y"]);
  });
});

describe("feedback and small helpers", () => {
  it("says what a saved change does and when", () => {
    expect(savedLine("ralph", { account: "acme-a", onLimit: "wait" }, null)).toBe("Saved · ralph runs on acme-a from its next iteration");
    expect(savedLine("*", { account: "acme-a", onLimit: "wait" }, null)).toBe("Saved · Every agent runs on acme-a from its next iteration");
    expect(savedLine("ralph", { account: INHERIT, onLimit: "wait" }, { ...target(null, "config"), choice: { ...run, account: "acme-b" } })).toBe(
      "Saved · ralph follows All agents (acme-b) from its next iteration",
    );
    expect(savedLine("ralph", { account: ENV, onLimit: "wait" }, null)).toBe("Saved · ralph runs on the machine login from its next iteration");
  });

  it("counts time left in the largest units that matter", () => {
    expect(timeLeft("2026-11-25T14:14:30Z", NOW)).toBe("2 h 14 m");
    expect(timeLeft("2026-11-25T12:45:00Z", NOW)).toBe("45 m");
    expect(timeLeft("2026-11-25T14:00:00Z", NOW)).toBe("2 h");
    expect(timeLeft("2026-11-27T15:00:00Z", NOW)).toBe("2 d 3 h");
    expect(timeLeft("2026-11-25T12:00:10Z", NOW)).toBe("under a minute");
  });

  it("shows and copies the login line quoted as the CLI quotes it", () => {
    expect(loginCommand("/home/dev/.claude-work")).toBe("CLAUDE_CONFIG_DIR=/home/dev/.claude-work claude");
    expect(loginCommand("/home/dev/my claude")).toBe("CLAUDE_CONFIG_DIR='/home/dev/my claude' claude");
    expect(loginCommand("/home/dev/it's")).toBe("CLAUDE_CONFIG_DIR='/home/dev/it'\\''s' claude");
  });

  it("restores a row's rule exactly as it was read, not as the form folds it", () => {
    const long = target({ use: ["acme-a", "acme-c"], onLimit: "next" }, "override");
    expect(restoreRequest("ralph", long, true, true)).toEqual({ action: "assign", target: "ralph", use: ["acme-a", "acme-c"], onLimit: "next" });
    expect(restoreRequest("ralph", long, true, false)).toEqual({ action: "unassign", target: "ralph" });
    expect(restoreRequest("ralph", target(null, "override"), true, true)).toEqual({ action: "assign-env", target: "ralph" });
    expect(restoreRequest("*", target({ use: ["acme-a"], onLimit: "wait" }, "config"), false, false)).toEqual({ action: "unassign", target: "*" });
  });

  it("lowercases a typed name and joins its words", () => {
    expect(normalizeName("  Work Laptop ")).toBe("work-laptop");
  });

  it("counts the accounts that need attention", () => {
    expect(attentionCount([A, { ...B, loggedIn: false }, { ...C, limitedUntil: "2026-11-25T13:00:00Z" }], NOW)).toBe(2);
    expect(attentionCount([{ ...C, limitedUntil: "2026-11-25T11:00:00Z" }], NOW)).toBe(0);
  });
});

const loop = (name: string, own: boolean, rule: ClaudeAccountsTargetView["rule"], choice: ClaudeAccountsTargetView["choice"]): ClaudeAccountsLoopView => ({
  loop: name,
  own,
  rule,
  source: own ? "override" : "override-project",
  choice,
});
const waiting = (account: string) => ({ verdict: "wait" as const, account, detail: "" });

describe("a spent account", () => {
  const spentA = { ...A, limitedUntil: "2026-11-25T14:00:00Z" };
  const view = (project: ClaudeAccountsTargetView | null, loops: ClaudeAccountsLoopView[]): ClaudeAccountsView => ({
    accounts: [spentA, B, C],
    detected: [],
    project,
    loops,
    problems: [],
    problem: null,
  });

  it("raises one alert with who waits, and switches the rule each agent follows", () => {
    const project = { rule: { use: ["acme-a"], onLimit: "wait" as const }, source: "override-project" as const, choice: waiting("acme-a") };
    const loops = [
      loop("coder", false, project.rule, waiting("acme-a")),
      loop("triager", true, { use: ["acme-a"], onLimit: "wait" }, waiting("acme-a")),
      loop("medic", true, { use: ["acme-c"], onLimit: "wait" }, run),
      { ...loop("reviewer", false, { use: ["acme-a"], onLimit: "wait" }, waiting("acme-a")), source: "config-loop" as const },
    ];
    const [alert, ...rest] = spentAlerts(view(project, loops), NOW);
    expect(rest).toEqual([]);
    expect(alert).toMatchObject({ account: "acme-a", loops: ["coder", "triager", "reviewer"], switchTo: "acme-b" });
    expect(alert!.requests.map((request) => ("target" in request ? request.target : null))).toEqual(["*", "triager", "reviewer"]);
  });

  it("raises nothing when nobody waits on it", () => {
    expect(spentAlerts(view(null, [loop("medic", true, { use: ["acme-c"], onLimit: "wait" }, run)]), NOW)).toEqual([]);
  });
});

describe("removing an account", () => {
  it("names each agent it moves and where to", () => {
    const project = target({ use: ["acme-a", "acme-b"], onLimit: "next" }, "override-project");
    const loops = [
      loop("coder", false, project.rule, run),
      loop("triager", true, { use: ["acme-a"], onLimit: "wait" }, run),
      loop("medic", true, { use: ["acme-c"], onLimit: "wait" }, run),
    ];
    expect(removalImpact({ accounts: THREE, project, loops }, "acme-a")).toEqual([
      { who: "All agents (coder)", fallsTo: "acme-b", toMachine: false, keeps: false },
      { who: "triager", fallsTo: "machine login", toMachine: true, keeps: false },
    ]);
    expect(removalImpact({ accounts: THREE, project, loops }, "acme-b")).toEqual([{ who: "All agents (coder)", fallsTo: "acme-a", toMachine: false, keeps: true }]);
    // Running on the fallback now (its first account spent): removing it moves the agent.
    const switched = { ...project, choice: { verdict: "run" as const, account: "acme-b", detail: "" } };
    expect(removalImpact({ accounts: THREE, project: switched, loops }, "acme-b")).toEqual([{ who: "All agents (coder)", fallsTo: "acme-a", toMachine: false, keeps: false }]);
    expect(removalImpact({ accounts: THREE, project, loops }, "acme-x")).toEqual([]);
  });
});

describe("the agents on a phone", () => {
  const stopped = { verdict: "stop" as const, account: "acme-a", detail: "" };
  const byDefault = { verdict: "default" as const, account: null, detail: "" };
  const agent = (name: string, choice: ClaudeAccountsTargetView["choice"]) => loop(name, false, null, choice);
  const crew = [
    agent("coder", run),
    agent("triager", waiting("acme-a")),
    agent("medic", stopped),
    agent("doctor", byDefault),
    agent("reviewer", waiting("acme-a")),
    agent("clerk", stopped),
  ];

  it("counts who is stopped, waiting and running", () => {
    expect([stopped, waiting("acme-a"), run, byDefault].map(agentNeed)).toEqual(["stopped", "waiting", "running", "running"]);
    expect(agentCounts(crew)).toEqual({ stopped: 2, waiting: 2, running: 2 });
    expect(agentCounts([])).toEqual({ stopped: 0, waiting: 0, running: 0 });
  });

  it("lists who needs a hand first, in crew order inside each state", () => {
    expect(agentOrder(crew, null)).toEqual({ filter: null, names: ["medic", "clerk", "triager", "reviewer", "coder", "doctor"], first: FIRST_AGENTS });
    expect(agentOrder(crew, "stopped").names).toEqual(["medic", "clerk"]);
    expect(agentOrder(crew, "waiting").names).toEqual(["triager", "reviewer"]);
    expect(agentOrder(crew, "running").names).toEqual(["coder", "doctor"]);
  });

  it("shows every agent that needs a hand, even past the first eight", () => {
    const many = Array.from({ length: 20 }, (_, at) => agent(`acme-${at}`, at % 2 === 0 ? run : at % 4 === 1 ? stopped : waiting("acme-a")));
    const order = agentOrder(many, null);
    expect(order.first).toBe(10);
    const needs = new Map(many.map((entry) => [entry.loop, agentNeed(entry.choice)]));
    expect(order.names.slice(0, order.first).map((name) => needs.get(name))).toEqual([...Array(5).fill("stopped"), ...Array(5).fill("waiting")]);
    expect(order.names.slice(order.first).every((name) => needs.get(name) === "running")).toBe(true);
    expect(agentOrder(many, "running").first).toBe(FIRST_AGENTS);
  });

  it("moves no name when a poll changes states, and gives the same object back", () => {
    const flipped = crew.map((entry) => ({ ...entry, choice: agentNeed(entry.choice) === "running" ? stopped : run }));
    for (const filter of [null, "waiting"] as const) {
      const order = agentOrder(crew, filter);
      expect(keptOrder(order, crew)).toBe(order);
      // Under "waiting", nobody listed matches any more and nobody new does.
      expect(keptOrder(order, flipped)).toBe(order);
    }
  });

  it("drops a loop that left the roster and adds a new one that matches last", () => {
    const order = agentOrder(crew, null);
    const without = crew.filter((entry) => entry.loop !== "clerk");
    expect(keptOrder(order, without)).toEqual({ ...order, names: ["medic", "triager", "reviewer", "coder", "doctor"] });
    expect(keptOrder(order, [agent("sentinel", stopped), ...crew])).toEqual({ ...order, names: [...order.names, "sentinel"] });
    const waiters = agentOrder(crew, "waiting");
    expect(keptOrder(waiters, [agent("sentinel", run), ...crew])).toBe(waiters);
    expect(keptOrder(waiters, [agent("sentinel", waiting("acme-a")), ...crew]).names).toEqual(["triager", "reviewer", "sentinel"]);
  });

  it("keeps the order over a read that lists nobody, and sets it when it opened on one", () => {
    const order = agentOrder(crew, null);
    expect(keptOrder(order, [])).toBe(order);
    expect(keptOrder(agentOrder([], null), crew)).toEqual(order);
  });

  it("turns off a fallback that is not logged in", () => {
    const options = limitChoices([A, { ...B, loggedIn: false }, C], "acme-a");
    expect(options.filter((option) => option.disabled)).toEqual([{ value: "next:acme-b", label: "Switch to acme-b · not logged in", disabled: true }]);
    expect(options.map((option) => option.value)).toEqual(limitOptions(THREE, "acme-a").map((option) => option.value));
  });

  it("says who a switch moved", () => {
    expect(switchedLine({ loops: ["coder"], switchTo: "acme-b" })).toBe("Saved · coder moves to acme-b from its next iteration");
    expect(switchedLine({ loops: ["coder", "medic"], switchTo: "acme-b" })).toBe("Saved · 2 agents move to acme-b from their next iteration");
  });

  it("names where a row's account comes from only when it is not the project's default", () => {
    const format = (iso: string) => `<${iso}>`;
    const rule = { use: ["acme-a"], onLimit: "wait" as const };
    expect(agentRow(loop("coder", true, rule, run), format)).toEqual({ text: "Runs on acme-a", tone: "good", source: "Override" });
    expect(agentRow(loop("coder", false, rule, waiting("acme-a")), format)).toEqual({ text: "Waiting for acme-a", tone: "warn", source: null });
    expect(agentRow({ ...agent("coder", byDefault), source: "none" }, format)).toEqual({ text: "Runs on the machine login", tone: "neutral", source: null });
    expect(agentRow({ ...loop("coder", false, rule, stopped), source: "config-loop" }, format)).toMatchObject({ tone: "bad", source: "Project config" });
  });

  it("says the project's account and what happens when it runs out", () => {
    const row = (use: string[], onLimit: "wait" | "next" | "stop") => allAgentsRow(target({ use, onLimit }, "override-project"), THREE);
    expect(row(["acme-a"], "wait")).toEqual({ account: "acme-a", onLimit: "Out of usage: wait" });
    expect(row(["acme-b", "acme-a"], "next")).toEqual({ account: "acme-b", onLimit: "Out of usage: switch to acme-a" });
    expect(row(["acme-a", "acme-b", "acme-c"], "next")).toEqual({ account: "acme-a", onLimit: "Out of usage: switch to any other" });
    expect(row(["acme-a"], "stop")).toEqual({ account: "acme-a", onLimit: "Out of usage: stop" });
    const none = { account: "Machine login", onLimit: "No switching" };
    expect(allAgentsRow(null, THREE)).toEqual(none);
    expect(allAgentsRow(target(null, "none"), THREE)).toEqual(none);
  });

  it("names as many waiting agents as fit, and at least one", () => {
    const names = ["coder", "medic", "clerk"];
    expect(firstWaiters(names)).toEqual({ shown: names, more: 0 });
    // "coder, medic" is 12 characters.
    expect(firstWaiters(names, 12)).toEqual({ shown: ["coder", "medic"], more: 1 });
    expect(firstWaiters(names, 11)).toEqual({ shown: ["coder"], more: 2 });
    expect(firstWaiters(names, 2)).toEqual({ shown: ["coder"], more: 2 });
    expect(firstWaiters([])).toEqual({ shown: [], more: 0 });
  });
});

describe("the accounts on a phone", () => {
  const until = "2026-11-25T14:03:00Z";
  const spent = (name: string, limitedUntil = until): ClaudeAccountView => ({ ...account(name), limitedUntil });
  const out = (name: string): ClaudeAccountView => ({ ...account(name), loggedIn: false });
  const both = { ...spent("both"), loggedIn: false };
  const past = spent("past", "2026-11-25T11:00:00Z");
  const all = [A, out("out-1"), spent("spent-1"), both, past, spent("spent-2"), out("out-2")];

  it("reads one state per account, logged out before limited", () => {
    expect(all.map((entry) => accountState(entry, NOW))).toEqual(["available", "logged-out", "limited", "logged-out", "available", "limited", "logged-out"]);
  });

  it("lists the ones in need first and keeps the order given inside each state", () => {
    const given = [...all];
    expect(accountsByNeed(given, NOW).map((entry) => entry.name)).toEqual(["spent-1", "spent-2", "out-1", "both", "out-2", "acme-a", "past"]);
    expect(given).toEqual(all);
  });

  it("marks each state, with the minutes written out", () => {
    expect(accountMark(spent("x"), NOW)).toEqual({ tone: "warn", label: "Resets in 2 h 3 min" });
    expect(accountMark(spent("x", "2026-11-25T12:45:00Z"), NOW).label).toBe("Resets in 45 min");
    expect(accountMark(spent("x", "2026-11-25T14:00:00Z"), NOW).label).toBe("Resets in 2 h");
    expect(accountMark(spent("x", "2026-11-26T14:03:00Z"), NOW).label).toBe("Resets in 1 d 2 h");
    expect(accountMark(spent("x", "2026-11-25T12:00:30Z"), NOW).label).toBe("Resets in under a minute");
    expect(accountMark(both, NOW)).toEqual({ tone: "warn", label: "Not logged in" });
    expect(accountMark(past, NOW)).toEqual({ tone: "good", label: "Available" });
  });

  it("says who an account is, and never calls a login without an address logged out", () => {
    expect(accountWho(A)).toBe("a@example.org");
    expect(accountWho(B)).toBe("Logged in, address unknown");
    expect(accountWho(out("x"))).toBe("No login yet");
  });

  it("names the accounts the attention count counts, and counts the found ones", () => {
    const found = { configDir: "/home/dev/.claude", suggestedName: "claude", loggedIn: true, email: null, organization: null, registeredAs: null };
    const counts = accountCounts({ accounts: all, detected: [found, { ...found, registeredAs: "acme-a" }] }, NOW);
    expect(counts).toEqual({ limited: ["spent-1", "spent-2"], loggedOut: ["out-1", "both", "out-2"], found: 1 });
    expect(counts.limited.length + counts.loggedOut.length).toBe(attentionCount(all, NOW));
    expect(accountCounts({ accounts: [], detected: [] }, NOW)).toEqual({ limited: [], loggedOut: [], found: 0 });
  });
});

describe("removing an account, by outcome", () => {
  const only = { use: ["acme-a"], onLimit: "wait" as const };
  const config = (name: string, rule: ClaudeAccountsTargetView["rule"]): ClaudeAccountsLoopView => ({ ...loop(name, false, rule, run), source: "config-loop" });

  it("puts followers, own rules and committed loop rules that land together in one group, in the page's order", () => {
    const loops = [loop("medic", true, only, run), loop("coder", false, only, run), config("triager", only), loop("clerk", false, only, run)];
    expect(removalGroups({ accounts: THREE, project: target(only, "config"), loops }, "acme-a")).toEqual([
      { fallsTo: "machine login", toMachine: true, keeps: false, agents: ["medic", "coder", "triager", "clerk"], project: false },
    ]);
  });

  it("orders the machine login first, then other moves, then who keeps running", () => {
    const project = target({ use: ["acme-b", "acme-a"], onLimit: "next" }, "override-project");
    const onB = { ...run, account: "acme-b" };
    const loops = [
      loop("coder", false, project.rule, onB),
      loop("triager", true, { use: ["acme-a", "acme-b"], onLimit: "next" }, run),
      loop("medic", true, { use: ["acme-c"], onLimit: "wait" }, { ...run, account: "acme-c" }),
      loop("clerk", true, only, run),
    ];
    const groups = removalGroups({ accounts: THREE, project: { ...project, choice: onB }, loops }, "acme-a");
    expect(groups).toEqual([
      { fallsTo: "machine login", toMachine: true, keeps: false, agents: ["clerk"], project: false },
      { fallsTo: "acme-b", toMachine: false, keeps: false, agents: ["triager"], project: false },
      { fallsTo: "acme-b", toMachine: false, keeps: true, agents: ["coder"], project: false },
    ]);
  });

  it("says the project's default changes only when no loop follows it", () => {
    const own = loop("medic", true, { use: ["acme-a", "acme-b"], onLimit: "next" }, run);
    expect(removalGroups({ accounts: THREE, project: target(only, "config"), loops: [own] }, "acme-a")).toEqual([
      { fallsTo: "machine login", toMachine: true, keeps: false, agents: [], project: true },
      { fallsTo: "acme-b", toMachine: false, keeps: false, agents: ["medic"], project: false },
    ]);
    expect(removalGroups({ accounts: THREE, project: target(own.rule, "config"), loops: [own] }, "acme-a")).toEqual([
      { fallsTo: "acme-b", toMachine: false, keeps: false, agents: ["medic"], project: true },
    ]);
  });

  it("has nothing to say for an account no rule names", () => {
    expect(removalGroups({ accounts: THREE, project: target(only, "config"), loops: [loop("coder", false, only, run)] }, "acme-c")).toEqual([]);
    expect(removalGroups({ accounts: THREE, project: null, loops: [loop("coder", false, null, run)] }, "acme-a")).toEqual([]);
  });

  it("writes each group as a line, singular and plural", () => {
    const group = (agents: number, keeps: boolean, fallsTo: string): RemovalGroup => ({
      fallsTo,
      toMachine: fallsTo === "machine login",
      keeps,
      agents: Array.from({ length: agents }, (_, index) => `loop-${index}`),
      project: agents === 0,
    });
    expect(removalLine(group(9, false, "machine login"))).toBe("9 agents move to machine login");
    expect(removalLine(group(1, false, "acme-b"))).toBe("1 agent moves to acme-b");
    expect(removalLine(group(1, true, "acme-a"))).toBe("1 agent keeps acme-a");
    expect(removalLine(group(2, true, "acme-a"))).toBe("2 agents keep acme-a");
    expect(removalLine(group(0, false, "acme-b"))).toBe("The project's default moves to acme-b");
    expect(removalLine(group(0, true, "acme-a"))).toBe("The project's default keeps acme-a");
  });
});
