// @vitest-environment node
import { describe, expect, it } from "vitest";

import { evalsScreen, knownRows } from "./evals-screen-model";
import type { Read } from "./query-reads";

interface View { items: string[]; problem: string | null; pending?: boolean }

const AT = new Date("2026-11-03T12:00:00.000Z");
const FULL: View = { items: ["a"], problem: null };
const EMPTY: View = { items: [], problem: null };
const ready = (data: View): Read<View> => ({ state: "ready", data, at: AT, snapshotAt: null });
const failed = (data: View | null): Read<View> => ({ state: "error", message: "adapter down", status: 503, data, at: AT });
const screen = (read: Read<View>) => evalsScreen(read, (view) => view.items.length);

describe("evalsScreen", () => {
  it("is loading before the first answer", () => {
    expect(screen({ state: "loading" })).toEqual({ show: "loading", view: null, stale: false });
  });

  it("says why a first read failed, never that there is nothing", () => {
    expect(screen(failed(null))).toEqual({ show: "failed", view: null, stale: false, message: "adapter down" });
  });

  it("shows the view's problem, never an empty list", () => {
    const view = { items: [], problem: "exit 1" };
    expect(screen(ready(view))).toEqual({ show: "problem", view, stale: false, problem: "exit 1" });
  });

  it("keeps the rows a view carries beside its problem", () => {
    const view = { items: ["a"], problem: "Not refreshed: exit 1" };
    expect(screen(ready(view))).toMatchObject({ show: "problem", view });
  });

  it("is pending, not empty, while the first run is still reading", () => {
    const view = { ...EMPTY, pending: true };
    expect(screen(ready(view))).toEqual({ show: "pending", view, stale: false });
  });

  it("is empty only when an answer without a problem has no rows", () => {
    expect(screen(ready(EMPTY))).toEqual({ show: "empty", view: EMPTY, stale: false });
  });

  it("is partial, not empty, when part of the answer could not be read and nothing is listed", () => {
    const read = (view: View) => evalsScreen(ready(view), (v) => v.items.length, () => 1);
    expect(read(EMPTY)).toEqual({ show: "partial", view: EMPTY, stale: false });
    expect(read(FULL)).toMatchObject({ show: "rows" });
  });

  it("shows the rows of an answer", () => {
    expect(screen(ready(FULL))).toEqual({ show: "rows", view: FULL, stale: false });
  });

  it("keeps rows, or a list that was truly empty, as stale when a later read fails", () => {
    expect(screen(failed(FULL))).toEqual({ show: "rows", view: FULL, stale: true });
    expect(screen(failed(EMPTY))).toEqual({ show: "empty", view: EMPTY, stale: true });
  });

  it("keeps a problem or a pending view as itself when a later read fails", () => {
    expect(screen(failed({ items: [], problem: "exit 1" }))).toMatchObject({ show: "problem", stale: true });
    expect(screen(failed({ ...EMPTY, pending: true }))).toMatchObject({ show: "pending", stale: true });
  });

  it("is no longer stale once the read is ready again", () => {
    expect([ready(FULL), failed(FULL), ready(FULL)].map((read) => screen(read).stale)).toEqual([false, true, false]);
  });
});

describe("knownRows", () => {
  const rows = (read: Read<View>) => knownRows(screen(read), (view) => view.items);

  it("has the rows that were read, a stale read's and the last good ones beside a problem too", () => {
    expect(rows(ready(FULL))).toEqual(["a"]);
    expect(rows(failed(FULL))).toEqual(["a"]);
    expect(rows(ready({ ...FULL, problem: "exited 1" }))).toEqual(["a"]);
  });

  it("says a list is empty only when that was read", () => {
    expect(rows(ready(EMPTY))).toEqual([]);
    expect(rows(failed(null))).toBeUndefined();
    expect(rows(ready({ ...EMPTY, problem: "exited 1" }))).toBeUndefined();
    expect(rows({ state: "loading" } as Read<View>)).toBeUndefined();
  });
});
