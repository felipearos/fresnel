// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  canonicalZone,
  browserTimeZone,
  effectiveTimeZone,
  isKnownTimeZone,
  OFFSET_MINUS,
  sameZone,
  timeZoneOptions,
  zoneClock,
} from "./host-settings-model";

describe("effectiveTimeZone", () => {
  it("falls back to the browser zone when the setting is Automatic or not read yet", () => {
    expect(effectiveTimeZone(null, "Europe/Madrid")).toBe("Europe/Madrid");
    expect(effectiveTimeZone(undefined, "Europe/Madrid")).toBe("Europe/Madrid");
  });

  it("uses a named stored zone over the browser's", () => {
    expect(effectiveTimeZone("America/Santiago", "Europe/Madrid")).toBe("America/Santiago");
  });

  it("falls back to the browser zone when the stored zone is unknown", () => {
    expect(effectiveTimeZone("Mars/Olympus_Mons", "Europe/Madrid")).toBe("Europe/Madrid");
    expect(effectiveTimeZone("", "Europe/Madrid")).toBe("Europe/Madrid");
  });
});

describe("canonicalZone", () => {
  it("spells a zone the way the server stores it, and refuses an unknown one", () => {
    expect(canonicalZone("america/santiago")).toBe("America/Santiago");
    expect(canonicalZone("Mars/Olympus")).toBeNull();
    expect(canonicalZone("")).toBeNull();
  });
});

describe("sameZone", () => {
  it("compares zones by identity, not by spelling", () => {
    expect(sameZone(null, null)).toBe(true);
    expect(sameZone(null, "UTC")).toBe(false);
    expect(sameZone("America/Santiago", "america/santiago")).toBe(true);
    // Whichever spelling this engine prefers, the alias and the current name are one zone.
    expect(sameZone("Asia/Kolkata", "Asia/Calcutta")).toBe(true);
    expect(sameZone("Asia/Kolkata", "Europe/Lisbon")).toBe(false);
    expect(sameZone("Mars/Olympus", "Mars/Venus")).toBe(false);
  });
});

describe("isKnownTimeZone", () => {
  it("accepts IANA zones and refuses anything else", () => {
    expect(isKnownTimeZone("UTC")).toBe(true);
    expect(isKnownTimeZone("Asia/Kolkata")).toBe(true);
    expect(isKnownTimeZone("Not/AZone")).toBe(false);
    expect(isKnownTimeZone("")).toBe(false);
  });
});

describe("browserTimeZone", () => {
  it("names a zone Intl accepts", () => {
    expect(isKnownTimeZone(browserTimeZone())).toBe(true);
  });
});

describe("timeZoneOptions", () => {
  it("includes UTC and America/Santiago, sorted and unique", () => {
    const options = timeZoneOptions();
    expect(options).toContain("UTC");
    expect(options).toContain("America/Santiago");
    expect(options).toEqual([...options].sort());
    expect(new Set(options).size).toBe(options.length);
  });
});

describe("zoneClock", () => {
  // Mid-winter in Chile (no DST), monsoon in India (none ever): offsets are unambiguous.
  const at = new Date("2026-07-01T12:00:00Z");

  it("gives UTC its time and UTC+00:00", () => {
    expect(zoneClock("UTC", at)).toEqual({ time: "12:00", offset: "UTC+00:00" });
  });

  it("gives a half-hour positive offset", () => {
    expect(zoneClock("Asia/Kolkata", at)).toEqual({ time: "17:30", offset: "UTC+05:30" });
  });

  it("writes a negative offset with the minus sign U+2212", () => {
    expect(zoneClock("America/Santiago", at)).toEqual({ time: "08:00", offset: `UTC${OFFSET_MINUS}04:00` });
    expect(OFFSET_MINUS).toBe("−");
  });
});
