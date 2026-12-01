// @vitest-environment node
/**
 * The Settings suggestions: a scratch checkout's lockfile, `package.json` and
 * env files on disk, and the repository's check names over a fake adapter.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { AgentsDeps } from "./agents";
import { parseAgentConfig } from "./agents-adapter";
import type { ExecResult } from "./control-adapter";
import { CHECKS_TTL_MS, gateSuggestions, installCommand, packageManagerOf, projectSuggestions, type ChecksCache } from "./settings-suggestions";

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

function deps(
  options: {
    config?: ExecResult;
    checks?: { ok: true; value: string[] } | { ok: false; why: string };
    reads?: { count: number };
    untracked?: { ok: true; value: string[] } | { ok: false; why: string };
  } = {},
): AgentsDeps {
  return {
    agents: {
      // As git would answer: by default every top-level .env* file in the checkout is untracked.
      untrackedEnvFiles: async (at: string) =>
        options.untracked ?? { ok: true, value: readdirSync(at).filter((name) => name.startsWith(".env")) },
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

  it("offers the families' :part scripts by pattern, as kebab gate names, and nothing else", () => {
    const scripts = {
      "test:unit": "vitest",
      "lint:css": "stylelint",
      e2e: "playwright test",
      "e2e:smoke": "playwright test smoke",
      "test:Unit": "x",
      "test:unit; rm -rf /": "x",
      "deploy:prod": "x",
      pretest: "x",
    };
    expect(gateSuggestions(scripts, "bun")).toEqual([
      { name: "lint-css", command: "bun run lint:css" },
      { name: "test-unit", command: "bun run test:unit" },
      { name: "e2e", command: "bun run e2e" },
      { name: "e2e-smoke", command: "bun run e2e:smoke" },
    ]);
    expect(gateSuggestions({ "test:unit": "vitest" }, "bun", ["test-unit"])).toEqual([]);
  });

  it("runs through npm with no lockfile, and leaves out gates the config already has", () => {
    expect(gateSuggestions({ lint: "eslint .", test: "jest", build: 3 }, null, ["lint"])).toEqual([{ name: "test", command: "npm run test" }]);
  });
});

describe("installCommand", () => {
  it("uses --immutable for Yarn 2 and later, --frozen-lockfile for Yarn 1", () => {
    expect(installCommand("yarn", { yarnrcYml: true, packageManagerField: null })).toBe("yarn install --immutable");
    expect(installCommand("yarn", { yarnrcYml: false, packageManagerField: "yarn@4.1.0" })).toBe("yarn install --immutable");
    expect(installCommand("yarn", { yarnrcYml: false, packageManagerField: "yarn@1.22.19" })).toBe("yarn install --frozen-lockfile");
    expect(installCommand("yarn", { yarnrcYml: false, packageManagerField: null })).toBe("yarn install --frozen-lockfile");
    expect(installCommand("pnpm", { yarnrcYml: true, packageManagerField: "yarn@4" })).toBe("pnpm install --frozen-lockfile");
  });
});

describe("projectSuggestions", () => {
  it("reads Yarn 2+ off the checkout's .yarnrc.yml", async () => {
    const dir = checkout({ "yarn.lock": "", ".yarnrc.yml": "nodeLinker: node-modules\n", "package.json": "{}" });
    expect((await projectSuggestions(deps(), dir, cache())).install).toBe("yarn install --immutable");
  });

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

  it("never offers to copy an env file git tracks, nor one git could not list", async () => {
    const dir = checkout({ ".env": "COMMITTED=1\n", ".env.local": "SECRET=1\n" });
    // git answers only the untracked one: the committed .env is the worktree's already.
    const view = await projectSuggestions(deps({ untracked: { ok: true, value: [".env.local"] } }), dir, cache());
    expect(view.envFiles).toEqual([".env.local"]);
    const failed = await projectSuggestions(deps({ untracked: { ok: false, why: "not a git repository" } }), dir, cache());
    expect(failed.envFiles).toEqual([]);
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
