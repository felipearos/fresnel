/**
 * What the two files that click through the built demo share: the served demo,
 * the browser, the recorder of what went wrong on a page, and the walk over a
 * project's pages. `click-through.e2e.test.ts` says why it is done.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { findChromium } from "../e2e-chromium";
import { bunPath } from "../fixtures";
import { subprocessSuite } from "../../test-support/test-timeouts";
import { RENDER_TIMEOUT_MS, rendered, serve, type BuiltDemo } from "./built-demo";
import { SHOWCASE_ID } from "./page-context";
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

export const CHROMIUM = findChromium();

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
export const ERROR_STATE = /could not be read|did not load|Could not load/i;

/**
 * Where an error state is the point of the page, not a failure: the States
 * gallery draws every state the shell has, and `kitchen-sink` (`showcase.ts`)
 * holds an example of each in place, unreadable connectors and logs among
 * them. Their reads must still all be answered; only the drawn text is exempt.
 */
const drawsErrorsOnPurpose = (path: string): boolean => path.endsWith("/states") || path.startsWith(`/p/${SHOWCASE_ID}/`);

/**
 * How long one project's click-through may keep visiting pages, of its 240s
 * budget. A visit can take a navigation and a render wait, 60s at worst, so
 * past this the test stops visiting and reports what it skipped rather than
 * being killed before it says anything.
 */
const PROJECT_DEADLINE_MS = 150_000;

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
let demo: BuiltDemo | null = null;
export let origin = "";
export let browser: Browser | null = null;
/**
 * One page and what went wrong on it since the last drain: same-origin
 * non-/api requests that failed or answered non-2xx, and uncaught page errors.
 */
export interface Session {
  context: BrowserContext;
  page: Page;
  networkFailures: string[];
  pageErrors: string[];
}

/** A page in a browser context of its own: its own world, recorder and failure lists. */
export async function openSession(): Promise<Session> {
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
export function drain(session: Session, where: string): string[] {
  const problems = [...session.networkFailures.map((failure) => `${where}: ${failure}`), ...session.pageErrors.map((error) => `${where}: page error ${error}`)];
  session.networkFailures = [];
  session.pageErrors = [];
  return problems;
}

/** The visible error-state lines on the page, if any. */
export async function errorStates(target: Page): Promise<string[]> {
  const text = await target.evaluate(() => document.body.innerText);
  return text.split("\n").filter((line) => ERROR_STATE.test(line)).map((line) => line.trim());
}

/** The unanswered /api calls the current document recorded. */
export async function unansweredCalls(target: Page): Promise<Unanswered[]> {
  return await target.evaluate(() => window.__demoUnanswered ?? []);
}

export const describeCall = (call: Unanswered): string => `${call.method} ${call.path} -> ${call.status} ${call.message}`;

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

/** How many files walk the projects: one file is one worker's, and CI ends with its longest. */
const HALVES = 2;

/** Serves the built demo and opens a browser on it, for the tests of one file. */
export function builtDemoInBrowser(tests: () => void): void {
  describe.skipIf(CHROMIUM === null)("the built demo in a browser", () => {
    beforeAll(async () => {
      execFileSync(bunPath(), [join(import.meta.dirname, "build.ts"), dist], { stdio: "pipe" });
      demo = await serve(dist);
      origin = demo.origin;
      browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
    });

    afterAll(async () => {
      await browser?.close();
      await demo?.close();
      rmSync(scratch, { recursive: true, force: true });
    });

    tests();
  });
}

/** Walks every page of each second project, from the `half`th on: between them the files walk every one. */
export function walkProjects(half: 0 | 1): void {
  // Two at a time (maxConcurrency above), each project in a context of its own.
  it.concurrent.each(DEMO_PROJECT_IDS.filter((_, index) => index % HALVES === half))("renders every page of %s with no error state and no unanswered call", async (id) => {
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
        await go("/settings/notifications");
      }
      if (stopped !== null) problems.push(`/p/${id}/: stopped visiting because ${stopped}; skipped ${skipped.length === 0 ? "nothing" : skipped.join(", ")}`);
    } finally {
      await session.context.close();
    }
    expect(problems).toEqual([]);
  });
}
