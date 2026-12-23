// @vitest-environment node
/**
 * Agents of a project whose roster is its own (#927), over a fake adapter per
 * repository: what is asked before anything is made, what a fault in one
 * repository leaves standing, and what a removal waits for.
 */
import { describe, expect, it } from "vitest";

import type { AgentsAdapter } from "./agents-adapter";
import { addToCrew, createCrewCheckouts, deleteFromCrew, listCrew, relabelCrew, removeCrewProject, rerunCrewSetup, type CrewDeps } from "./crew";
import type { Liveness, LoopRole, WorktreeSetupRecord } from "./contracts";

interface RepoFake {
  /** False: no config on the base branch yet. "merged": there, and in no checkout. */
  configured?: boolean | "merged";
  base?: string;
  steps?: string[];
  /** Loop name to the liveness of its supervisor; each has a worktree. */
  worktrees?: Record<string, Liveness>;
  dirty?: string[];
  addFails?: boolean;
  setupFails?: boolean;
  labelFails?: boolean;
}

function crew(fakes: { api?: RepoFake; web?: RepoFake } = {}, over: { refuses?: (edit: object, dryRun: boolean) => string | null } = {}) {
  const calls: string[] = [];
  const roster: { name: string; role: LoopRole }[] = [{ name: "ralph", role: "coder" }, { name: "tia", role: "triager" }];
  const repo = (key: "api" | "web") => {
    const fake = fakes[key] ?? {};
    const home = key === "api";
    const pathOf = (name: string): string => (home ? `/ws/acme/${name}-loop` : `/ws/acme/${key}/${name}-loop`);
    const there = new Map(Object.entries(fake.worktrees ?? {}).map(([name, liveness]) => [pathOf(name), { name, liveness }]));
    const step = (what: string, fails = false) => {
      calls.push(`${key}: ${what}`);
      return Promise.resolve(fails ? { ok: false as const, why: "no space left" } : { ok: true as const });
    };
    const agents = {
      root: `/w/${key}`,
      project: "acme",
      worktreeFor: pathOf,
      readConfig: ({ ref }: { ref?: string } = {}) =>
        Promise.resolve(
          fake.configured === false || (fake.configured === "merged" && ref !== "origin/develop")
            ? { ok: false, why: "no .ralph/config.json on origin/main" }
            : {
                ok: true,
                value: {
                  repo: `example-org/${key}`, baseBranch: fake.base ?? "main", loops: roster.map(({ name }) => name), roster: [...roster], rosterWhy: null,
                  worktreeSetup: (fake.steps ?? []).map((name) => ({ name, command: name, timeoutSeconds: 60, installsDependencies: false })),
                },
              },
        ),
      listWorktrees: () => Promise.resolve({ ok: true, value: [{ path: `/w/${key}`, main: true }, ...[...there.keys()].map((path) => ({ path, main: false }))] }),
      readLoopName: (path: string) => there.get(path)?.name ?? null,
      fetch: (base: string) => step(`fetch ${base}`),
      addWorktree: (path: string, ref: string) => {
        if (fake.addFails !== true) there.set(path, { name: "", liveness: "dead" });
        return step(`add ${path} at ${ref}`, fake.addFails);
      },
      provisionWorktree: (path: string, name: string) => void there.set(path, { name, liveness: "dead" }),
      runWorktreeSetup: (_path: string, steps: readonly { name: string }[]): Promise<WorktreeSetupRecord> => {
        calls.push(`${key}: setup`);
        return Promise.resolve({
          ranAt: "2026-12-20T00:00:00.000Z",
          steps: steps.map(({ name }) => ({ name, command: name, state: fake.setupFails === true ? "failed" : "passed", durationMs: 1, exitCode: fake.setupFails === true ? 1 : 0, output: "", truncated: false, limitMs: 60_000, error: null })),
        } as WorktreeSetupRecord);
      },
      labels: (name: string) => Promise.resolve({ ok: true, value: [`${name}-wip`] }),
      listLabels: () => Promise.resolve({ ok: true, value: [] }),
      createLabel: (at: string, label: string) => step(`label ${at} ${label}`, fake.labelFails),
      setupRunning: () => false,
      worktreeExists: () => true,
      status: (path: string) => Promise.resolve({ ok: true, value: (fake.dirty ?? []).some((name) => pathOf(name) === path) ? " M a.ts" : "" }),
      supervisors: () => Promise.resolve({ ok: true, value: [...there].map(([worktree, { liveness }]) => ({ worktree, liveness })) }),
      removeWorktree: (path: string) => {
        there.delete(path);
        return step(`remove ${path}`);
      },
    } as unknown as AgentsAdapter;
    return { key, home, agents, baseBranch: () => Promise.resolve(fake.configured === "merged" ? "develop" : null) };
  };
  const [api, web] = [repo("api"), repo("web")];
  const deps: CrewDeps = {
    agents: api.agents,
    crew: {
      repos: [api, web],
      roster: (edit, dryRun) => {
        const why = over.refuses?.(edit, dryRun) ?? null;
        if (why !== null) return Promise.resolve({ ok: false, why });
        if (!dryRun) {
          calls.push(`roster ${JSON.stringify(edit)}`);
          if ("add" in edit) roster.push({ name: edit.add, role: edit.role });
          else roster.splice(roster.findIndex(({ name }) => name === edit.remove), 1);
        }
        return Promise.resolve({ ok: true });
      },
    },
  };
  /** The changes made, fetches aside. */
  const made = () => calls.filter((call) => !call.includes(": fetch"));
  return { deps, made, roster: () => roster.map(({ name }) => name) };
}

