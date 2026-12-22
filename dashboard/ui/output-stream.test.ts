// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { LiveSource } from "./live-stream";
import { initialOutput, reduceOutput, type Connection } from "./output-model";
import { followOutput } from "./output-stream";

const URL = "/api/loops/ralph/output";

/** An EventSource the test drives by hand. */
class FakeSource implements LiveSource {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closed = false;
  private readonly unavailable: ((event: unknown) => void)[] = [];
  addEventListener(_type: "unavailable", listener: (event: unknown) => void): void {
    this.unavailable.push(listener);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  append(text: string): void {
    this.onmessage?.({ data: JSON.stringify({ kind: "append", text }) });
  }
  /** A dropped connection: the browser is already retrying. */
  dropped(): void {
    this.readyState = 0;
    this.onerror?.({});
  }
  /** A non-stream answer (a 502): the browser closes the source for good. */
  refused(): void {
    this.readyState = 2;
    this.onerror?.({});
  }
  unavailableEvent(): void {
    for (const listener of this.unavailable) listener({});
  }
}

/** Timers that fire only when the test says so. */
function fakeTimer() {
  const timers = new Map<number, { ms: number; fn: () => void }>();
  let nextId = 1;
  return {
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { ms, fn });
      return id;
    },
    clearTimeout: (handle: unknown) => {
      timers.delete(handle as number);
    },
    /** The waits pending, in ms. */
    pending: () => [...timers.values()].map((timer) => timer.ms),
    fire() {
      const due = [...timers.values()];
      timers.clear();
      for (const timer of due) timer.fn();
    },
  };
}

/** A followed stream, its events folded into the pane's state as the page does. */
function setup() {
  const timer = fakeTimer();
  const sources: FakeSource[] = [];
  const urls: string[] = [];
  const connections: Connection[] = [];
  let state = initialOutput;
  const stream = followOutput({
    url: URL,
    onEvent: (event) => (state = reduceOutput(state, { type: "event", event })),
    onConnection: (connection) => {
      connections.push(connection);
      state = reduceOutput(state, { type: "connection", connection });
    },
    openSource: (url) => {
      const source = new FakeSource();
      urls.push(url);
      sources.push(source);
      return source;
    },
    setTimeout: timer.setTimeout,
    clearTimeout: timer.clearTimeout,
  });
  return { timer, sources, urls, connections, stream, state: () => state, last: () => sources.at(-1)! };
}

describe("followOutput", () => {
  it("passes events on and drops a message that is not one", () => {
    const { last, urls, connections, state } = setup();
    expect(urls).toEqual([URL]);
    last().open();
    last().append("one\n");
    last().onmessage?.({ data: "not json" });
    last().onmessage?.({ data: undefined });
    expect(connections).toEqual(["open"]);
    expect(state().lines).toEqual(["one"]);
  });

  it("reopens a refused stream, doubling the wait to the cap, and starts over after an open", () => {
    const { timer, sources, last, connections } = setup();
    for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
      last().refused();
      expect(timer.pending()).toEqual([wait]);
      timer.fire();
    }
    expect(sources).toHaveLength(7);
    // Never back to "connecting" while it keeps failing.
    expect(new Set(connections)).toEqual(new Set(["failed"]));

    last().open();
    expect(connections.at(-1)).toBe("open");
    last().refused();
    expect(timer.pending()).toEqual([5_000]);
  });

  it("schedules one reopen however many errors a refused source fires", () => {
    const { timer, last } = setup();
    last().refused();
    last().refused();
    expect(timer.pending()).toEqual([5_000]);
  });

  it("leaves a dropped connection to the browser's own retry", () => {
    const { timer, sources, last, connections } = setup();
    last().open();
    last().dropped();
    expect(connections).toEqual(["open", "reconnecting"]);
    expect(timer.pending()).toEqual([]);
    expect(sources).toHaveLength(1);
    expect(last().closed).toBe(false);
    last().open();
    expect(connections.at(-1)).toBe("open");
  });

  it("stays failed until a reopened source opens, even if the browser retries that one", () => {
    const { timer, last, connections } = setup();
    last().refused();
    timer.fire();
    last().dropped();
    expect(connections).toEqual(["failed", "failed"]);
    expect(timer.pending()).toEqual([]);
    last().open();
    last().dropped();
    expect(connections.slice(2)).toEqual(["open", "reconnecting"]);
  });

  it("keeps the received lines when the connection fails", () => {
    const { last, state } = setup();
    last().open();
    last().append("one\n");
    last().refused();
    expect(state()).toMatchObject({ connection: "failed", lines: ["one"] });
  });

  it("ignores late events of a replaced source", () => {
    const { timer, sources, last, connections, state } = setup();
    last().refused();
    timer.fire();
    last().open();
    const before = [...connections];
    const old = sources[0]!;
    old.append("late\n");
    old.refused();
    old.open();
    old.unavailableEvent();
    expect(connections).toEqual(before);
    expect(state().lines).toEqual([]);
    expect(timer.pending()).toEqual([]);
    expect(last().closed).toBe(false);
  });

  it("never retries an unavailable stream, whatever error follows", () => {
    const { timer, sources, last, connections } = setup();
    last().unavailableEvent();
    last().refused();
    expect(connections).toEqual(["unavailable"]);
    expect(last().closed).toBe(true);
    expect(timer.pending()).toEqual([]);
    expect(sources).toHaveLength(1);
  });

  it("is unavailable where a source cannot be opened", () => {
    const timer = fakeTimer();
    const connections: Connection[] = [];
    const stream = followOutput({
      url: URL,
      onEvent: () => {},
      onConnection: (connection) => connections.push(connection),
      openSource: () => {
        throw new Error("no EventSource");
      },
      setTimeout: timer.setTimeout,
      clearTimeout: timer.clearTimeout,
    });
    expect(connections).toEqual(["unavailable"]);
    expect(timer.pending()).toEqual([]);
    expect(() => stream.close()).not.toThrow();
  });

  it("closes the source and ignores its later events", () => {
    const { timer, last, connections, stream, state } = setup();
    last().open();
    stream.close();
    expect(last().closed).toBe(true);
    last().append("late\n");
    last().refused();
    expect(connections).toEqual(["open"]);
    expect(state().lines).toEqual([]);
    expect(timer.pending()).toEqual([]);
  });

  it("cancels a waiting reopen on close", () => {
    const { timer, sources, last, stream } = setup();
    last().refused();
    stream.close();
    expect(timer.pending()).toEqual([]);
    timer.fire();
    expect(sources).toHaveLength(1);
  });
});
