/**
 * The coder's gate against the shared gate contract (#315, #323). Its scratch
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

subprocessSuite("runs frontier/frontier-gate.ts through bun, with fake gh, bun and git");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
const CODER_LOOP = "ralph";

const fakes = fakeGateBin();
const roots: string[] = [];
afterAll(() => {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
  fakes.cleanup();
});

/** A temp git repository carrying loggd's `.ralph/`, never this checkout's. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-frontier-contract-"));
  roots.push(root);
  const init = spawnSync("git", ["init", "-q", "-b", "main", root], { encoding: "utf8" });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  return root;
}

gateContract({
  name: "frontier-gate",
  gate: join(HOME, "frontier", "frontier-gate.ts"),
  project,
  env: () => ({ PATH: `${fakes.dir}:${process.env.PATH ?? ""}`, RALPH_LOOP_NAME: CODER_LOOP, RALPH_RUN_ID: "run-contract" }),
});
