import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fileClosedCensusStore, syncClosedIssues, type ClosedCensusStore } from "./closed-census";
import { CLOSED_ISSUE_CENSUS_LIMIT, createGithubTracker } from "./github";
import type { TrackerClosedIssue } from "./types";

const REPO = "acme/widgets";
// An hour ago, on the real clock: the adapter tests run on it, and a cache
// stamped in the future or six hours back is (by design) not used.
const T0 = Math.floor((Date.now() - 60 * 60 * 1000) / 1000) * 1000 + 123;
const since = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const FULL_ARGV = ["issue", "list", "--repo", REPO, "--state", "closed", "--limit", String(CLOSED_ISSUE_CENSUS_LIMIT), "--json", "number,title,body"];
const deltaArgv = (since: string): string[] => [
  "api", "--paginate", `repos/${REPO}/issues?state=all&since=${since}&per_page=100`,
  "--jq", ".[] | select(.pull_request | not) | {number, title, body: (.body // \"\"), state}",
];

function memoryStore(text: string | null = null): ClosedCensusStore & { text: string | null; saves: number } {
  const store = {
    text,
    saves: 0,
    load: () => store.text,
    save: (next: string) => {
      store.saves++;
      store.text = next;
    },
  };
  return store;
}

const issue = (number: number, body = ""): TrackerClosedIssue => ({ number, title: `Issue ${number}`, body });
const cacheText = (issues: TrackerClosedIssue[], over: Record<string, unknown> = {}): string =>
  JSON.stringify({ version: 1, scope: REPO, syncedAt: new Date(T0).toISOString(), fullAt: new Date(T0).toISOString(), issues, ...over });

/** An adapter over a scripted gh: the full read and the delta answer what the test says. */
function adapter(store: ClosedCensusStore, answers: { full?: unknown[]; delta?: unknown[] | Error }) {
  const calls: string[][] = [];
  const read = async (args: string[]): Promise<string> => {
    calls.push(args);
    if (args[0] === "api") {
      if (answers.delta instanceof Error) throw answers.delta;
      // `--paginate --jq` prints one compact object per line.
      return (answers.delta ?? []).map((row) => JSON.stringify(row)).join("\n");
    }
    return JSON.stringify(answers.full ?? []);
  };
  return { calls, tracker: createGithubTracker({ repo: REPO, owner: "felipe", gh: read, read, closedCensus: store }) };
}

