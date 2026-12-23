// @vitest-environment node
/**
 * The agents poll's roster-PR lookups (#939) over a fake adapter and a clock
 * the test moves by hand: how often GitHub is asked, what is never reused, and
 * that every write to a roster PR makes the next read ask again. The routes
 * themselves are pinned in `agents-http.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { ROSTER_PR_TTL_MS, addAgent, deleteAgent, listPendingAgents, mergeRosterPr, retryRosterPr, type AgentsDeps, type RosterPrCache } from "./agents";
import { parseAgentConfig, type Read } from "./agents-adapter";
import type { AgentsView, RosterPrView } from "./contracts";

type Found = Read<RosterPrView | null>;

const branchOf = (name: string): string => `ralph-roster/add-${name}`;
const pr = (name: string, state: RosterPrView["state"] = "open"): RosterPrView => ({
  url: `https://github.com/o/r/pull/${name}`,
  branch: branchOf(name),
  state,
});
const found = (value: RosterPrView | null): Promise<Found> => Promise.resolve({ ok: true, value });
const unread = (): Promise<Found> => Promise.resolve({ ok: false, why: "HTTP 403: rate limit exceeded" });

interface Fake {
  names?: string[];
  repo?: string;
  baseBranch?: string;
  cache?: RosterPrCache | null;
}

/** A project whose worktrees are all agents the base branch does not list yet. */
function project(fake: Fake = {}) {
  const clock = { at: 0 };
  const names = fake.names ?? ["nova"];
  const lookups: string[] = [];
  const writes: string[] = [];
  const state = {
    /** What GitHub answers a lookup of `name`; its open PR unless a test says otherwise. */
    find: (name: string): Promise<Found> => found(pr(name)),
    /** What each `gh pr create`, merge and close does. */
    write: (): Promise<{ ok: true } | { ok: false; why: string }> => Promise.resolve({ ok: true }),
    pushed: false,
  };
  const done = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const write = (what: string) => {
    writes.push(what);
    return state.write();
  };
  const config = JSON.stringify({ repo: fake.repo ?? "o/r", baseBranch: fake.baseBranch ?? "main", loops: ["solo"], roster: [{ name: "solo", role: "coder" }] });
  const agents = {
    root: "/root",
    project: "proj",
    worktreeFor: (name: string) => `/ws/proj/${name}-loop`,
    readConfig: () => Promise.resolve(parseAgentConfig({ status: 0, stdout: config, stderr: "" })),
    listWorktrees: () => done([{ path: "/root", main: true }, ...names.map((name) => ({ path: `/ws/proj/${name}-loop`, main: false }))]),
    readLoopName: (path: string) => /^\/ws\/proj\/([a-z]+)-loop$/.exec(path)?.[1] ?? null,
    branchFor: (edit: string, name: string) => `ralph-roster/${edit}-${name}`,
    findPr: (_repo: string, branch: string) => {
      const name = branch.replace("ralph-roster/add-", "");
      lookups.push(name);
      return state.find(name);
    },
    fetch: () => Promise.resolve({ ok: true }),
    editRoster: () => done("{}\n"),
    remoteBranch: () => done(state.pushed),
    addWorktree: () => Promise.resolve({ ok: true }),
    provisionWorktree: (_path: string, name: string) => names.push(name),
    removeWorktree: () => Promise.resolve({ ok: true }),
    setupRunning: () => false,
    stage: () => ({ index: "/tmp/i", file: "/tmp/f", dispose: () => {} }),
    readTree: () => done(""),
    hashObject: () => done("b"),
    updateIndex: () => done(""),
    writeTree: () => done("t"),
    commitTree: () => done("c"),
    push: () => done(""),
    createPr: async () => {
      const made = await write("create");
      return made.ok ? { ok: true, value: "https://github.com/o/r/pull/9" } : made;
    },
    mergePr: () => write("merge"),
    closePr: () => write("close"),
    // Seen and not running: a supervisor nobody can see refuses a Cancel.
    supervisors: () => done(names.map((name) => ({ worktree: `/ws/proj/${name}-loop`, liveness: "dead" }))),
    checkouts: () => done({ loops: [], orphaned: [], prunable: [] }),
    revParse: () => done("a".repeat(40)),
    labels: () => done([]),
    listLabels: () => done([]),
    createLabel: () => Promise.resolve({ ok: true }),
    models: () => Promise.resolve({ ok: false, why: "not read in these tests" }),
    jav: () => Promise.resolve({ ok: false, why: "not read in these tests" }),
    hasNodeModules: () => true,
    readWorktreeSetup: () => null,
    readProjectFile: () => ({ ok: false, missing: true, why: "not read in these tests" }),
    renderPrompt: () => Promise.resolve({ ok: false, why: "not rendered in these tests" }),
  } as unknown as AgentsDeps["agents"];
  const cache = fake.cache === undefined ? { now: () => clock.at, entries: new Map() } : fake.cache;
  const deps: AgentsDeps = {
    agents,
    mergedFetches: { now: () => clock.at, last: new Map() },
    ...(cache === null ? {} : { rosterPrs: cache }),
  };
  return { deps, clock, lookups, writes, state, names };
}

