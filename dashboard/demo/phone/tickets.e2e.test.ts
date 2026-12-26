// @vitest-environment node
/**
 * The phone tests of a ticket and a pull request, each at its own address, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `tickets.screen.ts`.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { FrontierRead } from "../../contracts";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import { ofProject } from "./screen";
import { demo, phone, phoneSuite, SCREENS, still, stillPhone } from "./suite";
import SCREEN from "./tickets.screen";

phoneSuite(SCREEN, () => {
  describe("the address of a ticket and of a pull request (#862)", () => {
    const AGENTS = ofProject("/");
    const LOOP = `/p/${SHOWCASE_ID}/loops/${SHOWCASE_ROSTER[0]!.name}`;
    const DESKTOP = { width: 1600, height: 900 };
    let context: BrowserContext;
    let page: Page;
    let crashes: string[];
    let known: { ticket: { number: number; title: string }; pull: { number: number; title: string } };

    const sheet = () => page.locator("[data-panel-sheet]");
    const query = (): string => new URL(page.url()).search;

    async function open(path: string, screen: { width: number; height: number }): Promise<void> {
      await page.setViewportSize(screen);
      await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
    }

    beforeEach(async () => {
      context = await phone();
      page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      crashes = [];
      page.on("pageerror", (error) => crashes.push(error.message));
      await open(AGENTS, SCREENS[0]);
      known ??= await page.evaluate(async (project) => {
        const read = (await (await fetch(`/api/p/${project}/frontier`)).json()) as FrontierRead;
        const { number, title } = read.view!.tree.flatMap(({ roots }) => roots).find((node) => node.state !== "done")!;
        const pull = read.pulls![0]!;
        return { ticket: { number, title }, pull: { number: pull.number, title: pull.title } };
      }, SHOWCASE_ID);
    });
    afterEach(async () => {
      await context.close();
    });

    it("puts its tab in front of the desktop's panel, and closing the tab takes the query off", async () => {
      const panel = page.getByRole("complementary", { name: "Side panel" });
      for (const kind of ["pull", "ticket"] as const) {
        await open(`${LOOP}?${kind}=${known[kind].number}`, DESKTOP);
        await panel.getByRole("heading", { name: known[kind].title }).waitFor();
        expect(await panel.locator('[role="tab"][aria-selected="true"]').first().textContent()).toContain(String(known[kind].number));
        expect(await sheet().count()).toBe(0);
        expect(query()).toBe(`?${kind}=${known[kind].number}`);
      }
      await panel.locator('[role="tab"][aria-selected="true"]').first().press("Delete");
      await expect.poll(query, { timeout: RENDER_TIMEOUT_MS }).toBe("");
      expect(new URL(page.url()).pathname).toBe(LOOP);
      expect(crashes).toEqual([]);
    });

    it.each(["pull", "ticket"] as const)("opens a %s as a full-screen sheet on a phone, and Close returns to the page", async (kind) => {
      await open(`${LOOP}?${kind}=${known[kind].number}`, SCREENS[0]);
      await sheet().getByRole("heading", { name: known[kind].title }).waitFor();
      // The whole detail, not its first frame: the sheet is outside #root, which `rendered` watches.
      await sheet().locator('[data-slot="skeleton"]').first().waitFor({ state: "detached" });
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        // Polled: the sheet slides in.
        await expect
          .poll(() => sheet().evaluate((element) => {
            const { left, right, top, bottom } = element.getBoundingClientRect();
            // Down to the demo's own banner, which keeps the foot of the screen under every sheet.
            const foot = document.querySelector(".demo-banner")!.getBoundingClientRect().top;
            return { left, right, top, toTheFoot: bottom >= foot, page: document.documentElement.scrollWidth };
          }), { timeout: RENDER_TIMEOUT_MS })
          .toEqual({ left: 0, right: screen.width, top: 0, toTheFoot: true, page: screen.width });
        const faults = (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${screen.width}px: ${rule}: ${element} (${detail})`);
        expect(faults, faults.join("\n")).toEqual([]);
      }
      await sheet().getByRole("button", { name: "Close" }).click();
      await sheet().waitFor({ state: "detached" });
      expect(query()).toBe("");
      expect(new URL(page.url()).pathname).toBe(LOOP);
      expect(crashes).toEqual([]);
    });

    it("opens from a triage unit tapped on the Agents page; Back closes it, and Close leaves nothing for Back to undo", async () => {
      const triage = page.locator('[data-support-fold="triage"]');
      await triage.getByRole("button", { name: /^Triage/ }).tap();
      const number = triage.locator('[data-slot="record-row"]').first();
      const before = await page.evaluate(() => history.length);
      // Clear of the bottom bar, or the tap itself would scroll the page.
      await number.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      const at = await page.evaluate(() => window.scrollY);
      const named = `?ticket=${/^#(\d+)/.exec(await number.innerText())![1]}`;

      await number.tap();
      await sheet().waitFor();
      expect(query()).toBe(named);
      await page.goBack();
      await sheet().waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(AGENTS);
      expect(query()).toBe("");
      await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: RENDER_TIMEOUT_MS }).toBe(at);
      // Focus is back on the row, not at the top of the page.
      await expect.poll(() => number.evaluate((element) => element === document.activeElement), { timeout: RENDER_TIMEOUT_MS }).toBe(true);

      await number.tap();
      await sheet().waitFor();
      await sheet().getByRole("button", { name: "Close" }).click();
      await sheet().waitFor({ state: "detached" });
      expect(query()).toBe("");
      // One entry was added and it is ahead, not behind: Close went back over it.
      expect(await page.evaluate(() => history.length)).toBe(before + 1);
      expect(await page.evaluate(() => (window as Window & { navigation?: { canGoForward: boolean } }).navigation?.canGoForward)).toBe(true);
      expect(crashes).toEqual([]);
    });

    it("goes with the panel, and leaves no sheet over the page, when the panel loses its room", async () => {
      await open(`${AGENTS}?ticket=${known.ticket.number}`, DESKTOP);
      const panel = page.getByRole("complementary", { name: "Side panel" });
      await panel.waitFor();
      await page.setViewportSize({ width: 1000, height: 900 });
      await panel.waitFor({ state: "detached" });
      await expect.poll(query, { timeout: RENDER_TIMEOUT_MS }).toBe("");
      expect(await sheet().count()).toBe(0);
      expect(crashes).toEqual([]);
    });

    it("survives the landing redirect", async () => {
      // `/` opens the project used last, which the page before this one made kitchen-sink.
      await page.goto(`${demo!.origin}/backlog?ticket=${known.ticket.number}`);
      await sheet().getByRole("heading", { name: known.ticket.title }).waitFor();
      expect(new URL(page.url()).pathname).toBe(ofProject("/backlog"));
    });

    it.each([SCREENS[0], DESKTOP])("opens the page at $width px whatever the number is", async (screen) => {
      for (const bad of ["?ticket=abc", "?pull=0"]) {
        await open(`${AGENTS}${bad}`, screen);
        // A phone draws no number before a fold is opened, so its rows say that the page is there.
        await page.locator("main").locator(screen === DESKTOP ? 'a:text-matches("^#[0-9]+$")' : '[data-record^="agent:"]').first().waitFor();
        expect(await sheet().count()).toBe(0);
        expect(await page.getByRole("complementary", { name: "Side panel" }).count()).toBe(0);
      }
      // Well formed, but no ticket of the project: its tab opens, and says it could not be read.
      for (const unknown of ["?ticket=999999", "?pull=999999"]) {
        await open(`${AGENTS}${unknown}`, screen);
        // Exact: a phone's bar has the number too.
        await page.getByRole("heading", { name: "#999999", exact: true }).waitFor();
      }
      expect(crashes).toEqual([]);
    });
  });

  describe("the ticket and the pull request on a phone (#1015, #1016, #1018)", () => {
    const sheetOf = (page: Page): Locator => page.locator("[data-panel-sheet]");

    /** The ticket or pull request `query` names over `screen`, at rest, without the demo's own bar, which no phone has. */
    const onTicket = (number: number, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> => onSheet(`ticket=${number}`, screen, check);
    const onPull = (number: number, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> => onSheet(`pull=${number}`, screen, check);

    async function onSheet(query: string, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${ofProject(`/backlog?${query}`)}`);
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await sheetOf(page).waitFor();
        await still(page);
        await check(page, sheetOf(page));
      } finally {
        await context.close();
      }
    }

    const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
    /** Whether all of it is in sight: above the action bar, with nothing scrolled. */
    const onFirstScreen = async (sheet: Locator, part: Locator): Promise<boolean> => {
      const box = await boxOf(part);
      return box.y >= 48 && box.y + box.height <= (await boxOf(sheet.locator("[data-open-bar]"))).y;
    };
    const said = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();

    it.each(SCREENS)("says who acts next in the Backlog's words, under one bar with no ring on Close, at $width px", async (screen) => {
      await onTicket(4094, screen, async (page, sheet) => {
        const line = sheet.getByText(/^You decide, then take/);
        const words = await said(line);
        expect(words).toMatch(/waits on a person applying migrations\/0042_audit_log\.sql$/);
        expect(await onFirstScreen(sheet, line)).toBe(true);
        // Behind the sheet the Backlog says the same, chip and all.
        const backlog = (await page.locator("main").evaluate((main) => main.textContent ?? "")).replace(/\s+/g, " ");
        expect(backlog).toContain(words.replace(/^You /, ""));

        const buttons = sheet.getByRole("button");
        expect(await buttons.nth(0).getAttribute("aria-label")).toBe("Refresh");
        expect(await said(buttons.nth(1))).toBe("Close");
        for (const index of [0, 1]) {
          const box = await boxOf(buttons.nth(index));
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.y + box.height).toBeLessThanOrEqual(48);
        }
        expect(await sheet.evaluate((element) => element === document.activeElement)).toBe(true);
      });
    });

    it("shows its pull request, its description and the latest comment, and the earlier ones after one tap", async () => {
      await onTicket(4102, SCREENS[0], async (_page, sheet) => {
        expect(await said(sheet.locator('[data-slot="record-row"]'))).toMatch(/^Remember the table's column widths .*#7102 · Open · a check failed$/);
        await sheet.getByText("A person can drag a column's edge", { exact: false }).waitFor();
        const comments = sheet.locator("article");
        expect(await comments.count()).toBe(1);
        expect(await said(comments)).toContain("CI is red on PR #7102");
        const more = sheet.getByRole("button", { name: "Show 3 earlier comments" });
        expect((await boxOf(more)).height).toBeGreaterThanOrEqual(44);
        await more.tap();
        await expect.poll(() => comments.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        // Still the latest first, then the ones before it from the newest down.
        expect(await said(comments.first())).toContain("CI is red on PR #7102");
        await sheet.getByRole("button", { name: "Hide earlier comments" }).tap();
        await expect.poll(() => comments.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
      });
    });

    it("keeps Details closed, with every fact of the desktop's rows in it", async () => {
      await onTicket(4102, SCREENS[0], async (page, sheet) => {
        const details = sheet.getByRole("button", { name: /^Details/ });
        expect(await details.getAttribute("aria-expanded")).toBe("false");
        expect(await said(details)).toBe("Details 4 labels · example-bot");
        await details.tap();
        const facts = sheet.locator("dl");
        await facts.waitFor();
        // Closed again the next time it opens, whatever was left open.
        const again = async (): Promise<void> => {
          await sheet.getByRole("button", { name: "Close" }).tap();
          await sheet.waitFor({ state: "detached" });
          await page.goto(`${demo!.origin}${ofProject("/backlog?ticket=4102")}`);
          await sheet.getByRole("button", { name: /^Details 4 labels/ }).waitFor();
          expect(await details.getAttribute("aria-expanded")).toBe("false");
        };
        expect(await facts.locator("dt").allInnerTexts()).toEqual(["Repository", "Agent", "Why", "Status", "Labels", "Assignees", "Author"]);
        const text = await said(facts);
        for (const fact of ["api", "bo", "In flight", "enhancement", "repo:api", "ready-for-agent", "bo-wip", "example-bot", "example-noor"]) expect(text).toContain(fact);
        await again();
      });
    });

    it.each(SCREENS)("keeps the way to the pull request and to the tracker in view while it scrolls, at $width px", async (screen) => {
      await onTicket(4102, screen, async (page, sheet) => {
        const bar = sheet.locator("[data-open-bar]");
        const at = await boxOf(bar);
        expect(at.y + at.height).toBe(screen.height);
        const out = bar.getByRole("link", { name: "Open on GitHub" });
        expect(await out.getAttribute("href")).toMatch(/\/issues\/4102$/);
        const pull = bar.getByRole("button", { name: "Pull #7102" });
        for (const target of [out, pull]) expect((await boxOf(target)).height).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Show 3 earlier comments" }).tap();
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        const author = sheet.locator("dt", { hasText: "Author" });
        await author.scrollIntoViewIfNeeded();
        expect(await onFirstScreen(sheet, author)).toBe(true);
        expect(await sheet.locator("[data-scroll-restoration-id]").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        expect(await boxOf(bar)).toEqual(at);

        await pull.tap();
        await sheet.getByRole("heading", { name: "Pull request #7102" }).waitFor();
        expect(new URL(page.url()).search).toContain("pull=7102");
        // And back again, from the pull request's own bar.
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Ticket #4102" }).tap();
        await sheet.getByRole("heading", { name: "Ticket #4102" }).waitFor();
      });
    });

    it.each(SCREENS)("says what the backlog knows when the full read is refused, on the first screen, at $width px", async (screen) => {
      await onTicket(4097, screen, async (_page, sheet) => {
        const notice = sheet.getByText(/^The ticket could not be read in full:/);
        for (const part of [sheet.getByText(/^You park ran out/), sheet.locator('[data-slot="record-row"]'), notice, sheet.getByRole("button", { name: "Try again" })]) {
          await part.waitFor();
          expect(await onFirstScreen(sheet, part)).toBe(true);
        }
        expect(await notice.count()).toBe(1);
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        await sheet.locator("dl").waitFor();
        expect(await said(sheet)).not.toMatch(/Unknown|Not read/);
      });
    });

    it("opens the ticket that blocks one from its number", async () => {
      await onTicket(4123, SCREENS[0], async (_page, sheet) => {
        await sheet.getByText("Blocked by").waitFor();
        await sheet.getByRole("button", { name: "#4120", exact: true }).tap();
        await sheet.getByRole("heading", { name: "Ticket #4120" }).waitFor();
      });
    });

    it("says how long ago a closed ticket ended, and names nobody to act", async () => {
      await onTicket(4099, SCREENS[0], async (_page, sheet) => {
        await sheet.getByText("Done 1h ago", { exact: true }).waitFor();
        expect(await sheet.getByText(/^(You|Waiting|Unclaimed)\b/).count()).toBe(0);
      });
    });

    it("lines the parent spec up with the other details", async () => {
      await onTicket(4120, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        const spec = sheet.locator("dl").getByRole("button", { name: /^#4144 / });
        await spec.waitFor();
        expect((await boxOf(spec)).x).toBe((await boxOf(sheet.locator("dt").first())).x);
      });
    });

    it("keeps a pull request's tab when the phone is turned on its side", async () => {
      await onTicket(4102, SCREENS[0], async (page, sheet) => {
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Pull #7102" }).tap();
        const code = sheet.getByRole("tab", { name: /^Code/ });
        await code.tap();
        await page.setViewportSize({ width: 844, height: 390 });
        await sheet.locator("[data-open-bar]").waitFor({ state: "detached" });
        expect(await code.getAttribute("aria-selected")).toBe("true");
      });
    });

    /** The rows of "In the way", in the order drawn. */
    const wayOf = (sheet: Locator): Locator => sheet.locator("[data-in-the-way] > li");
    /** Waits for the full read, which alone knows the reviewer's name or the merge state. */
    const wayIs = async (sheet: Locator, rows: readonly (string | RegExp)[]): Promise<void> => {
      for (const row of rows) await wayOf(sheet).filter({ hasText: row }).waitFor();
      expect(await wayOf(sheet).count()).toBe(rows.length);
    };
    /** Whether it is in sight between the tabs, which stay, and the action bar. */
    const underTabs = async (sheet: Locator, part: Locator): Promise<boolean> => {
      const box = await boxOf(part);
      const tabs = await boxOf(sheet.getByRole("tablist"));
      return box.y >= tabs.y + tabs.height && box.y + box.height <= (await boxOf(sheet.locator("[data-open-bar]"))).y;
    };

    it.each(SCREENS)("lists what is in a pull request's way, in order, on the first screen, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        const reasons = ["2 checks failed", "Changes requested · example-noor", "1 check running"];
        await wayIs(sheet, reasons);
        expect(await wayOf(sheet).allInnerTexts()).toEqual(reasons);
        for (const row of await wayOf(sheet).all()) {
          expect(await onFirstScreen(sheet, row)).toBe(true);
          expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        }
        for (const tab of await sheet.getByRole("tab").all()) expect((await boxOf(tab)).height).toBeGreaterThanOrEqual(44);
        // The state, who wrote it, how old it is and its size, on one line.
        expect(await said(sheet.locator("h2 + p").first())).toMatch(/^Open · example-bot · \d+m · \+\d+ −\d+$/);
      });
    });

    it.each([
      [7103, "In the merge queue"],
      [7099, "Merged 1h ago"],
    ] as const)("says in one row where pull request %i stands", async (number, words) => {
      await onPull(number, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).waitFor();
        await wayIs(sheet, [words]);
        expect(await onFirstScreen(sheet, wayOf(sheet))).toBe(true);
        expect(await wayOf(sheet).getByRole("button").count()).toBe(0);
      });
    });

    it("lists a conflict before the draft and the review it waits for", async () => {
      await onPull(7107, SCREENS[0], async (_page, sheet) => {
        const reasons = ["Has conflicts with main", "Draft", "Waits for a review"];
        await wayIs(sheet, reasons);
        expect(await wayOf(sheet).allInnerTexts()).toEqual(reasons);
      });
    });

    it.each(SCREENS)("goes from a reason to its checks and to the comments, and opens them, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await wayIs(sheet, ["2 checks failed", "Changes requested · example-noor", "1 check running"]);
        const checks = sheet.getByRole("button", { name: /^Checks/ });
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        const under = await page.evaluate(() => window.scrollY);
        for (const [fold, reason, first] of [
          [checks, /^2 checks failed/, sheet.locator("[data-checks] > li").first()],
          [comments, /^Changes requested/, sheet.locator("article header").first()],
        ] as const) {
          // Closed by hand first: the tap has to open it, not only go there.
          await fold.tap();
          expect(await fold.getAttribute("aria-expanded")).toBe("false");
          await sheet.getByRole("button", { name: reason }).tap();
          expect(await fold.getAttribute("aria-expanded")).toBe("true");
          expect(await underTabs(sheet, fold)).toBe(true);
          expect(await underTabs(sheet, first)).toBe(true);
        }
        // The sheet scrolled, and the page behind it did not.
        expect(await page.evaluate(() => window.scrollY)).toBe(under);
      });
    });

    it.each(SCREENS)("opens the comments of a pull request asked to change on the latest, then a row for each thread, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        const rows = sheet.locator("[data-threads] > li");
        await rows.first().waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("true");
        expect(await said(comments)).toMatch(/^Comments 6 example-bot · \d+m$/);
        const articles = sheet.locator("article");
        expect(await articles.count()).toBe(1);
        expect(await said(articles)).toContain("has this pull request now");
        expect(await Promise.all((await rows.all()).map(said))).toEqual([
          expect.stringMatching(/^column-widths\.ts:\d+ 1 reply example-noor: setItem throws when the storage is full/),
          expect.stringMatching(/^table\.tsx:\d+ No replies example-noor: The print page used/),
          expect.stringMatching(/^table\.test\.ts:47 2 replies Outdated · example-noor: Nothing waits for the save/),
        ]);
        for (const row of await rows.getByRole("button").all()) expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);

        await sheet.getByRole("button", { name: "Show 2 earlier comments" }).tap();
        await expect.poll(() => articles.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        // Newest first, the verdict beside a name that is whole.
        const review = articles.nth(1);
        expect(await said(review.locator("header"))).toMatch(/^EX example-noor Changes requested \d+m$/i);
        expect(await review.getByText("example-noor", { exact: true }).evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
        const links = await articles.getByRole("link", { name: "Open on GitHub" }).evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(new Set(links).size).toBe(3);
        for (const link of links) expect(link).toMatch(/\/pull\/7102#/);
      });
    });

    /** What in the threads has to be dragged sideways to be read. */
    const draggable = (sheet: Locator): Promise<string[]> =>
      sheet.locator("[data-threads]").evaluate((list) =>
        [list, ...list.querySelectorAll("*")].filter((part) => part.scrollWidth > part.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(part).overflowX)).map((part) => part.outerHTML.slice(0, 120)),
      );

    it.each(SCREENS)("opens a review thread in place, with its folder, wrapped lines and replies, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        const rows = sheet.locator("[data-threads] > li");
        await rows.first().waitFor();
        for (const [index, replies, line] of [
          [0, 1, "store.setItem("],
          [1, 0, "columns.map(() => COLUMN_WIDTH"],
          [2, 2, "const again = await table.reload();"],
        ] as const) {
          const row = rows.nth(index);
          const button = row.getByRole("button").first();
          expect(await button.getAttribute("aria-expanded")).toBe("false");
          await button.tap();
          expect(await button.getAttribute("aria-expanded")).toBe("true");
          expect(await row.locator("article").count()).toBe(1 + replies);
          await row.getByText("web/", { exact: true }).waitFor();
          expect(await row.locator("pre").innerText()).toContain(line);
          expect(await row.getByRole("link", { name: "Open on GitHub" }).count()).toBe(1 + replies);
        }
        // No second sheet, and nothing in them to drag sideways.
        expect(await page.locator('[data-slot="sheet-content"], [data-slot="dialog-content"]').count()).toBe(1);
        expect(await draggable(sheet)).toEqual([]);
      });
    });

    it("wraps the code and the table in a thread's reply too", async () => {
      await onPull(7103, SCREENS[1], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Comments/ }).tap();
        await sheet.locator("[data-threads] button").first().tap();
        await sheet.locator("[data-threads] article pre").getByText("Command palette").waitFor();
        // And a table with a cell longer than the screen.
        await sheet.locator("[data-threads] article table").getByText(/command-palette-dialog/).waitFor();
        expect(await draggable(sheet)).toEqual([]);
      });
    });

    it.each([
      [7103, /^Comments 3 example-reviewer · \d+m$/],
      [7099, /^Comments 2 example-sam · 1h$/],
    ] as const)("keeps the comments of pull request %i closed to one line", async (number, line) => {
      await onPull(number, SCREENS[0], async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        await comments.waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("false");
        expect(await said(comments)).toMatch(line);
        expect(await sheet.locator("article").count()).toBe(0);
      });
    });

    it.each(SCREENS)("opens the comments to say that the review comments could not be read, at $width px", async (screen) => {
      await onPull(7107, screen, async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        await comments.waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("true");
        await sheet.getByText("The review comments could not be read: gh api comments: HTTP 502: Bad Gateway").waitFor();
        expect(await sheet.getByText("No comments yet").count()).toBe(0);
        expect(await sheet.locator("article").count()).toBe(1);
        // Closed, the line itself warns.
        await comments.tap();
        await expect.poll(() => comments.textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/Warning:\s*Review comments could not be read/);
        expect(await comments.getAttribute("aria-expanded")).toBe("false");
      });
    });

    it("draws the failed and running checks first, the rest after one tap, and each opens its own page", async () => {
      await onPull(7102, SCREENS[0], async (_page, sheet) => {
        const rows = sheet.locator("[data-checks] > li");
        await rows.first().waitFor();
        expect(await rows.count()).toBe(3);
        expect(await rows.getByRole("img").evaluateAll((icons) => icons.map((icon) => icon.getAttribute("aria-label")))).toEqual(["Failed", "Failed", "Running"]);
        await sheet.getByRole("button", { name: "Show 11 passed and skipped" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(14);
        const links = await rows.getByRole("link").evaluateAll((all) => all.map((link) => link.getAttribute("href") ?? ""));
        expect(new Set(links).size).toBe(14);
        for (const link of links) expect(link).toMatch(/\/actions\/runs\/\d+\/job\/\d+$/);
      });
    });

    it("keeps Checks closed when all of them passed, and Details closed with every fact in it", async () => {
      await onPull(7099, SCREENS[0], async (_page, sheet) => {
        const checks = sheet.getByRole("button", { name: /^Checks/ });
        await checks.waitFor();
        expect(await checks.getAttribute("aria-expanded")).toBe("false");
        expect(await said(checks)).toMatch(/^Checks (All \d+ passed|\d+ passed, \d+ skipped)$/);
      });
      await onPull(7102, SCREENS[0], async (_page, sheet) => {
        const details = sheet.getByRole("button", { name: /^Details/ });
        await details.waitFor();
        expect(await details.getAttribute("aria-expanded")).toBe("false");
        expect(await said(details)).toBe("Details 2 labels · 2 reviewers");
        await details.tap();
        const facts = sheet.locator("dl");
        await facts.waitFor();
        expect(await facts.locator("dt").allInnerTexts()).toEqual(["Reviewers", "Labels", "Assignees", "Merge", "Author", "Closes", "Repository", "Into", "From", "Size"]);
        const text = await said(facts);
        for (const fact of ["example-noor", "Review requested", "medi-wip", "Blocked by branch rules", "#4102", "example-org/", "main", "bo/4102-remember-the-table-s-column-widths", "4 files"]) expect(text).toContain(fact);
      });
    });

    it.each(SCREENS)("keeps the bar and the tabs while the title scrolls away, on each tab, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await sheet.locator("[data-threads] > li").last().scrollIntoViewIfNeeded();
        const tabs = sheet.getByRole("tablist");
        const at = (await boxOf(tabs)).y;
        expect(at).toBeLessThanOrEqual(50);
        for (const name of [/^Timeline/, /^Code/]) {
          await sheet.getByRole("tab", { name }).tap();
          await still(page);
          expect((await boxOf(tabs)).y).toBe(at);
          // It starts at its top, not where the tab before it was read to.
          expect((await boxOf(sheet.getByRole("tabpanel"))).y).toBeGreaterThanOrEqual(at);
        }
      });
    });

    it.each(SCREENS)("says what the backlog knows of a pull request whose full read is refused, at $width px", async (screen) => {
      await onPull(7096, screen, async (_page, sheet) => {
        const notice = sheet.getByText(/^The pull request could not be read in full:/);
        await notice.waitFor();
        await wayIs(sheet, ["Changes requested", "Checks running"]);
        for (const part of [...(await wayOf(sheet).all()), notice, sheet.getByRole("button", { name: "Try again" })]) expect(await onFirstScreen(sheet, part)).toBe(true);
        expect(await said(sheet.locator("h2 + p").first())).toMatch(/^Open · example-bot · 1h · \+188 −20$/);
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Ticket #4096" }).waitFor();
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        expect(await said(sheet.locator("dl"))).toContain("Checks running");
      });
    });

    it("names who acts next on a pull request in its ticket's words", async () => {
      let words = "";
      await onTicket(4094, SCREENS[0], async (_page, sheet) => {
        words = await said(sheet.getByText(/^You decide, then take/));
      });
      await onPull(7094, SCREENS[0], async (_page, sheet) => {
        expect(await said(sheet.getByText(/^You decide, then take/))).toBe(words);
      });
      // A merged one leaves nobody to act.
      await onPull(7099, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).waitFor();
        expect(await sheet.getByText(/^(You|Waiting)\b/).count()).toBe(0);
      });
    });

    const openTab = (sheet: Locator, name: RegExp): Promise<void> => sheet.getByRole("tab", { name }).tap();
    /** The bottom edge of the tabs, which stay. */
    const tabsEnd = async (sheet: Locator): Promise<number> => {
      const box = await boxOf(sheet.locator("[data-place-sticky]"));
      return box.y + box.height;
    };
    /** What in the open tab leaves the screen, sideways, or has to be dragged to be read. */
    const offScreen = (sheet: Locator): Promise<string[]> =>
      sheet.getByRole("tabpanel").evaluate((panel) =>
        [...panel.querySelectorAll("*")]
          .filter((part) => {
            const box = part.getBoundingClientRect();
            if (box.width <= 1) return false;
            return box.left < -1 || box.right > window.innerWidth + 1 || (part.scrollWidth > part.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(part).overflowX));
          })
          .map((part) => part.outerHTML.slice(0, 120)),
      );

    it.each(SCREENS)("opens Code on the list of files, all closed, each with its folder, size and threads, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        const files = sheet.locator("[data-file]");
        await files.first().getByText("1 thread", { exact: true }).waitFor();
        expect(await Promise.all((await files.all()).map(said))).toEqual([
          expect.stringMatching(/^column-widths\.ts web\/ \+\d+ −0 1 1 thread$/),
          expect.stringMatching(/^table\.test\.ts web\/ \+\d+ −\d+ 1 1 thread$/),
          expect.stringMatching(/^table\.tsx web\/ \+\d+ −\d+ 1 1 thread$/),
          expect.stringMatching(/^view-settings\.tsx web\/ \+\d+ −\d+$/),
        ]);
        for (const file of await files.all()) {
          expect(await file.getByRole("button").getAttribute("aria-expanded")).toBe("false");
          expect(await onFirstScreen(sheet, file)).toBe(true);
          expect((await boxOf(file)).height).toBeGreaterThanOrEqual(44);
        }
        expect(await sheet.locator("[data-line]").count()).toBe(0);
        await sheet.getByRole("button", { name: "Refresh the patch" }).waitFor();
      });
    });

    it.each(SCREENS)("reads every line and thread of the patch without dragging it sideways, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByText("1 thread", { exact: true }).first().waitFor();
        await sheet.getByRole("button", { name: "Expand all" }).tap();
        await sheet.getByRole("button", { name: "Collapse all" }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);

        // Three threads, as wide as the screen; the one off the diff says so.
        const threads = sheet.locator("[data-line-thread]");
        expect(await threads.count()).toBe(3);
        for (const thread of await threads.all()) expect((await boxOf(thread)).width).toBe(screen.width);
        await sheet.locator('[data-file="web/table.test.ts"]').getByText("Comments on lines no longer in the diff").waitFor();
        // Right under the line it is about.
        const above = await threads.first().evaluate((thread) => thread.closest("[data-file] > * > *")!.querySelector("[data-line-thread]")!.parentElement!.parentElement!.previousElementSibling!.textContent);
        expect(above).toContain("store.setItem(");

        // One number a line: the old one on a removed line, the new one on any other.
        const numbers = await sheet.locator('[data-file="web/table.tsx"] [data-line]').evaluateAll((lines) => lines.slice(0, 5).map((line) => `${line.getAttribute("data-line")} ${line.children[0]!.textContent}`));
        expect(numbers).toEqual(["del 1", "add 1", "add 2", "context 3", "context 4"]);

        // A wrapped line goes on under its own first character.
        const hung = await sheet.locator("[data-line]").evaluateAll((lines) =>
          lines.flatMap((line) => {
            const code = line.children[2]!;
            const text = code.firstChild;
            if (text === null || text.nodeType !== Node.TEXT_NODE || !/^ {2,16}\S/.test(text.textContent!)) return [];
            const range = document.createRange();
            range.setStart(text, /\S/.exec(text.textContent!)!.index);
            range.setEnd(text, text.textContent!.length);
            // Where each row of it starts: a row can be in pieces, and a space at its end has a box of no width.
            const starts = new Map<number, number>();
            for (const { top, left, width } of range.getClientRects()) if (width > 0) starts.set(Math.round(top), Math.min(starts.get(Math.round(top)) ?? Infinity, left));
            const lefts = [...starts.values()];
            return lefts.length > 1 ? [Math.max(...lefts) - Math.min(...lefts)] : [];
          }),
        );
        expect(hung.length).toBeGreaterThan(5);
        expect(Math.max(...hung)).toBeLessThanOrEqual(1);
      });
    });

    it.each(SCREENS)("keeps the name of an open file under the tabs while it is read, and its row in sight once closed, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByRole("button", { name: "Expand all" }).tap();
        const file = sheet.locator('[data-file="web/table.test.ts"]');
        const row = file.getByRole("button").first();
        const under = await tabsEnd(sheet);
        for (const at of [12, 30]) {
          await file.locator("[data-line]").nth(at).evaluate((line) => line.scrollIntoView({ block: "center" }));
          await still(page);
          expect(Math.abs((await boxOf(row)).y - (await tabsEnd(sheet)))).toBeLessThanOrEqual(1);
        }
        expect(await tabsEnd(sheet)).toBeLessThanOrEqual(under);
        // Nothing shows through it: the row itself is what a tap there meets.
        const box = await boxOf(row);
        expect(await row.evaluate((element, [x, y]) => element.contains(document.elementFromPoint(x!, y!)), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
        await row.tap();
        await still(page);
        expect(await row.getAttribute("aria-expanded")).toBe("false");
        expect(await underTabs(sheet, row)).toBe(true);
      });
    });

    it("keeps the notes of a patch: a big file opens, and the review comments could not be read", async () => {
      await onPull(7107, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByText("The review comments could not be read: gh api comments: HTTP 502: Bad Gateway").waitFor();
        const file = sheet.locator('[data-file="src/export/fixtures/v1-records.json"]');
        await file.getByRole("button").tap();
        await expect.poll(() => file.locator('[data-line="del"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(1_200);
        expect(await offScreen(sheet)).toEqual([]);
      });
    });

    it("says what a renamed file was called, and keeps the indent of a line that starts with a tab", async () => {
      await onPull(7099, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        const file = sheet.locator('[data-file="web/pages.mk"]');
        await file.getByRole("button").tap();
        await file.getByText("Renamed from web/table.mk", { exact: true }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);
        const { rows, indent } = await file.locator('[data-line="add"]').evaluate((line) => {
          const code = line.children[2]!;
          const range = document.createRange();
          range.selectNodeContents(code.lastChild!);
          const lefts = [...range.getClientRects()].filter(({ width }) => width > 0).map(({ left }) => Math.round(left));
          return { rows: [...new Set(lefts)], indent: lefts[0]! - code.getBoundingClientRect().left };
        });
        // Every row of it starts at one place, which is not the edge.
        expect(rows).toHaveLength(1);
        expect(indent).toBeGreaterThan(8);
      });
    });

    it.each(SCREENS)("starts the timeline at the newest of ten events, and shows all of them after one tap, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        const rows = sheet.locator('[role="tabpanel"] > ol > li');
        await rows.first().waitFor();
        const words = async (): Promise<string[]> => Promise.all((await rows.all()).map(said));
        const first = await words();
        expect(first).toHaveLength(10);
        expect(first[0]).toMatch(/^example-bot commented 8m medi has this pull request now/);
        expect(first[1]).toMatch(/^example-bot force-pushed the branch/);
        expect(first[9]).toMatch(/^example-bot committed Test that the widths survive a reload/);

        const all = sheet.getByRole("button", { name: "Show all 12" });
        expect((await boxOf(all)).height).toBeGreaterThanOrEqual(44);
        await all.tap();
        await sheet.getByRole("button", { name: "Show fewer" }).waitFor();
        // The three commits it began with are one line, which opens.
        const run = rows.last().getByRole("button");
        expect(await said(run)).toMatch(/^example-bot added 3 commits \d+m$/);
        expect(await rows.last().getByRole("listitem").count()).toBe(0);
        await run.tap();
        expect((await rows.last().getByRole("listitem").allInnerTexts()).map((text) => text.split("\n")[0])).toEqual([
          "Test that the widths survive a reload",
          "Read the saved widths when the table opens",
          "Keep each column's width in the view settings",
        ]);
        expect(await offScreen(sheet)).toEqual([]);
      });
    });

    it.each(SCREENS)("cuts a comment in the timeline to three lines until it is opened, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        const review = sheet.locator('[role="tabpanel"] > ol > li').filter({ hasText: "example-noor" }).first();
        const cut = review.getByText(/^This is close\./);
        const lines = await cut.evaluate((text) => Math.round(text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight)));
        expect(lines).toBe(3);
        await review.getByRole("button", { name: "Show more" }).tap();
        // In full it is Markdown again: its list is a list.
        await review.getByRole("listitem").getByText(/does not wait for something/).waitFor();
        await review.getByText("The rest reads well.", { exact: true }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);
        await review.getByRole("button", { name: "Show less" }).tap();
        await review.getByRole("button", { name: "Show more" }).waitFor();
      });
    });

    it("says why the timeline could not be read", async () => {
      await onPull(7107, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        await sheet.getByText("The timeline could not be read: gh api timeline: HTTP 502: Bad Gateway").waitFor();
        expect(await sheet.locator('[role="tabpanel"] > ol').count()).toBe(0);
      });
    });

    it("leaves the timeline and the patch at 1280 px as they were: oldest event first, files open", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?pull=7102")}`);
        await page.getByRole("tab", { name: /^Timeline/ }).last().click();
        const rows = page.locator('[role="tabpanel"] > ol > li');
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        expect(await said(rows.first())).toMatch(/^example-bot added 3 commits \d+m Keep each column's width/);
        expect(await said(rows.last())).toContain("medi has this pull request now");
        expect(await page.getByRole("button", { name: /^Show (all|more)/ }).filter({ visible: true }).and(page.locator('[role="tabpanel"] *')).count()).toBe(0);
        await page.getByRole("tab", { name: /^Code/ }).click();
        const files = page.locator('[role="tabpanel"] section');
        await expect.poll(() => files.locator("table").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        expect(await files.locator('button[aria-expanded="true"]').count()).toBe(4);
        await expect.poll(() => files.locator("article article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(6);
        // Two numbers beside a line that stays.
        expect(await files.nth(2).locator("tr").nth(4).locator("td").allInnerTexts()).toEqual(["2", "3", expect.stringContaining('import { HeaderCell }')]);
        expect(await page.locator("[data-file]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves the pull request at 1280 px as it was", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?pull=7102")}`);
        await page.getByText("Reviewers", { exact: true }).waitFor();
        await expect.poll(() => page.locator("article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(12);
        expect(await page.locator("[data-open-bar], [data-in-the-way], [data-threads]").count()).toBe(0);
        // Every check a row, with none behind a button.
        expect(await page.locator('a[href*="/actions/runs/"]').count()).toBe(14);
      } finally {
        await context.close();
      }
    });

    it("leaves the ticket beside the page at 1280 px as it was", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?ticket=4102")}`);
        await expect.poll(() => page.locator("article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        await page.getByText("Assignees", { exact: true }).waitFor();
        expect(await page.locator("[data-open-bar]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves the full-screen ticket of a wider screen as it was", async () => {
      await onTicket(4102, { width: 1000, height: 900 }, async (_page, sheet) => {
        await sheet.getByRole("button", { name: "Close" }).waitFor();
        expect(await sheet.locator("[data-open-bar]").count()).toBe(0);
        expect(await sheet.locator("article").count()).toBe(4);
        await sheet.getByText("Assignees", { exact: true }).waitFor();
      });
    });
  });
});
