// @vitest-environment node
/**
 * The demo's static build (#99), driven through a real `bun` process as an
 * operator or a static host's build step runs it: the folder must open in a
 * browser with no server, at `/` and at any deep link.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { safeToEmpty } from "./build";

subprocessSuite("bundles the demo shell with bun", 120_000);

const DEMO = import.meta.dirname;
const DEMO_META = '<meta name="ralph-demo" content="1" />';

const scratch = mkdtempSync(join(tmpdir(), "ralph-demo-build-"));
const out = join(scratch, "dist");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("bun dashboard/demo/build.ts", () => {
  beforeAll(() => {
    execFileSync(bunPath(), [join(DEMO, "build.ts"), out], { stdio: "pipe" });
  });

  it("writes index.html, flagged as the demo, and the same document as 404.html for deep links", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain(DEMO_META);
    expect(html).toContain("<title>Fresnel demo</title>");
    expect(readFileSync(join(out, "404.html"), "utf8")).toBe(html);
  });

  it("links only files the folder holds", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    const refs = [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1] ?? "");
    expect(refs.some((ref) => ref.endsWith(".js"))).toBe(true);
    expect(refs.some((ref) => ref.endsWith(".css"))).toBe(true);
    for (const ref of refs) {
      expect(ref).not.toMatch(/^[a-z]+:|^\/\//i);
      expect(existsSync(join(out, ref.replace(/^\.?\//, "")))).toBe(true);
    }
  });

  // The demo spreads the shell's Vite config: what makes the dashboard
  // installable (#857) must stay out, or a visitor could install a simulation.
  it("is not an app to install", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).not.toContain('rel="manifest"');
    expect(html).not.toContain("ralph-installable");
    expect(html).not.toContain("ralph-build");
    expect(existsSync(join(out, "manifest.webmanifest"))).toBe(false);
    expect(existsSync(join(out, "sw.js"))).toBe(false);
  });

  it("bundles the router and the shell's styles", () => {
    const files = readdirSync(out);
    const js = files.filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(out, name), "utf8"));
    expect(js.some((source) => source.includes("NotInDemo"))).toBe(true);
    const css = files.filter((name) => name.endsWith(".css")).map((name) => readFileSync(join(out, name), "utf8"));
    expect(css.length).toBeGreaterThan(0);
    // Tailwind scanned the shell's sources from the demo's root.
    const all = css.join("\n");
    expect(all.length).toBeGreaterThan(10_000);
    expect(all).toContain("bg-sidebar");
  });
});

describe("the folder the build empties", () => {
  it("refuses a non-empty folder that holds no earlier demo build, and leaves it alone", () => {
    const theirs = join(scratch, "someone-elses");
    mkdirSync(theirs);
    writeFileSync(join(theirs, "notes.txt"), "keep me");
    expect(() => execFileSync(bunPath(), [join(DEMO, "build.ts"), theirs], { stdio: "pipe" })).toThrow(/holds no earlier demo build/);
    expect(readFileSync(join(theirs, "notes.txt"), "utf8")).toBe("keep me");
  });

  it("may empty a missing folder, an empty one, or an earlier demo build", async () => {
    const empty = join(scratch, "empty");
    mkdirSync(empty);
    expect(await safeToEmpty(join(scratch, "missing"))).toBe(true);
    expect(await safeToEmpty(empty)).toBe(true);
    const earlier = join(scratch, "earlier");
    mkdirSync(earlier);
    writeFileSync(join(earlier, "index.html"), `<html><head>${DEMO_META}</head></html>`);
    expect(await safeToEmpty(earlier)).toBe(true);
  });

  it("refuses the demo's own folder and every folder holding it, though its index.html is flagged", async () => {
    expect(await safeToEmpty(DEMO)).toBe(false);
    expect(await safeToEmpty(join(DEMO, ".."))).toBe(false);
    expect(await safeToEmpty(join(DEMO, "..", ".."))).toBe(false);
    const before = readdirSync(DEMO).sort();
    expect(() => execFileSync(bunPath(), [join(DEMO, "build.ts"), DEMO], { stdio: "pipe" })).toThrow(/holds no earlier demo build|demo's own source/);
    expect(readdirSync(DEMO).sort()).toEqual(before);
  });
});
