/**
 * The clerk's gate against the shared gate contract (#315, #322). Its scratch
 * project carries the clerk fixture's `.ralph/` and a store nobody has polled:
 * a fresh store's first poll only starts the clock and asks Slack nothing, so
 * every poll is idle and the gate reaches no network.
 */
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll } from "vitest";

import { gateContract } from "../loop/gate-contract";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs clerk/gate.ts through bun");

const HOME = join(__dirname, "..");
const FIXTURE = join(HOME, "fixtures", "clerk", ".ralph");

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A temp dir carrying the clerk fixture's `.ralph/`, never this checkout's. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-clerk-contract-"));
  roots.push(root);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  return root;
}

gateContract({
  name: "clerk-gate",
  gate: join(HOME, "clerk", "gate.ts"),
  project,
  // Not real tokens: the host's own must never reach a test gate, and no poll
  // here gets as far as a Slack or Jira call.
  env: () => ({
    RALPH_LOOP_NAME: "clara",
    RALPH_CLERK_SLACK_TOKEN: "xoxb-test-not-a-real-token",
    RALPH_CLERK_JIRA_TOKEN: "clerk@example.com:not-a-real-token",
  }),
});
