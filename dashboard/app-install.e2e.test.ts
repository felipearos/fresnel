// @vitest-environment node
/**
 * The dashboard as chromium sees an app to install (#857): the manifest it
 * finds through the document parses with no error, and the icons a platform
 * cuts its own shape out of survive the cut.
 *
 * The other suites read the manifest and the PNGs' headers as bytes; only a
 * browser says whether it accepts the one and what the others look like.
 *
 * `Page.getInstallabilityErrors` is not asked: its answer also depends on the
 * browser's profile (every Playwright context is off the record, which is an
 * error of its own), not only on what the dashboard serves.
 * `remote/remote-ui.e2e.test.ts` asks it, in a profile on disk.
 *
 * The browser is Playwright's chromium, found by `e2e-chromium.ts`; with none
 * on the host the suite is skipped.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";

import { findChromium } from "./e2e-chromium";
import { bunPath } from "./fixtures";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the design preview server and a headless chromium", 90_000);

const CHROMIUM = findChromium();

let preview: ChildProcess | null = null;
let browser: Browser | null = null;
let page: Page;

/** Start the preview on a free port and read the port it printed. */
async function startPreview(): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "preview.ts")], {
    env: { ...process.env, RALPH_PREVIEW_PORT: "0", RALPH_PREVIEW_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  preview = child;
  return await new Promise<string>((resolve, reject) => {
    let said = "";
    const timer = setTimeout(() => reject(new Error(`the preview did not start in 60s:\n${said}`)), 60_000);
    const read = (chunk: Buffer): void => {
      said += chunk.toString();
      const found = /preview on (http:\/\/[^\s]+)/.exec(said);
      if (found !== null) {
        clearTimeout(timer);
        resolve(found[1]!);
      }
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the preview exited (${String(code)}):\n${said}`));
    });
  });
}

/**
 * Draws the icon at its own size and counts its pixels in the page, so the
 * megabyte of RGBA never crosses to the test. `outside` is every pixel beyond
 * the centred circle whose diameter is 80 % of the width: a mask may cut all
 * of it, so it must hold nothing but the background.
 */
async function readIcon(path: string): Promise<{ width: number; height: number; transparent: number; markOutside: number; markInside: number }> {
  return await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    let transparent = 0;
    let markOutside = 0;
    let markInside = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        if (data[at + 3] !== 255) transparent++;
        // The first pixel is the corner: the background's colour.
        if (data[at] === data[0] && data[at + 1] === data[1] && data[at + 2] === data[2]) continue;
        if (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) > width * 0.4) markOutside++;
        else markInside++;
      }
    }
    return { width, height, transparent, markOutside, markInside };
  }, path);
}

describe.skipIf(CHROMIUM === null)("the dashboard as an app to install", () => {
  beforeAll(async () => {
    const origin = await startPreview();
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
    page = await browser.newPage();
    await page.goto(`${origin}/`);
    // `/` lands on the project's page: a read before that navigation settles
    // would lose its page under it.
    await page.waitForURL("**/p/preview/");
  });

  afterAll(async () => {
    await browser?.close();
    preview?.kill("SIGTERM");
  });

  it("links a manifest chromium parses without an error", async () => {
    const session = await page.context().newCDPSession(page);
    const manifest = await session.send("Page.getAppManifest");
    expect(manifest.errors).toEqual([]);
    expect(manifest.url).toMatch(/\/manifest\.webmanifest$/);
    expect(JSON.parse(manifest.data ?? "")).toMatchObject({ name: "Fresnel" });
    await session.detach();
  });

  it("fills the maskable icon to its edges and keeps the mark in the safe zone", async () => {
    const icon = await readIcon("/icon-maskable-512.png");
    expect(icon).toMatchObject({ width: 512, height: 512, transparent: 0, markOutside: 0 });
    expect(icon.markInside).toBeGreaterThan(0);
  });

  it("leaves no transparent pixel in the apple-touch-icon, which iOS would paint black", async () => {
    const icon = await readIcon("/apple-touch-icon.png");
    expect(icon).toMatchObject({ width: 180, height: 180, transparent: 0 });
    expect(icon.markInside).toBeGreaterThan(0);
  });
});
