// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  cliWakeStamp,
  formatRelative,
  formatWake,
  parseDuration,
  parseWakeTime,
  tomorrowAt,
  wakeIn,
  zonedTimeToInstant,
  zoneLabel,
} from "./wake-time";

const SANTIAGO = "America/Santiago";
const NOW = new Date("2026-12-02T12:00:00Z");

describe("zonedTimeToInstant", () => {
  it("reads a wall time in UTC as itself", () => {
    expect(zonedTimeToInstant({ year: 2026, month: 12, day: 7, hour: 8, minute: 0 }, "UTC").toISOString()).toBe(
      "2026-12-07T08:00:00.000Z",
    );
  });

  it("reads a wall time in Santiago's summer at UTC−3", () => {
    expect(zonedTimeToInstant({ year: 2026, month: 12, day: 7, hour: 8, minute: 0 }, SANTIAGO).toISOString()).toBe(
      "2026-12-07T11:00:00.000Z",
    );
  });

  it("reads a wall time in Santiago's winter at UTC−4", () => {
    expect(zonedTimeToInstant({ year: 2026, month: 7, day: 1, hour: 8, minute: 0 }, SANTIAGO).toISOString()).toBe(
      "2026-07-01T12:00:00.000Z",
    );
  });

  // Santiago springs forward on 2026-09-06: 00:00 −04 becomes 01:00 −03, so 00:00–00:59 never happens.
  it("moves a time in Santiago's spring-forward gap forward by the gap", () => {
    const instant = zonedTimeToInstant({ year: 2026, month: 9, day: 6, hour: 0, minute: 30 }, SANTIAGO);
    expect(instant.toISOString()).toBe("2026-09-06T04:30:00.000Z");
    expect(cliWakeStamp(instant, SANTIAGO)).toBe("2026-09-06 01:30 -03");
  });

  // Santiago falls back on 2026-04-05: 00:00 −03 becomes 23:00 −04 on the 4th, so 23:00–23:59 happens twice.
  it("takes the earlier instant in Santiago's fall-back overlap", () => {
    const instant = zonedTimeToInstant({ year: 2026, month: 4, day: 4, hour: 23, minute: 30 }, SANTIAGO);
    expect(instant.toISOString()).toBe("2026-04-05T02:30:00.000Z");
    expect(cliWakeStamp(instant, SANTIAGO)).toBe("2026-04-04 23:30 -03");
  });

  it("follows New York's 2026 transitions the same way", () => {
    // 2026-03-08 02:00 EST jumps to 03:00 EDT: 02:30 lands at 03:30 EDT.
    expect(
      zonedTimeToInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, "America/New_York").toISOString(),
    ).toBe("2026-03-08T07:30:00.000Z");
    // 2026-11-01 02:00 EDT falls back to 01:00 EST: 01:30 is the earlier, EDT one.
    expect(
      zonedTimeToInstant({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "America/New_York").toISOString(),
    ).toBe("2026-11-01T05:30:00.000Z");
  });
});

describe("parseDuration", () => {
  it("reads minutes, hours and days", () => {
    expect(parseDuration("90m")).toBe(90 * 60_000);
    expect(parseDuration("4h")).toBe(4 * 3_600_000);
    expect(parseDuration("2d")).toBe(2 * 86_400_000);
  });

  it("refuses anything else", () => {
    for (const text of ["", "0h", "-4h", "4", "h", "1.5h", "4 hours", "4w", "04h"]) {
      expect(parseDuration(text)).toBeNull();
    }
  });
});

