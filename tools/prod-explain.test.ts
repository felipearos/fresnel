/**
 * The prod-explain CLI end to end (#346): `serve` reads the URL from a dotenv
 * file outside the project and serves PGlite's plans on a unix socket; the
 * client, run as a loop would run it, gets a plan back without the URL ever
 * reaching its environment, the project's files or the audit.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { bunPath } from "../dashboard/fixtures";
import { createTestStore, type TestStore, type WireEndpoint } from "../dashboard/remote/test-store";
import { fileScratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { auditFilePath, brokerSocketCandidates, brokerSocketPath } from "./prod-explain/broker";

subprocessSuite("runs the prod-explain broker and client as bun processes");

const CLI = join(__dirname, "prod-explain.ts");
// Both ends key the socket and the audit on the checkout's directory name,
// never RALPH_PROJECT_ID: the client is given a different one to prove it.
const PROJECT_ID = "enabled";
const POSTGRES_URL = /postgres(?:ql)?:\/\//i;

const BASE_CONFIG = {
  repo: "example-org/acme-shop",
  owner: "example-org",
  baseBranch: "main",
  displayName: "Acme Shop",
  refuseFiles: [],
  envCheck: [],
  requiredChecks: ["ci"],
  gates: { test: "bun run test", typecheck: "bun run typecheck", build: "bun run build" },
  promptFragment: ".ralph/prompt.md",
  coderFragment: ".ralph/coder.md",
  plan: ".ralph/plan.md",
  journal: { dir: "journal/acme" },
  loops: ["rene"],
};

let store: TestStore;
let wire: WireEndpoint;
let url: string;
// The socket path is bounded (~104 bytes), so the runtime and state dirs sit
// in a short directory under the suite's temp root, as broker.test.ts does.
const shortDir = mkdtempSync(join(tmpdir(), "pe-"));
const runtimeDir = join(shortDir, "run");
const stateDir = join(shortDir, "state");
const scratch = fileScratchDir("prod-explain-cli-");
const secretsFile = join(scratch, "prod.env");
const enabledRepo = join(scratch, PROJECT_ID);
const disabledRepo = join(scratch, "disabled");
const children: ChildProcess[] = [];

function makeRepo(dir: string, config: object): void {
  mkdirSync(join(dir, ".ralph"), { recursive: true });
  writeFileSync(join(dir, ".ralph", "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  const git = (...args: string[]): void => {
    const run = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  };
  git("init", "-q", "-b", "rene/346-prod-explain");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
}

// The parent's environment minus anything harness-shaped or carrying a
// Postgres URL, so the child's env is exactly what the test gave it.
function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith("RALPH_") || POSTGRES_URL.test(value)) continue;
    env[key] = value;
  }
  return { ...env, XDG_RUNTIME_DIR: runtimeDir, XDG_STATE_HOME: stateDir, ...extra };
}

type Run = { code: number | null; stdout: string; stderr: string };

function start(args: string[], cwd: string, env: Record<string, string>, script = CLI): { child: ChildProcess; done: Promise<Run> } {
  const child = spawn(bunPath(), [script, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  // Async, never spawnSync: PGlite's wire server runs in this process and
  // must keep answering while the child waits on it.
  const done = new Promise<Run>((settle) => child.on("close", (code) => settle({ code, stdout, stderr })));
  return { child, done };
}

const run = (args: string[], cwd: string, env: Record<string, string>): Promise<Run> => start(args, cwd, env).done;

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (path.endsWith(join(".git", "objects"))) continue;
      walk(path, files);
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

beforeAll(async () => {
  store = await createTestStore();
  wire = await store.serve();
  url = wire.url("postgres");
  writeFileSync(secretsFile, `PROD_RO_URL=${url}\n`);
  makeRepo(enabledRepo, {
    ...BASE_CONFIG,
    secrets: { runner: "dotenv", file: secretsFile, withhold: ["PROD_RO_URL"] },
    prodExplain: { secret: "PROD_RO_URL" },
  });
  makeRepo(disabledRepo, { ...BASE_CONFIG, secrets: { runner: "none", withhold: [] } });
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
  }
});

afterAll(async () => {
  await wire?.close();
  await store?.close();
  rmSync(shortDir, { recursive: true, force: true });
});

describe("prod-explain", () => {
  it("serves a plan to a loop's client without the URL reaching the client, the project or the audit", async () => {
    const socket = brokerSocketPath(PROJECT_ID, { XDG_RUNTIME_DIR: runtimeDir });
    const serve = start(["serve"], enabledRepo, childEnv({}));
    let exited: Run | null = null;
    void serve.done.then((result) => (exited = result));
    await waitFor(() => existsSync(socket) || exited !== null, "the broker's socket");
    expect(exited).toBeNull();

    const statementFile = join(enabledRepo, "plan.sql");
    writeFileSync(statementFile, "SELECT $1::int + 1");
    const clientEnv = childEnv({ RALPH_LOOP_NAME: "rene", RALPH_PROJECT_ID: "acme-registry-id" });
    const result = await run(["--statement", statementFile, "--params", "[41]", "--ticket", "346"], enabledRepo, clientEnv);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/Result|Execution Time/);
    expect(result.stdout + result.stderr).not.toContain(url);

    // The acceptance check: the URL is nowhere a loop can read.
    for (const value of Object.values(clientEnv)) {
      expect(value).not.toBe(url);
      expect(value).not.toMatch(POSTGRES_URL);
    }
    for (const file of walk(enabledRepo)) {
      expect(readFileSync(file, "utf8"), file).not.toContain(url);
    }

    const audit = readFileSync(auditFilePath(PROJECT_ID, { XDG_STATE_HOME: stateDir }), "utf8");
    expect(audit).not.toContain(url);
    expect(audit).not.toContain("SELECT $1::int + 1");
    const lines = audit.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toContainEqual(
      expect.objectContaining({ loop: "rene", ticket: "346", statementHash: expect.any(String), outcome: "plan" }),
    );
  });

  it("exits 7 when the broker answers timeout, finding it at the state-dir socket", async () => {
    // The fake broker binds the fallback path, as one started without
    // XDG_RUNTIME_DIR would; the client, which has it, still finds it.
    const fallbackState = join(shortDir, "fallback");
    const candidates = brokerSocketCandidates(PROJECT_ID, { XDG_RUNTIME_DIR: runtimeDir, XDG_STATE_HOME: fallbackState });
    expect(candidates).toHaveLength(2);
    const socket = candidates[1]!;
    const script = join(shortDir, "fake-broker.ts");
    writeFileSync(
      script,
      `
import { createBroker, serveBroker } from ${JSON.stringify(join(__dirname, "prod-explain", "broker.ts"))};
const broker = createBroker({
  explainer: { explain: async () => ({ kind: "timeout" }) },
  plansPerHour: 5,
  auditFile: ${JSON.stringify(join(fallbackState, "audit.jsonl"))},
  loops: ["rene"],
});
await serveBroker(${JSON.stringify(socket)}, broker);
console.log("serving");
await new Promise(() => {});
`,
    );
    const fake = start([], shortDir, childEnv({}), script);
    let exited: Run | null = null;
    void fake.done.then((result) => (exited = result));
    await waitFor(() => existsSync(socket) || exited !== null, "the fake broker's socket");
    expect(exited).toBeNull();

    const statementFile = join(enabledRepo, "plan.sql");
    writeFileSync(statementFile, "SELECT 1");
    const result = await run(["--statement", statementFile], enabledRepo, childEnv({ RALPH_LOOP_NAME: "rene", XDG_STATE_HOME: fallbackState }));
    expect(result.code).toBe(7);
    expect(result.stderr).toContain("timeout");
  });

  it("refuses a write locally, with no broker", async () => {
    const statementFile = join(enabledRepo, "write.sql");
    writeFileSync(statementFile, "DELETE FROM t");
    const result = await run(["--statement", statementFile], enabledRepo, childEnv({ RALPH_LOOP_NAME: "rene" }));
    expect(result.code).toBe(5);
    expect(result.stderr).toMatch(/refused/);
  });

  it("says it is not enabled for a project without the block, in both modes", async () => {
    const statementFile = join(disabledRepo, "plan.sql");
    writeFileSync(statementFile, "SELECT 1");
    const client = await run(["--statement", statementFile], disabledRepo, childEnv({ RALPH_LOOP_NAME: "rene" }));
    expect(client.code).toBe(3);
    expect(client.stderr).toContain("prod-explain is not enabled for this project");
    const serve = await run(["serve"], disabledRepo, childEnv({}));
    expect(serve.code).toBe(3);
    expect(serve.stderr).toContain("prod-explain is not enabled for this project");
  });

  it("names the serve command when no broker is running", async () => {
    const statementFile = join(enabledRepo, "plan.sql");
    writeFileSync(statementFile, "SELECT 1");
    const result = await run(["--statement", statementFile], enabledRepo, childEnv({ RALPH_LOOP_NAME: "rene" }));
    expect(result.code).toBe(4);
    expect(result.stderr).toContain(`is not running at ${brokerSocketPath(PROJECT_ID, { XDG_RUNTIME_DIR: runtimeDir })}`);
    expect(result.stderr).toMatch(/tools\/prod-explain\.ts serve/);
  });

  it("refuses to serve inside a loop", async () => {
    const result = await run(["serve"], enabledRepo, childEnv({ RALPH_LOOP_NAME: "rene" }));
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("prod-explain serve runs outside any loop");
  });
});
