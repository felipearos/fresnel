// @vitest-environment node
/**
 * The phone tests of a project's Prompts settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-prompts.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { ofProject } from "./screen";
import SCREEN from "./settings-prompts.screen";
import { boxOf, onEachScreen, phoneSuite, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's Prompts settings (#1044)", () => {
    const PROMPTS = ofProject("/settings/prompts");
    const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
    const rowsOf = (page: Page, list: string): Locator => page.getByRole("list", { name: list, exact: true }).getByRole("button");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };

    it("list the broken fragments first with the reason, and a row per role in place of the tabs", async () => {
      await onEachScreen(PROMPTS, async (page) => {
        const fragments = (await rowsOf(page, "Fragments").allInnerTexts()).map(flat);
        expect(fragments).toEqual([
          expect.stringMatching(/^Coder fragment \.ralph\/coder\.md EACCES: permission denied/),
          "Plan .ralph/plan.md missing: the config names this file, but it does not exist",
          "Prompt fragment .ralph/prompt.md",
        ]);
        const renders = (await rowsOf(page, "Rendered prompt").allInnerTexts()).map(flat);
        expect(renders.length).toBeGreaterThanOrEqual(6);
        for (const render of renders) expect(render).toMatch(/^[a-z-]+, as [a-z0-9]+/);
        expect(await page.locator("[data-page-body]").getByRole("tab").count()).toBe(0);
      });
    });

    it("open a text over the full height, wrapped, and a broken fragment's whole message", async () => {
      await onEachScreen(PROMPTS, async (page) => {
        for (const [list, name, title] of [
          ["Rendered prompt", /^coder, as /, /^coder, as \w+ Rendered prompt$/],
          ["Fragments", /^Prompt fragment/, /^Prompt fragment \.ralph\/prompt\.md$/],
        ] as const) {
          await opened(page, rowsOf(page, list).filter({ hasText: name }));
          expect(flat(await sheetOf(page).getByRole("heading").first().innerText())).toMatch(title);
          const height = page.viewportSize()!.height;
          expect((await boxOf(sheetOf(page))).height).toBeGreaterThan(height * 0.9);
          const text = await sheetOf(page).locator("pre").evaluate((pre) => ({
            down: pre.scrollHeight - pre.clientHeight,
            sideways: pre.scrollWidth - pre.clientWidth,
            wraps: getComputedStyle(pre).whiteSpace,
          }));
          expect(text.sideways).toBe(0);
          expect(text.wraps).toBe("pre-wrap");
          if (list === "Rendered prompt") expect(text.down).toBeGreaterThan(0);
          await closed(page);
        }
        await opened(page, rowsOf(page, "Fragments").first());
        expect(await sheetOf(page).getByText(/^EACCES: permission denied, open '.*\.ralph\/coder\.md'$/).count()).toBe(1);
        // An open sheet comes back with the page the next screen loads.
        await closed(page);
      });
    });
  });
});
