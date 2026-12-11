// @vitest-environment node
/**
 * The seam between the ci-health CACHE and the CLAIMS it carries (#292).
 *
 * `ci-health.json` may be deleted or go unreadable at any time and is rebuilt
 * by the next scan; the case leases and pr-medic adoptions in it must not go
 * with it, or a second doctor is handed a case the first is still working.
 * Pure fs against one real store file through the real lock; no process.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { takeCaseLease, type Holder } from "./case-lease";
import { claimsPathOf, emptyStore, readStore, withStore } from "./store";

const T0 = Date.parse("2026-09-30T10:00:00.000Z");
const A: Holder = { run: "run-a", loop: "doctor-a", pid: 4242, host: "acme-host" };
const B: Holder = { run: "run-b", loop: "doctor-b", pid: 4343, host: "acme-host" };
const KEY = "flake:a.test.ts > x";
const options = { nowMs: T0, alive: () => true };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "store-seam-"));
  dirs.push(dir);
  return join(dir, "ralph", "ci-health.json");
}

async function aHolds(path: string): Promise<void> {
  expect((await takeCaseLease(path, KEY, A, options)).taken).toBe(true);
}

async function expectBFenced(path: string): Promise<void> {
  const result = await takeCaseLease(path, KEY, B, { ...options, nowMs: T0 + 1000 });
  expect(result.taken).toBe(false);
  expect(result.holder?.loop).toBe(A.loop);
}

describe("claimsPathOf", () => {
  it("swaps a trailing .json for .claims.json, and appends otherwise", () => {
    expect(claimsPathOf("/x/ralph/ci-health.json")).toBe("/x/ralph/ci-health.claims.json");
    expect(claimsPathOf("/x/store")).toBe("/x/store.claims.json");
  });
});

describe("a case lease", () => {
  it("is not handed to a second doctor after the cache file is deleted", async () => {
    const path = storeFile();
    await aHolds(path);
    unlinkSync(path);
    await expectBFenced(path);
  });

  it("survives a cache that holds garbage", async () => {
    const path = storeFile();
    await aHolds(path);
    writeFileSync(path, "{ not json");
    await expectBFenced(path);
  });

  it("survives a cache of another version", async () => {
    const path = storeFile();
    await aHolds(path);
    writeFileSync(path, JSON.stringify({ ...emptyStore(), version: 99, leases: {} }));
    await expectBFenced(path);
  });

  it("survives a scan-like write of builds after the cache is deleted", async () => {
    const path = storeFile();
    await aHolds(path);
    unlinkSync(path);
    await withStore(path, (store) => {
      store.cursor = "2026-09-30T10:00:00Z";
      store.builds.push({ number: 7 } as never);
    });
    const store = readStore(path);
    expect(store.builds).toHaveLength(1);
    expect(store.leases[KEY]?.loop).toBe(A.loop);
    await expectBFenced(path);
  });

  it("still fences a second doctor in a store written before the claims file existed", async () => {
    const path = storeFile();
    await aHolds(path);
    unlinkSync(claimsPathOf(path));
    await expectBFenced(path);
    // The next write migrates the lease into the claims file.
    expect(existsSync(claimsPathOf(path))).toBe(true);
    unlinkSync(path);
    await expectBFenced(path);
  });

  it("falls back to the cache's mirror when the claims file is corrupt", async () => {
    const path = storeFile();
    await aHolds(path);
    writeFileSync(claimsPathOf(path), "{ not json");
    await expectBFenced(path);
  });

  it("is still mirrored in the cache file after a write", async () => {
    const path = storeFile();
    await aHolds(path);
    const cache = JSON.parse(readFileSync(path, "utf8")) as { leases: Record<string, { loop: string }> };
    expect(cache.leases[KEY]?.loop).toBe(A.loop);
  });
});

describe("medicAdoptions", () => {
  it("survive the cache file being deleted", async () => {
    const path = storeFile();
    await withStore(path, (store) => {
      store.medicAdoptions = { "42": { pr: 42, head: "abc123", issue: 7 } };
    });
    unlinkSync(path);
    expect(readStore(path).medicAdoptions).toEqual({ "42": { pr: 42, head: "abc123", issue: 7 } });
  });
});
