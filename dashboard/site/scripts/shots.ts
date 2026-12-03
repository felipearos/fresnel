/**
 * Takes the landing page's screenshots of the demo, so they can be retaken the
 * same way after the dashboard changes. Every image under public/shots/ comes
 * from here; see dashboard/site/README.md, "Screenshots", before retaking one.
 *
 *   bun dashboard/site/scripts/shots.ts                  every shot, from the live demo
 *   bun dashboard/site/scripts/shots.ts review-backlog   one shot, by name
 *   RALPH_SHOTS_BASE=http://127.0.0.1:8795 bun …         from `bun run dashboard:demo` instead
 *   bun dashboard/site/scripts/shots.ts --gallery <dir>  the gallery below, as PNGs into <dir>
 *
 * The demo's own bar ("Demo — a simulated factory…") is hidden in every shot:
 * the pictures show the dashboard, and the page around them says it is a demo.
 *
 * The gallery (`GALLERY`) is the wider set, for posts and docs rather than the
 * landing page: every page of the busy `storefront`, the All projects views,
 * the other trackers' backlogs, the bad day and the gallery of every state.
 * It is written where `--gallery` says, never under public/, so the site ships
 * only the images it shows.
 *
 * A shot with `source: "dashboard"` shows something the demo does not serve
 * (a ticket or a PR in full, a PR's diff), so it comes from the operator dashboard running on this machine
 * (RALPH_SHOTS_DASHBOARD, default http://127.0.0.1:8791) and the factory's own
 * public project. Those shots crop to one element, so the Projects rail, which
 * lists every project on the machine, never reaches the image.
 *
 * Needs the chromium in Playwright's cache (dashboard/e2e-chromium.ts) and
 * ImageMagick's `magick` on PATH for the WebP encode.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
  /** Extra ms to wait after `prepare`, for a read that starts then (a PR's diff). */
  settle?: number;
  /** Also write a 1440px-wide copy, `<name>-1440.webp`, for narrow screens. */
  narrow?: boolean;
};

/**
 * Hides the demo's bar and gives the page back the room it kept for it. Added
 * before the page's own scripts run, so no frame is ever laid out around it.
 */
const HIDE_DEMO_BAR = ".demo-banner{display:none!important}:root{--demo-banner-height:0px!important}";

/**
 * What a dashboard shot crops away: the Projects rail and the project
 * sidebar, which name every project on the machine and its path. A shot from
 * the dashboard keeps only what is right of them.
 */
const DASHBOARD_CHROME_WIDTH = 312;

/** Opens the project side panel on `tabs` before the page loads, as its own remembered state would. */
const sidePanel = (project: string, tabs: unknown[], active = 0): Record<string, unknown> => ({
  [`ralph.dashboard.sidePanel.${project}`]: { open: true, tabs, active },
});

