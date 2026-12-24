// @vitest-environment node
/**
 * How often the adapter reads GitHub's heavy lists while little is left of the
 * quota the host's loops share (#1074), over a scripted runtime. Every poll
 * moves the injected clock, and every read is noted with the second it was
 * made at, so a pace is asserted as the list of those seconds.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  ISSUES_TTL_MS,
  LEASE_LABEL_WAIT_MS,
  LOW_QUOTA_FORCED_READ_MS,
  LOW_QUOTA_FRONTIER_TTL_MS,
  LOW_QUOTA_ISSUES_MAX_STALE_MS,
  LOW_QUOTA_ISSUES_TTL_MS,
  QUOTA_TTL_MS,
} from "./adapter";
import { adapterWorld, drained, EMPTY_FRONTIER, EPOCH, fail, ok, okText, type SurfaceName, type WorldScript } from "./adapter-script";
import type { ExecResult } from "./control-adapter";
import { cleanupFixtures, leaseRecord } from "./fixtures";

afterAll(cleanupFixtures);

const HOUR_MS = 60 * 60_000;
/** The shell's poll. */
const POLL_S = 5;

const low = (resetAt = EPOCH + HOUR_MS) => ok({ low: true, resetAt: new Date(resetAt).toISOString() });
const NOT_LOW = ok({ low: false, resetAt: null });

/** Every `step` seconds from `from` up to, and not including, `to`. */
const every = (step: number, from: number, to: number): number[] =>
  Array.from({ length: Math.ceil((to - from) / step) }, (_, index) => from + index * step);

/**
 * A world with an adapter polled at chosen seconds. `leased` and `labelled`
 * are the tickets rafa holds, in the lease store and on the issue list: a test
 * moves one without the other to stand between a lease and its label.
 */
function polledWorld(name: string, quota: ExecResult, script: WorldScript = {}) {
  const world = adapterWorld(name, script);
  const state = { leased: [5], labelled: [5], quota, issues: null as ExecResult | null, frontier: ok(EMPTY_FRONTIER), pullsOpen: ok([]), pullsMerged: ok([]) };
  const reads = new Map<SurfaceName, number[]>();
  const note = (surface: SurfaceName, answer: () => ExecResult): void => {
    world.answer(surface, () => {
      reads.set(surface, [...(reads.get(surface) ?? []), (world.clock.t - EPOCH) / 1000]);
      return answer();
    });
  };
  const issueList = () =>
    state.issues ?? ok(state.labelled.map((number) => ({ number, title: `Ticket ${number}`, labels: [{ name: "rafa-wip" }] })));
  note("githubQuota", () => state.quota);
  note("github", issueList);
  note("trackerIssues", issueList);
  note("frontier", () => state.frontier);
  note("pullsOpen", () => state.pullsOpen);
  note("pullsMerged", () => state.pullsMerged);
  world.answer("claims", () =>
    ok({
      version: 1,
      path: "/state/claim-leases.json",
      leases: state.leased.map((issue) => leaseRecord({ issue, loop: "rafa", run: `run-${issue}` })),
    }),
  );
  const adapter = world.adapter();

  /** One poll at that second; the claims on the page, and the background reads it started are over. */
  const pollAt = async (second: number) => {
    world.clock.t = EPOCH + second * 1000;
    const claims = (await adapter.read()).claims;
    await drained();
    return { shown: claims?.github?.map((claim) => claim.issue) ?? null, failing: claims?.githubFailing === true };
  };
  return {
    world,
    adapter,
    state,
    pollAt,
    /** A poll every five seconds from `from` up to, and not including, `to`. */
    pollFrom: async (from: number, to: number) => {
      for (const second of every(POLL_S, from, to)) await pollAt(second);
    },
    /** The seconds one surface was read at. */
    readAt: (surface: SurfaceName): number[] => reads.get(surface) ?? [],
  };
}

/** A world whose adapter has read once, at second 0, and so knows the quota is low from the next poll on. */
async function lowWorld(name: string, script: WorldScript = {}, resetAt?: number) {
  const polled = polledWorld(name, low(resetAt), script);
  await polled.pollAt(0);
  return polled;
}

