// @vitest-environment node
/**
 * The phone tests of the changes to a project's settings, from the save bar to their pull requests, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-changes.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import { addGate, barOf, gateRow, ofProject } from "./screen";
import SCREEN from "./settings-changes.screen";
import { boxOf, browser, demo, drawn, onEachScreen, open, phone, phoneSuite, SCREENS, settled, still, stillPhone, toSettings } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's settings changes (#1039)", () => {
    const GATES = ofProject("/settings/gates");
    const WORKTREES = ofProject("/settings/worktrees");
    const DRAFT_SECTIONS = ["general", "gates", "worktrees"] as const;
    const row = (page: Page): Locator => page.getByRole("button", { name: /wait for a restart|waits for a restart|settings PRs are open/ });
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const review = (page: Page): Locator => saveBar(page).getByRole("button", { name: "Review and open PR" });
    const withoutBanner = (page: Page): Promise<unknown> =>
      page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

    /** A setup step left without a command, with its sheet closed again. */
    async function emptyStep(page: Page): Promise<void> {
      await page.getByRole("list", { name: "Setup steps" }).getByRole("button").first().tap();
      await sheetOf(page).getByLabel("Command").fill("");
      await still(page);
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    async function openReview(page: Page): Promise<void> {
      await addGate(page);
      await review(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    it("say what waits in one amber row on each of the three sections", async () => {
      for (const section of DRAFT_SECTIONS) {
        await onEachScreen(ofProject(`/settings/${section}`), async (page, width) => {
          await row(page).waitFor();
          expect(await row(page).innerText(), section).toMatch(/^2 merged changes wait for a restart\s+2 more open$/);
          expect((await boxOf(row(page))).height, `${section} at ${width}px`).toBeLessThanOrEqual(64);
          expect(await page.getByRole("list", { name: "Settings PRs" }).count()).toBe(0);
        });
      }
    });

    it("list all four, merged first, and Done takes one off the sheet and the row", async () => {
      await onStill(GATES, async (page) => {
        await row(page).tap();
        await still(page);
        const links = sheetOf(page).getByRole("list", { name: "Settings PRs" }).getByRole("listitem");
        const states = async (): Promise<string[]> => (await links.allInnerTexts()).map((text) => /Merged|Open/.exec(text)![0]);
        expect(await states()).toEqual(["Merged", "Merged", "Open", "Open"]);
        for (const link of await links.getByRole("link").all()) expect(await link.getAttribute("href")).toMatch(/\/pull\/\d+$/);

        const done = sheetOf(page).getByRole("button", { name: "Done" });
        expect((await boxOf(done.first())).height).toBeGreaterThanOrEqual(44);
        await done.first().tap();
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="Settings PRs"] > li').length === 3);
        expect(await states()).toEqual(["Merged", "Open", "Open"]);
        // The last merged one takes the restart with it, and the row stops being amber.
        await done.first().tap();
        await done.first().waitFor({ state: "detached" });
        expect(await sheetOf(page).getByRole("button", { name: /^Restart/ }).count()).toBe(0);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(await row(page).innerText()).toMatch(/^2 settings PRs are open\s+They apply once merged and the loops restart$/);
        expect(await row(page).getAttribute("class")).not.toContain("status-warn");
      });
    });

    it("restart every loop from one button that names them first, and keep the answers when the sheet closes", async () => {
      await onStill(GATES, async (page) => {
        await row(page).tap();
        await still(page);
        const restart = sheetOf(page).getByRole("button", { name: /^Restart \d+ loops$/ });
        const count = Number(/\d+/.exec(await restart.innerText())![0]);
        await restart.tap();
        const asked = await sheetOf(page).getByText(/^Restart .*\? Each stops/).innerText();
        const names = asked.slice("Restart ".length, asked.indexOf("?")).split(", ");
        expect(names).toHaveLength(count);
        await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
        expect(await page.getByRole("list", { name: "Restart results" }).count()).toBe(0);

        // A double tap must not confirm what nobody has read.
        await twice(page, restart);
        await restart.waitFor();
        expect(await page.getByRole("list", { name: "Restart results" }).count()).toBe(0);

        await restart.tap();
        await sheetOf(page).getByRole("button", { name: "Confirm restart" }).tap();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await row(page).tap();
        await page.waitForFunction((all) => document.querySelectorAll('[aria-label="Restart results"] > li').length === all, count);
        const answers = await page.getByRole("list", { name: "Restart results" }).getByRole("listitem").allInnerTexts();
        expect(answers.map((answer) => answer.split(":")[0])).toEqual(names);
      });
    });

    it("count in one row above the bottom bar, which goes while a sheet is open", async () => {
      await onEachScreen(GATES, async (page, width) => {
        await withoutBanner(page);
        await addGate(page);
        await review(page).waitFor();
        await settled(page, width);
        expect(await saveBar(page).innerText()).toMatch(/^1 change\s+Review and open PR$/);
        const [bar, button, places] = [await boxOf(page.locator("[data-action-bar]")), await boxOf(review(page)), await boxOf(barOf(page))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(bar.height).toBeLessThanOrEqual(64);
        expect(bar.y + bar.height).toBeLessThanOrEqual(places.y + 1);

        // Every row of the page, scrolled to the foot of the screen, stands clear of the bar.
        const covered = await page.evaluate(() => {
          const top = document.querySelector("[data-action-bar]")!.getBoundingClientRect().top;
          return [...document.querySelectorAll<HTMLElement>("[data-draft-rows] button")].flatMap((field) => {
            field.scrollIntoView({ block: "end", behavior: "instant" });
            return field.getBoundingClientRect().bottom > top + 1 ? [field.textContent] : [];
          });
        });
        expect(covered).toEqual([]);

        await page.evaluate(() => window.scrollTo(0, 0));
        await row(page).tap();
        await sheetOf(page).waitFor();
        await saveBar(page).waitFor({ state: "detached" });
        await still(page);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await review(page).waitFor();
      });
    });

    it("lead to the first problem, also from another section", async () => {
      await onStill(WORKTREES, async (page) => {
        await withoutBanner(page);
        await emptyStep(page);
        const fix = saveBar(page).getByRole("button", { name: /^Fix \d+ problems?$/ });
        await fix.waitFor();
        expect(await review(page).isDisabled()).toBe(true);
        expect((await boxOf(fix)).height).toBeGreaterThanOrEqual(44);
        const atProblem = async (): Promise<void> => {
          const command = sheetOf(page).getByLabel("Command");
          await command.waitFor();
          expect(await command.getAttribute("aria-invalid")).toBe("true");
          await still(page);
          await sheetOf(page).getByRole("button", { name: "Close" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
        };
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await fix.tap();
        await atProblem();

        await toSettings(page, ofProject("/settings/general"));
        await fix.tap();
        await page.waitForURL(`**${WORKTREES}`);
        await atProblem();
      });
    });

    it("are reviewed in a sheet, where a refused proposal keeps them and says why", async () => {
      await onStill(GATES, async (page) => {
        await openReview(page);
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        await sheetOf(page).getByRole("button", { name: "Open PR against main" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await saveBar(page).getByText(/^Not proposed:/).waitFor();
        expect(await review(page).count()).toBe(0);
        await saveBar(page).getByRole("button", { name: "Dismiss" }).tap();
        await review(page).waitFor();
        expect(await saveBar(page).innerText()).toContain("1 change");
      });
    });

    it("are discarded only after a question, and the phone's Back keeps them", async () => {
      await onStill(GATES, async (page) => {
        await openReview(page);
        await page.evaluate(() => history.back());
        await sheetOf(page).waitFor({ state: "detached" });
        await review(page).tap();
        await still(page);
        const discard = sheetOf(page).getByRole("button", { name: "Discard all" });
        await discard.tap();
        await sheetOf(page).getByText("Discard 1 change? It was not sent.").waitFor();
        await sheetOf(page).getByRole("button", { name: "Keep them" }).tap();
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        // The second of a double tap must not answer the question.
        await twice(page, discard);
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        if ((await sheetOf(page).getByRole("button", { name: "Keep them" }).count()) === 0) await discard.tap();
        await discard.tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await gateRow(page, "lint").waitFor();
        expect(await gateRow(page, "lint-css").count()).toBe(0);
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("can be discarded while a problem keeps them from being sent, in the same one row", async () => {
      await onEachScreen(WORKTREES, async (page) => {
        await emptyStep(page);
        const bin = saveBar(page).getByRole("button", { name: "Discard changes" });
        await bin.waitFor();
        expect((await boxOf(page.locator("[data-action-bar]"))).height).toBeLessThanOrEqual(64);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await bin.tap();
        await still(page);
        expect(await sheetOf(page).getByRole("button", { name: "Open PR against main" }).isDisabled()).toBe(true);
        await sheetOf(page).getByRole("button", { name: "Discard all" }).tap();
        await sheetOf(page).getByRole("button", { name: "Discard all" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("keep the cards, the bar and the dialog on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        for (const section of DRAFT_SECTIONS) {
          await page.goto(`${demo!.origin}${ofProject(`/settings/${section}`)}`, { timeout: RENDER_TIMEOUT_MS });
          expect(await rendered(page)).toBe(true);
          const cards = page.getByRole("list", { name: "Settings PRs" }).locator("> li");
          await cards.first().waitFor();
          expect(await cards.count(), section).toBe(4);
          expect(await row(page).count(), section).toBe(0);
        }
        await page.goto(`${demo!.origin}${GATES}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("button", { name: "Add gate lint-css" }).click();
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        await saveBar(page).getByRole("button", { name: "Discard" }).waitFor();
        await review(page).click();
        await page.getByRole("dialog", { name: "Open one config PR" }).waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    /** Two taps on the one spot, the second on whatever the first put there. */
    async function twice(page: Page, button: Locator): Promise<void> {
      const { x, y, width, height } = await boxOf(button);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await drawn(page);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await drawn(page);
    }

    /** Runs `check` on `path`, on a phone whose factory stands still. */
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
  });

  describe("the sheets", () => {
    it("the bar that saves a settings change has no fault", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/settings/gates")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await addGate(page);
        await page.locator("[data-save-bar]").getByRole("button", { name: "Review and open PR" }).waitFor();
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
});
