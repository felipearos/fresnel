import { describe, expect, it, vi } from "vitest";

import { cronProblem, isTimezone, latestSlotBetween, nextSlot, parseCron } from "./schedule";

const TZ = "America/Santiago";

describe("parseCron", () => {
  it("reads numbers, ranges, lists and steps", () => {
    const fields = parseCron("*/15 8-10 1,15 * 1-5");
    expect([...fields.minutes]).toEqual([0, 15, 30, 45]);
    expect([...fields.hours]).toEqual([8, 9, 10]);
    expect([...fields.daysOfMonth]).toEqual([1, 15]);
    expect(fields.anyDayOfMonth).toBe(false);
    expect(fields.anyDayOfWeek).toBe(false);
  });

  it("folds weekday 7 into Sunday", () => {
    expect([...parseCron("0 18 * * 7").daysOfWeek]).toEqual([0]);
  });

  it("says why an expression is not a schedule", () => {
    expect(cronProblem("0 9 * *")).toMatch(/4 fields/);
    expect(cronProblem("60 9 * * *")).toMatch(/minute field/);
    expect(cronProblem("0 9 * * MON")).toMatch(/day of week/);
    expect(cronProblem("0 9 * * 1-5")).toBeNull();
  });
});

describe("nextSlot", () => {
  it("finds weekdays 08:30 on the wall clock of the timezone", () => {
    // Friday 2026-12-04 12:00 UTC = 09:00 in Santiago (UTC-3 in summer).
    const fields = parseCron("30 8 * * 1-5");
    const next = nextSlot(fields, TZ, new Date("2026-12-04T12:00:00Z"));
    // Past Friday's 08:30, so Monday the 7th at 08:30 local = 11:30 UTC.
    expect(next?.toISOString()).toBe("2026-12-07T11:30:00.000Z");
  });

  it("is strictly after the moment it is given", () => {
    const fields = parseCron("0 * * * *");
    expect(nextSlot(fields, "UTC", new Date("2026-12-02T10:00:00Z"))?.toISOString()).toBe(
      "2026-12-02T11:00:00.000Z",
    );
  });

  it("runs when either restricted day field matches", () => {
    // The 1st of the month, or any Sunday.
    const fields = parseCron("0 0 1 * 0");
    const next = nextSlot(fields, "UTC", new Date("2026-12-02T00:00:00Z"));
    expect(next?.toISOString()).toBe("2026-12-06T00:00:00.000Z");
  });

  it("finds a 29 February years away, and gives up on a 30th", () => {
    expect(nextSlot(parseCron("0 0 29 2 *"), "UTC", new Date("2026-03-01T00:00:00Z"))?.toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
    expect(nextSlot(parseCron("0 0 30 2 *"), "UTC", new Date("2026-03-01T00:00:00Z"))).toBeNull();
  });
});

describe("latestSlotBetween", () => {
  it("gives the newest slot and counts them all", () => {
    const { slot, total } = latestSlotBetween(
      parseCron("0 * * * *"),
      "UTC",
      new Date("2026-12-02T00:00:00Z"),
      new Date("2026-12-02T05:30:00Z"),
    );
    expect(total).toBe(5);
    expect(slot?.toISOString()).toBe("2026-12-02T05:00:00.000Z");
  });
});

describe("DST", () => {
  it("runs a wall-clock minute that fall-back repeats once", () => {
    // New York falls back at 02:00 EDT on 2026-11-01: 01:30 happens twice.
    const fields = parseCron("30 1 * * *");
    const first = nextSlot(fields, "America/New_York", new Date("2026-11-01T04:00:00Z"));
    expect(first?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    const second = nextSlot(fields, "America/New_York", first!);
    expect(second?.toISOString()).toBe("2026-11-02T06:30:00.000Z");
  });

  it.each([
    ["30 0 * * 1-5", "America/New_York", "2027-03-12T12:00:00Z", "2027-03-15T04:30:00.000Z"],
    ["0 0 * * 1", "Europe/Madrid", "2027-03-23T12:00:00Z", "2027-03-28T22:00:00.000Z"],
    ["0 0 1 * *", "Europe/Madrid", "2024-03-02T12:00:00Z", "2024-03-31T22:00:00.000Z"],
    // Nuuk goes from 23:00 straight to 00:00, so its short day ends an hour early.
    ["0 0 * * 0", "America/Nuuk", "2027-03-26T12:00:00Z", "2027-03-28T01:00:00.000Z"],
    // Troll goes forward two hours at once, a 22-hour day.
    ["0 0 * * 1", "Antarctica/Troll", "2027-03-26T12:00:00Z", "2027-03-28T22:00:00.000Z"],
  ])("keeps the first hour after a short day: %s in %s", (expression, timezone, after, expected) => {
    expect(nextSlot(parseCron(expression), timezone, new Date(after))?.toISOString()).toBe(expected);
  });

  it("counts every local midnight of a week that springs forward once", () => {
    // Madrid loses an hour on Sunday 2027-03-28; midnights of the 25th to the 31st.
    const { slot, total } = latestSlotBetween(
      parseCron("0 0 * * *"),
      "Europe/Madrid",
      new Date("2027-03-24T12:00:00Z"),
      new Date("2027-03-31T12:00:00Z"),
    );
    expect(total).toBe(7);
    expect(slot?.toISOString()).toBe("2027-03-30T22:00:00.000Z");
  });

  it("counts the midnight after a spring-forward day for a schedule that skips days", () => {
    const { slot, total } = latestSlotBetween(
      parseCron("0 0 * * 1"),
      "Europe/Madrid",
      new Date("2027-03-24T12:00:00Z"),
      new Date("2027-03-31T12:00:00Z"),
    );
    expect(total).toBe(1);
    expect(slot?.toISOString()).toBe("2027-03-28T22:00:00.000Z");
  });

  it.each([
    // Santiago springs forward at midnight: Sunday 2026-09-06 has no 00:00 to run at.
    ["0 0 * * *", TZ, "2026-09-05T12:00:00Z", "2026-09-07T03:00:00.000Z"],
    ["30 0 * * 0", TZ, "2026-09-05T12:00:00Z", "2026-09-13T03:30:00.000Z"],
    ["0 0 * * 1", TZ, "2026-09-05T12:00:00Z", "2026-09-07T03:00:00.000Z"],
    // It falls back at midnight too: Saturday 2026-04-04 reads 23:00 twice.
    ["0 0 * * 0", TZ, "2026-04-03T12:00:00Z", "2026-04-05T04:00:00.000Z"],
    ["30 23 * * 6", TZ, "2026-04-03T12:00:00Z", "2026-04-05T02:30:00.000Z"],
    ["30 23 * * 6", TZ, "2026-04-05T02:30:00Z", "2026-04-12T03:30:00.000Z"],
    // New York's 25-hour Sunday, 2026-11-01.
    ["0 0 * * 1", "America/New_York", "2026-10-31T12:00:00Z", "2026-11-02T05:00:00.000Z"],
    ["30 0 * * 1-5", "America/New_York", "2026-10-30T12:00:00Z", "2026-11-02T05:30:00.000Z"],
  ])("handles a change at midnight and a 25-hour day: %s in %s after %s", (expression, timezone, after, expected) => {
    expect(nextSlot(parseCron(expression), timezone, new Date(after))?.toISOString()).toBe(expected);
  });

  it("answers a yearly schedule and one that never fires in a few thousand clock reads", () => {
    const reads = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const from = new Date("2026-03-01T00:00:00Z");
      expect(nextSlot(parseCron("0 0 1 1 *"), "America/New_York", from)?.toISOString()).toBe("2027-01-01T05:00:00.000Z");
      expect(reads.mock.calls.length).toBeGreaterThan(0);
      expect(reads.mock.calls.length).toBeLessThan(1500);
      reads.mockClear();
      expect(nextSlot(parseCron("0 0 30 2 *"), "America/New_York", from)).toBeNull();
      // Three reads a day over the four-year horizon, with room to spare.
      expect(reads.mock.calls.length).toBeLessThan(5000);
    } finally {
      reads.mockRestore();
    }
  });

  it("reads */1 in a day field as unrestricted, not as either-day", () => {
    const fields = parseCron("0 9 */1 * 1");
    expect(fields.anyDayOfMonth).toBe(true);
    // Only Mondays: 2026-12-07.
    expect(nextSlot(fields, "UTC", new Date("2026-12-02T10:00:00Z"))?.toISOString()).toBe("2026-12-07T09:00:00.000Z");
  });
});

describe("isTimezone", () => {
  it("knows an IANA name from a typo", () => {
    expect(isTimezone(TZ)).toBe(true);
    expect(isTimezone("Mars/Olympus")).toBe(false);
  });
});
