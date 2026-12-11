/**
 * The demo's coverage of the route table (#99), modelled on the preview's
 * (`preview.test.ts`): every row, of every method and kind, is decided once —
 * answered from the simulated world or refused with `NotInDemo` — so a row
 * added to the table fails here until someone decides what the demo does
 * with it.
 */
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE, type RouteRow } from "../route-table";
import { DEMO_REFUSED } from "./refusals";
import { createDemoRouter, DEMO_ANSWERED } from "./router";

const BASE = "http://demo.local";
const PROJECT = "tiny-cli";
const LOOP = "ralph";
/** A fixed real instant, a few minutes into the world so a ticket is in hand. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);

/** The row's key, in the route table's own spelling. */
const keyOf = (row: Pick<RouteRow, "method" | "path">): string => `${row.method} ${row.path}`;

const ANSWERED = [
  "GET /api/dashboard",
  "GET /api/loops",
  "GET /api/ownership",
  "GET /api/frontier",
  "GET /api/controls",
  "GET /api/loops/<loop>",
  "GET /api/loops/<loop>/control",
  "GET /api/loops/<loop>/history",
  "GET /api/loops/<loop>/notifications",
  "GET /api/notifications",
  "POST /api/notifications/read",
  "GET /api/setup",
  "GET /api/lineup",
  "POST /api/lineup/preview",
  "POST /api/lineup/save",
  "GET /api/lineup/catalog",
  "GET /api/lineup/updates",
  "GET /api/sleep",
  "GET /api/agents",
  "GET /api/projects",
  "GET /api/projects/health",
  "GET /api/sentinel",
  "GET /api/reviewer",
  "GET /api/connectors",
  "GET /api/loops/<loop>/checkout",
  "GET /api/host-settings",
  "POST /api/control",
  "POST /api/start",
  "POST /api/restart",
  "POST /api/stop-now",
  "POST /api/resume-work",
  "POST /api/agents",
  "POST /api/agents/delete",
  "GET /api/agents/preflight",
  "POST /api/agents/start",
  "POST /api/projects",
  "GET /api/projects/sources",
  "GET /api/github/repos",
  "POST /api/projects/pick-folder",
  "GET /api/setup/defaults",
  "POST /api/setup/validate",
  "POST /api/setup/tracker/test",
  "POST /api/setup/tracker/save",
  "POST /api/setup/tracker/remove",
  "POST /api/setup/secrets/test",
  "POST /api/setup",
  "GET /api/automations",
  "POST /api/chat",
  "GET /api/chat/<id>",
  "DELETE /api/chat/<id>",
  "POST /api/chat/<id>/turn",
  "GET /api/usage",
  "GET /api/jav",
  "GET /api/settings",
  "GET /api/settings/prompts",
  "GET /api/settings/suggestions",
  "GET /api/settings/gates/run",
  "GET /api/settings/worktrees/check",
  "GET /api/labels",
  "GET /api/agents/guide",
  "GET /api/agents/progress",
  "GET /api/agents/verifier",
  "GET /api/agents/sentinel",
  "GET /api/agents/reviewer",
  "GET /api/claude-accounts",
  "GET /api/evals",
  "GET /api/evals/patches",
  "GET /api/evals/patch",
  "GET /api/evals/set",
  "GET /api/evals/set/case",
  "GET /api/evals/suggestions",
  "GET /api/evals/inbox",
  "GET /api/evals/proposals",
  "GET /api/intake",
  "GET /api/intake/metrics",
  "GET /api/intake/session",
  "POST /api/doctor",
  "GET /api/chat/<id>/events",
];

