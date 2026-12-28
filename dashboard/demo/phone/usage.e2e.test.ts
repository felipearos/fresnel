// @vitest-environment node
/**
 * The phone tests of Usage, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `usage.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { ProjectUsageReport } from "../../contracts";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import { barOf, ofProject } from "./screen";
import { boxOf, browser, demo, phoneSuite, pickSpendScope, SCREENS, settled, spendScopeOf, still, stillPhone, stoodStill } from "./suite";
import SCREEN from "./usage.screen";

const USAGE = ofProject("/usage");

/** What a test makes of Usage's read: never answered, refused until the page's Try again is tapped, or the demo's own answer, altered. */
type UsageAnswer = "held" | "refused" | { set?: Partial<ProjectUsageReport>; without?: readonly (keyof ProjectUsageReport)[] };

/** Puts `answer` in the place of the demo's, for every read of the usage `page` makes. Before it opens. */
async function answerUsage(page: Page, answer: UsageAnswer): Promise<void> {
  await page.addInitScript((how) => {
    let refused = how === "refused";
    // By the tap itself, before the page hears of it: a poll must not bring the rows first.
    document.addEventListener("click", ({ target }) => void (target instanceof Element && target.closest("button")?.textContent === "Try again" && (refused = false)), true);
    // The demo puts its `fetch` in place before the page's first read, so this waits for that one and wraps it.
    let current = window.fetch;
    Object.defineProperty(window, "fetch", {
      configurable: true,
      get: () => current,
      set: (real: typeof window.fetch) => {
        current = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : input, window.location.href);
          if (!/^\/api\/.*\busage$/.test(pathname)) return real(input, init);
          if (how === "held") return new Promise<Response>(() => {});
          if (refused) return Response.json({ error: "the logs are away" }, { status: 500 });
          const response = await real(input, init);
          if (typeof how === "string") return response;
          const report = { ...(await response.json()), ...how.set };
          for (const field of how.without ?? []) delete report[field];
          return Response.json(report);
        }) as typeof window.fetch;
      },
    });
  }, answer);
}

/** Opens Usage and waits until it is drawn, from the demo's answer or an altered one. */
async function openUsage(screen: { width: number; height: number }, check: (page: Page) => Promise<void>, answer?: UsageAnswer): Promise<void> {
  const context = await stillPhone();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    if (answer !== undefined) await answerUsage(page, answer);
    await page.setViewportSize(screen);
    await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
    expect(await rendered(page)).toBe(true);
    await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
    await settled(page, screen.width);
    await check(page);
  } finally {
    await context.close();
  }
}

/** Opens Usage with its first read held or refused, so without waiting for its figures. */
async function onFirstRead(answer: "held" | "refused", check: (page: Page) => Promise<void>): Promise<void> {
  const context = await stillPhone();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await answerUsage(page, answer);
    await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
    await check(page);
  } finally {
    await context.close();
  }
}

/** Opens Usage on a desktop's screen. */
async function onWideUsage(check: (page: Page) => Promise<void>): Promise<void> {
  const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(RENDER_TIMEOUT_MS);
    await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
    expect(await rendered(page)).toBe(true);
    await check(page);
  } finally {
    await context.close();
  }
}

const wordsOf = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();