describe("adding an agent", () => {
  it("makes a worktree in each repository, at that one's base branch, and one roster entry last", async () => {
    const m = crew({ web: { base: "develop", steps: ["install"] } });
    const answer = await addToCrew(m.deps, { name: "nova" });
    expect(answer).toMatchObject({ outcome: "added", status: "ready", pr: null, repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
    expect(m.made().slice(0, -1).sort()).toEqual([
      "api: add /ws/acme/nova-loop at origin/main",
      "api: label example-org/api nova-wip",
      "web: add /ws/acme/web/nova-loop at origin/develop",
      "web: label example-org/web nova-wip",
      "web: setup",
    ]);
    expect(m.made().at(-1)).toBe('roster {"add":"nova","role":"coder"}');
    expect((await listCrew(m.deps)).roster.map(({ name }) => name)).toEqual(["ralph", "tia", "nova"]);
  });

  it("makes one worktree, at home, for a role that runs there alone", async () => {
    const m = crew();
    expect(await addToCrew(m.deps, { name: "cleo", role: "clerk" })).toMatchObject({ outcome: "added", repos: [{ repo: "api" }] });
    expect(m.made().some((call) => call.startsWith("web:"))).toBe(false);
  });

  it("makes nothing when the harness refuses the name, or one repository has a worktree in its place", async () => {
    const refused = crew({}, { refuses: () => "nova is a branch prefix another agent has" });
    expect(await addToCrew(refused.deps, { name: "nova" })).toMatchObject({ outcome: "refused", why: "nova is a branch prefix another agent has" });
    expect(refused.made()).toEqual([]);
    const listed = crew();
    expect(await addToCrew(listed.deps, { name: "ralph" })).toMatchObject({ outcome: "refused", why: expect.stringContaining("already an agent of this project") });
    expect(listed.made()).toEqual([]);
  });

  it("passes over a repository that is not set up, and says so", async () => {
    const m = crew({ web: { configured: false } });
    const answer = await addToCrew(m.deps, { name: "nova" });
    expect(answer).toMatchObject({ outcome: "added", repos: [{ repo: "api", ok: true }], why: expect.stringContaining("web is not set up yet") });
  });

  it("reads the config off the base branch while no checkout of the repository has it", async () => {
    const m = crew({ web: { configured: "merged", base: "develop" } });
    expect(await addToCrew(m.deps, { name: "nova" })).toMatchObject({ outcome: "added", repos: [{ ok: true }, { repo: "web", ok: true }] });
    expect(m.made()).toContain("web: add /ws/acme/web/nova-loop at origin/develop");
  });

  it("names the repository that failed, and keeps what the other got", async () => {
    const m = crew({ web: { addFails: true } });
    const answer = await addToCrew(m.deps, { name: "nova" });
    expect(answer).toMatchObject({ outcome: "added", repos: [{ repo: "api", ok: true }, { repo: "web", ok: false, why: expect.stringContaining("no space left") }] });
    // Create checkout makes the one that is missing.
    expect(m.roster()).toContain("nova");
  });

  it("says when a setup did not pass, or a label was not made, with its repository", async () => {
    const setup = await addToCrew(crew({ web: { steps: ["install"], setupFails: true } }).deps, { name: "nova" });
    expect(setup).toMatchObject({ outcome: "added", setup: { steps: [{ state: "failed" }] }, repos: [{ ok: true }, { repo: "web", ok: false, outcome: "incomplete" }] });
    const labels = await addToCrew(crew({ web: { labelFails: true } }).deps, { name: "nova" });
    expect(labels.labels).toBe("web: these labels could not be created: nova-wip");
  });

  it("goes on where it stopped, when the roster could not be written the first time", async () => {
    let broken = true;
    const m = crew({}, { refuses: (_edit, dryRun) => (broken && !dryRun ? "the project file is locked" : null) });
    expect(await addToCrew(m.deps, { name: "nova" })).toMatchObject({ outcome: "pr-failed", why: expect.stringContaining("Add it again to finish") });
    broken = false;
    expect(await addToCrew(m.deps, { name: "nova" })).toMatchObject({ outcome: "added" });
    expect(m.made().filter((call) => call.includes(": add "))).toHaveLength(2);
  });
});

describe("an agent the project had before a repository joined", () => {
  it("gets the worktree it lacks, and the one it has is left alone", async () => {
    const m = crew({ api: { worktrees: { ralph: "alive" } } });
    expect(await createCrewCheckouts(m.deps, { name: "ralph" })).toMatchObject({ outcome: "created", worktree: "/ws/acme/web/ralph-loop", repos: [{ repo: "web", ok: true }] });
    expect(m.made()).toEqual(["web: add /ws/acme/web/ralph-loop at origin/main", "web: label example-org/web ralph-wip"]);
    expect(await createCrewCheckouts(m.deps, { name: "ralph" })).toMatchObject({ outcome: "refused", why: expect.stringContaining("has a checkout in every repository") });
  });

  it("is told that a repository is not set up yet, and a stranger that it is no agent here", async () => {
    const m = crew({ api: { worktrees: { ralph: "alive" } }, web: { configured: false } });
    expect(await createCrewCheckouts(m.deps, { name: "ralph" })).toMatchObject({ outcome: "refused", why: expect.stringContaining("web is not set up yet") });
    expect(await createCrewCheckouts(m.deps, { name: "nova" })).toMatchObject({ outcome: "refused", why: expect.stringContaining("not an agent of this project") });
    expect(m.made()).toEqual([]);
  });

  it("has its labels and its setup run again in every repository", async () => {
    const m = crew({ api: { steps: ["install"], worktrees: { ralph: "dead" } }, web: { steps: ["install"], worktrees: { ralph: "dead" }, setupFails: true } });
    expect(await relabelCrew(m.deps, { name: "ralph" })).toMatchObject({ outcome: "created" });
    expect(m.made().sort()).toEqual(["api: label example-org/api ralph-wip", "web: label example-org/web ralph-wip"]);
    const setup = await rerunCrewSetup(m.deps, { name: "ralph" });
    expect(setup.outcome).not.toBe("passed");
    expect(setup.why).toMatch(/^api: .*; web: /s);
  });
});

describe("removing an agent", () => {
  const both = { ralph: "dead" as const };

  it("takes its worktree out of each repository, then its name off the roster", async () => {
    const m = crew({ api: { worktrees: both }, web: { worktrees: both } });
    expect(await deleteFromCrew(m.deps, { name: "ralph" })).toMatchObject({ outcome: "deleted", pr: null, repos: [{ repo: "api", ok: true }, { repo: "web", ok: true }] });
    expect(m.made()).toEqual(["api: remove /ws/acme/ralph-loop", "web: remove /ws/acme/web/ralph-loop", 'roster {"remove":"ralph"}']);
  });

  it.each<[string, RepoFake, RegExp]>([
    ["runs", { worktrees: { ralph: "alive" } }, /running in web/],
    ["cannot be seen", { worktrees: { ralph: "unknown" } }, /running in web, or cannot be seen/],
    ["has changes in no commit", { worktrees: both, dirty: ["ralph"] }, /\/ws\/acme\/web\/ralph-loop has changes/],
  ])("removes nothing anywhere while it %s in the second repository", async (_what, web, why) => {
    const m = crew({ api: { worktrees: both }, web });
    expect(await deleteFromCrew(m.deps, { name: "ralph" })).toMatchObject({ outcome: "refused", why: expect.stringMatching(why) });
    expect(m.made()).toEqual([]);
  });

  it("removes nothing while it holds a ticket, in the harness's words", async () => {
    const m = crew({ api: { worktrees: both }, web: { worktrees: both } }, { refuses: () => "ralph holds ticket 12: release it first" });
    expect(await deleteFromCrew(m.deps, { name: "ralph" })).toMatchObject({ outcome: "refused", why: "ralph holds ticket 12: release it first" });
    expect(m.made()).toEqual([]);
  });
});

describe("removing a project", () => {
  const registry = () => {
    const removed: string[] = [];
    return { removed, write: { readOnly: false, remove: (id: string) => removed.push(id) > 0 } as unknown as Parameters<typeof removeCrewProject>[1] };
  };

  it("is refused while any of its repositories has a supervisor that runs, and names it", async () => {
    const m = crew({ api: { worktrees: { ralph: "dead" } }, web: { worktrees: { ralph: "alive" } } });
    const { removed, write } = registry();
    expect(await removeCrewProject(m.deps, write)).toMatchObject({ outcome: "refused", why: expect.stringContaining("in web"), running: ["/ws/acme/web/ralph-loop"] });
    expect(removed).toEqual([]);
  });

  it("goes through once every one of them has stopped", async () => {
    const m = crew({ api: { worktrees: { ralph: "dead" } }, web: { worktrees: { ralph: "dead" } } });
    const { removed, write } = registry();
    expect(await removeCrewProject(m.deps, write)).toMatchObject({ outcome: "removed" });
    expect(removed).toEqual(["acme"]);
  });
});
