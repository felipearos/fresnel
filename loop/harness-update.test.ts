/**
 * What a loop's start may do to the harness checkout, against real git: an
 * origin that is a local bare repository, and a checkout of it. `bun install`
 * is a fake on PATH that records its calls.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { updateHome, updateLine, type HarnessUpdate } from "./harness-update";
import type { World } from "./harness-version";

subprocessSuite("git and bun");

const CLI = join(import.meta.dirname, "harness-update.ts");
const LINEUP = "models/models.json";
/** A lineup with room between its entries, so that two edits need not touch. */
const lineup = (entries: Record<string, string>): string => `${JSON.stringify({ a: "1", b: "1", c: "1", d: "1", e: "1", f: "1", g: "1", h: "1", ...entries }, null, 2)}\n`;

function host() {
  const root = realpathSync(scratchDir("ralph-update-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const installs = join(root, "installs");
  writeFileSync(join(bin, "bun"), `#!/bin/sh\necho "$PWD $*" >> '${installs}'\n[ ! -e '${root}/no-install' ]\n`, { mode: 0o755 });
  const config = join(root, "gitconfig");
  writeFileSync(config, "[user]\n\tname = t\n\temail = t@example.org\n[log]\n\tshowSignature = true\n[color]\n\tui = always\n");
  const env: NodeJS.ProcessEnv = { PATH: `${bin}:${process.env.PATH}`, HOME: root, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, ...args: string[]): string => {
    const run = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  };
  const origin = join(root, "origin.git");
  const dev = join(root, "dev");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", dev);
  git(dev, "remote", "add", "origin", origin);
  const write = (dir: string, file: string, content: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  };
  const merge = (files: Record<string, string>): string => {
    for (const [file, content] of Object.entries(files)) write(dev, file, content);
    git(dev, "add", "-A");
    git(dev, "commit", "-q", "-m", "a change");
    git(dev, "push", "-q", "origin", "main");
    return git(dev, "rev-parse", "HEAD");
  };
  const first = merge({ "ralph.sh": "one", [LINEUP]: lineup({}), "bun.lock": "one" });
  const home = join(root, "ralph");
  git(root, "clone", "-q", origin, home);
  const world = (over: NodeJS.ProcessEnv = {}): World => ({ env: { ...env, ...over }, proc: "/proc", now: Date.now, limitMs: 60_000 });
  const update = (over?: NodeJS.ProcessEnv): Promise<HarnessUpdate> => updateHome(home, world(over));
  const read = (file: string): string => readFileSync(join(home, file), "utf8");
  const installed = (): string[] => (existsSync(installs) ? readFileSync(installs, "utf8").trim().split("\n") : []);
  return { root, env, git, write, merge, first, home, dev, world, update, read, installed };
}

const short = (commit: string): string => commit.slice(0, 7);

describe("the version", () => {
  it("counts the changes to the code, and names the last one", async () => {
    const h = host();
    expect(await h.update()).toEqual({ state: "current", version: `v1-${short(h.first)}`, commit: h.first, detail: "" });
    // Taken, but no loop runs it: the version stays and nothing is called an update.
    const notes = h.merge({ "journal/a.md": "a", "learnings/a.md": "a" });
    expect(await h.update()).toEqual({ state: "current", version: `v1-${short(h.first)}`, commit: notes, detail: "" });
    const code = h.merge({ "ralph.sh": "two" });
    expect(await h.update()).toEqual({ state: "updated", version: `v2-${short(code)}`, commit: code, detail: `from v1-${short(h.first)}` });
    expect(h.read("ralph.sh")).toBe("two");
  });

  it("marks code with uncommitted edits, but not an edited lineup", async () => {
    const h = host();
    h.write(h.home, LINEUP, lineup({ a: "mine" }));
    h.write(h.home, "jav.json", "{}");
    expect((await h.update()).version).toBe(`v1-${short(h.first)}`);
    h.write(h.home, "ralph.sh", "a hot patch");
    expect((await h.update()).version).toBe(`v1-${short(h.first)}+local`);
  });

  it("has no number in a shallow clone, which cannot count", async () => {
    const h = host();
    const code = h.merge({ "ralph.sh": "two" });
    const shallow = join(h.root, "shallow");
    h.git(h.root, "clone", "-q", "--depth", "1", `file://${join(h.root, "origin.git")}`, shallow);
    expect((await updateHome(shallow, h.world())).version).toBe(short(code));
  });
});

describe("what is not moved", () => {
  it("is a checkout that is not on a branch following origin/main, and says why", async () => {
    const h = host();
    h.merge({ "ralph.sh": "two" });
    h.git(h.home, "checkout", "-q", "--detach");
    expect(await h.update()).toMatchObject({ state: "held", commit: h.first, detail: expect.stringContaining("not on a branch") });
    h.git(h.home, "checkout", "-q", "-b", "mine", "--no-track");
    expect(await h.update()).toMatchObject({ state: "held", commit: h.first, detail: "its branch does not track origin/main" });
    h.git(h.home, "checkout", "-q", "main");
    h.git(h.home, "commit", "-q", "--allow-empty", "-m", "mine");
    expect(await h.update()).toMatchObject({ state: "held", detail: expect.stringContaining("commits of its own") });
    expect(h.read("ralph.sh")).toBe("one");
  });

  it("is an uncommitted edit that the update would overwrite; one it would not is kept", async () => {
    const h = host();
    h.write(h.home, "ralph.sh", "a hot patch");
    h.merge({ "loop/a.ts": "a" });
    expect(await h.update()).toMatchObject({ state: "updated", version: expect.stringMatching(/^v2-.*\+local$/) });
    const before = h.git(h.home, "rev-parse", "HEAD");
    h.merge({ "ralph.sh": "two" });
    expect(await h.update()).toMatchObject({ state: "held", commit: before, detail: "its uncommitted changes to ralph.sh would be overwritten" });
    expect(h.read("ralph.sh")).toBe("a hot patch");
  });

  it("is an untracked file in the way", async () => {
    const h = host();
    h.write(h.home, "loop/a.ts", "mine");
    h.merge({ "loop/a.ts": "a" });
    expect(await h.update()).toMatchObject({ state: "held", commit: h.first, detail: expect.stringContaining("git refused") });
    expect(h.read("loop/a.ts")).toBe("mine");
  });

  it("is anything, with updates off, when it cannot be fetched, or outside a checkout of its own", async () => {
    const h = host();
    h.merge({ "ralph.sh": "two" });
    expect(await h.update({ RALPH_HARNESS_AUTO_UPDATE: "off" })).toMatchObject({ state: "off", commit: h.first });
    mkdirSync(join(h.dev, "ralph"));
    for (const home of [h.root, join(h.dev, "ralph"), join(h.root, "missing")]) {
      expect(await updateHome(home, h.world())).toEqual({ state: "none", version: "", commit: "", detail: "" });
    }
    h.git(h.home, "remote", "set-url", "origin", join(h.root, "gone.git"));
    expect(await h.update()).toEqual({ state: "unknown", version: `v1-${short(h.first)}`, commit: h.first, detail: "origin/main could not be fetched, tried twice" });
  });
});

describe("the lineup", () => {
  it("keeps the host's edits on top of the incoming one, uncommitted as before", async () => {
    const h = host();
    h.write(h.home, LINEUP, lineup({ a: "mine" }));
    const code = h.merge({ [LINEUP]: lineup({ h: "theirs" }), "ralph.sh": "two" });
    expect(await h.update()).toMatchObject({ state: "updated", commit: code, version: `v2-${short(code)}` });
    expect(h.read(LINEUP)).toBe(lineup({ a: "mine", h: "theirs" }));
    expect(h.read("ralph.sh")).toBe("two");
    expect(h.git(h.home, "status", "--porcelain")).toBe("M models/models.json");
    expect(h.git(h.home, "diff", "--cached", "--name-only")).toBe("");
  });

  it("holds the update when both changed the same place, and touches nothing", async () => {
    const h = host();
    h.write(h.home, LINEUP, lineup({ a: "mine" }));
    h.merge({ [LINEUP]: lineup({ a: "theirs" }), "ralph.sh": "two" });
    expect(await h.update()).toMatchObject({ state: "held", commit: h.first, detail: expect.stringContaining("merging by hand") });
    expect(h.read(LINEUP)).toBe(lineup({ a: "mine" }));
    expect(h.read("ralph.sh")).toBe("one");
  });

  it("is put back as it was when git then refuses to move", async () => {
    const h = host();
    h.write(h.home, LINEUP, lineup({ a: "mine" }));
    h.write(h.home, "loop/a.ts", "mine");
    h.merge({ [LINEUP]: lineup({ h: "theirs" }), "loop/a.ts": "a" });
    expect(await h.update()).toMatchObject({ state: "held", commit: h.first });
    expect(h.read(LINEUP)).toBe(lineup({ a: "mine" }));
    expect(h.git(h.home, "diff", "--cached", "--name-only")).toBe("");
  });
});

describe("the packages", () => {
  it("are installed only when the lockfile changed, and tried again after a failure", async () => {
    const h = host();
    h.merge({ "ralph.sh": "two" });
    await h.update();
    expect(h.installed()).toEqual([]);

    writeFileSync(join(h.root, "no-install"), "");
    h.merge({ "bun.lock": "two" });
    // The code is there all the same: most of what a loop runs needs no package.
    expect(await h.update()).toMatchObject({ state: "updated", detail: expect.stringMatching(/^from v2-\w+; its packages could not be installed/) });
    expect(await h.update()).toMatchObject({ state: "current", detail: expect.stringContaining("could not be installed") });
    writeFileSync(join(h.root, "bin", "bun"), readFileSync(join(h.root, "bin", "bun"), "utf8").replace(/\n\[.*\n$/, "\n"));
    expect(await h.update()).toMatchObject({ state: "current", detail: "" });
    await h.update();
    expect(h.installed()).toEqual(Array.from({ length: 3 }, () => `${h.home} install --frozen-lockfile`));
  });
});

describe("the command line", () => {
  it("prints one line of four fields, with a dash for an empty one", () => {
    const h = host();
    const cli = (...args: string[]) => spawnSync("bun", [CLI, ...args], { encoding: "utf8", env: { ...h.env, PATH: process.env.PATH }, cwd: h.root });
    expect(cli("--home", h.home)).toMatchObject({ status: 0, stderr: "", stdout: `current\tv1-${short(h.first)}\t${h.first}\t-\n` });
    expect(cli("--home", h.root)).toMatchObject({ status: 0, stdout: "none\t-\t-\t-\n" });
    for (const args of [[], ["--home", ""], ["--nonsense"]]) expect(cli(...args)).toMatchObject({ status: 2, stdout: "" });
    expect(updateLine({ state: "held", version: "v1", commit: "c", detail: "a\tb\nc" })).toBe("held\tv1\tc\ta b c");
  });
});
