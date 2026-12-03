/**
 * The demo's clock (#100) driven as the browser drives it: paused, resumed
 * and re-sped through `DEMO_CLOCK_PATH`, with the real clock injected and
 * moved by hand (never slept on) and an in-memory store standing in for the
 * visitor's storage.
 */
import { describe, expect, it } from "vitest";
import { createDemoRouter, DEMO_CLOCK_PATH, DEMO_MAX_AGE_MS, DEMO_MAX_SIM_MS, DEMO_RESET_PATH, type DemoStore } from "./router";
import { DEMO_SPEED } from "./world";

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

type Router = (request: Request) => Promise<Response>;
interface ClockView {
  speed: number;
  paused: boolean;
  elapsedMs: number;
}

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

const read = async (router: Router, path: string, init?: RequestInit) => {
  const response = await router(new Request(`${BASE}${path}`, init));
  return { status: response.status, allow: response.headers.get("allow"), body: await response.text() };
};

const getClock = async (router: Router): Promise<ClockView> => JSON.parse((await read(router, DEMO_CLOCK_PATH)).body) as ClockView;

const setClock = (router: Router, body: unknown) => read(router, DEMO_CLOCK_PATH, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

const VIEWS = ["/api/p/tiny-cli/dashboard", "/api/p/tiny-cli/loops", "/api/p/legacy-portal/dashboard", "/api/projects/health", "/api/p/acme-shop/notifications"];

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * A view with every ISO stamp replaced by its age at `nowMs`. The demo stamps
 * a simulated instant as `now - (elapsed - simMs)`, so a stamp moves with the
 * real clock even while the world stands still; its age is what the page
 * shows, and what a paused world must keep.
 */
function aged(value: unknown, nowMs: number): unknown {
  if (typeof value === "string" && ISO.test(value)) return { ageMs: nowMs - Date.parse(value) };
  if (Array.isArray(value)) return value.map((entry) => aged(entry, nowMs));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, aged(entry, nowMs)]));
  return value;
}

/** Every view as the page reads it at the clock's current instant, ages in place of stamps. */
const world = async (router: Router, nowMs: number): Promise<unknown[]> => {
  const views: unknown[] = [];
  for (const path of VIEWS) views.push(aged(JSON.parse((await read(router, path)).body), nowMs));
  return views;
};

