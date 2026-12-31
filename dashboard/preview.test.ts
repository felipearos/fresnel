// @vitest-environment node
/**
 * The design preview's router, driven in-process against the route table.
 *
 * The preview is the shell over canned loops, and it drifts from production
 * the moment a route is added to one and not the other. These tests pin it to
 * `ROUTE_TABLE`: every row has the preview's decision, each GET row answers
 * as its decision says, and the command routes judge malformed bodies with
 * the same parsers production uses. Nothing here spawns or listens.
 */
import { describe, expect, it } from "vitest";
import type { Shell } from "./build";
import { COMMAND_PARSERS, ControlRouteError, parseJsonBody } from "./command-requests";
import type { ControlsView, ProjectUsageReport, Dashboard, HarnessVersionView, ProjectsHealthView, ProjectsView, PushView } from "./contracts";
import { PUSH_KINDS } from "./push-kinds";
import { createPreviewRouter } from "./preview";
import { decisionKind, type NotPreviewed } from "./preview-decisions";
import { ROUTE_TABLE, routeIdOf, type RouteId, type RouteRow } from "./route-table";
import { isLineupPath } from "./server";

const SHELL: Shell = {
  html: "<html><body>shell</body></html>",
  assets: new Map([["/assets/app.js", { body: new TextEncoder().encode("x") as Uint8Array<ArrayBuffer>, type: "text/javascript", immutable: true }]]),
};

const lineupPaths: string[] = [];
const lineup = (request: Request): Response => {
  lineupPaths.push(new URL(request.url).pathname);
  return Response.json({ fake: "lineup" });
};

// A getter over a mutable binding, as the live rebuild swaps the build under the router.
let current: { shell: Shell; version: number } = { shell: SHELL, version: 42 };
const router = createPreviewRouter({ shell: () => current, lineup, setupPreview: false });

/** A loop the preview's canned roster has. */
const LOOP = "rafa";
const BASE = "http://preview.test";

const GET_ROWS: RouteRow[] = ROUTE_TABLE.filter((row) => row.method === "GET");

/** The URL the shell would use: project rows under `/api/p/preview`, global rows at the top. */
function urlFor(path: string, scope: RouteRow["scope"]): string {
  const concrete = path.replace("<loop>", LOOP);
  return scope === "global" ? `${BASE}${concrete}` : `${BASE}/api/p/preview${concrete.slice("/api".length)}`;
}

const scopeOf = (path: string): RouteRow["scope"] => GET_ROWS.find((row) => row.path === path)!.scope;

const get = (path: string, init?: RequestInit): Promise<Response> => router(new Request(urlFor(path, scopeOf(path)), init));

/** Each GET row with its decision, walked off the registry and the router: no row is listed here by hand. */
const DECIDED = GET_ROWS.map((row) => ({ row, path: row.path, kind: decisionKind(router.decisions[routeIdOf(row)]) }));

/** The concrete URL of a row; a placeholder other than `<loop>` is an id nothing in the preview holds. */
const urlOfRow = (row: RouteRow): string => urlFor(row.path.replace("<id>", "nope"), row.scope);

/*
 * The GET rows a plain read can pin: answered (canned or composed), and
 * neither a stream (an `output` or `stream` row answers an event stream that
 * runs until the client goes away) nor a row keyed by an `<id>` (a chat's,
 * which needs a live chat the preview opened first). The cases below cover
 * those one by one.
 */
const plain = DECIDED.filter(
  ({ row, kind }) => kind !== "not-previewed" && row.kind !== "stream" && row.kind !== "output" && !row.path.includes("<id>"),
).map(({ path }) => path);

const notPreviewedRows = DECIDED.filter(({ kind }) => kind === "not-previewed");
/** The not-previewed rows the router hands to the lineup editor before it dispatches. */
const lineupRows = notPreviewedRows.filter(({ path }) => isLineupPath(path)).map(({ path }) => path);
/** Every other not-previewed row: the generic 404. */
const missingRows = notPreviewedRows.filter(({ path }) => !isLineupPath(path)).map(({ row }) => row);