describe("parseWakeTime", () => {
  it("takes a time with an explicit offset as is", () => {
    expect(parseWakeTime("2026-12-07T08:00-03:00", "UTC", NOW)).toEqual({
      ok: true,
      until: new Date("2026-12-07T11:00:00Z"),
    });
    expect(parseWakeTime("2026-12-07T08:00+05:30", SANTIAGO, NOW)).toEqual({
      ok: true,
      until: new Date("2026-12-07T02:30:00Z"),
    });
  });

  it("takes Z with or without seconds and milliseconds", () => {
    for (const text of ["2026-12-07T11:00Z", "2026-12-07T11:00:00Z", "2026-12-07T11:00:00.000Z"]) {
      expect(parseWakeTime(text, SANTIAGO, NOW)).toEqual({ ok: true, until: new Date("2026-12-07T11:00:00Z") });
    }
  });

  it("reads a bare local time in the given zone", () => {
    expect(parseWakeTime("2026-12-07T08:00", SANTIAGO, NOW)).toEqual({
      ok: true,
      until: new Date("2026-12-07T11:00:00Z"),
    });
    expect(parseWakeTime("2026-12-07T08:00:30", "UTC", NOW)).toEqual({
      ok: true,
      until: new Date("2026-12-07T08:00:30Z"),
    });
  });

  it("refuses a time that is not after now", () => {
    const past = parseWakeTime("2026-12-01T08:00", SANTIAGO, NOW);
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.error).toContain("not in the future");
    expect(parseWakeTime("2026-12-02T12:00Z", SANTIAGO, NOW).ok).toBe(false);
  });

  it("refuses garbage and invalid fields without throwing", () => {
    for (const text of [
      "",
      "tomorrow",
      "2026-12-07",
      "2026-13-07T08:00",
      "2026-00-07T08:00",
      "2026-02-30T08:00",
      "2026-12-07T24:00",
      "2026-12-07T08:60",
      "2026-12-07T08:00+25:00",
    ]) {
      const result = parseWakeTime(text, SANTIAGO, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe("wakeIn and tomorrowAt", () => {
  it("adds a duration to now", () => {
    expect(wakeIn(4 * 3_600_000, NOW).toISOString()).toBe("2026-12-02T16:00:00.000Z");
  });

  it("uses the zone's date, not UTC's", () => {
    // 02:00Z on the 3rd is still 23:00 on the 2nd in Santiago, so tomorrow there is the 3rd.
    const lateEvening = new Date("2026-12-03T02:00:00Z");
    expect(tomorrowAt(8, 0, SANTIAGO, lateEvening).toISOString()).toBe("2026-12-03T11:00:00.000Z");
    expect(tomorrowAt(8, 0, "UTC", lateEvening).toISOString()).toBe("2026-12-04T08:00:00.000Z");
  });

  it("rolls over the end of a month", () => {
    expect(tomorrowAt(8, 0, SANTIAGO, new Date("2026-12-31T15:00:00Z")).toISOString()).toBe(
      "2027-01-01T11:00:00.000Z",
    );
  });
});

describe("formatting", () => {
  it("formats a wake time in the zone", () => {
    expect(formatWake(new Date("2026-12-07T11:00:00Z"), SANTIAGO)).toBe("Mon 7 Dec, 08:00");
    expect(formatWake(new Date("2026-12-07T11:00:00Z"), "UTC")).toBe("Mon 7 Dec, 11:00");
  });

  it("formats how far off a wake is in its two largest units", () => {
    expect(formatRelative(new Date(NOW.getTime() + (3 * 60 + 20) * 60_000), NOW)).toBe("in 3 h 20 m");
    expect(formatRelative(new Date(NOW.getTime() + 45 * 60_000), NOW)).toBe("in 45 m");
    expect(formatRelative(new Date(NOW.getTime() + ((2 * 24 + 4) * 60 + 30) * 60_000), NOW)).toBe("in 2 d 4 h");
    expect(formatRelative(new Date(NOW.getTime() + 2 * 24 * 3_600_000), NOW)).toBe("in 2 d");
    expect(formatRelative(new Date(NOW.getTime() + 30_000), NOW)).toBe("in less than a minute");
    expect(formatRelative(new Date(NOW.getTime() - 60_000), NOW)).toBe("in less than a minute");
  });

  it("labels a zone with its offset", () => {
    expect(zoneLabel(SANTIAGO, NOW)).toBe("America/Santiago, UTC−3");
    expect(zoneLabel(SANTIAGO, new Date("2026-07-01T12:00:00Z"))).toBe("America/Santiago, UTC−4");
    expect(zoneLabel("Asia/Kolkata", NOW)).toBe("Asia/Kolkata, UTC+5:30");
    expect(zoneLabel("UTC", NOW)).toBe("UTC, UTC+0");
  });

  it("stamps the CLI line in ASCII", () => {
    expect(cliWakeStamp(new Date("2026-12-07T11:00:00Z"), SANTIAGO)).toBe("2026-12-07 08:00 -03");
    expect(cliWakeStamp(new Date("2026-12-07T02:30:00Z"), "Asia/Kolkata")).toBe("2026-12-07 08:00 +05:30");
    expect(cliWakeStamp(new Date("2026-12-07T08:00:00Z"), "UTC")).toBe("2026-12-07 08:00 +00");
  });
});
