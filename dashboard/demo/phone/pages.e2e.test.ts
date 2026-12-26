// @vitest-environment node
/**
 * What the phone suite asks of every page alike (`suite.ts` says how it works):
 * each page and tab the screens declare is measured, each has a budget, and no
 * route is left out without a reason.
 *
 * The pages are compared with the route tree and with the sections of the
 * settings: a new one is declared in a `<screen>.screen.ts`, or `NOT_AUDITED`
 * says why it is not measured. One run reports the problems of every page together.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemoryHistory } from "@tanstack/react-router";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRouterFor, type RoutePages } from "../../ui/route-tree";
import { FACTORY_SECTIONS, PROJECT_SECTIONS } from "../../ui/settings-sections";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import {
  auditPage,
  auditPageFrame,
  budgetFaults,
  budgetLine,
  FIRST_LINE_MAX,
  GUTTER,
  lengthProblems,
  measureLength,
  PHONE_RULES,
  ruleLine,
  verdict,
  type WidthFinding,
} from "../phone-audit";
import { INTAKE, ofProject } from "./screen";
import { BUDGETED, KNOWN_FAULTS, oneBudget, PHONE_BUDGET, PHONE_PAGES, PHONE_SCREENS, SHEET_BUDGETS, SHEETS, TABBED } from "./screens";
import { demo, lengthOf, PAGES_AT_ONCE, phone, phoneSuite, pickSpendScope, SCREENS, settled, showcased, stillPhone, WALK_DEADLINE_MS } from "./suite";

/** And how long one page may take before it is given up: with one wait of 30s still running then, 230s at worst. */
const PAGE_DEADLINE_MS = 60_000;

/** The routes the suite leaves out, and why. */
const NOT_AUDITED: Readonly<Record<string, string>> = {
  "/": "moves into the last project's Agents page",
  "/$": "an old unscoped address: moves into the last project",
  "/settings": "redirects to /settings/general",
  "/p/$project/$": "an unknown page: draws Agents",
  "/p/$project/automations": "redirects to the Factory's Automations settings",
  "/p/$project/connectors": "redirects to the project's Connectors settings",
  "/p/$project/factory": "redirects to /factory",
  "/p/$project/settings": "redirects to the project's General settings",
  "/p/$project/states": "the gallery of every state; the pieces of the phone pages in it have tests of their own",
};

/** Whether `address` is one `route` draws: a `$name` segment takes any one segment. */
function draws(route: string, address: string): boolean {
  const wanted = route.split("/");
  const given = address.split("/");
  return wanted.length === given.length && wanted.every((segment, at) => (segment.startsWith("$") ? given[at] !== "" : segment === given[at]));
}

/** The routes nobody decided about: neither measured by a page of `audited` nor left out on purpose. */
function undecidedRoutes(routes: readonly string[], audited: readonly string[], leftOut: Readonly<Record<string, string>>): string[] {
  return routes.filter((route) => !Object.hasOwn(leftOut, route) && !audited.some((address) => draws(route, address)));
}

/** The address of every route a page can sit at, from the tree the shell mounts. */
function routes(): string[] {
  const stub = () => null;
  const pages: RoutePages = {
    App: stub,
    Agents: stub,
    Loop: stub,
    overview: {
      notifications: stub,
      usage: stub,
      backlog: stub,
      ci: stub,
      learnings: stub,
      evals: stub,
      ownership: stub,
      reconciliation: stub,
      labels: stub,
    },
    Settings: stub,
    States: stub,
    Floor: stub,
    HostSettings: stub,
    Landing: stub,
    Intake: stub,
  };
  const router = createRouterFor(pages, createMemoryHistory({ initialEntries: ["/"] }));
  // A route with children is the frame around them, not a page.
  return Object.values(router.routesById)
    .filter((route) => route.children === undefined)
    .map((route) => route.fullPath as string);
}

