// @vitest-environment node
/**
 * Which of GitHub's lists the adapter reads again when nothing changed in the
 * repository since it last did, over a scripted runtime with an injected clock.
 */
import { afterAll, describe, expect, it } from "vitest";

import { FRONTIER_TTL_MS, ISSUES_MAX_STALE_MS, ISSUES_TTL_MS, MARKED_MAX_AGE_MS, narrowBacklogMark } from "./adapter";
import { adapterWorld, drained, fail, ok, type SurfaceName } from "./adapter-script";
import type { ExecResult } from "./control-adapter";
import { cleanupFixtures, leaseRecord } from "./fixtures";

afterAll(cleanupFixtures);

const ORDER = '{"do":"use"}';
const mark = (name: string, over: object = {}): ExecResult => ok({ mark: name, settled: true, order: ORDER, ...over });
const LISTS = ["pullsOpen", "pullsMerged", "github"] as const;
const pull = { number: 7, title: "A change", isDraft: false, headRefName: "rafa/5", closingIssuesReferences: [], statusCheckRollup: [], labels: [] };

/** A world that has read everything twice, so that whatever may be kept is. */
async function warm(name: string, first: ExecResult, open: unknown[] = []) {
  const world = adapterWorld(name);
  const state = { mark: first, leases: [] as number[] };
  world.answer("backlogMark", () => state.mark);
  world.answer("pullsOpen", ok(open));
  world.answer("claims", () =>
    ok({ version: 1, path: "/state/claim-leases.json", leases: state.leases.map((issue) => leaseRecord({ issue, loop: "rafa", run: `run-${issue}` })) }),
  );
  const adapter = world.adapter();
  const poll = async (ms: number) => {
    world.clock.t += ms;
    const snapshot = await adapter.read();
    for (let turn = 0; turn < 10; turn += 1) await drained();
    return snapshot;
  };
  const count = () => Object.fromEntries(LISTS.map((list) => [list, world.callsTo(list).length])) as Record<(typeof LISTS)[number], number>;
  /** What one refresh of everything read. */
  const refresh = async (ms = FRONTIER_TTL_MS): Promise<SurfaceName[]> => {
    const before = count();
    await poll(ms);
    const after = count();
    return LISTS.filter((list) => after[list] > before[list]);
  };
  await poll(0);
  await poll(FRONTIER_TTL_MS);
  return { world, adapter, state, poll, refresh };
}

describe("a refresh with nothing changed on GitHub", () => {
  it("reads none of the lists, and all of them once something changed", async () => {
    const { state, refresh } = await warm("mark-still", mark("a"));
    expect(await refresh()).toEqual([]);
    state.mark = mark("b");
    expect(await refresh()).toEqual([...LISTS]);
    expect(await refresh()).toEqual([]);
  });

  it("reads none of them at the pace of an idle hosted page either, when the issue list has grown too old to serve", async () => {
    const { refresh } = await warm("mark-idle", mark("a"));
    await refresh(ISSUES_MAX_STALE_MS + 1);
    expect(await refresh(ISSUES_MAX_STALE_MS + 1)).toEqual([]);
  });

  it("still reads the open pull requests while there is one: its checks move no mark", async () => {
    const { refresh } = await warm("mark-open", mark("a"), [pull]);
    expect(await refresh()).toEqual(["pullsOpen"]);
  });

  it("reads them all again after half an hour, for what GitHub does not stamp", async () => {
    const { refresh } = await warm("mark-age", mark("a"));
    expect(await refresh(MARKED_MAX_AGE_MS)).toEqual([...LISTS]);
  });

  it.each([
    ["there is no mark", ok(null)],
    ["the mark cannot be asked", fail(1, "HTTP 502")],
    ["it prints something else", ok({ mark: 7 })],
    ["the last change is seconds old", mark("a", { settled: false, order: null })],
  ])("reads them all when %s", async (_why, answer) => {
    const { refresh } = await warm("mark-none", answer);
    expect(await refresh()).toEqual([...LISTS]);
  });

  it("runs the frontier all the same, with the reading the harness named: the claims are this host's", async () => {
    const { world, state, refresh } = await warm("mark-order", mark("a"));
    const last = () => world.callsTo("frontier").at(-1)!.env.RALPH_SHARED_BACKLOG_ORDER;
    const before = world.callsTo("frontier").length;
    await refresh();
    expect(world.callsTo("frontier").length).toBe(before + 1);
    expect(last()).toBe(ORDER);
    state.mark = mark("b", { order: null });
    await refresh();
    expect(last()).toBeUndefined();
  });
});

describe("the issue list when somebody waits on it", () => {
  it("is read at once after an operator's write, whatever the mark says", async () => {
    const { world, adapter, poll } = await warm("mark-write", mark("a"));
    adapter.invalidate();
    const [lists, marks] = [world.callsTo("github").length, world.callsTo("backlogMark").length];
    await poll(0);
    expect(world.callsTo("github").length).toBe(lists + 1);
    expect(world.callsTo("backlogMark").length).toBe(marks);
    // And the list from before the write is not served again under its old mark.
    await poll(ISSUES_TTL_MS);
    expect(world.callsTo("github").length).toBe(lists + 2);
  });

  it("is read at once when a loop takes a ticket", async () => {
    const { world, state, poll } = await warm("mark-lease", mark("a"));
    const before = world.callsTo("github").length;
    state.leases = [5];
    await poll(0);
    expect(world.callsTo("github").length).toBeGreaterThan(before);
  });
});

describe("narrowBacklogMark", () => {
  it("takes the CLI's two answers and refuses the rest", () => {
    expect(narrowBacklogMark(null)).toBeNull();
    expect(narrowBacklogMark({ mark: "a", settled: true, order: null })).toEqual({ mark: "a", settled: true, order: null });
    for (const bad of [{}, [], { mark: "a", settled: "yes", order: null }, { mark: 1, settled: true, order: null }, { mark: "a", settled: true, order: {} }]) {
      expect(() => narrowBacklogMark(bad)).toThrow();
    }
  });
});
