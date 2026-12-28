// @vitest-environment node
/** The one build of the demo that a run's browser suites share. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../../test-support/test-scratch";
import { sharedBuild } from "./built-demo";

/** A build that counts its calls and is not instant, as a real one is not. */
const builder = (fail = false) => {
  const made: string[] = [];
  const make = async (out: string): Promise<void> => {
    made.push(out);
    await new Promise((next) => setTimeout(next, 20));
    if (fail) throw new Error("vite broke");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "index.html"), "<html>");
  };
  return { made, make };
};

describe("sharedBuild", () => {
  it("builds once for all who ask, together or later", async () => {
    const root = scratchDir("built-demo-");
    const { made, make } = builder();
    const asked = await Promise.all(["a", "b", "c"].map((own) => sharedBuild(join(root, own), { root, make })));
    asked.push(await sharedBuild(join(root, "d"), { root, make }));
    expect(new Set(asked).size).toBe(1);
    expect(existsSync(join(asked[0]!, "index.html"))).toBe(true);
    expect(made).toHaveLength(1);
  });

  it("tells every suite what is wrong when the build is broken", async () => {
    const root = scratchDir("built-demo-");
    const { make } = builder(true);
    const asked = await Promise.allSettled(["a", "b"].map((own) => sharedBuild(join(root, own), { root, make })));
    expect(asked.map((one) => one.status === "rejected" && String(one.reason))).toEqual(["Error: vite broke", "Error: vite broke"]);
  });

  it("builds its own when the suite that was building died", async () => {
    const root = scratchDir("built-demo-");
    mkdirSync(join(root, "ralph-demo-shared"));
    const { make } = builder();
    expect(await sharedBuild(join(root, "own"), { root, make, waitMs: 60 })).toBe(join(root, "own"));
  });
});
