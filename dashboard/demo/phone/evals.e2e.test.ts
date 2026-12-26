// @vitest-environment node
/**
 * The phone tests of Evals, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `evals.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { EvalInboxWriteResult, EvalStartResult } from "../../contracts";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import SCREEN from "./evals.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, onEachScreen, phoneSuite, SCREENS, settled, still, stillPhone, stoodStill } from "./suite";

/** What the tests of the eval runs and of their cases share. */
function evalRuns() {
  const EVALS = ofProject("/evals");
  const rows = (page: Page): Locator => page.locator('[data-record^="evals-run:"]');
  const rowOf = (page: Page, dir: string): Locator => page.locator(`[data-record="evals-run:${dir}"]`);
  const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
  const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]");
  const foldOf = (page: Page, title: string): Locator => sheetOf(page).locator('[data-slot="fold"]').filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`^${title}`) }) });
  const headerOf = (page: Page, title: string): Locator => foldOf(page, title).getByRole("heading", { level: 3 }).getByRole("button");
  const showAll = (page: Page): Locator => page.locator("[data-page-body]").getByRole("button", { name: /^Show all \d+$/ });
  const said = (text: string): string => text.replace(/\s+/g, " ").trim();

  /** `before` runs ahead of the page's own code. */
  async function onRuns(screen: { width: number; height: number }, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> {
    const context = await stillPhone();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await page.setViewportSize(screen);
      await before?.(page);
      await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      // The demo's own bar covers the foot of a sheet; no phone has it.
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      await rows(page).first().waitFor();
      await check(page);
    } finally {
      await context.close();
    }
  }

  async function openRun(page: Page, dir: string): Promise<void> {
    if ((await rowOf(page, dir).count()) === 0) await showAll(page).tap();
    await rowOf(page, dir).tap();
    await sheetOf(page).waitFor();
    await still(page);
  }

  async function closeRun(page: Page): Promise<void> {
    await sheetOf(page).getByRole("button", { name: "Close" }).tap();
    await sheetOf(page).waitFor({ state: "detached" });
  }

  /** The scroll box of the view in sight: the run's stays under a case's, hidden. */
  const boxIn = (page: Page): Locator => sheetOf(page).locator("[data-scroll-restoration-id]:not([hidden])");
  /** What reaches past the side of the sheet's own box, which scrolls up and down only. */
  const sideways = (page: Page): Promise<number> => boxIn(page).evaluate((box) => box.scrollWidth - box.clientWidth);

  /** Answers one of the page's writes, which the demo refuses, and keeps what was sent. */
  async function answerWrite(page: Page, path: string, answer: unknown, held = false): Promise<void> {
    await page.evaluate(
      ([end, given, waits]) => {
        const seen = window as Window & { __sent?: unknown[]; __answer?: () => void };
        seen.__sent = [];
        const asked = waits ? new Promise<void>((resolve) => (seen.__answer = resolve)) : null;
        const real = window.fetch;
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (!pathname.endsWith(end)) return real(input, init);
          seen.__sent!.push(JSON.parse(String(init?.body)));
          await asked;
          return Response.json(given);
        }) as typeof window.fetch;
      },
      [path, answer, held] as const,
    );
  }
  /** Lets a `held` answer go. */
  const letAnswer = (page: Page): Promise<void> => page.evaluate(() => (window as Window & { __answer?: () => void }).__answer!());
  const sent = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as Window & { __sent?: unknown[] }).__sent ?? []);

  return { EVALS, rows, rowOf, sheetOf, footOf, foldOf, headerOf, showAll, said, onRuns, openRun, closeRun, boxIn, sideways, answerWrite, letAnswer, sent };
}

