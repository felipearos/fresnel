import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { scratchDir } from "../../test-support/test-scratch";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { sharedDemoBuild } from "./shared-build";

subprocessSuite("starts a process to have the pid of one that ended");

const builder = () => vi.fn((dist: string) => void mkdirSync(dist, { recursive: true }));

describe("sharedDemoBuild", () => {
  it("builds once for every file of a run", async () => {
    const root = scratchDir("shared-build-");
    const build = builder();
    const dists = await Promise.all([1, 2, 3].map(() => sharedDemoBuild({ root, shared: true, build })));
    expect(build).toHaveBeenCalledTimes(1);
    expect(new Set(dists)).toEqual(new Set([join(root, "ralph-demo-build/dist")]));
  });

  it("waits for a build another file has under way", async () => {
    const root = scratchDir("shared-build-");
    const claim = join(root, "ralph-demo-build");
    mkdirSync(claim);
    writeFileSync(join(claim, "owner"), String(process.pid));
    const build = builder();
    const waiting = sharedDemoBuild({ root, shared: true, build });
    writeFileSync(join(claim, "built"), "");
    expect(await waiting).toBe(join(claim, "dist"));
    expect(build).not.toHaveBeenCalled();
  });

  it("shares nothing outside a run of its own, as in watch mode", async () => {
    const root = scratchDir("shared-build-");
    const build = builder();
    const dists = [await sharedDemoBuild({ root, shared: false, build }), await sharedDemoBuild({ root, shared: false, build })];
    expect(build).toHaveBeenCalledTimes(2);
    expect(new Set(dists).size).toBe(2);
  });

  it("builds its own when the shared build failed, so each suite says why", async () => {
    const root = scratchDir("shared-build-");
    const broken = vi.fn(() => {
      throw new Error("no such module");
    });
    await expect(sharedDemoBuild({ root, shared: true, build: broken })).rejects.toThrow("no such module");
    await expect(sharedDemoBuild({ root, shared: true, build: broken })).rejects.toThrow("no such module");
    expect(broken).toHaveBeenCalledTimes(2);
  });

  it("builds its own when the builder died, and when it is late", async () => {
    const root = scratchDir("shared-build-");
    const claim = join(root, "ralph-demo-build");
    mkdirSync(claim);
    const build = builder();
    // Claimed, and nobody said who by: only the wait's end helps.
    expect(await sharedDemoBuild({ root, shared: true, build, waitMs: 1 })).not.toContain("ralph-demo-build");
    writeFileSync(join(claim, "owner"), String(spawnSync("true").pid));
    expect(await sharedDemoBuild({ root, shared: true, build })).not.toContain("ralph-demo-build");
    expect(build).toHaveBeenCalledTimes(2);
  });
});
