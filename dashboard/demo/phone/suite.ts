/**
 * The phone suite: every main page of the dashboard is usable at the width of
 * a phone, in a real browser (#863).
 *
 * It builds the demo, opens each page of its `kitchen-sink` project (the one
 * that holds every state the pages draw) on a touch screen 390 px wide,
 * measures it with `auditPage` (`../phone-audit.ts`), narrows the same document
 * to 360 px and measures it again. Only a browser knows where a line wraps,
 * what a tap lands on, and what passes the edge of the screen.
 *
 * Each screen has two files of its own (#1155), so that two phone tickets do
 * not meet in one: `<screen>.screen.ts` declares its pages, budgets and sheets,
 * and `<screen>.e2e.test.ts` holds its tests, inside `phoneSuite`. What holds
 * for every page (the walk, the routes, the budgets) is `pages.e2e.test.ts`.
 * This module is the setup and the helpers that several of them use; a helper
 * of one screen belongs in that screen's file.
 *
 * The sheets the settings are edited in are opened too (#867), measured the
 * same way and again with a keyboard's worth of the screen gone.
 *
 * Every wait is a bounded predicate, never a fixed sleep (AGENTS.md, house
 * rule 4).
 *
 * With no chromium on the host the browser half is skipped; that a CI host has
 * one is `../click-through.e2e.test.ts`'s to check.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findChromium } from "../../e2e-chromium";
import { bunPath } from "../../fixtures";
import { subprocessSuite } from "../../../test-support/test-timeouts";
import { type BuiltDemo, RENDER_TIMEOUT_MS, rendered, serve } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, budgetLine, lengthProblems, measureLength } from "../phone-audit";
import { DEMO_SEED, DEMO_SPEED } from "../world";
import { barOf, ofProject, type Opener, type Screen, settingsTitle, type Sheet } from "./screen";
import { PHONE_BUDGET } from "./screens";

subprocessSuite("builds the demo with bun, serves it and drives a headless chromium", 240_000);

/** The served demo and the browser of this test file, while `phoneSuite` runs. */
export let demo: BuiltDemo | null = null;
export let browser: Browser | null = null;

const CHROMIUM = findChromium();

/** The screens a page is measured on, widest first: each page is loaded once, then narrowed. */
export const SCREENS = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
] as const;

/** How many pages one test file opens at once: each is a renderer, beside those of the files that run with it. */
export const PAGES_AT_ONCE = 4;

/**
 * How long the walk may keep opening pages, of its 240s budget: past this it
 * reports what it skipped, rather than being killed before it says anything.
 */
export const WALK_DEADLINE_MS = 140_000;

