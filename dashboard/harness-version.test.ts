// @vitest-environment node
/**
 * The harness reading from the page's side (#941): the adapter over a fake
 * executor and over the real CLI, the keeper on a clock of the test's own, and
 * the routes. The Update button's adapter and its press are here too.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { HarnessReload } from "../loop/harness-reload";
import { readTold, toldPath, type HarnessReading as CliReading } from "../loop/harness-version";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { createProcessExecutor, type ExecResult } from "./executor";
import { createHarnessUpdateAdapter, type HarnessUpdateAnswer } from "./harness-update-adapter";
import { createHarnessVersionKeeper, HARNESS_FOLLOW_MS, HARNESS_FOLLOW_PAUSED_MS, HARNESS_REFRESH_MS, harnessLoopsFrom, type HarnessLoops, type HarnessVersionKeeper } from "./harness-version";
import { createHarnessVersionAdapter, type HarnessAnswer } from "./harness-version-adapter";
import { createRecordingExecutor, type Answer } from "./recording-executor";
import { createHandler } from "./server";

subprocessSuite("runs loop/harness-version.ts");

const HARNESS = resolve(import.meta.dirname, "..");
const COMMIT = "a".repeat(40);
const OLDEST = "2026-12-21T09:00:00.000Z";

/** What the CLI prints, typed by the CLI itself, so a field it renames fails to compile here. */
const printed = (): CliReading => ({
  version: 1,
  loops: "found",
  checkouts: [
    {
      path: "/h/ralph",
      state: "behind",
      reason: null,
      missing: { count: 3, oldestAt: OLDEST, oldestCommit: COMMIT, subjects: ["c", "", "a"], more: 0 },
      update: { command: "git -C /h/ralph pull --ff-only" },
      owed: true,
      own: ["/w/ralph"],
      loops: [
        { worktree: "/w/shop", harness: "old", reload: { state: "asked", why: null, ticket: 12 }, asked: true },
        { worktree: "/w/ralph", harness: "current" },
      ],
    },
  ],
});
const answer = (value: unknown): ExecResult => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
const WORKTREES = ["/w/shop", "/w/ralph"];

const over = (fallback: Answer, startScript?: string) => {
  const recorder = createRecordingExecutor({ fallback });
  const adapter = createHarnessVersionAdapter({
    cliDir: "/harness",
    bunPath: "bun",
    ...(startScript === undefined ? {} : { startScript }),
    exec: recorder.exec,
  });
  return { adapter, argv: () => recorder.calls.map(({ invocation }) => [invocation.command, ...invocation.args]) };
};