const prOf = (view: AgentsView, name = "nova"): RosterPrView | null | undefined => view.pending.find((entry) => entry.name === name)?.pr;

/** A lookup the test answers when it chooses to. */
function deferred() {
  let answer!: (value: Found) => void;
  const promise = new Promise<Found>((resolve) => (answer = resolve));
  return { promise, answer };
}

/** Let everything that can go on without an outside answer do so: the fakes are microtasks only. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("the agents poll's roster-PR lookups", () => {
  it("asks once per waiting agent a minute, however often the list is read", async () => {
    const names = ["ada", "bea", "cleo", "dot", "eve", "fay", "gia"];
    const { deps, clock, lookups } = project({ names: [...names] });
    for (clock.at = 0; clock.at < ROSTER_PR_TTL_MS; clock.at += 5_000) {
      const view = await listPendingAgents(deps);
      expect(view.pending.map((entry) => entry.pr)).toEqual(names.map((name) => pr(name)));
    }
    expect([...lookups].sort()).toEqual(names);
    expect(clock.at).toBe(60_000);
    await listPendingAgents(deps);
    expect([...lookups].sort()).toEqual([...names, ...names].sort());
  });

  it("asks on every read without a cache", async () => {
    const { deps, lookups } = project({ cache: null });
    await listPendingAgents(deps);
    await listPendingAgents(deps);
    expect(lookups).toHaveLength(2);
  });

  it("reuses the answer that there is no PR", async () => {
    const { deps, lookups, state } = project();
    state.find = () => found(null);
    expect(prOf(await listPendingAgents(deps))).toBeNull();
    expect(prOf(await listPendingAgents(deps))).toBeNull();
    expect(lookups).toHaveLength(1);
  });

  it("never reuses a failed lookup, nor one that rejected", async () => {
    const { deps, lookups, state } = project();
    state.find = unread;
    expect(prOf(await listPendingAgents(deps))).toBeNull();
    state.find = () => Promise.reject(new Error("spawn EAGAIN"));
    await expect(listPendingAgents(deps)).rejects.toThrow("spawn EAGAIN");
    state.find = () => found(pr("nova"));
    expect(prOf(await listPendingAgents(deps))).toEqual(pr("nova"));
    expect(lookups).toHaveLength(3);
  });

  it("shares one running lookup between concurrent reads, past the minute too", async () => {
    const { deps, clock, lookups, state } = project();
    const slow = deferred();
    state.find = () => slow.promise;
    const first = listPendingAgents(deps);
    await settled();
    clock.at = ROSTER_PR_TTL_MS + 1;
    const second = listPendingAgents(deps);
    await settled();
    slow.answer({ ok: true, value: pr("nova") });
    expect((await Promise.all([first, second])).map((view) => prOf(view))).toEqual([pr("nova"), pr("nova")]);
    expect(lookups).toHaveLength(1);
  });

  it("shares nothing between two repositories or two base branches", async () => {
    const cache: RosterPrCache = { now: () => 0, entries: new Map() };
    const projects = [project({ cache }), project({ cache, repo: "example-org/acme-app" }), project({ cache, baseBranch: "develop" })];
    for (const { deps, lookups } of projects) {
      await listPendingAgents(deps);
      await listPendingAgents(deps);
      expect(lookups).toHaveLength(1);
    }
    expect(cache.entries.size).toBe(3);
  });
});

interface Write {
  what: string;
  /** What GitHub says of the PR before the write. */
  before: RosterPrView | null;
  pushed?: boolean;
  wrote: string;
  run(deps: AgentsDeps): Promise<unknown>;
}

