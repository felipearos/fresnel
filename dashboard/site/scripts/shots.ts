/**
 * Takes the landing page's screenshots of the demo, so they can be retaken the
 * same way after the dashboard changes. Every image under public/shots/ comes
 * from here; see dashboard/site/README.md, "Screenshots", before retaking one.
 *
 *   bun dashboard/site/scripts/shots.ts                  every shot, from the live demo
 *   bun dashboard/site/scripts/shots.ts review-backlog   one shot, by name
 *   RALPH_SHOTS_BASE=http://127.0.0.1:8795 bun …         from `bun run dashboard:demo` instead
 *
 * A shot with `source: "dashboard"` shows something the demo does not serve
 * yet, so it comes from the operator dashboard running on this machine
 * (RALPH_SHOTS_DASHBOARD, default http://127.0.0.1:8791) and the factory's own
 * public project. Those shots crop to one element, so the Projects rail, which
 * lists every project on the machine, never reaches the image.
 *
 * Needs the chromium in Playwright's cache (dashboard/e2e-chromium.ts) and
 * ImageMagick's `magick` on PATH for the WebP encode.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Page } from "playwright-core";

import { findChromium } from "../../e2e-chromium";

const BASE = process.env.RALPH_SHOTS_BASE ?? "https://fresnel-demo.vercel.app";
const DASHBOARD = process.env.RALPH_SHOTS_DASHBOARD ?? "http://127.0.0.1:8791";
const OUT = join(import.meta.dirname, "../public/shots");

type Shot = {
  name: string;
  path: string;
  /** Where the page comes from: the demo (default) or the local dashboard. */
  source?: "demo" | "dashboard";
  /** localStorage entries to set before the page loads, e.g. to open a panel. */
  storage?: Record<string, unknown>;
  /** Shoot this element only, at most `maxHeight` CSS pixels of it from the top. */
  element?: { selector: string; maxHeight?: number };
  /** What must be on screen before the shot; the script waits for it. */
  expect: string;
  /** Anything to do on the page first, e.g. switch a view. */
  prepare?: (page: Page) => Promise<void>;
  /** CSS pixels of the 1440x900 viewport to keep; absent keeps the whole viewport. */
  clip?: { x: number; y: number; width: number; height: number };
  /** Also write a 1440px-wide copy, `<name>-1440.webp`, for narrow screens. */
  narrow?: boolean;
};

export const SHOTS: Shot[] = [
  // Hero: the All projects floor, every project and agent at work.
  { name: "factory", path: "/factory", expect: "All projects", narrow: true },
  // "How it ships": one project's backlog, the default By spec view.
  { name: "backlog", path: "/p/acme-shop/backlog", expect: "Backlog", narrow: true },
  // "Review what it shipped", left: the backlog By state, down to In flight,
  // which must show a loop holding a ticket (the simulation claims one within
  // a few seconds of a fresh load).
  {
    name: "review-backlog",
    path: "/p/acme-shop/backlog",
    expect: "In flight",
    prepare: async (page) => {
      await page.getByRole("button", { name: "By state" }).click();
    },
    clip: { x: 330, y: 76, width: 1092, height: 690 },
  },
  // "Review what it shipped", right: ralph's page, from its phase strip down
  // to its issues table. The clip starts below the page's header on purpose:
  // the demo shows a "NotInDemo" banner there (ITERATE.md, Next 1).
  // "Review what it shipped", right: the project side panel's pull requests,
  // each with its diffstat, checks and branch. Not in the demo yet, so it is
  // the factory's own project on the local dashboard; the PRs are whatever is
  // open there, so check the titles before committing a retake.
  {
    name: "review-pulls",
    path: "/p/software-factory/backlog",
    source: "dashboard",
    expect: "Pull requests",
    storage: { "ralph.dashboard.sidePanel.software-factory": { open: true, tabs: [{ kind: "pulls" }], active: 0 } },
    element: { selector: 'aside[aria-label="Side panel"]', maxHeight: 600 },
  },
  // Retired from the page for now, kept so it can come back: ralph's run.
  {
    name: "review-loop",
    path: "/p/acme-shop/loops/ralph",
    expect: "Phase",
    clip: { x: 330, y: 330, width: 1092, height: 470 },
  },
];

function encode(png: string, webp: string, width?: number) {
  const args = [png, ...(width ? ["-resize", `${width}x`] : []), "-quality", "82", webp];
  const run = spawnSync("magick", args, { stdio: "inherit" });
  if (run.status !== 0) throw new Error(`magick failed on ${webp}`);
}

async function main() {
  const only = new Set(process.argv.slice(2));
  const shots = only.size ? SHOTS.filter((shot) => only.has(shot.name)) : SHOTS;
  if (only.size && shots.length !== only.size) throw new Error(`unknown shot; have: ${SHOTS.map((s) => s.name).join(", ")}`);
  const executablePath = findChromium();
  if (!executablePath) throw new Error("no chromium in Playwright's cache; see dashboard/e2e-chromium.ts");
  const browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
  const scratch = mkdtempSync(join(tmpdir(), "fresnel-shots-"));
  try {
    for (const shot of shots) {
      const page = await context.newPage();
      if (shot.storage) {
        const entries = Object.entries(shot.storage).map(([key, value]) => [key, JSON.stringify(value)]);
        await page.addInitScript((pairs) => {
          for (const [key, value] of pairs) window.localStorage.setItem(key!, value!);
        }, entries);
      }
      // The dashboard keeps polling, so it is never network-idle; the demo is.
      await page.goto((shot.source === "dashboard" ? DASHBOARD : BASE) + shot.path, { waitUntil: shot.source === "dashboard" ? "load" : "networkidle" });
      // The simulation needs a few seconds to put loops to work.
      await page.waitForTimeout(10_000);
      await shot.prepare?.(page);
      await page.getByText(shot.expect, { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1_500);
      const png = join(scratch, `${shot.name}.png`);
      let clip = shot.clip;
      if (shot.element) {
        const box = await page.locator(shot.element.selector).boundingBox();
        if (!box) throw new Error(`${shot.name}: ${shot.element.selector} is not on the page`);
        clip = { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, shot.element.maxHeight ?? box.height) };
      }
      await page.screenshot({ path: png, clip });
      encode(png, join(OUT, `${shot.name}.webp`));
      if (shot.narrow) encode(png, join(OUT, `${shot.name}-1440.webp`), 1440);
      console.log(`${shot.name}.webp from ${shot.path}`);
      await page.close();
    }
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
