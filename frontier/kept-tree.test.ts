/**
 * A kept tree is code that gets run, by every loop of the host, for as long as
 * `origin/main` stays where it is. So what matters is what must never be kept
 * (half a tree), never be run (a damaged or an older one), never be removed
 * (one in use), and that every way of failing ends in the copy the launcher
 * always made. The launcher suites run the real `next.ts` on a small harness.
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { UNUSED_MS, keptTree, keptTreesDir, openCommit, prune } from "./kept-tree";

subprocessSuite("git, and the launcher run by bun");

const COMMIT = "a".repeat(40);
let scratch = "";
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "kept-tree-"));
});
afterEach(() => {
  for (const name of ["cache", "trees"]) {
    if (existsSync(join(scratch, name))) chmodSync(join(scratch, name), 0o700);
  }
  rmSync(scratch, { recursive: true, force: true });
});

const put = (file: string, contents: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
};

/** A build of two files that counts how often it was asked. */
const builder = (contents = "export const a = 1;\n") => {
  const build = vi.fn(async (into: string) => {
    const files = new Map([["frontier/next-tasks.ts", 'import "../a";\n'], ["a.ts", contents]]);
    for (const [path, text] of files) put(join(into, path), text);
    return files;
  });
  return build;
};

describe("keptTreesDir", () => {
  it("follows XDG_CACHE_HOME when it is absolute, else the home folder", () => {
    expect(keptTreesDir({ XDG_CACHE_HOME: "/x/cache" })).toBe("/x/cache/ralph/frontier");
    expect(keptTreesDir({ XDG_CACHE_HOME: "relative" })).toMatch(/^\/.*\/\.cache\/ralph\/frontier$/);
    expect(keptTreesDir({})).toMatch(/^\/.*\/\.cache\/ralph\/frontier$/);
  });
});