/** A low world that forced a read at second 5, for a lease that came with its label: #5 and #6 are claimed. */
async function justForced(name: string) {
  const polled = await lowWorld(name);
  polled.state.leased = [5, 6];
  polled.state.labelled = [5, 6];
  expect((await polled.pollAt(5)).shown).toEqual([5, 6]);
  expect(polled.readAt("github")).toEqual([0, 5]);
  return polled;
}

describe("the slower times while the GitHub quota is low", () => {
  it("are ten minutes for the frontier, four for the issue list, and one forced read a minute", () => {
    expect(LOW_QUOTA_FRONTIER_TTL_MS).toBe(600_000);
    expect(LOW_QUOTA_ISSUES_TTL_MS).toBe(240_000);
    expect(LOW_QUOTA_ISSUES_MAX_STALE_MS).toBe(600_000);
    expect(LOW_QUOTA_FORCED_READ_MS).toBe(60_000);
    expect(QUOTA_TTL_MS).toBe(60_000);
  });

  it("reads the frontier and its pull request lists once in ten minutes, and the issue list once in four", async () => {
    const { pollFrom, pollAt, readAt } = await lowWorld("quota-pace");
    await pollFrom(5, 600);
    for (const surface of ["frontier", "pullsOpen", "pullsMerged"] as const) expect(readAt(surface)).toEqual([0]);
    expect(readAt("github")).toEqual([0, 240, 480]);
    await pollAt(600);
    for (const surface of ["frontier", "pullsOpen", "pullsMerged"] as const) {
      await vi.waitFor(() => expect(readAt(surface)).toEqual([0, 600]));
    }
  });

  it("keeps a Linear project's issue list on its usual time: it spends none of GitHub's quota", async () => {
    const { pollFrom, readAt } = await lowWorld("quota-linear", { config: { tracker: { kind: "linear" } } });
    await pollFrom(5, 120);
    expect(readAt("trackerIssues")).toEqual(every(ISSUES_TTL_MS / 1000, 0, 120));
    expect(readAt("github")).toEqual([]);
    // The quota is low all the same: the frontier reads GitHub, and waits.
    expect(readAt("frontier")).toEqual([0]);
  });
});

describe("a refused backlog read while the quota is low", () => {
  const refused = fail(1, "API rate limit exceeded");

  it.each(["pullsOpen", "pullsMerged"] as const)("keeps the last good pull request lists when only %s is refused", async (surface) => {
    const { adapter, state, pollFrom, pollAt, readAt } = await lowWorld(`quota-refused-${surface}`);
    await pollFrom(5, 600);
    state[surface] = refused;
    await pollAt(600);
    await pollAt(605);
    expect((await adapter.read()).frontier).toMatchObject({ view: expect.anything(), prs: [], pulls: [], failedAt: null });
    // Something good is on the page, so the next try waits its ten minutes.
    await pollFrom(610, 1200);
    expect(readAt("frontier")).toEqual([0, 600]);
  });

  it.each(["frontier", "pullsOpen", "pullsMerged"] as const)("is tried again every minute until %s has been read once", async (surface) => {
    const polled = polledWorld(`quota-never-read-${surface}`, low());
    const { state, pollFrom, readAt } = polled;
    const good = state[surface];
    state[surface] = refused;
    await pollFrom(0, 125);
    expect(readAt("frontier")).toEqual([0, 60, 120]);
    state[surface] = good;
    await pollFrom(125, 600);
    // Read at 180: from there the slower time holds.
    expect(readAt("frontier")).toEqual([0, 60, 120, 180]);
  });
});