/** Waits until the page is laid out at `width`: fonts in, and the same height on several frames running. */
export async function settled(page: Page, width: number): Promise<void> {
  await page.waitForFunction(
    (wanted) => {
      const seen = window as Window & { __phoneLayout?: { key: string; frames: number } };
      const root = document.documentElement;
      const key = `${root.clientWidth}x${root.scrollHeight}`;
      const last = seen.__phoneLayout;
      const frames = last?.key === key ? last.frames + 1 : 0;
      seen.__phoneLayout = { key, frames };
      // The layout's width, not `innerWidth`: that one grows with a page too wide for the screen.
      return root.clientWidth === wanted && document.fonts.status === "loaded" && frames >= 2;
    },
    width,
    { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
  );
}

/**
 * The shell names Geist, which few hosts have, and falls back to the host's
 * own font: a line a few px too wide on a loop's host fitted under CI's, and
 * its known fault then "passed". So the suite brings the fonts, the landing
 * page's, under the names the shell asks for first.
 */
const FONTS = [
  { family: "Geist", file: "inter-latin-wght-normal.woff2" },
  { family: "Geist Mono", file: "jetbrains-mono-latin-wght-normal.woff2" },
].map(({ family, file }) => ({
  family,
  data: readFileSync(join(import.meta.dirname, "../../site/public/fonts", file)).toString("base64"),
}));

export const phone = async (): Promise<BrowserContext> => {
  const context = await browser!.newContext({ viewport: SCREENS[0], hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  await context.addInitScript((fonts) => {
    for (const { family, data } of fonts) {
      // From bytes, not a URL: such a face is ready at once, so no page is measured before it.
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      document.fonts.add(new FontFace(family, bytes, { weight: "100 900" }));
    }
  }, FONTS);
  return context;
};

/**
 * A phone whose simulated factory stands still at its start. The demo runs at
 * ten times real time, and All projects draws its busy projects: with the
 * clock on, a page's length would depend on how slow the host is.
 */
export const stillPhone = async (): Promise<BrowserContext> => stoodStill(await phone());

/** The same for a context of any other screen. */
export const stoodStill = async (context: BrowserContext): Promise<BrowserContext> => {
  await context.addInitScript(
    ({ seed, speed }) => {
      // `STORAGE_KEY` of `boot.ts`, which only runs in a browser. Kept over the pages of one context, as a visitor's is.
      const key = "software-factory.demo";
      if (localStorage.getItem(key) !== null) return;
      const origin = Date.now();
      localStorage.setItem(key, JSON.stringify({ seed, origin, commands: [], edits: [], clock: { speed, paused: true, anchorReal: origin, anchorSim: 0 } }));
    },
    { seed: DEMO_SEED, speed: DEMO_SPEED },
  );
  return context;
};

/** The Factory's settings are read through the project used last. This one was on the showcase, which holds every state. */
export const showcased = async (context: BrowserContext): Promise<BrowserContext> => {
  // `LAST_PROJECT_KEY` of `app.tsx`.
  await context.addInitScript((project) => void localStorage.setItem("ralph.dashboard.lastProject", project), SHOWCASE_ID);
  return context;
};

/** What is wrong with the length of the page, or of the sheet open on it, as it stands on the first screen. */
export async function lengthOf(page: Page, line: string, what: "page" | "sheet" = "page"): Promise<string[]> {
  return lengthProblems(line, await page.evaluate(measureLength, what), SCREENS[0].height, PHONE_BUDGET);
}

/**
 * Waits until the open sheet is drawn and stands still: its form is a chunk
 * of its own that then waits for a read, and it slides in when it opens and
 * again after each `auditPage`, which stops every animation while it measures.
 */
export async function still(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const sheet = [...document.querySelectorAll<HTMLElement>('[data-slot="sheet-content"], [data-slot="dialog-content"]')].at(-1);
      if (sheet === undefined || sheet.innerText.trim() === "" || sheet.querySelector('[data-slot="skeleton"]') !== null) return false;
      return sheet.getAnimations().every(({ playState }) => playState === "finished");
    },
    undefined,
    { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
  );
}

/** Two frames on: what the page holds now, or an event set off, has been drawn. */
export const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

/** The menu beside the title of Usage's Spend section; it is named by the scope chosen in it. */
export const spendScopeOf = (page: Page): Locator => page.getByRole("button", { name: /^Spend scope: / });

/** Picks a scope of Usage's spend from its menu, and waits until the menu is gone: it holds the page still while it is open. */
export async function pickSpendScope(page: Page, label: string): Promise<void> {
  await spendScopeOf(page).tap();
  await page.getByRole("menuitemradio", { name: label, exact: true }).tap();
  await page.getByRole("menu").waitFor({ state: "detached" });
  await expect.poll(() => spendScopeOf(page).getAttribute("aria-label"), { timeout: RENDER_TIMEOUT_MS }).toBe(`Spend scope: ${label}`);
}

/** Runs `use` on a fresh phone at `path`, once per screen, each of them drawn and laid out. */
export async function onEachScreen(path: string, use: (page: Page, width: number) => Promise<void>, open: () => Promise<BrowserContext> = phone): Promise<void> {
  const context = await open();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    for (const screen of SCREENS) {
      await page.setViewportSize(screen);
      await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      await settled(page, screen.width);
      await use(page, screen.width);
    }
  } finally {
    await context.close();
  }
}

/**
 * Runs `check` on a fresh phone at `path`, with a count of the commands the
 * page sent. While `__hold` is set, their answers wait for `__release`;
 * `__views` counts the answers of the controls' own read. The plugin check a
 * loop's page runs by itself is a POST too, and no command.
 */
export async function onCommandsAt(path: string, check: (page: Page, sent: () => Promise<number>) => Promise<void>, screen: (typeof SCREENS)[number] = SCREENS[0]): Promise<void> {
  const context = await phone();
  try {
    await context.addInitScript(() => {
      const at = window as unknown as { __commands: number; __views: number; __hold: boolean; __release: () => void };
      let release = (): void => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      Object.assign(at, { __commands: 0, __views: 0, __hold: false, __release: release });
      let inner = window.fetch;
      const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
        if (init?.method === "POST" && !pathname.endsWith("/doctor")) {
          at.__commands += 1;
          if (at.__hold) await released;
        }
        const answered = await inner(input, init);
        if (pathname.endsWith("/controls")) at.__views += 1;
        return answered;
      };
      Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await page.setViewportSize(screen);
    await page.goto(`${demo!.origin}${path}`);
    await check(page, () => page.evaluate(() => (window as unknown as { __commands: number }).__commands));
  } finally {
    await context.close();
  }
}

/**
 * The element's box; a control that is not drawn fails here, by name. It asks
 * again first: a loading shape can give way to the real control between
 * finding it and measuring it, and it then has no box (Add agent, #1067).
 * Not with `expect.poll`, which fails in a concurrent test once another ends.
 */
export async function boxOf(control: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  for (;;) {
    const box = await control.boundingBox();
    if (box !== null) return box;
    if (Date.now() > deadline) throw new Error(`${control} is not drawn`);
    await control.page().waitForTimeout(50);
  }
}

/** The top of `place` on the screen, and whether a tap there lands on it. */
export const landing = (place: Locator) =>
  place.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 2);
    const header = document.querySelector("[data-frame-header]")!.getBoundingClientRect().bottom;
    return { below: box.top - header, clear: hit !== null && element.contains(hit) };
  });

