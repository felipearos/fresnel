// @vitest-environment node
/**
 * The phone tests of Evals, in the built demo: its runs and its lists.
 * The New run sheet is in `evals-new-run.e2e.test.ts`, the test set and the cases in `evals-cases.e2e.test.ts`.
 * `suite.ts` says how the phone suite works; what is measured is in `evals.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import SCREEN from "./evals.screen";
import { boxOf, browser, demo, phoneSuite, SCREENS, still, stoodStill } from "./suite";
import { evalRuns } from "./evals-runs";

phoneSuite(SCREEN, () => {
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

    /** Counts the reads of the Inbox from here on. A hidden page polls nothing, so they are an action's own. */
    const countReads = (page: Page): Promise<void> =>
      page.evaluate(() => {
        const seen = window as Window & { __reads?: number };
        seen.__reads = 0;
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        const real = window.fetch;
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          if (new URL(input instanceof Request ? input.url : String(input), location.href).pathname.endsWith("/evals/inbox")) seen.__reads! += 1;
          return real(input, init);
        }) as typeof window.fetch;
      });
    const reads = (page: Page): Promise<number | undefined> => page.evaluate(() => (window as Window & { __reads?: number }).__reads);

    it("read the list again at once when an action is answered under a ticket, and say so once the sheet is closed", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/dismiss", { ok: true, removed: "x" }, true);
        await openRow(page, listed(page, "inbox").first());
        await button(page, "Dismiss").tap();
        await button(page, "Confirm dismiss").tap();
        await button(page, "Dismissing…").waitFor();
        // Evals draws no ticket of its own (`PANEL_PAGES`), so this writes the entry a link in a sheet leaves over it.
        await page.evaluate(() => {
          const { state } = window.history;
          window.history.pushState({ ...state, __TSR_index: (state.__TSR_index ?? 0) + 1, detailSheetCovered: true, panelOverPage: true }, "", "?ticket=4160");
        });
        await countReads(page);
        await letAnswer(page);
        await expect.poll(() => reads(page), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
        // The late answer took no step back: that one would have closed the ticket.
        await still(page);
        expect(new URL(page.url()).search).toBe("?ticket=4160");
        expect(await sheetOf(page).count()).toBe(1);
        await page.goBack();
        await expect.poll(() => new URL(page.url()).search, { timeout: RENDER_TIMEOUT_MS }).toBe("");
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await closed(page);
        await page.locator("[data-page-body]").getByText("Dismissed. It leaves the inbox.", { exact: true }).waitFor();
      });
    });

    it("read the list again when the tab is left while the sheet still slides out", async () => {
      await onList(SCREENS[0], "inbox", async (page) => {
        await answerWrite(page, "/evals/inbox/dismiss", { ok: true, removed: "x" }, true);
        await openRow(page, listed(page, "inbox").first());
        await button(page, "Dismiss").tap();
        await button(page, "Confirm dismiss").tap();
        await button(page, "Dismissing…").waitFor();
        // Slides out for as long as the test needs.
        await page.addStyleTag({ content: "@keyframes held { to { opacity: 0.5 } } [data-detail-sheet][data-state=closed] { animation: held 60s !important }" });
        await countReads(page);
        await letAnswer(page);
        await page.locator("[data-detail-sheet][data-state=closed]").waitFor();
        expect(await reads(page)).toBe(0);
        // Not by its role: the page is hidden from a reader until the sheet is gone.
        await page.locator("[role=tab]", { hasText: TAB.proposals }).evaluate((tab) => tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
        await listed(page, "proposals").first().waitFor();
        await expect.poll(() => reads(page), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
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
});
