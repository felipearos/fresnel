// @vitest-environment node
/**
 * The demo's static build (#99), driven through a real `bun` process as an
 * operator or a static host's build step runs it: the folder must open in a
 * browser with no server, at `/` and at any deep link.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-timeouts";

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
    expect(html).toContain("<title>Software Factory demo</title>");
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
