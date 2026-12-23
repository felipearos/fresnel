/**
 * The installed app's icons, drawn from the landing page's favicon.
 *
 * `bun run dashboard:icons` turns `dashboard/site/public/favicon.svg` into the
 * PNGs beside this file, screenshotted with the chromium Playwright's cache
 * holds (`dashboard/e2e-chromium.ts`). Never hand-edit a PNG: change the
 * favicon and run this again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { findChromium } from "../e2e-chromium";

/**
 * `fill`: the platform cuts its own shape out of the icon (Android's mask,
 * iOS's rounded square), so the colour must reach every corner.
 */
const ICONS: { file: string; size: number; fill: boolean }[] = [
  { file: "icon-192.png", size: 192, fill: false },
  { file: "icon-512.png", size: 512, fill: false },
  { file: "icon-maskable-512.png", size: 512, fill: true },
  { file: "apple-touch-icon.png", size: 180, fill: true },
];

/**
 * The mark with its background's rounded corners squared off. The glyph keeps
 * its size: it already sits within the middle 80 %, the part a mask never cuts.
 */
function squared(svg: string): string {
  const out = svg.replace(/(<rect\b[^>]*?) rx="[^"]*"/, "$1");
  // Without this a redrawn favicon would give icons with transparent corners.
  if (out === svg) throw new Error("favicon.svg has no <rect … rx=\"…\"> to square off; update app-icons/render.ts to match the new drawing");
  return out;
}

async function main(): Promise<number> {
  const dir = import.meta.dirname;
  const mark = readFileSync(join(dir, "..", "site", "public", "favicon.svg"), "utf8");
  const full = squared(mark);

  const executablePath = findChromium();
  if (!executablePath) {
    console.error("no chromium in Playwright's cache: run `bun x playwright-core install chromium` once");
    return 1;
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const { file, size, fill } of ICONS) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<!doctype html><style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${fill ? full : mark}`);
      // Chromium paints a white page by default, which would show in the
      // rounded corners.
      await page.screenshot({ path: join(dir, file), omitBackground: true });
      console.log(`dashboard/app-icons/${file}`);
    }
  } finally {
    await browser.close();
  }
  return 0;
}

if (import.meta.main) process.exit(await main());
