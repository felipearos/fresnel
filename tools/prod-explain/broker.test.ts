/**
 * The prod-explain broker's request handler, with a fake explainer: the shape
 * check, the statement guard, the per-loop rate limit, one plan at a time and
 * the audit line. The unix-socket server runs in a bun child, since vitest
 * runs under Node, where `Bun.serve` does not exist.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { bunPath } from "../../dashboard/fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { auditFilePath, brokerSocketCandidates, brokerSocketPath, createBroker, type Explainer, type ExplainOutcome, type JsonScalar } from "./broker";
import { explainSql, statementHash } from "./statement";

subprocessSuite("binds a unix socket in a bun child to serve the broker");

const dirs: string[] = [];
afterAll(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function tempDir(): string {
  // Short on purpose: a unix socket path is limited to ~104 bytes.
  const dir = mkdtempSync(join(tmpdir(), "pe-"));
  dirs.push(dir);
  return dir;
}

type Call = { sql: string; params: JsonScalar[] };

function fakeExplainer(outcome: (call: Call) => Promise<ExplainOutcome> | ExplainOutcome = () => ({ kind: "plan", text: "Result  (cost=0.00..0.01 rows=1 width=4)" })) {
  const calls: Call[] = [];
  const explainer: Explainer = {
    async explain(sql, params) {
      calls.push({ sql, params });
      return outcome({ sql, params });
    },
  };
  return { explainer, calls };
}

function auditLines(file: string): Record<string, unknown>[] {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function setup(options: { plansPerHour?: number; now?: () => number; outcome?: Parameters<typeof fakeExplainer>[0] } = {}) {
  const auditFile = join(tempDir(), "audit", "acme.jsonl");
  const fake = fakeExplainer(options.outcome);
  const broker = createBroker({ explainer: fake.explainer, plansPerHour: options.plansPerHour ?? 10, auditFile, loops: ["rene", "tria"], now: options.now });
  return { broker, auditFile, calls: fake.calls };
}

const request = (extra: Record<string, unknown> = {}) => ({
  loop: "rene",
  ticket: "346",
  statement: "SELECT id FROM orders WHERE customer_id = $1",
  params: [42],
  ...extra,
});

describe("createBroker", () => {
  it("returns the plan and audits the request without its statement or plan", async () => {
    const { broker, auditFile, calls } = setup();
    const response = await broker.handle(request());
    expect(response).toEqual({ ok: true, plan: "Result  (cost=0.00..0.01 rows=1 width=4)" });
    expect(calls).toEqual([{ sql: explainSql("SELECT id FROM orders WHERE customer_id = $1"), params: [42] }]);

    const lines = auditLines(auditFile);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      loop: "rene",
      ticket: "346",
      statementHash: statementHash("SELECT id FROM orders WHERE customer_id = $1"),
      params: [42],
      outcome: "plan",
    });
    expect(typeof lines[0]?.at).toBe("string");
    expect(lines[0]?.ms).toBeGreaterThanOrEqual(0);
    const raw = readFileSync(auditFile, "utf8");
    expect(raw).not.toContain("orders");
    expect(raw).not.toContain("cost=");
  });

  it.each([
    ["a DELETE", "DELETE FROM orders"],
    ["a ';'", "SELECT 1; SELECT 2"],
    ["an EXPLAIN prefix", "EXPLAIN SELECT 1"],
  ])("refuses %s and audits it", async (_name, statement) => {
    const { broker, auditFile, calls } = setup();
    const response = await broker.handle(request({ statement }));
    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.kind).toBe("refused");
    expect(calls).toHaveLength(0);
    expect(auditLines(auditFile)).toEqual([expect.objectContaining({ outcome: "refused", statementHash: statementHash(statement) })]);
  });

  it.each([
    ["no loop", { loop: undefined }],
    ["an uppercase loop", { loop: "Rene" }],
    ["params that is not an array", { params: "42" }],
    ["a param object", { params: [{ id: 1 }] }],
    ["a malformed ticket", { ticket: "#346; drop" }],
    ["a statement that is not a string", { statement: 7 }],
  ])("refuses a request with %s, never throwing", async (_name, extra) => {
    const { broker, auditFile, calls } = setup();
    const response = await broker.handle(request(extra));
    expect(response.ok).toBe(false);
    if (!response.ok) expect(["refused", "error"]).toContain(response.kind);
    expect(calls).toHaveLength(0);
    expect(auditLines(auditFile)).toEqual([expect.objectContaining({ outcome: "refused" })]);
  });

  it.each([[null], ["text"], [[1, 2]]])("refuses a body of %j", async (raw) => {
    const { broker } = setup();
    await expect(broker.handle(raw)).resolves.toMatchObject({ ok: false, kind: "refused" });
  });

  it("rate-limits a loop past its plans per hour, and lets it through an hour later", async () => {
    let clock = Date.parse("2026-12-11T10:00:00Z");
    const { broker, auditFile, calls } = setup({ plansPerHour: 2, now: () => clock });
    expect((await broker.handle(request())).ok).toBe(true);
    clock += 60_000;
    expect((await broker.handle(request())).ok).toBe(true);
    clock += 60_000;
    const limited = await broker.handle(request());
    expect(limited).toMatchObject({ ok: false, kind: "rate-limited" });
    if (!limited.ok) expect(limited.message).toContain("2026-12-11T11:00:00.000Z");
    // Another loop has its own window.
    expect((await broker.handle(request({ loop: "tria" }))).ok).toBe(true);
    // A refusal does not spend a plan.
    expect(calls).toHaveLength(3);

    clock = Date.parse("2026-12-11T11:00:00Z") + 1;
    expect((await broker.handle(request())).ok).toBe(true);
    expect(auditLines(auditFile).map((line) => line.outcome)).toEqual(["plan", "plan", "rate-limited", "plan", "plan"]);
  });

  it("refuses a loop that is not on the roster, without a plan, and audits it", async () => {
    const { broker, auditFile, calls } = setup({ plansPerHour: 1 });
    const response = await broker.handle(request({ loop: "made-up" }));
    expect(response).toEqual({ ok: false, kind: "refused", message: "loop 'made-up' is not on this project's roster" });
    expect(calls).toHaveLength(0);
    expect(auditLines(auditFile)).toEqual([
      expect.objectContaining({ loop: "made-up", outcome: "refused", reason: "loop 'made-up' is not on this project's roster" }),
    ]);
    // The operator is always allowed, on its own window.
    expect((await broker.handle(request({ loop: "operator" }))).ok).toBe(true);
  });

  it("does not run, or charge, a request whose client went away before its turn", async () => {
    const releases: (() => void)[] = [];
    const { broker, auditFile, calls } = setup({
      plansPerHour: 2,
      outcome: async () => {
        await new Promise<void>((resolve) => releases.push(resolve));
        return { kind: "plan", text: "Result" };
      },
    });
    const first = broker.handle(request());
    const gone = new AbortController();
    const second = broker.handle(request(), gone.signal);
    await expect.poll(() => releases.length).toBe(1);
    gone.abort();
    releases[0]?.();
    await expect(first).resolves.toEqual({ ok: true, plan: "Result" });
    await expect(second).resolves.toEqual({ ok: false, kind: "error", message: "the client went away before its turn" });
    expect(calls).toHaveLength(1);
    expect(auditLines(auditFile).map((line) => line.outcome)).toEqual(["plan", "abandoned"]);
    // The abandoned request spent none of the two plans this hour.
    const third = broker.handle(request());
    await expect.poll(() => releases.length).toBe(2);
    releases[1]?.();
    await expect(third).resolves.toEqual({ ok: true, plan: "Result" });
  });

  it("answers timeout when the explainer times out", async () => {
    const { broker, auditFile } = setup({ outcome: () => ({ kind: "timeout" }) });
    await expect(broker.handle(request())).resolves.toMatchObject({ ok: false, kind: "timeout" });
    expect(auditLines(auditFile)).toEqual([expect.objectContaining({ outcome: "timeout" })]);
  });

  it("answers error, never throwing, when the explainer errors or throws", async () => {
    const errored = setup({ outcome: () => ({ kind: "error", message: "relation \"orders\" does not exist" }) });
    await expect(errored.broker.handle(request())).resolves.toMatchObject({ ok: false, kind: "error", message: "relation \"orders\" does not exist" });

    const thrown = setup({ outcome: () => Promise.reject(new Error("socket hang up")) });
    await expect(thrown.broker.handle(request())).resolves.toMatchObject({ ok: false, kind: "error", message: "socket hang up" });
    // The broker still answers after a throw.
    expect((await thrown.broker.handle(request({ statement: "DELETE FROM x" }))).ok).toBe(false);
  });

  it("keeps answering when the audit file cannot be written", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "file"), "");
    const fake = fakeExplainer();
    // The audit "directory" is a file, so every append fails.
    const broker = createBroker({ explainer: fake.explainer, plansPerHour: 5, auditFile: join(dir, "file", "audit.jsonl"), loops: ["rene"] });
    await expect(broker.handle(request())).resolves.toMatchObject({ ok: true });
  });

  it("runs one plan at a time", async () => {
    let inside = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const { broker, calls } = setup({
      outcome: async () => {
        inside += 1;
        most = Math.max(most, inside);
        await new Promise<void>((resolve) => releases.push(resolve));
        inside -= 1;
        return { kind: "plan", text: "Result" };
      },
    });
    const first = broker.handle(request());
    const second = broker.handle(request());
    await expect.poll(() => releases.length).toBe(1);
    // The second waits on the first: only one is inside the explainer.
    expect(calls).toHaveLength(1);
    releases[0]?.();
    await expect.poll(() => releases.length).toBe(2);
    releases[1]?.();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, plan: "Result" },
      { ok: true, plan: "Result" },
    ]);
    expect(most).toBe(1);
  });
});

describe("paths", () => {
  it("puts the socket under XDG_RUNTIME_DIR, else the state dir, with a safe short name", () => {
    expect(brokerSocketPath("acme-app", { XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/ralph/prod-explain-acme-app.sock");
    expect(brokerSocketPath("acme/app", { XDG_STATE_HOME: "/s" })).toBe("/s/ralph/run/prod-explain-acme_app.sock");
    expect(brokerSocketPath("acme", { HOME: "/home/x" })).toBe("/home/x/.local/state/ralph/run/prod-explain-acme.sock");
    const long = brokerSocketPath("a".repeat(200), { XDG_RUNTIME_DIR: "/run/user/1000" });
    expect(long.length).toBeLessThan(104);
    expect(long).not.toBe(brokerSocketPath("a".repeat(201), { XDG_RUNTIME_DIR: "/run/user/1000" }));
  });

  it("lists the runtime socket first and the state-dir socket second, deduped", () => {
    expect(brokerSocketCandidates("acme", { XDG_RUNTIME_DIR: "/run/user/1000", XDG_STATE_HOME: "/s" })).toEqual([
      "/run/user/1000/ralph/prod-explain-acme.sock",
      "/s/ralph/run/prod-explain-acme.sock",
    ]);
    expect(brokerSocketCandidates("acme", { XDG_STATE_HOME: "/s" })).toEqual(["/s/ralph/run/prod-explain-acme.sock"]);
    expect(brokerSocketPath("acme", { XDG_RUNTIME_DIR: "/r", XDG_STATE_HOME: "/s" })).toBe("/r/ralph/prod-explain-acme.sock");
  });

  it("keeps the audit under the state dir", () => {
    expect(auditFilePath("acme", { XDG_STATE_HOME: "/s" })).toBe("/s/ralph/prod-explain/acme.jsonl");
    expect(auditFilePath("acme", { HOME: "/home/x" })).toBe("/home/x/.local/state/ralph/prod-explain/acme.jsonl");
  });
});

describe("serveBroker", () => {
  it("answers POST /explain over a 0600 unix socket and removes it on close", async () => {
    const dir = tempDir();
    const socket = join(dir, "run", "b.sock");
    const script = join(dir, "serve.ts");
    // Under bun, since Bun.serve is the server: serve, round-trip, close, and
    // print what the test asserts.
    writeFileSync(
      script,
      `
import { existsSync, statSync } from "node:fs";
import { createBroker, serveBroker } from ${JSON.stringify(join(__dirname, "broker.ts"))};
const socket = ${JSON.stringify(socket)};
const broker = createBroker({
  explainer: { explain: async (sql, params) => ({ kind: "plan", text: "plan for " + sql + " " + JSON.stringify(params) }) },
  plansPerHour: 5,
  auditFile: ${JSON.stringify(join(dir, "audit.jsonl"))},
  loops: ["rene"],
});
const server = await serveBroker(socket, broker);
const response = await fetch("http://localhost/explain", {
  unix: socket,
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ loop: "rene", ticket: null, statement: "SELECT 1", params: [1] }),
});
const body = await response.json();
const missing = await fetch("http://localhost/other", { unix: socket });
const mode = statSync(socket).mode & 0o777;
const dirMode = statSync(${JSON.stringify(join(dir, "run"))}).mode & 0o777;
await server.close();
console.log(JSON.stringify({ body, missing: missing.status, mode, dirMode, existsAfter: existsSync(socket) }));
`,
    );
    const output = await new Promise<string>((resolve, reject) => {
      execFile(bunPath(), [script], { timeout: 25_000 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`));
        else resolve(stdout);
      });
    });
    const result = JSON.parse(output.trim().split("\n").pop() ?? "{}") as Record<string, unknown>;
    expect(result).toEqual({
      body: { ok: true, plan: `plan for ${explainSql("SELECT 1")} [1]` },
      missing: 404,
      mode: 0o600,
      dirMode: 0o700,
      existsAfter: false,
    });
  });

  it("refuses a socket another broker answers on, replaces a dead one, and unlinks only its own on close", async () => {
    const dir = tempDir();
    const socket = join(dir, "run", "b.sock");
    const script = join(dir, "one.ts");
    writeFileSync(
      script,
      `
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createBroker, serveBroker } from ${JSON.stringify(join(__dirname, "broker.ts"))};
const socket = ${JSON.stringify(socket)};
const broker = createBroker({
  explainer: { explain: async () => ({ kind: "plan", text: "plan" }) },
  plansPerHour: 5,
  auditFile: ${JSON.stringify(join(dir, "audit.jsonl"))},
  loops: ["rene"],
});
const until = async (predicate) => { while (!predicate()) await Bun.sleep(20); };
// A dead socket: a listener killed with SIGKILL leaves its file behind.
mkdirSync(${JSON.stringify(join(dir, "run"))}, { recursive: true });
const holder = Bun.spawn([process.execPath, "-e", "require('node:net').createServer().listen(" + JSON.stringify(socket) + ")"]);
await until(() => existsSync(socket));
holder.kill("SIGKILL");
await holder.exited;
const deadLeft = existsSync(socket);
const first = await serveBroker(socket, broker);
let second = "served";
try {
  await (await serveBroker(socket, broker)).close();
} catch (error) {
  second = error.message;
}
// Another broker takes the path over; the first's close must leave it be.
unlinkSync(socket);
const third = await serveBroker(socket, broker);
await first.close();
const keptOthers = existsSync(socket);
await third.close();
console.log(JSON.stringify({ deadLeft, second, keptOthers, existsAfter: existsSync(socket) }));
`,
    );
    const output = await new Promise<string>((resolve, reject) => {
      execFile(bunPath(), [script], { timeout: 25_000 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`));
        else resolve(stdout);
      });
    });
    const result = JSON.parse(output.trim().split("\n").pop() ?? "{}") as Record<string, unknown>;
    expect(result).toEqual({
      deadLeft: true,
      second: `another prod-explain broker is already serving ${socket}`,
      keptOthers: true,
      existsAfter: false,
    });
  });
});
