// @vitest-environment node
/**
 * The clerk's store when `clerk.channel` changes: the new channel inherits
 * none of the old one's reading position, which would skip or mis-file its
 * messages, and keeps every record keyed by ticket, which a channel move does
 * not change.
 *
 * And a store that cannot be used (#773): one that cannot be read is left
 * alone, and one that is not a store of this version is copied before it is
 * replaced.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { emptyStore, readClerkStore, withClerkStore, type ClerkStore } from "./store";

const OLD = "C0TESTCHAN1";
const NEW = "C0MOVEDCHN1";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function oldStore(): ClerkStore {
  return {
    ...emptyStore(OLD),
    cursor: "1760961600.000100",
    processed: { "1760961600.000100": { state: "filed", key: "SHADOW-1760961600000100", at: "2026-10-20T12:00:00.000Z", roots: ["1760961600.000100"], copiedThrough: "1760961600.000100" } },
    batch: { id: "batch-1760961700.000100", handedAt: "2026-10-20T12:05:00.000Z", attempt: 1, reports: [] },
    progress: { "1760961700.000100": {} },
    reopened: { "1760961500.000100": { by: "U0ANA00001", at: "2026-10-20T12:00:00.000Z", roots: ["1760961500.000100"] } },
    failures: 2,
    shadow: { tickets: { "SHADOW-1760961600000100": { report: "1760961600.000100" } as never }, writes: [] },
    canvas: { id: "F0CREATED01", configured: "F0SHADOWCV1", rebuiltAt: "2026-10-20T12:00:00.000Z" },
    determinations: { "OAI-7": { type: "Error", priority: "Medium", app: "Backoffice", assignee: "agent", difficulty: "medium", storyPoints: 3, filedAt: "2026-10-20T12:00:00.000Z" } },
    confirmed: { "OAI-7": { outcome: "to-agent", at: "2026-10-21T12:00:00.000Z", done: true } },
    outcomes: { recorded: { "OAI-6": { at: "2026-10-21T12:00:00.000Z", report: "1760961400.000100" } }, watched: {} },
  };
}

describe("a store written for another channel", () => {
  it("drops the old channel's cursor, processed reports, batch and re-opens, and keeps the tickets' records", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ralph-clerk-store-"));
    roots.push(dir);
    const path = join(dir, "clara.json");
    const before = oldStore();
    writeFileSync(path, JSON.stringify(before));

    const { store, problem } = readClerkStore(path, NEW);
    expect(problem).toBe(
      `the clerk store ${path} is for ${OLD}, not ${NEW}; starting ${NEW}'s history over (the old channel's cursor and processed reports are dropped, the tickets' records kept)`,
    );
    expect(store).toEqual({
      ...emptyStore(NEW),
      shadow: before.shadow,
      canvas: before.canvas,
      determinations: before.determinations,
      confirmed: before.confirmed,
      outcomes: before.outcomes,
    });

    // Written back under the new channel: the next read is a plain one.
    await withClerkStore(path, NEW, () => {});
    expect(readClerkStore(path, NEW)).toEqual({ store, problem: null });
  });

  it("is still the store as it was for its own channel", () => {
    const dir = mkdtempSync(join(tmpdir(), "ralph-clerk-store-"));
    roots.push(dir);
    const path = join(dir, "clara.json");
    writeFileSync(path, JSON.stringify(oldStore()));
    expect(readClerkStore(path, OLD)).toEqual({ store: oldStore(), problem: null });
  });
});

describe("a store that cannot be used (#773)", () => {
  const TRUNCATED = JSON.stringify(oldStore()).slice(0, 200);
  const scratch = (name = "clara.json"): { dir: string; path: string } => {
    const dir = mkdtempSync(join(tmpdir(), "ralph-clerk-store-"));
    roots.push(dir);
    return { dir, path: join(dir, name) };
  };

  it("throws on a read error that is not a missing file, and writes nothing", async () => {
    const { dir, path } = scratch();
    // A directory: unreadable for root too, where a mode of 0 is not.
    mkdirSync(path);
    expect(() => readClerkStore(path, OLD)).toThrow(`the clerk store ${path} cannot be read: EISDIR`);
    let ran = false;
    await expect(withClerkStore(path, OLD, () => void (ran = true))).rejects.toThrow("cannot be read");
    expect(ran).toBe(false);
    // The lock is released, and nothing else was left behind.
    expect(readdirSync(dir)).toEqual(["clara.json"]);
  });

  it("is a first start, with nothing to say, when the file is missing", () => {
    expect(readClerkStore(scratch().path, OLD)).toEqual({ store: emptyStore(OLD), problem: null });
  });

  it("only looks when it is read without the lock", () => {
    const { dir, path } = scratch();
    writeFileSync(path, TRUNCATED);
    expect(readClerkStore(path, OLD)).toMatchObject({ store: emptyStore(OLD), problem: `the clerk store ${path} is not JSON; starting over` });
    expect(readFileSync(path, "utf8")).toBe(TRUNCATED);
    expect(readdirSync(dir)).toEqual(["clara.json"]);
  });

  it("is copied and replaced before the critical section runs, so one that throws loses nothing", async () => {
    const { dir, path } = scratch();
    writeFileSync(path, TRUNCATED);
    let told: string | null = null;
    await expect(
      withClerkStore(path, OLD, (_store, problem) => {
        told = problem;
        throw new Error("killed here");
      }),
    ).rejects.toThrow("killed here");
    const { setAside, ...rest } = readClerkStore(path, OLD).store;
    expect(rest).toEqual(emptyStore(OLD));
    expect(setAside!.copy.startsWith(`${path}.unusable-`)).toBe(true);
    expect(setAside!.problem).toContain("is not JSON");
    expect(told).toContain(setAside!.copy);
    expect(readFileSync(setAside!.copy, "utf8")).toBe(TRUNCATED);
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("still has the operator to tell after a channel move", async () => {
    const { path } = scratch();
    writeFileSync(path, TRUNCATED);
    await withClerkStore(path, OLD, () => {});
    const { setAside } = readClerkStore(path, OLD).store;
    expect(setAside!.cursor).toBe(oldStore().cursor);
    await withClerkStore(path, NEW, () => {});
    expect(readClerkStore(path, NEW).store).toEqual({ ...emptyStore(NEW), setAside });
  });

  it("removes the copy when the empty store cannot be written, so retries do not pile them up", async () => {
    const { dir, path } = scratch();
    writeFileSync(path, TRUNCATED);
    // The write goes through this temporary file; a directory there fails it.
    mkdirSync(`${path}.${process.pid}.tmp`);
    await expect(withClerkStore(path, OLD, () => {})).rejects.toThrow("EISDIR");
    expect(readFileSync(path, "utf8")).toBe(TRUNCATED);
    expect(readdirSync(dir).filter((name) => name.includes(".unusable-"))).toEqual([]);
  });
});
