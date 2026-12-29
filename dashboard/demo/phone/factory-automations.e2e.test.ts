// @vitest-environment node
/**
 * The phone tests of the Factory's Automations, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory-automations.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { AutomationsView } from "../../contracts";
import { FACTORY_SECTIONS } from "../../ui/settings-sections";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, lengthProblems, measureLength } from "../phone-audit";
import SCREEN, { AUTOMATIONS } from "./factory-automations.screen";
import { press } from "./screen";
import { boxOf, browser, demo, drawn, openSheet, phone, phoneSuite, SCREENS, settled, still, stillPhone, stoodStill } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the Automations settings (#1047)", () => {
    const AUTOMATIONS = "/settings/automations";
    /** What the page's reads, or its writes, meet: a good answer, a failure, or none until this changes. */
    type Meets = "real" | "fail" | "hold";
    interface Meeting {
      reads: Meets;
      writes: Meets;
      /** What the demo's answer never says. */
      over: Partial<AutomationsView>;
    }
    type AutomationsWindow = Window & { __automations: Meeting & { given: AutomationsView | null; sent: string[] } };

    /**
     * Stands between the page and the demo's answer, from before the first
     * read: the demo assigns `window.fetch` as it starts, so what is assigned
     * is wrapped. The first good answer is kept, and the writes, which the demo
     * refuses, change it as the scheduler would.
     */
    function betweenReads(first: Meeting): void {
      const state: AutomationsWindow["__automations"] = { ...first, given: null, sent: [] };
      (window as unknown as AutomationsWindow).__automations = state;
      const slots = new Map<string, string | null>();
      const write = (path: string, body: { id: string; name?: string; enabled?: boolean }): Response => {
        const view = state.given!;
        const automation = view.automations.find(({ id }) => id === body.id)!;
        if (path.endsWith("/run")) {
          const started = new Date().toISOString();
          const run = { ...view.runs[0]!, id: `${body.id}-now`, automationId: body.id, automationName: automation.name, status: "running" as const, summary: "Started by hand", scheduledFor: started, startedAt: started, endedAt: null };
          automation.lastRun = run;
          view.runs.unshift(run);
          return Response.json({ run });
        }
        if (path.endsWith("/enabled")) {
          if (automation.enabled) slots.set(automation.id, automation.nextRunAt);
          automation.enabled = body.enabled!;
          automation.nextRunAt = automation.enabled ? (slots.get(automation.id) ?? null) : null;
          return Response.json({ automation });
        }
        if (path.endsWith("/remove")) {
          view.automations = view.automations.filter(({ id }) => id !== body.id);
          return Response.json({ removed: body.id });
        }
        automation.name = body.name!;
        return Response.json({ automation });
      };
      const wrap = (fn: typeof window.fetch): typeof window.fetch =>
        (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), window.location.href);
          if (!/^\/api\/automations(\/|$)/.test(pathname)) return fn(input, init);
          const writes = init?.method === "POST";
          if (writes) state.sent.push(pathname);
          const meets = (): string => (writes ? state.writes : state.reads);
          while (meets() === "hold") await new Promise((next) => requestAnimationFrame(next));
          if (meets() === "fail") return Response.json({ error: "AutomationFailed", message: "the host is away" }, { status: 500 });
          if (writes) return write(pathname, JSON.parse(String(init.body)));
          state.given ??= { ...((await (await fn(input, init)).json()) as AutomationsView), ...state.over };
          return Response.json(state.given);
        }) as typeof window.fetch;
      let current = wrap(window.fetch);
      Object.defineProperty(window, "fetch", {
        configurable: true,
        get: () => current,
        set: (fn: typeof window.fetch) => {
          current = wrap(fn);
        },
      });
    }

    const meet = (page: Page, next: Partial<Meeting>): Promise<void> =>
      page.evaluate((change) => void Object.assign((window as unknown as AutomationsWindow).__automations, change), next);
    const givenTo = async (page: Page): Promise<AutomationsView> => (await page.evaluate(() => (window as unknown as AutomationsWindow).__automations.given))!;
    const sentBy = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as AutomationsWindow).__automations.sent);

    /** Runs `check` on the page as `screen` draws it; `from` is the page visited before it. */
    async function onAutomations(
      screen: { width: number; height: number },
      check: (page: Page) => Promise<void>,
      { from, ...meeting }: Partial<Meeting> & { from?: string } = {},
    ): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        const first: Meeting = { reads: "real", writes: "real", over: {}, ...meeting };
        await page.addInitScript(betweenReads, first);
        await page.setViewportSize(screen);
        if (from !== undefined) await page.goto(`${demo!.origin}${from}`, { timeout: RENDER_TIMEOUT_MS });
        await page.goto(`${demo!.origin}${AUTOMATIONS}`, { timeout: RENDER_TIMEOUT_MS });
        // Placeholders stay for as long as the read is held.
        if (first.reads !== "hold") expect(await rendered(page)).toBe(true);
        await tabOf(page, "Automations").waitFor();
        // The demo's own bar covers the foot of a sheet; no phone has it.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await check(page);
      } finally {
        await context.close();
      }
    }

    const bodyOf = (page: Page): Locator => page.locator("[data-page-body]");
    const tabOf = (page: Page, name: "Automations" | "Runs"): Locator => page.getByRole("tab", { name, exact: true });
    const rows = (page: Page): Locator => page.locator('[data-record^="automation:"]');
    const runRows = (page: Page): Locator => page.locator('[data-record^="automation-run:"]');
    const rowOf = (page: Page, name: string): Locator => rows(page).filter({ hasText: name });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    // Under a second view the first one's foot is still there, hidden.
    const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]:not([hidden])");
    const act = (page: Page, name: string): Promise<void> => footOf(page).getByRole("button", { name, exact: true }).tap();
    const searchOf = (page: Page): Locator => page.getByRole("searchbox", { name: "Search" });
    const pausedFold = (page: Page): Locator => bodyOf(page).getByRole("button", { name: /^Paused/ });
    const marksOf = (list: Locator): Promise<(string | null)[]> => list.evaluateAll((all) => all.map((row) => row.getAttribute("data-record")));
    const countOf = (list: Locator, count: number, what?: string): Promise<void> => expect.poll(() => list.count(), { timeout: RENDER_TIMEOUT_MS, message: what }).toBe(count);

    async function openRuns(page: Page): Promise<void> {
      await tabOf(page, "Runs").tap();
      await runRows(page).first().waitFor();
    }

    /** Opens the rest of every list on show. */
    async function showAll(page: Page): Promise<void> {
      const more = bodyOf(page).getByRole("button", { name: /^Show all \d+$/ });
      while ((await more.count()) > 0) {
        const left = await more.count();
        await more.first().tap();
        await countOf(more, left - 1);
      }
    }

    async function openRow(page: Page, row: Locator): Promise<void> {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    async function closeSheet(page: Page): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    /** What the sheet says, label to value. */
    const fieldsOf = (page: Page): Promise<Record<string, string>> =>
      sheetOf(page).locator("dl > div").evaluateAll((all) =>
        Object.fromEntries(all.map((field) => [field.querySelector("dt")!.textContent, (field.querySelector("dd") as HTMLElement).innerText.replace(/\s+/g, " ").trim()])),
      );

    /** That all of `line` is on the screen with nothing over it, as the page stands: nothing here scrolls. */
    async function inSight(line: Locator): Promise<void> {
      await line.waitFor();
      await expect
        .poll(
          () =>
            line.evaluate((element) => {
              const box = element.getBoundingClientRect();
              const inside = box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth;
              const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
              return inside && hit !== null && (element.contains(hit) || hit.contains(element));
            }),
          { timeout: RENDER_TIMEOUT_MS, message: `${line} is on the screen` },
        )
        .toBe(true);
    }

    it("has no fault on either tab with all of it open, no table, and the runs in 1.2 screens", async () => {
      await onAutomations(SCREENS[0], async (page) => {
        const problems: string[] = [];
        const audit = async (tab: string): Promise<void> => {
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${tab} at ${screen.width}px: ${rule}: ${element} (${detail})`);
          }
          expect(await page.locator("table").count(), tab).toBe(0);
          await page.setViewportSize(SCREENS[0]);
          await settled(page, SCREENS[0].width);
        };
        const { automations, runs } = await givenTo(page);
        await rows(page).first().waitFor();
        await pausedFold(page).tap();
        await showAll(page);
        await countOf(rows(page), automations.length);
        await audit("Automations");

        await openRuns(page);
        await settled(page, SCREENS[0].width);
        // Its page has the budget of the tab it opens on, so this one is measured here.
        problems.push(...lengthProblems("Runs", await page.evaluate(measureLength, "page" as const), SCREENS[0].height, { Runs: 1.2 }));
        await showAll(page);
        await countOf(runRows(page), runs.length);
        await audit("Runs");
        expect(problems, problems.join("\n")).toEqual([]);
      });
    });

    it.each(SCREENS)("opens on the one that failed, and its sheet says why, uncut, at $width px", async (screen) => {
      await onAutomations(screen, async (page) => {
        await rows(page).first().waitFor();
        expect(await rows(page).first().innerText()).toMatch(/^Weekly architecture review\n/);
        await openRow(page, rows(page).first());
        const why = sheetOf(page).getByText("claude exited 1: the weekly usage limit is spent", { exact: true });
        await inSight(why);
        expect(await why.evaluate((line) => [line.scrollWidth <= line.clientWidth, line.scrollHeight <= line.clientHeight])).toEqual([true, true]);
      });
    });

    it("leaves just what a counter counts, and a second tap brings the first list back", async () => {
      await onAutomations(SCREENS[1], async (page) => {
        for (const [tab, name, list, labels] of [
          ["Automations", "Automations in numbers", rows(page), ["failed", "running", "missed", "active", "paused"]],
          ["Runs", "Runs in numbers", runRows(page), ["failed in 24h", "failed in 7d", "done in 24h", "done in 7d"]],
        ] as const) {
          await tabOf(page, tab).tap();
          await list.first().waitFor();
          const before = await marksOf(list);
          const counters = page.getByRole("list", { name, exact: true }).getByRole("button");
          const texts = (await counters.allInnerTexts()).map((text) => text.trim());
          expect(texts.map((text) => text.replace(/^\d+\s+/, ""))).toEqual(labels);
          for (const [at, text] of texts.entries()) {
            const counter = counters.nth(at);
            await counter.tap();
            await expect.poll(() => counter.getAttribute("aria-pressed"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
            await showAll(page);
            await countOf(list, Number.parseInt(text, 10), `${tab}: ${text}`);
            await counter.tap();
            await expect.poll(() => counter.getAttribute("aria-pressed"), { timeout: RENDER_TIMEOUT_MS }).toBe("false");
            await expect.poll(() => marksOf(list), { timeout: RENDER_TIMEOUT_MS, message: `${tab}: after ${text}` }).toEqual(before);
          }
        }
      });
    });

    it("says in a sheet all that the desktop's two tables have", async () => {
      await onAutomations(SCREENS[1], async (page) => {
        const { automations, runs } = await givenTo(page);
        const pause = automations.find(({ id }) => id === "deploy-pause")!;
        await rows(page).first().waitFor();
        await openRow(page, rowOf(page, pause.name));
        await sheetOf(page).getByRole("heading", { name: pause.name, exact: true }).waitFor();
        const said = await fieldsOf(page);
        expect(said).toMatchObject({ Project: pause.project, Action: "Pause loops · ada, bo" });
        // A date after the age, which is all a phone has where the desktop has a tooltip.
        expect(said["Schedule"]).toBe("Tuesdays at 1:00 PM · America/Santiago 0 13 * * 2");
        expect(said["Next run"]).toMatch(/^in 6d · .*\d/);
        expect(said["Last run"]).toMatch(/^Done 20h ago · .*\d.* Paused 2 loops at their next boundary$/);
        await closeSheet(page);

        await openRuns(page);
        const run = runs.find(({ automationId, trigger }) => automationId === "architecture-review" && trigger === "manual")!;
        await openRow(page, page.locator(`[data-record="automation-run:${run.id}"]`));
        await sheetOf(page).getByRole("heading", { name: run.automationName, exact: true }).waitFor();
        expect(await fieldsOf(page)).toEqual({
          Run: `#${run.number} · manual`,
          Time: expect.stringMatching(/\d/),
          Result: "Failed",
          Summary: run.summary,
          Log: run.logPath,
          Worktrees: `Kept · ${run.workspaces[0]!.path}`,
        });
      });
    });

    it("answers Run now, Pause, Resume and a saved edit in the sheet, which stays open", async () => {
      await onAutomations(SCREENS[1], async (page) => {
        const name = "Nightly loop stop";
        await rows(page).first().waitFor();
        await openRow(page, rowOf(page, name));
        const answered = async (text: string): Promise<void> => {
          await inSight(footOf(page).getByRole("status").getByText(text, { exact: true }));
          expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
        };
        await act(page, "Run now");
        await answered(`Started a run of “${name}”.`);
        await expect.poll(async () => (await fieldsOf(page))["Last run"], { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Running just now/);

        await act(page, "Pause");
        await answered(`Paused “${name}”.`);
        await footOf(page).getByRole("button", { name: "Resume", exact: true }).waitFor();
        expect((await fieldsOf(page))["Next run"]).toBe("Paused");
        await act(page, "Resume");
        await answered(`Resumed “${name}”.`);
        await footOf(page).getByRole("button", { name: "Pause", exact: true }).waitFor();
        expect((await fieldsOf(page))["Next run"]).toMatch(/^in \d+h · /);

        await act(page, "Edit");
        await page.locator("#automation-name").fill("Evening loop stop");
        await page.getByRole("button", { name: "Save", exact: true }).tap();
        await page.locator("#automation-name").waitFor({ state: "detached" });
        await answered("Saved “Evening loop stop”.");
        await sheetOf(page).getByRole("heading", { name: "Evening loop stop", exact: true }).waitFor();
        expect(await sentBy(page)).toEqual(["/api/automations/run", "/api/automations/enabled", "/api/automations/enabled", "/api/automations"]);
      });
    });

    it("asks before it deletes, stays open on a refusal, and says on the page what is gone", async () => {
      await onAutomations(SCREENS[1], async (page) => {
        await rows(page).first().waitFor();
        // The last one, so the page is scrolled away from its top.
        const row = rows(page).last();
        const name = (await row.innerText()).split("\n")[0]!;
        const count = await rows(page).count();
        await openRow(page, row);
        const ask = sheetOf(page).getByRole("button", { name: "Delete", exact: true });
        const asked = sheetOf(page).getByRole("heading", { name: `Delete “${name}”?`, exact: true });
        await ask.tap();
        await asked.waitFor();
        await act(page, "Cancel");
        await sheetOf(page).getByRole("heading", { name, exact: true }).waitFor();
        expect(await sentBy(page)).toEqual([]);

        await meet(page, { writes: "fail" });
        await ask.tap();
        await asked.waitFor();
        await act(page, "Delete");
        await inSight(footOf(page).getByRole("status").getByText(/the host is away$/));
        expect(await asked.isVisible()).toBe(true);

        await meet(page, { writes: "real" });
        await act(page, "Delete");
        await sheetOf(page).waitFor({ state: "detached" });
        const answer = bodyOf(page).getByRole("status").getByText(`Deleted “${name}”.`, { exact: true });
        await inSight(answer);
        await expect.poll(() => page.evaluate(() => document.activeElement?.id), { timeout: RENDER_TIMEOUT_MS }).toBe("automations-answer");
        expect((await boxOf(answer)).y).toBeLessThan((await boxOf(tabOf(page, "Automations"))).y);
        await countOf(rows(page), count - 1);
        await countOf(rowOf(page, name), 0);
      });
    });

    it("says in a toast what came of an action whose sheet was closed first, wherever the page is scrolled", async () => {
      await onAutomations(
        SCREENS[0],
        async (page) => {
          await rows(page).first().waitFor();
          await openRow(page, rowOf(page, "Resume them after the deploy window"));
          await act(page, "Run now");
          await expect.poll(() => sentBy(page), { timeout: RENDER_TIMEOUT_MS }).toHaveLength(1);
          await closeSheet(page);
          const answer = page.getByRole("list", { name: "Notifications" }).getByText("Started a run of “Resume them after the deploy window”.", { exact: true });
          expect(await answer.count()).toBe(0);
          await meet(page, { writes: "real" });
          await inSight(answer);
          expect(await sheetOf(page).count()).toBe(0);
        },
        { writes: "hold" },
      );
    });

    it("leaves the next automation's sheet open when the delete of the one before it is answered", async () => {
      await onAutomations(
        SCREENS[1],
        async (page) => {
          await rows(page).first().waitFor();
          const [gone, next] = ["Nightly flake hunt", "Resume them after the deploy window"];
          await openRow(page, rowOf(page, gone));
          await sheetOf(page).getByRole("button", { name: "Delete", exact: true }).tap();
          await sheetOf(page).getByRole("heading", { name: `Delete “${gone}”?`, exact: true }).waitFor();
          await act(page, "Delete");
          await expect.poll(() => sentBy(page), { timeout: RENDER_TIMEOUT_MS }).toHaveLength(1);
          await closeSheet(page);
          await openRow(page, rowOf(page, next));
          await meet(page, { writes: "real" });
          await page.getByRole("list", { name: "Notifications" }).getByText(`Deleted “${gone}”.`, { exact: true }).waitFor();
          // Drawn under the sheet, so that whatever the read would close is closed by now.
          await countOf(rowOf(page, gone), 0);
          await still(page);
          expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
          expect(await sheetOf(page).getByRole("heading", { name: next, exact: true }).isVisible()).toBe(true);
        },
        { writes: "hold" },
      );
    });

    it("goes from a sheet to that automation's runs, and Back does not open the sheet again", async () => {
      await onAutomations(
        SCREENS[1],
        async (page) => {
          const { runs } = await givenTo(page);
          const name = "Nightly flake hunt";
          await rows(page).first().waitFor();
          await openRow(page, rowOf(page, name));
          await sheetOf(page).getByRole("button", { name: "See its runs" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
          await expect.poll(() => tabOf(page, "Runs").getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
          expect(await searchOf(page).inputValue()).toBe(name);
          await expect.poll(() => page.evaluate(() => document.activeElement?.id), { timeout: RENDER_TIMEOUT_MS }).toBe("automations-top");
          await runRows(page).first().waitFor();
          await showAll(page);
          expect(await marksOf(runRows(page))).toEqual(runs.filter(({ automationName }) => automationName === name).map(({ id }) => `automation-run:${id}`));
          await page.goBack();
          await page.waitForURL((url) => url.pathname === "/factory");
          expect(await rendered(page)).toBe(true);
          expect(await sheetOf(page).count()).toBe(0);
        },
        { from: "/factory" },
      );
    });

    it("finds the runs of an automation under the name it had before", async () => {
      await onAutomations(SCREENS[0], async (page) => {
        await rows(page).first().waitFor();
        await openRow(page, rowOf(page, "Nightly loop stop"));
        await act(page, "Edit");
        await page.locator("#automation-name").fill("Evening halt");
        await page.getByRole("button", { name: "Save", exact: true }).tap();
        await sheetOf(page).getByRole("heading", { name: "Evening halt", exact: true }).waitFor();
        await sheetOf(page).getByRole("button", { name: "See its runs" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await runRows(page).first().waitFor();
        expect(await searchOf(page).inputValue()).toBe("Evening halt");
        expect(await marksOf(runRows(page))).toEqual(["automation-run:nightly-stop-2", "automation-run:nightly-stop-1"]);
      });
    });

    it("keeps an open sheet, and claims no empty list, when the host cannot list its automations", async () => {
      await onAutomations(SCREENS[0], async (page) => {
        const problem = "automations.ts list timed out";
        await rows(page).first().waitFor();
        await openRow(page, rowOf(page, "Nightly loop stop"));
        // The host's answer then: a good status, with a problem and nothing else.
        await page.evaluate((said) => {
          const state = (window as unknown as AutomationsWindow).__automations;
          state.given = { automations: [], runs: [], timer: { active: false, lastTickAt: null, installCommand: "" }, problem: said };
        }, problem);
        await bodyOf(page).getByText(problem, { exact: true }).waitFor({ state: "attached" });
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
        expect((await fieldsOf(page))["Project"]).toBe("storefront");
        await closeSheet(page);
        for (const text of ["No automations yet.", "The scheduler is not running, so nothing fires."]) expect(await bodyOf(page).getByText(text).count(), text).toBe(0);
        await tabOf(page, "Runs").tap();
        expect(await bodyOf(page).getByText("No runs yet.").count()).toBe(0);
      });
    });

    it("cuts a long prompt at six lines until it is asked for, and names the repository", async () => {
      await onAutomations(SCREENS[1], async (page) => {
        await rows(page).first().waitFor();
        await pausedFold(page).tap();
        await openRow(page, rowOf(page, "Draft the release notes"));
        const prompt = sheetOf(page).locator("p", { hasText: /^Draft release notes from/ });
        const cut = (): Promise<boolean> => prompt.evaluate((text) => text.scrollHeight > text.clientHeight + 1);
        expect(await cut()).toBe(true);
        await sheetOf(page).getByRole("button", { name: "Show the whole prompt" }).tap();
        await sheetOf(page).getByRole("button", { name: "Show less" }).waitFor();
        expect(await cut()).toBe(false);
        expect(await fieldsOf(page)).toMatchObject({ Project: SHOWCASE_ID, Repository: "web", "Last run": "Never" });
      });
    });

    it("searches and filters both tabs, and Clear brings all of a list back", async () => {
      await onAutomations(SCREENS[0], async (page) => {
        const { automations, runs } = await givenTo(page);
        await rows(page).first().waitFor();
        const before = await marksOf(rows(page));
        await searchOf(page).fill("no such automation");
        await bodyOf(page).getByText("Nothing matches.", { exact: true }).waitFor();
        await countOf(rows(page), 0);
        await bodyOf(page).getByRole("button", { name: "Clear", exact: true }).tap();
        await expect.poll(() => marksOf(rows(page)), { timeout: RENDER_TIMEOUT_MS }).toEqual(before);
        expect(await searchOf(page).inputValue()).toBe("");

        // The sheet's own Clear too: a search left on would still leave nothing.
        await searchOf(page).fill("no such automation");
        await countOf(rows(page), 0);
        await page.getByRole("button", { name: "Filter", exact: true }).tap();
        await footOf(page).getByRole("button", { name: "Clear", exact: true }).tap();
        await footOf(page).getByRole("button", { name: `Show ${automations.length}`, exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(await marksOf(rows(page))).toEqual(before);

        // One project's, and those of every project, since they reach it too.
        const { project } = automations.find(({ id }) => id === "flake-hunt")!;
        const reaching = automations.filter((automation) => automation.project === null || automation.project === project);
        await page.getByRole("button", { name: "Filter", exact: true }).tap();
        await sheetOf(page).getByRole("radio", { name: project!, exact: true }).tap();
        await footOf(page).getByRole("button", { name: `Show ${reaching.length}`, exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await pausedFold(page).tap();
        await countOf(rows(page), reaching.length);
        expect((await marksOf(rows(page))).sort()).toEqual(reaching.map(({ id }) => `automation:${id}`).sort());

        await openRuns(page);
        await showAll(page);
        const wanted = runs.filter(({ automationId }) => reaching.some(({ id }) => id === automationId));
        expect(wanted.length).toBeLessThan(runs.length);
        expect(await marksOf(runRows(page))).toEqual(wanted.map(({ id }) => `automation-run:${id}`));
      });
    });

    it("holds the place of the list while it loads, and says so when a read fails, the first or a later one", async () => {
      await onAutomations(
        SCREENS[0],
        async (page) => {
          const skeletons = bodyOf(page).locator('[data-slot="skeleton"]');
          const add = page.getByRole("button", { name: "New automation" });
          const refresh = page.getByRole("button", { name: "Refresh", exact: true });
          await skeletons.first().waitFor();
          expect(await add.isDisabled()).toBe(true);
          expect(await rows(page).count()).toBe(0);

          await meet(page, { reads: "fail" });
          const unread = bodyOf(page).getByText(/^The automations could not be read \(.*the host is away.*\)/);
          await unread.waitFor();
          expect(await skeletons.count()).toBe(0);
          expect(await rows(page).count()).toBe(0);
          await meet(page, { reads: "real" });
          await refresh.tap();
          await rows(page).first().waitFor();
          expect(await unread.count()).toBe(0);
          expect(await add.isEnabled()).toBe(true);

          const before = await marksOf(rows(page));
          await meet(page, { reads: "fail" });
          await refresh.tap();
          await bodyOf(page).getByText(/^The last refresh failed \(.*the host is away.*\); this is the list from the read before it\.$/).waitFor();
          expect(await marksOf(rows(page))).toEqual(before);
        },
        { reads: "hold" },
      );
    });

    it("says that there is nothing yet, and above the tabs that the timer is off, with its command on a tap", async () => {
      const installCommand = "bun automations.ts install-timer";
      await onAutomations(
        SCREENS[1],
        async (page) => {
          await bodyOf(page).getByText("No automations yet.", { exact: true }).waitFor();
          const line = bodyOf(page).getByRole("button", { name: /^The scheduler is not running/ });
          expect((await boxOf(line)).y).toBeLessThan((await boxOf(tabOf(page, "Automations"))).y);
          const command = bodyOf(page).getByText(installCommand, { exact: true });
          expect(await command.count()).toBe(0);
          await line.tap();
          await inSight(command);
          await tabOf(page, "Runs").tap();
          await bodyOf(page).getByText("No runs yet.", { exact: true }).waitFor();
          expect(await line.isVisible()).toBe(true);
        },
        { over: { automations: [], runs: [], timer: { active: false, lastTickAt: null, installCommand } } },
      );
    });

    it("stays tables on a desktop, where every Factory page wears its scope, which a phone has in the help", async () => {
      const scope = "Factory · applies to every project";
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AUTOMATIONS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        for (const [tab, columns] of [["Automations", ["Name", "Project", "Action", "Next run", "Last run"]], ["Runs", ["Run", "Automation", "Result", "Workspace"]]] as const) {
          await tabOf(page, tab).click();
          await page.getByRole("columnheader", { name: columns[1], exact: true }).first().waitFor();
          expect((await page.locator("table").first().locator("thead th").allInnerTexts()).slice(0, columns.length)).toEqual(columns);
          expect(await page.locator('[data-slot="summary-strip"], [data-slot="record-row"]').count(), tab).toBe(0);
          expect(await rows(page).count()).toBe(0);
          expect(await runRows(page).count()).toBe(0);
        }
        expect(await page.getByText(scope, { exact: true }).isVisible()).toBe(true);
      } finally {
        await context.close();
      }

      const small = await stillPhone();
      try {
        const page = await small.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        for (const { id } of FACTORY_SECTIONS) {
          await page.goto(`${demo!.origin}/settings/${id}`, { timeout: RENDER_TIMEOUT_MS });
          expect(await rendered(page)).toBe(true);
          const help = page.getByRole("button", { name: "About this page" });
          await help.waitFor();
          expect(await page.getByText(scope).count(), id).toBe(0);
          await help.tap();
          await page.locator("[data-page-help]").getByText(scope, { exact: true }).waitFor();
        }
      } finally {
        await small.close();
      }
    });
  });

  describe("the sheets", () => {
    describe("the automation editor (#1046)", () => {
      const editor = (page: Page): Locator => page.locator('[data-slot="sheet-content"]');
      const more = (page: Page): Locator => editor(page).getByRole("button", { name: /^More options/ });

      /** Runs `check` on a new automation's editor, opened and at rest on `screen`. */
      async function onEditor(screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
        const context = await phone();
        try {
          const page = await context.newPage();
          await page.setViewportSize(screen);
          await openSheet(page, AUTOMATIONS, [press("New automation")]);
          await check(page);
        } finally {
          await context.close();
        }
      }

      it("opens with no field in focus and More options closed, and only Cancel closes it", async () => {
        await onEditor(SCREENS[0], async (page) => {
          expect(await page.evaluate(() => document.activeElement?.getAttribute("data-slot"))).toBe("sheet-content");
          expect(await more(page).getAttribute("aria-expanded")).toBe("false");
          const summary = await more(page).innerText();
          await more(page).tap();
          const timezone = await page.locator("#automation-timezone").inputValue();
          expect(timezone).not.toBe("");
          expect(summary).toContain(timezone);
          expect(summary).toContain(`${await page.locator("#automation-grace").innerText()} grace`);
          expect(await page.locator("#automation-precheck").inputValue()).toBe("");
          expect(summary).toContain("no precheck");

          const name = page.locator("#automation-name");
          await name.fill("Half written");
          await page.keyboard.press("Escape");
          await drawn(page);
          expect(await editor(page).getAttribute("data-state")).toBe("open");
          // By hand: the sheet is as wide as the screen, so no finger reaches what is behind it.
          await page.locator('[data-slot="sheet-overlay"]').evaluate((overlay) => {
            const touch = { bubbles: true, cancelable: true, composed: true, pointerType: "touch", isPrimary: true };
            overlay.dispatchEvent(new PointerEvent("pointerdown", touch));
            overlay.dispatchEvent(new PointerEvent("pointerup", touch));
            overlay.dispatchEvent(new PointerEvent("click", touch));
          });
          await drawn(page);
          expect(await editor(page).getAttribute("data-state")).toBe("open");
          expect(await name.inputValue()).toBe("Half written");

          await editor(page).getByRole("button", { name: "Cancel" }).tap();
          await editor(page).waitFor({ state: "detached" });
        });
      });

      it("opens More options on a problem in it, and keeps its foot above a keyboard with every problem listed", async () => {
        await onEditor(SCREENS[0], async (page) => {
          await more(page).tap();
          await page.locator("#automation-timezone").fill("");
          await more(page).tap();
          await page.locator("#automation-timezone").waitFor({ state: "detached" });
          // An empty cron line as well: then all that can be wrong with a draft at once is.
          await page.locator("#automation-schedule").tap();
          await page.getByRole("option", { name: "Custom" }).tap();
          // Read back, and emptied again if need be: `fill("")` presses Delete on whatever has the focus, and the
          // select gives the focus back to its trigger as it closes, which can be between the two (#1202).
          const cron = page.getByRole("textbox", { name: "Cron line" });
          const emptied = async (): Promise<string> => {
            await cron.fill("");
            return await cron.inputValue();
          };
          await expect.poll(emptied, { timeout: RENDER_TIMEOUT_MS, message: "the Cron line is empty" }).toBe("");
          await editor(page).getByRole("button", { name: "Create", exact: true }).tap();

          await page.locator("#automation-timezone").waitFor();
          expect(await more(page).getAttribute("aria-expanded")).toBe("true");
          const foot = page.locator('[data-slot="sheet-footer"]');
          await foot.getByText("Name a timezone").waitFor();

          await page.setViewportSize({ width: 390, height: 500 });
          await settled(page, 390);
          const problems = foot.getByRole("listitem");
          expect(await problems.allInnerTexts()).toEqual([
            expect.stringMatching(/^Name the automation/),
            expect.stringMatching(/^Write the prompt/),
            expect.stringMatching(/^A cron line/),
            expect.stringMatching(/^Name a timezone/),
          ]);
          const inView = async (control: Locator): Promise<void> => {
            const { x, y, width, height } = await boxOf(control);
            expect([x >= 0, y >= 0, x + width <= 390, y + height <= 500], String(control)).toEqual([true, true, true, true]);
          };
          await inView(foot);
          for (const name of ["Cancel", "Create"]) {
            const button = foot.getByRole("button", { name, exact: true });
            await inView(button);
            expect((await boxOf(button)).height, name).toBeGreaterThanOrEqual(44);
          }
          // The list scrolls in its own box, so the last of them is a swipe away and not lost.
          for (const problem of await problems.all()) {
            await problem.scrollIntoViewIfNeeded();
            const seen = await problem.evaluate((item) => {
              const [own, list] = [item.getBoundingClientRect(), item.parentElement!.getBoundingClientRect()];
              return own.top >= list.top - 1 && own.bottom <= list.bottom + 1;
            });
            expect(seen, await problem.innerText()).toBe(true);
          }
        });
      });

      it("lists its templates inside a short screen, and one picked fills the name and the prompt", async () => {
        await onEditor({ width: 360, height: 500 }, async (page) => {
          await editor(page).getByRole("button", { name: "Use template" }).tap();
          const menu = page.getByRole("menu");
          await menu.waitFor();
          // Until it stands still: it opens by growing.
          await menu.evaluate((element) => Promise.all(element.getAnimations().map(({ finished }) => finished)));
          const { x, y, width, height } = await boxOf(menu);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(x + width).toBeLessThanOrEqual(360);
          expect(y + height).toBeLessThanOrEqual(500);
          await page.getByRole("menuitem", { name: /Weekly dependency audit/ }).tap();
          await menu.waitFor({ state: "detached" });
          expect(await page.locator("#automation-name").inputValue()).toBe("Weekly dependency audit");
          expect(await page.locator("#automation-prompt").inputValue()).toMatch(/^Audit this project's dependencies/);
        });
      });

      it("keeps a draft when the phone is turned, and a stray tap or Escape does not lose it there either", async () => {
        await onEditor(SCREENS[0], async (page) => {
          await page.locator("#automation-name").fill("Half written");
          await page.setViewportSize({ width: 844, height: 390 });
          const dialog = page.locator('[data-slot="dialog-content"]');
          await dialog.waitFor();
          const name = dialog.getByRole("textbox", { name: "Name" });
          expect(await name.inputValue()).toBe("Half written");
          expect(await name.evaluate((field) => field === document.activeElement)).toBe(false);
          await page.touchscreen.tap(4, 195);
          await page.keyboard.press("Escape");
          await drawn(page);
          expect(await dialog.getAttribute("data-state")).toBe("open");
          await dialog.getByRole("button", { name: "Cancel" }).click();
          await dialog.waitFor({ state: "detached" });
        });
      });

      it("is a dialog on a desktop, with Name in focus", async () => {
        await onEditor({ width: 1280, height: 900 }, async (page) => {
          expect(await editor(page).count()).toBe(0);
          expect(await page.locator('[data-slot="dialog-content"]').count()).toBe(1);
          expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Name");
        });
      });
    });
  });
});