export const SHOTS: Shot[] = [
  // Hero: the All projects floor, every project and agent at work.
  { name: "factory", path: "/factory", expect: "All projects", narrow: true },
  // "How it ships": one project's backlog, the default By spec view.
  { name: "backlog", path: "/p/storefront/backlog", expect: "Spec:", narrow: true },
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
  // "Review what it shipped", right: the project side panel's pull requests,
  // each with its diffstat, checks and branch: the coders' own, then the
  // standing ones (a bot's, a person's draft).
  {
    name: "review-pulls",
    path: "/p/storefront/backlog",
    expect: "Pull requests",
    storage: sidePanel("storefront", [{ kind: "pulls" }]),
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

/** A click on the control named `name`, as a `prepare` step. */
const press =
  (role: "button" | "tab" | "link", name: string | RegExp) =>
  async (page: Page): Promise<void> => {
    await page.getByRole(role, { name }).first().click();
  };

/** The factory's own project on the local dashboard, where the gallery reads what the demo does not serve. */
const OWN = "software-factory";

/**
 * The gallery: the dashboard from many sides. Demo shots are the whole
 * 1440x900 viewport; a dashboard shot is cropped to the page and side panel.
 * A ticket or PR in full and its diff are not in the demo, so those come
 * from the local dashboard and the factory's own public repository:
 * `RALPH_SHOTS_TICKET` and `RALPH_SHOTS_PULL` name which ones (check what they
 * show before publishing a retake).
 */
const TICKET = Number(process.env.RALPH_SHOTS_TICKET ?? 98);
const PULL = Number(process.env.RALPH_SHOTS_PULL ?? 245);
export const GALLERY: Shot[] = [
  // All projects: the floor and each of its views.
  { name: "01-all-projects", path: "/factory", expect: "All projects" },
  { name: "02-all-projects-inbox", path: "/factory", expect: "All projects", prepare: press("tab", "Inbox") },
  { name: "03-all-projects-matrix", path: "/factory", expect: "All projects", prepare: press("tab", "Matrix") },
  { name: "04-all-projects-pipeline", path: "/factory", expect: "All projects", prepare: press("tab", "Pipeline") },
  { name: "05-all-projects-timeline", path: "/factory", expect: "All projects", prepare: press("tab", "Timeline") },
  { name: "06-all-projects-lanes", path: "/factory", expect: "All projects", prepare: press("tab", "Lanes") },
  // The busy project, page by page.
  { name: "10-agents", path: "/p/storefront", expect: "Triage" },
  { name: "11-agents-cards", path: "/p/storefront", expect: "Triage", prepare: async (page) => void (await page.getByText("coder", { exact: true }).first().scrollIntoViewIfNeeded()) },
  { name: "12-loop", path: "/p/storefront/loops/ada", expect: "Phase" },
  { name: "13-backlog-by-spec", path: "/p/storefront/backlog", expect: "Spec:" },
  { name: "14-backlog-by-state", path: "/p/storefront/backlog", expect: "In flight", prepare: press("button", "By state") },
  { name: "15-backlog-pull-requests", path: "/p/storefront/backlog", expect: "Pull requests", storage: sidePanel("storefront", [{ kind: "tickets" }, { kind: "pulls" }], 1) },
  { name: "16-backlog-tickets", path: "/p/storefront/backlog", expect: "Tickets", storage: sidePanel("storefront", [{ kind: "tickets" }, { kind: "pulls" }], 0) },
  { name: "17-ci-health", path: "/p/storefront/ci", expect: "Needs attention" },
  { name: "18-ci-health-costs", path: "/p/storefront/ci", expect: "What it costs", prepare: async (page) => void (await page.getByText("The doctors").first().scrollIntoViewIfNeeded()) },
  {
    name: "19-learnings",
    path: "/p/storefront/learnings",
    expect: "Learnings",
    // The first entry opened: what was seen, the workaround and where its fix stands.
    prepare: async (page) => void (await page.getByText("The cart e2e flakes", { exact: false }).first().click()),
  },
  { name: "20-reconciliation", path: "/p/storefront/reconciliation", expect: "Prunable" },
  { name: "21-labels", path: "/p/storefront/labels", expect: "Needed by the loops" },
  { name: "22-notifications", path: "/p/storefront/notifications", expect: "Notifications" },
  { name: "23-usage", path: "/p/storefront/usage", expect: "Usage" },
  { name: "24-evals", path: "/p/storefront/evals", expect: "Evals" },
  { name: "25-ownership", path: "/p/storefront/ownership", expect: "Ownership" },
  { name: "26-settings", path: "/p/storefront/settings/general", expect: "Settings" },
  { name: "27-connectors", path: "/p/storefront/settings/connectors", expect: "Connectors" },
  { name: "28-automations", path: "/settings/automations", expect: "Automations" },
  // The other projects: each tracker, the whole crew, the bad day and every state.
  { name: "30-backlog-jira", path: "/p/ledger-api/backlog", expect: "LED-" },
  { name: "31-backlog-linear", path: "/p/pocket/backlog", expect: "POC-" },
  { name: "32-crew", path: "/p/acme-shop", expect: "Triage" },
  { name: "33-crew-ci", path: "/p/acme-shop/ci", expect: "CI health" },
  { name: "34-bad-day", path: "/p/legacy-portal", expect: "rex" },
  { name: "35-every-state", path: "/p/kitchen-sink", expect: "Triage" },
  { name: "36-every-state-ci", path: "/p/kitchen-sink/ci", expect: "Needs attention" },
  { name: "37-every-state-backlog", path: "/p/kitchen-sink/backlog", expect: "Backlog" },
  { name: "38-sleeping-project", path: "/p/night-batch", expect: "night-batch" },
  // Not in the demo: a ticket and a PR in full, and the PR's diff, from the factory's own repository.
  { name: "50-live-backlog", path: `/p/${OWN}/backlog`, source: "dashboard", expect: "Spec:" },
  { name: "51-live-tickets", path: `/p/${OWN}/backlog`, source: "dashboard", expect: "Tickets", storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }], 0) },
  { name: "52-live-pull-requests", path: `/p/${OWN}/backlog`, source: "dashboard", expect: "Pull requests", storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }], 1) },
  { name: "53-live-ticket", path: `/p/${OWN}/backlog`, source: "dashboard", expect: `#${TICKET}`, storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }, { kind: "ticket", number: TICKET }], 2) },
  { name: "54-live-pull", path: `/p/${OWN}/backlog`, source: "dashboard", expect: `#${PULL}`, storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }, { kind: "pull", number: PULL }], 2) },
  {
    name: "55-live-pull-diff",
    path: `/p/${OWN}/backlog`,
    source: "dashboard",
    expect: `#${PULL}`,
    storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }, { kind: "pull", number: PULL }], 2),
    prepare: press("tab", /^Code/),
    settle: 12_000,
  },
  {
    name: "58-live-pull-timeline",
    path: `/p/${OWN}/backlog`,
    source: "dashboard",
    expect: `#${PULL}`,
    storage: sidePanel(OWN, [{ kind: "tickets" }, { kind: "pulls" }, { kind: "pull", number: PULL }], 2),
    prepare: press("tab", /^Timeline/),
  },
  { name: "56-live-learnings", path: `/p/${OWN}/learnings`, source: "dashboard", expect: "Learnings" },
  { name: "57-live-ci-health", path: `/p/${OWN}/ci`, source: "dashboard", expect: "CI health" },
];

