// @vitest-environment node
/**
 * Every page of the demo renders in every project, in a real browser (#106).
 *
 * The demo is a static folder (`bun dashboard/demo/build.ts`) whose boot puts
 * a simulated factory behind the shell's own `/api` reads. A unit test of the
 * router proves a route answers; only a browser proves the shell, as built,
 * draws each page from those answers without an error state. So this suite
 * builds the folder, serves it from a tiny static server (any unknown path
 * gets `index.html`, as a static host's fallback does), and clicks through
 * every page of every seeded project in headless chromium.
 *
 * The demo answers `/api` inside the page (`boot.ts` assigns `window.fetch`),
 * so those calls never reach the network and Playwright cannot see them. An
 * init script turns `window.fetch` into an accessor whose setter wraps the
 * function boot assigns, and records every same-origin `/api/...` call that
 * was not answered with a 2xx: method, path, status and the body's message.
 *
 * Every wait is a bounded predicate, never a fixed sleep (AGENTS.md, house
 * rule 4). A project's failures are collected and reported together, with the
 * URL and the recorded calls, so one run shows them all.
 *
 * The projects are walked two at a time, each in a browser context of its
 * own (its own page, world and failure lists). One after another on one page
 * they took 130 of this file's 144 s, and the file was the last to finish in
 * every full run of the suite on an idle host: the whole suite took as long
 * as this file did.
 *
 * The browser is Playwright's chromium, found by `e2e-chromium.ts`; with none
 * on the host the suite is skipped, except on CI: there this suite is
 * the demo's gate, so a CI host without a browser fails rather than passing
 * with no page visited.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { findChromium } from "../e2e-chromium";
import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { SHOWCASE_ID } from "./page-context";
import { DEMO_CLOCK_PATH } from "./router";
import { DEMO_PROJECT_IDS } from "./world";

subprocessSuite("builds the demo with bun, serves it and drives a headless chromium", 240_000);

/**
 * How many projects are walked at once: two. Each is a renderer drawing pages
 * against a 30s render budget and a 150s project deadline, on a host that may
 * be carrying the loops. Measured at a load average of 60-75 on 16 cores: two
 * at a time left a project's time where it was (52s at worst, 50s one after
 * another), while three took the slowest project to 135s of its 150s.
 */
vi.setConfig({ maxConcurrency: 2 });

const CHROMIUM = findChromium();

/** The project pages under `/p/<id>/`, besides the agents page at `/p/<id>/` itself. */
const PROJECT_PAGES = [
  "notifications",
  "usage",
  "backlog",
  "ci",
  "learnings",
  "evals",
  "ownership",
  "reconciliation",
  "labels",
  "automations",
  "connectors",
  "settings",
  "states",
];

/**
 * What a page draws when a read failed or a view is missing (ui/app.tsx, ui/lazy.tsx).
 * A refused row's 501 carries its own reason, so the unanswered-call recorder below
 * guards it, not this text.
 */
const ERROR_STATE = /could not be read|did not load|Could not load/i;

/**
 * Where an error state is the point of the page, not a failure: the States
 * gallery draws every state the shell has, and `kitchen-sink` (`showcase.ts`)
 * holds an example of each in place, unreadable connectors and logs among
 * them. Their reads must still all be answered; only the drawn text is exempt.
 */
const drawsErrorsOnPurpose = (path: string): boolean => path.endsWith("/states") || path.startsWith(`/p/${SHOWCASE_ID}/`);

/** Where boot.ts keeps the visitor's world. */
const STORAGE_KEY = "software-factory.demo";

/** How long a page may take to finish drawing on a loaded host. */
const RENDER_TIMEOUT_MS = 30_000;

/**
 * How long one project's click-through may keep visiting pages, of its 240s
 * budget. A visit can take a navigation and a render wait, 60s at worst, so
 * past this the test stops visiting and reports what it skipped rather than
 * being killed before it says anything.
 */
const PROJECT_DEADLINE_MS = 150_000;

/** At 60x, how much faster than real time the simulated clock must at least run: a floor, not the exact speed. */
const MIN_SPEEDUP = 20;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/** A same-origin `/api` call the demo did not answer with a 2xx. */
interface Unanswered {
  method: string;
  path: string;
  status: number;
  message: string;
}

declare global {
  interface Window {
    __demoUnanswered?: Unanswered[];
    /** Set on the document before Reset, so the test knows when a new one replaced it. */
    __beforeReset?: boolean;
  }
}

