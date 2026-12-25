// @vitest-environment node
/**
 * The installed app's service worker (`app-worker/worker.ts`, #858) in a real
 * browser: what a person sees with no connection, after a deploy, and through
 * a redirect such as Vercel's login. Only a browser runs a service worker, so
 * nothing here can be checked by reading `/sw.js`.
 *
 * It drives the remote preview (`remote/preview.ts`), whose hooks answer a
 * redirect and serve the shell under another build id. Chromium comes from
 * `e2e-chromium.ts`; with none on the host the suite is skipped.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";

import type { ProjectSettingsView } from "./contracts";
import { findChromium } from "./e2e-chromium";
import { bunPath } from "./fixtures";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the remote preview, twice, and a headless chromium", 120_000);

const CHROMIUM = findChromium();
const NOTICE = "A new version is ready";

let preview: ChildProcess | null = null;
let origin = "";
let browser: Browser | null = null;

/** Start the remote preview on `port` (0 for any) and read the address it printed. */
async function startPreview(port: string): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "remote", "preview.ts")], {
    env: { ...process.env, RALPH_REMOTE_PREVIEW_PORT: port, RALPH_PREVIEW_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  preview = child;
  return await new Promise<string>((resolve, reject) => {
    let said = "";
    const timer = setTimeout(() => reject(new Error(`the remote preview did not start in 80s:\n${said}`)), 80_000);
    const read = (chunk: Buffer): void => {
      said += chunk.toString();
      const found = /remote preview on (http:\/\/[^\s]+)/.exec(said);
      if (found !== null) {
        clearTimeout(timer);
        resolve(found[1]!);
      }
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the remote preview exited (${String(code)}):\n${said}`));
    });
  });
}

async function drive(hook: string, body: unknown): Promise<void> {
  const response = await fetch(`${origin}/__remote-preview/${hook}`, { method: "POST", body: JSON.stringify(body) });
  expect(response.status).toBe(200);
}

/** A page in a profile of its own, once the worker answers for it. */
async function openPage(path: string): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${origin}${path}`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  return page;
}

const buildOf = (page: Page) => page.locator('meta[name="ralph-build"]').getAttribute("content");

describe.skipIf(CHROMIUM === null)("the installed app's service worker", () => {
  beforeAll(async () => {
    origin = await startPreview("0");
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    preview?.kill("SIGTERM");
  });

  it("is served no-cache, and has cached nothing after several pages", async () => {
    expect((await fetch(`${origin}/sw.js`)).headers.get("cache-control")).toBe("no-cache");
    const page = await openPage("/p/preview/");
    for (const path of ["/p/preview/loops/rafa", "/p/preview/backlog", "/p/preview/usage"]) {
      await page.goto(`${origin}${path}`);
      await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    }
    expect(await page.evaluate(async () => ({ caches: await caches.keys(), databases: await indexedDB.databases() }))).toEqual({ caches: [], databases: [] });
    await page.context().close();
  });

  it("answers a page navigation and leaves every other request alone", async () => {
    const page = await openPage("/p/preview/");
    const throughWorker = async (path: string): Promise<boolean> => {
      const answered = page.waitForResponse(`${origin}${path}`);
      await page.evaluate(async (url) => void (await fetch(url)), path);
      return (await answered).fromServiceWorker();
    };
    expect(await throughWorker("/api/projects")).toBe(false);
    expect(await throughWorker("/favicon.svg")).toBe(false);
    expect((await page.reload())?.fromServiceWorker()).toBe(true);
    // An hour-old script out of the HTTP cache would hide a new build.
    expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).updateViaCache)).toBe("none");
    await page.context().close();
  });

  it("lets a redirected navigation reach its target, on another origin", async () => {
    const page = await openPage("/p/preview/");
    const response = await page.goto(`${origin}/__remote-preview/redirect`);
    expect(response?.status()).toBe(200);
    // The first hop went through the worker: a bypassed one would prove nothing.
    expect(await response?.request().redirectedFrom()?.response().then((hop) => hop?.status())).toBe(302);
    expect(new URL(page.url()).origin).not.toBe(origin);
    expect(new URL(page.url()).pathname).toBe("/p/preview/");
    await page.context().close();
  });

  it("offers a new build to an open page, keeps what is typed, and loads it on Reload", async () => {
    // The preview's machine has no settings to relay, and the form needs some.
    const settings: ProjectSettingsView = {
      project: "preview",
      checkout: { path: "/home/dev/preview", addedAt: null },
      worktreesDir: "/home/dev/worktrees",
      worktreesDefault: true,
      defaultWorktreesDir: "/home/dev/worktrees",
      config: {
        repo: "example-org/preview",
        owner: "example-org",
        baseBranch: "main",
        displayName: "Preview",
        gates: [],
        requiredChecks: [],
        refuseFiles: [],
        worktreeSetup: [],
      },
      problems: [],
      worktrees: [],
      worktreesProblem: null,
    };
    await drive("snapshot", { key: "settings", value: settings });
    const page = await openPage("/p/preview/settings/general");
    const displayName = page.getByRole("textbox", { name: "Display name" });
    await displayName.fill("Half a thought");
    const before = await buildOf(page);

    const next = "feedfacefeedface";
    await drive("build", { id: next });
    expect(await page.getByText(NOTICE).count()).toBe(0);

    // Coming back to the page is what makes it ask.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText(NOTICE).waitFor();
    expect(await displayName.inputValue()).toBe("Half a thought");
    expect(await buildOf(page)).toBe(before);

    const reload = page.getByRole("button", { name: "Reload", exact: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await reload.boundingBox())?.height, { message: "a thumb's height on a phone" }).toBeGreaterThanOrEqual(44);
    await Promise.all([page.waitForEvent("load"), reload.click()]);
    // On a phone a setting is a row that opens its field (#1040).
    await page.getByRole("button", { name: /^Display name/ }).waitFor();
    expect(await buildOf(page)).toBe(next);
    expect(await page.getByText(NOTICE).count()).toBe(0);
    await page.context().close();
  });

  // Last: it stops the preview the others use.
  it("shows the no-connection page and no loop while the server is down, and Try again opens the page", async () => {
    const page = await openPage("/p/preview/loops/rafa");
    await page.getByRole("heading", { name: "rafa" }).first().waitFor();

    const stopped = once(preview!, "exit");
    preview!.kill("SIGTERM");
    await stopped;
    await page.goto(`${origin}/p/preview/loops/rafa`);
    await page.getByRole("heading", { name: "No connection" }).waitFor();
    const shown = await page.locator("body").innerText();
    for (const loop of ["ralph", "rafa", "rosa", "remi", "rita"]) expect(shown.toLowerCase()).not.toContain(loop);

    await startPreview(new URL(origin).port);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("heading", { name: "rafa" }).first().waitFor();
    await page.context().close();
  });
});
