// @vitest-environment node
/**
 * The remote dashboard's static half: the shell written to disk, with the
 * manifest and icons that make it installable (#857) and its service worker
 * (#858) unless it is the intake deployment's, and the route constants the
 * Vercel function shares with the local server.
 *
 * The build is driven through real `bun` processes, as Vercel and the local
 * server run it: `build-static.ts` itself, and a short script that compares
 * `writeShell` with the in-memory `buildShell` the local server serves.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";

subprocessSuite("bundles the dashboard shell with bun, several times", 120_000);

const DASHBOARD = join(import.meta.dirname, "..");
const REMOTE_META = '<meta name="ralph-remote" content="1">';
const INTAKE_SURFACE_META = '<meta name="ralph-surface" content="intake">';

const INSTALLABLE_META = '<meta name="ralph-installable" content="1">';
/** The files that make the shell installable, listed by hand: a phone asks for them by these names. */
const INSTALL_FILES = ["manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon.svg"];

const scratch = mkdtempSync(join(tmpdir(), "ralph-static-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("dashboard/routes.ts", () => {
  it("imports nothing, so the Vercel function never reaches the server's graph", () => {
    const source = readFileSync(join(DASHBOARD, "routes.ts"), "utf8");
    expect(source).not.toMatch(/^\s*(import|export\s+[^;]*\bfrom)\b/m);
    expect(source).not.toMatch(/\brequire\(|\bimport\(/);
  });

  it("is where server.ts takes its route constants from", () => {
    const server = readFileSync(join(DASHBOARD, "server.ts"), "utf8");
    expect(server).toMatch(/from "\.\/routes"/);
    expect(server).not.toMatch(/SHELL_PAGES = /);
    expect(server).not.toMatch(/SCOPED_API_PATH = /);
  });
});

describe("bun dashboard/remote/build-static.ts", () => {
  it("writes the remote shell, flagged with the ralph-remote meta, and its assets", () => {
    const out = join(scratch, "dist");
    execFileSync(bunPath(), [join(DASHBOARD, "remote", "build-static.ts"), out], { stdio: "pipe" });

    const files = readdirSync(out);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain(REMOTE_META);
    expect(html).not.toContain(INTAKE_SURFACE_META);
    const linked = [...html.matchAll(/(?:href|src)="\/([^"]+)"/g)].map((m) => m[1]);
    expect(linked.some((name) => name?.endsWith(".js"))).toBe(true);
    expect(linked.some((name) => name?.endsWith(".css"))).toBe(true);
    for (const name of linked) expect(files).toContain(name);

    // Every link is absolute and names a top-level file: the shell is also
    // served at nested paths (`/p/x/loops/y`), where a relative or nested
    // link would miss. Hashed names let the files be cached forever.
    const refs = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1] ?? "");
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^\/[^/]+$/);
      expect(existsSync(join(out, ref.slice(1)))).toBe(true);
      if (/\.(js|css)$/.test(ref)) expect(ref).toMatch(/-[A-Za-z0-9_-]{8,}\.(js|css)$/);
    }

    // What makes it installable.
    for (const name of INSTALL_FILES) expect(files).toContain(name);
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain(INSTALLABLE_META);
    // The whole tag: without `crossorigin` the browser asks for the manifest
    // with no cookie, and Vercel Authentication answers with its login page.
    expect(head.match(/<link\b[^>]*rel="manifest"[^>]*>/g)).toEqual(['<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">']);
    expect(head).toContain('<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">');
    expect(head).toContain('<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a">');
    expect(head).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">');
    expect(head).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg">');

    // The service worker carries the document's own build id.
    const ids = [...head.matchAll(/<meta name="ralph-build" content="([^"]*)">/g)].map((m) => m[1]);
    expect(ids).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)]);
    const worker = readFileSync(join(out, "sw.js"), "utf8");
    expect(worker.match(/\bBUILD_ID = "([^"]*)"/)?.[1]).toBe(ids[0]);
    // Served as a classic script, where either keyword is a syntax error.
    expect(worker).not.toMatch(/^\s*(import|export)\b/m);
  });

  it("flags the intake deployment's shell when RALPH_REMOTE_SURFACE=intake, as Vercel's build env sets it", () => {
    const out = join(scratch, "intake-dist");
    execFileSync(bunPath(), [join(DASHBOARD, "remote", "build-static.ts"), out], {
      stdio: "pipe",
      env: { ...process.env, RALPH_REMOTE_SURFACE: "intake" },
    });
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain(REMOTE_META);
    expect(html).toContain(INTAKE_SURFACE_META);

    // One open page for people who do not run the dashboard: nothing to install.
    expect(html).not.toContain('rel="manifest"');
    expect(html).not.toContain("ralph-installable");
    expect(html).not.toContain("ralph-build");
    const files = readdirSync(out);
    expect(files).not.toContain("sw.js");
    for (const name of INSTALL_FILES) {
      expect(html).not.toContain(name);
      expect(files).not.toContain(name);
    }
  });
});

