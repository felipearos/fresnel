/**
 * The behaviour behind the demo's coverage of the route table (#99, #301),
 * modelled on the preview's (`preview.test.ts`). The coverage itself is
 * `DEMO_DECISIONS` in `decisions.ts`: one decision per row, and the compiler
 * fails a row the mapping leaves out. This test walks that mapping and checks
 * each decision is what the router does: a refused row answers 501 with its
 * own reason, and an answered read answers a JSON success.
 */
import { describe, expect, it } from "vitest";
import type { HarnessCheckoutView, HarnessVersionView } from "../contracts";
import { ROUTE_TABLE, type RouteRow } from "../route-table";
import { DEMO_DECISIONS, isRefusal } from "./decisions";
import { createDemoRouter } from "./router";

const BASE = "http://demo.local";
const PROJECT = "tiny-cli";
const LOOP = "ralph";
/** A fixed real instant, a few minutes into the world so a ticket is in hand. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);

/** The row's key, in the route table's own spelling. */
const keyOf = (row: Pick<RouteRow, "method" | "path">): string => `${row.method} ${row.path}`;

/** Every row's decision, keyed as the table spells it; a key absent at runtime reads as undefined. */
const DECISIONS = DEMO_DECISIONS as Readonly<Record<string, unknown>>;

/** The refused rows, each with the reason the mapping gives it. */
const REFUSED: [string, string][] = Object.entries(DECISIONS).flatMap(([key, decision]) => (isRefusal(decision) ? [[key, decision.refuse] as [string, string]] : []));

/** The rows the demo answers, each with its handler. */
const ANSWERED: string[] = Object.keys(DECISIONS).filter((key) => typeof DECISIONS[key] === "function");

/** The query an answered read needs: the agent, folder or chat page it is about, as the shell always names one. */
const READ_QUERY: Record<string, string> = {
  "/api/agents/preflight": `?name=${LOOP}`,
  "/api/agents/progress": `?name=${LOOP}`,
  "/api/settings/worktrees/check": "?folder=/home/demo/agents",
  "/api/chat/<id>/events": "?after=0",
};

/**
 * The reads that name something only the demo's own data knows (a case in the
 * test set, a relayed patch, a ticket or a pull request): `answers the reads that name a row` below asks
 * for each by a name read from the demo itself.
 */
const NAMED_READS = ["GET /api/evals/set/case", "GET /api/evals/patch", "GET /api/ticket", "GET /api/pull", "GET /api/pull/diff"];

/** As `preview.test.ts`: a global row at the top level, any other under the project's scope. */
function urlFor(row: RouteRow): string {
  const concrete = row.path.replace("<loop>", LOOP).replace("<id>", "demo-1");
  const query = row.loopFrom === "query" ? `?loop=${LOOP}` : (READ_QUERY[row.path] ?? "");
  return row.scope === "global" ? `${BASE}${concrete}${query}` : `${BASE}/api/p/${PROJECT}${concrete.slice("/api".length)}${query}`;
}

const rowOf = (key: string): RouteRow => ROUTE_TABLE.find((row) => keyOf(row) === key)!;

