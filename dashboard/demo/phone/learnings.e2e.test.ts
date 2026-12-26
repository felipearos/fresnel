// @vitest-environment node
/**
 * The phone tests of Learnings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `learnings.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage } from "../phone-audit";
import SCREEN from "./learnings.screen";
import { ofProject } from "./screen";
import { demo, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("Learnings (#1061)", () => {
    async function openLearnings(project: string, screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}/p/${project}/learnings`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, screen.width);
        await check(page);
      } finally {
        await context.close();
      }
    }
    const rowsOf = (page: Page): Locator => page.locator('button[data-slot="record-row"]');

    it.each(SCREENS)("shows each title whole, how often it was seen and where its fix stands at $width px", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        const seen = await rowsOf(page).evaluateAll((rows) =>
          rows.map((row) => ({
            cut: [...row.querySelectorAll<HTMLElement>("span")].some((part) => (part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1) && getComputedStyle(part).overflow === "hidden"),
            low: row.getBoundingClientRect().height < 44,
            text: row.textContent ?? "",
          })),
        );
        expect(seen.map(({ cut, low }) => cut || low)).toEqual([false, false, false, false]);
        const wanted = [/flakes on CI.*Seen 4 times · #4138/, /2 000 lines.*Seen 2 times · Queued · Harness/, /a week behind.*Seen 2 times · No ticket/, /applies it.*Seen once · Queued/];
        wanted.forEach((words, index) => expect(seen[index]!.text).toMatch(words));
      });
    });

    it("keeps what a refused filing said, in the sheet and on the row once it is closed", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        const row = rowsOf(page).filter({ hasText: "A migration PR" });
        await row.tap();
        await sheet.getByRole("button", { name: "File now" }).tap();
        await sheet.getByRole("button", { name: "Retry" }).waitFor();
        expect(await sheet.innerText()).toMatch(/Not filed: \S/);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await row.innerText()).toContain("Not filed");
        // The entry's own: no other row changed, and the sheet opens on it again.
        expect(await rowsOf(page).filter({ hasText: "Not filed" }).count()).toBe(1);
        await row.tap();
        await sheet.getByRole("button", { name: "Retry" }).waitFor();
      });
    });

    it("keeps the action in view, 44 px high, while a long entry scrolls", async () => {
      await openLearnings(SHOWCASE_ID, { width: 390, height: 500 }, async (page) => {
        await rowsOf(page).filter({ hasText: "The correctness reviewer" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        const action = sheet.getByRole("button", { name: "File now" });
        await action.waitFor();
        await still(page);
        const field = sheet.locator("dd").first();
        await field.evaluate((element) => {
          element.textContent = "What to do until it is fixed. ".repeat(80);
        });
        for (const end of ["top", "bottom"] as const) {
          const box = await sheet.evaluate((element, to) => {
            const body = element.querySelector(".overflow-y-auto")!;
            body.scrollTop = to === "top" ? 0 : body.scrollHeight;
            const button = [...element.querySelectorAll("button")].find((one) => one.textContent === "File now")!.getBoundingClientRect();
            return { scrolls: body.scrollHeight > body.clientHeight, height: button.height, bottom: button.bottom };
          }, end);
          expect(box.scrolls).toBe(true);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.bottom).toBeLessThanOrEqual(500);
        }
      });
    });

    it("keeps the sheet of an entry that a refresh takes away", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        await rowsOf(page).filter({ hasText: "The staging database" }).tap();
        await sheet.waitFor();
        // From here on every answer lacks the entry, as when a loop has closed it.
        await page.evaluate(() => {
          const answered = window.fetch;
          window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
            const response = await answered(...asked);
            const text = await response.clone().text();
            if (!text.includes("The staging database is a week behind")) return response;
            const body = JSON.parse(text, (_key, value: unknown) =>
              Array.isArray(value) ? value.filter((one: { title?: unknown } | null) => one?.title !== "The staging database is a week behind") : value,
            );
            return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
          }) as typeof window.fetch;
        });
        await sheet.getByText("This is no longer in the list.").waitFor();
        await expect.poll(() => page.locator('[data-slot="record-row"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        expect(await sheet.innerText()).toContain("Cannot be filed yet: the entry has no id and no workaround.");
      });
    });

    it("shows 10 of a long list, and the rest on a tap", async () => {
      await openLearnings("storefront", SCREENS[0], async (page) => {
        expect(await rowsOf(page).count()).toBe(10);
        const all = page.getByRole("button", { name: "Show all 11" });
        expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await all.tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(11);
      });
    });

    const stripOf = (page: Page): Locator => page.getByRole("list", { name: "Learnings", exact: true });
    const counter = (page: Page, name: string): Locator => stripOf(page).getByRole("button", { name, exact: true });
    const fixedHead = (page: Page): Locator => page.getByRole("button", { name: /^Fixed \d/ });
    const fixedRows = (page: Page): Locator => page.locator('[data-slot="fold"] [data-slot="record-row"]');
    const pressed = (page: Page): Promise<string[]> => stripOf(page).locator('[aria-pressed="true"]').allInnerTexts();

    /** From here on every answer's learnings are as `change` says; `never` keeps the reads waiting. */
    async function answerWith(page: Page, change: "none" | "empty" | "unread" | "nothing" | "no harness" | "none queued" | "many fixed" | "never"): Promise<void> {
      await page.evaluate((wanted) => {
        interface Source {
          scope: string;
          present: boolean;
          entries: { fixPending: boolean }[];
          fixed: unknown[];
        }
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const text = await response.clone().text();
          if (!/"learnings":\s*\{/.test(text)) return response;
          if (wanted === "never") return new Promise<Response>(() => {});
          const body = JSON.parse(text, (key, value: { sources: Source[] } | null) => {
            if (key !== "learnings" || !Array.isArray(value?.sources)) return value;
            if (wanted === "unread") return null;
            const sources = value.sources.map((source) => {
              if (wanted === "nothing") return { ...source, present: false, entries: [], fixed: [] };
              if (wanted === "empty") return { ...source, entries: [], fixed: [] };
              if (wanted === "many fixed") return { ...source, fixed: [...source.fixed, ...source.fixed, ...source.fixed, ...source.fixed] };
              if (wanted === "none" || (wanted === "no harness" && source.scope === "harness")) return { ...source, entries: [] };
              return wanted === "none queued" ? { ...source, entries: source.entries.filter((entry) => !entry.fixPending) } : source;
            });
            return { ...value, sources };
          });
          return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
        }) as typeof window.fetch;
      }, change);
    }

    it.each(SCREENS)("opens on the counts, the four rows and the closed Fixed fold, on one screen of the budget, at $width px (#1062)", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["1 recurring", "1 no ticket", "2 queued", "4 open", "3 project", "1 harness", "3 fixed"]);
        expect(await pressed(page)).toEqual(["4 open"]);
        // The chosen one is past the first few, and the strip still starts at its start.
        expect(await stripOf(page).evaluate((strip) => strip.scrollLeft)).toBe(0);
        expect(await rowsOf(page).count()).toBe(4);
        expect(await fixedHead(page).getAttribute("aria-expanded")).toBe("false");
        expect((await fixedHead(page).innerText()).replace(/\s+/g, " ")).toBe("Fixed 3 The lint gate ignored .tsx files");
        const head = (await fixedHead(page).boundingBox())!;
        // One screen is the budget's, 390 by 844.
        if (screen.height === SCREENS[0].height) expect(head.y + head.height).toBeLessThanOrEqual((await page.locator("[data-bottom-bar]").boundingBox())!.y);
        expect(await page.locator('[data-page-body] [data-slot="card"]').filter({ visible: true }).count()).toBe(0);
        expect(await page.locator("[data-page-body]").getByText("Learnings", { exact: true }).filter({ visible: true }).count()).toBe(0);
      });
    });

    it("keeps what a counter counts, one at a time, until it or the open one is tapped", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const kept: [name: string, rows: RegExp[], fixed: number][] = [
          ["1 recurring", [/import test/], 3],
          ["1 no ticket", [/staging database/], 3],
          ["2 queued", [/correctness reviewer/, /migration PR/], 3],
          ["3 project", [/import test/, /staging database/, /migration PR/], 2],
          ["1 harness", [/correctness reviewer/], 1],
        ];
        for (const [name, rows, fixed] of kept) {
          await counter(page, name).tap();
          await expect.poll(() => pressed(page), { timeout: RENDER_TIMEOUT_MS }).toEqual([name]);
          const texts = await rowsOf(page).allInnerTexts();
          expect(texts, name).toHaveLength(rows.length);
          rows.forEach((words, index) => expect(texts[index], name).toMatch(words));
          expect(await fixedHead(page).innerText(), name).toMatch(new RegExp(`^Fixed\\s+${fixed}\\b`));
        }
        await counter(page, "1 harness").tap();
        await expect.poll(() => pressed(page), { timeout: RENDER_TIMEOUT_MS }).toEqual(["4 open"]);
        await counter(page, "2 queued").tap();
        await counter(page, "4 open").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        await counter(page, "4 open").tap();
        expect(await pressed(page)).toEqual(["4 open"]);
      });
    });

    it.each(SCREENS)("opens the Fixed fold from its row and from the strip, with no text cut, at $width px", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        await fixedHead(page).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        const lines = (await fixedRows(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
        expect(lines).toEqual([
          "The lint gate ignored .tsx files Fixed by #4002",
          "bun install ran out of disk in a fresh worktree Fixed by #3990",
          "A parked ticket woke on a check of the wrong name Fixed by #141 · Harness",
        ]);
        await fixedHead(page).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await counter(page, "1 no ticket").tap();
        await counter(page, "3 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        // It goes there and filters nothing.
        expect(await fixedHead(page).evaluate((head) => head === document.activeElement)).toBe(true);
        expect(await pressed(page)).toEqual(["1 no ticket"]);
        // But a file shows only its own, so the counter of both takes that filter off.
        await counter(page, "1 harness").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        await counter(page, "3 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        await counter(page, "1 no ticket").tap();
        await settled(page, screen.width);
        // A counter chosen and the fold open: the page's own rules hold.
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
        // A long problem, in the place of the first one.
        const cut = await fixedRows(page).first().evaluate((row) => {
          const title = [...row.querySelectorAll<HTMLElement>("span")].find((part) => part.childElementCount === 0 && part.textContent !== "")!;
          title.textContent = "A long problem that says all there is to say about it. ".repeat(8);
          return [...row.querySelectorAll<HTMLElement>("span")].some((part) => getComputedStyle(part).overflow === "hidden" && (part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1));
        });
        expect(cut).toBe(false);
      });
    });

    it("goes back to every open entry when a refresh empties the chosen counter", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await counter(page, "2 queued").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(2);
        await answerWith(page, "none queued");
        await counter(page, "2 open").waitFor();
        expect(await pressed(page)).toEqual(["2 open"]);
        expect(await rowsOf(page).allInnerTexts()).toEqual([expect.stringMatching(/import test/), expect.stringMatching(/staging database/)]);
      });
    });

    it("shows 10 of a long Fixed list, and the rest on a tap", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "many fixed");
        await counter(page, "12 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        await page.getByRole("button", { name: "Show all 12" }).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(12);
      });
    });

    it("tells the files apart only while both have open entries", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "no harness");
        await counter(page, "3 open").waitFor();
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["1 recurring", "1 no ticket", "1 queued", "3 open", "3 fixed"]);
      });
    });

    it("says that none is open, that nothing was learned and that the learnings could not be read", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "none");
        await page.getByText("No open learnings.", { exact: true }).waitFor();
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["3 fixed"]);
        expect(await fixedHead(page).count()).toBe(1);
        await answerWith(page, "empty");
        await expect.poll(() => fixedHead(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        // The sentence alone, with no box left under it.
        expect(await page.getByText("No open learnings.", { exact: true }).isVisible()).toBe(true);
        expect(await page.locator("[data-page-body] [data-page-bleed]").filter({ visible: true }).count()).toBe(0);
        await answerWith(page, "nothing");
        await page.getByText("Nothing has been learned yet. Loops write here when a block has a systemic cause.").filter({ visible: true }).waitFor();
        expect(await stripOf(page).count() + (await fixedHead(page).count())).toBe(0);
        await answerWith(page, "unread");
        await page.getByText("The learnings could not be read.", { exact: true }).waitFor();
      });
    });

    it("draws a strip and four rows in grey while it loads", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await page.goto(`${demo!.origin}${ofProject("/labels")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await answerWith(page, "never");
        await page.locator("[data-bottom-bar]").getByRole("button", { name: /^More/ }).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: /^Learnings/ }).tap();
        const loading = page.getByRole("status").filter({ hasText: "Loading learnings…", visible: true });
        await loading.waitFor();
        expect(await loading.count()).toBe(1);
        // The strip's four, and two lines for each row.
        expect(await loading.locator('[data-slot="skeleton"]').count()).toBe(12);
        expect(await page.locator('[data-page-body] [data-slot="card"]').filter({ visible: true }).count()).toBe(0);
      });
    });
  });
});
