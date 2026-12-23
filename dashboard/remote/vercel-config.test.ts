// @vitest-environment node
/**
 * `vercel.json` at the repo root, pinned: the region, the rewrites that send
 * the shell's client-side routes to `index.html` and every API path to the one
 * function, and Git deployments switched off: Vercel builds only on a manual
 * deploy.
 */
import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";

import { isShellPath, SHELL_PAGES } from "../routes";
import { shellBuildConfig } from "../vite-config";
import { subprocessSuite } from "../../test-support/test-timeouts";

subprocessSuite("runs a Vite build of the shell");

interface VercelConfig {
  regions: string[];
  outputDirectory: string;
  buildCommand: string;
  functions: Record<string, unknown>;
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
  git?: { deploymentEnabled?: boolean };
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

/**
 * Every `Cache-Control` value `vercel.json` sets on `pathname`. Vercel applies
 * each header rule that matches, not only the first, so two values here mean
 * a path whose caching depends on the order of the rules.
 */
function cacheControls(pathname: string): string[] {
  return config.headers
    .filter(({ source }) => new RegExp(`^${source}$`).test(pathname))
    .flatMap(({ headers }) => headers.filter(({ key }) => key.toLowerCase() === "cache-control").map(({ value }) => value));
}

/**
 * The build's files with a fixed name: what makes the dashboard installable
 * (#857), and its service worker (#858). Listed by hand, so a file added
 * without a hash fails below until it has a rule in `vercel.json`.
 */
const FIXED_NAMES = ["/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.svg", "/sw.js"];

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
    // The files without a hash: the manifest, the icons and the service worker.
    for (const path of FIXED_NAMES) expect(rewrite(path), path).toBeNull();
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
  it("serves every hashed artifact the build emits as immutable, the fixed names as no-cache, and never the document", async () => {
    const outputs = await shellOutputs();
    const assets = outputs.map((output) => `/${output.fileName}`).filter((path) => path !== "/index.html");
    // A split build: the entry and at least one chunk loaded on demand.
    expect(outputs.filter((output) => output.type === "chunk" && !output.isEntry).length).toBeGreaterThanOrEqual(1);
    expect(assets).toEqual(expect.arrayContaining(FIXED_NAMES));
    // The whole list, not its first value: a fixed name that looks hashed
    // (`icon-maskable.png` ends in `-` and 8 characters) matches both rules.
    for (const path of assets) {
      expect(cacheControls(path), path).toEqual([FIXED_NAMES.includes(path) ? "no-cache" : "public, max-age=31536000, immutable"]);
    }
    expect(cacheControls("/index.html")).toEqual([]);
    expect(cacheControls("/")).toEqual([]);
    expect(cacheControls("/p/acme-app/settings")).toEqual([]);
    expect(cacheControls("/api/p/acme-app/api/loops")).toEqual([]);
    // A static file without a hash is not promised to never change.
    expect(cacheControls("/robots.txt")).toEqual([]);
    expect(cacheControls("/logo.svg")).toEqual([]);
  });
});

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

describe("vercel.json deployments", () => {
  // Vercel builds only when someone deploys by hand (dashboard/README.md,
  // "Deploying the web app"): a build on every pull request and push to main spent Hobby's
  // 100 deployments a day on commits nobody looked at.
  it("leaves every Git push undeployed, so nothing needs an ignore step", () => {
    expect(config.git).toEqual({ deploymentEnabled: false });
    expect(config).not.toHaveProperty("ignoreCommand");
  });
});
