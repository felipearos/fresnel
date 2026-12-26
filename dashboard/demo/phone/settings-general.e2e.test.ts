// @vitest-environment node
/**
 * The phone tests of a project's General settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-general.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { ofProject } from "./screen";
import SCREEN from "./settings-general.screen";
import { boxOf, browser, demo, onEachScreen, open, phoneSuite, still, stillPhone, toSettings } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's General settings (#1040)", () => {
    const GENERAL = ofProject("/settings/general");
    const setting = (page: Page, label: string): Locator => page.locator("[data-setting-row]").filter({ hasText: label });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const lacking = (page: Page): Locator => page.getByRole("button", { name: /no worktree in a repository$/ });
    const closed = async (page: Page): Promise<void> => {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };

    it("are read without a tap, and hold no open field", async () => {
      await onEachScreen(GENERAL, async (page, width) => {
        await setting(page, "Most open pull requests").waitFor();
        expect(await page.locator("[data-page-body] :is(input, textarea)").count()).toBe(0);
        const said = (await page.locator("[data-setting-row]").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        expect(said).toEqual(["Display name Kitchen Sink (every state, on purpose)", "Base branch main", "Project name Kitchen sink", "Most open pull requests 6 of 6 open"]);
        for (const row of await page.locator("[data-setting-row]").all()) expect((await boxOf(row)).height, `at ${width}px`).toBeGreaterThanOrEqual(48);
        const groups = await page.locator("[data-page-body] h3").allInnerTexts();
        expect(groups).toEqual(["Project config", "This project", "Repositories", "About this checkout"]);
      });
    });

    it("keep a config edit when the sheet closes, mark its row and count it in the save bar", async () => {
      await onStillGeneral(async (page) => {
        await opened(page, setting(page, "Base branch"));
        expect(await saveBar(page).count()).toBe(0);
        await sheetOf(page).getByLabel("Base branch").fill("trunk");
        await closed(page);
        expect(await setting(page, "Base branch").innerText()).toMatch(/^Base branch\s+Edited\s+trunk$/);
        await saveBar(page).getByText("1 change").waitFor();

        await opened(page, setting(page, "Display name"));
        await sheetOf(page).getByLabel("Display name").fill("Sink");
        await sheetOf(page).getByRole("button", { name: "Done" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await saveBar(page).getByText("2 changes").waitFor();
        expect(await setting(page, "Display name").innerText()).toContain("Edited");
      });
    });

    it("open the sheet of the field with a problem from the save bar, also from another section", async () => {
      await onStillGeneral(async (page) => {
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await opened(page, setting(page, "Base branch"));
        await sheetOf(page).getByLabel("Base branch").fill("not a branch");
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await closed(page);
        const fix = saveBar(page).getByRole("button", { name: "Fix 1 problem" });
        await fix.tap();
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await still(page);
        await closed(page);

        await toSettings(page, ofProject("/settings/gates"));
        await fix.tap();
        await page.waitForURL(`**${GENERAL}`);
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await still(page);
        // One step back is the page, not the section it was opened from.
        await page.evaluate(() => history.back());
        await sheetOf(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(GENERAL);
      });
    });

    it("keep a refused name or limit in its sheet, with the reason", async () => {
      await onStillGeneral(async (page) => {
        for (const { label, text } of [
          { label: "Project name", text: "Sink" },
          { label: "Most open pull requests", text: "9" },
        ]) {
          await opened(page, setting(page, label));
          const save = sheetOf(page).getByRole("button", { name: "Save" });
          expect(await save.isDisabled(), label).toBe(true);
          await sheetOf(page).getByLabel(label).fill(text);
          await save.tap();
          await sheetOf(page).getByText(/^Not saved:/).waitFor();
          expect(await sheetOf(page).getByLabel(label).inputValue()).toBe(text);
          await closed(page);
          expect(await setting(page, label).innerText()).toContain("Edited");
        }
        // Saved on their own, so nothing of theirs is in the config's save bar.
        expect(await saveBar(page).count()).toBe(0);
        await opened(page, setting(page, "Most open pull requests"));
        await sheetOf(page).getByLabel("Most open pull requests").fill("0");
        await sheetOf(page).getByText("A whole number of at least 1").waitFor();
      });
    });

    it("mark the repository in trouble, say why in its sheet, and plan its removal before asking", async () => {
      await onStillGeneral(async (page) => {
        const docs = page.getByRole("button", { name: /kitchen-sink-docs/ });
        expect(await docs.innerText()).toMatch(/Unknown/);
        expect(await docs.locator("svg").first().locator("..").getAttribute("class")).toContain("status-warn");
        await opened(page, docs);
        await sheetOf(page).getByText(/^no directory at /).waitFor();
        await sheetOf(page).getByRole("button", { name: "Remove from project" }).tap();
        // The demo refuses to plan it; the real plan is in project-repos.e2e.test.ts.
        await sheetOf(page).getByText("Not possible now").waitFor();
        expect(await sheetOf(page).getByRole("button", { name: "Remove repository" }).isDisabled()).toBe(true);
        await sheetOf(page).getByRole("button", { name: "Back" }).tap();
        await sheetOf(page).getByRole("button", { name: "Remove from project" }).waitFor();
        await closed(page);

        await opened(page, page.getByRole("button", { name: /first repository$/ }));
        await sheetOf(page).getByText(/it cannot be removed/).waitFor();
        expect(await sheetOf(page).getByRole("button", { name: "Remove from project" }).count()).toBe(0);
      });
    });

    it("name the agents without a worktree in one row, and report on creating them in its sheet", async () => {
      await onStillGeneral(async (page) => {
        const count = Number(/^\d+/.exec(await lacking(page).innerText())![0]);
        await opened(page, lacking(page));
        expect(await sheetOf(page).getByRole("listitem").count()).toBe(count);
        await sheetOf(page).getByRole("button", { name: "Create their worktrees" }).tap();
        await sheetOf(page).getByText(/worktrees were not made$/).first().waitFor();
        await closed(page);
        // The answers are the page's: they are there when the sheet comes back.
        await opened(page, lacking(page));
        expect(await sheetOf(page).getByText(/worktrees were not made$/).count()).toBe(count);
      });
    });

    it("stay open fields on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${GENERAL}`, { timeout: RENDER_TIMEOUT_MS });
        for (const label of ["Display name", "Base branch", "Project name", "Most open pull requests"]) await page.getByRole("textbox", { name: label, exact: true }).waitFor();
        expect(await page.locator("[data-setting-row]").count()).toBe(0);
        expect(await page.locator("[data-repository]").count()).toBe(3);
        await page.locator("[data-missing-checkouts]").getByRole("button", { name: "Create their worktrees" }).waitFor();
        expect(await page.getByRole("heading", { name: "About this checkout" }).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    async function onStillGeneral(check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, GENERAL);
        await setting(page, "Most open pull requests").waitFor();
        await check(page);
      } finally {
        await context.close();
      }
    }
  });
});