const REFUSED = [
  // The side panel's PR tab reads a real PR through gh; the demo's PRs are simulated rows, so the tab says it could not be read.
  "GET /api/pull",
  "GET /api/pull/diff",
  // Likewise a ticket in full: the demo's tickets are simulated rows.
  "GET /api/ticket",
  "POST /api/automations",
  "POST /api/automations/remove",
  "POST /api/automations/enabled",
  "POST /api/automations/run",
  "POST /api/evals/start",
  "POST /api/evals/stop",
  "POST /api/evals/set/add",
  "POST /api/evals/set/edit",
  "POST /api/evals/set/retire",
  "POST /api/evals/set/check",
  "POST /api/evals/set/keep",
  "POST /api/evals/inbox/add",
  "POST /api/evals/inbox/start",
  "POST /api/evals/inbox/dismiss",
  "POST /api/evals/improve/propose",
  "POST /api/evals/set/calibrate",
  "POST /api/evals/proposals/open-pr",
  "POST /api/settings/project",
  "GET /api/stream",
  "GET /api/loops/<loop>/output",
  "GET /api/roots",
  "GET /api/bridge",
  "GET /api/versions",
  "POST /api/intake/login",
  "POST /api/intake/logout",
  "POST /api/agents/verifier",
  "POST /api/agents/sentinel",
  "POST /api/agents/reviewer",
  "POST /api/settings/gates/run",
  "POST /api/settings/gates/stop",
  "POST /api/settings/worktrees",
  "POST /api/settings/worktrees/cleanup",
  "POST /api/agents/merge",
  "POST /api/agents/labels",
  "POST /api/agents/roster-pr",
  "POST /api/agents/checkout",
  "POST /api/agents/setup",
  "POST /api/lineup/edit",
  "POST /api/lineup/updates/answer",
  "POST /api/jav/save",
  "POST /api/sleep",
  "POST /api/claude-accounts",
  "POST /api/connectors/test",
  "POST /api/connectors/save",
  "POST /api/connectors/remove",
  "POST /api/settings/connector",
  "POST /api/learnings/file",
  "POST /api/chat/<id>/mode",
  "POST /api/chat/<id>/stop-and-fix",
  "POST /api/chat/<id>/handback",
  "GET /api/commands/<id>",
  "POST /api/projects/remove",
  "POST /api/host-settings",
];

/** The query an answered read needs: the agent, folder or chat page it is about, as the shell always names one. */
const READ_QUERY: Record<string, string> = {
  "/api/agents/preflight": `?name=${LOOP}`,
  "/api/agents/progress": `?name=${LOOP}`,
  "/api/settings/worktrees/check": "?folder=/home/demo/agents",
  "/api/chat/<id>/events": "?after=0",
};

/**
 * The reads that name something only the demo's own data knows (a case in the
 * test set, a relayed patch): `answers the reads that name a row` below asks
 * for each by a name read from the demo itself.
 */
const NAMED_READS = ["GET /api/evals/set/case", "GET /api/evals/patch"];

/** As `preview.test.ts`: a global row at the top level, any other under the project's scope. */
function urlFor(row: RouteRow): string {
  const concrete = row.path.replace("<loop>", LOOP).replace("<id>", "demo-1");
  const query = row.loopFrom === "query" ? `?loop=${LOOP}` : (READ_QUERY[row.path] ?? "");
  return row.scope === "global" ? `${BASE}${concrete}${query}` : `${BASE}/api/p/${PROJECT}${concrete.slice("/api".length)}${query}`;
}

const rowOf = (key: string): RouteRow => ROUTE_TABLE.find((row) => keyOf(row) === key)!;

describe("the demo covers the route table", () => {
  it("lists every row exactly once, in ANSWERED or REFUSED", () => {
    const table = new Set(ROUTE_TABLE.map(keyOf));
    const listed = [...ANSWERED, ...REFUSED];
    for (const key of table) {
      expect(listed, `${key} is in ROUTE_TABLE but in neither list: decide whether the demo serves it`).toContain(key);
    }
    for (const key of listed) {
      expect(table.has(key), `${key} is listed but is not a row of ROUTE_TABLE: drop the stale entry`).toBe(true);
    }
    expect(ANSWERED.filter((key) => REFUSED.includes(key)), "a row is both answered and refused").toEqual([]);
    expect(new Set(listed).size, "a row is listed twice").toBe(listed.length);
  });

  it("answers exactly the rows the router says it answers", () => {
    expect([...DEMO_ANSWERED].sort()).toEqual([...ANSWERED].sort());
  });

  it("gives every refused row its own reason, a sentence the visitor reads", () => {
    expect(Object.keys(DEMO_REFUSED).sort()).toEqual([...REFUSED].sort());
    for (const [key, reason] of Object.entries(DEMO_REFUSED)) {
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

  it.each(REFUSED)("refuses %s", async (key) => {
    const row = rowOf(key);
    const response = await shared(new Request(urlFor(row), { method: row.method }));
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "NotInDemo", message: DEMO_REFUSED[key] });
  });
});
