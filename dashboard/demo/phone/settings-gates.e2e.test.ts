// @vitest-environment node
/**
 * The phone tests of a project's Gates settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-gates.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { fakeGateRunner } from "./gate-runner";
import { addGate, barOf, fromRules, gateRow, ofProject, press } from "./screen";
import SCREEN from "./settings-gates.screen";
import { boxOf, browser, demo, open, openSheet, phone, phoneSuite, SCREENS, settled, still, stillPhone, toSettings } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's Gates settings (#1041)", () => {
    const GATES = ofProject("/settings/gates");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const runLine = (page: Page): Locator => page.locator("[data-run-line]");
    const output = (page: Page): Locator => sheetOf(page).locator("[data-gate-output]");
    const button = (page: Page, name: string | RegExp): Locator => sheetOf(page).getByRole("button", { name });
    const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await button(page, "Close").tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };

    it("have the run line and the failed gate on the first screen, each gate a row", async () => {
      await onGates(async (page) => {
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          expect(flat(await runLine(page).innerText())).toBe("Failed at test, 2 of 5 passed Run all");
          expect((await boxOf(runLine(page).getByRole("button"))).height).toBeGreaterThanOrEqual(44);
          const rows = page.getByRole("list", { name: "Gates" }).getByRole("button");
          const said = (await rows.allInnerTexts()).map(flat);
          expect(said.map((text) => / (Passed|Failed|Skipped) /.exec(text)?.[1] ?? null)).toEqual(["Passed", "Passed", "Failed", "Skipped", "Skipped", null]);
          expect(said[2]).toMatch(/^test Failed bun /);
          expect(said[5]).toMatch(/^Add gate \d+ found in package\.json$/);
          for (const row of (await rows.all()).slice(0, 5)) expect((await boxOf(row)).height).toBe(56);
          const [failed, places] = [await boxOf(gateRow(page, "test")), await boxOf(barOf(page))];
          expect(failed.y + failed.height, `at ${screen.width}px`).toBeLessThanOrEqual(places.y);
          expect(await page.locator("[data-page-body] :is(input, textarea)").count()).toBe(0);
          expect(await page.locator("[data-setting-row]").allInnerTexts().then((all) => all.map(flat))).toEqual([
            expect.stringMatching(/^Required CI checks 4: .*test, lint/),
            expect.stringMatching(/^Files that block startup (None|\d+: )/),
          ]);
        }
      }, "ended at test");
    });

    it("open the failed gate at the end of its output, which scrolls only down", async () => {
      await onGates(async (page) => {
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          await opened(page, gateRow(page, "test"));
          expect(flat(await sheetOf(page).innerText())).toMatch(/Failed exit 1 · 21\.0 s · started /);
          await output(page).waitFor();
          const box = await output(page).evaluate((pre) => ({
            left: Math.round(pre.scrollHeight - pre.clientHeight - pre.scrollTop),
            scrolls: pre.scrollHeight > pre.clientHeight,
            sideways: pre.scrollWidth - pre.clientWidth,
            share: pre.getBoundingClientRect().height / pre.closest("[data-detail-sheet]")!.getBoundingClientRect().height,
          }));
          expect(box.scrolls).toBe(true);
          expect(box.left, `at ${screen.width}px`).toBeLessThanOrEqual(1);
          expect(box.sideways).toBe(0);
          expect(box.share).toBeLessThanOrEqual(0.5);
          await closed(page);
        }
        await opened(page, gateRow(page, "lint"));
        expect(flat(await sheetOf(page).innerText())).toContain("Passed exit 0");
        expect(await output(page).count()).toBe(0);
      }, "ended at test");
    });

    it("run and stop, one or all, and the row, the sheet and the run line follow", async () => {
      await onGates(async (page) => {
        expect(flat(await runLine(page).innerText())).toBe("Not run yet Run all");
        // One gate, from its sheet.
        await opened(page, gateRow(page, "lint"));
        await sheetOf(page).getByText("Not run yet", { exact: true }).waitFor();
        await button(page, "Run").tap();
        await button(page, "Stop").waitFor();
        await sheetOf(page).getByText("Running", { exact: true }).waitFor();
        await closed(page);
        expect(flat(await runLine(page).innerText())).toMatch(/^Running lint, \d+ (s|min \d+ s) Stop$/);
        expect(flat(await gateRow(page, "lint").innerText())).toContain("Running");
        await opened(page, gateRow(page, "test"));
        await sheetOf(page).getByText("Waits for lint, which is running.").waitFor();
        expect(await button(page, "Run").isDisabled()).toBe(true);
        await closed(page);
        await opened(page, gateRow(page, "lint"));
        await button(page, "Stop").tap();
        await sheetOf(page).getByText("Stopped", { exact: true }).waitFor();
        await button(page, "Run").waitFor();
        await closed(page);
        expect(flat(await runLine(page).innerText())).toBe("lint stopped Run all");

        // All of them, from the run line.
        await runLine(page).getByRole("button", { name: "Run all" }).tap();
        await runLine(page).getByRole("button", { name: "Stop" }).waitFor();
        expect(flat(await gateRow(page, "typecheck").innerText())).toContain("Running");
        expect(flat(await gateRow(page, "test").innerText())).toContain("Waiting");
        await runLine(page).getByRole("button", { name: "Stop" }).tap();
        await runLine(page).getByText("Stopped at typecheck, 0 of 5 passed").waitFor();
        expect(flat(await gateRow(page, "test").innerText())).toContain("Skipped");
      }, "none yet");
    });

    it("say why a run was refused, under the run line and in the gate's sheet", async () => {
      await onGates(async (page) => {
        await runLine(page).getByRole("button", { name: "Run all" }).tap();
        await runLine(page).getByText(/^Not started: /).waitFor();
        await opened(page, gateRow(page, "lint"));
        expect(await sheetOf(page).getByText(/^Not started: /).count()).toBe(0);
        await button(page, "Run").tap();
        await sheetOf(page).getByText(/^Not started: /).waitFor();
      }, "refused");
    });

    it("show a long command whole, on one line of text", async () => {
      await onGates(async (page) => {
        const long = "bun run test --reporter=dot --shard=1/4 && bun run test:integration -- --run --coverage --outputFile=reports/integration.json";
        const command = sheetOf(page).getByLabel("Command");
        await opened(page, gateRow(page, "test"));
        await command.fill(long);
        expect(await command.evaluate((field: HTMLTextAreaElement) => [field.scrollHeight <= field.clientHeight, field.scrollWidth <= field.clientWidth, field.clientHeight > 60])).toEqual([true, true, true]);
        await command.press("Enter");
        expect(await command.inputValue()).toBe(long);
        // As a phone's keyboard adds one, with no key that says so.
        await command.focus();
        await page.evaluate(() => document.execCommand("insertLineBreak"));
        expect(await command.inputValue()).toBe(long);
        await sheetOf(page).getByText("Edited", { exact: true }).waitFor();
        await command.fill("bun run lint \\\n  --fix");
        expect(await command.inputValue()).toBe("bun run lint --fix");
        expect(await sheetOf(page).getByText("Runs once the change is proposed and merged.").count()).toBe(1);
        expect(await button(page, "Run").count()).toBe(0);
        await closed(page);
        expect(flat(await gateRow(page, "test").innerText())).toBe("test Edited bun run lint --fix");
        await saveBar(page).getByText("1 change").waitFor();
      }, "ended at test");
    });

    it("take a found gate in two taps, a blank one by name, and lose one only from the draft", async () => {
      await onGates(async (page) => {
        await addGate(page);
        expect(flat(await gateRow(page, "lint-css").innerText())).toMatch(/^lint-css New /);
        await saveBar(page).getByText("1 change").waitFor();

        await opened(page, page.getByRole("button", { name: /^Add gate/ }));
        await button(page, "Blank gate").tap();
        const name = sheetOf(page).getByLabel("Name");
        // Letter by letter, through "lint", which is another gate.
        await name.pressSequentially("linty");
        await sheetOf(page).getByLabel("Command").fill("bun run linty");
        expect(await name.inputValue()).toBe("linty");
        await closed(page);
        await saveBar(page).getByText("2 changes").waitFor();

        await opened(page, gateRow(page, "linty"));
        await button(page, "Remove gate").tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await gateRow(page, "linty").waitFor({ state: "detached" });
        await saveBar(page).getByText("1 change").waitFor();

        const names = async (): Promise<string[]> => (await page.getByRole("list", { name: "Gates" }).getByRole("button").allInnerTexts()).map((text) => flat(text).split(" ")[0]!);
        const before = await names();
        expect(before).toContain("test");
        await opened(page, gateRow(page, "test"));
        await button(page, "Remove gate").tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await gateRow(page, "test").waitFor({ state: "detached" });
        expect(await names()).toEqual(before.filter((name) => name !== "test"));
        await page.waitForFunction(() => document.activeElement?.matches("[data-gate-add] button"));
        await saveBar(page).getByText("2 changes").waitFor();
        // Nothing is sent before the review.
        await saveBar(page).getByRole("button", { name: "Review and open PR" }).tap();
        await button(page, "Discard all").tap();
        await button(page, "Discard all").tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await gateRow(page, "test").waitFor();
      }, "ended at test");
    });

    it("lead from the save bar to the sheet of the gate with a problem", async () => {
      await onGates(async (page) => {
        await opened(page, gateRow(page, "lint"));
        await sheetOf(page).getByLabel("Command").fill("");
        await closed(page);
        await toSettings(page, ofProject("/settings/general"));
        await saveBar(page).getByRole("button", { name: "Fix 1 problem" }).tap();
        await page.waitForURL(`**${GATES}`);
        await sheetOf(page).getByLabel("Command").waitFor();
        expect(await sheetOf(page).getByLabel("Command").getAttribute("aria-invalid")).toBe("true");
        expect(await sheetOf(page).getByLabel("Name").inputValue()).toBe("lint");
      }, "ended at test");
    });

    it("keep the lists as chips in a sheet, with a name still being typed when Back closes it", async () => {
      await onGates(async (page) => {
        const checks = page.locator("[data-setting-row]").filter({ hasText: "Required CI checks" });
        await opened(page, checks);
        await button(page, "Remove lint").tap();
        await sheetOf(page).getByRole("textbox", { name: "Required CI checks" }).fill("e2e / phone");
        await page.evaluate(() => history.back());
        await sheetOf(page).waitFor({ state: "detached" });
        expect(flat(await checks.innerText())).toMatch(/^Required CI checks Edited 4: .*e2e \/ phone$/);
        await saveBar(page).getByText(/^\d changes?$/).waitFor();
      }, "ended at test");
    });

    it("stay open fields on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${GATES}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("textbox", { name: "Gate 3 command" }).waitFor();
        await page.getByRole("textbox", { name: "Required CI checks" }).waitFor();
        await page.getByRole("button", { name: "Run lint", exact: true }).waitFor();
        await page.getByRole("button", { name: "Add gate lint-css" }).waitFor();
        expect(await runLine(page).count()).toBe(0);
        expect(await page.locator("[data-setting-row]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    /** Runs `check` on Gates, on a phone whose factory stands still, over a gate runner of its own: the demo's ends another way every three minutes and starts nothing. */
    async function onGates(check: (page: Page) => Promise<void>, runner: "ended at test" | "none yet" | "refused"): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript(fakeGateRunner, runner);
        await open(page, GATES);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        // A refused start leaves the demo's own run, whatever it says now.
        await runLine(page).locator("p").first().filter({ hasText: { "ended at test": /^Failed at test/, "none yet": /^Not run yet$/, refused: /./ }[runner] }).waitFor();
        await check(page);
      } finally {
        await context.close();
      }
    }
  });

  describe("the sheets", () => {
    it.concurrent.each([
      { where: "Gates", path: ofProject("/settings/gates"), open: [press(/^Required CI checks/)] },
      { where: "difficulty routing", path: ofProject("/project"), open: [fromRules("Difficulty routing")] },
    ])("the chips of $where have remove buttons a thumb can hit, clear of each other", async ({ path, open }) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await openSheet(page, path, open);
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          await still(page);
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