describe("the demo clock", () => {
  it("runs at the default speed from the world's start", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    expect(await getClock(router)).toEqual({ speed: DEMO_SPEED, paused: false, elapsedMs: 0 });
    time.set(T0 + 7 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: 10, paused: false, elapsedMs: 10 * 7 * MINUTE });
  });

  it("refuses any other method with a 405 naming GET and POST", async () => {
    const router = createDemoRouter({ now: clock().now, store: memoryStore() });
    const answer = await read(router, DEMO_CLOCK_PATH, { method: "DELETE" });
    expect(answer.status).toBe(405);
    expect(answer.allow).toBe("GET, POST");
  });

  it("re-speeds from the instant of the change, keeping the time already lived", async () => {
    const time = clock();
    const fast = createDemoRouter({ now: time.now, store: memoryStore() });
    const slow = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + 2 * MINUTE);
    const changed = await setClock(fast, { speed: 60 });
    expect(changed.status).toBe(200);
    expect(JSON.parse(changed.body)).toEqual({ speed: 60, paused: false, elapsedMs: 10 * 2 * MINUTE });
    expect((await setClock(slow, { speed: 1 })).status).toBe(200);

    time.set(T0 + 5 * MINUTE);
    expect(await getClock(fast)).toEqual({ speed: 60, paused: false, elapsedMs: 10 * 2 * MINUTE + 60 * 3 * MINUTE });
    expect(await getClock(slow)).toEqual({ speed: 1, paused: false, elapsedMs: 10 * 2 * MINUTE + 3 * MINUTE });
    expect((await read(fast, "/api/p/tiny-cli/dashboard")).body, "the 60x world is further along").not.toBe((await read(slow, "/api/p/tiny-cli/dashboard")).body);
  });

  it("refuses a body that is not exactly a change, and leaves the clock alone", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + MINUTE);
    const before = await getClock(router);
    const saved = store.value;
    for (const bad of [{ speed: 0 }, { speed: 61 }, { speed: 2.5 }, { speed: "10" }, {}, { paused: "yes" }, { speed: 20, extra: 1 }, [], null, "not json", ""]) {
      const answer = await setClock(router, bad);
      expect(answer.status, JSON.stringify(bad)).toBe(400);
      expect(JSON.parse(answer.body).error, JSON.stringify(bad)).toBe("InvalidClock");
      expect(await getClock(router), JSON.stringify(bad)).toEqual(before);
      expect(store.value, JSON.stringify(bad)).toBe(saved);
    }
  });

  it("stops all change while paused, and resumes without a jump", async () => {
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + 10 * MINUTE);
    expect(JSON.parse((await setClock(router, { paused: true })).body)).toEqual({ speed: 10, paused: true, elapsedMs: 100 * MINUTE });
    const frozen = await world(router, time.now());

    // Half an hour of real time on: no stamp's age, phase, ticket or count has moved.
    // (The bodies are not byte-identical: each stamp is written against the real clock.)
    time.set(T0 + 40 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: 10, paused: true, elapsedMs: 100 * MINUTE });
    expect(await world(router, time.now())).toEqual(frozen);

    expect(JSON.parse((await setClock(router, { paused: false })).body)).toEqual({ speed: 10, paused: false, elapsedMs: 100 * MINUTE });
    time.set(T0 + 41 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: 10, paused: false, elapsedMs: 110 * MINUTE });
  });

  it("restores the clock and the world it ran from the store", async () => {
    const time = clock();
    const store = memoryStore();
    const first = createDemoRouter({ now: time.now, store });
    time.set(T0 + 3 * MINUTE);
    await setClock(first, { speed: 45 });
    time.set(T0 + 4 * MINUTE);
    await setClock(first, { paused: true });

    time.set(T0 + 9 * MINUTE);
    const second = createDemoRouter({ now: time.now, store });
    const expected = { speed: 45, paused: true, elapsedMs: 10 * 3 * MINUTE + 45 * MINUTE };
    expect(await getClock(second)).toEqual(expected);
    expect(await getClock(first)).toEqual(expected);
    for (const path of VIEWS) expect((await read(second, path)).body, path).toBe((await read(first, path)).body);
  });

  it("restores a stored world from before the clock, or with a malformed one, on the default clock", async () => {
    // The world as a router started at T0 shows it six minutes on, its clock never touched.
    const time = clock();
    const reference = createDemoRouter({ now: time.now, store: memoryStore() });
    time.set(T0 + 6 * MINUTE);
    const at = (router: Router) => read(router, "/api/p/tiny-cli/dashboard");
    const plain = (await at(reference)).body;

    // No clock at all (a store from before it), then clocks no world could hold.
    const malformed = [
      undefined,
      null,
      "fast",
      { speed: 61, paused: false, anchorReal: T0, anchorSim: 0 },
      { speed: 1.5, paused: false, anchorReal: T0, anchorSim: 0 },
      { speed: 20, paused: "no", anchorReal: T0, anchorSim: 0 },
      { speed: 20, paused: false, anchorReal: T0 - 1, anchorSim: 0 },
      { speed: 20, paused: false, anchorReal: T0, anchorSim: -1 },
      { speed: 20, paused: false, anchorReal: T0, anchorSim: null },
    ];
    for (const stored of malformed) {
      const store = memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: [], edits: [], clock: stored }));
      const router = createDemoRouter({ now: time.now, store });
      expect(await getClock(router), JSON.stringify(stored)).toEqual({ speed: DEMO_SPEED, paused: false, elapsedMs: 10 * 6 * MINUTE });
      expect((await at(router)).body, JSON.stringify(stored)).toBe(plain);
      expect(JSON.parse(store.value!).origin, "the stored world was kept").toBe(T0);
    }
  });

  it("answers the clock routes over a throwing store, and the world still renders", async () => {
    const time = clock();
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
    time.set(T0 + MINUTE);
    expect((await read(router, DEMO_CLOCK_PATH)).status).toBe(200);
    const paused = await setClock(router, { speed: 30, paused: true });
    expect(paused.status).toBe(200);
    expect(JSON.parse(paused.body)).toEqual({ speed: 30, paused: true, elapsedMs: 10 * MINUTE });
    expect((await read(router, "/api/p/tiny-cli/dashboard")).status).toBe(200);
  });

  it("keeps a pause the storage would not save: a full store reads but refuses writes", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    const saved = store.value;
    store.save = () => {
      throw new Error("storage full");
    };
    time.set(T0 + 2 * MINUTE);
    expect(JSON.parse((await setClock(router, { paused: true })).body)).toEqual({ speed: 10, paused: true, elapsedMs: 20 * MINUTE });
    expect(store.value, "nothing was written").toBe(saved);

    // The next polls reload the older stored clock, and the pause still stands.
    time.set(T0 + 7 * MINUTE);
    await read(router, "/api/p/tiny-cli/dashboard");
    expect(await getClock(router)).toEqual({ speed: 10, paused: true, elapsedMs: 20 * MINUTE });
  });

  it("lets another tab's later clock change win over this tab's", async () => {
    const time = clock();
    const store = memoryStore();
    const tabA = createDemoRouter({ now: time.now, store });
    const tabB = createDemoRouter({ now: time.now, store });
    time.set(T0 + MINUTE);
    await setClock(tabA, { speed: 2 });
    time.set(T0 + 2 * MINUTE);
    await setClock(tabB, { paused: true });
    time.set(T0 + 3 * MINUTE);
    const expected = { speed: 2, paused: true, elapsedMs: 10 * MINUTE + 2 * MINUTE };
    expect(await getClock(tabA)).toEqual(expected);
    expect(await getClock(tabB)).toEqual(expected);
  });

  it("holds a stored anchor past now at now, keeping a pause rather than dropping it", async () => {
    // Another tab saved after this request read the clock, or the system clock was set back.
    const time = clock(T0 + 6 * MINUTE);
    const stored = { speed: 20, paused: true, anchorReal: T0 + 60 * MINUTE, anchorSim: 7 * MINUTE };
    const store = memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: [], edits: [], clock: stored }));
    const router = createDemoRouter({ now: time.now, store });
    expect(await getClock(router)).toEqual({ speed: 20, paused: true, elapsedMs: 7 * MINUTE });
    time.set(T0 + 9 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: 20, paused: true, elapsedMs: 7 * MINUTE });
  });

  it("marks an alert read while paused, however long after the poll the click comes", async () => {
    type Feed = { loop: string; unread: number; notifications: { at: string }[] };
    const feeds = async (router: Router): Promise<Feed[]> =>
      (JSON.parse((await read(router, "/api/p/pocket/notifications")).body) as { loops: Feed[] }).loops;
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    // Run until some loop has an unread alert, then pause.
    let feed: Feed | undefined;
    for (let step = 1; step <= 480 && feed === undefined; step += 1) {
      time.set(T0 + step * 30 * SECOND);
      feed = (await feeds(router)).find((entry) => entry.unread > 0);
    }
    expect(feed, "an alert within four real hours").toBeDefined();
    await setClock(router, { paused: true });
    // The page polls, and the visitor clicks Mark read a while later.
    time.set(time.now() + 20 * SECOND);
    const polled = (await feeds(router)).find((entry) => entry.loop === feed!.loop)!;
    time.set(time.now() + 45 * SECOND);
    const answer = await read(router, "/api/p/pocket/notifications/read", {
      method: "POST",
      body: JSON.stringify({ loop: polled.loop, through: polled.notifications[0]!.at }),
    });
    expect(answer.status).toBe(200);
    expect((await feeds(router)).find((entry) => entry.loop === polled.loop)!.unread).toBe(0);
  });

  it("marks only up to the alert named while paused, however long the pause before the poll", async () => {
    type Feed = { loop: string; unread: number; notifications: { at: string }[] };
    const feeds = async (router: Router): Promise<Feed[]> =>
      (JSON.parse((await read(router, "/api/p/pocket/notifications")).body) as { loops: Feed[] }).loops;
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    await setClock(router, { speed: 60 });
    // Run until some loop has two unread alerts, then pause.
    let feed: Feed | undefined;
    for (let step = 1; step <= 480 && feed === undefined; step += 1) {
      time.set(T0 + step * 30 * SECOND);
      feed = (await feeds(router)).find((entry) => entry.unread >= 2);
    }
    expect(feed, "two alerts within four real hours").toBeDefined();
    await setClock(router, { paused: true });
    // The page polls long after the pause, and the visitor marks the older alert only.
    time.set(time.now() + 18 * 60 * MINUTE);
    const polled = (await feeds(router)).find((entry) => entry.loop === feed!.loop)!;
    time.set(time.now() + 45 * SECOND);
    const answer = await read(router, "/api/p/pocket/notifications/read", {
      method: "POST",
      body: JSON.stringify({ loop: polled.loop, through: polled.notifications[1]!.at }),
    });
    expect(answer.status).toBe(200);
    expect((await feeds(router)).find((entry) => entry.loop === polled.loop)!.unread, "the newer alert stays unread").toBe(1);
  });

  it("marks the newest alert read while paused, however long after the poll the click comes", async () => {
    type Feed = { loop: string; unread: number; notifications: { at: string }[] };
    const feeds = async (router: Router): Promise<Feed[]> =>
      (JSON.parse((await read(router, "/api/p/pocket/notifications")).body) as { loops: Feed[] }).loops;
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    await setClock(router, { speed: 60 });
    let feed: Feed | undefined;
    for (let step = 1; step <= 480 && feed === undefined; step += 1) {
      time.set(T0 + step * 30 * SECOND);
      feed = (await feeds(router)).find((entry) => entry.unread >= 2);
    }
    expect(feed, "two alerts within four real hours").toBeDefined();
    await setClock(router, { paused: true });
    time.set(time.now() + 5 * MINUTE);
    const polled = (await feeds(router)).find((entry) => entry.loop === feed!.loop)!;
    // The click comes longer after the poll than the gap between the two alerts.
    const gap = Date.parse(polled.notifications[0]!.at) - Date.parse(polled.notifications[1]!.at);
    time.set(time.now() + gap + 10 * MINUTE);
    const answer = await read(router, "/api/p/pocket/notifications/read", {
      method: "POST",
      body: JSON.stringify({ loop: polled.loop, through: polled.notifications[0]!.at }),
    });
    expect(answer.status).toBe(200);
    expect((await feeds(router)).find((entry) => entry.loop === polled.loop)!.unread).toBe(0);
  });

  it("marks an alert read in a world stopped at the simulated cap", async () => {
    type Feed = { loop: string; unread: number; notifications: { at: string }[] };
    const feeds = async (router: Router): Promise<Feed[]> =>
      (JSON.parse((await read(router, "/api/p/pocket/notifications")).body) as { loops: Feed[] }).loops;
    const time = clock();
    const router = createDemoRouter({ now: time.now, store: memoryStore() });
    await setClock(router, { speed: 60 });
    time.set(T0 + Math.ceil(DEMO_MAX_SIM_MS / 60) + 10 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: 60, paused: true, elapsedMs: DEMO_MAX_SIM_MS });
    const polled = (await feeds(router)).find((entry) => entry.unread > 0);
    expect(polled, "an unread alert at the cap").toBeDefined();
    time.set(time.now() + 30 * MINUTE);
    const answer = await read(router, "/api/p/pocket/notifications/read", {
      method: "POST",
      body: JSON.stringify({ loop: polled!.loop, through: polled!.notifications[0]!.at }),
    });
    expect(answer.status).toBe(200);
    expect((await feeds(router)).find((entry) => entry.loop === polled!.loop)!.unread).toBe(0);
  });

  it("resets to the default clock, running", async () => {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    time.set(T0 + 2 * MINUTE);
    await setClock(router, { speed: 60, paused: true });
    time.set(T0 + 3 * MINUTE);
    expect((await read(router, DEMO_RESET_PATH, { method: "POST" })).status).toBe(200);
    expect(await getClock(router)).toEqual({ speed: DEMO_SPEED, paused: false, elapsedMs: 0 });
    time.set(T0 + 4 * MINUTE);
    expect(await getClock(router)).toEqual({ speed: DEMO_SPEED, paused: false, elapsedMs: 10 * MINUTE });
    expect(JSON.parse(store.value!).clock, "the default clock is not stored").toBeUndefined();
  });

  it("stands still at the simulated cap, keeping the world a refresh finds", async () => {
    expect(DEMO_MAX_SIM_MS).toBe(DEMO_MAX_AGE_MS * DEMO_SPEED);
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    await setClock(router, { speed: 60 });
    // Inside the real cap, but past the simulated one at 60x.
    const past = T0 + Math.ceil(DEMO_MAX_SIM_MS / 60) + SECOND;
    expect(past - T0).toBeLessThan(DEMO_MAX_AGE_MS);
    time.set(past);
    const capped = { speed: 60, paused: true, elapsedMs: DEMO_MAX_SIM_MS };

    // A visit over the stored world keeps it, stopped at the cap.
    const visitor = createDemoRouter({ now: time.now, store: memoryStore(store.value) });
    expect(await getClock(visitor)).toEqual(capped);
    // And so does the tab left open, however long after.
    expect(await getClock(router)).toEqual(capped);
    time.set(past + 30 * MINUTE);
    expect(await getClock(router)).toEqual(capped);
    expect(JSON.parse(store.value!).origin).toBe(T0);
  });

  it("lands a clock change whose body arrives after another tab's reset on the reset world", async () => {
    const time = clock();
    const store = memoryStore();
    const tabA = createDemoRouter({ now: time.now, store });
    const tabB = createDemoRouter({ now: time.now, store });
    time.set(T0 + 5 * MINUTE);
    let send: (text: string) => void = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (text) => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
      },
    });
    const pending = tabA(new Request(`${BASE}${DEMO_CLOCK_PATH}`, { method: "POST", body, duplex: "half" } as RequestInit));
    // Tab B resets while tab A still waits on its body.
    time.set(T0 + 6 * MINUTE);
    expect((await read(tabB, DEMO_RESET_PATH, { method: "POST" })).status).toBe(200);
    send(JSON.stringify({ speed: 60 }));
    expect(JSON.parse(await (await pending).text())).toEqual({ speed: 60, paused: false, elapsedMs: 0 });
    expect(JSON.parse(store.value!).origin, "the reset stands").toBe(T0 + 6 * MINUTE);
    time.set(T0 + 7 * MINUTE);
    expect(await getClock(tabB)).toEqual({ speed: 60, paused: false, elapsedMs: 60 * MINUTE });
  });
});
