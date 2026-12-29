// @vitest-environment node
/**
 * A project of two repositories, made and unmade in a real browser (#926):
 * the real server and harness over scratch clones, with `gh` stood in for.
 * What the page says is held against the files and the tickets it left.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";

import { auditPage } from "./demo/phone-audit";
import { findChromium } from "./e2e-chromium";
import { bunPath } from "./fixtures";
import { reposHost, type ReposHost } from "../test-support/repos-host";
import { fileScratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the dashboard server, git and a headless chromium", 240_000);

const CHROMIUM = findChromium();
const SHOTS = process.env.RALPH_TEST_E2E_SCREENSHOTS ?? null;
/** A plan starts bun and git, which a loaded host takes its time over. */
const SOON = 60_000;

let host: ReposHost;
let server: ChildProcess | null = null;
let browser: Browser | null = null;
let origin = "";

function startServer(): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "server.ts")], {
    // No reconciler: nothing here may start a loop.
    env: { ...host.env, RALPH_DASHBOARD_PORT: "0", RALPH_DASHBOARD_ROOTS: "", RALPH_DASHBOARD_RECONCILE_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server = child;
  return new Promise((resolve, reject) => {
    let said = "";
    const timer = setTimeout(() => reject(new Error(`the server did not start in 120s:\n${said}`)), 120_000);
    const read = (chunk: Buffer): void => {
      said += chunk.toString();
      const found = /listening on (http:\/\/\S+)/.exec(said);
      if (found === null) return;
      clearTimeout(timer);
      resolve(found[1]!);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the server exited (${String(code)}):\n${said}`));
    });
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === null) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name) });
}

const row = (page: Page, key: string): Locator => page.locator(`[data-repository="${key}"]`);
const dialog = (page: Page): Locator => page.getByRole("dialog");

describe.skipIf(CHROMIUM === null)("a project's repositories, from the page", () => {
  beforeAll(async () => {
    host = reposHost(fileScratchDir("ralph-repos-e2e-"));
    origin = await startServer();
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });
  afterAll(async () => {
    await browser?.close();
    server?.kill("SIGKILL");
  });

  it("creates a project, adds a second repository, sets it up and removes it", async () => {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 1000 } });
    context.setDefaultTimeout(SOON);
    const page = await context.newPage();
    onTestFailed(() => shot(page, "failed.png"));

    // A project, with a name.
    await page.goto(origin);
    await page.getByRole("button", { name: /On this machine/ }).click();
    await dialog(page).getByLabel("Checkout path", { exact: true }).fill(host.api);
    await dialog(page).getByLabel("Project name", { exact: true }).fill("Acme");
    await dialog(page).getByRole("button", { name: "Add project" }).click();
    await page.waitForURL(/\/p\/acme-api/);

    // Its second repository: the plan first, then the change.
    await page.goto(`${origin}/p/acme-api/settings`);
    await page.getByRole("button", { name: "Add repository" }).click();
    await dialog(page).getByLabel("Checkout path", { exact: true }).fill(host.web);
    await dialog(page).getByRole("button", { name: "Continue" }).click();
    const plan = page.locator("[data-plan]");
    await plan.waitFor();
    await dialog(page).getByLabel("Short name", { exact: true }).fill("web");
    // The first one got its short name with the project's name, so only the new one's are asked for.
    expect(await dialog(page).getByLabel("First repository's short name", { exact: true }).count()).toBe(0);
    await plan.getByText("repo:web").first().waitFor();
    await shot(page, "add-repository-plan.png");
    expect(host.labels()[1]).toEqual(["ready-for-agent"]);
    await dialog(page).getByRole("button", { name: "Add repository" }).click();
    await row(page, "web").getByText("Not set up").waitFor();
    expect(await row(page, "acme-api").getByText("Ready", { exact: true }).count()).toBe(1);
    expect(host.labels()).toEqual({ 1: ["ready-for-agent", "repo:acme-api"], 2: ["ready-for-agent", "repo:acme-api"] });

    // The same on a phone: its row opens a sheet, whose setup form fits (#1040).
    // Without the service worker: a request that goes through it cannot be held back below.
    const small = await browser!.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    small.setDefaultTimeout(SOON);
    const phone = await small.newPage();
    onTestFailed(() => shot(phone, "failed-phone.png"));
    const sheet = phone.locator("[data-detail-sheet]");
    await phone.goto(`${origin}/p/acme-api/settings/general`);
    await phone.getByRole("button", { name: /acme-web.*Not set up/ }).tap();
    await sheet.getByRole("button", { name: "Set up" }).tap();
    await sheet.getByRole("button", { name: "Open setup PR" }).waitFor();
    await shot(phone, "phone-repository-setup.png");
    // Not in the phone suite: the demo has no second repository to set up.
    for (const screen of [
      { width: 360, height: 800 },
      { width: 390, height: 500 },
      { width: 390, height: 844 },
    ]) {
      await phone.setViewportSize(screen);
      const submitSetup = sheet.getByRole("button", { name: "Open setup PR" });
      await submitSetup.scrollIntoViewIfNeeded();
      // A trial run clicks nothing: it fails when something covers the button.
      if (await submitSetup.isEnabled()) await submitSetup.click({ trial: true });
      expect(await phone.evaluate(auditPage), `${screen.width} by ${screen.height}px`).toEqual([]);
    }
    // Closed over a submit on its way, which takes the form with it: a refusal is still told.
    let refuse = (): void => {};
    const isClosed = new Promise<void>((resolve) => (refuse = resolve));
    const setupRoute = /\/api\/p\/[^/]+\/setup(\?|$)/;
    await phone.route(setupRoute, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await isClosed;
      return route.fulfill({ status: 409, json: { error: "SetupRefused", message: "the branch is taken" } });
    });
    await sheet.getByRole("radio", { name: /gates pass/ }).check();
    await sheet.getByRole("button", { name: "Open setup PR" }).tap();
    await sheet.getByRole("button", { name: "Close" }).tap();
    await sheet.waitFor({ state: "detached" });
    refuse();
    await phone.getByText("No setup PR was opened for example-org/acme-web").waitFor();
    await phone.unroute(setupRoute);

    // Its setup is a pull request of its own, and its tickets wait for the merge.
    await row(page, "web").getByRole("button", { name: "Set up" }).click();
    const submit = row(page, "web").getByRole("button", { name: "Open setup PR" });
    await submit.waitFor();
    // It has no CI, which the form asks about and never assumes.
    await row(page, "web").getByRole("radio", { name: /gates pass/ }).check();
    await shot(page, "repository-setup.png");
    await submit.click();
    await row(page, "web").getByRole("link", { name: /Setup PR #7 open/ }).waitFor();
    expect(host.setupConfig()).toMatchObject({ repo: "example-org/acme-web", loops: ["ralph", "rafa"] });
    host.mergeSetup();
    await page.reload();
    await row(page, "web").getByText("Ready", { exact: true }).waitFor();

    // The cap is the project's; the config on the page is one repository's at a time (#928).
    const cap = page.getByLabel("Most open pull requests", { exact: true });
    await cap.fill("0");
    await page.getByText("A whole number of at least 1").waitFor();
    await cap.fill("3");
    await cap.press("Enter");
    await page.locator("[data-cap-count]").waitFor();
    expect(JSON.parse(readFileSync(host.projectFile, "utf8")).maxOpenPullRequests).toBe(3);
    await page.locator("[data-repository-chooser]").getByRole("button", { name: "web" }).click();
    // Named in its row below too: the second is the main checkout its own settings name.
    await page.getByText(host.web, { exact: true }).nth(1).waitFor();
    await shot(page, "settings-of-second.png");
    await page.locator("[data-repository-chooser]").getByRole("button", { name: "acme-api" }).click();
    await page.getByText(host.api, { exact: true }).nth(1).waitFor();

    // Its agents have no worktree there yet, and get one in each repository from here (#927).
    const missing = page.locator("[data-missing-checkouts]");
    await missing.getByText(/ralph has none in/).waitFor();
    await shot(page, "missing-worktrees.png");
    await missing.getByRole("button", { name: "Create their worktrees" }).click();
    await missing.waitFor({ state: "detached" });
    for (const root of [host.api, host.web]) {
      const made = host.git(root, "worktree", "list", "--porcelain");
      for (const loop of ["ralph", "rafa"]) expect(made).toContain(`${loop}-loop`);
    }
    await page.goto(`${origin}/p/acme-api`);
    await page.getByText("ralph", { exact: true }).first().waitFor();
    await shot(page, "agents.png");
    await page.goto(`${origin}/p/acme-api/settings`);

    // Removing it: refused while its agent runs, by name, and then done.
    const loop = host.runLoopInWeb();
    await row(page, "web").getByRole("button", { name: "Remove…" }).click();
    await dialog(page).getByText(/is running in .*stop it first/).waitFor();
    expect(await dialog(page).getByRole("button", { name: "Remove repository" }).isDisabled()).toBe(true);
    await shot(page, "remove-repository-refused.png");
    const ended = new Promise((resolve) => loop.on("exit", resolve));
    loop.kill("SIGKILL");
    await ended;
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await row(page, "web").getByRole("button", { name: "Remove…" }).click();
    await plan.waitFor();
    await dialog(page).getByRole("button", { name: "Remove repository" }).click();
    await row(page, "web").waitFor({ state: "detached" });
    expect(existsSync(join(host.web, ".git", "ralph-project.json"))).toBe(false);

    // On the phone (#1040): a saved limit closes its sheet and shows in its row.
    await phone.goto(`${origin}/p/acme-api/settings/general`);
    await phone.getByRole("button", { name: /^Most open pull requests/ }).tap();
    await sheet.getByLabel("Most open pull requests", { exact: true }).fill("4");
    await sheet.getByRole("button", { name: "Save" }).tap();
    await sheet.waitFor({ state: "detached" });
    await phone.getByRole("button", { name: /^Most open pull requests.* 4\b/ }).waitFor();
    expect(JSON.parse(readFileSync(host.projectFile, "utf8")).maxOpenPullRequests).toBe(4);

    // A name whose save is answered once the limit's sheet is open: that sheet stays.
    let answerSave = (): void => {};
    const isAnswered = new Promise<void>((resolve) => (answerSave = resolve));
    const reposRoute = /\/api\/p\/[^/]+\/repos(\?|$)/;
    await phone.route(reposRoute, async (route) => {
      if (route.request().method() === "POST") await isAnswered;
      return route.continue();
    });
    await phone.getByRole("button", { name: /^Project name/ }).tap();
    await sheet.getByLabel("Project name", { exact: true }).fill("Acme shop");
    const renaming = phone.waitForRequest((request) => request.method() === "POST" && reposRoute.test(request.url()));
    await sheet.getByRole("button", { name: "Save" }).tap();
    await renaming;
    await sheet.getByRole("button", { name: "Close" }).tap();
    await sheet.waitFor({ state: "detached" });
    await phone.getByRole("button", { name: /^Most open pull requests/ }).tap();
    await sheet.getByRole("heading", { name: "Most open pull requests" }).waitFor();
    answerSave();
    await phone.getByText("Renamed to Acme shop").first().waitFor();
    // By its attribute: the page is hidden from role lookups while a sheet is open.
    await phone.locator("[data-setting-row]").filter({ hasText: /^Project name\s*Acme shop$/ }).waitFor();
    expect(await sheet.getAttribute("data-state")).toBe("open");
    expect(await sheet.getByRole("heading").innerText()).toBe("Most open pull requests");
    await phone.unroute(reposRoute);
    await sheet.getByRole("button", { name: "Close" }).tap();
    await sheet.waitFor({ state: "detached" });

    // Added again, and removed from its sheet: the plan comes before the button that does it.
    await phone.getByRole("button", { name: "Add repository" }).tap();
    await dialog(phone).getByLabel("Checkout path", { exact: true }).fill(host.web);
    await dialog(phone).getByRole("button", { name: "Continue" }).tap();
    await phone.locator("[data-plan]").waitFor();
    await dialog(phone).getByRole("button", { name: "Add repository" }).tap();
    const web = phone.getByRole("button", { name: /acme-web/ });
    await web.tap();
    await sheet.getByRole("button", { name: "Remove from project" }).tap();
    await sheet.locator("[data-plan]").waitFor();
    await shot(phone, "phone-remove-repository.png");
    expect(existsSync(join(host.web, ".git", "ralph-project.json"))).toBe(true);
    await sheet.getByRole("button", { name: "Remove repository" }).tap();
    await sheet.waitFor({ state: "detached" });
    await web.waitFor({ state: "detached" });
    expect(existsSync(join(host.web, ".git", "ralph-project.json"))).toBe(false);
    await small.close();
    await context.close();
  });
});
