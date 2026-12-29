/**
 * The demo's "mark notifications read" (#105) driven as the operator page
 * drives it: the mark sent with the newest alert's time, read back through
 * both feeds the page polls. The clock is injected and moved by hand — never
 * slept on — and the visitor's storage is an in-memory store, so a second
 * router over it is a reload.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkReadResult, NotificationFeed, NotificationsView, UnreadAlertsView } from "../contracts";
import { createDemoRouter, DEMO_MAX_EDITS, type DemoStore } from "./router";

/** Raw feed lines the next reads of `kitchen-sink` add to `ada`'s own: its gallery is fixed, so a test raises an alert here. */
const raised = vi.hoisted(() => ({ lines: null as ((nowMs: number) => string) | null }));
vi.mock("./showcase", async (importOriginal) => {
  const real = await importOriginal<typeof import("./showcase")>();
  return {
    ...real,
    showcaseFacts: (nowMs: number) => {
      const facts = real.showcaseFacts(nowMs);
      return raised.lines === null ? facts : { ...facts, notifications: { ...facts.notifications, ada: `${facts.notifications.ada}\n${raised.lines(nowMs)}\n` } };
    },
  };
});
afterEach(() => {
  raised.lines = null;
});

const BASE = "http://demo.local";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Real ms per simulated hour at the default speed (ten simulated ms per real ms). */
const SIM_HOUR = 6 * MINUTE;
const PROJECT = "pocket";
const MARK = `/api/p/${PROJECT}/notifications/read`;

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

const feeds = (router: Router): Promise<NotificationsView> => get<NotificationsView>(router, `/api/p/${PROJECT}/notifications`);
const feedOf = async (router: Router, loop: string): Promise<NotificationFeed> => (await feeds(router)).loops.find((feed) => feed.loop === loop)!;
const loopFeed = (router: Router, loop: string): Promise<NotificationFeed> => get<NotificationFeed>(router, `/api/p/${PROJECT}/loops/${loop}/notifications`);

/** Moves the clock until `seen` holds, at most `untilMs` real ms on; bounded by the clock, never by a wait. */
async function until(time: { step: (ms: number) => void }, untilMs: number, seen: () => Promise<boolean>, step = 30 * SECOND): Promise<void> {
  for (let moved = 0; moved <= untilMs; moved += step) {
    if (await seen()) return;
    time.step(step);
  }
  throw new Error(`not seen within ${untilMs} real ms`);
}

/** A router over a fresh store, moved on until two of the project's loops have raised alerts. */
async function withAlerts() {
  const time = clock();
  const store = memoryStore();
  const router = createDemoRouter({ now: time.now, store });
  await until(time, 48 * SIM_HOUR, async () => (await feeds(router)).loops.filter((feed) => feed.unread > 0).length >= 2);
  const [marked, other] = (await feeds(router)).loops.filter((feed) => feed.unread > 0);
  return { time, store, router, marked: marked!, other: other! };
}