/** The problems of one page: loaded once, measured on every screen. A page that never drew is one, not a pass. */
async function walk(page: Page, path: string): Promise<string[]> {
  const findings: WidthFinding[] = [];
  // Never excused, so apart from the rules KNOWN_FAULTS can name.
  const frame: string[] = [];
  const deadline = Date.now() + PAGE_DEADLINE_MS;
  const inTime = (): void => {
    if (Date.now() > deadline) throw new Error(`its ${PAGE_DEADLINE_MS}ms were up`);
  };
  try {
    await page.setViewportSize(SCREENS[0]);
    await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
    for (const screen of SCREENS) {
      inTime();
      await page.setViewportSize(screen);
      await settled(page, screen.width);
      inTime();
      if (!(await rendered(page))) return [`${path} at ${screen.width}px: did not finish rendering in ${RENDER_TIMEOUT_MS}ms`];
      inTime();
      await settled(page, screen.width);
      if (screen === SCREENS[0]) frame.push(...(await lengthOf(page, budgetLine(path))));
      findings.push(...(await page.evaluate(auditPage)).map((finding) => ({ ...finding, width: screen.width })));
      const limits = { firstLine: FIRST_LINE_MAX, gutter: GUTTER, notice: path !== INTAKE };
      frame.push(...(await page.evaluate(auditPageFrame, limits)).map((fault) => `${path} at ${screen.width}px: ${fault}`));
    }
  } catch (error) {
    return [`${path}: could not be measured: ${error instanceof Error ? error.message : String(error)}`];
  }
  return [...verdict(path, findings, KNOWN_FAULTS), ...frame];
}

