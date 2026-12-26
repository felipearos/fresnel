// @vitest-environment node
/**
 * The phone tests of the Factory's Notifications settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory-notifications.screen.ts`.
 */
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./factory-notifications.screen";
import { moreOf, ofProject } from "./screen";
import { demo, phone, phoneSuite, SCREENS, settled, toSettings } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the sheets", () => {
    it("the form of a push device's alerts has no fault (#873)", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.goto(`${demo!.origin}/settings/notifications`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        // The demo's desktop is limited to a project, so its list of projects is open too.
        await page.getByRole("listitem").filter({ hasText: "Work desktop" }).getByRole("button", { name: "Choose alerts" }).click();
        await page.getByRole("form", { name: "Alerts for Work desktop" }).waitFor();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          expect(await page.evaluate(auditPage), `at ${screen.width}px`).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });

    // An installed app has no address bar: a page no tap leads to is a page the phone does not have.
    it.each([
      { from: "the header of All projects", path: "/factory" },
      { from: "the menu of All projects", path: "/factory" },
      { from: "a project's page", path: ofProject("/backlog") },
    ])("the alerts of this device are reached by taps alone from $from", async ({ from, path }) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const menu = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
        if (from === "the header of All projects") {
          await page.locator("[data-frame-header]").getByRole("link", { name: "Settings" }).tap();
        } else {
          await moreOf(page).tap();
          await menu.getByRole("link", { name: "Settings", exact: true }).tap();
        }
        await page.waitForURL("**/settings/general");
        await menu.waitFor({ state: "detached" });
        await toSettings(page, "/settings/notifications");
        await page.getByRole("heading", { name: "This device" }).waitFor();
      } finally {
        await context.close();
      }
    });
  });
});
