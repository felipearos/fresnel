/**
 * The promises every shared record leans on, over both forms of the lock. No
 * test waits out a real limit: the clock is a fake one, moved by each wait of
 * the lock, and a lock's age is set on its file.
 */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeLocked, withFileLock, withFileLockSync, writeRecord } from "./locked-file";

// Only so that a test can step in just before a lock is moved aside.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const { renameSync: rename } = await vi.importActual<typeof import("node:fs")>("node:fs");

let dir: string;
let record: string;
let lock: string;

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "ralph-locked-file-"));
  record = join(dir, "record.json");
  lock = `${record}.lock`;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(fs.renameSync).mockReset().mockImplementation(rename);
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A lock as another process leaves it, `ageMs` old. */
function leaveLock(token: string, ageMs = 0): void {
  fs.writeFileSync(lock, token);
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(lock, at, at);
}

/** Drive a promise on the fake clock until it settles; `onWait` runs at each step. */
async function settle<T>(work: Promise<T>, onWait: () => void = () => {}): Promise<T> {
  let done = false;
  const end = (): void => {
    done = true;
  };
  work.then(end, end);
  await vi.advanceTimersByTimeAsync(0);
  while (!done) {
    onWait();
    await vi.advanceTimersByTimeAsync(20);
  }
  return work;
}

type Take = <T>(critical: () => T, onWait?: () => void) => Promise<T>;

const forms: { form: string; take: Take }[] = [
  { form: "withFileLock", take: (critical, onWait) => settle(withFileLock(lock, critical), onWait) },
  {
    form: "withFileLockSync",
    take: async (critical, onWait = () => {}) => {
      vi.spyOn(Atomics, "wait").mockImplementation((_cells: unknown, _index: unknown, _value: unknown, ms?: number) => {
        onWait();
        vi.advanceTimersByTime(ms ?? 0);
        return "timed-out";
      });
      return withFileLockSync(lock, critical);
    },
  },
];

describe.each(forms)("$form", ({ take }) => {
  it("goes on by itself after a holder died, however fresh its lock is", async () => {
    leaveLock("dead");
    const started = Date.now();
    expect(await take(() => (writeRecord(record, { by: "next" }), "done"))).toBe("done");
    expect(JSON.parse(fs.readFileSync(record, "utf8"))).toEqual({ by: "next" });
    expect(fs.readdirSync(dir)).toEqual(["record.json"]);
    // Not before the stale limit: a live holder keeps its lock that long.
    expect(Date.now() - started).toBeGreaterThanOrEqual(9_900);
    expect(Date.now() - started).toBeLessThan(12_000);
  });

  it("breaks an old lock at once", async () => {
    leaveLock("dead", 11_000);
    const started = Date.now();
    await take(() => {});
    expect(Date.now()).toBe(started);
  });

  // The second token is what a process on older code leaves: an empty file.
  it.each(["successor", ""])("puts back a lock another waiter took since the old one was judged stale (%j)", async (token) => {
    leaveLock("", 11_000);
    vi.mocked(fs.renameSync).mockImplementationOnce((from, to) => {
      // The other waiter breaks the old lock first, and goes in.
      fs.rmSync(lock);
      leaveLock(token);
      rename(from, to);
    });
    let otherInside = true;
    let waits = 0;
    const alone = await take(
      () => !otherInside,
      () => {
        if (!otherInside) return;
        expect(fs.readFileSync(lock, "utf8")).toBe(token);
        if (++waits < 3) return;
        fs.rmSync(lock);
        otherInside = false;
      },
    );
    expect(alone).toBe(true);
    expect(waits).toBe(3);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("leaves the lock of a successor that broke its own", async () => {
    await take(() => {
      fs.rmSync(lock);
      leaveLock("successor");
    });
    expect(fs.readFileSync(lock, "utf8")).toBe("successor");
  });

  it("releases the lock when the critical section throws", async () => {
    await expect(
      take(() => {
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("gives up on a lock that is never old, and leaves it", async () => {
    leaveLock("alive", -3_600_000);
    const started = Date.now();
    const critical = vi.fn();
    await expect(take(critical)).rejects.toThrow(`${lock} is held by another process`);
    expect(critical).not.toHaveBeenCalled();
    expect(Date.now() - started).toBeGreaterThanOrEqual(20_000);
    expect(fs.readFileSync(lock, "utf8")).toBe("alive");
  });

  it("holds a token of its own, readable by the owner only", async () => {
    const look = () => ({ token: fs.readFileSync(lock, "utf8"), mode: fs.statSync(lock).mode & 0o777 });
    const first = await take(look);
    const second = await take(look);
    expect(first.mode).toBe(0o600);
    expect(first.token).not.toBe("");
    expect(second.token).not.toBe(first.token);
  });

  it.skipIf(process.getuid?.() === 0).each([
    { left: "no lock", leave: () => {} },
    { left: "a dead holder's lock", leave: () => leaveLock("dead", 11_000) },
  ])("fails at once, with the reason, in a read-only directory with $left", async ({ leave }) => {
    leave();
    fs.chmodSync(dir, 0o500);
    const started = Date.now();
    await expect(take(() => {})).rejects.toMatchObject({ code: "EACCES" });
    expect(Date.now()).toBe(started);
  });
});

describe("withFileLock", () => {
  it("lets two waiters on one old lock in one at a time", async () => {
    leaveLock("dead", 11_000);
    let inside = 0;
    let most = 0;
    const critical = async (): Promise<void> => {
      most = Math.max(most, ++inside);
      await new Promise((resolve) => setTimeout(resolve, 100));
      inside--;
    };
    await settle(Promise.all([withFileLock(lock, critical), withFileLock(lock, critical)]));
    expect(most).toBe(1);
  });

  it.each([
    { waitMs: 500, atLeast: 500, below: 1_000 },
    { waitMs: 600_000, atLeast: 20_000, below: 21_000 },
  ])("waits a shorter time when asked, never a longer one ($waitMs ms)", async ({ waitMs, atLeast, below }) => {
    leaveLock("alive", -3_600_000);
    const started = Date.now();
    await expect(settle(withFileLock(lock, () => {}, { waitMs }))).rejects.toThrow("held by another process");
    expect(Date.now() - started).toBeGreaterThanOrEqual(atLeast);
    expect(Date.now() - started).toBeLessThan(below);
  });
});

describe("changeLocked", () => {
  it("lands a change after a writer was killed holding the lock", async () => {
    leaveLock("");
    expect(await settle(changeLocked(record, () => ({ store: { version: 1 }, result: "landed" })))).toBe("landed");
    expect(fs.readFileSync(record, "utf8")).toBe('{\n  "version": 1\n}\n');
  });

  it("makes the record's folder", async () => {
    const nested = join(dir, "state", "record.json");
    await settle(changeLocked(nested, () => ({ store: {}, result: null })));
    expect(fs.existsSync(nested)).toBe(true);
  });

  it("writes nothing when the change throws", async () => {
    writeRecord(record, { version: 1 });
    const change = () => {
      throw new Error("no");
    };
    await expect(settle(changeLocked(record, change))).rejects.toThrow("no");
    expect(JSON.parse(fs.readFileSync(record, "utf8"))).toEqual({ version: 1 });
    expect(fs.readdirSync(dir)).toEqual(["record.json"]);
  });
});

describe("writeRecord", () => {
  it("leaves the old record and no partial file when it cannot replace it", () => {
    fs.mkdirSync(record);
    expect(() => writeRecord(record, {})).toThrow();
    expect(fs.readdirSync(dir)).toEqual(["record.json"]);
  });
});
