import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SECONDS, shardOf } from "./test-shards";

const light = Array.from({ length: 50 }, (_, i) => `loop/light-${i}.test.ts`);
const all = [...Object.keys(SECONDS), ...light];
const seconds = (paths: string[]): number => paths.reduce((sum, path) => sum + (SECONDS[path] ?? 1), 0);

describe("shardOf", () => {
  it("runs every file in exactly one shard, whatever the count", () => {
    for (const count of [1, 2, 3, 4, 7]) {
      const shards = Array.from({ length: count }, (_, i) => shardOf(all, i + 1, count));
      expect(shards.flat().sort(), `${count} shards`).toEqual([...all].sort());
    }
  });

  it("gives the same split whatever order the files are listed in", () => {
    for (const index of [1, 2, 3, 4]) expect(shardOf([...all].reverse(), index, 4)).toEqual(shardOf(all, index, 4));
  });

  it("evens the shards out by time, not by number of files", () => {
    const loads = [1, 2, 3, 4].map((index) => seconds(shardOf(all, index, 4)));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(5);
  });

  it("leaves a shard empty when there are fewer files than shards", () => {
    expect(shardOf(["a.test.ts"], 1, 4)).toEqual(["a.test.ts"]);
    expect(shardOf(["a.test.ts"], 2, 4)).toEqual([]);
  });

  it("times only suites that exist: a renamed one takes its figure along", () => {
    const root = join(import.meta.dirname, "..");
    expect(Object.keys(SECONDS).filter((path) => !existsSync(join(root, path)))).toEqual([]);
  });
});
