// @vitest-environment node
/**
 * The phone tests of one loop's page, in the built demo: its sections and what they open.
 * Its first screen, action bar and Controls are in `loop-controls.e2e.test.ts`.
 * `suite.ts` says how the phone suite works; what is measured is in `loop.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import SCREEN from "./loop.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, landing, onEachScreen, phone, phoneSuite, SCREENS, settled, still } from "./suite";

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
});
