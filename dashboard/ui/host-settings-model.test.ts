// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { CommandError, Result } from "./command-model";
import { createFormDraftSession } from "./form-draft-session";
import {
  canonicalZone,
  browserTimeZone,
  effectiveTimeZone,
  hostTimeZoneFields,
  isKnownTimeZone,
  OFFSET_MINUS,
  sameZone,
  timeZoneChangedCount,
  timeZoneFormFromView,
  timeZoneOptions,
  timeZoneProblems,
  wantedZone,
  zoneClock,
  type TimeZoneForm,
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

const automatic = (typed = ""): TimeZoneForm => ({ mode: "automatic", typed });
const named = (typed: string): TimeZoneForm => ({ mode: "named", typed });

describe("timeZoneFormFromView", () => {
  it("seeds Automatic from a null zone and a named form from a stored one", () => {
    expect(timeZoneFormFromView({ version: 1, timeZone: null, loopMemory: null, ticketApps: true })).toEqual({ mode: "automatic", typed: "" });
    expect(timeZoneFormFromView({ version: 1, timeZone: "America/Santiago", loopMemory: null, ticketApps: true })).toEqual({ mode: "named", typed: "America/Santiago" });
  });
});

describe("wantedZone", () => {
  it("is null for Automatic, whatever is typed, and the trimmed text for a named zone", () => {
    expect(wantedZone(automatic("Europe/Lisbon"))).toBeNull();
    expect(wantedZone(named("  Europe/Lisbon "))).toBe("Europe/Lisbon");
  });
});

describe("timeZoneChangedCount", () => {
  it("counts no change for one zone, however it is spelled", () => {
    expect(timeZoneChangedCount(named("America/Santiago"), named("America/Santiago"))).toBe(0);
    expect(timeZoneChangedCount(named("america/santiago"), named("America/Santiago"))).toBe(0);
    // Whichever spelling this engine prefers, the alias is the same zone.
    expect(timeZoneChangedCount(named("Asia/Calcutta"), named("Asia/Kolkata"))).toBe(0);
  });

  it("counts no change between two Automatic forms with different leftover text", () => {
    expect(timeZoneChangedCount(automatic(""), automatic("Europe/Lisbon"))).toBe(0);
  });

  it("counts one change between Automatic and a named zone, or two zones", () => {
    expect(timeZoneChangedCount(automatic(), named("UTC"))).toBe(1);
    expect(timeZoneChangedCount(named("UTC"), named("Europe/Lisbon"))).toBe(1);
  });
});

describe("timeZoneProblems", () => {
  const problem = ["Not a time zone this browser knows: pick one from the list."];

  it("refuses a named zone the browser does not know, or none at all", () => {
    expect(timeZoneProblems(named("Mars/Olympus"))).toEqual(problem);
    expect(timeZoneProblems(named("   "))).toEqual(problem);
  });

  it("accepts a known named zone and Automatic, whatever text Automatic leaves behind", () => {
    expect(timeZoneProblems(named("Europe/Lisbon"))).toEqual([]);
    expect(timeZoneProblems(automatic("Mars/Olympus"))).toEqual([]);
  });
});

describe("hostTimeZoneFields", () => {
  it("builds no body for a form with a problem, and says why it was not saved", () => {
    expect(hostTimeZoneFields.body(named("Mars/Olympus"))).toBeNull();
    expect(hostTimeZoneFields.notSaved(named("Mars/Olympus"))).toEqual({
      tone: "bad",
      text: "Not saved: Not a time zone this browser knows: pick one from the list.",
    });
  });

  it("sends the trimmed zone, or null for Automatic", () => {
    expect(hostTimeZoneFields.body(named(" Europe/Lisbon "))).toEqual({ timeZone: "Europe/Lisbon" });
    expect(hostTimeZoneFields.body(automatic("Europe/Lisbon"))).toEqual({ timeZone: null });
  });

  it("reads an answer only when it carries a zone or Automatic", () => {
    expect(hostTimeZoneFields.answer({ version: 1, timeZone: null })).toEqual({ version: 1, timeZone: null });
    expect(hostTimeZoneFields.answer({ version: 1, timeZone: "UTC" })).toEqual({ version: 1, timeZone: "UTC" });
    expect(hostTimeZoneFields.answer(null)).toBeNull();
    expect(hostTimeZoneFields.answer(undefined)).toBeNull();
    expect(hostTimeZoneFields.answer("")).toBeNull();
    expect(hostTimeZoneFields.answer({})).toBeNull();
    expect(hostTimeZoneFields.answer({ timeZone: 3 })).toBeNull();
  });

  it("settles a read answer as a landed save", () => {
    expect(hostTimeZoneFields.settle({ version: 1, timeZone: "UTC", loopMemory: null, ticketApps: true })).toEqual({ landed: true, notice: { tone: "neutral", text: "Saved" } });
  });

  it("has no always-follow field", () => {
    expect(hostTimeZoneFields.follows).toBeUndefined();
  });

  it("refuses an empty answer through the session and re-reads", async () => {
    let refreshed = 0;
    const empty: Result<unknown, CommandError> = { ok: true, value: null };
    const session = createFormDraftSession(hostTimeZoneFields, {
      send: () => Promise.resolve(empty),
      refresh: () => {
        refreshed += 1;
      },
      now: () => 0,
    });
    session.read({ version: 1, timeZone: null, loopMemory: null, ticketApps: true });
    session.edit(named("Europe/Lisbon"));
    await session.save();
    expect(session.snapshot().outcome?.kind).toBe("refused");
    expect(session.snapshot().awaitingRead).toBe(false);
    expect(refreshed).toBe(1);
  });
});