describe("the harness-version adapter", () => {
  it("names the starter and every worktree, and copies the answer out", async () => {
    const { adapter, argv } = over(answer(printed()));
    const { version: _version, ...reading } = printed();
    expect(await adapter.read(WORKTREES)).toEqual({ ok: true, reading });
    expect(argv()).toEqual([
      ["bun", "/harness/loop/harness-version.ts", "--json", "--start", "/harness/start.sh", "--worktree", "/w/shop", "--worktree", "/w/ralph"],
    ]);
  });

  it("reads without a fetch while an update is followed", async () => {
    const { adapter, argv } = over(answer(printed()));
    expect(await adapter.read(WORKTREES, "follow")).toMatchObject({ ok: true });
    expect(argv()[0]!.slice(2, 5)).toEqual(["--json", "--no-fetch", "--start"]);
  });

  it("asks about the configured starter's checkout", async () => {
    const { adapter, argv } = over(answer({ version: 1, loops: "none", checkouts: [] }), "/other/start.sh");
    await adapter.read([]);
    expect(argv()[0]!.slice(2)).toEqual(["--json", "--start", "/other/start.sh"]);
  });

  it("fails in its own words when the CLI fails, never quoting it", async () => {
    const cases: [Answer, string][] = [
      [{ status: null, stdout: "", stderr: "SECRET" }, "harness-version.ts did not finish"],
      [{ throw: new Error("SECRET") }, "harness-version.ts did not finish"],
      [{ status: 2, stdout: "SECRET", stderr: "SECRET" }, "harness-version.ts exited 2"],
      [{ status: 0, stdout: "", stderr: "" }, "harness-version.ts did not print JSON"],
    ];
    for (const [result, why] of cases) expect(await over(result).adapter.read(WORKTREES)).toEqual({ ok: false, why });
  });

  it("takes one wrong field for a failed reading, not for a smaller one", async () => {
    const [checkout] = printed().checkouts;
    const having = (change: object): unknown => ({ ...printed(), checkouts: [{ ...checkout, ...change }] });
    const wrong: unknown[] = [
      null,
      [],
      { ...printed(), version: 2 },
      { ...printed(), loops: "not-asked" },
      { ...printed(), checkouts: {} },
      having({ path: 7 }),
      having({ state: "fine" }),
      // A state that its own facts contradict.
      having({ state: "current" }),
      having({ missing: null }),
      having({ update: null }),
      having({ state: "unknown", missing: null, update: null, owed: false }),
      having({ reason: "why" }),
      having({ missing: { ...checkout!.missing, count: "3" } }),
      having({ missing: { ...checkout!.missing, oldestAt: "yesterday" } }),
      having({ missing: { ...checkout!.missing, subjects: [1] } }),
      having({ update: {} }),
      having({ owed: "yes" }),
      having({ loops: [{ worktree: "/w/shop", harness: "new" }] }),
      // An old loop says whether it can reload, and only an old one does.
      having({ loops: [{ worktree: "/w/shop", harness: "old" }] }),
      having({ loops: [{ worktree: "/w/shop", harness: "current", reload: { state: "asked", why: null, ticket: null } }] }),
      having({ loops: [{ worktree: "/w/shop", harness: "old", reload: { state: "soon", why: null, ticket: null } }] }),
      having({ loops: [{ worktree: "/w/shop", harness: "old", reload: { state: "asked", why: null, ticket: "12" } }] }),
      having({ loops: [{ worktree: "/w/shop", harness: "current", asked: "yes" }] }),
      // Never asked about, so it has no project.
      having({ loops: [{ worktree: "/w/stranger", harness: "current" }] }),
      having({ own: ["/w/stranger"] }),
    ];
    for (const value of wrong) {
      expect(await over(answer(value)).adapter.read(WORKTREES), JSON.stringify(value)).toEqual({
        ok: false,
        why: "harness-version.ts printed an unexpected shape",
      });
    }
  });

  it("records an episode, and says when it was not recorded", async () => {
    const { adapter, argv } = over({ status: 0, stdout: "", stderr: "" });
    expect(await adapter.told("/h/ralph", COMMIT)).toBe(true);
    expect(argv()).toEqual([["bun", "/harness/loop/harness-version.ts", "told", "--checkout", "/h/ralph", "--commit", COMMIT]]);
    expect(await over({ status: 1, stdout: "", stderr: "disk full" }).adapter.told("/h/ralph", COMMIT)).toBe(false);
    expect(await over({ throw: new Error("ENOENT") }).adapter.told("/h/ralph", COMMIT)).toBe(false);
  });

  it("speaks the real CLI's command lines", async () => {
    const home = scratchDir("ralph-harness-version-");
    // Not a git checkout, so there is nothing to fetch.
    const checkout = join(home, "harness");
    mkdirSync(checkout);
    const env = { XDG_STATE_HOME: home };
    const adapter = createHarnessVersionAdapter({ cliDir: HARNESS, bunPath: "bun", startScript: join(checkout, "start.sh"), env, exec: createProcessExecutor() });
    const [read, told] = await Promise.all([adapter.read([checkout]), adapter.told(checkout, COMMIT)]);
    expect(read).toMatchObject({ ok: true, reading: { checkouts: [] } });
    expect(told).toBe(true);
    expect(Object.values(readTold(toldPath(env as unknown as NodeJS.ProcessEnv)))).toEqual([[COMMIT]]);
  });
});

