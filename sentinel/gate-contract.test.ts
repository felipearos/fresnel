/**
 * The sentinel's gate against the shared gate contract (#315, #319). Its
 * scratch project switches the sentinel off, so every poll answers
 * `disabled in config` and the gate reads no reporter, store or tracker.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { gateContract } from "../loop/gate-contract";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs sentinel/gate.ts through bun and git");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
const SENTINEL_LOOP = "senti";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const gitIn = (cwd: string, ...args: string[]): void => {
  const out = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
};

/**
 * A temp git worktree carrying loggd's `.ralph/`, never this checkout's, with
 * a sentinel rostered exactly once and a block that validates but is switched
 * off. Its config is pushed to a bare origin beside it, because the gate reads
 * its rules from origin before every poll.
 */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-sentinel-contract-"));
  roots.push(root, `${root}-origin.git`);
  gitIn(tmpdir(), "init", "-q", "--bare", "-b", "main", `${root}-origin.git`);
  gitIn(tmpdir(), "init", "-q", "-b", "main", root);
  gitIn(root, "remote", "add", "origin", `${root}-origin.git`);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  const base = JSON.parse(readFileSync(join(FIXTURE, "config.json"), "utf8")) as Record<string, unknown>;
  const loops = (base.loops as { role?: string }[]).filter((loop) => loop.role !== "sentinel");
  const config = {
    ...base,
    loops: [...loops, { name: SENTINEL_LOOP, role: "sentinel" }],
    sentinel: { enabled: false, reporter: { kind: "sentry", org: "acme", project: "web" } },
  };
  writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify(config));
  gitIn(root, "add", "-A", ".ralph", ":!.ralph/logs");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "rules");
  gitIn(root, "push", "-q", "origin", "HEAD:main");
  return root;
}

gateContract({
  name: "sentinel-gate",
  gate: join(HOME, "sentinel", "gate.ts"),
  project,
  // Empty tokens: the host's own must never reach a test gate.
  env: () => ({
    RALPH_LOOP_NAME: SENTINEL_LOOP,
    RALPH_RUN_ID: "run-contract",
    RALPH_BASE_BRANCH: "main",
    RALPH_SENTINEL_SENTRY_TOKEN: "",
    RALPH_SENTINEL_POSTHOG_TOKEN: "",
  }),
});