/**
 * Scrolls to the end, and says how far above the dock the last thing drawn
 * in the page's body ends: negative when the dock is over it. What is drawn,
 * not the body's own box, whose padding would hide a few lost px. Handed to
 * `page.evaluate`, so self-contained; one call, so no refresh comes between.
 */
export function roomAboveDock(): { room: number; last: string; dock: number } {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  const body = document.querySelector("[data-page-body]")!;
  let end = -Infinity;
  let last = "";
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.nodeType === Node.TEXT_NODE;
    const element = text ? node.parentElement! : (node as Element);
    // A box of its own ends the page only when a finger can use it, or it is a picture.
    if (text ? node.nodeValue!.trim() === "" : !element.matches("button, a[href], input, select, textarea, img, svg")) continue;
    if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const range = document.createRange();
    range.selectNode(node);
    const box = range.getBoundingClientRect();
    let [top, bottom, left, right] = [box.top, box.bottom, box.left, box.right];
    // What a box that scrolls or cuts hides is not drawn: the words for a screen reader too.
    for (let around: Element | null = element; around !== null && around !== body; around = around.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(around);
      const edge = around.getBoundingClientRect();
      if (overflowY !== "visible") [top, bottom] = [Math.max(top, edge.top), Math.min(bottom, edge.bottom)];
      if (overflowX !== "visible") [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
    }
    if (bottom - top <= 1 || right - left <= 1 || bottom <= end) continue;
    end = bottom;
    last = (element.textContent ?? "").trim().slice(0, 40) || element.tagName.toLowerCase();
  }
  const dock = document.querySelector("[data-phone-dock]")!.getBoundingClientRect();
  return { room: dock.top - end, last, dock: dock.height };
}