describe("the issue-list reads leases force while the quota is low", () => {
  it("are one a minute when every poll finds a new lease whose label never lands", async () => {
    const { state, pollAt, readAt } = await lowWorld("quota-forced-pace");
    for (const second of every(POLL_S, 5, 600)) {
      state.leased = [...state.leased, 1000 + second];
      await pollAt(second);
    }
    const forced = readAt("github").slice(1);
    for (const [index, second] of forced.slice(1).entries()) {
      expect(second - forced[index]!).toBeGreaterThanOrEqual(LOW_QUOTA_FORCED_READ_MS / 1000);
    }
    // And no slower: the first at once, then one in each minute.
    expect(forced).toEqual(every(60, 5, 600));
  });

  it("do not hold back an operator's write: the next poll reads the list, once", async () => {
    const { adapter, state, pollAt, readAt } = await justForced("quota-invalidate");
    state.labelled = [5];
    adapter.invalidate();
    expect((await pollAt(10)).shown).toEqual([5]);
    await pollAt(15);
    expect(readAt("github")).toEqual([0, 5, 10]);
  });

  // 65 s is the first poll a minute after the forced read; 75 s is a page that
  // slept past it, and past the taken lease's own label wait.
  describe.each([65, 75])("a change inside the minute, with the first poll after it at second %i", (after) => {
    it.each([
      { change: "released", now: [5] },
      { change: "taken", now: [5, 6, 7] },
    ])("shows a lease $change then, and not before", async ({ change, now }) => {
      const { state, pollAt, readAt } = await justForced(`quota-owed-${change}-${after}`);
      state.leased = now;
      state.labelled = now;
      for (const second of every(POLL_S, 10, 65)) expect((await pollAt(second)).shown).toEqual([5, 6]);
      expect(readAt("github")).toEqual([0, 5]);
      expect((await pollAt(after)).shown).toEqual(now);
      expect(readAt("github")).toEqual([0, 5, after]);
      // Paid: nothing more is owed a minute later.
      await pollAt(after + 60);
      expect(readAt("github")).toEqual([0, 5, after]);
    });
  });

  it("show a lease on the first poll after the minute when no poll came between its label wait's end and then", async () => {
    const { state, pollAt, readAt } = await justForced("quota-owed-past-wait");
    state.leased = [5, 6, 7];
    state.labelled = [5, 6, 7];
    expect((await pollAt(10)).shown).toEqual([5, 6]);
    const late = 10 + LEASE_LABEL_WAIT_MS / 1000 + 1;
    expect((await pollAt(late)).shown).toEqual([5, 6, 7]);
    expect(readAt("github")).toEqual([0, 5, late]);
  });

  it("show, a minute later, a label the forced read came too early for", async () => {
    const { state, pollAt, readAt } = await justForced("quota-label-late");
    // Taken a second before the next forced read, its label not written yet.
    state.leased = [5, 6, 7];
    await pollAt(64);
    expect((await pollAt(65)).shown).toEqual([5, 6]);
    expect(readAt("github")).toEqual([0, 5, 65]);
    state.labelled = [5, 6, 7];
    // Second 124 is the end of the lease's own label wait, one second before a
    // read may be forced: the wait must not be dropped there.
    for (const second of [...every(POLL_S, 70, 124), 124]) expect((await pollAt(second)).shown).toEqual([5, 6]);
    expect(readAt("github")).toEqual([0, 5, 65]);
    expect((await pollAt(125)).shown).toEqual([5, 6, 7]);
    expect(readAt("github")).toEqual([0, 5, 65, 125]);
  });
});

describe("a refused issue list while the quota is low", () => {
  it("is asked for again every 20 s, and the last list is served as failing until it is ten minutes old", async () => {
    const { state, pollFrom, pollAt, readAt } = await lowWorld("quota-refused");
    await pollFrom(5, 240);
    state.issues = fail(1, "API rate limit exceeded");
    // The poll that starts the refresh does not wait for it.
    expect(await pollAt(240)).toEqual({ shown: [5], failing: false });
    for (const second of every(POLL_S, 245, 605)) {
      expect(await pollAt(second)).toEqual({ shown: [5], failing: true });
    }
    expect(readAt("github")).toEqual([0, ...every(20, 240, 605)]);
    expect((await pollAt(605)).shown).toBeNull();
  });

  it("does not end a lease's label wait: the label is read soon after GitHub answers again", async () => {
    const { state, pollFrom, pollAt, readAt } = await justForced("quota-refused-label-wait");
    // The read forced for the new lease is refused, and so is every retry
    // until past the lease's own label wait, which ends at second 125.
    state.leased = [5, 6, 7];
    state.issues = fail(1, "API rate limit exceeded");
    await pollFrom(65, 145);
    // The retry that works comes just before the label does.
    state.issues = null;
    await pollAt(145);
    expect(readAt("github")).toEqual([0, 5, 65, 85, 105, 125, 145]);
    state.labelled = [5, 6, 7];
    expect(await pollAt(150)).toEqual({ shown: [5, 6], failing: false });
    expect((await pollAt(155)).shown).toEqual([5, 6, 7]);
  });
});

