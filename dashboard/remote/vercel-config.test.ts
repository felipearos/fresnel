// @vitest-environment node
/**
 * `vercel.json` at the repo root, pinned: the region, the rewrites that send
 * the shell's client-side routes to `index.html` and every API path to the one
 * function, and the `ignoreCommand` that keeps the loops' journal commits from
 * spending Hobby's 100 deployments a day.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { build, type Rolldown } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isShellPath, SHELL_PAGES } from "../routes";
import { realGitPath } from "../fixtures";
import { shellBuildConfig } from "../vite-config";
import { subprocessSuite } from "../../test-timeouts";

subprocessSuite("runs git and the ignoreCommand in a scratch repo, and a Vite build of the shell");

interface VercelConfig {
  regions: string[];
  outputDirectory: string;
  buildCommand: string;
  functions: Record<string, unknown>;
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
  ignoreCommand: string;
}

const REPO = join(import.meta.dirname, "..", "..");
const config = JSON.parse(readFileSync(join(REPO, "vercel.json"), "utf8")) as VercelConfig;

/**
 * Where Vercel sends `pathname`: the first rewrite whose source matches, or
 * `null` when none does (a static file, or Vercel's own 404). The sources here
 * use only anchored groups, no `:param` segments, so as regexes they match
 * exactly what path-to-regexp matches.
 */
function rewrite(pathname: string): string | null {
  for (const { source, destination } of config.rewrites) {
    if (new RegExp(`^${source}$`).test(pathname)) return destination;
  }
  return null;
}

/** The `Cache-Control` value `vercel.json` sets on `pathname`, or `null` when no header rule matches. */
function cacheControl(pathname: string): string | null {
  for (const { source, headers } of config.headers) {
    if (!new RegExp(`^${source}$`).test(pathname)) continue;
    const header = headers.find(({ key }) => key.toLowerCase() === "cache-control");
    if (header !== undefined) return header.value;
  }
  return null;
}

/**
 * The shell's production build, run once for every test that walks it: a
 * build takes the better part of a minute on a loaded host.
 */
type Output = Rolldown.RolldownOutput["output"][number];
let shellBuild: Promise<Output[]> | null = null;
function shellOutputs(): Promise<Output[]> {
  shellBuild ??= build({ ...shellBuildConfig(), logLevel: "silent" }).then((result) =>
    (Array.isArray(result) ? result : [result as Rolldown.RolldownOutput]).flatMap((r): Output[] => r.output),
  );
  return shellBuild;
}

