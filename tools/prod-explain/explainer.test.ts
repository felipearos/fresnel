/**
 * The Postgres explainer against PGlite on the wire: a real `EXPLAIN
 * (ANALYZE, BUFFERS)` round-trip through postgres.js, the read-only
 * transaction refusing a write, and no error ever echoing the URL.
 */
import { createServer, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestStore, type TestStore, type WireEndpoint } from "../../dashboard/remote/test-store";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { describeError, postgresExplainer } from "./explainer";
import { explainSql } from "./statement";

subprocessSuite("boots PGlite and serves it on a Postgres wire socket");

let store: TestStore;
let wire: WireEndpoint;
let url: string;
let explainer: ReturnType<typeof postgresExplainer>;

beforeAll(async () => {
  store = await createTestStore();
  wire = await store.serve();
  url = wire.url("postgres");
  explainer = postgresExplainer(url);
});

afterAll(async () => {
  await explainer?.close();
  await wire?.close();
  await store?.close();
});

describe("postgresExplainer", () => {
  it("returns the plan text for a statement and for one with a $1 param", async () => {
    const plain = await explainer.explain(explainSql("SELECT 1"), []);
    expect(plain.kind).toBe("plan");
    if (plain.kind === "plan") expect(plain.text).toMatch(/Execution Time|Result/);

    const withParam = await explainer.explain(explainSql("SELECT $1::int + 1"), [41]);
    expect(withParam.kind).toBe("plan");
    if (withParam.kind === "plan") expect(withParam.text).toMatch(/Execution Time|Result/);
  });

  // The raw statement bypasses the guard on purpose: this is the transaction's
  // own refusal. A bare CREATE TABLE cannot be explained, and EXPLAIN ANALYZE
  // of CREATE TABLE AS slips past Postgres's executor read-only check, so the
  // write here is an INSERT into a real table.
  it("refuses a write inside the read-only transaction, without echoing the URL", async () => {
    await store.owner("CREATE TABLE prod_explain_probe (a int)");
    const outcome = await explainer.explain("EXPLAIN (ANALYZE) INSERT INTO prod_explain_probe VALUES (1)", []);
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toMatch(/read-only/);
      expect(outcome.message).not.toContain(url);
      expect(outcome.message).not.toMatch(/postgres(ql)?:\/\//);
    }
    expect(await store.owner("SELECT count(*)::int AS n FROM prod_explain_probe")).toEqual([{ n: 0 }]);
  });
});

describe("describeError", () => {
  const secretUrl = "postgres://reader:s3cr3t-pw@db.acme.internal:5432/shop";
  const pgError = (code: string, message: string) => Object.assign(new Error(message), { code, detail: "Key (email)=(alice@example.com)", hint: "h", where: "w" });

  it("withholds a data exception's message, which quotes the row value", () => {
    const outcome = describeError(pgError("22P02", 'invalid input syntax for type integer: "alice@example.com"'), secretUrl);
    expect(outcome).toEqual({
      kind: "error",
      message: "Postgres error 22P02 (data exception); the message is withheld because it can carry row values",
    });
  });

  it.each([
    ["23505", "integrity constraint violation"],
    ["53200", "insufficient resources"],
    ["54000", "program limit exceeded"],
    ["08006", "connection exception"],
    ["57P01", "operator intervention"],
    ["XX000", "internal error"],
    ["P0001", "error"],
  ])("names SQLSTATE %s by its class, %s", (code, className) => {
    const outcome = describeError(pgError(code, "value alice@example.com"), secretUrl);
    expect(outcome).toEqual({ kind: "error", message: `Postgres error ${code} (${className}); the message is withheld because it can carry row values` });
  });

  it("passes a class 42 or 25006 message through, scrubbed, and never detail, where or hint", () => {
    const outcome = describeError(pgError("42P01", `relation "orders" does not exist on ${secretUrl}`), secretUrl);
    expect(outcome).toEqual({ kind: "error", message: 'relation "orders" does not exist on [redacted]' });
    const readOnly = describeError(pgError("25006", "cannot execute INSERT in a read-only transaction"), secretUrl);
    expect(readOnly).toEqual({ kind: "error", message: "cannot execute INSERT in a read-only transaction" });
    expect(JSON.stringify([outcome, readOnly])).not.toContain("alice");
  });

  it("maps 57014 to a timeout", () => {
    expect(describeError(pgError("57014", "canceling statement due to statement timeout"), secretUrl)).toEqual({ kind: "timeout" });
  });

  it("names only the error's name when it has no SQLSTATE", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED db.acme.internal:5432"), { name: "Error", code: "ECONNREFUSED" });
    expect(describeError(refused, secretUrl)).toEqual({ kind: "error", message: "could not reach the database (Error)" });
    expect(describeError(new TypeError("s3cr3t-pw"), secretUrl)).toEqual({ kind: "error", message: "could not reach the database (TypeError)" });
    expect(describeError("a string", secretUrl)).toEqual({ kind: "error", message: "could not reach the database (error)" });
    expect(describeError(null, secretUrl)).toEqual({ kind: "error", message: "could not reach the database (error)" });
  });
});

describe("postgresExplainer against a server that never answers", () => {
  let silent: Server;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    // Accepts the connection and never writes: the startup handshake hangs,
    // so no query is ever issued and there is nothing to cancel.
    silent = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => silent.close(() => resolve()));
  });

  it("answers timeout, and a second request is not stuck behind the first", async () => {
    const address = silent.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const hung = postgresExplainer(`postgres://reader:pw@127.0.0.1:${address.port}/shop`, { timeoutMs: 50, graceMs: 50 });
    try {
      const started = Date.now();
      await expect(hung.explain(explainSql("SELECT 1"), [])).resolves.toEqual({ kind: "timeout" });
      expect(Date.now() - started).toBeGreaterThanOrEqual(90);
      await expect(hung.explain(explainSql("SELECT 1"), [])).resolves.toEqual({ kind: "timeout" });
      // Each request dropped its pool: the second opened a connection of its own.
      await expect.poll(() => sockets.length).toBeGreaterThanOrEqual(2);
    } finally {
      await hung.close();
    }
  });
});
