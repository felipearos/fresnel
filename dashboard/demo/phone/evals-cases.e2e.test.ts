// @vitest-environment node
/**
 * The phone tests of the eval test set and of a case of a run, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `evals.screen.ts`.
 * In a file of its own for the time it takes: one file is one worker's, and CI ends with its longest.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { boxOf, browser, demo, phoneSuite, SCREENS, still, stoodStill } from "./suite";
import { evalRuns } from "./evals-runs";

phoneSuite(null, () => {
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
