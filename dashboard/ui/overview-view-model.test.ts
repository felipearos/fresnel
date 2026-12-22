/**
 * What a page without data shows (#614): a first read that failed must say so
 * rather than load for ever, and data on hand must never give way to it.
 */
import { describe, expect, it } from "vitest";

import { loopPageView, overviewView, rowRead } from "./overview-view-model";
import type { Read } from "./query-reads";

const setup = { label: "Needs setup", detail: "Its config is not on origin/main yet." };
const loading: Read<never> = { state: "loading" };
const ready = <T>(data: T): Read<T> => ({ state: "ready", data, at: new Date(0), snapshotAt: null });
/** A first read that failed. */
const failed = (status: number | null = 500, message = `HTTP ${status}`): Read<never> => ({
  state: "error",
  message,
  status,
  data: null,
  answered: false,
});
/** A poll that failed after an answer. */
const kept = <T>(data: T | null, status = 500): Read<T> => ({
  state: "error",
  message: `HTTP ${status}`,
  status,
  data,
  answered: true,
});

describe("overviewView", () => {
  it("loads while the first read is out", () => {
    expect(overviewView(loading, null)).toEqual({ kind: "loading" });
  });

  it("says why a first read failed", () => {
    expect(overviewView(failed(500, "adapter down"), null)).toEqual({ kind: "error", message: "adapter down" });
  });

  it("says the project is not ready for a loading read as well as a failed one", () => {
    expect(overviewView(loading, setup)).toEqual({ kind: "not-ready", setup });
    expect(overviewView(failed(), setup)).toEqual({ kind: "not-ready", setup });
  });

  it("draws the data whatever the setup stamp, also through a failed poll", () => {
    for (const stamp of [null, setup]) {
      expect(overviewView(ready(1), stamp)).toEqual({ kind: "data", data: 1 });
      expect(overviewView(kept(1), stamp)).toEqual({ kind: "data", data: 1 });
    }
  });

  it("keeps an answer that was null through a failed poll", () => {
    expect(overviewView(kept(null), null)).toEqual({ kind: "data", data: null });
    expect(overviewView(kept(null), setup)).toEqual({ kind: "data", data: null });
  });

  it("recovers once a read answers after the failure", () => {
    const reads: Read<number>[] = [failed(), ready(2)];
    expect(reads.map((read) => overviewView(read, null).kind)).toEqual(["error", "data"]);
  });
});

describe("rowRead", () => {
  const pick = (loops: string[]): string | null => loops.find((name) => name === "ralph") ?? null;
  const notFound = { state: "error", message: "HTTP 404", status: 404, data: null };

  it("passes a loading read and a failed first read through", () => {
    expect(rowRead(loading, pick)).toEqual(loading);
    expect(rowRead(failed(500, "adapter down"), pick)).toEqual(failed(500, "adapter down"));
  });

  it("passes a failed poll of a null answer through without picking from it", () => {
    expect(rowRead(kept<string[]>(null), pick)).toEqual(kept(null));
  });

  it("narrows the data and keeps the rest of the read", () => {
    expect(rowRead(ready(["ralph"]), pick)).toEqual(ready("ralph"));
    expect(rowRead(kept(["ralph"]), pick)).toEqual(kept("ralph"));
  });

  it("is a 404 when the data has no such part, also when it was kept through a failed poll", () => {
    expect(rowRead(ready(["rafa"]), pick)).toEqual(notFound);
    expect(rowRead(kept(["rafa"]), pick)).toEqual(notFound);
  });
});

describe("loopPageView", () => {
  it("draws the row whatever the setup stamp, also through a failed poll", () => {
    for (const stamp of [null, setup]) {
      expect(loopPageView(ready("row"), ready("panel"), stamp)).toEqual({ kind: "data", data: "row", problem: null });
      expect(loopPageView(kept("row"), loading, stamp)).toEqual({ kind: "data", data: "row", problem: null });
    }
  });

  it("puts a panel's failed first read above the row, unless it is a 404", () => {
    expect(loopPageView(ready("row"), failed(500, "panel down"), null)).toEqual({
      kind: "data",
      data: "row",
      problem: "panel down",
    });
    expect(loopPageView(ready("row"), failed(null, "network"), null)).toMatchObject({ problem: "network" });
    expect(loopPageView(ready("row"), failed(404), null)).toMatchObject({ kind: "data", problem: null });
  });

  it("raises no problem for a panel that answered before it failed", () => {
    expect(loopPageView(ready("row"), kept("panel"), null)).toMatchObject({ problem: null });
    expect(loopPageView(ready("row"), kept(null), null)).toMatchObject({ problem: null });
  });

  it("is missing when the roster does not list the loop, before the setup stamp", () => {
    expect(loopPageView(failed(404), loading, null)).toEqual({ kind: "missing" });
    expect(loopPageView(failed(404), failed(500), setup)).toEqual({ kind: "missing" });
  });

  it("says the project is not ready before any other failure", () => {
    expect(loopPageView(loading, loading, setup)).toEqual({ kind: "not-ready", setup });
    expect(loopPageView(failed(500), failed(404), setup)).toEqual({ kind: "not-ready", setup });
  });

  it("is missing when the panel's first read is a 404 and there is no row", () => {
    expect(loopPageView(loading, failed(404), null)).toEqual({ kind: "missing" });
    expect(loopPageView(failed(500), failed(404), null)).toEqual({ kind: "missing" });
  });

  it("does not call a loop missing on a 404 after its panel answered", () => {
    expect(loopPageView(loading, kept("panel", 404), null)).toEqual({ kind: "loading" });
  });

  it("says why the row failed, before the panel's failure", () => {
    expect(loopPageView(failed(500, "roster down"), failed(500, "panel down"), null)).toEqual({
      kind: "error",
      message: "roster down",
    });
    expect(loopPageView(failed(500, "roster down"), ready("panel"), null)).toEqual({ kind: "error", message: "roster down" });
  });

  it("says why the panel failed while the row still loads", () => {
    expect(loopPageView(loading, failed(500, "panel down"), null)).toEqual({ kind: "error", message: "panel down" });
  });

  it("loads while the row is out and the panel has not failed its first read", () => {
    expect(loopPageView(loading, loading, null)).toEqual({ kind: "loading" });
    expect(loopPageView(loading, ready("panel"), null)).toEqual({ kind: "loading" });
    expect(loopPageView(loading, kept("panel"), null)).toEqual({ kind: "loading" });
  });

  it("recovers once the row and the panel answer", () => {
    expect(loopPageView(failed(), failed(), null).kind).toBe("error");
    expect(loopPageView(ready("row"), ready("panel"), null)).toEqual({ kind: "data", data: "row", problem: null });
  });
});
