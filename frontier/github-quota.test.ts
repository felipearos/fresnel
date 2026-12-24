import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { githubQuota, quotaRecordPath } from "./github-quota";

subprocessSuite("bun frontier/github-quota.ts, with a fake gh");

const START = Date.parse("2026-12-24T10:00:00Z");
const MINUTE = 60_000;
const NOT_LOW = { low: false, resetAt: null };

const seconds = (minute: number): number => (START + minute * MINUTE) / 1000;
const iso = (minute: number): string => new Date(START + minute * MINUTE).toISOString();
const lowUntil = (minute: number) => ({ low: true, resetAt: iso(minute) });

/** What `gh api --include` prints. The body disagrees on purpose: only the headers count. */
const response = (remaining: number, reset: number, status = "200 OK"): string =>
  `HTTP/2.0 ${status}\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n` +
  `{"data":{"rateLimit":{"remaining":${remaining === 0 ? 5000 : 0},"resetAt":"2020-01-01T00:00:00Z"}}}`;

/** One host: its state directory, its clock in minutes, and a gh that prints `stdout`. */
function host() {
  const env = { XDG_STATE_HOME: scratchDir("github-quota-") };
  const path = quotaRecordPath(env);
  const world = { minute: 0, stdout: "", calls: [] as string[][] };
  return {
    world,
    path,
    write: (text: string): void => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
    record: (windows: Record<string, unknown>, askedAt: number | null = null): string =>
      JSON.stringify({ version: 1, askedAt, windows }),
    read: () => JSON.parse(readFileSync(path, "utf8")) as { askedAt: number; windows: Record<string, number> },
    /** The record stays readable, and every write of it fails at once. */
    blockWrites: (): void => {
      mkdirSync(`${path}.${process.pid}.tmp`, { recursive: true });
    },
    ask: (gh?: () => Promise<string>) =>
      githubQuota({
        env,
        now: () => START + world.minute * MINUTE,
        gh: async (args) => {
          world.calls.push(args);
          return gh === undefined ? world.stdout : gh();
        },
      }),
  };
}

describe("judging the windows", () => {
  it.each([
    [999, lowUntil(30)],
    [1000, NOT_LOW],
  ])("%i points left", async (remaining, expected) => {
    const { world, ask } = host();
    world.stdout = response(remaining, seconds(30));
    expect(await ask()).toEqual(expected);
    expect(world.calls).toEqual([["api", "graphql", "--include", "-f", "query={ rateLimit { remaining resetAt } }"]]);
  });

  it("is low when one window of two is, and stays so while the other one answers", async () => {
    const { world, ask, read } = host();
    world.stdout = response(10, seconds(30));
    await ask();
    world.minute = 2;
    world.stdout = response(4000, seconds(50));
    expect(await ask()).toEqual(lowUntil(30));
    expect(read().windows).toEqual({ [seconds(30)]: 10, [seconds(50)]: 4000 });
  });

  it("names the latest reset among the low windows only", async () => {
    const { write, record, ask } = host();
    write(record({ [seconds(20)]: 5, [seconds(40)]: 900, [seconds(55)]: 4000 }, START));
    expect(await ask()).toEqual(lowUntil(40));
  });

  it("keeps the newest count of a window", async () => {
    const { world, write, record, ask } = host();
    write(record({ [seconds(30)]: 1200 }));
    world.stdout = response(800, seconds(30));
    expect(await ask()).toEqual(lowUntil(30));
  });

  it("ignores a window past its reset, and drops it at the next write", async () => {
    const { world, write, record, ask, read } = host();
    write(record({ [seconds(10)]: 0 }, START + 10 * MINUTE));
    world.minute = 10;
    expect(await ask()).toEqual(NOT_LOW);
    expect(world.calls).toEqual([]);
    world.minute = 11;
    world.stdout = response(4000, seconds(60));
    expect(await ask()).toEqual(NOT_LOW);
    expect(read().windows).toEqual({ [seconds(60)]: 4000 });
  });
});

