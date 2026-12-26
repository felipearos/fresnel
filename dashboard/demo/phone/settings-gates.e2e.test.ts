// @vitest-environment node
/**
 * The phone tests of a project's Gates settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-gates.screen.ts`.
 */
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { fromMenu, ofProject } from "./screen";
import SCREEN from "./settings-gates.screen";
import { demo, openSheet, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the sheets", () => {
    it.concurrent.each([
      { where: "Gates", path: ofProject("/settings/gates"), open: [] },
      { where: "difficulty routing", path: ofProject("/"), open: [fromMenu("Difficulty routing")] },
    ])("the chips of $where have remove buttons a thumb can hit, clear of each other", async ({ path, open }) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        if (open.length > 0) await openSheet(page, path, open);
        else {
          await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
          expect(await rendered(page)).toBe(true);
        }
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          if (open.length > 0) await still(page);
          const { seen, problems } = await page.evaluate(() => {
            const removes = [...document.querySelectorAll<HTMLElement>('button[aria-label^="Remove "]')].filter(
              // A chip's: the bin of a gate's row is an ordinary button.
              (button) => (button.parentElement?.textContent ?? "").trim() === button.getAttribute("aria-label")!.slice("Remove ".length),
            );
            const bad: string[] = [];
            for (const button of removes) {
              button.scrollIntoView({ block: "center", behavior: "instant" });
              const box = button.getBoundingClientRect();
              const x = box.left + box.width / 2;
              const y = box.top + box.height / 2;
              // The corners and edges of the 32px square: each must work this button and no other.
              const missed = [-15.5, 0, 15.5].some((dx) =>
                [-15.5, 0, 15.5].some((dy) => {
                  const hit = document.elementFromPoint(x + dx * 0.95, y + dy * 0.95);
                  return hit === null || !button.contains(hit);
                }),
              );
              if (missed) bad.push(button.getAttribute("aria-label")!);
            }
            return { seen: removes.length, problems: bad };
          });
          expect(seen).toBeGreaterThan(2);
          expect(problems, `at ${screen.width}px`).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });
  });
});
