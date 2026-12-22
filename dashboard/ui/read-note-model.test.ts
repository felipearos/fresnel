// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { Read } from "./query-reads";
import { readNote } from "./read-note-model";

const AT = new Date("2026-11-03T12:00:00.000Z");
const PUSHED = new Date("2026-11-03T11:58:00.000Z");
const time = (at: Date): string => at.toISOString().slice(11, 16);

const failed = (extra: Partial<Extract<Read<unknown>, { state: "error" }>> = {}): Read<unknown> => ({
  state: "error",
  message: "adapter down",
  status: 503,
  data: null,
  ...extra,
});

describe("readNote", () => {
  it("says nothing while loading or ready, kept or not", () => {
    for (const kept of [false, true]) {
      expect(readNote({ state: "loading" }, time, kept)).toBeNull();
      expect(readNote({ state: "ready", data: { n: 1 }, at: AT, snapshotAt: null }, time, kept)).toBeNull();
    }
  });

  it("says since when the data is stale, and why", () => {
    expect(readNote(failed({ data: { n: 1 }, at: AT, snapshotAt: null }), time)).toBe("Stale since 12:00; the latest read failed: adapter down");
  });

  it("names the machine's push time over the fetch time for a remote snapshot", () => {
    expect(readNote(failed({ data: { n: 1 }, at: AT, snapshotAt: PUSHED }), time)).toBe("Stale since 11:58; the latest read failed: adapter down");
  });

  it("leaves the time out when the error does not carry one", () => {
    expect(readNote(failed({ data: { n: 1 } }), time)).toBe("Stale; the latest read failed: adapter down");
  });

  it("speaks of the read's own data first, even when kept is set", () => {
    expect(readNote(failed({ data: [], at: AT }), time, true)).toBe("Stale since 12:00; the latest read failed: adapter down");
  });

  it("says a filter or page failed when the panel keeps another one's answer", () => {
    expect(readNote(failed(), time, true)).toBe("This filter or page could not be loaded: adapter down. Showing the last answer.");
  });

  it("leaves a first read's failure to the panel's own error", () => {
    expect(readNote(failed(), time)).toBeNull();
  });
});
