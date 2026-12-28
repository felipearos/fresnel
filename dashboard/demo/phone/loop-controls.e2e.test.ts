// @vitest-environment node
/**
 * The phone tests of the first screen of one loop's page, its action bar and the sheets its Controls open, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `loop.screen.ts`.
 * In a file of its own for the time it takes: one file is one worker's, and CI ends with its longest.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import { ofProject } from "./screen";
import { boxOf, browser, demo, onCommandsAt, onEachScreen, phone, phoneSuite, roomAboveDock, SCREENS, settled, still } from "./suite";

const ADA = ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`);

phoneSuite(null, () => {
  describe("the first screen of a loop's page (#1009)", () => {
    const SCREEN = SCREENS[0].height;
    const noticeOf = (page: Page): Locator => page.locator("[data-loop-notice]");
    const linesOf = (page: Page): Locator => page.locator("[data-loop-notices] [data-record]");
    const nowOf = (page: Page): Locator => page.locator("[data-loop-now]");
    const sheetOn = (page: Page): Locator => page.locator("[data-detail-sheet]");

    it.each([
      { loop: "ada", status: "running", reason: null, now: "Implement, phase 2 of 5" },
      { loop: "gus", status: "blocked", reason: "this removes a public endpoint two partners still call", now: "Finish, phase 5 of 5" },
      { loop: "fay", status: "blocked", reason: "hold until the design review on Thursday", now: "Review, phase" },
      { loop: "ivy", status: "failed", reason: "the executor exited 1 three times running", now: "Implement, phase 2 of 5" },
      { loop: "lux", status: "interrupted", reason: "Stop now from the dashboard", now: "Implement, phase 2 of 5" },
      { loop: "hal", status: "blocked", reason: "every ready ticket is blocked", now: "Waiting" },
    ])("has the state, the reason and what it does of $loop", async ({ loop, status, reason, now }) => {
      await onEachScreen(ofProject(`/loops/${loop}`), async (page, width) => {
        const head = page.locator("[data-loop-head]");
        await head.getByText(status, { exact: true }).waitFor();
        const shown = [head, nowOf(page).getByText(now).first()];
        if (reason === null) expect(await noticeOf(page).count()).toBe(0);
        else {
          await noticeOf(page).waitFor();
          shown.push(noticeOf(page).getByText(reason));
        }
        for (const part of shown) {
          const { y, height } = await boxOf(part);
          expect(y + height, `${loop} at ${width}px`).toBeLessThanOrEqual(SCREEN);
        }
        expect(await nowOf(page).locator("h2").textContent()).toBe(loop === "ada" ? "Now" : "Last seen");
        const findings = await page.evaluate(auditPage);
        expect(findings.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
      });
    });

    /** Leaves no sheet behind: the history keeps an open one, and the next screen loads the page with it. */
    const closeSheet = async (page: Page): Promise<void> => {
      await sheetOn(page).getByRole("button", { name: "Close", exact: true }).tap();
      await sheetOn(page).waitFor({ state: "detached" });
    };

    it("tells a failure once, with the runner's own words behind a tap", async () => {
      await onEachScreen(ofProject("/loops/ivy"), async (page) => {
        await noticeOf(page).waitFor();
        const said = await page.locator("[data-page-body]").innerText();
        expect(said.match(/529/g)).toHaveLength(1);
        expect(said).toMatch(/Retrying, attempt 2 of 5, next at \S+/);
        // The action bar has it (#1010), so the notice does not draw it a second time.
        expect(await noticeOf(page).getByRole("button", { name: "Retry & start", exact: true }).count()).toBe(0);
        await noticeOf(page).getByRole("button", { name: "What the runner said" }).tap();
        await sheetOn(page).getByText("retry 3 of 3 in 40s").waitFor();
        await sheetOn(page).getByRole("button", { name: "Retry & start", exact: true }).waitFor();
        await closeSheet(page);
      });
    });

    it("counts what an interrupted loop left, and lists it in the sheet", async () => {
      await onEachScreen(ofProject("/loops/lux"), async (page) => {
        await noticeOf(page).getByRole("button", { name: /^\d+ uncommitted changes?/ }).tap();
        await sheetOn(page).getByText(/^Branch/).waitFor();
        await sheetOn(page).getByText(/^\d+ uncommitted changes?$/).waitFor();
        // A button that asks first closes the sheet, so nothing lies between the question and the page.
        await sheetOn(page).getByRole("button", { name: /^Give #4109 back/ }).tap();
        await sheetOn(page).waitFor({ state: "detached" });
        await page.locator('[data-slot="dialog-content"]').waitFor();
      });
    });

    it("shows the first of several notices in full and a line for each other, which opens its text and buttons", async () => {
      await onEachScreen(ofProject("/loops/senti"), async (page, width) => {
        await noticeOf(page).waitFor();
        expect(await noticeOf(page).locator("h2").textContent()).toBe("Control channel degraded");
        expect(await linesOf(page).count()).toBe(1);
        expect((await boxOf(linesOf(page).first())).height, `one line at ${width}px`).toBeLessThanOrEqual(48);
        await linesOf(page).first().tap();
        await sheetOn(page).getByText("fix the inbox's permissions and send it again").waitFor();
        await closeSheet(page);
      });
    });

    it("opens a line's buttons, and keeps a question through a turn of the phone", async () => {
      await onEachScreen(ofProject("/loops/ivy"), async (page, width) => {
        await linesOf(page).filter({ hasText: "Tickets stuck on this loop" }).tap();
        await sheetOn(page).getByRole("button", { name: "Give back…" }).first().tap();
        await sheetOn(page).waitFor({ state: "detached" });
        const dialog = page.locator('[data-slot="dialog-content"]');
        await dialog.getByRole("textbox").fill("not this one");
        await page.setViewportSize({ width: 844, height: 390 });
        await page.locator("[data-loop-head]").waitFor({ state: "detached" });
        expect(await dialog.getByRole("textbox").inputValue()).toBe("not this one");
        await page.setViewportSize({ width, height: SCREEN });
        await page.locator("[data-loop-head]").waitFor({ state: "attached" });
        expect(await dialog.getByRole("textbox").inputValue()).toBe("not this one");
      });
    });

    it("says its own words for a loop with no phases, with no reading, and that does not exist", async () => {
      await onEachScreen(ofProject("/loops/clara"), async (page) => {
        expect(await nowOf(page).innerText()).not.toMatch(/phase/i);
        expect((await nowOf(page).locator("p").allInnerTexts()).filter((text) => text.trim() === "")).toEqual([]);
        await page.locator("[data-loop-head]").getByText("No ticket right now").waitFor();
      });
      await onEachScreen(ofProject("/loops/pia"), async (page) => {
        expect((await nowOf(page).innerText()).trim()).toBe("The observer could not read this loop");
      });
      await onEachScreen(ofProject("/loops/nobody"), async (page) => {
        await page.getByText("No loop named “nobody”").waitFor();
        expect(await nowOf(page).count()).toBe(0);
        expect((await boxOf(page.getByRole("link", { name: "All loops" }))).height).toBeGreaterThanOrEqual(44);
      });
    });
  });

  // Each opens a phone of its own, so they need not wait for one another: one by
  // one they take a minute of a shard that is close to its job's time limit.
  describe.concurrent("the action bar of a loop's page (#1010)", () => {
    type Command = (page: Page, sent: () => Promise<number>) => Promise<void>;
    const onLoop = (loop: string, check: Command, screen?: (typeof SCREENS)[number]): Promise<void> =>
      onCommandsAt(ofProject(`/loops/${loop}`), async (page, sent) => {
        expect(await rendered(page)).toBe(true);
        await check(page, sent);
      }, screen);

    const actionsOf = (page: Page): Locator => page.locator("[data-action-bar]");
    /** By its whole name, and in the bar: the demo's own banner has a Pause too. */
    const inBar = (page: Page, name: string): Locator => actionsOf(page).getByRole("button", { name, exact: true });
    const wordsOf = (page: Page): Locator => actionsOf(page).locator("[data-bar-words]");
    const answerOf = (page: Page): Locator => actionsOf(page).locator("[data-bar-answer]");
    const sheetOn = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const controlsOf = (page: Page): Locator => page.locator("[data-loop-controls]");
    const inSheet = (page: Page, name: string | RegExp): Locator => controlsOf(page).getByRole("button", { name, exact: true });
    const dialogOf = (page: Page): Locator => page.locator('[data-slot="dialog-content"]');

    async function openControls(page: Page): Promise<void> {
      await inBar(page, "Controls").tap();
      await controlsOf(page).waitFor();
      await still(page);
    }

    /** Leaves no sheet behind: the history keeps an open one, and the next screen loads the page with it. */
    async function closeSheet(page: Page): Promise<void> {
      // It slides in again after an audit, and a tap on a moving button can miss it.
      await still(page);
      await sheetOn(page).getByRole("button", { name: "Close", exact: true }).tap();
      await sheetOn(page).waitFor({ state: "detached" });
    }

    const faultsOf = async (page: Page): Promise<string[]> => (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`);

    const scrollTo = (page: Page, where: "top" | "end"): Promise<void> =>
      page.evaluate((to) => window.scrollTo({ top: to === "top" ? 0 : document.documentElement.scrollHeight, behavior: "instant" }), where);

    it.each([
      { loop: "ada", main: "Pause", deny: false },
      { loop: "gus", main: "Continue", deny: true },
      { loop: "fay", main: "Resume", deny: false },
      { loop: "ivy", main: "Retry & start", deny: false },
      { loop: "jax", main: "Retry & start", deny: false },
      { loop: "lux", main: "Pick up where it left off", deny: false },
      { loop: "hal", main: "Start", deny: false },
      { loop: "kai", main: "Start", deny: false },
      { loop: "quin", main: "Start", deny: false },
      { loop: "nox", main: "Start", deny: false },
      { loop: "clara", main: "Pause", deny: false },
      { loop: "moe", main: null, deny: false },
      { loop: "pia", main: null, deny: false },
    ])("has what the state of $loop asks for in reach as the page opens, 44 px high", async ({ loop, main, deny }) => {
      await onEachScreen(ofProject(`/loops/${loop}`), async (page, width) => {
        const where = `${loop} at ${width}px`;
        if (main !== null) await inBar(page, main).and(page.locator(":enabled")).waitFor();
        const buttons = actionsOf(page).getByRole("button");
        // Beside two others Controls is its icon alone, and has its name for a screen reader.
        expect(await buttons.allInnerTexts(), where).toEqual([...(deny ? ["Stop loop…"] : []), ...(main === null ? [] : [main]), deny ? "" : "Controls"]);
        await inBar(page, "Controls").waitFor();

        const bar = await boxOf(actionsOf(page));
        const places = await boxOf(page.locator("[data-bottom-bar]"));
        expect(await page.evaluate(() => window.scrollY), where).toBe(0);
        expect(bar.y + bar.height, `${where}: over the bottom bar`).toBeLessThanOrEqual(places.y);
        expect([bar.x, bar.width], where).toEqual([0, width]);
        for (const button of await buttons.all()) {
          const box = await boxOf(button);
          expect(box.height, `${where}: ${button}`).toBeGreaterThanOrEqual(44);
          expect(box.width, `${where}: ${button}`).toBeGreaterThanOrEqual(44);
          expect([box.x >= 0, box.x + box.width <= width, box.y >= bar.y, box.y + box.height <= bar.y + bar.height], `${where}: ${button}`).toEqual([true, true, true, true]);
        }
        if (deny) {
          const stop = await boxOf(inBar(page, "Stop loop…"));
          expect((await boxOf(inBar(page, "Continue"))).x - (stop.x + stop.width), `${where}: between Stop loop and Continue`).toBeGreaterThanOrEqual(16);
        }
        if (main === null) {
          const room = await actionsOf(page).evaluate((element) => {
            const { paddingLeft, paddingRight } = getComputedStyle(element);
            return element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
          });
          expect((await boxOf(inBar(page, "Controls"))).width, `${where}: as wide as the bar`).toBeCloseTo(room, 0);
        }
        expect(await faultsOf(page), where).toEqual([]);
      });
    });

    it("has every other action in the Controls sheet, in order, with the stops last under a heading of their own", async () => {
      await onEachScreen(ofProject("/loops/ada"), async (page, width) => {
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
        await openControls(page);
        await sheetOn(page).getByRole("heading", { name: "ada controls", exact: true }).waitFor();
        const PHASES = ["select", "implement", "verify", "review", "finish"];
        const STOPS = ["After this iteration…", "After this phase…", "Right now (cut it short)…"];
        const rows = controlsOf(page).getByRole("button");
        // The text as written: CSS gives a phase its capital.
        const names = async (of: Locator): Promise<string[]> => (await of.allTextContents()).map((text) => text.trim());
        expect(await names(rows)).toEqual(["Pause after this iteration", "Pause after this phase", ...PHASES, "Models", "Restart with current lineup…", ...STOPS]);
        const phases = controlsOf(page).getByRole("group", { name: "Ask me before", exact: true }).getByRole("button");
        expect(await names(phases)).toEqual(PHASES);
        expect(await phases.evaluateAll((all) => all.map((row) => row.getAttribute("aria-pressed")))).toEqual(PHASES.map(() => "false"));
        const stops = controlsOf(page).getByRole("group", { name: "Stop ada", exact: true });
        await stops.getByRole("heading", { name: "Stop ada", exact: true }).waitFor();
        expect(await names(stops.getByRole("button"))).toEqual(STOPS);
        for (const row of await rows.all()) expect((await boxOf(row)).height, `${row} at ${width}px`).toBeGreaterThanOrEqual(44);
        expect(await faultsOf(page), `at ${width}px`).toEqual([]);
        await closeSheet(page);
      });
    });

    it.each([
      { loop: "gus", rows: ["Continue and stop asking before finish"], armed: ["finish"] },
      { loop: "fay", rows: ["Redo verify"], armed: ["review", "finish"] },
      { loop: "lux", rows: ["Give #4109 back…"], armed: [] },
      { loop: "ivy", rows: ["Start without retry"], armed: [] },
    ])("has what only the state of $loop offers in its sheet", async ({ loop, rows, armed }) => {
      await onEachScreen(ofProject(`/loops/${loop}`), async (page, width) => {
        await openControls(page);
        for (const name of rows) expect((await boxOf(inSheet(page, name))).height, `${name} at ${width}px`).toBeGreaterThanOrEqual(44);
        const pressed = controlsOf(page).getByRole("group", { name: "Ask me before", exact: true }).locator('[aria-pressed="true"] .capitalize');
        expect(await pressed.allTextContents()).toEqual(armed);
        expect(await faultsOf(page), `${loop} at ${width}px`).toEqual([]);
        await closeSheet(page);
      });
    });

    it.each(SCREENS)("asks before every stop, a restart and a give back, and sends one command once confirmed ($width px)", async (screen) => {
      /** Presses `row`, wherever it is, and finds the question alone over the page, with nothing sent. */
      const asks = async (page: Page, sent: () => Promise<number>, row: Locator, title: string): Promise<void> => {
        await row.tap();
        await dialogOf(page).getByRole("heading", { name: title, exact: true }).waitFor();
        await sheetOn(page).waitFor({ state: "detached" });
        await still(page);
        expect(await faultsOf(page), title).toEqual([]);
        expect(await sent(), title).toBe(0);
      };
      const cancel = async (page: Page): Promise<void> => {
        await dialogOf(page).getByRole("button", { name: "Cancel" }).tap();
        await dialogOf(page).waitFor({ state: "detached" });
      };
      /** The dialog's own button; one command, once the page has its answer. */
      const confirm = async (page: Page, sent: () => Promise<number>, name: string): Promise<void> => {
        await dialogOf(page).getByRole("button", { name, exact: true }).tap();
        await answerOf(page).waitFor();
        expect(await sent(), name).toBe(1);
      };

      await onLoop("gus", async (page, sent) => {
        const title = "Stop gus instead of continuing?";
        // The notice's own sheet covers the bar, so it has the buttons too, and asks as the bar does.
        await page.locator("[data-loop-notice]").getByRole("button", { name: "More", exact: true }).tap();
        await still(page);
        await asks(page, sent, sheetOn(page).getByRole("button", { name: "Stop loop…", exact: true }), title);
        await cancel(page);
        await asks(page, sent, inBar(page, "Stop loop…"), title);
        await confirm(page, sent, "Stop loop");
      }, screen);

      await onLoop("ada", async (page, sent) => {
        for (const [row, title] of [
          ["After this iteration…", "Stop ada after this iteration?"],
          ["After this phase…", "Stop ada after this phase?"],
          ["Right now (cut it short)…", "Stop ada right now?"],
          ["Restart with current lineup…", "Restart ada with the current lineup?"],
        ] as const) {
          await openControls(page);
          await asks(page, sent, inSheet(page, row), title);
          await cancel(page);
        }
        await openControls(page);
        await asks(page, sent, inSheet(page, "After this iteration…"), "Stop ada after this iteration?");
        await confirm(page, sent, "Stop");
      }, screen);

      await onLoop("lux", async (page, sent) => {
        await openControls(page);
        await asks(page, sent, inSheet(page, "Give #4109 back…"), "Give #4109 back?");
        await confirm(page, sent, "Give #4109 back");
      }, screen);
    });

    it.each(SCREENS)("says above the buttons what became of a command, wherever the page stands ($width px)", async (screen) => {
      await onLoop("ada", async (page, sent) => {
        for (const [at, where] of (["end", "top"] as const).entries()) {
          await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
          await scrollTo(page, where);
          await inBar(page, "Pause").tap();
          // The showcase stands still, so the demo refuses it.
          await answerOf(page).waitFor();
          expect(await sent()).toBe(at + 1);
          await settled(page, screen.width);

          const [bar, line, pause] = [await boxOf(actionsOf(page)), await boxOf(answerOf(page)), await boxOf(inBar(page, "Pause"))];
          expect([bar.x, bar.width], `from the ${where}`).toEqual([0, screen.width]);
          expect([line.x >= 0, line.x + line.width <= screen.width, line.y >= 0], `from the ${where}`).toEqual([true, true, true]);
          expect(line.y + line.height, `from the ${where}`).toBeLessThanOrEqual(pause.y);
          expect(await faultsOf(page), `from the ${where}`).toEqual([]);

          const said = answerOf(page).getByRole("button").first();
          const title = (await said.locator(".font-medium").innerText()).trim();
          const why = (await said.locator(".text-muted-foreground").first().innerText()).trim();
          expect(why).not.toBe("");
          await said.tap();
          await still(page);
          await sheetOn(page).getByRole("heading", { name: "The last command", exact: true }).waitFor();
          // All of it: neither the title nor the reason ends in dots there.
          for (const text of [title, why]) {
            const whole = sheetOn(page).getByText(text).first();
            await whole.waitFor();
            expect(await whole.evaluate((element) => element.scrollWidth <= element.clientWidth || getComputedStyle(element).textOverflow !== "ellipsis"), text).toBe(true);
          }
          expect(await faultsOf(page), `the answer's sheet, from the ${where}`).toEqual([]);

          // Once from the sheet, and once from the line itself.
          if (where === "end") await sheetOn(page).getByRole("button", { name: "Dismiss", exact: true }).tap();
          else {
            await closeSheet(page);
            await answerOf(page).getByRole("button", { name: "Dismiss", exact: true }).tap();
          }
          await sheetOn(page).waitFor({ state: "detached" });
          await answerOf(page).waitFor({ state: "detached" });
        }
      }, screen);
    });

    it("says on the button itself that its command is on its way", async () => {
      await onLoop("ada", async (page, sent) => {
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
        await page.evaluate(() => void ((window as unknown as { __hold: boolean }).__hold = true));
        await inBar(page, "Pause").tap();
        await inBar(page, "Pause…").waitFor();
        expect(await inBar(page, "Pause…").isDisabled()).toBe(true);
        expect(await sent()).toBe(1);
        await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
        await answerOf(page).waitFor();
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
      });
    });

    it("keeps the sheet open through a phase's toggle and a refresh of the page", async () => {
      await onLoop("ada", async (page, sent) => {
        const views = (): Promise<number> => page.evaluate(() => (window as unknown as { __views: number }).__views);
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
        await openControls(page);
        const before = await views();
        // A further answer of the controls' read.
        await page.waitForFunction((seen) => (window as unknown as { __views: number }).__views > seen, before, { timeout: RENDER_TIMEOUT_MS });
        await settled(page, SCREENS[0].width);
        expect(await controlsOf(page).isVisible()).toBe(true);
        expect(await sent()).toBe(0);

        // From the end of the rows: the answer is in the sheet's foot, which covers the bar and stays in sight.
        const review = inSheet(page, "review");
        await review.evaluate((row) => row.scrollIntoView({ block: "start" }));
        const place = await boxOf(review);
        await review.tap();
        const line = sheetOn(page).locator("[data-sheet-foot] [data-bar-answer]");
        await line.waitFor();
        await settled(page, SCREENS[0].width);
        const { y, height } = await boxOf(line);
        expect(y + height).toBeLessThanOrEqual(SCREENS[0].height);
        expect((await boxOf(review)).height).toBe(place.height);
        expect(await faultsOf(page)).toEqual([]);
        expect(await controlsOf(page).isVisible()).toBe(true);
        expect(await sent()).toBe(1);
      });
    });

    /** A phone on which `path` is answered with `status` and `body`; everything else is the demo's. */
    const answering = (path: string, status: number, body: object) => async (): Promise<BrowserContext> => {
      const context = await phone();
      await context.addInitScript(({ path, status, body }) => {
        const at = window as unknown as { __asked: number };
        at.__asked = 0;
        let inner = window.fetch;
        const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
          if (!pathname.endsWith(path)) return inner(input, init);
          at.__asked += 1;
          return Response.json(body, { status });
        };
        Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
      }, { path, status, body });
      return context;
    };

    it("sends a command to the new run once, and leaves its sheet", async () => {
      const at = new Date().toISOString();
      const moved = { loop: "ada", action: "pause", key: "k", run: "run-ada-00", outcome: "needs-reconfirmation", recorded: false, why: "a new run holds the loop", at, issue: null, stop: null };
      await onEachScreen(ofProject("/loops/ada"), async (page) => {
        const asked = (): Promise<number> => page.evaluate(() => (window as unknown as { __asked: number }).__asked);
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
        await inBar(page, "Pause").tap();
        await answerOf(page).getByRole("button").first().tap();
        const again = sheetOn(page).getByRole("button", { name: "Pause the new run", exact: true });
        await again.waitFor();
        await still(page);
        const before = await asked();
        // Two taps in one turn: the second falls on the button of before the first.
        await again.evaluate((button) => {
          (button as HTMLButtonElement).click();
          (button as HTMLButtonElement).click();
        });
        await sheetOn(page).waitFor({ state: "detached" });
        await answerOf(page).waitFor();
        expect(await asked()).toBe(before + 1);
      }, answering("/control", 200, moved));
    });

    it("says that the controls could not be read, not that they are being read", async () => {
      await onEachScreen(ofProject("/loops/ada"), async (page) => {
        await wordsOf(page).getByText(/^The controls could not be read: /).waitFor();
        expect(await inBar(page, "Pause").isDisabled()).toBe(true);
        expect(await faultsOf(page)).toEqual([]);
      }, answering("/controls", 500, { error: "the control record is locked" }));
    });

    it("has Pause drawn off, and says why, while the controls are not read", async () => {
      const unread = async (): Promise<BrowserContext> => {
        const context = await phone();
        await context.addInitScript(() => {
          let inner = window.fetch;
          const wrapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            return pathname.endsWith("/controls") ? new Promise<Response>(() => {}) : inner(input, init);
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        return context;
      };
      await onEachScreen(ofProject("/loops/ada"), async (page, width) => {
        const words = await boxOf(wordsOf(page).getByText("Reading the controls…", { exact: true }));
        const pause = inBar(page, "Pause");
        expect(await pause.isDisabled()).toBe(true);
        expect(words.y + words.height, `at ${width}px`).toBeLessThanOrEqual((await boxOf(pause)).y);
      }, unread);
    });

    it.each(SCREENS)("leaves the page's end clear while an answer is above the buttons ($width px)", async (screen) => {
      await onLoop("ada", async (page) => {
        await inBar(page, "Pause").and(page.locator(":enabled")).waitFor();
        const { dock: without } = await page.evaluate(roomAboveDock);
        await inBar(page, "Pause").tap();
        await answerOf(page).waitFor();
        await settled(page, screen.width);
        const { room, last, dock } = await page.evaluate(roomAboveDock);
        expect(dock, "the dock grew by the answer's line").toBeGreaterThan(without);
        expect(last).not.toBe("");
        expect(room, `the dock over "${last}"`).toBeGreaterThanOrEqual(0);
      }, screen);
    });

    it("is not on a desktop: the header keeps its buttons and the chips", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/loops/ada")}`);
        expect(await rendered(page)).toBe(true);
        const body = page.locator("[data-page-body]");
        // The lineup is its table there, with every stage's fields drawn (#1012).
        await body.getByRole("button", { name: "Models", exact: true }).click();
        for (const name of ["Executor harness", "Executor model", "Correctness model"]) await page.getByRole("dialog", { name: /Model lineup/ }).getByRole("combobox", { name }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        for (const name of ["Pause", "Stop…", "Models"]) await body.getByRole("button", { name, exact: true }).waitFor();
        // The group's help button is no chip.
        const chips = body.getByRole("group", { name: "Ask me before" }).locator("button[aria-pressed]");
        expect((await chips.allTextContents()).map((text) => text.trim().toLowerCase())).toEqual(["select", "implement", "verify", "review", "finish"]);
        expect(await actionsOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe.concurrent("the sheets its Controls open (#1012)", () => {
    const controlsOf = (page: Page): Locator => page.locator("[data-loop-controls]");
    const lineupOf = (page: Page): Locator => page.getByRole("dialog", { name: /Model lineup/ });
    const chatOf = (page: Page): Locator => page.locator("[data-chat-panel]");
    const stagesOf = (page: Page): Locator => lineupOf(page).getByRole("group", { name: "Stages", exact: true }).locator("button[aria-expanded]:not([role=combobox])");
    const stage = (page: Page, name: string): Locator => stagesOf(page).filter({ hasText: new RegExp(`^${name}`) });
    const lineOf = (page: Page): Locator => lineupOf(page).locator('[aria-live="polite"]').last();
    const faultsOf = async (page: Page): Promise<string[]> => (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`);

    async function openControls(page: Page): Promise<void> {
      await page.locator("[data-action-bar]").getByRole("button", { name: /^Controls/ }).tap();
      await controlsOf(page).waitFor();
      await still(page);
    }
    async function openModels(page: Page): Promise<void> {
      await openControls(page);
      await controlsOf(page).getByRole("button", { name: /^Models/ }).tap();
      await stagesOf(page).first().waitFor();
      await still(page);
    }
    async function close(page: Page, sheet: Locator): Promise<void> {
      await still(page);
      await sheet.getByRole("button", { name: "Close", exact: true }).tap();
      await sheet.waitFor({ state: "detached" });
    }
    /** Picks another model for the open stage, and says its name. */
    async function pickOther(page: Page, name: string): Promise<string> {
      const model = lineupOf(page).getByRole("combobox", { name: `${name} model` });
      const before = (await model.innerText()).trim();
      await model.tap();
      const options = page.getByRole("option").filter({ hasNotText: "Other id…" }).filter({ hasNotText: before });
      await options.first().tap();
      await page.getByRole("listbox").waitFor({ state: "detached" });
      return (await model.innerText()).trim();
    }
    /** What stays at the foot of the sheet is all on the screen, and nothing of it is cut. */
    async function barInSight(page: Page, height: number): Promise<void> {
      const line = await boxOf(lineOf(page));
      expect(line.height).toBeLessThanOrEqual(33);
      for (const button of await lineupOf(page).locator(".sticky button").all()) {
        const box = await boxOf(button);
        expect([box.x >= 0, box.y >= line.y, box.y + box.height <= height], `${button}`).toEqual([true, true, true]);
      }
    }

    it("shows what every stage runs in a closed row, and opens one stage at a time", async () => {
      await onEachScreen(ADA, async (page, width) => {
        await openModels(page);
        const rows = await stagesOf(page).evaluateAll((all) => all.map((row) => ({ text: (row as HTMLElement).innerText.trim().split("\n"), open: row.getAttribute("aria-expanded"), height: row.getBoundingClientRect().height })));
        expect(rows.map(({ text }) => text[0])).toEqual(["Orchestrator", "Executor", "Mapper", "Standards", "Spec", "Correctness"]);
        for (const { text, open, height } of rows) {
          expect(text.at(-1), text[0]).toMatch(/^(Claude Code|Codex|OpenCode), \S+/);
          expect(open).toBe("false");
          expect(height).toBeGreaterThanOrEqual(44);
        }
        expect(await lineupOf(page).getByRole("group", { name: "Stages", exact: true }).getByRole("combobox").count()).toBe(0);

        await stage(page, "Executor").tap();
        await lineupOf(page).getByRole("combobox", { name: "Executor model" }).waitFor();
        await stage(page, "Correctness").tap();
        await lineupOf(page).getByRole("combobox", { name: "Correctness model" }).waitFor();
        expect(await lineupOf(page).getByRole("combobox", { name: "Executor model" }).count()).toBe(0);
        expect(await faultsOf(page), `at ${width}px`).toEqual([]);
        await stage(page, "Correctness").tap();
        await lineupOf(page).getByRole("combobox", { name: "Correctness model" }).waitFor({ state: "detached" });

        // The tools stand after the reviewers.
        const refresh = await boxOf(lineupOf(page).getByRole("button", { name: "Refresh models" }));
        const reviewers = await boxOf(lineupOf(page).getByRole("region", { name: "Reviewers", exact: true }));
        expect(refresh.y).toBeGreaterThanOrEqual(reviewers.y + reviewers.height);
        await close(page, lineupOf(page));
      });
    });

    it.each(SCREENS)("marks a changed stage, keeps it through a close, and saves it ($width px)", async (screen) => {
      await onCommandsAt(ADA, async (page, sent) => {
        expect(await rendered(page)).toBe(true);
        await openModels(page);
        await lineOf(page).getByText("No unsaved changes", { exact: true }).waitFor();
        await stage(page, "Executor").tap();
        const picked = await pickOther(page, "Executor");
        await lineOf(page).getByText("Valid", { exact: true }).waitFor();
        await lineOf(page).getByText("1 unsaved change", { exact: true }).waitFor();
        await stage(page, "Executor").tap();
        await stage(page, "Executor").getByText("unsaved", { exact: true }).waitFor({ state: "attached" });
        expect(await stage(page, "Mapper").getByText("unsaved", { exact: true }).count()).toBe(0);
        await barInSight(page, screen.height);
        expect(await faultsOf(page)).toEqual([]);

        await close(page, lineupOf(page));
        await openModels(page);
        await stage(page, "Executor").getByText("unsaved", { exact: true }).waitFor({ state: "attached" });
        expect(await stage(page, "Executor").innerText()).toContain(`, ${picked}`);

        await lineupOf(page).getByRole("button", { name: "Discard", exact: true }).tap();
        await lineOf(page).getByText("Discard 1 change?", { exact: true }).waitFor();
        await lineupOf(page).getByRole("button", { name: "Cancel", exact: true }).tap();

        await lineupOf(page).getByRole("button", { name: "Save lineup", exact: true }).and(page.locator(":enabled")).waitFor();
        const before = await sent();
        await lineupOf(page).getByRole("button", { name: "Save lineup", exact: true }).tap();
        await lineOf(page).getByText(/^Saved 1 change at/).waitFor();
        expect(await sent()).toBe(before + 1);
        expect(await stage(page, "Executor").getByText("unsaved", { exact: true }).count()).toBe(0);
        expect(await stage(page, "Executor").innerText()).toContain(`, ${picked}`);
      }, screen);
    });

    it("has both ways to save the orchestrator in one row, above a keyboard too", async () => {
      await onEachScreen(ADA, async (page, width) => {
        await openModels(page);
        await stage(page, "Orchestrator").tap();
        await pickOther(page, "Orchestrator");
        await lineOf(page).getByText("Valid", { exact: true }).waitFor();
        const names = ["Discard", "Save for next start", "Save & restart now"];
        const tops = [];
        for (const name of names) tops.push(await boxOf(lineupOf(page).getByRole("button", { name, exact: true })));
        expect(new Set(tops.map(({ y, height }) => Math.round(y + height / 2))).size, `at ${width}px`).toBe(1);
        expect(await faultsOf(page), `at ${width}px`).toEqual([]);
        await page.setViewportSize({ width, height: 500 });
        await settled(page, width);
        await still(page);
        await barInSight(page, 500);
        await lineupOf(page).getByRole("button", { name: "Discard", exact: true }).tap();
        await lineupOf(page).getByRole("button", { name: "Discard", exact: true }).tap();
        await lineOf(page).getByText("No unsaved changes", { exact: true }).waitFor();
        await close(page, lineupOf(page));
      });
    });

    it("offers no chat with a running loop that has none", async () => {
      await onEachScreen(ADA, async (page) => {
        await openControls(page);
        expect(await controlsOf(page).locator("[data-talk-row]").count()).toBe(0);
        await close(page, page.locator("[data-detail-sheet]"));
      });
    });

    it("opens a stopped loop's chat, in a short header with the message in sight above a keyboard", async () => {
      await onEachScreen(ofProject("/loops/ivy"), async (page, width) => {
        await openControls(page);
        const row = controlsOf(page).locator("[data-talk-row]");
        expect((await row.innerText()).trim()).toBe("Ask ivy");
        expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        await row.tap();
        await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
        await chatOf(page).locator("[data-chat-transcript] button:enabled").first().tap();
        await chatOf(page).locator('[data-chat="agent"]').getByRole("button", { name: "Copy answer" }).waitFor();
        await still(page);

        await page.setViewportSize({ width, height: 500 });
        await settled(page, width);
        await still(page);
        expect((await boxOf(chatOf(page).locator('[data-slot="sheet-header"]'))).height, `at ${width}px`).toBeLessThanOrEqual(64);
        for (const control of [chatOf(page).getByRole("textbox", { name: "Message" }), chatOf(page).getByRole("button", { name: "Send", exact: true })]) {
          const box = await boxOf(control);
          expect([box.y >= 64, box.y + box.height <= 500], `${control} at ${width}px`).toEqual([true, true]);
        }

        // The rest of where it came from is behind a tap on the source.
        const source = chatOf(page).locator("[data-chat-source] button");
        const rest = chatOf(page).locator("[data-chat-source-more]");
        expect(await rest.count()).toBe(0);
        await source.tap();
        expect((await rest.innerText()).length).toBeGreaterThan((await source.innerText()).length);
        expect(await faultsOf(page), `at ${width}px`).toEqual([]);
        await source.tap();
        await rest.waitFor({ state: "detached" });

        await close(page, chatOf(page));
        const controls = page.locator("[data-action-bar]").getByRole("button", { name: "Controls", exact: true });
        await expect.poll(() => controls.evaluate((button) => button === document.activeElement), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await openControls(page);
        expect((await row.innerText()).trim()).toBe("Continue chat");
        await close(page, page.locator("[data-detail-sheet]"));
      });
    });
  });
});
