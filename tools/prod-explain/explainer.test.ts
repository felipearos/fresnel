/**
 * The Postgres explainer against PGlite on the wire: a real `EXPLAIN
 * (ANALYZE, BUFFERS)` round-trip through postgres.js, the read-only
 * transaction refusing a write, and no error ever echoing the URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestStore, type TestStore, type WireEndpoint } from "../../dashboard/remote/test-store";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { postgresExplainer } from "./explainer";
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
