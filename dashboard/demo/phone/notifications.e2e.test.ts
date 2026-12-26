// @vitest-environment node
/**
 * The phone tests of a project's Notifications, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `notifications.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, GUTTER } from "../phone-audit";
import SCREEN from "./notifications.screen";
import { ofProject } from "./screen";
import {
  alertSheet,
  boxOf,
  demo,
  factsOf,
  fieldsOf,
  filterButton,
  numberIn,
  onPhone,
  openAlert,
  phone,
  phoneSuite,
  SCREENS,
  scrollOf,
  sheetOpen,
  still,
} from "./suite";

phoneSuite(SCREEN, () => {
  describe("Notifications and Backlog (#865)", () => {
    /** The button that asks before every loop's alerts are marked read. */
    const MARK_ALL = /^Mark (all )?\d+ read$/;

    /** The header of a section of the Notifications page. */
    const section = (page: Page, title: string): Locator => page.locator('[data-slot="fold"] [data-slot="collapsible-trigger"]').filter({ hasText: new RegExp(`^${title}`) });

    /** How many alerts the sections of unread ones count. */
    const unreadOn = async (page: Page): Promise<number> => (await numberIn(section(page, "High priority"))) + (await numberIn(section(page, "Other alerts")));

    /** Picks choices of the Filter sheet by their words, then closes it with its Show button. */
    async function pick(page: Page, ...choices: readonly string[]): Promise<void> {
      await filterButton(page).tap();
      await still(page);
      for (const words of choices) {
        const chip = alertSheet(page).locator('[data-slot="filter-choice"]').filter({ hasText: new RegExp(`^${words}\\s*\\d+$`) });
        await chip.tap();
        await expect.poll(() => chip.getAttribute("data-state"), { timeout: RENDER_TIMEOUT_MS }).toBe("on");
      }
      await alertSheet(page).getByRole("button", { name: /^Show \d+$/ }).tap();
      await alertSheet(page).waitFor({ state: "detached" });
    }

    const alertRows = (page: Page): Locator => page.locator('[data-slot="record-row"]');
    /** Back closes the sheet, and the list is where it was. */
    async function backToList(page: Page, at: number): Promise<void> {
      await page.goBack();
      await alertSheet(page).waitFor({ state: "detached" });
      await expect.poll(() => scrollOf(page), { timeout: RENDER_TIMEOUT_MS }).toBe(at);
    }

    /** Types into the list's search box by touch, and waits until `count` rows are left. */
    async function search(page: Page, text: string, count: number): Promise<void> {
      await page.getByRole("searchbox", { name: "Search alerts" }).tap();
      await page.keyboard.type(text);
      await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);
    }

    const RED = "CI is red on PR #7102";
    const UNSENT = "ivy stopped: the API kept answering 529";

    it.each(SCREENS)("open on the high-priority alerts at $width px, each two short lines, a screenful of them", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // The demo's own bar covers the foot of the screen; no phone has it.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important }" });
        expect((await section(page, "High priority").innerText()).replace(/\s+/g, " ").trim()).toBe("High priority 24");
        expect(await alertRows(page).count()).toBe(8);
        // What a screen reader hears of the mark, before the subject.
        for (const words of await alertRows(page).allTextContents()) expect(words).toMatch(/^high priority, unread/);
        const rows = await alertRows(page).evaluateAll((all) =>
          all.map((row) => {
            const lines = (element: Element) => Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
            const title = row.querySelector(".line-clamp-2")!;
            const { height, bottom } = row.getBoundingClientRect();
            return { subject: title.textContent, height, bottom, title: lines(title), facts: lines(title.parentElement!.nextElementSibling!) };
          }),
        );
        const short = rows.filter(({ title }) => title === 1);
        expect(short.length).toBeGreaterThan(0);
        expect(short.filter(({ height }) => height > 68)).toEqual([]);
        expect(rows.filter(({ facts }) => facts !== 1)).toEqual([]);
        expect(rows.filter(({ bottom }) => bottom <= screen.height).length).toBeGreaterThanOrEqual(screen.width === 390 ? 7 : 5);

        // The loop's name is the one that gives: a failed delivery must not be what is cut.
        await search(page, "529", 1);
        const seen = await alertRows(page).evaluate((row) => {
          row.scrollIntoView({ block: "center", behavior: "instant" });
          const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          let name = texts.nextNode();
          while (name !== null && name.nodeValue !== "ivy") name = texts.nextNode();
          name!.nodeValue = "a-loop-with-a-very-long-name-".repeat(4);
          const failed = [...row.querySelectorAll("span")].find((span) => span.childElementCount === 0 && span.textContent === "not delivered")!;
          const { left, right, top, height } = failed.getBoundingClientRect();
          // Asked of the screen, which knows what an ancestor cuts off.
          const shown = [left + 1, (left + right) / 2, right - 1].map((x) => document.elementFromPoint(x, top + height / 2) === failed);
          const facts = row.querySelector(".line-clamp-2")!.parentElement!.nextElementSibling!;
          return { shown, inside: right <= row.getBoundingClientRect().right, oneLine: facts.getBoundingClientRect().height <= 21, cut: name!.parentElement!.scrollWidth > name!.parentElement!.clientWidth };
        });
        expect(seen).toEqual({ shown: [true, true, true], inside: true, oneLine: true, cut: true });
      });
    });

    it.each(SCREENS)("open an alert from either edge of its row at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        for (const [index, edge] of (["left", "right"] as const).entries()) {
          const row = alertRows(page).nth(index);
          const subject = await row.locator(".line-clamp-2").innerText();
          const box = await boxOf(row);
          // The screen's edges, not the row's: a narrower row would leave a strip that does nothing.
          await page.touchscreen.tap(edge === "left" ? 4 : screen.width - 4, box.y + box.height / 2);
          await sheetOpen(page, subject);
          await page.goBack();
          await alertSheet(page).waitFor({ state: "detached" });
        }
      });
    });

    it.each(SCREENS)("say everything about an alert in its sheet, and why it was not delivered, at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // Words of the body, which the row does not show.
        await search(page, "refused as overloaded", 1);
        expect(await factsOf(alertRows(page))).toMatch(/^ivy · #4108 · \d+[mh] · not delivered$/);
        await openAlert(page, alertRows(page));
        await alertSheet(page).getByRole("heading", { name: UNSENT, exact: true }).waitFor();
        const { Raised: raised, "Sent to": sentTo, ...fields } = await fieldsOf(page);
        expect(fields).toEqual({ Loop: "ivy", Kind: "backoff-exhausted", Priority: "high", Ticket: "#4108", Iteration: "6" });
        expect(raised).toMatch(/\d.*, \d+[mh] ago$/);
        expect(sentTo).toMatch(/^slack: /);
        expect(sentTo).toMatch(/^ticket comment: .* — GitHub answered 502$/m);
        const body = alertSheet(page).getByText("three attempts in a row were refused as overloaded; the loop stopped rather than burn the ticket's budget.", { exact: true });
        expect(await body.evaluate((text) => text.scrollHeight <= text.clientHeight && text.scrollWidth <= text.clientWidth)).toBe(true);
      });
    });

    it.each(SCREENS)("open an alert's pull request and ticket over its sheet at $width px, and Back returns step by step", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const { at } = await openAlert(page, alertRows(page).filter({ hasText: RED }));
        const actions = alertSheet(page).locator("[data-sheet-foot] :is(a, button)");
        expect(await actions.allInnerTexts()).toEqual(["Open PR #7102", "Open #4102", "Open bo", expect.stringMatching(/^Mark read/), "Next"]);
        for (const action of await actions.all()) expect((await boxOf(action)).height).toBeGreaterThanOrEqual(44);

        const panel = page.locator("[data-panel-sheet]");
        for (const [name, query] of [["Open PR #7102", "?pull=7102"], ["Open #4102", "?ticket=4102"]] as const) {
          await alertSheet(page).getByRole("link", { name, exact: true }).tap();
          await panel.waitFor();
          expect(new URL(page.url()).search).toBe(query);
          await page.goBack();
          await panel.waitFor({ state: "detached" });
          expect(new URL(page.url()).search).toBe("");
          await sheetOpen(page, RED);
        }
        await backToList(page, at);
        expect(new URL(page.url()).pathname).toBe(ofProject("/notifications"));
      });
    });

    it("return from an alert's loop to the list as it was left, and start a fresh visit unfiltered", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        const clear = page.getByRole("button", { name: "Clear", exact: true });
        const subjects = (): Promise<string[]> => alertRows(page).locator(".line-clamp-2").allInnerTexts();
        /** Opens the row's loop from its sheet, and gives the way back. */
        const visitLoop = async (row: Locator): Promise<() => Promise<void>> => {
          const { subject, at } = await openAlert(page, row);
          const { Loop: loop } = await fieldsOf(page);
          await alertSheet(page).getByRole("button", { name: `Open ${loop}`, exact: true }).tap();
          await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject(`/loops/${loop}`));
          await alertSheet(page).waitFor({ state: "detached" });
          return async () => {
            await page.goBack();
            await sheetOpen(page, subject);
            await backToList(page, at);
          };
        };

        // Deep in a list shown whole, with a second section open under it.
        await page.getByRole("button", { name: "Show all 24" }).tap();
        await section(page, "Other alerts").tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(32);
        const whole = await subjects();
        await (await visitLoop(alertRows(page).nth(28)))();
        expect(await scrollOf(page)).toBeGreaterThan(0);
        expect(await subjects()).toEqual(whole);

        await pick(page, "gate-failure");
        await clear.waitFor();
        const narrowed = await subjects();
        await (await visitLoop(alertRows(page).filter({ hasText: RED })))();
        await clear.waitFor();
        expect(await filterButton(page).getAttribute("aria-label")).toBe("Filter, 1 active");
        expect(await subjects()).toEqual(narrowed);

        // By a link of the loop's page, in the same document: what was kept for Back is still there.
        await visitLoop(alertRows(page).filter({ hasText: RED }));
        await unfoldAlerts(page);
        await page.getByText("Every loop's notifications").tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/notifications"));
        await section(page, "High priority").waitFor();
        expect(await clear.count()).toBe(0);
        await page.getByRole("button", { name: "Show all 24" }).waitFor();
        expect(await alertSheet(page).count()).toBe(0);
      });
    });

    /** Opens the Notifications row of a loop's page. */
    async function unfoldAlerts(page: Page): Promise<void> {
      const fold = page.locator('[data-slot="collapsible-trigger"]').filter({ has: page.getByText("Notifications", { exact: true }) });
      await fold.waitFor();
      if ((await fold.getAttribute("data-state")) === "closed") await fold.tap();
      await alertRows(page).first().waitFor();
    }

    it("keep an alert's sheet open when a refresh takes its row off the list", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        const row = alertRows(page).filter({ hasText: RED });
        await openAlert(page, row);

        // Read on another device: only the list's own refresh can tell this page.
        await page.evaluate(async ({ project, subject }) => {
          const feed = (await (await fetch(`/api/p/${project}/notifications?offset=0&limit=15`)).json()) as { recent: { loop: string; subject: string; at: string }[] };
          const { loop, at } = feed.recent.find((alert) => alert.subject === subject)!;
          const answer = await fetch(`/api/p/${project}/notifications/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ loop, through: at }) });
          if (!answer.ok) throw new Error(`the mark was refused: ${answer.status}`);
        }, { project: SHOWCASE_ID, subject: RED });
        await row.waitFor({ state: "detached" });

        expect(await alertSheet(page).getByRole("heading", { name: RED, exact: true }).count()).toBe(1);
        expect((await fieldsOf(page)).Loop).toBe("bo");
        // The alert itself is not gone, so its sheet does not say so and its actions still work.
        expect(await alertSheet(page).getByText("no longer in the list").count()).toBe(0);
        expect(await alertSheet(page).getByRole("button", { name: "Open bo", exact: true }).isEnabled()).toBe(true);
      });
    });

    it.each(SCREENS)("draw a loop's own alerts the same way without its name, at $width px", async (screen) => {
      await onPhone("/loops/bo", screen, async (page) => {
        await unfoldAlerts(page);
        const row = alertRows(page).filter({ hasText: RED });
        expect(await factsOf(row)).toMatch(/^#4102 · \d+[mh]$/);
        expect(await page.locator("[data-alert-subject]").count()).toBe(0);
        await openAlert(page, row);
        expect(Object.keys(await fieldsOf(page))).toEqual(["Kind", "Priority", "Ticket", "Iteration", "Raised", "Sent to"]);
        expect(await alertSheet(page).locator("[data-sheet-foot] :is(a, button)").allInnerTexts()).toEqual([
          "Open PR #7102",
          "Open #4102",
          // Its page does not name the loop, and neither does the button.
          expect.stringMatching(/^Mark read( with \d+ older)?$/),
          "Next",
        ]);
        // The page is one list, so Next takes the next row, also after a reload, when no row was tapped.
        const subjects = await alertRows(page).locator(".line-clamp-2").allInnerTexts();
        await page.reload();
        await sheetOpen(page, RED);
        await nextButton(page).tap();
        await sheetOpen(page, subjects[subjects.indexOf(RED) + 1]!);
      });
    });

    it("keep the wide rows on a wide screen", async () => {
      await onPhone("/notifications", { width: 1280, height: 800 }, async (page) => {
        expect(await page.locator("li:has([data-alert-subject])").count()).toBeGreaterThan(0);
        expect(await alertRows(page).count()).toBe(0);
        expect(await page.locator('[data-slot="fold"], [data-slot="filter-button"]').count()).toBe(0);
        await page.getByRole("navigation", { name: "alerts pages" }).getByText("1 / 3").waitFor();
        await page.getByRole("combobox", { name: "Kind" }).waitFor();
        await page.getByText("45 unread", { exact: true }).waitFor();
      });
    });

    it.each(SCREENS)("reach all 45 alerts without a pager at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const rows = alertRows(page);
        const other = section(page, "Other alerts");
        expect((await other.innerText()).replace(/\s+/g, " ").trim()).toMatch(/^Other alerts 21 (now|\d+[mhd]): \S/);
        expect(await other.getAttribute("data-state")).toBe("closed");
        // Its summary is cut to one line.
        expect((await boxOf(other)).height).toBe(48);
        await other.tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(16);

        const eighth = await rows.nth(8).innerText();
        const all = page.getByRole("button", { name: "Show all 24" });
        expect((await boxOf(all)).height).toBe(44);
        await all.tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(32);
        // The button is gone, so the focus is on the first row it brought.
        expect(await rows.nth(8).evaluate((row) => row === document.activeElement)).toBe(true);
        expect(await rows.nth(8).innerText()).not.toBe(eighth);
        await page.getByRole("button", { name: "Show all 21" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);
        expect(new Set(await rows.evaluateAll((drawn) => drawn.map((row) => row.getAttribute("data-record")))).size).toBe(45);
        expect(await page.getByRole("button", { name: /^Show / }).count()).toBe(0);
        expect(await page.getByRole("navigation", { name: "alerts pages" }).count()).toBe(0);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
      });
    });

    it.each(SCREENS)("narrow one flat list by touch at $width px, and Clear brings the sections back", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const rows = alertRows(page);
        const sections = page.locator('[data-slot="fold"]');
        const clear = page.getByRole("button", { name: "Clear", exact: true });
        const active = (): Promise<string | null> => filterButton(page).getAttribute("aria-label");
        /** The line over the flat list: how many alerts are left. */
        const left = (count: number): Promise<void> => page.getByRole("status").getByText(`${count} of 45 alerts`, { exact: true }).waitFor();
        const texts = (): Promise<string[]> => rows.allInnerTexts();
        const cleared = async (): Promise<void> => {
          await sections.first().waitFor();
          expect(await sections.count()).toBe(2);
          expect(await active()).toBe("Filter");
          expect(await page.getByRole("button", { name: MARK_ALL }).isVisible()).toBe(true);
        };

        await pick(page, "Unread");
        await left(45);
        expect(await active()).toBe("Filter, 1 active");
        expect(await sections.count()).toBe(0);
        // It would mark alerts that are not on the screen.
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
        expect(await rows.count()).toBe(15);
        await page.getByRole("button", { name: "Show all 45" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);

        await pick(page, "bo");
        expect(await active()).toBe("Filter, 2 active");
        const ofLoop = await texts();
        expect(ofLoop.length).toBeGreaterThan(0);
        expect(ofLoop.filter((text) => !/^bo\b/m.test(text))).toEqual([]);
        await left(ofLoop.length);
        await clear.tap();
        await cleared();
        expect(await filterButton(page).evaluate((button) => button === document.activeElement)).toBe(true);

        await pick(page, "gate-failure");
        const ofKind = await rows.count();
        await left(ofKind);
        expect(ofKind).toBeLessThan(45);
        // The row does not say its kind; the sheet does.
        const { at } = await openAlert(page, rows.first());
        expect((await fieldsOf(page)).Kind).toBe("gate-failure");
        await backToList(page, at);
        await filterButton(page).tap();
        await still(page);
        await alertSheet(page).getByRole("button", { name: "Clear filters" }).tap();
        await alertSheet(page).getByRole("button", { name: "Show 45" }).tap();
        await alertSheet(page).waitFor({ state: "detached" });
        await cleared();

        const box = page.getByRole("searchbox", { name: "Search alerts" });
        await box.tap();
        await page.keyboard.type("jax");
        const found = async () => {
          const drawn = await texts();
          return { some: drawn.length > 0, all: drawn.every((text) => text.includes("jax")) };
        };
        await expect.poll(found, { timeout: RENDER_TIMEOUT_MS }).toEqual({ some: true, all: true });
        // The search has its own field, so the button does not count it.
        expect(await active()).toBe("Filter");
        await page.keyboard.type(" and nothing like it");
        await page.getByText("No alert matches.", { exact: true }).waitFor();
        await left(0);
        await clear.tap();
        await cleared();
        expect(await box.inputValue()).toBe("");
      });
    });

    it("start a new filter from the head of its list", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await pick(page, "Unread");
        await page.getByRole("button", { name: "Show all 45" }).tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);
        await page.getByRole("button", { name: "Clear", exact: true }).tap();
        await pick(page, "Unread");
        expect(await alertRows(page).count()).toBe(15);
      });
    });

    /**
     * How the page's read is answered: as the demo does, never, with a failure,
     * with no alert at all, with every alert read, or with one more urgent alert.
     */
    type Answer = "real" | "hold" | "fail" | "empty" | "read" | "more";

    /** Notifications on a phone whose read is answered with `first`, until the test says another. */
    async function onAnswer(first: Answer, check: (page: Page, answer: (next: Answer) => Promise<void>) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        // The demo answers `fetch` inside the page, and puts its own in place: this goes around that one.
        await context.addInitScript((start) => {
          const seen = window as Window & { __answer?: string; __marks?: unknown[] };
          seen.__answer = start;
          seen.__marks = [];
          let inner = window.fetch;
          let around = inner;
          Object.defineProperty(window, "fetch", {
            configurable: true,
            get: () => around,
            set: (next: typeof window.fetch) => {
              inner = next;
              around = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
                if (pathname.endsWith("/notifications/read")) seen.__marks!.push(JSON.parse(String(init!.body)));
                if (!/^\/api\/p\/[^/]+\/notifications$/.test(pathname)) return inner(input, init);
                while (seen.__answer === "hold") await new Promise((resolve) => requestAnimationFrame(resolve));
                if (seen.__answer === "fail") return Response.json({ message: "the host is away" }, { status: 500 });
                const response = await inner(input, init);
                if (seen.__answer === "real") return response;
                const view = (await response.json()) as { loops: { notifications: { read: boolean }[]; unread: number }[]; recent: { read: boolean }[]; unread: number; page?: { all: number; total: number; unread: number } };
                if (seen.__answer === "more") {
                  const feed = view.loops.find(({ notifications }) => notifications.length > 0)!;
                  feed.notifications.unshift(Object.assign({}, feed.notifications[0]!, { id: "late", subject: "A late alarm", priority: "high", at: new Date().toISOString(), read: false }));
                  feed.unread += 1;
                  return Response.json(view);
                }
                const none = seen.__answer === "empty";
                const settle = (alerts: { read: boolean }[]) => (none ? [] : alerts.map((alert) => ({ ...alert, read: true })));
                view.loops = view.loops.map((feed) => ({ ...feed, notifications: settle(feed.notifications), unread: 0 }));
                view.recent = settle(view.recent);
                view.unread = 0;
                if (view.page) view.page = { ...view.page, unread: 0, ...(none ? { all: 0, total: 0 } : {}) };
                return Response.json(view);
              }) as typeof window.fetch;
            },
          });
        }, first);
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/notifications")}`);
        await check(page, (next) => page.evaluate((mode) => void ((window as Window & { __answer?: string }).__answer = mode), next));
      } finally {
        await context.close();
      }
    }

    it("hold the place of six rows while the alerts load, and keep what is typed meanwhile", async () => {
      await onAnswer("hold", async (page, answer) => {
        const body = page.locator("[data-page-body]");
        const waiting = body.getByRole("status").locator('div:has(> [data-slot="skeleton"].rounded-full)');
        await expect.poll(() => waiting.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(6);
        for (const height of await waiting.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))) {
          expect(height).toBeGreaterThanOrEqual(52);
          expect(height).toBeLessThanOrEqual(64);
        }
        const box = page.getByRole("searchbox", { name: "Search alerts" });
        await box.tap();
        await page.keyboard.type("529");
        await answer("real");
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        expect(await box.inputValue()).toBe("529");
        expect(await box.evaluate((field) => field === document.activeElement)).toBe(true);
      });
    });

    it("say why the alerts could not be loaded, and try again", async () => {
      await onAnswer("fail", async (page, answer) => {
        await page.getByText(/^The feed could not be loaded: .*the host is away/).waitFor();
        const again = page.getByRole("button", { name: "Try again" });
        expect((await boxOf(again)).height).toBe(44);
        expect(await page.getByRole("searchbox").count()).toBe(0);
        await answer("real");
        await again.tap();
        await section(page, "High priority").waitFor();
        // A read that fails later keeps the alerts, under a line that says so.
        await answer("fail");
        await page.locator("[data-old-data]").waitFor({ timeout: 60_000 });
        await page.locator("[data-page-body]").getByText(/the host is away/).waitFor();
        expect(await alertRows(page).count()).toBe(8);
      });
    });

    it("open High priority again for a new alert after the operator closed it, and not for the ones seen", async () => {
      await onAnswer("real", async (page, answer) => {
        const high = section(page, "High priority");
        const state = (): Promise<string | null> => high.getAttribute("data-state");
        await high.tap();
        await expect.poll(state, { timeout: RENDER_TIMEOUT_MS }).toBe("closed");
        await page.reload();
        await high.waitFor();
        expect(await state()).toBe("closed");
        await answer("more");
        await alertRows(page).filter({ hasText: "A late alarm" }).waitFor({ timeout: 60_000 });
        expect(await state()).toBe("open");
        expect(await numberIn(high)).toBe(25);
      });
    });

    it("say that there is no alert, with nothing to search, filter or mark", async () => {
      await onAnswer("empty", async (page) => {
        await page.getByText("No loop has raised an alert yet.", { exact: true }).waitFor();
        expect(await page.getByRole("searchbox").count()).toBe(0);
        expect(await filterButton(page).count()).toBe(0);
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
      });
    });

    it("say that all alerts are read, over the read ones, opened", async () => {
      await onAnswer("read", async (page) => {
        await page.getByText("All alerts are read.", { exact: true }).waitFor();
        expect(await page.locator('[data-slot="fold"]').count()).toBe(1);
        expect(await numberIn(section(page, "Read"))).toBe(45);
        expect(await alertRows(page).count()).toBe(8);
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
      });
    });

    const markButton = (page: Page): Locator => alertSheet(page).getByRole("button", { name: /^Mark read/ });
    const nextButton = (page: Page): Locator => alertSheet(page).getByRole("button", { name: "Next", exact: true });
    const subjectOf = (row: Locator): Promise<string> => row.locator(".line-clamp-2").innerText();

    /** What the mark button and the line above it must say of the alert `subject`, worked out from the feed itself. */
    async function coverOf(page: Page, subject: string): Promise<{ label: string; high: number; loop: string }> {
      const loops = await page.evaluate(async (project) => {
        const answer = await fetch(`/api/p/${project}/notifications?offset=0&limit=15`);
        return ((await answer.json()) as { loops: { loop: string; notifications: { subject: string; at: string; read: boolean; priority: string }[] }[] }).loops;
      }, SHOWCASE_ID);
      const feed = loops.find(({ notifications }) => notifications.some((alert) => alert.subject === subject))!;
      const alert = feed.notifications.find((one) => one.subject === subject)!;
      const older = feed.notifications.filter((one) => one !== alert && !one.read && Date.parse(one.at) <= Date.parse(alert.at));
      return {
        label: older.length === 0 ? "Mark read" : `Mark read with ${older.length} older from ${feed.loop}`,
        high: older.filter(({ priority }) => priority === "high").length,
        loop: feed.loop,
      };
    }

    it.each(SCREENS)("go through the alerts and mark them from the sheet at $width px, without going back to the list", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // The whole section, also what "Show all" hides: Next goes past it.
        await page.getByRole("button", { name: "Show all 24" }).tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(24);
        const subjects = await alertRows(page).locator(".line-clamp-2").allInnerTexts();
        const loops = await alertRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record")!.split(":")[1]!));
        await page.reload();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(8);
        const before = await unreadOn(page);

        await openAlert(page, alertRows(page).first());
        const warned: number[] = [];
        for (let at = 0; at < 9; at += 1) {
          await sheetOpen(page, subjects[at]!);
          const { label, high } = await coverOf(page, subjects[at]!);
          expect(await markButton(page).innerText()).toBe(label);
          const warning = alertSheet(page).getByText(/high priority\.$/);
          expect(await warning.count()).toBe(high === 0 ? 0 : 1);
          if (high > 0) warned.push(high);
          for (const button of [markButton(page), nextButton(page)]) expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44);
          if (at < 8) await nextButton(page).tap();
        }
        // The walk met both forms of the button.
        expect(warned.length).toBeGreaterThan(0);
        expect(warned.length).toBeLessThan(9);
        // Opening marked nothing.
        expect(await unreadOn(page)).toBe(before);

        const { label } = await coverOf(page, subjects[8]!);
        const covered = 1 + Number(/\d+/.exec(label)?.[0] ?? 0);
        await markButton(page).tap();
        // The next one of another loop: the mark took this loop's older ones along.
        await sheetOpen(page, subjects.find((_, at) => at > 8 && loops[at] !== loops[8])!);
        await expect.poll(() => unreadOn(page), { timeout: RENDER_TIMEOUT_MS }).toBe(before - covered);

        // It stays read when the feed is read again.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        await expect.poll(() => unreadOn(page), { timeout: RENDER_TIMEOUT_MS }).toBe(before - covered);
        expect(await numberIn(section(page, "Read"))).toBe(covered);
      });
    });

    it("stop at the last alert, close after its mark, and offer no mark for one already read", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await search(page, "529", 1);
        await openAlert(page, alertRows(page).first());
        expect(await nextButton(page).isDisabled()).toBe(true);
        await alertSheet(page).getByText("This is the last alert here.", { exact: true }).waitFor();
        await markButton(page).tap();
        await alertSheet(page).waitFor({ state: "detached" });
        await expect.poll(() => alertRows(page).first().innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^high priority, read/);
        await openAlert(page, alertRows(page).first());
        expect(await markButton(page).count()).toBe(0);
      });
    });

    it("say above the button why a mark failed, on the same alert, and let it be tried again", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await openAlert(page, alertRows(page).first());
        const subject = await subjectOf(alertRows(page).first());
        await page.evaluate(() => {
          const real = window.fetch;
          const seen = window as Window & { __refuse?: boolean; __hold?: boolean };
          seen.__refuse = true;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
            while (seen.__hold && pathname.endsWith("/notifications/read")) await new Promise((resolve) => requestAnimationFrame(resolve));
            if (seen.__refuse && pathname.endsWith("/notifications/read")) return Response.json({ error: "WriteFailed", message: "the mark could not be written" }, { status: 500 });
            return real(input, init);
          }) as typeof window.fetch;
        });
        await markButton(page).tap();
        const reason = alertSheet(page).getByRole("status").filter({ hasText: "the mark could not be written" });
        const told = await boxOf(reason);
        expect(told.y + told.height).toBeLessThanOrEqual((await boxOf(markButton(page))).y);
        await sheetOpen(page, subject);

        // It belongs to its alert: the next one says nothing of it.
        await nextButton(page).tap();
        await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor({ state: "detached" });
        expect(await reason.count()).toBe(0);
        // Nor while its own mark is on the way, which moves on once it is taken.
        await page.evaluate(() => void Object.assign(window, { __refuse: false, __hold: true }));
        const second = await alertSheet(page).getByRole("heading").first().innerText();
        await markButton(page).tap();
        await expect.poll(() => nextButton(page).isDisabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        expect(await reason.count()).toBe(0);
        await page.evaluate(() => void Object.assign(window, { __hold: false }));
        await alertSheet(page).getByRole("heading", { name: second, exact: true }).waitFor({ state: "detached" });
        await page.goBack();
        await alertSheet(page).waitFor({ state: "detached" });

        await openAlert(page, alertRows(page).first());
        await reason.waitFor();
        await markButton(page).tap();
        await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor({ state: "detached" });
        expect(await alertSheet(page).count()).toBe(1);
      });
    });

    it("leave an alert unread that is raised while the confirmation is open", async () => {
      await onAnswer("real", async (page, answer) => {
        await page.getByRole("button", { name: MARK_ALL }).tap();
        const dialog = page.locator('[data-slot="dialog-content"]');
        await dialog.waitFor();
        const asked = await dialog.innerText();
        const raisedAfter = await page.evaluate(() => Date.now());
        await answer("more");
        await alertRows(page).filter({ hasText: "A late alarm" }).waitFor({ state: "attached", timeout: 60_000 });
        expect(await dialog.innerText()).toBe(asked);
        await dialog.getByRole("button", { name: "Mark all read" }).tap();
        await expect.poll(() => numberIn(section(page, "High priority")), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        const marks = await page.evaluate(() => (window as Window & { __marks?: { loop: string; through: string }[] }).__marks!);
        expect(marks.length).toBeGreaterThan(1);
        for (const { through } of marks) expect(Date.parse(through)).toBeLessThan(raisedAfter);
      });
    });

    it.each(SCREENS)("ask before marking every alert read, at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const markAll = page.getByRole("button", { name: MARK_ALL });
        const dialog = page.locator('[data-slot="dialog-content"]');
        const unread = await unreadOn(page);

        // At the end of the page, as wide as its text, and high enough for a thumb.
        const { x, y, width, height } = await boxOf(markAll);
        expect([x, width, height]).toEqual([GUTTER, screen.width - 2 * GUTTER, 44]);
        const last = await boxOf(page.locator('[data-slot="fold"]').last());
        expect(y).toBeGreaterThanOrEqual(last.y + last.height);
        expect(await numberIn(markAll)).toBe(unread);

        const ask = async (): Promise<void> => {
          await markAll.tap();
          await dialog.waitFor();
          await still(page);
        };
        await ask();
        expect(await numberIn(dialog.locator('[data-slot="dialog-title"]'))).toBe(unread);
        expect(await dialog.innerText()).toMatch(/\d+ (is|are) high priority/);
        const box = (await dialog.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
        await still(page);

        const closings: readonly (() => Promise<void>)[] = [
          () => dialog.getByRole("button", { name: "Cancel" }).tap(),
          () => page.keyboard.press("Escape"),
          () => page.touchscreen.tap(screen.width / 2, 20),
        ];
        for (const [index, close] of closings.entries()) {
          if (index > 0) await ask();
          await close();
          await dialog.waitFor({ state: "detached" });
          expect(await unreadOn(page)).toBe(unread);
          expect(await numberIn(markAll)).toBe(unread);
        }

        // A mark sent by mistake could land after those reads: a fresh load reads the feed again.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        expect(await unreadOn(page)).toBe(unread);

        await ask();
        await dialog.getByRole("button", { name: "Mark all read" }).tap();
        await page.getByText("All alerts are read.", { exact: true }).waitFor();
        expect(await numberIn(section(page, "Read"))).toBe(unread);
      });
    });
  });
});
