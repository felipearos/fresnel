// @vitest-environment node
/**
 * The journal and the learnings are read from a git ref, so they are kept, per
 * root, until that ref (or the config that says what to read) moves (#639).
 *
 * Over a scripted runtime: no git runs, so the counts are the recorded
 * invocations. The adapter stats the ref's own files, so each test has a
 * scratch harness checkout with a hand-written `.git`.
 */
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { PRESENCE_CACHE_TTL_MS } from "./adapter";
import {
  adapterWorld,
  argAfter,
  fail,
  loopReport,
  loopStateAnswer,
  ok,
  okText,
  projectConfigAnswer,
  projectConfigIn,
  type AdapterWorld,
} from "./adapter-script";
import type { Invocation } from "./control-adapter";
import { cleanupFixtures } from "./fixtures";

afterAll(cleanupFixtures);

const SURFACES = ["journalList", "journalRead", "learningsRemote", "learningsShow"] as const;
/** The calls so far: `ls-tree`, `cat-file`, `remote get-url`, `show`. */
const counts = (world: AdapterWorld): number[] => SURFACES.map((surface) => world.callsTo(surface).length);

/** Writes `text` with an mtime no earlier write had: a loose ref is always 41 bytes, so its size never tells. */
let tick = 1_700_000_000;
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  tick += 10;
  utimesSync(path, tick, tick);
};

const oid = (digit: string): string => `${digit.repeat(40)}\n`;
const gitConfig = (url: string): string => `[remote "origin"]\n\turl = ${url}\n`;
const REMOTE = "https://github.com/example-org/acme-harness.git";

/** A checkout's `.git` with `origin/<branch>` as a loose ref. */
const gitDirIn = (checkout: string, branch = "main"): string => {
  const git = join(checkout, ".git");
  put(join(git, "refs", "remotes", "origin", branch), oid("a"));
  put(join(git, "config"), gitConfig(REMOTE));
  return git;
};

const entryName = (issue: number): string => `20260101T0000${String(issue).padStart(2, "0")}Z-${issue}-ralph.md`;

/** `git cat-file --batch` over the paths it was asked for, each a one-line entry naming its path. */
const batch = (i: Invocation) =>
  okText(
    (i.input ?? "")
      .split("\n")
      .filter((line) => line !== "")
      .map((spec) => {
        const body = `# ${spec}\n`;
        return `${"b".repeat(40)} blob ${Buffer.byteLength(body)}\n${body}\n`;
      })
      .join(""),
  );

/** `git ls-tree` printing one entry per issue under the dir it was asked for. */
const listing = (...issues: number[]) => (i: Invocation) =>
  okText(issues.map((issue) => `${i.args.at(-1)}${entryName(issue)}\n`).join(""));

/** One `ralph` loop over a harness checkout with a git dir, every git read answered. */
function refWorld(label: string, options: { git?: boolean } = {}) {
  const world = adapterWorld(label);
  const home = join(world.root, "harness");
  mkdirSync(home, { recursive: true });
  if (options.git !== false) gitDirIn(home);
  const git = join(home, ".git");
  const ralph = world.worktree("wt-ralph");
  world.answer("loopState", loopStateAnswer([loopReport(ralph)]));
  world.answer("journalList", listing(1));
  world.answer("journalRead", batch);
  world.answer("learningsRemote", okText(`${REMOTE}\n`));
  world.answer("learningsShow", okText("# Learnings\n"));
  /** A new committed config: the scripted answer, and the file its own cache is stamped on. */
  const configure = (extra: Record<string, unknown>): void => {
    world.answer("projectConfig", ok(projectConfigAnswer(["ralph"], extra)));
    put(join(world.root, ".ralph", "config.json"), JSON.stringify(extra));
  };
  const adapter = world.adapter({ journalHome: home });
  const issues = async (): Promise<(number | null)[] | null> =>
    (await adapter.read()).loops[0]?.journal?.map((entry) => entry.issue) ?? null;
  return { world, home, git, adapter, configure, issues };
}

it("spawns no git for a second snapshot when nothing moved, and answers the same", async () => {
  const { world, adapter } = refWorld("ref-steady");
  const first = await adapter.read();
  expect(counts(world)).toEqual([1, 1, 1, 2]);
  const kept = await adapter.read();
  expect(counts(world)).toEqual([1, 1, 1, 2]);
  expect(first.loops[0]?.journal).toHaveLength(1);
  expect(first.learnings?.sources.map((source) => source.present)).toEqual([true, true]);
  expect(kept.loops[0]?.journal).toEqual(first.loops[0]?.journal);
  expect(kept.learnings).toEqual(first.learnings);
});

