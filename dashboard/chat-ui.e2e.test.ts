// @vitest-environment node
/**
 * The chat panel in a real browser, against the design preview (#256).
 *
 * `bun dashboard/preview.ts` serves the real React shell over canned loops,
 * and `preview-chat.ts` answers the chat routes with canned turns, so this
 * drives the whole page — Talk on a halted loop's card, a turn and its fake
 * reply, the mode pill, Stop & fix, and Unblock & resume's draft → edit →
 * confirm — without a `claude`, a redactor or a loop.
 *
 * The browser is Playwright's chromium, driven through `playwright-core`
 * (no test runner of its own: vitest runs this like any other suite), found
 * by `e2e-chromium.ts`; with none on the host the suite is skipped.
 *
 * `RALPH_TEST_E2E_SCREENSHOTS=<dir>` saves the panel at desktop width and at 375 px.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";

import { findChromium } from "./e2e-chromium";
import { bunPath } from "./fixtures";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the design preview server and a headless chromium", 90_000);

const CHROMIUM = findChromium();
const SHOTS = process.env.RALPH_TEST_E2E_SCREENSHOTS ?? null;

let preview: ChildProcess | null = null;
let origin = "";
let browser: Browser | null = null;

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
 * A page of the preview's one project, `preview`: `/` lands there by itself.
 * `before` runs ahead of the navigation, for a route the first read must meet.
 */
async function openPage(width: number, height: number, path = "/", before?: (page: Page) => Promise<void>): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await before?.(page);
  await page.goto(`${origin}${path}`);
  return page;
}

const UNREAD_REASON = "the project folder /srv/widgets does not exist";
/** Matched on the whole path, so a loop's own read (`/loops/<name>`) still answers. */
const widgetsLoops = (url: URL): boolean => url.pathname === "/api/p/widgets/loops";
const everyLoops = (url: URL): boolean => /^\/api\/p\/[^/]+\/loops$/.test(url.pathname);

const failReads = (page: Page, matches: (url: URL) => boolean): Promise<unknown> =>
  page.route(matches, (route) => route.fulfill({ status: 500, json: { message: UNREAD_REASON } }));

/** Hide the page and show it again: every polling read re-reads at once, so no test waits out the 15 s poll. */
async function rereadAll(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const state of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
}

/** A loop's card on the Agents page: the card is not a link, it holds one. */
const loopCard = (page: Page, loop: string): Locator =>
  page.locator("main [data-link-card]", { has: page.locator(`a[href$="/loops/${loop}"]`) });

/** The loops on the page whose face has an animation, a paused one too: the library keeps those, and could run them again. */
const movingFaces = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const faces = document.getAnimations().map((animation) => (animation.effect as KeyframeEffect | null)?.target?.closest('[data-slot="blobatar"]') ?? null);
    const names = faces.filter((face) => face !== null).map((face) => face.closest("[data-link-card]")?.querySelector("[data-card-link]")?.textContent?.trim() ?? "off a card");
    return [...new Set(names)].sort();
  });

/** The faces the library draws to move: one drawn as an `<img>` cannot, and would make "no animation" mean nothing. */
const animatedFaces = (page: Page): Locator => page.locator('main [data-link-card] [data-slot="blobatar"] .mo-root');

/**
 * How a card's face is drawn: where its parts are, and the expression that says
 * the loop's state. Not the eyes' own place, which follows the pointer.
 */
const poseOf = (card: Locator): Promise<string[]> =>
  card.locator(".mo-root").evaluate((root) => [
    ...["--mo-esx", "--mo-esy", "--mo-tilt", "--mo-edx", "--mo-edy", "--mo-shake", "--mo-rock"].map((name) => `${name} ${getComputedStyle(root).getPropertyValue(name)}`),
    ...[root, ...root.querySelectorAll(".mo-breathe, .mo-bob, .mo-eyes, .mo-eye > *")].map((part) => {
      const { transform, translate, rotate, scale } = getComputedStyle(part);
      return [part.getAttribute("class"), transform, translate, rotate, scale].join(" ");
    }),
  ]);

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === null) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

