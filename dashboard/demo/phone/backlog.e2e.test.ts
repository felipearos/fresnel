// @vitest-environment node
/**
 * The phone tests of the Backlog, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `backlog.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { FrontierRead, ProjectReposResult } from "../../contracts";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./backlog.screen";
import { barOf, ofProject } from "./screen";
import {
  alertSheet,
  boxOf,
  browser,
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
  settled,
  sheetOpen,
  still,
} from "./suite";

phoneSuite(SCREEN, () => {
  describe("Notifications and Backlog (#865)", () => {
    /** For you on a phone's Backlog: a fold, its header and its rows. */
    const forYouFold = (page: Page): Locator => page.locator('[data-slot="fold"]').filter({ has: page.locator('[data-slot="collapsible-trigger"]', { hasText: /^For you/ }) });
    const headerOf = (fold: Locator): Locator => fold.locator('[data-slot="collapsible-trigger"]');
    const ticketRows = (within: Page | Locator): Locator => within.locator('[data-slot="record-row"][data-record^="backlog-ticket:"]');

    /** The lists of By state (#1005), in their order. */
    const STATE_FOLDS = ["Ready now", "In flight", "Occupied", "Blocked", "Specs and stuck"];
    const stateFold = (page: Page, title: string): Locator =>
      pageBody(page).locator('[data-slot="fold"]').filter({ has: page.locator('[data-slot="collapsible-trigger"]', { hasText: new RegExp(`^${title}`) }) });

    const searchBox = (page: Page): Locator => page.getByRole("searchbox", { name: "Search the backlog" });
    /** The filters that are on, each a chip under the search row (#1006). */
    const filterChips = (page: Page): Locator => pageBody(page).getByRole("button", { name: /^Remove filter: / });
    const filterChip = (page: Page, label: string): Locator => page.getByRole("button", { name: `Remove filter: ${label}`, exact: true });

    /** Taps choices of the Backlog's filter sheet, each by its group's label and its own, then closes it: with Show, or with Close when nothing matches. */
    async function chooseFilters(page: Page, ...choices: readonly (readonly [group: "Repository" | "Show" | "Group by", choice: string])[]): Promise<void> {
      await filterButton(page).tap();
      await still(page);
      for (const [group, choice] of choices) {
        // A choice of Show has its count after its name.
        const radio = alertSheet(page).getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name: new RegExp(`^${choice}( \\d+)?$`) });
        await radio.tap();
        await expect.poll(() => radio.getAttribute("aria-checked"), { timeout: RENDER_TIMEOUT_MS, message: `${group}: ${choice}` }).toBe("true");
      }
      const show = alertSheet(page).getByRole("button", { name: /^Show \d+$/ });
      await ((await show.count()) > 0 ? show : alertSheet(page).getByRole("button", { name: "Close", exact: true })).tap();
      await alertSheet(page).waitFor({ state: "detached" });
    }

    /** Has For you show every row, and returns how many its header counts. */
    async function showAllForYou(page: Page): Promise<number> {
      const count = await numberIn(headerOf(forYouFold(page)));
      await forYouFold(page).getByRole("button", { name: `Show all ${count}`, exact: true }).tap();
      await page.waitForFunction((wanted) => document.querySelectorAll('[data-slot="fold"] [data-record^="backlog-ticket:"]').length === wanted, count);
      return count;
    }

    /** Opens every closed section of the page, and the ones inside them. Clicked in the page: one can lie under a bar. */
    async function openFolds(page: Page): Promise<void> {
      await page.waitForFunction(
        () => {
          const closed = document.querySelectorAll<HTMLElement>('[data-page-body] [data-slot="collapsible-trigger"][data-state="closed"]');
          for (const trigger of closed) trigger.click();
          return closed.length === 0;
        },
        undefined,
        { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
      );
    }

    /**
     * Whether each element is whole on the screen. Asked of the screen too,
     * which knows what the header, a bar at the bottom or the demo's banner
     * lies over. Handed to `evaluateAll`, so self-contained.
     */
    function inSight(elements: Element[]): boolean[] {
      const top = document.querySelector("[data-frame-header]")!.getBoundingClientRect().bottom;
      return elements.map((element) => {
        const box = element.getBoundingClientRect();
        if (box.height === 0 || box.top < top || box.bottom > window.innerHeight) return false;
        return [box.top + 2, box.top + box.height / 2, box.bottom - 2].every((y) => {
          const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 20), y);
          return hit !== null && element.contains(hit);
        });
      });
    }

    it.each(SCREENS)("keep a long title in For you to two lines, in a row that is one button, at $width px", async (screen) => {
      await onPhone("/backlog", screen, async (page) => {
        const count = await showAllForYou(page);
        const rows = await ticketRows(forYouFold(page)).evaluateAll((all) =>
          all.map((row) => {
            const title = row.querySelector(".line-clamp-2")!;
            title.textContent = "Move every upload of a workspace to the new region without a pause in the service, and tell each member of it when theirs is done";
            const lines = (element: Element) => Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
            return { controls: row.querySelectorAll("a, button, [role=button], [role=link]").length, title: lines(title), facts: lines(title.parentElement!.nextElementSibling!) };
          }),
        );
        expect(rows).toEqual(Array.from({ length: count }, () => ({ controls: 0, title: 2, facts: 1 })));
        await settled(page, screen.width);
        // With titles this long, nothing else in a row may have been pushed out or covered.
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
      });
    });

    /**
     * Has one of the demo's own answers replaced: the backlog's read by an
     * unread one, by none at all, by one with nothing for the operator, or by
     * one with a blocker in another repository than its ticket; or
     * the refusal of a ticket's repository by a machine that takes it.
     */
    async function withFrontier(page: Page, answer: "unread" | "held" | "nothing for you" | "blocker in web" | "routed"): Promise<void> {
      await page.addInitScript((how) => {
        // The demo puts its `fetch` in place before the page's first read, so this waits for that one and wraps it.
        let current = window.fetch;
        Object.defineProperty(window, "fetch", {
          configurable: true,
          get: () => current,
          set: (demo: typeof window.fetch) => {
            current = (async (input: RequestInfo | URL, init?: RequestInit) => {
              const { pathname } = new URL(input instanceof Request ? input.url : input, window.location.href);
              const method = init?.method ?? (input instanceof Request ? input.method : "GET");
              if (how === "routed" && method === "POST" && /^\/api\/.*\brepos$/.test(pathname)) {
                return Response.json({ dryRun: false, steps: [], notes: [], repos: [] } satisfies ProjectReposResult);
              }
              if (how === "routed" || !/^\/api\/.*\bfrontier$/.test(pathname)) return demo(input, init);
              if (how === "held") return new Promise<Response>(() => {});
              const read = (await (await demo(input, init)).json()) as FrontierRead;
              if (how === "nothing for you") {
                // What only a loop can move on is left: the groups that are ready, without the one a loop gave up on.
                const ready = read.view!.ready.map((group) => ({ ...group, tickets: group.tickets.map((ticket) => ({ ...ticket, stuck: null })) }));
                return Response.json({ ...read, prs: [], view: { ...read.view!, ready, human: [], stuck: [], stuckReasons: [], blocked: [], inFlight: [], tree: [] } } satisfies FrontierRead);
              }
              if (how === "blocker in web") {
                // 4094 holds 4123, an `api` ticket: the showcase itself has no blocker that a repository filter hides.
                const view = JSON.parse(JSON.stringify(read.view), (_key, value: { number?: number } | null) => (value?.number === 4094 ? { ...value, repo: "web" } : value)) as FrontierRead["view"];
                return Response.json({ ...read, view } satisfies FrontierRead);
              }
              return Response.json({ ...read, view: null, problem: "gh: the host is away" });
            }) as typeof window.fetch;
          },
        });
      }, answer);
    }

    const pageBody = (page: Page): Locator => page.locator("[data-page-body]");

    /** The Backlog on a phone, with one of the demo's answers replaced. */
    async function onFrontier(answer: Parameters<typeof withFrontier>[1], check: (page: Page) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await withFrontier(page, answer);
        await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
        await check(page);
      } finally {
        await context.close();
      }
    }

    describe("the top of the Backlog (#1001)", () => {
      const PROSE = "The frontier as the loops read it";
      /** Every counter of the strip, in its order. */
      const COUNTERS = ["for you", "stuck", "need a migration", "ready", "in flight", "blocked", "occupied"];
      /** The groups of For you that a counter leads to; "for you" itself leads to the fold's header. */
      const GROUPS: Readonly<Record<string, string>> = { stuck: "stuck", "need a migration": "migration" };
      /** The fold of the By state view each other counter leads to. */
      const BUCKETS: Readonly<Record<string, string>> = { ready: "Ready now", "in flight": "In flight", blocked: "Blocked", occupied: "Occupied" };

      const strip = (page: Page): Locator => page.locator('[data-slot="summary-strip"]');
      const notesLine = (page: Page): Locator => page.locator("[data-notes-line]");
      const placeOf = (page: Page, label: string): Locator => (label in BUCKETS ? stateFold(page, BUCKETS[label]!) : forYouFold(page));
      const pageFaults = async (page: Page): Promise<string[]> =>
        (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`);

      /** The strip's counters as they stand: each one's number by its label. */
      const countersOf = async (page: Page): Promise<{ count: number; label: string }[]> =>
        (await strip(page).locator("li").allInnerTexts()).map((text) => {
          const [, count, label] = /^(\d+) (.+)$/.exec(text.trim())!;
          return { count: Number(count), label: label! };
        });

      /** Taps the counter named `label` with the page scrolled to its top; the tap brings the counter into the strip's view first. */
      async function tapCounter(page: Page, label: string): Promise<void> {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await strip(page).getByRole("button", { name: new RegExp(`^\\d+ ${label}$`) }).tap();
      }

      /** Waits until the section `label` leads to is open, with its heading and its first ticket in sight. */
      async function arrived(page: Page, label: string): Promise<void> {
        const place = placeOf(page, label);
        const group = GROUPS[label] === undefined ? null : `#backlog-for-you-${GROUPS[label]}`;
        const [heading, ticket] =
          group === null ? [headerOf(place), ticketRows(place)] : [place.locator(group), ticketRows(place.locator(`${group} + ul`))];
        const look = async () => ({
          open: await place.evaluateAll(([section]) => section?.getAttribute("data-state") === "open"),
          heading: (await heading.first().evaluateAll(inSight))[0] ?? false,
          ticket: (await ticket.first().evaluateAll(inSight))[0] ?? false,
        });
        await expect.poll(look, { timeout: RENDER_TIMEOUT_MS, message: `after a tap on "${label}"` }).toEqual({ open: true, heading: true, ticket: true });
      }

      it.each(SCREENS)("says its warnings in one line at $width px, and a tap shows each one whole", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          const line = notesLine(page);
          const folded = async (): Promise<number> => {
            expect((await boxOf(line)).height).toBeLessThanOrEqual(32);
            const said = /^No new claims: (\d+) of \1 open · \+(\d+)$/.exec((await line.textContent())!);
            expect(said, (await line.textContent())!).not.toBeNull();
            return Number(said![2]);
          };
          const more = await folded();
          expect(more).toBeGreaterThan(0);

          await line.tap();
          await expect.poll(() => line.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
          const shown = await line.evaluate((button) => {
            const edge = button.getBoundingClientRect();
            return [...button.querySelectorAll("span > span")].map((note) => {
              const box = note.getBoundingClientRect();
              const inside = box.left >= edge.left && box.right <= edge.right && box.top >= edge.top && box.bottom <= edge.bottom;
              return { text: note.textContent!, whole: inside && note.scrollWidth <= note.clientWidth && note.scrollHeight <= note.clientHeight };
            });
          });
          expect(shown).toHaveLength(more + 1);
          expect(shown.filter(({ whole }) => !whole)).toEqual([]);
          // In the words a wide screen draws, which are in the document, hidden.
          const wide = await page.locator("[data-cap-note], [data-repo-note]").allTextContents();
          expect(wide.length).toBeGreaterThan(0);
          expect(shown.map(({ text }) => text)).toEqual(expect.arrayContaining(wide));
          await settled(page, screen.width);
          expect(await pageFaults(page)).toEqual([]);

          await line.tap();
          await expect.poll(() => line.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("false");
          expect(await folded()).toBe(more);
        });
      });

      it.each(SCREENS)("leads from every counter of its strip to the open section and its first ticket, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          expect((await boxOf(strip(page))).height).toBe(44);
          const tops = await strip(page).locator("li").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
          expect(new Set(tops).size).toBe(1);
          const counters = await countersOf(page);
          const labels = counters.map(({ label }) => label);
          expect(labels).toEqual(COUNTERS.filter((label) => labels.includes(label)));
          expect(counters.filter(({ count }) => count === 0)).toEqual([]);
          // The showcase holds every state, so a counter that is gone would leave its jump untested.
          expect(labels).toEqual(COUNTERS);

          for (const label of labels) {
            if (label in BUCKETS) {
              // Where the page starts: the section is not drawn until the tap switches the view.
              await chooseFilters(page, ["Group by", "Spec"]);
              await placeOf(page, label).waitFor({ state: "detached" });
            }
            await tapCounter(page, label);
            await arrived(page, label);
          }

          // And where they are drawn already: one the operator had shut opens again.
          for (const label of [...Object.keys(BUCKETS), "for you"]) {
            const place = placeOf(page, label);
            await headerOf(place).tap();
            await expect.poll(() => place.getAttribute("data-state"), { timeout: RENDER_TIMEOUT_MS }).toBe("closed");
            await tapCounter(page, label);
            await arrived(page, label);
          }
        });
      });

      it("keeps its prose and the key to the marks behind the help button, and the time of the read at its end", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const drawn = await page.locator("body").innerText();
          expect(drawn).not.toContain(PROSE);
          expect(drawn.match(/\bread \d+[smh] ago/gi)).toHaveLength(1);
          expect((await pageBody(page).innerText()).trim()).toMatch(/\nRead \d+[smh] ago$/);

          await page.locator("[data-frame-header]").getByRole("button", { name: "About this page" }).tap();
          const help = page.locator("[data-page-help]");
          await help.getByText(PROSE).waitFor();
          // Each word is in one element with its mark, which is drawn and has no text.
          for (const mark of ["ready", "blocked", "merged", "waits on you"]) {
            expect(await help.getByText(new RegExp(`^\\W*${mark}$`)).isVisible(), mark).toBe(true);
          }
        });
      });

      it("says that the backlog could not be read, and nothing about its tickets", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await withFrontier(page, "unread");
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          const alert = pageBody(page).getByRole("alert").filter({ hasText: "The frontier could not be read" });
          await alert.waitFor();
          expect(await alert.innerText()).toContain("gh: the host is away");
          expect(await strip(page).count()).toBe(0);
          expect(await notesLine(page).count()).toBe(0);
          expect(await pageBody(page).innerText()).not.toMatch(/\bread \d+[smh] ago/i);
        } finally {
          await context.close();
        }
      });

      it.each(SCREENS)("holds the place of its strip and rows while the backlog is read, at $width px", async (screen) => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.setViewportSize(screen);
          await withFrontier(page, "held");
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          const loading = pageBody(page).getByRole("status").filter({ hasText: "need a migration", visible: true });
          await loading.waitFor();
          await settled(page, screen.width);
          expect((await boxOf(loading)).height).toBe(44);
          const words = await loading.innerText();
          expect(COUNTERS.filter((label) => !words.includes(label))).toEqual([]);
          expect(await pageBody(page).locator('[data-page-bleed] [data-slot="skeleton"]').filter({ visible: true }).count()).toBeGreaterThan(0);
          expect(await page.locator("body").innerText()).not.toContain(PROSE);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(screen.width);
          expect(await pageFaults(page)).toEqual([]);
          expect(await loading.isVisible(), "the read was answered before the page was measured").toBe(true);
        } finally {
          await context.close();
        }
      });

      it("keeps its prose, its row of seven counters and the time beside its title on a desktop", async () => {
        const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          expect(await rendered(page)).toBe(true);
          const body = pageBody(page);
          await body.getByText(PROSE).waitFor();
          expect(await body.getByText(/^read \d+[smh] ago$/).isVisible()).toBe(true);
          // Each is in the document, so that it is hidden says something.
          for (const phones of [strip(page), notesLine(page), body.getByText(/^Read \d+[smh] ago$/)]) {
            expect(await phones.count()).toBe(1);
            expect(await phones.isVisible()).toBe(false);
          }
          const tops: number[] = [];
          for (const label of COUNTERS) {
            tops.push((await boxOf(body.getByRole("button", { name: new RegExp(`^\\d+ ?${label}$`) }))).y);
          }
          expect(new Set(tops).size).toBe(1);
        } finally {
          await context.close();
        }
      });
    });

    describe("the tickets that wait for you (#1002)", () => {
      const waitingFold = (page: Page): Locator => page.locator('[data-slot="fold"]').filter({ has: page.locator('[data-slot="collapsible-trigger"]', { hasText: /^Waiting, not on you/ }) });
      const ticketRow = (page: Page, issue: number): Locator => page.locator(`[data-record="backlog-ticket:${issue}"]`);
      const ticketsIn = (within: Page | Locator): Promise<number[]> =>
        ticketRows(within).evaluateAll((rows) => rows.map((row) => Number(row.getAttribute("data-record")!.split(":")[1])));

      it("are on the first screen: the header and four of them, and the rest on a tap", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          expect(await scrollOf(page)).toBe(0);
          expect(await headerOf(forYouFold(page)).evaluateAll(inSight)).toEqual([true]);
          const seen = await ticketRows(forYouFold(page)).evaluateAll(inSight);
          expect(seen).toHaveLength(5);
          expect(seen.filter(Boolean).length).toBeGreaterThanOrEqual(4);

          expect(await showAllForYou(page)).toBe(18);
          expect(new Set(await ticketsIn(forYouFold(page))).size).toBe(18);
        });
      });

      it("are each listed once, with those that wait for somebody else in a closed fold", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const waiting = waitingFold(page);
          const header = headerOf(waiting);
          expect(await header.getAttribute("data-state")).toBe("closed");
          const count = await numberIn(header);
          expect(await header.innerText()).toMatch(/\n\d+ parked, 1 with the ci-doctor$/);
          expect(await ticketRows(waiting).count()).toBe(0);

          const yours = await showAllForYou(page);
          await header.tap();
          await expect.poll(() => ticketRows(waiting).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);
          const listed = await ticketsIn(page);
          expect(listed).toHaveLength(yours + count);
          expect(new Set(listed).size).toBe(listed.length);
          // Every ticket the showcase has under a block, whoever moves it on.
          expect(listed).toEqual(expect.arrayContaining([4094, 4095, 4096, 4097, 4130, 4135, 4138, 4152, 4160, 4161, 4166]));
        });
      });

      it.each(SCREENS)("open from anywhere on their row, with all there is to know of one, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          const row = ticketRow(page, 4160);
          await row.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
          const box = await boxOf(row);
          for (const x of [4, screen.width / 2, screen.width - 4]) {
            await page.touchscreen.tap(x, box.y + box.height / 2);
            await sheetOpen(page, "Store the streaming region per member");
            const fields = await fieldsOf(page);
            expect(Object.values(fields).join("\n")).toContain("needs-migration: draft PR #7160 ready; apply migrations/0043_streaming_region.sql (additive column) before merging");
            expect(fields).toMatchObject({
              "Migration to apply": "migrations/0043_streaming_region.sql",
              "Pull request": "PR #7160, draft: failing, a check failed",
              "Stuck for": expect.stringMatching(/^1\dh( \d+m)?$/),
            });
            // The text is in the document even where a line is cut, as a row's is: here nothing may be.
            const cut = await alertSheet(page).locator("dd, dd *").evaluateAll((all) => all.filter((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth).map((element) => element.textContent));
            expect(cut).toEqual([]);
            await page.goBack();
            await alertSheet(page).waitFor({ state: "detached" });
          }
        });
      });

      it("return to the list as it was from a ticket or a pull request opened in the sheet, by Close and by Back", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await showAllForYou(page);
          const panel = page.locator("[data-panel-sheet]");
          for (const [name, query] of [["Open ticket", "?ticket=4162"], ["Open PR #7162", "?pull=7162"]] as const) {
            for (const way of ["Close", "Back"] as const) {
              const { at } = await openAlert(page, ticketRow(page, 4162));
              expect(at).toBeGreaterThan(0);
              await alertSheet(page).getByRole("link", { name, exact: true }).tap();
              await panel.waitFor();
              expect(new URL(page.url()).search).toBe(query);
              if (way === "Close") await panel.getByRole("button", { name: "Close" }).tap();
              else await page.goBack();
              await panel.waitFor({ state: "detached" });
              await alertSheet(page).waitFor({ state: "detached" });
              await expect.poll(() => scrollOf(page), { timeout: RENDER_TIMEOUT_MS, message: `${name}, then ${way}` }).toBe(at);
              const { pathname, search } = new URL(page.url());
              expect(pathname + search).toBe(ofProject("/backlog"));
              expect(await ticketRows(forYouFold(page)).count()).toBe(18);
            }
          }
        });
      });

      it("ask the loop that gave up, in its chat", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await openAlert(page, ticketRow(page, 4094));
          expect(await alertSheet(page).locator("[data-sheet-foot] :is(a, button)").allInnerTexts()).toEqual(["Open ticket", "Open PR #7094", "Ask hal"]);
          await alertSheet(page).getByRole("button", { name: "Ask hal", exact: true }).tap();
          const chat = page.locator("[data-chat-panel]");
          await chat.waitFor();
          const talk = alertSheet(page).locator("[data-talk]");
          const started = () => talk.evaluateAll((all) => all.map((button) => button.getAttribute("data-talk-state") !== "none"));
          await page.keyboard.press("Escape");
          await chat.waitFor({ state: "detached" });
          await expect.poll(started, { timeout: RENDER_TIMEOUT_MS }).toEqual([true]);

          // It goes on without the ticket's sheet: the button still knows of it when the sheet is back.
          await page.goBack();
          await alertSheet(page).waitFor({ state: "detached" });
          await openAlert(page, ticketRow(page, 4094));
          expect(await started()).toEqual([true]);
        });
      });

      /** Sends 4153 to the repository `api` from its sheet, and gives the sheet's status line. */
      async function sendToApi(page: Page): Promise<Locator> {
        await showAllForYou(page);
        await openAlert(page, ticketRow(page, 4153));
        const foot = alertSheet(page).locator("[data-sheet-foot]");
        expect(await foot.locator(":is(a, button)").allInnerTexts()).toEqual(["Send to api", "Send to web", "Send to docs", "Open ticket"]);
        await foot.getByRole("button", { name: "Send to api", exact: true }).tap();
        return foot.getByRole("status");
      }

      it("say in the sheet why a ticket could not be sent to a repository", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const status = await sendToApi(page);
          await status.getByText("the demo has neither").waitFor();
          expect(await alertSheet(page).count()).toBe(1);
          // It can be tried again.
          expect(await alertSheet(page).getByRole("button", { name: "Send to api", exact: true }).isEnabled()).toBe(true);
        });
      });

      it("say in the sheet that a ticket was sent to a repository, and offer it no other", async () => {
        await onFrontier("routed", async (page) => {
          const status = await sendToApi(page);
          await status.getByText("Sent to api", { exact: true }).waitFor();
          expect(await alertSheet(page).getByRole("button", { name: /^Send to / }).count()).toBe(0);
        });
      });

      it("offer no repository to send a ticket to where the page cannot send it, as on the remote page", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.route(`**${ofProject("/backlog")}`, async (route) => {
            const answer = await route.fetch();
            await route.fulfill({ response: answer, body: (await answer.text()).replace("<head>", '<head><meta name="ralph-remote" content="1">') });
          });
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          await showAllForYou(page);
          await openAlert(page, ticketRow(page, 4153));
          expect(await alertSheet(page).locator("[data-sheet-foot] :is(a, button)").allInnerTexts()).toEqual(["Open ticket"]);
        } finally {
          await context.close();
        }
      });

      it("say so when there are none", async () => {
        await onFrontier("nothing for you", async (page) => {
          await pageBody(page).getByText("Nothing waits for you.", { exact: true }).waitFor();
          expect(await forYouFold(page).count()).toBe(0);
          expect(await ticketRows(page).count()).toBe(0);
        });
      });

      it("stay in their panels on a desktop", async () => {
        const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          expect(await rendered(page)).toBe(true);
          const body = pageBody(page);
          for (const panel of ["Needs a migration", "Stuck for another reason"]) expect(await body.getByText(panel, { exact: true }).isVisible(), panel).toBe(true);
          expect(await body.locator('[id$="-for-you"]').getByText("no loop will start or finish these; they wait on you").isVisible()).toBe(true);
          expect(await page.locator('[data-record^="backlog-ticket"]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });
    });

    describe("the plan spec by spec (#1004)", () => {
      const REPORTS = "Reports: the whole feature";
      const SCHEDULING = "Reports: scheduling";
      const ROLES = "Roles and permissions";
      const FINISHED = "Finished specs";
      /** The view's folds, in the order of the showcase's tree. */
      const FOLDS = [REPORTS, SCHEDULING, ROLES, "Standalone", FINISHED];

      const headers = (page: Page): Locator => pageBody(page).locator('[data-slot="fold"] [data-slot="collapsible-trigger"]');
      /** The fold with this title. The nearest one around its header, since a finished spec's is in another fold. */
      const foldOf = (page: Page, title: string): Locator => headers(page).filter({ hasText: new RegExp(`^${title}`) }).locator('xpath=ancestor::*[@data-slot="fold"][1]');
      /** A ticket's row in one fold: For you can have one of its own for the same ticket. */
      const rowIn = (fold: Locator, issue: number): Locator => fold.locator(`#backlog-row-${issue} [data-slot="record-row"]`);

      /** The view's folds as they stand: title, last line of the header, whether it is open. For you and Waiting come before them. */
      const foldsOf = async (page: Page): Promise<{ title: string; line: string; open: boolean }[]> =>
        (
          await headers(page).evaluateAll((all) =>
            all.map((header) => {
              const lines = (header as HTMLElement).innerText.trim().split("\n");
              return { title: lines[0]!, line: lines.at(-1)!, open: header.getAttribute("data-state") === "open" };
            }),
          )
        ).filter(({ title }) => title !== "For you" && title !== "Waiting, not on you");

      async function openFold(page: Page, title: string): Promise<Locator> {
        const fold = foldOf(page, title);
        await headerOf(fold).first().tap();
        await ticketRows(fold).first().waitFor();
        return fold;
      }

      /** Has a fold show every row, and returns how many its button said there are. */
      async function showAllIn(fold: Locator): Promise<number> {
        const button = fold.getByRole("button", { name: /^Show all \d+$/ });
        const count = await numberIn(button);
        await button.tap();
        await fold.getByRole("button", { name: "Show fewer" }).waitFor();
        return count;
      }

      /** Taps the blocker `issue` in the open sheet, and checks that the page lands on its row and stays there. */
      async function jumpTo(page: Page, issue: number, title: string): Promise<void> {
        await alertSheet(page).getByRole("button", { name: `Show #${issue} in the backlog`, exact: true }).tap();
        await alertSheet(page).waitFor({ state: "detached" });
        const place = foldOf(page, title).locator(`#backlog-row-${issue}`);
        await expect.poll(() => place.evaluateAll(inSight), { timeout: RENDER_TIMEOUT_MS, message: `#${issue} in sight` }).toEqual([true]);
        const at = await scrollOf(page);
        // Its flash outlasts whatever could still move the page: the focus going back, the router putting back a scroll.
        await expect.poll(() => place.evaluate((element) => element.getAnimations().length), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await settled(page, SCREENS[0].width);
        expect(await place.evaluateAll(inSight)).toEqual([true]);
        expect(await scrollOf(page)).toBe(at);
        expect(await place.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await alertSheet(page).count()).toBe(0);
      }

      it.each(SCREENS)("opens as closed folds, each with its progress in one line, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          const folds = await foldsOf(page);
          expect(folds.map(({ title }) => title)).toEqual(FOLDS);
          expect(folds.filter(({ open }) => open)).toEqual([]);
          const line = (title: string): string => folds.find((fold) => fold.title === title)!.line;
          expect(line(REPORTS)).toBe("#4140 · 3 open · 3 done · 1 ready");
          expect(line(ROLES)).toBe("#4144 · 5 open · 4 blocked · 1 ready");
          for (const title of [REPORTS, SCHEDULING, ROLES]) expect(line(title)).toMatch(/^#\d+ · \d+ open( · \d+ (done|for you|blocked|ready))*$/);
          expect(line("Standalone")).toMatch(/^\d+ open( · \d+ (done|for you|blocked|ready))*$/);
          expect(line(FINISHED)).toBe("every child has closed");
          const cut = await headers(page).locator(".truncate").evaluateAll((all) => all.filter((element) => element.scrollWidth > element.clientWidth).map((element) => element.textContent));
          expect(cut).toEqual([]);
        });
      });

      it.each(SCREENS)("steps a chain in by 12px and no further than twice, and says what blocks each, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          const fold = await openFold(page, ROLES);
          const boxes = await Promise.all([4144, 4119, 4120, 4121, 4122].map((issue) => boxOf(rowIn(fold, issue).locator(".line-clamp-2"))));
          expect(boxes.map(({ x }) => Math.round(x - boxes[0]!.x))).toEqual([0, 12, 24, 24, 24]);
          expect(boxes[4]!.width).toBe(boxes[3]!.width);
          expect(await factsOf(rowIn(fold, 4122))).toContain("blocked by #4120, #4121");
          expect(await factsOf(rowIn(fold, 4123))).toContain("blocked by #4094, #4120");
        });
      });

      it("opens a spec's own sheet from the first row of its fold", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const first = ticketRows(await openFold(page, ROLES)).first();
          expect(await first.getAttribute("data-record")).toBe("backlog-ticket:4144");
          expect((await openAlert(page, first)).subject).toBe(ROLES);
          expect((await fieldsOf(page)).Ticket).toMatch(/^#4144\b/);
        });
      });

      it("shows as many tickets with no spec as the button under the first ones says", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const fold = await openFold(page, "Standalone");
          const before = await ticketRows(fold).count();
          const count = await showAllIn(fold);
          expect(count).toBeGreaterThan(before);
          expect(await ticketRows(fold).count()).toBe(count);
        });
      });

      it("goes from a blocker in the sheet to its row in a closed fold, a spec's own among them", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const fold = await openFold(page, "Standalone");
          await showAllIn(fold);
          await openAlert(page, rowIn(fold, 4137));
          expect(await headerOf(foldOf(page, ROLES)).getAttribute("data-state")).toBe("closed");
          await jumpTo(page, 4144, ROLES);
        });
      });

      it("goes from a blocker to its row past the first ones of an open fold", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const standalone = await openFold(page, "Standalone");
          const roles = await openFold(page, ROLES);
          expect(await rowIn(standalone, 4094).count()).toBe(0);
          await openAlert(page, rowIn(roles, 4123));
          await jumpTo(page, 4094, "Standalone");
        });
      });

      it("goes from a blocker to its row that the search had hidden, and clears the search", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await searchBox(page).tap();
          await page.keyboard.type("shared PDF");
          await expect.poll(async () => (await foldsOf(page)).map(({ title }) => title), { timeout: RENDER_TIMEOUT_MS }).toEqual(["Standalone"]);
          await openAlert(page, rowIn(foldOf(page, "Standalone"), 4151));
          await jumpTo(page, 4119, ROLES);
          expect(await searchBox(page).inputValue()).toBe("");
        });
      });

      it("goes from a blocker to its row in another repository, and leaves a filter that still draws it", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await chooseFilters(page, ["Repository", "web"]);
          const fold = await openFold(page, SCHEDULING);
          // An `api` ticket, kept as the one that holds a `web` one: the showcase has no blocker that this filter hides.
          expect(await factsOf(rowIn(fold, 4118))).toBe("#4118 · blocked by #4115");
          await openAlert(page, rowIn(fold, 4118));
          await jumpTo(page, 4115, SCHEDULING);
          expect(await filterChips(page).allInnerTexts()).toEqual(["web"]);
        });
      });

      it("goes from a blocker to its row that the repository filter had hidden, and clears the filter", async () => {
        await onFrontier("blocker in web", async (page) => {
          await chooseFilters(page, ["Repository", "api"]);
          await filterChip(page, "api").waitFor();
          await openAlert(page, rowIn(await openFold(page, ROLES), 4123));
          await jumpTo(page, 4094, "Standalone");
          expect(await filterChips(page).count()).toBe(0);
        });
      });

      it("does not open the sheet again on Back after such a jump", async () => {
        // From another page, so that Back has somewhere to go.
        await onPhone("/", SCREENS[0], async (page) => {
          await page.getByRole("link", { name: /^Backlog/ }).last().tap();
          await page.waitForURL(`**${ofProject("/backlog")}`);
          await headers(page).first().waitFor();
          await settled(page, SCREENS[0].width);
          await openAlert(page, rowIn(await openFold(page, ROLES), 4123));
          await jumpTo(page, 4120, ROLES);
          await page.goBack();
          await page.waitForURL(`**${ofProject("/")}`);
          expect(await alertSheet(page).count()).toBe(0);
          await page.goForward();
          await page.waitForURL(`**${ofProject("/backlog")}`);
          await headers(page).first().waitFor();
          await settled(page, SCREENS[0].width);
          expect(await alertSheet(page).count()).toBe(0);
        });
      });

      it("says in a closed ticket's sheet that it is done, and by which pull request", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await chooseFilters(page, ["Show", "All"]);
          const row = rowIn(await openFold(page, REPORTS), 4100);
          expect(await row.getAttribute("data-record")).toBe("backlog-ticket:closed-4100");
          await openAlert(page, row);
          expect(await fieldsOf(page)).toMatchObject({ State: "done", "Pull request": "PR #7100: merged" });
          expect(await alertSheet(page).innerText()).not.toContain("No longer in the open backlog");
        });
      });

      it("opens the folds that hold a match while it searches, and closes them again after", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await searchBox(page).tap();
          await page.keyboard.type("export");
          const FAST = "Exports: make them fast";
          await expect.poll(async () => (await foldsOf(page)).map(({ title, open }) => [title, open]), { timeout: RENDER_TIMEOUT_MS }).toEqual([REPORTS, "Standalone", FINISHED, FAST].map((title) => [title, true]));
          for (const [title, issue] of [[REPORTS, 4101], ["Standalone", 4107], [FAST, 4086]] as const) expect(await rowIn(foldOf(page, title), issue).isVisible(), `#${issue}`).toBe(true);

          await page.getByRole("button", { name: "Clear search" }).tap();
          await expect.poll(async () => (await foldsOf(page)).map(({ title, open }) => [title, open]), { timeout: RENDER_TIMEOUT_MS }).toEqual(FOLDS.map((title) => [title, false]));
        });
      });

      it.each(["Open", "All"] as const)("has no fault with every fold open and every row shown, on Show: %s", async (show) => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await chooseFilters(page, ["Show", show]);
          await openFolds(page);
          expect((await foldsOf(page)).map(({ title }) => title)).toEqual([...FOLDS, "Exports: make them fast"]);
          const standalone = foldOf(page, "Standalone");
          const count = await showAllIn(standalone);
          expect(await ticketRows(standalone).count()).toBe(count);
          const faults: string[] = [];
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) faults.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
          }
          expect(faults).toEqual([]);
        });
      });

      it("stays a tree on a desktop", async () => {
        const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          expect(await rendered(page)).toBe(true);
          await pageBody(page).locator('li[data-issue="4122"]').waitFor();
          expect(await pageBody(page).locator("li[data-issue]").count()).toBeGreaterThan(10);
          expect(await pageBody(page).locator('[data-slot="fold"], [data-record^="backlog-ticket"]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });
    });

    describe("one state at a time (#1005)", () => {
      const toStates = async (page: Page): Promise<void> => {
        await chooseFilters(page, ["Group by", "State"]);
        await stateFold(page, STATE_FOLDS[0]!).waitFor();
      };
      async function openState(page: Page, title: string): Promise<Locator> {
        const fold = stateFold(page, title);
        await headerOf(fold).tap();
        await ticketRows(fold).first().waitFor();
        return fold;
      }
      const recordsOf = (rows: Locator): Promise<(string | null)[]> => rows.evaluateAll((all) => all.map((row) => row.getAttribute("data-record")));

      it.each(SCREENS)("opens as five closed folds, each with its count and its detail, on a short page, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          await toStates(page);
          const folds = await headerOf(pageBody(page).locator('[data-slot="fold"]')).evaluateAll((all) =>
            all.map((header) => ({ lines: (header as HTMLElement).innerText.trim().split(/\n+/), open: header.getAttribute("data-state") === "open" })),
          );
          const states = folds.filter(({ lines }) => STATE_FOLDS.includes(lines[0]!));
          expect(states).toEqual([
            { lines: ["Ready now", "8", "one agent per group, in parallel"], open: false },
            { lines: ["In flight", expect.stringMatching(/^[1-9]\d*$/), "claimed by a loop, an assignee or a PR"], open: false },
            { lines: ["Occupied", "3", "unblocked, but their staffing group is taken"], open: false },
            { lines: ["Blocked", "10", "open blockers, claimed ones included"], open: false },
            { lines: ["Specs and stuck", expect.stringMatching(/^[1-9]\d*$/), "containers, not work; and tickets wedged off the queue"], open: false },
          ]);
          await settled(page, screen.width);
          const screens = await page.evaluate(() => document.documentElement.scrollHeight / window.innerHeight);
          expect(screens).toBeLessThanOrEqual(2.2);
        });
      });

      it("goes from a counter in By spec to that state's rows at the top of the screen", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          for (const [counter, title] of [["ready", "Ready now"], ["in flight", "In flight"], ["blocked", "Blocked"], ["occupied", "Occupied"]] as const) {
            await chooseFilters(page, ["Group by", "Spec"]);
            await stateFold(page, title).waitFor({ state: "detached" });
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
            await page.locator('[data-slot="summary-strip"]').getByRole("button", { name: new RegExp(`^\\d+ ${counter}$`) }).tap();
            const header = headerOf(stateFold(page, title));
            // Under the frame's header, or as high as the end of the page lets it come.
            const look = () =>
              header.evaluateAll(([element]) => {
                if (!element) return false;
                const under = element.getBoundingClientRect().top - document.querySelector("[data-frame-header]")!.getBoundingClientRect().bottom;
                const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
                return under >= 0 && (under < 40 || atEnd);
              });
            await expect.poll(look, { timeout: RENDER_TIMEOUT_MS, message: counter }).toBe(true);
            expect(await ticketRows(stateFold(page, title)).first().evaluateAll(inSight), counter).toEqual([true]);
          }
        });
      });

      it("keeps the spec's heading over its ready tickets, and tells those of no spec from them", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await toStates(page);
          const fold = await openState(page, "Ready now");
          expect(await fold.locator('[data-slot="record-list"] > p').allInnerTexts()).toEqual([
            "Reports: the whole feature · #4140 · reports · 2 behind this one",
            "Roles and permissions · #4144 · roles",
            "Standalone",
          ]);
          expect(await ticketRows(fold).count()).toBe(8);
        });
      });

      it("says who works on a ticket in flight and how its pull request stands, and the rest in its sheet", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await toStates(page);
          const fold = await openState(page, "In flight");
          expect(await fold.locator("table").count()).toBe(0);
          expect(await factsOf(fold.locator('[data-record="backlog-ticket:4102"]'))).toBe("#4102 · api · medi works on PR #7102, failing");
          const row = fold.locator('[data-record="backlog-ticket:4103"]');
          expect(await factsOf(row)).toBe("#4103 · api · cleo, PR #7103 merging");
          await openAlert(page, row);
          const fields = await fieldsOf(page);
          expect(fields.State).toBe("in flight");
          expect(fields.Claim).toMatch(/^cleo is working it\s+claimed \d+m ago\s+phase: finish\s+last: PR #7103 \(\d+m ago\)$/);
        });
      });

      it("shows ten tickets of a longer list and then all, and the gates at the end of Blocked", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await toStates(page);
          const fold = await openState(page, "In flight");
          const count = await numberIn(headerOf(fold));
          expect(count).toBeGreaterThan(10);
          expect(await ticketRows(fold).count()).toBe(10);
          await fold.getByRole("button", { name: `Show all ${count}`, exact: true }).tap();
          await expect.poll(() => ticketRows(fold).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);

          const blocked = await openState(page, "Blocked");
          const gates = blocked.locator("[data-gates]");
          const gateRows = gates.locator('[data-slot="record-row"]');
          expect(await recordsOf(gateRows)).toEqual(["backlog-ticket:4094", "backlog-ticket:4144"]);
          expect((await recordsOf(ticketRows(blocked))).slice(-2)).toEqual(await recordsOf(gateRows));
          expect(await gates.getByRole("img", { name: "gates other work" }).count()).toBe(2);
          expect(await gates.innerText()).not.toContain("⚠");
        });
      });

      it("has no fault with every list open and every row shown", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await toStates(page);
          await openFolds(page);
          await pageBody(page)
            .getByRole("button", { name: /^Show all \d+$/ })
            .evaluateAll((all) => {
              for (const button of all) (button as HTMLElement).click();
            });
          const faults: string[] = [];
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) faults.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
          }
          expect(faults).toEqual([]);
        });
      });

      it("stays sections and a table on a desktop, the first two open", async () => {
        const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${ofProject("/backlog")}`);
          expect(await rendered(page)).toBe(true);
          await pageBody(page).getByRole("button", { name: "By state", exact: true }).click();
          await pageBody(page).getByRole("columnheader", { name: "Claim" }).waitFor();
          const headers = pageBody(page).locator('[data-slot="collapsible-trigger"]').filter({ hasText: /(show|hide)$/ });
          const states = (await headers.evaluateAll((all) => all.map((header) => [header.querySelector("span")!.textContent!, header.getAttribute("data-state")]))).filter(([title]) => STATE_FOLDS.includes(title!));
          expect(states).toEqual([["Ready now", "open"], ["In flight", "open"], ["Occupied", "closed"], ["Blocked", "closed"], ["Specs and stuck", "closed"]]);
          expect(await pageBody(page).locator('[data-slot="fold"], [data-record^="backlog-ticket"]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });
    });

    describe("search and filters (#1006)", () => {
      const strip = (page: Page): Locator => page.locator('[data-slot="summary-strip"]');
      const label = (page: Page): Promise<string | null> => filterButton(page).getAttribute("aria-label");
      const noMatch = (page: Page): Locator => pageBody(page).getByText("No open ticket matches.");

      /** Every fold of the page as it stands, by its title. */
      const foldsOf = (page: Page): Promise<{ title: string; open: boolean }[]> =>
        headerOf(pageBody(page).locator('[data-slot="fold"]')).evaluateAll((all) =>
          all.map((header) => ({ title: (header as HTMLElement).innerText.trim().split("\n")[0]!, open: header.getAttribute("data-state") === "open" })),
        );
      const titlesOf = async (page: Page): Promise<string[]> => (await foldsOf(page)).map(({ title }) => title);
      const recordsIn = (within: Page | Locator): Promise<number[]> =>
        ticketRows(within).evaluateAll((rows) => rows.map((row) => Number(/\d+$/.exec(row.getAttribute("data-record")!)![0])));

      async function type(page: Page, text: string): Promise<void> {
        await searchBox(page).tap();
        await page.keyboard.type(text);
        await expect.poll(() => searchBox(page).inputValue(), { timeout: RENDER_TIMEOUT_MS }).toBe(text);
      }

      it.each(SCREENS)("holds the search box still on the first screen while it is typed in, and hides what waits, at $width px", async (screen) => {
        await onPhone("/backlog", screen, async (page) => {
          const box = await boxOf(searchBox(page));
          expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(barOf(page))).y);

          // As far down as leaves the box just under the header: there a page that got shorter would move it.
          const under = await page.locator("[data-frame-header]").evaluate((header) => header.getBoundingClientRect().bottom);
          for (const scrolled of [0, 60, Math.floor(box.y - under)]) {
            await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), scrolled);
            await expect.poll(() => scrollOf(page), { timeout: RENDER_TIMEOUT_MS }).toBe(scrolled);
            const { y: top } = await boxOf(searchBox(page));
            await searchBox(page).tap();
            const tops: number[] = [];
            let typed = "";
            for (const key of "export") {
              await page.keyboard.press(key);
              typed += key;
              await expect.poll(() => searchBox(page).inputValue(), { timeout: RENDER_TIMEOUT_MS }).toBe(typed);
              // Two layouts that agree: a shorter page scrolls back in the first one after the key.
              await settled(page, screen.width);
              tops.push((await boxOf(searchBox(page))).y);
              expect((await titlesOf(page)).filter((title) => title === "For you" || title === "Waiting, not on you"), typed).toEqual([]);
            }
            expect(tops, `scrolled down ${scrolled}px`).toEqual(tops.map(() => top));

            await page.getByRole("button", { name: "Clear search" }).tap();
            await forYouFold(page).waitFor();
            expect(await titlesOf(page)).toContain("Waiting, not on you");
          }
        });
      });

      it("finds a ticket by its number in By spec, in an open fold", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await type(page, "4107");
          await expect.poll(() => foldsOf(page), { timeout: RENDER_TIMEOUT_MS }).toEqual([{ title: "Standalone", open: true }]);
          expect(await recordsIn(page)).toEqual([4107]);
          expect(await page.locator('[data-record="backlog-ticket:4107"]').isVisible()).toBe(true);
        });
      });

      it("finds tickets in By state too, one that is in none of its lists among them", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await chooseFilters(page, ["Group by", "State"]);
          await type(page, "report");
          await expect.poll(() => foldsOf(page), { timeout: RENDER_TIMEOUT_MS }).toEqual(STATE_FOLDS.map((title) => ({ title, open: true })));
          for (const [title, issue] of [["Ready now", 4116], ["In flight", 4101], ["Occupied", 4117], ["Blocked", 4118], ["Specs and stuck", 4140]] as const) {
            expect(await recordsIn(stateFold(page, title)), title).toContain(issue);
          }

          // A person's ticket: without a search only For you has it.
          await page.getByRole("button", { name: "Clear search" }).tap();
          await forYouFold(page).waitFor();
          expect(await stateFold(page, "Not queued").count()).toBe(0);
          // And a spec that nobody queued, open though its tickets have closed.
          for (const issue of [4128, 4086]) {
            await searchBox(page).fill("");
            await type(page, String(issue));
            await expect.poll(() => foldsOf(page), { timeout: RENDER_TIMEOUT_MS }).toEqual([{ title: "Not queued", open: true }]);
            expect(await recordsIn(page)).toEqual([issue]);
          }

          // An `api` ticket that the tree keeps for the `web` one it blocks is not one of web's.
          await searchBox(page).fill("");
          await chooseFilters(page, ["Repository", "web"]);
          await type(page, "4115");
          await noMatch(page).waitFor();
        });
      });

      it("filters from one sheet, counts what is on, and takes one filter off with its chip", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const specs = async (): Promise<string[]> => (await titlesOf(page)).filter((title) => title !== "For you" && title !== "Waiting, not on you");
          expect(await label(page)).toBe("Filter");
          expect(await filterChips(page).count()).toBe(0);
          const every = await specs();

          await chooseFilters(page, ["Repository", "web"]);
          expect(await label(page)).toBe("Filter, 1 active");
          expect(await specs()).toEqual(["Reports: scheduling", "Standalone"]);
          await openFolds(page);
          expect((await recordsIn(stateFold(page, "Standalone"))).sort()).toEqual([4113, 4114, 4155, 4156]);

          await chooseFilters(page, ["Show", "Blocked"]);
          expect(await label(page)).toBe("Filter, 2 active");
          expect(await filterChips(page).allInnerTexts()).toEqual(["web", "Show: Blocked"]);
          expect(await recordsIn(stateFold(page, "Standalone"))).toEqual([4156]);

          // It orders, so it does not count; and By state has no use for Show.
          await chooseFilters(page, ["Group by", "State"]);
          await stateFold(page, "Ready now").waitFor();
          expect(await label(page)).toBe("Filter, 1 active");
          expect(await filterChips(page).allInnerTexts()).toEqual(["web"]);
          await filterButton(page).tap();
          await still(page);
          const group = (name: string): Locator => alertSheet(page).getByRole("radiogroup", { name, exact: true });
          expect([await group("Repository").count(), await group("Show").count(), await group("Group by").count()]).toEqual([1, 0, 1]);
          await alertSheet(page).getByRole("button", { name: "Close", exact: true }).tap();
          await alertSheet(page).waitFor({ state: "detached" });
          await chooseFilters(page, ["Group by", "Spec"]);
          await filterChip(page, "Show: Blocked").waitFor();

          for (const [chip, left] of [["web", ["Show: Blocked"]], ["Show: Blocked", []]] as const) {
            await filterChip(page, chip).tap();
            await filterChip(page, chip).waitFor({ state: "detached" });
            expect(await filterChips(page).allInnerTexts()).toEqual(left);
            expect(await filterButton(page).evaluate((button) => button === document.activeElement), chip).toBe(true);
          }
          expect(await label(page)).toBe("Filter");
          expect(await specs()).toEqual(every);
        });
      });

      it("offers no repository in a project of one", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          // The showcase has three.
          await page.goto(`${demo!.origin}/p/storefront/backlog`);
          expect(await rendered(page)).toBe(true);
          await filterButton(page).tap();
          await still(page);
          expect(await alertSheet(page).getByRole("radiogroup", { name: "Show", exact: true }).count()).toBe(1);
          expect(await alertSheet(page).getByRole("radiogroup", { name: "Repository", exact: true }).count()).toBe(0);
        });
      });

      it("says that nothing matches, and Show everything takes off the search and every filter, in both views", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          const everything = async (): Promise<void> => {
            await noMatch(page).waitFor();
            await noMatch(page).getByRole("button", { name: "Show everything" }).tap();
            await noMatch(page).waitFor({ state: "detached" });
            await forYouFold(page).waitFor();
            expect(await searchBox(page).inputValue()).toBe("");
            expect(await filterChips(page).count()).toBe(0);
            expect(await label(page)).toBe("Filter");
            expect(await filterButton(page).evaluate((button) => button === document.activeElement)).toBe(true);
          };
          await chooseFilters(page, ["Repository", "web"], ["Show", "Blocked"]);
          await type(page, "no such ticket");
          await everything();

          await chooseFilters(page, ["Repository", "web"], ["Show", "Blocked"], ["Group by", "State"]);
          await type(page, "no such ticket");
          await everything();
          // Still By state, and Show, which it does not name, is off too.
          await stateFold(page, "Ready now").waitFor();
          await chooseFilters(page, ["Group by", "Spec"]);
          await stateFold(page, "Standalone").waitFor();
          expect(await filterChips(page).count()).toBe(0);

          // A repository with no ticket: the sheet has no Show button to close it with.
          await chooseFilters(page, ["Repository", "docs"]);
          await everything();
          await chooseFilters(page, ["Repository", "docs"], ["Group by", "State"]);
          await everything();
        });
      });

      it("goes from a counter to its section while it searches, and clears the search", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          for (const [counter, place] of [["for you", forYouFold(page)], ["ready", stateFold(page, "Ready now")], ["blocked", stateFold(page, "Blocked")]] as const) {
            await type(page, "4107");
            await forYouFold(page).waitFor({ state: "detached" });
            await strip(page).getByRole("button", { name: new RegExp(`^\\d+ ${counter}$`) }).tap();
            const look = async () => ({
              heading: await headerOf(place).evaluateAll(inSight),
              ticket: (await ticketRows(place).evaluateAll(inSight))[0] ?? false,
              search: await searchBox(page).inputValue(),
            });
            await expect.poll(look, { timeout: RENDER_TIMEOUT_MS, message: counter }).toEqual({ heading: [true], ticket: true, search: "" });
          }
        });
      });

      it("has no fault with a search typed and two filters on", async () => {
        await onPhone("/backlog", SCREENS[0], async (page) => {
          await chooseFilters(page, ["Repository", "api"], ["Show", "Blocked"]);
          await type(page, "role");
          await expect.poll(async () => (await recordsIn(page)).length, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(1);
          expect(await filterChips(page).count()).toBe(2);
          const faults: string[] = [];
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) faults.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
          }
          expect(faults).toEqual([]);
        });
      });
    });
  });
});