describe("writeShell beside buildShell", () => {
  it("leaves the local shell alone and writes the same bytes, plus the meta when remote", () => {
    const script = join(scratch, "compare.ts");
    writeFileSync(
      script,
      `
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildShell, writeShell } from ${JSON.stringify(join(DASHBOARD, "build.ts"))};
// Hashes, not bodies: the bundle is too large to pass back through a pipe.
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const shell = await buildShell();
const read = async (dir: string, remote: boolean) => {
  await writeShell(dir, { remote });
  const files: Record<string, string> = {};
  for (const path of shell.assets.keys()) files[path] = hash(readFileSync(join(dir, path)));
  return { html: readFileSync(join(dir, "index.html"), "utf8"), files };
};
const assets: Record<string, string> = {};
for (const [path, asset] of shell.assets) assets[path] = hash(asset.body);
console.log(JSON.stringify({
  html: shell.html,
  assets,
  local: await read(${JSON.stringify(join(scratch, "local"))}, false),
  remote: await read(${JSON.stringify(join(scratch, "remote"))}, true),
}));
`,
    );
    const result = JSON.parse(execFileSync(bunPath(), [script], { encoding: "utf8" })) as {
      html: string;
      assets: Record<string, string>;
      local: { html: string; files: Record<string, string> };
      remote: { html: string; files: Record<string, string> };
    };

    // The local shell: no meta, every asset linked by absolute path.
    expect(result.html).not.toContain("ralph-remote");
    expect(result.html).not.toMatch(/(href|src)="\.\//);
    expect(Object.keys(result.assets).length).toBeGreaterThan(0);

    expect(result.local.html).toBe(result.html);
    expect(result.local.files).toEqual(result.assets);
    expect(result.remote.files).toEqual(result.assets);
    expect(result.remote.html).toBe(result.html.replace("</head>", `${REMOTE_META}</head>`));
  });
});

describe("buildShell run again", () => {
  // The dashboard builds before it starts any loop, and every loop copies its
  // environment: Vite sets NODE_ENV on the process when it is unset, which
  // would put the loops' gates in React's production mode.
  it("leaves NODE_ENV as it found it, and builds the same production bundle whatever it was", () => {
    const result = rebuilds();
    expect(result).toMatchObject({ unset: true, kept: "development", same: true });
  });

  // The browser takes any new byte in `/sw.js` for a new version, and only that.
  it("gives the same source a byte-identical /sw.js, and a changed source another one", () => {
    const { workers, changed } = rebuilds();
    expect(workers[0]).toContain("BUILD_ID");
    expect(workers).toEqual([workers[0], workers[0], workers[0]]);
    expect(changed).toContain("BUILD_ID");
    expect(changed).not.toBe(workers[0]);
  });

  interface Rebuilds {
    unset: boolean;
    kept: string;
    same: boolean;
    /** `/sw.js` of three builds of the same source. */
    workers: string[];
    /** `/sw.js` of a build with one UI module changed. */
    changed: string;
  }
  let rebuilt: Rebuilds | null = null;
  /** Four builds in one process, run once for both tests above. */
  function rebuilds(): Rebuilds {
    if (rebuilt) return rebuilt;
    const script = join(scratch, "node-env.ts");
    writeFileSync(
      script,
      `
import { createHash } from "node:crypto";
import { buildShell } from ${JSON.stringify(join(DASHBOARD, "build.ts"))};
import { shellBuildConfig } from ${JSON.stringify(join(DASHBOARD, "vite-config.ts"))};
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const digest = (shell: Awaited<ReturnType<typeof buildShell>>) =>
  hash(new TextEncoder().encode(shell.html + [...shell.assets.values()].map((a) => hash(a.body)).join()));
delete process.env.NODE_ENV;
// Two at once, as the preview's watcher can ask: they run one after the other.
const [first, second] = await Promise.all([buildShell(), buildShell()]);
const unset = process.env.NODE_ENV === undefined;
process.env.NODE_ENV = "development";
const dev = await buildShell();
const kept = process.env.NODE_ENV;
const workers = [first, second, dev].map((shell) => new TextDecoder().decode(shell.assets.get("/sw.js")?.body));

// The changed source: a plugin appends to one module as it is loaded, so no
// file of the checkout is edited. The build is otherwise what buildShell runs.
process.env.NODE_ENV = "production";
// This checkout's Vite: from a scratch folder, Bun would fetch one of its own.
const { build } = (await import(Bun.resolveSync("vite", ${JSON.stringify(DASHBOARD)}))) as typeof import("vite");
const config = shellBuildConfig();
const edit = {
  name: "test-edit-one-module",
  enforce: "pre" as const,
  transform: (code: string, id: string) => (id.endsWith("/ui/main.tsx") ? code + "\\nglobalThis.__edited = true;\\n" : undefined),
};
const result = await build({ ...config, plugins: [...(config.plugins ?? []), edit] });
const outputs = [result].flat().flatMap((r) => ("output" in r ? r.output : []));
const worker = outputs.find((output) => output.fileName === "sw.js");
const changed = worker?.type === "asset" ? String(worker.source) : "";
console.log(JSON.stringify({ unset, kept, same: digest(first) === digest(second) && digest(first) === digest(dev), workers, changed }));
`,
    );
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.NODE_ENV;
    rebuilt = JSON.parse(execFileSync(bunPath(), [script], { encoding: "utf8", env })) as Rebuilds;
    return rebuilt;
  }
});
