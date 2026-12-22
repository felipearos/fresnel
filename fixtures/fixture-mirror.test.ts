// @vitest-environment node
/**
 * The mirror comparison and the sync, over temp repositories only. Whether the
 * real mirror is current is `fixtures/mirror-check.ts`'s daily question, never
 * this suite's: loggd's merges must not decide whether a build here passes.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_GIT_IDENTITY, fixtureGitEnv, stripGitLocationEnv } from "../test-support/test-git-env";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { FIXTURE_DIR, compareMirror, git as boundedGit } from "./fixture-mirror";
import { syncFixtures } from "./sync-fixtures";

subprocessSuite("git, to build, clone and fetch the two repositories");

let root: string;
let out: string[];
let err: string[];

beforeEach(() => {
  // The code under test hands git the process's own environment.
  stripGitLocationEnv();
  root = scratchDir("fixture-mirror-");
  out = [];
  err = [];
  vi.spyOn(console, "log").mockImplementation((line) => void out.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line) => void err.push(String(line)));
});

function git(cwd: string, args: string[], input = ""): string {
  const result = spawnSync("git", args, { cwd, input, encoding: "utf8", env: fixtureGitEnv(FIXTURE_GIT_IDENTITY) });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

type Files = Record<string, string | Buffer>;

function write(dir: string, files: Files): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
}

/** Make `dir` of the repository exactly `files`, committed on its main. */
function commit(repo: string, dir: string, files: Files): void {
  rmSync(join(repo, dir), { recursive: true, force: true });
  write(join(repo, dir), files);
  git(repo, ["add", "--all"]);
  git(repo, ["commit", "--quiet", "--message", "change"]);
}

/** An origin and a clone of it. The origin's path is what satisfies the remote check. */
function repository(slug: string, dir: string, files: Files): { origin: string; clone: string; dir: string } {
  const origin = join(root, "github.com", slug);
  const clone = join(root, "clones", slug);
  mkdirSync(origin, { recursive: true });
  git(origin, ["init", "--quiet", "--initial-branch=main"]);
  writeFileSync(join(origin, "README.md"), "fixture\n");
  commit(origin, dir, files);
  git(root, ["clone", "--quiet", origin, clone]);
  return { origin, clone, dir };
}

const loggdWith = (files: Files) => repository("felipearos/loggd", ".ralph", files);
const fresnelWith = (files: Files) => repository("example-org/harness", FIXTURE_DIR, files);

/** HOME is the scratch directory, so the `~/loggd` fallback never reaches the host's. */
const compare = (fresnel: string, loggd: string | undefined) =>
  compareMirror(fresnel, { ...process.env, HOME: root, RALPH_MIRROR_SOURCE: loggd });

const noDrift = { kind: "read", changed: [], missing: [], extra: [] };

/** Commit an empty tree at `path`, which `git add` cannot do. */
function commitEmptyTree(repo: string, path: string): void {
  let tree = git(repo, ["mktree"]);
  for (const name of path.split("/").reverse()) tree = git(repo, ["mktree"], `040000 tree ${tree}\t${name}\n`);
  git(repo, ["update-ref", "refs/heads/main", git(repo, ["commit-tree", tree, "-m", "empty"])]);
}

