/**
 * The demo's lineup editor (#105) driven as the operator page drives it: read
 * a loop's lineup, preview a change, save it, read it back. The clock is
 * injected and moved by hand — never slept on — and the visitor's storage is
 * an in-memory store, so a second router over it is a reload.
 */
import { describe, expect, it } from "vitest";
import type { AgentsView } from "../contracts";
import type { JsonObject, LineupPreview, LineupRead, LineupSave } from "../../lineup/contracts";
import { createDemoRouter, DEMO_MAX_EDITS, DEMO_MODELS_JSON, DEMO_RESET_PATH, type DemoStore } from "./router";
import { demoLineupProblems, demoMergeProjectView } from "./lineup";
import { LINEUP_SCHEMAS } from "./lineup-rules";

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const MINUTE = 60_000;
const PROJECT = "pocket";
const OTHER = "acme-shop";

type Router = (request: Request) => Promise<Response>;

/** The visitor's storage, in memory. */
function memoryStore(): DemoStore & { value: string | null } {
  const store = {
    value: null as string | null,
    load: () => store.value,
    save: (value: string) => {
      store.value = value;
    },
    clear: () => {
      store.value = null;
    },
  };
  return store;
}

/** A clock the test moves. */
function clock(start = T0): { now: () => number; step: (ms: number) => void } {
  let at = start;
  return { now: () => at, step: (ms) => (at += ms) };
}

const get = async <T>(router: Router, path: string): Promise<T> => {
  const response = await router(new Request(`${BASE}${path}`));
  expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
  return (await response.json()) as T;
};

