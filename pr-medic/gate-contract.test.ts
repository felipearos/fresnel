/**
 * The pr-medic's gate against the shared gate contract (#315, #321). Its
 * scratch project ropes in a medic and a fake `gh` on PATH that answers the
 * open PR query with no PR and refuses anything else, so every poll answers
 * "no red operator PR" without a network.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { gateContract } from "../loop/gate-contract";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs pr-medic/gate.ts through bun, git and a fake gh");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
const MEDIC_LOOP = "medi";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const gitIn = (cwd: string, ...args: string[]): void => {
  const out = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
};

/**
 * A temp git repo carrying loggd's `.ralph/`, never this checkout's, with a
 * pr-medic rostered exactly once and operator branches to watch. The fake
 * `gh` under `bin/` lists no open PR, so the poll finds nothing; its text
 * never starts `version=1`, so the contract's stray-outcome scan skips it.
 */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-pr-medic-contract-"));
  roots.push(root);
  gitIn(tmpdir(), "init", "-q", "-b", "main", root);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  const base = JSON.parse(readFileSync(join(FIXTURE, "config.json"), "utf8")) as Record<string, unknown>;
  const loops = (base.loops as (string | { role?: string })[]).filter(
    (loop) => typeof loop === "string" || loop.role !== "pr-medic",
  );
  const config = { ...base, loops: [...loops, { name: MEDIC_LOOP, role: "pr-medic" }], prMedic: { branches: ["felipearosr/*"] } };
  writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify(config));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const none = JSON.stringify({ data: { repository: { pullRequests: { nodes: [] } } } });
  writeFileSync(join(bin, "gh"), ["#!/bin/sh", `if [ "$1 $2" = "api graphql" ]; then echo '${none}'; exit 0; fi`, "exit 1", ""].join("\n"));
  chmodSync(join(bin, "gh"), 0o755);
  gitIn(root, "add", "-A", ".ralph", ":!.ralph/logs");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "rules");
  return root;
}

gateContract({
  name: "pr-medic-gate",
  gate: join(HOME, "pr-medic", "gate.ts"),
  project,
  // Empty tokens: the host's own must never reach a test gate.
  env: (root) => ({
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
    RALPH_LOOP_NAME: MEDIC_LOOP,
    RALPH_RUN_ID: "run-contract",
    RALPH_BASE_BRANCH: "main",
    RALPH_BUILDKITE_READ_TOKEN: "",
    RALPH_BUILDKITE_RETRY_TOKEN: "",
  }),
});