/** Waits until an open dialog or sheet stands still: it takes 100 ms to reach the size a new screen or inset gives it. */
export async function panelsStill(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      // The menu behind More too: until it is in, a tap falls through it to the overlay.
      [...document.querySelectorAll('[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="sidebar"][data-mobile="true"]')].every((panel) =>
        panel.getAnimations().every(({ playState }) => playState === "finished"),
      ),
    undefined,
    { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
  );
}

export async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
  expect(await rendered(page)).toBe(true);
}

export const placesOf = (page: Page): Locator => barOf(page).locator("> *");
/** What is written under the icons of `places`, without what a screen reader hears of a mark. */
export const labelsOf = (places: Locator): Promise<string[]> =>
  places.evaluateAll((all) => all.map((place) => place.querySelector(":scope > span:not([aria-hidden]):not(:has(svg))")!.textContent!));

/** From a Settings page to the one at `path`, as a finger goes: its title, then the section's row. */
export async function toSettings(page: Page, path: string): Promise<void> {
  await settingsTitle(page).tap();
  await page.locator(`[data-detail-sheet] a[href="${path}"]`).tap();
  await page.waitForURL(`**${path}`);
  await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
}

/** Runs `check` on `path` of the showcase, drawn on `screen`, with touch. */
export async function onPhone(path: string, screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
  const context = await phone();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await page.setViewportSize(screen);
    await page.goto(`${demo!.origin}${ofProject(path)}`);
    expect(await rendered(page)).toBe(true);
    await settled(page, screen.width);
    await check(page);
  } finally {
    await context.close();
  }
}

/** The first number in the words of `element`. */
export const numberIn = async (element: Locator): Promise<number> => Number(/\d+/.exec(await element.innerText())![0]);

export const filterButton = (page: Page): Locator => page.locator('[data-slot="filter-button"]');

export const alertSheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
export const scrollOf = (page: Page): Promise<number> => page.evaluate(() => window.scrollY);
/** The second line of a row, under its title. */
export const factsOf = (row: Locator): Promise<string> =>
  row.evaluate((element) => element.querySelector(".line-clamp-2")!.parentElement!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim());

/** What the open sheet lists, value by label. */
export const fieldsOf = (page: Page): Promise<Record<string, string>> =>
  alertSheet(page)
    .locator("dl > div")
    .evaluateAll((fields) => Object.fromEntries(fields.map((field) => [field.querySelector("dt")!.textContent!, (field.querySelector("dd") as HTMLElement).innerText])));

/** Waits until the sheet of the alert named `subject` is open and stands still. */
export async function sheetOpen(page: Page, subject: string): Promise<void> {
  await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor();
  await still(page);
}

/** Taps the row in the middle of the screen, clear of the bars; returns its subject and where the page was scrolled to. */
export async function openAlert(page: Page, row: Locator): Promise<{ subject: string; at: number }> {
  const subject = await row.locator(".line-clamp-2").innerText();
  await row.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  const at = await scrollOf(page);
  await row.tap();
  await sheetOpen(page, subject);
  return { subject, at };
}

export async function openSheet(page: Page, path: string, open: readonly Opener[]): Promise<void> {
  page.setDefaultTimeout(RENDER_TIMEOUT_MS);
  await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
  expect(await rendered(page)).toBe(true);
  // The demo's own bar covers the foot of a sheet; no phone has it.
  await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
  for (const step of open) await step(page);
  await page.locator('[data-slot="sheet-content"], [data-slot="dialog-content"]').last().waitFor();
  await still(page);
}

/**
 * The fields of the open sheet, and its save button, that cannot be
 * scrolled to where nothing covers them. Handed to `page.evaluate`, so
 * self-contained. A field takes focus first, as a tap gives it.
 */
