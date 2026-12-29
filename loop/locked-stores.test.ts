/**
 * What the loops' shared stores on the locked-file module have in common: a
 * writer that was killed holding the lock costs the next one a wait and never
 * the change, and none of them keeps an atomic write of its own, but for a row
 * that says why. What each does with a file it cannot read is its own, and is
 * pinned here. A store that moves onto the module gets a row; the small host
 * records that only call `changeLocked` have nothing of their own to hold to it.
 *
 * `push/store.ts` has cases of its own below and no row: its lock covers a
 * folder of devices and not one record. Its shorter wait is held by `push/push.test.ts` ("ends at its budget
 * when a gone device cannot be removed"). That no store makes a lock file of
 * its own, that one included, is held by `lock-files.test.ts`.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as ciDoctor from "../ci-doctor/store";
import * as blockers from "../claims/blocker-store";
import * as gateVerdict from "../claims/gate-verdict-store";
import * as hostLease from "../claims/host-lease";
import * as parks from "../claims/park-store";
import * as clerk from "../clerk/store";
import * as evalInbox from "../evals/eval-inbox";
import { pushDir, PushError, renameDevice, removeDevice } from "../push/store";
import * as reviewer from "../reviewer/store";
import * as sentinel from "../sentinel/store";
import { createLocalTracker } from "../tracker/local";
import * as verifier from "../verifier/watches";
import { RALPH_HOME } from "./paths";

/** Refuse the file and leave it as it was, or start from an empty store. */
type Unreadable = "refuses" | "starts over";

interface Row {
  source: string;
  /** Where the store keeps its file in a folder, when it takes the folder and not the file. */
  fileIn?: (home: string) => string;
  /** Make one change through the store's own function, one `landed` finds in the file. */
  change: (path: string, home: string) => Promise<unknown>;
  landed: (file: Record<string, unknown>) => unknown;
  /** What a change does with a file it cannot read, by kind when it tells a torn one from a newer version's. */
  unreadable: Unreadable | { malformed: Unreadable; newer: Unreadable };
  /** Why the store writes its file itself; absent when `writeRecord` does. */
  ownWrite?: string;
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
  {
    source: "claims/gate-verdict-store.ts",
    change: (path) => gateVerdict.writeHeld(path, { kind: "frontier-ticket", ticket: 12 }, new Date(lease.since)),
    landed: (file) => file.ticket === 12,
    unreadable: "starts over",
  },
  {
    source: "claims/park-store.ts",
    change: (path) =>
      parks.withStore(path, (store) =>
        parks.park(store, { ticket: 12, loop: "remo", label: "remo-blocked", condition: { kind: "reference", ref: "#56" }, summary: "waits on #56" }, lease.since)),
    landed: (file) => (file.parks as Record<string, unknown> | undefined)?.["12"],
    unreadable: { malformed: "starts over", newer: "refuses" },
  },
  {
    source: "clerk/store.ts",
    change: (path) => clerk.withClerkStore(path, "C0ACME", (store) => { store.cursor = "1700000000.000100"; }),
    landed: (file) => file.cursor === "1700000000.000100",
    unreadable: "starts over",
  },
  {
    source: "evals/eval-inbox.ts",
    fileIn: evalInbox.inboxPath,
    change: (_path, home) => evalInbox.addEntry(home, { plan: {}, recommendedBy: { kind: "agent", name: "remo" }, reason: "worth a run" }, lease.since),
    landed: (file) => (file.entries as unknown[] | undefined)?.length === 1,
    unreadable: "refuses",
  },
  {
    source: "tracker/local.ts",
    change: (path) => createLocalTracker({ file: path, key: "LOC" }).ensureLabels(["one"]),
    landed: (file) => (file.labels as string[] | undefined)?.includes("one"),
    unreadable: "refuses",
    ownWrite: "synced before the rename: the tickets have no other copy, and a power cut must not empty the file",
  },
];

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ralph-locked-stores-"));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const written = (): Record<string, unknown> => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe.each(ROWS)("$source", ({ source, fileIn = (home) => join(home, "store.json"), change, landed, unreadable, ownWrite }) => {
  beforeEach(() => {
    path = fileIn(dir);
    mkdirSync(dirname(path), { recursive: true });
  });

  it("makes its change after the writer that held the lock was killed", async () => {
    vi.useFakeTimers();
    // Empty, as a process on older code leaves it.
    writeFileSync(`${path}.lock`, "");
    const settled = expect(change(path, dir)).resolves.not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(landed(written())).toBeTruthy();
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it("starts from an empty store when there is no file, in a folder that is not there yet", async () => {
    const home = join(dir, "new");
    path = fileIn(home);
    await change(path, home);
    expect(landed(written())).toBeTruthy();
  });

  const { malformed, newer } = typeof unreadable === "string" ? { malformed: unreadable, newer: unreadable } : unreadable;
  it.each([
    [malformed, "malformed", "{ torn"],
    [newer, "newer", '{"version":99}'],
  ])("%s on a %s file", async (does, _kind, text) => {
    writeFileSync(path, text);
    if (does === "refuses") {
      await expect(change(path, dir)).rejects.toThrow();
      expect(readFileSync(path, "utf8")).toBe(text);
    } else {
      await change(path, dir);
      expect(landed(written())).toBeTruthy();
    }
    expect(existsSync(`${path}.lock`)).toBe(false);
  });

  it(ownWrite === undefined ? "has no atomic write of its own" : `has a write of its own: ${ownWrite}`, () => {
    const code = readFileSync(join(RALPH_HOME, source), "utf8");
    expect(code).toMatch(/from "[./]+\/(?:loop\/)?locked-file"/);
    // Both ways, so that a reason nobody needs any more is not left on its row.
    expect(/\b(?:openSync|renameSync|linkSync|writeFileSync)\b/.test(code)).toBe(ownWrite !== undefined);
  });
});

describe("push/store.ts", () => {
  const id = "0123456789abcdef";
  let env: Record<string, string>;
  let lock: string;

  beforeEach(() => {
    env = { XDG_CONFIG_HOME: dir };
    lock = join(pushDir(env), "lock");
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, "another");
  });

  it("goes on after the command that held the lock was killed", async () => {
    vi.useFakeTimers();
    // No such device: the answer comes from inside the lock and needs no real one.
    const settled = expect(renameDevice(id, "phone", env)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(existsSync(lock)).toBe(false);
  });

  it("says that the list is locked, in words that may be shown, when its wait is spent", async () => {
    await expect(removeDevice(id, env, 0)).rejects.toThrow(new PushError("the device list is locked by another command; try again"));
    expect(readFileSync(lock, "utf8")).toBe("another");
  });
});
