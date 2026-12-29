// @vitest-environment node
import { describe, expect, it } from "vitest";

import { createControlsFallback } from "./loop-control";
import { createQueryReads, type ReadClock } from "./query-reads";
import { POLL_MS } from "./reads";
import { bindUnreadAlerts, NO_UNREAD } from "./unread-alerts";

const COUNT = "/api/p/sf/notifications/unread";
const FEED = "/api/p/sf/notifications?offset=0&limit=15";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const NOT_FOUND = () => json({ error: "not found" }, 404);

/** Enough microtask turns for a read to settle through the Query layer. */
async function flush() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** A store over a server that `answer` stands for, and the polls it has armed. */
function setup() {
  let now = Date.parse("2026-12-28T12:00:00.000Z");
  const timers = new Map<number, { due: number; fn: () => void }>();
  let nextId = 1;
  const clock: ReadClock = {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(nextId, { due: now + ms, fn });
      return nextId++;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
  };
  const server = { answer: (_url: string): Response | Promise<Response> => json({ unread: 3 }) };
  const asked: string[] = [];
  const store = createQueryReads({
    clock,
    fetch: async (url) => {
      asked.push(url);
      return server.answer(url);
    },
  });
  const fallback = createControlsFallback();
  const bind = () => bindUnreadAlerts(() => store, "sf", fallback);
  /** Every request since the last look. */
  const requests = () => asked.splice(0);
  const poll = async () => {
    now += POLL_MS;
    // A poll that fires arms no timer before it settles, so none is added while this goes round.
    for (const [id, timer] of timers) {
      if (timer.due > now) continue;
      timers.delete(id);
      timer.fn();
    }
    await flush();
  };
  return { store, server, bind, requests, poll };
}

describe("the unread count", () => {
  it("asks for the number alone, once however many draw it, and follows it", async () => {
    const { store, server, bind, requests, poll } = setup();
    const [bar, sidebar] = [bind(), bind()];
    let heard = 0;
    bar.subscribe(() => heard++);
    sidebar.subscribe(() => {});
    expect(bar.getSnapshot()).toBeNull();
    await flush();
    expect([bar.getSnapshot(), sidebar.getSnapshot()]).toEqual([3, 3]);
    expect(requests()).toEqual([COUNT]);

    server.answer = () => json({ unread: 4 });
    await poll();
    expect(bar.getSnapshot()).toBe(4);
    // Alerts marked read: `useUnreadRefresh` refreshes this URL.
    server.answer = () => json({ unread: 0 });
    store.refresh(COUNT);
    await flush();
    expect(bar.getSnapshot()).toBe(0);
    expect(requests()).toEqual([COUNT, COUNT]);
    expect(heard).toBeGreaterThan(0);
  });

  it("keeps the last number while the server cannot be reached or fails, and asks on", async () => {
    const { server, bind, requests, poll } = setup();
    const bar = bind();
    bar.subscribe(() => {});
    await flush();
    for (const broken of [() => Promise.reject(new Error("the connection dropped")), () => new Response('{"unr'), () => json({ error: "x" }, 500), () => json({ error: "NoSnapshot" }, 503)]) {
      server.answer = broken;
      await poll();
      expect(bar.getSnapshot()).toBe(3);
    }
    expect(requests()).toEqual(Array(5).fill(COUNT));
    server.answer = () => json({ unread: 7 });
    await poll();
    expect(bar.getSnapshot()).toBe(7);
  });

  it("reads the feeds where the server has no count, for the rest of the session", async () => {
    const { server, bind, requests, poll } = setup();
    server.answer = (url) => (url === COUNT ? NOT_FOUND() : json({ loops: [], recent: [], unread: 5 }));
    const bar = bind();
    const stop = bar.subscribe(() => {});
    await flush();
    expect(bar.getSnapshot()).toBe(5);
    expect(requests()).toEqual([COUNT, FEED]);
    await poll();
    stop();
    const next = bind();
    next.subscribe(() => {});
    await flush();
    expect(next.getSnapshot()).toBe(5);
    expect(requests()).toEqual([FEED]);
  });

  it("keeps the number while it changes to the feeds, on a server put back to an older one", async () => {
    const { server, bind, poll } = setup();
    const bar = bind();
    const seen: (number | null)[] = [];
    bar.subscribe(() => seen.push(bar.getSnapshot()));
    await flush();
    let land = (_response: Response): void => {};
    server.answer = (url) => (url === COUNT ? NOT_FOUND() : new Promise((resolve) => (land = resolve)));
    await poll();
    expect(bar.getSnapshot()).toBe(3);
    land(json({ unread: 2 }));
    await flush();
    expect(bar.getSnapshot()).toBe(2);
    expect(seen).not.toContain(null);
  });

  it("stops asking when nothing draws it, and asks nothing where it is not wanted", async () => {
    const { bind, requests, poll } = setup();
    bind().subscribe(() => {})();
    await flush();
    requests();
    await poll();
    NO_UNREAD.subscribe(() => {})();
    expect(NO_UNREAD.getSnapshot()).toBeNull();
    expect(requests()).toEqual([]);
  });
});