describe.skipIf(CHROMIUM === null)("the chat panel against the preview", () => {
  beforeAll(async () => {
    origin = await startPreview();
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    preview?.kill("SIGTERM");
  });

  it("is usable at 375 px: Talk in the halted agent's sheet, a turn and its reply, nothing wider than the screen", async () => {
    const page = await openPage(375, 812);
    // A phone draws a row per agent, and its sheet holds what the card shows (#996).
    await page.locator("main").getByRole("button", { name: /^remo\b/ }).first().click();
    const talk = page.locator("[data-detail-sheet] [data-talk]");
    await talk.waitFor();
    await talk.click();
    const panel = page.locator("[data-chat-panel]");
    await panel.waitFor();
    // Neither the row nor the button left the page.
    expect(new URL(page.url()).pathname).not.toContain("/loops/");
    await expect.poll(() => panel.locator("[data-chat-source]").innerText()).toMatch(/^Remembers its last run · Oct 7, 10:50 UTC/);
    // Before the first message: what it will carry, and a question to send with one press.
    await panel.locator("[data-chat-outline]", { hasText: "Iteration log" }).waitFor();

    await panel.getByRole("button", { name: "Why did it stop?" }).click();
    await panel.locator('[data-chat="agent"]', { hasText: "(preview) I stopped because" }).waitFor();
    await panel.locator('[data-chat="seed"]').waitFor();

    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    for (const control of [panel.getByRole("button", { name: "Send" }), panel.getByRole("button", { name: "Unblock & resume" }), panel.getByRole("radio", { name: "Fix" })]) {
      const at = (await control.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(375);
      expect(at.y + at.height).toBeLessThanOrEqual(812);
    }
    await shot(page, "chat-375.png");
    await page.context().close();
  });

  // Before the tests that set remo running again: only a halted card offers the chat.
  it("on a phone opens each refusal by itself, and leaves the chat for the loop's page under it (#1012)", async () => {
    let refusals = 0;
    const page = await openPage(375, 812, "/p/preview/loops/remo", async (fresh) => {
      await fresh.route((url) => url.pathname.endsWith("/chat"), (route) => {
        refusals += 1;
        return refusals > 2 ? route.fallback() : route.fulfill({ status: 409, json: { error: "Refused", message: `refused, time ${refusals}` } });
      });
      // The answer only: remo stays halted for the tests after this one.
      await fresh.route((url) => url.pathname.endsWith("/handback"), (route) =>
        (route.request().postDataJSON() as { draft?: boolean }).draft === true
          ? route.fallback()
          : route.fulfill({ json: { loop: "remo", issue: 1040, outcome: "resumed", step: null, why: "remo is running again", steps: [], dirty: [] } }),
      );
    });
    await page.locator("[data-action-bar]").getByRole("button", { name: "Controls", exact: true }).click();
    await page.locator("[data-talk-row]").click();
    const panel = page.locator("[data-chat-panel]");
    const announced = (time: number) => panel.getByRole("status").filter({ hasText: `refused, time ${time}` });
    await announced(1).waitFor();
    await panel.locator("[data-chat-source] button").click();
    await announced(1).waitFor({ state: "detached" });
    await panel.getByRole("button", { name: "Start a new chat" }).click();
    await announced(2).waitFor();

    await panel.getByRole("button", { name: "Start a new chat" }).click();
    await panel.getByRole("button", { name: "Why did it stop?" }).click();
    await panel.locator('[data-chat="agent"]', { hasText: "(preview) I stopped because" }).waitFor();
    await panel.getByRole("button", { name: "Unblock & resume" }).click();
    await expect.poll(() => panel.getByLabel("Decision summary").inputValue()).not.toBe("");
    await panel.getByRole("button", { name: "Post & resume remo" }).click();
    await panel.getByRole("link", { name: "View loop" }).click();
    await panel.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/p/preview/loops/remo");
    await page.context().close();
  });

  it("opens the chat from a card with the keyboard, and the loop's menu with a right click, without navigating", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = loopCard(page, "remo");
    await card.locator("[data-talk]").focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-chat-panel]").waitFor();
    // The sheet hears Escape once it has taken the focus.
    await page.locator("[data-chat-panel]:focus-within").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[data-chat-panel]").waitFor({ state: "detached" });

    const box = (await card.boundingBox())!;
    await card.click({ button: "right", position: { x: box.width - 6, y: box.height - 6 } });
    await page.getByRole("menu", { name: "remo actions" }).waitFor();
    expect(new URL(page.url()).pathname).toBe("/p/preview/");
    await page.context().close();
  });

  it("drafts, edits and confirms a handback from a halted loop's card, and shows every step", async () => {
    const page = await openPage(1440, 900);
    await loopCard(page, "remo").locator("[data-talk]").click();
    const panel = page.locator("[data-chat-panel]");
    await panel.getByLabel("Message").fill("why are you blocked?");
    await panel.getByRole("button", { name: "Send" }).click();
    await panel.locator('[data-chat="agent"]', { hasText: "(preview) I stopped because" }).waitFor();
    // The panel's own width wins over the sheet's side default (max-w-sm),
    // which the radix-sera sheet once applied under a data-[side] variant.
    expect((await panel.boundingBox())!.width).toBeGreaterThan(800);

    // Fix on a stopped loop: confirmed first, then the mode line on the stream.
    await panel.getByRole("radio", { name: "Fix" }).click();
    await panel.getByRole("button", { name: "Switch to Fix" }).click();
    await panel.locator('[data-chat="mode"]', { hasText: "Fix on" }).waitFor();
    await panel.getByRole("radio", { name: "Ask" }).click();
    await panel.locator('[data-chat="mode"]', { hasText: "Back to Ask" }).waitFor();
    await shot(page, "chat-desktop.png");

    await panel.getByRole("button", { name: "Unblock & resume" }).click();
    const summary = panel.getByLabel("Decision summary");
    await expect.poll(() => summary.inputValue()).toMatch(/What was decided: revert the lazy loader/);
    await summary.fill("Operator: revert the lazy loader for posters only, then rerun the gate.");
    // One press: the panel lists what posting does, so there is no second confirm.
    await panel.getByRole("button", { name: "Post & resume remo" }).click();
    await panel.locator('[data-chat-outcome="resumed"]', { hasText: "remo resumed" }).waitFor();
    await panel.getByRole("link", { name: "View loop" }).waitFor();
    for (const step of ["worktree", "comment", "label", "journal", "restart"]) {
      await expect.poll(() => panel.locator(`[data-chat-handback] [data-step="${step}"]`).innerText()).toMatch(/done/);
    }
    await shot(page, "chat-desktop-handback.png");
    await page.context().close();
  });

  it("refuses a handback over a dirty worktree and lists the dirty paths", async () => {
    const page = await openPage(1024, 800, "/p/preview/backlog");
    // #1040 wears remo-blocked; remo is running again since the handback above.
    const row = page.locator("li", { hasText: "Import CSV from Letterboxd" });
    await row.locator("[data-talk]").click();
    const panel = page.locator("[data-chat-panel]");
    await expect.poll(() => panel.locator("[data-chat-source]").innerText()).toMatch(/^Starting fresh · no run to resume:/);
    // Unblock & resume drafts from the conversation, so it waits for one.
    await expect.poll(() => panel.getByRole("button", { name: "Unblock & resume" }).isDisabled()).toBe(true);
    await panel.getByLabel("Message").fill("why are you blocked?");
    await panel.getByRole("button", { name: "Send" }).click();
    await panel.locator('[data-chat="agent"]', { hasText: "(preview) I stopped because" }).waitFor();
    await panel.getByRole("button", { name: "Unblock & resume" }).click();
    const summary = panel.getByLabel("Decision summary");
    await expect.poll(() => summary.inputValue()).not.toBe("");
    await summary.fill("Leave it dirty for now.");
    await panel.getByRole("button", { name: "Post & resume remo" }).click();
    await panel.locator("[data-chat-outcome]", { hasText: "Can't resume yet" }).waitFor();
    await panel.locator("[data-chat-outcome]", { hasText: "src/media/poster-grid.tsx" }).waitFor();
    // The next step is offered: ask the agent about the files, which fills the composer.
    await panel.getByRole("button", { name: "Ask remo about them" }).click();
    await expect.poll(() => panel.getByLabel("Message").inputValue()).toContain("src/media/poster-grid.tsx");
    await page.context().close();
  });

  it("offers Stop & fix on a running loop's stuck ticket, waits at the boundary, then switches to Fix", async () => {
    const page = await openPage(1024, 800, "/p/preview/backlog");
    // #1109 wears ralph-blocked, and ralph's supervisor is alive.
    await page.locator("li", { hasText: "Episode progress sync" }).locator("[data-talk]").click();
    const panel = page.locator("[data-chat-panel]");
    await expect.poll(() => panel.getByRole("radio", { name: "Fix" }).isDisabled()).toBe(true);
    await panel.locator("[data-chat-fix-hint]", { hasText: "ralph is running" }).waitFor();
    // Stopping a live loop is confirmed first, then one card waits and switches by itself.
    await panel.getByRole("button", { name: "Stop & fix" }).click();
    await panel.locator("[data-chat-stop-confirm]").click();
    await panel.locator("[data-chat-stop]", { hasText: "Stopping ralph" }).waitFor();
    await panel.locator('[data-chat="mode"]', { hasText: "Fix on" }).waitFor();
    await expect.poll(() => panel.getByRole("radio", { name: "Fix" }).getAttribute("aria-checked")).toBe("true");
    await page.context().close();
  });

  it("deep-links to a loop page, survives a reload, and walks back and forward through the sidebar's pages", async () => {
    const page = await openPage(1440, 900, "/p/preview/loops/rafa");
    // The shell's title bar comes first; a loop page repeats the name in its own header below it.
    const heading = page.locator("h1").first();
    await expect.poll(() => heading.innerText()).toBe("rafa");
    await page.reload();
    await expect.poll(() => heading.innerText()).toBe("rafa");
    expect(new URL(page.url()).pathname).toBe("/p/preview/loops/rafa");

    await page.locator('a[href="/p/preview/notifications"]').first().click();
    await page.waitForURL(/\/p\/preview\/notifications$/);
    await expect.poll(() => heading.innerText()).toBe("Notifications");
    await page.goBack();
    await page.waitForURL(/\/p\/preview\/loops\/rafa$/);
    await expect.poll(() => heading.innerText()).toBe("rafa");
    await page.goForward();
    await page.waitForURL(/\/p\/preview\/notifications$/);
    await expect.poll(() => heading.innerText()).toBe("Notifications");
    await page.context().close();
  });

  it("opens a loop from its card on the Agents page without reloading the page", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = page.locator("main").locator('a[href="/p/preview/loops/rafa"]').first();
    await card.waitFor();
    // A full reload would drop this: only an in-page navigation keeps it.
    await page.evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = "kept";
    });
    await card.click();
    await page.waitForURL(/\/p\/preview\/loops\/rafa$/);
    await expect.poll(() => page.locator("h1").first().innerText()).toBe("rafa");
    expect(await page.evaluate(() => (window as unknown as { __marker?: string }).__marker)).toBe("kept");
    await page.context().close();
  });

  it("names a loop card's link after the loop, with no control in it and no live region around it", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = loopCard(page, "remo");
    await card.waitFor();
    // By role and exact name: the link used to be named by the whole card's text.
    expect(await card.getByRole("link", { name: "remo", exact: true }).count()).toBe(1);
    expect(await page.locator("a :is(a, button)").count()).toBe(0);
    expect(await page.locator(':is([aria-live], [role="status"], [role="alert"], [role="log"]) a[href*="/loops/"]').count()).toBe(0);
    await page.context().close();
  });

  it("opens the loop from the card's empty space, from a hover hint on it and with Enter, and lights the card's ring", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = loopCard(page, "remo");
    const opened = async (): Promise<void> => {
      await page.waitForURL(/\/p\/preview\/loops\/remo$/);
      await page.goBack();
      await card.waitFor();
    };
    await card.waitFor();
    // The bottom-right corner holds no text: only the stretched link is there.
    const box = (await card.boundingBox())!;
    await card.click({ position: { x: box.width - 6, y: box.height - 6 } });
    await opened();

    // The face is raised too: its lift on hover and its click both work.
    const face = card.locator('[data-slot="blobatar"]').first();
    await face.hover();
    expect(await face.evaluate((node) => node.matches(":hover"))).toBe(true);
    await face.click();
    await opened();

    // A hint sits above the link, so it opens on hover, and its click still opens the loop.
    const hint = card.locator('[data-slot="tooltip-trigger"]').first();
    await hint.hover();
    await page.getByRole("tooltip").first().waitFor();
    await hint.click();
    await opened();

    const link = card.getByRole("link", { name: "remo", exact: true });
    // The tab stop before the link is the card's actions menu.
    await page.locator("main").getByLabel("remo actions").focus();
    await page.keyboard.press("Tab");
    expect(await link.evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await card.evaluate((node) => getComputedStyle(node).boxShadow)).toContain("3px");
    await page.keyboard.press("Enter");
    await opened();
    await page.context().close();
  });

  it("runs no face animation on the Agents page until a card is pointed at or focused, and none after", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = loopCard(page, "remo");
    await card.waitFor();
    expect(await animatedFaces(page).count()).toBeGreaterThan(2);
    // Every face that always moves costs the browser a style and a layout on every frame, off screen too.
    await expect.poll(() => movingFaces(page)).toEqual([]);
    const still = await poseOf(card);
    // Mid-blink an eye is squashed by a transform of its own; at rest it has none.
    expect(await card.locator(".mo-eye > *").evaluateAll((eyes) => eyes.map((eye) => new DOMMatrix(getComputedStyle(eye).transform).isIdentity))).toEqual([true, true]);

    // The corner, not the face: pointing anywhere at the card wakes it, and only it.
    const box = (await card.boundingBox())!;
    await card.hover({ position: { x: box.width - 6, y: box.height - 6 } });
    await expect.poll(() => movingFaces(page)).toEqual(["remo"]);
    const amplitude = (): Promise<string> => card.locator(".mo-root").evaluate((root) => getComputedStyle(root).getPropertyValue("--mo-amp"));
    await expect.poll(amplitude).toBe("1");
    await page.mouse.move(0, 0);
    await expect.poll(() => movingFaces(page)).toEqual([]);

    await page.locator("main").getByLabel("remo actions").focus();
    await page.keyboard.press("Tab");
    await expect.poll(() => movingFaces(page)).toEqual(["remo"]);
    await expect.poll(amplitude).toBe("1");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await expect.poll(() => movingFaces(page)).toEqual([]);
    // Back in the pose it left, with the same expression.
    await expect.poll(() => poseOf(card)).toEqual(still);

    // The one face of a loop's own page moves by design.
    await page.goto(`${origin}/p/preview/loops/remo`);
    await expect.poll(() => movingFaces(page)).toEqual(["off a card"]);
    await page.context().close();
  });

  it("runs no face animation on the Agents page with reduced motion, or on a touch screen as wide as a tablet", async () => {
    const calm = await openPage(1440, 900, "/p/preview/", (page) => page.emulateMedia({ reducedMotion: "reduce" }));
    const card = loopCard(calm, "remo");
    await card.hover();
    expect(await animatedFaces(calm).count()).toBeGreaterThan(2);
    expect(await movingFaces(calm)).toEqual([]);
    await calm.context().close();

    const context = await browser!.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });
    const tablet = await context.newPage();
    await tablet.goto(`${origin}/p/preview/`);
    await loopCard(tablet, "remo").waitFor();
    expect(await animatedFaces(tablet).count()).toBeGreaterThan(2);
    await expect.poll(() => movingFaces(tablet)).toEqual([]);
    await context.close();
  });

  it("opens a new tab on a modified or middle click anywhere on the card, and leaves the page where it is", async () => {
    const page = await openPage(1440, 900, "/p/preview/");
    const card = loopCard(page, "remo");
    await card.waitFor();
    const box = (await card.boundingBox())!;
    const corner = { x: box.width - 6, y: box.height - 6 };
    const hint = card.locator('[data-slot="tooltip-trigger"]').first();
    for (const press of [
      () => card.click({ position: corner, modifiers: ["ControlOrMeta"] }),
      () => card.click({ position: corner, button: "middle" }),
      () => hint.click({ modifiers: ["ControlOrMeta"] }),
      () => hint.click({ button: "middle" }),
    ]) {
      const [tab] = await Promise.all([page.context().waitForEvent("page"), press()]);
      await tab.waitForURL(/\/loops\/remo$/);
      await tab.close();
    }
    expect(new URL(page.url()).pathname).toBe("/p/preview/");
    expect(page.context().pages()).toHaveLength(1);
    await page.context().close();
  });

  it("opens a loop and a project from the All projects floor without reloading the page", async () => {
    const page = await openPage(1440, 900, "/factory");
    const marker = () => page.evaluate(() => (window as unknown as { __marker?: string }).__marker);
    const loop = page.locator("main").locator('a[href="/p/preview/loops/rafa"]').first();
    await loop.waitFor();
    // A full reload would drop this: only an in-page navigation keeps it.
    await page.evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = "kept";
    });
    await loop.click();
    await page.waitForURL(/\/p\/preview\/loops\/rafa$/);
    await expect.poll(() => page.locator("h1").first().innerText()).toBe("rafa");
    expect(await marker()).toBe("kept");

    await page.goBack();
    await page.waitForURL(/\/factory$/);
    const project = page.locator("main").locator('a[href="/p/widgets"]').first();
    await project.waitFor();
    await project.click();
    await page.waitForURL(/\/p\/widgets\/?$/);
    expect(await marker()).toBe("kept");
    await page.context().close();
  });

  it("says why a project was never read on the All projects floor, and draws it once it answers, without a reload", async () => {
    const page = await openPage(1440, 900, "/factory", async (opening) => {
      await failReads(opening, widgetsLoops);
    });
    const main = page.locator("main");
    const card = main.locator('[data-project-card="widgets"]');
    const banner = main.locator("[data-floor-notes]");
    await card.getByText(UNREAD_REASON).waitFor();
    expect(await card.innerText()).toContain("Could not be read");
    expect(await card.innerText()).not.toContain("Reading…");
    await main.locator('[data-project-card="preview"] a[href="/p/preview/loops/rafa"]').first().waitFor();
    expect(await banner.innerText()).toContain(`widgets could not be read: ${UNREAD_REASON}`);
    expect(await main.innerText()).not.toContain("earlier read");
    await shot(page, "floor-unread-overview.png");

    // The Matrix gives the project one cell with the reason, not a dash per role.
    await page.getByRole("tab", { name: "Matrix" }).click();
    const row = main.locator("tr", { hasText: "widgets" });
    await row.getByText(`Could not be read: ${UNREAD_REASON}`).waitFor();
    expect(await row.locator("td").count()).toBe(2);
    await shot(page, "floor-unread-matrix.png");
    await page.getByRole("tab", { name: "Overview" }).click();

    // A full reload would drop this: the page must recover by itself.
    await page.evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = "kept";
    });
    await page.unroute(widgetsLoops);
    await rereadAll(page);
    await card.locator('a[href="/p/widgets/loops/wido"]').first().waitFor();
    await banner.waitFor({ state: "detached" });
    expect(await page.evaluate(() => (window as unknown as { __marker?: string }).__marker)).toBe("kept");
    await page.context().close();
  });

  it("keeps a project's agents on the All projects floor when a later read fails, and says they are from an earlier one", async () => {
    const page = await openPage(1440, 900, "/factory");
    const main = page.locator("main");
    const wido = main.locator('[data-project-card="widgets"] a[href="/p/widgets/loops/wido"]').first();
    await wido.waitFor();
    await failReads(page, widgetsLoops);
    await rereadAll(page);
    await main
      .locator("[data-floor-notes]")
      .getByText("Not read: widgets. Anything this page shows of it is from an earlier read.", { exact: true })
      .waitFor();
    expect(await wido.isVisible()).toBe(true);
    expect(await main.innerText()).not.toContain("could not be read");
    await page.context().close();
  });

  it("never says there are no agents on any project when no project could be read", async () => {
    const page = await openPage(1440, 900, "/factory", async (opening) => {
      await failReads(opening, everyLoops);
    });
    const main = page.locator("main");
    for (const view of ["Inbox", "Matrix", "Lanes"]) {
      await page.getByRole("tab", { name: view }).click();
      await main.getByRole("tabpanel", { name: view }).getByText("No project could be read.", { exact: true }).waitFor();
      expect(await main.innerText()).not.toContain("No agents on any project.");
      expect(await main.innerText()).not.toContain("Nothing is waiting on you.");
    }
    await page.context().close();
  });

  it("moves the scoped floor address up to the unscoped All projects floor", async () => {
    const page = await openPage(1440, 900, "/p/preview/factory");
    // `/p/preview/factory` also ends in /factory, so wait on the whole path.
    await page.waitForURL((url) => url.pathname === "/factory");
    await expect.poll(() => page.locator("h1").first().innerText()).toBe("All projects");
    await page.context().close();
  });

  it("switches project from the rail, shows none of the previous project, and scopes a command to the project on screen", async () => {
    // The previous project's loops, read as the page reads them, so the check follows the preview's roster.
    const previewLoops = ((await (await fetch(`${origin}/api/p/preview/loops`)).json()) as { loops: { loop: string }[] }).loops.map(
      (entry) => entry.loop,
    );
    expect(previewLoops).toContain("rafa");
    expect(previewLoops).not.toContain("wido");

    const page = await openPage(1440, 900, "/p/preview/loops/rafa");
    await expect.poll(() => page.locator("h1").first().innerText()).toBe("rafa");
    await page.getByRole("link", { name: /^widgets\b/ }).click();
    await page.waitForURL(/\/p\/widgets\/$/);
    await page.locator("main").locator('a[href="/p/widgets/loops/wido"]').first().waitFor();
    for (const name of previewLoops) {
      await expect.poll(() => page.getByText(name, { exact: true }).count()).toBe(0);
      expect(await page.locator(`a[href$="/loops/${name}"]`).count()).toBe(0);
    }

    // A command from the sidebar's loop menu goes to the project on screen, not the one the page opened on.
    await page.locator('[data-sidebar="sidebar"] a[href="/p/widgets/loops/wido"]').click({ button: "right" });
    // Pause is a submenu: after this iteration, or after this phase.
    await page.getByRole("menuitem", { name: "Pause", exact: true }).click();
    const [sent] = await Promise.all([
      page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/")),
      page.getByRole("menuitem", { name: "After this iteration", exact: true }).click(),
    ]);
    expect(new URL(sent.url()).pathname).toMatch(/^\/api\/p\/widgets\//);
    await page.context().close();
  });
});

describe.runIf(CHROMIUM === null)("the chat panel against the preview", () => {
  it.skip("needs a chromium: none in Playwright's cache and no RALPH_TEST_E2E_CHROMIUM", () => undefined);
});
