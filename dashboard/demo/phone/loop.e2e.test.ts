// @vitest-environment node
/**
 * The phone tests of one loop's page, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `loop.screen.ts`.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import SCREEN from "./loop.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, landing, onCommandsAt, onEachScreen, phone, phoneSuite, roomAboveDock, SCREENS, settled, still } from "./suite";

/** The rows a loop's page folds its sections into on a phone, in order (#1008). */
const LOOP_ROWS = ["Activity", "Issues", "Repositories", "Plugins", "Notifications", "Raw log", "Cost", "Runs", "Control history", "Run"] as const;

const ADA = ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`);

/** The header of one row of a loop's page: a body has folds and titles of its own. */
const rowHead = (page: Page, name: string): Locator =>
  page.locator('[data-slot="fold"] > :is(h2, h3) > button').filter({ has: page.locator("span.font-medium", { hasText: new RegExp(`^${name}$`) }) });

/** Every row of a loop's page as it stands. A summary's text is without what only a screen reader hears of its tone. */
const loopRows = (page: Page): Promise<{ title: string; summary: string; open: boolean }[]> =>
  page.locator('[data-slot="fold"] > :is(h2, h3) > button').evaluateAll((heads) =>
    heads.map((head) => {
      const [title, summary] = [...head.querySelectorAll("span.truncate")].map((text) => text.textContent!.trim());
      return { title: title ?? "", summary: summary ?? "", open: head.getAttribute("aria-expanded") === "true" };
    }),
  );

/** Opens a row by a tap, unless it is open, and waits for its body. */
async function openRow(page: Page, name: string): Promise<void> {
  const head = rowHead(page, name);
  if ((await head.getAttribute("aria-expanded")) === "false") await head.tap();
  // From the header up to its fold, and down to the fold's own body.
  await head.locator("xpath=../..").locator('> [data-slot="collapsible-content"]').waitFor();
}

phoneSuite(SCREEN, () => {
  it("has no fault in a loop page's sections, each row opened by a tap", async () => {
    const problems: string[] = [];
    await onEachScreen(ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), async (page, width) => {
      expect((await loopRows(page)).map(({ title }) => title)).toEqual(LOOP_ROWS);
      // The second screen finds them open: the page remembers.
      for (const name of LOOP_ROWS) await openRow(page, name);
      expect((await loopRows(page)).filter(({ open }) => !open)).toEqual([]);
      expect(await rendered(page)).toBe(true);
      await settled(page, width);
      const findings = await page.evaluate(auditPage);
      problems.push(...findings.map(({ rule, element, detail }) => `${width}px: ${rule}: ${element} (${detail})`));
      // A short value of the lists of facts that ends in dots: no tap shows the rest.
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('[data-thumb] [data-slot="collapsible-content"] :is(dd, p, div)')]
          .filter((element) => getComputedStyle(element).textOverflow === "ellipsis" && element.scrollWidth > element.clientWidth)
          .map((element) => element.textContent ?? ""),
      );
      problems.push(...cut.map((text) => `${width}px: ends in dots: ${text}`));
      // Only a strip may move sideways: the summary's, or the filter tabs of Activity.
      const dragged = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-page-body] [data-slot="fold"] *')]
          .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowX) && element.scrollWidth > element.clientWidth + 1 && element.getAttribute("role") !== "tablist")
          .map((element) => element.outerHTML.slice(0, 120)),
      );
      problems.push(...dragged.map((html) => `${width}px: scrolls sideways: ${html}`));
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });

  describe("a loop's sections as rows (#1008)", () => {
    /** `onEachScreen` whose second screen starts with the rows as new, not as the first left them. */
    const afresh = (path: string, use: (page: Page, width: number) => Promise<void>): Promise<void> =>
      onEachScreen(path, async (page, width) => {
        await use(page, width);
        await page.evaluate(() => sessionStorage.clear());
      });

    const strip = (page: Page): Locator => page.locator('[data-slot="summary-strip"]');

    it("are ten closed rows in order, each with its line, under what the loop is doing now and the strip", async () => {
      await afresh(ADA, async (page, width) => {
        // The plugins' line and the cost's come with reads of their own.
        await expect.poll(async () => (await loopRows(page)).filter(({ summary }) => summary === "" || summary.endsWith("…")), { timeout: RENDER_TIMEOUT_MS }).toEqual([]);
        const rows = await loopRows(page);
        expect(rows.map(({ title }) => title)).toEqual(LOOP_ROWS);
        expect(rows.filter(({ open }) => open)).toEqual([]);

        const now = await boxOf(page.locator("[data-loop-now]").filter({ hasText: "Implement, phase 2 of 5" }));
        const counters = await boxOf(strip(page));
        const first = await boxOf(rowHead(page, LOOP_ROWS[0]));
        expect(now.y + now.height, `now over the strip at ${width}px`).toBeLessThanOrEqual(counters.y);
        expect(counters.y + counters.height, `the strip over the rows at ${width}px`).toBeLessThanOrEqual(first.y);
      });
    });

    it.each([
      { counter: /no checkout$/, row: "Repositories" },
      { counter: /^Last 7 days/, row: "Cost" },
    ])("open $row from its counter, with the header in sight under the page's", async ({ counter, row }) => {
      await afresh(ADA, async (page, width) => {
        const head = rowHead(page, row);
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        await strip(page).getByRole("button", { name: counter }).tap();
        await expect.poll(() => head.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        const place = await landing(head);
        expect(place.clear, `${row} at ${width}px`).toBe(true);
        expect(place.below).toBeGreaterThanOrEqual(0);
        const { y, height } = await boxOf(head);
        // The demo's own bar covers the foot of the screen.
        expect(y + height).toBeLessThanOrEqual((await boxOf(page.locator(".demo-banner"))).y);
        expect((await loopRows(page)).filter(({ open }) => open).map(({ title }) => title)).toEqual([row]);
      });
    });

    it("stay as they were left after a reload, each loop's apart from another's", async () => {
      await afresh(ADA, async (page, width) => {
        const openOn = async (path: string): Promise<string[]> => {
          await page.goto(`${demo!.origin}${path}`);
          expect(await rendered(page)).toBe(true);
          await settled(page, width);
          return (await loopRows(page)).filter(({ open }) => open).map(({ title }) => title);
        };
        await openRow(page, "Runs");
        await page.reload();
        expect(await rendered(page)).toBe(true);
        expect((await loopRows(page)).filter(({ open }) => open).map(({ title }) => title)).toEqual(["Runs"]);
        expect(await openOn(ofProject("/loops/bo"))).toEqual([]);
        expect(await openOn(ADA)).toEqual(["Runs"]);
      });
    });

    it("check the plugins once a visit, and follow the raw log only once its row opens", async () => {
      const context = await phone();
      try {
        // The demo answers in the page, so no request leaves it to be counted. `boot.ts` puts its own
        // `fetch` and `EventSource` in place when it runs: each is wrapped as it is set.
        await context.addInitScript(() => {
          const asked: string[] = [];
          (window as Window & { __asked?: string[] }).__asked = asked;
          let ask = window.fetch;
          Object.defineProperty(window, "fetch", {
            configurable: true,
            get: () => ask,
            set: (answer: typeof fetch) => {
              ask = ((input: RequestInfo | URL, init?: RequestInit) => {
                const url = input instanceof Request ? input.url : String(input);
                asked.push(`${init?.method ?? "GET"} ${new URL(url, location.href).pathname}`);
                return answer(input, init);
              }) as typeof fetch;
            },
          });
          let Source = window.EventSource;
          Object.defineProperty(window, "EventSource", {
            configurable: true,
            get: () => Source,
            set: (Given: typeof EventSource) => {
              Source = class extends Given {
                constructor(url: string | URL) {
                  super(url);
                  asked.push(`STREAM ${new URL(url, location.href).pathname}`);
                }
              };
            },
          });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        const asked = (what: RegExp): Promise<number> =>
          page.evaluate(() => (window as Window & { __asked?: string[] }).__asked!).then((all) => all.filter((one) => what.test(one)).length);
        const CHECK = /^POST \/api\/(p\/[^/]+\/)?doctor$/;
        const LOG = /^STREAM \/api\/(p\/[^/]+\/)?loops\/ada\/output$/;

        await page.goto(`${demo!.origin}${ADA}`);
        expect(await rendered(page)).toBe(true);
        await expect.poll(async () => (await loopRows(page)).find(({ title }) => title === "Plugins")?.summary, { timeout: RENDER_TIMEOUT_MS }).toMatch(/need a fix$/);
        expect(await asked(CHECK)).toBe(1);

        const plugins = rowHead(page, "Plugins");
        const recheck = page.getByRole("button", { name: "Re-check" }).first();
        await openRow(page, "Plugins");
        await recheck.waitFor();
        await plugins.tap();
        await recheck.waitFor({ state: "detached" });
        await openRow(page, "Plugins");
        await recheck.waitFor();
        await settled(page, SCREENS[0].width);
        expect(await asked(CHECK)).toBe(1);
        // One more that is asked for is counted.
        await recheck.tap();
        await expect.poll(() => asked(CHECK), { timeout: RENDER_TIMEOUT_MS }).toBe(2);

        // The page's own stream is counted, so the log's would have been.
        expect(await asked(/^STREAM /)).toBeGreaterThan(0);
        expect(await asked(LOG)).toBe(0);
        await openRow(page, "Raw log");
        await expect.poll(() => asked(LOG), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
      } finally {
        await context.close();
      }
    });

    it("open Repositories by itself on a loop that can take work in none, and not for one missing checkout", async () => {
      // pia's one checkout cannot be read; ada works in two repositories and has none in the third.
      await afresh(ofProject("/loops/pia"), async (page) => {
        const open = (await loopRows(page)).filter((row) => row.open);
        expect(open.map(({ title }) => title)).toEqual(["Repositories"]);
        expect(open[0]!.summary).toContain("cannot be seen");
      });
      await afresh(ADA, async (page) => {
        const row = (await loopRows(page)).find(({ title }) => title === "Repositories");
        expect(row).toEqual({ title: "Repositories", summary: "docs: no checkout", open: false });
      });
    });

    it.each([
      { what: "a role without phases", loop: "clara", rows: LOOP_ROWS },
      { what: "a loop nothing is observed of", loop: "pia", rows: LOOP_ROWS.filter((name) => name !== "Activity" && name !== "Issues") },
    ])("hold something each on $what", async ({ loop, rows }) => {
      await afresh(ofProject(`/loops/${loop}`), async (page, width) => {
        expect((await loopRows(page)).map(({ title }) => title)).toEqual(rows);
        expect((await loopRows(page)).filter(({ summary }) => summary === "")).toEqual([]);
        expect(await page.locator("[data-loop-phases]").count()).toBe(0);
        for (const name of rows) await openRow(page, name);
        expect(await rendered(page)).toBe(true);
        const bodies = await page.locator('[data-slot="fold"]:not([data-slot="fold"] *) > [data-slot="collapsible-content"]').evaluateAll((all) => all.map((body) => (body as HTMLElement).innerText.trim()));
        expect(bodies).toHaveLength(rows.length);
        expect(rows.filter((_, at) => bodies[at] === ""), `at ${width}px`).toEqual([]);
      });
    });

    it("are not on a desktop: the four tiles and the Details stay on the page", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ADA}`);
        expect(await rendered(page)).toBe(true);
        const details = page.getByRole("heading", { name: "Details", exact: true }).locator("..");
        // The Cost row comes with the usage.
        await expect
          .poll(() => details.locator('[data-slot="collapsible-trigger"] > span.font-medium').allTextContents(), { timeout: RENDER_TIMEOUT_MS })
          .toEqual(["Activity", "Raw log", "Notifications", "Control history", "Runs", "Run", "Cost"]);
        expect(await page.locator("[data-page-body] [data-item-card] > span:first-child").allTextContents()).toEqual(["Iteration", "This ticket", "Last 7 days", "Context"]);
        expect(await page.locator('[data-slot="fold"]').count()).toBe(0);
        expect(await strip(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("a loop's opened sections (#1011)", () => {
    const sheetOn = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const bodyOf = (page: Page, name: string): Locator => rowHead(page, name).locator("xpath=../..").locator('> [data-slot="collapsible-content"]');
    const recordsOf = (page: Page, name: string): Locator => bodyOf(page, name).locator('button[data-slot="record-row"]');
    const closeSheet = async (page: Page): Promise<void> => {
      await still(page);
      await sheetOn(page).getByRole("button", { name: "Close", exact: true }).tap();
      await sheetOn(page).waitFor({ state: "detached" });
    };
    const fresh = (path: string, use: (page: Page, width: number) => Promise<void>): Promise<void> =>
      onEachScreen(path, async (page, width) => {
        await use(page, width);
        await page.evaluate(() => sessionStorage.clear());
      });

    it("are each at most a screen and a half long, with no card in them", async () => {
      const long: string[] = [];
      await fresh(ADA, async (page, width) => {
        for (const name of LOOP_ROWS) await openRow(page, name);
        await page.locator('[data-page-body] [data-slot="fold"] [data-slot="skeleton"]').first().waitFor({ state: "detached" });
        const limit = 1.5 * SCREENS.find((screen) => screen.width === width)!.height;
        for (const name of LOOP_ROWS) {
          const { height } = await boxOf(bodyOf(page, name));
          if (height > limit) long.push(`${name} at ${width}px: ${Math.round(height)}px of ${limit}`);
        }
        expect(await page.locator('[data-slot="fold"] [data-slot="card"]').count()).toBe(0);
      });
      expect(long).toEqual([]);
    });

    it.each([
      { section: "Activity", row: /^orchestrator/, says: ["State", "Last action", "Runs on", "When"], does: [] },
      { section: "Issues", row: /^#3901/, says: ["State", "Pull request", "When"], does: ["Open ticket #3901", "Open PR #6901"] },
      { section: "Repositories", row: /^api/, says: ["State", "Folder"], does: [] },
      { section: "Plugins", row: /^Slack/, says: ["Repair history"], does: ["Re-check"] },
      { section: "Notifications", row: /main is red/, says: ["Kind", "Priority", "Raised", "Sent to"], does: ["Next"] },
      { section: "Cost", row: /^#525/, says: ["Cost", "Iterations", "Last activity"], does: ["Open #525"] },
      { section: "Cost", row: /^claude-opus/, says: ["Reported cost", "Input", "Output", "Cache read", "Cache write"], does: [] },
      { section: "Runs", row: /interrupted/, says: ["Outcome", "Why", "Iterations", "Started", "Ended", "Run"], does: [] },
    ])("open a sheet from a row of $section, $row", async ({ section, row, says, does }) => {
      await fresh(ADA, async (page) => {
        await openRow(page, section);
        const record = recordsOf(page, section).filter({ hasText: row }).first();
        await record.tap();
        for (const label of says) await sheetOn(page).getByText(label, { exact: true }).first().waitFor();
        for (const name of does) await sheetOn(page).locator("[data-sheet-foot]").getByRole(name.startsWith("Open") ? "link" : "button", { name, exact: true }).waitFor();
        const findings = await page.evaluate(auditPage);
        expect(findings.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
        await closeSheet(page);
      });
    });

    it("list the commands a loop was sent, and say what became of one", async () => {
      await fresh(ofProject("/loops/dex"), async (page) => {
        await openRow(page, "Control history");
        const history = bodyOf(page, "Control history").getByRole("region", { name: "History", exact: true });
        await history.locator('button[data-slot="record-row"]').filter({ hasText: /^resume/ }).tap();
        for (const label of ["Outcome", "When"]) await sheetOn(page).getByText(label, { exact: true }).waitFor();
        await sheetOn(page).getByText("the loop is not held: there is nothing to resume").first().waitFor();
        await closeSheet(page);
      });
    });

    it("turn a plugin off only from its sheet, after a question there", async () => {
      await fresh(ADA, async (page) => {
        // The demo answers in the page, so its own `fetch` is the one to listen on.
        await page.evaluate(() => {
          const asked: unknown[] = ((window as unknown as { __asked: unknown[] }).__asked = []);
          const answer = window.fetch;
          window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).includes("/doctor") && typeof init?.body === "string") asked.push(JSON.parse(init.body));
            return answer(input, init);
          }) as typeof fetch;
        });
        const disables = async (): Promise<unknown[]> =>
          (await page.evaluate(() => (window as unknown as { __asked: unknown[] }).__asked)).filter((body) => JSON.stringify(body).includes("disable-plugin"));
        await openRow(page, "Plugins");
        await recordsOf(page, "Plugins").filter({ hasText: /^Slack/ }).tap();
        const turnOff = sheetOn(page).getByRole("button", { name: "Turn the plugin off for this project", exact: true });
        await turnOff.tap();
        await sheetOn(page).getByText("Disable the Slack plugin?").waitFor();
        await sheetOn(page).getByRole("button", { name: "Cancel", exact: true }).tap();
        await turnOff.tap();
        expect(await disables()).toEqual([]);
        await sheetOn(page).getByRole("button", { name: "Disable", exact: true }).tap();
        await sheetOn(page).waitFor({ state: "detached" });
        await expect.poll(disables, { timeout: RENDER_TIMEOUT_MS }).toEqual([expect.objectContaining({ loop: "ada", plugin: "slack", repair: "disable-plugin" })]);
        // The demo changes no project, so it refuses: the section says so where the row still is.
        await bodyOf(page, "Plugins").getByRole("status").filter({ hasText: "the demo only diagnoses them" }).waitFor();
      });
    });

    it("say why a plugin was not turned off, where its sheet was", async () => {
      await fresh(ADA, async (page) => {
        // The doctor answers a repair it could not make as it answers one it made: with a step.
        await page.evaluate(() => {
          const answer = window.fetch;
          let last: Record<string, unknown> = {};
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            if (!String(input).includes("/doctor")) return answer(input, init);
            const step = { check: "channel", action: "disable-plugin", result: "not-repairable", why: "it is on through the host's list" };
            if (String(init?.body).includes("disable-plugin")) return Response.json({ ...last, steps: [step] });
            const read = await answer(input, init);
            last = (await read.clone().json()) as Record<string, unknown>;
            return read;
          }) as typeof fetch;
        });
        await openRow(page, "Plugins");
        const section = bodyOf(page, "Plugins");
        // Asked again through the stand-in, so it has a diagnosis to answer with.
        await section.getByRole("button", { name: "Re-check", exact: true }).tap();
        await expect.poll(() => section.getByRole("button", { name: "Re-check", exact: true }).isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await recordsOf(page, "Plugins").filter({ hasText: /^Slack/ }).tap();
        await still(page);
        await sheetOn(page).getByRole("button", { name: "Turn the plugin off for this project", exact: true }).tap();
        await sheetOn(page).getByRole("button", { name: "Disable", exact: true }).tap();
        await sheetOn(page).waitFor({ state: "detached" });
        await section.getByRole("status").filter({ hasText: "Slack: Can't be repaired from here: it is on through the host's list" }).waitFor();
        expect(await recordsOf(page, "Plugins").filter({ hasText: /^Slack/ }).count()).toBe(1);
      });
    });

    it("list only what the live reading has different from the record", async () => {
      await fresh(ofProject("/loops/dex"), async (page) => {
        await openRow(page, "Run");
        const live = bodyOf(page, "Run").getByRole("region", { name: "Live presence", exact: true });
        await live.getByText(/^The live reading differs from the record, observed /).waitFor();
        expect(await live.locator("dt").allTextContents()).toEqual(["Iteration"]);
        expect((await live.locator("dd").innerText()).replace(/\s+/g, " ")).toBe("10 record: 9");
        expect((await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
      });
    });

    it("say in one line that the live reading agrees, and keep the raw record closed", async () => {
      await fresh(ADA, async (page) => {
        await openRow(page, "Run");
        const run = bodyOf(page, "Run");
        await run.getByText(/^The live reading agrees, observed /).waitFor();
        const raw = run.getByRole("button", { name: "Raw record", exact: true });
        expect(await raw.getAttribute("aria-expanded")).toBe("false");
        expect(await run.locator("pre").count()).toBe(0);
        await raw.tap();
        await run.locator("pre").filter({ hasText: '"loop": "ada"' }).waitFor();
        await run.getByRole("button", { name: "Copy raw record" }).waitFor();
      });
    });

    it("follow the raw log's end until a scroll up, and go back to it with a button", async () => {
      const context = await phone();
      try {
        // The demo has no streams, so this one stands in for the loop's log. `boot.ts` sets its own `EventSource` when it runs.
        await context.addInitScript(() => {
          const at = window as unknown as { __print: (from: number, count: number) => void; __next: () => void };
          class LogSource extends EventTarget {
            readyState = 1;
            onopen: (() => void) | null = null;
            onmessage: ((message: { data: string }) => void) | null = null;
            onerror: (() => void) | null = null;
            constructor() {
              super();
              at.__print = (from, count) =>
                this.onmessage?.({ data: JSON.stringify({ kind: "append", text: Array.from({ length: count }, (_, line) => `line ${from + line} ${"word ".repeat(12)}\n`).join("") }) });
              at.__next = () => {
                this.onmessage?.({ data: JSON.stringify({ kind: "reset", log: "iter-13.log", reason: null }) });
                at.__print(201, 100);
              };
              setTimeout(() => {
                this.onopen?.();
                this.onmessage?.({ data: JSON.stringify({ kind: "reset", log: "iter-12.log", reason: null }) });
                at.__print(1, 100);
              }, 0);
            }
            close(): void {}
          }
          let Source: unknown = window.EventSource;
          Object.defineProperty(window, "EventSource", {
            configurable: true,
            get: () => Source,
            set: (Given: typeof EventSource) => {
              Source = function (url: string | URL) {
                return new URL(url, location.href).pathname.endsWith("/loops/ada/output") ? new LogSource() : new Given(url);
              };
            },
          });
        });
        await onEachScreen(
          ADA,
          async (page, width) => {
            await openRow(page, "Raw log");
            const log = page.locator("[data-raw-log]");
            await log.filter({ hasText: "line 100 " }).waitFor();
            await bodyOf(page, "Raw log").getByText("iter-12.log").waitFor();
            const print = (from: number): Promise<void> => page.evaluate((first) => (window as unknown as { __print: (from: number, count: number) => void }).__print(first, 10), from);
            const left = (): Promise<number> => log.evaluate((box) => Math.round(box.scrollHeight - box.scrollTop - box.clientHeight));
            const jump = bodyOf(page, "Raw log").getByRole("button", { name: "Jump to the end" });
            const height = SCREENS.find((screen) => screen.width === width)!.height;
            expect(Math.abs((await boxOf(log)).height - height * 0.6)).toBeLessThanOrEqual(1);

            expect(await left()).toBeLessThanOrEqual(1);
            await print(101);
            await log.filter({ hasText: "line 110 " }).waitFor();
            expect(await left()).toBeLessThanOrEqual(1);
            expect(await jump.count()).toBe(0);

            await log.evaluate((box) => box.scrollTo(0, 200));
            await jump.waitFor();
            await print(111);
            await log.filter({ hasText: "line 120 " }).waitFor();
            expect(await log.evaluate((box) => box.scrollTop)).toBe(200);

            await jump.tap();
            await jump.waitFor({ state: "detached" });
            await expect.poll(left, { timeout: RENDER_TIMEOUT_MS }).toBeLessThanOrEqual(1);
            await print(121);
            await log.filter({ hasText: "line 130 " }).waitFor();
            expect(await left()).toBeLessThanOrEqual(1);

            // The next iteration's log takes this one's place, and is followed though this one was not.
            await log.evaluate((box) => box.scrollTo(0, 200));
            await jump.waitFor();
            await page.evaluate(() => (window as unknown as { __next: () => void }).__next());
            await bodyOf(page, "Raw log").getByText("iter-13.log").waitFor();
            await log.filter({ hasText: "line 300 " }).waitFor();
            await expect.poll(left, { timeout: RENDER_TIMEOUT_MS }).toBeLessThanOrEqual(1);
            expect(await jump.count()).toBe(0);
          },
          () => Promise.resolve(context),
        );
      } finally {
        await context.close();
      }
    });
  });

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
