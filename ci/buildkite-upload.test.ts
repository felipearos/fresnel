import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { fixtureGitEnv } from "../test-support/test-git-env";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

// In ci/, not beside .buildkite/upload.sh: vitest's `**/*.test.ts` skips
// dot-directories, so a suite in .buildkite/ would never run.
subprocessSuite("bash running .buildkite/upload.sh against a fixture repo and a fake buildkite-agent");

const SCRIPT = join(import.meta.dirname, "..", ".buildkite", "upload.sh");

/** A repo whose last commit touches `files`, with a fake `buildkite-agent` that logs its calls. */
function fixture(files: string[]): { repo: string; log: string; env: NodeJS.ProcessEnv } {
  const root = scratchDir("bk-upload-");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  const log = join(root, "agent.log");
  mkdirSync(join(repo, ".buildkite"), { recursive: true });
  mkdirSync(bin);
  const agent = join(bin, "buildkite-agent");
  writeFileSync(agent, `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(log)}\n`);
  chmodSync(agent, 0o755);

  const env = { ...fixtureGitEnv(), PATH: `${bin}:${process.env.PATH}` };
  const git = (...args: string[]) => {
    const out = spawnSync("git", args, { cwd: repo, env, encoding: "utf8", timeout: 15_000 });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
  };
  git("init", "-q", "-b", "main");
  copyFileSync(SCRIPT, join(repo, ".buildkite", "upload.sh"));
  writeFileSync(join(repo, ".buildkite", "pipeline.yml"), "steps: []\n");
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
  return { status: result.status, stdout: result.stdout, calls };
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

  it("uploads the pipeline for a pull request, even a journal-only one: its check is required", () => {
    expect(upload(["journal/a.md"], { branch: "remi/105-x", pr: "152" }).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });

  it("uploads the pipeline for a merge-queue branch", () => {
    expect(upload(["journal/a.md"], { branch: "mergify/merge-queue/abc", pr: "false" }).calls).toEqual([
      "pipeline upload .buildkite/pipeline.yml",
    ]);
  });

  it("uploads the pipeline when a push to main has no parent to diff against", () => {
    expect(upload([], MAIN_PUSH).calls).toEqual(["pipeline upload .buildkite/pipeline.yml"]);
  });
});
