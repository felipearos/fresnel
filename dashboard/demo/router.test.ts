/**
 * The demo router driven as the browser drives it: a `Request` in, a
 * `Response` out, with the clock injected and advanced by hand (never slept
 * on) and an in-memory store standing in for the visitor's storage.
 */
import { describe, expect, it } from "vitest";
import { createDemoRouter, DEMO_MAX_AGE_MS, DEMO_RESET_PATH, type DemoStore } from "./router";
import { createWorld, DEMO_SEED, factsOf } from "./world";

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;

/** The visitor's storage, in memory. */
function memoryStore(initial: string | null = null): DemoStore & { value: string | null } {
  const store = {
    value: initial,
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
function clock(start = T0): { now: () => number; set: (ms: number) => void } {
  let at = start;
  return { now: () => at, set: (ms) => (at = ms) };
}

const read = async (router: (request: Request) => Promise<Response>, path: string, init?: RequestInit) => {
  const response = await router(new Request(`${BASE}${path}`, init));
  return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
};

const panel = async (router: (request: Request) => Promise<Response>) =>
  JSON.parse((await read(router, "/api/p/tiny-cli/loops/ralph")).body) as {
    issue: number | null;
    phase: string | null;
    presence: { issues: { issue: number; state: string; pr: number | null }[] } | null;
  };

describe("the demo router", () => {
  it("lists the demo project", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const answer = await read(router, "/api/projects");
    expect(answer.status).toBe(200);
    expect(answer.type).toContain("application/json");
    expect(JSON.parse(answer.body).projects.map((project: { id: string }) => project.id)).toEqual(["tiny-cli"]);
  });

  it("answers the scoped and the unscoped project paths alike", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const scoped = await read(router, "/api/p/tiny-cli/loops");
    expect(scoped.status).toBe(200);
    expect((await read(router, "/api/loops")).body).toBe(scoped.body);
  });

  it("answers setup, sleep and agents from the world's facts, not from literals of its own", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const [facts] = factsOf(createWorld(DEMO_SEED), T0);
    expect(JSON.parse((await read(router, "/api/p/tiny-cli/setup")).body)).toEqual(facts!.setup);
    expect(JSON.parse((await read(router, "/api/p/tiny-cli/sleep")).body)).toEqual(facts!.sleep);
    const agents = JSON.parse((await read(router, "/api/p/tiny-cli/agents")).body);
    expect(agents).toMatchObject({ project: facts!.project.id, baseBranch: facts!.setup.baseBranch, pending: [], problem: null });
    expect(agents.roster).toEqual(facts!.snapshot.roster.map(({ name, role }) => ({ name, role })));
  });

  it("ships a ticket end to end and claims the next", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const phases = new Set<string>();
    const claimed: number[] = [];
    let opened: { issue: number; pr: number } | null = null;
    let merged: number | null = null;
    // Six real minutes at the default speed, read every five real seconds.
    for (let ms = 0; ms <= 6 * 60 * SECOND; ms += 5 * SECOND) {
      time.set(T0 + ms);
      const view = await panel(router);
      if (view.issue !== null && !claimed.includes(view.issue)) claimed.push(view.issue);
      if (view.phase !== null) phases.add(view.phase);
      for (const entry of view.presence?.issues ?? []) {
        if (entry.state === "pr" && entry.pr !== null && opened === null) opened = { issue: entry.issue, pr: entry.pr };
        if (entry.state === "merged" && merged === null) merged = entry.issue;
      }
    }
    expect(claimed.length, "the coder claimed a ticket, then a different one").toBeGreaterThanOrEqual(2);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect([...phases]).toEqual(expect.arrayContaining(["implement", "verify", "review", "finish"]));
    expect(opened, "a PR opened").not.toBeNull();
    expect(merged, "the first ticket merged").toBe(claimed[0]);
    expect(opened!.issue).toBe(claimed[0]);
  });

  it("resets to a fresh world on POST, and only on POST", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + 4 * 60 * SECOND);
    const before = await read(router, "/api/p/tiny-cli/dashboard");

    const asGet = await read(router, DEMO_RESET_PATH);
    expect([404, 405]).toContain(asGet.status);
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body, "a GET reset nothing").toBe(before.body);

    const reset = await read(router, DEMO_RESET_PATH, { method: "POST" });
    expect(reset.status).toBe(200);
    expect(JSON.parse(reset.body)).toEqual({ ok: true });

    // A router created at the reset's instant, then both read a minute on.
    const fresh = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + 5 * 60 * SECOND);
    for (const path of ["/api/p/tiny-cli/dashboard", "/api/p/tiny-cli/loops", "/api/p/tiny-cli/controls", "/api/projects/health"]) {
      expect((await read(router, path)).body, path).toBe((await read(fresh, path)).body);
    }
    time.set(T0 + 4 * 60 * SECOND);
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body, "the reset world is younger").not.toBe(before.body);
  });

  it("restores the visitor's world from the store", async () => {
    const time = clock();
    const store = memoryStore();
    const first = createDemoRouter({ now: time.now, store });
    time.set(T0 + 3 * 60 * SECOND);
    const second = createDemoRouter({ now: time.now, store });
    expect((await read(second, "/api/p/tiny-cli/dashboard")).body).toBe((await read(first, "/api/p/tiny-cli/dashboard")).body);
    // A router started now, over an empty store, is a different (younger) world.
    const younger = createDemoRouter({ now: time.now, store: memoryStore() });
    expect((await read(younger, "/api/p/tiny-cli/dashboard")).body).not.toBe((await read(first, "/api/p/tiny-cli/dashboard")).body);
  });

  it("starts fresh, without throwing, over a garbage or a throwing store", async () => {
    const time = clock();
    const reference = createDemoRouter({ now: time.now, store: memoryStore() });
    const expected = (await read(reference, "/api/p/tiny-cli/dashboard")).body;

    for (const garbage of ["not json", "{}", '{"seed":"1","origin":0}', "null", "[1,2]"]) {
      const store = memoryStore(garbage);
      const router = createDemoRouter({ now: time.now, store });
      expect((await read(router, "/api/p/tiny-cli/dashboard")).body, garbage).toBe(expected);
      expect(JSON.parse(store.value!), "the fresh origin was saved").toEqual({ seed: 1, origin: T0 });
    }

    const broken: DemoStore = {
      load: () => {
        throw new Error("storage blocked");
      },
      save: () => {
        throw new Error("storage full");
      },
      clear: () => {
        throw new Error("storage blocked");
      },
    };
    const router = createDemoRouter({ now: time.now, store: broken });
    expect((await read(router, "/api/p/tiny-cli/dashboard")).body).toBe(expected);
    expect((await read(router, DEMO_RESET_PATH, { method: "POST" })).status).toBe(200);
  });

  it("gives byte-identical bodies for the same seed and clock", async () => {
    const time = clock(T0 + 2 * 60 * SECOND);
    const one = createDemoRouter({ now: time.now, seed: 7, store: memoryStore(JSON.stringify({ seed: 7, origin: T0 })) });
    const two = createDemoRouter({ now: time.now, seed: 7, store: memoryStore(JSON.stringify({ seed: 7, origin: T0 })) });
    for (const path of ["/api/p/tiny-cli/dashboard", "/api/p/tiny-cli/loops/ralph/control", "/api/projects/health?selected=tiny-cli"]) {
      expect((await read(one, path)).body, path).toBe((await read(two, path)).body);
    }
  });

  it("refuses what the demo does not do, and 404s what does not exist", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const refused = await read(router, "/api/p/tiny-cli/control", { method: "POST" });
    expect(refused.status).toBe(501);
    expect(JSON.parse(refused.body)).toEqual({ error: "NotInDemo", message: "The demo does not do this yet." });

    const unknown = await read(router, "/api/p/acme-other/loops");
    expect(unknown.status).toBe(404);
    expect(JSON.parse(unknown.body).error).toBe("UnknownProject");

    const nowhere = await read(router, "/api/p/tiny-cli/no-such-route");
    expect(nowhere.status).toBe(404);
    expect(JSON.parse(nowhere.body)).toEqual({ error: "not found" });

    const noLoop = await read(router, "/api/p/tiny-cli/loops/nobody");
    expect(noLoop.status).toBe(404);

    const wrongMethod = await read(router, "/api/p/tiny-cli/loops", { method: "POST" });
    expect(wrongMethod.status).toBe(405);
  });

  it("leaves the selected project out of the switcher's health", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    const all = JSON.parse((await read(router, "/api/projects/health")).body);
    expect(all.projects.map((project: { project: string }) => project.project)).toEqual(["tiny-cli"]);
    const selected = JSON.parse((await read(router, "/api/projects/health?selected=tiny-cli")).body);
    expect(selected).toEqual({ selected: "tiny-cli", projects: [] });
  });

  it("starts fresh over a stored world from the future or past the age cap", async () => {
    const time = clock(T0 + 10 * 60 * SECOND);
    const fresh = await panel(createDemoRouter({ now: time.now, store: memoryStore() }));
    for (const origin of [time.now() + 60 * SECOND, time.now() - DEMO_MAX_AGE_MS - SECOND, 0]) {
      const store = memoryStore(JSON.stringify({ seed: 1, origin }));
      const router = createDemoRouter({ now: time.now, store });
      expect(await panel(router)).toEqual(fresh);
      expect(JSON.parse(store.value!).origin).toBe(time.now());
    }
  });

  it("starts afresh when a tab stays open past the age cap", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + DEMO_MAX_AGE_MS + SECOND);
    await read(router, "/api/p/tiny-cli/loops");
    expect(JSON.parse(store.value!).origin).toBe(T0 + DEMO_MAX_AGE_MS + SECOND);
  });

  it("answers a malformed escape with a 404, not a rejected request", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    expect((await read(router, "/api/p/tiny-cli/loops/%E0%A4/control")).status).toBe(404);
    expect((await read(router, "/api/p/%E0%A4/loops")).status).toBe(404);
  });
});
