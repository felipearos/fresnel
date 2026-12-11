/**
 * The triager's gate against the shared gate contract (#315, #323): the first
 * test to start `triage/gate.ts` as a process. It wraps the coder's gate and
 * keeps its `frontier-gate` prefix. The fixture rosters a triager (`tria`) and
 * sets no `triage.jira` block, so the handoff pass is skipped. Its scratch
 * project is a temp git repository carrying loggd's `.ralph/`; fake `gh`,
 * `bun` and `git` first on PATH (`test-support/fake-gate-bin.ts`) make every
 * poll answer "nothing to do" without a network.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { gateContract } from "../loop/gate-contract";
import { fakeGateBin } from "../test-support/fake-gate-bin";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs triage/gate.ts through bun, with fake gh, bun and git");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
const TRIAGER_LOOP = "tria";

const fakes = fakeGateBin();
const roots: string[] = [];
afterAll(() => {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
  fakes.cleanup();
});

/** A temp git repository carrying loggd's `.ralph/`, never this checkout's. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-triage-contract-"));
  roots.push(root);
  const init = spawnSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  return root;
}

gateContract({
  name: "frontier-gate",
  gate: join(HOME, "triage", "gate.ts"),
  project,
  env: () => ({ PATH: `${fakes.dir}:${process.env.PATH ?? ""}`, RALPH_LOOP_NAME: TRIAGER_LOOP, RALPH_RUN_ID: "run-contract" }),
});
