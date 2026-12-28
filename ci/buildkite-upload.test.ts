import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "../test-support/test-git-env";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

// In ci/, not beside .buildkite/upload.sh: vitest's `**/*.test.ts` skips
// dot-directories, so a suite in .buildkite/ would never run.
subprocessSuite("bash running .buildkite/upload.sh against a fixture repo and a fake buildkite-agent");

const SCRIPT = join(import.meta.dirname, "..", ".buildkite", "upload.sh");

const PIPELINE = join(import.meta.dirname, "..", ".buildkite", "pipeline.yml");

const GREEN_TREE = join(import.meta.dirname, "..", ".buildkite", "green-tree.sh");

const TEST_STEP = join(import.meta.dirname, "..", ".buildkite", "test.sh");

/**
 * A repo whose last commit touches `files`, with a fake `buildkite-agent` that
 * logs its calls, and keeps a pipeline uploaded on stdin in `stdin.yml`.
 */
function fixture(files: string[]): { repo: string; log: string; env: NodeJS.ProcessEnv } {
  const root = scratchDir("bk-upload-");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  const log = join(root, "agent.log");
  const piped = join(root, "stdin.yml");
  mkdirSync(join(repo, ".buildkite"), { recursive: true });
  mkdirSync(bin);
  const agent = join(bin, "buildkite-agent");
  writeFileSync(
    agent,
    `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(log)}\n[ "$*" = "pipeline upload" ] && cat > ${JSON.stringify(piped)}\nexit 0\n`,
  );
  chmodSync(agent, 0o755);

  const env = { ...fixtureGitEnv(FIXTURE_GIT_IDENTITY), PATH: `${bin}:${process.env.PATH}` };
  const git = (...args: string[]) => {
    const out = spawnSync("git", args, { cwd: repo, env, encoding: "utf8", timeout: 15_000 });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
  };
  git("init", "-q", "-b", "main");
  copyFileSync(SCRIPT, join(repo, ".buildkite", "upload.sh"));
  copyFileSync(PIPELINE, join(repo, ".buildkite", "pipeline.yml"));
  git("add", ".");
  git("commit", "-qm", "base");
  // No files: the base commit is the only one, so there is no HEAD~1 to diff.
  if (files.length === 0) return { repo, log, env };
  for (const file of files) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), "x\n");
  }
  git("add", ".");
  git("commit", "-qm", "change");
  return { repo, log, env };
}