describe("the usual times", () => {
  it.each<[string, ExecResult]>([
    ["says the quota is not low", NOT_LOW],
    ["exits non-zero", fail(1, "broken")],
    ["prints non-JSON", okText("nope")],
    ["prints an empty object", ok({})],
    ["prints a low that is not a boolean", ok({ low: "yes" })],
    ["says low with no reset", ok({ low: true, resetAt: null })],
    ["says low with a reset that is not a date", ok({ low: true, resetAt: "soon" })],
  ])("hold when the CLI %s", async (what, quota) => {
    const { pollFrom, readAt } = polledWorld(`quota-usual-${what.replaceAll(" ", "-")}`, quota);
    await pollFrom(0, 125);
    expect(readAt("frontier")).toEqual([0, 60, 120]);
    expect(readAt("github")).toEqual(every(20, 0, 125));
  });

  it("are back at the next poll once the CLI says the quota is not low", async () => {
    const { world, state, pollFrom, pollAt, readAt } = await lowWorld("quota-recovered");
    await pollFrom(5, 60);
    state.quota = NOT_LOW;
    // Held through the poll that asks, so its answer can only count for the next one.
    const held = world.gate("githubQuota");
    await pollAt(60);
    expect(held.arrived).toHaveLength(1);
    expect(readAt("github")).toEqual([0]);
    expect(readAt("frontier")).toEqual([0]);
    held.release();
    await drained();
    await pollFrom(65, 130);
    expect(readAt("github")).toEqual([0, 65, 85, 105, 125]);
    expect(readAt("frontier")).toEqual([0, 65, 125]);
  });

  it("are back once the clock passes the last reset, with no newer answer", async () => {
    const { world, pollFrom, readAt } = await lowWorld("quota-reset-passed", {}, EPOCH + 100_000);
    const held = world.gate("githubQuota");
    await pollFrom(5, 100);
    expect(readAt("github")).toEqual([0]);
    expect(readAt("frontier")).toEqual([0]);
    await pollFrom(100, 165);
    expect(readAt("github")).toEqual([0, 100, 120, 140, 160]);
    expect(readAt("frontier")).toEqual([0, 100, 160]);
    held.release();
  });

  it("bring a read still owed at the next poll", async () => {
    const { world, state, pollFrom, pollAt, readAt } = await lowWorld("quota-owed-then-recovered");
    await pollFrom(5, 55);
    state.leased = [5, 6];
    state.labelled = [5, 6];
    await pollAt(55);
    state.quota = NOT_LOW;
    const held = world.gate("githubQuota");
    state.leased = [5];
    state.labelled = [5];
    // Still low: the release is owed, five seconds after a forced read.
    expect((await pollAt(60)).shown).toEqual([5, 6]);
    held.release();
    await drained();
    // The kept list is ten seconds old, inside its usual 20 s: only the debt reads it.
    expect((await pollAt(65)).shown).toEqual([5]);
    expect(readAt("github")).toEqual([0, 55, 65]);
  });
});

describe("asking for the quota", () => {
  it("happens at most once a minute", async () => {
    const { pollFrom, readAt } = await lowWorld("quota-asked");
    await pollFrom(5, 300);
    expect(readAt("githubQuota")).toEqual(every(60, 0, 300));
  });

  it("never holds up a read, and an answer that never comes leaves the usual times", async () => {
    const { world, pollFrom, readAt } = polledWorld("quota-hangs", low());
    const held = world.gate("githubQuota");
    await pollFrom(0, 125);
    expect(readAt("github")).toEqual(every(20, 0, 125));
    expect(readAt("frontier")).toEqual([0, 60, 120]);
    // One process waits, not one more on each poll.
    expect(held.arrived).toHaveLength(1);
    held.release();
  });
});
