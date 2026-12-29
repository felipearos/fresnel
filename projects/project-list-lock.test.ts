/**
 * The lock over the dashboard's list of projects, which two programs hold with
 * code of their own: the project store through `loop/locked-file.ts`, and the
 * dashboard's registry with a copy of its rules, since it may not import it.
 * Both answer to the same cases here, so that the copy cannot drift. The clock
 * is a fake one, moved by each wait for the lock.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProjectRegistry } from "../dashboard/projects";
import { dropRegistryRow } from "./project-store";

// Only so that a test can step in just before a file is moved.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const { renameSync: rename } = await vi.importActual<typeof import("node:fs")>("node:fs");

let dir: string;
let list: string;
let lock: string;
/** What another process does while one of the two waits. */
let onWait: () => void;

const row = (id: string) => ({ id, path: join(dir, id), addedAt: "2026-12-29T00:00:00.000Z", source: "local" as const });
const listed = (): string[] => (JSON.parse(fs.readFileSync(list, "utf8")) as { id: string }[]).map(({ id }) => id);
/** Everything beside the list: a lock or a partial file that was left. */
const left = (): string[] => fs.readdirSync(join(dir, "ralph")).filter((name) => name !== "projects.json");

const add = (id: string): void => {
  createProjectRegistry({ file: list, seed: [], override: null }).add({ id, path: row(id).path });
};
const drop = (id: string): void => dropRegistryRow(row(id).path, { XDG_CONFIG_HOME: dir });

/** A lock as another process leaves it, `ageMs` old. */
function leaveLock(token: string, ageMs = 0): void {
  fs.writeFileSync(lock, token);
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(lock, at, at);
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "ralph-project-list-")));
  list = join(dir, "ralph", "projects.json");
  lock = `${list}.lock`;
  fs.mkdirSync(join(dir, "ralph"));
  fs.writeFileSync(list, JSON.stringify([row("kept"), row("dropped")]));
  vi.useFakeTimers();
  onWait = () => {};
  vi.spyOn(Atomics, "wait").mockImplementation((_cells: unknown, _index: unknown, _value: unknown, ms?: number) => {
    onWait();
    vi.advanceTimersByTime(ms ?? 0);
    return "timed-out";
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(fs.renameSync).mockReset().mockImplementation(rename);
  fs.rmSync(dir, { recursive: true, force: true });
});

const sides = [
  { side: "the project store", edit: () => drop("dropped"), after: ["kept"], held: "is held by another process; try again" },
  { side: "the dashboard's registry", edit: () => add("added"), after: ["kept", "dropped", "added"], held: "is held by another process" },
];

describe.each(sides)("$side", ({ edit, after, held }) => {
  it("lands an edit made just after a writer was killed holding the lock", () => {
    leaveLock("dead");
    const started = Date.now();
    edit();
    expect(listed()).toEqual(after);
    expect(left()).toEqual([]);
    // Not before the stale limit: a live writer keeps its lock that long.
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_900);
    expect(Date.now() - started).toBeLessThan(12_000);
  });

  it("breaks an old lock at once", () => {
    leaveLock("dead", 11_000);
    const started = Date.now();
    edit();
    expect(Date.now()).toBe(started);
    expect(listed()).toEqual(after);
  });

  // The second token is what a dashboard that has not been restarted leaves: an empty file.
  it.each(["successor", ""])("puts back a lock another writer took since the old one was judged stale (%j)", (token) => {
    leaveLock("", 11_000);
    vi.mocked(fs.renameSync).mockImplementationOnce((from, to) => {
      // The other writer breaks the old lock first, and goes in.
      fs.rmSync(lock);
      leaveLock(token);
      rename(from, to);
    });
    let waits = 0;
    onWait = () => {
      waits++;
      if (waits > 3) return;
      expect(fs.readFileSync(lock, "utf8")).toBe(token);
      expect(listed()).toEqual(["kept", "dropped"]);
      if (waits === 3) fs.rmSync(lock);
    };
    edit();
    expect(waits).toBe(3);
    expect(listed()).toEqual(after);
    expect(left()).toEqual([]);
  });

  it("leaves the lock of a writer that broke its own", () => {
    vi.mocked(fs.renameSync).mockImplementationOnce((from, to) => {
      expect(fs.readFileSync(lock, "utf8")).not.toBe("");
      fs.rmSync(lock);
      leaveLock("successor");
      rename(from, to);
    });
    edit();
    expect(fs.readFileSync(lock, "utf8")).toBe("successor");
  });

  it("gives up on a lock that is held for longer than the wait, and leaves it and the list", () => {
    // Taken again and again by live writers: it never grows old.
    leaveLock("alive", -3_600_000);
    const started = Date.now();
    expect(edit).toThrow(expect.objectContaining({ message: `${lock} ${held}` }));
    expect(Date.now() - started).toBeGreaterThanOrEqual(20_000);
    expect(fs.readFileSync(lock, "utf8")).toBe("alive");
    expect(listed()).toEqual(["kept", "dropped"]);
  });
});

it("loses no edit when the two take turns, each finding the lock the other died with", () => {
  /** Make the edit, and return the lock its side held while it wrote the list. */
  const lockHeldBy = (edit: () => void): string => {
    let token = "";
    vi.mocked(fs.renameSync).mockImplementation((from, to) => {
      if (to === list) token = fs.readFileSync(lock, "utf8");
      rename(from, to);
    });
    edit();
    expect(token).not.toBe("");
    return token;
  };
  let token = lockHeldBy(() => drop("dropped"));
  let expected = ["kept"];
  for (let turn = 0; turn < 6; turn++) {
    // Killed just now, or a while ago: each side meets both.
    const [first, second] = turn % 2 === 0 ? [0, 11_000] : [11_000, 0];
    leaveLock(token, first);
    token = lockHeldBy(() => add(`p${turn}`));
    expected.push(`p${turn}`);
    expect(listed()).toEqual(expected);

    leaveLock(token, second);
    token = lockHeldBy(() => drop(expected[0]!));
    expected = expected.slice(1);
    expect(listed()).toEqual(expected);
  }
  expect(left()).toEqual([]);
});
