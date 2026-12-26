// @vitest-environment node
/**
 * The phone tests of CI health, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `ci.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage } from "../phone-audit";
import SCREEN from "./ci.screen";
import { moreOf, ofProject } from "./screen";
import { boxOf, browser, demo, onEachScreen, phoneSuite, SCREENS, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("CI health (#1030, #1031, #1032)", () => {
    const CI = ofProject("/ci");
    const place = (page: Page, id: string): Locator => page.locator(`#${id}`);
    const strip = (page: Page): Locator => page.getByRole("list", { name: "CI in numbers" });
    const words = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();

    it("answers on the first screen, without a scroll", async () => {
      await onEachScreen(CI, async (page, width) => {
        const block = page.locator("[data-main-block]");
        expect(await words(block)).toMatch(/^Main is red 5h .*build #88044 doc is on it: exports a month$/);
        expect((await strip(page).getByRole("button").allInnerTexts()).map((text) => text.replace(/\s+/g, " "))).toEqual([
          "1 incident",
          "2 handed off",
          "Retries 6/6",
          "3 parked",
          "10 tests",
          "66 min lost",
        ]);
        const needs = place(page, "ci-needs-you");
        expect(await needs.getByRole("button").count()).toBe(3);
        expect(await words(needs)).toMatch(/^Needs you 3 the CI agents .* infra · reported · 5 reds in 72 h upgrades a plan flake · handed off · #4095 PR #7097 .* pr-specific · handed off · #4097$/);
        // The narrow screen of the suite is a shorter phone; the ticket's picture is the 390 by 844 one.
        if (width === SCREENS[0].width) {
          const { y, height } = await boxOf(needs);
          // What the demo's own bar covers is no part of a phone, so the screen's edge is the measure.
          expect(y + height).toBeLessThanOrEqual(SCREENS[0].height);
          expect(await page.evaluate(() => window.scrollY)).toBe(0);
        }
        // Only a wider screen draws these.
        for (const gone of ["Infra incidents", "open infra incidents", "What it costs", "14 days"]) expect(await page.getByText(gone, { exact: true }).filter({ visible: true }).count(), gone).toBe(0);
      });
    });

    it("opens every field of a case and of an incident, with its buttons under the thumb", async () => {
      await onEachScreen(CI, async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        const labels = () => sheet.locator("dt").allInnerTexts();
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

        await page.locator("[data-main-block] button").tap();
        await still(page);
        expect(await labels()).toEqual(["File", "Kind", "State", "Held by", "Reds", "Reds on main", "Dequeues", "Ticket", "Pull request"]);
        expect(await words(sheet)).toContain("e2e/report.spec.ts");
        for (const name of ["Open ticket #4147", "Open PR #7148"]) expect((await boxOf(sheet.getByRole("link", { name }))).height, name).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });

        await place(page, "ci-needs-you").getByRole("button").first().tap();
        await still(page);
        expect(await labels()).toEqual(["Kind", "State", "Reported", "Held by", "Reds", "Reds on main", "Dequeues", "Ticket"]);
        expect(await words(sheet)).toContain("not filed");
        expect(await sheet.getByRole("link").count()).toBe(0);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
      });
    });

    it("jumps from a counter to its section", async () => {
      await onEachScreen(CI, async (page) => {
        for (const [counter, id] of [
          ["1 incident", "ci-needs-you"],
          ["2 handed off", "ci-needs-you"],
        ] as const) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await strip(page).getByRole("button", { name: counter }).tap();
          expect(await place(page, id).evaluate((element) => element === document.activeElement), counter).toBe(true);
          const { y } = await boxOf(place(page, id));
          expect(y, counter).toBeGreaterThanOrEqual(0);
          expect(y, counter).toBeLessThan(page.viewportSize()!.height);
        }
      });
    });

    it("shows each repository's main on the picker, and its own top", async () => {
      await onEachScreen(CI, async (page) => {
        const picker = page.getByRole("group", { name: "Show the CI of" }).filter({ visible: true });
        expect(await picker.getByRole("button").evaluateAll((all) => all.map((button) => button.textContent))).toEqual(["api, main red", "web, main green", "docs"]);
        await picker.getByRole("button", { name: /^web/ }).tap();
        const block = page.locator("[data-main-block]");
        await expect.poll(() => words(block), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Main is green 1d 7h .*build #2214 Nothing needs you\.$/);
        // Not a control: there is no case to open.
        expect(await block.getByRole("button").count()).toBe(0);
        expect(await strip(page).count()).toBe(0);
        expect(await place(page, "ci-needs-you").count()).toBe(0);
        // Its doctors are not known here, so the last fold is the retries alone.
        expect(await foldHead(page, "The doctors").count()).toBe(0);
        const retries = foldHead(page, "Retries");
        const said = (await words(retries)).replace(/^Retries /, "");
        await retries.tap();
        expect(await words(foldOf(page, "Retries"))).toBe(`Retries ${said} ${said}`);
        await forgetFolds(page);
      });
    });

    type FoldTitle = "Tests" | "Parked tickets" | "Cost" | "History" | "The doctors" | "Retries";
    const foldOf = (page: Page, title: FoldTitle): Locator => page.locator('[data-slot="fold"]').filter({ has: foldHead(page, title) });
    // The strip has a button that starts with "Retries" too, and it has no state to tell.
    const foldHead = (page: Page, title: FoldTitle): Locator => page.locator("button[aria-expanded]").and(page.getByRole("button", { name: new RegExp(`^${title} `) }));
    const foldRows = (page: Page, title: FoldTitle): Locator => foldOf(page, title).locator('button[data-slot="record-row"]');
    /** The next screen loads the same tab, which remembers how a fold was left. */
    const forgetFolds = (page: Page): Promise<void> => page.evaluate(() => sessionStorage.clear());
    const hideDemoBar = (page: Page) => page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

    it("folds the lists, the cost and the doctors, and opens each from its counter", async () => {
      await onEachScreen(CI, async (page) => {
        expect(await words(foldHead(page, "Tests"))).toBe("Tests 10 6 flake, 2 regression, 2 pr-specific");
        expect(await words(foldHead(page, "Parked tickets"))).toBe("Parked tickets 3 1 fixing, 1 handed off");
        for (const [counter, title, rows] of [["10 tests", "Tests", 8], ["3 parked", "Parked tickets", 3], ["66 min lost", "Cost", 0], ["Retries 6/6", "The doctors", 0]] as const) {
          const head = foldHead(page, title);
          expect(await head.getAttribute("aria-expanded"), title).toBe("false");
          await page.evaluate(() => window.scrollTo(0, 0));
          await strip(page).getByRole("button", { name: counter }).tap();
          expect(await head.getAttribute("aria-expanded"), title).toBe("true");
          expect(await head.evaluate((element) => element === document.activeElement), title).toBe(true);
          const { y } = await boxOf(head);
          expect(y, title).toBeGreaterThanOrEqual(0);
          expect(y, title).toBeLessThan(page.viewportSize()!.height);
          expect(await foldRows(page, title).count(), title).toBe(rows);
        }
        expect(await page.locator("table").filter({ visible: true }).count()).toBe(0);
        // All open, the page has no fault either.
        expect(await page.evaluate(auditPage)).toEqual([]);
        expect(await foldRows(page, "Parked tickets").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()))).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^#4138 wake when the test check is green on main fixing · doc · unparked 2 times$/),
            expect.stringMatching(/^#4096 .* confirmed · never unparked$/),
          ]),
        );
        await forgetFolds(page);
      });
    });

    it("shows every test on demand, narrows them by kind, and gives the focus back to the row that opened a case", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "Tests").tap();
        const rows = foldRows(page, "Tests");
        // Short enough to read: no search.
        expect(await page.getByRole("searchbox", { name: "Search flakes" }).filter({ visible: true }).count()).toBe(0);
        await page.getByRole("button", { name: "Show all 10" }).tap();
        expect(await rows.count()).toBe(10);
        const red = rows.filter({ hasText: "took main down" });
        expect(await red.count()).toBe(2);

        const filter = page.getByRole("button", { name: /^Filter/ }).filter({ visible: true });
        await filter.tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.getByRole("radio", { name: /^regression/ }).tap();
        await sheet.getByRole("button", { name: "Show 2" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await rows.count()).toBe(2);
        expect(await filter.getAttribute("aria-label")).toBe("Filter, 1 active");

        await filter.tap();
        await still(page);
        await sheet.getByRole("button", { name: "Clear" }).tap();
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await rows.count()).toBe(10);

        // Handed off, so "Needs you" has a row for it too.
        const plan = rows.filter({ hasText: "upgrades a plan" });
        await plan.tap();
        await still(page);
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(expect.arrayContaining(["Reds", "Reds on main", "Dequeues"]));
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await plan.evaluate((element) => element === document.activeElement)).toBe(true);
        await forgetFolds(page);
      });
    });

    it("searches a long list, and says when no case matches, with a way back", async () => {
      await onEachScreen(CI, async (page) => {
        await answerWith(page, "long");
        const head = page.getByRole("button", { name: /^Tests 20/ });
        await head.waitFor();
        await head.tap();
        const search = page.getByRole("searchbox", { name: "Search flakes" }).filter({ visible: true });
        await search.fill("upgrades a plan");
        expect(await foldRows(page, "Tests").count()).toBe(2);
        await search.fill("no such test");
        await page.getByText("No case matches.").filter({ visible: true }).waitFor();
        expect(await page.evaluate(auditPage)).toEqual([]);
        // The search is kept while its fold is closed.
        await head.tap();
        await head.tap();
        expect(await search.inputValue()).toBe("no such test");
        await page.getByRole("button", { name: "Clear", exact: true }).tap();
        expect(await search.inputValue()).toBe("");
        expect(await foldRows(page, "Tests").count()).toBe(8);
        await forgetFolds(page);
      });
    });

    /** Puts `answer` in the place of the full dashboard's, which the demo gives inside the page. */
    async function answerWith(page: Page, answer: "unreadable" | "parked" | "long" | "never"): Promise<void> {
      await page.evaluate(
        ({ how, url }) => {
          const real = window.fetch;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const asked = new URL(input instanceof Request ? input.url : String(input), location.href);
            if (asked.pathname !== url) return real(input, init);
            if (how === "never") return new Promise<Response>(() => {});
            const full = await (await real(input, init)).json();
            // With no case left, the parked ticket stands for itself.
            if (how === "parked") return Response.json({ ...full, ciHealth: { ...full.ciHealth, view: { ...full.ciHealth.view, cases: [] } } });
            if (how === "long") {
              const { cases } = full.ciHealth.view;
              const twice = [...cases, ...cases.map((entry: { key: string }) => ({ ...entry, key: `${entry.key} again` }))];
              return Response.json({ ...full, ciHealth: { ...full.ciHealth, view: { ...full.ciHealth.view, cases: twice } } });
            }
            return Response.json({ ...full, ciHealth: { readAt: full.ciHealth.readAt, view: null, problem: "could not read /w/doc/.git" } });
          }) as typeof window.fetch;
        },
        { how: answer, url: `/api/p/${SHOWCASE_ID}/dashboard` },
      );
    }

    it("opens a parked ticket with its reason and every unpark", async () => {
      await onEachScreen(CI, async (page) => {
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await answerWith(page, "parked");
        const row = place(page, "ci-needs-you").getByRole("button", { name: /^out of budget: a person's now/ });
        await row.tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["Waits for", "State", "Held by", "Unparked"]);
        expect(await words(sheet)).toMatch(/Parked ticket #4097 .*out of budget: a person's now .*\d{4}.* the deploy step never ran/);
        expect((await boxOf(sheet.getByRole("link", { name: "Open ticket #4097" }))).height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(auditPage)).toEqual([]);
        // The next screen loads the same address, and an open sheet outlives that.
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
      });
    });

    it("says CI health is unknown and why when the store cannot be read, with no counters and no list", async () => {
      await onEachScreen(CI, async (page) => {
        await answerWith(page, "unreadable");
        // The next poll brings it.
        await page.getByText("CI health is unknown", { exact: true }).waitFor();
        expect(await words(page.locator("[data-main-block]"))).toMatch(/^CI health is unknown .*could not read \/w\/doc\/\.git$/);
        expect(await strip(page).count()).toBe(0);
        expect(await place(page, "ci-needs-you").count()).toBe(0);
        expect(await page.locator('[data-slot="fold"]').count()).toBe(1);
        await foldHead(page, "The doctors").waitFor();
        expect(await words(foldHead(page, "The doctors"))).toBe("The doctors 1 doc: exports a month");
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
      });
    });

    it("draws placeholders for the block and the counters while it loads, and promises no list", async () => {
      await onEachScreen(ofProject("/labels"), async (page) => {
        await answerWith(page, "never");
        await moreOf(page).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: /^CI health/ }).tap();
        const loading = page.getByRole("status").filter({ hasText: "Loading CI health…", visible: true });
        await loading.waitFor();
        expect(await loading.locator('[data-slot="skeleton"]').count()).toBeGreaterThanOrEqual(4);
        expect(await page.locator("[data-page-body]").getByText("Needs you").count()).toBe(0);
        for (const title of ["Cost", "History", "The doctors"]) expect(await page.getByText(title, { exact: true }).filter({ visible: true }).count(), title).toBe(1);
      });
    });

    it("closes the cost, the history and the doctors to a line each, and opens them to all the cards say", async () => {
      await onEachScreen(CI, async (page) => {
        for (const [title, line] of [
          ["Cost", "Cost 66 min lost, 11.5 min CI wait"],
          ["History", "History 55 flake reds in 14 days, 1 revert abandoned"],
          ["The doctors", "The doctors 1 doc: exports a month"],
        ] as const) {
          const head = foldHead(page, title);
          expect(await head.getAttribute("aria-expanded"), title).toBe("false");
          expect(await words(head)).toBe(line);
          await head.tap();
        }
        const cost = await words(foldOf(page, "Cost"));
        for (const said of ["CI time lost · 24h 66 min estimated lost to 6 known-flake reds in 24 h", "Loops waiting on CI 11.5 min", "Waiting on the queue", "1 worktree could not be read"]) expect(cost).toContain(said);
        const history = await words(foldOf(page, "History"));
        for (const said of ["Known-flake reds", "Tickets parked on a flake", "55 Reds · 14 d", "Parked · worst day", "Reds · today"]) expect(history).toContain(said);
        const doctors = await words(foldOf(page, "The doctors"));
        expect(doctors).toMatch(/doc \w+ regression · e2e\/report\.spec\.ts > exports a month 6 of 6 retries spent today$/);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await forgetFolds(page);
      });
    });

    it("reads any day of the chart by a touch, a slide or a key, and lets a swipe up scroll the page", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "History").tap();
        const chart = page.getByRole("slider", { name: "Day of the chart" });
        await chart.scrollIntoViewIfNeeded();
        const line = page.locator("[data-trend-day]");
        const day = async (): Promise<number> => {
          // The line over the plot and what a screen reader hears are one text.
          expect(await line.innerText()).toBe(await chart.getAttribute("aria-valuetext"));
          expect(await line.innerText()).toMatch(/^\w{3} \d+ \w{3}: \d+ known-flake reds?, \d+ parked$/);
          return Number(await chart.getAttribute("aria-valuenow"));
        };
        expect(await day()).toBe(13);
        const today = await line.innerText();
        const { x, y, width, height } = await boxOf(chart);
        // The whole width of the page but its gutters.
        expect(width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 32);
        const column = (index: number) => x + ((index + 0.5) * width) / 14;
        await page.touchscreen.tap(column(5), y + 10);
        expect(await day()).toBe(5);
        expect(await line.innerText()).not.toBe(today);
        await page.touchscreen.tap(x + 1, y + height / 2);
        expect(await day()).toBe(0);

        const cdp = await page.context().newCDPSession(page);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
        const middle = y + height / 2;
        await touch("touchStart", [{ x: column(3), y: middle }]);
        for (const index of [4, 6, 8, 9]) await touch("touchMove", [{ x: column(index), y: middle }]);
        await touch("touchEnd", []);
        await expect.poll(day).toBe(9);

        // The swipe is the page's: it scrolls, and the day stays the one picked before.
        const top = await page.evaluate(() => window.scrollY);
        await touch("touchStart", [{ x: column(2), y: middle }]);
        for (const step of [20, 50, 90, 130]) await touch("touchMove", [{ x: column(2), y: middle + step }]);
        await touch("touchEnd", []);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(top);
        await expect.poll(day).toBe(9);

        await chart.focus();
        for (const [key, index] of [["ArrowLeft", 8], ["ArrowRight", 9], ["Home", 0], ["ArrowLeft", 0], ["End", 13], ["ArrowRight", 13]] as const) {
          await page.keyboard.press(key);
          expect(await day(), key).toBe(index);
        }
        await forgetFolds(page);
      });
    });

    it("opens a revert with its whole commit and a button for each of its links", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "History").tap();
        const rows = foldRows(page, "History");
        expect(await rows.evaluateAll((all) => all.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()))).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^[0-9a-f]{7} open #4147 · forward fix #4148$/),
            expect.stringMatching(/^[0-9a-f]{7} merged #4091$/),
            expect.stringMatching(/^[0-9a-f]{7} abandoned #4071 · forward fix #4072$/),
          ]),
        );
        await rows.filter({ hasText: "#4147" }).tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["Commit", "State", "Answers", "Ticket", "Pull request", "Forward fix"]);
        expect(await words(sheet)).toMatch(/Commit [0-9a-f]{40} State open/);
        for (const name of ["Open ticket #4147", "Open PR #7148", "Open forward fix #4148"]) expect((await boxOf(sheet.getByRole("link", { name }))).height, name).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        await forgetFolds(page);
      });
    });

    it("leaves a desktop as it was: the tiles, the incidents in their card, and no phone piece", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${CI}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        for (const text of ["Infra incidents", "open infra incidents", "1 incident · 10 tests · 3 parked"]) expect(await page.getByText(text, { exact: true }).isVisible(), text).toBe(true);
        for (const piece of [page.locator("[data-main-block]"), strip(page), place(page, "ci-needs-you"), foldHead(page, "Tests"), foldHead(page, "Parked tickets"), foldHead(page, "Cost"), page.getByText("6 of 6 retries spent today")]) expect(await piece.isVisible()).toBe(false);
        for (const card of ["What it costs", "History", "The doctors"]) expect(await page.getByText(card, { exact: true }).filter({ visible: true }).count(), card).toBe(1);
        // The chart keeps the box a hover opens.
        const column = page.locator('[aria-label$=" parked"][tabindex="0"]').filter({ visible: true }).nth(5);
        await column.hover();
        expect(await column.getByText(/^\d+ known-flake reds?$/).isVisible()).toBe(true);
      } finally {
        await context.close();
      }
    });
  });
});
