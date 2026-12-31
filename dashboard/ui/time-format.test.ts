import { describe, expect, it } from "vitest";
import { calendarDay, shortTime, timeFormat } from "./time-format";

// ICU writes a narrow or thin no-break space before AM/PM; normalise it so the
// assertions pin the figures, not the engine's choice of space.
const plain = (text: string): string => text.replace(/[   ]/g, " ");

describe("shortTime", () => {
  it("names the day only when it is not today, by the page's own clock", () => {
    const scl = timeFormat("America/Santiago", "en-GB");
    const at = new Date("2026-12-31T19:17:40Z");
    expect(plain(shortTime(at, new Date("2027-01-01T02:00:00Z"), scl))).toBe("16:17");
    expect(plain(shortTime(at, new Date("2027-01-01T03:00:00Z"), scl))).toMatch(/31 Dec.* 16:17/);
  });
});

describe("timeFormat", () => {
  it("shows one instant on each zone's own wall clock", () => {
    const noon = "2026-07-01T12:00:00Z";
    expect(timeFormat("America/Santiago", "en-US").clock24(noon)).toBe("08:00:00");
    expect(timeFormat("Asia/Kolkata", "en-US").clock24(noon)).toBe("17:30:00");
    expect(plain(timeFormat("America/Santiago", "en-US").time(noon))).toBe("08:00 AM");
    expect(plain(timeFormat("Asia/Kolkata", "en-US").time(noon))).toBe("05:30 PM");
  });

  it("follows New York's spring-forward and names EST then EDT", () => {
    const ny = timeFormat("America/New_York", "en-US");
    const before = "2026-03-08T06:59:00Z";
    const after = "2026-03-08T07:00:00Z";
    expect(ny.clock24(before)).toBe("01:59:00");
    expect(ny.clock24(after)).toBe("03:00:00");
    expect(ny.stamp(before)).toContain("EST");
    expect(ny.stamp(after)).toContain("EDT");
  });

  it("follows Santiago's end of daylight time, −03 to −04", () => {
    const scl = timeFormat("America/Santiago", "en-US");
    expect(scl.clock24("2026-04-05T02:59:00Z")).toBe("23:59:00");
    expect(scl.clock24("2026-04-05T03:00:00Z")).toBe("23:00:00");
    expect(scl.stamp("2026-04-05T02:59:00Z")).toContain("GMT-3");
    expect(scl.stamp("2026-04-05T03:00:00Z")).toContain("GMT-4");
  });

  it("names the zone in a stamp, so two zones give two stamps", () => {
    const at = Date.UTC(2026, 11, 2, 11, 0, 0);
    const santiago = plain(timeFormat("America/Santiago", "en-US").stamp(at));
    const utc = plain(timeFormat("UTC", "en-US").stamp(at));
    expect(santiago).toBe("12/2/2026, 8:00:00 AM GMT-3");
    expect(utc).toBe("12/2/2026, 11:00:00 AM UTC");
    expect(santiago).not.toBe(utc);
  });

  it("formats the day, the date and a Date instant in the zone", () => {
    const kolkata = timeFormat("Asia/Kolkata", "en-US");
    const late = new Date("2026-11-04T20:00:00Z");
    expect(kolkata.date(late)).toBe("11/5/2026");
    expect(kolkata.day(late)).toBe("Nov 5");
    expect(plain(kolkata.dayTime(late))).toBe("Nov 5, 01:30 AM");
    expect(plain(kolkata.timeSeconds(late))).toBe("1:30:00 AM");
  });

  it("formats a calendar day the same in every zone", () => {
    for (const zone of ["UTC", "America/Santiago", "Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      expect(timeFormat(zone, "en-US").calendarDay("2026-11-04")).toBe("Nov 4");
    }
    const fmt = timeFormat("UTC", "en-US");
    expect(fmt.calendarDay("not a day")).toBe("not a day");
    expect(fmt.calendarDay("2026-02-31")).toBe("2026-02-31");
    // The standalone helper is the same function, for a page that needs no zone at all.
    expect(calendarDay("2026-11-04")).toBe("Nov 4");
    expect(calendarDay("2026-02-31")).toBe("2026-02-31");
  });

  it("never throws on a bad instant", () => {
    const fmt = timeFormat("UTC", "en-US");
    expect(fmt.stamp("whenever")).toBe("whenever");
    expect(fmt.time("")).toBe("");
    expect(fmt.stamp(Number.NaN)).toBe("—");
    expect(fmt.clock24(new Date("nope"))).toBe("—");
  });

  it("falls back to UTC on a zone Intl rejects", () => {
    const fmt = timeFormat("Not/AZone", "en-US");
    expect(fmt.zone).toBe("UTC");
    expect(fmt.clock24("2026-07-01T12:00:00Z")).toBe("12:00:00");
    expect(timeFormat("Asia/Kolkata").zone).toBe("Asia/Kolkata");
  });
});
