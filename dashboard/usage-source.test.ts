// @vitest-environment node
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUsageSource, summarizeUsage } from "./usage";

const workers = vi.hoisted(() => [] as FakeWorker[]);
class FakeWorker extends EventEmitter {
  postMessage = vi.fn();
  terminate = vi.fn(async () => 0);
  ref = vi.fn();
  unref = vi.fn();
  constructor() { super(); workers.push(this); }
}
vi.mock("node:worker_threads", () => ({ Worker: function () { return new FakeWorker(); } }));
const tick = async () => { for (let n = 0; n < 5; n++) await Promise.resolve(); };
const report = summarizeUsage([], 0);
beforeEach(() => { workers.length = 0; });

describe("usage source worker lifecycle", () => {
  it("coalesces callers, reuses the worker, and refreshes time even with cached targets", async () => {
    let now = 0;
    const targets = vi.fn(async () => []);
    const source = createUsageSource({ targets, now: () => now });
    try {
      const first = source();
      expect(source()).toBe(first);
      await tick();
      expect(targets).toHaveBeenCalledTimes(1);
      expect(workers).toHaveLength(1);
      expect(workers[0]!.postMessage).toHaveBeenCalledWith({ targets: [], nowMs: 0 });
      workers[0]!.emit("message", { report });
      expect(await first).toEqual(report);
      now = 10_000;
      const second = source();
      await tick();
      expect(targets).toHaveBeenCalledTimes(1);
      expect(workers).toHaveLength(1);
      expect(workers[0]!.postMessage).toHaveBeenLastCalledWith({ targets: [], nowMs: now });
      workers[0]!.emit("message", { report });
      await second;
      now = 31_000;
      const third = source();
      await tick();
      expect(targets).toHaveBeenCalledTimes(2);
      workers[0]!.emit("message", { report });
      await third;
    } finally { source.close(); }
  });

  it.each(["error", "exit", "message"])("rejects on worker %s and starts a fresh worker on retry", async (event) => {
    const source = createUsageSource({ targets: async () => [] });
    try {
      const first = source();
      const failure = expect(first).rejects.toThrow(/broken|exited/);
      await tick();
      const old = workers[0]!;
      old.emit(event, event === "error" ? new Error("broken") : event === "exit" ? 1 : { error: "broken" });
      await failure;
      expect(old.terminate).toHaveBeenCalledTimes(1);
      const retry = source();
      await tick();
      expect(workers).toHaveLength(2);
      // A stale worker's exit cannot reject the replacement's request.
      old.emit("exit", 1);
      workers[1]!.emit("message", { report });
      expect(await retry).toEqual(report);
    } finally { source.close(); }
  });

  it("closes pending work and refuses future reads", async () => {
    const source = createUsageSource({ targets: async () => [] });
    const request = source();
    const failure = expect(request).rejects.toThrow("closed");
    await tick();
    source.close();
    await failure;
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
    await expect(source()).rejects.toThrow("closed");
  });

  it("allows retry after target discovery fails without starting a worker", async () => {
    const targets = vi.fn().mockRejectedValueOnce(new Error("discovery failed")).mockResolvedValue([]);
    const source = createUsageSource({ targets });
    try {
      await expect(source()).rejects.toThrow("discovery failed");
      expect(workers).toHaveLength(0);
      const retry = source();
      await tick();
      workers[0]!.emit("message", { report });
      await retry;
    } finally { source.close(); }
  });

  describe("moved", () => {
    const files = [{ loop: "rafa", path: "/wt/.ralph/logs/iter-1.events.jsonl" }];
    const assumed = { loops: ["rafa"], plan: true };
    async function running() {
      const source = createUsageSource({ targets: async () => [] });
      const first = source();
      await tick();
      workers[0]!.emit("message", { report });
      await first;
      return source;
    }

    it("takes every file as moved without starting a worker nobody needed yet", async () => {
      const source = createUsageSource({ targets: async () => [] });
      expect(await source.moved(files)).toEqual(assumed);
      expect(workers).toHaveLength(0);
      source.close();
    });

    it("gives each question its own answer beside a report on its way", async () => {
      const source = await running();
      try {
        const read = source();
        await tick();
        const one = source.moved(files);
        const two = source.moved(files);
        expect(workers[0]!.postMessage).toHaveBeenLastCalledWith({ moved: files });
        workers[0]!.emit("message", { report });
        workers[0]!.emit("message", { moved: { loops: [], plan: false } });
        // The worker could not say: the page reads once too often.
        workers[0]!.emit("message", { moved: null });
        expect(await read).toEqual(report);
        expect(await one).toEqual({ loops: [], plan: false });
        expect(await two).toEqual(assumed);
      } finally { source.close(); }
    });

    it.each(["error", "exit"])("is answered when the worker ends with %s", async (event) => {
      const source = await running();
      try {
        const asked = source.moved(files);
        workers[0]!.emit(event, event === "error" ? new Error("broken") : 1);
        expect(await asked).toEqual(assumed);
      } finally { source.close(); }
    });

    it("is answered when the source closes, or the worker refuses the question", async () => {
      const source = await running();
      const asked = source.moved(files);
      workers[0]!.postMessage.mockImplementationOnce(() => { throw new Error("terminated"); });
      expect(await source.moved(files)).toEqual(assumed);
      source.close();
      expect(await asked).toEqual(assumed);
      expect(await source.moved(files)).toEqual(assumed);
    });
  });
});