describe("the demo covers the route table", () => {
  it("decides every row of the table, and only rows of the table", () => {
    const table = new Set(ROUTE_TABLE.map(keyOf));
    for (const key of table) {
      expect(DECISIONS[key], `${key} is in ROUTE_TABLE but DEMO_DECISIONS has no entry for it`).toBeDefined();
    }
    for (const key of Object.keys(DECISIONS)) {
      expect(table.has(key), `${key} is in DEMO_DECISIONS but is not a row of ROUTE_TABLE: drop the stale entry`).toBe(true);
    }
  });

  it("holds only decisions the router acts on: a handler or a refusal", () => {
    // The router dispatches a handler and refuses a refusal; anything else would be refused with the fallback reason (#311).
    const other = Object.keys(DECISIONS).filter((key) => !isRefusal(DECISIONS[key]) && typeof DECISIONS[key] !== "function");
    expect(other, "every decision is a handler or a refusal").toEqual([]);
  });

  it("gives every refused row its own reason, a sentence the visitor reads", () => {
    expect(REFUSED.length).toBeGreaterThan(0);
    for (const [key, reason] of REFUSED) {
      expect(reason.trim(), `${key} has no reason`).not.toBe("");
      expect(reason, `${key}: a reason is one sentence, ending in a full stop`).toMatch(/^[A-Z].*\.$/);
      expect(reason, `${key} still says the old generic text`).not.toMatch(/does not do this yet/i);
    }
  });

  const routerOf = () =>
    createDemoRouter({ now: () => T0 + 3 * 60_000, store: { load: () => JSON.stringify({ seed: 1, origin: T0 }), save: () => {}, clear: () => {} } });
  const shared = routerOf();

  /** POST a JSON body under the test project's scope. */
  const post = (router: ReturnType<typeof routerOf>, path: string, body: unknown): Promise<Response> =>
    router(new Request(`${BASE}/api/p/${PROJECT}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  it.each(ANSWERED.filter((key) => key.startsWith("GET ") && !NAMED_READS.includes(key)))("answers %s", async (key) => {
    // A chat read needs a chat, and its events read one with a turn on it,
    // or the long-poll would wait for an event that never comes.
    // Each on its own router, so its chat is that router's first, `demo-1`.
    const router = key.startsWith("GET /api/chat/") ? routerOf() : shared;
    if (key.startsWith("GET /api/chat/")) {
      const started = await post(router, "/chat", { loop: LOOP });
      expect(started.status).toBe(201);
      const { id } = (await started.json()) as { id: string };
      expect(id).toBe("demo-1");
      expect((await post(router, `/chat/${id}/turn`, { text: "what are you doing?" })).status).toBe(202);
    }
    const response = await router(new Request(urlFor(rowOf(key))));
    expect(response.status, await response.clone().text()).toBeGreaterThanOrEqual(200);
    expect(response.status).toBeLessThan(300);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("answers the reads that name a row, each by a name the demo itself gave", async () => {
    const SHOWCASE = `${BASE}/api/p/kitchen-sink`;
    const read = async <T>(path: string): Promise<T> => {
      const response = await shared(new Request(`${SHOWCASE}${path}`));
      expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
      return (await response.json()) as T;
    };

    const set = await read<{ cases: { id: string }[] }>("/evals/set");
    await read(`/evals/set/case?id=${encodeURIComponent(set.cases[0]!.id)}`);
    expect((await shared(new Request(`${SHOWCASE}/evals/set/case?id=no-such-case`))).status).toBe(404);
    expect((await shared(new Request(`${SHOWCASE}/evals/set/case`))).status).toBe(400);

    const patches = await read<{ patches: { run: string; case: string; arm: string }[] }>("/evals/patches");
    const patch = patches.patches[0]!;
    const diff = await shared(new Request(`${SHOWCASE}/evals/patch?run=${encodeURIComponent(patch.run)}&case=${encodeURIComponent(patch.case)}&arm=${encodeURIComponent(patch.arm)}`));
    expect(diff.status).toBe(200);
    expect(diff.headers.get("content-type")).toContain("text/x-diff");
    expect(await diff.text()).toContain("diff --git");

    // The rest of the full reads' answers and refusals are pinned in `full-reads.test.ts`.
    for (const path of ["/ticket?number=4102", "/pull?number=7102", "/pull/diff?number=7102"]) await read(path);

    // A diagnosis reads; a repair would write, and stays refused.
    const doctor = (body: unknown): Promise<Response> => shared(new Request(`${SHOWCASE}/doctor`, { method: "POST", body: JSON.stringify(body) }));
    const diagnosis = (await (await doctor({ loop: "ada" })).json()) as { plugins: { checks: { status: string }[]; problem: string | null }[] };
    expect(new Set(diagnosis.plugins.flatMap((plugin) => plugin.checks.map((check) => check.status)))).toEqual(new Set(["pass", "fail", "skipped"]));
    expect(diagnosis.plugins.some((plugin) => plugin.problem !== null)).toBe(true);
    expect((await doctor({ loop: "ada", action: "fix-all", plugin: "slack" })).status).toBe(501);
    expect((await doctor({ loop: "nobody" })).status).toBe(404);
    expect((await doctor({ loop: "ada", action: "reboot" })).status).toBe(400);
    expect((await shared(new Request(`${SHOWCASE}/evals/patch?run=${encodeURIComponent(patch.run)}`))).status).toBe(400);
    const quiet = await shared(new Request(`${BASE}/api/p/tiny-cli/doctor`, { method: "POST", body: JSON.stringify({ loop: LOOP }) }));
    expect(((await quiet.json()) as { plugins: unknown[] }).plugins).toEqual([]);
    expect((await shared(new Request(`${SHOWCASE}/chat`, { method: "POST", body: JSON.stringify({ loop: "nobody" }) }))).status).toBe(404);
  });

  it("shows the showcase project's agents three changes behind, one that cannot reload and a copy that cannot be updated, on the demo's clock", async () => {
    const response = await shared(new Request(`${BASE}/api/harness-version`));
    const { readAt, checkouts } = (await response.json()) as HarnessVersionView;
    expect(checkouts).toHaveLength(2);
    const [{ missing, loops }, held] = checkouts as [HarnessCheckoutView, HarnessCheckoutView];
    expect(held.update).toEqual({ why: expect.any(String) });
    expect(missing?.count).toBe(3);
    expect(missing?.subjects).toHaveLength(3);
    const nowMs = T0 + 3 * 60_000;
    expect(nowMs - Date.parse(missing!.oldestAt)).toBe(2 * 24 * 3_600_000);
    expect(Date.parse(readAt!)).toBeLessThanOrEqual(nowMs);
    // `ada`'s own page names the older version too.
    expect(loops.filter(({ harness }) => harness !== "current")).toEqual([{ project: "kitchen-sink", loop: "ada", harness: "old", reload: { state: "cannot", why: expect.any(String), ticket: null } }]);
  });

  it.each(REFUSED)("refuses %s", async (key, reason) => {
    const row = rowOf(key);
    const response = await shared(new Request(urlFor(row), { method: row.method }));
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "NotInDemo", message: reason });
  });
});