function upload(files: string[], build: { branch: string; pr: string }) {
  const { repo, log, env } = fixture(files);
  const result = spawnSync("bash", [".buildkite/upload.sh"], {
    cwd: repo,
    env: { ...env, BUILDKITE_BRANCH: build.branch, BUILDKITE_PULL_REQUEST: build.pr },
    encoding: "utf8",
    timeout: 15_000,
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  const stdinYml = join(log, "..", "stdin.yml");
  const piped = existsSync(stdinYml) ? readFileSync(stdinYml, "utf8") : null;
  return { status: result.status, stdout: result.stdout, calls, piped };
}

const MAIN_PUSH = { branch: "main", pr: "false" };

describe(".buildkite/upload.sh", () => {
  it("uploads no steps for a push to main that touches only journal and learnings", () => {
    const result = upload(["journal/remi/105.md", "learnings/harness/x.md"], MAIN_PUSH);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.stdout).toContain("journal/learnings-only push to main");
  });

  it("uploads the pipeline for a push to main that touches code", () => {
    expect(upload(["ralph.sh"], MAIN_PUSH).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });

  it("uploads the pipeline when a push to main mixes journal and code", () => {
    expect(upload(["journal/a.md", "loop/paths.ts"], MAIN_PUSH).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });

  it("uploads the pipeline for a journal-only pull request whose tree nobody marked: its check is required", () => {
    expect(upload(["journal/a.md"], { branch: "remi/105-x", pr: "152" }).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });

  it("uploads the pipeline for a merge-queue branch with its test step ahead of branch builds", () => {
    const result = upload(["journal/a.md"], { branch: "mergify/merge-queue/abc", pr: "false" });
    expect(result.calls).toEqual(["pipeline upload"]);
    expect(result.piped).toContain("\n    priority: 10\n");
    expect(result.piped).not.toContain("priority: 0");
    // Everything else is the pipeline as committed.
    expect(result.piped?.replace("priority: 10", "priority: 0")).toBe(readFileSync(PIPELINE, "utf8"));
  });

  it("leaves a branch build at the committed priority", () => {
    expect(readFileSync(PIPELINE, "utf8")).toContain("\n    priority: 0\n");
    expect(upload(["loop/a.ts"], { branch: "remi/105-x", pr: "false" }).piped).toBeNull();
  });

  it("uploads the pipeline when a push to main has no parent to diff against", () => {
    expect(upload([], MAIN_PUSH).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });
});

/**
 * A fixture whose repo also carries green-tree.sh, with the marks in a scratch
 * directory. `BUILDKITE_REBUILT_FROM_BUILD_ID` is emptied: this suite may
 * itself be running in a build someone rebuilt.
 */
function greenFixture(files: string[]) {
  const { repo, log, env: base } = fixture(files);
  const marks = join(repo, "..", "green-trees");
  const env: NodeJS.ProcessEnv = { ...base, FRESNEL_CI_GREEN_DIR: marks, BUILDKITE_REBUILT_FROM_BUILD_ID: "", BUILDKITE_BUILD_URL: "https://ci.example/builds/7" };
  const run = (argv: string[], extra: NodeJS.ProcessEnv = {}) => {
    const out = spawnSync(argv[0]!, argv.slice(1), { cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 15_000 });
    return { status: out.status, stdout: out.stdout, stderr: out.stderr };
  };
  const git = (...args: string[]) => {
    const out = run(["git", ...args]);
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
    return out.stdout.trim();
  };
  copyFileSync(GREEN_TREE, join(repo, ".buildkite", "green-tree.sh"));
  git("add", ".");
  git("commit", "-qm", "the green-tree script");
  const commit = (file: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), "y\n");
    git("add", ".");
    git("commit", "-qm", `change ${file}`);
  };
  const green = (verb: "has" | "mark" | "forget", extra: NodeJS.ProcessEnv = {}) => run(["bash", ".buildkite/green-tree.sh", verb], extra);
  const uploadAs = (build: { branch: string; pr: string }, extra: NodeJS.ProcessEnv = {}) => {
    const out = run(["bash", ".buildkite/upload.sh"], { BUILDKITE_BRANCH: build.branch, BUILDKITE_PULL_REQUEST: build.pr, ...extra });
    return { ...out, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
  };
  return { repo, marks, commit, git, green, uploadAs, run };
}

/**
 * The test step in a green fixture, under a fake `bun` that logs its arguments
 * and fails the one command named in `failing`.
 */
function testStepFixture(failing = "") {
  const fx = greenFixture(["loop/a.ts"]);
  const bin = join(fx.repo, "..", "fake-bun");
  const bunLog = join(fx.repo, "..", "bun.log");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "bun"),
    `#!/usr/bin/env bash\n[ "$*" = "--version" ] && { echo 9.9.9; exit 0; }\necho "$*" >> ${JSON.stringify(bunLog)}\n[ "$*" = ${JSON.stringify(failing)} ] && exit 1\nexit 0\n`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  copyFileSync(TEST_STEP, join(fx.repo, ".buildkite", "test.sh"));
  // On GitHub Actions this suite itself runs inside one part of the work: its
  // variables must not reach the script under test.
  const whole = { FRESNEL_CI_PART: "", FRESNEL_CI_SHARD: "", FRESNEL_CI_BASE: "" };
  const step = (branch: string, part: NodeJS.ProcessEnv = {}) => {
    const out = fx.run(["bash", ".buildkite/test.sh"], {
      ...whole,
      ...part,
      PATH: `${bin}:${process.env.PATH}`,
      BUILDKITE_BRANCH: branch,
      FRESNEL_CI_LOCK: join(fx.repo, "..", "suite.lock"),
    });
    const ran = existsSync(bunLog) ? readFileSync(bunLog, "utf8").trim().split("\n") : [];
    writeFileSync(bunLog, "");
    return { ...out, ran: ran.filter(Boolean) };
  };
  // The mark is read under the same fake bun: its version is part of the key.
  const isGreen = () => fx.green("has", { PATH: `${bin}:${process.env.PATH}` }).status === 0;
  /** A build someone rebuilt by hand, whose suite fails. */
  const redRebuild = () => {
    writeFileSync(join(bin, "bun"), readFileSync(join(bin, "bun"), "utf8").replace('[ "$*" = "" ]', '[ "$*" = "run test" ]'));
    return fx.run(["bash", ".buildkite/test.sh"], {
      ...whole,
      PATH: `${bin}:${process.env.PATH}`,
      BUILDKITE_BRANCH: "main",
      BUILDKITE_REBUILT_FROM_BUILD_ID: "0191-abc",
      FRESNEL_CI_LOCK: join(fx.repo, "..", "suite.lock"),
    });
  };
  return { step, isGreen, redRebuild, git: fx.git };
}

describe(".buildkite/test.sh and the trees it has passed", () => {
  it("marks the tree once typecheck, lint and the full suite pass, and skips its next build", () => {
    const { step, isGreen } = testStepFixture();
    const first = step("mergify/merge-queue/abc");
    expect(first.status).toBe(0);
    expect(first.ran).toEqual(["install --frozen-lockfile", "run typecheck", "run lint", "run test"]);
    expect(isGreen()).toBe(true);

    const second = step("main");
    expect(second.status).toBe(0);
    expect(second.ran).toEqual([]);
    expect(second.stdout).toContain("already passed the full suite");
  });

  it("takes the mark away when a rebuild of the tree goes red", () => {
    const { step, isGreen, redRebuild } = testStepFixture();
    step("main");
    expect(isGreen()).toBe(true);
    expect(redRebuild().status).not.toBe(0);
    expect(isGreen()).toBe(false);
  });

  it("does not mark a tree whose suite failed", () => {
    const { step, isGreen } = testStepFixture("run test");
    expect(step("main").status).not.toBe(0);
    expect(isGreen()).toBe(false);
    // And so the next build of it runs everything again.
    expect(step("main").ran).toContain("run test");
  });
});

describe(".buildkite/test.sh split over GitHub Actions' jobs", () => {
  it("runs typecheck and lint alone, or one shard of the suite alone, and marks nothing", () => {
    const { step, isGreen } = testStepFixture();
    const check = step("main", { FRESNEL_CI_PART: "check" });
    expect(check.status).toBe(0);
    expect(check.ran).toEqual(["install --frozen-lockfile", "run typecheck", "run lint"]);

    const suite = step("main", { FRESNEL_CI_PART: "suite", FRESNEL_CI_SHARD: "2/4" });
    expect(suite.status).toBe(0);
    expect(suite.ran).toEqual(["install --frozen-lockfile", "run test --shard=2/4"]);
    expect(isGreen()).toBe(false);
  });

  it("compares a pull request's merge commit with its first parent, without asking for the history", () => {
    const { step, git } = testStepFixture();
    git("checkout", "-q", "-b", "topic");
    git("commit", "-q", "--allow-empty", "-m", "topic");
    git("checkout", "-q", "-");
    git("commit", "-q", "--allow-empty", "-m", "main moved on");
    const main = git("rev-parse", "HEAD");
    git("merge", "-q", "--no-ff", "-m", "merge", "topic");
    // The fixture has no `origin`: a fetch would fail the step before it asked for a scope.
    const suite = { FRESNEL_CI_PART: "suite", FRESNEL_CI_SHARD: "1/4" };
    expect(step("topic", { ...suite, FRESNEL_CI_BASE: "HEAD^1" }).ran).toContain(`ci/test-scope.ts ${main}`);
    expect(step("topic", suite).ran.join()).not.toContain("test-scope");
  });

  it("fails the job of the part that failed", () => {
    expect(testStepFixture("run lint").step("main", { FRESNEL_CI_PART: "check" }).status).not.toBe(0);
    const shard = { FRESNEL_CI_PART: "suite", FRESNEL_CI_SHARD: "1/4" };
    expect(testStepFixture("run test --shard=1/4").step("main", shard).status).not.toBe(0);
  });

  it("refuses a part it does not know, instead of passing with nothing run", () => {
    const { step } = testStepFixture();
    const out = step("main", { FRESNEL_CI_PART: "tests" });
    expect(out.status).toBe(2);
    expect(out.ran).toEqual([]);
  });
});

describe(".buildkite/green-tree.sh", () => {
  it("does not know a tree nobody marked", () => {
    const { green } = greenFixture(["loop/a.ts"]);
    expect(green("has").status).toBe(1);
  });

  it("knows a marked tree, and says which build proved it", () => {
    const { green } = greenFixture(["loop/a.ts"]);
    expect(green("mark").status).toBe(0);
    const has = green("has");
    expect(has.status).toBe(0);
    expect(has.stdout).toContain("https://ci.example/builds/7");
  });

  it("still knows the tree after a journal or learnings push: no test reads them", () => {
    const { green, commit } = greenFixture(["loop/a.ts"]);
    green("mark");
    commit("journal/remi/105.md");
    commit("learnings/harness/x.md");
    expect(green("has").status).toBe(0);
  });

  it("does not know the tree once code changes", () => {
    const { green, commit } = greenFixture(["loop/a.ts"]);
    green("mark");
    commit("loop/b.ts");
    expect(green("has").status).toBe(1);
  });

  it("never answers for a build someone rebuilt by hand", () => {
    const { green } = greenFixture(["loop/a.ts"]);
    green("mark");
    expect(green("has", { BUILDKITE_REBUILT_FROM_BUILD_ID: "0191-abc" }).status).toBe(1);
  });

  it("forgets a mark older than a week", () => {
    const { green, marks } = greenFixture(["loop/a.ts"]);
    green("mark");
    const [mark] = readdirSync(marks);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    utimesSync(join(marks, mark!), eightDaysAgo, eightDaysAgo);
    expect(green("has").status).toBe(1);
  });

  it("reads as not green, and cannot mark, where the marks cannot be kept", () => {
    const { green, marks } = greenFixture(["loop/a.ts"]);
    // A file where the directory should be.
    writeFileSync(marks, "");
    expect(green("mark").status).toBe(1);
    expect(green("has").status).toBe(1);
  });

  it("does not mark a checkout whose tracked files differ from HEAD", () => {
    const { green, repo } = greenFixture(["loop/a.ts"]);
    writeFileSync(join(repo, "loop/a.ts"), "edited by hand\n");
    expect(green("mark").status).toBe(1);
    expect(green("has").status).toBe(1);
  });

  it("forgets a mark on request", () => {
    const { green } = greenFixture(["loop/a.ts"]);
    green("mark");
    expect(green("forget").status).toBe(0);
    expect(green("has").status).toBe(1);
  });

  it("leaves no half-written mark behind", () => {
    const { green, marks } = greenFixture(["loop/a.ts"]);
    green("mark");
    expect(readdirSync(marks).filter((name) => name.startsWith("."))).toEqual([]);
  });
});

describe(".buildkite/upload.sh with a tree that already passed", () => {
  it("uploads no steps for the push to main that follows the merge queue's build", () => {
    const { green, uploadAs } = greenFixture(["loop/a.ts"]);
    green("mark");
    const result = uploadAs(MAIN_PUSH);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.stdout).toContain("already passed the full suite");
    expect(result.stdout).toContain("https://ci.example/builds/7");
  });

  it("uploads no steps on a pull request or a merge-queue branch either: the tree is what was tested", () => {
    const { green, uploadAs } = greenFixture(["loop/a.ts"]);
    green("mark");
    expect(uploadAs({ branch: "remi/105-x", pr: "152" }).calls).toEqual([]);
    expect(uploadAs({ branch: "mergify/merge-queue/abc", pr: "false" }).calls).toEqual([]);
  });

  it("uploads the pipeline for a tree nobody marked", () => {
    const { uploadAs } = greenFixture(["loop/a.ts"]);
    expect(uploadAs(MAIN_PUSH).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });

  it("uploads the pipeline when the build was rebuilt by hand", () => {
    const { green, uploadAs } = greenFixture(["loop/a.ts"]);
    green("mark");
    expect(uploadAs(MAIN_PUSH, { BUILDKITE_REBUILT_FROM_BUILD_ID: "0191-abc" }).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });
});
