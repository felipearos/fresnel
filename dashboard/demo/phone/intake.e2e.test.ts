// @vitest-environment node
/**
 * The phone tests of Intake, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `intake.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { IntakeMetricsView, IntakeTicketView, IntakeView } from "../../contracts";
import {
  metricsNotes,
  metricsRecords,
  metricsSorts,
  sortLabel,
  sortRecords,
  type MetricsListId,
  type MetricsRecord,
  type MetricsSort,
} from "../../ui/intake-metrics-model";
import {
  applyFilters,
  FILTER_FIELDS,
  filterOptions,
  LOGOUT_PROBLEM,
  NO_FILTERS,
  optionLabel,
  rowDate,
  rowNumber,
  sortTickets,
  TICKET_SORT_CHOICES,
  TICKET_SORTS,
  TICKET_TABS,
  ticketCount,
  ticketFields,
  ticketNumbers,
  ticketsOf,
} from "../../ui/intake-model";
import { intakeSignal } from "../../ui/intake-signal-model";
import { trailEntries } from "../../ui/intake-trail";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN, { goToSection, openMetrics } from "./intake.screen";
import { INTAKE, ofProject } from "./screen";
import { boxOf, demo, drawn, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the Intake page's tabs (#1075)", () => {
    /** The tab of `row` named `name`: whether it is whole between the row's edges, and its middle. */
    const placeOf = (row: Locator, name: string): Promise<{ whole: boolean; x: number; y: number }> =>
      row.getByRole("tab", { name }).evaluate((tab) => {
        const box = tab.getBoundingClientRect();
        const outer = tab.closest('[role="tablist"]')!.getBoundingClientRect();
        const left = Math.max(outer.left, 0);
        const right = Math.min(outer.right, window.innerWidth);
        return { whole: box.left >= left - 1 && box.right <= right + 1, x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });

    /**
     * One finger dragged sideways over the row, `by` px. Touch events and not a
     * script's scroll, which moves a box that no finger can.
     */
    async function swipe(page: Page, row: Locator, by: number): Promise<void> {
      const box = (await row.boundingBox())!;
      const middle = Math.min(box.x + box.width, page.viewportSize()!.width) / 2;
      const y = box.y + box.height / 2;
      const devtools = await page.context().newCDPSession(page);
      try {
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
          devtools.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y }] });
        await touch("touchStart", middle - by / 2);
        for (let step = 1; step <= 10; step += 1) await touch("touchMove", middle - by / 2 + (by * step) / 10);
        await touch("touchEnd");
      } finally {
        await devtools.detach();
      }
    }

    /** Swipes until the tab is whole, then taps where it is: a locator's own tap would scroll to it first. */
    async function reach(page: Page, row: Locator, name: string, by: number): Promise<void> {
      for (let swipes = 0; swipes < 6 && !(await placeOf(row, name)).whole; swipes += 1) {
        await row.evaluate((list) => {
          list.removeAttribute("data-rested");
          list.addEventListener("scrollend", () => list.setAttribute("data-rested", ""), { once: true });
        });
        await swipe(page, row, by);
        // At rest before the next one: a swipe past the row's start is the browser's own "back".
        const rested = await expect.poll(() => row.getAttribute("data-rested"), { timeout: RENDER_TIMEOUT_MS }).toBe("").then(() => true, () => false);
        // A row no finger moves is told by the assertion below.
        if (!rested) break;
      }
      expect((await placeOf(row, name)).whole, `${name} is whole after swiping`).toBe(true);
      const { x, y } = await placeOf(row, name);
      await page.touchscreen.tap(x, y);
      const tab = row.getByRole("tab", { name });
      await expect.poll(() => tab.getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
      await expect.poll(async () => (await placeOf(row, name)).whole, { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      expect(await page.evaluate(() => [window.scrollX, document.scrollingElement!.scrollLeft]), "the page stays").toEqual([0, 0]);
    }

    it.each(SCREENS)("are all reached by a finger at $width px, and only their row moves", async (screen) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${ofProject("/intake")}`);
        expect(await rendered(page)).toBe(true);
        await settled(page, screen.width);

        const rows = page.getByRole("tabpanel").locator('[data-slot="record-row"]');
        const tickets = page.getByRole("tablist");
        expect((await placeOf(tickets, "Recientes")).whole).toBe(true);
        for (const name of ["Historial", "Todos"]) {
          await reach(page, tickets, name, -200);
          await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
        }
        // Shorter counts and then longer ones move the tabs under a strip that stays as wide.
        const todos = tickets.getByRole("tab", { name: "Todos" });
        const all = await todos.innerText();
        await page.getByRole("textbox", { name: "Buscar" }).fill("INT-148");
        await expect.poll(() => todos.innerText(), { timeout: RENDER_TIMEOUT_MS }).toBe("Todos (1)");
        await expect.poll(async () => (await placeOf(tickets, "Todos")).whole, { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        // The short counts are drawn first: grown back within one frame, they would show the strip no change of size.
        await drawn(page);
        await page.getByRole("textbox", { name: "Buscar" }).fill("");
        await expect.poll(() => todos.innerText(), { timeout: RENDER_TIMEOUT_MS }).toBe(all);
        await expect.poll(async () => (await placeOf(tickets, "Todos")).whole, { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await reach(page, tickets, "Recientes", 200);

        await page.getByRole("button", { name: "Mostrar u ocultar menú" }).tap();
        await page.getByRole("navigation", { name: "Navegación principal" }).getByRole("button", { name: /^Métricas/ }).tap();
        const metrics = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Por reportero" }) });
        await metrics.waitFor();
        expect(await rendered(page)).toBe(true);
        // The menu's sheet lies over the row until it has slid away.
        await expect.poll(() => page.locator('[data-slot="sheet-overlay"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        expect((await placeOf(metrics, "Por reportero")).whole).toBe(true);
        for (const name of ["Por app", "Por semana", "Participación", "Precisión"]) await reach(page, metrics, name, -200);

        const precision = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Por campo" }) });
        expect((await placeOf(precision, "Por campo")).whole).toBe(true);
        for (const name of ["Por semana", "Correcciones"]) await reach(page, precision, name, -200);
        await reach(page, metrics, "Por reportero", 200);
      } finally {
        await context.close();
      }
    });
  });

  describe("the Intake tickets on a phone (#1070)", () => {
    /** What the page's read of the tickets meets: the demo's answer, a failure, nothing until this changes, or an answer with no tickets to give. */
    type Answer = "real" | "fail" | "hold" | "none";
    type IntakeWindow = Window & { __intake: { answer: Answer; given: IntakeView | null; over: Partial<IntakeView> } };

    /**
     * Stands between the page and the demo's answer, from before the first
     * read: the demo assigns `window.fetch` as it starts, so what is assigned
     * is wrapped. The first good answer is given again to every later read:
     * the demo counts its dates back from the moment it is asked, and the rows
     * are compared with one answer.
     */
    function betweenReads({ answer, over }: { answer: Answer; over: Partial<IntakeView> }): void {
      const state: IntakeWindow["__intake"] = { answer, given: null, over };
      (window as unknown as IntakeWindow).__intake = state;
      let kept: Response | null = null;
      const wrap = (fn: typeof window.fetch): typeof window.fetch =>
        (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), window.location.href);
          if (!/^\/api\/p\/[^/]+\/intake$/.test(pathname)) return fn(input, init);
          while (state.answer === "hold") await new Promise((next) => requestAnimationFrame(next));
          if (state.answer === "fail") return Response.json({ message: "the host is away" }, { status: 500 });
          if (kept === null) {
            state.given = { ...((await (await fn(input, init)).json()) as IntakeView), ...state.over };
            kept = Response.json(state.given);
          }
          if (state.answer === "none") return Response.json({ ...state.given, available: false, reason: "El tablero no responde.", tickets: [] });
          return kept.clone();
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

    const setAnswer = (page: Page, answer: Answer): Promise<void> =>
      page.evaluate((next) => {
        (window as unknown as IntakeWindow).__intake.answer = next;
      }, answer);

    /** Left and come back to, the page reads at once: its own poll is a minute away. */
    const readAgain = (page: Page): Promise<void> =>
      page.evaluate(() => {
        for (const state of ["hidden", "visible"]) {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
          document.dispatchEvent(new Event("visibilitychange"));
        }
      });

    /** Runs `check` on the Intake page as `screen` draws it; `first` is what its first read meets. */
    async function onIntake(
      screen: { width: number; height: number },
      check: (page: Page) => Promise<void>,
      // `over`: what the demo's answer never says.
      { first = "real", over = {} }: { first?: Answer; over?: Partial<IntakeView> } = {},
    ): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript(betweenReads, { answer: first, over });
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${INTAKE}`, { timeout: RENDER_TIMEOUT_MS });
        if (first !== "hold") {
          expect(await rendered(page)).toBe(true);
          await settled(page, screen.width);
        }
        await check(page);
      } finally {
        await context.close();
      }
    }

    const rowsOf = (page: Page): Locator => page.locator('[data-slot="record-row"]');
    const sheetOf = (page: Page): Locator => page.locator('[data-slot="sheet-content"]');
    const countOf = (rows: Locator, count: number): Promise<void> => expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);

    /** The tickets the page was answered with. */
    async function ticketsGiven(page: Page): Promise<IntakeTicketView[]> {
      const view = await page.evaluate(() => (window as unknown as IntakeWindow).__intake.given);
      expect(view, "the page read its tickets").not.toBeNull();
      return view!.tickets;
    }

    /** Opens Todos to its end; returns its tickets, in the order of its rows. */
    async function showAll(page: Page): Promise<IntakeTicketView[]> {
      const tickets = await ticketsGiven(page);
      await page.getByRole("tab", { name: /^Todos/ }).tap();
      await countOf(rowsOf(page), 15);
      await page.getByRole("button", { name: `Mostrar todos (${tickets.length})`, exact: true }).tap();
      await countOf(rowsOf(page), tickets.length);
      return tickets;
    }

    /** That all of `control` is on the screen as it is scrolled now. */
    async function onScreen(page: Page, control: Locator): Promise<void> {
      await control.waitFor();
      const { x, y, width, height } = await boxOf(control);
      const screen = page.viewportSize()!;
      expect([x >= 0, y >= 0, x + width <= screen.width, y + height <= screen.height], `${control} at ${x}, ${y}`).toEqual([true, true, true, true]);
    }

    it.each(SCREENS)("show the summary, state, number and date of every row at $width px", async (screen) => {
      await onIntake(screen, async (page) => {
        const tickets = await showAll(page);
        await settled(page, screen.width);
        const wanted = tickets.map((ticket) => ({
          summary: ticket.summary,
          state: intakeSignal(ticket).label,
          number: rowNumber(ticket),
          date: rowDate(ticket, "todos"),
          reporter: ticket.reporter,
        }));
        const problems = await rowsOf(page).evaluateAll((rows, expected) => {
          const bad: string[] = [];
          rows.forEach((row, at) => {
            const { summary, state, number, date, reporter } = expected[at]!;
            const report = (what: string): void => void bad.push(`${number}: ${what}`);
            const title = row.querySelector<HTMLElement>(".line-clamp-2")!;
            if (title.textContent !== summary) report(`the title is "${title.textContent}"`);
            const parts = [...title.parentElement!.nextElementSibling!.querySelectorAll<HTMLElement>("span:not([aria-hidden])")];
            /** The part that says `text`, the innermost; a dot before it is only for the eye. */
            const partOf = (text: string): HTMLElement | undefined => parts.filter((part) => (part.textContent ?? "").replace(/^· /, "") === text).at(-1);
            const shown: [string, HTMLElement | undefined][] = [["summary", title], ["state", partOf(state)], ["number", partOf(number)]];
            if (date !== null) shown.push(["date", partOf(date)]);
            for (const [what, part] of shown) {
              if (part === undefined) {
                report(`no ${what}`);
                continue;
              }
              const box = part.getBoundingClientRect();
              if (box.width === 0 || box.height === 0 || box.left < 0 || box.right > window.innerWidth) report(`the ${what} runs from ${box.left} to ${box.right}px`);
              if (part.scrollWidth > part.clientWidth) report(`the ${what} is cut to ${part.clientWidth} of ${part.scrollWidth}px`);
            }
            const cut = parts.filter((part) => part.scrollWidth > part.clientWidth && (part.textContent ?? "").replace(/^· /, "") !== reporter);
            for (const part of cut) report(`"${part.textContent}" is cut`);
            if (row.scrollWidth > row.clientWidth) report("scrolls sideways");
          });
          return bad;
        }, wanted);
        expect(problems, problems.join("\n")).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "the page scrolls sideways").toBe(0);
      });
    });

    it.each(SCREENS)("say everything about a ticket in its sheet at $width px, and give the focus back to its row", async (screen) => {
      await onIntake(screen, async (page) => {
        const tickets = await showAll(page);
        const linkless = (ticket: IntakeTicketView): boolean => trailEntries(ticket.trail).some(({ href }) => href === null);
        const longest = (of: IntakeTicketView[]): IntakeTicketView => [...of].sort((a, b) => b.trail.length - a.trail.length)[0]!;
        const cases = [
          longest(tickets.filter(linkless)),
          longest(tickets),
          // The summary a row cuts by most.
          [...tickets].sort((a, b) => b.summary.length - a.summary.length)[0]!,
          tickets.find(({ trail }) => trail.length === 0)!,
        ];
        expect(cases.map(({ trail }) => trail.length), "the demo still has these tickets").toEqual([3, 4, 3, 0]);
        for (const ticket of cases) {
          const row = rowsOf(page).nth(tickets.indexOf(ticket));
          await row.tap();
          const sheet = sheetOf(page);
          await sheet.getByRole("heading", { name: `Reporte ${rowNumber(ticket)}`, exact: true }).waitFor();
          await still(page);

          const stages = await sheet.locator('section[aria-label="Seguimiento"] li').evaluateAll((items) =>
            items.map((item) => {
              const link = item.querySelector("a");
              return { text: item.textContent ?? "", href: link?.getAttribute("href") ?? null, height: (link ?? item).getBoundingClientRect().height };
            }),
          );
          const entries = trailEntries(ticket.trail);
          expect(stages.map(({ href }) => href), ticket.key).toEqual(entries.map(({ href }) => href));
          for (const [at, { title, status, when, href }] of entries.entries()) {
            const stage = stages[at]!;
            for (const words of [title, status ?? "", when === "-" ? "" : when]) expect(stage.text, ticket.key).toContain(words);
            if (href !== null) expect(stage.height, `${ticket.key}: ${title}`).toBeGreaterThanOrEqual(44);
          }
          expect(await sheet.getByText("Seguimiento", { exact: true }).count(), ticket.key).toBe(entries.length === 0 ? 0 : 1);

          expect(await sheet.locator("p").allTextContents(), ticket.key).toContain(ticket.summary);
          const fields = await sheet.locator("dl > div").evaluateAll((all) => all.map((field) => ({ label: field.querySelector("dt")!.textContent!, value: field.querySelector("dd")!.textContent! })));
          expect(fields.map(({ label }) => label)).toEqual(["Tickets", ...ticketFields(ticket).map(({ label }) => label)]);
          expect(fields.slice(1), ticket.key).toEqual(ticketFields(ticket));
          const numbers = await sheet
            .locator("dl > div")
            .first()
            .locator("dd > span > *")
            .evaluateAll((all) => all.map((number) => ({ label: number.textContent!, href: number.getAttribute("href") })));
          expect(numbers, ticket.key).toEqual(ticketNumbers(ticket));

          const open = sheet.getByRole("link", { name: "Abrir ticket" });
          await onScreen(page, open);
          expect(await open.getAttribute("href")).toBe(ticket.url);

          await sheet.getByRole("button", { name: "Cerrar", exact: true }).tap();
          await sheet.waitFor({ state: "detached" });
          await expect.poll(() => row.evaluate((element) => element === document.activeElement), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        }
      });
    });

    it.each(SCREENS)("say when a search finds none at $width px, and one tap brings them back", async (screen) => {
      await onIntake(screen, async (page) => {
        const search = page.getByRole("textbox", { name: "Buscar" });
        await search.fill("nadie reportó esto");
        await onScreen(page, page.getByText("Ningún ticket coincide.", { exact: true }));
        const clear = page.getByRole("button", { name: "Limpiar búsqueda y filtros", exact: true });
        await onScreen(page, clear);
        expect(await rowsOf(page).count()).toBe(0);
        await clear.tap();
        await countOf(rowsOf(page), 15);
        expect(await search.inputValue()).toBe("");
      });
    });

    it("hold the place of the rows while the first read is out", async () => {
      await onIntake(SCREENS[0], async (page) => {
        const places = page.locator("[data-placeholder-row]");
        await countOf(places, 8);
        expect(await rowsOf(page).count()).toBe(0);
        await setAnswer(page, "real");
        await rowsOf(page).first().waitFor();
        expect(await places.count()).toBe(0);
      }, { first: "hold" });
    });

    it("offer another try when the first read fails", async () => {
      await onIntake(SCREENS[0], async (page) => {
        const again = page.getByRole("button", { name: "Reintentar", exact: true });
        await onScreen(page, again);
        await page.getByText("No se pudieron cargar los tickets").waitFor();
        expect(await rowsOf(page).count()).toBe(0);
        await setAnswer(page, "real");
        await again.tap();
        await rowsOf(page).first().waitFor();
        expect(await again.count()).toBe(0);
      }, { first: "fail" });
    });

    it("keep the rows when a refresh fails, and say so", async () => {
      await onIntake(SCREENS[0], async (page) => {
        const titles = (): Promise<string[]> => rowsOf(page).locator(".line-clamp-2").allTextContents();
        const before = await titles();
        expect(before.length).toBeGreaterThan(0);
        await setAnswer(page, "fail");
        await readAgain(page);
        await page.getByText(/^No se pudo actualizar/).waitFor();
        expect(await titles()).toEqual(before);
      });
    });

    it.each(SCREENS)("scroll with the page under a header that stays, at $width px", async (screen) => {
      await onIntake(screen, async (page) => {
        await showAll(page);
        await rowsOf(page).last().evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
        const seen = await page.evaluate(() => ({
          scrolled: window.scrollY,
          header: document.querySelector("[data-frame-header]")!.getBoundingClientRect().top,
          // Up and down only: the row of tabs scrolls sideways by itself.
          boxes: [...document.querySelectorAll("#root *")]
            .filter((box) => ["auto", "scroll", "hidden"].includes(getComputedStyle(box).overflowY) && box.scrollTop > 0)
            .map((box) => box.className),
        }));
        expect(seen.scrolled).toBeGreaterThan(screen.height);
        expect(seen.header).toBe(0);
        expect(seen.boxes).toEqual([]);
        // Drawn over the rows, and not only placed there.
        expect(await page.evaluate(() => document.elementFromPoint(window.innerWidth / 2, 10)?.closest("[data-frame-header]") !== null)).toBe(true);
      });
    });

    it("say under the count that the clerk's tickets are a trial", async () => {
      await onIntake(SCREENS[1], async (page) => {
        await onScreen(page, page.getByText("modo quiet: tickets reales en el tablero de intake, sin avisos en Slack", { exact: true }));
      }, { over: { mode: "quiet" } });
    });

    it("come back with a sheet that the browser's Forward opens again from Métricas", async () => {
      await onIntake(SCREENS[0], async (page) => {
        await rowsOf(page).first().tap();
        await sheetOf(page).waitFor();
        await still(page);
        await sheetOf(page).getByRole("button", { name: "Cerrar", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Mostrar u ocultar menú" }).tap();
        await page.getByRole("navigation", { name: "Navegación principal" }).getByRole("button", { name: /^Métricas/ }).tap();
        await page.getByRole("heading", { level: 1, name: "Métricas", exact: true }).waitFor();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: "detached" });
        await page.evaluate(() => history.forward());
        await page.locator("[data-detail-sheet]").waitFor();
        await page.locator("[data-detail-sheet]").getByRole("button", { name: "Cerrar", exact: true }).tap();
        await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
        await rowsOf(page).first().waitFor();
      });
    });

    const filterButton = (page: Page): Locator => page.locator('[data-slot="filter-button"]');
    const choice = (page: Page, group: string, name: string): Locator => sheetOf(page).getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true });
    const keysOf = (page: Page): Promise<string[]> => rowsOf(page).evaluateAll((rows) => rows.map((row) => (row.closest("[data-record]") ?? row.querySelector("[data-record]"))!.getAttribute("data-record")!.replace("intake-tickets:", "")));
    /** The first rows a list of `tickets` shows. */
    const firstRows = (page: Page, tickets: readonly IntakeTicketView[], what: string): Promise<void> =>
      expect.poll(() => keysOf(page), { timeout: RENDER_TIMEOUT_MS, message: what }).toEqual(tickets.slice(0, 15).map(({ key }) => key));

    async function openFilters(page: Page): Promise<void> {
      await filterButton(page).tap();
      await sheetOf(page).getByRole("heading", { name: "Filtros", exact: true }).waitFor();
      await still(page);
    }

    /** Closes the filter sheet with its own button, which says how many tickets are left. */
    async function showTickets(page: Page, count: number): Promise<void> {
      await sheetOf(page).getByRole("button", { name: `Ver ${ticketCount(count)}`, exact: true }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    it("have only the search and Filtros over the tabs, and 6 whole reports on the first screen", async () => {
      await onIntake(SCREENS[0], async (page) => {
        const controls = await page.evaluate(() => {
          const tabs = document.querySelector('[role="tablist"]')!;
          return [...document.querySelectorAll<HTMLElement>("[data-page-body] :is(input, button, select, a)")]
            .filter((control) => control.getClientRects().length > 0 && (control.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
            .map((control) => control.getAttribute("placeholder") ?? control.innerText.trim());
        });
        expect(controls).toEqual(["Buscar número, resumen o persona", "Filtros"]);
        // What the demo's own bar covers is no part of a phone, so the screen's edge is the measure.
        const whole = await rowsOf(page).evaluateAll((rows) => rows.filter((row) => row.getBoundingClientRect().bottom <= window.innerHeight).length);
        expect(whole).toBeGreaterThanOrEqual(6);
      });
    });

    it.each(SCREENS)("are filtered in one sheet as the desktop filters them, at $width px", async (screen) => {
      await onIntake(screen, async (page) => {
        const tickets = await ticketsGiven(page);
        const options = filterOptions(tickets);
        await page.getByRole("tab", { name: /^Todos/ }).tap();
        expect(await filterButton(page).innerText(), "nothing is on").toBe("Filtros");
        await openFilters(page);
        for (const { field, label } of FILTER_FIELDS) {
          const words = await sheetOf(page).getByRole("radiogroup", { name: label, exact: true }).getByRole("radio").allInnerTexts();
          expect(words.map((text) => text.trim()), label).toEqual(["Todos", ...options[field].map((value) => optionLabel(field, value))]);
          for (const value of options[field]) {
            await choice(page, label, optionLabel(field, value)).tap();
            const left = applyFilters(tickets, { ...NO_FILTERS, [field]: value });
            await sheetOf(page).getByRole("button", { name: `Ver ${ticketCount(left.length)}`, exact: true }).waitFor();
            await firstRows(page, left, `${label}: ${value}`);
            const counts = await page.locator('[role="tab"]').allInnerTexts();
            expect(counts.map((text) => text.trim()), `${label}: ${value}`).toEqual(TICKET_TABS.map(({ id, title }) => `${title} (${ticketsOf(id, left).length})`));
          }
          await choice(page, label, "Todos").tap();
        }

        const one = tickets.find(({ assignee }) => assignee !== null)!;
        const both = { ...NO_FILTERS, status: one.status, assignee: one.assignee! };
        await choice(page, "Estado", optionLabel("status", both.status)).tap();
        await choice(page, "Asignado a", optionLabel("assignee", both.assignee)).tap();
        // A sort is no filter: it is not counted.
        await choice(page, "Ordenar por", "Resumen").tap();
        const left = applyFilters(tickets, both);
        await showTickets(page, left.length);
        expect((await filterButton(page).innerText()).replace(/\s+/g, " ").trim()).toBe("Filtros 2");
        expect(await filterButton(page).getAttribute("aria-label")).toBe("Filtros, 2 activos");
      });
    });

    it("are sorted by every column of the desktop, both ways", async () => {
      let headings: string[] = [];
      await onIntake({ width: 1280, height: 900 }, async (page) => {
        headings = (await page.getByRole("columnheader").getByRole("button").allInnerTexts()).map((text) => text.trim());
      });
      // One choice for the two columns that sort by the same instant.
      expect(TICKET_SORTS.flatMap(({ label }) => (label === "Fecha y hora" ? ["Fecha", "Hora"] : [label]))).toEqual(headings);
      await onIntake(SCREENS[1], async (page) => {
        const tickets = await ticketsGiven(page);
        await page.getByRole("tab", { name: /^Todos/ }).tap();
        await openFilters(page);
        const offered = await sheetOf(page).getByRole("radiogroup", { name: "Ordenar por", exact: true }).getByRole("radio").allInnerTexts();
        expect(offered.map((text) => text.trim())).toEqual(TICKET_SORT_CHOICES.map(({ label }) => label));
        const direction = sheetOf(page).getByRole("radiogroup", { name: "Dirección", exact: true });
        expect(await direction.count(), "the board's order has no direction").toBe(0);
        for (const { by, label } of TICKET_SORTS) {
          await choice(page, "Ordenar por", label).tap();
          for (const [way, words] of [["asc", "Ascendente"], ["desc", "Descendente"]] as const) {
            await choice(page, "Dirección", words).tap();
            await firstRows(page, sortTickets(tickets, { by, direction: way }), `${label}, ${words}`);
          }
        }
        await choice(page, "Ordenar por", "Orden del tablero").tap();
        await firstRows(page, tickets, "the board's order");
      });
    });

    it("keep the filters and the sort over a change of tab, and the search and the sort over Limpiar filtros", async () => {
      await onIntake(SCREENS[0], async (page) => {
        const tickets = await ticketsGiven(page);
        const sort = { by: "summary", direction: "desc" } as const;
        const app = filterOptions(tickets).app[0]!;
        await openFilters(page);
        await choice(page, "App", optionLabel("app", app)).tap();
        await choice(page, "Ordenar por", "Resumen").tap();
        await choice(page, "Dirección", "Descendente").tap();
        const filtered = applyFilters(tickets, { ...NO_FILTERS, app });
        await showTickets(page, ticketsOf("recientes", filtered).length);
        await page.getByRole("tab", { name: /^Historial/ }).tap();
        await firstRows(page, ticketsOf("historial", sortTickets(filtered, sort)), "Historial");

        await page.getByRole("textbox", { name: "Buscar" }).fill("INT-1");
        await openFilters(page);
        await sheetOf(page).getByRole("button", { name: "Limpiar filtros", exact: true }).tap();
        const found = applyFilters(tickets, { ...NO_FILTERS, text: "INT-1" });
        expect(found.length, "the search still tells some from the rest").toBeLessThan(tickets.length);
        await showTickets(page, found.length);
        expect(await page.getByRole("textbox", { name: "Buscar" }).inputValue()).toBe("INT-1");
        expect((await filterButton(page).innerText()).trim()).toBe("Filtros");
        await firstRows(page, sortTickets(found, sort), "the search and the sort stay");
      });
    });

    it("go back to the top after a pick or a change of tab, and stay where they were after none", async () => {
      // As far as leaves the button clear of the header, or the tap itself would scroll the page.
      const DOWN = 20;
      await onIntake(SCREENS[0], async (page) => {
        const scrolled = (): Promise<number> => page.evaluate(() => window.scrollY);
        const down = async (): Promise<void> => {
          await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), DOWN);
          await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(DOWN);
        };
        const tickets = await ticketsGiven(page);
        await page.getByRole("tab", { name: /^Todos/ }).tap();
        await rowsOf(page).nth(14).waitFor();
        await down();
        await openFilters(page);
        await showTickets(page, tickets.length);
        await drawn(page);
        expect(await scrolled()).toBe(DOWN);
        await openFilters(page);
        await choice(page, "Ordenar por", "Fecha y hora").tap();
        await showTickets(page, tickets.length);
        await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await drawn(page);
        expect(await scrolled(), "closing puts back no earlier place").toBe(0);
        await down();
        await page.getByRole("tab", { name: /^Historial/ }).tap();
        await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await down();
        // Typed, not filled: a key that leaves the box in sight moves no page by itself.
        await page.getByRole("textbox", { name: "Buscar" }).evaluate((box) => (box as HTMLElement).focus({ preventScroll: true }));
        await page.keyboard.type("a");
        await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(0);
      });
    });

    it.each(["a wider screen", "a read with no tickets"])("close the filter sheet for good when %s takes it away", async (why) => {
      await onIntake(SCREENS[0], async (page) => {
        await openFilters(page);
        if (why === "a wider screen") await page.setViewportSize({ width: 900, height: 420 });
        else {
          await setAnswer(page, "none");
          await readAgain(page);
          await page.getByText("El tablero no responde.").waitFor();
        }
        const inHistory = (): Promise<boolean> => page.evaluate(() => JSON.stringify(history.state).includes("intake-filters"));
        await expect.poll(inHistory, { timeout: RENDER_TIMEOUT_MS }).toBe(false);
        await page.setViewportSize(SCREENS[0]);
        await setAnswer(page, "real");
        await readAgain(page);
        await rowsOf(page).first().waitFor();
        await drawn(page);
        expect(await sheetOf(page).count(), "it does not come back by itself").toBe(0);
      });
    });

    it("come back with the filter sheet that the browser's Forward opens again from Métricas", async () => {
      await onIntake(SCREENS[0], async (page) => {
        await openFilters(page);
        await sheetOf(page).getByRole("button", { name: "Cerrar", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Mostrar u ocultar menú" }).tap();
        await page.getByRole("navigation", { name: "Navegación principal" }).getByRole("button", { name: /^Métricas/ }).tap();
        await page.getByRole("heading", { level: 1, name: "Métricas", exact: true }).waitFor();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: "detached" });
        await page.evaluate(() => history.forward());
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.getByRole("button", { name: /^Ver \d+ tickets$/ }).tap();
        await sheet.waitFor({ state: "detached" });
        await rowsOf(page).first().waitFor();
      });
    });

    it("are a table on a wide screen", async () => {
      await onIntake({ width: 1280, height: 900 }, async (page) => {
        await page.getByRole("table").getByRole("button", { name: /^Leer resumen completo/ }).first().waitFor();
        expect(await rowsOf(page).count()).toBe(0);
      });
    });
  });

  describe("the Intake metrics on a phone (#1072)", () => {
    /** What each route of the section answers with. A login or a logout that goes through changes the session, as the server's does. */
    interface Answers {
      session: "local" | "unlocked" | "locked" | "unconfigured" | "fail";
      metrics: "real" | "fail" | "refused" | "none" | "hold";
      login: "ok" | "wrong" | "limited";
      logout: "ok" | "fail";
      /** The numbers were computed days ago. */
      old: boolean;
    }
    type MetricsWindow = Window & { __metrics: Answers & { given: IntakeMetricsView | null } };

    const NO_DATA = "El registro no responde.";
    /** What the machine's own dashboard answers. */
    const OPEN: Answers = { session: "local", metrics: "real", login: "ok", logout: "ok", old: false };

    /**
     * Stands between the page and the demo, as the tickets' `betweenReads`
     * does: the demo has no password, so it never locks. The first good
     * numbers are given again to every later read.
     */
    function betweenAnswers({ answers, reason }: { answers: Answers; reason: string }): void {
      const state: MetricsWindow["__metrics"] = { ...answers, given: null };
      (window as unknown as MetricsWindow).__metrics = state;
      const refuse = (status: number, error: string, headers?: HeadersInit): Response => Response.json({ error, message: "the host says no" }, { status, headers });
      const answerOf = async (route: string, real: () => Promise<Response>): Promise<Response> => {
        if (route === "session") return state.session === "fail" ? refuse(500, "Broken") : Response.json({ access: state.session });
        if (route === "login") {
          if (state.login === "wrong") return refuse(401, "WrongPassword");
          if (state.login === "limited") return refuse(429, "RateLimited", { "retry-after": "47" });
          state.session = "unlocked";
          return Response.json({ ok: true });
        }
        if (route === "logout") {
          if (state.logout === "fail") return refuse(500, "Broken");
          state.session = "locked";
          return Response.json({ ok: true });
        }
        while (state.metrics === "hold") await new Promise((next) => requestAnimationFrame(next));
        if (state.metrics === "fail") return refuse(500, "Broken");
        if (state.metrics === "refused") return refuse(403, "MetricsLocked");
        // Computed now: the demo's few minutes ago are yesterday just after midnight, and the page then says the date too.
        state.given ??= { ...((await (await real()).json()) as IntakeMetricsView), generatedAt: new Date(Date.now() - (state.old ? 3 * 86_400_000 : 0)).toISOString() };
        return Response.json(state.metrics === "none" ? { ...state.given, available: false, reason } : state.given);
      };
      const wrap = (fn: typeof window.fetch): typeof window.fetch =>
        (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), window.location.href);
          const route = /^\/api\/(?:p\/[^/]+\/)?intake\/(session|metrics|login|logout)$/.exec(pathname)?.[1];
          return route === undefined ? fn(input, init) : answerOf(route, () => fn(input, init));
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

    const setAnswers = (page: Page, next: Partial<Answers>): Promise<void> =>
      page.evaluate((over) => {
        Object.assign((window as unknown as MetricsWindow).__metrics, over);
      }, next);

    /** Left and come back to, the page reads at once: its own poll is a minute away. */
    const readAgain = (page: Page): Promise<void> =>
      page.evaluate(() => {
        for (const state of ["hidden", "visible"]) {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
          document.dispatchEvent(new Event("visibilitychange"));
        }
      });

    /** Runs `check` on Métricas as `screen` draws it. */
    async function onMetrics(screen: { width: number; height: number }, check: (page: Page) => Promise<void>, answers: Partial<Answers> = {}): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript(betweenAnswers, { answers: { ...OPEN, ...answers }, reason: NO_DATA });
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${INTAKE}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        // The demo's own bar covers the foot of the screen; no phone has it.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await openMetrics(page);
        if (answers.metrics !== "hold") {
          expect(await rendered(page)).toBe(true);
          await settled(page, screen.width);
        }
        await check(page);
      } finally {
        await context.close();
      }
    }

    /** Every table of the section, and the tabs that lead to it. */
    const LISTS: readonly { list: MetricsListId; tabs: readonly string[] }[] = [
      { list: "reporter", tabs: ["Por reportero"] },
      { list: "app", tabs: ["Por app"] },
      { list: "week", tabs: ["Por semana"] },
      { list: "participation", tabs: ["Participación"] },
      { list: "precision-field", tabs: ["Precisión", "Por campo"] },
      { list: "precision-week", tabs: ["Precisión", "Por semana"] },
      { list: "corrections", tabs: ["Precisión", "Correcciones"] },
    ];

    async function goTo(page: Page, tabs: readonly string[]): Promise<void> {
      for (const [level, name] of tabs.entries()) {
        // "Por semana" is in both rows of tabs, so each row is found by its first.
        const row = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: ["Por reportero", "Por campo"][level]! }) });
        const tab = row.getByRole("tab", { name });
        await tab.tap();
        await expect.poll(() => tab.getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
      }
    }

    // The tickets stay mounted behind this section, with rows of their own.
    const rowsOf = (page: Page): Locator => page.locator('[data-record^="intake-metrics:"]');
    const sheetOf = (page: Page): Locator => page.locator('[data-slot="sheet-content"]');
    const countOf = (rows: Locator, count: number): Promise<void> => expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);

    async function givenTo(page: Page): Promise<IntakeMetricsView> {
      const view = await page.evaluate(() => (window as unknown as MetricsWindow).__metrics.given);
      expect(view, "the page read its numbers").not.toBeNull();
      return view!;
    }

    /** The first rows a list of `records` shows, in this order. */
    const firstRows = (page: Page, list: MetricsListId, records: readonly MetricsRecord[], what: string): Promise<void> =>
      expect
        .poll(() => rowsOf(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record"))), { timeout: RENDER_TIMEOUT_MS, message: `${list}: ${what}` })
        .toEqual(records.slice(0, 15).map(({ key }) => `intake-metrics:${list}:${key}`));

    async function openRow(page: Page): Promise<void> {
      await rowsOf(page).first().tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    async function closeSheet(page: Page, button = "Cerrar"): Promise<void> {
      await sheetOf(page).getByRole("button", { name: button, exact: true }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    /** That all of `part` is on the screen as it is scrolled now. */
    async function onScreen(page: Page, part: Locator): Promise<void> {
      await part.waitFor();
      const { x, y, width, height } = await boxOf(part);
      const screen = page.viewportSize()!;
      expect([x >= 0, y >= 0, x + width <= screen.width, y + height <= screen.height], `${part} at ${x}, ${y}`).toEqual([true, true, true, true]);
    }

    /** What scrolls sideways, but for a row of tabs. Handed to `page.evaluate`. */
    function sideways(): string[] {
      const root = document.scrollingElement!;
      const boxes = [...document.querySelectorAll<HTMLElement>("body *")].filter(
        (box) => box.checkVisibility() && !box.matches('[role="tablist"]') && box.scrollWidth > box.clientWidth && ["auto", "scroll"].includes(getComputedStyle(box).overflowX),
      );
      return [...(root.scrollWidth > root.clientWidth ? ["the page"] : []), ...boxes.map((box) => `${box.tagName} ${box.className}`)];
    }

    let headings: Map<MetricsListId, { all: string[]; sortable: string[] }> | null = null;
    /** The headings of the desktop's tables, and which of them sort; read once. */
    async function desktopHeadings(): Promise<Map<MetricsListId, { all: string[]; sortable: string[] }>> {
      if (headings !== null) return headings;
      const read = new Map<MetricsListId, { all: string[]; sortable: string[] }>();
      await onMetrics({ width: 1280, height: 900 }, async (page) => {
        const trimmed = async (texts: Locator): Promise<string[]> => (await texts.allInnerTexts()).map((text) => text.trim());
        for (const { list, tabs } of LISTS) {
          await goTo(page, tabs);
          const heads = page.getByRole("columnheader");
          read.set(list, { all: await trimmed(heads), sortable: await trimmed(heads.getByRole("button")) });
        }
      });
      headings = read;
      return read;
    }

    it.each(SCREENS)("say every row of every table at $width px, and nothing scrolls sideways", async (screen) => {
      await onMetrics(screen, async (page) => {
        const view = await givenTo(page);
        const problems: string[] = [];
        for (const { list, tabs } of LISTS) {
          await goTo(page, tabs);
          const records = metricsRecords(list, view);
          await countOf(rowsOf(page), Math.min(records.length, 15));
          if (records.length > 15) await page.getByRole("button", { name: `Mostrar todos (${records.length})`, exact: true }).tap();
          await countOf(rowsOf(page), records.length);
          await settled(page, screen.width);
          const shown = await rowsOf(page).evaluateAll((rows) =>
            rows.map((row) => {
              const title = row.querySelector<HTMLElement>(".line-clamp-2")!;
              const facts = title.parentElement!.nextElementSibling!;
              return {
                title: title.textContent,
                facts: facts.textContent!.replace(/\s+/g, " ").trim(),
                cut: [title, ...facts.querySelectorAll<HTMLElement>("span")].filter((part) => part.scrollWidth > part.clientWidth || (part === title && part.scrollHeight > part.clientHeight)).map((part) => part.textContent),
              };
            }),
          );
          expect(shown.map(({ title, facts }) => ({ title, facts })), list).toEqual(records.map(({ title, facts }) => ({ title, facts: facts.join(" · ") })));
          for (const [at, { title, cut }] of shown.entries()) {
            // Only a correction's change may be cut, so that who and when stay.
            const wrong = cut.filter((text) => list !== "corrections" || text !== records[at]!.facts[0]);
            if (wrong.length > 0) problems.push(`${list}, ${title}: cut: ${wrong.join(", ")}`);
          }
          expect(await page.locator("table").count(), list).toBe(0);
          const audit = async (what: string): Promise<void> => {
            problems.push(...(await page.evaluate(sideways)).map((box) => `${what} scrolls sideways: ${box}`));
            for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${what}: ${rule}: ${element} (${detail})`);
          };
          await audit(list);
          await openRow(page);
          await audit(`${list}, a row's sheet`);
          await still(page);
          await closeSheet(page);
        }
        expect(problems, problems.join("\n")).toEqual([]);
      });
    });

    it("show every column of the desktop's table in a row's sheet", async () => {
      const desktop = await desktopHeadings();
      await onMetrics(SCREENS[1], async (page) => {
        const view = await givenTo(page);
        for (const { list, tabs } of LISTS) {
          await goTo(page, tabs);
          const record = metricsRecords(list, view)[0]!;
          await firstRows(page, list, metricsRecords(list, view), "the order given");
          await openRow(page);
          await sheetOf(page).getByRole("heading", { name: record.title, exact: true }).waitFor();
          const fields = await sheetOf(page).locator("dl > div").evaluateAll((all) =>
            all.map((field) => {
              const value = field.querySelector("dd")!;
              const items = [...value.querySelectorAll("li")].map((item) => item.textContent!);
              return { label: field.querySelector("dt")!.textContent!, value: items.length > 0 ? items : value.textContent! };
            }),
          );
          expect(fields.map(({ label }) => label), list).toEqual(desktop.get(list)!.all);
          expect(fields, list).toEqual(record.fields);
          await closeSheet(page);
        }
      });
    });

    it("are sorted by every column the desktop sorts by, both ways, each table by its own", async () => {
      const desktop = await desktopHeadings();
      await onMetrics(SCREENS[1], async (page) => {
        const view = await givenTo(page);
        const pick = (group: string, name: string): Promise<void> => sheetOf(page).getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name, exact: true }).tap();
        const openSort = async (): Promise<void> => {
          await page.getByRole("button", { name: "Ordenar", exact: true }).tap();
          await sheetOf(page).getByRole("heading", { name: "Ordenar", exact: true }).waitFor();
          await still(page);
        };
        const left = new Map<MetricsListId, MetricsSort>();
        for (const { list, tabs } of LISTS) {
          await goTo(page, tabs);
          const records = metricsRecords(list, view);
          await firstRows(page, list, records, "the order given");
          await openSort();
          const offered = await sheetOf(page).getByRole("radiogroup", { name: "Ordenar por", exact: true }).getByRole("radio").allInnerTexts();
          expect(offered.map((text) => text.trim()), list).toEqual(["Orden inicial", ...desktop.get(list)!.sortable]);
          for (const { by, label } of metricsSorts(list)) {
            await pick("Ordenar por", label);
            for (const [direction, words] of [["asc", "Ascendente"], ["desc", "Descendente"]] as const) {
              await pick("Dirección", words);
              await firstRows(page, list, sortRecords(records, { by, direction }), `${label}, ${words}`);
              left.set(list, { by, direction });
            }
          }
          await closeSheet(page, "Listo");
        }
        for (const { list, tabs } of LISTS) {
          await goTo(page, tabs);
          const sort = left.get(list)!;
          await page.getByText(sortLabel(list, sort), { exact: true }).waitFor();
          await firstRows(page, list, sortRecords(metricsRecords(list, view), sort), "kept over a change of tab");
        }

        // On the corrections, the one list longer than the screen. As far as leaves the button clear of the header.
        const scrolled = (): Promise<number> => page.evaluate(() => window.scrollY);
        await page.evaluate(() => window.scrollTo({ top: 20, behavior: "instant" }));
        await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(20);
        await openSort();
        await pick("Ordenar por", "Orden inicial");
        await closeSheet(page, "Listo");
        await expect.poll(scrolled, { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await firstRows(page, "corrections", metricsRecords("corrections", view), "the order given again");
      });
    });

    const passwordOf = (page: Page): Locator => page.getByLabel("Contraseña", { exact: true });
    const enterOf = (page: Page): Locator => page.getByRole("button", { name: "Entrar", exact: true });

    // About what an open keyboard leaves of each phone.
    it.each([{ width: 390, height: 500 }, { width: 360, height: 420 }])("ask for the password over a keyboard, at $width by $height px", async (screen) => {
      await onMetrics(screen, async (page) => {
        const field = passwordOf(page);
        expect((await boxOf(field)).y, "the form is at the top").toBeLessThan(180);
        await field.fill("no es esta");
        await enterOf(page).tap();
        const error = page.getByRole("alert").filter({ hasText: "Contraseña incorrecta. Inténtalo de nuevo." });
        await error.waitFor();
        await settled(page, screen.width);
        for (const part of [field, error, enterOf(page)]) await onScreen(page, part);
        const scrolled = await page.evaluate(() => [window.scrollY, ...[...document.querySelectorAll("#root *")].map((box) => box.scrollTop)].filter((top) => top > 0));
        expect(scrolled, "nothing had to scroll").toEqual([]);
        for (const control of [field, enterOf(page)]) expect((await boxOf(control)).height).toBeGreaterThanOrEqual(44);
        const box = await boxOf(field);
        const under = (await boxOf(error)).y - (box.y + box.height);
        expect(under).toBeGreaterThanOrEqual(0);
        expect(under).toBeLessThan(24);

        await setAnswers(page, { login: "ok" });
        await field.fill("esta sí");
        await enterOf(page).tap();
        await rowsOf(page).first().waitFor();
        expect(await field.count()).toBe(0);
      }, { session: "locked", login: "wrong" });
    });

    const MESSAGES: readonly { what: string; answers: Partial<Answers>; check: (page: Page) => Promise<void> }[] = [
      { what: "no password is set up", answers: { session: "unconfigured" }, check: async (page) => {
        for (const text of ["Métricas no disponibles", "Pídele al operador que configure la contraseña."]) await onScreen(page, page.getByText(text, { exact: true }));
      } },
      { what: "the session cannot be read", answers: { session: "fail" }, check: async (page) => {
        for (const text of ["No se pudo consultar el acceso", "the host says no"]) await onScreen(page, page.getByText(text, { exact: true }));
      } },
      {
        what: "there were too many tries",
        answers: { session: "locked", login: "limited" },
        check: async (page) => {
          await passwordOf(page).fill("otra más");
          await enterOf(page).tap();
          await onScreen(page, page.getByText("Demasiados intentos. Espera antes de volver a intentarlo.", { exact: true }));
          const wait = page.getByRole("button", { name: /^Espera 0:\d\d$/ });
          await onScreen(page, wait);
          expect(await wait.isDisabled()).toBe(true);
        },
      },
      {
        what: "the logout fails",
        answers: { session: "unlocked", logout: "fail" },
        check: async (page) => {
          await page.getByRole("button", { name: "Cerrar sesión", exact: true }).tap();
          await onScreen(page, page.getByRole("alert").filter({ hasText: LOGOUT_PROBLEM }));
          expect(await rowsOf(page).count(), "the session is still open").toBeGreaterThan(0);
        },
      },
      {
        what: "there are no numbers",
        answers: { metrics: "none" },
        check: async (page) => {
          for (const text of ["Sin métricas", NO_DATA]) await onScreen(page, page.getByText(text, { exact: true }));
        },
      },
      {
        what: "the first read fails, and offer another try",
        answers: { metrics: "fail" },
        check: async (page) => {
          await onScreen(page, page.getByText("No se pudieron cargar las métricas", { exact: true }));
          const again = page.getByRole("button", { name: "Reintentar", exact: true });
          await onScreen(page, again);
          expect(await rowsOf(page).count()).toBe(0);
          await setAnswers(page, { metrics: "real" });
          await again.tap();
          await rowsOf(page).first().waitFor();
          expect(await again.count()).toBe(0);
        },
      },
      {
        what: "the first read is out, with a place for each row",
        answers: { metrics: "hold" },
        check: async (page) => {
          const places = page.locator("[data-placeholder-row]:visible");
          await countOf(places, 8);
          await setAnswers(page, { metrics: "real" });
          await rowsOf(page).first().waitFor();
          expect(await places.count()).toBe(0);
        },
      },
    ];
    it.each(MESSAGES)("say when $what", async ({ answers, check }) => {
      await onMetrics(SCREENS[0], check, answers);
    });

    it("go with the open sheet when a read is refused, and the sheet does not come back by itself", async () => {
      await onMetrics(SCREENS[0], async (page) => {
        const inHistory = (): Promise<boolean> => page.evaluate(() => JSON.stringify(history.state).includes("intake-metrics"));
        await openRow(page);
        expect(await inHistory()).toBe(true);
        await setAnswers(page, { metrics: "refused" });
        await readAgain(page);
        await page.getByText("No se pudieron cargar las métricas", { exact: true }).waitFor();
        await sheetOf(page).waitFor({ state: "detached" });
        await expect.poll(inHistory, { timeout: RENDER_TIMEOUT_MS }).toBe(false);
        expect(await rowsOf(page).count()).toBe(0);
        expect(await page.getByRole("tab").count(), "no table is left").toBe(0);
        expect(await page.getByText(/Calculadas|Incluye|omitidas/).count(), "no number is left").toBe(0);

        // The last good numbers are still in the page: a try that fails for another reason must not draw them, here or on the way back from Tickets.
        await setAnswers(page, { metrics: "fail" });
        const again = page.getByRole("button", { name: "Reintentar", exact: true });
        await again.tap();
        await page.getByRole("button", { name: "Reintentando…", exact: true }).waitFor({ state: "detached" });
        await again.waitFor();
        await drawn(page);
        expect(await rowsOf(page).count(), "after another failure").toBe(0);
        await goToSection(page, /^Tickets/);
        await openMetrics(page);
        await again.waitFor();
        expect(await rowsOf(page).count(), "after Tickets").toBe(0);

        await setAnswers(page, { metrics: "real" });
        await readAgain(page);
        await rowsOf(page).first().waitFor();
        await drawn(page);
        expect(await sheetOf(page).count(), "it does not come back by itself").toBe(0);
      });
    });

    it("say the day of older numbers on the same line, on the narrowest screen", async () => {
      await onMetrics(SCREENS[1], async (page) => {
        const said = page.getByText(/^Sesión abierta · Calculadas \d\d-\d\d$/);
        await said.waitFor();
        expect((await boxOf(said)).height).toBeLessThan(24);
      }, { session: "unlocked", old: true });
    });

    it("keep the table and its order when the phone is turned and back", async () => {
      await onMetrics(SCREENS[0], async (page) => {
        await goTo(page, ["Precisión", "Correcciones"]);
        await page.getByRole("button", { name: "Ordenar", exact: true }).tap();
        await sheetOf(page).getByRole("radio", { name: "Campo", exact: true }).tap();
        await closeSheet(page, "Listo");
        await page.setViewportSize({ width: 844, height: 390 });
        await page.getByRole("table").getByRole("columnheader", { name: "Quién" }).waitFor();
        await page.setViewportSize(SCREENS[0]);
        await page.getByText("Campo, ascendente", { exact: true }).waitFor();
        await firstRows(page, "corrections", sortRecords(metricsRecords("corrections", await givenTo(page)), { by: "field", direction: "asc" }), "after turning");
      });
    });

    it.each(SCREENS)("say on one line that the session is open, since when the numbers are and the way out, at $width px", async (screen) => {
      await onMetrics(screen, async (page) => {
        const said = page.getByText(/^Sesión abierta · Calculadas \d\d:\d\d$/);
        const out = page.getByRole("button", { name: "Cerrar sesión", exact: true });
        for (const part of [said, out]) await onScreen(page, part);
        const [words, button] = [await boxOf(said), await boxOf(out)];
        expect(words.height, `one line of text, ${Math.round(words.width)}px wide`).toBeLessThan(24);
        expect(Math.abs(words.y + words.height / 2 - (button.y + button.height / 2))).toBeLessThanOrEqual(4);
        expect(button.height).toBeGreaterThanOrEqual(44);
        await out.tap();
        await passwordOf(page).waitFor();
        expect(await rowsOf(page).count()).toBe(0);
      }, { session: "unlocked" });
    });

    it("keep what the numbers leave out in one closed fold", async () => {
      await onMetrics(SCREENS[1], async (page) => {
        const fold = page.getByRole("button", { name: "Incluye 20 reportes de prueba 3 líneas omitidas" });
        const { lines } = metricsNotes(await givenTo(page))!;
        expect(lines).toHaveLength(2);
        expect(await fold.getAttribute("aria-expanded")).toBe("false");
        expect(await fold.locator(".truncate").evaluateAll((parts) => parts.filter((part) => part.scrollWidth > part.clientWidth).length), "nothing is cut").toBe(0);
        for (const line of lines) expect(await page.getByText(line, { exact: true }).isVisible()).toBe(false);
        await fold.tap();
        for (const line of lines) await page.getByText(line, { exact: true }).waitFor();
      });
    });

    it("come back with a sheet that the browser's Forward opens again from Tickets", async () => {
      await onMetrics(SCREENS[0], async (page) => {
        // Not of the table the section opens on: the sheet has to bring its own.
        await goTo(page, ["Precisión", "Por semana"]);
        const records = metricsRecords("precision-week", await givenTo(page));
        const { title } = records[0]!;
        await openRow(page);
        await closeSheet(page);
        await goToSection(page, /^Tickets/);
        await page.getByRole("heading", { level: 2, name: "Tickets", exact: true }).waitFor();
        expect(await rowsOf(page).count()).toBe(0);
        await page.evaluate(() => history.forward());
        await sheetOf(page).getByRole("heading", { name: title, exact: true }).waitFor();
        await still(page);
        await closeSheet(page);
        await firstRows(page, "precision-week", records, "the table of the sheet");
        await page.getByRole("heading", { level: 1, name: "Métricas", exact: true }).waitFor();
      });
    });

    it("are a table on a wide screen", async () => {
      await onMetrics({ width: 1280, height: 900 }, async (page) => {
        await page.getByRole("table").getByRole("columnheader", { name: "Reportero" }).waitFor();
        expect(await rowsOf(page).count()).toBe(0);
      });
    });
  });
});