describe("compareMirror", () => {
  it("finds no drift between identical trees", () => {
    const files = { "config.json": "{}\n", "nested/añadido.md": "text\n" };
    expect(compare(fresnelWith(files).clone, loggdWith(files).clone)).toMatchObject({ ...noDrift, files: 2 });
  });

  it("sorts what differs into changed, missing and extra", () => {
    const fresnel = fresnelWith({ "same.md": "s", "z.json": "{}", "b.md": "old", "gone.md": "g" });
    // Equal as JSON, different as bytes: drift, because sync would rewrite it.
    const loggd = loggdWith({ "same.md": "s", "z.json": "{ }", "b.md": "new", "new/b.md": "n", "new/a.md": "n" });
    expect(compare(fresnel.clone, loggd.clone)).toMatchObject({
      kind: "read",
      changed: ["b.md", "z.json"],
      missing: ["new/a.md", "new/b.md"],
      extra: ["gone.md"],
    });
  });

  it("sees a merge made on either side after the clone", () => {
    const fresnel = fresnelWith({ "a.md": "1" });
    const loggd = loggdWith({ "a.md": "1" });
    commit(loggd.origin, ".ralph", { "a.md": "2" });
    expect(compare(fresnel.clone, loggd.clone)).toMatchObject({ kind: "read", changed: ["a.md"] });
    commit(fresnel.origin, FIXTURE_DIR, { "a.md": "2" });
    expect(compare(fresnel.clone, loggd.clone)).toMatchObject(noDrift);
  });

  it("reads both sides from origin/main, not from the working trees", () => {
    const fresnel = fresnelWith({ "a.md": "1" });
    const loggd = loggdWith({ "a.md": "1" });
    write(join(fresnel.clone, FIXTURE_DIR), { "a.md": "edited", "b.md": "draft" });
    commit(loggd.clone, ".ralph", { "a.md": "a local commit" });
    expect(compare(fresnel.clone, loggd.clone)).toMatchObject(noDrift);
  });

  const expectUnreadable = (fresnel: string, loggd: string | undefined, reason: RegExp): void => {
    expect(compare(fresnel, loggd)).toEqual({ kind: "unreadable", reason: expect.stringMatching(reason) });
  };

  it("is unreadable without a loggd checkout", () => {
    const fresnel = fresnelWith({ "a.md": "1" }).clone;
    expectUnreadable(fresnel, undefined, /no loggd checkout/);
    expectUnreadable(fresnel, fresnel, /origin is not felipearos\/loggd/);
  });

  describe.each(["loggd", "fresnel"] as const)("is unreadable when, on the %s side,", (side) => {
    const both = () => ({ fresnel: fresnelWith({ "a.md": "1" }), loggd: loggdWith({ "a.md": "1" }) });

    it("the fetch fails", () => {
      const repos = both();
      renameSync(repos[side].origin, `${repos[side].origin}-moved`);
      expectUnreadable(repos.fresnel.clone, repos.loggd.clone, /could not fetch origin\/main in .+: .*\S/);
    });

    it("the directory is gone", () => {
      const repos = both();
      commit(repos[side].origin, repos[side].dir, {});
      expectUnreadable(repos.fresnel.clone, repos.loggd.clone, /could not list origin\/main:/);
    });

    it("the tree is empty", () => {
      const repos = both();
      commitEmptyTree(repos[side].origin, repos[side].dir);
      expectUnreadable(repos.fresnel.clone, repos.loggd.clone, /has no files/);
    });
  });

  it("gives a reason when git cannot be started at all", () => {
    const result = boundedGit(join(root, "no-such-directory"), "status");
    expect(result.status).toBeNull();
    expect(result.stderr).toMatch(/git status could not run \(.+\)/);
  });
});

describe("syncFixtures", () => {
  it("updates, creates and deletes, byte for byte, after fetching", () => {
    const bytes = Buffer.from([0xff, 0x00, 0xfe, 0x0a]);
    const loggd = loggdWith({ "a.md": "1" });
    commit(loggd.origin, ".ralph", { "a.md": "2", "nested/raw.bin": bytes, "same.md": "s" });
    const target = join(root, "target");
    write(target, { "a.md": "1", "same.md": "s", "old/gone.md": "g" });

    expect(syncFixtures(loggd.clone, target)).toBe(0);
    expect(readFileSync(join(target, "a.md"), "utf8")).toBe("2");
    expect(readFileSync(join(target, "nested/raw.bin")).equals(bytes)).toBe(true);
    expect(existsSync(join(target, "old/gone.md"))).toBe(false);
    expect(out.map((line) => line.split(" ")[0])).toEqual(["updated", "created", "removed", "3"]);

    expect(syncFixtures(loggd.clone, target)).toBe(0);
    expect(out.at(-1)).toContain("fixture already matches");
  });

  it("leaves the target untouched when the fetch fails", () => {
    const loggd = loggdWith({ "a.md": "2" });
    renameSync(loggd.origin, `${loggd.origin}-moved`);
    const target = join(root, "target");
    write(target, { "a.md": "1", "extra.md": "e" });

    expect(syncFixtures(loggd.clone, target)).toBe(1);
    expect(err.join("\n")).toContain("could not fetch origin/main");
    expect(readFileSync(join(target, "a.md"), "utf8")).toBe("1");
    expect(existsSync(join(target, "extra.md"))).toBe(true);
  });

  it("leaves the target untouched when one file cannot be read", () => {
    const loggd = loggdWith({ "a.md": "2", "z.md": "lost" });
    const blob = git(loggd.clone, ["rev-parse", "origin/main:.ralph/z.md"]);
    rmSync(join(loggd.clone, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    const target = join(root, "target");
    write(target, { "a.md": "1" });

    expect(syncFixtures(loggd.clone, target)).toBe(1);
    expect(err.join("\n")).toContain("could not read .ralph/z.md");
    expect(readFileSync(join(target, "a.md"), "utf8")).toBe("1");
  });
});