it("keeps an empty journal: a project with no entries is an answer", async () => {
  const { world, issues } = refWorld("ref-empty");
  world.answer("journalList", okText(""));
  expect(await issues()).toEqual([]);
  expect(await issues()).toEqual([]);
  expect(world.callsTo("journalList")).toHaveLength(1);
});

it("reads again when the loose ref moves, though its size never changes", async () => {
  const { world, git, issues } = refWorld("ref-loose");
  const ref = join(git, "refs", "remotes", "origin", "main");
  expect(await issues()).toEqual([1]);
  const size = statSync(ref).size;
  put(ref, oid("c"));
  expect(statSync(ref).size).toBe(size);
  world.answer("journalList", listing(1, 2));
  expect(await issues()).toEqual([1, 2]);
  expect(counts(world)).toEqual([2, 2, 2, 4]);
});

it("reads again when packed-refs is rewritten, and keeps a ref that is only packed", async () => {
  const { world, git, issues } = refWorld("ref-packed");
  rmSync(join(git, "refs"), { recursive: true });
  put(join(git, "packed-refs"), "# pack-refs with: peeled fully-peeled sorted\n");
  expect(await issues()).toEqual([1]);
  expect(await issues()).toEqual([1]);
  expect(counts(world)).toEqual([1, 1, 1, 2]);
  put(join(git, "packed-refs"), `# pack-refs with: peeled fully-peeled sorted\n${"c".repeat(40)} refs/remotes/origin/main\n`);
  world.answer("journalList", listing(1, 2));
  expect(await issues()).toEqual([1, 2]);
  expect(counts(world)).toEqual([2, 2, 2, 4]);
});

it("reads again after a ref that moved while git was reading it", async () => {
  const { world, git, issues } = refWorld("ref-mid-read");
  const held = world.gate("journalList");
  const first = issues();
  await held.until(1);
  put(join(git, "refs", "remotes", "origin", "main"), oid("c"));
  held.release();
  expect(await first).toEqual([1]);
  world.answer("journalList", listing(1, 2));
  expect(await issues()).toEqual([1, 2]);
});

it("reads the journal again when its dir changes, and leaves the learnings kept", async () => {
  const { world, adapter, configure } = refWorld("ref-dir");
  await adapter.read();
  configure({ journal: { dir: "journal/acme-moved" } });
  const moved = await adapter.read();
  expect(moved.loops[0]?.journal?.[0]?.title).toContain("journal/acme-moved/");
  expect(counts(world)).toEqual([2, 2, 1, 2]);
});

it("reads the learnings again when their path changes, or the project opts out, and leaves the journal kept", async () => {
  const { world, adapter, configure } = refWorld("ref-learnings-path");
  await adapter.read();
  configure({ learnings: { file: "learnings/acme-moved.md" } });
  expect((await adapter.read()).learnings?.sources[0]?.file).toBe("learnings/acme-moved.md");
  expect(counts(world)).toEqual([1, 1, 2, 4]);
  configure({ learnings: false });
  expect((await adapter.read()).learnings?.sources.map((source) => source.scope)).toEqual(["harness"]);
  expect(counts(world)).toEqual([1, 1, 3, 5]);
});

it("reads both again when the journal moves to the project's own branch, then follows that ref and config", async () => {
  const { world, adapter, configure } = refWorld("ref-branch");
  await adapter.read();
  const git = gitDirIn(world.root, "journal");
  configure({ journal: { dir: "journal/fixture", branch: "journal" } });
  await adapter.read();
  expect(world.callsTo("journalList").at(-1)?.args.slice(0, 2)).toEqual(["-C", world.root]);
  // Both remotes now: the harness's and the project's.
  expect(counts(world)).toEqual([2, 2, 3, 4]);
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 3, 4]);

  put(join(git, "refs", "remotes", "origin", "journal"), oid("c"));
  await adapter.read();
  expect(counts(world)).toEqual([3, 3, 5, 6]);

  put(join(git, "config"), gitConfig("https://github.com/example-org/acme-renamed.git"));
  await adapter.read();
  expect(counts(world)).toEqual([3, 3, 7, 8]);
});

it("reads the learnings again when the harness's remote URL changes", async () => {
  const { world, git, adapter } = refWorld("ref-remote");
  await adapter.read();
  const renamed = "https://github.com/example-org/acme-harness-renamed.git";
  put(join(git, "config"), gitConfig(renamed));
  world.answer("learningsRemote", okText(`${renamed}\n`));
  expect((await adapter.read()).learnings?.base).toContain("acme-harness-renamed");
  expect(counts(world)).toEqual([1, 1, 2, 4]);
});

it.each(["journalList", "journalRead"] as const)("retries a journal whose %s failed on the next snapshot", async (surface) => {
  const { world, issues } = refWorld(`ref-failed-${surface}`);
  world.answer(surface, fail(128, "fatal: unable to read"));
  expect(await issues()).toBeNull();
  world.answer(surface, surface === "journalList" ? listing(1) : batch);
  expect(await issues()).toEqual([1]);
});

