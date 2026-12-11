/**
 * The ci-doctor's gate against the shared gate contract (#315, #320). Its
 * scratch project is a Buildkite project with no read token, so every poll's
 * scan answers `no Buildkite token` before any GitHub read, and the gate
 * reaches no network and calls no `gh`.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { gateContract } from "../loop/gate-contract";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs ci-doctor/gate.ts through bun and git");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
const DOCTOR_LOOP = "doco";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const gitIn = (cwd: string, ...args: string[]): void => {
  const out = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
};

/**
 * A temp git repo carrying loggd's `.ralph/`, never this checkout's, with a
 * ci-doctor rostered exactly once. Its required checks are Buildkite's, which
 * makes it a Buildkite project: with no read token the scan stops there. The
 * gate reads nothing from origin while it cannot retry (no retry token), so
 * no bare origin is needed; the store lives in the repo's git directory.
 */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-ci-doctor-contract-"));
  roots.push(root);
  gitIn(tmpdir(), "init", "-q", "-b", "main", root);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  const base = JSON.parse(readFileSync(join(FIXTURE, "config.json"), "utf8")) as Record<string, unknown>;
  const loops = (base.loops as (string | { role?: string })[]).filter(
    (loop) => typeof loop === "string" || loop.role !== "ci-doctor",
  );
  const config = { ...base, loops: [...loops, { name: DOCTOR_LOOP, role: "ci-doctor" }], requiredChecks: ["buildkite/loggd"] };
  writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify(config));
  gitIn(root, "add", "-A", ".ralph", ":!.ralph/logs");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "rules");
  return root;
}

gateContract({
  name: "ci-doctor-gate",
  gate: join(HOME, "ci-doctor", "gate.ts"),
  project,
  // Empty tokens: the host's own must never reach a test gate.
  env: () => ({
    RALPH_LOOP_NAME: DOCTOR_LOOP,
    RALPH_RUN_ID: "run-contract",
    RALPH_BASE_BRANCH: "main",
    RALPH_BUILDKITE_READ_TOKEN: "",
    RALPH_BUILDKITE_RETRY_TOKEN: "",
  }),
});
