/** What the page says of the cap on a project's open pull requests (#928). */
import { describe, expect, it } from "vitest";

import { capCount, capHeld, capHolds, capNote, capParts, countFor, typedCap } from "./cap-model";

const FULL = { max: 6, open: 6, pulls: 5, claims: 1 };
const ROOM = { max: 6, open: 1, pulls: 1, claims: 0 };
const BLIND = { unread: "the open pull requests of example-org/acme-web could not be read: HTTP 502" };

describe("the cap", () => {
  it("holds when it is full or cannot be counted, as the gate does, and never without one", () => {
    expect([FULL, { ...FULL, open: 7 }, BLIND, ROOM, undefined].map(capHolds)).toEqual([true, true, true, false, false]);
  });

  it("is said with its count and what the count is made of", () => {
    expect([capCount(FULL), capParts(FULL)]).toEqual(["6 of 6 open", "5 pull requests and 1 ticket being built with none yet"]);
    expect([capCount(ROOM), capParts(ROOM)]).toEqual(["1 of 6 open", "1 pull request"]);
    expect([capNote(undefined), capNote(ROOM)]).toEqual([null, null]);
    expect(capNote(FULL)).toMatch(/^No new ticket is claimed: 6 of 6 open/);
    expect(capNote(BLIND)).toContain("example-org/acme-web");
  });

  it("is not shown against another cap than the one just set", () => {
    expect([countFor(6, FULL), countFor(3, FULL), countFor(3, BLIND), countFor(3, undefined)]).toEqual([FULL, undefined, BLIND, undefined]);
  });

  it("is what holds a running coder that looks for a ticket, and nobody else", () => {
    const looking = { role: "coder", stage: "gate", supervisor: "alive", claims: [] } as unknown as Parameters<typeof capHeld>[0];
    expect(capHeld(looking, FULL)).toBe("6 of 6 open");
    expect(capHeld(looking, ROOM)).toBeNull();
    const others = [{ role: "triager" }, { stage: "iteration" }, { supervisor: "dead" }, { claims: [{ status: "active" }] }] as unknown as Partial<typeof looking>[];
    for (const over of others) expect(capHeld({ ...looking, ...over }, FULL), JSON.stringify(over)).toBeNull();
  });

  it("is typed as a whole number, or left empty for none", () => {
    expect([" 6 ", "", "  "].map(typedCap)).toEqual([6, null, null]);
    for (const text of ["0", "-1", "1.5", "six", "10000"]) expect(typedCap(text), text).toBeUndefined();
  });
});
