// @vitest-environment node
/**
 * The Update button from the hosted page (`harness-update`): from the hosted
 * function through the store, over PGlite with the real `schema.sql`, to the
 * local handler; and a store made before it, until its migration has run.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { GLOBAL_SNAPSHOT_PROJECT, type RelayAccepted } from "../contracts";
import type { HarnessVersionKeeper } from "../harness-version";
import { createHandler } from "../server";
import { createRemoteHandler } from "./handler";
import { createRelay, UPDATE_UNSETTLED_WHY } from "./relay";
import { createTestStore } from "./test-store";

const LOCAL = "http://127.0.0.1:8791";
const ORIGIN = "https://dashboard.example.test";
const read = (name: string): string => readFileSync(join(import.meta.dirname, "migrations", name), "utf8");
const MIGRATION = read("20261231-harness-update-command.sql");
const STARTED = "2026-12-31T10:00:00.000Z";

async function rig(answer: ReturnType<HarnessVersionKeeper["update"]> = { ok: true, startedAt: STARTED }) {
  const store = await createTestStore();
  onTestFinished(() => store.close());
  await store.lease(600, "bridge-a");
  const seen = { pressed: 0, refreshed: 0, paths: [] as string[], tried: [] as string[] };
  const local = createHandler({
    projects: () => [],
    shell: "",
    harnessVersion: {
      latest: () => ({ readAt: null, problem: null, loops: "unreadable", checkouts: [] }),
      update: () => ((seen.pressed += 1), answer),
    },
  });
  const relay = createRelay({
    store: { query: (text, params) => store.as("ralph_bridge", text, params) },
    instance: "bridge-a",
    base: LOCAL,
    fetch: (url, init) => {
      seen.paths.push(new URL(url).pathname);
      return local(new Request(url, init));
    },
    refreshHost: () => void (seen.refreshed += 1),
    log: () => undefined,
  });
  const remote = createRemoteHandler({
    sql: (query, params = []) => {
      seen.tried.push(query);
      return store.as("ralph_web", query, [...params]);
    },
    waitMs: 0,
    pollMs: 5,
  });
  const post = (path = "/api/harness-update"): Promise<Response> =>
    remote(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: "{}" }));
  return {
    store,
    seen,
    post,
    async queue(): Promise<string> {
      const response = await post();
      expect(response.status).toBe(202);
      return ((await response.json()) as RelayAccepted).relay.id;
    },
    async sweep(): Promise<void> {
      await relay.onSweep();
      await relay.idle();
    },
    row: async (id: string) => (await store.owner<{ project: string; state: string; result: unknown; why: string | null }>("select project, state, result, why from ralph.command where id = $1", [id]))[0],
  };
}

describe("an update pressed on the hosted page", () => {
  it("reaches the host's own route once, and asks for a fresh reading after it", async () => {
    const r = await rig();
    const id = await r.queue();
    await r.sweep();
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ project: GLOBAL_SNAPSHOT_PROJECT, state: "done", result: { startedAt: STARTED } });
    expect(r.seen).toMatchObject({ pressed: 1, paths: ["/api/harness-update"] });
    expect(r.seen.refreshed).toBeGreaterThanOrEqual(1);
  });

  it("is answered with the machine's own refusal", async () => {
    const r = await rig({ ok: false, why: "There is nothing to update now." });
    const id = await r.queue();
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "refused", result: { error: "NothingToUpdate", message: "There is nothing to update now." } });
  });

  it("is no project's", async () => {
    expect((await (await rig()).post("/api/p/acme-app/harness-update")).status).toBe(404);
  });

  it("is not run again when the bridge that held it died", async () => {
    const r = await rig();
    const id = await r.queue();
    await r.store.owner("update ralph.command set state = 'claimed', claimed_by = 'bridge-dead', claimed_at = now() where id = $1", [id]);
    await r.sweep();
    expect(await r.row(id)).toMatchObject({ state: "failed", why: UPDATE_UNSETTLED_WHY });
    expect(r.seen.pressed).toBe(0);
  });
});

describe("a store made before the Update button", () => {
  it("answers a press in plain words, without trying the insert, until the migration has run, twice if need be", async () => {
    const r = await rig();
    await r.store.db.exec(read("20261223-push-device-command.sql"));
    const refused = await r.post();
    expect([refused.status, await refused.json()]).toEqual([503, { error: "StoreOutdated", message: expect.stringContaining("the hosted store needs an update first") }]);
    expect(r.seen.tried.filter((query) => query.includes("insert into ralph.command"))).toEqual([]);

    await r.store.db.exec(MIGRATION);
    const waiting = await r.queue();
    await r.store.db.exec(MIGRATION);
    await r.sweep();
    expect(await r.row(waiting)).toMatchObject({ state: "done" });
  });
});