export function outOfReach(save: string | null): { fields: number; problems: string[] } {
  const sheet = [...document.querySelectorAll<HTMLElement>('[data-slot="sheet-content"], [data-slot="dialog-content"]')].at(-1)!;
  const problems: string[] = [];
  const reach = (element: HTMLElement, name: string): void => {
    // Sideways to the middle: a table's first column stays put over its edge.
    element.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    const box = element.getBoundingClientRect();
    const inside = box.top >= -1 && box.bottom <= window.innerHeight + 1 && box.left >= -1 && box.right <= window.innerWidth + 1;
    const lid = [box.top + 2, box.top + box.height / 2, box.bottom - 2]
      .map((y) => document.elementFromPoint(box.left + box.width / 2, y))
      // A disabled button lets the hit fall through to what holds it.
      .find((hit) => hit === null || !(element.contains(hit) || hit.contains(element)));
    if (inside && lid === undefined) return;
    const why = lid ? `under ${lid.tagName.toLowerCase()} "${(lid.textContent ?? "").trim().slice(0, 40)}"` : "off the screen";
    problems.push(`${name} (${Math.round(box.top)} to ${Math.round(box.bottom)}px, ${why})`);
  };
  const saves = [...sheet.querySelectorAll("button")].filter((button) => save !== null && new RegExp(save).test((button.textContent ?? "").trim()));
  const checkSave = (after: string): void => {
    if (save === null) return;
    if (saves.length === 0) problems.push(`no button named ${save}`);
    else reach(saves.at(-1)!, `the save button after ${after}`);
  };
  const fields = [...sheet.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, [role=combobox], [role=checkbox], [role=radio]")].filter(
    (field) => field.checkVisibility() && !field.matches(":disabled, [aria-hidden=true]"),
  );
  for (const field of fields) {
    const name = field.getAttribute("aria-label") ?? (field.id === "" ? field.tagName.toLowerCase() : `#${field.id}`);
    field.focus({ preventScroll: true });
    if (document.activeElement !== field) problems.push(`${name} takes no focus`);
    reach(field, name);
    checkSave(name);
  }
  if (fields.length === 0) checkSave("nothing");
  return { fields: fields.length, problems };
}

/**
 * The browser half of a test file: `tests` run on the built demo, served for
 * this file alone, and each sheet of `screen` is opened and measured. `null`
 * is for the tests of every page alike, which have no screen of their own.
 */
export function phoneSuite(screen: Screen | null, tests: () => void = () => {}): void {
  describe.skipIf(CHROMIUM === null)("the built demo on a phone", () => {
    let scratch = "";

    beforeAll(async () => {
      scratch = mkdtempSync(join(tmpdir(), "ralph-demo-phone-"));
      const dist = join(scratch, "dist");
      execFileSync(bunPath(), [join(import.meta.dirname, "../build.ts"), dist], { stdio: "pipe" });
      demo = await serve(dist);
      browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
    });

    afterAll(async () => {
      await browser?.close();
      await demo?.close();
      if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
    });

    tests();
    if (screen?.sheets !== undefined) openEach(screen.sheets);
  });
}

function openEach(sheets: readonly Sheet[]): void {
  describe("the sheets", () => {
    // Each has a page of its own, so they need not wait for one another.
    it.concurrent.each(sheets)("$sheet has no fault, and works above a keyboard", async ({ sheet, path, open, save, asksNothing }) => {
      const context = await showcased(await phone());
      try {
        const page = await context.newPage();
        await openSheet(page, path, open);
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          const line = budgetLine(path, { sheet });
          // Only a sheet may go without a budget.
          if (screen === SCREENS[0] && Object.hasOwn(PHONE_BUDGET, line)) problems.push(...(await lengthOf(page, line, "sheet")));
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${sheet} at ${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        // An open keyboard leaves about this much of a phone.
        await page.setViewportSize({ width: 390, height: 500 });
        await settled(page, 390);
        await still(page);
        const above = await page.evaluate(outOfReach, save?.source ?? null);
        problems.push(...above.problems.map((problem) => `${sheet} at 390 by 500px: out of reach: ${problem}`));
        if (save !== null && !asksNothing) expect(above.fields, `${sheet} drew no field to check`).toBeGreaterThan(0);
        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
}