describe("the record", () => {
  it.each([
    ["missing", null],
    ["not JSON", "{ half a rec"],
    ["another shape", "[1, 2]"],
    ["entries of another type", JSON.stringify({ version: 1, askedAt: "now", windows: { soon: 3, [seconds(30)]: "few", "99999999999999999": 1 } })],
  ])("%s: not low, and the next answer repairs it", async (_name, text) => {
    const { world, write, ask } = host();
    if (text !== null) write(text);
    expect(await ask()).toEqual(NOT_LOW);
    expect(world.calls).toHaveLength(1);
    world.minute = 1;
    world.stdout = response(3, seconds(30));
    expect(await ask()).toEqual(lowUntil(30));
  });

  it("is not low when its directory cannot be made", async () => {
    const { world, path, ask } = host();
    writeFileSync(dirname(path), "a file where the directory should be");
    world.stdout = response(0, seconds(30));
    expect(await ask()).toEqual(NOT_LOW);
    expect(world.calls).toEqual([]);
  });

  it("is not low when the ask cannot be claimed, even with a low window on record", async () => {
    const { world, write, record, blockWrites, ask } = host();
    write(record({ [seconds(30)]: 0 }));
    blockWrites();
    expect(await ask()).toEqual(NOT_LOW);
    expect(world.calls).toEqual([]);
  });

  it("is not low when the answer cannot be written, even with a low window on record", async () => {
    const { world, write, record, blockWrites, ask } = host();
    write(record({ [seconds(30)]: 0 }));
    const answer = async (): Promise<string> => {
      blockWrites();
      return response(0, seconds(30));
    };
    expect(await ask(answer)).toEqual(NOT_LOW);
    expect(world.calls).toHaveLength(1);
  });

  it("keeps what another loop wrote while gh ran, and does not hold the lock meanwhile", async () => {
    const { path, write, record, ask, read } = host();
    const answer = async (): Promise<string> => {
      expect(existsSync(`${path}.lock`)).toBe(false);
      write(record({ [seconds(40)]: 7 }, START));
      return response(4000, seconds(30));
    };
    expect(await ask(answer)).toEqual(lowUntil(40));
    expect(read().windows).toEqual({ [seconds(30)]: 4000, [seconds(40)]: 7 });
  });
});

describe("a read that fails", () => {
  it("counts when it was refused with the quota in its headers", async () => {
    const { world, ask } = host();
    world.stdout = response(0, seconds(30), "403 Forbidden");
    expect(await ask()).toEqual(lowUntil(30));
  });

  it("leaves the windows on record to judge when it has no headers", async () => {
    const { world, write, record, ask } = host();
    write(record({ [seconds(30)]: 4000 }));
    expect(await ask()).toEqual(NOT_LOW);
    write(record({ [seconds(30)]: 12 }));
    expect(await ask()).toEqual(lowUntil(30));
    expect(world.calls).toHaveLength(2);
  });

  it("is not low when gh rejects", async () => {
    const { ask } = host();
    expect(await ask(() => Promise.reject(new Error("no gh")))).toEqual(NOT_LOW);
  });
});

describe("asking at most once a minute", () => {
  it("makes one call for two loops that ask together", async () => {
    const { world, ask } = host();
    world.stdout = response(0, seconds(30));
    await Promise.all([ask(), ask()]);
    expect(world.calls).toHaveLength(1);
    expect(await ask()).toEqual(lowUntil(30));
    expect(world.calls).toHaveLength(1);
  });

  it("counts a failed read, and asks again after 60 s", async () => {
    const { world, ask } = host();
    await ask();
    world.minute = 59 / 60;
    await ask();
    expect(world.calls).toHaveLength(1);
    world.minute = 1;
    await ask();
    expect(world.calls).toHaveLength(2);
  });

  it("needs no lock to see that another loop has just asked", async () => {
    const { world, path, write, record, ask } = host();
    write(record({ [seconds(30)]: 1 }, START));
    writeFileSync(`${path}.lock`, "");
    expect(await ask()).toEqual(lowUntil(30));
    expect(world.calls).toEqual([]);
  });

  it("asks when the last ask is in the future", async () => {
    const { world, write, record, ask, read } = host();
    write(record({}, START + 1));
    await ask();
    expect(world.calls).toHaveLength(1);
    expect(read().askedAt).toBe(START);
  });
});

describe("the CLI", () => {
  const RESET = Date.parse("2099-01-01T00:00:00Z") / 1000;
  const LOW_LINE = '{"low":true,"resetAt":"2099-01-01T00:00:00.000Z"}\n';

  /** Runs it with a `gh` that prints `stdout` and exits 1. */
  function cli(stdout: string, windows?: Record<string, number>) {
    const root = scratchDir("github-quota-cli-");
    const env = { ...process.env, XDG_STATE_HOME: join(root, "state"), PATH: `${root}:${process.env.PATH}` };
    writeFileSync(join(root, "answer"), stdout);
    writeFileSync(join(root, "gh"), `#!/bin/sh\ncat "${join(root, "answer")}"\necho refused >&2\nexit 1\n`, { mode: 0o755 });
    if (windows !== undefined) {
      mkdirSync(dirname(quotaRecordPath(env)), { recursive: true });
      writeFileSync(quotaRecordPath(env), JSON.stringify({ version: 1, askedAt: Date.now(), windows }));
    }
    const run = spawnSync("bun", [join(import.meta.dirname, "github-quota.ts"), "--json"], { env, encoding: "utf8" });
    return { stdout: run.stdout, status: run.status };
  }

  it("prints a low record", () => {
    expect(cli("", { [RESET]: 12 })).toEqual({ stdout: LOW_LINE, status: 0 });
  });

  it("is not low with no record and a gh that fails", () => {
    expect(cli("")).toEqual({ stdout: '{"low":false,"resetAt":null}\n', status: 0 });
  });

  it("reads the headers of a gh that was refused", () => {
    expect(cli(response(0, RESET, "403 Forbidden"))).toEqual({ stdout: LOW_LINE, status: 0 });
  });
});
