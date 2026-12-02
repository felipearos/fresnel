/**
 * Renders the social card (`public/og.png`, 1200x630) from the built page's hero.
 *
 *   bun run site:build
 *   bun x vite preview --config dashboard/site/vite.config.ts --port 4789 &
 *   bun dashboard/site/scripts/og-image.ts [http://localhost:4789/]
 */
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { findChromium } from "../../e2e-chromium.ts";

const url = process.argv[2] ?? "http://localhost:4789/";
const executablePath = findChromium();
if (executablePath === null) throw new Error("No chromium on this host: set RALPH_TEST_E2E_CHROMIUM.");

const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
await page.goto(url, { waitUntil: "networkidle" });
// The card is the hero alone: no sticky nav, no announcement pill, the product shot pulled up.
await page.addStyleTag({
  content: `
    html { scrollbar-gutter: auto !important; overflow: hidden; }
    header { display: none !important; }
    main > section:first-child { padding-top: 56px !important; }
    main > section:first-child > a { display: none !important; }
    main > section:first-child > h1 { margin-top: 0 !important; font-size: 64px !important; }
    .tilt { margin-top: 40px !important; }
  `,
});
await page.waitForTimeout(800);
await page.screenshot({ path: fileURLToPath(new URL("../public/og.png", import.meta.url)) });
await browser.close();
