// @vitest-environment node
/** Lists kept while nothing changed (`marked-reads.ts`), over an injected clock. */
import { describe, expect, it } from "vitest";

import { createMarkedReads, type ReadMark } from "./marked-reads";

const AGE = 600_000;
const settled = (mark: string): ReadMark => ({ mark, settled: true });

function setup() {
  const clock = { t: 1_000_000 };
  const reads = createMarkedReads({ maxAgeMs: AGE, now: () => clock.t });
  let loads = 0;
  /** One get; answers the list and whether it was read. */
  const get = async (mark: ReadMark | null, value: string[] | null = [`list ${loads + 1}`], keeps?: (value: string[]) => boolean) => {
    const before = loads;
    const list = await reads.get("k", mark, async () => ((loads += 1), value), keeps);
    return { list, read: loads > before };
  };
  return { clock, reads, get };
}

describe("a list under a mark", () => {
  it("is read once while the mark stands, and again when it moves", async () => {
    const { get } = setup();
    expect(await get(settled("a"))).toEqual({ list: ["list 1"], read: true });
    expect(await get(settled("a"))).toEqual({ list: ["list 1"], read: false });
    expect(await get(settled("b"))).toEqual({ list: ["list 2"], read: true });
    expect((await get(settled("a"))).read).toBe(true);
  });

  it("is read again once it is as old as it may get, counted from before the read", async () => {
    const { clock, get } = setup();
    await get(settled("a"));
    clock.t += AGE - 1;
    expect((await get(settled("a"))).read).toBe(false);
    clock.t += 1;
    expect((await get(settled("a"))).read).toBe(true);
  });

  it("is never kept from a change GitHub may not have settled, nor used without a mark", async () => {
    const { get } = setup();
    await get({ mark: "a", settled: false });
    expect((await get(settled("a"))).read).toBe(true);
    expect((await get(null)).read).toBe(true);
    // The read without a mark is the last word: what was kept before it is gone.
    expect((await get(settled("a"))).read).toBe(true);
  });

  it("is not kept when it was refused, when its caller says so, or once dropped", async () => {
    const { reads, get } = setup();
    expect(await get(settled("a"), null)).toEqual({ list: null, read: true });
    expect((await get(settled("a"), ["x"], (list) => list.length === 0)).read).toBe(true);
    expect((await get(settled("a"), [], (list) => list.length === 0)).read).toBe(true);
    expect((await get(settled("a"), [], (list) => list.length === 0)).read).toBe(false);
    reads.drop("k");
    expect((await get(settled("a"))).read).toBe(true);
  });
});
