import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../../test-support/test-scratch";
import { RUN_ROOT_PREFIX } from "../../test-support/test-tmp";
import { demoFolder } from "./built-demo";

/** A run's temp root, and a build that counts its calls and writes one file. */
function run(prefix = RUN_ROOT_PREFIX) {
  const root = scratchDir(prefix);
  const built: string[] = [];
  const build = async (outDir: string): Promise<void> => {
    built.push(outDir);
    // A turn of the loop, so that callers of the same moment do meet.
    await new Promise((resolve) => setImmediate(resolve));
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "index.html"), "demo");
  };
  return { root, built, build };
}

describe("demoFolder", () => {
  it("builds once for every suite of a run, and hands each the finished folder", async () => {
    const { root, built, build } = run();
    const folders = await Promise.all([1, 2, 3].map(() => demoFolder({ root, mode: "RUN", build })));
    expect(built).toHaveLength(1);
    expect(new Set(folders)).toEqual(new Set(built));
    expect(existsSync(join(folders[0]!, "index.html"))).toBe(true);
    expect(await demoFolder({ root, mode: "RUN", build })).toBe(folders[0]);
    expect(built).toHaveLength(1);
  });

  it("builds again in watch mode, and where no run made the temp root: the source may have changed", async () => {
    const watched = run();
    const stray = run("no-run-");
    for (const { root, built, build, mode } of [{ ...watched, mode: "WATCH" }, { ...stray, mode: "RUN" }]) {
      const first = await demoFolder({ root, mode, build });
      expect(await demoFolder({ root, mode, build })).not.toBe(first);
      expect(built).toHaveLength(2);
    }
  });

  it("gives a suite a build of its own when the shared one failed", async () => {
    const { root, built, build } = run();
    await expect(demoFolder({ root, mode: "RUN", build: () => Promise.reject(new Error("no vite")) })).rejects.toThrow("no vite");
    expect(await demoFolder({ root, mode: "RUN", build })).toBe(built[0]);
  });

  it("does not wait for ever for a build whose suite was killed", async () => {
    const { root, built, build } = run();
    mkdirSync(join(root, "ralph-demo-shared"));
    expect(await demoFolder({ root, mode: "RUN", build, timeoutMs: 0 })).toBe(built[0]);
  });
});