/**
 * Runs before boot.ts on every document: `window.fetch` becomes an accessor,
 * and whatever is assigned to it is wrapped so an unanswered `/api` call is
 * recorded. A thrown abort is the page leaving a read, not a failure.
 */
function recordUnanswered(): void {
  const calls: Unanswered[] = [];
  window.__demoUnanswered = calls;
  const wrap = (fn: typeof window.fetch): typeof window.fetch =>
    // Bun's `fetch` type carries `preconnect`; the page's fetch is a plain function.
    (async function recorded(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      let url: URL | null = null;
      try {
        url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input, window.location.href);
      } catch {
        url = null;
      }
      const isApi = url !== null && url.origin === window.location.origin && url.pathname.startsWith("/api/");
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      try {
        const response = await fn(input, init);
        if (isApi && (response.status < 200 || response.status > 299)) {
          let message = "";
          try {
            const text = await response.clone().text();
            try {
              const body = JSON.parse(text) as { message?: unknown };
              message = typeof body.message === "string" ? body.message : text.slice(0, 200);
            } catch {
              message = text.slice(0, 200);
            }
          } catch {
            message = "(unreadable body)";
          }
          calls.push({ method, path: url!.pathname + url!.search, status: response.status, message });
        }
        return response;
      } catch (error) {
        const aborted = error instanceof DOMException && error.name === "AbortError";
        if (isApi && !aborted) calls.push({ method, path: url!.pathname + url!.search, status: 0, message: String(error) });
        throw error;
      }
    }) as typeof window.fetch;
  let current: typeof window.fetch = wrap(window.fetch);
  Object.defineProperty(window, "fetch", {
    configurable: true,
    get: () => current,
    set: (fn: typeof window.fetch) => {
      current = wrap(fn);
    },
  });
}

const scratch = mkdtempSync(join(tmpdir(), "ralph-demo-click-"));
const dist = join(scratch, "dist");
let server: Server | null = null;
let origin = "";
let browser: Browser | null = null;
/**
 * One page and what went wrong on it since the last drain: same-origin
 * non-/api requests that failed or answered non-2xx, and uncaught page errors.
 */
interface Session {
  context: BrowserContext;
  page: Page;
  networkFailures: string[];
  pageErrors: string[];
}

/** The page the one-at-a-time tests share, and with it one world. */
let shared: Session | null = null;

/** A page in a browser context of its own: its own world, recorder and failure lists. */
async function openSession(): Promise<Session> {
  const context = await browser!.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript(recordUnanswered);
  const page = await context.newPage();
  const session: Session = { context, page, networkFailures: [], pageErrors: [] };
  page.on("pageerror", (error) => session.pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    const reason = request.failure()?.errorText ?? "";
    // A navigation away aborts the reads still in flight: that is the page leaving, not a failure.
    if (url.origin !== origin || url.pathname.startsWith("/api/") || reason.includes("ERR_ABORTED")) return;
    session.networkFailures.push(`request failed ${request.method()} ${url.pathname} (${reason})`);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== origin || url.pathname.startsWith("/api/")) return;
    if (response.status() < 200 || response.status() > 299) session.networkFailures.push(`${response.status()} for ${url.pathname}`);
  });
  return session;
}

/** The network failures and page errors since the last drain, as problems of `where`; both lists are emptied. */
function drain(session: Session, where: string): string[] {
  const problems = [...session.networkFailures.map((failure) => `${where}: ${failure}`), ...session.pageErrors.map((error) => `${where}: page error ${error}`)];
  session.networkFailures = [];
  session.pageErrors = [];
  return problems;
}

