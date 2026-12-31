// @vitest-environment node
/**
 * The phone tests of the Project page and of the header's sheet of projects, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `project.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import SCREEN from "./project.screen";
import { chipOf, ofProject, projectsOf, rulesOf } from "./screen";
import { boxOf, browser, demo, onEachScreen, open, phoneSuite, stillPhone } from "./suite";

const PROJECT = ofProject("/project");

phoneSuite(SCREEN, () => {
  const body = (page: Page): Locator => page.locator("[data-project-page]");
  const rowOf = (page: Page, name: string): Locator => body(page).locator("li > *").filter({ hasText: new RegExp(`^${name}`) });
  const saidOf = (page: Page, name: string): Locator => rowOf(page, name).locator("[data-row-status]");

  /** The page as it is drawn: each group with its rows' names. */
  const groupsOf = (page: Page): Promise<Record<string, string[]>> =>
    body(page)
      .locator("section")
      .evaluateAll((groups) =>
        Object.fromEntries(groups.map((group) => [group.getAttribute("aria-label")!, [...group.querySelectorAll("li > * > span > span:first-child")].map((name) => name.textContent!)])),
      );

  /** Answers every API read whose path ends in one of `ends` from now on: with a failure, or never. */
  const answer = (page: Page, ends: readonly string[], how: "fails" | "never"): Promise<void> =>
    page.evaluate(
      ([paths, way]) => {
        const real = window.fetch;
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (!paths.some((end) => pathname.endsWith(end))) return real(input, init);
          return way === "never" ? new Promise<Response>(() => {}) : Promise.resolve(Response.json({ message: "the host is away" }, { status: 500 }));
        }) as typeof window.fetch;
      },
      [ends, how] as const,
    );

  async function onStill(path: string, check: (page: Page) => Promise<void>): Promise<void> {
    const context = await stillPhone();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await open(page, path);
      await check(page);
    } finally {
      await context.close();
    }
  }

  describe("the Project page", () => {
    it("puts what needs a look on top, and every row where a thumb hits it", async () => {
      await onEachScreen(PROJECT, async (page) => {
        expect(await groupsOf(page)).toEqual({
          "Needs a look": ["CI", "Usage", "Ownership", "Reconciliation", "Agent rules", "Labels"],
          "Improving the agents": ["Learnings", "Evals"],
          Setup: ["Settings", "Sleep project"],
        });
        expect(await saidOf(page, "CI").innerText()).toBe("main is red");
        expect(await saidOf(page, "Labels").innerText()).toBe("4 missing");
        expect(await saidOf(page, "Learnings").innerText()).toMatch(/^\d+ open$/);
        for (const row of await body(page).locator("li > *").all()) expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
      }, stillPhone);
    });

    it("has no such group on a project where nothing does, and no Sleep row while it sleeps", async () => {
      await onStill("/p/night-batch/project", async (page) => {
        expect(await groupsOf(page)).toEqual({
          Running: ["CI", "Usage", "Ownership", "Reconciliation"],
          "Improving the agents": ["Agent rules", "Learnings", "Evals"],
          Setup: ["Labels", "Settings"],
        });
        expect(await saidOf(page, "CI").innerText()).toBe("main is green");
        expect(await saidOf(page, "Ownership").innerText()).toBe("No conflicts");
      });
    });

    it("holds a status's place while it is read, and says when a read failed, never that all is well", async () => {
      await onStill(ofProject("/backlog"), async (page) => {
        await answer(page, ["/usage"], "never");
        await answer(page, ["/labels", "/evals/proposals"], "fails");
        await page.locator("[data-bottom-bar]").getByRole("link", { name: /^Project\b/ }).tap();
        await expect.poll(() => saidOf(page, "Labels").innerText(), { timeout: RENDER_TIMEOUT_MS }).toBe("Not read");
        await expect.poll(() => saidOf(page, "Evals").innerText(), { timeout: RENDER_TIMEOUT_MS }).toBe("Not read");
        expect(await saidOf(page, "Usage").count()).toBe(0);
        expect(await rowOf(page, "Usage").locator('[data-slot="skeleton"]').count()).toBe(1);
        // A failed read is no reason to go to the top.
        expect((await groupsOf(page)).Setup).toContain("Labels");
      });
    });

    it("asks for what only it shows while it is on screen, and on no other page", async () => {
      await onStill(ofProject("/backlog"), async (page) => {
        const asked: string[] = [];
        await page.exposeFunction("askedFor", (path: string) => void asked.push(path));
        await page.evaluate(() => {
          const inner = window.fetch;
          window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
            void (window as unknown as { askedFor: (path: string) => void }).askedFor(new URL(input instanceof Request ? input.url : String(input), location.href).pathname.split("/").at(-1)!);
            return inner(input, init);
          }) as typeof window.fetch;
        });
        const own = (): string[] => [...new Set(asked.filter((path) => ["usage", "labels", "proposals", "jav", "verifier", "sentinel-rules"].includes(path)))].sort();
        // Two polls of the page's feed, so what it reads by itself has been asked for.
        await expect.poll(() => asked.filter((path) => path === "loops").length, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(2);
        expect(own()).toEqual([]);
        await page.locator("[data-bottom-bar]").getByRole("link", { name: /^Project\b/ }).tap();
        await expect.poll(own, { timeout: RENDER_TIMEOUT_MS }).toEqual(expect.arrayContaining(["labels", "proposals", "usage"]));
        expect(asked).not.toContain("dashboard");
      });
    });

    it("opens the rules of the agents, one of them in its own form, and comes back to the row", async () => {
      await onStill(PROJECT, async (page) => {
        await rulesOf(page);
        const sheet = page.locator("[data-detail-sheet]");
        const names = await sheet.locator("li button > span:first-child > span:first-child").allInnerTexts();
        expect(names).toEqual(["Verifier", "Sentinel", "Reviewer", "Difficulty routing"]);
        await sheet.getByRole("button", { name: /^Sentinel/ }).tap();
        const form = page.getByRole("dialog", { name: "Sentinel" });
        await form.waitFor();
        await sheet.waitFor({ state: "detached" });
        await page.keyboard.press("Escape");
        await form.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(PROJECT);
      });
    });

    it("asks before it puts the project to sleep", async () => {
      await onStill(PROJECT, async (page) => {
        await rowOf(page, "Sleep project").tap();
        const dialog = page.getByRole("dialog", { name: /to sleep\?$/ });
        await dialog.getByRole("button", { name: "Sleep project" }).waitFor();
        await dialog.getByRole("button", { name: "Cancel" }).tap();
        await dialog.waitFor({ state: "detached" });
      });
    });

    it("draws on a desktop too, whose header and sidebar are as they were", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${PROJECT}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await rowOf(page, "Settings").waitFor();
        const header = page.locator("[data-frame-header]");
        await header.getByRole("button", { name: "Sleep project" }).waitFor();
        await header.getByRole("button", { name: /^Agents: Verifier/ }).waitFor();
        expect(await page.locator('[data-slot="sidebar"]').getByRole("link", { name: "Project", exact: true }).count()).toBe(0);
        // Its own switcher is a menu, not the phone's sheet.
        await chipOf(page).click();
        await page.getByRole("menuitem", { name: /storefront/ }).waitFor();
        expect(await page.locator("[data-detail-sheet]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the header of a project", () => {
    it("has the project and the help, and nothing else", async () => {
      await onEachScreen(ofProject("/"), async (page) => {
        expect(await page.locator("[data-frame-header]").locator("a:visible, button:visible").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).toEqual([
          "Project Kitchen sink, switch project",
          "About this page",
        ]);
      }, stillPhone);
    });

    it("keeps the page when the project changes, and one Back returns", async () => {
      await onStill(ofProject("/usage"), async (page) => {
        await chipOf(page).tap();
        const list = projectsOf(page);
        expect(await list.locator('[aria-current="true"]').getAttribute("href")).toBe(ofProject("/usage"));
        await list.locator('a[href="/p/storefront/usage"]').tap();
        await page.waitForURL("**/p/storefront/usage");
        await list.waitFor({ state: "detached" });
        await page.goBack();
        await page.waitForURL(`**${ofProject("/usage")}`);
        expect(await list.count()).toBe(0);
      });
    });

    it("leads to All projects and from there to a project's agents, each marked where you are", async () => {
      await onStill(ofProject("/usage"), async (page) => {
        await chipOf(page).tap();
        await projectsOf(page).getByRole("link", { name: /^All projects/ }).tap();
        await page.waitForURL("**/factory");
        await chipOf(page).tap();
        expect(await projectsOf(page).locator('[aria-current="true"]').getAttribute("href")).toBe("/factory");
        await projectsOf(page).locator('a[href="/p/storefront/"]').tap();
        await page.waitForURL("**/p/storefront/");
      });
    });

    it("closes on a tap on the project you are in, with no step in the history", async () => {
      await onStill(ofProject("/usage"), async (page) => {
        await chipOf(page).tap();
        await projectsOf(page).locator('[aria-current="true"]').tap();
        await projectsOf(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(ofProject("/usage"));
        expect(await chipOf(page).evaluate((chip) => chip === document.activeElement)).toBe(true);
      });
    });
  });

  describe("the strip of a project that sleeps", () => {
    it("has a Wake button on every page of the project, and is not on All projects", async () => {
      await onStill("/p/night-batch/", async (page) => {
        const wake = page.locator("[data-sleep-banner]").getByRole("button", { name: "Wake", exact: true });
        for (const path of ["/", "/project", "/usage", "/settings/general"]) {
          await open(page, `/p/night-batch${path}`);
          await wake.waitFor();
          expect((await boxOf(wake)).height, path).toBeGreaterThanOrEqual(44);
        }
        // The demo refuses a wake, and says so.
        await wake.tap();
        await page.locator('ol[aria-label="Notifications"] li').first().waitFor();
        await open(page, "/factory");
        expect(await page.locator("[data-sleep-banner]").count()).toBe(0);
      });
    });
  });
});
