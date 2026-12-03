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
 * The browser is Playwright's chromium, found by `e2e-chromium.ts`; with none
 * on the host the suite is skipped.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { findChromium } from "../e2e-chromium";
import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { SHOWCASE_ID } from "./page-context";
import { DEMO_PROJECT_IDS } from "./world";

subprocessSuite("builds the demo with bun, serves it and drives a headless chromium", 240_000);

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
let context: BrowserContext | null = null;
let page: Page | null = null;
/** Same-origin non-/api requests that failed or answered non-2xx, and uncaught page errors, since the last drain. */
let networkFailures: string[] = [];
let pageErrors: string[] = [];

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
async function visit(target: Page, path: string): Promise<string[]> {
  const problems: string[] = [];
  await target.goto(`${origin}${path}`);
  if (!(await rendered(target))) problems.push(`${path}: did not finish rendering in ${RENDER_TIMEOUT_MS}ms`);
  if (!drawsErrorsOnPurpose(path)) for (const line of await errorStates(target)) problems.push(`${path}: error state "${line}"`);
  for (const call of await unansweredCalls(target)) problems.push(`${path}: unanswered ${describeCall(call)}`);
  for (const failure of networkFailures) problems.push(`${path}: ${failure}`);
  for (const error of pageErrors) problems.push(`${path}: page error ${error}`);
  networkFailures = [];
  pageErrors = [];
  return problems;
}

describe.skipIf(CHROMIUM === null)("the built demo in a browser", () => {
  beforeAll(async () => {
    execFileSync(bunPath(), [join(import.meta.dirname, "build.ts"), dist], { stdio: "pipe" });
    origin = await serve(dist);
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await context.addInitScript(recordUnanswered);
    page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("requestfailed", (request) => {
      const url = new URL(request.url());
      const reason = request.failure()?.errorText ?? "";
      // A navigation away aborts the reads still in flight: that is the page leaving, not a failure.
      if (url.origin !== origin || url.pathname.startsWith("/api/") || reason.includes("ERR_ABORTED")) return;
      networkFailures.push(`request failed ${request.method()} ${url.pathname} (${reason})`);
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin !== origin || url.pathname.startsWith("/api/")) return;
      if (response.status() < 200 || response.status() > 299) networkFailures.push(`${response.status()} for ${url.pathname}`);
    });
  });

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await new Promise<void>((resolve) => (server === null ? resolve() : server.close(() => resolve())));
    rmSync(scratch, { recursive: true, force: true });
  });

  it("shows the demo banner and every seeded project in the rail", async () => {
    const target = page!;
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
    const target = page!;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await target.selectOption("[data-demo-banner] select", "60");
    await expect.poll(() => target.inputValue("[data-demo-banner] select"), { timeout: RENDER_TIMEOUT_MS }).toBe("60");
    const before = await target.locator("#root").innerText();
    await expect.poll(() => target.locator("#root").innerText(), { timeout: 60_000, interval: 500 }).not.toBe(before);
  });

  it.each([...DEMO_PROJECT_IDS])("renders every page of %s with no error state and no unanswered call", async (id) => {
    const target = page!;
    const problems: string[] = [];
    problems.push(...(await visit(target, `/p/${id}/`)));
    for (const name of PROJECT_PAGES) problems.push(...(await visit(target, `/p/${id}/${name}`)));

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
    for (const loop of loops ?? []) problems.push(...(await visit(target, `/p/${id}/loops/${encodeURIComponent(loop)}`)));

    problems.push(...(await visit(target, `/p/${id}/intake`)));
    // The unscoped pages, once, with the first project.
    if (id === DEMO_PROJECT_IDS[0]) {
      problems.push(...(await visit(target, "/factory")));
      problems.push(...(await visit(target, "/settings")));
    }
    expect(problems).toEqual([]);
  });

  it("resets the demo to a fresh world", async () => {
    const target = page!;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS }).not.toBeNull();
    const before = await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);

    await target.getByRole("button", { name: "Reset demo" }).click();
    await target.waitForURL((url) => url.pathname.startsWith("/p/"), { timeout: RENDER_TIMEOUT_MS });
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.locator("[data-demo-banner]").isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await errorStates(target)).toEqual([]);
    await expect
      .poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS })
      .not.toBe(before);
    expect(await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).not.toBeNull();
  });
});