/** Serves the built folder: the file at the path, else `index.html` (the build's links are absolute). */
function serve(root: string): Promise<string> {
  const index = join(root, "index.html");
  server = createServer((request, response) => {
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      pathname = "/";
    }
    const candidate = normalize(join(root, pathname));
    const inside = candidate === root || candidate.startsWith(root + sep);
    const file = inside && existsSync(candidate) && statSync(candidate).isFile() ? candidate : index;
    response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => {
      const address = server!.address();
      if (address === null || typeof address === "string") reject(new Error("the static server has no port"));
      else resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

/** Waits until `#root` has drawn text and no skeleton is left; false if it never did in time. */
async function rendered(target: Page): Promise<boolean> {
  try {
    await target.waitForFunction(
      () => {
        const root = document.getElementById("root");
        if (root === null || root.innerText.trim() === "") return false;
        return root.querySelector('[data-slot="skeleton"]') === null;
      },
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: 100 },
    );
    return true;
  } catch {
    return false;
  }
}

/** The visible error-state lines on the page, if any. */
async function errorStates(target: Page): Promise<string[]> {
  const text = await target.evaluate(() => document.body.innerText);
  return text.split("\n").filter((line) => ERROR_STATE.test(line)).map((line) => line.trim());
}

/** The unanswered /api calls the current document recorded. */
async function unansweredCalls(target: Page): Promise<Unanswered[]> {
  return await target.evaluate(() => window.__demoUnanswered ?? []);
}

const describeCall = (call: Unanswered): string => `${call.method} ${call.path} -> ${call.status} ${call.message}`;

/** Opens one URL and returns what went wrong on it: an error state, a page that never drew, unanswered calls. */
async function visit(session: Session, path: string): Promise<{ problems: string[]; drew: boolean }> {
  const target = session.page;
  const problems: string[] = [];
  await target.goto(`${origin}${path}`);
  const drew = await rendered(target);
  if (!drew) problems.push(`${path}: did not finish rendering in ${RENDER_TIMEOUT_MS}ms`);
  if (!drawsErrorsOnPurpose(path)) for (const line of await errorStates(target)) problems.push(`${path}: error state "${line}"`);
  for (const call of await unansweredCalls(target)) problems.push(`${path}: unanswered ${describeCall(call)}`);
  problems.push(...drain(session, path));
  return { problems, drew };
}

/** The demo's clock, read in the page through the demo's own fetch (`DEMO_CLOCK_PATH`). */
async function demoClock(target: Page): Promise<{ speed: number; paused: boolean; elapsedMs: number }> {
  return await target.evaluate(async (path) => {
    const response = await fetch(path);
    return (await response.json()) as { speed: number; paused: boolean; elapsedMs: number };
  }, DEMO_CLOCK_PATH);
}

/**
 * Waits until the sheet a click opened has drawn: content with text and no
 * skeleton left (a lazy chunk or a read still loading). Then returns what
 * went wrong in it: error-state text inside it, unanswered calls, network
 * failures and page errors.
 */
async function sheetProblems(session: Session, name: string): Promise<string[]> {
  const target = session.page;
  const problems: string[] = [];
  const sheet = target.locator('[data-slot="sheet-content"]');
  try {
    await target.waitForFunction(
      () => {
        const content = document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
        if (content === null || content.innerText.trim() === "") return false;
        return content.querySelector('[data-slot="skeleton"]') === null;
      },
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: 100 },
    );
  } catch {
    problems.push(`${name}: the sheet did not finish drawing in ${RENDER_TIMEOUT_MS}ms`);
  }
  const text = (await sheet.count()) > 0 ? await sheet.first().innerText() : "";
  for (const line of text.split("\n").filter((entry) => ERROR_STATE.test(entry))) problems.push(`${name}: error state "${line.trim()}"`);
  for (const call of await unansweredCalls(target)) problems.push(`${name}: unanswered ${describeCall(call)}`);
  problems.push(...drain(session, name));
  return problems;
}

describe.runIf(CHROMIUM === null && [process.env.GITHUB_ACTIONS, process.env.BUILDKITE].some((value) => (value ?? "") !== ""))("the demo gate on CI", () => {
  it("has a chromium to click through with", () => {
    expect.fail(
      "no chromium on this CI host, so the demo click-through would be skipped: " +
        "install one with `bun x playwright-core install chromium` or point RALPH_TEST_E2E_CHROMIUM at one",
    );
  });
});

describe.skipIf(CHROMIUM === null)("the built demo in a browser", () => {
  beforeAll(async () => {
    execFileSync(bunPath(), [join(import.meta.dirname, "build.ts"), dist], { stdio: "pipe" });
    origin = await serve(dist);
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
    shared = await openSession();
  });

  afterAll(async () => {
    await shared?.context.close();
    await browser?.close();
    await new Promise<void>((resolve) => (server === null ? resolve() : server.close(() => resolve())));
    rmSync(scratch, { recursive: true, force: true });
  });

  it("shows the demo banner and every seeded project in the rail", async () => {
    const target = shared!.page;
    // Only that it drew: what each page shows is the per-project test's to judge.
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    const banner = target.locator("[data-demo-banner]");
    await expect.poll(() => banner.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await banner.innerText()).toContain("Demo");

    const railIds = async (): Promise<string[]> =>
      await target.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Projects"] a')]
          .filter((link) => link.getAttribute("aria-label") !== "All projects")
          .map((link) => /\/p\/([^/]+)/.exec(new URL(link.href).pathname)?.[1] ?? link.innerText.trim()),
      );
    // The AC's six is a floor; the seeded world has every one of DEMO_PROJECT_IDS.
    await expect.poll(async () => (await railIds()).length, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(6);
    const ids = await railIds();
    for (const id of DEMO_PROJECT_IDS) expect(ids, `the rail lacks ${id}`).toContain(id);
  });

  it("changes what it shows over time at 60x", async () => {
    const target = shared!.page;
    const speedSelect = "[data-demo-banner] select";
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.locator(speedSelect).isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    // The world is shared with the tests after this one: its speed goes back as it was.
    const speedBefore = await target.inputValue(speedSelect);
    try {
      await target.selectOption(speedSelect, "60");
      await expect.poll(() => target.inputValue(speedSelect), { timeout: RENDER_TIMEOUT_MS }).toBe("60");
      await expect.poll(async () => (await demoClock(target)).speed, { timeout: RENDER_TIMEOUT_MS }).toBe(60);

      // The control did something: the simulated clock runs well ahead of the real one.
      // Real time is read around each clock read, so a slow read only makes the bar higher.
      const realStart = Date.now();
      const simStart = (await demoClock(target)).elapsedMs;
      let last = { real: 0, sim: 0 };
      await expect
        .poll(
          async () => {
            const sim = (await demoClock(target)).elapsedMs - simStart;
            const real = Date.now() - realStart;
            last = { real, sim };
            return real >= 1_000 && sim >= MIN_SPEEDUP * real;
          },
          { timeout: 60_000, interval: 250, message: `the simulated clock did not run ${MIN_SPEEDUP}x faster than real time: ${JSON.stringify(last)}` },
        )
        .toBe(true);

      const before = await target.locator("#root").innerText();
      await expect.poll(() => target.locator("#root").innerText(), { timeout: 60_000, interval: 500 }).not.toBe(before);
    } finally {
      await target.selectOption(speedSelect, speedBefore);
      await expect.poll(() => target.inputValue(speedSelect), { timeout: RENDER_TIMEOUT_MS }).toBe(speedBefore);
    }
  });

  // Two at a time (maxConcurrency above), each project in a context of its own.
  it.concurrent.each([...DEMO_PROJECT_IDS])("renders every page of %s with no error state and no unanswered call", async (id) => {
    const session = await openSession();
    const target = session.page;
    const problems: string[] = [];
    const started = Date.now();
    // Why the test stopped visiting, once it has; the pages it then skipped.
    let stopped: string | null = null;
    const skipped: string[] = [];
    let undrawnInARow = 0;
    const go = async (path: string): Promise<void> => {
      if (stopped === null && Date.now() - started >= PROJECT_DEADLINE_MS) stopped = `the project's ${PROJECT_DEADLINE_MS / 1000}s deadline passed`;
      if (stopped !== null) {
        skipped.push(path);
        return;
      }
      const visited = await visit(session, path);
      problems.push(...visited.problems);
      undrawnInARow = visited.drew ? 0 : undrawnInARow + 1;
      if (undrawnInARow >= 2) stopped = "two pages in a row did not finish rendering";
    };
    try {
      await go(`/p/${id}/`);
      for (const name of PROJECT_PAGES) await go(`/p/${id}/${name}`);

      // The project's loops, read in the page through the demo's own fetch.
      const loops = await target.evaluate(async (project) => {
        const response = await fetch(`/api/p/${project}/loops`);
        if (!response.ok) return null;
        const body = (await response.json()) as { loops?: { loop?: unknown }[] };
        return (body.loops ?? []).map((entry) => entry.loop).filter((loop): loop is string => typeof loop === "string");
      }, id);
      if (loops === null) problems.push(`/p/${id}/: GET /api/p/${id}/loops did not answer`);
      // The first project runs a crew: an empty list would mean no loop page was visited at all.
      if (id === DEMO_PROJECT_IDS[0] && loops?.length === 0) problems.push(`/p/${id}/: GET /api/p/${id}/loops listed no loop`);
      for (const loop of loops ?? []) await go(`/p/${id}/loops/${encodeURIComponent(loop)}`);

      await go(`/p/${id}/intake`);
      // The unscoped pages, once, with the first project.
      if (id === DEMO_PROJECT_IDS[0]) {
        await go("/factory");
        await go("/settings");
      }
      if (stopped !== null) problems.push(`/p/${id}/: stopped visiting because ${stopped}; skipped ${skipped.length === 0 ? "nothing" : skipped.join(", ")}`);
    } finally {
      await session.context.close();
    }
    expect(problems).toEqual([]);
  });

  it("draws the lineup editor and the difficulty routing sheet, each opened by a click", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    // The first project whose roster has a coder, read through the demo's own fetch.
    const found = await target.evaluate(async (ids) => {
      for (const project of ids) {
        const response = await fetch(`/api/p/${project}/agents`);
        if (!response.ok) continue;
        const body = (await response.json()) as { roster?: { name: string; role: string }[] };
        const coder = (body.roster ?? []).find((entry) => entry.role === "coder");
        if (coder !== undefined) return { project, loop: coder.name };
      }
      return null;
    }, [...DEMO_PROJECT_IDS]);
    expect(found, "no demo project has a coder loop").not.toBeNull();
    const { project, loop } = found!;
    await target.goto(`${origin}/p/${project}/`);
    expect(await rendered(target)).toBe(true);
    drain(shared!, "before the sheets");
    const sheet = target.locator('[data-slot="sheet-content"]');
    const problems: string[] = [];

    // The lineup editor: the loop's context menu (`controls.tsx`, the "<loop> actions"
    // trigger around its agent card, and around its sidebar row: either opens the
    // same menu), whose Models item opens the "Model lineup" sheet.
    const card = target.locator(`[tabindex="0"][aria-label="${loop} actions"]`).first();
    await expect.poll(() => card.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    await card.click({ button: "right" });
    await target.getByRole("menuitem", { name: /^Models/ }).click();
    await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await sheet.innerText()).toContain("Model lineup");
    problems.push(...(await sheetProblems(shared!, `/p/${project}/ lineup editor of ${loop}`)));
    await target.keyboard.press("Escape");
    await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);

    // The difficulty routing sheet (`JavSettings`): the header's Agents menu
    // (`agents-menu.tsx`, a button named "Agents: …"), then its Difficulty routing item.
    await target.getByRole("button", { name: /^Agents:/ }).click();
    await target.getByRole("menuitem", { name: /Difficulty routing/ }).click();
    await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await sheet.innerText()).toContain("Difficulty routing");
    problems.push(...(await sheetProblems(shared!, `/p/${project}/ difficulty routing`)));
    await target.keyboard.press("Escape");
    await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);

    expect(problems).toEqual([]);
  });

  // The save below changes the shared world's models.json; the reset test after
  // this one throws that world away, so no later test reads the saved lineup.
  it("keeps a lineup edit across closing the sheet, then saves it, in the kitchen-sink project", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${SHOWCASE_ID}/`);
    expect(await rendered(target)).toBe(true);
    // A coder of the kitchen-sink roster, read through the demo's own fetch.
    const loop = await target.evaluate(async (project) => {
      const response = await fetch(`/api/p/${project}/agents`);
      if (!response.ok) return null;
      const body = (await response.json()) as { roster?: { name: string; role: string }[] };
      return (body.roster ?? []).find((entry) => entry.role === "coder")?.name ?? null;
    }, SHOWCASE_ID);
    expect(loop, `the ${SHOWCASE_ID} project has no coder loop`).not.toBeNull();
    drain(shared!, "before the lineup sheet");
    const sheet = target.locator('[data-slot="sheet-content"]');
    // The save bar: its live region holds the change count, the verdict and the saved line.
    const bar = sheet.locator('[aria-live="polite"]').first();
    // The executor, not the orchestrator: its save is "Save lineup", not "Save for next start".
    const model = sheet.getByRole("combobox", { name: "Executor model" });
    const problems: string[] = [];

    const open = async (): Promise<void> => {
      const card = target.locator(`[tabindex="0"][aria-label="${loop} actions"]`).first();
      await expect.poll(() => card.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      await card.click({ button: "right" });
      await target.getByRole("menuitem", { name: /^Models/ }).click();
      await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      // The models are asked of the harnesses first: the cell is a Select once they answered.
      await expect.poll(() => model.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    };
    const close = async (): Promise<void> => {
      await target.keyboard.press("Escape");
      await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    };

    await open();
    problems.push(...(await sheetProblems(shared!, `/p/${SHOWCASE_ID}/ lineup editor of ${loop}`)));
    const before = (await model.innerText()).trim();

    // Another model of the executor's list: the first option that is not the one shown, nor "Other id…".
    await model.click();
    const options = target.getByRole("option");
    await expect.poll(() => options.count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(1);
    const texts = await options.allInnerTexts();
    const pick = texts.findIndex((text) => text.trim() !== "Other id…" && !text.includes(before));
    expect(pick, `no other executor model to pick than ${before}: ${texts.join(" | ")}`).toBeGreaterThanOrEqual(0);
    await options.nth(pick).click();
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).not.toBe(before);
    const chosen = (await model.innerText()).trim();

    // The bar counts the change, and the preview (after its debounce) calls the draft valid.
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("1 unsaved change");
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("Valid");

    // Closing the sheet keeps the draft: reopened, the edit and its count are still there.
    await close();
    await open();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("1 unsaved change");
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).toBe(chosen);

    // Saved, the bar says so.
    const save = sheet.getByRole("button", { name: "Save lineup" });
    await expect.poll(() => save.isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    await save.click();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("Saved 1 change at");

    // Reopened after the save: nothing unsaved, and the cell shows the saved model.
    await close();
    await open();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("No unsaved changes");
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).toBe(chosen);
    problems.push(...(await sheetProblems(shared!, `/p/${SHOWCASE_ID}/ lineup editor of ${loop}, after the save`)));
    await close();

    expect(problems).toEqual([]);
  });

  // Before the reset, like the saves above: the panel's tabs are kept in this browser.
  it("works the side panel's tabs with the keyboard alone (#627)", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/backlog`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("button", { name: "Toggle side panel" }).click();
    const panel = target.getByRole("complementary", { name: "Side panel" });
    const tabs = panel.getByRole("tab");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(2);
    /** What has focus, the selected tab, and the tab that names the panel's body. */
    const at = () =>
      target.evaluate(() => {
        const aside = document.querySelector('aside[aria-label="Side panel"]')!;
        const selected = aside.querySelector('[role="tab"][aria-selected="true"]');
        const body = aside.querySelector('[role="tabpanel"]');
        return {
          focus: (document.activeElement?.getAttribute("title") ?? document.activeElement?.textContent ?? "").trim(),
          selected: selected?.getAttribute("title") ?? null,
          labelled: body !== null && selected !== null && body.getAttribute("aria-labelledby") === selected.id,
        };
      });
    const titles = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("title") ?? ""));
    const on = (title: string | undefined) => ({ focus: title, selected: title, labelled: true });

    // One Tab press, from the control before the strip, reaches the active tab; one more, its close button.
    await target.getByRole("separator").focus();
    await target.keyboard.press("Tab");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[1]));
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("End");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[1]));

    await target.keyboard.press("Delete");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("Tab");
    expect(await target.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(`Close ${titles[0]}`);
    // The last tab closed: focus is on the launcher's first list, and nothing is a tab panel.
    await target.keyboard.press("Enter");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual({ focus: titles[0], selected: null, labelled: false });
  });

  it("moves between the ticket drawer's tabs with the arrow keys (#627)", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await target.getByRole("tab", { name: "Pipeline" }).click();
    await target.locator("[data-chip] > .font-mono").first().click();
    const drawer = target.locator('[data-slot="sheet-content"]');
    const strip = drawer.getByRole("tablist", { name: "Ticket views" });
    await expect.poll(() => strip.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    /** The focused tab's words, when it is also the selected one and names the drawer's body. */
    const at = () =>
      target.evaluate(() => {
        const focused = document.activeElement;
        const body = focused === null ? null : document.getElementById(focused.getAttribute("aria-controls") ?? "");
        const shown = focused?.getAttribute("aria-selected") === "true" && body?.getAttribute("aria-labelledby") === focused.id;
        return shown ? (focused?.textContent ?? "").trim() : null;
      });
    await strip.getByRole("tab", { name: /^Ticket/ }).focus();
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Ticket #/);
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toBe("Pipeline");
    await target.keyboard.press("Home");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Ticket #/);
  });

  it("scrolls and unfolds a pipeline column in place, and switches rows in one click", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await target.getByRole("tab", { name: "Pipeline" }).click();
    const rowOf = (id: string) => target.locator(`[data-pipeline-row="${id}"]`);
    const openRows = () =>
      target.locator("[data-pipeline-row]").evaluateAll((all) =>
        all.filter((row) => row.querySelector('button[aria-label^="Collapse "]') !== null).map((row) => row.getAttribute("data-pipeline-row")),
      );
    // The showcase has the most in flight, so it is drawn first and is the tallest row open: folding it moves the rest the most.
    const upper = SHOWCASE_ID;
    const lower = DEMO_PROJECT_IDS[0]!;
    await expect.poll(() => rowOf(lower).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);

    await rowOf(upper).getByRole("button", { name: `Expand ${upper}` }).click();
    await expect.poll(openRows, { timeout: RENDER_TIMEOUT_MS }).toEqual([upper]);
    // The open row folds as the one below opens: the click must not be lost to the rows moving.
    await rowOf(lower).getByRole("button", { name: `Expand ${lower}` }).click();
    await expect.poll(openRows, { timeout: RENDER_TIMEOUT_MS }).toEqual([lower]);
    // Its name is under neither the page's header nor the top of the window.
    await expect.poll(() => rowOf(lower).evaluate((row) => row.getBoundingClientRect().top), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(48);

    const queued = rowOf(lower).locator("td").nth(1);
    const cards = () => queued.locator("button:not([aria-controls])").count();
    const folded = await cards();
    await queued.getByRole("button", { name: /^\+\d+ more$/ }).first().click();
    const fewer = queued.getByRole("button", { name: "Show fewer" });
    await expect.poll(() => fewer.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
    expect(await cards()).toBeGreaterThan(folded);
    // The column scrolls, and the button that folds the list stays inside what it shows.
    const scrolled = await fewer.evaluate((button) => {
      const column = button.closest(".overflow-y-auto")!;
      column.scrollTop = 200;
      const [box, view] = [button.getBoundingClientRect(), column.getBoundingClientRect()];
      return { top: column.scrollTop, inView: box.top >= view.top && box.bottom <= view.bottom };
    });
    expect(scrolled).toEqual({ top: 200, inView: true });
    await fewer.click();
    await expect.poll(() => fewer.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
  });

  it("gives each page its own browser title, through links, back and forward (#618)", async () => {
    const target = shared!.page;
    const [project, other] = DEMO_PROJECT_IDS;
    const titled = (title: string) => expect.poll(() => target.title(), { timeout: RENDER_TIMEOUT_MS }).toBe(title);
    const backlog = `Backlog · ${project} · Ralph dashboard`;
    await target.goto(`${origin}/p/${project}/backlog`);
    await titled(backlog);
    // From here on every move is in the app: no page load sets the title anew.
    const pages = target.locator('[data-slot="sidebar"]');
    const link = pages.locator(`a[href^="/p/${project}/loops/"]`).first();
    const loop = decodeURIComponent((await link.getAttribute("href"))?.split("/")[4] ?? "");
    expect(loop).not.toBe("");
    await link.click();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await pages.locator(`a[href="/p/${project}/usage"]`).first().click();
    await titled(`Usage · ${project} · Ralph dashboard`);
    await target.goBack();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await target.goBack();
    await titled(backlog);
    await target.goForward();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await titled("All projects · Ralph dashboard");
    await target.goto(`${origin}/p/${other}/backlog`);
    await titled(`Backlog · ${other} · Ralph dashboard`);
  });

  it("resets the demo to a fresh world", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS }).not.toBeNull();
    const before = await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);

    // Reset reloads the page, but it is on a `/p/` URL already: a marker on this
    // document tells the old page from the new one, so the checks below read the new.
    await target.evaluate(() => {
      window.__beforeReset = true;
    });
    await target.getByRole("button", { name: "Reset demo" }).click();
    await expect
      .poll(
        async () => {
          try {
            return await target.evaluate(() => window.__beforeReset === undefined && window.location.pathname.startsWith("/p/"));
          } catch {
            // The document is being replaced mid-read: not there yet.
            return false;
          }
        },
        { timeout: RENDER_TIMEOUT_MS, interval: 100 },
      )
      .toBe(true);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.locator("[data-demo-banner]").isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await errorStates(target)).toEqual([]);
    await expect
      .poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS })
      .not.toBe(before);
    expect(await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).not.toBeNull();
  });
});