/** POST a JSON body as the page does; the status and the parsed answer. */
const post = async <T>(router: Router, path: string, body: unknown): Promise<{ status: number; body: T }> => {
  const response = await router(
    new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return { status: response.status, body: (await response.json()) as T };
};

const read = (router: Router, loop: string, project = PROJECT): Promise<LineupRead> => get<LineupRead>(router, `/api/p/${project}/lineup?loop=${loop}`);

/** The project's first loop in `role`, from the roster the page reads. */
const loopIn = async (router: Router, role: string, project = PROJECT): Promise<string> => {
  const agents = await get<AgentsView>(router, `/api/p/${project}/agents`);
  const entry = agents.roster.find((candidate) => candidate.role === role);
  expect(entry, `${project} has a ${role}`).toBeDefined();
  return entry!.name;
};

/** `view` with the orchestrator moved to sonnet at low effort: a valid change. */
const cheaperOrchestrator = (view: JsonObject): JsonObject => {
  const next = structuredClone(view);
  (next.default as JsonObject).orchestrator = { runner: "claude", model: "sonnet", effort: "low" };
  return next;
};

/** `view` with the orchestrator on a runner it cannot run on: an invalid change. */
const badRunner = (view: JsonObject): JsonObject => {
  const next = structuredClone(view);
  ((next.default as JsonObject).orchestrator as JsonObject).runner = "opencode";
  return next;
};

const editsOf = (store: { value: string | null }): unknown[] => (JSON.parse(store.value!) as { edits: unknown[] }).edits;

describe("the demo's lineup editor", () => {
  it("seeds a models.json the resolver accepts", () => {
    expect(demoLineupProblems(DEMO_MODELS_JSON)).toEqual([]);
  });

  it("reads a coder's lineup with the coder's stages and schema", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const coder = await loopIn(router, "coder");
    const lineup = await read(router, coder);
    expect(lineup).toMatchObject({ project: PROJECT, loop: coder, shadows: [] });
    expect(lineup.config).toEqual({ default: DEMO_MODELS_JSON.default });
    expect(lineup.schema).toEqual(LINEUP_SCHEMAS.coder);
    expect(Object.keys(lineup.resolved.stages)).toEqual(LINEUP_SCHEMAS.coder.stages);
    expect(lineup.resolved.stages.orchestrator).toMatchObject({ model: "claude-opus-5-5", runner: "claude", source: "default" });
  });

  it("reads a triager's lineup with the triager's schema", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const triager = await loopIn(router, "triager");
    const lineup = await read(router, triager);
    expect(lineup.schema).toEqual(LINEUP_SCHEMAS.triager);
    expect(lineup.resolved.role).toBe("triager");
    expect(Object.keys(lineup.resolved.stages)).toEqual(LINEUP_SCHEMAS.triager.stages);
  });

  it("answers a loop not on the roster with a 404", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const response = await router(new Request(`${BASE}/api/p/${PROJECT}/lineup?loop=nobody`));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "LineupRequestError", message: "no loop 'nobody' in the roster" });
  });

  it("previews a valid change as valid, with the change resolved", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const { status, body } = await post<LineupPreview>(router, `/api/p/${PROJECT}/lineup/preview`, { loop: coder, config: cheaperOrchestrator(config) });
    expect(status).toBe(200);
    expect(body).toMatchObject({ project: PROJECT, loop: coder, valid: true, problems: [], issues: [], shadows: [] });
    expect(body.schema).toEqual(LINEUP_SCHEMAS.coder);
    expect(body.resolved?.stages.orchestrator).toMatchObject({ model: "sonnet", effort: "low", source: "project" });
  });

  it("previews an invalid change with the validator's problem, placed on its stage", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const candidate = badRunner(config);
    const { status, body } = await post<LineupPreview>(router, `/api/p/${PROJECT}/lineup/preview`, { loop: coder, config: candidate });
    expect(status).toBe(200);
    const expected = demoLineupProblems(demoMergeProjectView(DEMO_MODELS_JSON, PROJECT, candidate), { [PROJECT]: { [coder]: "coder" } });
    expect(expected.length).toBeGreaterThan(0);
    expect(body).toMatchObject({ valid: false, problems: expected, resolved: null });
    expect(body.issues.some((issue) => issue.stage === "orchestrator" && issue.field === "runner")).toBe(true);
  });

  it("keeps a valid save across a read and a reload, and leaves other projects alone", async () => {
    const store = memoryStore();
    const time = clock();
    const router = createDemoRouter({ now: time.now, store });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const wanted = cheaperOrchestrator(config);
    const saved = await post<LineupSave>(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: wanted });
    expect(saved).toEqual({ status: 200, body: { root: expect.any(String), project: PROJECT, loop: coder, valid: true, problems: [] } });

    time.step(MINUTE);
    const after = await read(router, coder);
    expect(after.config).toEqual(wanted);
    expect(after.resolved.stages.orchestrator).toMatchObject({ model: "sonnet", effort: "low", source: "project" });

    const reloaded = await read(createDemoRouter({ now: time.now, store }), coder);
    expect(reloaded.config).toEqual(wanted);
    expect(reloaded.resolved).toEqual(after.resolved);

    const elsewhere = await read(router, await loopIn(router, "coder", OTHER), OTHER);
    expect(elsewhere.config).toEqual({ default: DEMO_MODELS_JSON.default });
    expect(elsewhere.resolved.stages.orchestrator).toMatchObject({ model: "claude-opus-5-5", source: "default" });
  });

  it("refuses an invalid save with the live 400 and keeps nothing", async () => {
    const store = memoryStore();
    const router = createDemoRouter({ now: clock().now, store });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const before = editsOf(store);
    const { status, body } = await post<Record<string, unknown>>(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: badRunner(config) });
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: "LineupInvalid", message: "the resolver refused the lineup", project: PROJECT, loop: coder, valid: false });
    expect((body.problems as string[]).length).toBeGreaterThan(0);
    expect(editsOf(store)).toEqual(before);
    expect((await read(router, coder)).config).toEqual(config);
  });

  it("refuses a body without a config object as the live server does", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const coder = await loopIn(router, "coder");
    expect(await post(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: [] })).toEqual({
      status: 400,
      body: { error: "LineupRequestError", message: "'config' must be a JSON object" },
    });
    expect(await post(router, `/api/p/${PROJECT}/lineup/preview`, { loop: coder, role: "Not A Role", config: {} })).toEqual({
      status: 400,
      body: { error: "LineupRequestError", message: "'role' must be a role name, not 'Not A Role'" },
    });
  });

  it("refuses a save once the edit log is full, and keeps nothing", async () => {
    const store = memoryStore();
    const marks = Array.from({ length: DEMO_MAX_EDITS }, (_, at) => ({ kind: "mark-read", at, project: OTHER, loop: "ada", through: at }));
    store.value = JSON.stringify({ seed: 1, origin: T0, commands: [], edits: marks });
    const router = createDemoRouter({ now: clock(T0 + MINUTE).now, store });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const { status, body } = await post<Record<string, unknown>>(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: cheaperOrchestrator(config) });
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: "DemoLogFull" });
    expect(editsOf(store)).toHaveLength(DEMO_MAX_EDITS);
    expect((await read(router, coder)).config).toEqual(config);
  });

  it("clears a saved lineup on Reset", async () => {
    const store = memoryStore();
    const router = createDemoRouter({ now: clock().now, store });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    expect((await post(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: cheaperOrchestrator(config) })).status).toBe(200);
    expect((await post(router, DEMO_RESET_PATH, {})).status).toBe(200);
    expect((await read(router, coder)).config).toEqual({ default: DEMO_MODELS_JSON.default });
    expect(editsOf(store)).toEqual([]);
  });

  it("edits a loop as the role the request names, as the live adapter lets the caller's role win", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const triager = await loopIn(router, "triager");
    const asCoder = await get<LineupRead>(router, `/api/p/${PROJECT}/lineup?loop=${triager}&role=coder`);
    expect(asCoder.schema).toEqual(LINEUP_SCHEMAS.coder);
    expect(asCoder.resolved.role).toBe("coder");
    const { config } = await read(router, triager);
    const preview = await post<LineupPreview>(router, `/api/p/${PROJECT}/lineup/preview`, { loop: triager, role: "coder", config });
    expect(preview.status).toBe(200);
    expect(preview.body.schema).toEqual(LINEUP_SCHEMAS.coder);
  });

  it("answers the demo's root by path or index, and refuses any other root as the live adapter does", async () => {
    const store = memoryStore();
    const router = createDemoRouter({ now: clock().now, store });
    const coder = await loopIn(router, "coder");
    const { root, config } = await read(router, coder);
    expect((await get<LineupRead>(router, `/api/p/${PROJECT}/lineup?loop=${coder}&root=0`)).root).toBe(root);
    expect((await get<LineupRead>(router, `/api/p/${PROJECT}/lineup?loop=${coder}&root=${encodeURIComponent(root)}`)).root).toBe(root);
    const refusal = { error: "LineupRequestError", message: `unknown root '/elsewhere'; configured roots: ${root}` };
    const response = await router(new Request(`${BASE}/api/p/${PROJECT}/lineup?loop=${coder}&root=/elsewhere`));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(refusal);
    expect(await post(router, `/api/p/${PROJECT}/lineup/preview`, { root: "/elsewhere", loop: coder, config })).toEqual({ status: 400, body: refusal });
    const before = editsOf(store);
    expect(await post(router, `/api/p/${PROJECT}/lineup/save`, { root: "1", loop: coder, config: cheaperOrchestrator(config) })).toEqual({
      status: 400,
      body: { ...refusal, message: `unknown root '1'; configured roots: ${root}` },
    });
    expect(editsOf(store)).toEqual(before);
  });

  it("keeps one entry for repeated saves of the same project, so they do not fill the log", async () => {
    const store = memoryStore();
    const time = clock();
    const router = createDemoRouter({ now: time.now, store });
    const coder = await loopIn(router, "coder");
    const { config } = await read(router, coder);
    const cheaper = cheaperOrchestrator(config);
    const save = async (view: JsonObject): Promise<void> => {
      time.step(MINUTE);
      expect((await post(router, `/api/p/${PROJECT}/lineup/save`, { loop: coder, config: view })).status).toBe(200);
    };
    const lineupEdits = (): number => editsOf(store).filter((edit) => (edit as { kind: string }).kind === "lineup").length;
    for (const view of [cheaper, cheaper, cheaper]) await save(view);
    expect(lineupEdits()).toBe(1);
    expect((await read(router, coder)).config).toEqual(cheaper);
    expect((await read(createDemoRouter({ now: time.now, store }), coder)).config).toEqual(cheaper);
    // Back to the inherited default reads differently over a saved block than
    // over the seed, so that save is kept beside the one before it.
    await save(config);
    expect(lineupEdits()).toBe(2);
    expect((await read(createDemoRouter({ now: time.now, store }), coder)).config).toEqual((await read(router, coder)).config);
  });

  it("answers the catalogue and the model updates, so the editor offers ids and the agents page asks nothing (#106)", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const catalog = await router(new Request(`${BASE}/api/p/${PROJECT}/lineup/catalog?refresh=1`));
    expect(catalog.status).toBe(200);
    const { runners } = (await catalog.json()) as { runners: Record<string, { available: boolean; models: { id: string }[] }> };
    expect(runners.claude?.available).toBe(true);
    expect(runners.claude?.models.map((model) => model.id)).toContain("claude-opus-5-5");
    const updates = await router(new Request(`${BASE}/api/p/${PROJECT}/lineup/updates`));
    expect(updates.status).toBe(200);
    expect(((await updates.json()) as { agents: unknown[] }).agents).toEqual([]);
  });
});