describe("the loops a reading is asked about", () => {
  it("names a loop with no identity by its directory, and says when a project could not be listed", async () => {
    const shop = { project: "shop", read: async () => ({ loops: [{ identity: "ada", worktree: "/w/shop" }, { identity: null, worktree: "/w/spike-loop" }] }) };
    const loops = [
      { project: "shop", loop: "ada", worktree: "/w/shop" },
      { project: "shop", loop: "spike-loop", worktree: "/w/spike-loop" },
    ];
    expect(await harnessLoopsFrom([shop])).toEqual({ loops, complete: true });
    const broken = { project: "broken", read: () => Promise.reject(new Error("gone")) };
    expect(await harnessLoopsFrom([broken, shop])).toEqual({ loops, complete: false });
  });
});

describe("the harness-update adapter", () => {
  const press = (fallback: Answer) => {
    const recorder = createRecordingExecutor({ fallback });
    return { answer: createHarnessUpdateAdapter({ cliDir: "/harness", bunPath: "bun", exec: recorder.exec }).update("/h/ralph"), calls: recorder.calls };
  };
  /** Typed by the CLI itself, as `printed` is. */
  const reloaded: HarnessReload = {
    version: 1,
    dryRun: false,
    checkout: "/h/ralph",
    update: { state: "updated", version: "v2", detail: null },
    reason: null,
    current: 1,
    agents: [
      { loop: "ada", worktree: "/w/shop", pid: 1, result: "asked", paused: false, why: null },
      { loop: "bo", worktree: "/w/bo", pid: 2, result: "failed", paused: false, why: "disk full" },
      { loop: null, worktree: "/w/cy", pid: 3, result: "unknown", paused: false, why: "which version it runs could not be told, so it was not asked" },
      { loop: "dex", worktree: "/w/dex", pid: 4, result: "cannot", paused: false, why: "restart it once" },
    ],
  };

  it("names the checkout, and reports only who could not be asked", async () => {
    const { answer: said, calls } = press(answer(reloaded));
    expect(await said).toEqual({
      problem: null,
      failed: [
        { worktree: "/w/bo", loop: "bo", why: "disk full" },
        { worktree: "/w/cy", loop: null, why: "which version it runs could not be told, so it was not asked" },
      ],
    });
    expect(calls.map(({ invocation }) => [invocation.command, ...invocation.args])).toEqual([["bun", "/harness/loop/harness-reload.ts", "--home", "/h/ralph"]]);
    expect(await press(answer({ ...reloaded, reason: "The harness is held.", agents: [] })).answer).toEqual({ problem: "The harness is held.", failed: [] });
  });

  it("fails in its own words, never quoting the CLI", async () => {
    const cases: [Answer, string][] = [
      [{ status: null, stdout: "", stderr: "SECRET" }, "The update did not finish."],
      [{ throw: new Error("SECRET") }, "The update did not finish."],
      [{ status: 2, stdout: "SECRET", stderr: "SECRET" }, "The update ended with an error (exit 2)."],
      [{ status: 0, stdout: "SECRET", stderr: "" }, "The update gave an answer this page cannot read."],
      // A dry run asked nobody: to take it for an update would be a lie.
      [answer({ ...reloaded, dryRun: true }), "The update gave an answer this page cannot read."],
      [answer({ ...reloaded, agents: null }), "The update gave an answer this page cannot read."],
    ];
    for (const [result, problem] of cases) expect(await press(result).answer).toEqual({ problem, failed: [] });
  });
});