describe("the GitHub closed census through the cache", () => {
  it("reads in full with exactly today's argv on a cold cache, and caches the answer", async () => {
    const store = memoryStore();
    const { calls, tracker } = adapter(store, { full: [issue(9), issue(4)] });
    expect(await tracker.closedIssues()).toEqual([issue(9), issue(4)]);
    expect(calls).toEqual([FULL_ARGV]);
    const cache = JSON.parse(store.text!);
    expect(cache).toMatchObject({ version: 1, scope: REPO, issues: [issue(9), issue(4)] });
  });

  it("reads the same argv with no cache store at all", async () => {
    const calls: string[][] = [];
    const read = async (args: string[]): Promise<string> => {
      calls.push(args);
      return JSON.stringify([issue(4)]);
    };
    expect(await createGithubTracker({ repo: REPO, owner: "felipe", gh: read, read }).closedIssues()).toEqual([issue(4)]);
    expect(calls).toEqual([FULL_ARGV]);
  });

  it("asks a warm cache only for what changed since ten minutes before the last sync", async () => {
    const store = memoryStore(cacheText([issue(4)]));
    const { calls, tracker } = adapter(store, { delta: [] });
    expect(await tracker.closedIssues()).toEqual([issue(4)]);
    expect(calls).toEqual([deltaArgv(since(T0 - 10 * 60 * 1000))]);
  });

  it("merges a new close, an edited body and a reopen into the cache", async () => {
    const store = memoryStore(cacheText([issue(7), issue(4), issue(2)]));
    const delta = [
      { ...issue(9), state: "CLOSED" },
      { ...issue(4, "edited"), state: "CLOSED" },
      { ...issue(7), state: "OPEN" },
      { ...issue(8), state: "OPEN" },
    ];
    const { tracker } = adapter(store, { delta });
    const expected = [issue(9), issue(4, "edited"), issue(2)];
    expect(await tracker.closedIssues()).toEqual(expected);
    expect(JSON.parse(store.text!).issues).toEqual(expected);
  });

  it("stamps the sync with the time before the read, not after", async () => {
    const store = memoryStore();
    let clock = T0;
    await syncClosedIssues({
      store,
      scope: REPO,
      limit: 10,
      now: () => clock,
      full: async () => {
        clock += 60_000;
        return [issue(1)];
      },
      delta: async () => [],
    });
    expect(JSON.parse(store.text!).syncedAt).toBe(new Date(T0).toISOString());
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["a wrong version", cacheText([issue(1)], { version: 2 })],
    ["another scope", cacheText([issue(1)], { scope: "acme/other" })],
    ["a wrong shape", cacheText([issue(1)], { issues: [{ number: "1" }] })],
  ])("reads in full and rewrites the cache on %s", async (_, text) => {
    const store = memoryStore(text);
    const { calls, tracker } = adapter(store, { full: [issue(4)] });
    expect(await tracker.closedIssues()).toEqual([issue(4)]);
    expect(calls).toEqual([FULL_ARGV]);
    expect(JSON.parse(store.text!)).toMatchObject({ version: 1, scope: REPO, issues: [issue(4)] });
  });

  it("reads in full and rewrites the cache when the store cannot load", async () => {
    const store = memoryStore();
    store.load = () => {
      throw new Error("EACCES");
    };
    const { calls, tracker } = adapter(store, { full: [issue(4)] });
    expect(await tracker.closedIssues()).toEqual([issue(4)]);
    expect(calls).toEqual([FULL_ARGV]);
    expect(store.saves).toBe(1);
  });

  it("still answers when the cache cannot be saved, and warns", async () => {
    const warnings: string[] = [];
    const result = await syncClosedIssues({
      store: { load: () => null, save: () => { throw new Error("ENOSPC"); } },
      scope: REPO,
      limit: 10,
      full: async () => [issue(4)],
      delta: async () => [],
      warn: (message) => warnings.push(message),
    });
    expect(result).toEqual([issue(4)]);
    expect(warnings.join("\n")).toContain("ENOSPC");
  });

  it("reads in full when the delta reaches the limit, since it may be truncated", async () => {
    const store = memoryStore(cacheText([issue(1)]));
    const calls: string[] = [];
    const result = await syncClosedIssues({
      store,
      scope: REPO,
      limit: 2,
      now: () => T0,
      full: async () => {
        calls.push("full");
        return [issue(3), issue(1)];
      },
      delta: async () => {
        calls.push("delta");
        return [{ ...issue(3), state: "CLOSED" }, { ...issue(2), state: "OPEN" }];
      },
    });
    expect(calls).toEqual(["delta", "full"]);
    expect(result).toEqual([issue(3), issue(1)]);
    expect(JSON.parse(store.text!).issues).toEqual([issue(3), issue(1)]);
  });

  it("reads in full when the delta fails", async () => {
    const store = memoryStore(cacheText([issue(1)]));
    const { calls, tracker } = adapter(store, { full: [issue(5), issue(1)], delta: new Error("HTTP 502") });
    expect(await tracker.closedIssues()).toEqual([issue(5), issue(1)]);
    expect(calls.at(-1)).toEqual(FULL_ARGV);
    expect(JSON.parse(store.text!).issues).toEqual([issue(5), issue(1)]);
  });

  it("reads in full when the delta's rows carry no state", async () => {
    const store = memoryStore(cacheText([issue(1)]));
    const { calls, tracker } = adapter(store, { full: [issue(5), issue(1)], delta: [issue(5)] });
    expect(await tracker.closedIssues()).toEqual([issue(5), issue(1)]);
    expect(calls.at(-1)).toEqual(FULL_ARGV);
  });

  it.each([
    ["syncedAt", { syncedAt: new Date(T0 + 60 * 60 * 1000).toISOString() }],
    ["fullAt", { fullAt: new Date(T0 + 60 * 60 * 1000).toISOString() }],
  ])("reads in full when the cache's %s is in the future", async (_, over) => {
    const store = memoryStore(cacheText([issue(1)], over));
    const calls: string[] = [];
    await syncClosedIssues({
      store,
      scope: REPO,
      limit: 10,
      now: () => T0,
      full: async () => {
        calls.push("full");
        return [issue(1)];
      },
      delta: async () => {
        calls.push("delta");
        return [];
      },
    });
    expect(calls).toEqual(["full"]);
  });

  it("reads in full when a reopen leaves a census at the bound one short", async () => {
    const store = memoryStore(cacheText([issue(3), issue(2)]));
    const calls: string[] = [];
    const result = await syncClosedIssues({
      store,
      scope: REPO,
      limit: 2,
      now: () => T0,
      full: async () => {
        calls.push("full");
        return [issue(2), issue(1)];
      },
      delta: async () => {
        calls.push("delta");
        return [{ ...issue(3), state: "open" }];
      },
    });
    expect(calls).toEqual(["delta", "full"]);
    expect(result).toEqual([issue(2), issue(1)]);
  });

  it("reads in full when a full census sees an issue below its oldest close", async () => {
    const store = memoryStore(cacheText([issue(30), issue(20)]));
    const calls: string[] = [];
    await syncClosedIssues({
      store,
      scope: REPO,
      limit: 2,
      now: () => T0,
      full: async () => {
        calls.push("full");
        return [issue(20), issue(19)];
      },
      delta: async () => {
        calls.push("delta");
        return [{ ...issue(30), state: "open" }, { ...issue(3), state: "closed" }];
      },
    });
    expect(calls).toEqual(["delta", "full"]);
  });

  it("cuts a merged result to the limit, newest first", async () => {
    const store = memoryStore(cacheText([issue(3), issue(2), issue(1)]));
    const result = await syncClosedIssues({
      store,
      scope: REPO,
      limit: 3,
      full: async () => [],
      delta: async () => [{ ...issue(4), state: "CLOSED" }],
    });
    expect(result.map((closed) => closed.number)).toEqual([4, 3, 2]);
  });
});