it("retries learnings that could not be read at all on the next snapshot", async () => {
  const { world, adapter } = refWorld("ref-learnings-null");
  world.answer("learningsRemote", fail(128, "fatal: boom"));
  world.answer("learningsShow", fail(128, "fatal: boom"));
  expect((await adapter.read()).learnings).toBeUndefined();
  await adapter.read();
  expect(world.callsTo("learningsRemote")).toHaveLength(2);
});

/** Whether the learnings are still kept one millisecond inside the bound, and one past it. */
const keptAround = async (world: AdapterWorld, adapter: ReturnType<AdapterWorld["adapter"]>): Promise<boolean[]> => {
  const start = world.clock.t;
  await adapter.read();
  const reads = world.callsTo("learningsShow").length;
  const kept: boolean[] = [];
  for (const at of [PRESENCE_CACHE_TTL_MS - 1, PRESENCE_CACHE_TTL_MS + 1]) {
    world.clock.t = start + at;
    await adapter.read();
    kept.push(world.callsTo("learningsShow").length === reads);
  }
  return kept;
};

it("keeps a missing learnings file only inside the time bound", async () => {
  const { world, adapter } = refWorld("ref-missing-file");
  world.answer(
    (i) => i.args.includes("show") && (i.args.at(-1) ?? "").endsWith("learnings/fixture.md"),
    fail(128, "fatal: path does not exist in 'origin/main'"),
  );
  expect(await keptAround(world, adapter)).toEqual([true, false]);
});

it("keeps learnings with an unread harness remote only inside the time bound", async () => {
  const { world, adapter } = refWorld("ref-missing-remote");
  world.answer("learningsRemote", fail(2, "error: No such remote 'origin'"));
  expect(await keptAround(world, adapter)).toEqual([true, false]);
});

it("keeps learnings with an unread project remote only inside the time bound", async () => {
  const { world, adapter, configure } = refWorld("ref-missing-project-remote");
  gitDirIn(world.root, "journal");
  configure({ journal: { dir: "journal/fixture", branch: "journal" } });
  world.answer(
    (i) => i.args.includes("get-url") && argAfter(i, "-C") === world.root,
    fail(2, "error: No such remote 'origin'"),
  );
  expect(await keptAround(world, adapter)).toEqual([true, false]);
});

it("keeps a complete answer past the time bound, on GitHub or not", async () => {
  const github = refWorld("ref-complete");
  expect(await keptAround(github.world, github.adapter)).toEqual([true, true]);

  // Neither remote has a blob base here, and neither read failed.
  const elsewhere = refWorld("ref-complete-elsewhere");
  gitDirIn(elsewhere.world.root, "journal");
  elsewhere.configure({ journal: { dir: "journal/fixture", branch: "journal" } });
  elsewhere.world.answer("learningsRemote", okText("https://git.example.org/acme/harness.git\n"));
  expect(await keptAround(elsewhere.world, elsewhere.adapter)).toEqual([true, true]);
  expect((await elsewhere.adapter.read()).learnings?.base).toBeNull();
});

it("gives each of two projects on one harness ref its own journal", async () => {
  const { world, home } = refWorld("ref-two-roots");
  const roots = ["acme-one", "acme-two"].map((name) => join(world.root, name));
  for (const root of roots) mkdirSync(root, { recursive: true });
  world.answer("loopState", (i) => {
    const root = i.env.RALPH_STATE_ROOT ?? "";
    return loopStateAnswer([loopReport(join(root, "wt"))])(i);
  });
  for (const root of roots) {
    const dir = `journal/${root.endsWith("one") ? "acme-one" : "acme-two"}`;
    world.answer(projectConfigIn(root), ok(projectConfigAnswer(["ralph"], { journal: { dir } })));
  }
  const adapter = world.adapter({ roots, journalHome: home });
  const titles = async () => (await adapter.read()).loops.map((loop) => loop.journal?.[0]?.title);
  const expected = [1, 2].map((n) => `origin/main:journal/acme-${n === 1 ? "one" : "two"}/${entryName(1)}`);
  expect(await titles()).toEqual(expected);
  expect(await titles()).toEqual(expected);
  // One read per root, not one per snapshot, and neither evicts the other.
  expect(world.callsTo("journalList")).toHaveLength(2);
});

it("reads every time when the harness has no git dir", async () => {
  const { world, adapter } = refWorld("ref-no-git", { git: false });
  await adapter.read();
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 2, 4]);
});

it("reads every time when neither the loose ref nor packed-refs exists", async () => {
  const { world, git, adapter } = refWorld("ref-no-ref-files");
  rmSync(join(git, "refs"), { recursive: true });
  await adapter.read();
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 2, 4]);
});
