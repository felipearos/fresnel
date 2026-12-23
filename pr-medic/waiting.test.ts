// @vitest-environment node
import { describe, expect, it } from "vitest";

import { newestWait, waitMarker, waitOn } from "./waiting";

const HEAD = "a".repeat(40);
const MARK = waitMarker("medi", HEAD, 12, 1000);
const AT = "2026-12-23T10:00:00Z";

describe("the marker", () => {
  it("is one line of text, read back whole with the comment's own time", () => {
    expect(MARK).toBe(`<!-- pr-medic:wait medi ${HEAD} on=12 at=1000 -->`);
    expect(newestWait([{ body: `waits for the schema\n\n${MARK}\n`, createdAt: AT, viewerDidAuthor: true }])).toEqual({
      mark: MARK,
      loop: "medi",
      head: HEAD,
      on: 12,
      atMs: Date.parse(AT),
    });
  });
});

describe("the newest wait", () => {
  it("is the last one in comment order, whatever its time says", () => {
    const later = waitMarker("mede", HEAD, 13, 500);
    expect(newestWait([{ body: MARK, createdAt: AT }, { body: later }, { body: "thanks" }])).toMatchObject({ mark: later, loop: "mede", on: 13, atMs: 0 });
    expect(newestWait([{ body: `${MARK}\n${later}` }])?.on).toBe(13);
  });

  it("ignores another login's marker", () => {
    const forged = { body: waitMarker("medi", HEAD, 99, 2000), viewerDidAuthor: false };
    expect(newestWait([{ body: MARK }, forged])?.on).toBe(12);
    expect(newestWait([forged])).toBeNull();
  });

  it("reads odd shapes as no wait, and never throws", () => {
    for (const odd of [undefined, null, "x", {}, [], [null, undefined, 3, "x", {}, { body: null }, { body: 7 }]]) {
      expect(newestWait(odd)).toBeNull();
    }
    for (const body of [MARK.replace("on=12", "on=0"), MARK.replace("on=12", "on=x"), MARK.replace(" at=1000", ""), `<!-- pr-medic:done medi ${HEAD} -->`]) {
      expect(newestWait([{ body }])).toBeNull();
    }
    expect(newestWait([{ body: MARK, createdAt: "yesterday" }])?.atMs).toBe(0);
    expect(newestWait([{ body: MARK, createdAt: 5 }])?.atMs).toBe(0);
  });
});

describe("what a pull request waits on", () => {
  const wait = newestWait([{ body: MARK }]);

  it("needs the label and a marker on the current head", () => {
    expect(waitOn(["bug", "waits-on-pr"], wait, HEAD)).toBe(12);
    expect(waitOn(["bug"], wait, HEAD)).toBeNull();
    expect(waitOn(["waits-on-pr"], null, HEAD)).toBeNull();
    expect(waitOn(["waits-on-pr"], wait, "b".repeat(40))).toBeNull();
  });
});