describe("vercel.json", () => {
  it("runs one function in São Paulo and serves the static build", () => {
    expect(config.regions).toEqual(["gru1"]);
    expect(config.outputDirectory).toBe("dashboard/remote/dist");
    expect(config.buildCommand).toBe("bun dashboard/remote/build-static.ts");
    expect(Object.keys(config.functions)).toEqual(["api/index.ts"]);
  });

  it("has no path-to-regexp params, so the rewrite sources read as plain regexes", () => {
    for (const { source } of config.rewrites) expect(source).not.toMatch(/:\w/);
  });

  it("sends every API path to the function", () => {
    expect(rewrite("/api/p/x/api/loops")).toBe("/api");
    expect(rewrite("/api/projects")).toBe("/api");
    expect(rewrite("/api/projects/health")).toBe("/api");
  });

  it("sends the shell's client-side routes to index.html", () => {
    expect(rewrite("/p/x/loops/y")).toBe("/index.html");
    expect(rewrite("/p/x")).toBe("/index.html");
    expect(rewrite("/usage")).toBe("/index.html");
    expect(rewrite("/loops/y")).toBe("/index.html");
  });

  // Iterates SHELL_PAGES itself, so a page added there without a matching
  // rewrite fails here: locally it opens (or 302s into a project), hosted it
  // would 404.
  it("covers every page the local server serves the shell at", () => {
    // A loop page is a shell page by prefix, not a member of SHELL_PAGES.
    expect(isShellPath("/loops/y")).toBe(true);
    const missing: string[] = [];
    for (const page of [...SHELL_PAGES, "/loops/y"]) {
      // `/p/x/` and `/p/x` are both a project's Agents page. The unscoped `/`
      // is the static index itself, served without a rewrite; every other
      // unscoped page is served or 302'd into a project by the local server.
      const addresses = page === "/" ? ["/p/x/", "/p/x"] : [`/p/x${page}`, page];
      for (const address of addresses) if (rewrite(address) !== "/index.html") missing.push(address);
    }
    expect(missing).toEqual([]);
  });

  it("leaves the bundled assets to the static output", () => {
    // `build-static.ts` writes `index.html` and Vite's content-hashed
    // artifacts at the root (`<name>-<hash>.js`, `<name>-<hash>.css`, and the
    // same for any imported file); a rewrite catching one would serve the
    // shell in place of the asset.
    expect(rewrite("/index.html")).toBeNull();
    expect(rewrite("/index-abc123.js")).toBeNull();
    expect(rewrite("/index-abc123.css")).toBeNull();
    expect(rewrite("/usage-abc123.js")).toBeNull();
    expect(rewrite("/logo-abc123.svg")).toBeNull();
    // A static file without a hash, should one ever be added beside the build.
    expect(rewrite("/favicon.svg")).toBeNull();
    // The sources are anchored: a name that starts like a page is not the page.
    expect(rewrite("/usage-report")).toBeNull();
    expect(rewrite("/intake-abc123.js")).toBeNull();
  });

  it("has no path-to-regexp params in the header sources either", () => {
    for (const { source } of config.headers) expect(source).not.toMatch(/:\w/);
  });

  // The shell is split into chunks loaded on demand (#119): each one the
  // build emits must be cached for good, as the local server does
  // (`dashboard/server.ts`), or a screen opened later revalidates every time.
  it("serves every hashed artifact the build emits as immutable, and never the document", async () => {
    const outputs = await shellOutputs();
    const assets = outputs.map((output) => `/${output.fileName}`).filter((path) => path !== "/index.html");
    // A split build: the entry and at least one chunk loaded on demand.
    expect(outputs.filter((output) => output.type === "chunk" && !output.isEntry).length).toBeGreaterThanOrEqual(1);
    for (const path of assets) expect(cacheControl(path), path).toBe("public, max-age=31536000, immutable");
    expect(cacheControl("/index.html")).toBeNull();
    expect(cacheControl("/")).toBeNull();
    expect(cacheControl("/p/acme-app/settings")).toBeNull();
    expect(cacheControl("/api/p/acme-app/api/loops")).toBeNull();
    // A static file without a hash is not promised to never change.
    expect(cacheControl("/favicon.svg")).toBeNull();
  });
});

/**
 * The script the ignoreCommand runs. It is a file because Vercel refuses an
 * ignoreCommand over 256 characters, which the inline path list outgrew.
 */
const IGNORE_SCRIPT = join(REPO, "dashboard", "remote", "vercel-ignore.sh");

