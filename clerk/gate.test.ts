// @vitest-environment node
/**
 * The clerk's gate contract (felipearos/ralph#316, #317): the lines `ralph.sh`
 * reads, the `--once` verdict, and the blocking wait that honours the control
 * inbox and a supervisor that is gone, run as the supervisor runs it against
 * the clerk fixture project. What a poll decides from Slack is
 * `clerk/gate-poll.test.ts`'s, against a fake Slack in-process: no process
 * here ever reaches Slack.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { hasPendingCommand, readInbox } from "../loop/control-inbox";
import { commandFromInbox } from "../loop/controls";
import { finishGate, runGate, type GateWorld } from "../loop/gate-runner";
import { CLERK_DEFAULTS } from "../loop/project-config";
import { subprocessSuite } from "../test-support/test-timeouts";
import { APP_LABELS, SITE } from "./fakes";
import { CONTROL_PENDING_LINE, clerkGate, verdictLine, waitingLine, type PollDeps } from "./gate";

subprocessSuite("runs clerk/gate.ts through bun");

const HOME = join(__dirname, "..");
const GATE = join(HOME, "clerk", "gate.ts");
const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || process.execPath;
const FIXTURE = join(HOME, "fixtures", "clerk", ".ralph");

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A worktree carrying the clerk fixture's `.ralph/`. */
function intakeProject(): string {
  const root = mkdtempSync(join(tmpdir(), "ralph-clerk-gate-"));
  roots.push(root);
  cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
  return root;
}

/** The remedy line a refusal for a missing Slack token prints. */
const REMEDY = /^clerk-gate: stopping the loop — the gate was handed no RALPH_CLERK_SLACK_TOKEN; store the clerk's Slack bot token/;

const gateEnv = (project: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  RALPH_PROJECT: project,
  RALPH_LOOP_NAME: "clara",
  // Not a real token. Every process here stops before its first Slack call:
  // a fresh store's first poll only starts the clock.
  RALPH_CLERK_SLACK_TOKEN: "xoxb-test-not-a-real-token",
  RALPH_CLERK_JIRA_TOKEN: "clerk@example.com:not-a-real-token",
  ...extra,
});

describe("the lines the supervisor reads", () => {
  // `ralph.sh`'s two patterns, verbatim.
  const CASE_LINE = /^[A-Za-z0-9_.-]+: work available — (.*)$/;
  const CONTROL_LINE = /^[A-Za-z0-9_.-]+: control command waiting/;

  it("never read as a case when there is none", () => {
    const line = verdictLine({ work: false, why: "the channel is quiet" });
    expect(line).toBe("clerk-gate: nothing to do — the channel is quiet");
    expect(CASE_LINE.test(line)).toBe(false);
  });

  it("carry a case the supervisor can read off them", () => {
    expect(CASE_LINE.exec(verdictLine({ work: true, why: "2 settled reports" }))?.[1]).toBe("2 settled reports");
  });

  it("hand back to the control checkpoint in the shape ralph.sh matches", () => {
    expect(CONTROL_LINE.test(CONTROL_PENDING_LINE)).toBe(true);
    expect(CASE_LINE.test(CONTROL_PENDING_LINE)).toBe(false);
  });

  it("prove an idle clerk is alive rather than dead", () => {
    const now = Date.parse("2026-10-20T10:00:00Z");
    const line = waitingLine(
      { work: false, why: "the channel is quiet" },
      { poll: 3, waitingSince: new Date(now - 900_000), now: new Date(now), waitSeconds: 300 },
    );
    expect(line).toBe("clerk-gate: the channel is quiet at 2026-10-20T10:00:00Z — waiting 300s (poll 3, idle 15m)");
    expect(CASE_LINE.test(line)).toBe(false);
  });
});