function encode(png: string, webp: string, width?: number) {
  const args = [png, ...(width ? ["-resize", `${width}x`] : []), "-quality", "82", webp];
  const run = spawnSync("magick", args, { stdio: "inherit" });
  if (run.status !== 0) throw new Error(`magick failed on ${webp}`);
}

async function main() {
  const args = process.argv.slice(2);
  const flag = args.indexOf("--gallery");
  const galleryDir = flag < 0 ? null : (args[flag + 1] ?? null);
  if (flag >= 0 && (galleryDir === null || galleryDir.startsWith("--"))) throw new Error("--gallery needs a folder to write into");
  const list = galleryDir === null ? SHOTS : GALLERY;
  const only = new Set(flag < 0 ? args : [...args.slice(0, flag), ...args.slice(flag + 2)]);
  const shots = only.size ? list.filter((shot) => only.has(shot.name)) : list;
  if (only.size && shots.length !== only.size) throw new Error(`unknown shot; have: ${list.map((s) => s.name).join(", ")}`);
  const executablePath = findChromium();
  if (!executablePath) throw new Error("no chromium in Playwright's cache; see dashboard/e2e-chromium.ts");
  if (galleryDir !== null) mkdirSync(galleryDir, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  const scratch = mkdtempSync(join(tmpdir(), "fresnel-shots-"));
  const failed: string[] = [];
  try {
    for (const shot of shots) {
      // A context of its own per shot: one shot's remembered panel or project must not open in the next.
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });
      const page = await context.newPage();
      const fromDashboard = shot.source === "dashboard";
      const entries = Object.entries(shot.storage ?? {}).map(([key, value]) => [key, JSON.stringify(value)]);
      await page.addInitScript(
        ({ pairs, css }) => {
          for (const [key, value] of pairs) window.localStorage.setItem(key!, value!);
          if (css === null) return;
          const hide = () => {
            const style = document.createElement("style");
            style.textContent = css;
            document.head.append(style);
          };
          if (document.head) hide();
          else document.addEventListener("DOMContentLoaded", hide);
        },
        { pairs: entries, css: fromDashboard ? null : HIDE_DEMO_BAR },
      );
      try {
        // The dashboard keeps polling, so it is never network-idle; the demo is.
        await page.goto((fromDashboard ? DASHBOARD : BASE) + shot.path, { waitUntil: fromDashboard ? "load" : "networkidle" });
        // The simulation needs a few seconds to put loops to work.
        await page.waitForTimeout(galleryDir === null ? 10_000 : 4_000);
        await shot.prepare?.(page);
        await page.getByText(shot.expect, { exact: false }).first().waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1_500 + (shot.settle ?? 0));
        const png = join(galleryDir ?? scratch, `${shot.name}.png`);
        let clip = shot.clip;
        if (shot.element) {
          const box = await page.locator(shot.element.selector).boundingBox();
          if (!box) throw new Error(`${shot.element.selector} is not on the page`);
          clip = { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, shot.element.maxHeight ?? box.height) };
        } else if (fromDashboard && clip === undefined) {
          clip = { x: DASHBOARD_CHROME_WIDTH, y: 0, width: 1440 - DASHBOARD_CHROME_WIDTH, height: 900 };
        }
        await page.screenshot({ path: png, clip });
        if (galleryDir === null) {
          encode(png, join(OUT, `${shot.name}.webp`));
          if (shot.narrow) encode(png, join(OUT, `${shot.name}-1440.webp`), 1440);
        }
        console.log(`${shot.name} from ${shot.path}`);
      } catch (error) {
        // One page that did not draw must not cost the rest of a long run.
        failed.push(shot.name);
        console.error(`${shot.name}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failed.length > 0) throw new Error(`not taken: ${failed.join(", ")}`);
}

if (import.meta.main) await main();