const WRITES: Write[] = [
  { what: "Add agent", before: null, wrote: "create", run: (deps) => addAgent(deps, { name: "nova" }) },
  { what: "Open roster PR again from a pushed branch", before: null, pushed: true, wrote: "create", run: (deps) => retryRosterPr(deps, { name: "nova", role: "coder" }) },
  { what: "Open roster PR again from scratch", before: pr("nova", "closed"), wrote: "create", run: (deps) => retryRosterPr(deps, { name: "nova", role: "coder" }) },
  { what: "Merge", before: pr("nova"), wrote: "merge", run: (deps) => mergeRosterPr(deps, { name: "nova" }) },
  { what: "Cancel", before: pr("nova"), wrote: "close", run: (deps) => deleteAgent(deps, { name: "nova" }) },
];

describe.each(WRITES)("$what", ({ what, before, pushed, wrote, run }) => {
  // A state no write starts from, so the old answer never passes for the new one.
  const AFTER = pr("nova", "merged");
  /**
   * The project just before the write, `before` its cached PR. Add agent
   * refuses a name that has a worktree, so its agent goes from the list once
   * cached; provisioning puts it back.
   */
  const ready = async (lookup: () => Promise<Found> = () => found(before)) => {
    const fake = project();
    fake.state.pushed = pushed ?? false;
    fake.state.find = lookup;
    const read = listPendingAgents(fake.deps);
    await settled();
    if (what === "Add agent") fake.names.length = 0;
    fake.state.find = () => found(before);
    return { ...fake, read };
  };
  /** The next list, on a page where the agent's worktree is still there. */
  const next = async (fake: ReturnType<typeof project>) => {
    if (!fake.names.includes("nova")) fake.names.push("nova");
    fake.state.find = () => found(AFTER);
    return prOf(await listPendingAgents(fake.deps));
  };

  it.each([
    ["lands", () => Promise.resolve({ ok: true as const }), false],
    ["fails", () => Promise.resolve({ ok: false as const, why: "HTTP 502" }), false],
    ["throws", () => Promise.reject(new Error("spawn EAGAIN")), true],
  ])("makes the next list look up again when the write %s", async (_how, write, throws) => {
    const fake = await ready();
    await fake.read;
    expect(fake.deps.rosterPrs!.entries.size).toBe(1);
    fake.state.write = write;
    if (throws) await expect(run(fake.deps)).rejects.toThrow("spawn EAGAIN");
    else await run(fake.deps);
    expect(fake.writes).toEqual([wrote]);
    expect(await next(fake)).toEqual(AFTER);
  });

  it("neither joins nor keeps a lookup that was running before the write", async () => {
    const slow = deferred();
    const fake = await ready(() => slow.promise);
    await run(fake.deps);
    expect(fake.writes).toEqual([wrote]);
    // Answered while the old lookup is still out: it was not joined.
    expect(await next(fake)).toEqual(AFTER);
    slow.answer({ ok: true, value: before });
    await fake.read;
    await settled();
    const asked = fake.lookups.length;
    expect(await next(fake)).toEqual(AFTER);
    expect(fake.lookups).toHaveLength(asked);
  });

  it("looks up again for a read during the write, and does not keep that lookup", async () => {
    const fake = await ready();
    await fake.read;
    fake.state.write = async () => {
      if (!fake.names.includes("nova")) fake.names.push("nova");
      const asked = fake.lookups.length;
      await listPendingAgents(fake.deps);
      expect(fake.lookups).toHaveLength(asked + 1);
      expect(fake.deps.rosterPrs!.entries.size).toBe(1);
      return { ok: true };
    };
    await run(fake.deps);
    expect(fake.writes).toEqual([wrote]);
    expect(await next(fake)).toEqual(AFTER);
  });
});

describe("a route that acts on the roster PR", () => {
  it.each([
    ["Merge", (deps: AgentsDeps) => mergeRosterPr(deps, { name: "nova" })],
    ["Cancel", (deps: AgentsDeps) => deleteAgent(deps, { name: "nova" })],
  ])("%s asks GitHub every time, a fresh entry or not", async (_what, run) => {
    const { deps, lookups, writes, state } = project();
    await listPendingAgents(deps);
    // Merged on GitHub since: acting on the cached open PR would write.
    state.find = () => found(pr("nova", "merged"));
    await run(deps);
    await run(deps);
    expect(lookups).toHaveLength(3);
    expect(writes).toEqual([]);
    // Nothing was written, so the list still has its entry.
    expect(deps.rosterPrs!.entries.size).toBe(1);
  });
});
