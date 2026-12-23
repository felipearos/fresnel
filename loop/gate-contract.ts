/**
 * The behaviour every intake gate owes the supervisor (#315), as one suite
 * each gate's test file runs against its own scratch project, in the manner
 * of `tracker/contract.ts`. `ralph.sh` reads a gate's verdict from its exit
 * status and the outcome file it names in `RALPH_GATE_OUTCOME_FILE` (#316,
 * #325); the gate's last line is for the operator, and for supervisors from
 * before #325 that may still be running. So this asserts all three: a single
 * ask that finds nothing, a supervisor that is gone, a command waiting in the
 * inbox, each with and without the file — that a gate given no outcome path
 * writes nothing, and that one whose project cannot be read waits (#916).
 *
 * It SPAWNS PROCESSES: every case runs the gate with `bun` as a child. The
 * calling test file must call `subprocessSuite(...)` from
 * `test-support/test-timeouts.ts` at its top (house rule 4).
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { writeInboxCommand } from "./control-inbox";

export interface GateContractSetup {
  /** The gate's line prefix, e.g. `reviewer-gate`. */
  name: string;
  /** Absolute path to the gate script. */
  gate: string;
  /**
   * A fresh scratch project root whose poll answers "nothing to do" without
   * a network: never this checkout. The caller cleans it up.
   */
  project: () => string;
  /** What the gate needs in its environment beyond PATH, HOME and RALPH_PROJECT. */
  env?: (root: string) => Record<string, string>;
}

// The real binary, not whatever wraps `bun` on PATH, as `sentinel/gate.test.ts` finds it.
const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || process.execPath;

/**
 * Only a safety net: a gate that ignores its supervisor or its inbox would
 * sleep its whole 300s interval. Kept below `subprocessSuite`'s 30s test
 * timeout so it fires first: the test fails on a "timeout" result and the
 * child is killed, rather than left polling beside the vitest worker.
 */
const KILL_AFTER_MS = 20_000;

interface Run {
  code: number | null | "timeout" | "spawn-error";
  out: string;
  err: string;
}

/** The last non-empty stdout line: the one `ralph.sh` matches. */
const lastLine = (out: string): string => out.trim().split("\n").at(-1) ?? "";

/**
 * The outcome file's fields, after asserting it is whole: `version=1` first,
 * `end` last, newline-terminated, every line in between a `key=value`.
 */
function readOutcomeFile(path: string): Record<string, string> {
  const text = readFileSync(path, "utf8");
  expect(text.endsWith("\n"), text).toBe(true);
  const lines = text.slice(0, -1).split("\n");
  expect(lines[0], text).toBe("version=1");
  expect(lines.at(-1), text).toBe("end");
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, -1)) {
    const at = line.indexOf("=");
    expect(at, text).toBeGreaterThan(0);
    fields[line.slice(0, at)] = line.slice(at + 1);
  }
  return fields;
}

/**
 * Every file under <root> (its git directory aside) that reads as an outcome
 * file, or as one half-written: what a gate given no path must never leave,
 * wherever it might have put it. The gate runs with <root> as its cwd and its
 * project, so a stray default path would land here.
 */
function outcomeFilesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.slice(root.length).split("/").includes(".git"))
    .filter((path) => path.includes(".tmp-") || readFileSync(path, "utf8").startsWith("version=1\n"));
}

