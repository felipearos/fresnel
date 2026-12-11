/**
 * The behaviour every intake gate owes the supervisor (#315), as one suite
 * each gate's test file runs against its own scratch project, in the manner
 * of `tracker/contract.ts`. `ralph.sh` reads a gate only through its exit
 * status and its last line, so that is all this asserts: a single ask that
 * finds nothing, a supervisor that is gone, a command waiting in the inbox.
 *
 * It SPAWNS PROCESSES: every case runs the gate with `bun` as a child. The
 * calling test file must call `subprocessSuite(...)` from
 * `test-support/test-timeouts.ts` at its top (house rule 4).
 */
import { spawn, spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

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

export function gateContract(setup: GateContractSetup): void {
  /**
   * Built from nothing rather than from `process.env`, so a `RALPH_*`
   * variable on the host never reaches the gate under test.
   */
  const gateEnv = (root: string, extra: Record<string, string>): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? root,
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
    it("exits 1 on a single ask that finds nothing, and says so on its last line", async () => {
      const result = await run(setup.project(), ["--once"]);
      expect(result.code, result.err).toBe(1);
      expect(lastLine(result.out).startsWith(`${setup.name}: nothing to do — `), result.out).toBe(true);
    });

    it("stops, exit 0, when its supervisor is gone", async () => {
      const root = setup.project();
      const pid = await deadPid();
      const result = await run(root, ["300"], blockingEnv(pid));
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: supervisor ${pid} is gone — stopping.`);
    });

    it("hands back, exit 0, when a command is waiting in the control inbox", async () => {
      const root = setup.project();
      const refused = writeInboxCommand(root, { id: "contract-stop", command: "stop", at: new Date().toISOString() });
      expect(refused).toBeNull();
      const result = await run(root, ["300"], blockingEnv(process.pid));
      expect(result.code, result.err).toBe(0);
      expect(lastLine(result.out)).toBe(`${setup.name}: control command waiting — handing back to the supervisor`);
    });
  });
}
