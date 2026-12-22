/**
 * The blind-gate alert end to end (#634): the real coder's gate, as `ralph.sh`
 * starts it, against a GitHub that refuses every read, down to the line the
 * real notifier leaves in the project's feed.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { fakeGateBin } from "../test-support/fake-gate-bin";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { blindStorePath, readStore } from "./gate-blind";
import { NOTIFICATION_FEED_RELATIVE_PATH } from "./push-notification";

subprocessSuite("runs frontier/frontier-gate.ts and the notifier through bun, with fake gh, bun and git");

const ROOT = join(import.meta.dirname, "..");
const BUN = spawnSync("bun", ["-e", "console.log(process.execPath)"], { encoding: "utf8" }).stdout.trim();

it("tells the operator once, waits on, and forgets the episode when GitHub answers", async () => {
  const project = scratchDir("ralph-blind-project-");
  expect(spawnSync("git", ["init", "-q", "-b", "main", project]).status).toBe(0);
  cpSync(join(ROOT, "fixtures", "loggd", ".ralph"), join(project, ".ralph"), { recursive: true });
  const state = scratchDir("ralph-blind-state-");
  const fakes = fakeGateBin();
  // `gh` refuses while the marker stands, and so does the frontier run beside it.
  const down = join(scratchDir("ralph-blind-marker-"), "down");
  writeFileSync(down, "");
  for (const name of ["gh", "bun"]) {
    const path = join(fakes.dir, name);
    const body = readFileSync(path, "utf8").split("\n").slice(1).join("\n");
    const only = name === "bun" ? 'case "$*" in *"frontier/next.ts"*) ;; *) false;; esac && ' : "";
    writeFileSync(path, `#!/bin/sh\nif ${only}[ -e "${down}" ]; then echo "HTTP 401: Bad credentials for example-org/hidden" >&2; exit 1; fi\n${body}`);
    chmodSync(path, 0o755);
  }
  const env = {
    PATH: `${fakes.dir}:${process.env.PATH ?? ""}`, HOME: process.env.HOME, XDG_STATE_HOME: state,
    RALPH_PROJECT: project, RALPH_PROJECT_ID: "acme", RALPH_LOOP_NAME: "ralph", RALPH_RUN_ID: "run-blind",
    RALPH_SUPERVISOR_PID: String(process.pid), RALPH_CONTROL_POLL_SECONDS: "1", RALPH_GATE_BLIND_ALERT_SECONDS: "1",
  };
  const gate = spawn(BUN, [join(ROOT, "frontier", "frontier-gate.ts"), "1"], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  gate.stdout.setEncoding("utf8").on("data", (chunk: string) => (said += chunk));
  gate.stderr.setEncoding("utf8").on("data", (chunk: string) => (said += chunk));
  // One deadline for every wait, inside the test's own, so a slow run says what it never saw.
  const deadline = Date.now() + 22_000;
  const until = async (what: string, met: () => boolean): Promise<void> => {
    while (!met()) {
      if (Date.now() > deadline || gate.exitCode !== null) throw new Error(`never saw ${what}:\n${said}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const feed = join(project, NOTIFICATION_FEED_RELATIVE_PATH);
  const raised = (): Record<string, unknown>[] =>
    existsSync(feed)
      ? readFileSync(feed, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.event === "raised")
      : [];
  const waits = (): number => said.split("— waiting 1s").length - 1;
  const store = blindStorePath({ XDG_STATE_HOME: state });
  try {
    await until("the alert", () => raised().length > 0);
    const before = waits();
    await until("two more polls", () => waits() >= before + 2);
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ kind: "gate-blind", subject: "ralph cannot read GitHub", priority: "high", loop: "ralph" });
    expect(raised()[0]!.body).toContain("it refused the login");
    expect(readFileSync(feed, "utf8")).not.toContain("example-org");
    expect(Object.keys(readStore(store).loops)).toHaveLength(1);
    spawnSync("rm", ["-f", down]);
    await until("the end of the episode", () => Object.keys(readStore(store).loops).length === 0);
  } finally {
    gate.kill("SIGKILL");
    fakes.cleanup();
  }
});
