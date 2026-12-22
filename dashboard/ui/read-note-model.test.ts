// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Read } from "./query-reads";
import { readNote } from "./read-note-model";

const AT = new Date("2026-11-03T12:00:00.000Z");
const ready: Read<unknown> = { state: "ready", data: { n: 1 }, at: AT, snapshotAt: null };
const time = (at: Date): string => at.toISOString().slice(11, 16);

const failed = (extra: Partial<Extract<Read<unknown>, { state: "error" }>> = {}): Read<unknown> => ({
  state: "error",
  message: "adapter down",
  status: 503,
  data: null,
  ...extra,
});

describe("readNote", () => {
  it("says nothing while loading or ready", () => {
    expect(readNote({ state: "loading" }, time)).toBeNull();
    expect(readNote(ready, time)).toBeNull();
  });

  it("says since when the data is stale, and why", () => {
    expect(readNote(failed({ data: { n: 1 }, at: AT }), time)).toBe("Stale since 12:00; the latest read failed: adapter down");
  });

  it("says so when the machine, not the page, can no longer read the data (#622)", () => {
    const unread = failed({ data: { n: 1 }, at: AT, pushed: true, status: null, answered: true, message: "the machine could not read it: HTTP 500" });
    expect(readNote(unread, time)).toBe("Data from 12:00; the latest read failed: the machine could not read it: HTTP 500");
  });

  it("leaves the time out when the error does not carry one", () => {
    expect(readNote(failed({ data: { n: 1 } }), time)).toBe("Stale; the latest read failed: adapter down");
  });

  it("leaves a first read's failure to the panel's own error", () => {
    expect(readNote(failed(), time)).toBeNull();
  });

  describe("over another filter's or page's answer", () => {
    const stale = failed({ data: { n: 1 }, at: AT, message: "HTTP 503" });

    it("keeps that answer's line while the new read is on the wire", () => {
      expect(readNote({ state: "loading" }, time, stale)).toBe("Stale since 12:00; the latest read failed: HTTP 503");
      expect(readNote({ state: "loading" }, time, ready)).toBeNull();
    });

    it("says the filter or page failed, and only that", () => {
      for (const last of [ready, stale]) {
        expect(readNote(failed(), time, last)).toBe("This filter or page could not be loaded: adapter down. Showing the last answer.");
      }
    });

    it("drops the line once the new read answers, and speaks of its own data if it then fails", () => {
      expect(readNote(ready, time, stale)).toBeNull();
      expect(readNote(failed({ data: [], at: AT }), time, stale)).toBe("Stale since 12:00; the latest read failed: adapter down");
    });
  });
});