describe("the preview covers the route table", () => {
  it("decides every row of the route table, and only those", () => {
    const ids = new Set(ROUTE_TABLE.map(routeIdOf));
    const decided = Object.keys(router.decisions);
    for (const id of ids) expect(decided, `${id} is in ROUTE_TABLE but the preview has no decision for it`).toContain(id);
    for (const id of decided) expect(ids.has(id as RouteId), `${id} is decided but is not a row of ROUTE_TABLE`).toBe(true);
  });

  it("gives every not-previewed row a reason", () => {
    for (const [id, decision] of Object.entries(router.decisions)) {
      if (decisionKind(decision) !== "not-previewed") continue;
      expect((decision as NotPreviewed).notPreviewed.trim(), `${id} is not previewed without a reason`).not.toBe("");
    }
  });

  it.each(plain)("answers GET %s", async (path) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(await response.json()).not.toEqual({ error: "not found" });
  });

  it.each(lineupRows)("hands GET %s to the lineup editor, unscoped", async (path) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ fake: "lineup" });
    expect(lineupPaths.at(-1)).toBe(path);
  });

  it("streams a loop's output until the client goes away", async () => {
    const abort = new AbortController();
    const response = await get("/api/loops/<loop>/output", { signal: abort.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    // Aborting ends the stream's follower and heartbeat, so no timer outlives the test.
    abort.abort();
    await response.body?.cancel();
  });

  it("streams a snapshot change after a pressed Approve, until the client goes away", async () => {
    const abort = new AbortController();
    // Held for the whole case: a Request's signal only follows the controller
    // while the Request itself is reachable, and the stream ends on that signal.
    const request = new Request(urlFor("/api/stream", "project"), { signal: abort.signal });
    const response = await router(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    /** Reads until `done` holds; true when the stream ended first. */
    const readUntil = async (done: (seen: string) => boolean): Promise<boolean> => {
      const deadline = Date.now() + 10_000;
      while (!done(text)) {
        if (Date.now() > deadline) throw new Error(`timed out; read so far: ${JSON.stringify(text)}`);
        const chunk = await reader.read();
        if (chunk.done) return true;
        text += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    };
    await readUntil((seen) => seen.includes("retry:"));
    // The page's own read overlaps the hub's baseline, so once it is back the
    // baseline holds the approval still pending.
    expect((await get("/api/loops")).status).toBe(200);
    // `ralph` is the canned loop waiting on an approval, and no other case reads it.
    const approved = await router(
      new Request(`${BASE}/api/p/preview/control`, { method: "POST", body: JSON.stringify({ loop: "ralph", action: "approve" }) }),
    );
    expect(approved.status).toBe(200);
    await readUntil((seen) => seen.includes('data: {"key":"dashboard","version":'));
    // Aborting ends the stream and its heartbeat, so no timer outlives the test.
    abort.abort();
    expect(await readUntil(() => false)).toBe(true);
    expect(request.signal.aborted).toBe(true);
  });

  it("streams the widgets project's own change, not the preview project's", async () => {
    const abort = new AbortController();
    // Held for the whole case, as above: the stream ends on this signal.
    const request = new Request(`${BASE}/api/p/widgets/stream`, { signal: abort.signal });
    const response = await router(request);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (done: (seen: string) => boolean): Promise<boolean> => {
      const deadline = Date.now() + 10_000;
      while (!done(text)) {
        if (Date.now() > deadline) throw new Error(`timed out; read so far: ${JSON.stringify(text)}`);
        const chunk = await reader.read();
        if (chunk.done) return true;
        text += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    };
    await readUntil((seen) => seen.includes("retry:"));
    expect((await router(new Request(`${BASE}/api/p/widgets/loops`))).status).toBe(200);
    // `wido` lives only in `widgets`: a stream hashing `preview`'s snapshot
    // would never see this pause.
    const control = (action: string) =>
      router(new Request(`${BASE}/api/p/widgets/control`, { method: "POST", body: JSON.stringify({ loop: "wido", action }) }));
    try {
      expect((await control("pause")).status).toBe(200);
      await readUntil((seen) => seen.includes('data: {"key":"dashboard","version":'));
    } finally {
      // Other cases read `wido` running, so the pause does not outlive this one.
      await control("resume");
      abort.abort();
    }
    expect(await readUntil(() => false)).toBe(true);
  });

  it("serves a chat the preview opened", async () => {
    const opened = await router(
      new Request(`${BASE}/api/p/preview/chat`, { method: "POST", body: JSON.stringify({ loop: LOOP }) }),
    );
    expect(opened.status).toBe(201);
    const { id } = (await opened.json()) as { id: string };
    const response = await router(new Request(`${BASE}/api/p/preview/chat/${id}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, loop: LOOP });
  });

  it("reaches the chat module for an unknown chat's events, not the generic 404", async () => {
    const response = await router(new Request(`${BASE}/api/p/preview/chat/nope/events?after=0`));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "UnknownChat" });
  });

  it.each(missingRows.map((row) => [row.path, row] as const))("answers GET %s with the generic 404", async (_path, row) => {
    const response = await router(new Request(urlOfRow(row)));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("answers a malformed escape in a path segment with the 404, not a crashed request", async () => {
    // The registry's decoder throws on it; the preview answers it as a path it does not serve.
    const response = await router(new Request(`${BASE}/api/p/preview/commands/%E0`));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it.each(["/api/ownership", "/api/frontier"])("answers POST %s with the server's 405", async (path) => {
    const response = await router(new Request(urlFor(path, "project"), { method: "POST", body: "{}" }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
  });

  it("answers /api/setup/defaults when the setup preview is on", async () => {
    const setup = createPreviewRouter({ shell: () => current, lineup, setupPreview: true });
    const response = await setup(new Request(urlFor("/api/setup/defaults", "project")));
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty("config");
  });
});

describe("the preview's composed writes", () => {
  const send = (path: string, body: unknown): Promise<Response> =>
    router(new Request(`${BASE}/api/p/preview${path}`, { method: "POST", body: JSON.stringify(body) }));

  it("round-trips the project's sleep through the composed server", async () => {
    try {
      const slept = await send("/sleep", { asleep: true, why: "trying the toggle" });
      expect(slept.status).toBe(200);
      expect(await slept.json()).toMatchObject({ asleep: true, why: "trying the toggle" });
      const read = await router(new Request(`${BASE}/api/p/preview/sleep`));
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ asleep: true });
    } finally {
      // Other cases read the project awake, so the sleep does not outlive this one.
      const woken = await send("/sleep", { asleep: false });
      expect(woken.status).toBe(200);
      expect(await woken.json()).toMatchObject({ asleep: false });
    }
  });

  it("files a learning after a beat, answering a made-up issue", async () => {
    const started = Date.now();
    const response = await send("/learnings/file", { slug: "prod-ledger-ahead-of-main", scope: "project" });
    // A floor: the canned filer waits so the pending state shows, and a loaded host only adds to it.
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { slug: string; url: string | null; problem: string | null };
    expect(body.slug).toBe("prod-ledger-ahead-of-main");
    expect(body.url).toMatch(/\/issues\/\d+$/);
    expect(body.problem).toBeNull();
  });
});

describe("the preview's shell", () => {
  it.each(["/p/preview/", "/p/preview/states"])("serves the shell at %s with the reload script", async (path) => {
    const response = await router(new Request(`${BASE}${path}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("/__preview/version");
    expect(html.indexOf("/__preview/version")).toBeLessThan(html.indexOf("</body>"));
    expect(html.startsWith("<html><body>shell")).toBe(true);
  });

  it("answers the build version and the build's assets", async () => {
    expect(await (await router(new Request(`${BASE}/__preview/version`))).text()).toBe("42");
    const asset = await router(new Request(`${BASE}/assets/app.js`));
    expect(asset.headers.get("content-type")).toBe("text/javascript");
    expect(await asset.text()).toBe("x");
  });

  it("picks up a rebuilt shell on the next request", async () => {
    const before = current;
    try {
      current = { shell: { html: "<html><body>rebuilt</body></html>", assets: new Map() }, version: 43 };
      expect(await (await router(new Request(`${BASE}/__preview/version`))).text()).toBe("43");
      expect(await (await router(new Request(`${BASE}/p/preview/`))).text()).toContain("rebuilt");
    } finally {
      current = before;
    }
  });
});

/** The relayed commands the preview answers itself, walked off the registry. */
const COMMANDS = ROUTE_TABLE.flatMap((row) =>
  row.kind === "command" && decisionKind(router.decisions[routeIdOf(row)]) === "canned" ? [[row.path, row.command] as const] : [],
);

/** A command goes where the shell posts it: the push devices are the host's, every other command is a project's. */
const post = (path: string, body: string): Promise<Response> =>
  router(new Request(urlFor(path, ROUTE_TABLE.find((row) => row.method === "POST" && row.path === path)!.scope), { method: "POST", body }));

/** What production answers `raw` with: the shared parsers' error, computed rather than copied. */
function expected(kind: keyof typeof COMMAND_PARSERS, raw: string): { status: number; error: string; message: string } {
  try {
    COMMAND_PARSERS[kind](parseJsonBody(raw));
  } catch (error) {
    if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
    throw error;
  }
  throw new Error(`${kind} accepted ${raw}; the case expects a malformed body`);
}

describe("the preview's command bodies match production", () => {
  // The harness update takes nothing, so `{}` is its whole body.
  const malformed = COMMANDS.flatMap(([path, kind]) => (kind === "harness-update" ? ["{", "[]"] : ["{", "[]", "{}"]).map((raw) => [path, kind, raw] as const));

  it.each(malformed)("POST %s (%s) answers %s as the parser does", async (path, kind, raw) => {
    const want = expected(kind, raw);
    const response = await post(path, raw);
    expect(response.status).toBe(want.status);
    expect(await response.json()).toEqual({ error: want.error, message: want.message });
  });

  it.each([
    ["/api/control", { loop: LOOP, action: "stop" }],
    ["/api/restart", { loop: LOOP }],
    ["/api/stop-now", { loop: LOOP }],
  ] as const)("POST %s asks for confirmation", async (path, body) => {
    const response = await post(path, JSON.stringify(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "ConfirmationRequired" });
  });

  /** The commands that name a loop, each with the rest of a body its parser takes. */
  const wellFormed: Record<string, Record<string, unknown>> = {
    "/api/control": { action: "pause" },
    "/api/start": {},
    "/api/restart": { confirm: true },
    "/api/stop-now": { confirm: true },
    "/api/resume-work": {},
  };

  it("has a body for every canned command but the Settings proposal, the push devices and the harness update, which name no loop", () => {
    const naming = COMMANDS.filter(([, kind]) => kind !== "settings-propose" && kind !== "push-device" && kind !== "harness-update").map(([path]) => path);
    expect(Object.keys(wellFormed).sort()).toEqual(naming.sort());
  });

  it.each(Object.keys(wellFormed))("POST %s names an unknown loop with a 404", async (path) => {
    const response = await post(path, JSON.stringify({ loop: "nobody", ...wellFormed[path] }));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "UnknownLoop" });
  });

  // These act on the module's canned loops, so only the status is pinned: the
  // outcome depends on what an earlier case left the loop in.
  it.each(Object.keys(wellFormed))("POST %s acts on a known loop", async (path) => {
    const response = await post(path, JSON.stringify({ loop: LOOP, ...wellFormed[path] }));
    expect(response.status).toBe(200);
  });

  // The parsed body, not the raw one, reaches the canned action: control names it back.
  it("hands control's parsed action to the canned loop", async () => {
    const response = await post("/api/control", JSON.stringify({ loop: LOOP, action: "pause", issue: null }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ loop: LOOP, action: "pause" });
  });
});

/**
 * The projects beside "preview": the rail lists them all, and each one's
 * scoped routes answer its OWN snapshot — its roster, its CI health — rather
 * than the default project's or a 404.
 */
const PROJECTS = {
  preview: { loops: ["rafa", "ralph", "remo", "doc", "tria", "rio"] },
  widgets: { loops: ["wido"] },
  atlas: { loops: ["ada", "ike", "dot"] },
  foundry: { loops: ["dex", "dara", "fern", "flo", "fox", "max"] },
  harbor: { loops: ["hal", "tide", "medi", "vera"] },
  kiln: { loops: ["kit", "kip", "sen"] },
  meadow: { loops: ["mei", "milo"] },
} as const;
const NEW_PROJECTS = Object.keys(PROJECTS).filter((id) => id !== "preview") as Exclude<keyof typeof PROJECTS, "preview">[];

const scoped = (id: string, path: string, init?: RequestInit): Promise<Response> =>
  router(new Request(`${BASE}/api/p/${id}${path.slice("/api".length)}`, init));

describe("the preview's projects", () => {
  it("lists every project, the default first, each with its own path", async () => {
    const { projects } = (await (await router(new Request(`${BASE}/api/projects`))).json()) as ProjectsView;
    expect(projects.map((project) => project.id)).toEqual(["preview", "widgets", "atlas", "foundry", "harbor", "kiln", "meadow"]);
    expect(new Set(projects.map((project) => project.path)).size).toBe(projects.length);
  });

  it("reports every project's health but the selected one's", async () => {
    const response = await router(new Request(`${BASE}/api/projects/health?selected=atlas`));
    expect(response.status).toBe(200);
    const view = (await response.json()) as ProjectsHealthView;
    expect(view.selected).toBe("atlas");
    const byId = Object.fromEntries(view.projects.map((project) => [project.project, project]));
    expect(Object.keys(byId).sort()).toEqual(["foundry", "harbor", "kiln", "meadow", "preview", "widgets"]);
    // An approval hold puts a project on "needs you", as a live one's does.
    expect(byId.foundry).toMatchObject({ health: "needs-you", loops: 6 });
    expect(byId.harbor!.needs).toContainEqual({ loop: "hal", reason: "approval" });
    expect(byId.meadow).toMatchObject({ health: "running", needsYou: 0, running: 1 });
  });

  it("answers an unknown project with a 404", async () => {
    const response = await scoped("nowhere", "/api/loops");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "UnknownProject" });
  });

  it.each(Object.entries(PROJECTS))("serves %s's own roster", async (id, { loops }) => {
    const response = await scoped(id, "/api/loops");
    expect(response.status).toBe(200);
    const dashboard = (await response.json()) as Dashboard;
    expect(dashboard.loops.map((loop) => loop.loop)).toEqual(expect.arrayContaining([...loops]));
    expect(dashboard.loops.filter((loop) => loop.role !== null).map((loop) => loop.loop)).toEqual([...loops]);
  });

  it.each(NEW_PROJECTS)("serves %s's CI page and its scoped reads", async (id) => {
    for (const path of ["/api/controls", "/api/frontier", "/api/ownership", "/api/usage", "/api/setup", "/api/sleep"]) {
      expect((await scoped(id, path)).status, `${id} ${path}`).toBe(200);
    }
    const page = await router(new Request(`${BASE}/p/${id}/ci`));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const { loops } = (await (await scoped(id, "/api/controls")).json()) as ControlsView;
    expect(Object.keys(loops)).toEqual([...PROJECTS[id].loops]);
  });

  it("cuts the usage to what a page asks for, as the server does", async () => {
    const usage = async (search: string) => (await (await scoped(NEW_PROJECTS[0]!, `/api/usage${search}`)).json()) as ProjectUsageReport;
    const whole = await usage("");
    expect(whole).not.toHaveProperty("taskPage");
    const { loop } = whole.tasks[0]!;
    const own = await usage(`?offset=0&limit=50&only=${loop}`);
    // By number: the preview dates its tasks from the moment it answers.
    expect(own.tasks.map((task) => task.issue)).toEqual(whole.tasks.filter((task) => task.loop === loop).map((task) => task.issue));
    expect((await usage("?offset=0&limit=1")).taskPage).toMatchObject({ total: whole.tasks.length, all: whole.tasks.length });
  });

  it("draws each CI scenario from the project's own store", async () => {
    const ci = async (id: string) => ((await (await scoped(id, "/api/dashboard")).json()) as Dashboard).ciHealth;
    const atlas = (await ci("atlas"))!.view!;
    expect(atlas.main.state).toBe("green");
    expect(atlas).toMatchObject({ cases: [], incidents: [], parked: [], reverts: [] });
    expect(atlas.retries).toMatchObject({ count: 0, cap: 6, today: true });

    const foundry = (await ci("foundry"))!.view!;
    expect(foundry.main.state).toBe("red");
    expect(foundry.incidents).toHaveLength(2);
    expect(foundry.incidents.filter((incident) => !incident.notified)).toHaveLength(1);
    expect(foundry.cases.length).toBeGreaterThan(12);
    expect(foundry.parked.filter((parked) => parked.unparks.length > 0).length).toBeGreaterThanOrEqual(2);
    expect(foundry.retries).toMatchObject({ count: 6, cap: 6 });
    expect(foundry.reverts.map((revert) => revert.state).sort()).toEqual(["abandoned", "open"]);

    const harbor = (await (await scoped("harbor", "/api/loops")).json()) as Dashboard;
    expect(harbor.loops.some((loop) => loop.role === "ci-doctor")).toBe(false);

    expect(await ci("kiln")).toMatchObject({ view: null, problem: expect.stringContaining("could not read") });

    const meadow = (await ci("meadow"))!.view!;
    expect(meadow.main).toEqual({ state: "unknown", since: null, build: null });
    expect(meadow.metrics.recorded).toBe(false);
  });

  it("keeps a command on one project's loop off every other project", async () => {
    const response = await scoped("atlas", "/api/control", { method: "POST", body: JSON.stringify({ loop: "rafa", action: "pause" }) });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "UnknownLoop" });
    expect((await scoped("atlas", "/api/control", { method: "POST", body: JSON.stringify({ loop: "ada", action: "pause" }) })).status).toBe(200);
  });
});