describe("the full-read ceiling", () => {
  const HOUR = 60 * 60 * 1000;
  const run = (store: ClosedCensusStore, at: number, calls: string[]) =>
    syncClosedIssues({
      store,
      scope: REPO,
      limit: 1000,
      now: () => at,
      full: async () => {
        calls.push("full");
        return [issue(2), issue(1)];
      },
      delta: async () => {
        calls.push("delta");
        return [];
      },
    });

  it("reads in full again once the last full read is six hours old", async () => {
    const store = memoryStore(cacheText([issue(1)], { fullAt: new Date(T0).toISOString() }));
    const calls: string[] = [];
    expect(await run(store, T0 + 6 * HOUR, calls)).toEqual([issue(2), issue(1)]);
    expect(calls).toEqual(["full"]);
    expect(JSON.parse(store.text!).fullAt).toBe(new Date(T0 + 6 * HOUR).toISOString());
  });

  it("keeps the last full read's time across delta syncs", async () => {
    const store = memoryStore(cacheText([issue(1)], { fullAt: new Date(T0).toISOString() }));
    const calls: string[] = [];
    await run(store, T0 + 5 * HOUR, calls);
    expect(calls).toEqual(["delta"]);
    expect(JSON.parse(store.text!).fullAt).toBe(new Date(T0).toISOString());
    expect(JSON.parse(store.text!).syncedAt).toBe(new Date(T0 + 5 * HOUR).toISOString());
  });

  it("treats a cache with no full-read time as a miss", async () => {
    const store = memoryStore(cacheText([issue(1)], { fullAt: undefined }));
    const calls: string[] = [];
    await run(store, T0, calls);
    expect(calls).toEqual(["full"]);
  });
});

describe("fileClosedCensusStore", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("is null before anything is saved, and round-trips what is", () => {
    dir = mkdtempSync(join(tmpdir(), "closed-census-"));
    const path = join(dir, "nested", "census.json");
    const store = fileClosedCensusStore(path);
    expect(store.load()).toBeNull();
    store.save("one");
    store.save("two");
    expect(store.load()).toBe("two");
    expect(existsSync(path)).toBe(true);
    expect(readdirSync(join(dir, "nested")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