/** A keeper on the test's clock, whose reading ends only when the test says. */
function rig(loops: () => Promise<HarnessLoops> = async () => LISTED) {
  let clock = Date.parse("2026-12-23T12:00:00.000Z");
  const reads: { worktrees: readonly string[]; how: string | undefined; end: (answer: HarnessAnswer) => void; fail: (error: Error) => void }[] = [];
  const updates: { checkout: string; end: (answer: HarnessUpdateAnswer) => void; fail: (error: Error) => void }[] = [];
  const keeper = createHarnessVersionKeeper({
    adapter: { read: (worktrees, how) => new Promise((end, fail) => reads.push({ worktrees, how, end, fail })) },
    updater: { update: (checkout) => new Promise((end, fail) => updates.push({ checkout, end, fail })) },
    loops,
    now: () => clock,
  });
  // Every step of a refresh is a settled promise, so one turn of the event loop drains it.
  const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
  return { keeper, reads, updates, settled, pass: (ms: number) => (clock += ms) };
}
const LISTED: HarnessLoops = {
  loops: [
    { project: "shop", loop: "ada", worktree: "/w/shop" },
    { project: "factory", loop: "ralph", worktree: "/w/ralph" },
  ],
  complete: true,
};
const good = (): HarnessAnswer => {
  const { loops, checkouts } = printed();
  return { ok: true, reading: { loops: loops as "found", checkouts } };
};
const NONE: HarnessAnswer = { ok: true, reading: { loops: "none", checkouts: [] } };

describe("the harness-version keeper", () => {
  it("answers at once, before the first reading and while one is under way, and reads one at a time", async () => {
    const { keeper, reads, settled, pass } = rig();
    const before = { readAt: null, problem: null, loops: "unreadable", checkouts: [], update: null };
    expect(keeper.latest()).toEqual(before);
    await settled();
    // Longer than a reading's period: the one under way still holds the next one off.
    pass(HARNESS_REFRESH_MS * 3);
    expect(keeper.latest()).toEqual(before);
    expect(keeper.owed()).toEqual([]);
    await settled();
    expect(reads.map(({ worktrees }) => worktrees)).toEqual([WORKTREES]);
  });

  it("puts each loop back on its project, and keeps what is owed out of the view", async () => {
    const { keeper, reads, settled } = rig();
    keeper.latest();
    await settled();
    reads[0]!.end(good());
    await settled();
    expect(keeper.latest()).toEqual({
      readAt: "2026-12-23T12:00:00.000Z",
      problem: null,
      loops: "found",
      checkouts: [
        {
          path: "/h/ralph",
          state: "behind",
          reason: null,
          missing: { count: 3, oldestAt: OLDEST, subjects: ["c", "", "a"], more: 0 },
          update: { command: "git -C /h/ralph pull --ff-only" },
          loops: [
            { project: "shop", loop: "ada", harness: "old", reload: { state: "asked", why: null, ticket: 12 }, asked: true },
            { project: "factory", loop: "ralph", harness: "current" },
          ],
        },
      ],
      update: null,
    });
    expect(keeper.owed()).toEqual([
      { checkout: "/h/ralph", commit: COMMIT, oldestAt: OLDEST, count: 3, update: { command: "git -C /h/ralph pull --ff-only" }, ownProjects: ["factory"] },
    ]);
  });

  it("reads again ten minutes after the last reading began, and not before", async () => {
    const { keeper, reads, settled, pass } = rig();
    keeper.latest();
    await settled();
    pass(60_000);
    reads[0]!.end(NONE);
    await settled();
    pass(HARNESS_REFRESH_MS - 60_001);
    keeper.latest();
    await settled();
    expect(reads).toHaveLength(1);
    pass(1);
    // The watchdog's question starts one as well: no page need be open.
    keeper.owed();
    await settled();
    expect(reads).toHaveLength(2);
  });

  it("says a failed reading, owes nothing on it, and tries again when the next one is due", async () => {
    const { keeper, reads, settled, pass } = rig();
    keeper.latest();
    await settled();
    reads[0]!.end(good());
    await settled();
    for (const [at, fail, problem] of [
      [1, () => reads[1]!.end({ ok: false, why: "harness-version.ts did not finish" }), "harness-version.ts did not finish"],
      [2, () => reads[2]!.fail(new Error("SECRET")), "the harness reading failed"],
    ] as const) {
      pass(HARNESS_REFRESH_MS);
      keeper.latest();
      await settled();
      expect(reads).toHaveLength(at + 1);
      fail();
      await settled();
      expect(keeper.latest()).toEqual({ readAt: expect.any(String), problem, loops: "unreadable", checkouts: [], update: null });
      expect(keeper.owed()).toEqual([]);
    }
  });

  it("does not say no loop is running when a project could not be listed", async () => {
    for (const loops of [async () => ({ loops: [], complete: false }), () => Promise.reject(new Error("projects.json is malformed"))]) {
      const { keeper, reads, settled } = rig(loops);
      keeper.latest();
      await settled();
      reads[0]!.end(NONE);
      await settled();
      expect(keeper.latest()).toMatchObject({ problem: null, loops: "unreadable" });
    }
    const { keeper, reads, settled } = rig();
    keeper.latest();
    await settled();
    reads[0]!.end(NONE);
    await settled();
    expect(keeper.latest().loops).toBe("none");
  });
});

