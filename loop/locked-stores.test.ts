/**
 * What the loops' shared stores on the locked-file module have in common: a
 * writer that was killed holding the lock costs the next one a wait and never
 * the change, and none of them keeps a lock or an atomic write of its own. What
 * each does with a file it cannot read is its own, and is pinned here. A store
 * that moves onto the module gets a row; the small host records that only call
 * `changeLocked` have nothing of their own to hold to it.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as ciDoctor from "../ci-doctor/store";
import * as blockers from "../claims/blocker-store";
import * as hostLease from "../claims/host-lease";
import * as reviewer from "../reviewer/store";
import * as sentinel from "../sentinel/store";
import * as verifier from "../verifier/watches";
import { RALPH_HOME } from "./paths";

interface Row {
  source: string;
  /** Make one change through the store's own function, one `landed` finds in the file. */
  change: (path: string) => Promise<unknown>;
  landed: (file: Record<string, unknown>) => unknown;
  /** What a change does with a file it cannot read: refuse it, or start from an empty store. */
  unreadable: "refuses" | "starts over";
}

const lease = { loop: "remo", pid: process.pid, host: "box", since: "2026-12-28T00:00:00.000Z" };
const putLease = (store: { leases: object }): void => { Object.assign(store.leases, { one: lease }); };
const theLease = (file: Record<string, unknown>): unknown => (file.leases as Record<string, unknown> | undefined)?.one;

const ROWS: Row[] = [
  {
    source: "claims/host-lease.ts",
    change: (path) => hostLease.withStore(path, (store) => { store.turns.one = lease; }),
    landed: (file) => (file.turns as Record<string, unknown> | undefined)?.one,
    unreadable: "refuses",
  },
  {
    source: "claims/blocker-store.ts",
    change: (path) => blockers.withStore(path, (store) => blockers.join(store, { key: "one", loop: "remo", pid: process.pid, host: "box" }, lease.since), () => true),
    landed: (file) => (file.blockers as Record<string, unknown> | undefined)?.one,
    unreadable: "starts over",
  },
  { source: "reviewer/store.ts", change: (path) => reviewer.withStore(path, putLease), landed: theLease, unreadable: "refuses" },
  { source: "sentinel/store.ts", change: (path) => sentinel.withStore(path, putLease), landed: theLease, unreadable: "refuses" },
  { source: "verifier/watches.ts", change: (path) => verifier.withStore(path, putLease), landed: theLease, unreadable: "refuses" },
  { source: "ci-doctor/store.ts", change: (path) => ciDoctor.withStore(path, putLease), landed: theLease, unreadable: "starts over" },
];

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ralph-locked-stores-"));
  path = join(dir, "store.json");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const written = (): Record<string, unknown> => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe.each(ROWS)("$source", ({ source, change, landed, unreadable }) => {
  it("makes its change after the writer that held the lock was killed", async () => {
    vi.useFakeTimers();
    // Empty, as a process on older code leaves it.
    writeFileSync(`${path}.lock`, "");
    const settled = expect(change(path)).resolves.not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(landed(written())).toBeTruthy();
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("starts from an empty store when there is no file, in a folder that is not there yet", async () => {
    path = join(dir, "new", "store.json");
    await change(path);
    expect(landed(written())).toBeTruthy();
  });

  it.each([["malformed", "{ torn"], ["newer", '{"version":99}']])(`${unreadable} on a %s file`, async (_kind, text) => {
    writeFileSync(path, text);
    if (unreadable === "refuses") {
      await expect(change(path)).rejects.toThrow();
      expect(readFileSync(path, "utf8")).toBe(text);
    } else {
      await change(path);
      expect(landed(written())).toBeTruthy();
    }
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("has no lock and no atomic write of its own", () => {
    const code = readFileSync(join(RALPH_HOME, source), "utf8");
    expect(code).toContain("loop/locked-file");
    expect(code).not.toMatch(/["']wx["']|\b(?:openSync|renameSync|linkSync|writeFileSync|unlinkSync)\b/);
  });
});
