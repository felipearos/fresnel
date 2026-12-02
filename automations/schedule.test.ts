import { describe, expect, it } from "vitest";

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