/** The reading once the checkout is current, with `ada` where the reload got to. */
const after = (ada: "not-asked" | "asked" | "paused" | "cannot" | "done"): HarnessAnswer => ({
  ok: true,
  reading: {
    loops: "found",
    checkouts: [
      {
        path: "/h/ralph", state: "current", reason: null, missing: null, update: null, owed: false, own: [],
        loops: [ada === "done" ? { worktree: "/w/shop", harness: "current", asked: true } : { worktree: "/w/shop", harness: "old", reload: { state: ada, why: null, ticket: null } }],
      },
    ],
  },
});

describe("a press of Update", () => {
  /** A keeper that has had `answer` as its first reading. */
  async function read(answer: HarnessAnswer) {
    const r = rig();
    r.keeper.latest();
    await r.settled();
    r.reads[0]!.end(answer);
    await r.settled();
    return r;
  }

  it("answers at once, updates in the background, and is over only once a reading shows it", async () => {
    const { keeper, reads, updates, settled, pass } = await read(good());
    const startedAt = "2026-12-23T12:00:00.000Z";
    expect(keeper.update()).toEqual({ ok: true, startedAt });
    expect(updates.map(({ checkout }) => checkout)).toEqual(["/h/ralph"]);
    expect(keeper.latest().update).toEqual({ startedAt, endedAt: null, problem: null, failed: [] });

    // A second press, from another device say, is the same update.
    pass(1_000);
    expect(keeper.update()).toEqual({ ok: true, startedAt });
    expect(updates).toHaveLength(1);

    updates[0]!.end({ problem: null, failed: [{ worktree: "/w/ralph", loop: null, why: "disk full" }, { worktree: "/w/gone", loop: "bo", why: "x" }] });
    await settled();
    expect(reads.at(-1)!.how).toBe("follow");
    expect(keeper.latest().update!.endedAt).toBeNull();
    reads.at(-1)!.end(after("asked"));
    await settled();
    expect(keeper.latest().update).toEqual({
      startedAt,
      endedAt: "2026-12-23T12:00:01.000Z",
      problem: null,
      failed: [{ project: "factory", loop: "ralph", why: "disk full" }, { project: "another project", loop: "bo", why: "x" }],
    });
  });

  it("says why it did not work, and can be pressed again", async () => {
    const { keeper, reads, updates, settled } = await read(good());
    keeper.update();
    updates[0]!.end({ problem: "The harness could not be checked.", failed: [] });
    await settled();
    reads.at(-1)!.end(good());
    await settled();
    expect(keeper.latest().update).toMatchObject({ endedAt: expect.any(String), problem: "The harness could not be checked." });
    expect(keeper.update()).toMatchObject({ ok: true });
    updates[1]!.fail(new Error("SECRET"));
    await settled();
    // A follow that fails leaves the last reading, and still ends the update.
    reads.at(-1)!.end({ ok: false, why: "x" });
    await settled();
    expect(keeper.latest()).toMatchObject({ problem: null, checkouts: [{ state: "behind" }], update: { problem: "The update failed." } });
  });

  it("forgets that it did not work once the code is there another way", async () => {
    const { keeper, reads, updates, settled, pass } = await read(good());
    keeper.update();
    updates[0]!.end({ problem: "The harness could not be checked.", failed: [] });
    await settled();
    reads.at(-1)!.end(good());
    await settled();
    pass(10 * 60_000);
    keeper.latest();
    await settled();
    reads.at(-1)!.end(after("done"));
    await settled();
    expect(keeper.latest().update).toMatchObject({ problem: null });
  });

  it("is refused before the first reading, and when nothing can be updated", async () => {
    expect(rig().keeper.update()).toMatchObject({ ok: false, why: expect.stringContaining("not been checked yet") });
    for (const nothing of [NONE, after("asked"), after("cannot"), after("done")]) {
      const { keeper, updates } = await read(nothing);
      expect(keeper.update()).toEqual({ ok: false, why: "There is nothing to update now." });
      expect(updates).toEqual([]);
    }
    expect((await read(after("not-asked"))).keeper.update()).toMatchObject({ ok: true });
  });

  it("follows the asked agents every few seconds with no fetch, slower while all are paused, and stops at the last", async () => {
    const { keeper, reads, settled, pass } = await read(after("asked"));
    const next = async (ms: number, asks: boolean): Promise<void> => {
      const before = reads.length;
      pass(ms);
      keeper.latest();
      await settled();
      expect(reads.length - before).toBe(asks ? 1 : 0);
    };
    await next(HARNESS_FOLLOW_MS - 1, false);
    await next(1, true);
    expect(reads.at(-1)).toMatchObject({ how: "follow", worktrees: WORKTREES });
    reads.at(-1)!.end(after("paused"));
    await settled();
    await next(HARNESS_FOLLOW_MS, false);
    await next(HARNESS_FOLLOW_PAUSED_MS - HARNESS_FOLLOW_MS, true);
    reads.at(-1)!.end(after("done"));
    await settled();
    await next(HARNESS_FOLLOW_PAUSED_MS, false);
    // The whole reading keeps its own ten minutes, whatever was followed between.
    await next(HARNESS_REFRESH_MS, true);
    expect(reads.at(-1)!.how).toBeUndefined();
  });
});

