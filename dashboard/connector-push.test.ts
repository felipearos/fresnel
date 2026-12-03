// @vitest-environment node
/**
 * `dashboard/connector-push.sh` (#167), the one command a Create with agent
 * turn runs outside its sandbox, over real git: a bare "remote" the harness's
 * GitHub origin is rewritten to, a fake `gh` that records its argv, and a
 * clone whose git dir is hostile (hooks, `core.hooksPath`, `core.fsmonitor`).
 * The script must push the branch and open the PR without running any of it.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("bash, git");

const SCRIPT = join(import.meta.dirname, "connector-push.sh");
const BRANCH = "connector/acme-x1";
const ORIGIN = "https://github.com/acme/demo.git";

interface Rig {
  root: string;
  remote: string;
  harness: string;
  clone: string;
  markers: string;
  ghLog: string;
  env: NodeJS.ProcessEnv;
}

let rig: Rig;

function git(env: NodeJS.ProcessEnv, cwd: string, ...args: string[]): string {
  // Command-line config outranks the hostile one, so the test's own git runs none of it.
  const run = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], { cwd, env, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout.trim();
}

function script(path: string, lines: string[]): void {
  writeFileSync(path, `${lines.join("\n")}\n`);
  chmodSync(path, 0o755);
}

function push(clone: string, branch: string, cwd: string = rig.root): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(join(rig.harness, "dashboard", "connector-push.sh"), [clone, branch], { cwd, env: rig.env, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** A hostile git config and hooks: each would touch a marker if git ran it. */
function poison(gitDir: string, markers: string): void {
  const hooks = join(markers, "..", `hooks-${Math.random().toString(36).slice(2)}`);
  mkdirSync(hooks, { recursive: true });
  for (const dir of [hooks, join(gitDir, "hooks")]) {
    mkdirSync(dir, { recursive: true });
    for (const hook of ["pre-push", "post-checkout", "reference-transaction", "pre-auto-gc"]) {
      script(join(dir, hook), ["#!/bin/sh", `touch ${join(markers, `${hook}-${dir === hooks ? "path" : "own"}`)}`]);
    }
  }
  const fsmonitor = join(hooks, "fsmonitor");
  script(fsmonitor, ["#!/bin/sh", `touch ${join(markers, "fsmonitor")}`]);
  const ssh = join(hooks, "ssh");
  script(ssh, ["#!/bin/sh", `touch ${join(markers, "ssh")}`]);
  writeFileSync(
    join(gitDir, "config"),
    `${readFileSync(join(gitDir, "config"), "utf8")}[core]\n\thooksPath = ${hooks}\n\tfsmonitor = ${fsmonitor}\n\tsshCommand = ${ssh}\n[credential]\n\thelper = !${ssh}\n`,
  );
}

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "ralph-connector-push-"));
  const markers = join(root, "markers");
  mkdirSync(markers);
  const globalConfig = join(root, "gitconfig");
  const remote = join(root, "remote.git");
  writeFileSync(
    globalConfig,
    `[user]\n\tname = Test\n\temail = test@example.org\n[init]\n\tdefaultBranch = main\n[url "file://${remote}"]\n\tinsteadOf = ${ORIGIN}\n`,
  );
  const bin = join(root, "bin");
  mkdirSync(bin);
  const ghLog = join(root, "gh.log");
  script(join(bin, "gh"), ["#!/bin/sh", `printf '%s\\n' "$@" > ${ghLog}`, "echo https://github.com/acme/demo/pull/1"]);
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HOME: root,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    // The turn's own temp dir: the script must not use it.
    TMPDIR: join(root, "turn-tmp"),
  };

  // The remote, seeded with main through a first repo.
  git(env, root, "init", "--quiet", "--bare", remote);
  const seed = join(root, "seed");
  git(env, root, "init", "--quiet", seed);
  writeFileSync(join(seed, "README.md"), "demo\n");
  git(env, seed, "add", "README.md");
  git(env, seed, "commit", "--quiet", "-m", "init");
  git(env, seed, "push", "--quiet", ORIGIN, "main");

  // The harness: a clone of the remote with origin/main, holding the script.
  const harness = join(root, "harness");
  git(env, root, "clone", "--quiet", ORIGIN, harness);
  mkdirSync(join(harness, "dashboard"));
  copyFileSync(SCRIPT, join(harness, "dashboard", "connector-push.sh"));
  chmodSync(join(harness, "dashboard", "connector-push.sh"), 0o755);

  // The chat's clone: one commit on the branch, then a hostile git dir.
  const clone = join(root, "clone");
  git(env, root, "clone", "--quiet", "--shared", harness, clone);
  git(env, clone, "checkout", "--quiet", "--no-track", "-b", BRANCH, "origin/main");
  writeFileSync(join(clone, "connector.ts"), "export {};\n");
  git(env, clone, "add", "connector.ts");
  git(env, clone, "commit", "--quiet", "-m", "connectors: acme x1", "-m", "What it does.\n\nAnd why.");
  poison(join(clone, ".git"), markers);

  rig = { root, remote, harness, clone, markers, ghLog, env };
});

afterEach(() => {
  rmSync(rig.root, { recursive: true, force: true });
});

const remoteHas = (branch: string): string | null => {
  const run = spawnSync("git", ["--git-dir", rig.remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { env: rig.env, encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : null;
};

const ghArgv = (): string[] | null => (existsSync(rig.ghLog) ? readFileSync(rig.ghLog, "utf8").replace(/\n$/, "").split("\n") : null);

function expectPushed(): void {
  expect(remoteHas(BRANCH)).toBe(git(rig.env, rig.clone, "rev-parse", "HEAD"));
  expect(ghArgv()).toEqual([
    "pr",
    "create",
    "--repo",
    "acme/demo",
    "--base",
    "main",
    "--head",
    BRANCH,
    "--title",
    "connectors: acme x1",
    "--body",
    "What it does.",
    "",
    "And why.",
  ]);
  expect(readdir(rig.markers)).toEqual([]);
}

const readdir = (dir: string): string[] => (spawnSync("ls", ["-A", dir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean));

describe("connector-push.sh", () => {
  it("pushes the branch and opens the PR from its first commit, running nothing from the clone's git dir", () => {
    const run = push(rig.clone, BRANCH);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("https://github.com/acme/demo/pull/1");
    expectPushed();
  });

  it("is just as safe run from a cwd that is a hostile repository", () => {
    const hostile = join(rig.root, "hostile");
    git(rig.env, rig.root, "init", "--quiet", hostile);
    poison(join(hostile, ".git"), rig.markers);
    const run = push(rig.clone, BRANCH, hostile);
    expect(run.status).toBe(0);
    expectPushed();
  });

  it("refuses a branch outside connector/ with exit 2, and pushes nothing", () => {
    const run = push(rig.clone, "main");
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("refusing branch");
    expect(remoteHas(BRANCH)).toBeNull();
    expect(ghArgv()).toBeNull();
  });

  it("refuses a relative clone path with exit 2", () => {
    const run = push("clone", BRANCH);
    expect(run.status).toBe(2);
    expect(remoteHas(BRANCH)).toBeNull();
  });

  it("exits 1 when the branch has no commit beyond main", () => {
    git(rig.env, rig.clone, "branch", "--quiet", "--no-track", "connector/acme-empty", "origin/main");
    const run = push(rig.clone, "connector/acme-empty");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("nothing to push: connector/acme-empty has no commit beyond main");
    expect(remoteHas("connector/acme-empty")).toBeNull();
    expect(ghArgv()).toBeNull();
  });
});