describe("keptTree", () => {
  it("builds a commit's tree once", async () => {
    const dir = join(scratch, "trees");
    const build = builder();
    const first = await keptTree(dir, COMMIT, build);
    expect(await keptTree(dir, COMMIT, build)).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
    expect(await keptTree(dir, "b".repeat(40), build)).not.toBe(first);
  });

  it.each([
    ["a missing module", (tree: string) => rmSync(join(tree, "a.ts"))],
    ["a truncated module", (tree: string) => truncateSync(join(tree, "a.ts"), 0)],
    ["a changed module", (tree: string) => writeFileSync(join(tree, "a.ts"), "export const a = 2;\n")],
    ["a truncated manifest", (tree: string) => truncateSync(join(tree, ".kept-tree.json"), 9)],
    ["no manifest", (tree: string) => rmSync(join(tree, ".kept-tree.json"))],
    ["an empty manifest", (tree: string) => writeFileSync(join(tree, ".kept-tree.json"), "{}")],
  ])("rebuilds a tree with %s", async (_, damage) => {
    const dir = join(scratch, "trees");
    const build = builder();
    const tree = (await keptTree(dir, COMMIT, build))!;
    damage(tree);
    expect(await keptTree(dir, COMMIT, build)).toBe(tree);
    expect(build).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(tree, "a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("keeps nothing of a build that failed half way", async () => {
    const dir = join(scratch, "trees");
    const failing = async (into: string): Promise<never> => {
      put(join(into, "a.ts"), "half");
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    };
    expect(await keptTree(dir, COMMIT, failing)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("answers null when its folder cannot be made", async () => {
    writeFileSync(join(scratch, "trees"), "a file, not a folder");
    expect(await keptTree(join(scratch, "trees"), COMMIT, builder())).toBeNull();
  });
});

describe("prune", () => {
  const OLD = `v1-${"c".repeat(40)}`;
  const age = (dir: string, name: string, ms: number): void => {
    mkdirSync(join(dir, name), { recursive: true });
    const at = new Date(Date.now() - ms);
    utimesSync(join(dir, name), at, at);
  };
  const long = UNUSED_MS * 2;

  it("removes old trees and abandoned builds, and nothing else", async () => {
    const recent = `v1-${"d".repeat(40)}`;
    const keep = `v1-${COMMIT}`;
    for (const name of [OLD, "building-x1", "damaged-x1", keep, "somebody-elses"]) age(scratch, name, long);
    age(scratch, recent, 0);
    await prune(scratch, keep, async () => "bun /elsewhere.ts\n");
    expect(readdirSync(scratch).sort()).toEqual([keep, recent, "somebody-elses"].sort());
  });

  it("leaves a tree a process still runs from, however old", async () => {
    age(scratch, OLD, long);
    const file = join(scratch, OLD, "wait.ts");
    // Asks `ps` for real: a process whose command line names the tree.
    const child = spawn("sleep", ["600"], { argv0: file, stdio: "ignore" });
    try {
      await new Promise((resolve) => child.once("spawn", resolve));
      await prune(scratch, "none");
      expect(readdirSync(scratch)).toEqual([OLD]);
    } finally {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGKILL");
      await closed;
    }
    await prune(scratch, "none");
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("removes nothing when the processes cannot be listed", async () => {
    age(scratch, OLD, long);
    await prune(scratch, "none", async () => null);
    expect(readdirSync(scratch)).toEqual([OLD]);
  });

  it("leaves a tree that was chosen while the processes were listed", async () => {
    age(scratch, OLD, long);
    await prune(scratch, "none", async () => {
      age(scratch, OLD, 0);
      return "";
    });
    expect(readdirSync(scratch)).toEqual([OLD]);
  });
});

interface Ran {
  code: number | null;
  out: string;
  err: string;
}

/** A harness repo with an origin, as a loop host has one, whose frontier prints what its modules say. */
function harness() {
  const origin = join(scratch, "origin");
  const home = join(scratch, "harness");
  const bin = join(scratch, "bin");
  const calls = join(scratch, "calls");
  const temp = join(scratch, "tmp");
  const cache = join(scratch, "cache");
  mkdirSync(temp);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    XDG_CACHE_HOME: cache,
    TMPDIR: temp,
    RALPH_PROJECT: scratch,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.org",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.org",
  };
  const exec = (command: string, args: string[], cwd: string, extra: Record<string, string> = {}) => {
    const child = spawn(command, args, { cwd, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.stderr.on("data", (chunk) => (err += String(chunk)));
    const done = new Promise<Ran>((resolve) => child.on("close", (code) => resolve({ code, out, err })));
    return { child, done };
  };
  const git = async (cwd: string, ...args: string[]): Promise<string> => {
    const ran = await exec("git", args, cwd).done;
    expect(ran.code, ran.err).toBe(0);
    return ran.out.trim();
  };
  // Records every call; FAKE_CAT_FILE replaces the bulk read, to break it half way.
  put(
    join(bin, "git"),
    `#!/bin/sh\necho "$1" >> "${calls}"\n` +
      `if [ "$1" = cat-file ] && [ -n "$FAKE_CAT_FILE" ]; then eval "$FAKE_CAT_FILE"; fi\n` +
      `PATH="\${PATH#*:}" exec git "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);

  const say = async (answer: string): Promise<string> => {
    put(join(origin, "claims/answer.ts"), `export const answer = ${JSON.stringify(answer)};\n`);
    await git(origin, "add", "-A");
    await git(origin, "commit", "-qm", answer);
    return git(origin, "rev-parse", "HEAD");
  };
  return {
    cache,
    temp,
    trees: join(cache, "ralph/frontier"),
    git,
    say,
    origin,
    home,
    launch: (extra: Record<string, string> = {}) => exec("bun", [join(home, "frontier/next.ts")], scratch, extra),
    calls: (): string[] => {
      const made = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
      rmSync(calls, { force: true });
      return made;
    },
    async setUp(): Promise<string> {
      const repo = dirname(import.meta.dirname);
      for (const file of ["frontier/next.ts", "frontier/kept-tree.ts", "loop/paths.ts"]) {
        mkdirSync(dirname(join(origin, file)), { recursive: true });
        copyFileSync(join(repo, file), join(origin, file));
      }
      put(
        join(origin, "frontier/next-tasks.ts"),
        'import { answer } from "../claims/answer";\nconst { late } = await import("../claims/late");\nconsole.log(answer, late);\n',
      );
      put(join(origin, "claims/late.ts"), 'export const late = "é";\n');
      await git(scratch, "init", "-q", "-b", "main", origin);
      const commit = await say("one");
      await git(scratch, "clone", "-q", origin, home);
      this.calls();
      return commit;
    },
  };
}

describe("the launcher", () => {
  it("reads the code from git once per commit, and runs a new commit on the next poll", async () => {
    const h = harness();
    await h.setUp();
    expect(await h.launch().done).toEqual({ code: 0, out: "one é\n", err: "" });
    expect(h.calls()).toEqual(["fetch", "rev-parse", "ls-tree", "cat-file"]);
    expect((await h.launch().done).out).toBe("one é\n");
    expect(h.calls()).toEqual(["fetch", "rev-parse"]);

    const second = await h.say("two");
    h.calls();
    // The checkout still says "one"; only origin/main moved.
    expect((await h.launch().done).out).toBe("two é\n");
    expect(readdirSync(h.trees)).toContain(`v1-${second}`);
    expect(readdirSync(h.temp)).toEqual([]);
  });

  it("still prefers a checkout that is working on the frontier", async () => {
    const h = harness();
    await h.setUp();
    writeFileSync(join(h.home, "frontier/next-tasks.ts"), 'console.log("mine");\n');
    const ran = await h.launch().done;
    expect(ran.out).toBe("mine\n");
    expect(ran.err).toContain("this branch changes it");
  });

  it("gives ten launchers that start on an empty cache one good tree", async () => {
    const h = harness();
    const commit = await h.setUp();
    const ran = await Promise.all(Array.from({ length: 10 }, () => h.launch().done));
    expect(ran).toEqual(Array.from({ length: 10 }, () => ({ code: 0, out: "one é\n", err: "" })));
    expect(readdirSync(h.trees)).toEqual([`v1-${commit}`]);
    h.calls();
    await h.launch().done;
    expect(h.calls()).toEqual(["fetch", "rev-parse"]);
  });

  it("is not harmed by a launcher killed in the middle of a build", async () => {
    const h = harness();
    const commit = await h.setUp();
    // Reads and never answers; like git, it ends when the launcher that asks is gone.
    // No `exec`: the shell must keep stdout open, or this reads as a git that died.
    const killed = h.launch({ FAKE_CAT_FILE: "cat > /dev/null" });
    await vi.waitFor(() => expect(readdirSync(h.trees)).toHaveLength(1), 20_000);
    killed.child.kill("SIGKILL");
    expect(readdirSync(h.trees)[0]).toMatch(/^building-/);

    expect(await h.launch().done).toEqual({ code: 0, out: "one é\n", err: "" });
    expect(readdirSync(h.trees)).toContain(`v1-${commit}`);
  });

  it("keeps no tree when git dies half way, and answers from a temp copy", async () => {
    const h = harness();
    await h.setUp();
    // Answers the first file, then ends: the rest must not read as "no such file".
    const FAKE_CAT_FILE = 'read -r oid; echo "$oid" | PATH="${PATH#*:}" git cat-file --batch; exit 0';
    expect(await h.launch({ FAKE_CAT_FILE }).done).toEqual({ code: 0, out: "one é\n", err: "" });
    expect(h.calls()).toContain("show");
    expect(readdirSync(h.trees)).toEqual([]);
    expect(readdirSync(h.temp)).toEqual([]);
  });

  it("answers from a temp copy when the cache cannot be written", async () => {
    const h = harness();
    await h.setUp();
    writeFileSync(h.cache, "a file where the folder should be");
    expect(await h.launch().done).toEqual({ code: 0, out: "one é\n", err: "" });
    rmSync(h.cache);
    mkdirSync(h.cache, { mode: 0o500 });
    expect(await h.launch().done).toEqual({ code: 0, out: "one é\n", err: "" });
    expect(readdirSync(h.temp)).toEqual([]);
  });

  it("runs the last commit it knows when the network is down", async () => {
    const h = harness();
    await h.setUp();
    await h.launch().done;
    renameSync(h.origin, `${h.origin}-gone`);
    h.calls();
    expect(await h.launch().done).toEqual({ code: 0, out: "one é\n", err: "" });
    expect(h.calls()).toEqual(["fetch", "rev-parse"]);
    // And with nothing kept yet, from the same commit.
    rmSync(h.cache, { recursive: true });
    expect((await h.launch().done).out).toBe("one é\n");
  });
});

describe("openCommit", () => {
  it("tells a file the commit lacks from one git could not read", async () => {
    const h = harness();
    const commit = await h.setUp();
    const files = await openCommit(h.home, commit, 30_000);
    try {
      expect(await files.read("claims/late.ts")).toBe('export const late = "é";\n');
      expect(await files.read("claims/none.ts")).toBeNull();
      expect(await files.read("claims")).toBeNull();
      expect(await files.read("claims/answer.ts")).toContain("one");
    } finally {
      files.close();
    }
    await expect(files.read("claims/late.ts")).rejects.toThrow("ended early");
    await expect(openCommit(h.home, COMMIT, 30_000)).rejects.toThrow();
  });
});