describe("the preview's host settings", () => {
  // A router of its own, so the zone it saves does not leak into the GET rows above.
  const own = createPreviewRouter({ shell: () => current, lineup, setupPreview: false });
  const settings = (init?: RequestInit) => own(new Request(`${BASE}/api/host-settings`, init));

  it("reads Automatic, saves a known zone in memory and refuses an unknown one as the server does", async () => {
    expect(await (await settings()).json()).toEqual({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
    const saved = await settings({ method: "POST", body: JSON.stringify({ timeZone: "America/Santiago" }) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
    const refused = await settings({ method: "POST", body: JSON.stringify({ timeZone: "Mars/Olympus" }) });
    expect(refused.status).toBe(400);
    expect(await (await settings()).json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true });
  });

  it("keeps one field when the other is saved, and refuses a limit out of range", async () => {
    const save = (body: unknown) => settings({ method: "POST", body: JSON.stringify(body) });
    const loopMemory = { high: "60%", swap: "10%" };
    await save({ timeZone: "America/Santiago" });
    expect(await (await save({ loopMemory })).json()).toEqual({ version: 1, timeZone: "America/Santiago", loopMemory, ticketApps: true });
    expect(await (await save({ timeZone: null })).json()).toEqual({ version: 1, timeZone: null, loopMemory, ticketApps: true });
    const refused = await save({ loopMemory: { high: "9%", swap: "10%" } });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { message: string }).message).toContain("Memory must be");
    expect(await (await settings()).json()).toEqual({ version: 1, timeZone: null, loopMemory, ticketApps: true });
  });
});

it("the preview's harness reading shows a checkout behind, with one old loop", async () => {
  const view = (await (await get("/api/harness-version")).json()) as HarnessVersionView;
  expect(view.checkouts.map(({ state }) => state)).toEqual(["behind"]);
  expect(view.checkouts[0]!.loops.filter(({ harness }) => harness === "old")).toHaveLength(1);
});

describe("the preview's push devices", () => {
  const ENDPOINT = "https://fcm.googleapis.com/fcm/send/secret-address";
  const KEYS = { p256dh: "secret-p256dh", auth: "secret-auth" };
  /** A router of its own per case, so one case's devices are not another's. */
  const devices = () => {
    const own = createPreviewRouter({ shell: () => current, lineup, setupPreview: false });
    return {
      view: async (): Promise<PushView> => (await own(new Request(`${BASE}/api/push`))).json(),
      act: async (body: unknown): Promise<{ status: number; body: unknown }> => {
        const response = await own(new Request(`${BASE}/api/push/devices`, { method: "POST", body: JSON.stringify(body) }));
        return { status: response.status, body: await response.json() };
      },
    };
  };

  it("registers a device once, and keeps neither its address nor its keys", async () => {
    const { view, act } = devices();
    expect((await view()).devices.map(({ name }) => name)).toEqual(["Pixel phone", "Work desktop"]);
    const register = { action: "register", endpoint: ENDPOINT, keys: KEYS, name: "Tablet", origin: "https://dashboard.example.test" };
    const added = await act(register);
    expect(added).toMatchObject({ status: 200, body: { action: "register", created: true, alerts: { on: true, why: null } } });
    const { device } = added.body as { device: string };
    expect(device).toMatch(/^[0-9a-f]{16}$/);
    const again = await act(register);
    expect(again.body).toMatchObject({ device, created: false });
    const after = await view();
    expect(after.devices).toHaveLength(3);
    expect(after.devices[2]).toMatchObject({ id: device, name: "Tablet", last: null });
    expect(JSON.stringify([added, again, after])).not.toMatch(/secret|fcm\.googleapis/);
  });

  it("renames, tests and removes, and says so when there is no such device", async () => {
    const { view, act } = devices();
    const [phone, desktop] = (await view()).devices;
    expect(await act({ action: "rename", device: phone!.id, name: "Old phone" })).toEqual({ status: 200, body: { action: "rename", device: phone!.id } });
    expect((await act({ action: "test" })).body).toEqual({
      action: "test",
      sent: [
        { id: phone!.id, name: "Old phone", outcome: "delivered", why: null },
        { id: desktop!.id, name: "Work desktop", outcome: "delivered", why: null },
      ],
      skipped: [],
    });
    expect((await act({ action: "remove", device: phone!.id })).body).toMatchObject({ removed: true, alerts: { on: true } });
    expect((await view()).devices.map(({ id }) => id)).toEqual([desktop!.id]);
    expect((await act({ action: "remove", device: phone!.id })).body).toMatchObject({ removed: false });
    expect(await act({ action: "rename", device: phone!.id, name: "Ghost" })).toEqual({
      status: 409,
      body: { error: "PushRefused", message: `there is no device ${phone!.id}` },
    });
    expect((await act({ action: "remove", device: desktop!.id })).body).toMatchObject({ removed: true, alerts: { on: false } });
  });

  it("changes what a device is sent, a patch at a time, and refuses what the host would", async () => {
    const { view, act } = devices();
    const before = await view();
    expect(before.kinds).toEqual(PUSH_KINDS);
    const { id: device, choices } = before.devices[0]!;
    expect(choices).toEqual({ kinds: {}, projects: null });
    const project = before.projects![0]!;
    // `ci-incident` is on by default, so asking for it is no difference to keep.
    expect(await act({ action: "choose", device, kinds: { "pr-merged": true, "ci-incident": true } })).toEqual({
      status: 200,
      body: { action: "choose", device, choices: { kinds: { "pr-merged": true }, projects: null } },
    });
    await act({ action: "choose", device, projects: [project] });
    const chosen = (await view()).devices;
    expect(chosen.map((entry) => entry.choices)).toEqual([{ kinds: { "pr-merged": true }, projects: [project] }, { kinds: {}, projects: null }]);
    for (const [body, message] of [
      [{ device, kinds: { "no-such-kind": true } }, "'kinds' names a kind of alert that does not exist"],
      [{ device, projects: ["acme-gone"] }, "'projects' names a project this host does not have"],
      [{ device: "0123456789abcdef", projects: null }, "there is no device 0123456789abcdef"],
    ] as const) {
      expect(await act({ action: "choose", ...body })).toEqual({ status: 409, body: { error: "PushRefused", message } });
    }
    expect((await view()).devices).toEqual(chosen);
  });

  it("refuses a malformed body as the server does", async () => {
    const { act } = devices();
    expect((await act({ action: "rename", device: "../etc", name: "x" })).status).toBe(400);
    expect((await act({ action: "reboot" })).status).toBe(400);
  });
});
