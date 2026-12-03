import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { table } from "./connectors";
import type { ConnectorsReport } from "./status";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("bun connectors/connectors.ts");

const HARNESS = resolve(__dirname, "..");
const CLI = join(HARNESS, "connectors", "connectors.ts");

/** bun by its absolute path, as the dashboard runs it. */
function bunPath(): string {
  try {
    return execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim() || process.execPath;
  } catch {
    return process.execPath;
  }
}
const BUN = bunPath();

const REPORT: ConnectorsReport = {
  project: "acme-app",
  slots: [
    {
      id: "issue-tracker",
      title: "Issue tracker",
      several: false,
      connectors: [
        { id: "github-issues", slot: "issue-tracker", name: "GitHub issues", builtin: true, state: "connected", as: "acme-bot", detail: "the project's tracker is GitHub issues" },
        { id: "linear", slot: "issue-tracker", name: "Linear", builtin: false, state: "not-connected", as: null, detail: "not chosen: the project's tracker is GitHub issues" },
      ],
    },
  ],
  problems: ["the project id could not be read: no .git"],
};

describe("connectors.ts table", () => {
  it("lists each Connector under its Slot, with as and why, then the problems", () => {
    expect(table(REPORT)).toEqual([
      "Connectors for acme-app",
      "",
      "Issue tracker",
      "  GitHub issues        connected      as acme-bot",
      "    the project's tracker is GitHub issues",
      "  Linear               not-connected",
      "    not chosen: the project's tracker is GitHub issues",
      "",
      "Problems",
      "  the project id could not be read: no .git",
    ]);
  });

  it("names an unknown project rather than printing an empty heading", () => {
    expect(table({ project: "", slots: [], problems: [] })[0]).toBe("Connectors for (unknown project)");
  });
});

describe("connectors.ts as a process", () => {
  /**
   * Run the CLI with none of this run's RALPH_* settings, and `gh`,
   * `doppler` and `op` shadowed by stubs that fail at once: each read fails fast and
   * locally instead of reaching the network.
   */
  function run(args: string[], cwd: string, extra: Record<string, string>) {
    const stubs = join(cwd, "stub-bin");
    mkdirSync(stubs, { recursive: true });
    for (const name of ["gh", "doppler", "op"]) {
      writeFileSync(join(stubs, name), `#!/bin/sh\necho "${name}: stubbed out in this test" >&2\nexit 1\n`);
      chmodSync(join(stubs, name), 0o755);
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith("RALPH_") && !key.endsWith("_SECRET")) env[key] = value;
    }
    return spawnSync(BUN, [CLI, ...args], { cwd, encoding: "utf8", env: { ...env, PATH: `${stubs}:${process.env.PATH ?? ""}`, ...extra }, timeout: 60_000 });
  }

  it("prints the usage line on stderr and exits 2 on an unknown flag", () => {
    const dir = scratchDir("ralph-connectors-cli-");
    const result = run(["--acme"], dir, { RALPH_PROJECT: dir });
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe("usage: bun connectors/connectors.ts [--json]");
    expect(result.stdout).toBe("");
  });

  it("exits 3 with one connectors: line when the project root cannot be entered", () => {
    const dir = scratchDir("ralph-connectors-cli-");
    const result = run(["--json"], dir, { RALPH_PROJECT: join(dir, "no-such-project") });
    expect(result.status).toBe(3);
    const lines = result.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^connectors: /);
    expect(result.stdout).toBe("");
  });

  it("prints the report as JSON and exits 0 for a minimal project, however little it can read", () => {
    const dir = scratchDir("ralph-connectors-cli-");
    cpSync(join(HARNESS, "fixtures", "loggd", ".ralph"), join(dir, ".ralph"), { recursive: true });
    const path = join(dir, ".ralph", "config.json");
    const config = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...config, secrets: { runner: "none", withhold: [] }, tracker: { kind: "github" } }, null, 2));
    const result = run(["--json"], dir, { RALPH_PROJECT: dir, RALPH_PROJECT_ID: "acme-app" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout) as ConnectorsReport;
    expect(Array.isArray(report.slots)).toBe(true);
    expect(report.slots.length).toBeGreaterThan(0);
    expect(Array.isArray(report.problems)).toBe(true);
    // A config that loaded: no Connector says the config could not be read.
    expect(report.problems.join("\n")).not.toContain("config could not be loaded");
  });
});
