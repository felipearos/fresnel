// @vitest-environment node
import { describe, expect, it } from "vitest";

import { createNotes, type FrameClock, oldDataBehind, oldDataOf, oldDataTime, oldDataWords, oldest, sameOldData } from "./page-frame-model";
import type { Read } from "./query-reads";

const EARLY = new Date("2026-11-03T09:15:00.000Z");
const LATE = new Date("2026-11-03T12:00:00.000Z");

describe("createNotes", () => {
  it("keeps the order they first spoke, also when one changes its words", () => {
    const notes = createNotes<string>();
    notes.say("a", "one");
    notes.say("b", "two");
    notes.say("a", "three");
    expect(notes.all()).toEqual(["three", "two"]);
  });

  it("keeps the same array, and tells nobody, when nothing changed", () => {
    const notes = createNotes(sameOldData);
    let told = 0;
    notes.subscribe(() => (told += 1));
    notes.say("a", { at: EARLY });
    const before = notes.all();
    notes.say("a", { at: new Date(EARLY) });
    notes.say("b", null);
    expect(notes.all()).toBe(before);
    expect(told).toBe(1);
  });

  it("takes back what was said on null, and only that", () => {
    const notes = createNotes<string>();
    notes.say("a", "one");
    notes.say("b", "two");
    notes.say("a", null);
    expect(notes.all()).toEqual(["two"]);
  });

  it("stops telling a listener that left", () => {
    const notes = createNotes<string>();
    let told = 0;
    const leave = notes.subscribe(() => (told += 1));
    notes.say("a", "one");
    leave();
    notes.say("a", "two");
    expect(told).toBe(1);
  });
});

describe("oldDataOf", () => {
  const failed = { state: "error", message: "adapter down", status: 503 } as const;
  const cases: [string, Read<unknown>, ReturnType<typeof oldDataOf>][] = [
    ["loading", { state: "loading" }, null],
    ["ready", { state: "ready", data: { n: 1 }, at: LATE, snapshotAt: null }, null],
    ["failed with nothing to show", { ...failed, data: null }, null],
    ["failed over data", { ...failed, data: { n: 1 }, at: EARLY }, { at: EARLY }],
    ["failed over data of unknown age", { ...failed, data: { n: 1 } }, { at: null }],
  ];
  it.each(cases)("%s", (_name, read, old) => {
    expect(oldDataOf(read)).toEqual(old);
  });
});

describe("oldDataBehind", () => {
  const good: Read<unknown> = { state: "ready", data: { n: 1 }, at: EARLY, snapshotAt: null };
  const failed: Read<unknown> = { state: "error", message: "adapter down", status: 503, data: null };
  const stale: Read<unknown> = { ...failed, data: { n: 1 }, at: LATE };
  const cases: [string, Read<unknown>, Read<unknown> | null, ReturnType<typeof oldDataBehind>][] = [
    ["a filter that failed over another's good answer", failed, good, { at: EARLY }],
    ["a filter that failed over another's old answer", failed, stale, { at: LATE }],
    ["a filter that failed over its own answer", stale, good, { at: LATE }],
    ["a filter still loading over a good answer", { state: "loading" }, good, null],
    ["a filter still loading over an old answer", { state: "loading" }, stale, { at: LATE }],
    ["a filter that answered", good, stale, null],
    ["nothing kept", failed, null, null],
  ];
  it.each(cases)("%s", (_name, read, last, old) => {
    expect(oldDataBehind(read, last)).toEqual(old);
  });
});

describe("oldest", () => {
  const early = { at: EARLY };
  const late = { at: LATE };
  const unknown = { at: null };
  const cases: [string, Parameters<typeof oldest>[0], ReturnType<typeof oldest>][] = [
    ["none", [], null],
    ["only good reads", [null, null], null],
    ["the earliest, wherever it is", [late, null, early], early],
    ["the earliest first", [early, late], early],
    ["a known time over an unknown one before it", [unknown, late], late],
    ["a known time over an unknown one after it", [late, unknown], late],
    ["an unknown one when it is alone", [null, unknown], unknown],
  ];
  it.each(cases)("%s", (_name, list, found) => {
    expect(oldest(list)).toBe(found);
  });
});

describe("the line's words", () => {
  const clock: FrameClock = {
    date: (at) => at.toISOString().slice(0, 10),
    time: (at) => at.toISOString().slice(11, 16),
    dayTime: (at) => at.toISOString().slice(5, 16).replace("T", " "),
  };

  it("gives the time alone today, and the day with it on another day", () => {
    expect(oldDataTime({ at: EARLY }, LATE, clock)).toBe("09:15");
    expect(oldDataTime({ at: EARLY }, new Date("2026-11-04T08:00:00.000Z"), clock)).toBe("11-03 09:15");
    expect(oldDataTime({ at: null }, LATE, clock)).toBeNull();
  });

  it("names the time when there is one", () => {
    expect(oldDataWords("09:15")).toBe("Data from 09:15, the last read failed");
    expect(oldDataWords(null)).toBe("Old data, the last read failed");
  });
});
