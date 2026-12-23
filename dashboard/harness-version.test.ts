// @vitest-environment node
/**
 * The harness reading from the page's side (#941): the adapter over a fake
 * executor and over the real CLI, the keeper on a clock of the test's own, and
 * the route.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { readTold, toldPath, type HarnessReading as CliReading } from "../loop/harness-version";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { createProcessExecutor, type ExecResult } from "./executor";
import { createHarnessVersionKeeper, HARNESS_REFRESH_MS, harnessLoopsFrom, type HarnessLoops } from "./harness-version";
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
        { worktree: "/w/shop", harness: "old" },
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
      // Never asked about, so it has no project.
      having({ loops: [{ worktree: "/w/stranger", harness: "old" }] }),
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

/** A keeper on the test's clock, whose reading ends only when the test says. */
function rig(loops: () => Promise<HarnessLoops> = async () => LISTED) {
  let clock = Date.parse("2026-12-23T12:00:00.000Z");
  const reads: { worktrees: readonly string[]; end: (answer: HarnessAnswer) => void; fail: (error: Error) => void }[] = [];
  const keeper = createHarnessVersionKeeper({
    adapter: { read: (worktrees) => new Promise((end, fail) => reads.push({ worktrees, end, fail })) },
    loops,
    now: () => clock,
  });
  // Every step of a refresh is a settled promise, so one turn of the event loop drains it.
  const settled = (): Promise<void> => new Promise((done) => setImmediate(done));
  return { keeper, reads, settled, pass: (ms: number) => (clock += ms) };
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
    const before = { readAt: null, problem: null, loops: "unreadable", checkouts: [] };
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
            { project: "shop", loop: "ada", harness: "old" },
            { project: "factory", loop: "ralph", harness: "current" },
          ],
        },
      ],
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
      expect(keeper.latest()).toEqual({ readAt: expect.any(String), problem, loops: "unreadable", checkouts: [] });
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

describe("the harness-version route", () => {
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
});