phoneSuite(SCREEN, () => {
  describe("the limits of Usage (#1034)", () => {
    const rowsOf = (page: Page): Locator => page.locator('button[data-slot="record-row"][data-record^="usage-limits:"]');
    const rowOf = (page: Page, provider: string): Locator => page.locator(`button[data-record="usage-limits:provider:${provider}"]`);
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const foldOf = (page: Page): Locator => page.getByRole("button", { name: /^5 more providers/ });
    const unreadOf = (page: Page): Locator => page.locator("[data-limits-unread]");

    /** The texts in `locator` that end in dots: cut across, or at their second line. */
    const cutIn = (locator: Locator): Promise<string[]> =>
      locator.evaluateAll((elements) =>
        elements
          .flatMap((element) => [...element.querySelectorAll<HTMLElement>(".line-clamp-2, .truncate")])
          .filter((part) => part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1)
          .map((part) => part.textContent ?? ""),
      );

    async function unfold(page: Page): Promise<void> {
      await foldOf(page).tap();
      await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(9);
    }

    /** Closes the open sheet, and waits until `opener` has the focus again. */
    async function closeSheet(page: Page, opener: Locator): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close", exact: true }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
      await expect.poll(() => opener.evaluate((element) => element === document.activeElement), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    }

    it.each(SCREENS)("shows the four plans in trouble, the worst first, and folds the others, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const wanted = [
          /^Claude 100% Rate limited · Session \(5h\), resets in \d/,
          /^z\.ai \/ GLM 100% Limit reached · Tokens \(5h\), resets in \d/,
          /^OpenCode Go 78% Past 75% · Monthly, resets on the 1st/,
          /^Amp 58% Runs out .+ before reset · Weekly/,
        ];
        expect(await rowsOf(page).count()).toBe(wanted.length);
        for (const [index, words] of wanted.entries()) {
          const row = rowsOf(page).nth(index);
          expect(await wordsOf(row)).toMatch(words);
          expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        }
        // Its state says the reset already.
        expect(await wordsOf(rowOf(page, "amp"))).not.toContain("resets in");
        expect(await cutIn(rowsOf(page))).toEqual([]);

        expect(await foldOf(page).getAttribute("aria-expanded")).toBe("false");
        expect(await wordsOf(foldOf(page))).toBe("5 more providers 2 read problems · 1 within limits · 2 no current reading");
        expect(await cutIn(foldOf(page))).toEqual([]);

        const refresh = await boxOf(page.getByRole("button", { name: "Refresh", exact: true }));
        expect([refresh.width, refresh.height]).toEqual([44, 44]);
        expect(await page.getByText("Shared by every project").count()).toBe(0);

        // The narrow screen of the suite is a shorter phone; the ticket's picture is the 390 by 844 one.
        if (screen === SCREENS[0]) {
          const amp = await boxOf(rowOf(page, "amp"));
          expect(await page.evaluate(() => window.scrollY)).toBe(0);
          expect(amp.y + amp.height).toBeLessThanOrEqual((await boxOf(barOf(page))).y);
        }
      });
    });

    it.each(SCREENS)("has no fault with the fold open, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        await unfold(page);
        await settled(page, screen.width);
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
      });
    });

    it("opens each provider in a sheet that names it, and gives the focus back to its row", async () => {
      /** What each sheet says beside its provider's name, in the order of the rows. */
      const providers: readonly { id: string; name: string; says: readonly (string | RegExp)[] }[] = [
        {
          id: "claude",
          name: "Claude",
          says: [
            "Rate limited",
            /reported "Rate limited" after UsageBar's reading\./,
            // The date and the time, which a wide screen has in a tip.
            /Resets in \d[^·]* · [^·]*\d:\d\d/,
            "At an even pace: 62% by now",
            /Plan Max /,
            "Account demo@example.org",
            "Every project shares these limits.",
          ],
        },
        { id: "zai", name: "z.ai / GLM", says: ["Limit reached"] },
        { id: "opencodego", name: "OpenCode Go", says: ["Resets on the 1st"] },
        { id: "amp", name: "Amp", says: ["at this pace"] },
        { id: "codex", name: "Codex", says: ["Within limits"] },
        { id: "copilot", name: "Copilot", says: ["GitHub answered 429: rate limited. Trying again in 15 minutes. Showing the last reading."] },
        { id: "cursor", name: "Cursor", says: ["Reset since this reading"] },
        { id: "gemini", name: "Gemini", says: ["Not signed in. Run `gemini` once to log in."] },
        { id: "openrouter", name: "OpenRouter", says: ["No limit windows reported."] },
      ];
      await openUsage(SCREENS[0], async (page) => {
        await unfold(page);
        expect(await rowsOf(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record")))).toEqual(providers.map(({ id }) => `usage-limits:provider:${id}`));
        for (const { id, name, says } of providers) {
          const row = rowOf(page, id);
          await row.tap();
          await sheetOf(page).getByRole("heading", { name, exact: true }).waitFor();
          await still(page);
          const words = await wordsOf(sheetOf(page));
          for (const said of says) {
            if (typeof said === "string") expect(words, name).toContain(said);
            else expect(words, name).toMatch(said);
          }
          if (id === "claude") {
            const windows = await sheetOf(page).getByRole("list", { name: "Limits" }).getByRole("listitem").allInnerTexts();
            expect(windows.map((text) => text.replace(/\s+/g, " "))).toEqual([
              expect.stringMatching(/^Session \(5h\) 100% /),
              expect.stringMatching(/^Weekly 93% /),
              expect.stringMatching(/^Sonnet 12% /),
            ]);
          }
          await closeSheet(page, row);
        }
      });
    });

    it("says in sight that a project's logs were not read, and which and why on a tap, and Back stays on the page", async () => {
      await openUsage(SCREENS[0], async (page) => {
        const line = unreadOf(page);
        expect(await wordsOf(line)).toBe("1 project's logs not read");
        expect(await line.isVisible()).toBe(true);
        expect((await boxOf(line)).height).toBeGreaterThanOrEqual(44);
        await line.tap();
        await sheetOf(page).getByRole("heading", { name: "1 project's logs not read", exact: true }).waitFor();
        await still(page);
        expect(await wordsOf(sheetOf(page))).toContain("Not read: 1 project's logs, so the Claude reading may be older than the newest one.");
        const projects = await sheetOf(page).getByRole("listitem").allInnerTexts();
        expect(projects).toEqual([expect.stringMatching(/^\S+: its logs directory could not be read: permission denied$/)]);
        await page.goBack();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(USAGE);
        expect(await rowsOf(page).count()).toBe(4);
      });
    });

    it("leaves a desktop its card of every provider, and no phone piece", async () => {
      await onWideUsage(async (page) => {
        const card = page.locator('[data-slot="card"]').filter({ hasText: "Shared by every project" });
        expect(await card.getByText("Shared by every project", { exact: true }).isVisible()).toBe(true);
        const items = (await card.locator("ul.divide-y > li").allInnerTexts()).map((text) => text.trim());
        const names = ["Claude", "Codex", "Amp", "OpenCode Go", "z.ai / GLM", "Copilot", "Cursor", "Gemini", "OpenRouter"];
        expect(items).toHaveLength(names.length);
        names.forEach((name, index) => expect(items[index]!.startsWith(name), `${name} is row ${index + 1}`).toBe(true));
        expect(await wordsOf(page.getByRole("button", { name: "Refresh", exact: true }))).toBe("Refresh");
        for (const piece of ["[data-limits-unread]", '[data-slot="record-row"]']) expect(await page.locator(piece).count(), piece).toBe(0);
      });
    });

    it("holds the place of its rows under the heading while the first read is out", async () => {
      await onFirstRead("held", async (page) => {
        const section = page.getByRole("region", { name: "Limits", exact: true });
        const loading = section.getByRole("status").filter({ hasText: "Loading limits…" });
        await loading.waitFor();
        expect(await section.getByRole("heading", { name: "Limits", exact: true }).isVisible()).toBe(true);
        expect(await section.getByRole("button", { name: "Refresh", exact: true }).isDisabled()).toBe(true);
        const places = loading.locator("[data-page-bleed] > div");
        expect(await places.count()).toBe(3);
        for (const place of await places.all()) expect(await place.locator('[data-slot="skeleton"]').count()).toBeGreaterThan(0);
        expect(await rowsOf(page).count()).toBe(0);
      });
    });

    it("says that the usage could not be read, and Try again reads it", async () => {
      await onFirstRead("refused", async (page) => {
        await page.getByText("Usage could not be read", { exact: true }).waitFor();
        expect(await rowsOf(page).count()).toBe(0);
        const again = page.getByRole("button", { name: "Try again", exact: true });
        expect((await boxOf(again)).height).toBeGreaterThanOrEqual(44);
        await again.tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        expect(await page.getByText("Usage could not be read", { exact: true }).count()).toBe(0);
      });
    });
  });

  describe("the spend of Usage (#1035)", () => {
    const SCOPES = ["This project", "All projects", "This machine"] as const;
    type Scope = (typeof SCOPES)[number];
    const RANGES = [
      { part: "Today", days: 1, label: "Today" },
      { part: "7 days", days: 7, label: "Last 7 days" },
      { part: "30 days", days: 30, label: "Last 30 days" },
      { part: "90 days", days: 90, label: "Last 90 days" },
    ] as const;

    const sectionOf = (page: Page): Locator => page.locator("[data-spend-phone]");
    const rangeOf = (page: Page): Locator => sectionOf(page).getByRole("radiogroup", { name: "Spend range" });
    const chartOf = (page: Page): Locator => sectionOf(page).getByRole("button", { name: /^Daily (cost|tokens): show the days$/ });
    const foldOf = (page: Page): Locator => sectionOf(page).getByRole("button", { name: /^Tokens and providers/ });
    const tabsOf = (page: Page): Locator => page.locator('[data-report-page] [data-slot="tabs-trigger"]');

    async function pickRange(page: Page, part: string): Promise<void> {
      const choice = rangeOf(page).getByRole("radio", { name: part, exact: true });
      await choice.tap();
      await expect.poll(() => choice.getAttribute("aria-checked"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
    }

    /** What the section says above its chart, the tabs under it, and which of its texts are cut or take a second line. Read at once. */
    const figuresOf = (page: Page) =>
      sectionOf(page).evaluate((section) => {
        const [total, label] = [...section.querySelectorAll<HTMLElement>("p:first-of-type > span")];
        const row = [...section.querySelectorAll<HTMLElement>("dl")].find((list) => list.closest('[data-slot="fold"]') === null);
        const terms = [...(row?.querySelectorAll<HTMLElement>("dt") ?? [])];
        const values = [...(row?.querySelectorAll<HTMLElement>("dd") ?? [])];
        const lines = (element: HTMLElement): number => {
          const text = document.createRange();
          text.selectNodeContents(element);
          return new Set([...text.getClientRects()].map((box) => Math.round(box.top))).size;
        };
        const pieces = [total!, label!, ...terms, ...values];
        return {
          total: total!.innerText,
          label: label!.innerText,
          row: terms.map((term) => term.innerText),
          values: values.map((value) => value.innerText),
          tabs: [...document.querySelectorAll('[data-report-page] [data-slot="tabs-trigger"]')].map((tab) => tab.firstChild?.textContent),
          broken: pieces.filter((piece) => piece.scrollWidth > piece.clientWidth || piece.scrollHeight > piece.clientHeight + 1 || lines(piece) !== 1).map((piece) => piece.innerText),
        };
      });

    const rowLabels = (scope: Scope, days: number): string[] => {
      if (scope === "This machine") return days === 1 ? [] : ["Today", "Busiest day"];
      return ["Last 5 hours", "Last 24 hours", days === 7 ? "All logs" : "Last 7 days"];
    };
    const tabNames = (scope: Scope): string[] => [...(scope === "This project" ? ["Tasks", "Loops"] : scope === "All projects" ? ["Projects"] : []), "Models", "Days"];

    /** The label and value of each line of one list in the open fold. */
    const detailsOf = (page: Page, title: string): Promise<string[][]> =>
      sectionOf(page)
        .getByRole("region", { name: title, exact: true })
        .locator("dl > div")
        .evaluateAll((lines) => lines.map((line) => [...line.children].map((part) => (part as HTMLElement).innerText.trim())));

    async function openFold(page: Page): Promise<void> {
      await foldOf(page).tap();
      await expect.poll(() => foldOf(page).getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
      await sectionOf(page).getByRole("region", { name: "Tokens", exact: true }).waitFor();
    }

    it.each(SCREENS)("lists its scopes in a menu with the current one checked, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        expect((await boxOf(spendScopeOf(page))).height).toBeGreaterThanOrEqual(44);
        const options = page.getByRole("menuitemradio");
        const states = (): Promise<(string | null)[][]> => options.evaluateAll((drawn) => drawn.map((option) => [option.textContent, option.getAttribute("aria-checked")]));
        for (const scope of SCOPES) {
          if (scope !== SCOPES[0]) await pickSpendScope(page, scope);
          await spendScopeOf(page).tap();
          await expect.poll(states, { timeout: RENDER_TIMEOUT_MS }).toEqual(SCOPES.map((name) => [name, String(name === scope)]));
          // Polled: the menu grows to its size as it opens.
          const lowest = (): Promise<number> => options.evaluateAll((drawn) => Math.min(...drawn.map((option) => option.getBoundingClientRect().height)));
          await expect.poll(lowest, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(44);
          await page.keyboard.press("Escape");
          await page.getByRole("menu").waitFor({ state: "detached" });
        }
      });
    });

    it.each(SCREENS)("changes its figures and the tabs with each scope and range, none cut or wrapped, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const totals: Record<Scope, number[]> = { "This project": [], "All projects": [], "This machine": [] };
        for (const scope of SCOPES) {
          if (scope !== SCOPES[0]) await pickSpendScope(page, scope);
          for (const { part, days, label } of RANGES) {
            await pickRange(page, part);
            const where = `${scope}, ${part}`;
            const star = scope === "This machine" ? "\\*" : "";
            const amount = new RegExp(`^\\$[\\d,.]+${star}$`);
            await expect.poll(() => figuresOf(page), { timeout: RENDER_TIMEOUT_MS, message: where }).toMatchObject({
              total: expect.stringMatching(amount),
              // A day has no average to tell.
              label: days === 1 ? label : expect.stringMatching(new RegExp(`^${label} · \\$[\\d,.]+${star} a day$`)),
              row: rowLabels(scope, days),
              values: rowLabels(scope, days).map(() => expect.stringMatching(amount)),
              tabs: tabNames(scope),
              broken: [],
            });
            totals[scope].push(Number((await figuresOf(page)).total.replace(/[$,*]/g, "")));
          }
        }
        for (const scope of SCOPES) {
          const [first, ...longer] = totals[scope];
          expect(first, scope).toBeGreaterThan(0);
          longer.forEach((total, at) => expect(total, `${scope}, ${RANGES[at + 1]!.part}`).toBeGreaterThan(totals[scope][at]!));
        }
        RANGES.forEach(({ part }, at) => {
          expect(totals["All projects"][at], part).toBeGreaterThan(totals["This project"][at]!);
          expect(totals["This machine"][at], part).toBeGreaterThan(totals["All projects"][at]!);
        });
      });
    });

    it.each(SCREENS)("has its range in four equal parts and its figures above the chart, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const parts = await Promise.all((await rangeOf(page).getByRole("radio").all()).map(boxOf));
        expect(parts).toHaveLength(RANGES.length);
        for (const { width, height } of parts) {
          expect(Math.abs(width - parts[0]!.width)).toBeLessThanOrEqual(1);
          expect(height).toBeGreaterThanOrEqual(44);
        }
        const total = sectionOf(page).getByText(/^\$[\d,.]+\*?$/).first();
        const row = sectionOf(page).locator("dl").first();
        const note = sectionOf(page).getByText(/^\* at full API rates · read .+ ago$/);
        const bottom = async (piece: Locator): Promise<number> => {
          const { y, height } = await boxOf(piece);
          return y + height;
        };
        expect(await bottom(total)).toBeLessThanOrEqual((await boxOf(row)).y);
        expect(await bottom(row)).toBeLessThanOrEqual((await boxOf(chartOf(page))).y);
        expect(await note.count()).toBe(0);

        // The machine's costs are estimates: the star on them is explained at once.
        await pickSpendScope(page, "This machine");
        await note.waitFor();
        expect(await bottom(total)).toBeLessThanOrEqual((await boxOf(note)).y);
        expect(await bottom(note)).toBeLessThanOrEqual((await boxOf(row)).y);
        expect(await bottom(row)).toBeLessThanOrEqual((await boxOf(chartOf(page))).y);
      });
    });

    it.each(SCREENS)("draws a low chart with its first and last dates whole, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const dates = sectionOf(page).locator("[data-chart-dates]");
        const drawn = () =>
          dates.evaluate((line) => ({
            height: line.previousElementSibling!.getBoundingClientRect().height,
            dates: [...line.children].map((date) => date.textContent),
            cut: [...line.children]
              .filter((date) => {
                const { left, right } = date.getBoundingClientRect();
                return date.scrollWidth > date.clientWidth || left < 0 || right > document.documentElement.clientWidth;
              })
              .map((date) => date.textContent),
          }));
        const date = expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2}$/);
        const firsts = new Set<string | null>();
        for (const { part, days } of RANGES) {
          await pickRange(page, part);
          await expect.poll(drawn, { timeout: RENDER_TIMEOUT_MS, message: part }).toEqual({ height: 120, dates: days === 1 ? [date] : [date, date], cut: [] });
          firsts.add((await drawn()).dates[0]!);
        }
        expect(firsts.size).toBe(RANGES.length);
      });
    });

    it.each(SCREENS)("goes from the chart to the Days tab, in the machine's scope too, at $width px", async (screen) => {
      for (const scope of ["This project", "This machine"] as const) {
        await openUsage(screen, async (page) => {
          if (scope !== SCOPES[0]) await pickSpendScope(page, scope);
          const days = tabsOf(page).filter({ hasText: /^Days/ });
          expect(await days.getAttribute("aria-selected")).toBe("false");
          await chartOf(page).tap();
          await expect.poll(() => days.getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
          const inView = async (): Promise<boolean> => {
            const [header, tab, bar] = [await boxOf(page.locator("[data-frame-header]")), await boxOf(days), await boxOf(barOf(page))];
            return tab.y >= header.y + header.height && tab.y + tab.height <= bar.y;
          };
          await expect.poll(inView, { timeout: RENDER_TIMEOUT_MS, message: scope }).toBe(true);
          expect(await days.evaluate((tab) => tab === document.activeElement)).toBe(true);
          expect(await page.locator('button[data-record^="usage-costs:day:"]').first().isVisible()).toBe(true);
        });
      }
    });

    it.each(SCREENS)("says in sight which provider has no cost, and the rest in a closed fold, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        expect(await foldOf(page).getAttribute("aria-expanded")).toBe("false");
        expect(await wordsOf(foldOf(page))).toMatch(/^Tokens and providers [\d.]+[kMB] tokens · [\d.]+% from cache$/);
        const legend = (await sectionOf(page).getByRole("list", { name: "Providers" }).getByRole("listitem").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        expect(legend).toContain("Codex no cost");
        expect(legend).toContain("Claude");

        await openFold(page);
        const providers = await detailsOf(page, "Providers");
        expect(providers.map(([name]) => name)).toEqual(legend.map((text) => text.replace(/ no cost$/, "")));
        for (const [name, amount] of providers) expect(amount, name).toMatch(legend.includes(`${name} no cost`) ? /^[\d.]+[kMB] tokens, unpriced$/ : /^\$[\d,.]+ · <?[\d.]+%$/);
        const tokens = await detailsOf(page, "Tokens");
        expect(tokens.map(([label]) => label)).toEqual(["Processed", "Input from cache", "Uncached input", "Cache writes", "Output"]);
        for (const [label, value] of tokens) expect(value, label).toMatch(label === "Input from cache" ? /^[\d.]+%$/ : /^[\d.]+[kMB]$/);
        const hints = await detailsOf(page, "Figures");
        expect(hints).toContainEqual(["Active days", expect.stringMatching(/^\d+$/)]);
        expect(hints).toContainEqual(["Last 7 days", expect.stringMatching(/^\d+% of the range$/)]);
        const words = await wordsOf(sectionOf(page));
        expect(words).toMatch(/This project's loops · \d+ runs in \d+ files/);
        expect(words).toContain("Costs are reported by the runners.");
      });
    });

    it.each(SCREENS)("draws the chart by cost or by tokens, and names it so, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const metric = sectionOf(page).getByRole("radiogroup", { name: "Chart metric" });
        const title = sectionOf(page).getByRole("heading", { name: /^Daily / });
        expect(await title.innerText()).toBe("Daily cost");
        for (const [choice, wanted] of [["Tokens", "Daily tokens"], ["Cost", "Daily cost"]] as const) {
          await metric.getByRole("radio", { name: choice, exact: true }).tap();
          await expect.poll(() => title.innerText(), { timeout: RENDER_TIMEOUT_MS }).toBe(wanted);
          expect(await chartOf(page).getAttribute("aria-label")).toBe(`${wanted}: show the days`);
        }
      });
    });

    it("keeps the chart's choice when the phone is turned, and back", async () => {
      await openUsage(SCREENS[0], async (page) => {
        const tokens = page.getByRole("radiogroup", { name: "Chart metric" }).getByRole("radio", { name: "Tokens", exact: true });
        await tokens.tap();
        await expect.poll(() => tokens.getAttribute("aria-checked"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        await page.setViewportSize({ width: 844, height: 390 });
        await sectionOf(page).waitFor({ state: "detached" });
        expect(await tokens.getAttribute("aria-checked")).toBe("true");
        await page.setViewportSize(SCREENS[0]);
        await sectionOf(page).waitFor();
        expect(await tokens.getAttribute("aria-checked")).toBe("true");
      });
    });

    it("leaves a desktop its scope switch at the top, and no phone piece", async () => {
      await onWideUsage(async (page) => {
        const scopes = page.getByRole("radiogroup", { name: "Spend scope" });
        expect(await scopes.getByRole("radio").allInnerTexts()).toEqual([...SCOPES]);
        const limits = page.locator('[data-slot="card"]').filter({ hasText: "Shared by every project" });
        const { y, height } = await boxOf(scopes);
        expect(y + height).toBeLessThanOrEqual((await boxOf(limits)).y);
        expect(await sectionOf(page).count()).toBe(0);
        expect(await spendScopeOf(page).count()).toBe(0);
      });
    });

    it.each(SCREENS)("holds the place of its figures under the heading while the first read is out, at $width px", async (screen) => {
      await onFirstRead("held", async (page) => {
        await page.setViewportSize(screen);
        const section = page.getByRole("region", { name: "Spend", exact: true });
        const loading = section.getByRole("status").filter({ hasText: "Loading spend…" });
        await loading.waitFor();
        await settled(page, screen.width);
        const heading = await boxOf(section.getByRole("heading", { name: "Spend", exact: true }));
        const places = await loading.locator('[data-slot="skeleton"]').all();
        expect(places.length).toBeGreaterThan(0);
        for (const place of places) expect((await boxOf(place)).y).toBeGreaterThanOrEqual(heading.y + heading.height);
        // Which scopes there are is in the read.
        expect(await spendScopeOf(page).count()).toBe(0);
      });
    });

    const UNREAD: { state: string; screen: (typeof SCREENS)[number]; view: NonNullable<ProjectUsageReport["machineSpend"]>; says: string }[] = SCREENS.flatMap((screen) => [
      { state: "still being read", screen, view: { state: "reading" }, says: "Reading this machine's spend with codexbar cost." },
      {
        state: "not readable",
        screen,
        view: { state: "unavailable", readAt: "2026-12-01T10:00:00.000Z", why: "codexbar cost timed out after 300s" },
        says: "This machine's spend could not be read: codexbar cost timed out after 300s",
      },
    ]);
    it.each(UNREAD)("says so in place of the figures when the machine's spend is $state, at $screen.width px", async ({ screen, view, says }) => {
      await openUsage(
        screen,
        async (page) => {
          await pickSpendScope(page, "This machine");
          await expect.poll(() => wordsOf(sectionOf(page)), { timeout: RENDER_TIMEOUT_MS }).toContain(says);
          for (const piece of [rangeOf(page), chartOf(page), foldOf(page), sectionOf(page).locator("dl"), tabsOf(page)]) expect(await piece.count()).toBe(0);
          expect(await wordsOf(sectionOf(page))).not.toContain("$");
          // The way back.
          await pickSpendScope(page, "This project");
          await chartOf(page).waitFor();
          expect(await tabsOf(page).count()).toBe(4);
        },
        { set: { machineSpend: view } },
      );
    });

    it.each(SCREENS)("says that nothing ran in the range, and keeps the fold, at $width px", async (screen) => {
      await openUsage(
        screen,
        async (page) => {
          expect(await sectionOf(page).getByText("Nothing ran in this range.", { exact: true }).isVisible()).toBe(true);
          expect(await chartOf(page).count()).toBe(0);
          expect(await figuresOf(page)).toMatchObject({ label: "Last 30 days", broken: [] });
          expect(await wordsOf(foldOf(page))).toBe("Tokens and providers 0 tokens");
          await openFold(page);
          expect(await detailsOf(page, "Figures")).toContainEqual(["Last 30 days", "Nothing ran"]);
        },
        { set: { daily: [] } },
      );
    });

    it.each(SCREENS)("has no scope menu where there is one scope, at $width px", async (screen) => {
      await openUsage(
        screen,
        async (page) => {
          expect(await sectionOf(page).getByRole("heading", { name: "Spend", exact: true }).isVisible()).toBe(true);
          expect((await figuresOf(page)).row).toEqual(rowLabels("This project", 30));
          expect(await spendScopeOf(page).count()).toBe(0);
        },
        { without: ["account", "machineSpend"] },
      );
    });
  });

  describe("where the money of Usage went (#1036)", () => {
    const sectionOf = (page: Page): Locator => page.locator("[data-tables-phone]");
    const rowsOf = (page: Page): Locator => sectionOf(page).locator('[data-slot="record-row"]');
    const tabOf = (page: Page, name: string): Locator => sectionOf(page).getByRole("tab", { name: new RegExp(`^${name}`) });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const searchOf = (page: Page): Locator => sectionOf(page).getByRole("searchbox", { name: "Search tasks" });
    const buttonOf = (page: Page, name: string | RegExp): Locator => sectionOf(page).getByRole("button", { name, exact: true });

    async function pickTab(page: Page, name: string): Promise<void> {
      await tabOf(page, name).tap();
      await expect.poll(() => tabOf(page, name).getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
    }

    /** The label over each value of the open sheet, and the name beside each of its figures. */
    const fieldsOf = (page: Page): Promise<Record<string, string>> =>
      sheetOf(page).evaluate((sheet) =>
        Object.fromEntries([...sheet.querySelectorAll("dt")].map((term) => [term.textContent!.trim(), (term.nextElementSibling as HTMLElement).innerText.trim()])),
      );

    async function closeSheet(page: Page): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close", exact: true }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    const COST = String.raw`(?:<?\$[\d,.]+)`;
    const TOKENS = String.raw`[\d.]+[kMB]? tokens`;
    const AGO = String.raw`(?:just now|[\dhdm ]+ ago)`;
    const MODEL = new RegExp(`^\\S+ (?:${COST} [\\d.]+% of cost · ${TOKENS}|no cost reported ${TOKENS})$`);
    const DAY = new RegExp(`^[A-Z][a-z]{2} \\d+ (?:${COST}|no cost reported) ${TOKENS}$`);
    const TABS_OF = [
      { scope: null, tab: "Tasks", caption: "All logs", row: new RegExp(`^(?:#\\d+|No issue) ${COST} [a-z]+ · \\d+ iterations? · ${AGO}(?: · pending)?$`) },
      { scope: null, tab: "Loops", caption: "All logs", row: new RegExp(`^[a-z]+ ${COST} ${COST} in 7 days · \\d+ runs?(?: · ${COST} a run)?$`) },
      { scope: null, tab: "Models", caption: "Last 30 days", row: MODEL },
      { scope: null, tab: "Days", caption: "Last 30 days", row: DAY },
      { scope: "All projects", tab: "Projects", caption: "Last 7 days", row: new RegExp(`^\\S+ ${COST} ${COST} in 24 hours · ${COST} in 5 hours$`) },
      { scope: null, tab: "Models", caption: "Last 30 days", row: MODEL },
      { scope: null, tab: "Days", caption: "Last 30 days", row: DAY },
      { scope: "This machine", tab: "Models", caption: "Last 30 days", row: MODEL },
      { scope: null, tab: "Days", caption: "Last 30 days", row: DAY },
    ] as const;

    it.each(SCREENS)("draws every tab as at most five rows with their cost in sight, and then all of them, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        for (const { scope, tab, caption, row } of TABS_OF) {
          if (scope !== null) await pickSpendScope(page, scope);
          await pickTab(page, tab);
          const total = Number((await tabOf(page, tab).innerText()).replace(/\D/g, ""));
          expect(total, tab).toBeGreaterThan(0);
          expect(await sectionOf(page).getByText(caption, { exact: true }).isVisible(), tab).toBe(true);
          expect(await page.locator("table").count(), tab).toBe(0);
          await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS, message: tab }).toBe(Math.min(5, total));
          if (total > 5) {
            const all = buttonOf(page, `Show all ${total}`);
            expect((await boxOf(all)).height).toBeGreaterThanOrEqual(44);
            await all.tap();
            await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS, message: tab }).toBe(total);
          }
          const drawn = await rowsOf(page).evaluateAll((rows) =>
            rows.map((each) => {
              const box = each.getBoundingClientRect();
              return { words: (each as HTMLElement).innerText.replace(/\s+/g, " ").trim(), wide: box.left === 0 && box.right === document.documentElement.clientWidth, cut: each.scrollWidth > each.clientWidth, button: each.tagName === "BUTTON" };
            }),
          );
          for (const { words, ...rest } of drawn) {
            expect(words, tab).toMatch(row);
            // A model's row is complete, so it opens nothing.
            expect(rest, words).toEqual({ wide: true, cut: false, button: tab !== "Models" });
          }
          if (total > 5) {
            await buttonOf(page, "Show fewer").tap();
            await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS, message: tab }).toBe(5);
          }
        }
      });
    });

    it.each(SCREENS)("opens a task with what the desktop's columns and tips say, its ticket and its loop, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const pending = rowsOf(page).filter({ hasText: "pending" });
        const issue = (await pending.innerText()).match(/#\d+/)![0];
        await pending.tap();
        await sheetOf(page).getByText(/^An iteration of this task has not reported its cost yet/).waitFor();
        const fields = await fieldsOf(page);
        expect(fields).toMatchObject({ Cost: "$7.15", Loop: "ada", Iterations: "2", executor: "$5.29", "review.spec": "$1.86", "Unpriced tokens": expect.stringMatching(/^[\d.]+M$/) });
        expect(fields["Last activity"]).toMatch(/ago · .*\d{4}/);
        expect(Object.values(fields).filter((value) => /^[\d,]+ tokens$/.test(value))).toHaveLength(1);

        // Usage carries no ticket panel at any width, so the ticket opens where it is tracked, as the desktop's number does.
        const ticket = sheetOf(page).getByRole("link", { name: `Open ${issue}`, exact: true });
        expect(await ticket.getAttribute("target")).toBe("_blank");
        expect(await ticket.getAttribute("href")).toMatch(new RegExp(`/issues/${issue.slice(1)}$`));
        expect((await boxOf(ticket)).height).toBeGreaterThanOrEqual(44);
        await closeSheet(page);

        // The costliest stage is first, whatever the report's order.
        await rowsOf(page).nth(2).tap();
        await sheetOf(page).waitFor();
        const stages = await sheetOf(page).getByRole("region", { name: "Stages", exact: true }).locator("dd").allInnerTexts();
        const costs = stages.map((text) => Number(text.replace(/[$,]/g, "")));
        expect(costs.length).toBeGreaterThan(1);
        expect(costs).toEqual([...costs].sort((left, right) => right - left));
        await closeSheet(page);

        await buttonOf(page, /^Show all/).tap();
        await rowsOf(page).filter({ hasText: "No issue" }).first().tap();
        await sheetOf(page).getByText("No ledger label names the issue these runs worked on.", { exact: true }).waitFor();
        expect(await sheetOf(page).getByRole("link").allInnerTexts()).toEqual(["Open bo"]);
        await sheetOf(page).getByRole("link", { name: "Open bo", exact: true }).tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/loops/bo"));
      });
    });

    it.each(SCREENS)("opens a loop, a day and a project with every column of the desktop, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        await pickTab(page, "Days");
        await rowsOf(page).first().tap();
        await sheetOf(page).waitFor();
        expect(Object.keys(await fieldsOf(page))).toEqual(["Claude", "Codex", "OpenCode Go", "Total", "Tokens"]);
        await closeSheet(page);

        await pickSpendScope(page, "All projects");
        await pickTab(page, "Projects");
        await rowsOf(page).first().tap();
        await sheetOf(page).waitFor();
        const project = await fieldsOf(page);
        expect(Object.keys(project)).toEqual(["Last 5 hours", "Last 24 hours", "Last 7 days", "All logs"]);
        for (const [label, value] of Object.entries(project)) expect(value, label).toMatch(/^\$[\d,.]+$/);
        await closeSheet(page);

        await pickSpendScope(page, "This project");
        await pickTab(page, "Loops");
        await rowsOf(page).filter({ hasText: "ada" }).tap();
        await sheetOf(page).waitFor();
        expect(Object.keys(await fieldsOf(page))).toEqual(["All logs", "Last 7 days", "Runs", "Per run", "Codex tokens", "Unpriced tokens"]);
        await sheetOf(page).getByRole("link", { name: "Open ada", exact: true }).tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/loops/ada"));
      });
    });

    it("keeps the sheet open on its own task when a refresh moves it and changes its cost", async () => {
      await openUsage(SCREENS[0], async (page) => {
        const issue = Number((await rowsOf(page).nth(2).innerText()).match(/#(\d+)/)![1]);
        await rowsOf(page).nth(2).tap();
        await sheetOf(page).waitFor();
        await page.evaluate((changed) => {
          const real = window.fetch;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const response = await real(input, init);
            if (!new URL(input instanceof Request ? input.url : input, window.location.href).pathname.endsWith("/usage")) return response;
            const report = (await response.json()) as ProjectUsageReport;
            return Response.json({ ...report, tasks: report.tasks.map((task) => (task.issue === changed ? { ...task, costUsd: 99.99 } : task)).reverse() });
          }) as typeof window.fetch;
          // Under the sheet, where no finger reaches: it stands in for the page's own poll.
          document.querySelector<HTMLElement>('button[aria-label="Refresh"]')!.click();
        }, issue);
        await expect.poll(async () => (await fieldsOf(page)).Cost, { timeout: RENDER_TIMEOUT_MS }).toBe("$99.99");
        expect(await sheetOf(page).getByRole("heading").first().innerText()).toBe(`#${issue}`);
      });
    });

    it.each(SCREENS)("finds a task past the first five by a search and by its loop, and Clear brings all back, at $width px", async (screen) => {
      await openUsage(screen, async (page) => {
        const filter = sectionOf(page).locator('[data-slot="filter-button"]');
        const [search, button] = [await boxOf(searchOf(page)), await boxOf(filter)];
        expect([search.height, button.height]).toEqual([44, 44]);
        expect(Math.abs(search.y - button.y)).toBeLessThanOrEqual(1);

        expect(await rowsOf(page).filter({ hasText: "No issue" }).count()).toBe(0);
        await searchOf(page).fill("no issue");
        await sectionOf(page).getByText("2 of 12 tasks", { exact: true }).waitFor();
        expect(await rowsOf(page).count()).toBe(2);

        await searchOf(page).fill("nothing like it");
        await sectionOf(page).getByText("No task matches.", { exact: true }).waitFor();
        await buttonOf(page, "Clear").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(5);
        expect(await searchOf(page).inputValue()).toBe("");
        expect(await searchOf(page).evaluate((field) => field === document.activeElement)).toBe(true);

        await filter.tap();
        await sheetOf(page).getByRole("radio", { name: "eli", exact: true }).tap();
        await sheetOf(page).getByRole("button", { name: "Show 1", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await sectionOf(page).getByText("1 of 12 tasks", { exact: true }).waitFor();
        expect(await wordsOf(rowsOf(page))).toMatch(/ eli · /);
        await filter.tap();
        await sheetOf(page).getByRole("button", { name: "Clear", exact: true }).tap();
        await sheetOf(page).getByRole("button", { name: "Show 12", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await buttonOf(page, "Show all 12").waitFor();
      });
    });

    /** Puts a server with 130 tasks (#1 the newest) behind the page's usage reads, which cuts them as the real one does, and notes every read. */
    async function manyTasks(page: Page): Promise<void> {
      await page.addInitScript(() => {
        const seen = { asked: [] as string[], refuse: false, cut: false };
        Object.assign(window, { usageSeen: seen });
        let current = window.fetch;
        Object.defineProperty(window, "fetch", {
          configurable: true,
          get: () => current,
          set: (real: typeof window.fetch) => {
            current = (async (input: RequestInfo | URL, init?: RequestInit) => {
              const url = new URL(input instanceof Request ? input.url : input, window.location.href);
              if (!/^\/api\/.*\busage$/.test(url.pathname)) return real(input, init);
              const ask = url.searchParams;
              seen.asked.push(url.search);
              if (seen.refuse && ask.has("rows")) return Response.json({ error: "the line dropped" }, { status: 500 });
              const report = (await (await real(input, init)).json()) as ProjectUsageReport;
              const like = report.tasks.find((task) => task.issue !== null) ?? report.tasks[0]!;
              const tasks = Array.from({ length: 130 }, (_, n) => ({ ...like, issue: n + 1 }));
              const query = ask.get("q") ?? "";
              const matching = tasks.filter((task) => `#${task.issue}`.includes(query));
              // The connection drops in the middle of the answer.
              if (seen.cut) {
                const half = new TextEncoder().encode(JSON.stringify(report).slice(0, 500));
                return new Response(new ReadableStream({ start: (body) => body.enqueue(half), pull: (body) => body.error(new TypeError("network error")) }));
              }
              const [offset, limit, also] = [Number(ask.get("offset")), Number(ask.get("limit")), ask.getAll("also")];
              return Response.json({
                ...report,
                tasks: matching.slice(offset, offset + limit),
                taskPage: { ...report.taskPage, offset, total: matching.length, all: 130, also: tasks.filter((task) => also.includes(`${task.loop}:${task.issue}`)) },
              });
            }) as typeof window.fetch;
          },
        });
      });
    }
    const askedOf = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { usageSeen: { asked: string[] } }).usageSeen.asked);
    const refuseRows = (page: Page, refuse: boolean): Promise<void> =>
      page.evaluate((on) => void ((window as unknown as { usageSeen: { refuse: boolean } }).usageSeen.refuse = on), refuse);

    it("reads the rest of a long list as the reader reaches it, searches all of it, and keeps the sheet of a far task", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await manyTasks(page);
        await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        expect(await wordsOf(tabOf(page, "Tasks"))).toBe("Tasks 130");
        expect(new Set(await askedOf(page))).toEqual(new Set(["?offset=0&limit=50"]));

        await buttonOf(page, "Show 50 more").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(55);
        await buttonOf(page, "Show 50 more").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(105);
        await buttonOf(page, "Show all 130").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(130);
        expect(await wordsOf(rowsOf(page).nth(129))).toMatch(/^#130 /);
        await buttonOf(page, "Show fewer").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(5);

        await searchOf(page).fill("#12");
        await sectionOf(page).getByText("11 of 130 tasks", { exact: true }).waitFor();
        await buttonOf(page, "Show all 11").tap();
        await rowsOf(page).filter({ hasText: "#129" }).tap();
        await sheetOf(page).waitFor();
        // The list goes back to its first rows under the open sheet, which stays on its task.
        await sectionOf(page).locator('input[aria-label="Search tasks"]').evaluate((field: HTMLInputElement) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await expect.poll(async () => (await askedOf(page)).at(-1), { timeout: RENDER_TIMEOUT_MS }).toMatch(/&rows=1&also=\w+%3A129$/);
        expect(await sheetOf(page).getByRole("heading").first().innerText()).toBe("#129");
      } finally {
        await context.close();
      }
    });

    it("turns a desktop's pages through a long list, and says so when a page does not come", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await manyTasks(page);
        await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const first = page.locator("tbody tr").first();
        const next = page.getByRole("button", { name: /next/i });
        const shows = (issue: number): Promise<void> => expect.poll(() => wordsOf(first), { timeout: RENDER_TIMEOUT_MS }).toMatch(new RegExp(`^#${issue} `));
        await shows(1);
        for (const issue of [11, 21, 31, 41]) {
          await next.click();
          await shows(issue);
        }
        expect((await askedOf(page)).every((search) => !search.includes("rows=1"))).toBe(true);
        await refuseRows(page, true);
        await next.click();
        await page.getByText("This filter or page could not be loaded: the line dropped. Showing the last answer.").waitFor();
        await shows(41);
        await refuseRows(page, false);
        await page.getByRole("button", { name: "Refresh", exact: true }).click();
        await shows(51);
        expect(await page.getByText("could not be loaded").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("keeps its figures when the connection drops in the middle of a read, says so, and recovers by itself", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await manyTasks(page);
        await page.goto(`${demo!.origin}${USAGE}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const cut = (on: boolean): Promise<void> => page.evaluate((value) => void ((window as unknown as { usageSeen: { cut: boolean } }).usageSeen.cut = value), on);
        await cut(true);
        await page.getByRole("button", { name: "Refresh", exact: true }).click();
        const stale = page.getByText(/^Stale since .+; the latest read failed: /);
        await stale.first().waitFor();
        expect(await wordsOf(page.getByRole("tab", { name: /^Tasks/ }))).toBe("Tasks 130");
        expect(await page.locator("tbody tr").count()).toBe(10);
        await cut(false);
        // No tap: the page tries again on its own.
        await expect.poll(() => stale.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
      } finally {
        await context.close();
      }
    });

    it.each(SCREENS)("draws an agent's tasks with the same rows, without its name, at $width px", async (screen) => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${ofProject("/loops/ada")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.locator('[data-slot="fold"]').getByRole("button", { name: /^Cost/ }).tap();
        const rows = page.locator('button[data-record^="loop-task-costs:"]');
        await rows.first().waitFor();
        expect(await rows.count()).toBe(3);
        for (const row of await rows.all()) expect(await wordsOf(row)).toMatch(new RegExp(`^#\\d+ ${COST} \\d+ iterations? · ${AGO}(?: · pending)?$`));
        await rows.first().tap();
        await sheetOf(page).waitFor();
        expect(await fieldsOf(page)).toMatchObject({ Cost: "$7.15", Iterations: "2" });
        // It is the loop's own page: only the ticket is somewhere else.
        expect(await sheetOf(page).getByRole("link").allInnerTexts()).toEqual([expect.stringMatching(/^Open #\d+$/)]);
      } finally {
        await context.close();
      }
    });

    it("leaves a desktop its five tables and its pager", async () => {
      await onWideUsage(async (page) => {
        expect(await sectionOf(page).count()).toBe(0);
        const heads = page.locator('[data-report-page] [role="tabpanel"][data-state="active"] thead th');
        const tab = (name: string): Locator => page.getByRole("tab", { name: new RegExp(`^${name}`) });
        const shows = async (names: string[]): Promise<void> => {
          await expect.poll(() => heads.allInnerTexts(), { timeout: RENDER_TIMEOUT_MS }).toEqual(names);
        };
        await shows(["Task", "Loop", "Cost", "Where it went", "Unpriced tokens", "Iterations", "Last activity"]);
        expect(await page.locator("tbody tr").count()).toBe(10);
        await tab("Loops").click();
        await shows(["Loop", "All logs", "Last 7 days", "Runs", "Per run", "Codex tokens", "Unpriced tokens"]);
        await tab("Models").click();
        await shows(["Model", "Cost", "Share", "Tokens"]);
        await tab("Days").click();
        await shows(["Day", "Claude", "Codex", "OpenCode Go", "Total", "Tokens"]);
        await page.getByRole("radio", { name: "All projects", exact: true }).click();
        await tab("Projects").click();
        await shows(["Project", "Last 7 days", "Last 5 hours", "Last 24 hours", "All logs"]);
      });
    });

    it.each(SCREENS)("holds the place of five rows under its tabs while the first read is out, at $width px", async (screen) => {
      await onFirstRead("held", async (page) => {
        await page.setViewportSize(screen);
        const loading = sectionOf(page).getByRole("status").filter({ hasText: "Loading tasks…" });
        await loading.waitFor();
        expect(await sectionOf(page).getByRole("tab").allInnerTexts()).toEqual(["Tasks", "Loops", "Models", "Days"]);
        expect(await loading.locator('[data-slot="skeleton"]').count()).toBe(15);
        expect(await page.locator("table").count()).toBe(0);
      });
    });
  });
});
