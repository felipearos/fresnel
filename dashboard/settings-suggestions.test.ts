// @vitest-environment node
/**
 * The Settings suggestions: a scratch checkout's lockfile, `package.json` and
 * env files on disk, and the repository's check names over a fake adapter.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { AgentsDeps } from "./agents";
import { parseAgentConfig } from "./agents-adapter";
import type { ExecResult } from "./control-adapter";
import { CHECKS_TTL_MS, gateSuggestions, packageManagerOf, projectSuggestions, type ChecksCache } from "./settings-suggestions";

const scratch: string[] = [];
afterAll(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const checkout = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "settings-suggestions-"));
  scratch.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};

const CONFIG: ExecResult = {
  status: 0,
  stdout: JSON.stringify({ repo: "example-org/acme-app", owner: "example-org", baseBranch: "main", loops: ["nova"], gates: { lint: "bun run lint" } }),
  stderr: "",
};

function deps(options: { config?: ExecResult; checks?: { ok: true; value: string[] } | { ok: false; why: string }; reads?: { count: number } } = {}): AgentsDeps {
  return {
    agents: {
      readConfig: async () => parseAgentConfig(options.config ?? CONFIG),
      reportedChecks: async () => {
        if (options.reads) options.reads.count += 1;
        return options.checks ?? { ok: true, value: ["ci / lint", "ci / test"] };
      },
    },
  } as unknown as AgentsDeps;
}

const cache = (): ChecksCache & { advance(ms: number): void } => {
  let now = 0;
  return { now: () => now, entries: new Map(), advance: (ms) => (now += ms) };
};

describe("packageManagerOf", () => {
  it("reads the package manager off the first lockfile present", () => {
    expect(packageManagerOf((file) => file === "pnpm-lock.yaml")).toBe("pnpm");
    expect(packageManagerOf((file) => file === "bun.lockb")).toBe("bun");
    expect(packageManagerOf((file) => file === "package-lock.json" || file === "bun.lock")).toBe("bun");
    expect(packageManagerOf(() => false)).toBeNull();
  });
});

describe("gateSuggestions", () => {
  it("offers the check-like scripts through the package manager, in gate order", () => {
    expect(gateSuggestions({ test: "vitest", dev: "vite", lint: "eslint .", typecheck: "tsc" }, "pnpm")).toEqual([
      { name: "lint", command: "pnpm run lint" },
      { name: "typecheck", command: "pnpm run typecheck" },
      { name: "test", command: "pnpm run test" },
    ]);
  });

  it("runs through npm with no lockfile, and leaves out gates the config already has", () => {
    expect(gateSuggestions({ lint: "eslint .", test: "jest", build: 3 }, null, ["lint"])).toEqual([{ name: "test", command: "npm run test" }]);
  });
});

describe("projectSuggestions", () => {
  it("suggests the install, the gates, the env files to copy and the repository's checks", async () => {
    const dir = checkout({
      "bun.lock": "",
      "package.json": JSON.stringify({ scripts: { lint: "oxlint", test: "vitest run", typecheck: "tsc" } }),
      ".env": "A=1\n",
    });
    expect(await projectSuggestions(deps(), dir, cache())).toEqual({
      packageManager: "bun",
      install: "bun install --frozen-lockfile",
      gates: [
        { name: "typecheck", command: "bun run typecheck" },
        { name: "test", command: "bun run test" },
      ],
      envFiles: [".env"],
      checks: ["ci / lint", "ci / test"],
      checksProblem: null,
    });
  });

  it("degrades each part on its own: no package.json, a broken one, checks gh cannot read", async () => {
    const bare = await projectSuggestions(deps({ checks: { ok: false, why: "gh: offline" } }), checkout({}), cache());
    expect(bare).toEqual({ packageManager: null, install: null, gates: [], envFiles: [], checks: [], checksProblem: "gh: offline" });
    const broken = await projectSuggestions(deps(), checkout({ "package.json": "{ not json", "yarn.lock": "" }), cache());
    expect(broken).toMatchObject({ packageManager: "yarn", install: "yarn install --frozen-lockfile", gates: [] });
  });

  it("reuses the repository's check names for a few minutes", async () => {
    const reads = { count: 0 };
    const own = cache();
    const dir = checkout({});
    await projectSuggestions(deps({ reads }), dir, own);
    await projectSuggestions(deps({ reads }), dir, own);
    expect(reads.count).toBe(1);
    own.advance(CHECKS_TTL_MS);
    await projectSuggestions(deps({ reads }), dir, own);
    expect(reads.count).toBe(2);
  });

  it("says why there are no checks when the config cannot be read", async () => {
    const view = await projectSuggestions(deps({ config: { status: 1, stdout: "", stderr: "boom" } }), checkout({}), cache());
    expect(view.checks).toEqual([]);
    expect(view.checksProblem).toContain("the config could not be read");
  });
});
