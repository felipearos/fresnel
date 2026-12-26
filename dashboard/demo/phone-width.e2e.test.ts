// @vitest-environment node
/**
 * Every main page of the dashboard is usable at the width of a phone, in a
 * real browser (#863).
 *
 * The suite builds the demo, opens each page of its `kitchen-sink` project
 * (the one that holds every state the pages draw) on a touch screen 390 px
 * wide, measures it with `auditPage` (`phone-audit.ts`), narrows the same
 * document to 360 px and measures it again. Only a browser knows where a line
 * wraps, what a tap lands on, and what passes the edge of the screen.
 *
 * A page that breaks a rule today is listed in `KNOWN_FAULTS`, one line per
 * page and rule, under the ticket that fixes it. The list only shrinks: a line
 * whose fault is gone fails the suite until it is deleted, and what every page
 * shares (header, banners, sidebar, dialogs, toasts) cannot be listed at all.
 *
 * The pages come from `PHONE_PAGES`, which is compared with the route tree: a
 * new page is audited, or says in `NOT_AUDITED` why it is not.
 *
 * A page also has a length budget, in screens (`PHONE_BUDGET`, #989): its
 * height as it opens, plus what the boxes that scroll inside it hide. So do the
 * tabs of the pages that have them; a sheet may have one. The numbers only go
 * down, and a page without one fails.
 *
 * The sheets the settings are edited in are opened too (#867), measured the
 * same way and again with a keyboard's worth of the screen gone; a chip's
 * remove button and a tap on a help button have tests of their own.
 *
 * Every wait is a bounded predicate, never a fixed sleep (AGENTS.md, house
 * rule 4), and one run reports the problems of every page together.
 *
 * With no chromium on the host the browser half is skipped; that a CI host has
 * one is `click-through.e2e.test.ts`'s to check.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryHistory } from "@tanstack/react-router";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type TestContext } from "vitest";

import type { AutomationsView, EvalInboxWriteResult, EvalStartResult, FrontierRead, ProjectReposResult, ProjectUsageReport } from "../contracts";
import { findChromium } from "../e2e-chromium";
import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import type { IntakeTicketView, IntakeView } from "../contracts";
import { applyFilters, FILTER_FIELDS, filterOptions, NO_FILTERS, optionLabel, rowDate, rowNumber, sortTickets, TICKET_SORT_CHOICES, TICKET_SORTS, ticketCount, ticketFields, ticketNumbers, TICKET_TABS, ticketsOf } from "../ui/intake-model";
import { intakeSignal } from "../ui/intake-signal-model";
import { trailEntries } from "../ui/intake-trail";
import { createRouterFor, type RoutePages } from "../ui/route-tree";
import { FACTORY_SECTIONS, PROJECT_SECTIONS } from "../ui/settings-sections";
import { TOAST_MS } from "../ui/toast-model";
import { RENDER_TIMEOUT_MS, rendered, serve, type BuiltDemo } from "./built-demo";
import { SHOWCASE_ID } from "./page-context";
import {
  auditPage,
  auditPageFrame,
  budgetFaults,
  budgetLine,
  controlsUnderInsets,
  FIRST_LINE_MAX,
  GUTTER,
  type Insets,
  lengthProblems,
  measureLength,
  PHONE_RULES,
  ruleLine,
  verdict,
  type WidthFinding,
} from "./phone-audit";
import { DEMO_CLOCK_PATH } from "./router";
import { SHOWCASE_ROSTER } from "./showcase";
import { DEMO_SEED, DEMO_SPEED } from "./world";

subprocessSuite("builds the demo with bun, serves it and drives a headless chromium", 240_000);

const CHROMIUM = findChromium();

/** The screens a page is measured on, widest first: each page is loaded once, then narrowed. */
const SCREENS = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
] as const;

/** How many pages are open at once: each is a renderer, on a host that may be carrying the loops. */
const PAGES_AT_ONCE = 4;

/**
 * How long the walk may keep opening pages, of its 240s budget: past this it
 * reports what it skipped, rather than being killed before it says anything.
 */
const WALK_DEADLINE_MS = 140_000;

/** And how long one page may take before it is given up: with one wait of 30s still running then, 230s at worst. */
const PAGE_DEADLINE_MS = 60_000;

const ofProject = (page: string): string => `/p/${SHOWCASE_ID}${page}`;

/** Every page the suite measures, by its address. */
const PHONE_PAGES: readonly string[] = [
  ...[
    "/",
    `/loops/${SHOWCASE_ROSTER[0]!.name}`,
    "/notifications",
    "/backlog",
    "/ci",
    "/usage",
    "/learnings",
    "/evals",
    "/ownership",
    "/reconciliation",
    "/labels",
    "/intake",
    ...PROJECT_SECTIONS.map(({ id }) => `/settings/${id}`),
  ].map(ofProject),
  "/factory",
  ...FACTORY_SECTIONS.map(({ id }) => `/settings/${id}`),
];

/** The page that stands alone, for the team that reports: it has no notice about the harness. */
const INTAKE = ofProject("/intake");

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

/**
 * What the pages break today, one line per page and rule, under the ticket
 * that fixes it. Delete a line when its fault is fixed; never add one for a
 * page that passed.
 */
const KNOWN_FAULTS: readonly string[] = [];

/**
 * The pages of tabs: the tabs each opens with, by the names drawn on them, and
 * the other scopes of its spend, picked from a menu, which have tabs of their own.
 */
const TABBED = [
  { page: "/evals", tabs: ["Runs", "Inbox", "Proposals", "Test set", "Suggestions"], choices: [] },
  { page: "/usage", tabs: ["Tasks", "Loops", "Models", "Days"], choices: ["All projects", "This machine"] },
] as const;

/** The rows a loop's page folds its sections into on a phone, in order (#1008). */
const LOOP_ROWS = ["Activity", "Issues", "Repositories", "Plugins", "Notifications", "Raw log", "Cost", "Runs", "Control history", "Run"] as const;

/** The views of All projects, by their names in a phone's bottom bar and on a desktop's tabs. */
const FACTORY_PHONE_VIEWS = ["Overview", "Agents", "Pipeline"] as const;
const FACTORY_WIDE_VIEWS = ["Overview", "Inbox", "Matrix", "Pipeline", "Timeline", "Lanes"] as const;

/**
 * How long each page may be, in screens of 390 by 844, as it opens: no fold
 * opened, nothing tapped but the tab. A number only goes down: the ticket that
 * shortens a page lowers it, and none is raised to let a page grow. Every page
 * and every tab has a line; a sheet may have one, as those
 * did that were over two screens when the check was added (#989).
 *
 * A length still differs by a few px from host to host: `FONTS` holds the
 * latin letters only, so an arrow has the width of the host's own, and a line
 * may wrap for it. A page that close under a number takes the next one.
 */
const PHONE_BUDGET: Readonly<Record<string, number>> = {
  "/": 2.5,
  "/loops/ada": 1.3,
  "/notifications": 1.3,
  "/backlog": 1.3,
  "/ci": 1.3,
  "/usage": 2.2,
  "/learnings": 1,
  "/evals": 1.5,
  "/ownership": 1,
  "/reconciliation": 1,
  "/labels": 1.2,
  "/settings/general": 1.4,
  // Its Run all ends another way every three minutes: 2.8 screens as most, 3.6 with a failed or timed out gate's output open.
  "/settings/gates": 3.7,
  "/settings/worktrees": 4,
  "/settings/agents": 1.4,
  "/settings/connectors": 2.5,
  "/settings/prompts": 1,
  "/settings/danger": 1,
  "/intake": 1.5,
  "factory:/factory": 1.5,
  "factory:/settings/general": 1,
  "factory:/settings/accounts": 1,
  "factory:/settings/automations": 1.2,
  "factory:/settings/notifications": 1.5,
  "/evals tab Runs": 1.5,
  "/evals tab Test set": 15,
  "/evals tab Suggestions": 8.5,
  "/evals tab Inbox": 4.5,
  // 6.98 screens with one host's arrow and 7.01 with another's, as on CI: see above.
  "/evals tab Proposals": 7.5,
  "/usage tab Tasks": 2.2,
  "/usage tab Loops": 2.6,
  "/usage tab Models": 1.9,
  // 2 px under two screens with the suite's fonts: see above.
  "/usage tab Days": 2.1,
  "factory:/factory tab Overview": 1.5,
  "factory:/factory tab Agents": 2.0,
  "factory:/factory tab Pipeline": 2.5,
  "/loops/ada sheet models": 2.5,
  "/ sheet difficulty routing": 2.5,
  "/ sheet verifier": 2.5,
  "/settings/connectors sheet add connector": 2.5,
  // 5 px under one screen with the suite's fonts: a line that wraps on another host would be over it.
  "/backlog?ticket=4102 sheet ticket": 1.1,
  "/backlog?pull=7102 sheet pull request, Summary": 1.8,
  "/backlog?pull=7102 sheet pull request, Timeline": 1.2,
  "/backlog?pull=7102 sheet pull request, Code": 1,
};

/** The lines `PHONE_BUDGET` must have: every page, every tab. */
const BUDGETED: readonly string[] = [
  ...PHONE_PAGES.map((path) => budgetLine(path)),
  ...TABBED.flatMap(({ page, tabs }) => tabs.map((tab) => budgetLine(ofProject(page), { tab }))),
  ...FACTORY_PHONE_VIEWS.map((tab) => budgetLine("/factory", { tab })),
];

/** The lines of sheets, which are checked beside the list of the sheets. */
const SHEET_BUDGETS = Object.keys(PHONE_BUDGET).filter((line) => /^\S+ sheet /.test(line));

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

describe("the pages measured at phone width", () => {
  it("are every route the shell draws, but the ones left out with a reason", () => {
    const missing = undecidedRoutes(routes(), PHONE_PAGES, NOT_AUDITED);
    expect(missing, "add each to PHONE_PAGES, or to NOT_AUDITED with the reason").toEqual([]);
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

  it("would be reported without a budget, and so would a budget for nothing or of no number of screens", () => {
    const lines = { required: ["/ci", "/evals tab Runs"], possible: ["/ci", "/evals tab Runs", "/ sheet reviewer"] };
    expect(budgetFaults({ "/ci": 2, "/evals tab Runs": 1.5, "/ sheet reviewer": 1 }, lines)).toEqual([]);
    expect(budgetFaults({ "/ci": 2 }, lines)).toEqual(["/evals tab Runs: has no line in PHONE_BUDGET"]);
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
    expect(lengthProblems("/new", 3200, 1000, budget)).toEqual(["/new: has no line in PHONE_BUDGET (it is 3.2 screens long)"]);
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
      "/backlog tap-target passes now: remove its line from KNOWN_FAULTS",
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

/** Waits until the page is laid out at `width`: fonts in, and the same height on several frames running. */
async function settled(page: Page, width: number): Promise<void> {
  await page.waitForFunction(
    (wanted) => {
      const seen = window as Window & { __phoneLayout?: { key: string; frames: number } };
      const root = document.documentElement;
      const key = `${root.clientWidth}x${root.scrollHeight}`;
      const last = seen.__phoneLayout;
      const frames = last?.key === key ? last.frames + 1 : 0;
      seen.__phoneLayout = { key, frames };
      // The layout's width, not `innerWidth`: that one grows with a page too wide for the screen.
      return root.clientWidth === wanted && document.fonts.status === "loaded" && frames >= 2;
    },
    width,
    { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
  );
}

describe.skipIf(CHROMIUM === null)("the built demo on a phone", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ralph-demo-phone-"));
  const dist = join(scratch, "dist");
  let demo: BuiltDemo | null = null;
  let browser: Browser | null = null;

  /**
   * The shell names Geist, which few hosts have, and falls back to the host's
   * own font: a line a few px too wide on a loop's host fitted under CI's, and
   * its known fault then "passed". So the suite brings the fonts, the landing
   * page's, under the names the shell asks for first.
   */
  const FONTS = [
    { family: "Geist", file: "inter-latin-wght-normal.woff2" },
    { family: "Geist Mono", file: "jetbrains-mono-latin-wght-normal.woff2" },
  ].map(({ family, file }) => ({
    family,
    data: readFileSync(join(import.meta.dirname, "../site/public/fonts", file)).toString("base64"),
  }));

  const phone = async (): Promise<BrowserContext> => {
    const context = await browser!.newContext({ viewport: SCREENS[0], hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
    await context.addInitScript((fonts) => {
      for (const { family, data } of fonts) {
        // From bytes, not a URL: such a face is ready at once, so no page is measured before it.
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        document.fonts.add(new FontFace(family, bytes, { weight: "100 900" }));
      }
    }, FONTS);
    return context;
  };

  /**
   * A phone whose simulated factory stands still at its start. The demo runs at
   * ten times real time, and All projects draws its busy projects: with the
   * clock on, a page's length would depend on how slow the host is.
   */
  const stillPhone = async (): Promise<BrowserContext> => stoodStill(await phone());

  /** The same for a context of any other screen. */
  const stoodStill = async (context: BrowserContext): Promise<BrowserContext> => {
    await context.addInitScript(
      ({ seed, speed }) => {
        // `STORAGE_KEY` of `boot.ts`, which only runs in a browser. Kept over the pages of one context, as a visitor's is.
        const key = "software-factory.demo";
        if (localStorage.getItem(key) !== null) return;
        const origin = Date.now();
        localStorage.setItem(key, JSON.stringify({ seed, origin, commands: [], edits: [], clock: { speed, paused: true, anchorReal: origin, anchorSim: 0 } }));
      },
      { seed: DEMO_SEED, speed: DEMO_SPEED },
    );
    return context;
  };

  /** The Factory's settings are read through the project used last. This one was on the showcase, which holds every state. */
  const showcased = async (context: BrowserContext): Promise<BrowserContext> => {
    // `LAST_PROJECT_KEY` of `app.tsx`.
    await context.addInitScript((project) => void localStorage.setItem("ralph.dashboard.lastProject", project), SHOWCASE_ID);
    return context;
  };

  beforeAll(async () => {
    execFileSync(bunPath(), [join(import.meta.dirname, "build.ts"), dist], { stdio: "pipe" });
    demo = await serve(dist);
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await demo?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  /** What is wrong with the length of the page, or of the sheet open on it, as it stands on the first screen. */
  async function lengthOf(page: Page, line: string, what: "page" | "sheet" = "page"): Promise<string[]> {
    return lengthProblems(line, await page.evaluate(measureLength, what), SCREENS[0].height, PHONE_BUDGET);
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

  /**
   * Waits until the open sheet is drawn and stands still: its form is a chunk
   * of its own that then waits for a read, and it slides in when it opens and
   * again after each `auditPage`, which stops every animation while it measures.
   */
  async function still(page: Page): Promise<void> {
    await page.waitForFunction(
      () => {
        const sheet = [...document.querySelectorAll<HTMLElement>('[data-slot="sheet-content"], [data-slot="dialog-content"]')].at(-1);
        if (sheet === undefined || sheet.innerText.trim() === "" || sheet.querySelector('[data-slot="skeleton"]') !== null) return false;
        return sheet.getAnimations().every(({ playState }) => playState === "finished");
      },
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
    );
  }

  /** Two frames on: what the page holds now, or an event set off, has been drawn. */
  const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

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

  /** The menu beside the title of Usage's Spend section; it is named by the scope chosen in it. */
  const spendScopeOf = (page: Page): Locator => page.getByRole("button", { name: /^Spend scope: / });

  /** Picks a scope of Usage's spend from its menu, and waits until the menu is gone: it holds the page still while it is open. */
  async function pickSpendScope(page: Page, label: string): Promise<void> {
    await spendScopeOf(page).tap();
    await page.getByRole("menuitemradio", { name: label, exact: true }).tap();
    await page.getByRole("menu").waitFor({ state: "detached" });
    await expect.poll(() => spendScopeOf(page).getAttribute("aria-label"), { timeout: RENDER_TIMEOUT_MS }).toBe(`Spend scope: ${label}`);
  }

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
        await page.locator('[data-report-page] td:nth-child(4) button').first().tap();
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
        await page.goto(`${demo!.origin}${ofProject("/usage")}`);
        expect(await rendered(page)).toBe(true);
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

  /** Runs `use` on a fresh phone at `path`, once per screen, each of them drawn and laid out. */
  async function onEachScreen(path: string, use: (page: Page, width: number) => Promise<void>, open: () => Promise<BrowserContext> = phone): Promise<void> {
    const context = await open();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await settled(page, screen.width);
        await use(page, screen.width);
      }
    } finally {
      await context.close();
    }
  }

  /**
   * Runs `check` on a fresh phone at `path`, with a count of the commands the
   * page sent. While `__hold` is set, their answers wait for `__release`;
   * `__views` counts the answers of the controls' own read. The plugin check a
   * loop's page runs by itself is a POST too, and no command.
   */
  async function onCommandsAt(path: string, check: (page: Page, sent: () => Promise<number>) => Promise<void>, screen: (typeof SCREENS)[number] = SCREENS[0]): Promise<void> {
    const context = await phone();
    try {
      await context.addInitScript(() => {
        const at = window as unknown as { __commands: number; __views: number; __hold: boolean; __release: () => void };
        let release = (): void => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        Object.assign(at, { __commands: 0, __views: 0, __hold: false, __release: release });
        let inner = window.fetch;
        const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
          if (init?.method === "POST" && !pathname.endsWith("/doctor")) {
            at.__commands += 1;
            if (at.__hold) await released;
          }
          const answered = await inner(input, init);
          if (pathname.endsWith("/controls")) at.__views += 1;
          return answered;
        };
        Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await page.setViewportSize(screen);
      await page.goto(`${demo!.origin}${path}`);
      await check(page, () => page.evaluate(() => (window as unknown as { __commands: number }).__commands));
    } finally {
      await context.close();
    }
  }

  /**
   * The element's box; a control that is not drawn fails here, by name. It asks
   * again first: a loading shape can give way to the real control between
   * finding it and measuring it, and it then has no box (Add agent, #1067).
   * Not with `expect.poll`, which fails in a concurrent test once another ends.
   */
  async function boxOf(control: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
    const deadline = Date.now() + RENDER_TIMEOUT_MS;
    for (;;) {
      const box = await control.boundingBox();
      if (box !== null) return box;
      if (Date.now() > deadline) throw new Error(`${control} is not drawn`);
      await control.page().waitForTimeout(50);
    }
  }

  it("has no fault in any view of All projects, each opened from the bottom bar, nor in the menu behind More", async () => {
    const problems: string[] = [];
    await onEachScreen("/factory", async (page, width) => {
      const audit = async (what: string): Promise<void> => {
        const findings = await page.evaluate(auditPage);
        problems.push(...verdict("/factory", findings.map((finding) => ({ ...finding, width })), KNOWN_FAULTS).map((problem) => `${what}: ${problem}`));
      };
      expect(await labelsOf(placesOf(page))).toEqual([...FACTORY_PHONE_VIEWS, "More"]);
      // A stored world the demo no longer reads would run, and the lengths with it.
      expect(await page.evaluate(async (path) => (await fetch(path)).json(), DEMO_CLOCK_PATH)).toMatchObject({ paused: true, elapsedMs: 0 });
      for (const [at, name] of [...FACTORY_PHONE_VIEWS, "Overview"].entries()) {
        await viewOf(page, name).tap();
        await page.locator(`[data-floor-view="${name.toLowerCase()}"]`).waitFor();
        expect(await labelsOf(chosenOf(page))).toEqual([name]);
        expect(await page.getByRole("tablist").count(), `${name} has tabs`).toBe(0);
        expect(await rendered(page)).toBe(true);
        await settled(page, width);
        if (width === SCREENS[0].width && at < FACTORY_PHONE_VIEWS.length) problems.push(...(await lengthOf(page, budgetLine("/factory", { tab: name }))));
        await audit(name);
      }
      await moreOf(page).tap();
      await menuOf(page).waitFor();
      await panelsStill(page);
      await audit("the menu");
    }, stillPhone);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  describe("the New run sheet (#1052)", () => {
    const EVALS = ofProject("/evals");
    const newRun = (page: Page): Locator => page.locator("[data-action-bar]").getByRole("button", { name: "New run" });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]");
    /** The folds of the sheet, in its order: the arms, then Judging & limits. */
    const foldsOf = (page: Page): Locator => sheetOf(page).locator('[data-slot="collapsible-trigger"]');
    const armOf = (page: Page, index: number): Locator => sheetOf(page).locator('[data-slot="collapsible"]').nth(index);
    /** An arm's Name: its label also holds the problem, so it is found by its place. */
    const nameOf = (page: Page, index: number): Locator => armOf(page, index).locator("input").first();
    const prsOf = (page: Page): Locator => sheetOf(page).getByPlaceholder("2731, 2740");
    const foldStates = (page: Page): Promise<(string | null)[]> => foldsOf(page).evaluateAll((all) => all.map((fold) => fold.getAttribute("aria-expanded")));
    const expectFolds = (page: Page, open: readonly boolean[]): Promise<void> =>
      expect.poll(() => foldStates(page), { timeout: RENDER_TIMEOUT_MS }).toEqual(open.map(String));

    /** The demo's own bar covers the foot of a sheet; no phone has it. */
    const withoutBanner = async (page: Page): Promise<void> => {
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
    };

    /** Runs `check` on the drawn page of a context of its own, so no typed form is left from another. */
    async function onEvals(screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await withoutBanner(page);
        await settled(page, screen.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    async function openForm(page: Page): Promise<void> {
      await newRun(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    async function closeForm(page: Page): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    async function choose(page: Page, field: string, option: string): Promise<void> {
      await sheetOf(page).getByRole("combobox", { name: field, exact: true }).tap();
      await page.getByRole("option", { name: option, exact: true }).tap();
      await page.getByRole("listbox").waitFor({ state: "detached" });
    }

    async function expectInScreen(page: Page, control: Locator, what: string): Promise<void> {
      const screen = page.viewportSize()!;
      const { x, y, width, height } = await boxOf(control);
      expect([x >= 0, y >= 0, x + width <= screen.width + 1, y + height <= screen.height + 1], `${what} at ${screen.width} by ${screen.height}`).toEqual([true, true, true, true]);
    }

    /** Answers the page's two writes, which the demo refuses, and keeps what they sent. */
    async function answerWrites(page: Page, answers: { start?: EvalStartResult; add?: EvalInboxWriteResult; held?: boolean }): Promise<void> {
      await page.evaluate((given) => {
        const seen = window as Window & { __sent?: { path: string; body: unknown }[]; __answer?: () => void };
        seen.__sent = [];
        const held = given.held === true ? new Promise<void>((resolve) => { seen.__answer = resolve; }) : null;
        const real = window.fetch;
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          const answer = pathname.endsWith("/evals/start") ? given.start : pathname.endsWith("/evals/inbox/add") ? given.add : undefined;
          if (answer === undefined) return real(input, init);
          seen.__sent!.push({ path: pathname, body: JSON.parse(String(init?.body)) });
          await held;
          return Response.json(answer);
        }) as typeof window.fetch;
      }, answers);
    }
    /** Lets a held answer go. */
    const letAnswer = (page: Page): Promise<void> => page.evaluate(() => (window as Window & { __answer?: () => void }).__answer!());
    const sent = (page: Page): Promise<{ path: string; body: unknown }[]> =>
      page.evaluate(() => (window as Window & { __sent?: { path: string; body: unknown }[] }).__sent ?? []);

    it("leaves no field on the page, and keeps its button above the bottom bar while the page scrolls", async () => {
      await onEachScreen(EVALS, async (page, width) => {
        await withoutBanner(page);
        await settled(page, width);
        expect(await page.locator("[data-page-body]").count()).toBe(1);
        expect(await page.locator("[data-page-body]").locator("input, select, textarea, [role=combobox]").count()).toBe(0);
        const before = await boxOf(newRun(page));
        expect(before.height).toBeGreaterThanOrEqual(44);
        const scrolled = await page.evaluate(() => {
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
          return window.scrollY;
        });
        expect(scrolled).toBeGreaterThan(0);
        await settled(page, width);
        expect(await boxOf(newRun(page))).toEqual(before);
        expect(before.y + before.height).toBeLessThanOrEqual((await boxOf(page.locator("[data-bottom-bar]"))).y);
      }, stillPhone);
    });

    it("is off until the first read of the runs answers", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript(() => {
          const seen = window as Window & { __letGo?: () => void };
          const held = new Promise<void>((resolve) => {
            seen.__letGo = resolve;
          });
          // The demo puts its `fetch` in place before the page's first read, so this waits for that one and wraps it.
          let current = window.fetch;
          Object.defineProperty(window, "fetch", {
            configurable: true,
            get: () => current,
            set: (answered: typeof window.fetch) => {
              current = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
                if (/^\/api\/(.*\/)?evals$/.test(pathname)) await held;
                return answered(input, init);
              }) as typeof window.fetch;
            },
          });
        });
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        await newRun(page).waitFor();
        // The page's other reads are in, so only the held one keeps it off.
        await expect.poll(() => page.getByRole("tab", { name: /^Inbox/ }).textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Inbox\d+$/);
        expect(await newRun(page).isDisabled()).toBe(true);
        await page.evaluate(() => (window as Window & { __letGo?: () => void }).__letGo!());
        await expect.poll(() => newRun(page).isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      } finally {
        await context.close();
      }
    });

    it("has the tabs that wait for an answer in view with their counts, and the arrow keys take them as drawn", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const strip = page.locator("[data-tab-strip]");
        const whole = (): Promise<string[]> =>
          strip.evaluate((list) => {
            const outer = list.getBoundingClientRect();
            return [...list.children]
              .filter((tab) => tab.getBoundingClientRect().left >= outer.left - 1 && tab.getBoundingClientRect().right <= Math.min(outer.right, window.innerWidth) + 1)
              .map((tab) => tab.textContent ?? "");
          });
        await expect.poll(async () => (await whole()).slice(0, 3), { timeout: RENDER_TIMEOUT_MS }).toEqual(["Runs", expect.stringMatching(/^Inbox\d+$/), expect.stringMatching(/^Proposals\d+$/)]);

        const drawn = await strip.evaluate((list) =>
          [...list.children].sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((tab) => tab.firstChild?.textContent ?? ""),
        );
        const chosen = (): Promise<(string | undefined)[]> =>
          strip.evaluate((list) => [list.querySelector('[aria-selected="true"]')?.firstChild?.textContent ?? undefined, document.activeElement?.firstChild?.textContent ?? undefined]);
        await strip.getByRole("tab", { name: "Runs" }).focus();
        for (const name of drawn.slice(1)) {
          await page.keyboard.press("ArrowRight");
          await expect.poll(chosen, { timeout: RENDER_TIMEOUT_MS }).toEqual([name, name]);
        }
        expect(drawn).toEqual(["Runs", "Inbox", "Proposals", "Test set", "Suggestions"]);
      });
    });

    it.each(SCREENS)("opens on the source, one line for each arm and one for the judging, each opened by a tap, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        await openForm(page);
        expect(await sheetOf(page).getByRole("combobox", { name: "Source" }).innerText()).toBe("Merged PRs");
        expect(await foldsOf(page).allInnerTexts()).toEqual([
          "live, live, no overlay",
          "candidate, live, no overlay",
          expect.stringMatching(/^Judging & limits\s+opus, luna, \S.* · 2 repeats · 90-min cap$/),
        ]);
        await expectFolds(page, [false, false, false]);
        for (let at = 0; at < 3; at += 1) {
          expect(await armOf(page, at).locator("input").count()).toBe(0);
          expect((await boxOf(foldsOf(page).nth(at))).height).toBeGreaterThanOrEqual(44);
          await foldsOf(page).nth(at).tap();
          await expectFolds(page, [true, at >= 1, at >= 2]);
          await armOf(page, at).locator("input").first().waitFor();
        }
        expect(await nameOf(page, 0).inputValue()).toBe("live");
        expect(await nameOf(page, 1).inputValue()).toBe("candidate");
      });
    });

    it("keeps an arm with a problem open, and opens a closed one that gets a problem", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        await foldsOf(page).first().tap();
        await nameOf(page, 0).fill("");
        await armOf(page, 0).getByText("Name the arm", { exact: true }).waitFor();
        // Forced: the row says it is disabled, and a finger lands on it all the same.
        await foldsOf(page).first().tap({ force: true });
        await expectFolds(page, [true, false, false]);
        expect(await armOf(page, 0).getByText("Name the arm", { exact: true }).isVisible()).toBe(true);

        // The second arm is the one that repeats a name, though the first was typed in.
        await nameOf(page, 0).fill("candidate");
        await armOf(page, 1).getByText("Another arm is named candidate", { exact: true }).waitFor();
        await expectFolds(page, [true, true, false]);
        // Fixed, it stays open until it is tapped.
        await nameOf(page, 0).fill("live");
        await armOf(page, 1).getByText("Another arm is named candidate", { exact: true }).waitFor({ state: "detached" });
        await expectFolds(page, [true, true, false]);
        await foldsOf(page).nth(1).tap();
        await expectFolds(page, [true, false, false]);
      });
    });

    it("keeps each arm's own fold when the one before it is removed", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        await foldsOf(page).first().tap();
        // A new arm comes open.
        await sheetOf(page).getByRole("button", { name: "Arm", exact: true }).tap();
        await expectFolds(page, [true, false, true, false]);
        await sheetOf(page).getByRole("button", { name: "Remove arm live" }).tap();
        await expectFolds(page, [false, true, false]);
        expect((await foldsOf(page).allInnerTexts()).slice(0, 2)).toEqual(["candidate, live, no overlay", "arm-3, live, no overlay"]);
        expect(await nameOf(page, 1).inputValue()).toBe("arm-3");
        await foldsOf(page).first().tap();
        await sheetOf(page).getByRole("button", { name: "Remove arm candidate" }).tap();
        await expectFolds(page, [true, false]);
        expect(await sheetOf(page).getByRole("button", { name: "Remove arm arm-3" }).isDisabled()).toBe(true);
      });
    });

    it.each(SCREENS)("keeps the estimate, why Start is off and both buttons in the screen, with every field open, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        const { width } = screen;
        await openForm(page);
        await sheetOf(page).getByRole("button", { name: "Set them" }).tap();
        for (const fold of await foldsOf(page).all()) await fold.tap();
        await expectFolds(page, [true, true, true]);
        const estimate = footOf(page).getByText(/\d trials? · .* judge calls?$/);
        const check = async (): Promise<void> => {
          const body = await sheetOf(page).locator("[data-scroll-restoration-id]").evaluate((box) => {
            box.scrollTop = box.scrollHeight;
            return { hidden: box.scrollHeight - box.clientHeight, left: Math.round(box.scrollHeight - box.clientHeight - box.scrollTop), room: box.clientHeight };
          });
          expect(body.hidden).toBeGreaterThan(0);
          expect(body.left).toBeLessThanOrEqual(1);
          expect(body.room, "room left for the fields").toBeGreaterThan(100);
          await expectInScreen(page, estimate, "the estimate");
          await expectInScreen(page, footOf(page).getByText(/^Name the merged PR numbers/), "why Start is off");
          for (const name of ["Start", "Add to inbox"]) {
            const button = footOf(page).getByRole("button", { name, exact: true });
            await expectInScreen(page, button, name);
            expect(await button.isDisabled(), name).toBe(true);
          }
          const lines = await estimate.evaluate((text) => Math.round(text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight)));
          expect(lines, `lines of the estimate at ${width}px`).toBeLessThanOrEqual(2);
        };
        await check();
        if (width !== SCREENS[0].width) return;
        // What an open keyboard leaves.
        await page.setViewportSize({ width, height: 500 });
        await settled(page, width);
        await still(page);
        await check();
      });
    });

    it("draws the fields of each source, and no other's", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await openForm(page);
        const cap = sheetOf(page).getByLabel("Tickets (cap)");
        const cases = sheetOf(page).getByRole("combobox", { name: "Cases" });
        const drawn = async (): Promise<boolean[]> => [await prsOf(page).isVisible(), await cap.isVisible(), await cases.isVisible()];
        expect(await drawn()).toEqual([true, false, false]);

        await choose(page, "Source", "A clerk's person tickets");
        await cap.waitFor();
        expect(await drawn()).toEqual([false, true, false]);
        expect(await sheetOf(page).getByRole("combobox", { name: "Clerk" }).innerText()).toBe("clara");
        expect(await sheetOf(page).getByLabel("Since (optional)").isVisible()).toBe(true);
        expect(await sheetOf(page).getByLabel(/^Checkout of /).count()).toBe(2);

        await choose(page, "Source", "Test set");
        await cases.waitFor();
        expect(await drawn()).toEqual([false, false, true]);
        expect(await sheetOf(page).getByRole("checkbox").count()).toBe(0);
        await choose(page, "Cases", "Hand-picked");
        await sheetOf(page).getByRole("checkbox").first().waitFor();
        await footOf(page).getByText("Pick at least one case.").waitFor();
      });
    });

    it("turns Start on for a named PR, and keeps the number over a close and a reload", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const start = footOf(page).getByRole("button", { name: "Start", exact: true });
        await openForm(page);
        expect(await start.isDisabled()).toBe(true);
        await prsOf(page).fill("2731");
        await expect.poll(() => start.isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await closeForm(page);
        await openForm(page);
        expect(await prsOf(page).inputValue()).toBe("2731");
        await closeForm(page);

        await page.reload({ timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await withoutBanner(page);
        await openForm(page);
        expect(await prsOf(page).inputValue()).toBe("2731");
        expect(await start.isEnabled()).toBe(true);
      });
    });

    it.each(SCREENS)("closes on a started run and opens that run's sheet, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        // Behind "Show all", so its row is not on the page.
        const id = "eval-50";
        await answerWrites(page, { start: { ok: true, id } });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
        await sheetOf(page).getByRole("heading", { name: "PR #756", exact: true }).waitFor();
        expect(await prsOf(page).count()).toBe(0);
        await closeForm(page);
        expect(await page.getByText(`Started ${id}.`, { exact: true }).count()).toBe(1);
        expect(await sent(page)).toEqual([
          { path: `/api/p/${SHOWCASE_ID}/evals/start`, body: { plan: expect.objectContaining({ arms: expect.anything() }) } },
        ]);
      });
    });

    it("closes on a plan added to the inbox, says so over the runs, and sends the reason", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await answerWrites(page, { add: { ok: true } });
        await page.getByRole("button", { name: /^Show all \d+$/ }).tap();
        // From far down the runs, where what is said over them is out of sight.
        await page.evaluate(() => window.scrollTo({ top: 3000, behavior: "instant" }));
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).fill("After the release");
        await footOf(page).getByRole("button", { name: "Add", exact: true }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        const said = page.locator("[data-page-body]").getByText(/^Added to the inbox\./);
        await said.waitFor();
        await expect.poll(async () => (await boxOf(said)).y, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(48);
        await expectInScreen(page, said, "the answer");
        const { y, height } = await boxOf(said);
        expect(y + height).toBeLessThanOrEqual((await boxOf(page.locator('[data-record^="evals-run:"]').first())).y);
        // On the answer, and not on the button the sheet gives the focus back to.
        await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? ""), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Added to the inbox\./);
        expect(await sent(page)).toEqual([
          { path: `/api/p/${SHOWCASE_ID}/evals/inbox/add`, body: { plan: expect.objectContaining({ arms: expect.anything() }), reason: "After the release" } },
        ]);
      });
    });

    it.each(SCREENS)("stays open on a refusal of either send, with the words over the buttons, at $width px", async (screen) => {
      await onEvals(screen, async (page) => {
        await answerWrites(page, { start: { ok: false, why: "PR 2731 is not merged." }, add: { ok: false, why: "The inbox is full." } });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
        const notStarted = footOf(page).getByText("Not started: PR 2731 is not merged.");
        await notStarted.waitFor();
        await expectInScreen(page, notStarted, "the refusal to start");
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");

        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        const add = footOf(page).getByRole("button", { name: "Add", exact: true });
        await add.tap();
        const notAdded = footOf(page).getByText("Not added: The inbox is full.");
        await notAdded.waitFor();
        await expectInScreen(page, notAdded, "the refusal to add");
        await expectInScreen(page, add, "Add");
        expect(await notStarted.count()).toBe(0);
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
        expect(await prsOf(page).inputValue()).toBe("2731");
      });
    });

    it("keeps the open sheet, the send on its way and its answer when the phone is turned", async () => {
      await onEvals(SCREENS[0], async (page) => {
        await answerWrites(page, { add: { ok: false, why: "The inbox is full." }, held: true });
        await openForm(page);
        await prsOf(page).fill("2731");
        await footOf(page).getByRole("button", { name: "Add to inbox", exact: true }).tap();
        await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).fill("After the release");
        await footOf(page).getByRole("button", { name: "Add", exact: true }).tap();
        const adding = footOf(page).getByRole("button", { name: "Adding…", exact: true });
        await adding.waitFor();
        await page.setViewportSize({ width: 844, height: 390 });
        // The desktop's card is drawn under the sheet by now.
        await page.locator("[data-action-bar]").waitFor({ state: "detached" });
        expect(await adding.isDisabled()).toBe(true);
        expect(await footOf(page).getByRole("textbox", { name: "Why add to the inbox" }).inputValue()).toBe("After the release");
        await letAnswer(page);
        await footOf(page).getByText("Not added: The inbox is full.").waitFor();
        expect(await sent(page)).toHaveLength(1);
      });
    });

    it("opens a run that starts after the sheet was closed, from another tab too, and leaves a sheet opened since alone", async () => {
      await onEvals(SCREENS[0], async (page) => {
        const id = "eval-50";
        const tab = (name: RegExp): Locator => page.getByRole("tab", { name });
        const sendAndLeave = async (): Promise<void> => {
          await answerWrites(page, { start: { ok: true, id }, held: true });
          await openForm(page);
          await prsOf(page).fill("2731");
          await footOf(page).getByRole("button", { name: "Start", exact: true }).tap();
          await footOf(page).getByRole("button", { name: "Starting…", exact: true }).waitFor();
          await closeForm(page);
          await tab(/^Inbox/).tap();
          await newRun(page).waitFor({ state: "detached" });
        };
        await sendAndLeave();
        await letAnswer(page);
        const run = sheetOf(page).getByRole("heading", { name: "PR #756", exact: true });
        await run.waitFor();
        expect(await page.locator('[role="tab"][aria-selected="true"]').textContent()).toBe("Runs");
        await closeForm(page);
        // The focus goes back to the tabs, and the one that gets it is the one that shows.
        expect(await page.locator('[role="tab"][aria-selected="true"]').textContent()).toBe("Runs");

        await sendAndLeave();
        await tab(/^Runs/).tap();
        await openForm(page);
        await letAnswer(page);
        await expect.poll(async () => (await sent(page)).length, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        // The answer has been drawn once the form may send again; the run would come over it in the next frame.
        await footOf(page).getByRole("button", { name: "Start", exact: true }).waitFor();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await prsOf(page).waitFor();
        expect(await run.count()).toBe(0);
      });
    });

    it("is not on a desktop: the form is a card on the page, and the tabs keep their order", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const names = await page.locator("[data-tab-strip]").getByRole("tab").evaluateAll((tabs) => tabs.map((tab) => tab.firstChild?.textContent));
        expect(names).toEqual(["Runs", "Test set", "Suggestions", "Inbox", "Proposals"]);
        const card = page.locator('[data-page-body] [data-slot="card"]').filter({ hasText: "New A/B on a merged PR" });
        expect(await card.count()).toBe(1);
        expect(await card.getByPlaceholder("2731, 2740").isVisible()).toBe(true);
        expect(await card.getByRole("button", { name: "Start", exact: true }).isVisible()).toBe(true);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        expect(await page.getByRole("button", { name: "New run" }).count()).toBe(0);
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  /** What the tests of the eval runs and of their cases share. */
  function evalRuns() {
    const EVALS = ofProject("/evals");
    const rows = (page: Page): Locator => page.locator('[data-record^="evals-run:"]');
    const rowOf = (page: Page, dir: string): Locator => page.locator(`[data-record="evals-run:${dir}"]`);
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]");
    const foldOf = (page: Page, title: string): Locator => sheetOf(page).locator('[data-slot="fold"]').filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`^${title}`) }) });
    const headerOf = (page: Page, title: string): Locator => foldOf(page, title).getByRole("heading", { level: 3 }).getByRole("button");
    const showAll = (page: Page): Locator => page.locator("[data-page-body]").getByRole("button", { name: /^Show all \d+$/ });
    const said = (text: string): string => text.replace(/\s+/g, " ").trim();

    /** `before` runs ahead of the page's own code. */
    async function onRuns(screen: { width: number; height: number }, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await before?.(page);
        await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        // The demo's own bar covers the foot of a sheet; no phone has it.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await rows(page).first().waitFor();
        await check(page);
      } finally {
        await context.close();
      }
    }

    async function openRun(page: Page, dir: string): Promise<void> {
      if ((await rowOf(page, dir).count()) === 0) await showAll(page).tap();
      await rowOf(page, dir).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    async function closeRun(page: Page): Promise<void> {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    /** The scroll box of the view in sight: the run's stays under a case's, hidden. */
    const boxIn = (page: Page): Locator => sheetOf(page).locator("[data-scroll-restoration-id]:not([hidden])");
    /** What reaches past the side of the sheet's own box, which scrolls up and down only. */
    const sideways = (page: Page): Promise<number> => boxIn(page).evaluate((box) => box.scrollWidth - box.clientWidth);

    /** Answers one of the page's writes, which the demo refuses, and keeps what was sent. */
    async function answerWrite(page: Page, path: string, answer: unknown, held = false): Promise<void> {
      await page.evaluate(
        ([end, given, waits]) => {
          const seen = window as Window & { __sent?: unknown[]; __answer?: () => void };
          seen.__sent = [];
          const asked = waits ? new Promise<void>((resolve) => (seen.__answer = resolve)) : null;
          const real = window.fetch;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
            if (!pathname.endsWith(end)) return real(input, init);
            seen.__sent!.push(JSON.parse(String(init?.body)));
            await asked;
            return Response.json(given);
          }) as typeof window.fetch;
        },
        [path, answer, held] as const,
      );
    }
    /** Lets a `held` answer go. */
    const letAnswer = (page: Page): Promise<void> => page.evaluate(() => (window as Window & { __answer?: () => void }).__answer!());
    const sent = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as Window & { __sent?: unknown[] }).__sent ?? []);

    return { EVALS, rows, rowOf, sheetOf, footOf, foldOf, headerOf, showAll, said, onRuns, openRun, closeRun, boxIn, sideways, answerWrite, letAnswer, sent };
  }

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
        await page.locator("[data-page-body]").getByRole("button", { name: "nightly-31", exact: true }).first().click();
        await sheetOf(page).waitFor();
        await still(page);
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
        expect(counters.slice(0, 2)).toEqual(["3 agents stopped", "19 tickets need you"]);
        for (const text of counters) expect(text).toMatch(/^[1-9]\d* \S/);

        const needs = page.locator("section").filter({ has: heading(page, "Needs you") }).last();
        const rows = needs.locator(ROW);
        expect(await rows.count()).toBe(5);
        const showAll = needs.getByRole("button", { name: "Show all 13" });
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
        expect(await rows.count()).toBe(13);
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

          const showAll = page.getByRole("button", { name: "Show all 13" });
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

    describe("its bottom bar and its menu (#1028)", () => {
      const PROJECT_PLACES = ["Agents", "Backlog", "Alerts", "CI", "More"];
      const chosenView = (page: Page, view: string): Locator => page.locator(`[data-floor-view="${view}"]`);
      const dotOf = (page: Page): Locator => barOf(page).locator("[data-bar-dot]");

      async function openMenu(page: Page): Promise<void> {
        await moreOf(page).tap();
        await menuOf(page).waitFor();
        await panelsStill(page);
      }

      it("stands where a project's bar does, which keeps its five places and its amber dot", async () => {
        await onEachScreen("/factory", async (page, width) => {
          const own = await boxOf(barOf(page));
          await open(page, ofProject("/backlog"));
          await settled(page, width);
          const { y, height } = await boxOf(barOf(page));
          expect({ y: own.y, height: own.height }, `at ${width}px`).toEqual({ y, height });
          expect(await labelsOf(placesOf(page))).toEqual(PROJECT_PLACES);
          await dotOf(page).waitFor();
          expect(await dotOf(page).count()).toBe(1);
          expect(await dotOf(page).getAttribute("class")).toContain("bg-status-warn");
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

          await openMenu(page);
          const rows = (): Promise<{ href: string; name: string; cut: boolean; text: string }[]> =>
            menuOf(page).locator("li > a").evaluateAll((links) =>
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
          // The menu has a read of its own, which can be in after the sheet is.
          await expect
            .poll(async () => Object.fromEntries((await rows()).map(({ href, text }) => [href, /\d+ stopped/.exec(text)?.[0] ?? null])), { timeout: RENDER_TIMEOUT_MS })
            .toEqual(overview);
          const drawn = await rows();
          const byAddress = (a: { href: string }, b: { href: string }): number => a.href.localeCompare(b.href);
          expect(drawn.map(({ href, name }) => ({ href, name })).sort(byAddress)).toEqual(known.map(({ id, name }) => ({ href: `/p/${id}/`, name })).sort(byAddress));
          expect(drawn.filter(({ cut }) => cut), `cut at ${width}px`).toEqual([]);
          expect(drawn.filter(({ text }) => text.includes("Not set up")).map(({ href }) => href)).toContain("/p/status-page/");
          expect(drawn.filter(({ text }) => text.includes("Asleep")).map(({ href }) => href)).toEqual(["/p/night-batch/"]);

          await menuOf(page).locator('a[href="/p/storefront/"]').tap();
          await page.waitForURL(`${demo!.origin}/p/storefront/`);
          await menuOf(page).waitFor({ state: "detached" });
          await page.locator("[data-frame-header] h1", { hasText: "Agents" }).waitFor();
          await expect.poll(() => labelsOf(placesOf(page)), { timeout: RENDER_TIMEOUT_MS }).toEqual(PROJECT_PLACES);
          expect(await labelsOf(chosenOf(page))).toEqual(["Agents"]);
        }, stillPhone);
      });

      it("adds a project from its menu, in a dialog that outlives the menu", async () => {
        await onEachScreen("/factory", async (page, width) => {
          await openMenu(page);
          await menuOf(page).getByRole("button", { name: "Add project" }).tap();
          const dialog = page.getByRole("dialog", { name: "Add project" });
          const field = dialog.getByLabel("Checkout path", { exact: true });
          await field.fill("~/code/acme-shop");
          await menuOf(page).waitFor({ state: "detached" });
          await panelsStill(page);
          // Another width draws the page again, and the dialog has to be the same one.
          await page.setViewportSize({ width: width - 20, height: 700 });
          await settled(page, width - 20);
          expect(await field.inputValue()).toBe("~/code/acme-shop");
          // Turned on its side a large phone is wide enough for the desktop's page, which has no such menu.
          await page.setViewportSize({ width: 900, height: 430 });
          await settled(page, 900);
          expect(await field.inputValue()).toBe("~/code/acme-shop");
          await page.setViewportSize({ width, height: 700 });
          await settled(page, width);

          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          expect(new URL(page.url()).pathname).toBe("/factory");
          expect(await chosenView(page, "overview").isVisible()).toBe(true);
          expect(await menuOf(page).count()).toBe(0);
        }, stillPhone);
      });

      it("opens Settings from its menu, where the title opens the sections", async () => {
        await onEachScreen("/factory", async (page) => {
          await openMenu(page);
          await menuOf(page).getByRole("link", { name: "Settings", exact: true }).tap();
          await page.waitForURL(`${demo!.origin}/settings/general`);
          await menuOf(page).waitFor({ state: "detached" });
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
        await page.getByRole("button", { name: /^13\s*need you$/ }).waitFor();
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

  /** The top of `place` on the screen, and whether a tap there lands on it. */
  const landing = (place: Locator) =>
    place.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 2);
      const header = document.querySelector("[data-frame-header]")!.getBoundingClientRect().bottom;
      return { below: box.top - header, clear: hit !== null && element.contains(hit) };
    });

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
      // The audit measures a link's height. A short ticket number is also narrower than a thumb,
      // and the demo has none: the first link is measured as "#7", and put back before a redraw.
      const wide = await page
        .locator("[data-thumb-links] a")
        .filter({ hasText: /^#\d+$/ })
        .first()
        .evaluate((link) => {
          const text = link.firstChild!;
          const was = text.nodeValue;
          text.nodeValue = "#7";
          const { width: measured } = link.getBoundingClientRect();
          text.nodeValue = was;
          return measured;
        });
      if (wide < 32) problems.push(`${width}px: the link of ticket #7 is ${wide}px wide`);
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
        const bodies = await page.locator('[data-slot="fold"] > [data-slot="collapsible-content"]').evaluateAll((all) => all.map((body) => (body as HTMLElement).innerText.trim()));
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

  /**
   * Scrolls to the end, and says how far above the dock the last thing drawn
   * in the page's body ends: negative when the dock is over it. What is drawn,
   * not the body's own box, whose padding would hide a few lost px. Handed to
   * `page.evaluate`, so self-contained; one call, so no refresh comes between.
   */
  function roomAboveDock(): { room: number; last: string; dock: number } {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    const body = document.querySelector("[data-page-body]")!;
    let end = -Infinity;
    let last = "";
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.nodeType === Node.TEXT_NODE;
      const element = text ? node.parentElement! : (node as Element);
      // A box of its own ends the page only when a finger can use it, or it is a picture.
      if (text ? node.nodeValue!.trim() === "" : !element.matches("button, a[href], input, select, textarea, img, svg")) continue;
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNode(node);
      const box = range.getBoundingClientRect();
      let [top, bottom, left, right] = [box.top, box.bottom, box.left, box.right];
      // What a box that scrolls or cuts hides is not drawn: the words for a screen reader too.
      for (let around: Element | null = element; around !== null && around !== body; around = around.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(around);
        const edge = around.getBoundingClientRect();
        if (overflowY !== "visible") [top, bottom] = [Math.max(top, edge.top), Math.min(bottom, edge.bottom)];
        if (overflowX !== "visible") [left, right] = [Math.max(left, edge.left), Math.min(right, edge.right)];
      }
      if (bottom - top <= 1 || right - left <= 1 || bottom <= end) continue;
      end = bottom;
      last = (element.textContent ?? "").trim().slice(0, 40) || element.tagName.toLowerCase();
    }
    const dock = document.querySelector("[data-phone-dock]")!.getBoundingClientRect();
    return { room: dock.top - end, last, dock: dock.height };
  }

  /** An iPhone with a notch, upright and on its side. */
  const UPRIGHT: Insets = { top: 47, right: 0, bottom: 34, left: 0 };
  const SIDEWAYS: Insets = { top: 0, right: 47, bottom: 21, left: 47 };
  const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

  /** Waits until an open dialog or sheet stands still: it takes 100 ms to reach the size a new screen or inset gives it. */
  async function panelsStill(page: Page): Promise<void> {
    await page.waitForFunction(
      () =>
        // The menu behind More too: until it is in, a tap falls through it to the overlay.
        [...document.querySelectorAll('[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="sidebar"][data-mobile="true"]')].every((panel) =>
          panel.getAnimations().every(({ playState }) => playState === "finished"),
        ),
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
    );
  }

  /** Has the browser report `insets` as `env(safe-area-inset-*)`, and waits until the header has made room for them. */
  async function withInsets(page: Page, insets: Insets): Promise<void> {
    const devtools = await page.context().newCDPSession(page);
    await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await devtools.detach();
    // Also what proves the simulation took: without it every check below would pass on nothing.
    await page.waitForFunction(
      ({ top, right }) => {
        const px = (selector: string, side: "paddingTop" | "paddingRight"): number =>
          parseFloat(getComputedStyle(document.querySelector(selector)!)[side]);
        return px("[data-frame-header]", "paddingTop") === top && px('[data-slot="sidebar-inset"]', "paddingRight") === right;
      },
      insets,
      { timeout: RENDER_TIMEOUT_MS },
    );
    await panelsStill(page);
  }

  async function open(page: Page, path: string): Promise<void> {
    await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
    expect(await rendered(page)).toBe(true);
  }

  /** The bottom bar, and its last place, which opens the sidebar's sheet. */
  const barOf = (page: Page): Locator => page.locator("[data-bottom-bar]");
  const moreOf = (page: Page): Locator => barOf(page).getByRole("button", { name: "More" });
  const menuOf = (page: Page): Locator => page.locator('[data-slot="sidebar"][data-mobile="true"]');
  /** A view of All projects in the bar, by the start of its name: Overview's goes on while something needs you. */
  const viewOf = (page: Page, name: string): Locator => barOf(page).getByRole("button", { name: new RegExp(`^${name}\\b`) });
  const placesOf = (page: Page): Locator => barOf(page).locator("> *");
  const chosenOf = (page: Page): Locator => barOf(page).locator("[aria-current]");
  /** What is written under the icons of `places`, without what a screen reader hears of a mark. */
  const labelsOf = (places: Locator): Promise<string[]> =>
    places.evaluateAll((all) => all.map((place) => place.querySelector(":scope > span:not([aria-hidden]):not(:has(svg))")!.textContent!));

  /** The title of a Settings page, which opens the sheet of sections (#1038). */
  const settingsTitle = (page: Page): Locator => page.locator("[data-frame-header] h1").getByRole("button");

  /** From a Settings page to the one at `path`, as a finger goes: its title, then the section's row. */
  async function toSettings(page: Page, path: string): Promise<void> {
    await settingsTitle(page).tap();
    await page.locator(`[data-detail-sheet] a[href="${path}"]`).tap();
    await page.waitForURL(`**${path}`);
    await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
  }

  describe("the frame", () => {
    /** What is wrong with the frame as it stands: the seven rules, then its controls under a notch. */
    async function frameProblems(page: Page, what: string, width: number): Promise<string[]> {
      await panelsStill(page);
      const faults = (await page.evaluate(auditPage)).filter(({ region }) => region === "frame");
      const problems = faults.map(({ rule, element, detail }) => `${what} at ${width}px: ${rule}: ${element} (${detail})`);
      await withInsets(page, UPRIGHT);
      // `auditPage` stops every animation, so an open dialog grows in again after it, and is moving to its place between the insets.
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('[data-slot="sheet-content"], [data-slot="dialog-content"]')].every((box) =>
            box.getAnimations().every(({ playState }) => playState === "finished"),
          ),
        undefined,
        { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
      );
      for (const name of await page.evaluate(controlsUnderInsets, UPRIGHT)) problems.push(`${what} at ${width}px: under the notch or the home bar: ${name}`);
      await withInsets(page, NONE);
      return problems;
    }

    it.each(SCREENS)("has no fault at $width px: header, sleep banner, harness notice, sidebar sheet, dialog and toast", async (screen) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        // An error toast leaves after a few seconds, which a loaded host can spend measuring it: here it stays.
        await page.addInitScript((life) => {
          const later = window.setTimeout.bind(window);
          window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            later(run, ms === life ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
        }, TOAST_MS * 2);
        await page.setViewportSize(screen);
        const problems: string[] = [];

        // The one seeded project that is asleep: its banner is under the header.
        await open(page, "/p/night-batch/");
        await page.locator("[data-sleep-banner]").waitFor();
        problems.push(...(await frameProblems(page, "sleep banner", screen.width)));

        // The demo refuses to wake a project, and the refusal is a toast.
        await page.locator("[data-frame-header]").getByRole("button", { name: "Wake project" }).click();
        const toast = page.locator('ol[aria-label="Notifications"] li').first();
        await toast.waitFor();
        // The press can leave the button's tooltip open, over the sleep banner: that is the tooltip's place, not a fault of the frame.
        await page.mouse.move(0, screen.height - 1);
        await page.keyboard.press("Escape");
        await page.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached" });
        problems.push(...(await frameProblems(page, "toast", screen.width)));
        expect(await toast.isVisible(), "the toast left before it was measured").toBe(true);

        await open(page, ofProject("/"));
        problems.push(...(await frameProblems(page, "header", screen.width)));

        // About the host, so every page has it; opened, it holds a path, a command and its copy button.
        const harness = page.locator("[data-harness-notice]");
        await harness.getByRole("button", { expanded: false }).click();
        await harness.getByRole("button", { name: "Copy update command" }).waitFor();
        problems.push(...(await frameProblems(page, "harness notice", screen.width)));
        await harness.getByRole("button", { expanded: true }).click();

        await moreOf(page).click();
        const sidebar = page.locator('[data-slot="sidebar"][data-mobile="true"]');
        await sidebar.waitFor();
        problems.push(...(await frameProblems(page, "sidebar sheet", screen.width)));
        // As a finger closes it: a tap beside the sheet.
        await page.touchscreen.tap(screen.width - 15, screen.height / 2);
        await sidebar.waitFor({ state: "detached" });

        await page.locator("[data-frame-header]").getByRole("button", { name: "Sleep project" }).click();
        const dialog = page.locator('[data-slot="dialog-content"]');
        await dialog.waitFor();
        problems.push(...(await frameProblems(page, "dialog", screen.width)));
        // A keyboard leaves half the screen, and the dialog is then taller than what is left.
        await page.setViewportSize({ width: screen.width, height: 380 });
        problems.push(...(await frameProblems(page, "dialog on a short screen", screen.width)));
        await page.setViewportSize(screen);

        // A sheet over the whole screen, its head and foot at the edges: here for the notch, its faults are "the sheets"' to find.
        await open(page, "/settings/automations");
        await page.getByRole("button", { name: "New automation" }).first().click();
        await page.locator('[data-slot="sheet-content"] textarea').first().waitFor();
        problems.push(...(await frameProblems(page, "automation editor", screen.width)));

        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it("puts a page's first line right under the notch, the header and the notice", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await open(page, ofProject("/backlog"));
        await withInsets(page, UPRIGHT);
        // The notch pushes the page down by its own height, and by nothing else.
        expect(await page.evaluate(auditPageFrame, { firstLine: FIRST_LINE_MAX + UPRIGHT.top, gutter: GUTTER, notice: true })).toEqual([]);
        expect((await boxOf(page.locator("[data-harness-notice]"))).y).toBe(48 + UPRIGHT.top);
      } finally {
        await context.close();
      }
    });

    it("keeps the project's mark and chevron off the page's title where neither name fits", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 320, height: 568 });
        await open(page, ofProject("/reconciliation"));
        const crumb = page.locator("[data-frame-header]").getByRole("button", { name: /switch project$/ });
        const right = async (part: Locator): Promise<number> => {
          const { x, width } = await boxOf(part);
          return x + width;
        };
        expect(await right(crumb.locator("svg").last())).toBeLessThanOrEqual(await right(crumb));
        expect(await right(crumb)).toBeLessThanOrEqual((await boxOf(page.locator("[data-frame-header] h1"))).x);
      } finally {
        await context.close();
      }
    });

    it("cuts the sleep and the harness notice to one line, and a tap shows all of it", async () => {
      await onEachScreen("/p/night-batch/", async (page, width) => {
        for (const selector of ["[data-sleep-banner]", "[data-harness-notice]"]) {
          const notice = page.locator(selector);
          await notice.getByRole("button", { expanded: false }).waitFor();
          expect((await boxOf(notice)).height, `${selector} at ${width}px`).toBeLessThanOrEqual(32);
          await notice.getByRole("button", { expanded: false }).tap();
          await notice.getByRole("button", { expanded: true }).waitFor();
          expect((await boxOf(notice)).height, `${selector} opened at ${width}px`).toBeGreaterThan(32);
          const cut = await notice.evaluate((box) =>
            [...box.querySelectorAll("button *")].filter((part) => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).overflow === "hidden").map((part) => part.textContent),
          );
          expect(cut).toEqual([]);
        }
        // Nothing hangs a hover text on it: a tap that focuses its button would open that over the header.
        expect(await page.locator('[data-sleep-banner][data-slot="tooltip-trigger"]').count()).toBe(0);
        const sleep = await page.locator("[data-sleep-banner]").innerText();
        expect(sleep).toContain("Agents wait before their next iteration until you wake the project.");
        const problems = await frameProblems(page, "opened notices", width);
        expect(problems, problems.join("\n")).toEqual([]);
      });
    });

    describe("the help button", () => {
      const REFRESHES = "Refreshes every 5 seconds.";
      /** Every page with an intro, and words of it. */
      const INTROS: Readonly<Record<string, string>> = {
        [ofProject("/notifications")]: "The newest alerts across every loop.",
        [ofProject("/backlog")]: "The frontier as the loops read it",
        [ofProject("/usage")]: "What the loops cost",
        [ofProject("/ownership")]: "Claimed and in-flight tickets",
        [ofProject("/reconciliation")]: "Checkouts Git still lists",
        [ofProject("/labels")]: "The labels this project's loops need",
        "/factory": "Every project's agents on one page",
        ...Object.fromEntries(PROJECT_SECTIONS.map(({ id, blurb }) => [ofProject(`/settings/${id}`), blurb])),
        ...Object.fromEntries(FACTORY_SECTIONS.map(({ id, blurb }) => [`/settings/${id}`, blurb])),
      };
      const help = (page: Page): Locator => page.locator("[data-frame-header]").getByRole("button", { name: "About this page" });

      it("is on the intake too, in its language, with the text of the open tab", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await open(page, ofProject("/intake"));
          const button = page.locator("[data-frame-header]").getByRole("button", { name: "Acerca de esta página" });
          const said = page.locator("[data-page-help]");
          const ofRecent = "Los mismos tickets que muestra el canvas del canal";
          await button.tap();
          expect(await said.innerText()).toContain(ofRecent);
          expect(await said.innerText()).toContain("Actualización automática cada minuto.");
          await page.keyboard.press("Escape");
          await said.waitFor({ state: "detached" });
          await page.getByRole("tab", { name: /^Backlog/ }).tap();
          await button.tap();
          expect(await said.innerText()).not.toContain(ofRecent);
          await page.keyboard.press("Escape");
          await said.waitFor({ state: "detached" });

          // The tickets stay mounted behind the other section, which has a help of its own.
          await page.getByRole("tab", { name: /^Recientes/ }).tap();
          // No second gutter: the first row reaches the screen's edges, and its title is in line with the page's own text.
          expect(Math.round((await boxOf(page.locator('[data-slot="record-row"] .line-clamp-2').first())).x)).toBe(GUTTER);
          await page.locator('[data-sidebar="trigger"]').click();
          await page.getByRole("button", { name: /Métricas/ }).click();
          // The header's: the page's own title is a wide screen's.
          await page.getByRole("heading", { level: 1, name: "Métricas", exact: true }).waitFor();
          await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: "detached" });
          await button.tap();
          expect(await said.innerText()).not.toContain(ofRecent);
        } finally {
          await context.close();
        }
      });

      it("shows the intro of every page that has one, and how the page refreshes", async () => {
        const problems: string[] = [];
        const waiting = Object.entries(INTROS);
        const worker = async (): Promise<void> => {
          const context = await phone();
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
              const [path, intro] = next;
              await open(page, path);
              await help(page).tap();
              const said = await page.locator("[data-page-help]").innerText();
              if (!said.includes(intro)) problems.push(`${path}: the help does not say "${intro}": ${said}`);
              // Settings has never had the note: nothing there is drawn from the loops' feed.
              if (!path.includes("/settings/") && !said.includes(REFRESHES)) problems.push(`${path}: the help does not say how it refreshes`);
            }
          } finally {
            await context.close();
          }
        };
        await Promise.all(Array.from({ length: PAGES_AT_ONCE }, worker));
        expect(problems, problems.join("\n")).toEqual([]);
      });

      it("changes with the page's tab, and passes the rules of the frame", async () => {
        await onEachScreen(ofProject("/evals"), async (page, width) => {
          const text = page.locator("[data-page-help]");
          for (const [tab, intro] of [["Suggestions", "Merged PRs the loops struggled with"], ["Proposals", "What the improver proposed"]] as const) {
            await page.getByRole("tab", { name: tab }).tap();
            await help(page).tap();
            await text.getByText(intro).waitFor();
            expect(await text.locator("p").count()).toBe(2);
            // Until it stands still: it opens by growing.
            await text.evaluate((box) => Promise.all(box.getAnimations().map(({ finished }) => finished)));
            const problems = await frameProblems(page, `help of ${tab}`, width);
            expect(problems, problems.join("\n")).toEqual([]);
            await page.keyboard.press("Escape");
            await text.waitFor({ state: "detached" });
          }
        });
      });
    });

    it("says when a page shows old data, on a project's pages and on All projects, until a good read", async () => {
      // All projects polls every 15 seconds and a loaded host reads slowly: two polls and some.
      const POLLED_MS = 60_000;
      const context = await phone();
      try {
        await Promise.all(
          [ofProject("/"), ofProject("/backlog"), ofProject("/ci"), "/factory"].map(async (path) => {
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, path);
            const line = page.locator("[data-old-data]");
            expect(await line.count(), path).toBe(0);
            // The demo answers `fetch` inside the page, so the failure is put there too.
            await page.evaluate(() => {
              const real = window.fetch;
              const seen = window as Window & { __mend?: () => void };
              window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
                String(input instanceof Request ? input.url : input).includes("/api/")
                  ? Promise.resolve(Response.json({ message: "the host is away" }, { status: 500 }))
                  : real(input, init)) as typeof window.fetch;
              seen.__mend = () => void (window.fetch = real);
            });
            await line.waitFor({ timeout: POLLED_MS });
            expect(await line.innerText(), path).toMatch(/^Data from \d{1,2}:\d{2}.*, the last read failed$/);
            const { y, height } = await boxOf(line);
            expect([y, height], path).toEqual([48, 32]);
            const problems = (await page.evaluate(auditPage)).filter(({ region }) => region === "frame");
            expect(problems, path).toEqual([]);
            // What was read before is still there, under it.
            expect((await page.locator("[data-page-body]").innerText()).length, path).toBeGreaterThan(100);
            await page.evaluate(() => (window as Window & { __mend?: () => void }).__mend!());
            await line.waitFor({ state: "detached", timeout: POLLED_MS });
          }),
        );
      } finally {
        await context.close();
      }
    });

    it("is not on a desktop: the intro, the title and the footer stay on the page", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ofProject("/backlog"));
        await page.locator("[data-page-body]").getByRole("heading", { name: "Backlog", exact: true }).waitFor();
        await page.getByText("The frontier as the loops read it").waitFor();
        await page.locator("footer", { hasText: "Refreshes every 5 seconds." }).waitFor();
        expect(await page.getByRole("button", { name: "About this page" }).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("keeps clear of the notch on a phone on its side", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 844, height: 390 });
        await open(page, ofProject("/"));
        await withInsets(page, SIDEWAYS);
        // Polled: the sidebar slides to its new place.
        await expect.poll(() => page.evaluate(controlsUnderInsets, SIDEWAYS), { timeout: RENDER_TIMEOUT_MS }).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  describe("the bottom bar (#991)", () => {
    /** The four pages the bar opens by itself: the name on the bar, the address and the title in the header. */
    const PLACES = [
      { label: "Agents", path: "/", title: "Agents" },
      { label: "Backlog", path: "/backlog", title: "Backlog" },
      { label: "Alerts", path: "/notifications", title: "Notifications" },
      { label: "CI", path: "/ci", title: "CI health" },
    ] as const;

    const placeOf = (page: Page, label: string): Locator => barOf(page).getByRole("link", { name: new RegExp(`^${label}`) });
    const toggleOf = (page: Page): Locator => page.locator("[data-frame-header]").getByRole("button", { name: "Toggle Sidebar" });

    /** Takes the demo's banner away with its rules, which lift the dock and the notes by themselves: what is measured is then the page's own CSS. */
    const withoutBanner = (page: Page): Promise<void> =>
      page.evaluate(() => {
        document.querySelector<HTMLElement>("[data-demo-banner]")!.style.display = "none";
        document.querySelector<HTMLStyleElement>("#demo-banner-css")!.disabled = true;
      });

    /** Runs `check` on a phone of its own, whose factory stands still: no count changes between two readings. */
    async function onStillPhone(check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await check(page);
      } finally {
        await context.close();
      }
    }

    /** As a finger closes the sheet: a tap beside it. */
    async function closeSheet(page: Page): Promise<void> {
      const { width, height } = page.viewportSize()!;
      await page.touchscreen.tap(width - 15, height / 2);
      await menuOf(page).waitFor({ state: "detached" });
    }

    /** How far above `under` `note` ends, once it stands still: a toast slides in. NaN if it never does. */
    const gapUnder = (note: Locator, under: string): Promise<number> =>
      note.evaluate(
        (element, below) =>
          new Promise<number>((done) => {
            let [last, same, left] = [NaN, 0, 600];
            const look = (): void => {
              const { bottom } = element.getBoundingClientRect();
              same = bottom === last ? same + 1 : 0;
              last = bottom;
              left -= 1;
              if (same >= 5) done(document.querySelector(below)!.getBoundingClientRect().top - bottom);
              else if (left === 0) done(NaN);
              else requestAnimationFrame(look);
            };
            look();
          }),
        under,
      );

    it("opens each of its pages in one tap, and any other through More", async () => {
      await onStillPhone(async (page) => {
        for (const { label, path, title } of PLACES) {
          await open(page, ofProject("/ownership"));
          expect(await toggleOf(page).count(), "the header's own menu button").toBe(0);
          await placeOf(page, label).tap();
          await page.locator("[data-frame-header] h1", { hasText: title }).waitFor();
          expect(new URL(page.url()).pathname).toBe(ofProject(path));
          expect(await rendered(page)).toBe(true);
        }
        await moreOf(page).tap();
        await menuOf(page).getByRole("link", { name: "Labels", exact: true }).tap();
        await page.locator("[data-frame-header] h1", { hasText: "Labels" }).waitFor();
        expect(new URL(page.url()).pathname).toBe(ofProject("/labels"));
        await menuOf(page).waitFor({ state: "detached" });
      });
    });

    it("marks the one place you are at, which is More for a page behind it", async () => {
      await onStillPhone(async (page) => {
        const marked = (): Promise<string[]> =>
          barOf(page)
            .locator("[aria-current]")
            .evaluateAll((places) => places.map((place) => `${place.querySelector(":scope > span:not([aria-hidden]):not(:has(svg))")!.textContent}: ${place.getAttribute("aria-current")}`));
        for (const { label, path } of PLACES) {
          await open(page, ofProject(path));
          expect(await marked(), path).toEqual([`${label}: page`]);
        }
        for (const path of [ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), ofProject("/labels"), ofProject("/settings/gates"), "/settings/accounts"]) {
          await open(page, path);
          expect(await marked(), path).toEqual(["More: true"]);
        }
      });
    });

    it("goes back to the top of the page you are at, and to no other address", async () => {
      await onStillPhone(async (page) => {
        for (const { label, path } of PLACES) {
          await open(page, ofProject(path));
          await settled(page, SCREENS[0].width);
          const before = { url: page.url(), entries: await page.evaluate(() => history.length) };
          expect(await page.evaluate(() => (window.scrollTo({ top: 200, behavior: "instant" }), window.scrollY)), `${path} has nothing to scroll`).toBeGreaterThan(0);
          await placeOf(page, label).tap();
          await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
          expect({ url: page.url(), entries: await page.evaluate(() => history.length) }).toEqual(before);
        }
      });
    });

    it("counts the unread alerts as the Notifications page and the sidebar do", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/notifications"));
        const said = `${/\d+/.exec(await page.locator("[data-page-body]").getByRole("button", { name: /^Mark all \d+ read$/ }).innerText())![0]} unread`;
        const count = barOf(page).locator("[data-bar-count]");
        await count.waitFor();
        expect(`${await count.innerText()} unread`).toBe(said);
        await moreOf(page).tap();
        const row = menuOf(page).locator('[data-sidebar="menu-item"]').filter({ has: page.getByRole("link", { name: "Notifications", exact: true }) });
        expect(`${await row.locator('[data-sidebar="menu-badge"]').innerText()} unread`).toBe(said);
      });
    });

    it("has a dot on Agents where a loop waits on the operator, and none where no loop does", async () => {
      /** The loops of `project` that wait on the operator, by the demo's own answers. */
      const waitingIn = (page: Page, project: string): Promise<{ loops: number; waiting: string[] }> =>
        page.evaluate(async (id) => {
          const read = async (path: string) => (await fetch(`/api/p/${id}${path}`)).json();
          const { loops } = (await read("/loops")) as { loops: { loop: string; loopStatus: string; supervisor: string }[] };
          const waiting: string[] = [];
          for (const { loop, loopStatus, supervisor } of loops) {
            const { hold } = (await read(`/loops/${loop}/control`)) as { hold: { kind: string } | null };
            if (loopStatus === "failed" || (loopStatus === "blocked" && hold?.kind !== "pause") || (supervisor === "alive" && hold?.kind === "approval")) waiting.push(loop);
          }
          return { loops: loops.length, waiting };
        }, project);
      await onStillPhone(async (page) => {
        const dot = barOf(page).locator("[data-bar-dot]");
        await open(page, ofProject("/"));
        expect((await waitingIn(page, SHOWCASE_ID)).waiting).not.toEqual([]);
        await dot.waitFor();
        expect(await placeOf(page, "Agents").textContent()).toContain("an agent needs you");

        await open(page, "/p/storefront/");
        const calm = await waitingIn(page, "storefront");
        expect(calm.loops).toBeGreaterThan(0);
        expect(calm.waiting).toEqual([]);
        // The bar's other mark is drawn, so its reads are in.
        await barOf(page).locator("[data-bar-count]").waitFor();
        await settled(page, SCREENS[0].width);
        expect(await dot.count()).toBe(0);
      });
    });

    it("leaves the end of every page in sight, with a home bar and without", async () => {
      const deadline = Date.now() + WALK_DEADLINE_MS;
      const problems: string[] = [];
      // The one that has no bar.
      const waiting = PHONE_PAGES.filter((path) => path !== INTAKE);
      const measure = async (page: Page, path: string): Promise<void> => {
        await page.setViewportSize(SCREENS[0]);
        await open(page, path);
        await withoutBanner(page);
        for (const { width, height } of SCREENS) {
          await page.setViewportSize({ width, height });
          for (const insets of [NONE, UPRIGHT]) {
            await withInsets(page, insets);
            await settled(page, width);
            const { room, last, dock } = await page.evaluate(roomAboveDock);
            const where = `${path} at ${width}px${insets === UPRIGHT ? " with a home bar" : ""}`;
            // Without a bar there would be nothing to be clear of, and without content nothing to measure.
            if (dock < 44 || last === "") problems.push(`${where}: the dock is ${dock}px high, and the page ends in "${last}"`);
            else if (room < 0) problems.push(`${where}: the dock is ${-room}px over "${last}"`);
          }
        }
      };
      const worker = async (): Promise<void> => {
        await onStillPhone(async (page) => {
          for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
            if (Date.now() > deadline) problems.push(`${path}: not measured, the walk's ${WALK_DEADLINE_MS}ms were up`);
            else await measure(page, path).catch((error: unknown) => problems.push(`${path}: could not be measured: ${String(error)}`));
          }
        });
      };
      await Promise.all(Array.from({ length: PAGES_AT_ONCE }, worker));
      expect(problems, problems.join("\n")).toEqual([]);
    });

    it("has a toast and the settings' save bar end above it", async () => {
      await onStillPhone(async (page) => {
        // The toast stays, however long a loaded host takes to measure it.
        await page.addInitScript((life) => {
          const later = window.setTimeout.bind(window);
          window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            later(run, ms === life ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
        }, TOAST_MS * 2);
        const measure = async (what: string, note: Locator, under: string): Promise<void> => {
          await note.waitFor();
          await withoutBanner(page);
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            for (const insets of [NONE, UPRIGHT]) {
              await withInsets(page, insets);
              await settled(page, screen.width);
              const gap = await gapUnder(note, under);
              const where = `${what} at ${screen.width}px, home bar of ${insets.bottom}px`;
              expect(gap, where).toBeGreaterThanOrEqual(0);
              // Right above it: one that is far up is not where the dock could cover it.
              expect(gap, where).toBeLessThanOrEqual(32);
            }
          }
          await withInsets(page, NONE);
          await page.setViewportSize(SCREENS[0]);
        };
        await open(page, "/p/night-batch/");
        await page.locator("[data-frame-header]").getByRole("button", { name: "Wake project" }).tap();
        await measure("the toast", page.locator('ol[aria-label="Notifications"] li').first(), "[data-phone-dock]");

        await open(page, ofProject("/settings/gates"));
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        // In the dock itself, so measured against the bar of places (#1039).
        await measure("the save bar", page.locator("[data-save-bar]"), "[data-bottom-bar]");
      });
    });

    it("has a page's actions right above it, and the page's end clear of both", async () => {
      await onEachScreen(ofProject("/states"), async (page, width) => {
        const example = page.locator("#gallery-dock");
        const actions = page.locator("[data-action-bar]");
        const height = (): Promise<number> => page.evaluate(() => document.documentElement.scrollHeight);
        const before = await height();
        await example.getByRole("button", { name: "Action bar" }).tap();
        await actions.waitFor();
        await settled(page, width);
        const [above, bar] = [await boxOf(actions), await boxOf(barOf(page))];
        expect(bar.height).toBe(56);
        expect(above.y + above.height).toBeLessThanOrEqual(bar.y);
        expect(bar.y - (above.y + above.height)).toBeLessThanOrEqual(1);
        const buttons = await actions.getByRole("button").evaluateAll((all) => all.map((button) => button.getBoundingClientRect().height));
        expect(buttons).toHaveLength(2);
        expect(Math.min(...buttons)).toBeGreaterThanOrEqual(44);
        expect(await height()).toBe(before + above.height);
        const { room, last, dock } = await page.evaluate(roomAboveDock);
        expect(dock).toBeGreaterThanOrEqual(above.height + bar.height);
        expect(room, `the dock over "${last}" at ${width}px`).toBeGreaterThanOrEqual(0);

        await actions.getByRole("button", { name: "Discard" }).tap();
        await actions.waitFor({ state: "detached" });
        await expect.poll(height, { timeout: RENDER_TIMEOUT_MS }).toBe(before);
      }, stillPhone);
    });

    it("stands on the demo's banner, however many lines that takes", async () => {
      await onEachScreen(ofProject("/backlog"), async (page, width) => {
        for (const insets of [NONE, UPRIGHT]) {
          await withInsets(page, insets);
          await expect
            .poll(async () => {
              const [bar, banner] = [await boxOf(barOf(page)), await boxOf(page.locator("[data-demo-banner]"))];
              return Math.round(banner.y - (bar.y + bar.height));
            }, { timeout: RENDER_TIMEOUT_MS, message: `at ${width}px, home bar of ${insets.bottom}px` })
            .toBe(0);
        }
      });
    });

    it("draws a page's own places instead of the four, for as long as the page gives them", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/states"));
        const toggle = page.locator("#gallery-dock").getByRole("button", { name: "Other places" });
        const names = (): Promise<string[]> => labelsOf(placesOf(page));
        const four = [...PLACES.map(({ label }) => label), "More"];
        expect(await names()).toEqual(four);
        await toggle.tap();
        await expect.poll(names, { timeout: RENDER_TIMEOUT_MS }).toEqual(["Home", "Inbox", "Views"]);
        await toggle.tap();
        await expect.poll(names, { timeout: RENDER_TIMEOUT_MS }).toEqual(four);
      });
    });

    it("gives its room to the keyboard while a field is typed in", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/notifications"));
        const field = page.getByRole("searchbox", { name: "Search alerts" });
        const low = { width: SCREENS[0].width, height: 500 };
        await field.tap();
        await page.setViewportSize(low);
        await barOf(page).waitFor({ state: "hidden" });
        await field.blur();
        await barOf(page).waitFor({ state: "visible" });
        await field.focus();
        await barOf(page).waitFor({ state: "hidden" });
        // The keyboard goes, and the field's focus with it.
        await field.blur();
        await page.setViewportSize(SCREENS[0]);
        await settled(page, SCREENS[0].width);
        await barOf(page).waitFor({ state: "visible" });
      });
    });

    it("asks before a tap on it loses unsent settings", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/settings/gates"));
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await page.locator("[data-save-bar]").waitFor();
        const question = page.getByRole("dialog", { name: "Leave without sending your changes?" });
        await placeOf(page, "Alerts").tap();
        await question.getByRole("button", { name: "Stay" }).tap();
        await question.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(ofProject("/settings/gates"));
        await page.locator("[data-save-bar]").waitFor();
        await placeOf(page, "Alerts").tap();
        await question.getByRole("link", { name: "Leave" }).tap();
        await page.waitForURL(`**${ofProject("/notifications")}`);
        // Nothing is held any more, so the next tap goes at once.
        await placeOf(page, "Backlog").tap();
        await page.waitForURL(`**${ofProject("/backlog")}`);
      });
    });

    it("is not on the intake", async () => {
      await onStillPhone(async (page) => {
        await open(page, INTAKE);
        await settled(page, SCREENS[0].width);
        expect(await barOf(page).count()).toBe(0);
      });
    });

    it("is not on a desktop, where the header opens the sidebar", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        for (const path of ["/", "/backlog", "/settings/gates"]) {
          await open(page, ofProject(path));
          await toggleOf(page).waitFor();
          expect(await barOf(page).isVisible(), path).toBe(false);
        }
      } finally {
        await context.close();
      }
    });

    it("opens the project's pages in Settings, where the title opens the sections", async () => {
      await onStillPhone(async (page) => {
        const link = (name: string): Locator => menuOf(page).getByRole("link", { name, exact: true });
        const section = page.locator("[data-detail-sheet]").getByRole("link", { name: "Claude accounts" });
        await open(page, ofProject("/settings/gates"));
        await moreOf(page).tap();
        await link("Backlog").waitFor();
        expect(await link("Settings").getAttribute("aria-current")).toBe("true");
        expect(await link("Claude accounts").count()).toBe(0);
        await closeSheet(page);
        await settingsTitle(page).tap();
        await section.waitFor();
        expect(await menuOf(page).count()).toBe(0);

        await open(page, ofProject("/backlog"));
        await moreOf(page).tap();
        await link("Settings").tap();
        await page.waitForURL(`**${ofProject("/settings/general")}`);
        await menuOf(page).waitFor({ state: "detached" });
        await settingsTitle(page).tap();
        await section.waitFor();
      });
    });
  });

  describe("the pieces of the phone pages, in the gallery (#992, #993, #994)", () => {
    const STATES = ofProject("/states");
    const LONG = /^Keep the streaming region/;

    /** The gallery open on a phone, and what the tests do on it. */
    async function openGallery(context: BrowserContext) {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      const crashes: string[] = [];
      page.on("pageerror", (error) => crashes.push(error.message));
      const gallery = page.locator("[data-phone-gallery]");
      const sheet = page.locator("[data-detail-sheet]");
      const row = (name: string | RegExp) => gallery.getByRole("button", { name });
      /** What scrolls inside the sheet: the view in front. */
      const body = sheet.locator(".overflow-y-auto:not([hidden])");

      await page.goto(`${demo!.origin}${STATES}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      await gallery.waitFor();
      // The rest is the gallery of the loop's header: no phone page's, and slow to draw again at each step.
      await gallery.evaluate((section) => {
        for (const other of section.parentElement!.children) if (other !== section) (other as HTMLElement).style.display = "none";
      });
      return {
        page,
        crashes,
        gallery,
        sheet,
        row,
        inSheet: (name: string) => sheet.getByRole("button", { name, exact: true }),
        focused: (locator: Locator): Promise<boolean> => locator.evaluate((element) => element === document.activeElement),
        scrolled: (): Promise<number> => body.evaluate((element) => element.scrollTop),
        scrollSheet: (to: number): Promise<void> => body.evaluate(
            (element, top) =>
              new Promise<void>((done) => {
                // The event comes a frame later, and a finger is never faster than it.
                element.addEventListener("scroll", () => done(), { once: true });
                element.scrollTop = top;
              }),
            to,
          ),
        openRow: async (name: string | RegExp): Promise<void> => {
          await row(name).tap();
          await sheet.waitFor();
        },
      };
    }

    /** Each test has a phone of its own, so they need not wait for one another. */
    const inGallery = (run: (on: Awaited<ReturnType<typeof openGallery>> & Pick<TestContext, "expect">) => Promise<void>) => async ({ expect }: TestContext): Promise<void> => {
      const context = await phone();
      try {
        const on = await openGallery(context);
        // The test's own: `expect.poll` of tests that run at once cannot tell whose it is.
        await run({ ...on, expect });
        expect(on.crashes).toEqual([]);
      } finally {
        await context.close();
      }
    };

    it.concurrent("has no fault at either width, folded and with every row shown", inGallery(async ({ expect, page, gallery }) => {
      const problems: string[] = [];
      for (const unfold of [false, true]) {
        if (unfold) {
          await gallery.getByRole("button", { name: "Show all 7" }).tap();
          // Each tap takes one out of the list, so the first is always the next.
          const closed = gallery.locator('[data-slot="fold"] button[aria-expanded="false"]');
          for (let left = await closed.count(); left > 0; left--) await closed.first().tap();
          expect(await closed.count()).toBe(0);
        }
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
          const low = await gallery.locator('[data-slot="record-row"]').evaluateAll((rows) => rows.filter((one) => one.getBoundingClientRect().height < 44).length);
          if (low > 0) problems.push(`${screen.width}px: ${low} rows under 44px`);
          const heads = await gallery.locator('[data-slot="fold"] button[aria-expanded]').evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
          expect(heads.length).toBeGreaterThan(5);
          if (heads.some((height) => height !== 48)) problems.push(`${screen.width}px: folds of ${heads.join(", ")}px`);
        }
      }
      expect(problems, problems.join("\n")).toEqual([]);
      expect(await gallery.getByRole("button", { name: "Show fewer" }).count()).toBe(1);
      expect(await gallery.getByText("Finished", { exact: true }).count()).toBe(1);
    }));

    it.concurrent("draws a strip in one row of 44 px, cut at the edge when there is more", inGallery(async ({ expect, page, gallery }) => {
      const strips = gallery.locator('[data-slot="summary-strip"]');
      const measure = () =>
        strips.evaluateAll((all) =>
          all.map((strip) => {
            const edge = strip.getBoundingClientRect().right;
            const items = [...strip.children].map((item) => item.getBoundingClientRect());
            return {
              name: strip.getAttribute("aria-label"),
              height: strip.getBoundingClientRect().height,
              rows: new Set(items.map(({ top }) => top)).size,
              count: items.length,
              more: strip.scrollWidth > strip.clientWidth,
              cut: items.some(({ left, right }) => left <= edge - 8 && right >= edge + 8),
              start: strip.scrollLeft,
            };
          }),
        );
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const seen = await measure();
        // The zero each strip of filters carries is not among them.
        expect(seen.map(({ count }) => count)).toEqual([1, 5, 12, 12, 6, 5]);
        for (const strip of seen) {
          expect(strip, `at ${screen.width}px`).toMatchObject({ height: 44, rows: 1 });
          if (strip.more && strip.start === 0) expect(strip.cut, `${strip.name} at ${screen.width}px`).toBe(true);
        }
        expect(seen[2]).toMatchObject({ more: true, start: 0 });
        // The counter of the whole list is chosen past the edge, and the strip does not go to it.
        expect(seen[4]).toMatchObject({ more: true, start: 0 });
      }
      const all = strips.nth(4).getByRole("button").last();
      expect(await all.getAttribute("aria-pressed")).toBe("true");
      expect(await all.locator("svg").count()).toBe(0);
    }));

    it.concurrent("reaches every counter of a long strip by a swipe, and a tap chooses one and clears it", inGallery(async ({ expect, page, gallery }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · twelve counters" });
      const counters = strip.getByRole("button");
      await strip.scrollIntoViewIfNeeded();
      const swipes = await page.context().newCDPSession(page);
      const onScreen = (at: number): Promise<boolean> =>
        counters.nth(at).evaluate((button) => {
          const box = button.getBoundingClientRect();
          const list = button.closest("ul")!.getBoundingClientRect();
          return box.left >= list.left - 1 && box.right <= list.right + 1;
        });
      /** One finger across the strip toward counter `at`, in steps and at a finger's pace: one that jumps is no swipe. */
      const swipeToward = async (at: number): Promise<void> => {
        const { x, y, width, height } = (await strip.boundingBox())!;
        const past = (await counters.nth(at).boundingBox())!.x < x;
        const pressed = Date.now() / 1000;
        const finger = (type: "touchStart" | "touchMove" | "touchEnd", moved: number) =>
          swipes.send("Input.dispatchTouchEvent", {
            type,
            timestamp: pressed + moved / 400,
            touchPoints: type === "touchEnd" ? [] : [{ x: past ? x + width * 0.2 + moved : x + width * 0.8 - moved, y: y + height / 2 }],
          });
        const before = await strip.evaluate((list) => list.scrollLeft);
        await finger("touchStart", 0);
        for (let moved = 20; moved <= 120; moved += 20) await finger("touchMove", moved);
        await finger("touchEnd", 140);
        // Moved, and at rest: the strip glides on after the finger. The frames are counted, so a strip that never moves ends the wait too.
        await strip.evaluate(
          (list, from) =>
            new Promise<void>((done) => {
              let last = list.scrollLeft;
              let still = 0;
              let frames = 0;
              const look = (): void => {
                still = list.scrollLeft === last ? still + 1 : 0;
                last = list.scrollLeft;
                frames++;
                if ((still >= 5 && last !== from) || frames > 300) done();
                else requestAnimationFrame(look);
              };
              requestAnimationFrame(look);
            }),
          before,
        );
      };
      for (let at = 0; at < 12; at++) {
        for (let tries = 0; tries < 8 && !(await onScreen(at)); tries++) {
          await swipeToward(at);
        }
        expect(await onScreen(at), `counter ${at}`).toBe(true);
        const { x, y, width, height } = (await counters.nth(at).boundingBox())!;
        await page.touchscreen.tap(x + width / 2, y + height / 2);
        await expect.poll(() => strip.locator('[aria-pressed="true"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        expect(await counters.nth(at).getAttribute("aria-pressed")).toBe("true");
      }
      await counters.nth(11).tap();
      await expect.poll(() => strip.locator('[aria-pressed="true"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    }));

    it.concurrent("brings the chosen counter into view by itself", inGallery(async ({ expect, page, gallery }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · a chosen counter" });
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const [chosen, box] = [await strip.locator('[aria-pressed="true"]').boundingBox(), await strip.boundingBox()];
        expect(chosen!.x).toBeGreaterThanOrEqual(box!.x - 1);
        expect(chosen!.x + chosen!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
      }
      expect(await strip.evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
    }));

    it.concurrent("keeps a chosen counter at zero, in sight as the counts come back, and hands on the focus when it is cleared", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · a chosen counter" });
      const chosen = strip.locator('[aria-pressed="true"]');
      const press = (name: string) => gallery.getByRole("button", { name }).tap();
      await press("Empty the counts");
      expect(await strip.getByRole("button").allInnerTexts()).toEqual(["3 need you", "0 parked"]);
      await press("Fill the counts");
      expect(await strip.getByRole("button").count()).toBe(12);
      const [item, box] = [await chosen.boundingBox(), await strip.boundingBox()];
      expect(item!.x).toBeGreaterThanOrEqual(box!.x - 1);
      expect(item!.x + item!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);

      await press("Empty the counts");
      await chosen.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => strip.getByRole("button").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
      expect(await focused(strip.getByRole("button", { name: "3 need you" }))).toBe(true);
    }));

    it.concurrent("opens a closed fold from a counter, with the place under the header and in focus", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "Builds" });
      const head = gallery.getByRole("button", { name: /^Builds 30/ });
      const failed = gallery.locator("#gallery-failed-build");
      for (const notch of [0, 59]) {
        await page.addStyleTag({ content: `:root { --safe-top: ${notch}px !important }` });
        if ((await head.getAttribute("aria-expanded")) === "true") await head.tap();
        expect(await failed.count()).toBe(0);
        await strip.getByRole("button", { name: "1 failed" }).tap();
        await failed.waitFor();
        const place = await landing(failed);
        expect(place.clear, `with a notch of ${notch}px`).toBe(true);
        expect(place.below).toBeGreaterThanOrEqual(0);
        expect(place.below).toBeLessThan(120);
        expect(await focused(failed)).toBe(true);
      }
      // A sleeping project's banner sticks under the header.
      await page.evaluate(() => {
        const banner = document.createElement("div");
        banner.dataset.sleepBanner = "";
        banner.style.cssText = "position: sticky; height: 40px; z-index: 10; background: red";
        document.querySelector("[data-frame-header]")!.after(banner);
      });
      await strip.getByRole("button", { name: "1 failed" }).tap();
      const under = await landing(failed);
      expect(under.clear).toBe(true);
      expect(under.below).toBeGreaterThanOrEqual(40);

      await strip.getByRole("button", { name: "30 builds" }).tap();
      expect((await landing(head)).clear).toBe(true);
      expect(await head.getAttribute("aria-expanded")).toBe("true");
      expect(await focused(head)).toBe(true);

      await strip.getByRole("button", { name: "7 records" }).tap();
      const records = gallery.locator("#gallery-records");
      expect((await landing(records)).below).toBeGreaterThanOrEqual(0);
      expect(await focused(records)).toBe(true);
    }));

    it.concurrent("keeps a fold as it was left, per key, when the page is left and after a reload", inGallery(async ({ expect, page, gallery }) => {
      const states = () =>
        gallery.locator('[data-slot="fold"]').evaluateAll((folds) => folds.map((fold) => fold.querySelector("button")!.getAttribute("aria-expanded") === "true"));
      const before = await states();
      expect(before.filter(Boolean)).toHaveLength(1);
      await gallery.getByRole("button", { name: /^Accounts/ }).tap();
      await gallery.getByRole("button", { name: /^Coders/ }).tap();
      const left = await states();
      expect(left.map((open, at) => open !== before[at]).filter(Boolean)).toHaveLength(2);

      await gallery.getByRole("list", { name: "Builds" }).getByRole("link", { name: "4 claims" }).tap();
      await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/ownership"));
      await gallery.waitFor({ state: "detached" });
      await page.goBack();
      await gallery.waitFor();
      expect(await states()).toEqual(left);
      await page.reload();
      await gallery.waitFor();
      expect(await states()).toEqual(left);
    }));

    it.concurrent("opens a fold the operator closed when something new needs them", inGallery(async ({ expect, page, gallery }) => {
      const head = gallery.getByRole("button", { name: /^Questions/ });
      // One nobody has turned opens too, and is still open after the page was left.
      await gallery.getByRole("button", { name: "Ask something new" }).tap();
      await gallery.getByText("Question 2").waitFor();
      await page.reload();
      await gallery.waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("true");

      await head.tap();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
      // The second was seen before the reload; the third is new.
      const ask = gallery.getByRole("button", { name: "Ask something new" });
      await ask.tap();
      await gallery.getByRole("button", { name: /^Questions 2/ }).waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
      await ask.tap();
      await gallery.getByText("Question 3").waitFor();
      expect(await head.getAttribute("aria-expanded")).toBe("true");
      await head.tap();
      expect(await head.getAttribute("aria-expanded")).toBe("false");
    }));

    it.concurrent("works the strip and the fold by keyboard, and says their state", inGallery(async ({ expect, page, gallery, focused }) => {
      const strip = gallery.getByRole("list", { name: "summary strip · five counters" });
      await strip.getByRole("button", { name: "3 need you" }).focus();
      await page.keyboard.press("Tab");
      const second = strip.getByRole("button", { name: "10 running" });
      expect(await focused(second)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await second.getAttribute("aria-pressed")).toBe("true");
      await page.keyboard.press("Space");
      expect(await second.getAttribute("aria-pressed")).toBe("false");
      // The strip follows the focus to a counter past the edge.
      for (let at = 0; at < 3; at++) await page.keyboard.press("Tab");
      const last = strip.getByRole("button").nth(4);
      expect(await focused(last)).toBe(true);
      const [end, box] = [await last.boundingBox(), await strip.boundingBox()];
      // The browser scrolls by whole pixels, and the widths are not whole.
      expect(end!.x + end!.width).toBeLessThanOrEqual(box!.x + box!.width + 2);

      const gates = gallery.getByRole("heading", { level: 3 }).getByRole("button", { name: "Gates 3 Failed: 1 failed on main", exact: true });
      await gates.focus();
      expect(await gates.getAttribute("aria-expanded")).toBe("false");
      await page.keyboard.press("Enter");
      const open = gallery.getByRole("button", { name: "Gates 3 1 failed on main", exact: true });
      expect(await open.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Space");
      expect(await gates.getAttribute("aria-expanded")).toBe("false");
    }));

    it.concurrent("draws a title of 120 characters on two lines in the row, and whole in the sheet", inGallery(async ({ expect, page, sheet, row, openRow }) => {
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        await settled(page, screen.width);
        const title = row(LONG).getByText(LONG);
        const lines = await title.evaluate((text) => text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight));
        expect(Math.round(lines), `at ${screen.width}px`).toBe(2);
        await openRow(LONG);
        const heading = sheet.getByRole("heading", { name: LONG });
        expect((await heading.innerText()).length).toBe(120);
        expect(await heading.evaluate((text) => text.scrollHeight <= text.clientHeight && text.scrollWidth <= text.clientWidth)).toBe(true);
        await page.goBack();
        await sheet.waitFor({ state: "detached" });
      }
    }));

    it.concurrent("goes back one step at a time: the second view, the sheet, and only then the page", inGallery(async ({ expect, page, sheet, row, inSheet, focused, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(200);
      const button = inSheet("Read the log");
      await button.scrollIntoViewIfNeeded();
      const at = await scrolled();
      expect(at).toBeGreaterThan(0);
      await button.tap();
      await sheet.getByRole("heading", { name: /^Log of/ }).waitFor();
      await scrollSheet(50);

      await page.goBack();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      expect(await scrolled()).toBe(at);
      expect(await focused(button)).toBe(true);

      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await expect.poll(() => focused(row(LONG)), { timeout: RENDER_TIMEOUT_MS }).toBe(true);

      // The blank page the tab opened on.
      await page.goBack();
      await expect.poll(() => page.url(), { timeout: RENDER_TIMEOUT_MS }).toBe("about:blank");
    }));

    it.concurrent("closes from the second view in one tap, leaves nothing for Back, and opens again", inGallery(async ({ expect, page, sheet, inSheet, openRow }) => {
      await openRow(LONG);
      await inSheet("Read the log").tap();
      await inSheet("Back").waitFor();
      // Twice in one turn, as an impatient thumb does.
      await inSheet("Close").evaluate((button) => {
        (button as HTMLElement).click();
        (button as HTMLElement).click();
      });
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await openRow("Rebuild the search index");
      expect(await sheet.getByRole("heading", { name: "Rebuild the search index" }).count()).toBe(1);
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
    }));

    it.concurrent("keeps its place through a refresh, and stays open over a record that is gone", inGallery(async ({ expect, sheet, row, inSheet, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(120);
      await inSheet("Refresh").tap();
      await sheet.getByText("2 times").waitFor();
      expect(await scrolled()).toBe(120);

      await inSheet("Take off the list").tap();
      await sheet.getByRole("status").getByText("no longer in the list").waitFor();
      expect(await row(LONG).count()).toBe(0);
      expect(await sheet.getByRole("heading", { name: LONG }).count()).toBe(1);
      expect(await scrolled()).toBe(120);
      expect(await inSheet("Refresh").isDisabled()).toBe(true);
      await inSheet("Close").tap();
      await sheet.waitFor({ state: "detached" });
    }));

    it.concurrent("swaps to another record without closing, and gives the focus to that one's row", inGallery(async ({ expect, page, sheet, row, inSheet, focused, scrolled, scrollSheet, openRow }) => {
      await openRow(LONG);
      await scrollSheet(120);
      await inSheet("Next").tap();
      await sheet.getByRole("heading", { name: "Nightly backup of the shared store" }).waitFor();
      expect(await scrolled()).toBe(0);
      // This one has nothing to do, so no foot.
      expect(await sheet.locator("[data-sheet-foot]").count()).toBe(0);
      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      await expect.poll(() => focused(row(/^Nightly backup/)), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    }));

    it.concurrent("lies under a ticket opened from it, also after a reload, and Back returns to it", inGallery(async ({ expect, page, gallery, sheet, openRow }) => {
      const ticket = page.locator("[data-panel-sheet]");
      await openRow(LONG);
      await sheet.getByRole("link", { name: /^#\d+$/ }).tap();
      await ticket.waitFor();
      expect(await sheet.count()).toBe(1);
      await page.goBack();
      await ticket.waitFor({ state: "detached" });
      await sheet.getByRole("heading", { name: LONG }).waitFor();

      await sheet.getByRole("link", { name: /^#\d+$/ }).tap();
      await ticket.waitFor();
      await page.reload();
      await ticket.waitFor();
      await gallery.waitFor({ state: "attached" });
      expect(await sheet.count()).toBe(0);
      await page.goBack();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      await page.goBack();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
    }));

    it.concurrent("opens straight on a second view, and leaves it in one Close", inGallery(async ({ expect, page, sheet, inSheet, row, openRow }) => {
      const before = await page.evaluate(() => history.length);
      await openRow(/^Sweep of every/);
      await inSheet("Back").waitFor();
      expect(await page.evaluate(() => history.length)).toBe(before + 2);
      await inSheet("Close").tap();
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(STATES);
      expect(await row(/^Sweep of every/).count()).toBe(1);
    }));

    it.concurrent("opens and stays usable where the address names a ticket and the panel has room for it", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto(`${demo!.origin}${STATES}?ticket=4160`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      await openRow(LONG);
      await page.reload();
      await sheet.getByRole("heading", { name: LONG }).waitFor();
      expect(await sheet.count()).toBe(1);
    }));

    it.concurrent("gives a swapped record its own place, not the one of the record before", inGallery(async ({ expect, page, sheet, inSheet, scrolled, scrollSheet, openRow }) => {
      await openRow("Rebuild the search index");
      await scrollSheet(200);
      await inSheet("Read the log").evaluate((button) => (button as HTMLElement).click());
      await inSheet("Back").tap();
      await inSheet("Next").waitFor();
      expect(await scrolled()).toBe(200);
      await inSheet("Next").tap();
      await sheet.getByRole("heading", { name: "Export the month's invoices" }).waitFor();
      await inSheet("Read the log").evaluate((button) => (button as HTMLElement).click());
      await sheet.getByRole("heading", { name: /^Log of Export/ }).waitFor();
      await page.goBack();
      await inSheet("Next").waitFor();
      // After the router has put back what it remembers, which is a frame or two later.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      expect(await scrolled()).toBe(0);
    }));

    it.concurrent("stays under the notch when it stands on the demo's bar", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.addStyleTag({ content: ":root { --safe-top: 59px !important; --demo-banner-height: 94px !important }" });
      const edges = () => sheet.evaluate((element) => [element.getBoundingClientRect().top, element.getBoundingClientRect().bottom].map(Math.round));
      for (const name of [LONG, /^Nightly review/]) {
        await openRow(name);
        await expect.poll(async () => (await edges())[1], { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 94);
        expect((await edges())[0]).toBeGreaterThanOrEqual(59);
        await page.goBack();
        await sheet.waitFor({ state: "detached" });
      }
    }));

    it.concurrent("keeps the foot above the keyboard and clear of the home bar, inside the screen", inGallery(async ({ expect, page, sheet, openRow }) => {
      await page.addStyleTag({ content: ":root { --safe-top: 59px !important; --safe-bottom: 34px !important }" });
      const foot = () => sheet.locator("[data-sheet-foot]").evaluate((element) => Math.round(element.getBoundingClientRect().bottom));
      const box = () => sheet.evaluate((element) => ({ top: Math.round(element.getBoundingClientRect().top), height: Math.round(element.getBoundingClientRect().height) }));
      await openRow(LONG);
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 34);
      expect((await box()).height).toBeLessThanOrEqual(Math.ceil(844 * 0.9));
      await page.goBack();
      await sheet.waitFor({ state: "detached" });

      await openRow(/^Nightly review/);
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(844 - 34);
      expect((await box()).top).toBeGreaterThanOrEqual(59);
      // What a phone does when its keyboard opens: the page stays as tall, and less of it is seen.
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: 500 });
        window.visualViewport!.dispatchEvent(new Event("resize"));
      });
      await expect.poll(foot, { timeout: RENDER_TIMEOUT_MS }).toBe(500);
      expect((await box()).top).toBeGreaterThanOrEqual(59);
    }));

    describe("the filter sheet", () => {
      const example = (gallery: Locator, name: string): Locator => gallery.locator("figure", { hasText: `filter sheet · ${name}` });
      const titles = (figure: Locator): Promise<string[]> => figure.getByText(/^Check \d$/).allTextContents();

      it.concurrent("has no fault at either width, with every choice 44 px high", inGallery(async ({ expect, page, gallery, sheet }) => {
        const problems: string[] = [];
        for (const name of ["none active", "three active", "a page in Spanish"]) {
          const button = example(gallery, name).locator('[data-slot="filter-button"]');
          expect(Math.round((await button.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
          await button.tap();
          await sheet.waitFor();
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settled(page, screen.width);
            for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${name} at ${screen.width}px: ${rule}: ${element} (${detail})`);
            const boxes = await sheet.locator('[data-slot="filter-choice"], [data-sheet-foot] button').evaluateAll((all) =>
              // Rounded: the browser places a box on fractions, and 44 can come out a hair less.
              all.map((one) => ({ height: Math.round(one.getBoundingClientRect().height), right: one.getBoundingClientRect().right })),
            );
            expect(boxes).toHaveLength(13);
            for (const { height, right } of boxes) {
              expect(height, `${name} at ${screen.width}px`).toBeGreaterThanOrEqual(44);
              expect(right, `${name} at ${screen.width}px`).toBeLessThanOrEqual(screen.width - 16);
            }
          }
          await page.goBack();
          await sheet.waitFor({ state: "detached" });
        }
        expect(problems, problems.join("\n")).toEqual([]);
      }));

      it.concurrent("keeps the button 44 px high on the pages whose controls are 32", inGallery(async ({ expect, gallery }) => {
        const height = (mark: string): Promise<number> =>
          gallery.evaluate((section, name) => {
            section.setAttribute(name, "");
            const { height } = section.querySelector('[data-slot="filter-button"]')!.getBoundingClientRect();
            section.removeAttribute(name);
            return Math.round(height);
          }, mark);
        for (const mark of ["data-thumb", "data-report-page"]) expect(await height(mark), mark).toBe(44);
      }));

      it.concurrent("counts each pick at once, keeps the picks when it closes, and Clear brings back everything", inGallery(async ({ expect, page, gallery, sheet, inSheet, focused }) => {
        const figure = example(gallery, "none active");
        const button = figure.locator('[data-slot="filter-button"]');
        const named = (name: string): Promise<void> => gallery.page().locator(`[data-slot="filter-button"][aria-label="${name}"][data-record^="gallery-filters:"]`).waitFor({ state: "attached" });
        const choice = (role: "radio" | "button", name: RegExp): Locator => sheet.getByRole(role, { name });
        expect(await button.textContent()).toBe("Filter");
        await button.tap();
        await inSheet("Show 9").waitFor();

        const failed = choice("radio", /^failed/);
        await failed.tap();
        await inSheet("Show 3").waitFor();
        expect(await failed.getAttribute("aria-checked")).toBe("true");
        await named("Filter, 1 active");
        // The chosen one tapped again stays: one of them is always on.
        await failed.tap();
        expect(await failed.getAttribute("aria-checked")).toBe("true");

        const ada = choice("button", /^ada/);
        const bruno = choice("button", /^bruno/);
        await ada.tap();
        await inSheet("Show 1").waitFor();
        await bruno.tap();
        await inSheet("Show 2").waitFor();
        expect([await ada.getAttribute("aria-pressed"), await bruno.getAttribute("aria-pressed")]).toEqual(["true", "true"]);
        // Two loops are one filter, and an order is none.
        await named("Filter, 2 active");
        await choice("radio", /^oldest first/).tap();
        await named("Filter, 2 active");

        await inSheet("Show 2").tap();
        await sheet.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(STATES);
        await expect.poll(() => focused(button), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        expect(await button.textContent()).toBe("Filter2");
        expect(await titles(figure)).toEqual(["Check 5", "Check 1"]);

        await button.tap();
        await inSheet("Clear").tap();
        await inSheet("Show 9").waitFor();
        await named("Filter");
        expect(await focused(inSheet("Clear"))).toBe(true);
        expect(await choice("radio", /^oldest first/).getAttribute("aria-checked")).toBe("true");
        await inSheet("Close").tap();
        await sheet.waitFor({ state: "detached" });
        expect(await titles(figure)).toHaveLength(9);
      }));

      it.concurrent("says that nothing matches instead of Show 0, in the page's words", inGallery(async ({ expect, gallery, sheet, inSheet }) => {
        for (const [name, open, none, clear, all] of [
          ["none active", "Filter", "No results", "Clear", "Show 9"],
          ["a page in Spanish", "Filtrar", "Sin resultados", "Limpiar", "Ver 9"],
        ] as const) {
          const figure = example(gallery, name);
          await figure.getByRole("searchbox").fill("nothing like this");
          await figure.getByRole("button", { name: open, exact: true }).tap();
          await sheet.locator("[data-sheet-foot]").getByRole("status").getByText(none, { exact: true }).waitFor();
          expect(await sheet.locator("[data-sheet-foot]").getByRole("button").allTextContents()).toEqual([clear]);
          await inSheet(clear).tap();
          await inSheet(all).tap();
          await sheet.waitFor({ state: "detached" });
          expect(await titles(figure)).toHaveLength(9);
        }
      }));

      it.concurrent("opens with the choices that are on, and the button says how many filters", inGallery(async ({ expect, gallery, sheet }) => {
        await example(gallery, "three active").getByRole("button", { name: "Filter, 3 active" }).tap();
        await sheet.waitFor();
        const on = await sheet.locator('[data-slot="filter-choice"][data-state="on"]').allTextContents();
        expect(on.map((words) => words.replace(/ \d+$/, ""))).toEqual(["failed", "ada", "bruno", "nightly", "newest first"]);
      }));
    });
  });

  describe("the address of a ticket and of a pull request (#862)", () => {
    const AGENTS = ofProject("/");
    const LOOP = `/p/${SHOWCASE_ID}/loops/${SHOWCASE_ROSTER[0]!.name}`;
    const DESKTOP = { width: 1600, height: 900 };
    let context: BrowserContext;
    let page: Page;
    let crashes: string[];
    let known: { ticket: { number: number; title: string }; pull: { number: number; title: string } };

    const sheet = () => page.locator("[data-panel-sheet]");
    const query = (): string => new URL(page.url()).search;

    async function open(path: string, screen: { width: number; height: number }): Promise<void> {
      await page.setViewportSize(screen);
      await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
    }

    beforeEach(async () => {
      context = await phone();
      page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      crashes = [];
      page.on("pageerror", (error) => crashes.push(error.message));
      await open(AGENTS, SCREENS[0]);
      known ??= await page.evaluate(async (project) => {
        const read = (await (await fetch(`/api/p/${project}/frontier`)).json()) as FrontierRead;
        const { number, title } = read.view!.tree.flatMap(({ roots }) => roots).find((node) => node.state !== "done")!;
        const pull = read.pulls![0]!;
        return { ticket: { number, title }, pull: { number: pull.number, title: pull.title } };
      }, SHOWCASE_ID);
    });
    afterEach(async () => {
      await context.close();
    });

    it("puts its tab in front of the desktop's panel, and closing the tab takes the query off", async () => {
      const panel = page.getByRole("complementary", { name: "Side panel" });
      for (const kind of ["pull", "ticket"] as const) {
        await open(`${LOOP}?${kind}=${known[kind].number}`, DESKTOP);
        await panel.getByRole("heading", { name: known[kind].title }).waitFor();
        expect(await panel.locator('[role="tab"][aria-selected="true"]').first().textContent()).toContain(String(known[kind].number));
        expect(await sheet().count()).toBe(0);
        expect(query()).toBe(`?${kind}=${known[kind].number}`);
      }
      await panel.locator('[role="tab"][aria-selected="true"]').first().press("Delete");
      await expect.poll(query, { timeout: RENDER_TIMEOUT_MS }).toBe("");
      expect(new URL(page.url()).pathname).toBe(LOOP);
      expect(crashes).toEqual([]);
    });

    it.each(["pull", "ticket"] as const)("opens a %s as a full-screen sheet on a phone, and Close returns to the page", async (kind) => {
      await open(`${LOOP}?${kind}=${known[kind].number}`, SCREENS[0]);
      await sheet().getByRole("heading", { name: known[kind].title }).waitFor();
      // The whole detail, not its first frame: the sheet is outside #root, which `rendered` watches.
      await sheet().locator('[data-slot="skeleton"]').first().waitFor({ state: "detached" });
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        // Polled: the sheet slides in.
        await expect
          .poll(() => sheet().evaluate((element) => {
            const { left, right, top, bottom } = element.getBoundingClientRect();
            // Down to the demo's own banner, which keeps the foot of the screen under every sheet.
            const foot = document.querySelector(".demo-banner")!.getBoundingClientRect().top;
            return { left, right, top, toTheFoot: bottom >= foot, page: document.documentElement.scrollWidth };
          }), { timeout: RENDER_TIMEOUT_MS })
          .toEqual({ left: 0, right: screen.width, top: 0, toTheFoot: true, page: screen.width });
        const faults = (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${screen.width}px: ${rule}: ${element} (${detail})`);
        expect(faults, faults.join("\n")).toEqual([]);
      }
      await sheet().getByRole("button", { name: "Close" }).click();
      await sheet().waitFor({ state: "detached" });
      expect(query()).toBe("");
      expect(new URL(page.url()).pathname).toBe(LOOP);
      expect(crashes).toEqual([]);
    });

    it("opens from a triage unit tapped on the Agents page; Back closes it, and Close leaves nothing for Back to undo", async () => {
      const triage = page.locator('[data-support-fold="triage"]');
      await triage.getByRole("button", { name: /^Triage/ }).tap();
      const number = triage.locator('[data-slot="record-row"]').first();
      const before = await page.evaluate(() => history.length);
      // Clear of the bottom bar, or the tap itself would scroll the page.
      await number.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      const at = await page.evaluate(() => window.scrollY);
      const named = `?ticket=${/^#(\d+)/.exec(await number.innerText())![1]}`;

      await number.tap();
      await sheet().waitFor();
      expect(query()).toBe(named);
      await page.goBack();
      await sheet().waitFor({ state: "detached" });
      expect(new URL(page.url()).pathname).toBe(AGENTS);
      expect(query()).toBe("");
      await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: RENDER_TIMEOUT_MS }).toBe(at);
      // Focus is back on the row, not at the top of the page.
      await expect.poll(() => number.evaluate((element) => element === document.activeElement), { timeout: RENDER_TIMEOUT_MS }).toBe(true);

      await number.tap();
      await sheet().waitFor();
      await sheet().getByRole("button", { name: "Close" }).click();
      await sheet().waitFor({ state: "detached" });
      expect(query()).toBe("");
      // One entry was added and it is ahead, not behind: Close went back over it.
      expect(await page.evaluate(() => history.length)).toBe(before + 1);
      expect(await page.evaluate(() => (window as Window & { navigation?: { canGoForward: boolean } }).navigation?.canGoForward)).toBe(true);
      expect(crashes).toEqual([]);
    });

    it("goes with the panel, and leaves no sheet over the page, when the panel loses its room", async () => {
      await open(`${AGENTS}?ticket=${known.ticket.number}`, DESKTOP);
      const panel = page.getByRole("complementary", { name: "Side panel" });
      await panel.waitFor();
      await page.setViewportSize({ width: 1000, height: 900 });
      await panel.waitFor({ state: "detached" });
      await expect.poll(query, { timeout: RENDER_TIMEOUT_MS }).toBe("");
      expect(await sheet().count()).toBe(0);
      expect(crashes).toEqual([]);
    });

    it("survives the landing redirect", async () => {
      // `/` opens the project used last, which the page before this one made kitchen-sink.
      await page.goto(`${demo!.origin}/backlog?ticket=${known.ticket.number}`);
      await sheet().getByRole("heading", { name: known.ticket.title }).waitFor();
      expect(new URL(page.url()).pathname).toBe(ofProject("/backlog"));
    });

    it.each([SCREENS[0], DESKTOP])("opens the page at $width px whatever the number is", async (screen) => {
      for (const bad of ["?ticket=abc", "?pull=0"]) {
        await open(`${AGENTS}${bad}`, screen);
        // A phone draws no number before a fold is opened, so its rows say that the page is there.
        await page.locator("main").locator(screen === DESKTOP ? 'a:text-matches("^#[0-9]+$")' : '[data-record^="agent:"]').first().waitFor();
        expect(await sheet().count()).toBe(0);
        expect(await page.getByRole("complementary", { name: "Side panel" }).count()).toBe(0);
      }
      // Well formed, but no ticket of the project: its tab opens, and says it could not be read.
      for (const unknown of ["?ticket=999999", "?pull=999999"]) {
        await open(`${AGENTS}${unknown}`, screen);
        // Exact: a phone's bar has the number too.
        await page.getByRole("heading", { name: "#999999", exact: true }).waitFor();
      }
      expect(crashes).toEqual([]);
    });
  });

  describe("the ticket and the pull request on a phone (#1015, #1016, #1018)", () => {
    const sheetOf = (page: Page): Locator => page.locator("[data-panel-sheet]");

    /** The ticket or pull request `query` names over `screen`, at rest, without the demo's own bar, which no phone has. */
    const onTicket = (number: number, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> => onSheet(`ticket=${number}`, screen, check);
    const onPull = (number: number, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> => onSheet(`pull=${number}`, screen, check);

    async function onSheet(query: string, screen: { width: number; height: number }, check: (page: Page, sheet: Locator) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${ofProject(`/backlog?${query}`)}`);
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await sheetOf(page).waitFor();
        await still(page);
        await check(page, sheetOf(page));
      } finally {
        await context.close();
      }
    }

    const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
    /** Whether all of it is in sight: above the action bar, with nothing scrolled. */
    const onFirstScreen = async (sheet: Locator, part: Locator): Promise<boolean> => {
      const box = await boxOf(part);
      return box.y >= 48 && box.y + box.height <= (await boxOf(sheet.locator("[data-open-bar]"))).y;
    };
    const said = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();

    it.each(SCREENS)("says who acts next in the Backlog's words, under one bar with no ring on Close, at $width px", async (screen) => {
      await onTicket(4094, screen, async (page, sheet) => {
        const line = sheet.getByText(/^You decide, then take/);
        const words = await said(line);
        expect(words).toMatch(/waits on a person applying migrations\/0042_audit_log\.sql$/);
        expect(await onFirstScreen(sheet, line)).toBe(true);
        // Behind the sheet the Backlog says the same, chip and all.
        const backlog = (await page.locator("main").evaluate((main) => main.textContent ?? "")).replace(/\s+/g, " ");
        expect(backlog).toContain(words.replace(/^You /, ""));

        const buttons = sheet.getByRole("button");
        expect(await buttons.nth(0).getAttribute("aria-label")).toBe("Refresh");
        expect(await said(buttons.nth(1))).toBe("Close");
        for (const index of [0, 1]) {
          const box = await boxOf(buttons.nth(index));
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.y + box.height).toBeLessThanOrEqual(48);
        }
        expect(await sheet.evaluate((element) => element === document.activeElement)).toBe(true);
      });
    });

    it("shows its pull request, its description and the latest comment, and the earlier ones after one tap", async () => {
      await onTicket(4102, SCREENS[0], async (_page, sheet) => {
        expect(await said(sheet.locator('[data-slot="record-row"]'))).toMatch(/^Remember the table's column widths .*#7102 · Open · a check failed$/);
        await sheet.getByText("A person can drag a column's edge", { exact: false }).waitFor();
        const comments = sheet.locator("article");
        expect(await comments.count()).toBe(1);
        expect(await said(comments)).toContain("CI is red on PR #7102");
        const more = sheet.getByRole("button", { name: "Show 3 earlier comments" });
        expect((await boxOf(more)).height).toBeGreaterThanOrEqual(44);
        await more.tap();
        await expect.poll(() => comments.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        // Still the latest first, then the ones before it from the newest down.
        expect(await said(comments.first())).toContain("CI is red on PR #7102");
        await sheet.getByRole("button", { name: "Hide earlier comments" }).tap();
        await expect.poll(() => comments.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
      });
    });

    it("keeps Details closed, with every fact of the desktop's rows in it", async () => {
      await onTicket(4102, SCREENS[0], async (page, sheet) => {
        const details = sheet.getByRole("button", { name: /^Details/ });
        expect(await details.getAttribute("aria-expanded")).toBe("false");
        expect(await said(details)).toBe("Details 4 labels · example-bot");
        await details.tap();
        const facts = sheet.locator("dl");
        await facts.waitFor();
        // Closed again the next time it opens, whatever was left open.
        const again = async (): Promise<void> => {
          await sheet.getByRole("button", { name: "Close" }).tap();
          await sheet.waitFor({ state: "detached" });
          await page.goto(`${demo!.origin}${ofProject("/backlog?ticket=4102")}`);
          await sheet.getByRole("button", { name: /^Details 4 labels/ }).waitFor();
          expect(await details.getAttribute("aria-expanded")).toBe("false");
        };
        expect(await facts.locator("dt").allInnerTexts()).toEqual(["Repository", "Agent", "Why", "Status", "Labels", "Assignees", "Author"]);
        const text = await said(facts);
        for (const fact of ["api", "bo", "In flight", "enhancement", "repo:api", "ready-for-agent", "bo-wip", "example-bot", "example-noor"]) expect(text).toContain(fact);
        await again();
      });
    });

    it.each(SCREENS)("keeps the way to the pull request and to the tracker in view while it scrolls, at $width px", async (screen) => {
      await onTicket(4102, screen, async (page, sheet) => {
        const bar = sheet.locator("[data-open-bar]");
        const at = await boxOf(bar);
        expect(at.y + at.height).toBe(screen.height);
        const out = bar.getByRole("link", { name: "Open on GitHub" });
        expect(await out.getAttribute("href")).toMatch(/\/issues\/4102$/);
        const pull = bar.getByRole("button", { name: "Pull #7102" });
        for (const target of [out, pull]) expect((await boxOf(target)).height).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Show 3 earlier comments" }).tap();
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        const author = sheet.locator("dt", { hasText: "Author" });
        await author.scrollIntoViewIfNeeded();
        expect(await onFirstScreen(sheet, author)).toBe(true);
        expect(await sheet.locator("[data-scroll-restoration-id]").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        expect(await boxOf(bar)).toEqual(at);

        await pull.tap();
        await sheet.getByRole("heading", { name: "Pull request #7102" }).waitFor();
        expect(new URL(page.url()).search).toContain("pull=7102");
        // And back again, from the pull request's own bar.
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Ticket #4102" }).tap();
        await sheet.getByRole("heading", { name: "Ticket #4102" }).waitFor();
      });
    });

    it.each(SCREENS)("says what the backlog knows when the full read is refused, on the first screen, at $width px", async (screen) => {
      await onTicket(4097, screen, async (_page, sheet) => {
        const notice = sheet.getByText(/^The ticket could not be read in full:/);
        for (const part of [sheet.getByText(/^You park ran out/), sheet.locator('[data-slot="record-row"]'), notice, sheet.getByRole("button", { name: "Try again" })]) {
          await part.waitFor();
          expect(await onFirstScreen(sheet, part)).toBe(true);
        }
        expect(await notice.count()).toBe(1);
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        await sheet.locator("dl").waitFor();
        expect(await said(sheet)).not.toMatch(/Unknown|Not read/);
      });
    });

    it("opens the ticket that blocks one from its number", async () => {
      await onTicket(4123, SCREENS[0], async (_page, sheet) => {
        await sheet.getByText("Blocked by").waitFor();
        await sheet.getByRole("button", { name: "#4120", exact: true }).tap();
        await sheet.getByRole("heading", { name: "Ticket #4120" }).waitFor();
      });
    });

    it("says how long ago a closed ticket ended, and names nobody to act", async () => {
      await onTicket(4099, SCREENS[0], async (_page, sheet) => {
        await sheet.getByText("Done 1h ago", { exact: true }).waitFor();
        expect(await sheet.getByText(/^(You|Waiting|Unclaimed)\b/).count()).toBe(0);
      });
    });

    it("lines the parent spec up with the other details", async () => {
      await onTicket(4120, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        const spec = sheet.locator("dl").getByRole("button", { name: /^#4144 / });
        await spec.waitFor();
        expect((await boxOf(spec)).x).toBe((await boxOf(sheet.locator("dt").first())).x);
      });
    });

    it("keeps a pull request's tab when the phone is turned on its side", async () => {
      await onTicket(4102, SCREENS[0], async (page, sheet) => {
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Pull #7102" }).tap();
        const code = sheet.getByRole("tab", { name: /^Code/ });
        await code.tap();
        await page.setViewportSize({ width: 844, height: 390 });
        await sheet.locator("[data-open-bar]").waitFor({ state: "detached" });
        expect(await code.getAttribute("aria-selected")).toBe("true");
      });
    });

    /** The rows of "In the way", in the order drawn. */
    const wayOf = (sheet: Locator): Locator => sheet.locator("[data-in-the-way] > li");
    /** Waits for the full read, which alone knows the reviewer's name or the merge state. */
    const wayIs = async (sheet: Locator, rows: readonly (string | RegExp)[]): Promise<void> => {
      for (const row of rows) await wayOf(sheet).filter({ hasText: row }).waitFor();
      expect(await wayOf(sheet).count()).toBe(rows.length);
    };
    /** Whether it is in sight between the tabs, which stay, and the action bar. */
    const underTabs = async (sheet: Locator, part: Locator): Promise<boolean> => {
      const box = await boxOf(part);
      const tabs = await boxOf(sheet.getByRole("tablist"));
      return box.y >= tabs.y + tabs.height && box.y + box.height <= (await boxOf(sheet.locator("[data-open-bar]"))).y;
    };

    it.each(SCREENS)("lists what is in a pull request's way, in order, on the first screen, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        const reasons = ["2 checks failed", "Changes requested · example-noor", "1 check running"];
        await wayIs(sheet, reasons);
        expect(await wayOf(sheet).allInnerTexts()).toEqual(reasons);
        for (const row of await wayOf(sheet).all()) {
          expect(await onFirstScreen(sheet, row)).toBe(true);
          expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        }
        for (const tab of await sheet.getByRole("tab").all()) expect((await boxOf(tab)).height).toBeGreaterThanOrEqual(44);
        // The state, who wrote it, how old it is and its size, on one line.
        expect(await said(sheet.locator("h2 + p").first())).toMatch(/^Open · example-bot · \d+m · \+\d+ −\d+$/);
      });
    });

    it.each([
      [7103, "In the merge queue"],
      [7099, "Merged 1h ago"],
    ] as const)("says in one row where pull request %i stands", async (number, words) => {
      await onPull(number, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).waitFor();
        await wayIs(sheet, [words]);
        expect(await onFirstScreen(sheet, wayOf(sheet))).toBe(true);
        expect(await wayOf(sheet).getByRole("button").count()).toBe(0);
      });
    });

    it("lists a conflict before the draft and the review it waits for", async () => {
      await onPull(7107, SCREENS[0], async (_page, sheet) => {
        const reasons = ["Has conflicts with main", "Draft", "Waits for a review"];
        await wayIs(sheet, reasons);
        expect(await wayOf(sheet).allInnerTexts()).toEqual(reasons);
      });
    });

    it.each(SCREENS)("goes from a reason to its checks and to the comments, and opens them, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await wayIs(sheet, ["2 checks failed", "Changes requested · example-noor", "1 check running"]);
        const checks = sheet.getByRole("button", { name: /^Checks/ });
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        const under = await page.evaluate(() => window.scrollY);
        for (const [fold, reason, first] of [
          [checks, /^2 checks failed/, sheet.locator("[data-checks] > li").first()],
          [comments, /^Changes requested/, sheet.locator("article header").first()],
        ] as const) {
          // Closed by hand first: the tap has to open it, not only go there.
          await fold.tap();
          expect(await fold.getAttribute("aria-expanded")).toBe("false");
          await sheet.getByRole("button", { name: reason }).tap();
          expect(await fold.getAttribute("aria-expanded")).toBe("true");
          expect(await underTabs(sheet, fold)).toBe(true);
          expect(await underTabs(sheet, first)).toBe(true);
        }
        // The sheet scrolled, and the page behind it did not.
        expect(await page.evaluate(() => window.scrollY)).toBe(under);
      });
    });

    it.each(SCREENS)("opens the comments of a pull request asked to change on the latest, then a row for each thread, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        const rows = sheet.locator("[data-threads] > li");
        await rows.first().waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("true");
        expect(await said(comments)).toMatch(/^Comments 6 example-bot · \d+m$/);
        const articles = sheet.locator("article");
        expect(await articles.count()).toBe(1);
        expect(await said(articles)).toContain("has this pull request now");
        expect(await Promise.all((await rows.all()).map(said))).toEqual([
          expect.stringMatching(/^column-widths\.ts:\d+ 1 reply example-noor: setItem throws when the storage is full/),
          expect.stringMatching(/^table\.tsx:\d+ No replies example-noor: The print page used/),
          expect.stringMatching(/^table\.test\.ts:47 2 replies Outdated · example-noor: Nothing waits for the save/),
        ]);
        for (const row of await rows.getByRole("button").all()) expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);

        await sheet.getByRole("button", { name: "Show 2 earlier comments" }).tap();
        await expect.poll(() => articles.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        // Newest first, the verdict beside a name that is whole.
        const review = articles.nth(1);
        expect(await said(review.locator("header"))).toMatch(/^EX example-noor Changes requested \d+m$/i);
        expect(await review.getByText("example-noor", { exact: true }).evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
        const links = await articles.getByRole("link", { name: "Open on GitHub" }).evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(new Set(links).size).toBe(3);
        for (const link of links) expect(link).toMatch(/\/pull\/7102#/);
      });
    });

    /** What in the threads has to be dragged sideways to be read. */
    const draggable = (sheet: Locator): Promise<string[]> =>
      sheet.locator("[data-threads]").evaluate((list) =>
        [list, ...list.querySelectorAll("*")].filter((part) => part.scrollWidth > part.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(part).overflowX)).map((part) => part.outerHTML.slice(0, 120)),
      );

    it.each(SCREENS)("opens a review thread in place, with its folder, wrapped lines and replies, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        const rows = sheet.locator("[data-threads] > li");
        await rows.first().waitFor();
        for (const [index, replies, line] of [
          [0, 1, "store.setItem("],
          [1, 0, "columns.map(() => COLUMN_WIDTH"],
          [2, 2, "const again = await table.reload();"],
        ] as const) {
          const row = rows.nth(index);
          const button = row.getByRole("button").first();
          expect(await button.getAttribute("aria-expanded")).toBe("false");
          await button.tap();
          expect(await button.getAttribute("aria-expanded")).toBe("true");
          expect(await row.locator("article").count()).toBe(1 + replies);
          await row.getByText("web/", { exact: true }).waitFor();
          expect(await row.locator("pre").innerText()).toContain(line);
          expect(await row.getByRole("link", { name: "Open on GitHub" }).count()).toBe(1 + replies);
        }
        // No second sheet, and nothing in them to drag sideways.
        expect(await page.locator('[data-slot="sheet-content"], [data-slot="dialog-content"]').count()).toBe(1);
        expect(await draggable(sheet)).toEqual([]);
      });
    });

    it("wraps the code and the table in a thread's reply too", async () => {
      await onPull(7103, SCREENS[1], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Comments/ }).tap();
        await sheet.locator("[data-threads] button").first().tap();
        await sheet.locator("[data-threads] article pre").getByText("Command palette").waitFor();
        // And a table with a cell longer than the screen.
        await sheet.locator("[data-threads] article table").getByText(/command-palette-dialog/).waitFor();
        expect(await draggable(sheet)).toEqual([]);
      });
    });

    it.each([
      [7103, /^Comments 3 example-reviewer · \d+m$/],
      [7099, /^Comments 2 example-sam · 1h$/],
    ] as const)("keeps the comments of pull request %i closed to one line", async (number, line) => {
      await onPull(number, SCREENS[0], async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        await comments.waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("false");
        expect(await said(comments)).toMatch(line);
        expect(await sheet.locator("article").count()).toBe(0);
      });
    });

    it.each(SCREENS)("opens the comments to say that the review comments could not be read, at $width px", async (screen) => {
      await onPull(7107, screen, async (_page, sheet) => {
        const comments = sheet.getByRole("button", { name: /^Comments/ });
        await comments.waitFor();
        expect(await comments.getAttribute("aria-expanded")).toBe("true");
        await sheet.getByText("The review comments could not be read: gh api comments: HTTP 502: Bad Gateway").waitFor();
        expect(await sheet.getByText("No comments yet").count()).toBe(0);
        expect(await sheet.locator("article").count()).toBe(1);
        // Closed, the line itself warns.
        await comments.tap();
        await expect.poll(() => comments.textContent(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/Warning:\s*Review comments could not be read/);
        expect(await comments.getAttribute("aria-expanded")).toBe("false");
      });
    });

    it("draws the failed and running checks first, the rest after one tap, and each opens its own page", async () => {
      await onPull(7102, SCREENS[0], async (_page, sheet) => {
        const rows = sheet.locator("[data-checks] > li");
        await rows.first().waitFor();
        expect(await rows.count()).toBe(3);
        expect(await rows.getByRole("img").evaluateAll((icons) => icons.map((icon) => icon.getAttribute("aria-label")))).toEqual(["Failed", "Failed", "Running"]);
        await sheet.getByRole("button", { name: "Show 11 passed and skipped" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(14);
        const links = await rows.getByRole("link").evaluateAll((all) => all.map((link) => link.getAttribute("href") ?? ""));
        expect(new Set(links).size).toBe(14);
        for (const link of links) expect(link).toMatch(/\/actions\/runs\/\d+\/job\/\d+$/);
      });
    });

    it("keeps Checks closed when all of them passed, and Details closed with every fact in it", async () => {
      await onPull(7099, SCREENS[0], async (_page, sheet) => {
        const checks = sheet.getByRole("button", { name: /^Checks/ });
        await checks.waitFor();
        expect(await checks.getAttribute("aria-expanded")).toBe("false");
        expect(await said(checks)).toMatch(/^Checks (All \d+ passed|\d+ passed, \d+ skipped)$/);
      });
      await onPull(7102, SCREENS[0], async (_page, sheet) => {
        const details = sheet.getByRole("button", { name: /^Details/ });
        await details.waitFor();
        expect(await details.getAttribute("aria-expanded")).toBe("false");
        expect(await said(details)).toBe("Details 2 labels · 2 reviewers");
        await details.tap();
        const facts = sheet.locator("dl");
        await facts.waitFor();
        expect(await facts.locator("dt").allInnerTexts()).toEqual(["Reviewers", "Labels", "Assignees", "Merge", "Author", "Closes", "Repository", "Into", "From", "Size"]);
        const text = await said(facts);
        for (const fact of ["example-noor", "Review requested", "medi-wip", "Blocked by branch rules", "#4102", "example-org/", "main", "bo/4102-remember-the-table-s-column-widths", "4 files"]) expect(text).toContain(fact);
      });
    });

    it.each(SCREENS)("keeps the bar and the tabs while the title scrolls away, on each tab, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await sheet.locator("[data-threads] > li").last().scrollIntoViewIfNeeded();
        const tabs = sheet.getByRole("tablist");
        const at = (await boxOf(tabs)).y;
        expect(at).toBeLessThanOrEqual(50);
        for (const name of [/^Timeline/, /^Code/]) {
          await sheet.getByRole("tab", { name }).tap();
          await still(page);
          expect((await boxOf(tabs)).y).toBe(at);
          // It starts at its top, not where the tab before it was read to.
          expect((await boxOf(sheet.getByRole("tabpanel"))).y).toBeGreaterThanOrEqual(at);
        }
      });
    });

    it.each(SCREENS)("says what the backlog knows of a pull request whose full read is refused, at $width px", async (screen) => {
      await onPull(7096, screen, async (_page, sheet) => {
        const notice = sheet.getByText(/^The pull request could not be read in full:/);
        await notice.waitFor();
        await wayIs(sheet, ["Changes requested", "Checks running"]);
        for (const part of [...(await wayOf(sheet).all()), notice, sheet.getByRole("button", { name: "Try again" })]) expect(await onFirstScreen(sheet, part)).toBe(true);
        expect(await said(sheet.locator("h2 + p").first())).toMatch(/^Open · example-bot · 1h · \+188 −20$/);
        await sheet.locator("[data-open-bar]").getByRole("button", { name: "Ticket #4096" }).waitFor();
        await sheet.getByRole("button", { name: /^Details/ }).tap();
        expect(await said(sheet.locator("dl"))).toContain("Checks running");
      });
    });

    it("names who acts next on a pull request in its ticket's words", async () => {
      let words = "";
      await onTicket(4094, SCREENS[0], async (_page, sheet) => {
        words = await said(sheet.getByText(/^You decide, then take/));
      });
      await onPull(7094, SCREENS[0], async (_page, sheet) => {
        expect(await said(sheet.getByText(/^You decide, then take/))).toBe(words);
      });
      // A merged one leaves nobody to act.
      await onPull(7099, SCREENS[0], async (_page, sheet) => {
        await sheet.getByRole("button", { name: /^Details/ }).waitFor();
        expect(await sheet.getByText(/^(You|Waiting)\b/).count()).toBe(0);
      });
    });

    const openTab = (sheet: Locator, name: RegExp): Promise<void> => sheet.getByRole("tab", { name }).tap();
    /** The bottom edge of the tabs, which stay. */
    const tabsEnd = async (sheet: Locator): Promise<number> => {
      const box = await boxOf(sheet.locator("[data-place-sticky]"));
      return box.y + box.height;
    };
    /** What in the open tab leaves the screen, sideways, or has to be dragged to be read. */
    const offScreen = (sheet: Locator): Promise<string[]> =>
      sheet.getByRole("tabpanel").evaluate((panel) =>
        [...panel.querySelectorAll("*")]
          .filter((part) => {
            const box = part.getBoundingClientRect();
            if (box.width <= 1) return false;
            return box.left < -1 || box.right > window.innerWidth + 1 || (part.scrollWidth > part.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(part).overflowX));
          })
          .map((part) => part.outerHTML.slice(0, 120)),
      );

    it.each(SCREENS)("opens Code on the list of files, all closed, each with its folder, size and threads, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        const files = sheet.locator("[data-file]");
        await files.first().getByText("1 thread", { exact: true }).waitFor();
        expect(await Promise.all((await files.all()).map(said))).toEqual([
          expect.stringMatching(/^column-widths\.ts web\/ \+\d+ −0 1 1 thread$/),
          expect.stringMatching(/^table\.test\.ts web\/ \+\d+ −\d+ 1 1 thread$/),
          expect.stringMatching(/^table\.tsx web\/ \+\d+ −\d+ 1 1 thread$/),
          expect.stringMatching(/^view-settings\.tsx web\/ \+\d+ −\d+$/),
        ]);
        for (const file of await files.all()) {
          expect(await file.getByRole("button").getAttribute("aria-expanded")).toBe("false");
          expect(await onFirstScreen(sheet, file)).toBe(true);
          expect((await boxOf(file)).height).toBeGreaterThanOrEqual(44);
        }
        expect(await sheet.locator("[data-line]").count()).toBe(0);
        await sheet.getByRole("button", { name: "Refresh the patch" }).waitFor();
      });
    });

    it.each(SCREENS)("reads every line and thread of the patch without dragging it sideways, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByText("1 thread", { exact: true }).first().waitFor();
        await sheet.getByRole("button", { name: "Expand all" }).tap();
        await sheet.getByRole("button", { name: "Collapse all" }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);

        // Three threads, as wide as the screen; the one off the diff says so.
        const threads = sheet.locator("[data-line-thread]");
        expect(await threads.count()).toBe(3);
        for (const thread of await threads.all()) expect((await boxOf(thread)).width).toBe(screen.width);
        await sheet.locator('[data-file="web/table.test.ts"]').getByText("Comments on lines no longer in the diff").waitFor();
        // Right under the line it is about.
        const above = await threads.first().evaluate((thread) => thread.closest("[data-file] > * > *")!.querySelector("[data-line-thread]")!.parentElement!.parentElement!.previousElementSibling!.textContent);
        expect(above).toContain("store.setItem(");

        // One number a line: the old one on a removed line, the new one on any other.
        const numbers = await sheet.locator('[data-file="web/table.tsx"] [data-line]').evaluateAll((lines) => lines.slice(0, 5).map((line) => `${line.getAttribute("data-line")} ${line.children[0]!.textContent}`));
        expect(numbers).toEqual(["del 1", "add 1", "add 2", "context 3", "context 4"]);

        // A wrapped line goes on under its own first character.
        const hung = await sheet.locator("[data-line]").evaluateAll((lines) =>
          lines.flatMap((line) => {
            const code = line.children[2]!;
            const text = code.firstChild;
            if (text === null || text.nodeType !== Node.TEXT_NODE || !/^ {2,16}\S/.test(text.textContent!)) return [];
            const range = document.createRange();
            range.setStart(text, /\S/.exec(text.textContent!)!.index);
            range.setEnd(text, text.textContent!.length);
            // Where each row of it starts: a row can be in pieces, and a space at its end has a box of no width.
            const starts = new Map<number, number>();
            for (const { top, left, width } of range.getClientRects()) if (width > 0) starts.set(Math.round(top), Math.min(starts.get(Math.round(top)) ?? Infinity, left));
            const lefts = [...starts.values()];
            return lefts.length > 1 ? [Math.max(...lefts) - Math.min(...lefts)] : [];
          }),
        );
        expect(hung.length).toBeGreaterThan(5);
        expect(Math.max(...hung)).toBeLessThanOrEqual(1);
      });
    });

    it.each(SCREENS)("keeps the name of an open file under the tabs while it is read, and its row in sight once closed, at $width px", async (screen) => {
      await onPull(7102, screen, async (page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByRole("button", { name: "Expand all" }).tap();
        const file = sheet.locator('[data-file="web/table.test.ts"]');
        const row = file.getByRole("button").first();
        const under = await tabsEnd(sheet);
        for (const at of [12, 30]) {
          await file.locator("[data-line]").nth(at).evaluate((line) => line.scrollIntoView({ block: "center" }));
          await still(page);
          expect(Math.abs((await boxOf(row)).y - (await tabsEnd(sheet)))).toBeLessThanOrEqual(1);
        }
        expect(await tabsEnd(sheet)).toBeLessThanOrEqual(under);
        // Nothing shows through it: the row itself is what a tap there meets.
        const box = await boxOf(row);
        expect(await row.evaluate((element, [x, y]) => element.contains(document.elementFromPoint(x!, y!)), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
        await row.tap();
        await still(page);
        expect(await row.getAttribute("aria-expanded")).toBe("false");
        expect(await underTabs(sheet, row)).toBe(true);
      });
    });

    it("keeps the notes of a patch: a big file opens, and the review comments could not be read", async () => {
      await onPull(7107, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        await sheet.getByText("The review comments could not be read: gh api comments: HTTP 502: Bad Gateway").waitFor();
        const file = sheet.locator('[data-file="src/export/fixtures/v1-records.json"]');
        await file.getByRole("button").tap();
        await expect.poll(() => file.locator('[data-line="del"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(1_200);
        expect(await offScreen(sheet)).toEqual([]);
      });
    });

    it("says what a renamed file was called, and keeps the indent of a line that starts with a tab", async () => {
      await onPull(7099, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Code/);
        const file = sheet.locator('[data-file="web/pages.mk"]');
        await file.getByRole("button").tap();
        await file.getByText("Renamed from web/table.mk", { exact: true }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);
        const { rows, indent } = await file.locator('[data-line="add"]').evaluate((line) => {
          const code = line.children[2]!;
          const range = document.createRange();
          range.selectNodeContents(code.lastChild!);
          const lefts = [...range.getClientRects()].filter(({ width }) => width > 0).map(({ left }) => Math.round(left));
          return { rows: [...new Set(lefts)], indent: lefts[0]! - code.getBoundingClientRect().left };
        });
        // Every row of it starts at one place, which is not the edge.
        expect(rows).toHaveLength(1);
        expect(indent).toBeGreaterThan(8);
      });
    });

    it.each(SCREENS)("starts the timeline at the newest of ten events, and shows all of them after one tap, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        const rows = sheet.locator('[role="tabpanel"] > ol > li');
        await rows.first().waitFor();
        const words = async (): Promise<string[]> => Promise.all((await rows.all()).map(said));
        const first = await words();
        expect(first).toHaveLength(10);
        expect(first[0]).toMatch(/^example-bot commented 8m medi has this pull request now/);
        expect(first[1]).toMatch(/^example-bot force-pushed the branch/);
        expect(first[9]).toMatch(/^example-bot committed Test that the widths survive a reload/);

        const all = sheet.getByRole("button", { name: "Show all 12" });
        expect((await boxOf(all)).height).toBeGreaterThanOrEqual(44);
        await all.tap();
        await sheet.getByRole("button", { name: "Show fewer" }).waitFor();
        // The three commits it began with are one line, which opens.
        const run = rows.last().getByRole("button");
        expect(await said(run)).toMatch(/^example-bot added 3 commits \d+m$/);
        expect(await rows.last().getByRole("listitem").count()).toBe(0);
        await run.tap();
        expect((await rows.last().getByRole("listitem").allInnerTexts()).map((text) => text.split("\n")[0])).toEqual([
          "Test that the widths survive a reload",
          "Read the saved widths when the table opens",
          "Keep each column's width in the view settings",
        ]);
        expect(await offScreen(sheet)).toEqual([]);
      });
    });

    it.each(SCREENS)("cuts a comment in the timeline to three lines until it is opened, at $width px", async (screen) => {
      await onPull(7102, screen, async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        const review = sheet.locator('[role="tabpanel"] > ol > li').filter({ hasText: "example-noor" }).first();
        const cut = review.getByText(/^This is close\./);
        const lines = await cut.evaluate((text) => Math.round(text.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(text).lineHeight)));
        expect(lines).toBe(3);
        await review.getByRole("button", { name: "Show more" }).tap();
        // In full it is Markdown again: its list is a list.
        await review.getByRole("listitem").getByText(/does not wait for something/).waitFor();
        await review.getByText("The rest reads well.", { exact: true }).waitFor();
        expect(await offScreen(sheet)).toEqual([]);
        await review.getByRole("button", { name: "Show less" }).tap();
        await review.getByRole("button", { name: "Show more" }).waitFor();
      });
    });

    it("says why the timeline could not be read", async () => {
      await onPull(7107, SCREENS[1], async (_page, sheet) => {
        await openTab(sheet, /^Timeline/);
        await sheet.getByText("The timeline could not be read: gh api timeline: HTTP 502: Bad Gateway").waitFor();
        expect(await sheet.locator('[role="tabpanel"] > ol').count()).toBe(0);
      });
    });

    it("leaves the timeline and the patch at 1280 px as they were: oldest event first, files open", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?pull=7102")}`);
        await page.getByRole("tab", { name: /^Timeline/ }).last().click();
        const rows = page.locator('[role="tabpanel"] > ol > li');
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        expect(await said(rows.first())).toMatch(/^example-bot added 3 commits \d+m Keep each column's width/);
        expect(await said(rows.last())).toContain("medi has this pull request now");
        expect(await page.getByRole("button", { name: /^Show (all|more)/ }).filter({ visible: true }).and(page.locator('[role="tabpanel"] *')).count()).toBe(0);
        await page.getByRole("tab", { name: /^Code/ }).click();
        const files = page.locator('[role="tabpanel"] section');
        await expect.poll(() => files.locator("table").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        expect(await files.locator('button[aria-expanded="true"]').count()).toBe(4);
        await expect.poll(() => files.locator("article article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(6);
        // Two numbers beside a line that stays.
        expect(await files.nth(2).locator("tr").nth(4).locator("td").allInnerTexts()).toEqual(["2", "3", expect.stringContaining('import { HeaderCell }')]);
        expect(await page.locator("[data-file]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves the pull request at 1280 px as it was", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?pull=7102")}`);
        await page.getByText("Reviewers", { exact: true }).waitFor();
        await expect.poll(() => page.locator("article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(12);
        expect(await page.locator("[data-open-bar], [data-in-the-way], [data-threads]").count()).toBe(0);
        // Every check a row, with none behind a button.
        expect(await page.locator('a[href*="/actions/runs/"]').count()).toBe(14);
      } finally {
        await context.close();
      }
    });

    it("leaves the ticket beside the page at 1280 px as it was", async () => {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`${demo!.origin}${ofProject("/backlog?ticket=4102")}`);
        await expect.poll(() => page.locator("article").count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        await page.getByText("Assignees", { exact: true }).waitFor();
        expect(await page.locator("[data-open-bar]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves the full-screen ticket of a wider screen as it was", async () => {
      await onTicket(4102, { width: 1000, height: 900 }, async (_page, sheet) => {
        await sheet.getByRole("button", { name: "Close" }).waitFor();
        expect(await sheet.locator("[data-open-bar]").count()).toBe(0);
        expect(await sheet.locator("article").count()).toBe(4);
        await sheet.getByText("Assignees", { exact: true }).waitFor();
      });
    });
  });

  describe("the Agents page (#996)", () => {
    const AGENTS = ofProject("/");
    const NEEDS = ["gus", "jax", "ivy", "nox", "lux", "hal", "moe", "pia", "fay"];
    const COUNTERS = ["failing", "attention", "unknown", "contested tickets", "need a migration", "untriaged", "ready tickets", "healthy"];

    const group = (page: Page, name: string): Locator => page.getByRole("region", { name });
    const rowsIn = (scope: Page | Locator): Locator => scope.locator('[data-record^="agent:"]');
    const rowOf = (page: Page, loop: string): Locator => page.locator(`[data-record="agent:${loop}"]`);
    const namesIn = (scope: Page | Locator): Promise<string[]> => rowsIn(scope).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record")!.slice("agent:".length)));
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const strip = (page: Page): Locator => page.getByRole("list", { name: "Agents and tickets" });
    const notRunning = (page: Page): Locator => page.getByRole("button", { name: /^Not running/ });

    async function openAgent(page: Page, loop: string): Promise<void> {
      await rowOf(page, loop).evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
      await rowOf(page, loop).tap();
      await sheetOf(page).getByRole("heading", { name: loop, exact: true }).waitFor();
      await still(page);
    }

    async function closeAgent(page: Page): Promise<void> {
      await page.goBack();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    /** The texts under `root` that end in dots, sideways or after some lines. */
    const cutUnder = (root: Locator): Promise<string[]> =>
      root.evaluate((element) =>
        [...element.querySelectorAll<HTMLElement>("*")]
          .filter((part) => {
            const { textOverflow, webkitLineClamp } = getComputedStyle(part);
            return (textOverflow === "ellipsis" && part.scrollWidth > part.clientWidth) || (webkitLineClamp !== "none" && part.scrollHeight > part.clientHeight + 1);
          })
          .map((part) => part.innerText.trim()),
      );

    it("puts who needs you first, with the question on the first screen, then who runs, then who does not", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        const needs = group(page, "Needs you 9");
        expect(await namesIn(needs)).toEqual(NEEDS);
        const question = needs.getByText("this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?");
        const { y, height } = await boxOf(question);
        expect(y + (await page.evaluate(() => window.scrollY)) + height).toBeLessThan(500);
        expect(await rowOf(page, "gus").innerText()).toMatch(/^gus\s+Decision \d+[mh]\s/);
        expect(await rowOf(page, "ivy").innerText()).toMatch(/Failed \d+m\s+retrying, attempt 2 of 5$/);

        const running = group(page, "Running 14");
        expect(await namesIn(running)).toEqual(["ada", "bo", "cleo", "dex", "eli", "wes"]);
        expect(await rowOf(page, "ada").innerText()).toMatch(/Implement 2\/5\s+#4101 Export the monthly report as CSV$/);
        await running.getByRole("button", { name: "Show all 14" }).tap();
        expect(await rowsIn(running).count()).toBe(14);
        expect((await namesIn(running)).slice(6)).toEqual(["ori", "medi", "doc", "tria", "clara", "veri", "senti", "revi"]);

        // The session remembers the fold, so the second screen finds it open.
        if (width === SCREENS[0].width) {
          expect(await notRunning(page).getAttribute("aria-expanded")).toBe("false");
          expect(await notRunning(page).innerText()).toMatch(/2\s+1 completed, 1 idle$/);
          await notRunning(page).tap();
        }
        await rowOf(page, "quin").waitFor();

        const heights = await rowsIn(page).evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
        expect(heights).toHaveLength(25);
        expect(heights.filter((height) => height < 56 || height > 76)).toEqual([]);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);

        // The panels come after the agents, and Add agent as wide as the page between them.
        const add = await boxOf(page.getByRole("button", { name: "Add agent" }));
        expect(add.width).toBe(width - 2 * GUTTER);
        expect(add.y).toBeGreaterThan((await boxOf(notRunning(page))).y);
        expect((await boxOf(page.getByText("Triage", { exact: true }).last())).y).toBeGreaterThan(add.y);
      });
    });

    it("opens an agent from any part of its row, and its sheet cuts nothing for any state", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        for (const [loop, x] of [["gus", 4], ["jax", width - 4]] as const) {
          // The second screen can come back scrolled to where the first was left.
          await rowOf(page, loop).evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
          const row = await boxOf(rowOf(page, loop));
          await page.touchscreen.tap(x, row.y + row.height / 2);
          await sheetOf(page).getByRole("heading", { name: loop, exact: true }).waitFor();
          await closeAgent(page);
        }
        await page.getByRole("button", { name: "Show all 14" }).tap();
        if ((await notRunning(page).getAttribute("aria-expanded")) === "false") await notRunning(page).tap();
        for (const loop of ["gus", "ivy", "jax", "lux", "nox", "pia", "fay", "dex", "eli", "doc", "kai"]) {
          await openAgent(page, loop);
          expect(await cutUnder(sheetOf(page)), `${loop} at ${width}px`).toEqual([]);
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${loop} at ${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);
          await still(page);
          await closeAgent(page);
        }
      });
    });

    it("says in the sheet what the card says, and goes to the ticket and to the agent's page", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await rowOf(page, "ivy").waitFor();
        const says = async (loop: string, words: readonly string[]): Promise<void> => {
          await openAgent(page, loop);
          const text = (await sheetOf(page).innerText()).replace(/\s+/g, " ").toLowerCase();
          // In any case: a badge capitalises its word on the screen.
          expect(words.filter((word) => !text.includes(word.toLowerCase())), loop).toEqual([]);
          await closeAgent(page);
        };
        await says("ivy", ["coder", "failed", "the executor exited 1 three times running: the API answered 529 (overloaded)", "Investigate", "Runner failure", "the API answered 529 (overloaded) on three attempts in a row", "attempt 2 of 5", "#4108 Group notifications by project", "Iteration", "Stage", "Supervisor", "dead", "Worktree", "run-ivy-01", "Claims"]);
        await says("pia", ["State record unreadable", "Supervisor", "unknown"]);
        await says("eli", ["#4105", "Repositories", "web"]);
        await says("dex", ["the correctness reviewer timed out once and was retried", "Phase 4/5"]);
        await says("fay", ["Paused before review", "hold until the design review on Thursday"]);

        // The decision is answered from the sheet, as under the card.
        await openAgent(page, "gus");
        await sheetOf(page).getByText("two partners still call; ship it now or wait for the deprecation window?").waitFor();
        for (const name of ["Stop loop…", "Continue"]) expect(await sheetOf(page).getByRole("button", { name, exact: true }).isEnabled(), name).toBe(true);
        await sheetOf(page).getByRole("link", { name: "#4107", exact: true }).first().tap();
        await page.locator("[data-panel-sheet]").waitFor();
        await page.goBack();
        await page.locator("[data-panel-sheet]").waitFor({ state: "detached" });
        await sheetOf(page).getByRole("heading", { name: "gus", exact: true }).waitFor();
        const open = sheetOf(page).getByRole("button", { name: "Open page" });
        expect((await boxOf(open)).height).toBeGreaterThanOrEqual(44);
        await open.tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/loops/gus"));
        await page.goBack();
        await sheetOf(page).getByRole("heading", { name: "gus", exact: true }).waitFor();

        await sheetOf(page).getByRole("button", { name: "Continue", exact: true }).tap();
        // The showcase stands still, so the demo refuses it; the sheet is where that is said.
        await sheetOf(page).getByRole("button", { name: "Dismiss" }).waitFor();
      } finally {
        await context.close();
      }
    });

    it("counts without zeros, and each counter goes to what it counts", async () => {
      await onEachScreen(AGENTS, async (page) => {
        const words = (await strip(page).getByRole("listitem").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        const labels = words.map((text) => text.replace(/^\d+ /, ""));
        expect(words.filter((text) => !/^[1-9]\d* /.test(text))).toEqual([]);
        expect(labels).toEqual(COUNTERS.filter((label) => labels.includes(label)));
        expect(labels).toEqual(expect.arrayContaining(["failing", "attention", "unknown", "ready tickets", "healthy"]));

        const focused = (): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute("data-record") ?? document.activeElement?.id ?? null);
        for (const [label, place] of [["failing", "agent:jax"], ["attention", "agent:gus"], ["unknown", "agent:pia"], ["healthy", "agents-running"]] as const) {
          await strip(page).getByRole("button", { name: new RegExp(`^\\d+ ${label}$`) }).tap();
          await expect.poll(focused, { timeout: RENDER_TIMEOUT_MS }).toBe(place);
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        const links = await strip(page).getByRole("link").evaluateAll((all) => all.map((link) => [link.textContent!.replace(/^\d+ /, ""), new URL((link as HTMLAnchorElement).href).pathname]));
        expect(links.length).toBeGreaterThan(0);
        for (const [label, path] of links) expect(path, label).toBe(ofProject(label === "contested tickets" ? "/ownership" : "/backlog"));
      });
    });

    it("keeps an agent's chat when its sheet closes, and an open Add agent dialog when the phone turns", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await openAgent(page, "ivy");
        await sheetOf(page).getByRole("button", { name: "Investigate" }).tap();
        await page.locator("[data-chat-panel]").waitFor();
        await page.goBack();
        await page.locator("[data-chat-panel]").waitFor({ state: "detached" });
        await sheetOf(page).waitFor({ state: "detached" });
        await openAgent(page, "ivy");
        await sheetOf(page).getByRole("button", { name: "Continue chat" }).waitFor();
        await closeAgent(page);

        await page.getByRole("button", { name: "Add agent" }).tap();
        const name = page.getByRole("dialog").getByRole("textbox").first();
        await name.fill("zoe");
        await page.setViewportSize({ width: 844, height: 390 });
        await page.locator("main [data-link-card]").first().waitFor({ state: "attached" });
        expect(await name.inputValue()).toBe("zoe");
      } finally {
        await context.close();
      }
    });

    it("keeps the menu of a long press on the row, and the press opens no sheet", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        const { x, y, width, height } = await boxOf(rowOf(page, "jax"));
        const finger = await context.newCDPSession(page);
        const at = [{ x: x + width / 2, y: y + height / 2 }];
        await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at });
        const menu = page.getByRole("menu", { name: "jax actions" });
        await menu.waitFor();
        await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await menu.getByRole("menuitem", { name: "Retry & start" }).waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    describe("the foot of an agent's sheet (#997)", () => {
      const footOf = (page: Page): Locator => page.locator("[data-agent-foot]");
      const inFoot = (page: Page, name: string): Locator => footOf(page).getByRole("button", { name, exact: true });
      const pressedMenu = (page: Page, loop: string): Locator => page.getByRole("menu", { name: `${loop} actions` });
      const moreMenu = (page: Page): Locator => page.getByRole("menu", { name: "More" });
      const dialogOf = (page: Page): Locator => page.locator('[data-slot="dialog-content"]');

      const onCommands = (check: (page: Page, sent: () => Promise<number>) => Promise<void>, screen?: (typeof SCREENS)[number]): Promise<void> =>
        onCommandsAt(AGENTS, async (page, sent) => {
          await rowOf(page, "gus").waitFor();
          await check(page, sent);
        }, screen);

      it("leads with the action of the agent's state, 44 px high, and More opens inside the screen", async () => {
        const MAIN = { gus: "Continue", fay: "Resume", jax: "Retry & start", lux: "Pick up where it left off", quin: "Start", ada: null, pia: null, kai: "Start" };
        await onEachScreen(AGENTS, async (page, width) => {
          await page.getByRole("button", { name: "Show all 14" }).tap();
          if ((await notRunning(page).getAttribute("aria-expanded")) === "false") await notRunning(page).tap();
          for (const [loop, main] of Object.entries(MAIN)) {
            await openAgent(page, loop);
            const names = [...(loop === "gus" ? ["Stop loop…"] : []), ...(main === null ? [] : [main]), "More", "Open page"];
            expect(await footOf(page).getByRole("button").allInnerTexts(), loop).toEqual(names);
            for (const name of names) expect((await boxOf(inFoot(page, name))).height, `${loop}: ${name}`).toBeGreaterThanOrEqual(44);
            if (loop === "gus") {
              const stop = await boxOf(inFoot(page, "Stop loop…"));
              expect((await boxOf(inFoot(page, "Continue"))).x - (stop.x + stop.width), "between Stop loop and Continue").toBeGreaterThanOrEqual(44);
            }
            await inFoot(page, "More").tap();
            await moreMenu(page).getByRole("menuitem", { name: "Models" }).waitFor();
            await still(page);
            // An open menu is modal, so what is under it is meant to be out of reach.
            const faults = (await page.evaluate(auditPage)).filter(({ rule }) => rule !== "covered");
            expect(faults.map(({ rule, element, detail }) => `${loop} at ${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);
            const menu = await boxOf(moreMenu(page));
            expect([menu.x >= 0, menu.x + menu.width <= width, menu.y >= 0], `${loop}: the menu at ${width}px`).toEqual([true, true, true]);
            await page.keyboard.press("Escape");
            await moreMenu(page).waitFor({ state: "detached" });
            await closeAgent(page);
          }
        });
      });

      it("offers under More what a long press on the row does, with what ends the run last", async () => {
        await onCommands(async (page) => {
          for (const loop of ["gus", "lux", "jax"]) {
            await rowOf(page, loop).click({ button: "right" });
            // A submenu is flat under More, so its own line stands for its items.
            const pressed = (await pressedMenu(page, loop).getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).filter((text) => text !== "Stop");
            await page.keyboard.press("Escape");
            await pressedMenu(page, loop).waitFor({ state: "detached" });
            await openAgent(page, loop);
            await inFoot(page, "More").tap();
            await moreMenu(page).waitFor();
            const offered = (await moreMenu(page).getByRole("menuitem").allInnerTexts()).map((text) => text.trim());
            expect(offered, loop).toEqual(expect.arrayContaining(pressed));
            if (loop === "gus") expect(offered.slice(-5)).toEqual(["Stop loop…", "Stop after this iteration…", "Stop after this phase…", "Stop right now…", "Restart with current lineup…"]);
            await page.keyboard.press("Escape");
            await moreMenu(page).waitFor({ state: "detached" });
            await closeAgent(page);
          }
          await openAgent(page, "gus");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Models" }).tap();
          await page.getByRole("dialog", { name: /Model lineup/ }).waitFor();
          // Back leaves the sheet and what was over it, and neither is there when it opens next.
          await page.goBack();
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await openAgent(page, "gus");
          expect(await page.getByRole("dialog", { name: /Model lineup/ }).count()).toBe(0);
        });
      });

      it.each(SCREENS)("continues a held agent in two taps, with the whole question on the screen ($width px)", async (screen) => {
        await onCommands(async (page, sent) => {
          await rowOf(page, "gus").tap();
          const question = sheetOf(page).getByText("this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?");
          await question.waitFor();
          await still(page);
          const { y, height } = await boxOf(question);
          expect(y + height).toBeLessThanOrEqual((await boxOf(footOf(page))).y);
          expect(await sent()).toBe(0);
          await inFoot(page, "Continue").tap();
          await expect.poll(sent, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        }, screen);
      });

      it.each(SCREENS)("asks before Stop loop, a stop and a give back, from the sheet and from the long press ($width px)", async (screen) => {
        await onCommands(async (page, sent) => {
          const asks = async (title: RegExp): Promise<void> => {
            await dialogOf(page).getByRole("heading", { name: title }).waitFor();
            await still(page);
            const faults = await page.evaluate(auditPage);
            expect(faults.map(({ rule, element, detail }) => `${title}: ${rule}: ${element} (${detail})`)).toEqual([]);
            expect(await sent(), String(title)).toBe(0);
            await dialogOf(page).getByRole("button", { name: "Cancel" }).tap();
            await dialogOf(page).waitFor({ state: "detached" });
          };
          await rowOf(page, "gus").click({ button: "right" });
          await pressedMenu(page, "gus").getByRole("menuitem", { name: "Stop loop…" }).click();
          await asks(/^Stop gus instead of continuing\?$/);

          await openAgent(page, "gus");
          await inFoot(page, "Stop loop…").tap();
          await asks(/^Stop gus instead of continuing\?$/);
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Stop after this iteration…" }).tap();
          await asks(/^Stop gus after this iteration\?$/);
          await closeAgent(page);

          await openAgent(page, "lux");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: /^Give #\d+ back…$/ }).first().tap();
          await asks(/^Give #\d+ back\?$/);
          await closeAgent(page);

          await openAgent(page, "gus");
          await inFoot(page, "Stop loop…").tap();
          await dialogOf(page).getByRole("button", { name: "Stop loop" }).tap();
          await expect.poll(sent, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        }, screen);
      });

      it("says in the sheet that a stop is on its way, each time it opens", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await context.addInitScript(() => {
            let inner = window.fetch;
            let stopped: Record<string, unknown> | null = null;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (init?.method === "POST" && pathname.endsWith("/control")) {
                const at = new Date().toISOString();
                stopped = { kind: "blocked", why: "stopped from the dashboard", at, confirmation: "pending", iteration: null, issue: null };
                return Response.json({ loop: "ada", action: "stop", key: "k", run: null, outcome: "applied", recorded: true, why: "recorded", at, issue: null, stop: stopped });
              }
              const answered = await inner(input, init);
              if (stopped === null || !pathname.endsWith("/controls")) return answered;
              const { loops } = (await answered.json()) as { loops: Record<string, object> };
              return Response.json({ loops: { ...loops, ada: { ...loops.ada, stop: stopped } } });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          });
          await page.goto(`${demo!.origin}${AGENTS}`);
          await openAgent(page, "ada");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Stop after this iteration…" }).tap();
          await dialogOf(page).getByRole("button", { name: "Stop", exact: true }).tap();
          await sheetOf(page).getByText("Stop pending", { exact: true }).waitFor();
          await closeAgent(page);
          await openAgent(page, "ada");
          await sheetOf(page).getByText("Stop pending", { exact: true }).waitFor();
        } finally {
          await context.close();
        }
      });

      it.each(SCREENS)("says on the row that an answer waits when the sheet closed before it, until it is read ($width px)", async (screen) => {
        await onCommands(async (page) => {
          await page.evaluate(() => void ((window as unknown as { __hold: boolean }).__hold = true));
          await openAgent(page, "gus");
          await inFoot(page, "Continue").tap();
          await footOf(page).getByRole("button", { name: "Continue…" }).waitFor();
          await closeAgent(page);
          await rowOf(page, "gus").getByText("Continue sent · this removes a public endpoint").waitFor();
          await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
          // The showcase stands still, so the demo refuses it.
          await rowOf(page, "gus").getByText("tap to see why").waitFor();
          await openAgent(page, "gus");
          await footOf(page).getByRole("button", { name: "Dismiss" }).waitFor();
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
          await closeAgent(page);
          await rowOf(page, "gus").getByText("this removes a public endpoint").waitFor();
        }, screen);
      });
    });

    describe("without the whole crew", () => {
      type Answer = "calm" | "none" | "fails" | "hangs" | "controls hang" | "ada fails after a command" | "gus died";

      /** The page with its dashboard read answered as `answer` says; the demo puts its own `fetch` in place as it starts, so this one wraps whatever is there. */
      async function withCrew(answer: Answer, check: (page: Page) => Promise<void>): Promise<void> {
        const context = await phone();
        try {
          await context.addInitScript((how) => {
            let inner = window.fetch;
            const never = new Promise<Response>(() => {});
            let sent = false;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (init?.method === "POST" && pathname.endsWith("/control")) sent = true;
              if (how === "controls hang" && /\/controls?$/.test(pathname)) return never;
              if (how === "controls hang" || !pathname.endsWith("/loops")) return inner(input, init);
              if (how === "hangs") return never;
              if (how === "fails") return Response.json({ message: "the host is away" }, { status: 500 });
              const answered = await inner(input, init);
              const data = (await answered.json()) as { loops: { loop: string }[] };
              if (how === "ada fails after a command" || how === "gus died") {
                const change = how === "gus died" ? { gus: { loopStatus: "stale", supervisor: "dead" } } : sent ? { ada: { loopStatus: "failed" } } : {};
                return Response.json({ ...data, loops: data.loops.map((entry) => ({ ...entry, ...(change as Record<string, object>)[entry.loop] })) });
              }
              return Response.json({ ...data, loops: how === "none" ? [] : data.loops.filter(({ loop }) => ["ada", "quin"].includes(loop)) });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          }, answer);
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${AGENTS}`);
          await check(page);
          await settled(page, SCREENS[0].width);
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
        } finally {
          await context.close();
        }
      }

      it("says that nobody needs you", async () => {
        await withCrew("calm", async (page) => {
          await page.getByText("Nobody needs you", { exact: true }).waitFor();
          expect(await namesIn(group(page, "Running 1"))).toEqual(["ada"]);
          expect(await strip(page).innerText()).not.toMatch(/failing|attention/);
        });
      });

      it("offers Add agent as the main button when there are no agents", async () => {
        await withCrew("none", async (page) => {
          await page.getByText("No agents yet", { exact: true }).waitFor();
          expect(await page.getByRole("button", { name: "Add agent" }).getAttribute("data-variant")).toBe("default");
          expect(await page.getByText("Nobody needs you").count()).toBe(0);
        });
      });

      it("holds the place of the strip and of six rows while it loads, with no title", async () => {
        await withCrew("hangs", async (page) => {
          const waiting = page.locator('[data-agents-phone] [aria-busy="true"]');
          await waiting.last().waitFor();
          expect(await waiting.count()).toBe(2);
          expect(await waiting.last().locator(".h-14").count()).toBe(6);
          expect(await page.locator("[data-agents-phone] h2").count()).toBe(0);
        });
      });

      it("says why the agents could not be read, and still offers Add agent", async () => {
        await withCrew("fails", async (page) => {
          await page.getByText("The loops could not be read").waitFor();
          await page.getByRole("button", { name: "Add agent" }).waitFor();
          expect(await rowsIn(page).count()).toBe(0);
        });
      });

      it("shows the agents though what they wait for never arrives", async () => {
        await withCrew("controls hang", async (page) => {
          await rowOf(page, "gus").waitFor();
          expect(await rowOf(page, "gus").innerText()).toContain("Paused");
        });
      });

      it("goes where a counter tapped before the rows came points", async () => {
        await withCrew("controls hang", async (page) => {
          await strip(page).getByRole("button", { name: /^\d+ failing$/ }).tap();
          expect(await rowsIn(page).count(), "the rows came before the tap").toBe(0);
          await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-record")), { timeout: RENDER_TIMEOUT_MS }).toBe("agent:jax");
        });
      });

      it("keeps a command's answer when the command moves its agent to another group", async () => {
        await withCrew("ada fails after a command", async (page) => {
          await rowOf(page, "ada").click({ button: "right" });
          await page.getByRole("menu", { name: "ada actions" }).getByRole("menuitem", { name: /^Pause/ }).first().click();
          await page.getByRole("menuitem", { name: "After this iteration" }).click();
          await group(page, "Needs you 10").locator('[data-record="agent:ada"]').waitFor();
          await group(page, "Needs you 10").getByRole("button", { name: "Dismiss" }).waitFor();
        });
      });

      it("does not say that a dead agent waits for an answer", async () => {
        await withCrew("gus died", async (page) => {
          expect(await rowOf(page, "gus").innerText()).toContain("Stale");
          await openAgent(page, "gus");
          expect(await sheetOf(page).getByText("gus is waiting for you").count()).toBe(0);
          await closeAgent(page);
        });
      });
    });

    it("stays the page of cards on a wide screen", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        const cards = page.locator("[data-page-body] [data-link-card]");
        await cards.first().waitFor();
        expect(await cards.locator("[data-card-link]").allInnerTexts()).toEqual(SHOWCASE_ROSTER.map(({ name }) => name));
        expect(await page.locator("[data-agents-phone]").count()).toBe(0);
        // The panels above the cards, and Add agent above them.
        const top = async (part: Locator): Promise<number> => (await boxOf(part)).y;
        const triage = await top(page.locator("[data-page-body]").getByText("Triage", { exact: true }).first());
        expect(await top(page.getByRole("button", { name: "Add agent" }))).toBeLessThan(triage);
        expect(triage).toBeLessThan(await top(cards.first()));
      } finally {
        await context.close();
      }
    });
  });

  describe("the support agents (#998)", () => {
    const AGENTS = ofProject("/");
    const PANELS = ["Triage", "Following", "Sentinel", "Reviewer"] as const;
    type Panel = (typeof PANELS)[number];

    const foldOf = (page: Page, panel: Panel): Locator => page.locator(`[data-support-fold="${panel.toLowerCase()}"]`);
    const headOf = (page: Page, panel: Panel): Locator => foldOf(page, panel).getByRole("button", { name: new RegExp(`^${panel}`) });
    const rowsOf = (page: Page, panel: Panel): Locator => foldOf(page, panel).locator('[data-slot="record-row"]');
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const said = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();
    const faultsOf = async (page: Page, what: string): Promise<string[]> => (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${what}: ${rule}: ${element} (${detail})`);

    /** Opens the fold unless this visit remembers it open. */
    async function unfold(page: Page, panel: Panel): Promise<void> {
      if ((await headOf(page, panel).getAttribute("aria-expanded")) === "false") await headOf(page, panel).tap();
    }

    /** The words of the sheet that `row` opens; Back closes it again. */
    async function sheetWords(page: Page, row: Locator): Promise<string> {
      await row.tap();
      await still(page);
      const words = await said(sheetOf(page));
      await page.goBack();
      await sheetOf(page).waitFor({ state: "detached" });
      return words;
    }

    it("are four closed lines in less than half a screen, trouble in amber", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        const lines: Record<Panel, [string, boolean]> = {
          Triage: ["Triage 19 waiting, staffing next", false],
          Following: ["Following Warning: 6 in progress, 1 overdue", true],
          Sentinel: ["Sentinel Warning: 50 of 50 filed today, cap reached", true],
          Reviewer: ["Reviewer Warning: 6 of 25 reviews today, 1 failed", true],
        };
        for (const panel of PANELS) {
          const head = headOf(page, panel);
          expect(await head.getAttribute("aria-expanded"), panel).toBe("false");
          const [words, amber] = lines[panel];
          expect((await head.textContent())!.replace(/\s+/g, " ").trim()).toBe(words);
          expect(await head.locator(".text-status-warn").count(), panel).toBe(amber ? 1 : 0);
        }
        const [first, last] = [await boxOf(foldOf(page, "Triage")), await boxOf(foldOf(page, "Reviewer"))];
        expect(last.y + last.height - first.y, `at ${width}px`).toBeLessThan(SCREENS[0].height / 2);
        expect(await page.locator("main [data-slot=card]").count()).toBe(0);
      });
    });

    it("have no fault with every fold open, each group in turn", async () => {
      const problems: string[] = [];
      await onEachScreen(AGENTS, async (page, width) => {
        for (const panel of PANELS) await unfold(page, panel);
        problems.push(...(await faultsOf(page, `all open at ${width}px`)));
        for (const panel of ["Following", "Sentinel"] as const) {
          const chips = foldOf(page, panel).getByRole("group").getByRole("button");
          for (const chip of await chips.all()) {
            await chip.tap();
            expect(await chip.getAttribute("aria-pressed")).toBe("true");
            // Polled, as the strip scrolls after the tap; and it does by whole pixels.
            await expect.poll(async () => { const { x, width: wide } = await boxOf(chip); return x >= -1 && x + wide <= width + 1; }, { timeout: RENDER_TIMEOUT_MS, message: `${await said(chip)} at ${width}px is out of view` }).toBe(true);
            const count = Number(/\d+$/.exec(await said(chip))![0]);
            expect(await rowsOf(page, panel).count()).toBe(Math.min(count, 5));
            problems.push(...(await faultsOf(page, `${panel}, ${await said(chip)} at ${width}px`)));
          }
        }
        for (const panel of PANELS) expect(await foldOf(page, panel).getByRole("button", { name: /^Show all/ }).count(), panel).toBeLessThanOrEqual(1);
      });
      expect(problems, problems.join("\n")).toEqual([]);
    });

    it("start on what needs a person, and show five rows until the rest is asked for", async () => {
      await onEachScreen(AGENTS, async (page) => {
        for (const panel of PANELS) await unfold(page, panel);
        const picked = (panel: Panel): Promise<string> => said(foldOf(page, panel).locator('[aria-pressed="true"]'));
        expect(await picked("Following")).toBe("In progress 6");
        expect(await picked("Sentinel")).toBe("Failed to file 2");
        expect(await foldOf(page, "Following").getByText(/overdue by/).evaluate((element) => element.className)).toContain("text-status-warn");

        for (const [panel, all] of [["Triage", 6], ["Following", 6], ["Reviewer", 8]] as const) {
          expect(await rowsOf(page, panel).count(), panel).toBe(5);
          await foldOf(page, panel).getByRole("button", { name: `Show all ${all}` }).tap();
          expect(await rowsOf(page, panel).count(), panel).toBe(all);
        }
      });
    });

    it("lose no field of the wide screen's rows, in the folds or in their sheets", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const panel of PANELS) {
          await headOf(page, panel).waitFor();
          await unfold(page, panel);
        }
        const holds = (text: string, words: readonly string[], what: string): void => expect(words.filter((word) => !text.includes(word)), what).toEqual([]);
        const row = (panel: Panel, name: RegExp): Locator => foldOf(page, panel).getByRole("button", { name }).first();
        const chip = (panel: Panel, name: RegExp): Promise<void> => foldOf(page, panel).getByRole("group").getByRole("button", { name }).tap();

        holds(await said(foldOf(page, "Triage")), ["2 staffing, next", "3 routing", "9 intake", "1 oversize", "4 rescue", "19 waiting in the intake", "3 untriaged", "tria", "17 writes in the last hour", "20 mutations is the cap", "split into #4141, #4142, #4143", "gave up"], "triage");
        holds(await said(foldOf(page, "Following")), ["read "], "following");
        holds(await sheetWords(page, row("Following", /^#4098/)), ["#4098", "#7098", "Mode act", "Round 1", "Check-ins 1/4", "+6 h", "Open ticket #4098", "Open PR #7098"], "a watch");
        await chip("Following", /^Finished/);
        await foldOf(page, "Following").getByRole("button", { name: "Show all 9" }).tap();
        holds(await sheetWords(page, row("Following", /^#4081/)), ["Verdict verified", "observe mode records the verdict and writes nothing.", "observe mode: would have been revert"], "a judged watch");
        await chip("Following", /^Would have acted/);
        holds(await sheetWords(page, row("Following", /^#4092/)), ["Would have been ticket", "the widths reset on the smallest breakpoint", "at +6 h check-in"], "an action held back");
        await chip("Following", /^Not verifiable/);
        holds(await sheetWords(page, row("Following", /^The sort order/)), ["The sort order survives a reload", "needs a signed-in session", "#4093"], "a criterion");

        holds(await said(foldOf(page, "Sentinel")), ["50 of 50 filed today", "cap reached, alert sent"], "sentinel");
        const failed = await sheetWords(page, row("Sentinel", /^Payment webhook/));
        holds(failed, ["Failed to file", "52 events · 11 users", "3 attempts to file", "updated", "Open error report"], "a failed issue");
        await chip("Sentinel", /^Filed/);
        await row("Sentinel", /^Login redirect/).tap();
        await still(page);
        holds(await said(sheetOf(page)), ["regressed after #3977 (recurrence 2)", "Open ticket #4125"], "a filed issue");
        expect(await sheetOf(page).getByRole("link", { name: "Open error report" }).getAttribute("href")).toBe("https://sentry.example.org/issues/9120");
        // The ticket lies over the sheet, and Back returns to it.
        await sheetOf(page).getByRole("link", { name: "Open ticket #4125" }).tap();
        await page.locator("[data-panel-sheet]").waitFor();
        await page.goBack();
        await page.locator("[data-panel-sheet]").waitFor({ state: "detached" });
        await page.goBack();
        await sheetOf(page).waitFor({ state: "detached" });
        await chip("Sentinel", /^Would have filed/);
        holds(await sheetWords(page, row("Sentinel", /^would have filed: Production error: the export/)), ["Export worker killed: out of memory", "would have filed: Production error: the export worker runs out of memory on large workspaces"], "a draft held back");

        holds(await said(foldOf(page, "Reviewer")), ["Comment mode: reviews are posted to the pull request", "6 of 25 reviews today (UTC)"], "reviewer");
        await foldOf(page, "Reviewer").getByRole("button", { name: "Show all 8" }).tap();
        holds(await sheetWords(page, row("Reviewer", /^Move the billing/)), ["#7115", "State failed", "Head 0", "3 attempts", "claude/claude-opus-5-5", "answered: 2 findings", "no answer: runner timed out after 900s", "updated", "Open PR #7115"], "a failed review");
        holds(await sheetWords(page, row("Reviewer", /^Cache the workspace/)), ["3 inline · 1 outside the diff · review 880412"], "a posted review");
        holds(await sheetWords(page, row("Reviewer", /^Bump the lockfile/)), ["Why skipped lockfile-only diff"], "a skipped review");
      } finally {
        await context.close();
      }
    });

    it("open by themselves when their read failed and say why, and stay absent without their agent", async () => {
      const context = await phone();
      try {
        await context.addInitScript(() => {
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const answered = await inner(input, init);
            if (pathname.endsWith("/sentinel")) return Response.json({ rostered: true, rules: null, issues: null, problem: "the store is locked" });
            if (pathname.endsWith("/reviewer")) return Response.json({ rostered: false, rules: null, pulls: null, problem: null });
            if (!pathname.endsWith("/loops")) return answered;
            const data = (await answered.json()) as { frontier: object };
            return Response.json({ ...data, frontier: { ...data.frontier, view: null, problem: "the tracker timed out" }, following: { readAt: new Date().toISOString(), view: null, problem: "the watch store is torn" } });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const [panel, why] of [["Triage", "the tracker timed out"], ["Following", "the watch store is torn"], ["Sentinel", "the store is locked"]] as const) {
          await foldOf(page, panel).getByText(why).waitFor();
          expect(await headOf(page, panel).getAttribute("aria-expanded"), panel).toBe("true");
        }
        await settled(page, SCREENS[0].width);
        expect(await faultsOf(page, "failed reads")).toEqual([]);
        expect(await foldOf(page, "Reviewer").count()).toBe(0);
        // Closed by the operator, it stays closed and still says so.
        await headOf(page, "Following").tap();
        expect(await said(headOf(page, "Following"))).toContain("Could not be read");
      } finally {
        await context.close();
      }
    });

    it("start on a group past the edge in view, and keep it when a poll brings a failure", async () => {
      const context = await phone();
      try {
        await context.addInitScript(() => {
          // The panel's poll comes once a minute; here, twice a second.
          const { setTimeout: later, setInterval: every } = window;
          const soon = (ms?: number): number | undefined => (ms === 60_000 ? 500 : ms);
          window.setTimeout = ((run: () => void, ms?: number, ...rest: []) => later(run, soon(ms), ...rest)) as typeof window.setTimeout;
          window.setInterval = ((run: () => void, ms?: number, ...rest: []) => every(run, soon(ms), ...rest)) as typeof window.setInterval;
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const answered = await inner(input, init);
            if (!pathname.endsWith("/sentinel")) return answered;
            const data = (await answered.json()) as { issues: { issues: { state: string }[] } };
            // None until the test says so.
            const failing = (window as Window & { __failing?: boolean }).__failing === true;
            const issues = data.issues.issues.filter(({ state }) => state === "observed" || (failing && state === "failed"));
            return Response.json({ ...data, issues: { ...data.issues, issues } });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await headOf(page, "Sentinel").tap();
        const picked = foldOf(page, "Sentinel").locator('[aria-pressed="true"]');
        expect(await said(picked)).toBe("Observed 3");
        await expect.poll(async () => { const { x, width } = await boxOf(picked); return x >= -1 && x + width <= SCREENS[0].width + 1; }, { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await page.evaluate(() => void ((window as Window & { __failing?: boolean }).__failing = true));
        await foldOf(page, "Sentinel").getByRole("button", { name: /^Failed to file 2$/ }).waitFor();
        expect(await said(picked)).toBe("Observed 3");
      } finally {
        await context.close();
      }
    });

    it("stay four open cards on a wide screen", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const panel of PANELS) await page.locator("[data-page-body] [data-slot=card-title]").getByText(panel, { exact: true }).waitFor();
        for (const text of ["not verifiable live", "Observed (over the bar, not drafted yet)", "runner timed out after 900s"]) await page.getByText(text).first().waitFor();
        expect(await page.locator("[data-support-fold]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("Notifications and Backlog (#865)", () => {
    /** Runs `check` on `path` of the showcase, drawn on `screen`, with touch. */
    async function onPhone(path: string, screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}${ofProject(path)}`);
        expect(await rendered(page)).toBe(true);
        await settled(page, screen.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    /** The button that asks before every loop's alerts are marked read. */
    const MARK_ALL = /^Mark (all )?\d+ read$/;

    /** The first number in the words of `element`. */
    const numberIn = async (element: Locator): Promise<number> => Number(/\d+/.exec(await element.innerText())![0]);

    /** The header of a section of the Notifications page. */
    const section = (page: Page, title: string): Locator => page.locator('[data-slot="fold"] [data-slot="collapsible-trigger"]').filter({ hasText: new RegExp(`^${title}`) });

    /** How many alerts the sections of unread ones count. */
    const unreadOn = async (page: Page): Promise<number> => (await numberIn(section(page, "High priority"))) + (await numberIn(section(page, "Other alerts")));

    const filterButton = (page: Page): Locator => page.locator('[data-slot="filter-button"]');

    /** Picks choices of the Filter sheet by their words, then closes it with its Show button. */
    async function pick(page: Page, ...choices: readonly string[]): Promise<void> {
      await filterButton(page).tap();
      await still(page);
      for (const words of choices) {
        const chip = alertSheet(page).locator('[data-slot="filter-choice"]').filter({ hasText: new RegExp(`^${words}\\s*\\d+$`) });
        await chip.tap();
        await expect.poll(() => chip.getAttribute("data-state"), { timeout: RENDER_TIMEOUT_MS }).toBe("on");
      }
      await alertSheet(page).getByRole("button", { name: /^Show \d+$/ }).tap();
      await alertSheet(page).waitFor({ state: "detached" });
    }

    const alertRows = (page: Page): Locator => page.locator('[data-slot="record-row"]');
    const alertSheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const scrollOf = (page: Page): Promise<number> => page.evaluate(() => window.scrollY);
    /** The second line of a row, under its title. */
    const factsOf = (row: Locator): Promise<string> =>
      row.evaluate((element) => element.querySelector(".line-clamp-2")!.parentElement!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim());

    /** What the open sheet lists, value by label. */
    const fieldsOf = (page: Page): Promise<Record<string, string>> =>
      alertSheet(page)
        .locator("dl > div")
        .evaluateAll((fields) => Object.fromEntries(fields.map((field) => [field.querySelector("dt")!.textContent!, (field.querySelector("dd") as HTMLElement).innerText])));

    /** Waits until the sheet of the alert named `subject` is open and stands still. */
    async function sheetOpen(page: Page, subject: string): Promise<void> {
      await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor();
      await still(page);
    }

    /** Taps the row in the middle of the screen, clear of the bars; returns its subject and where the page was scrolled to. */
    async function openAlert(page: Page, row: Locator): Promise<{ subject: string; at: number }> {
      const subject = await row.locator(".line-clamp-2").innerText();
      await row.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      const at = await scrollOf(page);
      await row.tap();
      await sheetOpen(page, subject);
      return { subject, at };
    }

    /** Back closes the sheet, and the list is where it was. */
    async function backToList(page: Page, at: number): Promise<void> {
      await page.goBack();
      await alertSheet(page).waitFor({ state: "detached" });
      await expect.poll(() => scrollOf(page), { timeout: RENDER_TIMEOUT_MS }).toBe(at);
    }

    /** Types into the list's search box by touch, and waits until `count` rows are left. */
    async function search(page: Page, text: string, count: number): Promise<void> {
      await page.getByRole("searchbox", { name: "Search alerts" }).tap();
      await page.keyboard.type(text);
      await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(count);
    }

    const RED = "CI is red on PR #7102";
    const UNSENT = "ivy stopped: the API kept answering 529";

    it.each(SCREENS)("open on the high-priority alerts at $width px, each two short lines, a screenful of them", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // The demo's own bar covers the foot of the screen; no phone has it.
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important }" });
        expect((await section(page, "High priority").innerText()).replace(/\s+/g, " ").trim()).toBe("High priority 24");
        expect(await alertRows(page).count()).toBe(8);
        // What a screen reader hears of the mark, before the subject.
        for (const words of await alertRows(page).allTextContents()) expect(words).toMatch(/^high priority, unread/);
        const rows = await alertRows(page).evaluateAll((all) =>
          all.map((row) => {
            const lines = (element: Element) => Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
            const title = row.querySelector(".line-clamp-2")!;
            const { height, bottom } = row.getBoundingClientRect();
            return { subject: title.textContent, height, bottom, title: lines(title), facts: lines(title.parentElement!.nextElementSibling!) };
          }),
        );
        const short = rows.filter(({ title }) => title === 1);
        expect(short.length).toBeGreaterThan(0);
        expect(short.filter(({ height }) => height > 68)).toEqual([]);
        expect(rows.filter(({ facts }) => facts !== 1)).toEqual([]);
        expect(rows.filter(({ bottom }) => bottom <= screen.height).length).toBeGreaterThanOrEqual(screen.width === 390 ? 7 : 5);

        // The loop's name is the one that gives: a failed delivery must not be what is cut.
        await search(page, "529", 1);
        const seen = await alertRows(page).evaluate((row) => {
          row.scrollIntoView({ block: "center", behavior: "instant" });
          const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          let name = texts.nextNode();
          while (name !== null && name.nodeValue !== "ivy") name = texts.nextNode();
          name!.nodeValue = "a-loop-with-a-very-long-name-".repeat(4);
          const failed = [...row.querySelectorAll("span")].find((span) => span.childElementCount === 0 && span.textContent === "not delivered")!;
          const { left, right, top, height } = failed.getBoundingClientRect();
          // Asked of the screen, which knows what an ancestor cuts off.
          const shown = [left + 1, (left + right) / 2, right - 1].map((x) => document.elementFromPoint(x, top + height / 2) === failed);
          const facts = row.querySelector(".line-clamp-2")!.parentElement!.nextElementSibling!;
          return { shown, inside: right <= row.getBoundingClientRect().right, oneLine: facts.getBoundingClientRect().height <= 21, cut: name!.parentElement!.scrollWidth > name!.parentElement!.clientWidth };
        });
        expect(seen).toEqual({ shown: [true, true, true], inside: true, oneLine: true, cut: true });
      });
    });

    it.each(SCREENS)("open an alert from either edge of its row at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        for (const [index, edge] of (["left", "right"] as const).entries()) {
          const row = alertRows(page).nth(index);
          const subject = await row.locator(".line-clamp-2").innerText();
          const box = await boxOf(row);
          // The screen's edges, not the row's: a narrower row would leave a strip that does nothing.
          await page.touchscreen.tap(edge === "left" ? 4 : screen.width - 4, box.y + box.height / 2);
          await sheetOpen(page, subject);
          await page.goBack();
          await alertSheet(page).waitFor({ state: "detached" });
        }
      });
    });

    it.each(SCREENS)("say everything about an alert in its sheet, and why it was not delivered, at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // Words of the body, which the row does not show.
        await search(page, "refused as overloaded", 1);
        expect(await factsOf(alertRows(page))).toMatch(/^ivy · #4108 · \d+[mh] · not delivered$/);
        await openAlert(page, alertRows(page));
        await alertSheet(page).getByRole("heading", { name: UNSENT, exact: true }).waitFor();
        const { Raised: raised, "Sent to": sentTo, ...fields } = await fieldsOf(page);
        expect(fields).toEqual({ Loop: "ivy", Kind: "backoff-exhausted", Priority: "high", Ticket: "#4108", Iteration: "6" });
        expect(raised).toMatch(/\d.*, \d+[mh] ago$/);
        expect(sentTo).toMatch(/^slack: /);
        expect(sentTo).toMatch(/^ticket comment: .* — GitHub answered 502$/m);
        const body = alertSheet(page).getByText("three attempts in a row were refused as overloaded; the loop stopped rather than burn the ticket's budget.", { exact: true });
        expect(await body.evaluate((text) => text.scrollHeight <= text.clientHeight && text.scrollWidth <= text.clientWidth)).toBe(true);
      });
    });

    it.each(SCREENS)("open an alert's pull request and ticket over its sheet at $width px, and Back returns step by step", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const { at } = await openAlert(page, alertRows(page).filter({ hasText: RED }));
        const actions = alertSheet(page).locator("[data-sheet-foot] :is(a, button)");
        expect(await actions.allInnerTexts()).toEqual(["Open PR #7102", "Open #4102", "Open bo", expect.stringMatching(/^Mark read/), "Next"]);
        for (const action of await actions.all()) expect((await boxOf(action)).height).toBeGreaterThanOrEqual(44);

        const panel = page.locator("[data-panel-sheet]");
        for (const [name, query] of [["Open PR #7102", "?pull=7102"], ["Open #4102", "?ticket=4102"]] as const) {
          await alertSheet(page).getByRole("link", { name, exact: true }).tap();
          await panel.waitFor();
          expect(new URL(page.url()).search).toBe(query);
          await page.goBack();
          await panel.waitFor({ state: "detached" });
          expect(new URL(page.url()).search).toBe("");
          await sheetOpen(page, RED);
        }
        await backToList(page, at);
        expect(new URL(page.url()).pathname).toBe(ofProject("/notifications"));
      });
    });

    it("return from an alert's loop to the list as it was left, and start a fresh visit unfiltered", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        const clear = page.getByRole("button", { name: "Clear", exact: true });
        const subjects = (): Promise<string[]> => alertRows(page).locator(".line-clamp-2").allInnerTexts();
        /** Opens the row's loop from its sheet, and gives the way back. */
        const visitLoop = async (row: Locator): Promise<() => Promise<void>> => {
          const { subject, at } = await openAlert(page, row);
          const { Loop: loop } = await fieldsOf(page);
          await alertSheet(page).getByRole("button", { name: `Open ${loop}`, exact: true }).tap();
          await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject(`/loops/${loop}`));
          await alertSheet(page).waitFor({ state: "detached" });
          return async () => {
            await page.goBack();
            await sheetOpen(page, subject);
            await backToList(page, at);
          };
        };

        // Deep in a list shown whole, with a second section open under it.
        await page.getByRole("button", { name: "Show all 24" }).tap();
        await section(page, "Other alerts").tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(32);
        const whole = await subjects();
        await (await visitLoop(alertRows(page).nth(28)))();
        expect(await scrollOf(page)).toBeGreaterThan(0);
        expect(await subjects()).toEqual(whole);

        await pick(page, "gate-failure");
        await clear.waitFor();
        const narrowed = await subjects();
        await (await visitLoop(alertRows(page).filter({ hasText: RED })))();
        await clear.waitFor();
        expect(await filterButton(page).getAttribute("aria-label")).toBe("Filter, 1 active");
        expect(await subjects()).toEqual(narrowed);

        // By a link of the loop's page, in the same document: what was kept for Back is still there.
        await visitLoop(alertRows(page).filter({ hasText: RED }));
        await unfoldAlerts(page);
        await page.getByText("Every loop's notifications").tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/notifications"));
        await section(page, "High priority").waitFor();
        expect(await clear.count()).toBe(0);
        await page.getByRole("button", { name: "Show all 24" }).waitFor();
        expect(await alertSheet(page).count()).toBe(0);
      });
    });

    /** Opens the Notifications row of a loop's page. */
    async function unfoldAlerts(page: Page): Promise<void> {
      const fold = page.locator('[data-slot="collapsible-trigger"]').filter({ has: page.getByText("Notifications", { exact: true }) });
      await fold.waitFor();
      if ((await fold.getAttribute("data-state")) === "closed") await fold.tap();
      await alertRows(page).first().waitFor();
    }

    it("keep an alert's sheet open when a refresh takes its row off the list", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        const row = alertRows(page).filter({ hasText: RED });
        await openAlert(page, row);

        // Read on another device: only the list's own refresh can tell this page.
        await page.evaluate(async ({ project, subject }) => {
          const feed = (await (await fetch(`/api/p/${project}/notifications?offset=0&limit=15`)).json()) as { recent: { loop: string; subject: string; at: string }[] };
          const { loop, at } = feed.recent.find((alert) => alert.subject === subject)!;
          const answer = await fetch(`/api/p/${project}/notifications/read`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ loop, through: at }) });
          if (!answer.ok) throw new Error(`the mark was refused: ${answer.status}`);
        }, { project: SHOWCASE_ID, subject: RED });
        await row.waitFor({ state: "detached" });

        expect(await alertSheet(page).getByRole("heading", { name: RED, exact: true }).count()).toBe(1);
        expect((await fieldsOf(page)).Loop).toBe("bo");
        // The alert itself is not gone, so its sheet does not say so and its actions still work.
        expect(await alertSheet(page).getByText("no longer in the list").count()).toBe(0);
        expect(await alertSheet(page).getByRole("button", { name: "Open bo", exact: true }).isEnabled()).toBe(true);
      });
    });

    it.each(SCREENS)("draw a loop's own alerts the same way without its name, at $width px", async (screen) => {
      await onPhone("/loops/bo", screen, async (page) => {
        await unfoldAlerts(page);
        const row = alertRows(page).filter({ hasText: RED });
        expect(await factsOf(row)).toMatch(/^#4102 · \d+[mh]$/);
        expect(await page.locator("[data-alert-subject]").count()).toBe(0);
        await openAlert(page, row);
        expect(Object.keys(await fieldsOf(page))).toEqual(["Kind", "Priority", "Ticket", "Iteration", "Raised", "Sent to"]);
        expect(await alertSheet(page).locator("[data-sheet-foot] :is(a, button)").allInnerTexts()).toEqual([
          "Open PR #7102",
          "Open #4102",
          // Its page does not name the loop, and neither does the button.
          expect.stringMatching(/^Mark read( with \d+ older)?$/),
          "Next",
        ]);
        // The page is one list, so Next takes the next row, also after a reload, when no row was tapped.
        const subjects = await alertRows(page).locator(".line-clamp-2").allInnerTexts();
        await page.reload();
        await sheetOpen(page, RED);
        await nextButton(page).tap();
        await sheetOpen(page, subjects[subjects.indexOf(RED) + 1]!);
      });
    });

    it("keep the wide rows on a wide screen", async () => {
      await onPhone("/notifications", { width: 1280, height: 800 }, async (page) => {
        expect(await page.locator("li:has([data-alert-subject])").count()).toBeGreaterThan(0);
        expect(await alertRows(page).count()).toBe(0);
        expect(await page.locator('[data-slot="fold"], [data-slot="filter-button"]').count()).toBe(0);
        await page.getByRole("navigation", { name: "alerts pages" }).getByText("1 / 3").waitFor();
        await page.getByRole("combobox", { name: "Kind" }).waitFor();
        await page.getByText("45 unread", { exact: true }).waitFor();
      });
    });

    it.each(SCREENS)("reach all 45 alerts without a pager at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const rows = alertRows(page);
        const other = section(page, "Other alerts");
        expect((await other.innerText()).replace(/\s+/g, " ").trim()).toMatch(/^Other alerts 21 (now|\d+[mhd]): \S/);
        expect(await other.getAttribute("data-state")).toBe("closed");
        // Its summary is cut to one line.
        expect((await boxOf(other)).height).toBe(48);
        await other.tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(16);

        const eighth = await rows.nth(8).innerText();
        const all = page.getByRole("button", { name: "Show all 24" });
        expect((await boxOf(all)).height).toBe(44);
        await all.tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(32);
        // The button is gone, so the focus is on the first row it brought.
        expect(await rows.nth(8).evaluate((row) => row === document.activeElement)).toBe(true);
        expect(await rows.nth(8).innerText()).not.toBe(eighth);
        await page.getByRole("button", { name: "Show all 21" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);
        expect(new Set(await rows.evaluateAll((drawn) => drawn.map((row) => row.getAttribute("data-record")))).size).toBe(45);
        expect(await page.getByRole("button", { name: /^Show / }).count()).toBe(0);
        expect(await page.getByRole("navigation", { name: "alerts pages" }).count()).toBe(0);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
      });
    });

    it.each(SCREENS)("narrow one flat list by touch at $width px, and Clear brings the sections back", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const rows = alertRows(page);
        const sections = page.locator('[data-slot="fold"]');
        const clear = page.getByRole("button", { name: "Clear", exact: true });
        const active = (): Promise<string | null> => filterButton(page).getAttribute("aria-label");
        /** The line over the flat list: how many alerts are left. */
        const left = (count: number): Promise<void> => page.getByRole("status").getByText(`${count} of 45 alerts`, { exact: true }).waitFor();
        const texts = (): Promise<string[]> => rows.allInnerTexts();
        const cleared = async (): Promise<void> => {
          await sections.first().waitFor();
          expect(await sections.count()).toBe(2);
          expect(await active()).toBe("Filter");
          expect(await page.getByRole("button", { name: MARK_ALL }).isVisible()).toBe(true);
        };

        await pick(page, "Unread");
        await left(45);
        expect(await active()).toBe("Filter, 1 active");
        expect(await sections.count()).toBe(0);
        // It would mark alerts that are not on the screen.
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
        expect(await rows.count()).toBe(15);
        await page.getByRole("button", { name: "Show all 45" }).tap();
        await expect.poll(() => rows.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);

        await pick(page, "bo");
        expect(await active()).toBe("Filter, 2 active");
        const ofLoop = await texts();
        expect(ofLoop.length).toBeGreaterThan(0);
        expect(ofLoop.filter((text) => !/^bo\b/m.test(text))).toEqual([]);
        await left(ofLoop.length);
        await clear.tap();
        await cleared();
        expect(await filterButton(page).evaluate((button) => button === document.activeElement)).toBe(true);

        await pick(page, "gate-failure");
        const ofKind = await rows.count();
        await left(ofKind);
        expect(ofKind).toBeLessThan(45);
        // The row does not say its kind; the sheet does.
        const { at } = await openAlert(page, rows.first());
        expect((await fieldsOf(page)).Kind).toBe("gate-failure");
        await backToList(page, at);
        await filterButton(page).tap();
        await still(page);
        await alertSheet(page).getByRole("button", { name: "Clear filters" }).tap();
        await alertSheet(page).getByRole("button", { name: "Show 45" }).tap();
        await alertSheet(page).waitFor({ state: "detached" });
        await cleared();

        const box = page.getByRole("searchbox", { name: "Search alerts" });
        await box.tap();
        await page.keyboard.type("jax");
        const found = async () => {
          const drawn = await texts();
          return { some: drawn.length > 0, all: drawn.every((text) => text.includes("jax")) };
        };
        await expect.poll(found, { timeout: RENDER_TIMEOUT_MS }).toEqual({ some: true, all: true });
        // The search has its own field, so the button does not count it.
        expect(await active()).toBe("Filter");
        await page.keyboard.type(" and nothing like it");
        await page.getByText("No alert matches.", { exact: true }).waitFor();
        await left(0);
        await clear.tap();
        await cleared();
        expect(await box.inputValue()).toBe("");
      });
    });

    it("start a new filter from the head of its list", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await pick(page, "Unread");
        await page.getByRole("button", { name: "Show all 45" }).tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(45);
        await page.getByRole("button", { name: "Clear", exact: true }).tap();
        await pick(page, "Unread");
        expect(await alertRows(page).count()).toBe(15);
      });
    });

    /**
     * How the page's read is answered: as the demo does, never, with a failure,
     * with no alert at all, with every alert read, or with one more urgent alert.
     */
    type Answer = "real" | "hold" | "fail" | "empty" | "read" | "more";

    /** Notifications on a phone whose read is answered with `first`, until the test says another. */
    async function onAnswer(first: Answer, check: (page: Page, answer: (next: Answer) => Promise<void>) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        // The demo answers `fetch` inside the page, and puts its own in place: this goes around that one.
        await context.addInitScript((start) => {
          const seen = window as Window & { __answer?: string; __marks?: unknown[] };
          seen.__answer = start;
          seen.__marks = [];
          let inner = window.fetch;
          let around = inner;
          Object.defineProperty(window, "fetch", {
            configurable: true,
            get: () => around,
            set: (next: typeof window.fetch) => {
              inner = next;
              around = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
                if (pathname.endsWith("/notifications/read")) seen.__marks!.push(JSON.parse(String(init!.body)));
                if (!/^\/api\/p\/[^/]+\/notifications$/.test(pathname)) return inner(input, init);
                while (seen.__answer === "hold") await new Promise((resolve) => requestAnimationFrame(resolve));
                if (seen.__answer === "fail") return Response.json({ message: "the host is away" }, { status: 500 });
                const response = await inner(input, init);
                if (seen.__answer === "real") return response;
                const view = (await response.json()) as { loops: { notifications: { read: boolean }[]; unread: number }[]; recent: { read: boolean }[]; unread: number; page?: { all: number; total: number; unread: number } };
                if (seen.__answer === "more") {
                  const feed = view.loops.find(({ notifications }) => notifications.length > 0)!;
                  feed.notifications.unshift(Object.assign({}, feed.notifications[0]!, { id: "late", subject: "A late alarm", priority: "high", at: new Date().toISOString(), read: false }));
                  feed.unread += 1;
                  return Response.json(view);
                }
                const none = seen.__answer === "empty";
                const settle = (alerts: { read: boolean }[]) => (none ? [] : alerts.map((alert) => ({ ...alert, read: true })));
                view.loops = view.loops.map((feed) => ({ ...feed, notifications: settle(feed.notifications), unread: 0 }));
                view.recent = settle(view.recent);
                view.unread = 0;
                if (view.page) view.page = { ...view.page, unread: 0, ...(none ? { all: 0, total: 0 } : {}) };
                return Response.json(view);
              }) as typeof window.fetch;
            },
          });
        }, first);
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/notifications")}`);
        await check(page, (next) => page.evaluate((mode) => void ((window as Window & { __answer?: string }).__answer = mode), next));
      } finally {
        await context.close();
      }
    }

    it("hold the place of six rows while the alerts load, and keep what is typed meanwhile", async () => {
      await onAnswer("hold", async (page, answer) => {
        const body = page.locator("[data-page-body]");
        const waiting = body.getByRole("status").locator('div:has(> [data-slot="skeleton"].rounded-full)');
        await expect.poll(() => waiting.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(6);
        for (const height of await waiting.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height))) {
          expect(height).toBeGreaterThanOrEqual(52);
          expect(height).toBeLessThanOrEqual(64);
        }
        const box = page.getByRole("searchbox", { name: "Search alerts" });
        await box.tap();
        await page.keyboard.type("529");
        await answer("real");
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        expect(await box.inputValue()).toBe("529");
        expect(await box.evaluate((field) => field === document.activeElement)).toBe(true);
      });
    });

    it("say why the alerts could not be loaded, and try again", async () => {
      await onAnswer("fail", async (page, answer) => {
        await page.getByText(/^The feed could not be loaded: .*the host is away/).waitFor();
        const again = page.getByRole("button", { name: "Try again" });
        expect((await boxOf(again)).height).toBe(44);
        expect(await page.getByRole("searchbox").count()).toBe(0);
        await answer("real");
        await again.tap();
        await section(page, "High priority").waitFor();
        // A read that fails later keeps the alerts, under a line that says so.
        await answer("fail");
        await page.locator("[data-old-data]").waitFor({ timeout: 60_000 });
        await page.locator("[data-page-body]").getByText(/the host is away/).waitFor();
        expect(await alertRows(page).count()).toBe(8);
      });
    });

    it("open High priority again for a new alert after the operator closed it, and not for the ones seen", async () => {
      await onAnswer("real", async (page, answer) => {
        const high = section(page, "High priority");
        const state = (): Promise<string | null> => high.getAttribute("data-state");
        await high.tap();
        await expect.poll(state, { timeout: RENDER_TIMEOUT_MS }).toBe("closed");
        await page.reload();
        await high.waitFor();
        expect(await state()).toBe("closed");
        await answer("more");
        await alertRows(page).filter({ hasText: "A late alarm" }).waitFor({ timeout: 60_000 });
        expect(await state()).toBe("open");
        expect(await numberIn(high)).toBe(25);
      });
    });

    it("say that there is no alert, with nothing to search, filter or mark", async () => {
      await onAnswer("empty", async (page) => {
        await page.getByText("No loop has raised an alert yet.", { exact: true }).waitFor();
        expect(await page.getByRole("searchbox").count()).toBe(0);
        expect(await filterButton(page).count()).toBe(0);
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
      });
    });

    it("say that all alerts are read, over the read ones, opened", async () => {
      await onAnswer("read", async (page) => {
        await page.getByText("All alerts are read.", { exact: true }).waitFor();
        expect(await page.locator('[data-slot="fold"]').count()).toBe(1);
        expect(await numberIn(section(page, "Read"))).toBe(45);
        expect(await alertRows(page).count()).toBe(8);
        expect(await page.getByRole("button", { name: MARK_ALL }).count()).toBe(0);
      });
    });

    const markButton = (page: Page): Locator => alertSheet(page).getByRole("button", { name: /^Mark read/ });
    const nextButton = (page: Page): Locator => alertSheet(page).getByRole("button", { name: "Next", exact: true });
    const subjectOf = (row: Locator): Promise<string> => row.locator(".line-clamp-2").innerText();

    /** What the mark button and the line above it must say of the alert `subject`, worked out from the feed itself. */
    async function coverOf(page: Page, subject: string): Promise<{ label: string; high: number; loop: string }> {
      const loops = await page.evaluate(async (project) => {
        const answer = await fetch(`/api/p/${project}/notifications?offset=0&limit=15`);
        return ((await answer.json()) as { loops: { loop: string; notifications: { subject: string; at: string; read: boolean; priority: string }[] }[] }).loops;
      }, SHOWCASE_ID);
      const feed = loops.find(({ notifications }) => notifications.some((alert) => alert.subject === subject))!;
      const alert = feed.notifications.find((one) => one.subject === subject)!;
      const older = feed.notifications.filter((one) => one !== alert && !one.read && Date.parse(one.at) <= Date.parse(alert.at));
      return {
        label: older.length === 0 ? "Mark read" : `Mark read with ${older.length} older from ${feed.loop}`,
        high: older.filter(({ priority }) => priority === "high").length,
        loop: feed.loop,
      };
    }

    it.each(SCREENS)("go through the alerts and mark them from the sheet at $width px, without going back to the list", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        // The whole section, also what "Show all" hides: Next goes past it.
        await page.getByRole("button", { name: "Show all 24" }).tap();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(24);
        const subjects = await alertRows(page).locator(".line-clamp-2").allInnerTexts();
        const loops = await alertRows(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record")!.split(":")[1]!));
        await page.reload();
        await expect.poll(() => alertRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(8);
        const before = await unreadOn(page);

        await openAlert(page, alertRows(page).first());
        const warned: number[] = [];
        for (let at = 0; at < 9; at += 1) {
          await sheetOpen(page, subjects[at]!);
          const { label, high } = await coverOf(page, subjects[at]!);
          expect(await markButton(page).innerText()).toBe(label);
          const warning = alertSheet(page).getByText(/high priority\.$/);
          expect(await warning.count()).toBe(high === 0 ? 0 : 1);
          if (high > 0) warned.push(high);
          for (const button of [markButton(page), nextButton(page)]) expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44);
          if (at < 8) await nextButton(page).tap();
        }
        // The walk met both forms of the button.
        expect(warned.length).toBeGreaterThan(0);
        expect(warned.length).toBeLessThan(9);
        // Opening marked nothing.
        expect(await unreadOn(page)).toBe(before);

        const { label } = await coverOf(page, subjects[8]!);
        const covered = 1 + Number(/\d+/.exec(label)?.[0] ?? 0);
        await markButton(page).tap();
        // The next one of another loop: the mark took this loop's older ones along.
        await sheetOpen(page, subjects.find((_, at) => at > 8 && loops[at] !== loops[8])!);
        await expect.poll(() => unreadOn(page), { timeout: RENDER_TIMEOUT_MS }).toBe(before - covered);

        // It stays read when the feed is read again.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        await expect.poll(() => unreadOn(page), { timeout: RENDER_TIMEOUT_MS }).toBe(before - covered);
        expect(await numberIn(section(page, "Read"))).toBe(covered);
      });
    });

    it("stop at the last alert, close after its mark, and offer no mark for one already read", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await search(page, "529", 1);
        await openAlert(page, alertRows(page).first());
        expect(await nextButton(page).isDisabled()).toBe(true);
        await alertSheet(page).getByText("This is the last alert here.", { exact: true }).waitFor();
        await markButton(page).tap();
        await alertSheet(page).waitFor({ state: "detached" });
        await expect.poll(() => alertRows(page).first().innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^high priority, read/);
        await openAlert(page, alertRows(page).first());
        expect(await markButton(page).count()).toBe(0);
      });
    });

    it("say above the button why a mark failed, on the same alert, and let it be tried again", async () => {
      await onPhone("/notifications", SCREENS[0], async (page) => {
        await openAlert(page, alertRows(page).first());
        const subject = await subjectOf(alertRows(page).first());
        await page.evaluate(() => {
          const real = window.fetch;
          const seen = window as Window & { __refuse?: boolean; __hold?: boolean };
          seen.__refuse = true;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
            while (seen.__hold && pathname.endsWith("/notifications/read")) await new Promise((resolve) => requestAnimationFrame(resolve));
            if (seen.__refuse && pathname.endsWith("/notifications/read")) return Response.json({ error: "WriteFailed", message: "the mark could not be written" }, { status: 500 });
            return real(input, init);
          }) as typeof window.fetch;
        });
        await markButton(page).tap();
        const reason = alertSheet(page).getByRole("status").filter({ hasText: "the mark could not be written" });
        const told = await boxOf(reason);
        expect(told.y + told.height).toBeLessThanOrEqual((await boxOf(markButton(page))).y);
        await sheetOpen(page, subject);

        // It belongs to its alert: the next one says nothing of it.
        await nextButton(page).tap();
        await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor({ state: "detached" });
        expect(await reason.count()).toBe(0);
        // Nor while its own mark is on the way, which moves on once it is taken.
        await page.evaluate(() => void Object.assign(window, { __refuse: false, __hold: true }));
        const second = await alertSheet(page).getByRole("heading").first().innerText();
        await markButton(page).tap();
        await expect.poll(() => nextButton(page).isDisabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        expect(await reason.count()).toBe(0);
        await page.evaluate(() => void Object.assign(window, { __hold: false }));
        await alertSheet(page).getByRole("heading", { name: second, exact: true }).waitFor({ state: "detached" });
        await page.goBack();
        await alertSheet(page).waitFor({ state: "detached" });

        await openAlert(page, alertRows(page).first());
        await reason.waitFor();
        await markButton(page).tap();
        await alertSheet(page).getByRole("heading", { name: subject, exact: true }).waitFor({ state: "detached" });
        expect(await alertSheet(page).count()).toBe(1);
      });
    });

    it("leave an alert unread that is raised while the confirmation is open", async () => {
      await onAnswer("real", async (page, answer) => {
        await page.getByRole("button", { name: MARK_ALL }).tap();
        const dialog = page.locator('[data-slot="dialog-content"]');
        await dialog.waitFor();
        const asked = await dialog.innerText();
        const raisedAfter = await page.evaluate(() => Date.now());
        await answer("more");
        await alertRows(page).filter({ hasText: "A late alarm" }).waitFor({ state: "attached", timeout: 60_000 });
        expect(await dialog.innerText()).toBe(asked);
        await dialog.getByRole("button", { name: "Mark all read" }).tap();
        await expect.poll(() => numberIn(section(page, "High priority")), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        const marks = await page.evaluate(() => (window as Window & { __marks?: { loop: string; through: string }[] }).__marks!);
        expect(marks.length).toBeGreaterThan(1);
        for (const { through } of marks) expect(Date.parse(through)).toBeLessThan(raisedAfter);
      });
    });

    it.each(SCREENS)("ask before marking every alert read, at $width px", async (screen) => {
      await onPhone("/notifications", screen, async (page) => {
        const markAll = page.getByRole("button", { name: MARK_ALL });
        const dialog = page.locator('[data-slot="dialog-content"]');
        const unread = await unreadOn(page);

        // At the end of the page, as wide as its text, and high enough for a thumb.
        const { x, y, width, height } = await boxOf(markAll);
        expect([x, width, height]).toEqual([GUTTER, screen.width - 2 * GUTTER, 44]);
        const last = await boxOf(page.locator('[data-slot="fold"]').last());
        expect(y).toBeGreaterThanOrEqual(last.y + last.height);
        expect(await numberIn(markAll)).toBe(unread);

        const ask = async (): Promise<void> => {
          await markAll.tap();
          await dialog.waitFor();
          await still(page);
        };
        await ask();
        expect(await numberIn(dialog.locator('[data-slot="dialog-title"]'))).toBe(unread);
        expect(await dialog.innerText()).toMatch(/\d+ (is|are) high priority/);
        const box = (await dialog.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
        await still(page);

        const closings: readonly (() => Promise<void>)[] = [
          () => dialog.getByRole("button", { name: "Cancel" }).tap(),
          () => page.keyboard.press("Escape"),
          () => page.touchscreen.tap(screen.width / 2, 20),
        ];
        for (const [index, close] of closings.entries()) {
          if (index > 0) await ask();
          await close();
          await dialog.waitFor({ state: "detached" });
          expect(await unreadOn(page)).toBe(unread);
          expect(await numberIn(markAll)).toBe(unread);
        }

        // A mark sent by mistake could land after those reads: a fresh load reads the feed again.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        expect(await unreadOn(page)).toBe(unread);

        await ask();
        await dialog.getByRole("button", { name: "Mark all read" }).tap();
        await page.getByText("All alerts are read.", { exact: true }).waitFor();
        expect(await numberIn(section(page, "Read"))).toBe(unread);
      });
    });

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
                // What only a loop can move on is left: the groups that are ready.
                return Response.json({ ...read, prs: [], view: { ...read.view!, human: [], stuck: [], stuckReasons: [], blocked: [], inFlight: [], tree: [] } } satisfies FrontierRead);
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

          expect(await showAllForYou(page)).toBe(17);
          expect(new Set(await ticketsIn(forYouFold(page))).size).toBe(17);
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
              expect(await ticketRows(forYouFold(page)).count()).toBe(17);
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
            { lines: ["Blocked", "9", "open blockers, claimed ones included"], open: false },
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

  describe("CI health (#1030, #1031, #1032)", () => {
    const CI = ofProject("/ci");
    const place = (page: Page, id: string): Locator => page.locator(`#${id}`);
    const strip = (page: Page): Locator => page.getByRole("list", { name: "CI in numbers" });
    const words = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();

    it("answers on the first screen, without a scroll", async () => {
      await onEachScreen(CI, async (page, width) => {
        const block = page.locator("[data-main-block]");
        expect(await words(block)).toMatch(/^Main is red 5h .*build #88044 doc is on it: exports a month$/);
        expect((await strip(page).getByRole("button").allInnerTexts()).map((text) => text.replace(/\s+/g, " "))).toEqual([
          "1 incident",
          "2 handed off",
          "Retries 6/6",
          "3 parked",
          "10 tests",
          "66 min lost",
        ]);
        const needs = place(page, "ci-needs-you");
        expect(await needs.getByRole("button").count()).toBe(3);
        expect(await words(needs)).toMatch(/^Needs you 3 the CI agents .* infra · reported · 5 reds in 72 h upgrades a plan flake · handed off · #4095 PR #7097 .* pr-specific · handed off · #4097$/);
        // The narrow screen of the suite is a shorter phone; the ticket's picture is the 390 by 844 one.
        if (width === SCREENS[0].width) {
          const { y, height } = await boxOf(needs);
          // What the demo's own bar covers is no part of a phone, so the screen's edge is the measure.
          expect(y + height).toBeLessThanOrEqual(SCREENS[0].height);
          expect(await page.evaluate(() => window.scrollY)).toBe(0);
        }
        // Only a wider screen draws these.
        for (const gone of ["Infra incidents", "open infra incidents", "What it costs", "14 days"]) expect(await page.getByText(gone, { exact: true }).filter({ visible: true }).count(), gone).toBe(0);
      });
    });

    it("opens every field of a case and of an incident, with its buttons under the thumb", async () => {
      await onEachScreen(CI, async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        const labels = () => sheet.locator("dt").allInnerTexts();
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

        await page.locator("[data-main-block] button").tap();
        await still(page);
        expect(await labels()).toEqual(["File", "Kind", "State", "Held by", "Reds", "Reds on main", "Dequeues", "Ticket", "Pull request"]);
        expect(await words(sheet)).toContain("e2e/report.spec.ts");
        for (const name of ["Open ticket #4147", "Open PR #7148"]) expect((await boxOf(sheet.getByRole("link", { name }))).height, name).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });

        await place(page, "ci-needs-you").getByRole("button").first().tap();
        await still(page);
        expect(await labels()).toEqual(["Kind", "State", "Reported", "Held by", "Reds", "Reds on main", "Dequeues", "Ticket"]);
        expect(await words(sheet)).toContain("not filed");
        expect(await sheet.getByRole("link").count()).toBe(0);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
      });
    });

    it("jumps from a counter to its section", async () => {
      await onEachScreen(CI, async (page) => {
        for (const [counter, id] of [
          ["1 incident", "ci-needs-you"],
          ["2 handed off", "ci-needs-you"],
        ] as const) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await strip(page).getByRole("button", { name: counter }).tap();
          expect(await place(page, id).evaluate((element) => element === document.activeElement), counter).toBe(true);
          const { y } = await boxOf(place(page, id));
          expect(y, counter).toBeGreaterThanOrEqual(0);
          expect(y, counter).toBeLessThan(page.viewportSize()!.height);
        }
      });
    });

    it("shows each repository's main on the picker, and its own top", async () => {
      await onEachScreen(CI, async (page) => {
        const picker = page.getByRole("group", { name: "Show the CI of" }).filter({ visible: true });
        expect(await picker.getByRole("button").evaluateAll((all) => all.map((button) => button.textContent))).toEqual(["api, main red", "web, main green", "docs"]);
        await picker.getByRole("button", { name: /^web/ }).tap();
        const block = page.locator("[data-main-block]");
        await expect.poll(() => words(block), { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Main is green 1d 7h .*build #2214 Nothing needs you\.$/);
        // Not a control: there is no case to open.
        expect(await block.getByRole("button").count()).toBe(0);
        expect(await strip(page).count()).toBe(0);
        expect(await place(page, "ci-needs-you").count()).toBe(0);
        // Its doctors are not known here, so the last fold is the retries alone.
        expect(await foldHead(page, "The doctors").count()).toBe(0);
        const retries = foldHead(page, "Retries");
        const said = (await words(retries)).replace(/^Retries /, "");
        await retries.tap();
        expect(await words(foldOf(page, "Retries"))).toBe(`Retries ${said} ${said}`);
        await forgetFolds(page);
      });
    });

    type FoldTitle = "Tests" | "Parked tickets" | "Cost" | "History" | "The doctors" | "Retries";
    const foldOf = (page: Page, title: FoldTitle): Locator => page.locator('[data-slot="fold"]').filter({ has: foldHead(page, title) });
    // The strip has a button that starts with "Retries" too, and it has no state to tell.
    const foldHead = (page: Page, title: FoldTitle): Locator => page.locator("button[aria-expanded]").and(page.getByRole("button", { name: new RegExp(`^${title} `) }));
    const foldRows = (page: Page, title: FoldTitle): Locator => foldOf(page, title).locator('button[data-slot="record-row"]');
    /** The next screen loads the same tab, which remembers how a fold was left. */
    const forgetFolds = (page: Page): Promise<void> => page.evaluate(() => sessionStorage.clear());
    const hideDemoBar = (page: Page) => page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

    it("folds the lists, the cost and the doctors, and opens each from its counter", async () => {
      await onEachScreen(CI, async (page) => {
        expect(await words(foldHead(page, "Tests"))).toBe("Tests 10 6 flake, 2 regression, 2 pr-specific");
        expect(await words(foldHead(page, "Parked tickets"))).toBe("Parked tickets 3 1 fixing, 1 handed off");
        for (const [counter, title, rows] of [["10 tests", "Tests", 8], ["3 parked", "Parked tickets", 3], ["66 min lost", "Cost", 0], ["Retries 6/6", "The doctors", 0]] as const) {
          const head = foldHead(page, title);
          expect(await head.getAttribute("aria-expanded"), title).toBe("false");
          await page.evaluate(() => window.scrollTo(0, 0));
          await strip(page).getByRole("button", { name: counter }).tap();
          expect(await head.getAttribute("aria-expanded"), title).toBe("true");
          expect(await head.evaluate((element) => element === document.activeElement), title).toBe(true);
          const { y } = await boxOf(head);
          expect(y, title).toBeGreaterThanOrEqual(0);
          expect(y, title).toBeLessThan(page.viewportSize()!.height);
          expect(await foldRows(page, title).count(), title).toBe(rows);
        }
        expect(await page.locator("table").filter({ visible: true }).count()).toBe(0);
        // All open, the page has no fault either.
        expect(await page.evaluate(auditPage)).toEqual([]);
        expect(await foldRows(page, "Parked tickets").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()))).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^#4138 wake when the test check is green on main fixing · doc · unparked 2 times$/),
            expect.stringMatching(/^#4096 .* confirmed · never unparked$/),
          ]),
        );
        await forgetFolds(page);
      });
    });

    it("shows every test on demand, narrows them by kind, and gives the focus back to the row that opened a case", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "Tests").tap();
        const rows = foldRows(page, "Tests");
        // Short enough to read: no search.
        expect(await page.getByRole("searchbox", { name: "Search flakes" }).filter({ visible: true }).count()).toBe(0);
        await page.getByRole("button", { name: "Show all 10" }).tap();
        expect(await rows.count()).toBe(10);
        const red = rows.filter({ hasText: "took main down" });
        expect(await red.count()).toBe(2);

        const filter = page.getByRole("button", { name: /^Filter/ }).filter({ visible: true });
        await filter.tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.getByRole("radio", { name: /^regression/ }).tap();
        await sheet.getByRole("button", { name: "Show 2" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await rows.count()).toBe(2);
        expect(await filter.getAttribute("aria-label")).toBe("Filter, 1 active");

        await filter.tap();
        await still(page);
        await sheet.getByRole("button", { name: "Clear" }).tap();
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await rows.count()).toBe(10);

        // Handed off, so "Needs you" has a row for it too.
        const plan = rows.filter({ hasText: "upgrades a plan" });
        await plan.tap();
        await still(page);
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(expect.arrayContaining(["Reds", "Reds on main", "Dequeues"]));
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await plan.evaluate((element) => element === document.activeElement)).toBe(true);
        await forgetFolds(page);
      });
    });

    it("searches a long list, and says when no case matches, with a way back", async () => {
      await onEachScreen(CI, async (page) => {
        await answerWith(page, "long");
        const head = page.getByRole("button", { name: /^Tests 20/ });
        await head.waitFor();
        await head.tap();
        const search = page.getByRole("searchbox", { name: "Search flakes" }).filter({ visible: true });
        await search.fill("upgrades a plan");
        expect(await foldRows(page, "Tests").count()).toBe(2);
        await search.fill("no such test");
        await page.getByText("No case matches.").filter({ visible: true }).waitFor();
        expect(await page.evaluate(auditPage)).toEqual([]);
        // The search is kept while its fold is closed.
        await head.tap();
        await head.tap();
        expect(await search.inputValue()).toBe("no such test");
        await page.getByRole("button", { name: "Clear", exact: true }).tap();
        expect(await search.inputValue()).toBe("");
        expect(await foldRows(page, "Tests").count()).toBe(8);
        await forgetFolds(page);
      });
    });

    /** Puts `answer` in the place of the full dashboard's, which the demo gives inside the page. */
    async function answerWith(page: Page, answer: "unreadable" | "parked" | "long" | "never"): Promise<void> {
      await page.evaluate(
        ({ how, url }) => {
          const real = window.fetch;
          window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const asked = new URL(input instanceof Request ? input.url : String(input), location.href);
            if (asked.pathname !== url) return real(input, init);
            if (how === "never") return new Promise<Response>(() => {});
            const full = await (await real(input, init)).json();
            // With no case left, the parked ticket stands for itself.
            if (how === "parked") return Response.json({ ...full, ciHealth: { ...full.ciHealth, view: { ...full.ciHealth.view, cases: [] } } });
            if (how === "long") {
              const { cases } = full.ciHealth.view;
              const twice = [...cases, ...cases.map((entry: { key: string }) => ({ ...entry, key: `${entry.key} again` }))];
              return Response.json({ ...full, ciHealth: { ...full.ciHealth, view: { ...full.ciHealth.view, cases: twice } } });
            }
            return Response.json({ ...full, ciHealth: { readAt: full.ciHealth.readAt, view: null, problem: "could not read /w/doc/.git" } });
          }) as typeof window.fetch;
        },
        { how: answer, url: `/api/p/${SHOWCASE_ID}/dashboard` },
      );
    }

    it("opens a parked ticket with its reason and every unpark", async () => {
      await onEachScreen(CI, async (page) => {
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await answerWith(page, "parked");
        const row = place(page, "ci-needs-you").getByRole("button", { name: /^out of budget: a person's now/ });
        await row.tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["Waits for", "State", "Held by", "Unparked"]);
        expect(await words(sheet)).toMatch(/Parked ticket #4097 .*out of budget: a person's now .*\d{4}.* the deploy step never ran/);
        expect((await boxOf(sheet.getByRole("link", { name: "Open ticket #4097" }))).height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(auditPage)).toEqual([]);
        // The next screen loads the same address, and an open sheet outlives that.
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
      });
    });

    it("says CI health is unknown and why when the store cannot be read, with no counters and no list", async () => {
      await onEachScreen(CI, async (page) => {
        await answerWith(page, "unreadable");
        // The next poll brings it.
        await page.getByText("CI health is unknown", { exact: true }).waitFor();
        expect(await words(page.locator("[data-main-block]"))).toMatch(/^CI health is unknown .*could not read \/w\/doc\/\.git$/);
        expect(await strip(page).count()).toBe(0);
        expect(await place(page, "ci-needs-you").count()).toBe(0);
        expect(await page.locator('[data-slot="fold"]').count()).toBe(1);
        await foldHead(page, "The doctors").waitFor();
        expect(await words(foldHead(page, "The doctors"))).toBe("The doctors 1 doc: exports a month");
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
      });
    });

    it("draws placeholders for the block and the counters while it loads, and promises no list", async () => {
      await onEachScreen(ofProject("/labels"), async (page) => {
        await answerWith(page, "never");
        await moreOf(page).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: /^CI health/ }).tap();
        const loading = page.getByRole("status").filter({ hasText: "Loading CI health…", visible: true });
        await loading.waitFor();
        expect(await loading.locator('[data-slot="skeleton"]').count()).toBeGreaterThanOrEqual(4);
        expect(await page.locator("[data-page-body]").getByText("Needs you").count()).toBe(0);
        for (const title of ["Cost", "History", "The doctors"]) expect(await page.getByText(title, { exact: true }).filter({ visible: true }).count(), title).toBe(1);
      });
    });

    it("closes the cost, the history and the doctors to a line each, and opens them to all the cards say", async () => {
      await onEachScreen(CI, async (page) => {
        for (const [title, line] of [
          ["Cost", "Cost 66 min lost, 11.5 min CI wait"],
          ["History", "History 55 flake reds in 14 days, 1 revert abandoned"],
          ["The doctors", "The doctors 1 doc: exports a month"],
        ] as const) {
          const head = foldHead(page, title);
          expect(await head.getAttribute("aria-expanded"), title).toBe("false");
          expect(await words(head)).toBe(line);
          await head.tap();
        }
        const cost = await words(foldOf(page, "Cost"));
        for (const said of ["CI time lost · 24h 66 min estimated lost to 6 known-flake reds in 24 h", "Loops waiting on CI 11.5 min", "Waiting on the queue", "1 worktree could not be read"]) expect(cost).toContain(said);
        const history = await words(foldOf(page, "History"));
        for (const said of ["Known-flake reds", "Tickets parked on a flake", "55 Reds · 14 d", "Parked · worst day", "Reds · today"]) expect(history).toContain(said);
        const doctors = await words(foldOf(page, "The doctors"));
        expect(doctors).toMatch(/doc \w+ regression · e2e\/report\.spec\.ts > exports a month 6 of 6 retries spent today$/);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await forgetFolds(page);
      });
    });

    it("reads any day of the chart by a touch, a slide or a key, and lets a swipe up scroll the page", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "History").tap();
        const chart = page.getByRole("slider", { name: "Day of the chart" });
        await chart.scrollIntoViewIfNeeded();
        const line = page.locator("[data-trend-day]");
        const day = async (): Promise<number> => {
          // The line over the plot and what a screen reader hears are one text.
          expect(await line.innerText()).toBe(await chart.getAttribute("aria-valuetext"));
          expect(await line.innerText()).toMatch(/^\w{3} \d+ \w{3}: \d+ known-flake reds?, \d+ parked$/);
          return Number(await chart.getAttribute("aria-valuenow"));
        };
        expect(await day()).toBe(13);
        const today = await line.innerText();
        const { x, y, width, height } = await boxOf(chart);
        // The whole width of the page but its gutters.
        expect(width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 32);
        const column = (index: number) => x + ((index + 0.5) * width) / 14;
        await page.touchscreen.tap(column(5), y + 10);
        expect(await day()).toBe(5);
        expect(await line.innerText()).not.toBe(today);
        await page.touchscreen.tap(x + 1, y + height / 2);
        expect(await day()).toBe(0);

        const cdp = await page.context().newCDPSession(page);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
        const middle = y + height / 2;
        await touch("touchStart", [{ x: column(3), y: middle }]);
        for (const index of [4, 6, 8, 9]) await touch("touchMove", [{ x: column(index), y: middle }]);
        await touch("touchEnd", []);
        await expect.poll(day).toBe(9);

        // The swipe is the page's: it scrolls, and the day stays the one picked before.
        const top = await page.evaluate(() => window.scrollY);
        await touch("touchStart", [{ x: column(2), y: middle }]);
        for (const step of [20, 50, 90, 130]) await touch("touchMove", [{ x: column(2), y: middle + step }]);
        await touch("touchEnd", []);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(top);
        await expect.poll(day).toBe(9);

        await chart.focus();
        for (const [key, index] of [["ArrowLeft", 8], ["ArrowRight", 9], ["Home", 0], ["ArrowLeft", 0], ["End", 13], ["ArrowRight", 13]] as const) {
          await page.keyboard.press(key);
          expect(await day(), key).toBe(index);
        }
        await forgetFolds(page);
      });
    });

    it("opens a revert with its whole commit and a button for each of its links", async () => {
      await onEachScreen(CI, async (page) => {
        await hideDemoBar(page);
        await foldHead(page, "History").tap();
        const rows = foldRows(page, "History");
        expect(await rows.evaluateAll((all) => all.map((row) => (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()))).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^[0-9a-f]{7} open #4147 · forward fix #4148$/),
            expect.stringMatching(/^[0-9a-f]{7} merged #4091$/),
            expect.stringMatching(/^[0-9a-f]{7} abandoned #4071 · forward fix #4072$/),
          ]),
        );
        await rows.filter({ hasText: "#4147" }).tap();
        await still(page);
        const sheet = page.locator("[data-detail-sheet]");
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["Commit", "State", "Answers", "Ticket", "Pull request", "Forward fix"]);
        expect(await words(sheet)).toMatch(/Commit [0-9a-f]{40} State open/);
        for (const name of ["Open ticket #4147", "Open PR #7148", "Open forward fix #4148"]) expect((await boxOf(sheet.getByRole("link", { name }))).height, name).toBeGreaterThanOrEqual(44);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        await forgetFolds(page);
      });
    });

    it("leaves a desktop as it was: the tiles, the incidents in their card, and no phone piece", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${CI}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        for (const text of ["Infra incidents", "open infra incidents", "1 incident · 10 tests · 3 parked"]) expect(await page.getByText(text, { exact: true }).isVisible(), text).toBe(true);
        for (const piece of [page.locator("[data-main-block]"), strip(page), place(page, "ci-needs-you"), foldHead(page, "Tests"), foldHead(page, "Parked tickets"), foldHead(page, "Cost"), page.getByText("6 of 6 retries spent today")]) expect(await piece.isVisible()).toBe(false);
        for (const card of ["What it costs", "History", "The doctors"]) expect(await page.getByText(card, { exact: true }).filter({ visible: true }).count(), card).toBe(1);
        // The chart keeps the box a hover opens.
        const column = page.locator('[aria-label$=" parked"][tabindex="0"]').filter({ visible: true }).nth(5);
        await column.hover();
        expect(await column.getByText(/^\d+ known-flake reds?$/).isVisible()).toBe(true);
      } finally {
        await context.close();
      }
    });
  });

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

  describe("the limits of Usage (#1034)", () => {
    const rowsOf = (page: Page): Locator => page.locator('button[data-slot="record-row"]');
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
          expect(await page.getByRole("columnheader", { name: "Day", exact: true }).isVisible()).toBe(true);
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

  describe("Learnings (#1061)", () => {
    async function openLearnings(project: string, screen: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(screen);
        await page.goto(`${demo!.origin}/p/${project}/learnings`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, screen.width);
        await check(page);
      } finally {
        await context.close();
      }
    }
    const rowsOf = (page: Page): Locator => page.locator('button[data-slot="record-row"]');

    it.each(SCREENS)("shows each title whole, how often it was seen and where its fix stands at $width px", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        const seen = await rowsOf(page).evaluateAll((rows) =>
          rows.map((row) => ({
            cut: [...row.querySelectorAll<HTMLElement>("span")].some((part) => (part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1) && getComputedStyle(part).overflow === "hidden"),
            low: row.getBoundingClientRect().height < 44,
            text: row.textContent ?? "",
          })),
        );
        expect(seen.map(({ cut, low }) => cut || low)).toEqual([false, false, false, false]);
        const wanted = [/flakes on CI.*Seen 4 times · #4138/, /2 000 lines.*Seen 2 times · Queued · Harness/, /a week behind.*Seen 2 times · No ticket/, /applies it.*Seen once · Queued/];
        wanted.forEach((words, index) => expect(seen[index]!.text).toMatch(words));
      });
    });

    it("keeps what a refused filing said, in the sheet and on the row once it is closed", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        const row = rowsOf(page).filter({ hasText: "A migration PR" });
        await row.tap();
        await sheet.getByRole("button", { name: "File now" }).tap();
        await sheet.getByRole("button", { name: "Retry" }).waitFor();
        expect(await sheet.innerText()).toMatch(/Not filed: \S/);
        await sheet.getByRole("button", { name: "Close" }).tap();
        await sheet.waitFor({ state: "detached" });
        expect(await row.innerText()).toContain("Not filed");
        // The entry's own: no other row changed, and the sheet opens on it again.
        expect(await rowsOf(page).filter({ hasText: "Not filed" }).count()).toBe(1);
        await row.tap();
        await sheet.getByRole("button", { name: "Retry" }).waitFor();
      });
    });

    it("keeps the action in view, 44 px high, while a long entry scrolls", async () => {
      await openLearnings(SHOWCASE_ID, { width: 390, height: 500 }, async (page) => {
        await rowsOf(page).filter({ hasText: "The correctness reviewer" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        const action = sheet.getByRole("button", { name: "File now" });
        await action.waitFor();
        await still(page);
        const field = sheet.locator("dd").first();
        await field.evaluate((element) => {
          element.textContent = "What to do until it is fixed. ".repeat(80);
        });
        for (const end of ["top", "bottom"] as const) {
          const box = await sheet.evaluate((element, to) => {
            const body = element.querySelector(".overflow-y-auto")!;
            body.scrollTop = to === "top" ? 0 : body.scrollHeight;
            const button = [...element.querySelectorAll("button")].find((one) => one.textContent === "File now")!.getBoundingClientRect();
            return { scrolls: body.scrollHeight > body.clientHeight, height: button.height, bottom: button.bottom };
          }, end);
          expect(box.scrolls).toBe(true);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.bottom).toBeLessThanOrEqual(500);
        }
      });
    });

    it("keeps the sheet of an entry that a refresh takes away", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        await rowsOf(page).filter({ hasText: "The staging database" }).tap();
        await sheet.waitFor();
        // From here on every answer lacks the entry, as when a loop has closed it.
        await page.evaluate(() => {
          const answered = window.fetch;
          window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
            const response = await answered(...asked);
            const text = await response.clone().text();
            if (!text.includes("The staging database is a week behind")) return response;
            const body = JSON.parse(text, (_key, value: unknown) =>
              Array.isArray(value) ? value.filter((one: { title?: unknown } | null) => one?.title !== "The staging database is a week behind") : value,
            );
            return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
          }) as typeof window.fetch;
        });
        await sheet.getByText("This is no longer in the list.").waitFor();
        await expect.poll(() => page.locator('[data-slot="record-row"]').count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        expect(await sheet.innerText()).toContain("Cannot be filed yet: the entry has no id and no workaround.");
      });
    });

    it("shows 10 of a long list, and the rest on a tap", async () => {
      await openLearnings("storefront", SCREENS[0], async (page) => {
        expect(await rowsOf(page).count()).toBe(10);
        const all = page.getByRole("button", { name: "Show all 11" });
        expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await all.tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(11);
      });
    });

    const stripOf = (page: Page): Locator => page.getByRole("list", { name: "Learnings", exact: true });
    const counter = (page: Page, name: string): Locator => stripOf(page).getByRole("button", { name, exact: true });
    const fixedHead = (page: Page): Locator => page.getByRole("button", { name: /^Fixed \d/ });
    const fixedRows = (page: Page): Locator => page.locator('[data-slot="fold"] [data-slot="record-row"]');
    const pressed = (page: Page): Promise<string[]> => stripOf(page).locator('[aria-pressed="true"]').allInnerTexts();

    /** From here on every answer's learnings are as `change` says; `never` keeps the reads waiting. */
    async function answerWith(page: Page, change: "none" | "empty" | "unread" | "nothing" | "no harness" | "none queued" | "many fixed" | "never"): Promise<void> {
      await page.evaluate((wanted) => {
        interface Source {
          scope: string;
          present: boolean;
          entries: { fixPending: boolean }[];
          fixed: unknown[];
        }
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const text = await response.clone().text();
          if (!/"learnings":\s*\{/.test(text)) return response;
          if (wanted === "never") return new Promise<Response>(() => {});
          const body = JSON.parse(text, (key, value: { sources: Source[] } | null) => {
            if (key !== "learnings" || !Array.isArray(value?.sources)) return value;
            if (wanted === "unread") return null;
            const sources = value.sources.map((source) => {
              if (wanted === "nothing") return { ...source, present: false, entries: [], fixed: [] };
              if (wanted === "empty") return { ...source, entries: [], fixed: [] };
              if (wanted === "many fixed") return { ...source, fixed: [...source.fixed, ...source.fixed, ...source.fixed, ...source.fixed] };
              if (wanted === "none" || (wanted === "no harness" && source.scope === "harness")) return { ...source, entries: [] };
              return wanted === "none queued" ? { ...source, entries: source.entries.filter((entry) => !entry.fixPending) } : source;
            });
            return { ...value, sources };
          });
          return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
        }) as typeof window.fetch;
      }, change);
    }

    it.each(SCREENS)("opens on the counts, the four rows and the closed Fixed fold, on one screen of the budget, at $width px (#1062)", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["1 recurring", "1 no ticket", "2 queued", "4 open", "3 project", "1 harness", "3 fixed"]);
        expect(await pressed(page)).toEqual(["4 open"]);
        // The chosen one is past the first few, and the strip still starts at its start.
        expect(await stripOf(page).evaluate((strip) => strip.scrollLeft)).toBe(0);
        expect(await rowsOf(page).count()).toBe(4);
        expect(await fixedHead(page).getAttribute("aria-expanded")).toBe("false");
        expect((await fixedHead(page).innerText()).replace(/\s+/g, " ")).toBe("Fixed 3 The lint gate ignored .tsx files");
        const head = (await fixedHead(page).boundingBox())!;
        // One screen is the budget's, 390 by 844.
        if (screen.height === SCREENS[0].height) expect(head.y + head.height).toBeLessThanOrEqual((await page.locator("[data-bottom-bar]").boundingBox())!.y);
        expect(await page.locator('[data-page-body] [data-slot="card"]').filter({ visible: true }).count()).toBe(0);
        expect(await page.locator("[data-page-body]").getByText("Learnings", { exact: true }).filter({ visible: true }).count()).toBe(0);
      });
    });

    it("keeps what a counter counts, one at a time, until it or the open one is tapped", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        const kept: [name: string, rows: RegExp[], fixed: number][] = [
          ["1 recurring", [/import test/], 3],
          ["1 no ticket", [/staging database/], 3],
          ["2 queued", [/correctness reviewer/, /migration PR/], 3],
          ["3 project", [/import test/, /staging database/, /migration PR/], 2],
          ["1 harness", [/correctness reviewer/], 1],
        ];
        for (const [name, rows, fixed] of kept) {
          await counter(page, name).tap();
          await expect.poll(() => pressed(page), { timeout: RENDER_TIMEOUT_MS }).toEqual([name]);
          const texts = await rowsOf(page).allInnerTexts();
          expect(texts, name).toHaveLength(rows.length);
          rows.forEach((words, index) => expect(texts[index], name).toMatch(words));
          expect(await fixedHead(page).innerText(), name).toMatch(new RegExp(`^Fixed\\s+${fixed}\\b`));
        }
        await counter(page, "1 harness").tap();
        await expect.poll(() => pressed(page), { timeout: RENDER_TIMEOUT_MS }).toEqual(["4 open"]);
        await counter(page, "2 queued").tap();
        await counter(page, "4 open").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(4);
        await counter(page, "4 open").tap();
        expect(await pressed(page)).toEqual(["4 open"]);
      });
    });

    it.each(SCREENS)("opens the Fixed fold from its row and from the strip, with no text cut, at $width px", async (screen) => {
      await openLearnings(SHOWCASE_ID, screen, async (page) => {
        await fixedHead(page).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        const lines = (await fixedRows(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
        expect(lines).toEqual([
          "The lint gate ignored .tsx files Fixed by #4002",
          "bun install ran out of disk in a fresh worktree Fixed by #3990",
          "A parked ticket woke on a check of the wrong name Fixed by #141 · Harness",
        ]);
        await fixedHead(page).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        await counter(page, "1 no ticket").tap();
        await counter(page, "3 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        // It goes there and filters nothing.
        expect(await fixedHead(page).evaluate((head) => head === document.activeElement)).toBe(true);
        expect(await pressed(page)).toEqual(["1 no ticket"]);
        // But a file shows only its own, so the counter of both takes that filter off.
        await counter(page, "1 harness").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        await counter(page, "3 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        await counter(page, "1 no ticket").tap();
        await settled(page, screen.width);
        // A counter chosen and the fold open: the page's own rules hold.
        expect((await page.evaluate(auditPage)).filter(({ region }) => region === "page")).toEqual([]);
        // A long problem, in the place of the first one.
        const cut = await fixedRows(page).first().evaluate((row) => {
          const title = [...row.querySelectorAll<HTMLElement>("span")].find((part) => part.childElementCount === 0 && part.textContent !== "")!;
          title.textContent = "A long problem that says all there is to say about it. ".repeat(8);
          return [...row.querySelectorAll<HTMLElement>("span")].some((part) => getComputedStyle(part).overflow === "hidden" && (part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1));
        });
        expect(cut).toBe(false);
      });
    });

    it("goes back to every open entry when a refresh empties the chosen counter", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await counter(page, "2 queued").tap();
        await expect.poll(() => rowsOf(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(2);
        await answerWith(page, "none queued");
        await counter(page, "2 open").waitFor();
        expect(await pressed(page)).toEqual(["2 open"]);
        expect(await rowsOf(page).allInnerTexts()).toEqual([expect.stringMatching(/import test/), expect.stringMatching(/staging database/)]);
      });
    });

    it("shows 10 of a long Fixed list, and the rest on a tap", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "many fixed");
        await counter(page, "12 fixed").tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        await page.getByRole("button", { name: "Show all 12" }).tap();
        await expect.poll(() => fixedRows(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(12);
      });
    });

    it("tells the files apart only while both have open entries", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "no harness");
        await counter(page, "3 open").waitFor();
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["1 recurring", "1 no ticket", "1 queued", "3 open", "3 fixed"]);
      });
    });

    it("says that none is open, that nothing was learned and that the learnings could not be read", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await answerWith(page, "none");
        await page.getByText("No open learnings.", { exact: true }).waitFor();
        expect(await stripOf(page).getByRole("button").allInnerTexts()).toEqual(["3 fixed"]);
        expect(await fixedHead(page).count()).toBe(1);
        await answerWith(page, "empty");
        await expect.poll(() => fixedHead(page).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
        // The sentence alone, with no box left under it.
        expect(await page.getByText("No open learnings.", { exact: true }).isVisible()).toBe(true);
        expect(await page.locator("[data-page-body] [data-page-bleed]").filter({ visible: true }).count()).toBe(0);
        await answerWith(page, "nothing");
        await page.getByText("Nothing has been learned yet. Loops write here when a block has a systemic cause.").filter({ visible: true }).waitFor();
        expect(await stripOf(page).count() + (await fixedHead(page).count())).toBe(0);
        await answerWith(page, "unread");
        await page.getByText("The learnings could not be read.", { exact: true }).waitFor();
      });
    });

    it("draws a strip and four rows in grey while it loads", async () => {
      await openLearnings(SHOWCASE_ID, SCREENS[0], async (page) => {
        await page.goto(`${demo!.origin}${ofProject("/labels")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await answerWith(page, "never");
        await page.locator("[data-bottom-bar]").getByRole("button", { name: /^More/ }).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: /^Learnings/ }).tap();
        const loading = page.getByRole("status").filter({ hasText: "Loading learnings…", visible: true });
        await loading.waitFor();
        expect(await loading.count()).toBe(1);
        // The strip's four, and two lines for each row.
        expect(await loading.locator('[data-slot="skeleton"]').count()).toBe(12);
        expect(await page.locator('[data-page-body] [data-slot="card"]').filter({ visible: true }).count()).toBe(0);
      });
    });
  });

  describe("a project's agents and their accounts (#1043)", () => {
    const ACCOUNTS = ofProject("/settings/agents");
    const STOPPED = ["dex", "hal", "nox", "clara"];
    const WAITING = ["bo", "fay", "lux", "doc"];
    const card = (page: Page): Locator => page.locator("[data-spent-account]");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const agent = (page: Page, name: string): Locator => page.locator(`[data-slot="record-row"][data-record$="${name}"]`);
    const choice = (page: Page, group: string, name: string | RegExp): Locator => sheetOf(page).getByRole("radiogroup", { name: group }).getByRole("radio", { name });
    const listed = (page: Page): Promise<string[]> => page.locator('[data-slot="record-list"] [data-slot="record-row"] .font-mono').allInnerTexts();
    const strip = (page: Page, name: string): Locator => page.getByRole("list", { name: "Agents by state" }).getByRole("button", { name });
    const opened = async (page: Page, name: string): Promise<void> => {
      await agent(page, name).tap();
      await sheetOf(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };

    interface Accounts {
      accounts: { name: string; limitedUntil: string | null; loggedIn: boolean }[];
      project: object;
      loops: { loop: string; own: boolean; rule: unknown; source: string; choice: { verdict: string; account: string | null; detail: string } }[];
      problems: string[];
    }
    type Desk = Window & { __sent: Record<string, unknown>[]; __refuse: string | null; __hold: Promise<void> | null; __release: () => void; __view: Accounts | null };

    /** The demo refuses every change here, so the two calls are answered in the page: a change is kept, and the next read has it. */
    async function withAccounts(use: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        await context.addInitScript(() => {
          const desk = window as unknown as Desk;
          Object.assign(desk, { __sent: [], __refuse: null, __hold: null, __view: null });
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            if (!pathname.endsWith("/claude-accounts")) return inner(input, init);
            if (init?.method !== "POST") return Response.json((desk.__view ??= (await (await inner(input, init)).json()) as Accounts));
            const sent = JSON.parse(String(init.body)) as { action: string; target: string; name: string; use: string[]; onLimit: string };
            desk.__sent.push(sent);
            await desk.__hold;
            const view = structuredClone(desk.__view!);
            if (desk.__refuse !== null) return Response.json({ ok: false, message: desk.__refuse, view });
            if (sent.action === "clear-limit") for (const account of view.accounts) if (account.name === sent.name) account.limitedUntil = null;
            for (const loop of view.loops) {
              if (sent.action === "clear-limit" && loop.choice.account === sent.name) loop.choice = { verdict: "run", account: sent.name, detail: "" };
              if (sent.action === "assign" && loop.loop === sent.target) {
                const spent = view.accounts.some((account) => account.name === sent.use[0] && account.limitedUntil !== null && Date.parse(account.limitedUntil) > Date.now());
                const verdict = !spent ? "run" : sent.onLimit === "stop" ? "stop" : "wait";
                Object.assign(loop, { own: true, source: "override", rule: { use: sent.use, onLimit: sent.onLimit }, choice: { verdict, account: sent.use[0], detail: "" } });
              }
            }
            desk.__view = view;
            return Response.json({ ok: true, message: "done", view });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ACCOUNTS);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await card(page).waitFor();
        await use(page);
      } finally {
        await context.close();
      }
    }
    const sent = (page: Page) => page.evaluate(() => (window as unknown as Desk).__sent);
    const refuse = (page: Page, why: string | null) => page.evaluate((text) => void ((window as unknown as Desk).__refuse = text), why);
    const hold = (page: Page) =>
      page.evaluate(() => {
        const desk = window as unknown as Desk;
        desk.__hold = new Promise((release) => (desk.__release = release));
      });
    const release = (page: Page) => page.evaluate(() => (window as unknown as Desk).__release());

    it("open on the spent account with both its buttons, then who needs a hand", async () => {
      await onEachScreen(ACCOUNTS, async (page, width) => {
        await card(page).waitFor();
        expect(await card(page).innerText()).toMatch(/^backup is out of usage, resets in 2 h \d+ m/);
        const buttons = [card(page).getByRole("button", { name: "Switch them to main" }), card(page).getByRole("button", { name: "Try again now" })];
        const [left, right] = [await boxOf(buttons[0]!), await boxOf(buttons[1]!)];
        expect(left.y, `side by side at ${width}px`).toBe(right.y);
        const bar = await boxOf(barOf(page));
        for (const box of [left, right]) {
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.y + box.height, `on the first screen at ${width}px`).toBeLessThan(bar.y);
        }
        expect(await listed(page)).toEqual([...STOPPED, ...WAITING]);
        for (const row of await page.locator('[data-slot="record-list"] [data-slot="record-row"]').all()) expect((await boxOf(row)).height).toBeGreaterThanOrEqual(56);
        const counters = await page.getByRole("list", { name: "Agents by state" }).getByRole("button").allInnerTexts();
        expect(counters.map((text) => text.replace(/\s+/g, " "))).toEqual(["4 stopped", "4 waiting", "17 running"]);
        await page.getByRole("button", { name: "Show all 25" }).tap();
        expect((await listed(page)).length).toBe(25);
      });
    });

    it("are filtered by a counter, and shown again by a second tap", async () => {
      await withAccounts(async (page) => {
        await strip(page, "4 waiting").tap();
        expect(await listed(page)).toEqual(WAITING);
        await strip(page, "4 waiting").tap();
        expect(await listed(page)).toEqual([...STOPPED, ...WAITING]);
      });
    });

    it("change the account and its limit rule in the sheet, undo the last pick, and move no row", async () => {
      await withAccounts(async (page) => {
        await opened(page, "dex");
        await sheetOf(page).getByText(/^Stops: backup is out of usage/).waitFor();
        expect(await choice(page, "Account", /^spare/).isDisabled()).toBe(true);
        expect(await choice(page, "Account", /^backup/).getAttribute("aria-checked")).toBe("true");
        for (const option of await sheetOf(page).getByRole("radio").all()) expect((await boxOf(option)).height).toBeGreaterThanOrEqual(44);

        await choice(page, "Account", /^main/).tap();
        await sheetOf(page).getByText(/^Saved · dex runs on main/).waitFor();
        // The read that follows has it, and the agent runs now.
        await sheetOf(page).getByText("Runs on main", { exact: true }).waitFor();
        await choice(page, "If out of usage", "Wait for it to reset").tap();
        await page.waitForFunction(() => (window as unknown as Desk).__sent.length === 2);
        await sheetOf(page).getByRole("button", { name: "Undo" }).tap();
        await sheetOf(page).getByText("Undone").waitFor();
        await choice(page, "If out of usage", "Stop the agent").and(page.locator('[aria-checked="true"]')).waitFor();
        expect(await sent(page)).toEqual([
          { action: "assign", target: "dex", use: ["main"], onLimit: "stop" },
          { action: "assign", target: "dex", use: ["main"], onLimit: "wait" },
          { action: "assign", target: "dex", use: ["main"], onLimit: "stop" },
        ]);
        await closed(page);
        expect(await agent(page, "dex").innerText()).toContain("Runs on main");
        await strip(page, "3 stopped").waitFor();
        expect(await listed(page)).toEqual([...STOPPED, ...WAITING]);
        // A filter is a new order, and so is taking it off.
        await strip(page, "3 stopped").tap();
        expect(await listed(page)).toEqual(["hal", "nox", "clara"]);
        await strip(page, "3 stopped").tap();
        expect((await listed(page)).slice(0, 7)).toEqual(["hal", "nox", "clara", ...WAITING]);
      });
    });

    it("keep the sheet open on a refusal, and say one that comes after it was closed", async () => {
      await withAccounts(async (page) => {
        await refuse(page, "the override file is not writable");
        await opened(page, "bo");
        await choice(page, "Account", /^main/).tap();
        await sheetOf(page).getByText("the override file is not writable").waitFor();
        await choice(page, "Account", /^backup/).and(page.locator('[aria-checked="true"]')).waitFor();
        expect(await sheetOf(page).getByRole("button", { name: "Undo" }).count()).toBe(0);
        await hold(page);
        await choice(page, "Account", /^main/).tap();
        await sheetOf(page).getByText("Saving…").waitFor();
        await closed(page);
        await release(page);
        await page.getByText("bo was not changed").waitFor();
      });
    });

    it("switch everyone who waits, with the answer in the card after the alert is gone", async () => {
      await withAccounts(async (page) => {
        await refuse(page, "the override file is not writable");
        await card(page).getByRole("button", { name: "Switch them to main" }).tap();
        await card(page).getByText("the override file is not writable").waitFor();
        await refuse(page, null);
        await card(page).getByRole("button", { name: "Switch them to main" }).tap();
        await card(page).getByText("Saved · 8 agents move to main from their next iteration").waitFor();
        await strip(page, "25 running").waitFor();
        expect(await card(page).getByRole("button").count()).toBe(0);
        expect(await listed(page)).toEqual([...STOPPED, ...WAITING]);
      });
    });

    it("take no other change of an agent while one is on its way, also from a sheet opened anew", async () => {
      await withAccounts(async (page) => {
        await hold(page);
        await opened(page, "dex");
        await choice(page, "Account", /^main/).tap();
        await sheetOf(page).getByText("Saving…").waitFor();
        await closed(page);
        await opened(page, "bo");
        await closed(page);
        await opened(page, "dex");
        await sheetOf(page).getByText("Saving…").waitFor();
        // By force: the choices say they are off, which a plain tap waits out.
        await choice(page, "Account", /^night/).tap({ force: true });
        expect((await sent(page)).length).toBe(1);
        await release(page);
        await sheetOf(page).getByText("Runs on main", { exact: true }).waitFor();
        await closed(page);

        // Each agent is a request of its own, and one of the last would write over a pick made here.
        await hold(page);
        await card(page).getByRole("button", { name: "Switch them to main" }).tap();
        await opened(page, "doc");
        await sheetOf(page).getByText("The agents are being switched. Wait a moment.").waitFor();
        await choice(page, "Account", /^night/).tap({ force: true });
        await release(page);
        await sheetOf(page).getByText("Runs on main", { exact: true }).waitFor();
        expect((await sent(page)).filter((change) => change.target === "doc")).toEqual([{ action: "assign", target: "doc", use: expect.arrayContaining(["main"]), onLimit: "next" }]);
      });
    });

    it("lift the limit from the card", async () => {
      await withAccounts(async (page) => {
        await card(page).getByRole("button", { name: "Try again now" }).tap();
        await strip(page, "25 running").waitFor();
        expect(await sent(page)).toEqual([{ action: "clear-limit", name: "backup" }]);
        expect(await card(page).innerText()).toMatch(/^backup\s+done$/);
      });
    });

    it("lead to the Factory's accounts when none is free, and when none is registered", async () => {
      await withAccounts(async (page) => {
        // Seen by the read a refused change asks for.
        const reread = async (change: (view: Accounts) => void): Promise<void> => {
          await page.evaluate(`(${String(change)})(window.__view = structuredClone(window.__view))`);
          await refuse(page, "no");
          await opened(page, "bo");
          await choice(page, "Account", /^main/).tap();
          await sheetOf(page).getByText("no", { exact: true }).waitFor();
        };
        await reread((view) => {
          for (const account of view.accounts) if (account.name !== "backup") account.loggedIn = false;
        });
        await closed(page);
        await card(page).getByRole("link", { name: "Add an account" }).waitFor();
        await page.goto(`${demo!.origin}${ACCOUNTS}`);
        await card(page).waitFor();
        await reread((view) => {
          view.accounts = [];
        });
        await closed(page);
        await page.getByText(/^Every agent runs on the Factory's machine login/).waitFor();
        await page.getByRole("link", { name: "Add an account" }).tap();
        await page.waitForURL("**/settings/accounts");
      });
    });

    it("stay a table of dropdowns on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ACCOUNTS);
        await page.getByRole("heading", { name: "Accounts per agent" }).waitFor();
        await page.getByRole("combobox", { name: "Account for dex" }).waitFor();
        expect(await page.getByRole("row").count()).toBe(27);
        await page.getByRole("button", { name: "Switch them to main" }).waitFor();
        expect(await page.locator('[data-slot="record-row"], [data-spent-account]').count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("Labels (#1058, #1059)", () => {
    const LABELS = ofProject("/labels");
    const foldOf = (page: Page, title: string): Locator => page.locator('[data-slot="fold"]').filter({ has: page.getByRole("button", { name: new RegExp(`^${title}`) }) });
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();

    async function openLabels(viewport: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${LABELS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, viewport.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    it.each(SCREENS)("opens on the missing labels, with the rest folded, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        const rows = rowsIn(page);
        expect(await rows.count()).toBe(4);
        const texts = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        expect(texts).toEqual(["bo-blocked Needed by bo", "bo-done Needed by bo", "inconclusive Needed by veri", "migration-applied Needed by ada, bo and 16 more"]);
        // In sight, so over the button that is always there.
        const last = (await rows.last().boundingBox())!;
        expect(last.y + last.height).toBeLessThanOrEqual((await page.locator("[data-action-bar]").boundingBox())!.y);
        const folds = page.locator('[data-slot="fold"]');
        expect(await folds.getByRole("button").evaluateAll((all) => all.map((one) => one.getAttribute("aria-expanded")))).toEqual(["false", "false", "false"]);
        expect(await words(folds.nth(0))).toMatch(/^Could not be read 1 .*cannot work out/);
        expect(await words(folds.nth(1))).toBe("On the repository 83 Needed by the loops");
        expect(await words(folds.nth(2))).toBe("Other labels 9 Needed by no loop");
      });
    });

    it.each(SCREENS)("has no fault with every fold open, 10 rows in each until the rest is asked for, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        for (const title of ["Could not be read", "On the repository", "Other labels"]) await foldOf(page, title).getByRole("button").first().tap();
        const present = foldOf(page, "On the repository");
        await expect.poll(() => rowsIn(present).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        expect(await rowsIn(foldOf(page, "Other labels")).count()).toBe(9);
        await present.getByRole("button", { name: "Show all 83" }).tap();
        await expect.poll(() => rowsIn(present).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(83);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    /** Keeps what is copied in `__copied`, until `__refuse` is set. */
    async function clipboardOf(page: Page): Promise<void> {
      await page.evaluate(() => {
        const seen = window as Window & { __copied?: string[]; __refuse?: boolean };
        seen.__copied = [];
        const writeText = async (text: string) => {
          if (seen.__refuse) throw new Error("NotAllowedError");
          seen.__copied!.push(text);
        };
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      });
    }

    const headOf = async (page: Page): Promise<string[]> => {
      const title = page.locator("[data-page-body] h2").first();
      return [(await title.innerText()).trim(), await words(title.locator("xpath=following-sibling::p"))];
    };
    const showCommands = (page: Page): Locator => page.locator("[data-action-bar]").getByRole("button", { name: "Show the 4 create commands" });

    it.each(SCREENS)("answers in its first two lines, and keeps the fix over the bottom bar and off the last row, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        expect(await headOf(page)).toEqual(["4 labels missing", "19 loops cannot start"]);
        const refresh = await boxOf(page.getByRole("button", { name: "Refresh" }));
        expect([refresh.width, refresh.height]).toEqual([44, 44]);
        const [button, places] = [await boxOf(showCommands(page)), await boxOf(barOf(page))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.y + button.height).toBeLessThanOrEqual(places.y);
        await foldOf(page, "Other labels").getByRole("button").first().tap();
        await rowsIn(foldOf(page, "Other labels")).last().waitFor();
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await settled(page, screen.width);
        const last = await boxOf(rowsIn(page).last());
        expect(last.y + last.height).toBeLessThanOrEqual((await boxOf(page.locator("[data-action-bar]"))).y);
      });
    });

    it("copies every create command at once, a line each in the order of the rows, and leaves them to select when it may not", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await clipboardOf(page);
        const names = await rowsIn(page).locator(".font-mono").allInnerTexts();
        await showCommands(page).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.getByText("Create 4 missing labels").waitFor();
        await sheet.getByText("Run these where you are signed in to GitHub, then refresh.").waitFor();
        await still(page);
        const commands = await sheet.locator("code").allInnerTexts();
        expect(commands.map((command) => command.replace(/^gh label create (\S+) --repo \S+$/, "$1"))).toEqual(names);
        const copy = sheet.getByRole("button", { name: "Copy all" });
        expect((await boxOf(copy)).height).toBeGreaterThanOrEqual(44);
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([commands.join("\n")]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
        // What a person's own selection gives: the same lines.
        const selected = await sheet.locator("code").first().evaluate((code) => {
          getSelection()!.selectAllChildren(code.parentElement!);
          return getSelection()!.toString();
        });
        expect(selected.split("\n").filter((line) => line !== "")).toEqual(commands);
      });
    });

    it("takes the button and its open sheet away once no label is missing", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await showCommands(page).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await readsAs(page, "fixed");
        await sheet.waitFor({ state: "detached" });
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        // One loop's labels are still unread in this project.
        expect(await headOf(page)).toEqual(["No missing label found", "The check is not complete"]);
      });
    });

    it("keeps the labels when a later read fails, with one line that opens the reason", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await readsAs(page, "failed");
        const line = page.getByRole("button", { name: "Last refresh failed. These are the labels from before." });
        await line.waitFor();
        expect((await boxOf(line)).height).toBeGreaterThanOrEqual(44);
        expect(await page.locator("[data-old-data]").count()).toBe(0);
        expect(await rowsIn(page).count()).toBe(4);
        const why = page.getByText("the host is away");
        expect(await why.count()).toBe(0);
        await line.tap();
        await why.waitFor();
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it("draws placeholders and no button while it loads, then Try again when the first read fails", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/reconciliation")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.evaluate(() => {
          const answered = window.fetch;
          const seen = window as Window & { __fail?: () => void; __mend?: () => void };
          const held = new Promise<Response>((give) => {
            seen.__fail = () => give(Response.json({ message: "the host is away" }, { status: 500 }));
          });
          seen.__mend = () => void (window.fetch = answered);
          window.fetch = ((...asked: Parameters<typeof window.fetch>) => {
            const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
            return new URL(url, location.href).pathname.endsWith("/labels") ? held.then((response) => response.clone()) : answered(...asked);
          }) as typeof window.fetch;
        });
        await page.locator("[data-phone-dock]").getByRole("button", { name: /^More/ }).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: "Labels", exact: true }).tap();
        const refresh = page.getByRole("button", { name: "Refresh" });
        await refresh.waitFor();
        expect(await refresh.isDisabled()).toBe(true);
        expect(await page.locator('[data-page-body] [data-slot="skeleton"]').count()).toBeGreaterThanOrEqual(7);
        for (const none of ['[data-action-bar]', '[data-slot="fold"]']) expect(await page.locator(none).count(), none).toBe(0);
        await page.evaluate(() => (window as Window & { __fail?: () => void }).__fail!());
        const again = page.getByRole("button", { name: "Try again" });
        await page.getByText(/^The labels could not be read \(.*the host is away/).waitFor();
        expect((await boxOf(again)).height).toBeGreaterThanOrEqual(44);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        await page.evaluate(() => (window as Window & { __mend?: () => void }).__mend!());
        await again.tap();
        await page.getByText("19 loops cannot start").waitFor();
      } finally {
        await context.close();
      }
    });

    it("opens a missing label with its loops by role, and copies exactly its command", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await clipboardOf(page);
        await rowsIn(page).filter({ hasText: "migration-applied" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await still(page);
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["State", "What it stops", "Needed by", "Create command"]);
        expect(await words(sheet.locator("dd").nth(0))).toBe("Missing from the repository");
        expect(await words(sheet.locator("dd").nth(1))).toBe("ada, bo and 16 more cannot start");
        const roles = await sheet.locator("dd").nth(2).locator("li").allInnerTexts();
        const named = roles.flatMap((role) => role.replace(/^[^:]+:/, "").split(",").map((loop) => loop.trim()));
        expect(new Set(named).size).toBe(18);
        expect(roles[0]).toMatch(/^coder: ada, bo, /);
        const command = await sheet.locator("code").innerText();
        expect(command).toMatch(/^gh label create migration-applied --repo \S+$/);
        const copy = sheet.getByRole("button", { name: "Copy command" });
        expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        // "Copied" goes by itself, so the wait is on before the tap.
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([command]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
      });
    });

    it("opens a label no loop needs, whole, with its issues on GitHub", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await foldOf(page, "Other labels").getByRole("button").first().tap();
        await rowsIn(page).filter({ hasText: "customer-reported" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await still(page);
        const text = await words(sheet);
        for (const part of ["customer-reported-and-waiting-on-a-reply-from-support", "On the repository", "even when the answer is that nothing has changed yet", "No loop needs this label"]) expect(text).toContain(part);
        const link = sheet.getByRole("link", { name: "Open on GitHub" });
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await link.getAttribute("href")).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\?q=label%3A%22customer-reported-and-waiting-on-a-reply-from-support%22$/);
      });
    });

    /** From here on every read of the labels is `how` it says. */
    async function readsAs(page: Page, how: "created" | "deleted" | "unread" | "fixed" | "failed"): Promise<void> {
      await page.evaluate((change) => {
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
          if (!new URL(url, location.href).pathname.endsWith("/labels")) return response;
          if (change === "failed") return Response.json({ message: "the host is away" }, { status: 500 });
          const body = await response.json();
          type Label = { name: string; usedBy: unknown[]; onRepo: boolean | null };
          const labels = body.labels as Label[];
          if (change === "deleted") body.labels = labels.filter(({ name }) => name !== "migration-applied");
          if (change === "created") body.labels = labels.map((label) => (label.name === "migration-applied" ? { ...label, onRepo: true } : label));
          if (change === "fixed") body.labels = labels.map((label) => ({ ...label, onRepo: true }));
          if (change === "unread") body.labels = labels.filter(({ usedBy }) => usedBy.length > 0).map((label) => ({ ...label, onRepo: null, color: null, description: null }));
          return Response.json(body);
        }) as typeof window.fetch;
      }, how);
      // Under an open sheet the button takes no tap.
      await page.getByRole("button", { name: "Refresh", includeHidden: true }).evaluate((button: HTMLElement) => button.click());
    }

    it("keeps an open sheet with the latest read, and closes it with its label", async () => {
      await openLabels(SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        await rowsIn(page).filter({ hasText: "migration-applied" }).tap();
        await sheet.waitFor();
        await readsAs(page, "created");
        await sheet.getByRole("link", { name: "Open on GitHub" }).waitFor();
        expect(await words(sheet)).toContain("On the repository");
        await readsAs(page, "deleted");
        await sheet.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(LABELS);
      });
    });

    it("calls no label missing or present when the repository could not be read", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await readsAs(page, "unread");
        const unchecked = foldOf(page, "Not checked");
        await unchecked.waitFor();
        expect(await words(unchecked)).toBe("Not checked 87 Needed by the loops");
        expect(await headOf(page)).toEqual(["Labels not checked", "The repository's labels could not be read"]);
        expect(await foldOf(page, "On the repository").count()).toBe(0);
        expect(await rowsIn(page).count()).toBe(0);
        await unchecked.getByRole("button").first().tap();
        await rowsIn(page).first().tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        expect(await words(sheet.locator("dd").first())).toBe("Not checked");
      });
    });

    it("leaves a desktop as it was: both cards, every label, and no phone piece", async () => {
      await openLabels({ width: 1280, height: 900 }, async (page) => {
        expect(await page.locator('[data-slot="card"] li').count()).toBe(96);
        expect(await page.getByText("Other labels on the repository, needed by no loop").isVisible()).toBe(true);
        for (const piece of ["fold", "record-row"]) expect(await page.locator(`[data-slot="${piece}"]`).count()).toBe(0);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        expect(await page.getByText("loops cannot start").count()).toBe(0);
      });
    });
  });

  describe("the way around Settings (#1038)", () => {
    const GATES = ofProject("/settings/gates");
    const DANGER = ofProject("/settings/danger");
    /** What the top line of each section says of its changes. */
    const WORDS: Readonly<Record<string, string>> = {
      general: "Changes open a PR",
      gates: "Changes open a PR",
      worktrees: "Changes open a PR",
      agents: "Saved on this machine",
      connectors: "Saved on this machine",
      prompts: "Read only",
      danger: "Saved on this machine",
    };
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const rowTo = (page: Page, path: string): Locator => sheetOf(page).locator(`a[href="${path}"]`);
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const topLine = (page: Page): Locator => page.locator("[data-settings-top-line]");
    const question = (page: Page): Locator => page.getByRole("dialog", { name: "Leave without sending your changes?" });
    const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    /** Opens the sheet from the title, and waits until it stands still. */
    async function openSections(page: Page): Promise<void> {
      await settingsTitle(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    /** Waits for the section at `path` with no sheet over it, and none that comes after. */
    async function isAt(page: Page, path: string, title: string): Promise<void> {
      await page.waitForURL(`**${path}`);
      await settingsTitle(page).locator("[data-frame-title]", { hasText: title }).waitFor();
      await sheetOf(page).waitFor({ state: "detached" });
      await drawn(page);
      expect(await sheetOf(page).count(), path).toBe(0);
      expect(await settingsTitle(page).getAttribute("aria-expanded"), path).toBe("false");
    }

    /** Runs `check` on `path`, on a phone whose factory stands still; `before` adds to the page before it loads. */
    async function onStill(path: string, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await before?.(page);
        await open(page, path);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await check(page);
      } finally {
        await context.close();
      }
    }

    it("is two taps from every section to another, and one Back returns", async () => {
      await onStill(GATES, async (page) => {
        for (const [at, { id, title }] of PROJECT_SECTIONS.entries()) {
          const from = ofProject(`/settings/${id}`);
          const next = PROJECT_SECTIONS[(at + 1) % PROJECT_SECTIONS.length]!;
          await open(page, from);
          await settingsTitle(page).tap();
          await rowTo(page, ofProject(`/settings/${next.id}`)).tap();
          await isAt(page, ofProject(`/settings/${next.id}`), next.title);
          await page.evaluate(() => history.back());
          await isAt(page, from, title);
        }
      });
    });

    it("opens the same section of another project, and one Back returns from there too", async () => {
      await onStill(GATES, async (page) => {
        await openSections(page);
        await sheetOf(page).getByRole("button", { name: "Another project" }).tap();
        const others = sheetOf(page).getByRole("list", { name: "Projects" });
        await others.waitFor();
        expect(await others.locator(`a[href="${GATES}"]`).count()).toBe(0);
        for (const row of await others.getByRole("link").all()) {
          expect(await row.getAttribute("href")).toMatch(/^\/p\/[^/]+\/settings\/gates$/);
          expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        }
        await rowTo(page, "/p/storefront/settings/gates").tap();
        await isAt(page, "/p/storefront/settings/gates", "Gates");
        await page.evaluate(() => history.back());
        await isAt(page, GATES, "Gates");
      });
    });

    it("shows the seven sections at once, each a thumb high, with the current one marked", async () => {
      await onStill(GATES, async (page) => {
        expect((await boxOf(settingsTitle(page))).height).toBeGreaterThanOrEqual(44);
        await openSections(page);
        const own = sheetOf(page).getByRole("region").first();
        const rows = await own.getByRole("link").evaluateAll((links) =>
          links.map((link) => {
            const box = link.getBoundingClientRect();
            // The box that scrolls, not the sheet: its title is over what is scrolled away.
            const around = link.closest("[data-scroll-restoration-id]")!.getBoundingClientRect();
            return {
              title: link.textContent,
              current: link.getAttribute("aria-current"),
              high: box.height >= 44,
              inside: box.top >= around.top && box.bottom <= Math.min(around.bottom, window.innerHeight),
            };
          }),
        );
        expect(rows).toEqual(PROJECT_SECTIONS.map(({ id, title }) => ({ title, current: id === "gates" ? "page" : null, high: true, inside: true })));
        expect(await sheetOf(page).locator("[aria-current]").count()).toBe(1);
      });
    });

    it("lists the Factory's four first on a Factory page", async () => {
      await onStill("/settings/accounts", async (page) => {
        await openSections(page);
        const [first, second] = [sheetOf(page).getByRole("region").nth(0), sheetOf(page).getByRole("region").nth(1)];
        expect(await first.getByRole("link").allTextContents()).toEqual(FACTORY_SECTIONS.map(({ title }) => title));
        expect(await second.getByRole("link").allTextContents()).toEqual(PROJECT_SECTIONS.map(({ title }) => title));
        expect(await sheetOf(page).locator('[aria-current="page"]').allTextContents()).toEqual(["Claude accounts"]);
      });
    });

    it("counts an unsent edit beside its section, and keeps it on the way to General and back", async () => {
      await onStill(GATES, async (page) => {
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await saveBar(page).getByText("1 change").waitFor();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          // The reason the repository cannot be changed now, in one line.
          expect((await boxOf(topLine(page).locator("[data-held]"))).height, `at ${screen.width}px`).toBeLessThan(20);
        }
        await openSections(page);
        expect(await rowTo(page, GATES).textContent()).toBe("Gates1 unsent");
        expect(await sheetOf(page).getByText("unsent").count()).toBe(1);
        await rowTo(page, ofProject("/settings/general")).tap();
        await isAt(page, ofProject("/settings/general"), "General");
        await saveBar(page).getByText("1 change").waitFor();
        await toSettings(page, GATES);
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();
        expect(await page.getByRole("button", { name: "Add gate lint-css" }).count()).toBe(0);
      });
    });

    it.each([
      { where: "a Factory page", to: "/settings/accounts", title: "Claude accounts", more: false },
      { where: "another project", to: "/p/storefront/settings/gates", title: "Gates", more: true },
    ])("asks before a move to $where loses an unsent edit", async ({ to, title, more }) => {
      await onStill(GATES, async (page) => {
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await saveBar(page).getByText("1 change").waitFor();
        const pick = async (): Promise<void> => {
          await openSections(page);
          if (more) await sheetOf(page).getByRole("button", { name: "Another project" }).tap();
          await rowTo(page, to).tap();
          await question(page).waitFor();
        };
        await pick();
        await question(page).getByRole("button", { name: "Stay" }).tap();
        await question(page).waitFor({ state: "detached" });
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();

        await pick();
        // Back is a Stay too: the question goes with the sheet under it.
        await page.evaluate(() => history.back());
        await question(page).waitFor({ state: "detached" });
        if (more) await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();

        await pick();
        await question(page).getByRole("link", { name: "Leave" }).tap();
        await isAt(page, to, title);
        await page.evaluate(() => history.back());
        await isAt(page, GATES, "Gates");
        await page.getByRole("button", { name: "Add gate lint-css" }).waitFor();
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("cuts a long project name in the title, and never the section", async () => {
      const name = "The storefront of the northern warehouses and their returns desk";
      const renamed = (page: Page): Promise<unknown> =>
        page.addInitScript(
          ({ id, name }) => {
            let inner = window.fetch;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const answered = await inner(input, init);
              if (new URL(input instanceof Request ? input.url : input, location.href).pathname !== "/api/projects") return answered;
              const read = (await answered.json()) as { projects: { id: string }[] };
              return Response.json({ ...read, projects: read.projects.map((project) => (project.id === id ? { ...project, name } : project)) });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => { inner = next; } });
          },
          { id: SHOWCASE_ID, name },
        );
      await onStill(
        DANGER,
        async (page) => {
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settingsTitle(page).getByText(name).waitFor();
            await settled(page, screen.width);
            const [scope, section] = await settingsTitle(page)
              .locator(":scope > span")
              .evaluateAll((parts) => [parts[0]!, parts.at(-1)!].map((part) => ({ text: part.textContent, cut: part.scrollWidth > part.clientWidth && getComputedStyle(part).overflow === "hidden" })));
            expect(scope, `at ${screen.width}px`).toEqual({ text: name, cut: true });
            expect(section, `at ${screen.width}px`).toEqual({ text: "Danger zone", cut: false });
            const { x, width } = await boxOf(settingsTitle(page).locator("[data-frame-title]"));
            expect(x + width).toBeLessThanOrEqual(screen.width);
            expect(await page.evaluate(auditPage)).toEqual([]);
          }
        },
        async (page) => void (await renamed(page)),
      );
    });

    it("says in one line where a section's changes go, in place of its title and intro", async () => {
      await onStill(GATES, async (page) => {
        for (const { id, title } of PROJECT_SECTIONS) {
          await open(page, ofProject(`/settings/${id}`));
          await topLine(page).waitFor();
          expect((await boxOf(topLine(page))).height, id).toBe(44);
          await topLine(page).getByText(WORDS[id]!, { exact: true }).waitFor();
          // Only the sections of one repository let you choose it.
          expect(await topLine(page).locator("[data-repository-chooser]").count(), id).toBe(["general", "gates", "worktrees", "prompts"].includes(id) ? 1 : 0);
          // Still there for a screen reader, in a pixel.
          const heading = await boxOf(page.getByRole("heading", { level: 2, name: title, exact: true }));
          expect([heading.width, heading.height], id).toEqual([1, 1]);
          for (const prose of await page.locator("[data-page-body] [data-page-prose]").all()) expect(await prose.isVisible(), id).toBe(false);
        }
      });
    });

    it("removes a project only from the red button of a sheet, where a refusal stays on show", async () => {
      const posts = (page: Page): Promise<string[]> => page.evaluate(() => (window as Window & { __posts?: string[] }).__posts!);
      await onStill(
        DANGER,
        async (page) => {
          const opener = page.getByRole("button", { name: "Remove project", exact: true });
          const red = sheetOf(page).getByRole("button", { name: "Remove kitchen-sink", exact: true });
          const refusal = sheetOf(page).getByText(/It would unregister a project from the machine/);
          expect((await boxOf(opener)).height).toBeGreaterThanOrEqual(44);
          await opener.tap();
          await still(page);
          for (const button of [red, sheetOf(page).getByRole("button", { name: "Cancel" })]) expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44);
          await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
          expect(await posts(page)).not.toContain("/api/projects/remove");

          await opener.tap();
          await still(page);
          await red.tap();
          await refusal.waitFor();
          expect((await posts(page)).filter((path) => path === "/api/projects/remove")).toHaveLength(1);
          await drawn(page);
          expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
          expect(await red.isEnabled()).toBe(true);
          expect(new URL(page.url()).pathname).toBe(DANGER);

          // Closed, the answer is still on the page; opened again, the sheet starts afresh.
          await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
          await page.locator("[data-removal-answer]").getByText(/It would unregister a project from the machine/).waitFor();
          await opener.tap();
          await still(page);
          expect(await refusal.count()).toBe(0);
        },
        // The demo answers inside the page, so no request of the browser's shows a command.
        (page) =>
          page.addInitScript(() => {
            const sent: string[] = [];
            (window as Window & { __posts?: string[] }).__posts = sent;
            let inner = window.fetch;
            const wrapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const method = init?.method ?? (input instanceof Request ? input.method : "GET");
              if (method === "POST") sent.push(new URL(input instanceof Request ? input.url : input, location.href).pathname);
              return inner(input, init);
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => { inner = next; } });
          }),
      );
    });

    it("stays in the sidebar on a desktop, with the page's title and the Danger zone's card", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, GATES);
        const sidebar = page.locator('[data-slot="sidebar"]');
        for (const { id } of PROJECT_SECTIONS) await sidebar.locator(`[data-slot="sidebar-menu-sub-button"][href="${ofProject(`/settings/${id}`)}"]`).waitFor();
        for (const { id } of FACTORY_SECTIONS) await sidebar.locator(`a[href="/settings/${id}"]`).waitFor();
        expect(await page.locator("[data-frame-header] h1").textContent()).toMatch(/^Settings\/.+\/Gates$/);
        expect(await settingsTitle(page).count()).toBe(0);
        expect((await boxOf(page.getByRole("heading", { level: 2, name: "Gates", exact: true }))).height).toBeGreaterThan(20);
        expect(await topLine(page).count()).toBe(0);

        await open(page, DANGER);
        await page.getByRole("group", { name: "Remove project" }).getByRole("button", { name: "Remove project…" }).waitFor();
        expect(await topLine(page).count()).toBe(0);
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("a project's settings changes (#1039)", () => {
    const GATES = ofProject("/settings/gates");
    const DRAFT_SECTIONS = ["general", "gates", "worktrees"] as const;
    const row = (page: Page): Locator => page.getByRole("button", { name: /wait for a restart|waits for a restart|settings PRs are open/ });
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const review = (page: Page): Locator => saveBar(page).getByRole("button", { name: "Review and open PR" });
    const withoutBanner = (page: Page): Promise<unknown> =>
      page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });

    async function openReview(page: Page): Promise<void> {
      await page.getByRole("button", { name: "Add gate lint-css" }).tap();
      await review(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    it("say what waits in one amber row on each of the three sections", async () => {
      for (const section of DRAFT_SECTIONS) {
        await onEachScreen(ofProject(`/settings/${section}`), async (page, width) => {
          await row(page).waitFor();
          expect(await row(page).innerText(), section).toMatch(/^2 merged changes wait for a restart\s+2 more open$/);
          expect((await boxOf(row(page))).height, `${section} at ${width}px`).toBeLessThanOrEqual(64);
          expect(await page.getByRole("list", { name: "Settings PRs" }).count()).toBe(0);
        });
      }
    });

    it("list all four, merged first, and Done takes one off the sheet and the row", async () => {
      await onStill(GATES, async (page) => {
        await row(page).tap();
        await still(page);
        const links = sheetOf(page).getByRole("list", { name: "Settings PRs" }).getByRole("listitem");
        const states = async (): Promise<string[]> => (await links.allInnerTexts()).map((text) => /Merged|Open/.exec(text)![0]);
        expect(await states()).toEqual(["Merged", "Merged", "Open", "Open"]);
        for (const link of await links.getByRole("link").all()) expect(await link.getAttribute("href")).toMatch(/\/pull\/\d+$/);

        const done = sheetOf(page).getByRole("button", { name: "Done" });
        expect((await boxOf(done.first())).height).toBeGreaterThanOrEqual(44);
        await done.first().tap();
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="Settings PRs"] > li').length === 3);
        expect(await states()).toEqual(["Merged", "Open", "Open"]);
        // The last merged one takes the restart with it, and the row stops being amber.
        await done.first().tap();
        await done.first().waitFor({ state: "detached" });
        expect(await sheetOf(page).getByRole("button", { name: /^Restart/ }).count()).toBe(0);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(await row(page).innerText()).toMatch(/^2 settings PRs are open\s+They apply once merged and the loops restart$/);
        expect(await row(page).getAttribute("class")).not.toContain("status-warn");
      });
    });

    it("restart every loop from one button that names them first, and keep the answers when the sheet closes", async () => {
      await onStill(GATES, async (page) => {
        await row(page).tap();
        await still(page);
        const restart = sheetOf(page).getByRole("button", { name: /^Restart \d+ loops$/ });
        const count = Number(/\d+/.exec(await restart.innerText())![0]);
        await restart.tap();
        const asked = await sheetOf(page).getByText(/^Restart .*\? Each stops/).innerText();
        const names = asked.slice("Restart ".length, asked.indexOf("?")).split(", ");
        expect(names).toHaveLength(count);
        await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
        expect(await page.getByRole("list", { name: "Restart results" }).count()).toBe(0);

        // A double tap must not confirm what nobody has read.
        await twice(page, restart);
        await restart.waitFor();
        expect(await page.getByRole("list", { name: "Restart results" }).count()).toBe(0);

        await restart.tap();
        await sheetOf(page).getByRole("button", { name: "Confirm restart" }).tap();
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await row(page).tap();
        await page.waitForFunction((all) => document.querySelectorAll('[aria-label="Restart results"] > li').length === all, count);
        const answers = await page.getByRole("list", { name: "Restart results" }).getByRole("listitem").allInnerTexts();
        expect(answers.map((answer) => answer.split(":")[0])).toEqual(names);
      });
    });

    it("count in one row above the bottom bar, which goes while a sheet is open", async () => {
      await onEachScreen(GATES, async (page, width) => {
        await withoutBanner(page);
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await review(page).waitFor();
        await settled(page, width);
        expect(await saveBar(page).innerText()).toMatch(/^1 change\s+Review and open PR$/);
        const [bar, button, places] = [await boxOf(page.locator("[data-action-bar]")), await boxOf(review(page)), await boxOf(barOf(page))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(bar.height).toBeLessThanOrEqual(64);
        expect(bar.y + bar.height).toBeLessThanOrEqual(places.y + 1);

        // Every field of the page, scrolled to the foot of the screen, stands clear of the bar.
        const covered = await page.evaluate(() => {
          const top = document.querySelector("[data-action-bar]")!.getBoundingClientRect().top;
          return [...document.querySelectorAll<HTMLElement>("[data-draft-fields] input")].flatMap((field) => {
            field.scrollIntoView({ block: "end", behavior: "instant" });
            return field.getBoundingClientRect().bottom > top + 1 ? [field.id || field.getAttribute("aria-label")] : [];
          });
        });
        expect(covered).toEqual([]);

        await page.evaluate(() => window.scrollTo(0, 0));
        await row(page).tap();
        await sheetOf(page).waitFor();
        await saveBar(page).waitFor({ state: "detached" });
        await still(page);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await review(page).waitFor();
      });
    });

    it("lead to the first problem, also from another section", async () => {
      await onStill(GATES, async (page) => {
        await withoutBanner(page);
        const command = page.locator('[data-draft-fields] input[aria-label*="ommand"]').first();
        await command.fill("");
        const fix = saveBar(page).getByRole("button", { name: "Fix 1 problem" });
        await fix.waitFor();
        expect(await review(page).isDisabled()).toBe(true);
        expect((await boxOf(fix)).height).toBeGreaterThanOrEqual(44);
        const atProblem = (): Promise<unknown> =>
          page.waitForFunction(() => {
            const field = document.activeElement;
            if (field?.getAttribute("aria-invalid") !== "true") return false;
            const { top, bottom } = field.getBoundingClientRect();
            return top >= 56 && bottom <= document.querySelector("[data-action-bar]")!.getBoundingClientRect().top;
          });
        await page.evaluate(() => {
          (document.activeElement as HTMLElement).blur();
          window.scrollTo(0, document.body.scrollHeight);
        });
        await fix.tap();
        await atProblem();

        await toSettings(page, ofProject("/settings/general"));
        await fix.tap();
        await page.waitForURL(`**${GATES}`);
        await atProblem();
      });
    });

    it("are reviewed in a sheet, where a refused proposal keeps them and says why", async () => {
      await onStill(GATES, async (page) => {
        await openReview(page);
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        await sheetOf(page).getByRole("button", { name: "Open PR against main" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await saveBar(page).getByText(/^Not proposed:/).waitFor();
        expect(await review(page).count()).toBe(0);
        await saveBar(page).getByRole("button", { name: "Dismiss" }).tap();
        await review(page).waitFor();
        expect(await saveBar(page).innerText()).toContain("1 change");
      });
    });

    it("are discarded only after a question, and the phone's Back keeps them", async () => {
      await onStill(GATES, async (page) => {
        await openReview(page);
        await page.evaluate(() => history.back());
        await sheetOf(page).waitFor({ state: "detached" });
        await review(page).tap();
        await still(page);
        const discard = sheetOf(page).getByRole("button", { name: "Discard all" });
        await discard.tap();
        await sheetOf(page).getByText("Discard 1 change? It was not sent.").waitFor();
        await sheetOf(page).getByRole("button", { name: "Keep them" }).tap();
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        // The second of a double tap must not answer the question.
        await twice(page, discard);
        expect(await sheetOf(page).innerText()).toContain("lint-css");
        if ((await sheetOf(page).getByRole("button", { name: "Keep them" }).count()) === 0) await discard.tap();
        await discard.tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Add gate lint-css" }).waitFor();
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("can be discarded while a problem keeps them from being sent, in the same one row", async () => {
      await onEachScreen(GATES, async (page) => {
        await page.locator('[data-draft-fields] input[aria-label*="ommand"]').first().fill("");
        const bin = saveBar(page).getByRole("button", { name: "Discard changes" });
        await bin.waitFor();
        expect((await boxOf(page.locator("[data-action-bar]"))).height).toBeLessThanOrEqual(64);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await bin.tap();
        await still(page);
        expect(await sheetOf(page).getByRole("button", { name: "Open PR against main" }).isDisabled()).toBe(true);
        await sheetOf(page).getByRole("button", { name: "Discard all" }).tap();
        await sheetOf(page).getByRole("button", { name: "Discard all" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("keep the cards, the bar and the dialog on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        for (const section of DRAFT_SECTIONS) {
          await page.goto(`${demo!.origin}${ofProject(`/settings/${section}`)}`, { timeout: RENDER_TIMEOUT_MS });
          expect(await rendered(page)).toBe(true);
          const cards = page.getByRole("list", { name: "Settings PRs" }).locator("> li");
          await cards.first().waitFor();
          expect(await cards.count(), section).toBe(4);
          expect(await row(page).count(), section).toBe(0);
        }
        await page.goto(`${demo!.origin}${GATES}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("button", { name: "Add gate lint-css" }).click();
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        await saveBar(page).getByRole("button", { name: "Discard" }).waitFor();
        await review(page).click();
        await page.getByRole("dialog", { name: "Open one config PR" }).waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    /** Two taps on the one spot, the second on whatever the first put there. */
    async function twice(page: Page, button: Locator): Promise<void> {
      const { x, y, width, height } = await boxOf(button);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await drawn(page);
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await drawn(page);
    }

    /** Runs `check` on `path`, on a phone whose factory stands still. */
    async function onStill(path: string, check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, path);
        await check(page);
      } finally {
        await context.close();
      }
    }
  });

  describe("Reconciliation (#1067)", () => {
    const LEFTOVERS = ofProject("/reconciliation");
    type Answer = "as it is" | "hangs" | "fails" | "none" | "seven prunable" | "one" | "none in settings" | "in another repository" | "in two repositories";
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const groupOf = (page: Page, state: string): Locator => page.getByRole("region", { name: new RegExp(`^${state}`, "i") });
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const actionBar = (page: Page): Locator => page.locator("[data-action-bar]");
    const SETTINGS = ofProject("/settings/worktrees");
    const cleanUpPanel = (page: Page): Locator => page.getByRole("region", { name: "Clean up worktrees" });

    /** On Worktrees settings with the panel's top in sight, between the header and what is at the foot, and still unconfirmed. */
    async function landsOnCleanUp(page: Page): Promise<void> {
      await cleanUpPanel(page).waitFor();
      expect(new URL(page.url()).pathname).toBe(SETTINGS);
      await page.waitForFunction(() => {
        const panel = document.querySelector('[aria-label="Clean up worktrees"]')?.getBoundingClientRect();
        const header = document.querySelector("[data-frame-header]")!.getBoundingClientRect();
        const dock = document.querySelector("[data-phone-dock]")!.getBoundingClientRect();
        return panel !== undefined && panel.top >= header.bottom && panel.top <= header.bottom + 24 && panel.top + 44 < dock.top;
      });
      expect(await cleanUpPanel(page).getByRole("button", { name: "Clean up…" }).count()).toBe(1);
      expect(await cleanUpPanel(page).getByRole("button", { name: /^Prune/ }).count()).toBe(0);
    }

    /** Back on the page it came from, with every leftover still there. */
    async function backToLeftovers(page: Page): Promise<void> {
      await page.goBack();
      await page.getByText("4 leftovers, none is a roster loop", { exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe(LEFTOVERS);
    }

    /** The page with its read answered as `answer` says; `answerNow` changes it for the polls that follow. */
    async function openLeftovers(viewport: { width: number; height: number }, answer: Answer, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript((first) => {
          const seen = window as Window & { __answer?: string };
          seen.__answer = first;
          // The demo puts its own `fetch` in place as it starts, so this one wraps whatever is there.
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const how = seen.__answer;
            const elsewhere = how === "in another repository" || how === "in two repositories";
            if ((how === "none in settings" || elsewhere) && pathname.endsWith("/settings")) {
              const { searchParams } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (searchParams.get("repo") === "docs") performance.mark("looked-in-docs");
              const answer = await inner(input, init);
              // The demo has no checkout of `docs`, so that one cannot be read.
              if (!answer.ok) return answer;
              const view = (await answer.json()) as { worktrees: { reconciliation: string | null }[] };
              // `/loops` lists tmp-bisect; here it is an entry of `web`, beside one of the first repository's own.
              const worktrees = view.worktrees.filter(({ reconciliation }) => how === "in two repositories" || reconciliation !== "prunable");
              if (elsewhere && searchParams.get("repo") === "web") {
                worktrees.push({ path: `/home/demo/worktrees/${how === "in two repositories" ? "kitchen-sink/tmp-bisect" : "web/gone-loop"}`, branch: null, main: false, loop: null, use: "unowned", reconciliation: "prunable" } as (typeof worktrees)[number]);
              }
              return Response.json({ ...view, worktrees });
            }
            if (how === "as it is" || how === "none in settings" || elsewhere || !pathname.endsWith("/loops")) return inner(input, init);
            if (how === "hangs") return new Promise<Response>(() => {});
            if (how === "fails") return Response.json({ message: "the host is away" }, { status: 500 });
            const data = (await (await inner(input, init)).json()) as object;
            const prunable = how === "none" ? [] : Array.from({ length: how === "one" ? 1 : 7 }, (_, at) => `/home/demo/worktrees/old-${at + 1}`);
            return Response.json({ ...data, reconciliation: { orphaned: [], prunable }, unattributed: [] });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        }, answer);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${LEFTOVERS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await check(page);
      } finally {
        await context.close();
      }
    }

    const answerNow = (page: Page, answer: Answer): Promise<void> =>
      page.evaluate((next) => {
        (window as Window & { __answer?: string }).__answer = next;
      }, answer);

    it.each(SCREENS)("opens on every folder's name, in three groups that say what they are, at $width px", async (screen) => {
      await openLeftovers(screen, "as it is", async (page) => {
        await page.getByText("4 leftovers, none is a roster loop", { exact: true }).waitFor();
        await settled(page, screen.width);
        const groups = page.locator("[data-page-body] section");
        const texts = await Promise.all((await groups.all()).map(words));
        const parent = `/home/demo/worktrees/${SHOWCASE_ID}`;
        expect(texts.map((text) => text.toLowerCase())).toEqual([
          `orphaned 1 folder gone, git keeps the entry. nox-loop ${parent}`,
          `prunable 2 folder gone, safe to clean up. rex-loop ${parent} tmp-bisect ${parent}`,
          "unattributed 1 a record no roster loop owns. spike-loop record owned by zed",
        ]);
        // Whole and in sight: above the bars, and not cut at the end.
        const floor = (await boxOf(actionBar(page))).y;
        for (const title of await rowsIn(page).locator(".font-mono").all()) {
          const box = await boxOf(title);
          expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
          expect(box.y + box.height).toBeLessThanOrEqual(floor);
        }
        // The header has the title; the page draws no second one.
        expect(await page.locator("[data-page-body]").getByRole("heading", { name: "Reconciliation" }).count()).toBe(0);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it.each([
      { name: "nox-loop", state: "Orphaned", more: {}, todo: "Git does not offer to remove it" },
      { name: "tmp-bisect", state: "Prunable", more: {}, todo: "Clean up in Settings removes only Git's entry." },
      { name: "spike-loop", state: "Unattributed", more: { Record: "record owned by zed", "Loop status": "Stale" }, todo: "A copied or moved record" },
    ])("opens $name with its whole path and what to do", async ({ name, state, more, todo }) => {
      await openLeftovers(SCREENS[0], "as it is", async (page) => {
        await rowsIn(page).filter({ hasText: name }).tap();
        const sheet = sheetOf(page);
        await sheet.waitFor();
        await still(page);
        const labels = await sheet.locator("dt").allInnerTexts();
        const values = await Promise.all((await sheet.locator("dd").all()).map(words));
        expect(labels).toEqual(["State", "Path", ...(state === "Unattributed" ? ["Record", "Loop status"] : []), "What to do"]);
        const said = Object.fromEntries(labels.map((label, at) => [label, values[at]!]));
        expect(said).toMatchObject({ State: state, Path: `/home/demo/worktrees/${SHOWCASE_ID}/${name}`, ...more });
        expect(said["What to do"]).toContain(todo);
      });
    });

    it.each(SCREENS)("leads from the bar to the Clean up panel, and Back returns, at $width px", async (screen) => {
      await openLeftovers(screen, "as it is", async (page) => {
        const link = actionBar(page).getByRole("link", { name: "Clean up 2 in Settings", exact: true });
        const [bar, button, places] = [await boxOf(actionBar(page)), await boxOf(link), await boxOf(page.locator("[data-bottom-bar]"))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(bar.y + bar.height).toBeLessThanOrEqual(places.y + 1);
        await link.tap();
        await landsOnCleanUp(page);
        await backToLeftovers(page);
      });
    });

    it("leads from a prunable entry's sheet to the Clean up panel, and from no other's", async () => {
      await openLeftovers(SCREENS[1], "as it is", async (page) => {
        const link = sheetOf(page).getByRole("link", { name: "Clean up in Settings", exact: true });
        const copy = sheetOf(page).getByRole("button", { name: "Copy path" });
        for (const name of ["nox-loop", "spike-loop"]) {
          await rowsIn(page).filter({ hasText: name }).tap();
          await copy.waitFor();
          expect(await link.count(), name).toBe(0);
          await page.goBack();
          await sheetOf(page).waitFor({ state: "detached" });
        }
        await rowsIn(page).filter({ hasText: "rex-loop" }).tap();
        await copy.waitFor();
        await still(page);
        const [main, beside] = [await boxOf(link), await boxOf(copy)];
        expect(main.height).toBeGreaterThanOrEqual(44);
        expect(beside.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(main.y - beside.y)).toBeLessThanOrEqual(1);
        expect(main.width).toBeGreaterThan(beside.width);
        await link.tap();
        await landsOnCleanUp(page);
        await backToLeftovers(page);
      });
    });

    it("opens the settings page at its top when it has nothing to clean up", async () => {
      await openLeftovers(SCREENS[0], "none in settings", async (page) => {
        await actionBar(page).getByRole("link").tap();
        // Back on the first repository, after the others, one of which cannot be read.
        const chooser = page.locator("[data-repository-chooser]");
        await page.waitForFunction(() => performance.getEntriesByName("looked-in-docs").length > 0);
        await chooser.getByRole("button", { name: "api", pressed: true }).waitFor();
        await page.getByRole("heading", { name: "Worktrees on this machine" }).waitFor();
        // Two frames on: a jump would have been made by then.
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        expect(new URL(page.url()).pathname).toBe(SETTINGS);
        expect(await cleanUpPanel(page).count()).toBe(0);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
        expect(await page.locator("[data-page-body]").getByText("could not be read").count()).toBe(0);
      });
    });

    it("finds the panel in another repository of the project, and says which", async () => {
      await openLeftovers(SCREENS[0], "in another repository", async (page) => {
        await actionBar(page).getByRole("link").tap();
        await landsOnCleanUp(page);
        expect(await cleanUpPanel(page).innerText()).toContain("/home/demo/worktrees/web/gone-loop");
        await page.locator("[data-repository-chooser]").getByRole("button", { name: "web", pressed: true }).waitFor();
        await backToLeftovers(page);
      });
    });

    it("lands on the repository that lists the entry of the sheet, not on the first with something to clean up", async () => {
      await openLeftovers(SCREENS[0], "in two repositories", async (page) => {
        await rowsIn(page).filter({ hasText: "tmp-bisect" }).tap();
        await sheetOf(page).getByRole("link", { name: "Clean up in Settings", exact: true }).tap();
        await page.locator("[data-repository-chooser]").getByRole("button", { name: "web", pressed: true }).waitFor();
        await landsOnCleanUp(page);
        expect(await cleanUpPanel(page).innerText()).toContain("/tmp-bisect");
      });
    });

    it("copies the whole path, and says so when it cannot", async () => {
      await openLeftovers(SCREENS[0], "as it is", async (page) => {
        await page.evaluate(() => {
          const seen = window as Window & { __copied?: string[]; __refuse?: boolean };
          seen.__copied = [];
          const writeText = async (text: string) => {
            if (seen.__refuse) throw new Error("NotAllowedError");
            seen.__copied!.push(text);
          };
          Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
        });
        await rowsIn(page).filter({ hasText: "rex-loop" }).tap();
        const sheet = sheetOf(page);
        const copy = sheet.getByRole("button", { name: "Copy path" });
        await copy.waitFor();
        await still(page);
        expect((await boxOf(copy)).height).toBeGreaterThanOrEqual(44);
        // "Copied" goes by itself, so the wait is on before the tap.
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([`/home/demo/worktrees/${SHOWCASE_ID}/rex-loop`]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
      });
    });

    it("shows 5 rows of a long group until the rest is asked for", async () => {
      await openLeftovers(SCREENS[0], "seven prunable", async (page) => {
        const group = groupOf(page, "Prunable");
        await group.waitFor();
        expect(await page.locator("[data-page-body] section").count()).toBe(1);
        expect(await rowsIn(group).count()).toBe(5);
        await group.getByRole("button", { name: "Show all 7" }).tap();
        await expect.poll(() => rowsIn(group).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(7);
        // On a low screen the list is under the bar, and the last row still comes clear of the bar.
        await page.setViewportSize({ width: 390, height: 560 });
        await settled(page, 390);
        const bar = await boxOf(actionBar(page));
        const under = await boxOf(rowsIn(group).last());
        expect(under.y + under.height).toBeGreaterThan(bar.y);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const clear = await boxOf(rowsIn(group).last());
        expect(clear.y + clear.height).toBeLessThanOrEqual(bar.y);
      });
    });

    it("closes an open sheet when its entry goes, also when it was the last", async () => {
      await openLeftovers(SCREENS[0], "one", async (page) => {
        await page.getByText("1 leftover, not a roster loop", { exact: true }).waitFor();
        await rowsIn(page).tap();
        await sheetOf(page).waitFor();
        await answerNow(page, "none");
        await sheetOf(page).waitFor({ state: "detached" });
        await page.getByText("Nothing to reconcile: every checkout and record belongs to a loop.", { exact: true }).waitFor();
        expect(await page.locator("[data-page-body] section").count()).toBe(0);
        expect(await actionBar(page).count()).toBe(0);
        expect(new URL(page.url()).pathname).toBe(LEFTOVERS);
      });
    });

    it("draws placeholder rows while it loads, and never says there is nothing", async () => {
      await openLeftovers(SCREENS[0], "hangs", async (page) => {
        const body = page.locator("[data-page-body]");
        const loading = body.getByRole("status").filter({ has: page.locator('[data-slot="skeleton"]') });
        await loading.waitFor();
        expect(await loading.locator(".rounded-full.size-4").count()).toBe(3);
        expect(await body.innerText()).not.toMatch(/Nothing to reconcile|leftover/);
        expect(await actionBar(page).count()).toBe(0);
      });
    });

    it("shows the problem alone when the first read fails", async () => {
      await openLeftovers(SCREENS[0], "fails", async (page) => {
        const body = page.locator("[data-page-body]");
        await body.getByText("The loops could not be read", { exact: true }).waitFor();
        expect(await body.innerText()).not.toMatch(/Nothing to reconcile|leftover/);
        expect(await rowsIn(body).count()).toBe(0);
        expect(await actionBar(page).count()).toBe(0);
      });
    });

    it("leaves a desktop as it was: the table with whole paths, and no phone piece", async () => {
      await openLeftovers({ width: 1280, height: 900 }, "as it is", async (page) => {
        const rows = page.locator("[data-page-body] tbody tr");
        await rows.first().waitFor();
        expect(await rows.count()).toBe(4);
        // The gap before the reason is a margin.
        expect(await words(rows.last())).toBe(`Unattributed /home/demo/worktrees/${SHOWCASE_ID}/spike-loop(record owned by zed)`);
        expect(await page.getByRole("heading", { name: "Reconciliation", level: 2 }).isVisible()).toBe(true);
        expect(await page.getByText("Checkouts Git still lists that are gone or prunable").isVisible()).toBe(true);
        expect(await page.locator('[data-slot="record-row"]').count()).toBe(0);
        expect(await page.getByRole("link", { name: /^Clean up/ }).count()).toBe(0);
      });
    });
  });

  describe("Ownership (#1064, #1065)", () => {
    const OWNERSHIP = ofProject("/ownership");
    const foldOf = (page: Page, title: string): Locator => page.locator('[data-slot="fold"]').filter({ has: page.getByRole("button", { name: new RegExp(`^${title} `) }) });
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();

    async function openOwnership(viewport: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${OWNERSHIP}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, viewport.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    it.each(SCREENS)("opens on the contested ticket, with the lapsed and the healthy ones folded, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const rows = rowsIn(page);
        expect((await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
          "Export the monthly report as CSV #4101 · ada and nox",
          "Title unknown #4093 · veri, no claim found",
          "Let an admin rename a workspace #4111 · quin, claim not confirmed",
          "Title unknown #4131 · tria, no claim found",
        ]);
        expect(await rows.first().getByRole("img", { name: "contested", includeHidden: true }).count()).toBe(1);
        const folds = page.locator('[data-slot="fold"]');
        expect(await folds.locator("h2 button").evaluateAll((all) => all.map((one) => one.getAttribute("aria-expanded")))).toEqual(["true", "true", "false", "false"]);
        expect(await words(folds.nth(2))).toBe("Expired 3 No owner");
        expect(await words(folds.nth(3))).toMatch(/^Active 7 bo, cleo, dex \+4$/);
        expect(await page.locator("table").count()).toBe(0);
      });
    });

    it.each(SCREENS)("has no fault with every group open, 5 rows in one until the rest is asked for, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        for (const title of ["Expired", "Active"]) await foldOf(page, title).getByRole("button").first().tap();
        await expect.poll(() => rowsIn(foldOf(page, "Expired")).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        const active = foldOf(page, "Active");
        await expect.poll(() => rowsIn(active).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(5);
        await active.getByRole("button", { name: "Show all 7" }).tap();
        await expect.poll(() => rowsIn(active).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(7);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it("shows both claims of the contested ticket, and goes to each loop and to the ticket", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const sheet = sheetOf(page);
        const openSheet = async (): Promise<void> => {
          await rowsIn(page).first().tap();
          await sheet.waitFor();
          await still(page);
        };
        await openSheet();
        expect(await words(sheet)).toContain("More than one loop holds or works on this ticket. Open a loop to stop it.");
        const claims = sheet.locator("ul > li");
        expect(await claims.count()).toBe(2);
        expect(await claims.locator("dt").allInnerTexts()).toEqual(["Taken", "Expires", "Evidence", "Taken", "Expires", "Evidence"]);
        // ada holds a lease; nox only a label, which nobody can date.
        expect(await words(claims.nth(0))).toMatch(/^ada active Taken .*\d.* Expires .*\d.* Evidence leased · /i);
        expect(await words(claims.nth(1))).toMatch(/^nox unknown Taken unknown Expires unknown Evidence labeled$/i);
        const foot = sheet.locator("[data-sheet-foot] a");
        expect(await foot.allInnerTexts()).toEqual(["Open ada", "Open nox", "Open ticket"]);
        for (const button of await foot.all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        for (const loop of ["ada", "nox"]) {
          await sheet.getByRole("link", { name: `Open ${loop}` }).tap();
          await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject(`/loops/${loop}`));
          await sheet.waitFor({ state: "detached" });
          // Back is where the operator was: over the page, with the sheet open.
          await page.goBack();
          await sheet.waitFor();
          await still(page);
        }
        await sheet.getByRole("link", { name: "Open ticket" }).tap();
        await expect.poll(() => new URL(page.url()).searchParams.get("ticket"), { timeout: RENDER_TIMEOUT_MS }).toBe("4101");
      });
    });

    type Change = "settled" | "gone" | "renamed" | "clash" | "github down" | "nothing, github down";

    /** From here on every read is changed by `how`. */
    async function readsAs(page: Page, how: Change): Promise<void> {
      await page.evaluate((change) => {
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
          if (!new URL(url, location.href).pathname.endsWith("/loops")) return response;
          const body = await response.json();
          type Entry = { issue: number; title: string | null; status: string; owner: string | null };
          const issues = body.ownership.issues as Entry[];
          const withFields = (issue: number, fields: Partial<Entry>): Entry[] => issues.map((entry) => (entry.issue === issue ? { ...entry, ...fields } : entry));
          if (change === "gone") body.ownership.issues = issues.filter(({ issue }) => issue !== 4101);
          if (change === "settled") body.ownership.issues = withFields(4101, { status: "active", owner: "ada" });
          if (change === "renamed") body.ownership.issues = withFields(4111, { title: "A new title" });
          if (change === "clash") body.ownership.issues = withFields(4111, { status: "contested", owner: null });
          if (change === "nothing, github down") body.ownership.issues = [];
          if (change.endsWith("github down")) body.ownership.sources.github = "unavailable";
          return Response.json(body);
        }) as typeof window.fetch;
      }, how);
    }

    it("follows an open ticket through its groups, and keeps its last facts when it leaves the list", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const sheet = sheetOf(page);
        await rowsIn(page).first().tap();
        await sheet.waitFor();
        await readsAs(page, "settled");
        await sheet.getByText("One loop holds a claim that is still running.").waitFor();
        await readsAs(page, "gone");
        await sheet.getByText("No longer claimed or in flight.").waitFor();
        expect(await words(sheet)).toContain("Export the monthly report as CSV");
        expect(await sheet.locator("ul > li").count()).toBe(2);
      });
    });

    it.each(SCREENS)("counts the tickets by status, and a tap opens the group clear of the header, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const strip = page.getByRole("list", { name: "Tickets by status" });
        expect((await strip.locator("li").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual(["1 contested", "3 unknown", "3 expired", "7 active"]);
        await strip.getByRole("button", { name: "7 active" }).tap();
        const header = foldOf(page, "Active").getByRole("button").first();
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        // The heading was on the screen before the tap too, so its place alone would not show that the page went there.
        await expect.poll(() => header.evaluate((button) => button === document.activeElement && window.scrollY > 0), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        const box = (await header.boundingBox())!;
        const frame = (await page.locator("[data-frame-header]").boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(frame.y + frame.height);
        expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
      });
    });

    it("keeps Contested closed for the clash it had, and opens it for a new one", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const header = foldOf(page, "Contested").getByRole("button").first();
        await header.tap();
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("false");
        await readsAs(page, "renamed");
        await page.getByText("A new title").waitFor();
        expect(await header.getAttribute("aria-expanded")).toBe("false");
        // The session remembers it, also over a reload.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        await header.waitFor();
        expect(await header.getAttribute("aria-expanded")).toBe("false");
        await readsAs(page, "clash");
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        expect(await rowsIn(foldOf(page, "Contested")).count()).toBe(2);
      });
    });

    it.each(SCREENS)("says what it could not read, and never that nothing is contested then, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const calm = page.getByText("No contested tickets.");
        const unread = page.getByText("Could not read GitHub. Some claims show as unknown.");
        await readsAs(page, "settled");
        await calm.waitFor();
        await readsAs(page, "github down");
        await unread.waitFor();
        expect(await calm.count()).toBe(0);
        expect(await page.getByText("Unavailable:").count()).toBe(0);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await readsAs(page, "nothing, github down");
        await page.getByText("No tickets to show. This may be incomplete.").waitFor();
        expect(await unread.count()).toBe(1);
        expect(await calm.count()).toBe(0);
      });
    });

    it("draws four placeholder rows, and no table, while the first read is out", async () => {
      const context = await phone();
      try {
        // The demo puts its own `fetch` in place as it boots, so the hold is on whatever is put there.
        await context.addInitScript(() => {
          let real = window.fetch;
          const held = ((...asked: Parameters<typeof window.fetch>) => {
            const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
            return new URL(url, location.href).pathname.endsWith("/loops") ? new Promise<Response>(() => {}) : real(...asked);
          }) as typeof window.fetch;
          Object.defineProperty(window, "fetch", { configurable: true, get: () => held, set: (next: typeof window.fetch) => void (real = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${OWNERSHIP}`, { timeout: RENDER_TIMEOUT_MS });
        const body = page.locator("[data-report-page]");
        await body.locator('[data-slot="skeleton"]').first().waitFor();
        expect(await body.locator(".divide-y > div").count()).toBe(4);
        expect(await page.locator("table").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves a desktop its table of every ticket, and no phone piece", async () => {
      await openOwnership({ width: 1280, height: 900 }, async (page) => {
        const table = page.locator("[data-report-page] table");
        expect(await table.locator("thead th").allInnerTexts()).toEqual(["Issue", "Owner", "Status", "Claims", "Working", "Title"]);
        expect(await table.locator("tbody tr").count()).toBe(14);
        for (const piece of ["fold", "record-row", "summary-strip"]) expect(await page.locator(`[data-slot="${piece}"]`).count()).toBe(0);
        await readsAs(page, "github down");
        await page.getByText("Unavailable: github").waitFor();
        expect(await page.getByText("Claims that source would confirm show as unknown.").count()).toBe(1);
        expect(await page.getByText("Could not read GitHub").count()).toBe(0);
      });
    });
  });

  describe("a project's General settings (#1040)", () => {
    const GENERAL = ofProject("/settings/general");
    const setting = (page: Page, label: string): Locator => page.locator("[data-setting-row]").filter({ hasText: label });
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const lacking = (page: Page): Locator => page.getByRole("button", { name: /no worktree in a repository$/ });
    const closed = async (page: Page): Promise<void> => {
      await sheetOf(page).getByRole("button", { name: "Close" }).tap();
      await sheetOf(page).waitFor({ state: "detached" });
    };
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };

    it("are read without a tap, and hold no open field", async () => {
      await onEachScreen(GENERAL, async (page, width) => {
        await setting(page, "Most open pull requests").waitFor();
        expect(await page.locator("[data-page-body] :is(input, textarea)").count()).toBe(0);
        const said = (await page.locator("[data-setting-row]").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        expect(said).toEqual(["Display name Kitchen Sink (every state, on purpose)", "Base branch main", "Project name Kitchen sink", "Most open pull requests 6 of 6 open"]);
        for (const row of await page.locator("[data-setting-row]").all()) expect((await boxOf(row)).height, `at ${width}px`).toBeGreaterThanOrEqual(48);
        const groups = await page.locator("[data-page-body] h3").allInnerTexts();
        expect(groups).toEqual(["Project config", "This project", "Repositories", "About this checkout"]);
      });
    });

    it("keep a config edit when the sheet closes, mark its row and count it in the save bar", async () => {
      await onStillGeneral(async (page) => {
        await opened(page, setting(page, "Base branch"));
        expect(await saveBar(page).count()).toBe(0);
        await sheetOf(page).getByLabel("Base branch").fill("trunk");
        await closed(page);
        expect(await setting(page, "Base branch").innerText()).toMatch(/^Base branch\s+Edited\s+trunk$/);
        await saveBar(page).getByText("1 change").waitFor();

        await opened(page, setting(page, "Display name"));
        await sheetOf(page).getByLabel("Display name").fill("Sink");
        await sheetOf(page).getByRole("button", { name: "Done" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await saveBar(page).getByText("2 changes").waitFor();
        expect(await setting(page, "Display name").innerText()).toContain("Edited");
      });
    });

    it("open the sheet of the field with a problem from the save bar, also from another section", async () => {
      await onStillGeneral(async (page) => {
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await opened(page, setting(page, "Base branch"));
        await sheetOf(page).getByLabel("Base branch").fill("not a branch");
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await closed(page);
        const fix = saveBar(page).getByRole("button", { name: "Fix 1 problem" });
        await fix.tap();
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await still(page);
        await closed(page);

        await toSettings(page, ofProject("/settings/gates"));
        await fix.tap();
        await page.waitForURL(`**${GENERAL}`);
        await sheetOf(page).getByText("Not a branch name").waitFor();
        await still(page);
        // One step back is the page, not the section it was opened from.
        await page.evaluate(() => history.back());
        await sheetOf(page).waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(GENERAL);
      });
    });

    it("keep a refused name or limit in its sheet, with the reason", async () => {
      await onStillGeneral(async (page) => {
        for (const { label, text } of [
          { label: "Project name", text: "Sink" },
          { label: "Most open pull requests", text: "9" },
        ]) {
          await opened(page, setting(page, label));
          const save = sheetOf(page).getByRole("button", { name: "Save" });
          expect(await save.isDisabled(), label).toBe(true);
          await sheetOf(page).getByLabel(label).fill(text);
          await save.tap();
          await sheetOf(page).getByText(/^Not saved:/).waitFor();
          expect(await sheetOf(page).getByLabel(label).inputValue()).toBe(text);
          await closed(page);
          expect(await setting(page, label).innerText()).toContain("Edited");
        }
        // Saved on their own, so nothing of theirs is in the config's save bar.
        expect(await saveBar(page).count()).toBe(0);
        await opened(page, setting(page, "Most open pull requests"));
        await sheetOf(page).getByLabel("Most open pull requests").fill("0");
        await sheetOf(page).getByText("A whole number of at least 1").waitFor();
      });
    });

    it("mark the repository in trouble, say why in its sheet, and plan its removal before asking", async () => {
      await onStillGeneral(async (page) => {
        const docs = page.getByRole("button", { name: /kitchen-sink-docs/ });
        expect(await docs.innerText()).toMatch(/Unknown/);
        expect(await docs.locator("svg").first().locator("..").getAttribute("class")).toContain("status-warn");
        await opened(page, docs);
        await sheetOf(page).getByText(/^no directory at /).waitFor();
        await sheetOf(page).getByRole("button", { name: "Remove from project" }).tap();
        // The demo refuses to plan it; the real plan is in project-repos.e2e.test.ts.
        await sheetOf(page).getByText("Not possible now").waitFor();
        expect(await sheetOf(page).getByRole("button", { name: "Remove repository" }).isDisabled()).toBe(true);
        await sheetOf(page).getByRole("button", { name: "Back" }).tap();
        await sheetOf(page).getByRole("button", { name: "Remove from project" }).waitFor();
        await closed(page);

        await opened(page, page.getByRole("button", { name: /first repository$/ }));
        await sheetOf(page).getByText(/it cannot be removed/).waitFor();
        expect(await sheetOf(page).getByRole("button", { name: "Remove from project" }).count()).toBe(0);
      });
    });

    it("name the agents without a worktree in one row, and report on creating them in its sheet", async () => {
      await onStillGeneral(async (page) => {
        const count = Number(/^\d+/.exec(await lacking(page).innerText())![0]);
        await opened(page, lacking(page));
        expect(await sheetOf(page).getByRole("listitem").count()).toBe(count);
        await sheetOf(page).getByRole("button", { name: "Create their worktrees" }).tap();
        await sheetOf(page).getByText(/worktrees were not made$/).first().waitFor();
        await closed(page);
        // The answers are the page's: they are there when the sheet comes back.
        await opened(page, lacking(page));
        expect(await sheetOf(page).getByText(/worktrees were not made$/).count()).toBe(count);
      });
    });

    it("stay open fields on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${GENERAL}`, { timeout: RENDER_TIMEOUT_MS });
        for (const label of ["Display name", "Base branch", "Project name", "Most open pull requests"]) await page.getByRole("textbox", { name: label, exact: true }).waitFor();
        expect(await page.locator("[data-setting-row]").count()).toBe(0);
        expect(await page.locator("[data-repository]").count()).toBe(3);
        await page.locator("[data-missing-checkouts]").getByRole("button", { name: "Create their worktrees" }).waitFor();
        expect(await page.getByRole("heading", { name: "About this checkout" }).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    async function onStillGeneral(check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, GENERAL);
        await setting(page, "Most open pull requests").waitFor();
        await check(page);
      } finally {
        await context.close();
      }
    }
  });

  describe("the Claude accounts (#1048)", () => {
    const ACCOUNTS = "/settings/accounts";
    const sheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const row = (page: Page, key: string): Locator => page.locator(`[data-record="claude-account:${key}"]`);
    const button = (scope: Page | Locator, name: string | RegExp): Locator => scope.getByRole("button", { name, exact: true });
    const said = async (rows: Locator): Promise<string[]> => (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
    const opened = async (page: Page, key: string): Promise<void> => {
      await row(page, key).tap();
      await sheet(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await button(sheet(page), "Close").tap();
      await sheet(page).waitFor({ state: "detached" });
    };
    const unfold = async (page: Page): Promise<void> => {
      await button(page, "5 found").tap();
      await button(page, "Register all found (5)").waitFor();
    };

    type Registry = Window & { __sent: { action: string; name: string; dir?: string }[]; __refuse: string | null; __logged: string | null; __problem: string | null; __elsewhere: string | null; __hold: Promise<void> | null; __release: () => void };

    /** The demo refuses every write, so the registry is kept here: the demo's own at first, then what the page's commands made of it. */
    async function withRegistry(use: (page: Page) => Promise<void>): Promise<void> {
      const context = await showcased(await stillPhone());
      try {
        await context.addInitScript(() => {
          const at = window as unknown as Registry;
          at.__sent = [];
          at.__refuse = null;
          at.__logged = null;
          at.__problem = null;
          at.__elsewhere = null;
          at.__hold = null;
          interface Account { name: string; configDir: string; loggedIn: boolean; email: string | null; organization: string | null; limitedUntil: string | null }
          let view: { accounts: Account[]; detected: { configDir: string; registeredAs: string | null; loggedIn: boolean; email: string | null; organization: string | null }[] } | null = null;
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            if (!pathname.endsWith("/claude-accounts")) return inner(input, init);
            if (init?.method !== "POST") {
              view ??= (await (await inner(input, init)).json()) as NonNullable<typeof view>;
              // A login ends in the terminal, and only the next read tells.
              const landed = view.accounts.find((account) => account.name === at.__logged);
              if (landed !== undefined) Object.assign(landed, { loggedIn: true, email: "lee@example.org" });
              view.accounts = view.accounts.filter((account) => account.name !== at.__elsewhere);
              // As the route answers when the CLI could not be run: the reason, and nothing in the lists.
              return Response.json(at.__problem === null ? view : { ...view, accounts: [], detected: [], project: null, loops: [], problem: at.__problem });
            }
            const body = JSON.parse(String(init.body)) as Registry["__sent"][number];
            at.__sent.push(body);
            await at.__hold;
            if (at.__refuse !== null) return Response.json({ ok: false, message: at.__refuse, view });
            const { accounts, detected } = view!;
            if (body.action === "add") {
              const found = detected.find((entry) => entry.configDir === body.dir);
              if (found !== undefined) found.registeredAs = body.name;
              accounts.push({ name: body.name, configDir: body.dir!, loggedIn: found?.loggedIn ?? false, email: found?.email ?? null, organization: found?.organization ?? null, limitedUntil: null });
            }
            if (body.action === "remove") accounts.splice(accounts.findIndex((account) => account.name === body.name), 1);
            if (body.action === "clear-limit") accounts.find((account) => account.name === body.name)!.limitedUntil = null;
            return Response.json({ ok: true, message: `${body.action} ${body.name}: done`, view });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ACCOUNTS);
        await row(page, "account:main").waitFor();
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await use(page);
      } finally {
        await context.close();
      }
    }
    const sent = (page: Page) => page.evaluate(() => (window as unknown as Registry).__sent);

    it("lists the spent account, then the logged out one, each with its whole status, and draws no table", async () => {
      await onEachScreen(
        ACCOUNTS,
        async (page, width) => {
          await row(page, "account:main").waitFor();
          expect(await said(page.locator('[data-record^="claude-account:account:"]'))).toEqual([
            expect.stringMatching(/^backup Resets in \d+ h( \d+ min)? · sam@example\.org$/),
            "spare Not logged in · No login yet",
            "main Available · demo@example.org",
            "night Available · kai@example.org",
            "team-shared Available · Logged in, address unknown",
          ]);
          for (const key of ["account:backup", "account:spare"]) {
            const cut = await row(page, key).locator("span.truncate").first().evaluate((mark) => mark.scrollWidth > mark.clientWidth);
            expect(cut, `${key} at ${width}px`).toBe(false);
          }
          expect(await said(page.getByRole("list", { name: "Accounts in short" }).getByRole("button"))).toEqual(["1 out of usage", "1 not logged in", "5 found"]);
          expect(await page.locator("[data-page-body] table").count()).toBe(0);
          expect(await page.getByText("applies to every project").count(), "the scope is behind the help").toBe(0);
          await page.getByRole("button", { name: /^About/ }).first().tap();
          await page.locator("[data-page-help]").getByText("Factory · applies to every project").waitFor();
        },
        async () => showcased(await stillPhone()),
      );
    });

    it("tries the spent account again from the counter that opens it, and says a refusal in the sheet", async () => {
      await withRegistry(async (page) => {
        await button(page, "1 out of usage").tap();
        await still(page);
        const text = await sheet(page).innerText();
        for (const part of ["Out of usage", "sam@example.org", "/.claude-backup", "Use this if the limit was lifted early"]) expect(text).toContain(part);
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = "the registry is locked"));
        await button(sheet(page), "Try again now").tap();
        await sheet(page).getByText("the registry is locked").waitFor();
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = null));
        await button(sheet(page), "Try again now").tap();
        // The sheet follows its account: the action goes with the state it was for.
        await sheet(page).getByText("Available", { exact: true }).waitFor();
        await sheet(page).getByText("clear-limit backup: done").waitFor();
        expect(await button(sheet(page), "Try again now").count()).toBe(0);
        expect(await sent(page)).toEqual([1, 2].map(() => ({ action: "clear-limit", name: "backup" })));
      });
    });

    it("starts a login, waits for it, and says in the sheet that it landed", async () => {
      await withRegistry(async (page) => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await opened(page, "account:spare");
        await sheet(page).getByText("Opens a terminal on the machine.").waitFor();
        await button(sheet(page), "Copy command").tap();
        await sheet(page).getByText("Copied").waitFor();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^CLAUDE_CONFIG_DIR=\S+\/\.claude-spare claude$/);
        await sheet(page).getByText(/^Waiting for the login/).waitFor();
        await page.evaluate(() => void ((window as unknown as Registry).__logged = "spare"));
        await button(sheet(page), "Log in…").tap();
        await sheet(page).getByText("spare is logged in as lee@example.org").waitFor();
        await sheet(page).getByText("Available", { exact: true }).waitFor();
        expect(await sheet(page).getByText(/^Waiting for the login/).count()).toBe(0);
        await closed(page);

        await opened(page, "account:team-shared");
        expect(await sheet(page).innerText()).toContain("Logged in, address unknown");
        expect(await sheet(page).innerText()).not.toMatch(/not logged in/i);
      });
    });

    it("asks before a removal with one group for each outcome, and says what it did over the list", async () => {
      await withRegistry(async (page) => {
        await opened(page, "account:backup");
        await button(sheet(page), "Remove…").tap();
        await sheet(page).getByRole("heading", { name: "Remove backup?" }).waitFor();
        const lines = await sheet(page).locator("li p:first-child").allInnerTexts();
        expect(lines.length).toBeGreaterThan(1);
        expect(new Set(lines.map((line) => line.replace(/^\d+ agents? /, "").replace(/^(move|keep)s? /, "$1 "))).size).toBe(lines.length);
        for (const item of await sheet(page).locator("li").all()) {
          const [line, names] = await item.locator("p").allInnerTexts();
          expect(line).toMatch(/^\d+ agents? (moves?|keeps?) /);
          expect(names!.split(", ").length).toBe(Number.parseInt(line!, 10));
        }
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          // The audit of the screen before it makes the sheet slide in again.
          await still(page);
          for (const name of ["Cancel", "Remove backup"]) {
            const box = await boxOf(button(sheet(page), name));
            expect(box.height).toBeGreaterThanOrEqual(44);
            expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
          }
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        expect(problems, problems.join("\n")).toEqual([]);

        await button(sheet(page), "Cancel").tap();
        await button(sheet(page), "Remove…").tap();
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = "an agent holds it"));
        await button(sheet(page), "Remove backup").tap();
        await sheet(page).getByText("an agent holds it").waitFor();
        await button(sheet(page), "Remove…").tap();
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = null));
        await button(sheet(page), "Remove backup").tap();
        await sheet(page).waitFor({ state: "detached" });
        await page.getByText("remove backup: done").waitFor();
        await row(page, "account:backup").waitFor({ state: "detached" });
      });
    });

    it("renames and registers a found login, whose sheet becomes the account's, and then all the others at once", async () => {
      await withRegistry(async (page) => {
        expect(await button(page, "Register all found (5)").count(), "the fold starts closed").toBe(0);
        await unfold(page);
        const work = page.locator('[data-record^="claude-account:found:"]').filter({ hasText: "robin@example.org" });
        await work.tap();
        await still(page);
        const name = sheet(page).getByLabel("Name");
        expect(await name.inputValue()).toBe("work");
        await name.fill("main");
        await sheet(page).getByText("main is registered already").waitFor();
        expect(await button(sheet(page), "Register").isDisabled()).toBe(true);
        await name.fill("Day Shift");
        await button(sheet(page), "Register").tap();
        await sheet(page).getByRole("heading", { name: "day-shift", exact: true }).waitFor();
        await sheet(page).getByText("Added day-shift").waitFor();
        await closed(page);
        expect((await sent(page))[0]).toMatchObject({ action: "add", name: "day-shift", dir: expect.stringMatching(/\/\.claude-work$/) });

        await button(page, "Register all found (4)").tap();
        await page.getByText(/^Found on this machine/).waitFor({ state: "detached" });
        await page.getByText("add main-2: done").waitFor();
        expect(await sent(page)).toHaveLength(5);
        expect(await page.locator('[data-record^="claude-account:account:"]').count()).toBe(10);
      });
    });

    it("adds an account in a directory of its own, and its login is the next tap", async () => {
      await withRegistry(async (page) => {
        await opened(page, "new");
        await sheet(page).getByLabel("Name").fill("Lab");
        await sheet(page).getByText("Saved in ~/.claude-lab").waitFor();
        await button(sheet(page), "Custom directory").tap();
        await sheet(page).getByLabel("Directory").fill("/srv/claude/lab");
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = "no such disk"));
        await button(sheet(page), "Add").tap();
        await sheet(page).getByText("no such disk").waitFor();
        expect(await sheet(page).getByLabel("Directory").inputValue(), "a refusal keeps what was typed").toBe("/srv/claude/lab");
        await page.evaluate(() => void ((window as unknown as Registry).__refuse = null));
        await button(sheet(page), "Add").tap();
        await sheet(page).getByRole("heading", { name: "lab", exact: true }).waitFor();
        await button(sheet(page), "Log in…").waitFor();
        expect(await sheet(page).innerText()).toContain("/srv/claude/lab");
        expect((await sent(page)).at(-1)).toEqual({ action: "add", name: "lab", dir: "/srv/claude/lab" });
        // One step back leaves the sheet, not the form that was there before.
        await page.goBack();
        await sheet(page).waitFor({ state: "detached" });
        await opened(page, "new");
        expect(await sheet(page).getByLabel("Name").inputValue()).toBe("");
      });
    });

    const steer = (page: Page, set: Partial<Pick<Registry, "__refuse" | "__problem" | "__elsewhere">>) => page.evaluate((next) => void Object.assign(window, next), set);

    it("goes on by the last good list in an open sheet when the accounts cannot be read again", async () => {
      await withRegistry(async (page) => {
        await opened(page, "account:backup");
        await steer(page, { __refuse: "busy", __problem: "the account CLI timed out" });
        // A refusal is followed by a read, which now fails.
        await button(sheet(page), "Try again now").tap();
        await sheet(page).getByText("The accounts could not be read again: the account CLI timed out").waitFor();
        await button(sheet(page), "Remove…").tap();
        await sheet(page).getByText(/^\d+ agents? moves? to /).first().waitFor();
        expect(await sheet(page).getByText("No agent uses backup.").count()).toBe(0);
      });
    });

    it("says at once that an account was added, though no read has it yet, and opens it when one does", async () => {
      await withRegistry(async (page) => {
        await opened(page, "new");
        await sheet(page).getByLabel("Name").fill("lab");
        await steer(page, { __problem: "the account CLI timed out" });
        await button(sheet(page), "Add").tap();
        await sheet(page).getByText("add lab: done").waitFor();
        expect(await sheet(page).getByLabel("Name").inputValue()).toBe("lab");
      });
    });

    it("keeps a refusal in sight when the operator left the question, and when the account is gone", async () => {
      await withRegistry(async (page) => {
        await opened(page, "account:backup");
        await button(sheet(page), "Remove…").tap();
        await page.evaluate(() => {
          const at = window as unknown as Registry;
          at.__refuse = "an agent holds it";
          at.__hold = new Promise((resolve) => (at.__release = resolve));
        });
        await button(sheet(page), "Remove backup").tap();
        await button(sheet(page), "Removing…").waitFor();
        expect(await button(sheet(page), "Cancel").isDisabled()).toBe(true);
        await button(sheet(page), "Back").tap();
        await sheet(page).getByRole("heading", { name: "backup", exact: true }).waitFor();
        await page.evaluate(() => (window as unknown as Registry).__release());
        await sheet(page).getByText("an agent holds it").waitFor();
        expect(await sheet(page).getAttribute("data-state")).toBe("open");

        await steer(page, { __refuse: "no account 'backup'", __elsewhere: "backup" });
        await button(sheet(page), "Try again now").tap();
        await sheet(page).waitFor({ state: "detached" });
        await page.locator("[data-page-body]").getByText("no account 'backup'").waitFor();
      });
    });

    it("says it is for the local dashboard only on the remote page, where it was blank", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.route(`**${ACCOUNTS}`, async (route) => {
          const answer = await route.fetch();
          await route.fulfill({ response: answer, body: (await answer.text()).replace("<head>", '<head><meta name="ralph-remote" content="1">') });
        });
        await page.goto(`${demo!.origin}${ACCOUNTS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.locator("[data-page-body]").getByText("Local dashboard only").waitFor();
        expect(await button(page, "New account").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("is the table on a desktop", async () => {
      const context = await showcased(await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } })));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ACCOUNTS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("columnheader", { name: "Status" }).waitFor();
        // Its header, five accounts and five found logins.
        expect(await page.locator("table tr").count()).toBe(11);
        await page.getByText("Factory · applies to every project").waitFor();
        await page.getByRole("textbox", { name: "New account name" }).waitFor();
        expect(await page.locator('[data-slot="record-row"], [data-slot="summary-strip"]').count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the sheets", () => {
    type Opener = (page: Page) => Promise<void>;
    const press = (name: string | RegExp): Opener => (page) => page.getByRole("button", { name }).first().click();
    const fromMenu = (name: string): Opener => async (page) => {
      await page.locator("[data-frame-header]").getByRole("button", { name: /^Agents:/ }).click();
      await page.getByRole("menuitem", { name }).click();
    };

    const AUTOMATIONS = "/settings/automations";

    /**
     * Waits for the full read (#1014), never the header that the backlog alone
     * can draw: `count` pieces of the sheet, and the words its last one holds.
     */
    const full = (pieces: string, count: number, last: string | RegExp): Opener => async (page) => {
      // Not `expect.poll`: the rows run side by side, where the shared `expect` has no test to belong to.
      await page.waitForFunction(
        ([selector, wanted]) => document.querySelector("[data-panel-sheet]")?.querySelectorAll(selector).length === wanted,
        [pieces, count] as const,
        { timeout: RENDER_TIMEOUT_MS },
      );
      await page.locator("[data-panel-sheet]").locator(pieces).last().getByText(last).first().waitFor();
    };
    const tab = (name: RegExp): Opener => (page) => page.locator("[data-panel-sheet]").getByRole("tab", { name }).click();

    /** The first case of a finished eval run, once `words` of it are drawn. */
    const evalCase = (run: string, words: RegExp): readonly Opener[] => [
      (page) => page.locator(`[data-record="evals-run:${run}"]`).click(),
      (page) => page.locator("[data-detail-sheet] [data-slot=record-list] li button").first().click(),
      (page) => page.locator("[data-detail-sheet]").getByText(words).first().waitFor(),
    ];
    const account = (key: string): Opener => (page) => page.locator(`[data-record="claude-account:${key}"]`).click();

    /** Where each sheet is, what opens it, and the button that saves it (none: it only lists or explains). */
    const SHEETS: readonly { sheet: string; path: string; open: readonly Opener[]; save: RegExp | null; asksNothing?: true }[] = [
      { sheet: "models", path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), open: [press("Controls"), (page) => page.locator("[data-loop-controls]").getByRole("button", { name: /^Models/ }).click()], save: /^Save lineup$/ },
      { sheet: "controls", path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), open: [press("Controls"), (page) => page.locator("[data-loop-controls]").waitFor()], save: null },
      {
        sheet: "answer of a command",
        path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`),
        open: [
          (page) => page.locator("[data-action-bar]").getByRole("button", { name: "Pause", exact: true }).click(),
          (page) => page.locator("[data-bar-answer] button").first().click(),
        ],
        save: null,
      },
      { sheet: "difficulty routing", path: ofProject("/"), open: [fromMenu("Difficulty routing")], save: /^Save routing$/ },
      { sheet: "running eval run", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-59"]').click()], save: /^Stop \(resumable\)$/, asksNothing: true },
      { sheet: "running eval run, asked to stop", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-59"]').click(), press("Stop (resumable)")], save: /^Stop run$/, asksNothing: true },
      { sheet: "finished eval run", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-56"]').click()], save: null },
      {
        // The one with the most in it: every fold open, and an arm too.
        sheet: "finished eval run, all of it open",
        path: ofProject("/evals"),
        open: [
          (page) => page.locator('[data-record="evals-run:nightly-31"]').click(),
          (page) => page.locator("[data-detail-sheet] h3 button").first().waitFor(),
          (page) => page.evaluate(() => {
            for (const fold of document.querySelectorAll<HTMLElement>('[data-detail-sheet] h3 > button[aria-expanded="false"]')) fold.click();
          }),
          (page) => page.locator("[data-detail-sheet] li > [data-slot=collapsible] > button").first().click(),
        ],
        save: null,
      },
      { sheet: "eval case, contested", path: ofProject("/evals"), open: evalCase("eval-56", /^Contested by /), save: /^I disagree$/, asksNothing: true },
      {
        sheet: "eval case, disagreeing",
        path: ofProject("/evals"),
        open: [...evalCase("eval-56", /^Contested by /), press("I disagree"), (page) => page.locator("[data-case-form]").getByRole("textbox", { name: "Why" }).waitFor()],
        save: /^Record verdict$/,
      },
      {
        sheet: "eval case, not in the test set",
        path: ofProject("/evals"),
        open: [...evalCase("eval-55", /this one is not in the set\.$/), press("Add this case to the test set"), (page) => page.locator("[data-case-form]").getByPlaceholder("2731, 2740").waitFor()],
        save: /^Add$/,
      },
      { sheet: "new eval run", path: ofProject("/evals"), open: [press("New run")], save: /^Start$/ },
      { sheet: "new eval run, all of it open", path: ofProject("/evals"), open: [press("New run"), press("Set them"), press(/^live, /), press(/^candidate, /), press(/^Judging & limits/)], save: /^Start$/ },
      {
        sheet: "new eval run, asked why it goes to the inbox",
        path: ofProject("/evals"),
        open: [press("New run"), (page) => page.getByPlaceholder("2731, 2740").fill("2731"), press("Add to inbox")],
        save: /^Add$/,
      },
      {
        sheet: "new eval run, of a clerk's tickets",
        path: ofProject("/evals"),
        open: [
          press("New run"),
          (page) => page.getByRole("combobox", { name: "Source" }).click(),
          (page) => page.getByRole("option", { name: "A clerk's person tickets", exact: true }).click(),
          (page) => page.getByLabel("Tickets (cap)").waitFor(),
        ],
        save: /^Start$/,
      },
      {
        // Hand-picked, so every case of the set is a row.
        sheet: "new eval run, over the test set",
        path: ofProject("/evals"),
        open: [
          press("New run"),
          (page) => page.getByRole("combobox", { name: "Source" }).click(),
          (page) => page.getByRole("option", { name: "Test set", exact: true }).click(),
          (page) => page.getByRole("combobox", { name: "Cases" }).click(),
          (page) => page.getByRole("option", { name: "Hand-picked", exact: true }).click(),
          (page) => page.locator("[data-detail-sheet]").getByRole("checkbox").first().waitFor(),
        ],
        save: /^Start$/,
      },
      { sheet: "verifier", path: ofProject("/"), open: [fromMenu("Verifier"), press("Advanced")], save: /^Propose rules$/ },
      { sheet: "sentinel", path: ofProject("/"), open: [fromMenu("Sentinel"), press("Advanced")], save: /^Propose rules$/ },
      { sheet: "reviewer", path: ofProject("/"), open: [fromMenu("Reviewer")], save: /^Propose rules$/ },
      { sheet: "add agent", path: ofProject("/"), open: [press(/Add agent/)], save: /^Create agent$/ },
      { sheet: "add agent, manual steps", path: ofProject("/"), open: [press(/Add agent/), press(/Manual steps/)], save: null },
      { sheet: "add project", path: "/factory", open: [press("Add project")], save: /^Add project$/ },
      {
        // From the sidebar, whose own sheet once closed and took this one with it.
        sheet: "add project, from the sidebar",
        path: ofProject("/"),
        open: [
          (page) => moreOf(page).click(),
          (page) => page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("button", { name: "Add project" }).click(),
        ],
        save: /^Add project$/,
      },
      {
        // From a menu that is gone once the dialog is open (#1028).
        sheet: "add project, from All projects' More",
        path: "/factory",
        open: [(page) => moreOf(page).click(), (page) => menuOf(page).getByRole("button", { name: "Add project" }).click(), (page) => menuOf(page).waitFor({ state: "detached" })],
        save: /^Add project$/,
      },
      { sheet: "add project, cloned", path: "/factory", open: [press("Add project"), press(/^Clone from GitHub/)], save: /^Clone and add$/ },
      { sheet: "a settings change", path: ofProject("/settings/gates"), open: [press("Add gate lint-css"), press("Review and open PR")], save: /^Open PR against /, asksNothing: true },
      {
        sheet: "a settings change, asked to discard",
        path: ofProject("/settings/gates"),
        open: [press("Add gate lint-css"), press("Review and open PR"), press("Discard all")],
        save: /^Open PR against /,
        asksNothing: true,
      },
      { sheet: "settings PRs", path: ofProject("/settings/gates"), open: [press(/merged changes wait for a restart/)], save: /^Restart \d+ loops$/, asksNothing: true },
      {
        sheet: "settings PRs, asked to restart",
        path: ofProject("/settings/gates"),
        open: [press(/merged changes wait for a restart/), press(/^Restart \d+ loops$/)],
        save: /^Confirm restart$/,
        asksNothing: true,
      },
      // The header's title opens it, and its second view has the other projects (#1038).
      { sheet: "settings sections", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click()], save: null },
      { sheet: "settings sections, another project", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click(), press("Another project")], save: null },
      { sheet: "project removal", path: ofProject("/settings/danger"), open: [press("Remove project")], save: /^Remove kitchen-sink$/, asksNothing: true },
      { sheet: "setting of the config", path: ofProject("/settings/general"), open: [press(/^Base branch/)], save: /^Done$/ },
      { sheet: "setting saved on the machine", path: ofProject("/settings/general"), open: [press(/^Most open pull requests/)], save: /^Save$/ },
      { sheet: "agents without a worktree", path: ofProject("/settings/general"), open: [press(/no worktree in a repository$/)], save: /^Create their worktrees$/, asksNothing: true },
      { sheet: "repository in trouble", path: ofProject("/settings/general"), open: [press(/kitchen-sink-docs/)], save: /^Remove from project$/, asksNothing: true },
      { sheet: "repository, asked to remove", path: ofProject("/settings/general"), open: [press(/kitchen-sink-docs/), press("Remove from project")], save: /^Remove repository$/, asksNothing: true },
      // They only choose, and a pick saves at once: no field and no button to keep above a keyboard.
      { sheet: "agent's account", path: ofProject("/settings/agents"), open: [press(/^dex/)], save: null },
      { sheet: "account of all agents", path: ofProject("/settings/agents"), open: [press(/^All agents/)], save: null },
      { sheet: "add connector", path: ofProject("/settings/connectors"), open: [press("Add connector")], save: null },
      {
        sheet: "add connector, its form",
        path: ofProject("/settings/connectors"),
        open: [press("Add connector"), (page) => page.locator('[data-slot="dialog-content"]').getByRole("button", { name: "Add", exact: true }).first().click()],
        save: /^Connect$/,
      },
      { sheet: "Claude account, out of usage", path: "/settings/accounts", open: [account("account:backup")], save: /^Try again now$/, asksNothing: true },
      { sheet: "Claude account, not logged in", path: "/settings/accounts", open: [account("account:spare")], save: /^Log in…$/, asksNothing: true },
      { sheet: "Claude account, available", path: "/settings/accounts", open: [account("account:main")], save: /^Remove…$/, asksNothing: true },
      { sheet: "Claude account, asked to remove", path: "/settings/accounts", open: [account("account:main"), press("Remove…")], save: /^Remove main$/, asksNothing: true },
      {
        sheet: "Claude account found on the machine",
        path: "/settings/accounts",
        open: [press("5 found"), (page) => page.locator('[data-record^="claude-account:found:"]').first().click()],
        save: /^Register$/,
      },
      { sheet: "new Claude account", path: "/settings/accounts", open: [account("new"), press("Custom directory")], save: /^Add$/ },
      { sheet: "automation editor, agent prompt", path: AUTOMATIONS, open: [press("New automation"), press(/^More options/)], save: /^Create$/ },
      {
        sheet: "automation editor, loop action",
        path: AUTOMATIONS,
        open: [press("New automation"), (page) => page.getByRole("radio", { name: "Loop action" }).click(), press(/^More options/)],
        save: /^Create$/,
      },
      {
        // The one demo project of several repositories: only there is Repository drawn.
        sheet: "automation editor, with a repository",
        path: AUTOMATIONS,
        open: [
          press("New automation"),
          (page) => page.locator("#automation-project").click(),
          (page) => page.getByRole("option", { name: SHOWCASE_ID, exact: true }).click(),
          (page) => page.locator("#automation-repo").waitFor(),
        ],
        save: /^Create$/,
      },
      // The demo's fullest of each kind: one with a precheck and a branch, one with loops as chips. Edit is in the automation's own sheet, which stays under the editor.
      { sheet: "automation editor, an existing prompt", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/), press("Edit"), press(/^More options/)], save: /^Save$/ },
      { sheet: "automation editor, an existing loop action", path: AUTOMATIONS, open: [press(/^Pause two coders/), press("Edit"), press(/^More options/)], save: /^Save$/ },
      { sheet: "automation", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/)], save: /^Run now$/, asksNothing: true },
      { sheet: "automation, asked to delete", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/), press("Delete")], save: /^Delete$/, asksNothing: true },
      // The newest run of this one kept its worktree.
      { sheet: "automation run", path: AUTOMATIONS, open: [(page) => page.getByRole("tab", { name: "Runs" }).click(), press(/^Weekly architecture review/)], save: null },
      // The demo's full reads: a ticket in flight, and the busiest pull request on each of its tabs.
      { sheet: "ticket", path: ofProject("/backlog?ticket=4102"), open: [full("article", 1, /^CI is red on PR/)], save: null },
      { sheet: "ticket, all of it open", path: ofProject("/backlog?ticket=4102"), open: [full("article", 1, /^CI is red on PR/), press("Show 3 earlier comments"), press(/^Details/), press("Show more")], save: null },
      { sheet: "ticket without its full read", path: ofProject("/backlog?ticket=4097"), open: [(page) => page.getByRole("button", { name: "Try again" }).waitFor()], save: null },
      { sheet: "pull request, Summary", path: ofProject("/backlog?pull=7102"), open: [full("[data-threads] > li", 3, /^table\.test\.ts/)], save: null },
      {
        sheet: "pull request, all of it open",
        path: ofProject("/backlog?pull=7102"),
        open: [
          full("[data-threads] > li", 3, /^table\.test\.ts/),
          press("Show 2 earlier comments"),
          press(/^column-widths\.ts/),
          press(/^table\.tsx/),
          press(/^table\.test\.ts/),
          // Three comments, and six in the threads.
          full("article", 9, "Good, thank you."),
          press(/^Show 11 passed/),
          press(/^Details/),
        ],
        save: null,
      },
      { sheet: "pull request, review comments unread", path: ofProject("/backlog?pull=7107"), open: [(page) => page.getByText(/^The review comments could not be read/).waitFor()], save: null },
      { sheet: "pull request without its full read", path: ofProject("/backlog?pull=7096"), open: [(page) => page.getByRole("button", { name: "Try again" }).waitFor(), press(/^Details/)], save: null },
      { sheet: "pull request, Timeline", path: ofProject("/backlog?pull=7102"), open: [tab(/^Timeline/), full('[role="tabpanel"] > ol > li', 10, /^Test that the widths/)], save: null },
      {
        sheet: "pull request, Timeline with its commits and a comment open",
        path: ofProject("/backlog?pull=7102"),
        open: [tab(/^Timeline/), press("Show all 12"), press(/added 3 commits/), press("Show more"), full('[role="tabpanel"] > ol > li', 10, /^Keep each column/)],
        save: null,
      },
      // The threads in the patch come with the other read, so they are waited for too.
      { sheet: "pull request, Code", path: ofProject("/backlog?pull=7102"), open: [tab(/^Code/), full("[data-file]", 4, "view-settings.tsx"), (page) => page.getByText("1 thread", { exact: true }).last().waitFor()], save: null },
      { sheet: "pull request, Code with a file open", path: ofProject("/backlog?pull=7102"), open: [tab(/^Code/), press(/table\.tsx/), full("[data-line-thread]", 1, /^The print page used/)], save: null },
      // A ticket with a reason, a migration and a pull request, and one that no loop takes until it is sent somewhere (#1002).
      { sheet: "waiting ticket", path: ofProject("/backlog"), open: [(page) => page.locator('[data-record="backlog-ticket:4160"]').click()], save: null },
      { sheet: "backlog filters", path: ofProject("/backlog"), open: [press("Filter")], save: /^Show \d+$/ },
      { sheet: "ticket without a repository", path: ofProject("/backlog"), open: [press(/^Show all \d+$/), (page) => page.locator('[data-record="backlog-ticket:4153"]').click()], save: /^Send to web$/, asksNothing: true },
      { sheet: "intake ticket", path: INTAKE, open: [(page) => page.locator('[data-slot="record-row"]').first().click()], save: null },
      // With a column chosen, which adds the direction: the sheet at its longest.
      { sheet: "intake filters", path: INTAKE, open: [press("Filtros"), (page) => page.getByRole("radio", { name: "Fecha y hora", exact: true }).click()], save: /^Ver \d+ tickets$/ },
      // The alert with the most to open: a pull request, a ticket and its loop.
      { sheet: "alert", path: ofProject("/notifications"), open: [press(/CI is red on PR #7102/)], save: null },
      { sheet: "alert filters", path: ofProject("/notifications"), open: [press("Filter")], save: /^Show 45$/ },
      // The longest project, and a reason's tickets behind "Show all" (#1024).
      { sheet: "floor project", path: "/factory", open: [(page) => page.locator(`[data-record="floor-project:${SHOWCASE_ID}"]`).click()], save: null },
      { sheet: "floor tickets", path: "/factory", open: [press(/^Show all \d+$/), press(/^5 tickets stuck on a blocked label/)], save: null },
      // One agent's stretches, from the demo's own first poll (#1027).
      { sheet: "floor history", path: "/factory", open: [(page) => viewOf(page, "Agents").click(), press(/^Last 2 hours/), (page) => page.locator("[data-floor-history] li button").first().click()], save: null },
      // A ticket with every action it can have in the demo, and its pull request over it (#1026).
      { sheet: "floor ticket", path: "/factory", open: [(page) => viewOf(page, "Pipeline").click(), (page) => page.locator('[data-record="floor-ticket:kitchen-sink:4102"]').click()], save: null },
      {
        sheet: "floor ticket's pull request",
        path: "/factory",
        open: [
          (page) => viewOf(page, "Pipeline").click(),
          (page) => page.locator('[data-record="floor-ticket:kitchen-sink:4102"]').click(),
          (page) => page.locator('[data-detail-sheet] [data-slot="record-row"]').first().click(),
        ],
        save: null,
      },
      // The agent held for a decision has the most in its sheet; the failed one has every notice.
      { sheet: "agent held for a decision", path: ofProject("/"), open: [press(/^gus Decision/)], save: null },
      { sheet: "agent that failed", path: ofProject("/"), open: [press(/^ivy Failed/)], save: null },
      // One of each kind of row the support agents' folds hold (#998), the fullest there is.
      { sheet: "followed watch", path: ofProject("/"), open: [press(/^Following/), press(/^#4098/)], save: null },
      { sheet: "judged watch", path: ofProject("/"), open: [press(/^Following/), press(/^Finished/), press("Show all 9"), press(/^#4081/)], save: null },
      { sheet: "action held back", path: ofProject("/"), open: [press(/^Following/), press(/^Would have acted/), press(/^#4081/)], save: null },
      { sheet: "criterion not verifiable", path: ofProject("/"), open: [press(/^Following/), press(/^Not verifiable live/), press(/^The sort order/)], save: null },
      { sheet: "sentinel issue", path: ofProject("/"), open: [press(/^Sentinel/), press(/^Filed/), press(/^Login redirect loop/)], save: null },
      { sheet: "reviewed pull request", path: ofProject("/"), open: [press(/^Reviewer/), press("Show all 8"), press(/^Move the billing job/)], save: null },
      { sheet: "gallery record", path: ofProject("/states"), open: [press(/^Keep the streaming region/)], save: null },
      { sheet: "gallery second view", path: ofProject("/states"), open: [press(/^Keep the streaming region/), press("Read the log")], save: null },
      { sheet: "gallery without a foot", path: ofProject("/states"), open: [press(/^Nightly backup/)], save: null },
      { sheet: "ci case", path: ofProject("/ci"), open: [press(/is on it: exports a month/)], save: null },
      { sheet: "ci incident", path: ofProject("/ci"), open: [press(/^the CI agents are not picking up/)], save: null },
      { sheet: "ci parked ticket", path: ofProject("/ci"), open: [press(/^Parked tickets 3/), press(/^#4138/)], save: null },
      { sheet: "ci revert", path: ofProject("/ci"), open: [press(/^History/), press(/^[0-9a-f]{7} open/)], save: null },
      { sheet: "ci test filters", path: ofProject("/ci"), open: [press(/^Tests 10/), press("Filter")], save: /^Show 10$/ },
      // The provider with the most to say, one behind the fold whose read failed, and the projects not read (#1034).
      { sheet: "usage provider", path: ofProject("/usage"), open: [press(/^Claude/)], save: null },
      { sheet: "usage provider with a failed read", path: ofProject("/usage"), open: [press(/^5 more providers/), press(/^Copilot/)], save: null },
      { sheet: "usage logs not read", path: ofProject("/usage"), open: [press(/1 project's logs not read/)], save: null },
      { sheet: "gallery form", path: ofProject("/states"), open: [press(/^Nightly review/)], save: /^Save$/ },
      { sheet: "gallery filters", path: ofProject("/states"), open: [press("Filter, 3 active")], save: /^Show 2$/ },
      // A learning in each state its foot has in the demo (#1061); a row is found by its title, or by where its fix stands.
      { sheet: "learning with a ticket to open", path: ofProject("/learnings"), open: [press(/^The 10 000-row import test/)], save: null },
      { sheet: "learning to file now", path: ofProject("/learnings"), open: [press(/^The correctness reviewer/)], save: /^File now$/, asksNothing: true },
      { sheet: "learning that cannot be filed", path: ofProject("/learnings"), open: [press(/^The staging database/)], save: null },
      { sheet: "learning not filed", path: ofProject("/learnings"), open: [press(/^A migration PR/), press("File now"), (page) => page.getByRole("button", { name: "Retry" }).waitFor()], save: /^Retry$/, asksNothing: true },
      { sheet: "learning to file", path: "/p/storefront/learnings", open: [press(/^The preview deploy/)], save: /^File ticket$/, asksNothing: true },
      { sheet: "learning with a ticket that has no address", path: "/p/storefront/learnings", open: [press(/^The cart e2e/)], save: null },
      { sheet: "learning for a person", path: "/p/storefront/learnings", open: [press("Show all 11"), press(/Operator$/)], save: /^File ticket$/, asksNothing: true },
      { sheet: "learning copied from another", path: "/p/storefront/learnings", open: [press("Show all 11"), press(/Duplicate$/)], save: null },
      // The label that every coder needs, so its list of loops is the longest; and the one with the longest name (#1058).
      { sheet: "missing label", path: ofProject("/labels"), open: [press(/migration-applied/)], save: /^Copy command$/, asksNothing: true },
      { sheet: "label on the repository", path: ofProject("/labels"), open: [press(/^Other labels/), press(/customer-reported-and/)], save: null },
      { sheet: "create commands", path: ofProject("/labels"), open: [press("Show the 4 create commands")], save: /^Copy all$/, asksNothing: true },
      // A leftover in each state (#1067).
      { sheet: "orphaned checkout", path: ofProject("/reconciliation"), open: [press(/^nox-loop/)], save: /^Copy path$/, asksNothing: true },
      { sheet: "prunable checkout", path: ofProject("/reconciliation"), open: [press(/^tmp-bisect/)], save: /^Copy path$/, asksNothing: true },
      { sheet: "unattributed record", path: ofProject("/reconciliation"), open: [press(/^spike-loop/)], save: /^Copy path$/, asksNothing: true },
      // Three buttons; a loop with no button, so a link in its claim; and no claim at all (#1064).
      { sheet: "contested ticket", path: ofProject("/ownership"), open: [press(/Export the monthly/)], save: null },
      { sheet: "claimed ticket of three loops", path: ofProject("/ownership"), open: [press(/^Active 7/), press(/Move the settings page/), (page) => page.locator("[data-detail-sheet] li").getByRole("link", { name: "Open lux" }).waitFor()], save: null },
      { sheet: "claimed ticket without a claim", path: ofProject("/ownership"), open: [press(/veri, no claim found/)], save: null },
    ];

    async function openSheet(page: Page, path: string, open: readonly Opener[]): Promise<void> {
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      // The demo's own bar covers the foot of a sheet; no phone has it.
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      for (const step of open) await step(page);
      await page.locator('[data-slot="sheet-content"], [data-slot="dialog-content"]').last().waitFor();
      await still(page);
    }

    /**
     * The fields of the open sheet, and its save button, that cannot be
     * scrolled to where nothing covers them. Handed to `page.evaluate`, so
     * self-contained. A field takes focus first, as a tap gives it.
     */
    function outOfReach(save: string | null): { fields: number; problems: string[] } {
      const sheet = [...document.querySelectorAll<HTMLElement>('[data-slot="sheet-content"], [data-slot="dialog-content"]')].at(-1)!;
      const problems: string[] = [];
      const reach = (element: HTMLElement, name: string): void => {
        // Sideways to the middle: a table's first column stays put over its edge.
        element.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
        const box = element.getBoundingClientRect();
        const inside = box.top >= -1 && box.bottom <= window.innerHeight + 1 && box.left >= -1 && box.right <= window.innerWidth + 1;
        const lid = [box.top + 2, box.top + box.height / 2, box.bottom - 2]
          .map((y) => document.elementFromPoint(box.left + box.width / 2, y))
          // A disabled button lets the hit fall through to what holds it.
          .find((hit) => hit === null || !(element.contains(hit) || hit.contains(element)));
        if (inside && lid === undefined) return;
        const why = lid ? `under ${lid.tagName.toLowerCase()} "${(lid.textContent ?? "").trim().slice(0, 40)}"` : "off the screen";
        problems.push(`${name} (${Math.round(box.top)} to ${Math.round(box.bottom)}px, ${why})`);
      };
      const saves = [...sheet.querySelectorAll("button")].filter((button) => save !== null && new RegExp(save).test((button.textContent ?? "").trim()));
      const checkSave = (after: string): void => {
        if (save === null) return;
        if (saves.length === 0) problems.push(`no button named ${save}`);
        else reach(saves.at(-1)!, `the save button after ${after}`);
      };
      const fields = [...sheet.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, [role=combobox], [role=checkbox], [role=radio]")].filter(
        (field) => field.checkVisibility() && !field.matches(":disabled, [aria-hidden=true]"),
      );
      for (const field of fields) {
        const name = field.getAttribute("aria-label") ?? (field.id === "" ? field.tagName.toLowerCase() : `#${field.id}`);
        field.focus({ preventScroll: true });
        if (document.activeElement !== field) problems.push(`${name} takes no focus`);
        reach(field, name);
        checkSave(name);
      }
      if (fields.length === 0) checkSave("nothing");
      return { fields: fields.length, problems };
    }

    it("are the only ones PHONE_BUDGET names", () => {
      const possible = SHEETS.map(({ sheet, path }) => budgetLine(path, { sheet }));
      expect(SHEET_BUDGETS.filter((line) => !possible.includes(line))).toEqual([]);
    });

    // Each has a page of its own, so they need not wait for one another.
    it.concurrent.each(SHEETS)("$sheet has no fault, and works above a keyboard", async ({ sheet, path, open, save, asksNothing }) => {
      const context = await showcased(await phone());
      try {
        const page = await context.newPage();
        await openSheet(page, path, open);
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          const line = budgetLine(path, { sheet });
          // Only a sheet may go without a budget.
          if (screen === SCREENS[0] && Object.hasOwn(PHONE_BUDGET, line)) problems.push(...(await lengthOf(page, line, "sheet")));
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${sheet} at ${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        // An open keyboard leaves about this much of a phone.
        await page.setViewportSize({ width: 390, height: 500 });
        await settled(page, 390);
        await still(page);
        const above = await page.evaluate(outOfReach, save?.source ?? null);
        problems.push(...above.problems.map((problem) => `${sheet} at 390 by 500px: out of reach: ${problem}`));
        if (save !== null && !asksNothing) expect(above.fields, `${sheet} drew no field to check`).toBeGreaterThan(0);
        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });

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
          await page.getByRole("textbox", { name: "Cron line" }).fill("");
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

    it.concurrent.each([
      { where: "Gates", path: ofProject("/settings/gates"), open: [] },
      { where: "difficulty routing", path: ofProject("/"), open: [fromMenu("Difficulty routing")] },
    ])("the chips of $where have remove buttons a thumb can hit, clear of each other", async ({ path, open }) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        if (open.length > 0) await openSheet(page, path, open);
        else {
          await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
          expect(await rendered(page)).toBe(true);
        }
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          if (open.length > 0) await still(page);
          const { seen, problems } = await page.evaluate(() => {
            const removes = [...document.querySelectorAll<HTMLElement>('button[aria-label^="Remove "]')].filter(
              // A chip's: the bin of a gate's row is an ordinary button.
              (button) => (button.parentElement?.textContent ?? "").trim() === button.getAttribute("aria-label")!.slice("Remove ".length),
            );
            const bad: string[] = [];
            for (const button of removes) {
              button.scrollIntoView({ block: "center", behavior: "instant" });
              const box = button.getBoundingClientRect();
              const x = box.left + box.width / 2;
              const y = box.top + box.height / 2;
              // The corners and edges of the 32px square: each must work this button and no other.
              const missed = [-15.5, 0, 15.5].some((dx) =>
                [-15.5, 0, 15.5].some((dy) => {
                  const hit = document.elementFromPoint(x + dx * 0.95, y + dy * 0.95);
                  return hit === null || !button.contains(hit);
                }),
              );
              if (missed) bad.push(button.getAttribute("aria-label")!);
            }
            return { seen: removes.length, problems: bad };
          });
          expect(seen).toBeGreaterThan(2);
          expect(problems, `at ${screen.width}px`).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });

    it("the form of a push device's alerts has no fault (#873)", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.goto(`${demo!.origin}/settings/notifications`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        // The demo's desktop is limited to a project, so its list of projects is open too.
        await page.getByRole("listitem").filter({ hasText: "Work desktop" }).getByRole("button", { name: "Choose alerts" }).click();
        await page.getByRole("form", { name: "Alerts for Work desktop" }).waitFor();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          expect(await page.evaluate(auditPage), `at ${screen.width}px`).toEqual([]);
        }
      } finally {
        await context.close();
      }
    });

    // An installed app has no address bar: a page no tap leads to is a page the phone does not have.
    it.each([
      { from: "the header of All projects", path: "/factory" },
      { from: "the menu of All projects", path: "/factory" },
      { from: "a project's page", path: ofProject("/backlog") },
    ])("the alerts of this device are reached by taps alone from $from", async ({ from, path }) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${path}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const menu = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
        if (from === "the header of All projects") {
          await page.locator("[data-frame-header]").getByRole("link", { name: "Settings" }).tap();
        } else {
          await moreOf(page).tap();
          await menu.getByRole("link", { name: "Settings", exact: true }).tap();
        }
        await page.waitForURL("**/settings/general");
        await menu.waitFor({ state: "detached" });
        await toSettings(page, "/settings/notifications");
        await page.getByRole("heading", { name: "This device" }).waitFor();
      } finally {
        await context.close();
      }
    });

    it("the bar that saves a settings change has no fault", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/settings/gates")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.getByRole("button", { name: "Add gate lint-css" }).click();
        await page.locator("[data-save-bar]").getByRole("button", { name: "Review and open PR" }).waitFor();
        const problems: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) problems.push(`${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });

    describe("agents being set up, and older models (#999)", () => {
      const AGENTS = ofProject("/");
      const LONG = "the correctness reviewer needs a token that this host does not have yet";
      const pr = (number: number, more: object) => ({ url: `https://github.com/acme/kitchen-sink/pull/${number}`, branch: "ralph-roster/add", state: "open", checks: "passing", mergeable: true, ...more });
      const labels = { key: "labels", label: "claim labels exist", state: "fail", effect: "blocks", reason: LONG };
      /** One for each next step a new agent can have. */
      const PENDING = [
        { name: "kip", role: "coder", status: "pending-merge", pr: pr(31, {}), readiness: [labels] },
        { name: "nova", role: "ci-doctor", status: "pending-merge", pr: pr(32, { checks: "failing", mergeable: false }), readiness: [] },
        { name: "juno", role: null, status: "pending-merge", pr: null, readiness: [] },
        { name: "pax", role: "reviewer", status: "pending-merge", pr: pr(33, { state: "merged" }), readiness: [] },
        { name: "vela", role: "pr-medic", status: "ready", pr: pr(34, { state: "merged" }), readiness: [{ ...labels, state: "pass" }] },
      ].map((agent) => ({ worktree: `/work/${agent.name}`, ...agent }));
      const outdated = (block: string, more: object = {}) => ({
        project: SHOWCASE_ID,
        block,
        policy: "ask",
        skip: [],
        snoozedUntil: null,
        malformed: false,
        outdated: [{ stage: "orchestrator", model: "claude-opus-5-1", latest: "claude-opus-5-6" }, { stage: "implement", model: "claude-opus-5-1", latest: "claude-opus-5-6" }],
        ask: true,
        ...more,
      });
      const OLDER = [outdated("ada"), outdated("bo"), outdated("cleo", { policy: "pinned", ask: false })];

      interface Setup {
        pending?: readonly object[];
        older?: readonly object[];
      }
      type Asked = Window & { __asked: { path: string; body: unknown }[]; __hold?: Promise<void>; __release?: () => void; __list: (pending: readonly object[]) => void };

      /** The two reads answered here, since the demo has neither state, and the writes about them noted and answered. */
      async function withSetup({ pending = PENDING, older = OLDER }: Setup, use: (page: Page) => Promise<void>, context?: BrowserContext): Promise<void> {
        const own = context ?? (await phone());
        try {
          await own.addInitScript(
            ({ pending, older }) => {
              const asked: Asked["__asked"] = [];
              (window as unknown as Asked).__asked = asked;
              let listed = pending as { name: string }[];
              let behind = older as { block: string }[];
              (window as unknown as Asked).__list = (next) => void (listed = next as { name: string }[]);
              let inner = window.fetch;
              const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
                if (init?.method === "POST" && pathname.endsWith("/agents")) return Response.json({ name: "kip", outcome: "refused", worktree: null, pr: null, setup: null, why: "origin still has a branch of that name" });
                if (init?.method === "POST" && /\/(agents\/(merge|start|setup|roster-pr|delete|labels)|lineup\/updates\/answer)$/.test(pathname)) {
                  const body = JSON.parse(String(init.body)) as { name: string; block: string; answer: string };
                  asked.push({ path: pathname.replace(/^.*?\/(agents|lineup)\//, "$1/"), body });
                  const { name } = body;
                  if (pathname.endsWith("/merge")) return Response.json({ name, outcome: "refused", pr: null, why: "a check went red" });
                  if (pathname.endsWith("/start")) return Response.json({ loop: name, outcome: "started", why: "", detail: "" });
                  if (pathname.endsWith("/setup")) {
                    await (window as unknown as Asked).__hold;
                    const step = { name: "install", command: "bun install", state: "failed", durationMs: 1200, exitCode: 1, output: "no space left on device", truncated: false, limitMs: 60000, error: null };
                    return Response.json({ name, worktree: `/work/${name}`, outcome: "failed", why: "install failed", setup: { ranAt: new Date().toISOString(), steps: [step] } });
                  }
                  if (pathname.endsWith("/delete")) {
                    listed = listed.filter((agent) => agent.name !== name);
                    return Response.json({ name, worktree: null, outcome: "deleted", pr: null, closedPr: "closed", branchLeft: false, why: "The worktree is gone." });
                  }
                  if (pathname.endsWith("/answer")) {
                    behind = behind.filter((agent) => agent.block !== body.block);
                    const change = { project: null, block: body.block, stage: "orchestrator", from: "claude-opus-5-1", to: "claude-opus-5-6" };
                    return Response.json({ root: "/", project: "kitchen-sink", block: body.block, answer: body.answer, changes: [change], agent: null });
                  }
                }
                const answered = await inner(input, init);
                if (init?.method !== undefined && init.method !== "GET") return answered;
                if (/\/api\/p\/[^/]+\/agents$/.test(pathname)) return Response.json({ ...((await answered.json()) as object), pending: listed });
                if (pathname.endsWith("/lineup/updates")) return Response.json({ ...((await answered.json()) as object), agents: behind });
                return answered;
              };
              Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
            },
            { pending, older },
          );
          const page = await own.newPage();
          await openPage(page);
          await use(page);
        } finally {
          await own.close();
        }
      }

      async function openPage(page: Page): Promise<void> {
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      }

      const asked = (page: Page) => page.evaluate(() => (window as unknown as Asked).__asked);
      const setting = (page: Page): Locator => page.getByRole("region", { name: /^Setting up/ });
      const sheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
      const dialog = (page: Page): Locator => page.locator('[data-slot="dialog-content"]');
      const button = (scope: Locator, name: string | RegExp): Locator => scope.getByRole("button", { name, exact: true });
      const openRow = async (page: Page, name: string): Promise<void> => {
        await page.locator(`[data-record="setting-up:${name}"]`).evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.locator(`[data-record="setting-up:${name}"]`).tap();
        await sheet(page).getByRole("heading", { name, exact: true }).waitFor();
        await still(page);
      };
      const more = async (page: Page, item: string): Promise<void> => {
        await button(sheet(page), "More").tap();
        await page.getByRole("menuitem", { name: item, exact: true }).tap();
      };
      /** What the audit finds on both screens, and what a keyboard would leave out of reach. */
      async function faults(page: Page, what: string, save: string | null): Promise<string[]> {
        const found: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) found.push(`${what} at ${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        if (save !== null) {
          await page.setViewportSize({ width: 390, height: 500 });
          await settled(page, 390);
          await still(page);
          found.push(...(await page.evaluate(outOfReach, save)).problems.map((problem) => `${what} at 390 by 500px: ${problem}`));
        }
        await page.setViewportSize(SCREENS[0]);
        await settled(page, SCREENS[0].width);
        return found;
      }

      it("lists each agent with its next step after Needs you, and its sheet has that step in the foot", async () => {
        await withSetup({}, async (page) => {
          // The rows come with a chunk of their own, and reading them all does not wait for one.
          await setting(page).locator("[data-record]").first().waitFor();
          const rows = await setting(page).locator("[data-record]").allInnerTexts();
          expect(rows.map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
            "kip coder Merge PR #31, checks passed",
            "nova ci-doctor Open PR #32, checks failing, has conflicts",
            "juno role unknown Choose its role, then open the roster PR again",
            "pax reviewer PR #33 merged, waiting for the base branch",
            "vela pr-medic Start it",
          ]);
          const top = async (name: RegExp): Promise<number> => (await boxOf(page.getByRole("region", { name }))).y;
          expect(await top(/^Needs you/)).toBeLessThan(await top(/^Setting up/));
          expect(await top(/^Setting up/)).toBeLessThan(await top(/^Running/));

          const problems = await faults(page, "the page", null);
          for (const [name, step] of [["kip", "Merge PR #31…"], ["nova", "Open PR #32"], ["juno", "Open roster PR again"], ["pax", "Refresh"], ["vela", "Start vela"]] as const) {
            await openRow(page, name);
            const main = sheet(page).locator("[data-sheet-foot]").locator("button, a").filter({ hasText: step });
            expect((await boxOf(main)).height, name).toBeGreaterThanOrEqual(44);
            problems.push(...(await faults(page, name, null)));
            await page.goBack();
            await sheet(page).waitFor({ state: "detached" });
          }
          expect(problems, problems.join("\n")).toEqual([]);
        });
      });

      it("asks before it merges, says why a merge was refused, and shows what a setup run printed", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "kip");
          expect(await sheet(page).getByRole("link", { name: /^PR #31/ }).getAttribute("href")).toBe("https://github.com/acme/kitchen-sink/pull/31");
          await button(sheet(page), "Merge PR #31…").tap();
          await sheet(page).getByRole("heading", { name: "Merge PR #31?" }).waitFor();
          expect(await faults(page, "the merge question", "^Merge into the base branch$")).toEqual([]);
          // Back takes the question away, and nothing was sent.
          await page.goBack();
          await sheet(page).getByRole("heading", { name: "kip", exact: true }).waitFor();
          expect(await asked(page)).toEqual([]);
          await button(sheet(page), "Merge PR #31…").tap();
          await button(sheet(page), "Merge into the base branch").tap();
          await sheet(page).getByText("a check went red").waitFor();
          expect(await asked(page)).toEqual([{ path: "agents/merge", body: { name: "kip", confirm: true } }]);

          await more(page, "Rerun setup");
          await sheet(page).getByRole("list", { name: "Setup steps" }).getByText("install", { exact: true }).waitFor();
          await sheet(page).getByText("Output", { exact: true }).tap();
          await sheet(page).getByText("no space left on device").waitFor();
          expect(await faults(page, "a failed setup", null)).toEqual([]);
          await button(sheet(page), "More").tap();
          await page.getByRole("menuitem", { name: "Retry labels" }).waitFor();
        });
      });

      it("says what Cancel removes, and keeps its answer in the sheet once the agent is gone", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "vela");
          await more(page, "Retire vela…");
          await sheet(page).getByText("open a PR taking it off the roster").waitFor();
          expect(await sheet(page).getByRole("checkbox").count()).toBe(0);
          await button(sheet(page), "Keep").tap();
          await sheet(page).getByRole("heading", { name: "vela", exact: true }).waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });

          await openRow(page, "kip");
          await more(page, "Cancel kip…");
          for (const line of ["remove its worktree", "close PR #31 and delete its branch"]) await sheet(page).getByText(line, { exact: true }).waitFor();
          await sheet(page).getByRole("checkbox").tap();
          expect(await faults(page, "the cancel question", "^Cancel kip$")).toEqual([]);
          await button(sheet(page), "Cancel kip").tap();
          await sheet(page).getByText("Cancelled kip", { exact: true }).waitFor();
          await sheet(page).getByText("This is no longer in the list.", { exact: false }).waitFor();
          expect(await asked(page)).toEqual([{ path: "agents/delete", body: { name: "kip", confirm: true, deleteLabels: true } }]);
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          expect(await setting(page).locator("[data-record]").count()).toBe(4);
        });
      });

      it("starts an agent from its sheet, which closes, and opens the setup dialog over it", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "vela");
          await button(sheet(page), "Open setup").tap();
          await dialog(page).getByRole("heading", { name: "Setting up vela" }).waitFor();
          await still(page);
          expect(await faults(page, "the setup dialog", "^Start vela$")).toEqual([]);
          await button(dialog(page), "Close").tap();
          await dialog(page).waitFor({ state: "detached" });
          await button(sheet(page), "Start vela").tap();
          await sheet(page).waitFor({ state: "detached" });
          await page.getByText("Started vela", { exact: true }).waitFor();
        });
      });

      it("fits Add agent on one screen, with no keyboard until a field is tapped", async () => {
        await withSetup({}, async (page) => {
          await page.getByRole("button", { name: "Add agent" }).tap();
          await dialog(page).waitFor();
          await still(page);
          expect(await page.evaluate(() => document.activeElement?.getAttribute("data-slot"))).toBe("dialog-content");
          const roles = dialog(page).getByRole("group", { name: "New agent role" }).getByRole("button");
          expect(await roles.count()).toBe(8);
          const create = button(dialog(page), "Create agent");
          const scroller = await boxOf(dialog(page).locator("form").locator(".."));
          for (const part of [page.locator("#new-agent-name"), ...(await roles.all())]) {
            const { y, height } = await boxOf(part);
            expect(y).toBeGreaterThanOrEqual(scroller.y);
            expect(y + height).toBeLessThanOrEqual(scroller.y + scroller.height);
          }
          const foot = await boxOf(create);
          expect(foot.y).toBeGreaterThanOrEqual(scroller.y + scroller.height);
          expect(foot.y + foot.height).toBeLessThanOrEqual(SCREENS[0].height);

          // A role is one line until it is picked.
          const reviewer = roles.filter({ hasText: "reviewer" });
          const { height: line } = await boxOf(reviewer);
          expect(line).toBeLessThanOrEqual(46);
          await reviewer.tap();
          expect((await boxOf(reviewer)).height).toBeGreaterThan(line);
          await reviewer.getByText(/advisory summary comment/).waitFor();

          expect(await dialog(page).getByText(/Taken:/).count()).toBe(0);
          await page.locator("#new-agent-name").fill("ada");
          await dialog(page).getByText(/^ada is taken\. Taken: ada, /).waitFor();
          expect(await create.isDisabled()).toBe(true);
          await page.locator("#new-agent-name").fill("zed");
          expect(await dialog(page).getByText(/Taken:/).count()).toBe(0);

          const makes = dialog(page).getByRole("button", { name: /^Create agent will make/ });
          expect(await makes.getAttribute("aria-expanded")).toBe("false");
          await makes.tap();
          await dialog(page).getByText("zed-wip, zed-blocked, zed-done").waitFor();
          expect(await faults(page, "add agent, all of it open", "^Create agent$")).toEqual([]);
        });
      });

      it("counts the agents on an older model on a closed fold, and answers from it", async () => {
        await withSetup({ pending: [] }, async (page) => {
          expect(await setting(page).count()).toBe(0);
          const fold = page.getByRole("button", { name: /^Model updates/ });
          await fold.waitFor();
          expect(await fold.getAttribute("aria-expanded")).toBe("false");
          expect(await fold.innerText()).toMatch(/3 agents run an older model, 1 not asking$/);
          expect((await boxOf(fold)).y).toBeGreaterThan((await boxOf(page.getByRole("button", { name: "Add agent" }))).y);
          expect((await boxOf(fold)).y).toBeLessThan((await boxOf(page.getByText("Triage", { exact: true }).last())).y);
          await fold.tap();
          const list = page.getByRole("list", { name: "Agents on an older model" });
          await list.waitFor();
          expect(await faults(page, "the fold", null)).toEqual([]);
          await list.getByRole("button", { name: "Update", exact: true }).first().tap();
          await page.getByRole("list", { name: "Waiting for the next start" }).getByText(/^ada: moved 1 stage/).waitFor();
          // Its row stays until the list is read again, and the next tap is for the one after it.
          await expect.poll(() => fold.innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/2 agents run an older model, 1 not asking$/);
          await page.getByRole("button", { name: "Update", exact: true }).first().tap();
          // Everybody moved or stays by choice: the count is down to the pinned one.
          await expect.poll(() => fold.innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/1 agent runs an older model, not asking$/);
          expect((await asked(page)).map(({ body }) => body)).toEqual([{ block: "ada", answer: "update" }, { block: "bo", answer: "update" }]);
        });
      });

      it("says on the row that a command failed until its sheet was opened, then the next step again", async () => {
        await withSetup({}, async (page) => {
          const row = page.locator('[data-record="setting-up:kip"]');
          await page.evaluate(() => {
            const steered = window as unknown as Asked;
            steered.__hold = new Promise((resolve) => (steered.__release = resolve));
          });
          await openRow(page, "kip");
          await more(page, "Rerun setup");
          await sheet(page).getByText("Working…").waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          await row.getByText("Command sent, waiting for its answer").waitFor();
          await page.evaluate(() => (window as unknown as Asked).__release!());
          await row.getByText("Command failed, open to see why").waitFor();
          await openRow(page, "kip");
          await sheet(page).getByRole("list", { name: "Setup steps" }).waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          await row.getByText("Merge PR #31, checks passed").waitFor();
        });
      });

      it("takes the merge question away when the checks turn red under it", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "kip");
          await button(sheet(page), "Merge PR #31…").tap();
          await button(sheet(page), "Merge into the base branch").waitFor();
          const red = PENDING.map((agent) => (agent.name === "kip" ? { ...agent, pr: pr(31, { checks: "failing" }) } : agent));
          await page.evaluate((next) => (window as unknown as Asked).__list(next), red);
          await sheet(page).getByRole("heading", { name: "kip", exact: true }).waitFor();
          await sheet(page).locator("[data-sheet-foot]").getByRole("link", { name: "Open PR #31" }).waitFor();
          expect(await asked(page)).toEqual([]);
        });
      });

      it("shows why Create was refused above a keyboard, with every role in reach", async () => {
        await withSetup({}, async (page) => {
          await page.getByRole("button", { name: "Add agent" }).tap();
          await dialog(page).waitFor();
          await page.setViewportSize({ width: 390, height: 500 });
          await settled(page, 390);
          await still(page);
          const inView = async (part: Locator): Promise<void> => {
            const { y, height } = await boxOf(part);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(y + height).toBeLessThanOrEqual(500);
          };
          for (const role of await dialog(page).getByRole("group", { name: "New agent role" }).getByRole("button").all()) {
            await role.tap();
            expect(await role.getAttribute("aria-pressed")).toBe("true");
          }
          await button(dialog(page), "Create agent").tap();
          const why = dialog(page).getByText("origin still has a branch of that name");
          await why.waitFor();
          await settled(page, 390);
          await inView(why);
          await inView(button(dialog(page), "Create agent"));
        });
      });

      it("shows the agents while the code that adds one is still on its way", async () => {
        const context = await phone();
        let held = 0;
        await context.route(/\/agents-[^/]+\.js$/, () => void held++);
        await withSetup(
          {},
          async (page) => {
            await page.getByRole("region", { name: /^Needs you/ }).waitFor();
            await page.getByRole("region", { name: /^Running/ }).waitFor();
            await expect.poll(() => held, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
            expect(await setting(page).count()).toBe(0);
          },
          context,
        );
      });

      it("has no fold and no group when there is nothing to say", async () => {
        await withSetup({ pending: [], older: [] }, async (page) => {
          await page.getByRole("region", { name: /^Needs you/ }).waitFor();
          expect(await setting(page).count()).toBe(0);
          expect(await page.getByText("Model updates", { exact: true }).count()).toBe(0);
        });
      });

      it("keeps the cards, the panel and the dialog on a wide screen, and the dialog when the screen turns", async () => {
        const wide = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        await withSetup(
          {},
          async (page) => {
            const cards = page.locator('[aria-label="Agents being set up"]');
            await cards.waitFor();
            expect(await setting(page).count()).toBe(0);
            for (const name of ["Merge PR #31…", "Start vela", "Refresh"]) await button(cards, name).waitFor();
            await page.locator('[data-slot="card-title"]').getByText("Model updates", { exact: true }).waitFor();
            await page.getByRole("button", { name: "Add agent" }).click();
            await dialog(page).getByText(/Taken: /).waitFor();
            expect(await page.evaluate(() => document.activeElement?.id)).toBe("new-agent-name");
            await dialog(page).getByText("Create agent will make", { exact: true }).waitFor();
            await dialog(page).getByText(/^reviews open pull requests/).waitFor();
            await page.locator("#new-agent-name").fill("zed");
            await page.setViewportSize(SCREENS[0]);
            // By its id: what is behind an open dialog has no role.
            await page.locator("#agents-setting-up").waitFor({ state: "attached" });
            expect(await page.locator("#new-agent-name").inputValue()).toBe("zed");
          },
          wide,
        );
      });
    });

    it("the help of a dialog opened from the sidebar shows on a tap", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await openSheet(page, ofProject("/"), SHEETS.find(({ sheet }) => sheet === "add project, from the sidebar")!.open);
        await page.locator('[data-slot="dialog-content"]').getByRole("button", { name: /^About/ }).first().tap();
        await page.locator('[data-slot="tooltip-content"]').waitFor();
      } finally {
        await context.close();
      }
    });

    it("a tap on a help button shows its text, and a second tap hides it", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/settings/gates")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const help = page.getByRole("button", { name: "About Required CI checks" });
        const text = page.locator('[data-slot="tooltip-content"]');
        await help.tap();
        await text.waitFor();
        expect(await text.innerText()).toContain("must be green before a loop's PR merges");
        await help.tap();
        await text.waitFor({ state: "detached" });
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
});
