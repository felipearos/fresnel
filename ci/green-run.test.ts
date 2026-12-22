import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("bash running ci/green-run.sh over a fake gh and the real jq");

const KEY = "a".repeat(40);

interface Run {
  id: number;
  branch?: string;
  fork?: boolean;
  expired?: boolean;
  /** What each successive read of the run answers; the last one repeats. */
  reads?: { status: string; conclusion: string | null; path?: string }[];
}

const GREEN = { status: "completed", conclusion: "success" };

/** The script against a repository with `runs`, each holding an artifact for the key. */
function greenRun(runs: Run[], key = KEY) {
  const dir = scratchDir("green-run-");
  const log = join(dir, "gh.log");
  writeFileSync(log, "");
  const artifacts = runs.map((run) => ({
    expired: run.expired ?? false,
    workflow_run: { id: run.id, repository_id: 1, head_repository_id: run.fork ? 2 : 1, head_branch: run.branch ?? "mergify/merge-queue/abc" },
  }));
  writeFileSync(join(dir, "artifacts.json"), JSON.stringify({ artifacts }));
  for (const run of runs) {
    (run.reads ?? [GREEN]).forEach((read, i, all) => {
      const body = { path: ".github/workflows/ci.yml", html_url: `https://ci.example/runs/${run.id}`, ...read };
      writeFileSync(join(dir, `run-${run.id}-${i + 1}.json`), JSON.stringify(body));
      if (i === all.length - 1) writeFileSync(join(dir, `run-${run.id}-last.json`), JSON.stringify(body));
    });
  }
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "$2" >>"${log}"
case "$2" in
  */artifacts\\?*) file="${dir}/artifacts.json" ;;
  */runs/*) id="\${2##*/}"; n=$(grep -c "/runs/$id$" "${log}"); file="${dir}/run-$id-$n.json"; [ -f "$file" ] || file="${dir}/run-$id-last.json" ;;
esac
[ -f "$file" ] || { echo "HTTP 404" >&2; exit 1; }
exec jq -r "$4" "$file"
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const out = spawnSync("bash", [join(import.meta.dirname, "green-run.sh"), "acme/app", key], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FRESNEL_CI_GREEN_POLL: "0" },
  });
  return { status: out.status, stdout: out.stdout.trim(), calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
}

describe("ci/green-run.sh", () => {
  it("names the merge queue's green run of the same tree", () => {
    expect(greenRun([{ id: 7 }])).toMatchObject({ status: 0, stdout: "https://ci.example/runs/7" });
  });

  it("takes main's own green run as proof too", () => {
    expect(greenRun([{ id: 7, branch: "main" }]).status).toBe(0);
  });

  it("does not know a tree no run vouches for", () => {
    expect(greenRun([])).toMatchObject({ status: 1, stdout: "" });
  });

  it("does not believe a fork, a branch that runs only affected tests, or an expired record", () => {
    for (const run of [{ id: 7, fork: true }, { id: 7, branch: "remi/12-x" }, { id: 7, expired: true }]) {
      expect(greenRun([run]).status, JSON.stringify(run)).toBe(1);
    }
  });

  it("does not believe a run that went red on a re-run, or another workflow's", () => {
    expect(greenRun([{ id: 7, reads: [{ status: "completed", conclusion: "failure" }] }]).status).toBe(1);
    expect(greenRun([{ id: 7, reads: [{ ...GREEN, path: ".github/workflows/other.yml" }] }]).status).toBe(1);
  });

  it("waits for a run whose last job has just reported, and gives up on one that never ends", () => {
    const running = { status: "in_progress", conclusion: null };
    expect(greenRun([{ id: 7, reads: [running, GREEN] }]).status).toBe(0);
    const stuck = greenRun([{ id: 7, reads: [running] }]);
    expect(stuck.status).toBe(1);
    expect(stuck.calls.length).toBeLessThanOrEqual(7);
  });

  it("asks a second run when the first is no proof", () => {
    const red = { id: 7, reads: [{ status: "completed", conclusion: "failure" }] };
    expect(greenRun([red, { id: 8 }])).toMatchObject({ status: 0, stdout: "https://ci.example/runs/8" });
  });

  it("asks nothing without a key", () => {
    for (const key of ["", "not a key"]) expect(greenRun([{ id: 7 }], key)).toMatchObject({ status: 1, calls: [] });
  });
});