export function gateContract(setup: GateContractSetup): void {
  /**
   * Built from nothing rather than from `process.env`, so a `RALPH_*`
   * variable on the host never reaches the gate under test.
   */
  const gateEnv = (root: string, extra: Record<string, string>): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? root,
    // The suite's scratch one: a gate records an unreadable poll per host (#634).
    ...(process.env.XDG_STATE_HOME === undefined ? {} : { XDG_STATE_HOME: process.env.XDG_STATE_HOME }),
    // And the host's project files (#916), which a gate reads for a marked checkout.
    ...(process.env.XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }),
    RALPH_PROJECT: root,
    ...setup.env?.(root),
    ...extra,
  });

  /** Run the gate to its exit: waits on the child, never on a clock. */
  async function run(root: string, args: string[], extra: Record<string, string> = {}): Promise<Run> {
    const child = spawn(BUN, [setup.gate, ...args], { cwd: root, env: gateEnv(root, extra), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await new Promise<number | null | "timeout" | "spawn-error">((resolve) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve("timeout");
      }, KILL_AFTER_MS);
      child.on("exit", (exitCode) => resolve(exitCode));
      // A spawn that fails emits "error" and may never emit "exit".
      child.on("error", (error) => {
        err += String(error);
        resolve("spawn-error");
      });
    });
    clearTimeout(timer);
    return { code, out, err };
  }

  /** The pid of a process that has exited: a supervisor that is gone. */
  async function deadPid(): Promise<number> {
    const child = spawn("true", [], { stdio: "ignore" });
    const pid = child.pid;
    await new Promise<void>((resolve) => child.on("exit", () => resolve()));
    if (pid === undefined) throw new Error("could not spawn a stand-in supervisor");
    return pid;
  }

  // The control slice is one second so a hand-back comes within a slice,
  // not the default fifteen; the interval stays long, so only a wake-up ends it.
  const blockingEnv = (supervisor: number): Record<string, string> => ({
    RALPH_SUPERVISOR_PID: String(supervisor),
    RALPH_CONTROL_POLL_SECONDS: "1",
  });

  describe(`${setup.name}: the gate contract`, () => {
    // One temp dir per case that names an outcome file, so the case can
    // assert the file is the only thing left there: no `.tmp-` file.
    const dirs: string[] = [];
    afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
    const outcomeDir = (): string => {
      const dir = mkdtempSync(join(tmpdir(), "ralph-gate-outcome-"));
      dirs.push(dir);
      return dir;
    };
    const nothingPrefix = `${setup.name}: nothing to do — `;

    it("exits 1 on a single ask that finds nothing, and says so on its last line", async () => {
      const root = setup.project();
      const result = await run(root, ["--once"]);
      expect(result.code, result.err).toBe(1);
      expect(lastLine(result.out).startsWith(`${setup.name}: nothing to do — `), result.out).toBe(true);
      expect(outcomeFilesUnder(root)).toEqual([]);
    });

    it("stops, exit 0, when its supervisor is gone", async () => {
      const root = setup.project();
      const pid = await deadPid();
      const result = await run(root, ["300"], blockingEnv(pid));
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: supervisor ${pid} is gone — stopping.`);
      expect(outcomeFilesUnder(root)).toEqual([]);
    });

    it("hands back, exit 0, when a command is waiting in the control inbox", async () => {
      const root = setup.project();
      const refused = writeInboxCommand(root, { id: "contract-stop", command: "stop", at: new Date().toISOString() });
      expect(refused).toBeNull();
      const result = await run(root, ["300"], blockingEnv(process.pid));
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: control command waiting — handing back to the supervisor`);
      expect(outcomeFilesUnder(root)).toEqual([]);
    });

    /** A checkout marked as one of a project's repositories, whose project file is not there (#916). */
    const orphaned = (): string => {
      const root = setup.project();
      const git = join(root, ".git");
      mkdirSync(git, { recursive: true });
      writeFileSync(join(git, "ralph-project.json"), JSON.stringify({ version: 1, project: "acme-gone", repo: "web", homeGitDir: git }));
      return root;
    };

    it("finds nothing, and says why, while its project cannot be read", async () => {
      const result = await run(orphaned(), ["--once"]);
      expect(result.code, result.err).toBe(1);
      expect(lastLine(result.out)).toMatch(new RegExp(`^${setup.name}: nothing to do — .*project 'acme-gone'.*cannot be read`));
    });

    it("waits, rather than stops, while its project cannot be read", async () => {
      const root = orphaned();
      writeInboxCommand(root, { id: "contract-stop", command: "stop", at: new Date().toISOString() });
      const result = await run(root, ["300"], blockingEnv(process.pid));
      expect(result.code, result.err).toBe(0);
      expect(result.out).toMatch(/project 'acme-gone'.* — waiting 300s \(poll 1,/);
      expect(lastLine(result.out)).toBe(`${setup.name}: control command waiting — handing back to the supervisor`);
    });

    it("writes the outcome file of a single ask that finds nothing, agreeing with its last line", async () => {
      const dir = outcomeDir();
      const file = join(dir, "outcome");
      const result = await run(setup.project(), ["--once"], { RALPH_GATE_OUTCOME_FILE: file });
      expect(result.code, result.err).toBe(1);
      const line = lastLine(result.out);
      expect(line.startsWith(nothingPrefix), result.out).toBe(true);
      const fields = readOutcomeFile(file);
      expect(fields).toEqual({ gate: setup.name, outcome: "nothing", reason: line.slice(nothingPrefix.length) });
      expect(readdirSync(dir)).toEqual(["outcome"]);
    });

    it("writes the outcome file when its supervisor is gone", async () => {
      const dir = outcomeDir();
      const file = join(dir, "outcome");
      const root = setup.project();
      const pid = await deadPid();
      const result = await run(root, ["300"], { ...blockingEnv(pid), RALPH_GATE_OUTCOME_FILE: file });
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: supervisor ${pid} is gone — stopping.`);
      expect(readOutcomeFile(file)).toEqual({ gate: setup.name, outcome: "supervisor-gone", pid: String(pid) });
      expect(readdirSync(dir)).toEqual(["outcome"]);
    });

    it("writes the outcome file when a command is waiting in the control inbox", async () => {
      const dir = outcomeDir();
      const file = join(dir, "outcome");
      const root = setup.project();
      const refused = writeInboxCommand(root, { id: "contract-stop", command: "stop", at: new Date().toISOString() });
      expect(refused).toBeNull();
      const result = await run(root, ["300"], { ...blockingEnv(process.pid), RALPH_GATE_OUTCOME_FILE: file });
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: control command waiting — handing back to the supervisor`);
      expect(readOutcomeFile(file)).toEqual({ gate: setup.name, outcome: "control" });
      expect(readdirSync(dir)).toEqual(["outcome"]);
    });
  });
}