describe("the demo's mark notifications read", () => {
  it("counts the unread alerts as the feeds do, before a mark and after it", async () => {
    const { router, marked } = await withAlerts();
    const count = () => get<UnreadAlertsView>(router, `/api/p/${PROJECT}/notifications/unread`);
    const before = await feeds(router);
    expect(before.unread).toBeGreaterThan(0);
    expect(await count()).toEqual({ unread: before.unread });
    await post(router, MARK, { loop: marked.loop, through: marked.notifications[0]!.at });
    const { unread } = await feeds(router);
    expect(unread).toBeLessThan(before.unread);
    expect(await count()).toEqual({ unread });
  });

  it("marks one loop's alerts read in both feeds, and leaves the other loops unread", async () => {
    const { router, marked, other } = await withAlerts();
    const through = marked.notifications[0]!.at;
    const answer = await post<MarkReadResult>(router, MARK, { loop: marked.loop, through });
    expect(answer).toEqual({ status: 200, body: { loop: marked.loop, readThrough: through, recorded: true, why: null } });

    const after = await feedOf(router, marked.loop);
    expect(after.unread).toBe(0);
    expect(after.readThrough).not.toBeNull();
    expect(after.notifications.every((entry) => entry.read)).toBe(true);
    const single = await loopFeed(router, marked.loop);
    expect(single.unread).toBe(0);
    expect(single.readThrough).toBe(after.readThrough);

    const untouched = await feedOf(router, other.loop);
    expect(untouched.unread).toBe(other.unread);
    expect(untouched.readThrough).toBeNull();
  });

  it("keeps the mark across a reload and the clock moving, and alerts raised after it are unread", async () => {
    const { time, store, router, marked } = await withAlerts();
    const covered = marked.notifications.length;
    await post(router, MARK, { loop: marked.loop, through: marked.notifications[0]!.at });

    // A second router over the same store is the visitor coming back.
    const reloaded = createDemoRouter({ now: time.now, store });
    expect((await feedOf(reloaded, marked.loop)).unread).toBe(0);

    // An odd step, so the read lands off the whole second the mark was sent at.
    await until(time, 96 * SIM_HOUR, async () => (await feedOf(reloaded, marked.loop)).notifications.length > covered, 7 * SECOND + 3);
    const later = await feedOf(reloaded, marked.loop);
    const fresh = later.notifications.length - covered;
    expect(later.unread).toBe(fresh);
    // The alerts the mark covered still read as read, however far the clock moved.
    expect(later.notifications.filter((entry) => entry.read)).toHaveLength(covered);
    expect((await loopFeed(reloaded, marked.loop)).unread).toBe(fresh);
  });

  it("keeps the furthest mark when a later one reaches less far", async () => {
    const { router, marked } = await withAlerts();
    const newest = marked.notifications[0]!.at;
    await post(router, MARK, { loop: marked.loop, through: newest });
    const saved = await feedOf(router, marked.loop);
    const back = await post<MarkReadResult>(router, MARK, { loop: marked.loop, through: new Date(Date.parse(newest) - 60 * MINUTE).toISOString() });
    expect(back.body).toMatchObject({ loop: marked.loop, recorded: true, why: null });
    expect(back.body.readThrough).toBe(saved.readThrough);
    expect((await feedOf(router, marked.loop)).unread).toBe(0);
  });

  it("refuses a bad body and an unknown loop, and keeps nothing", async () => {
    const { store, router, marked } = await withAlerts();
    const before = store.value;
    for (const body of [{ through: marked.notifications[0]!.at }, { loop: marked.loop }, { loop: marked.loop, through: "not a time" }, "nope"]) {
      const answer = await post<{ error: string }>(router, MARK, body);
      expect(answer.status, JSON.stringify(body)).toBe(400);
    }
    const unknown = await post<{ error: string; message: string }>(router, MARK, { loop: "nobody", through: marked.notifications[0]!.at });
    expect(unknown).toEqual({ status: 404, body: { error: "UnknownLoop", message: "no loop 'nobody' in the roster" } });
    expect(store.value).toBe(before);
    expect((await feedOf(router, marked.loop)).unread).toBe(marked.unread);
  });

  it("keeps one entry per loop as its mark moves on, and still moves it with the log full", async () => {
    const { time, store, router, marked } = await withAlerts();
    const markEdits = (): { kind: string; loop: string }[] =>
      (JSON.parse(store.value!) as { edits: { kind: string; loop: string }[] }).edits.filter((edit) => edit.kind === "mark-read");
    await post(router, MARK, { loop: marked.loop, through: marked.notifications[0]!.at });
    const covered = (await feedOf(router, marked.loop)).notifications.length;
    await until(time, 96 * SIM_HOUR, async () => (await feedOf(router, marked.loop)).notifications.length > covered);
    const newer = await feedOf(router, marked.loop);
    expect(newer.unread).toBeGreaterThan(0);
    expect((await post<MarkReadResult>(router, MARK, { loop: marked.loop, through: newer.notifications[0]!.at })).body.recorded).toBe(true);
    expect(markEdits().filter((edit) => edit.loop === marked.loop)).toHaveLength(1);
    expect((await feedOf(router, marked.loop)).unread).toBe(0);

    // A log filled by other edits still takes the move: it replaces, it does not add.
    const stored = JSON.parse(store.value!) as { edits: { at: number }[] };
    const last = stored.edits.at(-1)!.at;
    const filler = Array.from({ length: DEMO_MAX_EDITS - stored.edits.length }, (_, at) => ({ kind: "mark-read", at: last, project: "acme-shop", loop: `x${at}`, through: at }));
    store.value = JSON.stringify({ ...stored, edits: [...stored.edits, ...filler] });
    const full = createDemoRouter({ now: time.now, store });
    const seen = (await feedOf(full, marked.loop)).notifications.length;
    await until(time, 96 * SIM_HOUR, async () => (await feedOf(full, marked.loop)).notifications.length > seen);
    const latest = await feedOf(full, marked.loop);
    expect((await post<MarkReadResult>(full, MARK, { loop: marked.loop, through: latest.notifications[0]!.at })).body).toMatchObject({ recorded: true, why: null });
    expect((await feedOf(full, marked.loop)).unread).toBe(0);
    expect(JSON.parse(store.value!).edits).toHaveLength(DEMO_MAX_EDITS);
  });

  it("is cleared by Reset", async () => {
    const { router, marked } = await withAlerts();
    await post(router, MARK, { loop: marked.loop, through: marked.notifications[0]!.at });
    await post(router, "/api/demo/reset", {});
    expect((await feeds(router)).loops.every((feed) => feed.readThrough === null)).toBe(true);
  });
});