describe("the harness routes", () => {
  const ask = (handler: (request: Request) => Promise<Response>) => handler(new Request("http://127.0.0.1/api/harness-version"));

  it("answers the last view with the project list unreadable, and 404 without a keeper", async () => {
    const { keeper } = rig();
    const broken = () => {
      throw new Error("projects.json is malformed");
    };
    const response = await ask(createHandler({ projects: broken, shell: "", harnessVersion: keeper }));
    expect([response.status, await response.json()]).toEqual([200, keeper.latest()]);
    expect((await ask(createHandler({ projects: () => [], shell: "" }))).status).toBe(404);
  });

  it("starts an update, says when there is nothing to do, and refuses a body that is no object", async () => {
    let pressed = 0;
    const harness = (answer: ReturnType<HarnessVersionKeeper["update"]>) => ({ latest: rig().keeper.latest, update: () => ((pressed += 1), answer) });
    const post = async (answer: ReturnType<HarnessVersionKeeper["update"]>, body: string) => {
      const response = await createHandler({ projects: () => [], shell: "", harnessVersion: harness(answer) })(
        new Request("http://127.0.0.1/api/harness-update", { method: "POST", headers: { "content-type": "application/json" }, body }),
      );
      return [response.status, await response.json()];
    };
    const startedAt = "2026-12-31T10:00:00.000Z";
    expect(await post({ ok: true, startedAt }, "{}")).toEqual([200, { startedAt }]);
    expect(await post({ ok: false, why: "There is nothing to update now." }, "{}")).toEqual([409, { error: "NothingToUpdate", message: "There is nothing to update now." }]);
    expect(pressed).toBe(2);
    expect((await post({ ok: true, startedAt }, "[]"))[0]).toBe(400);
    expect(pressed).toBe(2);
  });
});