describe("the gate as a process", () => {
  it("starts the clock on a fresh store without asking Slack anything, and exits 1", () => {
    // The token is not a real one, and nothing may reach Slack with it: the
    // first poll of a store only records where the clerk starts.
    const project = intakeProject();
    const run = spawnSync(BUN, [GATE, "--once"], { cwd: project, encoding: "utf8", env: gateEnv(project) });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(1);
    expect(run.stdout.trim()).toMatch(/^clerk-gate: nothing to do — starting at \d+\.\d{6}: nothing posted before it is filed$/);
  });

  it("stops the loop when it was handed no token: the remedy, a stop in its own inbox, and exit 2", () => {
    const project = intakeProject();
    const run = spawnSync(BUN, [GATE, "--once"], {
      cwd: project,
      encoding: "utf8",
      env: gateEnv(project, { RALPH_CLERK_SLACK_TOKEN: "", RALPH_RUN_ID: "clara-run-1" }),
    });
    expect(run.status).toBe(2);
    const lines = run.stdout.trim().split("\n");
    expect(lines[0]).toMatch(/^clerk-gate: stopping the loop — the gate was handed no RALPH_CLERK_SLACK_TOKEN; store the clerk's Slack bot token/);
    const inbox = readInbox(project);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.kind === "command" && inbox[0]!.value).toMatchObject({ command: "stop", loop: "clara", run: "clara-run-1", stop: "blocked", via: "clerk-gate" });
    expect(hasPendingCommand(project)).toBe(true);
    // And it is a command the supervisor's checkpoint applies: a `stop` of
    // kind `blocked`, addressed to this loop and this run.
    const command = inbox[0]!.kind === "command" ? commandFromInbox({ stem: inbox[0]!.stem, value: inbox[0]!.value }) : null;
    expect(command).toMatchObject({ command: "stop", stopKind: "blocked", loop: "clara", run: "clara-run-1", via: "clerk-gate" });
    expect(command?.why).toContain("RALPH_CLERK_SLACK_TOKEN");
  });

  it("refuses to guess a channel for a project with no clerk block, as a non-verdict exit", () => {
    const project = intakeProject();
    const config = JSON.parse(readFileSync(join(project, ".ralph", "config.json"), "utf8"));
    delete config.clerk;
    config.loops = ["ralph"];
    writeFileSync(join(project, ".ralph", "config.json"), JSON.stringify(config));
    const run = spawnSync(BUN, [GATE, "--once"], { cwd: project, encoding: "utf8", env: gateEnv(project) });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("no 'clerk' block");
  });

  it("ends a refusal whose stop was queued on the control hand-back, with no waiting line", () => {
    const project = intakeProject();
    const outcomeFile = join(project, "gate-outcome");
    const run = spawnSync(BUN, [GATE, "3600"], {
      cwd: project,
      encoding: "utf8",
      env: gateEnv(project, {
        RALPH_CLERK_SLACK_TOKEN: "",
        RALPH_SUPERVISOR_PID: String(process.pid),
        RALPH_CONTROL_POLL_SECONDS: "1",
        RALPH_GATE_OUTCOME_FILE: outcomeFile,
      }),
      // A safety net only: the refusal answers on the first poll, with no wait.
      timeout: 20_000,
    });
    expect(run.status).toBe(0);
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(REMEDY);
    expect(lines[1]).toBe(CONTROL_PENDING_LINE);
    expect(run.stdout).not.toContain("— waiting");
    const inbox = readInbox(project);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.kind === "command" && inbox[0]!.value).toMatchObject({ command: "stop", loop: "clara", stop: "blocked", via: "clerk-gate" });
    expect(readFileSync(outcomeFile, "utf8").split("\n")).toContain("outcome=control");
  });
});

describe("a refusal on the gate runner, in process", () => {
  const NOT_QUEUED = "clerk-gate: the stop could not be written to the inbox — failing so the supervisor stops";
  /** Deps with no Slack token: the poll refuses before it reads the store or anything else. */
  function refusedDeps(queued: boolean): PollDeps {
    const dir = mkdtempSync(join(tmpdir(), "ralph-clerk-refusal-"));
    roots.push(dir);
    return {
      rules: { ...CLERK_DEFAULTS, appLabels: APP_LABELS, channel: "C0TESTCHAN1", canvas: null, shadowCanvas: null, operator: null, jira: { site: SITE, project: "OA" } },
      now: () => Date.parse("2026-10-20T10:00:00Z"),
      slack: null,
      jira: null,
      storePath: join(dir, "clara.json"),
      readPlan: () => undefined,
      secret: "",
      alert: () => {},
      journal: () => {},
      intervalSeconds: 300,
      notify: () => {},
      stop: () => queued,
    };
  }

  /** A world with nothing waiting and a supervisor alive, collecting what the gate prints. */
  function world(): { world: GateWorld; out: string[]; err: string[] } {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      world: {
        now: () => new Date("2026-10-20T10:00:00Z"),
        nap: async () => {},
        controlPending: () => false,
        supervisorGone: () => false,
        env: {},
        ppid: 1,
        out: (line) => out.push(line),
        err: (line) => err.push(line),
      },
    };
  }

  async function run(queued: boolean, argv: string[]) {
    const w = world();
    const gate = clerkGate(refusedDeps(queued));
    const outcome = await runGate(gate, argv, w.world);
    const code = finishGate(gate.name, outcome, w.world);
    return { outcome, code, out: w.out, err: w.err };
  }

  it("exits broken when the stop could not be queued, rather than handing back to an empty checkpoint", async () => {
    const r = await run(false, ["300"]);
    expect(r.code).toBe(2);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(REMEDY);
    expect(r.err).toEqual([NOT_QUEUED]);
    expect([...r.out, ...r.err].some((line) => line.includes("control command waiting"))).toBe(false);
  });

  it("hands back to the control checkpoint when the stop was queued", async () => {
    const r = await run(true, ["300"]);
    expect(r.outcome).toEqual({ kind: "control" });
    expect(r.code).toBe(0);
    expect(r.out[0]).toMatch(REMEDY);
    expect(r.out.at(-1)).toBe(CONTROL_PENDING_LINE);
    expect(r.err).toEqual([]);
  });

  it("is broken in a single ask, queued or not: the remedy first, and nothing to do last", async () => {
    for (const queued of [true, false]) {
      const r = await run(queued, ["300", "--once"]);
      expect(r.code, String(queued)).toBe(2);
      expect(r.out[0]).toMatch(REMEDY);
      expect(r.err).toHaveLength(1);
      expect(r.err[0]).toMatch(/^clerk-gate: nothing to do — the gate was handed no RALPH_CLERK_SLACK_TOKEN/);
    }
  });
});