/**
 * `kitchen-sink` and `night-batch` stamp their alerts a fixed age before each
 * read, so nothing in them ages: a mark kept on the moving clock fell behind
 * the newest alert of every loop (#1077).
 */
describe.each(["kitchen-sink", "night-batch"])("the demo's mark notifications read on %s, whose alerts keep their age", (project) => {
  const path = `/api/p/${project}/notifications`;
  const view = (router: Router): Promise<NotificationsView> => get<NotificationsView>(router, path);
  const mark = (router: Router, loop: string, through: string) => post<MarkReadResult>(router, `${path}/read`, { loop, through });

  async function open() {
    const time = clock();
    const store = memoryStore();
    const router = createDemoRouter({ now: time.now, store });
    const before = await view(router);
    expect(before.unread).toBeGreaterThan(0);
    // The visitor reads the page before the tap.
    time.step(3 * SECOND + 7);
    return { time, store, router, before };
  }

  it("keeps every alert read once all are marked, over later refreshes and a reload, until Reset", async () => {
    const { time, store, router, before } = await open();
    for (const feed of before.loops.filter((entry) => entry.unread > 0)) {
      expect((await mark(router, feed.loop, feed.notifications[0]!.at)).body).toMatchObject({ recorded: true, why: null });
    }
    for (const step of [0, 1, 5 * SECOND, 7 * MINUTE + 3, 3 * 60 * MINUTE]) {
      time.step(step);
      expect((await view(router)).unread, `${step} ms on`).toBe(0);
      expect((await view(createDemoRouter({ now: time.now, store }))).unread, `reloaded, ${step} ms on`).toBe(0);
    }
    await post(router, "/api/demo/reset", {});
    expect((await view(router)).unread).toBe(before.unread);
  });

  it("leaves the other loops' alerts unread when one loop is marked", async () => {
    const { time, router, before } = await open();
    const marked = before.loops.find((feed) => feed.unread > 0)!;
    await mark(router, marked.loop, marked.notifications[0]!.at);
    time.step(7 * MINUTE + 3);
    for (const feed of (await view(router)).loops) {
      const was = before.loops.find((entry) => entry.loop === feed.loop)!;
      expect(feed.unread, feed.loop).toBe(feed.loop === marked.loop ? 0 : was.unread);
    }
  });

  it("keeps an alert newer than the mark unread, whichever read the page took the mark from", async () => {
    for (const reloaded of [false, true]) {
      const { time, store, router, before } = await open();
      const feed = before.loops.find((entry) => new Set(entry.notifications.map((alert) => alert.at)).size > 1)!;
      const older = feed.notifications.find((alert) => alert.at !== feed.notifications[0]!.at)!;
      const newer = feed.notifications.filter((alert) => alert.at > older.at).length;
      // A router that never served the page the stamp came from dates it by the clock alone.
      const at = reloaded ? createDemoRouter({ now: time.now, store }) : router;
      await mark(at, feed.loop, older.at);
      for (const step of [0, 7 * MINUTE + 3]) {
        time.step(step);
        const now = (await view(at)).loops.find((entry) => entry.loop === feed.loop)!;
        expect(now.unread, `reloaded: ${reloaded}, ${step} ms on`).toBe(newer);
        expect(now.notifications.slice(0, newer).every((alert) => !alert.read)).toBe(true);
      }
    }
  });
});

it("shows an alert raised in kitchen-sink after the mark as unread (#1077)", async () => {
  const time = clock();
  const router = createDemoRouter({ now: time.now, store: memoryStore() });
  const path = "/api/p/kitchen-sink/notifications";
  const ada = async (): Promise<NotificationFeed> => (await get<NotificationsView>(router, path)).loops.find((feed) => feed.loop === "ada")!;
  const before = await ada();
  await post(router, `${path}/read`, { loop: "ada", through: before.notifications[0]!.at });
  expect((await ada()).unread).toBe(0);

  raised.lines = (nowMs) => JSON.stringify({ event: "raised", id: "raised-later", at: new Date(nowMs - SECOND).toISOString(), kind: "gate-failure", subject: "Raised later", body: "", priority: "high" });
  for (const step of [0, 5 * SECOND, 7 * MINUTE + 3]) {
    time.step(step);
    const after = await ada();
    expect(after.notifications).toHaveLength(before.notifications.length + 1);
    expect(after.notifications.filter((alert) => !alert.read).map((alert) => alert.id), `${step} ms on`).toEqual(["raised-later"]);
  }
});
