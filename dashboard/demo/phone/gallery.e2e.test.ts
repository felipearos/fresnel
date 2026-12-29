// @vitest-environment node
/**
 * The phone tests of the pieces of the phone pages, in the gallery of states, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `gallery.screen.ts`.
 */
import type { BrowserContext, Locator } from "playwright-core";
import { describe, expect, it, type TestContext } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./gallery.screen";
import { ofProject } from "./screen";
import { demo, drawn, landing, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the pieces of the phone pages, in the gallery (#992, #993, #994)", () => {
    const STATES = ofProject("/states");
    const LONG = /^Keep the streaming region/;

    /** The gallery open on a phone, and what the tests do on it. */
    async function openGallery(context: BrowserContext) {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      const crashes: string[] = [];
      page.on("pageerror", (error) => crashes.push(error.message));
      const gallery = page.locator("[data-phone-gallery]");
      const sheet = page.locator("[data-detail-sheet]");
      const row = (name: string | RegExp) => gallery.getByRole("button", { name });
      /** What scrolls inside the sheet: the view in front. */
      const body = sheet.locator(".overflow-y-auto:not([hidden])");

      await page.goto(`${demo!.origin}${STATES}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      await gallery.waitFor();
      // The rest is the gallery of the loop's header: no phone page's, and slow to draw again at each step.
      await gallery.evaluate((section) => {
        for (const other of section.parentElement!.children) if (other !== section) (other as HTMLElement).style.display = "none";
      });
      return {
        page,
        crashes,
        gallery,
        sheet,
        row,
        inSheet: (name: string) => sheet.getByRole("button", { name, exact: true }),
        focused: (locator: Locator): Promise<boolean> => locator.evaluate((element) => element === document.activeElement),
        scrolled: (): Promise<number> => body.evaluate((element) => element.scrollTop),
        scrollSheet: (to: number): Promise<void> => body.evaluate(
            (element, top) =>
              new Promise<void>((done) => {
                // The event comes a frame later, and a finger is never faster than it.
                element.addEventListener("scroll", () => done(), { once: true });
                element.scrollTop = top;
              }),
            to,
          ),
        openRow: async (name: string | RegExp): Promise<void> => {
          await row(name).tap();
          await sheet.waitFor();
        },
      };
    }

    /** Each test has a phone of its own, so they need not wait for one another. */
    const inGallery = (run: (on: Awaited<ReturnType<typeof openGallery>> & Pick<TestContext, "expect">) => Promise<void>) => async ({ expect }: TestContext): Promise<void> => {
      const context = await phone();
      try {
        const on = await openGallery(context);
        // The test's own: `expect.poll` of tests that run at once cannot tell whose it is.
        await run({ ...on, expect });
        expect(on.crashes).toEqual([]);
      } finally {
        await context.close();
      }
    };

    it.concurrent("has no fault at either width, folded and with every row shown", inGallery(async ({ expect, page, gallery }) => {
      const problems: string[] = [];
      for (const unfold of [false, true]) {
        if (unfold) {
          await gallery.getByRole("button", { name: "Show all 7" }).tap();
          // Each tap takes one out of the list, so the first is always the next.
          const closed = gallery.locator('[data-slot="fold"] button[aria-expanded="false"]');
          for (let left = await closed.count(); left > 0; left--) await closed.first().tap();
          expect(await closed.count()).toBe(0);
        }
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
          const low = await gallery.locator('[data-slot="record-row"]').evaluateAll((rows) => rows.filter((one) => one.getBoundingClientRect().height < 44).length);
          if (low > 0) problems.push(`${screen.width}px: ${low} rows under 44px`);
          const heads = await gallery.locator('[data-slot="fold"] button[aria-expanded]').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
          expect(heads.length).toBeGreaterThan(5);
          if (heads.some((height) => height !== 48)) problems.push(`${screen.width}px: folds of ${heads.join(", ")}px`);
        }
      }
      expect(problems, problems.join("\n")).toEqual([]);
      expect(await gallery.getByRole("button", { name: "Show fewer" }).count()).toBe(1);
      expect(await gallery.getByText("Finished", { exact: true }).count()).toBe(1);
    }));

    it.concurrent("draws a strip in one row of 44 px, cut at the edge when there is more", inGallery(async ({ expect, page, gallery }) => {
      const strips = gallery.locator('[data-slot="summary-strip"]');
      const measure = () =>
        strips.evaluateAll((all) =>
          all.map((strip) => {
            const edge = strip.getBoundingClientRect().right;
            const items = [...strip.children].map((item) => item.getBoundingClientRect());
            return {
              name: strip.getAttribute("aria-label"),
              height: strip.getBoundingClientRect().height,
              rows: new Set(items.map(({ top }) => top)).size,
              count: items.length,
              more: strip.scrollWidth > strip.clientWidth,
              cut: items.some(({ left, right }) => left <= edge - 8 && right >= edge + 8),
              start: strip.scrollLeft,
            };
          }),
        );
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const seen = await measure();
        // The zero each strip of filters carries is not among them.
        expect(seen.map(({ count }) => count)).toEqual([1, 5, 12, 12, 6, 5]);
        for (const strip of seen) {
          expect(strip, `at ${screen.width}px`).toMatchObject({ height: 44, rows: 1 });
          if (strip.more && strip.start === 0) expect(strip.cut, `${strip.name} at ${screen.width}px`).toBe(true);
        }
        expect(seen[2]).toMatchObject({ more: true, start: 0 });
        // The counter of the whole list is chosen past the edge, and the strip does not go to it.
        expect(seen[4]).toMatchObject({ more: true, start: 0 });
      }
      const all = strips.nth(4).getByRole("button").last();
      expect(await all.getAttribute("aria-pressed")).toBe("true");
      expect(await all.locator("svg").count()).toBe(0);
    }));

    it.concurrent("reaches every counter of a long strip by a swipe, and a tap chooses one and clears it", inGallery(async ({ expect, page, gallery }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · twelve counters" });
      const counters = strip.getByRole("button");
      await strip.scrollIntoViewIfNeeded();
      const swipes = await page.context().newCDPSession(page);
      const onScreen = (at: number): Promise<boolean> =>
        counters.nth(at).evaluate((button) => {
          const box = button.getBoundingClientRect();
          const list = button.closest("ul")!.getBoundingClientRect();
          return box.left >= list.left - 1 && box.right <= list.right + 1;
        });
      /** One finger across the strip toward counter `at`, in steps and at a finger's pace: one that jumps is no swipe. */
      const swipeToward = async (at: number): Promise<void> => {
        const { x, y, width, height } = (await strip.boundingBox())!;
        const past = (await counters.nth(at).boundingBox())!.x < x;
        const pressed = Date.now() / 1000;
        const finger = (type: "touchStart" | "touchMove" | "touchEnd", moved: number) =>
          swipes.send("Input.dispatchTouchEvent", {
            type,
            timestamp: pressed + moved / 400,
            touchPoints: type === "touchEnd" ? [] : [{ x: past ? x + width * 0.2 + moved : x + width * 0.8 - moved, y: y + height / 2 }],
          });
        const before = await strip.evaluate((list) => list.scrollLeft);
        await finger("touchStart", 0);
        for (let moved = 20; moved <= 120; moved += 20) await finger("touchMove", moved);
        await finger("touchEnd", 140);
        // Moved, and at rest: the strip glides on after the finger. The frames are counted, so a strip that never moves ends the wait too.
        await strip.evaluate(
          (list, from) =>
            new Promise<void>((done) => {
              let last = list.scrollLeft;
              let still = 0;
              let frames = 0;
              const look = (): void => {
                still = list.scrollLeft === last ? still + 1 : 0;
                last = list.scrollLeft;
                frames++;
                if ((still >= 5 && last !== from) || frames > 300) done();
                else requestAnimationFrame(look);
              };
              requestAnimationFrame(look);
            }),
          before,
        );
      };
      for (let at = 0; at < 12; at++) {
        for (let tries = 0; tries < 8 && !(await onScreen(at)); tries++) {
          await swipeToward(at);
        }
        expect(await onScreen(at), `counter ${at}`).toBe(true);
        const { x, y, width, height } = (await counters.nth(at).boundingBox())!;
        await page.touchscreen.tap(x + width / 2, y + height / 2);
        await expect.poll(() => strip.locator('[aria-pressed="true"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        expect(await counters.nth(at).getAttribute("aria-pressed")).toBe("true");
      }
      await counters.nth(11).tap();
      await expect.poll(() => strip.locator('[aria-pressed="true"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    }));

    it.concurrent("brings the chosen counter into view by itself", inGallery(async ({ expect, page, gallery }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · a chosen counter" });
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const [chosen, box] = [await strip.locator('[aria-pressed="true"]').boundingBox(), await strip.boundingBox()];
        expect(chosen!.x).toBeGreaterThanOrEqual(box!.x - 1);
        expect(chosen!.x + chosen!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
      }
      expect(await strip.evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
    }));

    it.concurrent("keeps a chosen counter at zero, in sight as the counts come back, and hands on the focus when it is cleared", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · a chosen counter" });
      const chosen = strip.locator('[aria-pressed="true"]');
      const press = (name: string) => gallery.getByRole("button", { name }).tap();
      await press("Empty the counts");
      expect(await strip.getByRole("button").allInnerTexts()).toEqual(["3 need you", "0 parked"]);
      await press("Fill the counts");
      expect(await strip.getByRole("button").count()).toBe(12);
      const [item, box] = [await chosen.boundingBox(), await strip.boundingBox()];
      expect(item!.x).toBeGreaterThanOrEqual(box!.x - 1);
      expect(item!.x + item!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);

      await press("Empty the counts");
      await chosen.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => strip.getByRole("button").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
      expect(await focused(strip.getByRole("button", { name: "3 need you" }))).toBe(true);
    }));

    it.concurrent("opens a closed fold from a counter, with the place under the header and in focus", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "Builds" });
      const head = gallery.getByRole("button", { name: /^Builds 30/ });
      const failed = gallery.locator("#gallery-failed-build");
      for (const notch of [0, 59]) {
        await page.addStyleTag({ content: `:root { --safe-top: ${notch}px !important }` });
        if ((await head.getAttribute("aria-expanded")) === "true") await head.tap();
        expect(await failed.count()).toBe(0);
        await strip.getByRole("button", { name: "1 failed" }).tap();
        await failed.waitFor();
        const place = await landing(failed);
        expect(place.clear, `with a notch of ${notch}px`).toBe(true);
        expect(place.below).toBeGreaterThanOrEqual(0);
        expect(place.below).toBeLessThan(120);
        expect(await focused(failed)).toBe(true);
      }
      // A sleeping project's banner sticks under the header.
      await page.evaluate(() => {
        const banner = document.createElement("div");
        banner.dataset.sleepBanner = "";
        banner.style.cssText = "position: sticky; height: 40px; z-index: 10; background: red";
        document.querySelector("[data-frame-header]")!.after(banner);
      });
      await strip.getByRole("button", { name: "1 failed" }).tap();
      const under = await landing(failed);
      expect(under.clear).toBe(true);
      expect(under.below).toBeGreaterThanOrEqual(40);

      await strip.getByRole("button", { name: "30 builds" }).tap();
      expect((await landing(head)).clear).toBe(true);
      expect(await head.getAttribute("aria-expanded")).toBe("true");
      expect(await focused(head)).toBe(true);

      await strip.getByRole("button", { name: "7 records" }).tap();
      const records = gallery.locator("#gallery-records");
      expect((await landing(records)).below).toBeGreaterThanOrEqual(0);
      expect(await focused(records)).toBe(true);
    }));

    it.concurrent("keeps a fold as it was left, per key, when the page is left and after a reload", inGallery(async ({ expect, page, gallery }) => {
      const states = () =>
        gallery.locator('[data-slot="fold"]').evaluateAll((folds) => folds.map((fold) => fold.querySelector("button")!.getAttribute("aria-expanded") === "true"));
      const before = await states();
      expect(before.filter(Boolean)).toHaveLength(1);
      await gallery.getByRole("button", { name: /^Accounts/ }).tap();
      await gallery.getByRole("button", { name: /^Coders/ }).tap();
      const left = await states();
      expect(left.map((open, at) => open !== before[at]).filter(Boolean)).toHaveLength(2);

      await gallery.getByRole("list", { name: "Builds" }).getByRole("link", { name: "4 claims" }).tap();
      await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/ownership"));
      await gallery.waitFor({ state: "detached" });
      await page.goBack();
      await gallery.waitFor();
      expect(await states()).toEqual(left);
      await page.reload();
      await gallery.waitFor();
      expect(await states()).toEqual(left);
    }));

    it.concurrent("opens a fold the operator closed when something new needs them", inGallery(async ({ expect, page, gallery }) => {
      const head = gallery.getByRole("button", { name: /^Questions/ });
      // One nobody has turned opens too, and is still open after the page was left.
      await gallery.getByRole("button", { name: "Ask something new" }).tap();
      await gallery.getByText("Question 2").waitFor();
      await page.reload();
      await gallery.waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("true");

      await head.tap();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
      // The second was seen before the reload; the third is new.
      const ask = gallery.getByRole("button", { name: "Ask something new" });
      await ask.tap();
      await gallery.getByRole("button", { name: /^Questions 2/ }).waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
      await ask.tap();
      await gallery.getByText("Question 3").waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("true");
      await head.tap();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
    }));

    it.concurrent("works the strip and the fold by keyboard, and says their state", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · five counters" });
      await strip.getByRole("button", { name: "3 need you" }).focus();
      await page.keyboard.press("Tab");
      const second = strip.getByRole("button", { name: "10 running" });
      expect(await focused(second)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await second.getAttribute("aria-pressed")).toBe("true");
      await page.keyboard.press("Space");
      expect(await second.getAttribute("aria-pressed")).toBe("false");
      // The strip follows the focus to a counter past the edge.
      for (let at = 0; at < 3; at++) await page.keyboard.press("Tab");
      const last = strip.getByRole("button").nth(4);
      expect(await focused(last)).toBe(true);
      const [end, box] = [await last.boundingBox(), await strip.boundingBox()];
      // The browser scrolls by whole pixels, and the widths are not whole.
      expect(end!.x + end!.width).toBeLessThanOrEqual(box!.x + box!.width + 2);

      const gates = gallery.getByRole("heading", { level: 3 }).getByRole("button", { name: "Gates 3 Failed: 1 failed on main", exact: true });
      await gates.focus();
      expect(await gates.getAttribute("aria-expanded")).toBe("false");
      await page.keyboard.press("Enter");
      const open = gallery.getByRole("button", { name: "Gates 3 1 failed on main", exact: true });
      expect(await open.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Space");
      expect(await gates.getAttribute("aria-expanded")).toBe("false");
    }));

    it.concurrent("draws a title of 120 characters on two lines in the row, and whole in the sheet", inGallery(async ({ expect, page, sheet, row, openRow }) => {
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const title = row(LONG).getByText(LONG);
        const lines = await title.evaluate((text) => text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight));
        expect(Math.round(lines), `at ${screen.width}px`).toBe(2);
        await openRow(LONG);
        const heading = sheet.getByRole("heading", { name: LONG });
        expect((await heading.innerText()).length).toBe(120);
        expect(await heading.evaluate((text) => text.scrollHeight <= text.clientHeight && text.scrollWidth <= text.clientWidth)).toBe(true);
        await page.goBack();
        await sheet.waitFor({ state: "detached" });
      }
    }));

    it.concurrent("goes back one step at a time: the second view, the sheet, and only then the page", inGallery(async ({ expect, page, sheet, row, inSheet, focused, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(200);
      const button = inSheet("Read the log");
      await button.scrollIntoViewIfNeeded();
      const at = await scrolled();
      expect(at).toBeGreaterThan(0);
      await button.tap();
      await sheet.getByRole("heading", { name: /^Log of/ }).waitFor();
      await scrollSheet(50);

      await page.goBack();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      expect(await scrolled()).toBe(at);
      expect(await focused(button)).toBe(true);

      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await expect.poll(() => focused(row(LONG)), { timeout: RENDER_TIMEOUT_MS }).toBe(true);

      // The blank page the tab opened on.
      await page.goBack();
      await expect.poll(() => page.url(), { timeout: RENDER_TIMEOUT_MS }).toBe("about:blank");
    }));

    it.concurrent("closes from the second view in one tap, leaves nothing for Back, and opens again", inGallery(async ({ expect, page, sheet, inSheet, openRow }) => {
      await openRow(LONG);
      await inSheet("Read the log").tap();
      await inSheet("Back").waitFor();
      // Twice in one turn, as an impatient thumb does.
      await inSheet("Close").evaluate((button) => {
        (button as HTMLElement).click();
        (button as HTMLElement).click();
      });
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await openRow("Rebuild the search index");
      expect(await sheet.getByRole("heading", { name: "Rebuild the search index" }).count()).toBe(1);
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
    }));

    it.concurrent("keeps its place through a refresh, and stays open over a record that is gone", inGallery(async ({ expect, sheet, row, inSheet, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(120);
      await inSheet("Refresh").tap();
      await sheet.getByText("2 times").waitFor();
      expect(await scrolled()).toBe(120);

      await inSheet("Take off the list").tap();
      await sheet.getByRole("status").getByText("no longer in the list").waitFor();
      expect(await row(LONG).count()).toBe(0);
      expect(await sheet.getByRole("heading", { name: LONG }).count()).toBe(1);
      expect(await scrolled()).toBe(120);
      expect(await inSheet("Refresh").isDisabled()).toBe(true);
      await inSheet("Close").tap();
      await sheet.waitFor({ state: "detached" });
    }));

    it.concurrent("swaps to another record without closing, and gives the focus to that one's row", inGallery(async ({ expect, page, sheet, row, inSheet, focused, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(120);
      await inSheet("Next").tap();
      await sheet.getByRole("heading", { name: "Nightly backup of the shared store" }).waitFor();
      expect(await scrolled()).toBe(0);
      // This one has nothing to do, so no foot.
      expect(await sheet.locator("[data-sheet-foot]").count()).toBe(0);
      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await expect.poll(() => focused(row(/^Nightly backup/)), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    }));

    it.concurrent("closes with its record where the page asks for that, but not while the list is read again", inGallery(async ({ expect, page, gallery, sheet, row, inSheet, openRow }) => {
      await openRow(/^A leftover checkout/);
      await inSheet("Read again").tap();
      await drawn(page);
      await inSheet("Remove").tap();
      await sheet.waitFor({ state: "detached" });
      await gallery.getByText("No leftover").waitFor();
      expect(await row(/^A leftover checkout/).count()).toBe(0);
    }));

    it.concurrent("stays under a ticket when its record goes, and closes once the ticket is closed", inGallery(async ({ expect, page, sheet, openRow }) => {
      const ticket = page.locator("[data-panel-sheet]");
      await openRow(/^A leftover checkout/);
      await sheet.getByRole("link").tap();
      await ticket.waitFor();
      // Out of a finger's reach under the ticket: it stands for a read that comes back without the record.
      await sheet.locator("[data-sheet-foot] button", { hasText: "Remove" }).evaluate((button: HTMLButtonElement) => button.click());
      await sheet.getByText("This is no longer in the list.", { exact: false }).waitFor({ state: "attached" });
      // A wrong step back lands a moment later, and would close the ticket.
      await still(page);
      expect(await ticket.count()).toBe(1);
      expect(new URL(page.url()).search).not.toBe("");
      await page.goBack();
      await ticket.waitFor({ state: "detached" });
      await sheet.waitFor({ state: "detached" });
    }));

    it.concurrent("lies under a ticket opened from it, also after a reload, and Back returns to it", inGallery(async ({ expect, page, gallery, sheet, openRow }) => {
      const ticket = page.locator("[data-panel-sheet]");
      await openRow(LONG);
      await sheet.getByRole("link", { name: /^#\d+$/ }).tap();
      await ticket.waitFor();
      expect(await sheet.count()).toBe(1);
      await page.goBack();
      await ticket.waitFor({ state: "detached" });
      await sheet.getByRole("heading", { name: LONG }).waitFor();

      await sheet.getByRole("link", { name: /^#\d+$/ }).tap();
      await ticket.waitFor();
      await page.reload();
      await ticket.waitFor();
      await gallery.waitFor({ state: "attached" });
      expect(await sheet.count()).toBe(0);
      await page.goBack();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
    }));

    it.concurrent("opens straight on a second view, and leaves it in one Close", inGallery(async ({ expect, page, sheet, inSheet, row, openRow }) => {
      const before = await page.evaluate(() => history.length);
      await openRow(/^Sweep of every/);
      await inSheet("Back").waitFor();
      expect(await page.evaluate(() => history.length)).toBe(before + 2);
      await inSheet("Close").tap();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      expect(await row(/^Sweep of every/).count()).toBe(1);
    }));

    it.concurrent("opens and stays usable where the address names a ticket and the panel has room for it", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto(`${demo!.origin}${STATES}?ticket=4160`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      await openRow(LONG);
      await page.reload();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      expect(await sheet.count()).toBe(1);
    }));

    it.concurrent("gives a swapped record its own place, not the one of the record before", inGallery(async ({ expect, page, sheet, inSheet, scrolled, scrollSheet, openRow }) => {
      await openRow("Rebuild the search index");
      await scrollSheet(200);
      await inSheet("Read the log").evaluate((button) => (button as HTMLElement).click());
      await inSheet("Back").tap();
      await inSheet("Next").waitFor();
      expect(await scrolled()).toBe(200);
      await inSheet("Next").tap();
      await sheet.getByRole("heading", { name: "Export the month's invoices" }).waitFor();
      await inSheet("Read the log").evaluate((button) => (button as HTMLElement).click());
      await sheet.getByRole("heading", { name: /^Log of Export/ }).waitFor();
      await page.goBack();
      await inSheet("Next").waitFor();
      // After the router has put back what it remembers, which is a frame or two later.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(await scrolled()).toBe(0);
    }));

    it.concurrent("stays under the notch when it stands on the demo's bar", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.addStyleTag({ content: ":root { --safe-top: 59px !important; --demo-banner-height: 94px !important }" });
      const edges = () => sheet.evaluate((element) => [element.getBoundingClientRect().top, element.getBoundingClientRect().bottom].map(Math.round));
      for (const name of [LONG, /^Nightly review/]) {
        await openRow(name);
        await expect.poll(async () => (await edges())[1], { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 94);
        expect((await edges())[0]).toBeGreaterThanOrEqual(59);
        await page.goBack();
        await sheet.waitFor({ state: "detached" });
      }
    }));

    it.concurrent("keeps the foot above the keyboard and clear of the home bar, inside the screen", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.addStyleTag({ content: ":root { --safe-top: 59px !important; --safe-bottom: 34px !important }" });
      const foot = () => sheet.locator("[data-sheet-foot]").evaluate((element) => Math.round(element.getBoundingClientRect().bottom));
      const box = () => sheet.evaluate((element) => ({ top: Math.round(element.getBoundingClientRect().top), height: Math.round(element.getBoundingClientRect().height) }));
      await openRow(LONG);
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 34);
      expect((await box()).height).toBeLessThanOrEqual(Math.ceil(844 * 0.9));
      await page.goBack();
      await sheet.waitFor({ state: "detached" });

      await openRow(/^Nightly review/);
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 34);
      expect((await box()).top).toBeGreaterThanOrEqual(59);
      // What a phone does when its keyboard opens: the page stays as tall, and less of it is seen.
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: 500 });
        window.visualViewport!.dispatchEvent(new Event("resize"));
      });
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(500);
      expect((await box()).top).toBeGreaterThanOrEqual(59);
    }));

    describe("the filter sheet", () => {
      const example = (gallery: Locator, name: string): Locator => gallery.locator("figure", { hasText: `filter sheet · ${name}` });
      const titles = (figure: Locator): Promise<string[]> => figure.getByText(/^Check \d$/).allTextContents();

      it.concurrent("has no fault at either width, with every choice 44 px high", inGallery(async ({ expect, page, gallery, sheet }) => {
        const problems: string[] = [];
        for (const name of ["none active", "three active", "a page in Spanish"]) {
          const button = example(gallery, name).locator('[data-slot="filter-button"]');
          expect(Math.round((await button.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
          await button.tap();
          await sheet.waitFor();
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${name} at ${screen.width}px: ${rule}: ${element} (${detail})`);
            const boxes = await sheet.locator('[data-slot="filter-choice"], [data-sheet-foot] button').evaluateAll((all) =>
              // Rounded: the browser places a box on fractions, and 44 can come out a hair less.
              all.map((one) => ({ height: Math.round(one.getBoundingClientRect().height), right: one.getBoundingClientRect().right })),
            );
            expect(boxes).toHaveLength(13);
            for (const { height, right } of boxes) {
              expect(height, `${name} at ${screen.width}px`).toBeGreaterThanOrEqual(44);
              expect(right, `${name} at ${screen.width}px`).toBeLessThanOrEqual(screen.width - 16);
            }
          }
          await page.goBack();
          await sheet.waitFor({ state: "detached" });
        }
        expect(problems, problems.join("\n")).toEqual([]);
      }));

      it.concurrent("keeps the button 44 px high on the pages whose controls are 32", inGallery(async ({ expect, gallery }) => {
        const height = (mark: string): Promise<number> =>
          gallery.evaluate((section, name) => {
            section.setAttribute(name, "");
            const { height } = section.querySelector('[data-slot="filter-button"]')!.getBoundingClientRect();
            section.removeAttribute(name);
            return Math.round(height);
          }, mark);
        for (const mark of ["data-thumb", "data-report-page"]) expect(await height(mark), mark).toBe(44);
      }));

      it.concurrent("counts each pick at once, keeps the picks when it closes, and Clear brings back everything", inGallery(async ({ expect, page, gallery, sheet, inSheet, focused }) => {
        const figure = example(gallery, "none active");
        const button = figure.locator('[data-slot="filter-button"]');
        const named = (name: string): Promise<void> => gallery.page().locator(`[data-slot="filter-button"][aria-label="${name}"][data-record^="gallery-filters:"]`).waitFor({ state: "attached" });
        const choice = (role: "radio" | "button", name: RegExp): Locator => sheet.getByRole(role, { name });
        expect(await button.textContent()).toBe("Filter");
        await button.tap();
        await inSheet("Show 9").waitFor();

        const failed = choice("radio", /^failed/);
        await failed.tap();
        await inSheet("Show 3").waitFor();
        expect(await failed.getAttribute("aria-checked")).toBe("true");
        await named("Filter, 1 active");
        // The chosen one tapped again stays: one of them is always on.
        await failed.tap();
        expect(await failed.getAttribute("aria-checked")).toBe("true");

        const ada = choice("button", /^ada/);
        const bruno = choice("button", /^bruno/);
        await ada.tap();
        await inSheet("Show 1").waitFor();
        await bruno.tap();
        await inSheet("Show 2").waitFor();
        expect([await ada.getAttribute("aria-pressed"), await bruno.getAttribute("aria-pressed")]).toEqual(["true", "true"]);
        // Two loops are one filter, and an order is none.
        await named("Filter, 2 active");
        await choice("radio", /^oldest first/).tap();
        await named("Filter, 2 active");

        await inSheet("Show 2").tap();
        await sheet.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(STATES);
        await expect.poll(() => focused(button), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        expect(await button.textContent()).toBe("Filter2");
        expect(await titles(figure)).toEqual(["Check 5", "Check 1"]);

        await button.tap();
        await inSheet("Clear").tap();
        await inSheet("Show 9").waitFor();
        await named("Filter");
        expect(await focused(inSheet("Clear"))).toBe(true);
        expect(await choice("radio", /^oldest first/).getAttribute("aria-checked")).toBe("true");
        await inSheet("Close").tap();
        await sheet.waitFor({ state: "detached" });
        expect(await titles(figure)).toHaveLength(9);
      }));

      it.concurrent("says that nothing matches instead of Show 0, in the page's words", inGallery(async ({ expect, gallery, sheet, inSheet }) => {
        for (const [name, open, none, clear, all] of [
          ["none active", "Filter", "No results", "Clear", "Show 9"],
          ["a page in Spanish", "Filtrar", "Sin resultados", "Limpiar", "Ver 9"],
        ] as const) {
          const figure = example(gallery, name);
          await figure.getByRole("searchbox").fill("nothing like this");
          await figure.getByRole("button", { name: open, exact: true }).tap();
          await sheet.locator("[data-sheet-foot]").getByRole("status").getByText(none, { exact: true }).waitFor();
          expect(await sheet.locator("[data-sheet-foot]").getByRole("button").allTextContents()).toEqual([clear]);
          await inSheet(clear).tap();
          await inSheet(all).tap();
          await sheet.waitFor({ state: "detached" });
          expect(await titles(figure)).toHaveLength(9);
        }
      }));

      it.concurrent("opens with the choices that are on, and the button says how many filters", inGallery(async ({ expect, gallery, sheet }) => {
        await example(gallery, "three active").getByRole("button", { name: "Filter, 3 active" }).tap();
        await sheet.waitFor();
        const on = await sheet.locator('[data-slot="filter-choice"][data-state="on"]').allTextContents();
        expect(on.map((words) => words.replace(/ \d+$/, ""))).toEqual(["failed", "ada", "bruno", "nightly", "newest first"]);
      }));
    });
  });
});
