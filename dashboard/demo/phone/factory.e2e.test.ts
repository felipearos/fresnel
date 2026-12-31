// @vitest-environment node
/**
 * The phone tests of All projects, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory.screen.ts`.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { Dashboard, FrontierRead, TicketDetailView } from "../../contracts";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, budgetLine, verdict } from "../phone-audit";
import { DEMO_CLOCK_PATH } from "../router";
import SCREEN, { FACTORY_PHONE_VIEWS, viewOf } from "./factory.screen";
import { barOf, chipOf, ofProject, projectsOf } from "./screen";
import { KNOWN_FAULTS } from "./screens";
import {
  boxOf,
  browser,
  demo,
  labelsOf,
  lengthOf,
  onEachScreen,
  open,
  panelsStill,
  phoneSuite,
  placesOf,
  SCREENS,
  settled,
  still,
  stillPhone,
  stoodStill,
  toSettings,
} from "./suite";

const FACTORY_WIDE_VIEWS = ["Overview", "Inbox", "Matrix", "Pipeline", "Timeline", "Lanes"] as const;

const chosenOf = (page: Page): Locator => barOf(page).locator("[aria-current]");

phoneSuite(SCREEN, () => {
  it("has no fault in any view of All projects, each opened from the bottom bar, nor in the sheet of projects", async () => {
    const problems: string[] = [];
    await onEachScreen("/factory", async (page, width) => {
      const audit = async (what: string): Promise<void> => {
        const findings = await page.evaluate(auditPage);
        problems.push(...verdict("/factory", findings.map((finding) => ({ ...finding, width })), KNOWN_FAULTS).map((problem) => `${what}: ${problem}`));
      };
      expect(await labelsOf(placesOf(page))).toEqual([...FACTORY_PHONE_VIEWS]);
      // A stored world the demo no longer reads would run, and the lengths with it.
      expect(await page.evaluate(async (path) => (await fetch(path)).json(), DEMO_CLOCK_PATH)).toMatchObject({ paused: true, elapsedMs: 0 });
      for (const [at, name] of [...FACTORY_PHONE_VIEWS, "Overview"].entries()) {
        await viewOf(page, name).tap();
        await page.locator(`[data-floor-view="${name.toLowerCase()}"]`).waitFor();
        expect(await labelsOf(chosenOf(page))).toEqual([name]);
        expect(await page.locator("[data-frame-header] h1").innerText()).toBe(name);
        expect(await page.getByRole("tablist").count(), `${name} has tabs`).toBe(0);
        expect(await rendered(page)).toBe(true);
        await settled(page, width);
        if (width === SCREENS[0].width && at < FACTORY_PHONE_VIEWS.length) problems.push(...(await lengthOf(page, budgetLine("/factory", { tab: name }))));
        await audit(name);
      }
      await chipOf(page).tap();
      await projectsOf(page).waitFor();
      await panelsStill(page);
      await audit("the projects");
      // An open sheet is in the history's entry, so the next size would load with it open.
      await page.locator("[data-detail-sheet]").getByRole("button", { name: "Close" }).tap();
      await projectsOf(page).waitFor({ state: "detached" });
    }, stillPhone);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  describe("All projects on a phone (#1024)", () => {
    const STRIP = '[data-slot="summary-strip"]';
    const ROW = '[data-slot="record-row"]';
    /** The header's height: a place that was jumped to starts right under it. */
    const HEADER = 48;
    /** Where the page remembers its view, a phone's or a desktop's. */
    const VIEW_KEY = "ralph.factory.view";

    const sheetOn = (page: Page): Locator => page.locator("[data-detail-sheet]");
    /** By its mark: what needs you names the project in its rows too. */
    const projectRow = (page: Page, id: string): Locator => page.locator(`[data-record="floor-project:${id}"]`);
    const counter = (page: Page, label: string): Locator => page.locator(STRIP).getByRole("button", { name: label });
    const heading = (page: Page, name: string | RegExp): Locator => page.getByRole("heading", { level: 3, name });

    /** One choice of what the Agents view groups by. */
    const grouping = (page: Page, name: string, checked?: boolean): Locator =>
      page.getByRole("radiogroup", { name: "Group the agents by" }).getByRole("radio", { name, exact: true, ...(checked === undefined ? {} : { checked }) });
    /** One stage of the Pipeline view; its name ends in how many tickets are there. */
    const stageOf = (page: Page, title: string, checked?: boolean): Locator =>
      page.getByRole("radiogroup", { name: "Stage" }).getByRole("radio", { name: new RegExp(`^${title}\\b`), ...(checked === undefined ? {} : { checked }) });
    /** The button that folds a group by state, whose name ends in how many it holds. */
    const groupHeader = (page: Page, title: string): Locator => heading(page, new RegExp(`^${title} \\d+$`)).getByRole("button");

    /** Drops the choices and folds the tab remembers: the next screen is opened in the same tab and has to start as new. */
    async function forget(page: Page): Promise<void> {
      await page.evaluate((key) => {
        sessionStorage.clear();
        localStorage.removeItem(key);
      }, VIEW_KEY);
    }

    async function waitFocus(place: Locator, what: string): Promise<void> {
      await expect.poll(() => place.evaluate((element) => element === document.activeElement), { timeout: RENDER_TIMEOUT_MS, message: `the focus is on ${what}` }).toBe(true);
    }

    /** Where a jump leaves its place: under the header with 8px of room, and not further down. */
    async function expectUnderHeader(place: Locator): Promise<void> {
      const { y } = await boxOf(place);
      expect(y).toBeGreaterThanOrEqual(HEADER);
      expect(y).toBeLessThanOrEqual(HEADER + 16);
    }

    async function openSheet(page: Page, row: Locator): Promise<Locator> {
      await row.tap();
      await sheetOn(page).waitFor();
      await still(page);
      return sheetOn(page);
    }

    /** As the phone's own Back. */
    async function backOut(page: Page): Promise<void> {
      await page.evaluate(() => history.back());
      await sheetOn(page).waitFor({ state: "detached" });
    }

    const faultsOf = async (page: Page, what: string, width: number): Promise<string[]> =>
      (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${what} at ${width}px: ${rule}: ${element} (${detail})`);

    /** How a project's reads are answered, by project id or "*" for all of them; the demo's own answer when it has no line. */
    type Reads = Record<string, "fail" | "never" | "empty" | "no tickets" | "tickets pending" | "one on CI">;
    type Steered = Window & { __reads: Reads; __sent: string[] };

    /**
     * A phone whose project reads answer as `reads` says from the very first.
     * The demo puts its own `fetch` on the window when it boots, so what it
     * puts there is wrapped, not what was there before.
     */
    async function steeredContext(reads: Reads): Promise<BrowserContext> {
      const context = await stillPhone();
      await context.addInitScript((first) => {
        const seen = window as unknown as Steered;
        seen.__reads = first;
        seen.__sent = [];
        let real = window.fetch;
        const steered = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          const method = init?.method ?? (input instanceof Request ? input.method : "GET");
          if (method !== "GET") seen.__sent.push(`${method} ${pathname}`);
          const [, project, read] = /^\/api\/p\/([^/]+)\/(loops|frontier)$/.exec(pathname) ?? [];
          const how = project === undefined ? undefined : (seen.__reads[project] ?? seen.__reads["*"]);
          if (how === "never") return new Promise(() => {});
          if (how === "fail" && read === "loops") return Response.json({ message: "the host is away" }, { status: 500 });
          if (how === "empty" && read === "frontier") return Response.json(null);
          if (how === "tickets pending" && read === "frontier") return new Promise(() => {});
          // As the server answers a census it could not take: a good response that holds none.
          if (how === "no tickets" && read === "frontier") return Response.json({ readAt: new Date().toISOString(), view: null, problem: "the quota is spent" });
          const response = await real.call(window, input, init);
          if (how === "one on CI" && read === "loops") {
            const body = await response.json();
            const agent = body.loops.find((loop: { supervisor: string; loopStatus: string }) => loop.supervisor === "alive" && loop.loopStatus === "running");
            agent.lastEvent = { ...agent.lastEvent, name: "ci-wait" };
            return Response.json(body);
          }
          return how === "empty" ? Response.json({ ...(await response.json()), loops: [], frontier: null }) : response;
        };
        Object.defineProperty(window, "fetch", { configurable: true, get: () => steered, set: (next: typeof window.fetch) => { real = next; } });
      }, reads);
      return context;
    }

    /** The demo stands still at a moment when no agent waits on CI, and a counter at zero is not drawn. */
    const phoneWithOneOnCi = (): Promise<BrowserContext> => steeredContext({ storefront: "one on CI" });

    /** Such a phone, at All projects. */
    async function steeredPhone(reads: Reads): Promise<{ context: BrowserContext; page: Page }> {
      const context = await steeredContext(reads);
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await page.goto(`${demo!.origin}/factory`, { timeout: RENDER_TIMEOUT_MS });
      return { context, page };
    }

    it("opens on the counters, what needs you and the first project, and its counters go to what they count", async () => {
      await onEachScreen("/factory", async (page, width) => {
        const counters = await page.locator(`${STRIP} button`).allInnerTexts();
        expect(counters.slice(0, 2)).toEqual(["3 agents stopped", "20 tickets need you"]);
        for (const text of counters) expect(text).toMatch(/^[1-9]\d* \S/);

        const needs = page.locator("section").filter({ has: heading(page, "Needs you") }).last();
        const rows = needs.locator(ROW);
        expect(await rows.count()).toBe(5);
        const showAll = needs.getByRole("button", { name: "Show all 14" });
        if (width === SCREENS[0].width) {
          const ends = async (part: Locator): Promise<number> => {
            const { y, height } = await boxOf(part);
            return y + height;
          };
          for (const part of [page.locator(STRIP), rows.nth(4), showAll, heading(page, /^Projects/), projectRow(page, SHOWCASE_ID)]) {
            expect(await ends(part), `${part} ends on the first screen`).toBeLessThanOrEqual(SCREENS[0].height);
          }
          const intro = page.getByText("Every project's agents on one page").filter({ visible: true });
          expect(await intro.count()).toBe(0);
          await page.getByRole("button", { name: "About this page" }).tap();
          await intro.waitFor();
          await page.keyboard.press("Escape");
          await intro.waitFor({ state: "detached" });
        }

        // The stopped agents are the links, the tickets under them open a sheet.
        expect(await rows.evaluateAll((all) => all.map((row) => row.tagName))).toEqual(["A", "A", "A", "BUTTON", "BUTTON"]);
        expect(await rows.first().getAttribute("href")).toBe(ofProject("/loops/fay"));
        const minutes = (await rows.allInnerTexts()).slice(0, 3).map((text) => {
          const [, count, unit] = /stopped for\s+(\d+)\s*([mhd])/.exec(text) ?? [];
          return Number(count) * { m: 1, h: 60, d: 1440 }[unit as "m" | "h" | "d"];
        });
        expect(minutes.every((value) => value > 0), String(minutes)).toBe(true);
        expect(minutes).toEqual([...minutes].sort((a, b) => b - a));

        // From the bottom of the page, so that the jump has somewhere to go.
        await counter(page, "agents stopped").evaluate((button) => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          (button as HTMLElement).click();
        });
        await waitFocus(heading(page, "Needs you"), "Needs you");
        await expectUnderHeader(heading(page, "Needs you"));

        await counter(page, "tickets need you").tap();
        await needs.getByRole("button", { name: "Show fewer" }).waitFor();
        expect(await rows.count()).toBe(14);
        const firstTicket = needs.locator("li > div").filter({ has: page.locator(`button${ROW}`) }).first();
        await waitFocus(firstTicket, "the first ticket");
        await expectUnderHeader(firstTicket);
        const problems = await faultsOf(page, "the whole list", width);

        const toOverview = async (): Promise<void> => {
          await viewOf(page, "Overview").tap();
          await page.locator(STRIP).waitFor();
        };
        const groups = [["working", "Working"], ["waiting on CI", "Waiting on CI or merge"], ["idle", "Idle"]] as const;
        for (const [at, [label, title]] of groups.entries()) {
          await counter(page, label).tap();
          await page.locator('[data-floor-view="agents"]').waitFor();
          await grouping(page, "State", true).waitFor();
          const header = groupHeader(page, title);
          await waitFocus(header, `the ${title} group`);
          expect(await header.getAttribute("aria-expanded")).toBe("true");
          // A page that ends before the header reaches the top still shows it. Listed, not thrown: one run then says it of every counter.
          const { y } = await boxOf(header);
          const left = await page.evaluate(() => Math.round(document.documentElement.scrollHeight - window.innerHeight - window.scrollY));
          const placed = y >= HEADER && (y <= HEADER + 16 || (left <= 1 && y + 48 <= page.viewportSize()!.height));
          if (!placed) problems.push(`${title} at ${width}px: its header is at ${Math.round(y)}px, not right under the page's, with ${left}px left to scroll`);
          // Those no counter has opened yet are still closed: it was the counter that opened this one.
          for (const [, later] of groups.slice(at + 1)) expect(await groupHeader(page, later).getAttribute("aria-expanded"), later).toBe("false");
          await toOverview();
        }
        for (const [label, stage] of [["queued", "Queued"], ["shipped 24h", "Shipped"]] as const) {
          await counter(page, label).tap();
          // The counter leaves the page with its view, so the focus goes to the new one.
          await waitFocus(page.locator('[data-floor-view="pipeline"]'), "the Pipeline view");
          await stageOf(page, stage, true).waitFor();
          await toOverview();
        }
        await forget(page);
        expect(problems, problems.join("\n")).toEqual([]);
      }, phoneWithOneOnCi);
    });

    it("opens a project's card and a reason's tickets in a sheet, and Back closes it", async () => {
      const { context, page } = await steeredPhone({});
      try {
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          expect(await rendered(page)).toBe(true);
          await settled(page, screen.width);

          const project = await openSheet(page, projectRow(page, SHOWCASE_ID));
          await project.getByText("14 of 25 agents mid-iteration", { exact: true }).waitFor();
          expect(await project.getByRole("link", { name: /\bfay\b/ }).count()).toBeGreaterThan(0);
          expect(await project.innerText()).toMatch(/[1-9]\d* queued/);
          expect(await project.getByRole("link", { name: "Open project" }).getAttribute("href")).toBe(`/p/${SHOWCASE_ID}`);
          const sleep = project.getByRole("button", { name: "Sleep…" });
          await sleep.waitFor();
          expect((await boxOf(sleep)).height).toBeGreaterThanOrEqual(44);
          problems.push(...(await faultsOf(page, "a project's sheet", screen.width)));

          await still(page);
          await sleep.tap();
          const dialog = page.getByRole("dialog", { name: `Put ${SHOWCASE_ID} to sleep?` });
          await dialog.waitFor();
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          // The tap only asks: nothing went out before it was confirmed.
          expect(await page.evaluate(() => (window as unknown as Steered).__sent)).toEqual([]);
          await backOut(page);

          const showAll = page.getByRole("button", { name: "Show all 14" });
          if (await showAll.isVisible()) await showAll.tap();
          const reason = await openSheet(page, page.locator(ROW).filter({ hasText: "5 tickets stuck on a blocked label" }));
          const tickets = await reason.locator("li").evaluateAll((all) => all.map((ticket) => ticket.querySelector("p")?.textContent ?? ""));
          expect(tickets).toHaveLength(5);
          expect(tickets.filter((why) => why.trim() === "")).toEqual([]);
          expect(await reason.getByRole("link", { name: "Open backlog" }).getAttribute("href")).toBe(ofProject("/backlog"));
          problems.push(...(await faultsOf(page, "a reason's sheet", screen.width)));
          await backOut(page);
        }

        const asleep = page.locator(ROW).filter({ hasText: "Asleep" });
        await asleep.waitFor();
        const sheet = await openSheet(page, asleep);
        expect(await sheet.getByRole("link", { name: "Open project" }).getAttribute("href")).toBe("/p/night-batch");
        await sheet.getByRole("button", { name: "Wake" }).waitFor();
        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it("names the projects and claims no figure while their reads are pending", async () => {
      const { context, page } = await steeredPhone({ "*": "never" });
      try {
        await page.getByText("Kitchen sink", { exact: true }).filter({ visible: true }).waitFor();
        expect(await page.locator(STRIP).count()).toBe(0);
        expect(await page.locator("[data-page-body]").innerText()).not.toContain("0");
      } finally {
        await context.close();
      }
    });

    it("says which project was not read, and why", async () => {
      const { context, page } = await steeredPhone({ storefront: "fail" });
      try {
        expect(await rendered(page)).toBe(true);
        const row = page.locator(ROW).filter({ hasText: "Not read" });
        await row.waitFor();
        expect(await row.innerText()).toContain("storefront");
        // Its zeros would be a claim nobody checked.
        expect(await row.innerText()).not.toMatch(/\d/);
        const notes = page.locator("[data-floor-notes]");
        const line = notes.getByRole("button", { name: "1 project not read" });
        expect(await notes.innerText()).toBe("1 project not read");
        await line.tap();
        await notes.getByText(/^storefront could not be read: .*the host is away/).waitFor();
        const sheet = await openSheet(page, row);
        await sheet.getByText("Could not be read", { exact: true }).waitFor();
        await sheet.getByText(/the host is away/).waitFor();
      } finally {
        await context.close();
      }
    });

    it("keeps a project's facts under Old read when a read fails after a good one", async () => {
      const { context, page } = await steeredPhone({});
      try {
        expect(await rendered(page)).toBe(true);
        const row = projectRow(page, "storefront");
        const before = await row.innerText();
        expect(before).toMatch(/\d+ of \d+ working/);
        await page.evaluate(() => void ((window as unknown as Steered).__reads = { storefront: "fail" }));
        // All projects polls every 15 seconds and a loaded host reads slowly: two polls and some.
        await row.filter({ hasText: "Old read" }).waitFor({ timeout: 60_000 });
        expect(await row.innerText()).toContain(/\d+ of \d+ working.*/.exec(before)![0]);
        await page.locator("[data-floor-notes]").getByRole("button", { name: "1 project not read" }).waitFor();
      } finally {
        await context.close();
      }
    });

    it("says so when nothing is waiting", async () => {
      const { context, page } = await steeredPhone({ "*": "empty" });
      try {
        await page.getByText("Nothing is waiting on you.", { exact: true }).waitFor();
        expect(await heading(page, "Needs you").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("does not take tickets it could not read for none", async () => {
      const { context, page } = await steeredPhone({ "*": "empty", storefront: "no tickets" });
      try {
        await page.getByText("Nothing is waiting on you on the projects that were read.", { exact: true }).waitFor();
        await page.locator("[data-floor-notes]").getByRole("button", { name: "1 project not read" }).tap();
        await page.getByText("The tickets of storefront could not be read: the quota is spent", { exact: true }).waitFor();
        const row = projectRow(page, "storefront");
        expect(await row.innerText()).toContain("Tickets not read");
        const sheet = await openSheet(page, row);
        await sheet.getByText("The tickets could not be read: the quota is spent", { exact: true }).waitFor();
        expect(await sheet.getByText("No tickets.").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("claims no count and no empty list while tickets are pending", async () => {
      const { context, page } = await steeredPhone({ "*": "tickets pending" });
      try {
        // The stopped agents are known, how many tickets join them is not.
        await heading(page, "Needs you").waitFor();
        expect((await heading(page, "Needs you").innerText()).trim()).toBe("Needs you");
        expect(await page.getByText(/^Nothing is waiting on you/).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    describe("the Agents view (#1025)", () => {
      const PANEL = '[data-floor-view="agents"]';

      interface DrawnGroup {
        /** The header's text: the title, then a count or a summary. */
        header: string;
        open: boolean;
        rows: { href: string | null; tag: string; title: string; text: string; cut: boolean }[];
        /** The button under the rows, or "". */
        more: string;
      }

      /** Every group as it is drawn, in one reading: a poll can redraw the rows between two. */
      const groupsOn = (page: Page): Promise<DrawnGroup[]> =>
        page.locator(`${PANEL} [data-slot="fold"]:not([data-floor-history] *)`).evaluateAll((folds, rowSelector) => {
          const plain = (element: Element | null): string => (element?.textContent ?? "").replace(/\s+/g, " ").trim();
          return folds.map((fold) => {
            const button = fold.querySelector("h3 > button")!;
            return {
              header: plain(button),
              open: button.getAttribute("aria-expanded") === "true",
              rows: [...fold.querySelectorAll(rowSelector)].map((row) => {
                const title = row.querySelector(".line-clamp-2")!;
                return {
                  href: row.getAttribute("href"),
                  tag: row.tagName,
                  title: plain(title),
                  text: plain(row),
                  cut: title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth,
                };
              }),
              more: plain(fold.querySelector('[data-slot="record-list"] > button')),
            };
          });
        }, ROW);

      /** Opens every group and all of each list. Clicked in the page: there are dozens. */
      async function openAll(page: Page): Promise<void> {
        await page.waitForFunction(
          (panel) => {
            const closed = [...document.querySelectorAll<HTMLElement>(`${panel} h3 > button[aria-expanded="false"], ${panel} [data-slot="record-list"] > button[aria-expanded="false"]`)];
            for (const button of closed) button.click();
            return closed.length === 0;
          },
          PANEL,
          { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
        );
      }

      async function choose(page: Page, name: string, width: number): Promise<void> {
        await grouping(page, name).tap();
        await grouping(page, name, true).waitFor();
        await settled(page, width);
      }

      const holdsStopped = ({ rows }: DrawnGroup): boolean => rows.some(({ text }) => /Stopped, last seen/.test(text));

      it("lists the same agents by state, by project and by role, each a link to its page", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const problems: string[] = [];
          const counted = async (label: string): Promise<number> => Number.parseInt(await counter(page, label).innerText(), 10);
          const [stopped, working, waiting, idle] = [await counted("agents stopped"), await counted("working"), await counted("waiting on CI"), await counted("idle")];
          expect([stopped, waiting]).toEqual([3, 1]);

          await viewOf(page, "Agents").tap();
          await grouping(page, "State", true).waitFor();
          await settled(page, width);

          const byState = await groupsOn(page);
          expect(byState.map(({ header, open }) => [header, open])).toEqual([
            [`Stopped ${stopped}`, true],
            [`Working ${working}`, true],
            [`Waiting on CI or merge ${waiting}`, false],
            [`Idle ${idle}`, false],
            [expect.stringMatching(/^Down [1-9]\d*$/), false],
          ]);
          expect(byState[0]!.rows).toHaveLength(stopped);
          expect(byState[0]!.rows[0]!.text).toContain("#4106 Move the settings page to tabs");
          expect(byState[1]!.rows).toHaveLength(8);
          expect(byState[1]!.more).toBe(`Show all ${working}`);
          problems.push(...(await faultsOf(page, "by state", width)));

          /** Everything open: what holds in every grouping, and the agents it lists. */
          const everyAgent = async (what: string): Promise<{ groups: DrawnGroup[]; hrefs: string[] }> => {
            await openAll(page);
            await settled(page, width);
            const groups = await groupsOn(page);
            const rows = groups.flatMap((group) => group.rows);
            for (const { href, tag, title, text, cut } of rows) {
              const loop = /^\/p\/[^/]+\/loops\/([^/]+)$/.exec(href ?? "")?.[1];
              const said = `${what} at ${width}px: ${text}`;
              if (tag !== "A" || loop === undefined || !title.startsWith(`${decodeURIComponent(loop)} · `)) problems.push(`${said}: is no link to its loop's page (${href})`);
              if (!/(Stopped|Working|Waiting|Idle|Paused|Down), last seen (<1m|\d+\s?[smhd].*) ago|(Idle|Down) —, last seen at no known time/.test(text)) problems.push(`${said}: lacks its state or its age`);
              if (cut) problems.push(`${said}: its title is cut`);
            }
            problems.push(...(await faultsOf(page, `${what}, all open`, width)));
            return { groups, hrefs: rows.map(({ href }) => href ?? "").sort() };
          };

          const { groups, hrefs } = await everyAgent("by state");
          expect(groups[1]!.rows).toHaveLength(working);
          for (const { header, rows } of groups) expect(header).toMatch(new RegExp(` ${rows.length}$`));
          expect(hrefs).toHaveLength(56);
          expect(new Set(hrefs).size).toBe(56);

          for (const name of ["Project", "Role"]) {
            const what = `by ${name.toLowerCase()}`;
            await choose(page, name, width);
            const opened = (await groupsOn(page)).filter(({ open }) => open).map(({ header }) => header);
            problems.push(...(await faultsOf(page, what, width)));
            const all = await everyAgent(what);
            expect(opened.length, what).toBeGreaterThan(0);
            expect(opened, `${what}: only a stopped agent opens a group`).toEqual(all.groups.filter(holdsStopped).map(({ header }) => header));
            expect(all.hrefs, what).toEqual(hrefs);
          }

          const row = page.locator(`${PANEL} ${ROW}`).last();
          const href = (await row.getAttribute("href"))!;
          await row.tap();
          await page.waitForURL(`${demo!.origin}${href}`);
          await page.locator(PANEL).waitFor({ state: "detached" });
          expect(await rendered(page)).toBe(true);
          expect(await page.locator("[data-page-body]").innerText()).toContain(decodeURIComponent(href.split("/").at(-1)!));
          // Back finds the list as it was left: the grouping, the folds and every "Show all".
          await page.goBack();
          await grouping(page, "Role", true).waitFor();
          expect((await groupsOn(page)).flatMap(({ rows }) => rows)).toHaveLength(56);
          await forget(page);
          expect(problems, problems.join("\n")).toEqual([]);
        }, phoneWithOneOnCi);
      });

      it("says which project was not read, and why", async () => {
        const { context, page } = await steeredPhone({ storefront: "fail" });
        try {
          expect(await rendered(page)).toBe(true);
          await viewOf(page, "Agents").tap();
          await grouping(page, "Project").tap();
          const group = page.locator(`${PANEL} [data-slot="fold"]`).filter({ has: heading(page, /storefront/) });
          const header = group.getByRole("button");
          expect(await header.innerText()).toContain("Could not be read");
          // A count of its agents would be a zero nobody checked.
          expect(await header.innerText()).not.toMatch(/\d/);
          await header.tap();
          await group.getByText(/the host is away/).waitFor();
          const problems: string[] = [];
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            expect(await group.getByText(/the host is away/).isVisible()).toBe(true);
            problems.push(...(await faultsOf(page, "a project not read", screen.width)));
          }
          expect(problems, problems.join("\n")).toEqual([]);
        } finally {
          await context.close();
        }
      });

      it("opens for a view only the desktop has, and the other way round, and leaves what is remembered", async () => {
        const context = await stillPhone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}/factory`, { timeout: RENDER_TIMEOUT_MS });
          const desktop = { width: 1280, height: 900 };
          for (const { remembered, screens, view } of [
            { remembered: "matrix", screens: SCREENS, view: "Agents" },
            { remembered: "inbox", screens: SCREENS, view: "Overview" },
            { remembered: "timeline", screens: SCREENS, view: "Agents" },
            { remembered: "timeline", screens: [desktop], view: "Timeline" },
            { remembered: "agents", screens: [desktop], view: "Matrix" },
          ]) {
            await page.evaluate(([key, view]) => localStorage.setItem(key, view), [VIEW_KEY, remembered] as const);
            await page.setViewportSize(screens[0]!);
            await page.reload({ timeout: RENDER_TIMEOUT_MS });
            for (const screen of screens) {
              await page.setViewportSize(screen);
              expect(await rendered(page)).toBe(true);
              await settled(page, screen.width);
              const tabs = page.getByRole("tablist", { name: "View the factory" }).getByRole("tab", { selected: true });
              const chosen = screen === desktop ? await tabs.allTextContents() : await labelsOf(chosenOf(page));
              expect(chosen, `${remembered} at ${screen.width}px`).toEqual([view]);
              expect(await page.evaluate((key) => localStorage.getItem(key), VIEW_KEY)).toBe(remembered);
            }
          }
        } finally {
          await context.close();
        }
      });
    });

    describe("the Pipeline, a stage at a time (#1026)", () => {
      const PANEL = '[data-floor-view="pipeline"]';
      const STAGES = ["Queued", "Coding", "PR and CI", "Shipped"] as const;
      const WRONG = /\d+ (failing|stopped|stuck)/;

      interface DrawnProject {
        header: string;
        open: boolean;
        headings: string[];
        rows: { title: string; facts: string }[];
      }

      const projectsOn = (page: Page): Promise<DrawnProject[]> =>
        page.locator(`${PANEL} [data-slot="fold"]`).evaluateAll((folds, rowSelector) => {
          const plain = (element: Element | null | undefined): string => (element?.textContent ?? "").replace(/\s+/g, " ").trim();
          return folds.map((fold) => {
            const button = fold.querySelector("h3 > button");
            return {
              header: plain(button),
              open: button?.getAttribute("aria-expanded") === "true",
              headings: [...fold.querySelectorAll('[data-slot="record-list"] > p')].map(plain),
              rows: [...fold.querySelectorAll(rowSelector)].map((row) => {
                const title = row.querySelector(".line-clamp-2");
                return { title: plain(title), facts: plain(title?.parentElement?.nextElementSibling) };
              }),
            };
          });
        }, ROW);

      /** Every box in `root` that scrolls up and down by itself. */
      const scrollers = (page: Page, root: string): Promise<string[]> =>
        page.locator(root).evaluate((within) =>
          [within, ...within.querySelectorAll("*")]
            .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1)
            .map((element) => `${element.tagName}.${element.className}`),
        );

      async function toPipeline(page: Page, width: number): Promise<void> {
        await viewOf(page, "Pipeline").tap();
        await stageOf(page, "PR and CI", true).waitFor();
        await settled(page, width);
      }

      async function chooseStage(page: Page, title: string, width: number): Promise<void> {
        await stageOf(page, title).tap();
        await stageOf(page, title, true).waitFor();
        await settled(page, width);
      }

      it("opens on PR and CI, with the projects where something is wrong open", async () => {
        await onEachScreen("/factory", async (page, width) => {
          await toPipeline(page, width);
          expect(await page.locator("[data-stage-health]").innerText()).toMatch(/^[1-9]\d* failing/);
          const projects = await projectsOn(page);
          expect(projects.filter(({ open }) => open).length).toBeGreaterThan(0);
          for (const { header, open } of projects) expect(open, header).toBe(WRONG.test(header));
          // What went wrong first, over the projects and in each.
          expect(projects.map(({ open }) => open)).toEqual(projects.map(({ open }) => open).sort((a, b) => Number(b) - Number(a)));
          expect(projects[0]!.rows[0]!.facts).toContain("Checks failing");
          await forget(page);
        }, stillPhone);
      });

      it("lists every ticket of every stage with its title, its agent and where it stands", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const problems: string[] = [];
          await toPipeline(page, width);
          for (const stage of STAGES) {
            await chooseStage(page, stage, width);
            const count = Number(/\d+$/.exec((await stageOf(page, stage).innerText()).trim())?.[0]);
            problems.push(...(await faultsOf(page, stage, width)));
            // Clicked in the page: there are dozens.
            await page.waitForFunction(
              (panel) => {
                const closed = [...document.querySelectorAll<HTMLElement>(`${panel} h3 > button[aria-expanded="false"], ${panel} [data-slot="record-list"] > button[aria-expanded="false"]`)];
                for (const button of closed) button.click();
                return closed.length === 0;
              },
              PANEL,
              { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
            );
            await settled(page, width);
            const projects = await projectsOn(page);
            const rows = projects.flatMap((project) => project.rows);
            expect(rows, stage).toHaveLength(count);
            for (const { title, facts } of rows) {
              if (title === "" || !/^(#|[A-Z]+-)\d+ ?· ?\S.*? ?· ?\S/.test(facts)) problems.push(`${stage} at ${width}px: "${title}" says "${facts}"`);
            }
            if (stage === "Queued") {
              const showcase = projects.find(({ headings }) => headings.length > 2);
              expect(showcase?.headings.map((heading) => heading.replace(/ \d+$/, ""))).toEqual(expect.arrayContaining(["Ready next", "On a person", "Stuck"]));
            }
            expect(await page.locator(PANEL).getByText(/^On no ticket: \S/).count(), stage).toBe(stage === "Coding" ? 1 : 0);
            expect(await page.locator(PANEL).getByRole("img", { name: /merges? over the last day$/ }).count(), stage).toBe(stage === "Shipped" ? 1 : 0);
            problems.push(...(await scrollers(page, PANEL)).map((box) => `${stage} at ${width}px: ${box} scrolls inside the page`));
            problems.push(...(await faultsOf(page, `${stage}, all open`, width)));
          }
          await forget(page);
          expect(problems, problems.join("\n")).toEqual([]);
        }, stillPhone);
      });

      it("opens a ticket in one sheet with one scroll, its trail, its links and its pull request", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const problems: string[] = [];
          await toPipeline(page, width);
          const first = page.locator(`${PANEL} ${ROW}`).first();
          const number = /#(\d+)/.exec(await first.innerText())![1]!;
          const sheet = await openSheet(page, first);
          const check = async (what: string): Promise<void> => {
            problems.push(...(await faultsOf(page, what, width)));
            await still(page);
            const boxes = await scrollers(page, "[data-detail-sheet]");
            if (boxes.length > 1) problems.push(`${what} at ${width}px: more than one scroll: ${boxes.join(", ")}`);
          };
          expect(await sheet.getByRole("tablist", { name: "Ticket views" }).getByRole("tab").allTextContents()).toEqual(["Ticket", "Pipeline"]);
          await check("a ticket");

          const foot = sheet.locator("[data-sheet-foot]");
          const actions = (await foot.locator("a, button").allInnerTexts()).map((text) => text.trim());
          expect(actions[0]).toBe(`Open #${number}`);
          expect(actions[1]).toMatch(/^Open PR #\d+$/);
          expect(actions).toEqual([`Open #${number}`, expect.any(String), "Go to bo", "Go to Kitchen sink", "Copy"]);
          await foot.getByRole("button", { name: "Copy" }).tap();
          expect(await page.getByRole("menuitem").allInnerTexts()).toEqual([`#${number}`, `#${number} link`, expect.stringMatching(/^PR #\d+ link$/)]);
          await page.keyboard.press("Escape");
          await page.getByRole("menu").waitFor({ state: "detached" });

          await sheet.getByRole("tab", { name: "Pipeline" }).tap();
          await sheet.getByText("PR open, on CI and merge").waitFor();
          await check("its trail");
          await sheet.getByRole("tab", { name: "Ticket" }).tap();

          // What it links to lies over it, and Back finds the ticket again.
          await sheet.locator(ROW).first().tap();
          await sheet.getByRole("button", { name: "Back" }).waitFor();
          await sheet.getByRole("tab", { name: "Summary" }).waitFor();
          await still(page);
          await check("its pull request");
          await sheet.getByRole("button", { name: `Ticket #${number}` }).tap();
          await sheet.getByRole("button", { name: "Back" }).waitFor({ state: "detached" });
          expect(await sheet.getByRole("tab", { name: "Ticket", selected: true }).count()).toBe(1);
          await backOut(page);
          await waitFocus(first, "the row that opened it");
          await forget(page);
          expect(problems, problems.join("\n")).toEqual([]);
        }, stillPhone);
      });

      it("finds the stage and the ticket again on the way back from a page the sheet led to", async () => {
        await onEachScreen("/factory", async (page, width) => {
          await toPipeline(page, width);
          await chooseStage(page, "Coding", width);
          const row = page.locator(`${PANEL} ${ROW}`).first();
          const sheet = await openSheet(page, row);
          const title = await sheet.getByRole("heading").first().innerText();
          await sheet.getByRole("link", { name: /^Go to / }).last().tap();
          await page.waitForURL(/\/p\/[^/]+$/);
          await page.goBack();
          await sheet.waitFor();
          expect(await sheet.getByRole("heading").first().innerText()).toBe(title);
          await backOut(page);
          await stageOf(page, "Coding", true).waitFor();
          // From the bar it opens where work jams again.
          await viewOf(page, "Agents").tap();
          await toPipeline(page, width);
          await forget(page);
        }, stillPhone);
      });

      it("has a line of its own for an empty stage, and claims none it did not read", async () => {
        for (const { reads, line } of [
          { reads: { "*": "empty" }, line: "No open PR." },
          { reads: { "*": "empty", storefront: "no tickets" }, line: "No open PR on the projects that were read." },
        ] satisfies { reads: Reads; line: string }[]) {
          const { context, page } = await steeredPhone(reads);
          try {
            expect(await rendered(page)).toBe(true);
            await toPipeline(page, SCREENS[0].width);
            await page.locator(PANEL).getByText(line, { exact: true }).waitFor();
          } finally {
            await context.close();
          }
        }
      });

      it("counts nothing before the tickets are read, and does not call a ticket gone", async () => {
        const { context, page } = await steeredPhone({});
        try {
          expect(await rendered(page)).toBe(true);
          await toPipeline(page, SCREENS[0].width);
          const sheet = await openSheet(page, page.locator(`${PANEL} ${ROW}`).first());
          // Reloaded with the sheet open, while no project's tickets answer.
          await context.addInitScript(() => {
            (window as unknown as Steered).__reads = { "*": "tickets pending" };
          });
          await page.reload({ timeout: RENDER_TIMEOUT_MS });
          await sheet.getByText("Loading…").first().waitFor();
          expect(await sheet.getByText("This is no longer in the list").count()).toBe(0);
          await sheet.getByRole("button", { name: "Close" }).tap();
          await sheet.waitFor({ state: "detached" });
          await page.locator(PANEL).getByText("Reading every project…").first().waitFor();
          expect(await page.getByRole("radiogroup", { name: "Stage" }).innerText()).not.toMatch(/\d/);
        } finally {
          await context.close();
        }
      });

      it("leaves the desktop its table, its drawer and its key", async () => {
        const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await open(page, "/factory");
          await page.getByRole("tab", { name: "Pipeline" }).click();
          const panel = page.locator('[role="tabpanel"][data-state="active"]');
          const heads = await panel.getByRole("columnheader").allInnerTexts();
          expect(heads.map((head) => head.split("\n")[0]!.trim())).toEqual(["Project", ...["Queued", "Coding", "PR and CI", "Shipped 24h"].map((title) => expect.stringMatching(new RegExp(`^${title} \\d+$`)))]);
          await page.getByText("an agent is on it").waitFor();
          expect(await page.getByRole("radiogroup", { name: "Stage" }).count()).toBe(0);
          await panel.locator("[data-chip]").first().click();
          await page.getByRole("dialog").getByRole("tab", { name: /^Ticket #\d+$/ }).waitFor();
          expect(await sheetOn(page).count()).toBe(0);
        } finally {
          await context.close();
        }
      });

      it("gives a card's drawer on a desktop its own project's tracker, whichever project was opened last (#1281)", async () => {
        // At this minute the Linear project has an open pull request that closes a number one of its tickets has too.
        const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }), 30);
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          for (const last of ["pocket", SHOWCASE_ID]) {
            await open(page, `/p/${last}`);
            await open(page, "/factory");
            const linear = await page.evaluate(async () => {
              const { frontier } = (await (await fetch("/api/p/pocket/dashboard")).json()) as Dashboard;
              return frontier?.prs?.find((pull) => pull.state !== "merged") ?? null;
            });
            if (linear === null) throw new Error("the demo's pocket has no open pull request at this minute: pick another");
            await page.getByRole("tab", { name: "Pipeline" }).click();
            for (const card of [
              // Its full view is not in the demo, so only the closing reference can name its pull request.
              { project: SHOWCASE_ID, number: 4103, ref: "#4103", pull: "#7103", tied: true },
              { project: "pocket", number: linear.issue, ref: `POC-${linear.issue}`, pull: `#${linear.pr}`, tied: false },
            ]) {
              const where = `${card.ref}, after ${last}`;
              await page.locator(`[data-pipeline-row="${card.project}"] [data-chip]`).filter({ hasText: String(card.number) }).locator(".font-mono").first().click();
              const drawer = page.getByRole("dialog");
              expect((await drawer.getByRole("tab", { name: /^Ticket / }).innerText()).trim(), where).toBe(`Ticket ${card.ref}`);
              await still(page);
              const panel = drawer.getByRole("tabpanel");
              expect(await panel.innerText(), where).toContain(card.ref);
              expect(await panel.getByRole("button").filter({ hasText: card.pull }).count(), `${where}: ${card.pull}`).toBe(card.tied ? 1 : 0);
              await page.keyboard.press("Escape");
              await drawer.waitFor({ state: "detached" });
            }
            // The project's own Backlog asks the same question of the same numbers.
            await open(page, "/p/pocket/backlog");
            await page.getByText(`POC-${linear.issue}`, { exact: true }).first().waitFor();
            expect(await page.locator("main").getByText(new RegExp(`#${linear.pr}(?!\\d)`)).count(), `the Backlog's POC-${linear.issue}`).toBe(0);
          }
        } finally {
          await context.close();
        }
      });

      describe("a ticket's own tracker, whichever project was opened last (#1364)", () => {
        interface Tied {
          number: number;
          blocker: number;
          spec: number;
        }
        type Told = Window & { __linear: Tied & { asks: number } };
        /** Each opened while the other is the project the page opened last. The Linear one's numbers follow the demo's clock: \`steered` picks them. */
        const CASES = [
          { project: SHOWCASE_ID, last: "pocket", tied: { number: 4123, blocker: 4120, spec: 4144 } as Tied | null, prefix: "#", site: "GitHub", page: "https://github.com/example-org/kitchen-sink/issues/", pictures: true },
          { project: "pocket", last: SHOWCASE_ID, tied: null as Tied | null, prefix: "POC-", site: "Linear", page: "https://linear.app/example-org/issue/POC-", pictures: false },
        ];
        const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
        /** Who wrote the ticket, who has it and who commented. */
        const people = (project: string): string[] => ["author", "assignee", "commenter"].map((what) => `${project}-${what}`);

        /**
         * Gives each case's ticket its people. The demo's Linear project has no
         * ticket behind another and none that waits on a person, so three of one
         * spec's are made so. The Jira project's tracker gets no pages to link,
         * as a local one has none. Every other read is the demo's own.
         */
        async function steered(context: BrowserContext): Promise<void> {
          await context.addInitScript((cases) => {
            let real = window.fetch;
            const answer = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input), location.href);
              if (pathname === "/api/p/ledger-api/loops") {
                const body = await (await real.call(window, input, init)).json();
                return Response.json({ ...body, tracker: { ...body.tracker, link: null } });
              }
              const [, project, read] = /^\/api\/p\/([^/]+)\/(ticket|frontier)$/.exec(pathname) ?? [];
              const found = cases.find((each) => each.project === project);
              if (found === undefined) return real.call(window, input, init);
              if (read === "ticket") {
                const { number } = found.tied ?? (window as unknown as Told).__linear;
                if (Number(searchParams.get("number")) !== number) return real.call(window, input, init);
                const at = new Date().toISOString();
                const [author, assignee, commenter] = found.people as [string, string, string];
                const detail: TicketDetailView = {
                  number,
                  ref: `${found.prefix}${number}`,
                  title: "A ticket with people",
                  body: "Its text.",
                  state: "open",
                  status: null,
                  closedAs: null,
                  closedAt: null,
                  labels: [],
                  assignees: [assignee],
                  author,
                  url: null,
                  pullRequests: [],
                  comments: [{ author: commenter, body: "A comment.", at }],
                  labelEvents: null,
                  readAt: at,
                };
                return Response.json(detail);
              }
              const body = (await (await real.call(window, input, init)).json()) as FrontierRead;
              if (found.tied === null) {
                const free = (body.view?.tree ?? []).map(({ spec, roots }) => ({ spec, roots: roots.filter((node) => node.state === "ready" && node.human === null && node.children.length === 0) }));
                const { spec, roots } = free.find((group) => group.spec !== null && group.roots.length >= 3)!;
                const [blocker, ticket, asks] = roots as [(typeof roots)[number], (typeof roots)[number], (typeof roots)[number]];
                ticket.otherBlockers = [blocker.number];
                asks.human = "needs-info";
                (window as unknown as Told).__linear = { number: ticket.number, blocker: blocker.number, spec: spec!.number, asks: asks.number };
              }
              return Response.json(body);
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => answer, set: (next: typeof window.fetch) => { real = next; } });
          }, CASES.map((each) => ({ ...each, people: people(each.project) })));
        }

        /** Opens a stage's ticket, wherever it is folded away. */
        async function openTicket(page: Page, project: string, number: number): Promise<Locator> {
          const row = page.locator(`[data-record="floor-ticket:${project}:${number}"]`);
          await page.waitForFunction(
            ({ panel, record }) => {
              if (document.querySelector(`[data-record="${record}"]`) !== null) return true;
              for (const button of document.querySelectorAll<HTMLElement>(`${panel} h3 > button[aria-expanded="false"], ${panel} [data-slot="record-list"] > button[aria-expanded="false"]`)) button.click();
              return false;
            },
            { panel: PANEL, record: `floor-ticket:${project}:${number}` },
            { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
          );
          return openSheet(page, row);
        }

        it.each(CASES)("writes and links what a $site ticket's sheet names, and its people's pictures", async ({ project, last, tied, prefix, site, page: address, pictures }) => {
          const context = await stillPhone();
          try {
            await steered(context);
            const asked: string[] = [];
            await context.route(/^https:\/\/github\.com\/[^/]+\.png/, async (route) => {
              asked.push(new URL(route.request().url()).pathname.replace(/^\/|\.png$/g, ""));
              await route.fulfill({ contentType: "image/png", body: PIXEL });
            });
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, `/p/${last}`);
            await open(page, "/factory");
            await toPipeline(page, SCREENS[0].width);
            await chooseStage(page, "Queued", SCREENS[0].width);
            const { number, blocker, spec } = tied ?? (await page.evaluate(() => (window as unknown as Told).__linear));
            const sheet = await openTicket(page, project, number);
            await sheet.getByText("Blocked by").waitFor();
            await sheet.getByRole("button", { name: `${prefix}${blocker}`, exact: true }).waitFor();
            await sheet.getByRole("button", { name: `under ${prefix}${spec}`, exact: true }).waitFor();
            await sheet.getByRole("button", { name: /^Details/ }).tap();
            const under = sheet.locator("dl").getByRole("button", { name: new RegExp(`^${prefix}${spec} \\S`) });
            await under.waitFor();

            const own = people(project);
            for (const login of own) await sheet.getByText(login, { exact: true }).first().waitFor();
            if (pictures) await expect.poll(() => own.filter((login) => !asked.includes(login)), { timeout: RENDER_TIMEOUT_MS }).toEqual([]);

            await under.tap();
            await sheet.getByRole("button", { name: "Back" }).waitFor();
            const link = sheet.locator("[data-open-bar]").getByRole("link", { name: `Open on ${site}`, exact: true });
            await link.waitFor();
            expect(await link.getAttribute("href")).toBe(`${address}${spec}`);
            // Last, so that a picture would have been asked for by now.
            if (!pictures) expect(asked.filter((login) => own.includes(login))).toEqual([]);
          } finally {
            await context.close();
          }
        });

        it("writes a GitHub pull request's tickets as GitHub does, after a Linear project", async () => {
          const context = await stillPhone();
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, "/p/pocket");
            await open(page, "/factory");
            await toPipeline(page, SCREENS[0].width);
            const sheet = await openTicket(page, SHOWCASE_ID, 4102);
            await sheet.locator(ROW).first().tap();
            await sheet.getByRole("tab", { name: "Summary" }).waitFor();
            await sheet.locator("[data-open-bar]").getByRole("button", { name: "Ticket #4102", exact: true }).waitFor();
            await sheet.getByRole("button", { name: /^Details/ }).tap();
            await sheet.locator("dl").getByRole("button", { name: "#4102", exact: true }).waitFor();
          } finally {
            await context.close();
          }
        });

        it("writes the numbers beside an agent's and a reason's links as their project's tracker does", async () => {
          const linked = /^POC-(\d+)/;
          const address = (words: string): string => `https://linear.app/example-org/issue/${linked.exec(words)![0]}`;
          const wide = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
          try {
            await steered(wide);
            const page = await wide.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, ofProject("/"));
            await open(page, "/factory");
            const agent = page.locator('a[href^="https://linear.app/"]').filter({ hasText: linked }).first();
            const words = (await agent.innerText()).trim();
            expect(await agent.getAttribute("href")).toBe(address(words));
            await agent.hover();
            await page.locator('[data-slot="tooltip-content"]').getByText(linked).first().waitFor();
            await page.mouse.move(0, 0);

            // Without a page to link, the agent's ticket keeps its number.
            const unlinked = page.locator("li").filter({ has: page.locator('a[href^="/p/ledger-api/loops/"]') }).getByText(/^LED-\d+$/).first();
            await unlinked.waitFor();
            expect(await unlinked.evaluate((words) => words.closest("a"))).toBeNull();

            const waits = `POC-${await page.evaluate(() => (window as unknown as Told).__linear.asks)}`;
            for (const reason of await page.getByRole("button", { name: /waits on its reporter/ }).all()) await reason.click();
            const ticket = page.getByRole("link", { name: waits, exact: true });
            await ticket.waitFor();
            expect(await ticket.getAttribute("href")).toBe(address(waits));
          } finally {
            await wide.close();
          }

          const narrow = await stillPhone();
          try {
            await steered(narrow);
            const page = await narrow.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, ofProject("/"));
            await open(page, "/factory");
            await page.getByRole("button", { name: /^Show all \d+$/ }).first().tap();
            const reason = await openSheet(page, page.locator(ROW).filter({ hasText: "1 ticket waits on its reporter" }).filter({ hasText: "pocket" }));
            const waits = `POC-${await page.evaluate(() => (window as unknown as Told).__linear.asks)}`;
            const ticket = reason.getByRole("link", { name: new RegExp(`^${waits} `) });
            await ticket.waitFor();
            expect(await ticket.getAttribute("href")).toBe(address(waits));
            await backOut(page);

            const agent = (await openSheet(page, projectRow(page, "pocket"))).getByRole("link", { name: linked }).first();
            await agent.waitFor();
            expect(await agent.getAttribute("href")).toBe(address((await agent.innerText()).trim()));
          } finally {
            await narrow.close();
          }
        });
      });
    });

    describe("the last two hours (#1027)", () => {
      /** Where the page keeps what its polls saw. */
      const HISTORY_KEY = "ralph.factory.history";
      const HISTORY = "[data-floor-history]";
      const LINE = `${HISTORY} [data-slot="record-list"] li button`;
      const EMPTY = "No agent has been mid-iteration since the page started watching.";

      const toggle = (page: Page): Locator => page.locator(`${HISTORY} h3 > button`);

      /** Waits for the page's first poll to be kept: the next one is seconds away. */
      async function firstPollKept(page: Page): Promise<void> {
        await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, HISTORY_KEY), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
      }

      /**
       * Twenty minutes of polls, one a minute, of ten agents of a project that
       * is not on the page, so no poll of the page adds to them. The first agent
       * has three stretches, one of them without a ticket, and all have a hole
       * where the page was closed.
       */
      async function seedHistory(page: Page): Promise<void> {
        await page.evaluate((key) => {
          const now = Date.now();
          const samples = [];
          for (let ago = 20; ago >= 1; ago -= 1) {
            if (ago < 9 && ago > 4) continue;
            const agents: Record<string, object> = {};
            for (let at = 0; at < 10; at += 1) agents[`aaa-seeded:agent-${at}`] = { state: "working", phase: "implement", issue: 100 + at };
            agents["aaa-seeded:agent-0"] =
              ago > 15 ? { state: "working", phase: "select", issue: 7 } : ago > 8 ? { state: "waiting", phase: null, issue: 7 } : { state: "blocked", phase: null, issue: null };
            samples.push({ at: now - ago * 60_000, agents });
          }
          localStorage.setItem(key, JSON.stringify(samples));
        }, HISTORY_KEY);
      }

      it("closes the Agents view with one line, opens to a line per agent, and a line to its stretches", async () => {
        const context = await stillPhone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          const problems: string[] = [];
          for (const screen of SCREENS) {
            const { width } = screen;
            await page.setViewportSize(screen);
            await page.goto(`${demo!.origin}/factory`, { timeout: RENDER_TIMEOUT_MS });
            // Kept after the seed, it would take the seed's place.
            await firstPollKept(page);
            await forget(page);
            await seedHistory(page);
            await page.reload({ timeout: RENDER_TIMEOUT_MS });
            expect(await rendered(page)).toBe(true);
            await viewOf(page, "Agents").tap();
            await grouping(page, "State", true).waitFor();
            await settled(page, width);

            expect(await toggle(page).getAttribute("aria-expanded")).toBe("false");
            expect((await toggle(page).innerText()).replace(/\s+/g, " ")).toMatch(/^Last 2 hours Seen since \d{1,2}:\d{2}/);
            // The end of the view: no group comes after it.
            expect(await page.locator('[data-floor-view] [data-slot="fold"]').last().evaluate((fold, inside) => fold.closest(inside) !== null, HISTORY)).toBe(true);

            await toggle(page).tap();
            const lines = page.locator(LINE);
            await lines.first().waitFor();
            await settled(page, width);
            expect(await lines.count()).toBe(8);
            for (const line of await lines.all()) expect((await boxOf(line)).height).toBe(32);
            expect(await lines.first().innerText()).toContain("agent-0");
            await page.locator(HISTORY).getByText("now", { exact: true }).waitFor();
            await page.locator(HISTORY).getByText(/^Watching since /).waitFor();
            problems.push(...(await faultsOf(page, "the last two hours", width)));
            await page.locator(HISTORY).getByRole("button", { name: /^Show all \d+$/ }).tap();
            // The demo's own busy agents come after the ten.
            await expect.poll(() => lines.count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(10);
            await settled(page, width);
            problems.push(...(await faultsOf(page, "all of the last two hours", width)));

            const drawn = await lines.first().locator('[style*="left"]').count();
            const sheet = await openSheet(page, lines.first());
            const stretches = (await sheet.locator(ROW).allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
            expect(stretches).toHaveLength(3);
            expect(drawn).toBe(3);
            // Newest first, each with its phase or state, its ticket, from, to and how long.
            const clock = "\\d{1,2}:\\d{2}\\S*(?: [AP]M)?";
            for (const [at, start] of ["blocked", "waiting #7", "select #7"].entries()) {
              expect(stretches[at]).toMatch(new RegExp(`^${start} .*\\d+\\s?m.* ${clock} – ${clock}$`));
            }
            expect(await sheet.getByRole("link", { name: "Open the loop" }).getAttribute("href")).toBe("/p/aaa-seeded/loops/agent-0");
            problems.push(...(await faultsOf(page, "an agent's stretches", width)));
            await backOut(page);
            await waitFocus(lines.first(), "the line that opened the sheet");

            // Back from the loop's page finds the sheet, and under it the whole list and the line.
            const last = await lines.last().getAttribute("data-record");
            await (await openSheet(page, lines.last())).getByRole("link", { name: "Open the loop" }).tap();
            await page.waitForURL(/\/loops\//);
            await page.locator(HISTORY).waitFor({ state: "detached" });
            await page.goBack();
            await sheetOn(page).waitFor();
            await still(page);
            await backOut(page);
            await waitFocus(page.locator(`[data-record="${last}"]`), "the last line, past the first eight");
          }
          expect(problems, problems.join("\n")).toEqual([]);
        } finally {
          await context.close();
        }
      });

      it("says so when no agent was seen at work, and records in every view", async () => {
        const { context, page } = await steeredPhone({ "*": "empty" });
        try {
          expect(await rendered(page)).toBe(true);
          // Still on the Overview: what the page saw is kept all the same.
          await firstPollKept(page);
          await viewOf(page, "Agents").tap();
          await toggle(page).tap();
          await page.locator(HISTORY).getByText(EMPTY, { exact: true }).waitFor();
          expect(await page.locator(LINE).count()).toBe(0);
        } finally {
          await context.close();
        }
      });
    });

    describe("its bottom bar and its sheet of projects (#1028)", () => {
      const PROJECT_PLACES = ["Agents", "Backlog", "Alerts", "Project"];
      const chosenView = (page: Page, view: string): Locator => page.locator(`[data-floor-view="${view}"]`);
      const dotOf = (page: Page): Locator => barOf(page).locator("[data-bar-dot]");

      async function openProjects(page: Page): Promise<void> {
        await chipOf(page).tap();
        await projectsOf(page).waitFor();
        await panelsStill(page);
      }

      it("stands where a project's bar does, which keeps its four places and its marks", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const own = await boxOf(barOf(page));
          await open(page, ofProject("/backlog"));
          await settled(page, width);
          const { y, height } = await boxOf(barOf(page));
          expect({ y: own.y, height: own.height }, `at ${width}px`).toEqual({ y, height });
          expect(await labelsOf(placesOf(page))).toEqual(PROJECT_PLACES);
          // An agent that waits, and main that is red.
          await expect.poll(() => dotOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(2);
          expect(await dotOf(page).first().getAttribute("class")).toContain("bg-status-warn");
          expect(await dotOf(page).last().getAttribute("class")).toContain("bg-status-bad");
        }, stillPhone);
      });

      it("goes to the top of the chosen view, which keeps its stage, and opens another at its top", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const scrollDown = async (what: string): Promise<void> => {
            await settled(page, width);
            expect(await page.evaluate(() => (window.scrollTo({ top: 200, behavior: "instant" }), window.scrollY)), `${what} has nothing to scroll`).toBeGreaterThan(0);
          };
          const atTop = (what: string): Promise<void> =>
            expect.poll(() => page.evaluate(() => window.scrollY), { timeout: RENDER_TIMEOUT_MS, message: `${what} is at its top` }).toBe(0);
          for (const name of FACTORY_PHONE_VIEWS) {
            // From the view before it, left scrolled.
            await viewOf(page, name).tap();
            await chosenView(page, name.toLowerCase()).waitFor();
            await atTop(name);
            if (name === "Pipeline") {
              await stageOf(page, "PR and CI", true).waitFor();
              await stageOf(page, "Queued").tap();
              await stageOf(page, "Queued", true).waitFor();
            }
            await scrollDown(name);
            await viewOf(page, name).tap();
            await atTop(name);
            expect(await labelsOf(chosenOf(page))).toEqual([name]);
            if (name === "Pipeline") expect(await stageOf(page, "Queued", true).count(), "the chosen stage").toBe(1);
            await scrollDown(name);
          }
          await forget(page);
        }, stillPhone);
      });

      it("has a red dot on Overview while something needs you, in every view", async () => {
        const { context, page } = await steeredPhone({});
        try {
          await heading(page, "Needs you").waitFor();
          await dotOf(page).waitFor();
          expect(await dotOf(page).count()).toBe(1);
          expect(await dotOf(page).getAttribute("class")).toContain("bg-status-bad");
          expect(await viewOf(page, "Overview").textContent()).toBe("Overview, something needs you");
          await viewOf(page, "Agents").tap();
          await chosenView(page, "agents").waitFor();
          expect(await viewOf(page, "Overview").textContent()).toBe("Overview, something needs you");
        } finally {
          await context.close();
        }
      });

      it("has no dot when nothing waits, nor before the reads are in", async () => {
        for (const { how, said } of [
          { how: "empty", said: "Nothing is waiting on you." },
          { how: "never", said: "Kitchen sink" },
        ] as const) {
          const { context, page } = await steeredPhone({ "*": how });
          try {
            await page.getByText(said, { exact: true }).filter({ visible: true }).first().waitFor();
            await settled(page, SCREENS[0].width);
            expect(await dotOf(page).count(), how).toBe(0);
            expect(await viewOf(page, "Overview").textContent(), how).toBe("Overview");
          } finally {
            await context.close();
          }
        }
      });

      it("lists every project by its full name, with what the Overview says of it, and opens one", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const known = await page.evaluate(async () => ((await (await fetch("/api/projects")).json()) as { projects: { id: string; name?: string }[] }).projects.map(({ id, name }) => ({ id, name: name ?? id })));
          expect(known.length).toBeGreaterThan(1);
          // The projects with no agent running are in a fold.
          const fold = heading(page, /^Not running/).getByRole("button");
          if ((await fold.getAttribute("aria-expanded")) === "false") await fold.tap();
          const overview: Record<string, string | null> = {};
          for (const { id } of known) overview[`/p/${id}/`] = /\d+ stopped/.exec(await projectRow(page, id).innerText())?.[0] ?? null;
          expect(Object.values(overview).filter((said) => said !== null)).not.toEqual([]);

          await openProjects(page);
          const rows = (): Promise<{ href: string; name: string; cut: boolean; text: string }[]> =>
            projectsOf(page).locator("li > a").evaluateAll((links) =>
              links.map((link) => {
                const name = link.querySelector<HTMLElement>(":scope > span:not([aria-hidden])")!;
                return {
                  href: link.getAttribute("href")!,
                  name: name.innerText,
                  cut: name.scrollWidth > name.clientWidth || name.scrollHeight > name.clientHeight + 1,
                  text: (link as HTMLElement).innerText,
                };
              }),
            );
          // The sheet has a read of its own, which can be in after it is open.
          await expect
            .poll(async () => Object.fromEntries((await rows()).map(({ href, text }) => [href, /\d+ stopped/.exec(text)?.[0] ?? null])), { timeout: RENDER_TIMEOUT_MS })
            .toEqual(overview);
          const drawn = await rows();
          const byAddress = (a: { href: string }, b: { href: string }): number => a.href.localeCompare(b.href);
          expect(drawn.map(({ href, name }) => ({ href, name })).sort(byAddress)).toEqual(known.map(({ id, name }) => ({ href: `/p/${id}/`, name })).sort(byAddress));
          expect(drawn.filter(({ cut }) => cut), `cut at ${width}px`).toEqual([]);
          expect(drawn.filter(({ text }) => text.includes("Not set up")).map(({ href }) => href)).toContain("/p/status-page/");
          expect(drawn.filter(({ text }) => text.includes("Asleep")).map(({ href }) => href)).toEqual(["/p/night-batch/"]);

          await projectsOf(page).locator('a[href="/p/storefront/"]').tap();
          await page.waitForURL(`${demo!.origin}/p/storefront/`);
          await projectsOf(page).waitFor({ state: "detached" });
          await page.locator("[data-frame-header] h1", { hasText: "Agents" }).waitFor();
          await expect.poll(() => labelsOf(placesOf(page)), { timeout: RENDER_TIMEOUT_MS }).toEqual(PROJECT_PLACES);
          expect(await labelsOf(chosenOf(page))).toEqual(["Agents"]);
        }, stillPhone);
      });

      it("adds a project from the sheet, in a dialog that outlives it", async () => {
        await onEachScreen("/factory", async (page, width) => {
          await openProjects(page);
          await projectsOf(page).getByRole("button", { name: "Add project" }).tap();
          const dialog = page.getByRole("dialog", { name: "Add project" });
          const field = dialog.getByLabel("Checkout path", { exact: true });
          await field.fill("~/code/acme-shop");
          await projectsOf(page).waitFor({ state: "detached" });
          await panelsStill(page);
          // Another width draws the page again, and the dialog has to be the same one.
          await page.setViewportSize({ width: width - 20, height: 700 });
          await settled(page, width - 20);
          expect(await field.inputValue()).toBe("~/code/acme-shop");
          // Turned on its side a large phone is wide enough for the desktop's page, whose header has no such chip.
          await page.setViewportSize({ width: 900, height: 430 });
          await settled(page, 900);
          expect(await field.inputValue()).toBe("~/code/acme-shop");
          await page.setViewportSize({ width, height: 700 });
          await settled(page, width);

          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          expect(new URL(page.url()).pathname).toBe("/factory");
          expect(await chosenView(page, "overview").isVisible()).toBe(true);
          expect(await projectsOf(page).count()).toBe(0);
        }, stillPhone);
      });

      it("has the way to Settings and the help in its header, and nothing else beside the projects", async () => {
        await onEachScreen("/factory", async (page) => {
          const header = page.locator("[data-frame-header]");
          expect(await header.locator("a:visible, button:visible").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).toEqual([
            "All projects, switch project",
            "Settings",
            "About this page",
          ]);
          await header.getByRole("link", { name: "Settings" }).tap();
          await page.waitForURL(`${demo!.origin}/settings/general`);
          await toSettings(page, "/settings/accounts");
        }, stillPhone);
      });
    });

    it("is as it was on a desktop: six tabs, six figures and the project cards", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}/factory`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        expect(await page.getByRole("tablist", { name: "View the factory" }).getByRole("tab").allTextContents()).toEqual(FACTORY_WIDE_VIEWS);
        // The sidebar is the rail alone: its tiles, by their letters, and not the phone's menu of names.
        const rail = page.locator('[data-slot="sidebar"]').getByRole("navigation", { name: "Projects" });
        expect((await boxOf(rail)).width).toBeLessThan(80);
        expect(await rail.locator("li").count()).toBe(0);
        expect(await rail.locator('a[href^="/p/"]').count()).toBe(10);
        await page.getByText("10 projects · 56 agents", { exact: true }).waitFor();
        // The figures stand over the tabs, each a number and its label.
        const figures = page.locator("[data-page-body] .text-2xl + span");
        expect(await figures.allTextContents()).toEqual(["working", "waiting on CI", "idle", "need you", "queued", "shipped 24h"]);
        await page.getByRole("button", { name: /^14\s*need you$/ }).waitFor();
        expect(await page.locator("[data-project-card]").count()).toBeGreaterThan(0);
        expect(await page.locator(`${STRIP}, ${ROW}`).count()).toBe(0);
        await page.getByRole("tab", { name: "Timeline" }).click();
        // The view of its own is the desktop's, and the fold the phone's.
        await page.locator('[role="tabpanel"][data-state="active"]').getByText(/^Watching since /).waitFor();
        expect(await page.locator("[data-floor-history]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });
});