/** The pathspecs the ignore script diffs: every token after `--`, line continuations dropped. */
const pathspecs = (() => {
  const tokens = readFileSync(IGNORE_SCRIPT, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join(" ")
    .replace(/\\/g, " ")
    .trim()
    .split(/\s+/);
  const dashes = tokens.indexOf("--");
  return dashes === -1 ? [] : tokens.slice(dashes + 1);
})();

/** Whether a commit touching `file` (repo-relative) is one the ignoreCommand deploys. */
const covered = (file: string) => pathspecs.some((spec) => file === spec || file.startsWith(`${spec}/`));

/**
 * The screens split out of the entry (#119). A single static import of one
 * from the shell pulls it back into the first load without failing anything
 * else, so each is pinned here against the build itself.
 */
const SPLIT_SCREENS = ["chat-sheet", "settings", "host-settings", "claude-accounts", "evals", "lineup", "setup", "agents", "add-project", "states", "intake"];

describe("the shell's first load", () => {
  it("leaves every split screen out of the entry and the chunks it imports statically", async () => {
    const outputs = await shellOutputs();
    const chunks = new Map(outputs.flatMap((output) => (output.type === "chunk" ? [[output.fileName, output] as const] : [])));
    const entry = [...chunks.values()].find((chunk) => chunk.isEntry);
    expect(entry).toBeDefined();
    // The entry and its static imports are what the document loads up front.
    const first = new Set<string>();
    const walk = (name: string): void => {
      if (first.has(name)) return;
      first.add(name);
      for (const next of chunks.get(name)?.imports ?? []) walk(next);
    };
    walk(entry!.fileName);
    const upFront = [...first].flatMap((name) => chunks.get(name)?.moduleIds ?? []).map((id) => id.replace(/\?.*$/, "").split(sep).join("/"));
    for (const screen of SPLIT_SCREENS) {
      expect(upFront.filter((id) => id.endsWith(`/dashboard/ui/${screen}.tsx`)), screen).toEqual([]);
      // And it is still built, as a chunk of its own or a shared one.
      expect([...chunks.values()].some((chunk) => chunk.moduleIds.some((id) => id.replace(/\?.*$/, "").split(sep).join("/").endsWith(`/dashboard/ui/${screen}.tsx`))), screen).toBe(true);
    }
  });
});

describe("vercel.json ignoreCommand", () => {
  it("fits Vercel's 256-character limit and runs the ignore script", () => {
    expect(config.ignoreCommand.length).toBeLessThanOrEqual(256);
    expect(config.ignoreCommand).toBe("sh dashboard/remote/vercel-ignore.sh");
  });
});

describe("vercel.json ignoreCommand pathspecs", () => {
  it("diffs a list of paths, none of them journal/ or the whole tree", () => {
    expect(pathspecs.length).toBeGreaterThan(0);
    for (const spec of pathspecs) {
      expect(spec).not.toMatch(/^(\.|journal|dashboard)\/?$/);
    }
  });

  it("covers the build's own files", () => {
    for (const file of ["dashboard/build.ts", "dashboard/vite-config.ts", "dashboard/remote/build-static.ts", "package.json", "bun.lock", "vercel.json", "tsconfig.json"]) {
      expect(covered(file), file).toBe(true);
    }
  });

  // From the build itself, not a hand list: a module the shell starts
  // importing from outside the listed paths would otherwise change the bundle
  // without redeploying it. It walks the JS modules only: Tailwind's scan of
  // the whole repo for class names is not followed, as it was not before.
  it("covers every repo file Vite bundles into the shell", async () => {
    const outputs = await shellOutputs();
    const files = new Set<string>();
    for (const output of outputs) {
      if (output.type !== "chunk") continue;
      for (const id of output.moduleIds) {
        // Vite's virtual modules, and the plugins' `?query` variants of a file.
        if (id.startsWith("\0")) continue;
        const path = id.replace(/\?.*$/, "");
        if (!isAbsolute(path) || path.split(/[\\/]/).includes("node_modules")) continue;
        const file = relative(REPO, path);
        if (file.startsWith("..") || isAbsolute(file)) continue;
        files.add(file.split(sep).join("/"));
      }
    }
    // The build bundled the shell at all, so an empty walk cannot pass.
    expect([...files].some((file) => file.startsWith("dashboard/ui/"))).toBe(true);
    expect([...files].filter((file) => !covered(file)).sort()).toEqual([]);
  });
});

describe("vercel.json ignoreCommand", () => {
  const repo = mkdtempSync(join(tmpdir(), "ralph-vercel-ignore-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(realGitPath(), args, { cwd: repo, stdio: "pipe", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const commit = (path: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), `${Date.now()} ${Math.random()}\n`);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", `touch ${path}`);
  };
  // Vercel runs the command in the cloned repo: exit 0 skips the build.
  // The scratch repo has no copy of the script, so run this checkout's: what
  // it diffs is the scratch repo's history, which is the cwd's.
  const ignoreExit = () => spawnSync("sh", [IGNORE_SCRIPT], { cwd: repo }).status;

  beforeAll(() => {
    git("init", "-q");
    commit("journal/start.md");
    commit("dashboard/ui/app.tsx");
  });

  it("skips a commit that touches only journal/", () => {
    commit("journal/ralph.md");
    expect(ignoreExit()).toBe(0);
  });

  it("builds a commit that touches dashboard/ui", () => {
    commit("dashboard/ui/app.tsx");
    expect(ignoreExit()).not.toBe(0);
  });

  it("builds a commit that touches the route constants or the function", () => {
    commit("dashboard/routes.ts");
    expect(ignoreExit()).not.toBe(0);
    commit("dashboard/route-table.ts");
    expect(ignoreExit()).not.toBe(0);
    // The command body parsers sit outside dashboard/remote but are bundled into the function.
    commit("dashboard/command-requests.ts");
    expect(ignoreExit()).not.toBe(0);
    commit("api/index.ts");
    expect(ignoreExit()).not.toBe(0);
  });

  it("builds a commit that touches the Vite config or a module the shell imports types from", () => {
    commit("dashboard/vite-config.ts");
    expect(ignoreExit()).not.toBe(0);
    commit("lineup/contracts.ts");
    expect(ignoreExit()).not.toBe(0);
  });
});
