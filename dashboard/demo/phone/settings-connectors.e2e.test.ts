// @vitest-environment node
/**
 * The phone tests of a project's Connectors settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-connectors.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { barOf, ofProject } from "./screen";
import SCREEN from "./settings-connectors.screen";
import { boxOf, onEachScreen, onPhone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's Connectors settings (#1044)", () => {
    const CONNECTORS = ofProject("/settings/connectors");
    const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
    const rowsOf = (page: Page): Locator => page.getByRole("list", { name: "Slots" }).getByRole("button");
    const addRow = (page: Page): Locator => page.locator("[data-page-body]").getByRole("button", { name: "Add connector" });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const app = (page: Page, id: string): Locator => sheetOf(page).locator(`[data-app="${id}"]`);
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };

    it("have every Slot on the first screen, the one that could not be read first", async () => {
      await onEachScreen(CONNECTORS, async (page) => {
        expect((await rowsOf(page).allInnerTexts()).map(flat)).toEqual([
          "Deploys Vercel could not be read",
          "Issue tracker GitHub issues as example-bot",
          "Error monitoring Sentry as example-org",
          "CI Buildkite as example-org/kitchen-sink",
          "Chat and notifications Slack, Discord",
          "Secrets Doppler as example-org / kitchen-sink / dev",
        ]);
        const [last, places] = [await boxOf(addRow(page)), await boxOf(barOf(page))];
        expect(last.y + last.height).toBeLessThanOrEqual(places.y);
        const refresh = await boxOf(page.locator("[data-settings-top-line]").getByRole("button", { name: "Refresh" }));
        expect(Math.min(refresh.width, refresh.height)).toBeGreaterThanOrEqual(44);
        await page.getByRole("button", { name: "About this page" }).tap();
        await page.locator("[data-page-help]").getByText("Tokens are kept on this machine, for this project only.").waitFor();
      });
    });

    it("have every connector with its state, account and detail in its Slot's sheet", async () => {
      await onPhone("/settings/connectors", SCREENS[0], async (page) => {
        const said: string[] = [];
        for (const row of await rowsOf(page).all()) {
          await opened(page, row);
          said.push(...(await sheetOf(page).locator("[data-connector]").allInnerTexts()).map(flat));
          await closed(page);
        }
        expect(said).toHaveLength(16);
        for (const text of said) expect(text).toMatch(/ (Connected as \S.*|Not connected|Unknown) \S.+\.?$/);
        expect(said).toContain("GitHub issues Built in Connected as example-bot Tickets are read from the project's repository.");
        // The page's problem names Vercel, so it is told there and not on top.
        expect(said.find((text) => text.startsWith("Vercel"))).toMatch(/^Vercel Unknown The Vercel API answered 503.* The Vercel connector could not be read: /);
        expect(await page.locator("[data-warn-lines]").count()).toBe(0);
      });
    });

    it("open Add connector on the Slot, and come back from a form to the list as it was", async () => {
      await onPhone("/settings/connectors", SCREENS[1], async (page) => {
        await opened(page, rowsOf(page).filter({ hasText: "Secrets" }));
        await sheetOf(page).getByRole("button", { name: "Add or change" }).tap();
        const chosen = sheetOf(page).getByRole("group", { name: "Filter by Slot" }).locator("[aria-pressed=true]");
        await chosen.waitFor();
        await still(page);
        expect(await chosen.innerText()).toBe("Secrets");
        const chip = await boxOf(chosen);
        expect(chip.x).toBeGreaterThanOrEqual(0);
        expect(chip.x + chip.width).toBeLessThanOrEqual(SCREENS[1].width);
        expect(await sheetOf(page).locator("[data-app]").evaluateAll((all) => all.map((each) => each.getAttribute("data-app")))).toEqual(["dotenv", "doppler", "1password"]);

        // A form over the list, and back: the chosen Slot is still in sight.
        await sheetOf(page).getByRole("group", { name: "Filter by Slot" }).getByRole("button", { name: "Deploys" }).tap();
        await sheetOf(page).getByRole("button", { name: "Add Netlify" }).tap();
        await sheetOf(page).getByRole("button", { name: "Back" }).tap();
        await app(page, "netlify").waitFor();
        expect(await chosen.innerText()).toBe("Deploys");
        const again = await boxOf(chosen);
        expect(again.x).toBeGreaterThanOrEqual(0);
        expect(again.x + again.width).toBeLessThanOrEqual(SCREENS[1].width);

        await sheetOf(page).getByRole("button", { name: "All", exact: true }).tap();
        await sheetOf(page).getByRole("searchbox").fill("netl");
        await sheetOf(page).getByRole("button", { name: "Add Netlify" }).tap();
        await sheetOf(page).getByRole("heading", { name: "Connect Netlify" }).waitFor();
        await sheetOf(page).getByRole("button", { name: "Back" }).tap();
        await app(page, "netlify").waitFor();
        expect(await sheetOf(page).getByRole("searchbox").inputValue()).toBe("netl");
      });
    });

    it("ask before a disconnect, and keep its answer when the sheet closes", async () => {
      await onPhone("/settings/connectors", SCREENS[0], async (page) => {
        await opened(page, addRow(page));
        const discord = app(page, "discord");
        await discord.getByRole("button", { name: "Disconnect Discord" }).tap();
        const asks = discord.getByRole("group");
        await asks.getByText(/^Open the PR switching Discord off\?/).waitFor();
        await asks.getByRole("button", { name: "Cancel" }).tap();
        await asks.waitFor({ state: "detached" });
        expect(await discord.getByRole("status").count()).toBe(0);

        await discord.getByRole("button", { name: "Disconnect Discord" }).tap();
        await asks.getByRole("button", { name: "Disconnect" }).tap();
        // The demo opens no PR, and says so.
        await discord.getByRole("status").waitFor();
        const answer = await discord.getByRole("status").innerText();
        await closed(page);
        await opened(page, addRow(page));
        expect(await app(page, "discord").getByRole("status").innerText()).toBe(answer);

        // An app that is added again drops it.
        const linear = app(page, "linear");
        await linear.getByRole("button", { name: "Disconnect Linear" }).tap();
        await linear.getByRole("group").getByRole("button", { name: "Disconnect" }).tap();
        await linear.getByRole("status").waitFor();
        await linear.getByRole("button", { name: "Add Linear" }).tap();
        await sheetOf(page).getByRole("button", { name: "Back" }).tap();
        await linear.waitFor();
        expect(await linear.getByRole("status").count()).toBe(0);
      });
    });

    it("start a Create with agent chat, whose button is over Add connector and stays when the phone is turned", async () => {
      await onPhone("/settings/connectors", SCREENS[0], async (page) => {
        await opened(page, addRow(page));
        await sheetOf(page).getByRole("button", { name: /^Another app/ }).tap();
        await sheetOf(page).getByLabel("App name").fill("Acme Pager");
        await sheetOf(page).getByRole("combobox", { name: "Slot" }).tap();
        await page.getByRole("option", { name: "CI", exact: true }).tap();
        await sheetOf(page).getByRole("button", { name: "Create with agent" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        const chat = page.getByRole("dialog");
        await chat.getByText("Acme Pager").first().waitFor();
        await chat.getByRole("button", { name: "Close" }).first().tap();
        await chat.waitFor({ state: "detached" });
        const talk = page.locator("[data-page-body] [data-talk]");
        const [button, last] = [await boxOf(talk), await boxOf(addRow(page))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.y + button.height).toBeLessThanOrEqual(last.y);

        // A chat that ended would leave no button behind.
        const state = await talk.getAttribute("data-talk-state");
        expect(state).not.toBe("none");
        await page.setViewportSize({ width: 844, height: 390 });
        await settled(page, 844);
        await talk.waitFor();
        expect(await talk.getAttribute("data-talk-state")).not.toBe("none");
        expect(await page.getByRole("dialog").count()).toBe(0);
      });
    });
  });
});