describe("the pages measured at phone width", () => {
  it("are every route the shell draws, but the ones left out with a reason", () => {
    // Every section of the settings is one route, so each is asked about by its own address.
    const sections = [...PROJECT_SECTIONS.map(({ id }) => ofProject(`/settings/${id}`)), ...FACTORY_SECTIONS.map(({ id }) => `/settings/${id}`)];
    const missing = undecidedRoutes([...routes(), ...sections], PHONE_PAGES, NOT_AUDITED);
    expect(missing, "declare each in a <screen>.screen.ts, or in NOT_AUDITED with the reason").toEqual([]);
    // A section that is gone still answers, with General: its page would be measured as if it were there.
    const settings = PHONE_PAGES.filter((path) => /^(\/p\/[^/]+)?\/settings\//.test(path));
    expect(settings.filter((path) => !sections.includes(path)), "their section is gone: delete them from their screen").toEqual([]);
  });

  it("would lack a route added to the shell", () => {
    expect(undecidedRoutes([...routes(), "/p/$project/reports"], PHONE_PAGES, NOT_AUDITED)).toEqual(["/p/$project/reports"]);
  });

  it("leave out no route that is gone", () => {
    const known = routes();
    expect(Object.keys(NOT_AUDITED).filter((route) => !known.includes(route))).toEqual([]);
  });

  it("are the only ones KNOWN_FAULTS names, each line once", () => {
    // A mistyped line excuses nothing and is never reported as passing: it would stay for good.
    const possible = PHONE_PAGES.flatMap((path) => PHONE_RULES.map((rule) => ruleLine(path, rule)));
    expect(KNOWN_FAULTS.filter((line) => !possible.includes(line))).toEqual([]);
    expect(new Set(KNOWN_FAULTS).size).toBe(KNOWN_FAULTS.length);
  });

  it("have a length budget each, and so has every tab", () => {
    expect(budgetFaults(PHONE_BUDGET, { required: BUDGETED, possible: [...BUDGETED, ...SHEET_BUDGETS] })).toEqual([]);
  });

  it("may not have a budget from two screens", () => {
    expect(oneBudget({ ci: { budget: { "/ci": 1 } }, usage: { budget: { "/usage": 2 } }, frame: {} })).toEqual({ "/ci": 1, "/usage": 2 });
    expect(() => oneBudget({ ci: { budget: { "/ci": 1 } }, usage: { budget: { "/ci": 2 } } })).toThrow("/ci has a budget in ci.screen.ts and in usage.screen.ts");
  });

  it("belong to a screen whose own tests open its sheets", () => {
    // phoneSuite opens the sheets of the screen it is handed: without the file they would be declared and never opened.
    const unopened = Object.entries(PHONE_SCREENS).filter(([name, { sheets = [] }]) => {
      const file = join(import.meta.dirname, `${name}.e2e.test.ts`);
      const code = existsSync(file) ? readFileSync(file, "utf8") : "";
      const handsItIn = new RegExp(`^import SCREEN\\b[^;]* from "\\./${name}\\.screen";$`, "m").test(code) && /^phoneSuite\(SCREEN\b/m.test(code);
      return sheets.length > 0 && !handsItIn;
    });
    expect(unopened.map(([name]) => `${name}.screen.ts`), "each needs phoneSuite(SCREEN, ...) in its <screen>.e2e.test.ts").toEqual([]);
  });

  it("would be reported without a budget, and so would a budget for nothing or of no number of screens", () => {
    const lines = { required: ["/ci", "/evals tab Runs"], possible: ["/ci", "/evals tab Runs", "/ sheet reviewer"] };
    expect(budgetFaults({ "/ci": 2, "/evals tab Runs": 1.5, "/ sheet reviewer": 1 }, lines)).toEqual([]);
    expect(budgetFaults({ "/ci": 2 }, lines)).toEqual(["/evals tab Runs: has no line in its screen's budget"]);
    expect(budgetFaults({ "/ci": 2, "/evals tab Runs": 1, "/gone": 3 }, lines)).toEqual(["/gone: names a page, a tab or a sheet that is gone"]);
    for (const screens of [0.75, 0, -1, Infinity, NaN]) {
      expect(budgetFaults({ "/ci": screens, "/evals tab Runs": 1 }, lines)).toEqual([`/ci: ${screens} is not a positive multiple of 0.1`]);
    }
  });
});

describe("the length of a page", () => {
  const budget = { "/ci": 7 };

  it("is over its budget with the number of screens it takes", () => {
    expect(lengthProblems("/ci", 7300, 1000, budget)).toEqual(["/ci is 7.3 screens long, over its budget of 7"]);
  });

  it("may be all of its budget, and never reads as within it when it is over", () => {
    expect(lengthProblems("/ci", 7000, 1000, budget)).toEqual([]);
    expect(lengthProblems("/ci", 7010, 1000, budget)).toEqual(["/ci is 7.1 screens long, over its budget of 7"]);
  });

  it("is a problem of its own where the page has no budget", () => {
    expect(lengthProblems("/new", 3200, 1000, budget)).toEqual(["/new: has no line in its screen's budget (it is 3.2 screens long)"]);
    // A name every object has is no line.
    expect(lengthProblems("constructor", 3200, 1000, budget)).toHaveLength(1);
  });

  it("is named by the page, and by its tab or sheet", () => {
    expect(budgetLine(ofProject("/backlog"))).toBe("/backlog");
    expect(budgetLine("/factory")).toBe("factory:/factory");
    expect(budgetLine(ofProject("/evals"), { tab: "Proposals" })).toBe("/evals tab Proposals");
    expect(budgetLine(ofProject("/"), { sheet: "reviewer" })).toBe("/ sheet reviewer");
  });
});

describe("the verdict on a page", () => {
  const path = ofProject("/backlog");
  const fault = (over: Partial<WidthFinding> = {}): WidthFinding => ({
    rule: "tap-target",
    element: 'button "Claim"',
    detail: "20px high",
    region: "page",
    width: 390,
    ...over,
  });

  it("names the page, the width, the rule and the element", () => {
    expect(verdict(path, [fault()], [])).toEqual(['/backlog at 390px: tap-target: button "Claim" (20px high)']);
  });

  it("keeps a factory-wide page apart from a project's page of the same path", () => {
    expect(ruleLine("/settings/general", "covered")).toBe("factory:/settings/general covered");
    expect(ruleLine(ofProject("/settings/general"), "covered")).toBe("/settings/general covered");
    expect(ruleLine("/factory", "covered")).toBe("factory:/factory covered");
    expect(ruleLine(ofProject("/"), "covered")).toBe("/ covered");
  });

  it("excuses a listed fault of the page, at one width or both", () => {
    expect(verdict(path, [fault()], ["/backlog tap-target"])).toEqual([]);
    expect(verdict(path, [fault({ width: 360 })], ["/backlog tap-target"])).toEqual([]);
  });

  it("says to remove the line of a fault that is gone", () => {
    expect(verdict(path, [], ["/backlog tap-target", "/ci tap-target"])).toEqual([
      "/backlog tap-target passes now: remove its line from its screen's knownFaults",
    ]);
  });

  it("never excuses the frame", () => {
    const problems = verdict(path, [fault(), fault({ region: "frame", element: 'button "Menu"' })], ["/backlog tap-target"]);
    expect(problems).toEqual(['/backlog at 390px: tap-target: button "Menu" (20px high)']);
  });

  it("spells out five faults of a rule and counts the rest", () => {
    const problems = verdict(path, Array.from({ length: 8 }, () => fault()), []);
    expect(problems).toHaveLength(6);
    expect(problems.at(-1)).toContain("and 3 more");
  });
});

phoneSuite(null, () => {
  it("has no fault on any page beyond the known ones", async () => {
    const deadline = Date.now() + WALK_DEADLINE_MS;
    const problems = new Map<string, string[]>();
    const waiting = [...PHONE_PAGES];
    const worker = async (): Promise<void> => {
      const context = await showcased(await stillPhone());
      const page = await context.newPage();
      for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
        problems.set(path, Date.now() > deadline ? [`${path}: not measured, the walk's ${WALK_DEADLINE_MS}ms were up`] : await walk(page, path));
      }
      await context.close();
    };
    await Promise.all(Array.from({ length: PAGES_AT_ONCE }, worker));
    const all = PHONE_PAGES.flatMap((path) => problems.get(path) ?? [`${path}: not measured`]);
    expect(all, all.join("\n")).toEqual([]);
  });

  describe("a page of tabs", () => {
    const TABS = '[data-report-page] [data-slot="tabs-trigger"]';

    /** Opens every fold on the page, and the ones inside them. Clicked in the page: there are dozens. */
    async function unfold(page: Page): Promise<void> {
      await page.waitForFunction(
        () => {
          const folded = document.querySelectorAll<HTMLElement>('[data-report-page] [data-slot="collapsible-trigger"][data-state="closed"]');
          for (const trigger of folded) trigger.click();
          return folded.length === 0;
        },
        undefined,
        { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
      );
    }

    /** Closes the folds above the tabs again: they outlive a change of tab, and the next one is measured as it opens. */
    async function refold(page: Page): Promise<void> {
      await page.waitForFunction(
        () => {
          const open = [...document.querySelectorAll<HTMLElement>('[data-report-page] [data-slot="fold"] [data-slot="collapsible-trigger"][data-state="open"]')].filter(
            (trigger) => trigger.closest('[data-slot="tabs-content"]') === null,
          );
          for (const trigger of open) trigger.click();
          return open.length === 0;
        },
        undefined,
        { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
      );
    }

    /** The texts that end in an ellipsis. The audit allows one, since a tap may show the rest; on these pages none does. */
    const shortened = (): string[] =>
      [...document.querySelectorAll("[data-report-page] *")]
        .filter((element) => getComputedStyle(element).textOverflow === "ellipsis" && element.scrollWidth > element.clientWidth)
        .map((element) => element.textContent ?? "");

    /** The faults behind every tab of one page, in every scope of its spend: the walk above sees only what a page opens on. Each tab drawn once and measured on every screen. */
    async function walkTabs({ page: path, tabs, choices }: (typeof TABBED)[number]): Promise<string[]> {
      const problems: string[] = [];
      const deadline = Date.now() + WALK_DEADLINE_MS;
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject(path)}`);
        expect(await rendered(page)).toBe(true);
        // The name is the tab's first text; a count may be drawn beside it.
        expect(await page.locator(TABS).evaluateAll((drawn) => drawn.map((tab) => tab.firstChild?.textContent))).toEqual(tabs);
        const measureTabs = async (scope: string): Promise<void> => {
          const count = await page.locator(TABS).count();
          for (let at = 0; at < count; at += 1) {
            if (Date.now() > deadline) throw new Error(`the walk's ${WALK_DEADLINE_MS}ms were up at ${scope}tab ${at + 1}`);
            const tab = page.locator(TABS).nth(at);
            await tab.tap();
            await expect.poll(() => tab.getAttribute("aria-selected"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
            expect(await rendered(page)).toBe(true);
            if (scope === "") {
              // As the tab opens, so before its folds do.
              await page.setViewportSize(SCREENS[0]);
              await settled(page, SCREENS[0].width);
              problems.push(...(await lengthOf(page, budgetLine(ofProject(path), { tab: tabs[at]! }))));
            }
            await unfold(page);
            // The rows Usage holds back: every one is measured.
            const rest = page.locator("[data-tables-phone]").getByRole("button", { name: /^Show all \d+$/ });
            if ((await rest.count()) > 0) await rest.tap();
            for (const screen of SCREENS) {
              await page.setViewportSize(screen);
              await settled(page, screen.width);
              for (const { rule, element, detail, region } of await page.evaluate(auditPage)) {
                if (region === "page") problems.push(`${path}, ${scope}${await tab.textContent()} at ${screen.width}px: ${rule}: ${element} (${detail})`);
              }
              for (const text of await page.evaluate(shortened)) problems.push(`${path}, ${scope}${await tab.textContent()} at ${screen.width}px: ends in dots: ${text}`);
            }
            await refold(page);
          }
        };
        await measureTabs("");
        for (const choice of choices) {
          await pickSpendScope(page, choice);
          await measureTabs(`${choice}, `);
        }
      } catch (error) {
        // Beside what was already found, which a throw would lose.
        problems.push(`${path}: could not be measured to the end: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await context.close();
      }
      return problems;
    }

    it("has no fault behind any tab, with every fold open", async () => {
      const problems = (await Promise.all(TABBED.map(walkTabs))).flat();
      expect(problems, problems.join("\n")).toEqual([]);
    });

    it("keeps the chosen tab in view, in one row that scrolls by itself", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(SCREENS[1]);
        await page.goto(`${demo!.origin}${ofProject("/evals")}`);
        expect(await rendered(page)).toBe(true);
        const strip = page.locator("[data-tab-strip]");
        expect(await strip.evaluate((list) => new Set([...list.children].map((tab) => tab.getBoundingClientRect().top)).size)).toBe(1);
        expect(await strip.evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(true);
        const chosenInView = (): Promise<string | null> =>
          strip.evaluate((list) => {
            const outer = list.getBoundingClientRect();
            const tab = list.querySelector('[aria-selected="true"]')!;
            const box = tab.getBoundingClientRect();
            return box.left >= outer.left - 1 && box.right <= outer.right + 1 ? tab.textContent : null;
          });
        await page.getByRole("tab", { name: "Suggestions" }).tap();
        await expect.poll(chosenInView, { timeout: RENDER_TIMEOUT_MS }).toContain("Suggestions");
        expect(await strip.evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
        // A turn of the phone and back: wide, nothing scrolls, and the offset is lost.
        await page.setViewportSize({ width: 844, height: 390 });
        await expect.poll(() => strip.evaluate((list) => list.scrollLeft), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await page.setViewportSize(SCREENS[1]);
        await expect.poll(chosenInView, { timeout: RENDER_TIMEOUT_MS }).toContain("Suggestions");
        // Another screen's link opens Runs, with no finger or focus on the strip to scroll it.
        await page.getByRole("tab", { name: "Proposals" }).tap();
        await expect.poll(chosenInView, { timeout: RENDER_TIMEOUT_MS }).toContain("Proposals");
        const runsHidden = await strip.evaluate((list) => {
          list.scrollLeft = list.scrollWidth;
          return list.firstElementChild!.getBoundingClientRect().left < list.getBoundingClientRect().left - 1;
        });
        expect(runsHidden).toBe(true);
        await page.locator('[data-record^="evals-proposals:"]').first().tap();
        await page.locator("[data-detail-sheet]").getByRole("region", { name: "Runs" }).getByRole("button").first().tap();
        await expect.poll(chosenInView, { timeout: RENDER_TIMEOUT_MS }).toContain("Runs");
      } finally {
        await context.close();
      }
    });

    it("opens a case's form as wide as the screen, not as the table around it", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(SCREENS[1]);
        await page.goto(`${demo!.origin}${ofProject("/evals")}`);
        expect(await rendered(page)).toBe(true);
        await page.getByRole("tab", { name: "Test set" }).tap();
        // The button is past the edge: the table is scrolled to it, and the form is in view all the same.
        await page.getByRole("button", { name: "Edit", exact: true }).first().tap();
        // Polled as one reading: a poll of the set can redraw the rows between two.
        const formEdges = (): Promise<number[] | null> =>
          page.evaluate(() => {
            const box = document.querySelector('[data-report-page] [data-slot="table-row"] > [colspan] > *')?.getBoundingClientRect();
            return box === undefined || box.width === 0 ? null : [Math.floor(box.left), Math.ceil(box.right)];
          });
        await expect.poll(formEdges, { timeout: RENDER_TIMEOUT_MS }).not.toBeNull();
        const [left, right] = (await formEdges())!;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(SCREENS[1].width);
        const faults = (await page.evaluate(auditPage)).filter(({ region }) => region === "page");
        expect(faults).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it("scrolls a wide table under its first column, and not the page", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(SCREENS[1]);
        await page.goto(`${demo!.origin}${ofProject("/evals")}`);
        expect(await rendered(page)).toBe(true);
        await page.locator(TABS).filter({ hasText: "Test set" }).tap();
        const seen = await page.locator('[data-report-page] [data-slot="table-container"]').first().evaluate((box) => {
          const first = box.querySelector("tbody td")!;
          const before = first.getBoundingClientRect().left;
          box.scrollLeft = box.scrollWidth;
          window.scrollTo({ left: 100 });
          return {
            moved: box.scrollLeft > 0,
            shift: Math.round(first.getBoundingClientRect().left - before),
            page: window.scrollX,
            chained: getComputedStyle(box).overscrollBehaviorX,
          };
        });
        expect(seen).toEqual({ moved: true, shift: 0, page: 0, chained: "contain" });
      } finally {
        await context.close();
      }
    });
  });

  describe("a planted fault", () => {
    let context: BrowserContext | null = null;
    let page: Page;

    beforeAll(async () => {
      context = await phone();
      page = await context.newPage();
    });
    afterAll(async () => {
      await context?.close();
    });

    /** Puts a page with this body in the browser. */
    const plant = (body: string): Promise<void> =>
      page.setContent(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
         <style>* { box-sizing: border-box } body { margin: 0; font: 16px/1.4 sans-serif }</style></head><body>${body}</body></html>`,
      );

    /** What the suite would say of a page with this body. */
    async function problemsOf(body: string, path = ofProject("/planted"), knownFaults: readonly string[] = []): Promise<string[]> {
      await plant(body);
      const findings = await page.evaluate(auditPage);
      return verdict(path, findings.map((finding) => ({ ...finding, width: SCREENS[0].width })), knownFaults);
    }

    const TALL = "display:block;width:120px;height:40px";
    const FIELD = "display:block;width:200px;height:40px;font-size:16px";
    const inDialog = (form: string): string => `<div data-slot="dialog-content" style="position:fixed;inset:16px;background:#fff">${form}</div>`;

    it.each([
      ["sideways", "div#wide-box", `<div id="wide-box" style="width:600px;height:20px"></div>`],
      ["cut-off", "p#long-line", `<div style="overflow:hidden"><p id="long-line" style="white-space:nowrap;margin:0">${"many words in a row ".repeat(8)}</p></div>`],
      [
        "cut-off",
        "p#far-dots",
        `<div style="overflow:hidden"><p id="far-dots" style="width:600px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${"many words in a row ".repeat(8)}</p></div>`,
      ],
      [
        "sideways",
        'div[data-slot="dialog-content"]#wide-dialog',
        `<div id="wide-dialog" data-slot="dialog-content" style="position:fixed;inset:16px;overflow-y:auto"><div style="width:500px;height:20px"></div></div>`,
      ],
      ["cut-off", "button#off-edge", `<div style="overflow:hidden"><button id="off-edge" style="${TALL};margin-left:340px">Save</button></div>`],
      ["squeezed", "p#thin-text", `<p id="thin-text" style="width:40px">one two three four five</p>`],
      ["covered", "button#under", `<div style="position:relative"><button id="under" style="${TALL}">Save</button><div id="lid" style="position:absolute;inset:0"></div></div>`],
      [
        "covered",
        "button#half",
        `<button id="half" role="tab" style="${TALL}">Inbox</button><div style="position:relative;margin-top:-16px;height:80px;background:#fff"></div>`,
      ],
      [
        "covered",
        "button#spilled",
        `<div role="tablist" style="height:20px"><button id="spilled" role="tab" style="${TALL};position:relative">Inbox</button></div><div style="height:80px;background:#eee">A card</div>`,
      ],
      ["covered", "button#under-off", `<div style="position:relative"><button id="under-off" disabled style="${TALL};pointer-events:none">Save</button><div style="position:absolute;inset:0"></div></div>`],
      ["tap-target", "button#short", `<button id="short" style="height:20px;padding:0">Save</button>`],
      ["tap-target", "a#lone-link", `<div><a id="lone-link" href="#x">Open</a></div>`],
      ["input-zoom", "input#small-type", `<input id="small-type" style="font-size:14px;height:40px">`],
      ["overlap", "input#first-field", inDialog(`<input id="first-field" style="${FIELD}"><input style="${FIELD};margin-top:-20px">`)],
      [
        "overlap",
        'label[data-slot="label"]#field-title',
        inDialog(`<label id="field-title" data-slot="label" style="display:block;height:20px">Prompt</label><textarea style="${FIELD};margin-top:-10px"></textarea>`),
      ],
    ])("of %s is named: %s", async (rule, element, body) => {
      const problems = await problemsOf(body);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`/planted at 390px: ${rule}: ${element}`);
    });

    it.each([
      [
        "a short button with a taller hit area",
        `<style>#hit { position: relative; height: 20px; padding: 0 } #hit::after { content: ""; position: absolute; inset: -8px 0 }</style>
         <div style="padding:40px"><button id="hit">Save</button></div>`,
      ],
      ["a link in a sentence", `<p>Read <a href="#x">the guide</a> before you start.</p>`],
      ["a wide table that scrolls in its own box", `<div style="overflow-x:auto"><table style="width:900px"><tr><td>First</td><td>Last</td></tr></table></div>`],
      [
        "a text that ends in an ellipsis",
        `<p style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${"many words in a row ".repeat(8)}</p>`,
      ],
      [
        "a checkbox inside a label tall enough to tap",
        `<label style="display:flex;align-items:center;height:36px"><button role="checkbox" style="width:16px;height:16px;padding:0"></button>Notify me</label>`,
      ],
      ["a text cut by a box that ends inside the screen", `<div style="width:200px;overflow:hidden;white-space:nowrap">${"many words in a row ".repeat(8)}</div>`],
      ["a label for screen readers only", `<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:normal">Opens a new window</span>`],
      ["what an open dialog covers", `<button style="height:20px;padding:0">Save</button><div data-slot="dialog-content" style="position:fixed;inset:0;background:#fff">Sure?</div>`],
      [
        "a dialog's checkbox inside its own label",
        inDialog(
          `<label data-slot="label" style="display:flex;align-items:center;height:36px"><button role="checkbox" style="width:16px;height:16px;padding:0"></button>Notify me</label>`,
        ),
      ],
      [
        "fields scrolled under a dialog's fixed foot, which has a field too",
        inDialog(
          `<div style="position:absolute;inset:0;overflow-y:auto">${`<input style="${FIELD}">`.repeat(40)}</div>
           <div style="position:absolute;inset:auto 0 0;height:60px;background:#fff"><input style="${FIELD}"></div>`,
        ),
      ],
    ])("is not seen in %s", async (_what, body) => {
      expect(await problemsOf(body)).toEqual([]);
    });

    it("of a first line is seen in a field too, and of the notice only where one is due, as on the Intake page", async () => {
      const limits = { firstLine: FIRST_LINE_MAX, gutter: GUTTER, notice: false };
      const framed = (top: number, attributes: string): string =>
        `<header data-frame-header style="height:48px"><h1 style="margin:0">Intake</h1></header>
         <main data-page-body><input ${attributes} style="${FIELD};margin-top:${top}px"><p style="margin:200px 0 0">Rows</p></main>`;
      const faultsOf = async (body: string, notice = false): Promise<string[]> => {
        await plant(body);
        return page.evaluate(auditPageFrame, { ...limits, notice });
      };
      expect(await faultsOf(framed(10, 'placeholder="Search"'))).toEqual([]);
      expect(await faultsOf(framed(10, 'value="INT-148"'))).toEqual([]);
      expect(await faultsOf(framed(100, 'placeholder="Search"'))).toEqual(['the first line, "Search", starts at 148px']);
      // An empty field says nothing: the first line is the text far under it.
      expect(await faultsOf(framed(10, ""))).toEqual([expect.stringContaining('the first line, "Rows"')]);
      expect(await faultsOf(framed(10, 'placeholder="Search"'), true)).toEqual([expect.stringContaining("the harness notice is not shown")]);
    });

    it("in the page's header fails even when the page's line is listed", async () => {
      const header = `<header data-frame-header><button id="menu" style="height:20px;padding:0">Menu</button></header>`;
      const problems = await problemsOf(header, ofProject("/backlog"), ["/backlog tap-target"]);
      expect(problems).toContainEqual(expect.stringContaining("/backlog at 390px: tap-target: button#menu"));
    });

    it("leaves the page as it was", async () => {
      await problemsOf(`<div style="height:3000px"></div><button id="last" style="height:20px">Save</button>`);
      const left = await page.evaluate(() => ({ top: window.scrollY, styles: document.querySelectorAll("style").length }));
      expect(left).toEqual({ top: 0, styles: 1 });
    });

    describe("of length", () => {
      const SCREEN = SCREENS[0].height;
      const tall = (px: number): string => `<div style="height:${px}px"></div>`;
      const scroller = (height: number, inside: string): string => `<div style="height:${height}px;overflow-y:auto">${inside}</div>`;
      const sheetOf = (inside: string): string => `<div data-slot="sheet-content" style="position:fixed;inset:0;overflow-y:auto;background:#fff">${inside}</div>`;
      const lengthWith = async (body: string, what: "page" | "sheet" = "page"): Promise<number> => {
        await plant(body);
        return page.evaluate(measureLength, what);
      };
      const inThree = (px: number): string[] => lengthProblems("/planted", px, SCREEN, { "/planted": 3 });

      it.each([
        ["a page of 3000px", "page", tall(3000), 3000],
        ["a page of one screen whose list scrolls in a box", "page", scroller(400, tall(3000)), SCREEN + 2600],
        ["an open sheet of 3000px", "sheet", sheetOf(tall(3000)), 3000],
        ["an open sheet whose list scrolls in a box", "sheet", sheetOf(scroller(400, tall(3000))), SCREEN + 2600],
      ] as const)("fails a budget of three screens: %s", async (_what, what, body, px) => {
        const measured = await lengthWith(body, what);
        expect(measured).toBe(px);
        expect(inThree(measured)).toEqual([`/planted is ${Math.ceil((px / SCREEN) * 10) / 10} screens long, over its budget of 3`]);
      });

      it("is not seen in a short page, which is one screen", async () => {
        const measured = await lengthWith(tall(200));
        expect(measured).toBe(SCREEN);
        expect(inThree(measured)).toEqual([]);
      });

      it.each([
        ["beside each other count once, as the longest", `<div style="display:grid;grid-template-columns:1fr 1fr">${scroller(400, tall(900))}${scroller(400, tall(1000))}</div>`, 600],
        ["one under another add up", scroller(400, tall(900)) + scroller(400, tall(1000)), 1100],
        ["one inside another add up", scroller(400, scroller(300, tall(1000)) + tall(500)), 1100],
        ["beside a stack of two count as the longer way down", `<div style="display:grid;grid-template-columns:1fr 1fr">${scroller(400, tall(1000))}<div>${scroller(200, tall(600))}${scroller(200, tall(600))}</div></div>`, 800],
        ["that nobody sees count for nothing", `<div style="visibility:hidden">${scroller(400, tall(900))}</div><div style="height:0;overflow:hidden">${scroller(400, tall(900))}</div>`, 0],
      ])("takes boxes that scroll %s", async (_what, body, extra) => {
        expect(await lengthWith(body)).toBe(SCREEN + extra);
      });

      it("does not count the document's own scroller twice", async () => {
        expect(await lengthWith(`<style>html, body { height: 100% } body { overflow-y: auto }</style>${tall(3000)}`)).toBe(3000);
      });

      it("does not count an open sheet with the page, or the demo's bar", async () => {
        expect(await lengthWith(tall(200) + sheetOf(tall(3000)))).toBe(SCREEN);
        expect(await lengthWith(`${tall(200)}<div data-demo-banner style="height:900px"></div>`)).toBe(SCREEN);
      });

      it("of a sheet needs one open", async () => {
        await expect(lengthWith(tall(200), "sheet")).rejects.toThrow("no sheet or dialog is open");
      });

      it("leaves the page as it was", async () => {
        await lengthWith(tall(3000) + sheetOf(scroller(400, tall(3000))), "sheet");
        await page.evaluate(measureLength, "page" as const);
        const left = await page.evaluate(() => ({ top: window.scrollY, styles: document.querySelectorAll("style").length }));
        expect(left).toEqual({ top: 0, styles: 1 });
      });
    });
  });

  describe("the sheets", () => {
    it("are the only ones PHONE_BUDGET names", () => {
      const possible = SHEETS.map(({ sheet, path }) => budgetLine(path, { sheet }));
      expect(SHEET_BUDGETS.filter((line) => !possible.includes(line))).toEqual([]);
    });
  });
});