phoneSuite(SCREEN, () => {
  describe("the New run sheet (#1052)", () => {
    const EVALS = ofProject("/evals");
    const newRun = (page: Page): Locator => page.locator("[data-action-bar]").getByRole("button", { name: "New run" });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]");
    /** The folds of the sheet, in its order: the arms, then Judging & limits. */
    const foldsOf = (page: Page): Locator => sheetOf(page).locator('[data-slot="collapsible-trigger"]');
    const armOf = (page: Page, index: number): Locator => sheetOf(page).locator('[data-slot="collapsible"]').nth(index);
    /** An arm's Name: its label also holds the problem, so it is found by its place. */
    const nameOf = (page: Page, index: number): Locator => armOf(page, index).locator("input").first();
    const prsOf = (page: Page): Locator => sheetOf(page).getByPlaceholder("2731, 2740");
    const foldStates = (page: Page): Promise<(string | null)[]> => foldsOf(page).evaluateAll((all) => all.map((fold) => fold.getAttribute("aria-expanded")));
    const expectFolds = (page: Page, open: readonly boolean[]): Promise<void> =>
      expect.poll(() => foldStates(page), { timeout: RENDER_TIMEOUT_MS }).toEqual(open.map(String));

    /** The demo's own bar covers the foot of a sheet; no phone has it. */
    const withoutBanner = async (page: Page): Promise<void> => {
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
    };

    /** Runs `check` on the drawn page of a context of its own, so no typed form is left from another. */
    async function onEvals(screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await withoutBanner(page);
        await settled(page, screen.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    async function openForm(page: Page): Promise<void> {
      await newRun(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    async function closeForm(page: Page): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    async function choose(page: Page, field: string, option: string): Promise<void> {
      await sheetOf(page).getByRole("combobox", { name: field, exact: true }).tap();
      await page.getByRole("option", { name: option, exact: true }).tap();
      await page.getByRole("listbox").waitFor({ state: "detached" });
    }

    async function expectInScreen(page: Page, control: Locator, what: string): Promise<void> {
      const screen = page.viewportSize()!;
      const { x, y, width, height } = await boxOf(control);
      expect([x >= 0, y >= 0, x + width <= screen.width + 1, y + height <= screen.height + 1], `${what} at ${screen.width} by ${screen.height}`).toEqual([true, true, true, true]);
    }

    /** Answers the page's two writes, which the demo refuses, and keeps what they sent. */
    async function answerWrites(page: Page, answers: { start?: EvalStartResult; add?: EvalInboxWriteResult; held?: boolean }): Promise<void> {
      await page.evaluate((given) => {
        const seen = window as Window & { __sent?: { path: string; body: unknown }[]; __answer?: () => void };
        seen.__sent = [];
        const held = given.held === true ? new Promise<void>((resolve) => { seen.__answer = resolve; }) : null;
        const real = window.fetch;
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          const answer = pathname.endsWith("/evals/start") ? given.start : pathname.endsWith("/evals/inbox/add") ? given.add : undefined;
          if (answer === undefined) return real(input, init);
          seen.__sent!.push({ path: pathname, body: JSON.parse(String(init?.body)) });
          await held;
          return Response.json(answer);
        }) as typeof window.fetch;
      }, answers);
    }
    /** Lets a held answer go. */
    const letAnswer = (page: Page): Promise<void> => page.evaluate(() => (window as Window & { __answer?: () => void }).__answer!());
    const sent = (page: Page): Promise<{ path: string; body: unknown }[]> =>
      page.evaluate(() => (window as Window & { __sent?: { path: string; body: unknown }[] }).__sent ?? []);

    it("leaves no field on the page, and keeps its button above the bottom bar while the page scrolls", async () => {
      await onEachScreen(EVALS, async (page, width) => {
        await withoutBanner(page);
        await settled(page, width);
        expect(await page.locator("[data-page-body]").count()).toBe(1);
        expect(await page.locator("[data-page-body]").locator("input, select, textarea, [role=combobox]").count()).toBe(0);
        const before = await boxOf(newRun(page));
        expect(before.height).toBeGreaterThanOrEqual(44);
        const scrolled = await page.evaluate(() => {
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
          return window.scrollY;
        });
        expect(scrolled).toBeGreaterThan(0);
        await settled(page, width);
        expect(await boxOf(newRun(page))).toEqual(before);
        expect(before.y + before.height).toBeLessThanOrEqual((await boxOf(page.locator("[data-bottom-bar]"))).y);
      }, stillPhone);
    });

    it("is off until the first read of the runs answers", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript(() => {
          const seen = window as Window & { __letGo?: () => void };
          const held = new Promise<void>((resolve) => {
            seen.__letGo = resolve;
          });
          // The demo puts its `fetch` in place before the page's first read, so this waits for that one and wraps it.
          let current = window.fetch;
          Object.defineProperty(window, "fetch", {
            configurable: true,
            get: () => current,
            set: (answered: typeof window.fetch) => {
              current = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
                if (/^\/api\/(.*\/)?evals$/.test(pathname)) await held;
                return answered(input, init);
              }) as typeof window.fetch;
            },
          });
        });
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        await newRun(page).waitFor();
        // The page's other reads are in, so only the held one keeps it off.
        await expect.poll(() => page.getByRole("tab", { name: /^Inbox/ }).textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Inbox\d+$/);
        expect(await newRun(page).isDisabled()).toBe(true);
        await page.evaluate(() => (window as Window & { __letGo?: () => void }).__letGo!());
        await expect.poll(() => newRun(page).isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      } finally {
        await context.close();
      }
    });

    it("has the tabs that wait for an answer in view with their counts, and the arrow keys take them as drawn", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const strip = page.locator("[data-tab-strip]");
        const whole = (): Promise<string[]> =>
          strip.evaluate((list) => {
            const outer = list.getBoundingClientRect();
            return [...list.children]
              .filter((tab) => tab.getBoundingClientRect().left >= outer.left - 1 && tab.getBoundingClientRect().right <= Math.min(outer.right, window.innerWidth) + 1)
              .map((tab) => tab.textContent ?? "");
          });
        await expect.poll(async () => (await whole()).slice(0, 3), { timeout: RENDER_TIMEOUT_MS }).toEqual(["Runs", expect.stringMatching(/^Inbox\d+$/), expect.stringMatching(/^Proposals\d+$/)]);

        const drawn = await strip.evaluate((list) =>
          [...list.children].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((tab) => tab.firstChild?.textContent ?? ""),
        );
        const chosen = (): Promise<(string | undefined)[]> =>
          strip.evaluate((list) => [list.querySelector('[aria-selected="true"]')?.firstChild?.textContent ?? undefined, document.activeElement?.firstChild?.textContent ?? undefined]);
        await strip.getByRole("tab", { name: "Runs" }).focus();
        for (const name of drawn.slice(1)) {
          await page.keyboard.press("ArrowRight");
          await expect.poll(chosen, { timeout: RENDER_TIMEOUT_MS }).toEqual([name, name]);
        }
        expect(drawn).toEqual(["Runs", "Inbox", "Proposals", "Test set", "Suggestions"]);
      });
    });

    it.each(SCREENS)("opens on the source, one line for each arm and one for the judging, each opened by a tap, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        await openForm(page);
        expect(await sheetOf(page).getByRole("combobox", { name: "Source" }).innerText()).toBe("Merged PRs");
        expect(await foldsOf(page).allInnerTexts()).toEqual([
          "live, live, no overlay",
          "candidate, live, no overlay",
          expect.stringMatching(/^Judging & limits\s+opus, luna, \S.* · 2 repeats · 90-min cap$/),
        ]);
        await expectFolds(page, [false, false, false]);
        for (let at = 0; at < 3; at += 1) {
          expect(await armOf(page, at).locator("input").count()).toBe(0);
          expect((await boxOf(foldsOf(page).nth(at))).height).toBeGreaterThanOrEqual(44);
          await foldsOf(page).nth(at).tap();
          await expectFolds(page, [true, at >= 1, at >= 2]);
          await armOf(page, at).locator("input").first().waitFor();
        }
        expect(await nameOf(page, 0).inputValue()).toBe("live");
        expect(await nameOf(page, 1).inputValue()).toBe("candidate");
      });
    });

    it("keeps an arm with a problem open, and opens a closed one that gets a problem", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        await foldsOf(page).first().tap();
        await nameOf(page, 0).fill("");
        await armOf(page, 0).getByText("Name the arm", { exact: true }).waitFor();
        // Forced: the row says it is disabled, and a finger lands on it all the same.
        await foldsOf(page).first().tap({ force: true });
        await expectFolds(page, [true, false, false]);
        expect(await armOf(page, 0).getByText("Name the arm", { exact: true }).isVisible()).toBe(true);

        // The second arm is the one that repeats a name, though the first was typed in.
        await nameOf(page, 0).fill("candidate");
        await armOf(page, 1).getByText("Another arm is named candidate", { exact: true }).waitFor();
        await expectFolds(page, [true, true, false]);
        // Fixed, it stays open until it is tapped.
        await nameOf(page, 0).fill("live");
        await armOf(page, 1).getByText("Another arm is named candidate", { exact: true }).waitFor({ state: "detached" });
        await expectFolds(page, [true, true, false]);
        await foldsOf(page).nth(1).tap();
        await expectFolds(page, [true, false, false]);
      });
    });

    it("keeps each arm's own fold when the one before it is removed", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        await foldsOf(page).first().tap();
        // A new arm comes open.
        await sheetOf(page).getByRole("button", { name: "Arm", exact: true }).tap();
        await expectFolds(page, [true, false, true, false]);
        await sheetOf(page).getByRole("button", { name: "Remove arm live" }).tap();
        await expectFolds(page, [false, true, false]);
        expect((await foldsOf(page).allInnerTexts()).slice(0, 2)).toEqual(["candidate, live, no overlay", "arm-3, live, no overlay"]);
        expect(await nameOf(page, 1).inputValue()).toBe("arm-3");
        await foldsOf(page).first().tap();
        await sheetOf(page).getByRole("button", { name: "Remove arm candidate" }).tap();
        await expectFolds(page, [true, false]);
        expect(await sheetOf(page).getByRole("button", { name: "Remove arm arm-3" }).isDisabled()).toBe(true);
      });
    });

    it.each(SCREENS)("keeps the estimate, why Start is off and both buttons in the screen, with every field open, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        const { width } = screen;
        await openForm(page);
        await sheetOf(page).getByRole("button", { name: "Set them" }).tap();
        for (const fold of await foldsOf(page).all()) await fold.tap();
        await expectFolds(page, [true, true, true]);
        const estimate = footOf(page).getByText(/\d trials? · .* judge calls?$/);
        const check = async (): Promise<void> => {
          const body = await sheetOf(page).locator("[data-scroll-restoration-id]").evaluate((box) => {
            box.scrollTop = box.scrollHeight;
            return { hidden: box.scrollHeight - box.clientHeight, left: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop), room: box.clientHeight };
          });
          expect(body.hidden).toBeGreaterThan(0);
          expect(body.left).toBeLessThanOrEqual(1);
          expect(body.room, "room left for the fields").toBeGreaterThan(100);
          await expectInScreen(page, estimate, "the estimate");
          await expectInScreen(page, footOf(page).getByText(/^Name the merged PR numbers/), "why Start is off");
          for (const name of ["Start", "Add to inbox"]) {
            const button = footOf(page).getByRole("button", { name, exact: true });
            await expectInScreen(page, button, name);
            expect(await button.isDisabled(), name).toBe(true);
          }
          const lines = await estimate.evaluate((text) => Math.round(text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight)));
          expect(lines, `lines of the estimate at ${width}px`).toBeLessThanOrEqual(2);
        };
        await check();
        if (width !== SCREENS[0].width) return;
        // What an open keyboard leaves.
        await page.setViewportSize({ width, height: 500 });
        await settled(page, width);
        await still(page);
        await check();
      });
    });

    it("draws the fields of each source, and no other's", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        const cap = sheetOf(page).getByLabel("Tickets (cap)");
        const cases = sheetOf(page).getByRole("combobox", { name: "Cases" });
        const drawn = async (): Promise<boolean[]> => [await prsOf(page).isVisible(), await cap.isVisible(), await cases.isVisible()];
        expect(await drawn()).toEqual([true, false, false]);

        await choose(page, "Source", "A clerk's person tickets");
        await cap.waitFor();
        expect(await drawn()).toEqual([false, true, false]);
        expect(await sheetOf(page).getByRole("combobox", { name: "Clerk" }).innerText()).toBe("clara");
        expect(await sheetOf(page).getByLabel("Since (optional)").isVisible()).toBe(true);
        expect(await sheetOf(page).getByLabel(/^Checkout of /).count()).toBe(2);

        await choose(page, "Source", "Test set");
        await cases.waitFor();
        expect(await drawn()).toEqual([false, false, true]);
        expect(await sheetOf(page).getByRole("checkbox").count()).toBe(0);
        await choose(page, "Cases", "Hand-picked");
        await sheetOf(page).getByRole("checkbox").first().waitFor();
        await footOf(page).getByText("Pick at least one case.").waitFor();
      });
    });

    it("turns Start on for a named PR, and keeps the number over a close and a reload", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const start = footOf(page).getByRole("button", { name: "Start", exact: true });
        await openForm(page);
        expect(await start.isDisabled()).toBe(true);
        await prsOf(page).fill("2731");
        await expect.poll(() => start.isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await closeForm(page);
        await openForm(page);
        expect(await prsOf(page).inputValue()).toBe("2731");
        await closeForm(page);

        await page.reload({ timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await withoutBanner(page);
        await openForm(page);
        expect(await prsOf(page).inputValue()).toBe("2731");
        expect(await start.isEnabled()).toBe(true);
      });
    });

    it.each(SCREENS)("closes on a started run and opens that run's sheet, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        // Behind "Show all", so its row is not on the page.
        const id = "eval-50";
        await answerWrites(page, { start: { ok: true, id } });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
        await sheetOf(page).getByRole("heading", { name: "PR #756", exact: true }).waitFor();
        expect(await prsOf(page).count()).toBe(0);
        await closeForm(page);
        expect(await page.getByText(`Started ${id}.`, { exact: true }).count()).toBe(1);
        expect(await sent(page)).toEqual([
          { path: `/api/p/${SHOWCASE_ID}/evals/start`, body: { plan: expect.objectContaining({ arms: expect.anything() }) } },
        ]);
      });
    });

    it("closes on a plan added to the inbox, says so over the runs, and sends the reason", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await answerWrites(page, { add: { ok: true } });
        await page.getByRole("button", { name: /^Show all \d+$/ }).tap();
        // From far down the runs, where what is said over them is out of sight.
        await page.evaluate(() => window.scrollTo({ top: 3000, behavior: "instant" }));
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).fill("After the release");
        await footOf(page).getByRole("button", { name: "Add", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        const said = page.locator("[data-page-body]").getByText(/^Added to the inbox\./);
        await said.waitFor();
        await expect.poll(async () => (await boxOf(said)).y, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(48);
        await expectInScreen(page, said, "the answer");
        const { y, height } = await boxOf(said);
        expect(y + height).toBeLessThanOrEqual((await boxOf(page.locator('[data-record^="evals-run:"]').first())).y);
        // On the answer, and not on the button the sheet gives the focus back to.
        await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? ""), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Added to the inbox\./);
        expect(await sent(page)).toEqual([
          { path: `/api/p/${SHOWCASE_ID}/evals/inbox/add`, body: { plan: expect.objectContaining({ arms: expect.anything() }), reason: "After the release" } },
        ]);
      });
    });

    it.each(SCREENS)("stays open on a refusal of either send, with the words over the buttons, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        await answerWrites(page, { start: { ok: false, why: "PR 2731 is not merged." }, add: { ok: false, why: "The inbox is full." } });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
        const notStarted = footOf(page).getByText("Not started: PR 2731 is not merged.");
        await notStarted.waitFor();
        await expectInScreen(page, notStarted, "the refusal to start");
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");

        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        const add = footOf(page).getByRole("button", { name: "Add", exact: true });
        await add.tap();
        const notAdded = footOf(page).getByText("Not added: The inbox is full.");
        await notAdded.waitFor();
        await expectInScreen(page, notAdded, "the refusal to add");
        await expectInScreen(page, add, "Add");
        expect(await notStarted.count()).toBe(0);
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
        expect(await prsOf(page).inputValue()).toBe("2731");
      });
    });

    it("keeps the open sheet, the send on its way and its answer when the phone is turned", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await answerWrites(page, { add: { ok: false, why: "The inbox is full." }, held: true });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).fill("After the release");
        await footOf(page).getByRole("button", { name: "Add", exact: true }).tap();
        const adding = footOf(page).getByRole("button", { name: "Adding…", exact: true });
        await adding.waitFor();
        await page.setViewportSize({ width: 844, height: 390 });
        // The desktop's card is drawn under the sheet by now.
        await page.locator("[data-action-bar]").waitFor({ state: "detached" });
        expect(await adding.isDisabled()).toBe(true);
        expect(await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).inputValue()).toBe("After the release");
        await letAnswer(page);
        await footOf(page).getByText("Not added: The inbox is full.").waitFor();
        expect(await sent(page)).toHaveLength(1);
      });
    });

    it("opens a run that starts after the sheet was closed, from another tab too, and leaves a sheet opened since alone", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const id = "eval-50";
        const tab = (name: RegExp): Locator => page.getByRole("tab", { name });
        const sendAndLeave = async (): Promise<void> => {
          await answerWrites(page, { start: { ok: true, id }, held: true });
          await openForm(page);
          await prsOf(page).fill("2731");
          await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
          await footOf(page).getByRole("button", { name: "Starting…", exact: true }).waitFor();
          await closeForm(page);
          await tab(/^Inbox/).tap();
          await newRun(page).waitFor({ state: "detached" });
        };
        await sendAndLeave();
        await letAnswer(page);
        const run = sheetOf(page).getByRole("heading", { name: "PR #756", exact: true });
        await run.waitFor();
        expect(await page.locator('[role="tab"][aria-selected="true"]').textContent()).toBe("Runs");
        await closeForm(page);
        // The focus goes back to the tabs, and the one that gets it is the one that shows.
        expect(await page.locator('[role="tab"][aria-selected="true"]').textContent()).toBe("Runs");

        await sendAndLeave();
        await tab(/^Runs/).tap();
        await openForm(page);
        await letAnswer(page);
        await expect.poll(async () => (await sent(page)).length, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        // The answer has been drawn once the form may send again; the run would come over it in the next frame.
        await footOf(page).getByRole("button", { name: "Start", exact: true }).waitFor();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await prsOf(page).waitFor();
        expect(await run.count()).toBe(0);
      });
    });

    it("is not on a desktop: the form is a card on the page, and the tabs keep their order", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const names = await page.locator("[data-tab-strip]").getByRole("tab").evaluateAll((tabs) => tabs.map((tab) => tab.firstChild?.textContent));
        expect(names).toEqual(["Runs", "Test set", "Suggestions", "Inbox", "Proposals"]);
        const card = page.locator('[data-page-body] [data-slot="card"]').filter({ hasText: "New A/B on a merged PR" });
        expect(await card.count()).toBe(1);
        expect(await card.getByPlaceholder("2731, 2740").isVisible()).toBe(true);
        expect(await card.getByRole("button", { name: "Start", exact: true }).isVisible()).toBe(true);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        expect(await page.getByRole("button", { name: "New run" }).count()).toBe(0);
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the eval runs (#1053)", () => {
    const { EVALS, rows, rowOf, sheetOf, footOf, foldOf, headerOf, showAll, said, onRuns, openRun, closeRun, sideways, answerWrite, sent } = evalRuns();

    it.each(SCREENS)("open on what is going, then the last five that ended with who won, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        const lists = page.locator('[data-page-body] [data-slot="record-list"]');
        expect(await lists.locator("p").allInnerTexts()).toEqual(["Running 3", expect.stringMatching(/^Ended \d+$/)]);
        const running = (await lists.nth(0).locator('[data-slot="record-row"]').allInnerTexts()).map(said);
        expect(running).toEqual([
          expect.stringMatching(/^PR #912 Starting 1 case planned · 2 arms · \w+ \d+$/),
          expect.stringMatching(/^Test set \w{7} Running 3 of 7 cases · 2 arms · \w+ \d+$/),
          expect.stringMatching(/^Test set \w{7} Running 2 cases reported · 3 arms · \w+ \d+$/),
        ]);
        const ended = lists.nth(1).locator('[data-slot="record-row"]');
        expect(await ended.count()).toBe(5);
        const total = Number(/\d+/.exec(await lists.nth(1).locator("p").innerText())![0]);
        expect(await sheetOf(page).count()).toBe(0);
        expect(await page.locator("[data-page-body] table").count()).toBe(0);
        // Two of its guardrails failed, so the winner in its title is no Win.
        expect(said(await rowOf(page, "eval-56").innerText())).toMatch(/^\S+ beats \S+, \d+% (lower|higher) cost Guardrails fail Test set \w{7} · 6 arms · \w+ \d+$/);
        await showAll(page).tap();
        expect(await ended.count()).toBe(total);
        expect(said(await rowOf(page, "eval-52").innerText())).toMatch(/^PR #803 Stopped 2 arms/);
        expect(said(await rowOf(page, "eval-51").innerText())).toMatch(/^Test set \w{7} Finished 2 arms/);
      });
    });

    it.each(SCREENS)("show a finished run's arms, plot and failed guardrails with nothing past the side, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        await openRun(page, "eval-56");
        const titles = (await sheetOf(page).getByRole("heading", { level: 3 }).allInnerTexts()).map((text) => text.split("\n")[0]!.trim());
        expect(titles.map((title) => title.replace(/ \d+$/, ""))).toEqual(["Arms", "Quality vs cost", "Guardrails", "Cases", "Analyst", "Against the noise floor", "Judge accuracy", "Run details"]);
        for (const [title, open] of [["Arms", true], ["Quality vs cost", true], ["Guardrails", true], ["Cases", true], ["Analyst", false], ["Run details", false]] as const) {
          expect(await headerOf(page, title).getAttribute("aria-expanded"), title).toBe(String(open));
        }
        expect(await sideways(page)).toBeLessThanOrEqual(0);

        const arms = foldOf(page, "Arms").locator("li");
        expect(await arms.count()).toBe(6);
        for (const arm of await arms.allInnerTexts()) expect(said(arm)).toMatch(/^\S+ (≥ )?\$[\d.]+ \d+\/\d+ green, \d+\/\d+ panel wins, (\d+h )?\d+m$/);
        await arms.first().getByRole("button").tap();
        for (const label of ["Runs", "Held-out", "Tokens", "Objective", "Judge score", "Lineup", "Models"]) await arms.first().getByText(label, { exact: true }).waitFor();
        expect(await sideways(page)).toBeLessThanOrEqual(0);

        const conditions = (await foldOf(page, "Guardrails").locator("li").allInnerTexts()).map((text) => text.slice(0, 4));
        expect(conditions[0]).toBe("fail");
        // The contested ones come first.
        const cases = foldOf(page, "Cases").locator('[data-slot="record-list"] > ul > li');
        expect(await cases.count()).toBe(5);
        const marks = (await cases.allInnerTexts()).map((text) => text.includes("Contested"));
        expect(marks).toEqual([...marks].sort((x, y) => Number(y) - Number(x)));
        expect(marks[0]).toBe(true);
      });
    });

    it.each(SCREENS)("draw the plot as wide as the sheet in letters of 12 px, each number with its line, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        const plotOf = async (dir: string): Promise<{ numbers: string[]; lines: string[]; words: string }> => {
          await openRun(page, dir);
          const plot = foldOf(page, "Quality vs cost");
          const svg = plot.getByRole("img");
          const seen = await svg.evaluate((drawing) => {
            const box = drawing.getBoundingClientRect();
            const texts = [...drawing.querySelectorAll("text")];
            // As drawn: a view box would scale the letters and leave their size in the styles.
            const scale = (drawing as SVGSVGElement).getScreenCTM()!.a;
            const outside = texts.filter((text) => {
              const at = text.getBoundingClientRect();
              return at.left < box.left - 1 || at.right > box.right + 1 || at.top < box.top - 1 || at.bottom > box.bottom + 1;
            });
            return {
              width: box.width,
              height: box.height,
              smallest: Math.min(...texts.map((text) => Number.parseFloat(getComputedStyle(text).fontSize) * scale)),
              outside: outside.map((text) => text.textContent),
              numbers: [...drawing.querySelectorAll("g:last-of-type > text")].map((text) => text.textContent ?? ""),
              words: drawing.textContent ?? "",
            };
          });
          expect(seen.width).toBeGreaterThanOrEqual(screen.width - 34);
          expect(seen.height).toBe(220);
          expect(seen.smallest).toBeGreaterThanOrEqual(12);
          expect(seen.outside).toEqual([]);
          const lines = (await plot.locator("[data-plot-list] > li").allInnerTexts()).map(said);
          for (const number of seen.numbers) expect(lines.some((line) => line.startsWith(`${number} `)), `${dir}: ${number}`).toBe(true);
          await closeRun(page);
          return { numbers: seen.numbers, lines, words: seen.words };
        };
        const six = await plotOf("eval-56");
        expect(new Set(six.numbers).size).toBe(6);
        expect(six.lines[0]).toMatch(/^1 \S+, \d\.\d of 5, held-out \d+%, \$[\d.]+$/);
        expect(six.words).not.toContain("unknown cost");
        // Its third arm is not metered at all.
        const unknown = await plotOf("eval-55");
        expect(unknown.words).toContain("unknown cost");
        expect(unknown.lines.filter((line) => line.endsWith("cost unknown"))).toHaveLength(1);
        const partial = await plotOf("backtest-12");
        expect(partial.lines.filter((line) => /≥ \$[\d.]+$/.test(line))).toHaveLength(1);
      });
    });

    it("ask once before a stop, send it once, and say what came of it", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await answerWrite(page, "/evals/stop", { stopped: true, why: null });
        await openRun(page, "eval-59");
        const stop = footOf(page).getByRole("button", { name: "Stop (resumable)" });
        expect((await boxOf(stop)).height).toBeGreaterThanOrEqual(44);
        await stop.tap();
        await footOf(page).getByText("Stop this run? The current trial is lost. The same plan resumes it.").waitFor();
        await footOf(page).getByRole("button", { name: "Cancel" }).tap();
        await stop.waitFor();
        expect(await stop.evaluate((button) => button === document.activeElement)).toBe(true);
        expect(await sent(page)).toEqual([]);

        await stop.tap();
        await footOf(page).getByRole("button", { name: "Stop run" }).tap();
        await footOf(page).getByText("Stopped. Starting the same plan again resumes it.").waitFor();
        expect(await sent(page)).toEqual([{ run: "eval-59" }]);
        // Read once: it is not there under a run that may be going again.
        await closeRun(page);
        await openRun(page, "eval-59");
        await stop.waitFor();
        expect(await footOf(page).getByText(/^Stopped\./).count()).toBe(0);
        await closeRun(page);
        // An ended run has nothing to stop.
        await openRun(page, "nightly-31");
        expect(await footOf(page).count()).toBe(0);
      });
    });

    it("ask again after a stop that did not happen", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await answerWrite(page, "/evals/stop", { stopped: false, why: "The run's lock is held." });
        await openRun(page, "eval-59");
        const stop = footOf(page).getByRole("button", { name: "Stop (resumable)" });
        const confirm = footOf(page).getByRole("button", { name: "Stop run" });
        await stop.tap();
        await confirm.tap();
        await footOf(page).getByText(/The run's lock is held\./).waitFor();
        await stop.tap();
        await confirm.tap();
        await expect.poll(async () => (await sent(page)).length, { timeout: RENDER_TIMEOUT_MS }).toBe(2);
      });
    });

    it("open from another tab's run link, and leave no sheet behind on the way to the Inbox", async () => {
      await onRuns(SCREENS[0], async (page) => {
        const chosen = page.locator('[role="tab"][aria-selected="true"]');
        await page.getByRole("tab", { name: /^Proposals/ }).tap();
        // The run behind it, which no row names first: a proposal's sheet lists its runs.
        await page.locator('[data-record^="evals-proposals:"]').filter({ hasText: "from nightly-31" }).first().tap();
        await sheetOf(page).getByRole("region", { name: "Runs" }).getByRole("button", { name: /^nightly-31/ }).first().tap();
        await foldOf(page, "Run details").waitFor();
        await still(page);
        // The proposal's sheet has closed: a sheet never opens on a sheet.
        expect(await sheetOf(page).count()).toBe(1);
        expect(await chosen.textContent()).toBe("Runs");
        await headerOf(page, "Run details").tap();
        await foldOf(page, "Run details").getByText("nightly-31", { exact: true }).waitFor();

        await answerWrite(page, "/evals/improve/propose", { ok: true });
        await headerOf(page, "Analyst").tap();
        const cut = foldOf(page, "Analyst").getByRole("button", { name: "Cut cost" });
        expect((await boxOf(cut)).height).toBeGreaterThanOrEqual(44);
        await cut.tap();
        await foldOf(page, "Analyst").getByRole("button", { name: "Inbox", exact: true }).tap();
        await expect.poll(() => chosen.textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Inbox/);
        expect(await sent(page)).toEqual([{ run: "nightly-31", goal: "cost" }]);
        await page.getByRole("tab", { name: "Runs" }).tap();
        await rows(page).first().waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      });
    });

    it("say so when a run asked for is not in the list yet", async () => {
      await onRuns(SCREENS[0], async (page) => {
        await answerWrite(page, "/evals/start", { ok: true, id: "eval-99" });
        await page.locator("[data-action-bar]").getByRole("button", { name: "New run" }).tap();
        await sheetOf(page).getByPlaceholder("2731, 2740").fill("2731");
        await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        const line = page.locator("[data-page-body]").getByText("The run is not in the list yet.");
        await line.waitFor();
        expect(await sheetOf(page).count()).toBe(0);
        await openRun(page, "eval-59");
        await closeRun(page);
        expect(await line.count()).toBe(0);
      });
    });

    it("stay cards on a desktop, with their tables", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.locator('[id="eval-run-eval-59"]').waitFor();
        expect(await rows(page).count()).toBe(0);
        const card = page.locator('[id="eval-run-eval-56"]');
        await card.getByRole("button", { name: /^Test set/ }).click();
        expect((await card.locator("table").first().locator("thead th").allInnerTexts()).slice(0, 4)).toEqual(["Arm", "Runs", "Green", "Panel wins"]);
        await page.locator('[id="eval-run-eval-59"]').getByRole("button", { name: "Stop (resumable)" }).waitFor();
        // A case is a table in the card, with its action under it.
        await card.getByRole("button", { name: /^Cases/ }).click();
        await card.getByRole("columnheader", { name: "Outcome" }).first().waitFor();
        await card.getByRole("button", { name: "I disagree" }).first().waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the eval lists (#1055)", () => {
    const { EVALS, sheetOf, footOf, foldOf, showAll, said, onRuns, sideways, answerWrite, letAnswer, sent } = evalRuns();
    type List = "inbox" | "proposals" | "suggestions";
    const TAB: Record<List, RegExp> = { inbox: /^Inbox/, proposals: /^Proposals/, suggestions: /^Suggestions/ };
    const listed = (page: Page, list: List): Locator => page.locator(`[data-record^="evals-${list}:"]`);
    const chosen = (page: Page): Locator => page.locator('[role="tab"][aria-selected="true"]');
    const button = (page: Page, name: string): Locator => footOf(page).getByRole("button", { name, exact: true });
    const idOf = async (row: Locator): Promise<string> => (await row.getAttribute("data-record"))!.replace(/^[^:]*:/, "");

    /** On one of the lists, at a phone's size. */
    const onList = (screen: { width: number; height: number }, list: List, check: (page: Page) => Promise<void>): Promise<void> =>
      onRuns(screen, async (page) => {
        await page.getByRole("tab", { name: TAB[list] }).tap();
        await listed(page, list).first().waitFor();
        await check(page);
      });
    async function openRow(page: Page, row: Locator): Promise<void> {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    }
    const closed = (page: Page): Promise<void> => sheetOf(page).waitFor({ state: "detached" });

    it("show 8 waiting runs, in the read's order, with what each would use and who asked", async () => {
      await onList(SCREENS[1], "inbox", async (page) => {
        const rows = listed(page, "inbox");
        expect(await rows.count()).toBe(8);
        expect(said(await rows.nth(0).innerText())).toMatch(/^PR #870 up to 2 trials, about \S+ \S+ · by improver$/);
        expect(said(await rows.nth(1).innerText())).toBe("test set (tags: auth, bug) trials picked at start · by sam");
        await showAll(page).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(14);
      });
    });

    it.each(SCREENS)("have a waiting run's reason and expected usage over Start, and Dismiss apart from it, at $width px", async (screen) => {
      await onList(screen, "inbox", async (page) => {
        // The one with the longest reason.
        await openRow(page, listed(page, "inbox").nth(4));
        await sheetOf(page).getByText(/^Cheaper executor: .* gets to see\.$/).waitFor();
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        const [dismiss, usage, start] = await Promise.all([boxOf(button(page, "Dismiss")), boxOf(footOf(page).getByText(/^Expected usage: up to 112 trials: about .* tokens, about .* median trial$/)), boxOf(button(page, "Start"))]);
        expect(dismiss.y + dismiss.height).toBeLessThanOrEqual(usage.y);
        expect(usage.y + usage.height).toBeLessThanOrEqual(start.y);
        for (const { height } of [dismiss, start]) expect(height).toBeGreaterThanOrEqual(44);
        expect(start.y + start.height).toBeLessThanOrEqual(screen.height);
      });
    });

    it("dismiss a waiting run only once asked, and say so above the list", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/dismiss", { ok: true, removed: "x" });
        const row = listed(page, "inbox").first();
        const entry = await idOf(row);
        await openRow(page, row);
        await button(page, "Dismiss").tap();
        expect(await button(page, "Start").isDisabled()).toBe(true);
        await button(page, "Cancel").tap();
        expect(await button(page, "Dismiss").evaluate((at) => at === document.activeElement)).toBe(true);
        expect(await sent(page)).toEqual([]);
        await button(page, "Dismiss").tap();
        await button(page, "Confirm dismiss").tap();
        await closed(page);
        const answer = await boxOf(page.locator("[data-page-body]").getByText("Dismissed. It leaves the inbox.", { exact: true }));
        expect(answer.y + answer.height).toBeLessThanOrEqual((await boxOf(row)).y);
        expect(await sent(page)).toEqual([{ entry }]);
      });
    });

    it("open a run that was started on Runs, in its own sheet", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/start", { ok: true, run: "eval-59" });
        const row = listed(page, "inbox").nth(1);
        const entry = await idOf(row);
        await openRow(page, row);
        await button(page, "Start").tap();
        await foldOf(page, "Run details").waitFor();
        await still(page);
        expect(await chosen(page).textContent()).toBe("Runs");
        expect(await sheetOf(page).count()).toBe(1);
        expect(await sent(page)).toEqual([{ entry }]);
      });
    });

    it("keep the sheet of a run that could not be started, with the reason", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/start", { ok: false, why: "no lineup opus" });
        await openRow(page, listed(page, "inbox").first());
        await button(page, "Start").tap();
        await footOf(page).getByText("Not started: no lineup opus", { exact: true }).waitFor();
        expect(await button(page, "Start").isEnabled()).toBe(true);
      });
    });

    it("say above the list what an action answered after its sheet was closed", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/start", { ok: false, why: "no lineup opus" }, true);
        await openRow(page, listed(page, "inbox").first());
        await button(page, "Start").tap();
        await button(page, "Starting…").waitFor();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await letAnswer(page);
        await page.locator("[data-page-body]").getByText("Not started: no lineup opus", { exact: true }).waitFor();
      });
    });

    it("group the proposals by what they need", async () => {
      await onList(SCREENS[1], "proposals", async (page) => {
        const lists = page.locator("[data-page-body] [data-slot=record-list]");
        expect(await lists.locator("> p").allInnerTexts()).toEqual(["Ready for a PR 4", "Waiting on you 7"]);
        expect(await lists.nth(0).getByRole("listitem").count()).toBe(4);
        expect(await lists.nth(1).getByRole("listitem").count()).toBe(5);
        const ready = said(await lists.nth(0).getByRole("listitem").first().innerText());
        expect(ready).toMatch(/^Cost · Lineup Passed 5 of 5 conditions · from \S+ · \w+ \d+$/);
        await lists.nth(1).getByRole("button", { name: "Show all 7", exact: true }).tap();
        await expect.poll(() => lists.nth(1).getByRole("listitem").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(7);
        const folds = page.locator("[data-page-body] [data-slot=fold] h3 button");
        expect((await folds.allInnerTexts()).map(said)).toEqual(["Being tested 5", "Settled 8 4 failed, 3 confirmed, 1 dismissed"]);
        expect(await folds.evaluateAll((all) => all.map((fold) => fold.getAttribute("aria-expanded")))).toEqual(["false", "false"]);
      });
    });

    it.each(SCREENS)("have a proposal's verdict with what failed first, and no action on a settled one, at $width px", async (screen) => {
      await onList(screen, "proposals", async (page) => {
        await page.locator("[data-page-body] [data-slot=fold] h3 button").filter({ hasText: "Settled" }).tap();
        await openRow(page, listed(page, "proposals").filter({ hasText: "Failed" }).first());
        const verdict = await sheetOf(page).getByRole("region", { name: "Verdict" }).getByRole("listitem").allInnerTexts();
        const passed = verdict.map((line) => line.startsWith("pass"));
        expect(passed).toEqual([...passed].sort((x, y) => Number(x) - Number(y)));
        expect(new Set(passed).size, "the verdict has conditions of both kinds").toBe(2);
        expect(await footOf(page).count()).toBe(0);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
      });
    });

    it("open a proposal's PR from its sheet, which stays and links to it", async () => {
      await onList(SCREENS[0], "proposals", async (page) => {
        const row = listed(page, "proposals").first();
        const proposal = await idOf(row);
        await answerWrite(page, "/evals/proposals/open-pr", { ok: true, kind: "opened", number: 77, url: "https://github.com/example-org/ralph/pull/77", proposal, autoMerge: false });
        await openRow(page, row);
        expect((await boxOf(button(page, "Open PR"))).height).toBeGreaterThanOrEqual(44);
        await button(page, "Open PR").tap();
        const link = footOf(page).getByRole("link", { name: "PR #77" });
        await link.waitFor();
        expect(await link.getAttribute("href")).toBe("https://github.com/example-org/ralph/pull/77");
        expect(await sent(page)).toEqual([{ proposal }]);
      });
    });

    it("say above the list what Open PR answered after its sheet was closed", async () => {
      await onList(SCREENS[0], "proposals", async (page) => {
        await answerWrite(page, "/evals/proposals/open-pr", { ok: false, why: "the proposal is failed" }, true);
        await openRow(page, listed(page, "proposals").first());
        await button(page, "Open PR").tap();
        await button(page, "Opening…").waitFor();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await letAnswer(page);
        await page.locator("[data-page-body]").getByText("the proposal is failed", { exact: true }).waitFor();
      });
    });

    it("open on their own tab again after a reload, with the sheet, and lead on from there", async () => {
      await onList(SCREENS[0], "proposals", async (page) => {
        await openRow(page, listed(page, "proposals").first());
        const title = await sheetOf(page).getByRole("heading").first().innerText();
        await page.reload({ timeout: RENDER_TIMEOUT_MS });
        await sheetOf(page).getByRole("region", { name: "Runs" }).waitFor();
        await still(page);
        expect(await chosen(page).textContent()).toMatch(TAB.proposals);
        expect(await sheetOf(page).getByRole("heading").first().innerText()).toBe(title);
        await sheetOf(page).getByRole("region", { name: "Runs" }).getByRole("button").first().tap();
        await foldOf(page, "Run details").waitFor();
        expect(await chosen(page).textContent()).toBe("Runs");
      });
    });

    it.each([
      { mark: "In Inbox", action: "Go to Inbox", to: /^Inbox/ },
      { mark: "To confirm", action: "Go to Test set", to: /^Test set/ },
    ])("lead from a proposal marked $mark to the tab where it waits, and leave no sheet behind", async ({ mark, action, to }) => {
      await onList(SCREENS[0], "proposals", async (page) => {
        await openRow(page, listed(page, "proposals").filter({ hasText: mark }).first());
        await button(page, action).tap();
        await expect.poll(() => chosen(page).textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(to);
        await closed(page);
        await page.getByRole("tab", { name: TAB.proposals }).tap();
        await listed(page, "proposals").first().waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      });
    });

    it.each(SCREENS)("say why a pull request is suggested, in two signals on the row and all of them in the sheet, at $width px", async (screen) => {
      await onList(screen, "suggestions", async (page) => {
        const rows = listed(page, "suggestions");
        expect(await rows.count()).toBe(8);
        const row = rows.filter({ hasText: "+5" });
        expect(said(await row.innerText())).toMatch(/^Stop the importer .* #930 · \w+ \d+ · blocked, parked \+5$/);
        await openRow(page, row);
        const why = sheetOf(page).getByRole("region", { name: "Why it is suggested" });
        expect(await why.getByRole("listitem").count()).toBe(7);
        await why.getByText("many review rounds", { exact: true }).waitFor();
        expect(await sheetOf(page).getByRole("link", { name: "example-org/kitchen-sink#930", exact: true }).getAttribute("href")).toBe("https://github.com/example-org/kitchen-sink/pull/930");
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await showAll(page).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(26);
      });
    });

    it("add a suggestion through the form in its sheet, which keeps what was typed over Back and a refusal", async () => {
      await onList(SCREENS[0], "suggestions", async (page) => {
        const foot = sheetOf(page).locator("[data-sheet-foot]:not([hidden])");
        const tags = sheetOf(page).getByLabel("Tags (comma-separated)");
        const toForm = async (): Promise<void> => {
          await foot.getByRole("button", { name: "Add to test set", exact: true }).tap();
          await tags.waitFor();
          await still(page);
        };
        await openRow(page, listed(page, "suggestions").first());
        await toForm();
        expect(await sheetOf(page).count()).toBe(1);
        expect(await sheetOf(page).getByLabel("Repository (owner/name)").inputValue()).toBe("example-org/kitchen-sink");
        expect(await sheetOf(page).getByLabel("Merged PRs").inputValue()).toBe("930");
        expect(await sheetOf(page).getByLabel("Reason").inputValue()).toMatch(/^blocked twice before it merged; parked twice/);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        await tags.fill("import");
        await sheetOf(page).getByRole("button", { name: "Back", exact: true }).tap();
        await tags.waitFor({ state: "detached" });
        await toForm();
        expect(await tags.inputValue()).toBe("import");

        await answerWrite(page, "/evals/set/add", { ok: false, why: "The set is being changed." });
        await foot.getByRole("button", { name: "Add", exact: true }).tap();
        await foot.getByText("Not added: The set is being changed.", { exact: true }).waitFor();
        expect(await tags.inputValue()).toBe("import");

        await answerWrite(page, "/evals/set/add", { ok: true, id: "c-new", sha: "0000000" });
        await foot.getByRole("button", { name: "Add", exact: true }).tap();
        await closed(page);
        const answer = await boxOf(page.locator("[data-page-body]").getByText("Added example-org/kitchen-sink#930 as case c-new. It shows in the Test set.", { exact: true }));
        expect(answer.y + answer.height).toBeLessThanOrEqual((await boxOf(listed(page, "suggestions").first())).y);
        expect(await sent(page)).toEqual([expect.objectContaining({ repo: "example-org/kitchen-sink", prs: [930], tags: ["import"] })]);
      });
    });

    it("stay tables and cards on a desktop", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        const body = page.locator("[data-page-body]");
        const drawn: Record<List, Locator> = {
          inbox: body.getByRole("row").getByRole("button", { name: "Dismiss" }),
          proposals: body.getByRole("row").getByRole("button", { name: "Open PR" }),
          suggestions: body.locator("[data-item-card]").getByRole("button", { name: "Add", exact: true }),
        };
        const counts: Record<List, number> = { inbox: 14, proposals: 4, suggestions: 26 };
        for (const list of ["inbox", "proposals", "suggestions"] as const) {
          await page.getByRole("tab", { name: TAB[list] }).click();
          await drawn[list].first().waitFor();
          expect(await drawn[list].count(), list).toBe(counts[list]);
          expect(await listed(page, list).count(), list).toBe(0);
        }
      } finally {
        await context.close();
      }
    });
  });

  describe("the test set (#1056)", () => {
    const { EVALS, sheetOf, footOf, foldOf, said, onRuns, sideways, answerWrite, letAnswer, sent } = evalRuns();
    const body = (page: Page): Locator => page.locator("[data-page-body]");
    const cases = (page: Page): Locator => body(page).locator('[data-record^="evals-set:case:"]');
    const suggested = (page: Page): Locator => body(page).locator('[data-record^="evals-set:suggested:"]');
    const chip = (page: Page, name: RegExp): Locator => body(page).locator("[data-slot=summary-strip]").getByRole("button", { name });
    const section = (page: Page, title: string): Locator => body(page).locator("[data-slot=fold]").filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`^${title}`) }) });
    /** The foot in sight: the first view's stays under the second's, hidden. */
    const button = (page: Page, name: string): Locator => footOf(page).filter({ visible: true }).getByRole("button", { name, exact: true });
    const idOf = async (row: Locator): Promise<string> => (await row.getAttribute("data-record"))!.replace(/^evals-set:[a-z]+:/, "");
    const chosenTab = (page: Page): Locator => page.locator('[role="tab"][aria-selected="true"]');

    const onSet = (screen: { width: number; height: number }, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> =>
      onRuns(screen, async (page) => {
        await page.getByRole("tab", { name: /^Test set/ }).tap();
        await cases(page).first().waitFor();
        await check(page);
      }, before);
    async function openWith(page: Page, opener: Locator): Promise<void> {
      await opener.tap();
      await sheetOf(page).waitFor();
      await still(page);
    }
    const closed = (page: Page): Promise<void> => sheetOf(page).waitFor({ state: "detached" });
    /** Changes the set the page reads, from its first read on: the demo puts its `fetch` on the window as it boots, so that one is wrapped. */
    const withSet = (how: "fresh, nothing to calibrate" | "three cases") => (page: Page): Promise<void> =>
      page.addInitScript((wanted) => {
        let current = window.fetch;
        Object.defineProperty(window, "fetch", {
          configurable: true,
          get: () => current,
          set: (answered: typeof window.fetch) => {
            current = (async (input: RequestInfo | URL, init?: RequestInit) => {
              const answer = await answered(input, init);
              const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
              if (!/^\/api\/(.*\/)?evals\/set$/.test(pathname)) return answer;
              const set = (await answer.json()) as { cases: unknown[]; calibrationSuggestions: unknown[]; noiseFloor: { state: string } };
              if (wanted === "three cases") {
                if ((window as Window & { __wholeSet?: boolean }).__wholeSet !== true) set.cases = set.cases.slice(0, 3);
              } else {
                set.calibrationSuggestions = [];
                set.noiseFloor.state = "fresh";
              }
              return Response.json(set, { status: answer.status });
            }) as typeof window.fetch;
          },
        });
      }, how);

    it.each(SCREENS)("says what it needs first, then lists its cases, with no table, at $width px", async (screen) => {
      await onSet(screen, async (page) => {
        await body(page).getByText(/^38 cases, set \w{7}$/).waitFor();
        expect((await body(page).locator("[data-slot=summary-strip] button").allInnerTexts()).map(said)).toEqual([
          "5 suggested", expect.stringMatching(/^\d+ to calibrate$/), "7 saturated", "Noise floor stale",
        ]);
        expect(await body(page).locator("table").count()).toBe(0);
        const folds = body(page).locator("[data-slot=fold] h3 button");
        expect((await folds.allInnerTexts()).map(said)).toEqual([
          "Suggested by the improver 5", expect.stringMatching(/^Calibrate next \d+$/), expect.stringMatching(/^Get this set ready \d of 4 done$/),
        ]);
        expect(await folds.evaluateAll((all) => all.map((fold) => fold.getAttribute("aria-expanded")))).toEqual(["true", "true", "false"]);
        expect(await suggested(page).count()).toBe(3);
        await section(page, "Suggested").getByRole("button", { name: "Show all 5", exact: true }).tap();
        await expect.poll(() => suggested(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(5);
        expect(await section(page, "Calibrate next").getByRole("listitem").count()).toBeLessThanOrEqual(3);
        expect(await cases(page).count()).toBe(8);
        await body(page).getByRole("button", { name: "Show all 38", exact: true }).tap();
        await expect.poll(() => cases(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(38);
        const marks = (await cases(page).allInnerTexts()).map((text) => /\b(Saturated|Retired)\b/.exec(text)?.[1] ?? "none");
        expect(marks.filter((mark) => mark === "Saturated")).toHaveLength(7);
        expect(new Set(marks)).toEqual(new Set(["Saturated", "Retired", "none"]));
        expect(said(await cases(page).first().innerText())).toMatch(/#\d+ · .* · (run \w+ \d+|never run)$/);
      });
    });

    it("goes to a fold from the strip, open again if it was closed", async () => {
      await onSet(SCREENS[0], async (page) => {
        for (const [name, title] of [[/suggested$/, "Suggested"], [/to calibrate$/, "Calibrate next"]] as const) {
          const header = section(page, title).getByRole("heading", { level: 3 }).getByRole("button");
          await header.tap();
          expect(await header.getAttribute("aria-expanded")).toBe("false");
          await chip(page, name).tap();
          await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
          expect(await header.evaluate((at) => at === document.activeElement)).toBe(true);
        }
      });
    });

    it("shows the saturated cases alone, and all of them after a second tap", async () => {
      await onSet(SCREENS[0], async (page) => {
        await chip(page, /saturated$/).tap();
        await body(page).getByText("Saturated 7", { exact: true }).waitFor();
        expect(await cases(page).count()).toBe(7);
        expect(await chip(page, /saturated$/).getAttribute("aria-pressed")).toBe("true");
        await chip(page, /saturated$/).tap();
        await body(page).getByText("Cases 38", { exact: true }).waitFor();
        expect(await cases(page).count()).toBe(8);
      });
    });

    it("leaves a zero out of the strip, and opens the noise floor when it is fresh too", async () => {
      await onSet(SCREENS[1], async (page) => {
        expect((await body(page).locator("[data-slot=summary-strip] button").allInnerTexts()).map(said)).toEqual(["5 suggested", "7 saturated", "Noise floor fresh"]);
        expect(await section(page, "Calibrate next").count()).toBe(0);
        await openWith(page, chip(page, /^Noise floor/));
        await sheetOf(page).getByText(/^Measured .* objective /).waitFor();
        expect((await boxOf(button(page, "Measure noise floor"))).height).toBeGreaterThanOrEqual(44);
      }, withSet("fresh, nothing to calibrate"));
    });

    it("has the checklist open while the set has too few cases, with its actions and Hide", async () => {
      await onSet(SCREENS[0], async (page) => {
        const fold = section(page, "Get this set ready");
        expect(await fold.getByRole("heading", { level: 3 }).getByRole("button").getAttribute("aria-expanded")).toBe("true");
        await openWith(page, fold.getByRole("button", { name: "Add case", exact: true }));
        await sheetOf(page).getByLabel("Merged PRs").waitFor();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await openWith(page, fold.getByRole("button", { name: "Measure", exact: true }));
        await sheetOf(page).getByLabel(/^Identical arms/).waitFor();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await fold.getByRole("button", { name: "Hide", exact: true }).tap();
        await fold.waitFor({ state: "detached" });
      }, withSet("three cases"));
    });

    it("closes the checklist by itself once the set has enough cases", async () => {
      await onSet(SCREENS[0], async (page) => {
        const header = section(page, "Get this set ready").getByRole("heading", { level: 3 }).getByRole("button");
        expect(await header.getAttribute("aria-expanded")).toBe("true");
        await page.evaluate(() => { (window as Window & { __wholeSet?: boolean }).__wholeSet = true; });
        // A write reads the set again at once.
        await answerWrite(page, "/evals/set/keep", { ok: true, id: "c", sha: "0000000" });
        await openWith(page, cases(page).filter({ hasText: "Saturated" }).first());
        await button(page, "Keep").tap();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("false");
      }, withSet("three cases"));
    });

    it("says that a case was changed elsewhere before an old draft is saved over it", async () => {
      await onSet(SCREENS[0], async (page) => {
        const row = cases(page).first();
        const tags = sheetOf(page).getByLabel("Tags (comma-separated)");
        await openWith(page, row);
        await button(page, "Edit").tap();
        await tags.fill("import");
        const warning = footOf(page).getByText(/^The case was changed since you began\./);
        expect(await warning.count()).toBe(0);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await page.evaluate(() => {
          const real = window.fetch;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const answer = await real(input, init);
            const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
            return pathname.endsWith("/evals/set/case") ? Response.json({ ...(await answer.json()), tags: ["elsewhere"] }) : answer;
          }) as typeof window.fetch;
        });
        await openWith(page, row);
        await button(page, "Edit").tap();
        await warning.waitFor();
        expect(await tags.inputValue()).toBe("import");
        expect(await button(page, "Save").isEnabled()).toBe(true);
      });
    });

    it("opens the run that contested a case, in its own sheet on Runs", async () => {
      await onSet(SCREENS[0], async (page) => {
        await section(page, "Calibrate next").getByRole("listitem").first().getByRole("button").tap();
        await foldOf(page, "Run details").waitFor();
        expect(await chosenTab(page).textContent()).toBe("Runs");
        expect(await sheetOf(page).count()).toBe(1);
      });
    });

    it("confirms a suggestion with the set's own write, and says so above the list", async () => {
      await onSet(SCREENS[0], async (page) => {
        await answerWrite(page, "/evals/set/add", { ok: true, id: "c-new", sha: "0000000" });
        await openWith(page, suggested(page).filter({ hasText: "New case" }).first());
        await button(page, "Confirm").tap();
        await closed(page);
        const answer = await boxOf(body(page).getByText("Added. It shows in the set below.", { exact: true }));
        expect(answer.y + answer.height).toBeLessThanOrEqual((await boxOf(suggested(page).first())).y);
        expect(await sent(page)).toEqual([expect.objectContaining({ prs: [828], reason: expect.any(String) })]);
      });
    });

    it.each(SCREENS)("has every field of a case in its sheet, and its actions at the bottom with Retire apart, at $width px", async (screen) => {
      await onSet(screen, async (page) => {
        await openWith(page, cases(page).filter({ hasText: "Saturated" }).first());
        const labels = await sheetOf(page).locator("dt").allInnerTexts();
        expect(labels.slice(0, 6)).toEqual(["Graders", "Status", "Tags", "Last run", "Reason", "Notes"]);
        await sheetOf(page).getByText(/^Saturated: every arm passed it in its last 3 set runs/).waitFor();
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        const [retire, keep, edit, check] = await Promise.all(["Retire", "Keep", "Edit", "Attach check"].map((name) => boxOf(button(page, name))));
        for (const { height } of [retire!, keep!, edit!, check!]) expect(height).toBeGreaterThanOrEqual(44);
        expect(retire!.y + retire!.height).toBeLessThanOrEqual(keep!.y);
        expect(keep!.y + keep!.height).toBeLessThanOrEqual(edit!.y);
        expect(edit!.y).toBe(check!.y);
        expect(edit!.y + edit!.height).toBeLessThanOrEqual(screen.height);
      });
    });

    it("offers a retired case only Edit", async () => {
      await onSet(SCREENS[0], async (page) => {
        await openWith(page, cases(page).filter({ hasText: "Retired" }).first());
        expect(await footOf(page).getByRole("button").allInnerTexts()).toEqual(["Edit"]);
      });
    });

    it("retires a case only once asked, and its sheet says what came of it", async () => {
      await onSet(SCREENS[0], async (page) => {
        await answerWrite(page, "/evals/set/retire", { ok: true, id: "c", sha: "0000000" });
        const row = cases(page).filter({ hasText: "Saturated" }).first();
        const id = await idOf(row);
        await openWith(page, row);
        await button(page, "Retire").tap();
        expect(await button(page, "Keep").isDisabled()).toBe(true);
        await button(page, "Cancel").tap();
        expect(await button(page, "Retire").evaluate((at) => at === document.activeElement)).toBe(true);
        expect(await sent(page)).toEqual([]);
        await button(page, "Retire").tap();
        await button(page, "Confirm retire").tap();
        await footOf(page).getByText("Retired. No run samples it from now on.", { exact: true }).waitFor();
        expect(await sent(page)).toEqual([{ case: id }]);
      });
    });

    it("says above the list what Keep answered after its sheet was closed", async () => {
      await onSet(SCREENS[0], async (page) => {
        await answerWrite(page, "/evals/set/keep", { ok: false, why: "The set is being changed." }, true);
        await openWith(page, cases(page).filter({ hasText: "Saturated" }).first());
        await button(page, "Keep").tap();
        await button(page, "Keeping…").waitFor();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await letAnswer(page);
        await body(page).getByText(/Not kept: The set is being changed\.$/).waitFor();
      });
    });

    it("edits a case and attaches a check in the same sheet, which keep what was typed over Back and a close", async () => {
      await onSet(SCREENS[0], async (page) => {
        const row = cases(page).first();
        const id = await idOf(row);
        const tags = sheetOf(page).getByLabel("Tags (comma-separated)");
        const back = sheetOf(page).getByRole("button", { name: "Back", exact: true });
        await openWith(page, row);
        await button(page, "Edit").tap();
        await tags.waitFor();
        await still(page);
        expect(await sheetOf(page).count()).toBe(1);
        expect(await button(page, "Save").isDisabled()).toBe(true);
        await tags.fill("import, retry");
        await back.tap();
        await tags.waitFor({ state: "detached" });
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await openWith(page, row);
        await button(page, "Edit").tap();
        await tags.waitFor();
        expect(await tags.inputValue()).toBe("import, retry");
        await answerWrite(page, "/evals/set/edit", { ok: true, id, sha: "0000000" });
        await button(page, "Save").tap();
        await footOf(page).getByText("Saved.", { exact: true }).waitFor();
        expect(await button(page, "Save").isDisabled()).toBe(true);
        expect(await sent(page)).toEqual([{ case: id, tags: ["import", "retry"] }]);
        await still(page);
        await back.tap();
        await tags.waitFor({ state: "detached" });
        await still(page);

        await answerWrite(page, "/evals/set/check", { ok: false, why: "It passes on the base." });
        await button(page, "Attach check").tap();
        const test = sheetOf(page).getByRole("textbox", { name: "Test file" });
        await test.fill("src/a.test.ts");
        await still(page);
        await button(page, "Attach check").tap();
        await footOf(page).getByText("Not attached: It passes on the base.", { exact: true }).waitFor();
        expect(await test.inputValue()).toBe("src/a.test.ts");
        expect(await sent(page)).toEqual([{ case: id, test: "src/a.test.ts" }]);
      });
    });

    it("adds a case from the bar above the bottom bar, in a sheet with one title and no card", async () => {
      await onSet(SCREENS[0], async (page) => {
        const bar = page.locator("[data-action-bar]").getByRole("button", { name: "Add case", exact: true });
        const box = await boxOf(bar);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(page.locator("[data-bottom-bar]"))).y);
        await openWith(page, bar);
        expect(await sheetOf(page).getByRole("heading").allInnerTexts()).toEqual(["Add a case"]);
        expect(await sheetOf(page).locator("[data-slot=card]").count()).toBe(0);
        await answerWrite(page, "/evals/set/add", { ok: true, id: "c-new", sha: "0000000" });
        await sheetOf(page).getByLabel("Merged PRs").fill("77");
        await sheetOf(page).getByLabel("Reason").fill("Retries without a cap");
        await button(page, "Add").tap();
        await closed(page);
        await body(page).getByText("Added. It shows in the set below.", { exact: true }).waitFor();
        expect(await sent(page)).toEqual([expect.objectContaining({ prs: [77], reason: "Retries without a cap" })]);
      });
    });

    it("opens the noise floor run it started", async () => {
      await onSet(SCREENS[0], async (page) => {
        await openWith(page, chip(page, /^Noise floor/));
        expect(await sheetOf(page).getByRole("heading").allInnerTexts()).toEqual(["Noise floor"]);
        expect(await sheetOf(page).locator("[data-slot=card]").count()).toBe(0);
        await answerWrite(page, "/evals/start", { ok: true, id: "eval-59" });
        await button(page, "Measure noise floor").tap();
        await foldOf(page, "Run details").waitFor();
        expect(await chosenTab(page).textContent()).toBe("Runs");
        expect(await sent(page)).toEqual([{ plan: expect.objectContaining({ noiseFloor: { measuredAt: expect.any(String) } }) }]);
      });
    });

    it("comes back to its open sheet after a reload", async () => {
      await onSet(SCREENS[0], async (page) => {
        await openWith(page, cases(page).first());
        const title = await sheetOf(page).getByRole("heading").first().innerText();
        await page.reload({ timeout: RENDER_TIMEOUT_MS });
        await sheetOf(page).locator("dt").first().waitFor();
        expect(await chosenTab(page).textContent()).toMatch(/^Test set/);
        expect(await sheetOf(page).getByRole("heading").first().innerText()).toBe(title);
      });
    });

    it("stays a table on a desktop, with its toolbar", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("tab", { name: /^Test set/ }).click();
        await body(page).getByRole("columnheader", { name: "Graders" }).waitFor();
        expect(await body(page).getByRole("row").getByRole("button", { name: "Edit", exact: true }).count()).toBe(38);
        await body(page).getByRole("button", { name: "Measure noise floor", exact: true }).waitFor();
        await body(page).getByRole("button", { name: "Needs attention" }).waitFor();
        expect(await cases(page).count()).toBe(0);
        expect(await page.locator("[data-slot=summary-strip]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("a case of an eval run (#1054)", () => {
    const { sheetOf, foldOf, headerOf, said, onRuns, openRun, closeRun, boxIn, sideways, answerWrite, letAnswer, sent } = evalRuns();
    /** The foot of the view in sight: the run's own stays in the document under a case. */
    const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]:not([hidden])");
    const titleOf = (page: Page): Locator => sheetOf(page).locator('[data-slot="sheet-title"]');
    const caseRows = (page: Page): Locator => foldOf(page, "Cases").locator('[data-slot="record-row"]');
    const caseRow = (page: Page, title: string): Locator => caseRows(page).filter({ hasText: title });
    const contestedOf = (page: Page): Locator => boxIn(page).getByText(/^Contested by /);
    const armFolds = (page: Page): Locator => boxIn(page).locator("h3 > button");
    const disagree = (page: Page): Locator => footOf(page).getByRole("button", { name: "I disagree", exact: true });
    const record = (page: Page): Locator => footOf(page).getByRole("button", { name: "Record verdict", exact: true });
    const formOf = (page: Page): Locator => boxIn(page).locator("[data-case-form]");
    const why = (page: Page): Locator => formOf(page).getByRole("textbox", { name: "Why" });
    const chip = (page: Page, group: string, arm: string): Locator => formOf(page).getByRole("group", { name: group }).getByRole("button", { name: arm, exact: true });
    const back = (page: Page): Locator => sheetOf(page).getByRole("button", { name: "Back", exact: true });

    /** Contested in eval-56, and the first of its cases. */
    const FIRST_CASE = { id: "invite-email-case", title: "Match an invite to its account whatever the email's case" };
    /** Contested on three axes, one of them with the reference in it. */
    const RATE_LIMIT = "Answer a rate-limited request with the headers that say when to retry";
    /** Graded by held-out tests. */
    const DIGEST = "Send the daily digest at the reader's morning, not the server's";
    const RECORDED = "Recorded. It shows on the case in the Test set.";

    async function openCase(page: Page, row: Locator): Promise<void> {
      await row.tap();
      await back(page).waitFor();
      await still(page);
    }

    /** Changes what the page reads from its first read on: the demo puts its `fetch` on the window as it boots, so that one is wrapped. */
    async function steerReads(page: Page, how: "two arms" | "no test set"): Promise<void> {
      await page.addInitScript((wanted) => {
        interface Cut { dir: string; cases: { arms: { arm: string }[]; contested: { arms: string[] }[] }[] }
        let current = window.fetch;
        Object.defineProperty(window, "fetch", {
          configurable: true,
          get: () => current,
          set: (answered: typeof window.fetch) => {
            current = (async (input: RequestInfo | URL, init?: RequestInit) => {
              const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
              if (wanted === "no test set" && /^\/api\/(.*\/)?evals\/set$/.test(pathname)) return Response.json({ error: "The set could not be read." }, { status: 500 });
              const answer = await answered(input, init);
              if (wanted !== "two arms" || !/^\/api\/(.*\/)?evals$/.test(pathname)) return answer;
              const view = (await answer.json()) as { runs: Cut[] };
              for (const entry of view.runs.find((run) => run.dir === "eval-56")!.cases) {
                entry.arms = entry.arms.slice(0, 2);
                const left = entry.arms.map(({ arm }) => arm);
                entry.contested = entry.contested
                  .map((contested) => ({ ...contested, arms: contested.arms.filter((arm) => left.includes(arm)) }))
                  .filter(({ arms }) => arms.length > 0);
              }
              return Response.json(view, { status: answer.status, headers: { "content-type": "application/json" } });
            }) as typeof window.fetch;
          },
        });
      }, how);
    }

    it("is a row of its run, the contested ones first, with the rest behind Show all", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await openRun(page, "eval-56");
        expect(await caseRows(page).count()).toBe(5);
        expect(said(await caseRows(page).first().innerText())).toMatch(/^Match an invite to its account .* Contested #179 · \S+ won/);
        await foldOf(page, "Cases").getByRole("button", { name: "Show all 10", exact: true }).tap();
        await expect.poll(() => caseRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        const marks = (await caseRows(page).allInnerTexts()).map((text) => /\bContested\b/.test(text));
        expect(marks).toEqual([...marks].sort((x, y) => Number(y) - Number(x)));
        expect(new Set(marks).size, "the run has cases of both kinds").toBe(2);
      });
    });

    it.each(SCREENS)("opens over its run in the same sheet, and Back finds the run where it was, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        await openRun(page, "eval-56");
        const sheet = await sheetOf(page).elementHandle();
        const runTitle = await titleOf(page).innerText();
        const row = caseRow(page, RATE_LIMIT);
        await row.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
        const place = await boxIn(page).evaluate((box) => box.scrollTop);
        expect(place).toBeGreaterThan(0);

        await openCase(page, row);
        expect(await sheetOf(page).count()).toBe(1);
        expect(await sheetOf(page).evaluate((now, before) => now === before, sheet)).toBe(true);
        expect(await titleOf(page).innerText()).toBe(RATE_LIMIT);
        const line = await boxOf(contestedOf(page));
        expect(line.y + line.height).toBeLessThanOrEqual((await boxOf(armFolds(page).first())).y);
        expect(await sideways(page)).toBeLessThanOrEqual(0);

        await back(page).tap();
        await back(page).waitFor({ state: "detached" });
        expect(await titleOf(page).innerText()).toBe(runTitle);
        expect(await boxIn(page).evaluate((box) => box.scrollTop)).toBe(place);
        expect(await row.evaluate((button) => button === document.activeElement)).toBe(true);
      });
    });

    it("has the arms the panel contested open, and the others closed to a line", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await openRun(page, "eval-56");
        for (const { title, heldOut } of [{ title: RATE_LIMIT, heldOut: false }, { title: DIGEST, heldOut: true }]) {
          await openCase(page, caseRow(page, title));
          const named = (await contestedOf(page).innerText()).split("read the diffs:")[1]!;
          const arms = await armFolds(page).evaluateAll((all) => all.map((fold) => ({ text: (fold as HTMLElement).innerText, open: fold.getAttribute("aria-expanded") })));
          expect(arms).toHaveLength(7);
          for (const { text, open } of arms) {
            const [arm, ...facts] = text.split("\n").map((line) => line.trim()).filter(Boolean);
            expect(open, `${title}: ${arm}`).toBe(String(named.includes(arm!)));
            expect(facts.join(" "), `${title}: ${arm}`).toMatch(
              heldOut ? /^(merged|green-pr|failed|timed-out) · gates \d\/6 · held-out \d\/\d · score \d\.\d\d$/ : /^(merged|green-pr|failed|timed-out) · gates \d\/6 · score \d\.\d\d$/,
            );
          }
          expect(new Set(arms.map(({ open }) => open)).size, `${title} has arms of both kinds`).toBe(2);
          // The score is last on the line, so a cut takes it first.
          expect(await armFolds(page).evaluateAll((all) => all.flatMap((fold) => [...fold.querySelectorAll<HTMLElement>(".truncate")]).filter((line) => line.scrollWidth > line.clientWidth).map((line) => line.innerText))).toEqual([]);
          await back(page).tap();
          await back(page).waitFor({ state: "detached" });
        }
      });
    });

    it.each(SCREENS)("has each judge's scores in a table that fits, with what is contested marked, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        await openRun(page, "eval-56");
        await openCase(page, caseRow(page, RATE_LIMIT));
        const tables = boxIn(page).locator("[data-case-scores]");
        expect(await tables.count()).toBeGreaterThan(0);
        for (const table of await tables.all()) {
          expect(await table.locator("thead th").allInnerTexts()).toEqual(["Judge", "Correct", "Scope", "Tests", "Fit", "Review"]);
          expect(await table.locator("tbody th").allInnerTexts()).toEqual(["opus", "luna"]);
          expect(await table.locator("tbody td").count()).toBe(10);
          expect(await table.getByRole("img", { name: "contested", exact: true }).count()).toBeGreaterThan(0);
          const past = await table.evaluate((drawn) => {
            const edge = drawn.closest("[data-scroll-restoration-id]")!.getBoundingClientRect().right;
            // A word wider than its cell runs into the next one, and the cell's own edge does not say so.
            return [...drawn.querySelectorAll<HTMLElement>("th, td")].filter((cell) => cell.getBoundingClientRect().right > edge || cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.innerText);
          });
          expect(past).toEqual([]);
          const better = table.locator("xpath=following-sibling::p").first();
          expect(await better.innerText()).toMatch(/^Did better, by (opus|luna): \S/);
        }
        expect(await sideways(page)).toBeLessThanOrEqual(0);
      });
    });

    it.each(SCREENS)("takes a verdict on any two of its arms, at $width px", async (screen) => {
      await onRuns(screen, async (page) => {
        await answerWrite(page, "/evals/set/calibrate", { ok: true, id: FIRST_CASE.id, sha: "0000000" });
        await openRun(page, "eval-56");
        await openCase(page, caseRow(page, FIRST_CASE.title));
        expect((await boxOf(disagree(page))).height).toBeGreaterThanOrEqual(44);
        await disagree(page).tap();
        await why(page).waitFor();
        expect(await record(page).isDisabled()).toBe(true);
        for (const control of [formOf(page).getByRole("combobox", { name: "Axis" }), chip(page, "Better arm", "proposal")]) expect((await boxOf(control)).height).toBeGreaterThanOrEqual(44);
        // It opens on the axis the panel contested, with two other arms picked.
        await chip(page, "Better arm", "proposal").tap();
        await chip(page, "Compared with", "fast-coder").tap();
        expect(await chip(page, "Better arm", "proposal").getAttribute("aria-pressed")).toBe("true");
        expect(await chip(page, "Compared with", "proposal").count()).toBe(0);
        await why(page).fill("It kept the index.");
        await record(page).tap();
        await footOf(page).getByText(RECORDED, { exact: true }).waitFor();
        expect(await formOf(page).count()).toBe(0);
        expect(await sent(page)).toEqual([
          { case: FIRST_CASE.id, arms: ["proposal", "fast-coder"], axis: "review", preferred: "proposal", reason: "It kept the index." },
        ]);
      });
    });

    it("asks only which was better where there are two arms", async () => {
      await onRuns(
        SCREENS[1],
        async (page) => {
          await answerWrite(page, "/evals/set/calibrate", { ok: true, id: FIRST_CASE.id, sha: "0000000" });
          await openRun(page, "eval-56");
          await openCase(page, caseRow(page, FIRST_CASE.title));
          expect(await armFolds(page).count()).toBe(2);
          await disagree(page).tap();
          await chip(page, "Better arm", "reference (loop)").tap();
          expect(await formOf(page).getByRole("group", { name: "Compared with" }).count()).toBe(0);
          await why(page).fill("It is the shorter one.");
          await record(page).tap();
          await footOf(page).getByText(RECORDED, { exact: true }).waitFor();
          expect(await formOf(page).count()).toBe(0);
          expect(await sent(page)).toEqual([
            { case: FIRST_CASE.id, arms: ["a", "current"], axis: "review", preferred: "a", reason: "It is the shorter one." },
          ]);
        },
        (page) => steerReads(page, "two arms"),
      );
    });

    it("keeps a refused verdict with its text, over Back too", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await answerWrite(page, "/evals/set/calibrate", { ok: false, why: "The set is being changed." });
        await openRun(page, "eval-56");
        await openCase(page, caseRow(page, FIRST_CASE.title));
        await disagree(page).tap();
        await why(page).fill("It kept the index.");
        await record(page).tap();
        await footOf(page).getByText("Not recorded: The set is being changed.", { exact: true }).waitFor();
        expect(await why(page).inputValue()).toBe("It kept the index.");
        await back(page).tap();
        await back(page).waitFor({ state: "detached" });
        await openCase(page, caseRow(page, FIRST_CASE.title));
        expect(await why(page).inputValue()).toBe("It kept the index.");
        await footOf(page).getByText("Not recorded: The set is being changed.", { exact: true }).waitFor();
        expect(await sent(page)).toHaveLength(1);
      });
    });

    it("locks a verdict on its way, and has its answer after the sheet was closed", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await answerWrite(page, "/evals/set/calibrate", { ok: true, id: FIRST_CASE.id, sha: "0000000" }, true);
        await openRun(page, "eval-56");
        await openCase(page, caseRow(page, FIRST_CASE.title));
        await disagree(page).tap();
        await why(page).fill("It kept the index.");
        await record(page).tap();
        await footOf(page).getByRole("button", { name: "Recording…" }).waitFor();
        expect(await why(page).isDisabled()).toBe(true);
        expect(await chip(page, "Better arm", "proposal").isDisabled()).toBe(true);
        await closeRun(page);
        await letAnswer(page);
        await openRun(page, "eval-56");
        await openCase(page, caseRow(page, FIRST_CASE.title));
        await footOf(page).getByText(RECORDED, { exact: true }).waitFor();
        expect(await formOf(page).count()).toBe(0);
        expect(await sent(page)).toHaveLength(1);
      });
    });

    it("offers to add a case the test set does not hold", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await openRun(page, "eval-55");
        await openCase(page, caseRows(page).first());
        await footOf(page).getByText(/this one is not in the set\.$/).waitFor();
        expect(await disagree(page).count()).toBe(0);
        const add = footOf(page).getByRole("button", { name: "Add this case to the test set", exact: true });
        expect((await boxOf(add)).height).toBeGreaterThanOrEqual(44);
        await add.tap();
        expect(await formOf(page).getByPlaceholder("2731, 2740").inputValue()).toBe("877, 881");
        expect(await formOf(page).getByPlaceholder("acme/app").inputValue()).toMatch(/^[\w-]+\/[\w-]+$/);
      });
    });

    it("says so when the test set was not read", async () => {
      await onRuns(
        SCREENS[1],
        async (page) => {
          await openRun(page, "eval-55");
          await openCase(page, caseRows(page).first());
          const unread = footOf(page).getByRole("button", { name: "Test set not read", exact: true });
          await unread.waitFor();
          expect(await unread.isDisabled()).toBe(true);
          expect(await footOf(page).getByRole("button").count()).toBe(1);
        },
        (page) => steerReads(page, "no test set"),
      );
    });

    it("links the patch of a trial and none of the reference, and names a judge that abstained", async () => {
      await onRuns(SCREENS[1], async (page) => {
        await openRun(page, "backtest-12");
        await openCase(page, caseRow(page, "Skip archived projects in the weekly summary"));
        await boxIn(page).getByText("flash abstained: timed out after 600s", { exact: true }).waitFor();
        // Contested, so it is open already.
        expect(await headerOf(page, "current").getAttribute("aria-expanded")).toBe("true");
        const patch = foldOf(page, "current").getByRole("link", { name: "Patch", exact: true });
        expect((await boxOf(patch)).height).toBeGreaterThanOrEqual(44);
        await headerOf(page, "reference").tap();
        await foldOf(page, "reference").getByText("Open to merge", { exact: true }).waitFor();
        expect(await foldOf(page, "reference").getByRole("link").count()).toBe(0);
      });
    });
  });
});
