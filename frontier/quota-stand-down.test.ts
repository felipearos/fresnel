import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import type { GithubQuota } from "./github-quota";
import { forgetStandDown, standDown, standDownPath } from "./quota-stand-down";

const START = Date.parse("2026-12-24T10:00:00Z");
const MINUTE = 60_000;
const RESET = "2026-12-24T18:00:00.000Z";
const LOW: GithubQuota = { low: true, resetAt: RESET };
const NOT_LOW: GithubQuota = { low: false, resetAt: null };

const at = (minute: number): number => START + minute * MINUTE;

/** One host. Its polls share nothing but the disk, so each is as good as a new gate process. */
function host() {
  const env = { XDG_STATE_HOME: scratchDir("quota-stand-down-") };
  const path = standDownPath(env);
  mkdirSync(dirname(path), { recursive: true });
  return {
    path,
    write: (text: string): void => writeFileSync(path, text),
    record: (loops: Record<string, unknown>): void => writeFileSync(path, JSON.stringify({ version: 1, loops })),
    loops: () => (JSON.parse(readFileSync(path, "utf8")) as { loops: Record<string, number> }).loops,
    /** The record stays readable, and every write of it fails at once. */
    blockWrites: (): void => {
      mkdirSync(`${path}.${process.pid}.tmp`);
    },
    poll: (minute: number, quota: GithubQuota = LOW, root = "/a") =>
      standDown({ root, env, now: () => at(minute), quota: async () => quota }),
    forget: (minute: number, root = "/a") => forgetStandDown({ root, env, now: () => at(minute) }),
  };
}

describe("standing down", () => {
  it("does not while the quota is not low, and writes nothing", async () => {
    const { poll, path } = host();
    expect(await poll(0, NOT_LOW)).toBeNull();
    expect(statSync(path, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("lasts under 60 minutes, lets one poll through, and starts again", async () => {
    const { poll, loops } = host();
    expect(await poll(0)).toBe(RESET);
    expect(loops()).toEqual({ "/a": at(0) });
    expect(await poll(59)).toBe(RESET);
    expect(loops()).toEqual({ "/a": at(0) });
    expect(await poll(60)).toBeNull();
    expect(loops()).toEqual({ "/a": at(60) });
    expect(await poll(61)).toBe(RESET);
    expect(await poll(119)).toBe(RESET);
    expect(await poll(120)).toBeNull();
  });

  it("does not write while nothing changes", async () => {
    const { poll, record, blockWrites } = host();
    record({ "/a": at(0) });
    blockWrites();
    // A write would fail, and a failed write does not stand down.
    expect(await poll(30)).toBe(RESET);
  });

  it("starts a new hour after the quota recovered", async () => {
    const { poll, loops } = host();
    await poll(0);
    expect(await poll(30, NOT_LOW)).toBeNull();
    expect(loops()).toEqual({});
    expect(await poll(70)).toBe(RESET);
    expect(loops()).toEqual({ "/a": at(70) });
  });

  it("starts again from now when its start is in the future", async () => {
    const { poll, record, loops } = host();
    record({ "/a": at(500) });
    expect(await poll(0)).toBe(RESET);
    expect(loops()).toEqual({ "/a": at(0) });
  });

  it("keeps two worktrees apart", async () => {
    const { poll, loops } = host();
    await poll(0, LOW, "/a");
    await poll(40, LOW, "/b");
    expect(await poll(60, LOW, "/a")).toBeNull();
    expect(await poll(60, LOW, "/b")).toBe(RESET);
    await poll(61, NOT_LOW, "/a");
    expect(loops()).toEqual({ "/b": at(40) });
  });

  it("drops the entries of other loops older than a day", async () => {
    const { poll, record, loops } = host();
    record({ "/gone": at(-24 * 60 - 1), "/there": at(-24 * 60 + 1), "/bad": "x" });
    await poll(0);
    expect(loops()).toEqual({ "/a": at(0), "/there": at(-24 * 60 + 1) });
  });
});

describe("a record that cannot be used", () => {
  it.each([
    ["not JSON", "{"],
    ["another shape", "[]"],
    ["another version", '{"version":2,"loops":{}}'],
    ["a start that is no number", '{"version":1,"loops":{"/a":"soon"}}'],
  ])("does not stand down on %s, and repairs it for the next poll", async (_name, text) => {
    const { poll, write } = host();
    write(text);
    expect(await poll(0)).toBeNull();
    expect(await poll(1)).toBe(RESET);
  });

  it("does not stand down when the record cannot be read or replaced", async () => {
    const { poll, forget, path } = host();
    mkdirSync(path);
    expect(await poll(0)).toBeNull();
    expect(await poll(1)).toBeNull();
    await expect(forget(2)).resolves.toBeUndefined();
  });

  it("does not stand down when the start cannot be written", async () => {
    const { poll, blockWrites } = host();
    blockWrites();
    expect(await poll(0)).toBeNull();
  });

  it("does not stand down when the quota read throws", async () => {
    const env = { XDG_STATE_HOME: scratchDir("quota-stand-down-") };
    const quota = () => Promise.reject(new Error("no quota"));
    expect(await standDown({ root: "/a", env, quota })).toBeNull();
  });
});

describe("forgetting the start", () => {
  it("gives the next stand-down a whole hour, and leaves the other loops alone", async () => {
    const { poll, forget, loops } = host();
    await poll(0, LOW, "/a");
    await poll(0, LOW, "/b");
    await forget(50);
    expect(loops()).toEqual({ "/b": at(0) });
    expect(await poll(55)).toBe(RESET);
    expect(await poll(100)).toBe(RESET);
    expect(await poll(115)).toBeNull();
  });

  it("writes nothing when there is no start", async () => {
    const { forget, path } = host();
    await forget(0);
    expect(statSync(path, { throwIfNoEntry: false })).toBeUndefined();
  });
});
