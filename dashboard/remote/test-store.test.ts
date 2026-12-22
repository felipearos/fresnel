// @vitest-environment node
/**
 * How `createTestStore` makes a store: the SQL runs once per process and bridge user, every
 * store is a database of its own loaded from the dump, and a dump that cannot
 * be made or loaded falls back to the SQL.
 *
 * The dump is kept per bridge user, so each test that counts builds or breaks
 * one uses a bridge user of its own.
 */
import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";

import { subprocessSuite } from "../../test-support/test-timeouts";
import { createTestStore, type TestStore } from "./test-store";

subprocessSuite("boots PGlite several times per test, some of them from the SQL");

const SCHEMA = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const stores: TestStore[] = [];

const open = async (bridgeUid?: string): Promise<TestStore> => {
  const store = await createTestStore({ bridgeUid });
  stores.push(store);
  return store;
};

/** How many times `schema.sql` has run on any database since the spy was set. */
const countSchemaRuns = (): (() => number) => {
  const exec = vi.spyOn(PGlite.prototype, "exec");
  return () => exec.mock.calls.filter(([sql]) => sql === SCHEMA).length;
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(stores.splice(0).map((store) => store.close()));
});

it("gives each store a database of its own: no row, setting or sequence value is shared", async () => {
  const [one, other] = await Promise.all([open(), open()]);
  const read = async (store: TestStore) => ({
    bridges: await store.owner("select instance from ralph.bridge"),
    setting: await store.owner("select current_setting('test.mark', true) as mark"),
    sequence: await store.owner("select nextval('realtime.sent_seq_seq')::int as next"),
  });
  const untouched = { bridges: [], setting: [{ mark: null }], sequence: [{ next: 1 }] };

  await one.lease(45, "one");
  await one.owner("select set_config('test.mark', 'one', false)");
  await one.owner("select setval('realtime.sent_seq_seq', 40)");

  expect(await read(one)).toEqual({ bridges: [{ instance: "one" }], setting: [{ mark: "one" }], sequence: [{ next: 41 }] });
  expect(await read(other)).toEqual(untouched);
  // Nor does a store made after the writes see them.
  expect(await read(await open())).toEqual(untouched);
});

it("runs schema.sql once for all the stores of a process, and again for another bridge user", async () => {
  const schemaRuns = countSchemaRuns();
  await Promise.all([open(uid(1)), open(uid(1))]);
  await open(uid(1));
  expect(schemaRuns()).toBe(1);

  const other = await open(uid(2));
  expect(schemaRuns()).toBe(2);
  const policies = await other.owner<{ qual: string }>("select qual from pg_policies where schemaname = 'realtime'");
  expect(policies.map((policy) => policy.qual).join()).toContain(uid(2));
});

/** Everything the SQL files set up that decides who may do what. Role passwords are left out: their salt is random. */
const CATALOG = {
  roles: `select rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit,
                 rolpassword is not null as has_password from pg_authid order by rolname`,
  schemas: "select nspname, nspowner::regrole::text as owner, nspacl::text from pg_namespace order by nspname",
  relations: `select oid::regclass::text as name, relkind, relowner::regrole::text as owner, relacl::text, relrowsecurity, relforcerowsecurity
              from pg_class where relnamespace::regnamespace::text in ('ralph', 'realtime', 'auth') order by 1`,
  columns: `select attrelid::regclass::text as relation, attname, format_type(atttypid, atttypmod) as type, attnotnull, attacl::text
            from pg_attribute join pg_class c on c.oid = attrelid
            where c.relnamespace::regnamespace::text in ('ralph', 'realtime', 'auth') and attnum > 0 order by 1, attnum`,
  constraints: `select conrelid::regclass::text as relation, conname, pg_get_constraintdef(oid) as definition from pg_constraint
                where connamespace::regnamespace::text in ('ralph', 'realtime', 'auth') order by 1, 2`,
  defaults: `select defaclrole::regrole::text as role, defaclobjtype, defaclacl::text from pg_default_acl order by 1, 2`,
  policies: "select * from pg_policies order by schemaname, tablename, policyname",
  functions: `select oid::regprocedure::text as name, proowner::regrole::text as owner, proacl::text, pg_get_functiondef(oid) as definition
              from pg_proc where pronamespace::regnamespace::text in ('ralph', 'realtime', 'auth') order by 1`,
  triggers: "select tgrelid::regclass::text as relation, pg_get_triggerdef(oid) as definition from pg_trigger where not tgisinternal order by 1, 2",
} as const;

const catalogOf = async (store: TestStore): Promise<Record<string, unknown[]>> => {
  const read: Record<string, unknown[]> = {};
  for (const [name, sql] of Object.entries(CATALOG)) read[name] = await store.owner(sql);
  return read;
};

it("builds from the SQL when the dump fails, and a loaded store has the same roles, grants, policies and functions", async () => {
  const schemaRuns = countSchemaRuns();
  const exec = vi.mocked(PGlite.prototype.exec);
  const loaded = await open(uid(3));
  expect(schemaRuns()).toBe(1);
  const loadedCatalog = await catalogOf(loaded);

  // PGlite dumps a bare cluster of its own while it initialises one; only the dump of a database
  // that SQL was run on, the store's, fails.
  const dump = PGlite.prototype.dumpDataDir;
  const failed = vi.fn();
  vi.spyOn(PGlite.prototype, "dumpDataDir").mockImplementation(async function (this: PGlite, compression) {
    if (!exec.mock.contexts.includes(this)) return dump.call(this, compression);
    failed();
    throw new Error("no dump");
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const built = await open(uid(4));
  expect(warn.mock.calls).toEqual([[expect.stringContaining("no dump could be made")]]);
  expect(failed).toHaveBeenCalledTimes(1);
  // Once for the store that could not be dumped, once for the caller's own.
  expect(schemaRuns()).toBe(3);
  const builtCatalog = await catalogOf(built);

  for (const [name, rows] of Object.entries(loadedCatalog)) expect(rows, name).not.toEqual([]);
  // The two differ only in the bridge user the policy names.
  expect(JSON.parse(JSON.stringify(builtCatalog).replaceAll(uid(4), uid(3)))).toEqual(JSON.parse(JSON.stringify(loadedCatalog)));
});

it("builds from the SQL when the dump cannot be loaded, and does not try that dump again", async () => {
  await open(uid(5));
  const schemaRuns = countSchemaRuns();
  const create = vi.spyOn(PGlite, "create").mockRejectedValueOnce(new Error("bad dump"));

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const store = await open(uid(5));
  expect(warn.mock.calls).toEqual([[expect.stringContaining("bad dump")]]);
  expect(create.mock.calls[0]).toEqual([{ loadDataDir: expect.any(Blob) }]);
  expect(schemaRuns()).toBe(1);
  await store.lease(45, "built");
  expect(await store.owner("select instance from ralph.bridge")).toEqual([{ instance: "built" }]);

  create.mockClear();
  await open(uid(5));
  expect(create.mock.calls).not.toContainEqual([{ loadDataDir: expect.any(Blob) }]);
});
