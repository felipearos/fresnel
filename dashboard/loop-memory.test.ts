import { describe, expect, it } from "vitest";

import { DEFAULT_LOOP_MEMORY, loopMemoryProblems, readLoopMemory } from "./loop-memory";

const GOOD_HIGH = ["10%", "100%", "4G", "999999G"];
const BAD_HIGH = ["0%", "9%", "101%", "0G", "3G", "1000000G"];
const GOOD_SWAP = ["0%", "100%", "0G", "1G"];
const BAD_SWAP = ["101%", "1000000G"];
/** Not a size in either field. */
const MISSPELT = ["", "050%", "00%", "04G", "50", "%", "1.5G", " 50%", "50% ", "50%\n", "50 %", "+50%", "-1G", "8g", "8GB", "8M", 50, null, undefined, ["50%"], {}];

describe("the loops' memory limit", () => {
  it("accepts its own defaults", () => {
    expect(loopMemoryProblems(DEFAULT_LOOP_MEMORY)).toEqual([]);
    expect(readLoopMemory(DEFAULT_LOOP_MEMORY)).toEqual({ high: "50%", swap: "25%" });
  });

  it.each(GOOD_HIGH)("accepts memory %j", (high) => {
    expect(loopMemoryProblems({ high, swap: "25%" })).toEqual([]);
    expect(readLoopMemory({ high, swap: "25%" })).toEqual({ high, swap: "25%" });
  });

  it.each(GOOD_SWAP)("accepts swap %j", (swap) => {
    expect(loopMemoryProblems({ high: "50%", swap })).toEqual([]);
    expect(readLoopMemory({ high: "50%", swap })).toEqual({ high: "50%", swap });
  });

  it("refuses bad memory, with the range, and loses the whole value", () => {
    for (const high of [...BAD_HIGH, ...MISSPELT]) {
      expect(loopMemoryProblems({ high, swap: "25%" }), JSON.stringify(high)).toEqual(["Memory must be 10% to 100%, or at least 4G, in whole numbers."]);
      expect(readLoopMemory({ high, swap: "25%" }), JSON.stringify(high)).toBeNull();
    }
  });

  it("refuses bad swap, with the range, and loses the whole value", () => {
    for (const swap of [...BAD_SWAP, ...MISSPELT]) {
      expect(loopMemoryProblems({ high: "50%", swap }), JSON.stringify(swap)).toEqual(["Swap must be 0% to 100%, or 0G or more, in whole numbers."]);
      expect(readLoopMemory({ high: "50%", swap }), JSON.stringify(swap)).toBeNull();
    }
  });

  it("names both fields when both are bad", () => {
    expect(loopMemoryProblems({ high: "3G", swap: "101%" })).toHaveLength(2);
  });

  it("reads off, and copies only the two fields", () => {
    expect(readLoopMemory("off")).toBe("off");
    expect(readLoopMemory({ high: "8G", swap: "2G", max: "9G" })).toEqual({ high: "8G", swap: "2G" });
  });

  it("reads anything else as null", () => {
    for (const value of [null, undefined, "", "on", "OFF", "50%", 50, true, [], ["50%", "25%"], {}, { high: "50%" }, { swap: "25%" }]) {
      expect(readLoopMemory(value), JSON.stringify(value)).toBeNull();
    }
  });
});
