// @vitest-environment node
/**
 * The remote dashboard's page in a real browser (#174, spec #165 §8 and §13
 * "UI").
 *
 * `bun dashboard/remote/preview.ts` serves the unchanged shell, flagged
 * remote, through the real remote handler over a store holding the design
 * preview's loops as the collector pushed them. Its `/__remote-preview/…`
 * hooks set the bridge row, age the snapshots and slow the relay, so each
 * banner state, the stale stamp, the control lock, a queued answer and the
 * local-only affordances are driven as the page would meet them. Another turns
 * on a login like Vercel's, for the installed app's cases (#859).
 *
 * Chromium comes from `e2e-chromium.ts`; with none on the host the suite is
 * skipped, and with only the headless shell the installability case is.
 * `RALPH_TEST_E2E_SCREENSHOTS=<dir>` saves the banner states.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";

import type { ControlsView, FrontierRead, JavView, NotificationsView, ProjectPromptsView, ProjectSettingsView } from "../contracts";
import { SNAPSHOT_SCHEMA } from "../contracts";
import { findChromium } from "../e2e-chromium";
import { bunPath } from "../fixtures";
import { scratchDir } from "../../test-support/test-scratch";
import { subprocessSuite } from "../../test-support/test-timeouts";

subprocessSuite("starts the remote preview (a design preview, PGlite and the remote handler) and a headless chromium", 90_000);

const CHROMIUM = findChromium();
const SHOTS = process.env.RALPH_TEST_E2E_SCREENSHOTS ?? null;
const LOCAL_ONLY = "Local dashboard only";
const KILL_SWITCH = "remote control is disabled on the machine";

let preview: ChildProcess | null = null;
let origin = "";
let browser: Browser | null = null;

/** Start the remote preview on a free port, with a short command wait, and read the address it printed. */
async function startPreview(): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "preview.ts")], {
    env: { ...process.env, RALPH_REMOTE_PREVIEW_PORT: "0", RALPH_PREVIEW_HOST: "127.0.0.1", RALPH_REMOTE_PREVIEW_WAIT_MS: "1000" },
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

async function drive(hook: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${origin}/__remote-preview/${hook}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return await response.json();
}

async function openPage(path: string, width = 1280, height = 900): Promise<Page> {
  const context = await browser!.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(`${origin}${path}`);
  return page;
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS === null) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
}

const banner = (page: Page) => page.locator("[data-bridge-banner]");

/**
 * A disabled control's reason: it hangs on the focusable wrapper `DisabledTip`
 * puts around the control, and shows as a tooltip when that wrapper takes focus.
 */
async function reasonOf(page: Page, control: Locator): Promise<string> {
  const wrapper = control.locator("xpath=ancestor::span[@tabindex='0'][1]");
  await wrapper.focus();
  const tip = page.getByRole("tooltip");
  await tip.waitFor({ state: "attached" });
  const text = (await tip.textContent()) ?? "";
  await wrapper.blur();
  await tip.waitFor({ state: "detached" });
  return text;
}

describe.skipIf(CHROMIUM === null)("the remote dashboard's page over a pushed snapshot", () => {
  beforeAll(async () => {
    origin = await startPreview();
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    preview?.kill("SIGTERM");
  });

  beforeEach(async () => {
    await drive("bridge", {});
    await drive("relay", { delayMs: 0 });
    await drive("age", { seconds: 0 });
  });

  it("renders the overview and a loop page from the store, flagged remote", async () => {
    const page = await openPage("/");
    await page.waitForURL(/\/p\/preview\/$/);
    expect(await page.locator('meta[name="ralph-remote"]').getAttribute("content")).toBe("1");
    await page.locator('a[href$="/loops/rafa"]').first().waitFor();
    await banner(page).getByText(/^Live, machine seen \d+ s ago$/).waitFor();
    await shot(page, "remote-overview.png");

    await page.goto(`${origin}/p/preview/loops/rafa`);
    await page.getByRole("heading", { name: "rafa" }).first().waitFor();
    await page.getByRole("button", { name: "Pause", exact: true }).waitFor();
    // Live output is not relayed: the pane, behind the closed Raw log row, says so instead of streaming.
    await page.getByRole("button", { name: /^Raw log/ }).click();
    await page.getByText("Live output is not relayed to the remote dashboard").waitFor();
    await page.context().close();
  });

  it("deep-links to a loop page, survives a reload, and comes back to it from Notifications", async () => {
    const page = await openPage("/p/preview/loops/rafa");
    // The shell's title bar comes first; a loop page repeats the name in its own header below it.
    const heading = page.locator("h1").first();
    await expect.poll(() => heading.innerText()).toBe("rafa");
    await page.reload();
    await expect.poll(() => heading.innerText()).toBe("rafa");
    expect(new URL(page.url()).pathname).toBe("/p/preview/loops/rafa");

    await page.locator('a[href="/p/preview/notifications"]').first().click();
    await page.waitForURL(/\/p\/preview\/notifications$/);
    await expect.poll(() => heading.innerText()).toBe("Notifications");
    await page.goBack();
    await page.waitForURL(/\/p\/preview\/loops\/rafa$/);
    await expect.poll(() => heading.innerText()).toBe("rafa");
    await page.context().close();
  });

  it("opens a ticket's and a pull request's address on a phone with what the snapshot knows, and a link out (#862)", async () => {
    const page = await openPage("/p/preview/", 390, 844);
    const known = await page.evaluate(async () => {
      const read = (await (await fetch("/api/p/preview/frontier")).json()) as FrontierRead;
      const pull = read.pulls![0]!;
      return { ticket: read.view!.inFlight.find((ticket) => pull.closes.includes(ticket.number))!, pull };
    });
    const sheet = page.locator("[data-panel-sheet]");
    const alarm = /could not|error|failed|403/i;

    // The read is refused, as every local-only one is here: what follows is drawn after that answer.
    const refused = page.waitForResponse((response) => response.url().includes("/ticket?number="));
    await page.goto(`${origin}/p/preview/?ticket=${known.ticket.number}`);
    expect((await refused).status()).toBe(403);
    await sheet.getByRole("heading", { name: known.ticket.title }).waitFor();
    await sheet.getByText("In flight", { exact: true }).waitFor();
    await sheet.getByText(known.ticket.loop!, { exact: true }).waitFor();
    const out = sheet.getByRole("link", { name: /^Open on GitHub$/ });
    await out.waitFor();
    expect(await out.getAttribute("href")).toMatch(new RegExp(`/issues/${known.ticket.number}$`));
    expect(await sheet.innerText()).not.toMatch(alarm);
    await shot(page, "remote-ticket-sheet.png");

    await page.goto(`${origin}/p/preview/?pull=${known.pull.number}`);
    await sheet.getByRole("heading", { name: known.pull.title }).waitFor();
    await sheet.getByText(/^(Open|Draft)$/).waitFor();
    await sheet.getByText("Checks running", { exact: true }).waitFor();
    await sheet.getByText(known.ticket.loop!, { exact: true }).waitFor();
    await out.waitFor();
    expect(await out.getAttribute("href")).toMatch(new RegExp(`/pull/${known.pull.number}$`));
    // A pull request's own title may say anything; the rest must not sound like a failure.
    expect((await sheet.innerText()).replace(known.pull.title, "")).not.toMatch(alarm);
    await shot(page, "remote-pull-sheet.png");

    // A merged one is in no list: only its ticket's status names it.
    await page.goto(`${origin}/p/preview/?pull=1398`);
    await sheet.getByText("Merged", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "Ticket #1086", exact: true }).click();
    await sheet.getByRole("heading", { name: "Scope selector visible in edit mode" }).waitFor();
    await sheet.getByText("Done", { exact: true }).waitFor();
    expect(new URL(page.url()).search).toBe("?ticket=1086");
    await page.context().close();
  });

  it("switches project from the rail and shows none of the previous project's loops", async () => {
    // The design preview behind this page serves a second project, `widgets`,
    // whose one loop `wido` no `preview` loop shares; the bridge pushes both.
    const page = await openPage("/p/preview/loops/rafa");
    await expect.poll(() => page.locator("h1").first().innerText()).toBe("rafa");
    await page.getByRole("link", { name: /^widgets\b/ }).click();
    await page.waitForURL(/\/p\/widgets\/$/);
    await page.locator("main").locator('a[href="/p/widgets/loops/wido"]').first().waitFor();
    for (const name of ["rafa", "remo"]) {
      expect(await page.locator(`a[href$="/loops/${name}"]`).count()).toBe(0);
      expect(await page.getByText(name, { exact: true }).count()).toBe(0);
    }
    await page.context().close();
  });

  it("shows each banner state for the bridge row behind it", async () => {
    const page = await openPage("/p/preview/");
    const states: Array<[string, Record<string, unknown>, RegExp, string]> = [
      ["hot", {}, /^Live, machine seen \d+ s ago$/, "good"],
      ["idle", { hot: false }, /^Connected\. Refreshing from the machine; showing its state as of \d\d:\d\d( [AP]M)?\.$/, "info"],
      ["poll-only", { wake: "poll-only" }, /^Commands may take up to 30 s$/, "warn"],
      ["offline", { live: false, seenSecondsAgo: 300 }, /^Machine offline since \d\d:\d\d( [AP]M)?\. Everything below is the last known state\.$/, "bad"],
      ["dashboard-down", { local: "dashboard-down" }, /^Machine up, local dashboard down$/, "bad"],
      ["schema", { schema: SNAPSHOT_SCHEMA - 1 }, new RegExp(`^The machine runs an older ralph \\(snapshot schema ${SNAPSHOT_SCHEMA - 1}, this page expects ${SNAPSHOT_SCHEMA}\\); deploy ~/ralph$`), "warn"],
    ];
    for (const [name, row, text, tone] of states) {
      await drive("bridge", row);
      await page.reload();
      const line = banner(page).getByText(text);
      await line.waitFor();
      expect(await line.getAttribute("data-tone"), name).toBe(tone);
      await shot(page, `remote-banner-${name}.png`);
    }
    await page.context().close();
  });

  it("keeps the machine's status to one line on a phone, and shows all of it on a tap (#990)", async () => {
    await drive("bridge", { local: "redactor-degraded", wake: "poll-only" });
    const page = await openPage("/p/preview/backlog", 390, 844);
    try {
      const height = async (): Promise<number> => (await banner(page).boundingBox())!.height;
      await banner(page).getByText(/redactor is failing/).waitFor();
      expect(await height()).toBeLessThanOrEqual(32);
      await banner(page).getByRole("button", { expanded: false }).click();
      await banner(page).getByRole("button", { expanded: true }).waitFor();
      expect(await height()).toBeGreaterThan(32);
      expect(await banner(page).innerText()).toContain("Commands may take up to 30 s");
    } finally {
      // Left open it polls on, and the suites below count every request.
      await page.context().close();
    }
  });

  it("says on a phone that all is well with a dot on the project's mark, and with a strip only what is wrong", async () => {
    const page = await openPage("/p/preview/backlog", 390, 844);
    const chip = page.locator("[data-frame-header]").getByRole("button", { name: /switch project$/ });
    const dot = chip.locator("[data-connection]");
    const states: Array<[string, Record<string, unknown>, tone: string, name: string, strip: RegExp | null]> = [
      ["connected", {}, "good", "connected", null],
      ["idle", { hot: false }, "good", "connected", null],
      ["slow", { wake: "poll-only" }, "warn", "connected, with a warning", /^Commands may take up to 30 s$/],
      ["offline", { live: false, seenSecondsAgo: 300 }, "bad", "offline", /^Machine offline since /],
      ["dashboard-down", { local: "dashboard-down" }, "bad", "connection problem", /^Machine up, local dashboard down$/],
    ];
    try {
      for (const [state, row, tone, name, strip] of states) {
        await drive("bridge", row);
        await page.reload();
        await chip.locator(`[data-connection="${tone}"]`).waitFor();
        // Never the colour alone.
        expect(await chip.getAttribute("aria-label"), state).toBe(`Project preview, ${name}, switch project`);
        if (strip === null) expect(await banner(page).count(), state).toBe(0);
        else await banner(page).getByText(strip).waitFor();
        await shot(page, `remote-dot-${state}.png`);
      }

      // The sheet of projects says it in words, with how old the page is.
      await drive("bridge", {});
      await page.reload();
      await chip.locator('[data-connection="good"]').waitFor();
      await chip.click();
      await page.locator("[data-connection-words]").getByText(/^Connected\. What you see is from .*\d\d:\d\d( [AP]M)?\.$/).waitFor();
      await shot(page, "remote-dot-sheet.png");

      // Wider, the strip says every state, and there is no chip to hold a dot.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${origin}/p/preview/backlog`);
      await banner(page).getByText(/^Live, machine seen/).waitFor();
      expect(await dot.count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it("starts an update from the hosted page, and follows it by what the machine pushes", async () => {
    const page = await openPage("/p/preview/backlog", 390, 844);
    try {
      const strip = page.locator("[data-harness-notice]");
      await strip.getByText("Update ready · 2 changes").waitFor();
      await strip.getByRole("button", { name: "Update" }).click();
      await page.locator("[data-detail-sheet]").getByRole("button", { name: "Update all agents" }).click();
      await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
      // The snapshot may be older than the press; the page goes by the answer it got.
      await strip.getByText(/^Updating/).waitFor();
      await shot(page, "remote-updating.png");

      const startedAt = new Date(Date.now() + 1_000).toISOString();
      await drive("snapshot", {
        project: "_",
        key: "_/harness-version",
        value: {
          readAt: startedAt,
          problem: null,
          loops: "found",
          checkouts: [
            {
              path: "/home/dev/ralph", state: "current", reason: null, missing: null, update: null,
              loops: [
                { project: "preview", loop: "ralph", harness: "current", asked: true },
                { project: "preview", loop: "rafa", harness: "old", reload: { state: "asked", why: null, ticket: 1310 }, asked: true },
              ],
            },
          ],
          update: { startedAt, endedAt: startedAt, problem: null, failed: [] },
        },
      });
      await strip.getByText("Updating · 1 of 2 agents").waitFor();
      await strip.getByRole("button", { name: "Details" }).click();
      await page.locator("[data-detail-sheet]").getByText("rafa finishes #1310").waitFor();
    } finally {
      await page.context().close();
    }
  });

  it("stamps the feed with the snapshot's push time, and calls it stale past a minute", async () => {
    const page = await openPage("/p/preview/");
    const stamp = page.locator("header").getByText(/^Updated /);
    const pushedAt = async (): Promise<string> =>
      page.evaluate(async () => {
        const response = await fetch("/api/p/preview/loops", { cache: "no-store" });
        return new Date(response.headers.get("x-ralph-snapshot-at")!).toLocaleTimeString();
      });
    await stamp.waitFor();
    expect(await stamp.innerText()).toBe(`Updated ${await pushedAt()}`);
    expect(await stamp.getAttribute("data-stale")).toBeNull();

    await drive("age", { seconds: 120 });
    await page.reload();
    await page.locator("header [data-stale]").waitFor();
    expect(await stamp.innerText()).toBe(`Updated ${await pushedAt()} · stale`);
    await shot(page, "remote-stale.png");
    await page.context().close();
  });

  it("turns every control and Mark read off, with the reason on hover, while controls are disabled", async () => {
    await drive("bridge", { controls: "disabled" });
    const page = await openPage("/p/preview/loops/rafa");
    await banner(page).getByText(`Controls off: ${KILL_SWITCH}`).waitFor();
    // Restart and Stop now sit behind Stop's chevron, which is off too.
    for (const name of ["Pause", "More pause options", "Stop…", "More stop options"]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect.poll(() => button.isDisabled(), { message: name }).toBe(true);
      expect(await reasonOf(page, button), name).toBe(KILL_SWITCH);
    }

    await page.goto(`${origin}/p/preview/notifications`);
    const markRead = page.getByRole("button", { name: /^Mark (all )?\d+ read$/ });
    await markRead.waitFor();
    expect(await markRead.isDisabled()).toBe(true);
    expect(await reasonOf(page, markRead)).toBe(KILL_SWITCH);
    await page.context().close();
  });

  it("says in words, above a loop page's action bar on a phone, why its commands are off (#1010)", async () => {
    await drive("bridge", { controls: "disabled" });
    const page = await openPage("/p/preview/loops/rafa", 390, 844);
    try {
      const bar = page.locator("[data-action-bar]");
      await bar.getByText(KILL_SWITCH).waitFor();
      expect(await bar.getByRole("button", { name: /^(Pause|Resume)$/ }).isDisabled()).toBe(true);
      await bar.getByRole("button", { name: "Controls", exact: true }).click();
      const rows = page.locator("[data-loop-controls]");
      await page.locator("[data-sheet-foot]").getByText(KILL_SWITCH).waitFor();
      expect(await rows.getByRole("button", { name: "Right now (cut it short)…" }).isDisabled()).toBe(true);
      // It sends nothing, so it stays on.
      expect(await rows.getByRole("button", { name: "Models" }).isEnabled()).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it("says in words, in an agent's sheet on a phone, why its commands are off (#997)", async () => {
    await drive("bridge", { controls: "disabled" });
    const page = await openPage("/p/preview/", 390, 844);
    try {
      await page.locator('[data-record="agent:rafa"]').click();
      const foot = page.locator("[data-agent-foot]");
      await foot.getByText(KILL_SWITCH).waitFor();
      await foot.getByRole("button", { name: "More" }).click();
      const items = page.getByRole("menu").getByRole("menuitem");
      await items.filter({ hasText: "Models" }).waitFor();
      const off = await items.evaluateAll((all) => all.filter((item) => item.hasAttribute("data-disabled")).map((item) => item.textContent));
      const all = await items.allTextContents();
      expect(off.length).toBeGreaterThan(0);
      expect(all.filter((name) => !off.includes(name))).toEqual(["View details", "Models"]);
    } finally {
      await page.context().close();
    }
  });

  it("marks read only what was unread at the first tap, and says when a mark failed or is queued", async () => {
    const LATE = "2099-01-01T00:00:00.000Z";
    let late = false;
    const sent: { loop: string; through: string }[] = [];
    const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    // The snapshot itself never moves here, so the wait for a newer one is refused: the page then polls by itself.
    await page.route(/\/api\/p\/preview\/versions(\?.*)?$/, (route) => route.abort());
    // One more alert than the machine sent, once `late` says it has been raised.
    await page.route(/\/api\/p\/preview\/notifications(\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const view = (await response.json()) as NotificationsView;
      const feed = view.loops.find(({ unread }) => unread > 0)!;
      if (late) {
        feed.notifications.unshift({ ...feed.notifications[0]!, id: "late", at: LATE, read: false });
        feed.unread += 1;
      }
      await route.fulfill({ response, json: view });
    });
    let refuse = true;
    await page.route(/\/api\/p\/preview\/notifications\/read$/, async (route) => {
      const mark = route.request().postDataJSON() as { loop: string; through: string };
      sent.push(mark);
      if (refuse) await route.fulfill({ json: { loop: mark.loop, readThrough: mark.through, recorded: false, why: "the mark could not be written" } });
      else await route.continue();
    });
    await page.goto(`${origin}/p/preview/notifications`);

    // By its text: an open dialog hides the page behind it from the roles.
    const markAll = page.locator("button", { hasText: /^Mark (all )?\d+ read$/ });
    const count = async (): Promise<number> => Number(/\d+/.exec(await markAll.innerText())![0]);
    const dialog = page.getByRole("dialog");
    await markAll.waitFor();
    const before = await count();
    await markAll.click();
    const question = await dialog.innerText();
    late = true;
    await expect.poll(count, { timeout: 20_000 }).toBe(before + 1);
    expect(await dialog.innerText()).toBe(question);
    expect(sent).toEqual([]);

    await dialog.getByRole("button", { name: "Mark all read" }).click();
    await page.getByText("the mark could not be written").waitFor();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter(({ through }) => through >= LATE)).toEqual([]);

    // The handler waits 1 s for the machine; the stand-in bridge holds the mark for longer.
    refuse = false;
    await drive("relay", { delayMs: 3000 });
    await markAll.click();
    await dialog.getByRole("button", { name: "Mark all read" }).click();
    await page.getByText("Sent to the machine, waiting for it to apply…").waitFor();
    await context.close();
  });

  it("says a slow command was sent to the machine, then shows the machine's answer", async () => {
    // The handler waits 1 s; the stand-in bridge holds the command for 3.
    await drive("relay", { delayMs: 3000 });
    const page = await openPage("/p/preview/loops/rafa");
    const pause = page.getByRole("button", { name: "Pause", exact: true });
    await expect.poll(() => pause.isEnabled()).toBe(true);
    await pause.click();
    await page.getByText("Sent to the machine, waiting for it to apply…").waitFor();
    await shot(page, "remote-relay-queued.png");
    // The machine answers once the bridge lets go: the relayed notice clears.
    // The answer may already have given way to the Paused panel the next
    // snapshot brings, so either is the machine's answer on screen.
    const relayed = page.getByText("Sent to the machine, waiting for it to apply…");
    await expect.poll(() => relayed.count(), { timeout: 15_000 }).toBe(0);
    await page
      .getByText(/^(pause applied \(preview: nothing was sent\)|paused from the dashboard)$/)
      .first()
      .waitFor({ timeout: 15_000 });
    await page.context().close();
  });

  it("shows local-only affordances disabled, or left out on Settings, with its read still on screen and its config proposed through the machine", async () => {
    // The Settings overview is a relayed snapshot; its gates list draws on the
    // remote page while Run, which executes on the host, stays local-only (#690).
    const overview: ProjectSettingsView = {
      project: "preview",
      checkout: { path: "/home/dev/ralph", addedAt: null },
      worktreesDir: "/home/dev/worktrees",
      worktreesDefault: true,
      defaultWorktreesDir: "/home/dev/worktrees",
      config: {
        repo: "felipearos/ralph",
        owner: "felipearosr",
        baseBranch: "main",
        displayName: "Preview",
        gates: [
          { name: "test", command: "bun run test" },
          { name: "lint", command: "bun run lint" },
        ],
        requiredChecks: ["buildkite/preview"],
        refuseFiles: [".env"],
        worktreeSetup: [],
      },
      problems: [],
      worktrees: [],
      worktreesProblem: null,
    };
    await drive("snapshot", { key: "settings", value: overview });
    // The Prompts section (#695) is relayed too, and read-only, so it draws there whole.
    const prompts: ProjectPromptsView = {
      fragments: [{ kind: "prompt", path: ".ralph/preview-prompt.md", text: "# Preview prompt", missing: false, problem: null }],
      renders: [{ role: "coder", loop: "rafa", prompt: "You are rafa", error: null }],
      problems: [],
    };
    await drive("snapshot", { key: "prompts", value: prompts });
    const page = await openPage("/p/preview/");
    // Add agent, on the agents page.
    const addAgent = page.getByRole("button", { name: "Add agent" });
    await addAgent.waitFor();
    expect(await addAgent.isDisabled()).toBe(true);
    expect(await page.getByText(LOCAL_ONLY).count()).toBeGreaterThanOrEqual(1);

    // Settings, at the sidebar's foot, opens the project's General page. Its
    // config edits relay (9B), so General, Gates and Worktree setup are edited
    // in place and proposed as one PR through the machine; Remove project,
    // Clean up worktrees, the folder and Run execute on the host, so they are
    // left out with a lock where an action would be, never drawn disabled.
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByText("Config changes go to the machine as a PR. Run, the worktrees folder and cleanup are local only.").waitFor();
    const displayName = page.getByRole("textbox", { name: "Display name" });
    await displayName.waitFor();
    expect(await displayName.inputValue()).toBe("Preview");
    // On a phone the notice is one line that a tap opens (#1038).
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const line = page.locator("[data-remote-line] button");
    await line.waitFor();
    const cut = () => line.locator("span").evaluate((words) => words.scrollWidth > words.clientWidth);
    expect((await line.boundingBox())!.height).toBe(44);
    expect(await cut()).toBe(true);
    await line.click();
    expect(await line.getAttribute("aria-expanded")).toBe("true");
    expect(await cut()).toBe(false);
    await page.setViewportSize(wide);
    await displayName.waitFor();
    // The draft is the whole project's: typed on General, it is still there on Gates.
    await displayName.fill("Preview app");
    await page.getByRole("link", { name: "Gates", exact: true }).click();
    await page.getByRole("heading", { name: "Gates", exact: true, level: 2 }).waitFor();
    await page.getByText("Run is local only").waitFor();
    await page.getByRole("textbox", { name: "Gate 2 command" }).waitFor();
    await page.getByRole("link", { name: "Worktrees", exact: true }).click();
    await page.getByRole("heading", { name: "Worktrees", exact: true, level: 2 }).waitFor();
    await page.getByRole("link", { name: "Danger zone", exact: true }).click();
    await page.getByText("Removing a project is local only.").waitFor();
    for (const name of ["Remove project…", "Clean up…", "Run test", "Run lint", "Run all", "Change"]) {
      expect(await page.getByRole("button", { name, exact: true }).count(), name).toBe(0);
    }
    // A relayed proposal: the edit goes to the machine, which answers the PR it opened.
    await drive("relay", { delayMs: 3000 });
    await page.getByRole("button", { name: "Review and open PR" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Open PR against main$/ }).click();
    await page.getByText("Queued: waiting for the machine to open the PR…").waitFor();
    await shot(page, "remote-settings-queued.png");
    await page.getByRole("link", { name: "Open the PR" }).waitFor({ timeout: 15_000 });
    await drive("relay", { delayMs: 0 });
    await page.getByRole("link", { name: "Prompts", exact: true }).click();
    await page.getByRole("heading", { name: "Prompts", exact: true, level: 2 }).waitFor();
    await page.getByText(".ralph/preview-prompt.md").waitFor();
    await page.getByRole("tab", { name: "coder (as rafa)" }).waitFor();
    // Settings hides the project's header actions; Back returns to its pages.
    await page.getByRole("link", { name: /^Back to / }).click();

    // Add project, the dashed tile after the projects in the rail.
    const addProject = page.getByRole("button", { name: /Add project/ });
    await addProject.waitFor();
    expect(await addProject.isDisabled()).toBe(true);
    expect(await addProject.getAttribute("aria-label")).toContain(LOCAL_ONLY);

    // The Jav Save, with the routing it read.
    const jav: JavView = {
      path: "/home/dev/ralph/jav.json",
      exists: true,
      project: "preview",
      own: true,
      config: { enabled: true, labels: ["hard", "easy"], routes: { hard: ["ralph"], easy: ["rafa"] } },
      problems: [],
      loops: ["rafa", "ralph", "remo"],
      reserved: [],
    };
    await drive("snapshot", { key: "jav", value: jav });
    // Routing sits behind the header's Agents menu, with the Verifier and Sentinel rows.
    await page.getByRole("button", { name: /^Agents/ }).click();
    await page.getByRole("menuitem", { name: /Difficulty routing/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("hard").first().waitFor();
    expect(await dialog.getByRole("button", { name: "Save routing" }).isDisabled()).toBe(true);
    await dialog.getByText(LOCAL_ONLY).waitFor();
    await page.keyboard.press("Escape");

    // The lineup Save and the Fix panel, on a loop page.
    await page.goto(`${origin}/p/preview/loops/rafa`);
    // The doctor cannot be asked from here: one line says where it runs, for a project that enables a plugin.
    const fix = page.locator("[data-remote-fix]");
    await fix.waitFor();
    expect(await fix.textContent()).toContain("board");
    expect(await fix.getByRole("button").count()).toBe(0);
    await page.getByRole("button", { name: "Models" }).click();
    const lineupSheet = page.getByRole("dialog");
    // The stage table renders once the lineup read lands, so the editor is on screen and not still loading.
    await lineupSheet.getByRole("group", { name: "Stages" }).waitFor();
    expect(await lineupSheet.getByRole("button", { name: "Save lineup" }).isDisabled()).toBe(true);
    await lineupSheet.getByText(LOCAL_ONLY).waitFor();
    await shot(page, "remote-lineup.png");
    await page.keyboard.press("Escape");

    // Retire, on a stopped loop's page, where only the remote page holds it back.
    await page.goto(`${origin}/p/preview/loops/remo`);
    // The worktree actions sit in the Run row of the page's Details, closed by default.
    await page.getByRole("button", { name: /^Run\b/ }).click();
    const retire = page.getByRole("button", { name: "Retire remo…" });
    await retire.waitFor();
    expect(await retire.isDisabled()).toBe(true);

    // The setup form's submit, on a project that is not set up yet.
    await drive("snapshot", { key: "setup", value: { project: "preview", status: "needs-setup", baseBranch: "main", pr: null } });
    await page.goto(`${origin}/p/preview/`);
    const submit = page.getByRole("button", { name: "Open setup PR" });
    await submit.waitFor();
    expect(await submit.isDisabled()).toBe(true);
    await page.getByText(LOCAL_ONLY).first().waitFor();
    await drive("snapshot", { key: "setup", value: { project: "preview", status: "ready", baseBranch: "main", pr: null } });
    await page.context().close();
  });

  /**
   * The installed app behind a login that works like Vercel Authentication
   * (#859): signed out, the preview answers every address with a 302 to a login
   * on another origin. The preview counts a request as signed in only when it
   * came with a live session's cookie, so what it lists is what Vercel would see.
   */
  describe("behind a login", () => {
    let loginOrigin = "";

    beforeEach(async () => {
      loginOrigin = ((await drive("login", { on: true })) as { login: string }).login;
    });

    afterEach(async () => {
      await drive("login", { on: false });
    });

    const requests = async (): Promise<Array<{ method: string; path: string; signedIn: boolean }>> =>
      (await (await fetch(`${origin}/__remote-preview/requests`)).json()) as Array<{ method: string; path: string; signedIn: boolean }>;

    /** The login is on screen, at its own address. */
    async function expectLogin(page: Page): Promise<void> {
      await page.getByRole("heading", { name: "Preview login" }).waitFor();
      expect(new URL(page.url()).origin).toBe(loginOrigin);
      expect(await page.getByRole("heading", { name: "No connection" }).count()).toBe(0);
    }

    /** Press the login's button, and wait for the dashboard at `path` with its worker in charge. */
    async function signIn(page: Page, path: string): Promise<void> {
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(`${origin}${path}`);
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    }

    async function openSignedIn(path: string): Promise<Page> {
      const page = await openPage(path);
      await expectLogin(page);
      await signIn(page, path);
      return page;
    }

    // The headless shell reports no error either, but only because it never
    // asks for the manifest or an icon.
    it.skipIf(CHROMIUM?.includes("headless-shell") === true)("can be installed: the manifest, the icons and the worker are all asked for with the session", async () => {
      // A profile on disk: in Playwright's usual one, off the record, nothing can be installed.
      const context = await chromium.launchPersistentContext(scratchDir("remote-ui-profile-"), { executablePath: CHROMIUM!, headless: true });
      try {
        const page = await context.newPage();
        const session = await context.newCDPSession(page);
        await page.goto(`${origin}/p/preview/`);
        await expectLogin(page);
        await signIn(page, "/p/preview/");

        const asked = async (path: RegExp) => (await requests()).filter((request) => path.test(request.path)).length;
        for (const path of [/^\/manifest\.webmanifest$/, /^\/icon-.*\.png$/, /^\/sw\.js$/]) {
          await expect.poll(() => asked(path), { message: String(path), timeout: 15_000 }).toBeGreaterThanOrEqual(1);
        }
        expect((await session.send("Page.getInstallabilityErrors")).installabilityErrors).toEqual([]);
        // Nothing but the first navigation came without the session.
        expect((await requests()).filter((request) => !request.signedIn)).toEqual([{ method: "GET", path: "/p/preview/", signedIn: false }]);
      } finally {
        await context.close();
      }
    });

    it("answers every kind of address with a redirect to the login, never stored", async () => {
      for (const [path, method] of [
        ["/p/preview/?x=1", "GET"],
        ["/manifest.webmanifest", "GET"],
        ["/icon-192.png", "GET"],
        ["/sw.js", "GET"],
        ["/api/projects", "GET"],
        ["/api/p/preview/control", "POST"],
      ] as const) {
        const response = await fetch(`${origin}${path}`, { method, redirect: "manual" });
        expect(response.status, path).toBe(302);
        expect(response.headers.get("cache-control"), path).toBe("no-store");
        const location = new URL(response.headers.get("location")!);
        expect(location.origin, path).toBe(loginOrigin);
        expect(location.searchParams.get("url"), path).toBe(`${origin}${path}`);
      }
    });

    it("signs in to the address first asked for, its query included", async () => {
      const path = "/p/preview/loops/rafa?x=1";
      const page = await openSignedIn(path);
      await page.getByRole("heading", { name: "rafa" }).first().waitFor();
      expect(page.url()).toBe(`${origin}${path}`);
      await page.context().close();
    });

    it("shows the login, through the installed worker, once the session has ended", async () => {
      const page = await openSignedIn("/p/preview/loops/rafa");
      await page.getByRole("heading", { name: "rafa" }).first().waitFor();
      await drive("end-session", {});

      const response = await page.goto(`${origin}/p/preview/loops/rafa`);
      await expectLogin(page);
      // The worker answered the first hop: a bypassed one would prove nothing.
      const firstHop = await response?.request().redirectedFrom()?.response();
      expect(firstHop?.status()).toBe(302);
      expect(firstHop?.fromServiceWorker()).toBe(true);
      expect((await page.locator("body").innerText()).toLowerCase()).not.toContain("rafa");
      await page.context().close();
    });

    it("keeps the old worker when an update check meets the login, and uses it after signing in", async () => {
      const page = await openSignedIn("/p/preview/loops/rafa");
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(error.message));
      // Marks this very worker object, which a replaced one would not carry.
      await page.evaluate(() => void Object.assign(navigator.serviceWorker.controller!, { marked: true }));
      const workerRequests = async (signedIn: boolean) => (await requests()).filter((request) => request.path === "/sw.js" && request.signedIn === signedIn).length;
      await drive("end-session", {});

      // The page's own check, made when it comes back to the front.
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(() => workerRequests(false), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
      // And one whose end can be waited for.
      const after = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        const update = await registration.update().then(
          () => "updated",
          () => "failed",
        );
        const { controller } = navigator.serviceWorker;
        return { update, marked: controller !== null && "marked" in controller, state: controller?.state, same: controller === registration.active, next: registration.installing ?? registration.waiting };
      });
      expect(after).toEqual({ update: "failed", marked: true, state: "activated", same: true, next: null });
      expect(problems).toEqual([]);
      expect(await page.getByText("A new version is ready").count()).toBe(0);

      await page.reload();
      await expectLogin(page);
      await signIn(page, "/p/preview/loops/rafa");
      expect((await page.reload())?.fromServiceWorker()).toBe(true);
      await page.getByRole("heading", { name: "rafa" }).first().waitFor();
      // Checks for a new build work again too.
      await drive("build", { id: "feedfacefeedface" });
      // Asked until it shows: the reload's own check may still be running, and
      // the browser may answer the next one with what that one found.
      const notice = page.getByText("A new version is ready");
      await expect
        .poll(
          async () => {
            await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
            return await notice.count();
          },
          { timeout: 15_000 },
        )
        .toBe(1);
      await page.context().close();
    });

    it("never shows the login's answer as the dashboard's own after signing out and in", async () => {
      const paths = ["/p/preview/usage", "/manifest.webmanifest", "/icon-192.png", "/sw.js", "/api/projects"];
      const page = await openSignedIn("/p/preview/");
      await drive("end-session", {});
      // Signed out, ask for all of it, so that anything that could be kept is.
      const read = (path: string) =>
        page.evaluate(async (url) => {
          try {
            const response = await fetch(url);
            return { url: response.url, ok: response.ok, login: (await response.text()).includes("Preview login") };
          } catch {
            return "refused";
          }
        }, path);
      for (const path of paths) expect(await read(path), path).toBe("refused");

      await page.goto(`${origin}/p/preview/usage`);
      await expectLogin(page);
      const answeredBy = new Set<string>();
      await signIn(page, "/p/preview/usage");
      page.on("response", (response) => {
        if (response.url().startsWith("http")) answeredBy.add(new URL(response.url()).origin);
      });
      for (const path of paths) expect(await read(path), path).toEqual({ url: `${origin}${path}`, ok: true, login: false });
      for (const path of ["/p/preview/usage", "/p/preview/"]) {
        await page.goto(`${origin}${path}`);
        await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
        expect(await page.getByText("Preview login").count()).toBe(0);
      }
      expect([...answeredBy]).toEqual([origin]);
      await page.context().close();
    });

    describe("an open page whose session ends", () => {
      const LOOP = "/p/preview/loops/rafa";
      const ENDED = "Your session has ended";
      /** A case before these may have paused the loop, so whichever of the two it offers; a paused one offers Resume twice. */
      const toggle = (page: Page) => page.getByRole("button", { name: /^(Pause|Resume)$/ }).first();
      const signInButton = (page: Page) => banner(page).getByRole("button", { name: "Sign in", exact: true });
      const showAgain = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));

      /** Leave the tab and come back: the reads catch up only when it was really hidden, which a headless tab never is. */
      const leaveAndReturn = (page: Page) =>
        page.evaluate(() => {
          for (const state of ["hidden", "visible"]) {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        });

      /** The loop page, signed in, its data drawn and its controls on. */
      async function openLoop(path = LOOP): Promise<Page> {
        const page = await openSignedIn(path);
        await loopData(page).waitFor();
        await banner(page).getByText(/^Live, machine seen /).waitFor();
        await expect.poll(() => toggle(page).isEnabled()).toBe(true);
        return page;
      }

      /** A ticket of the loop's: it comes from a read, never from the address. */
      const loopData = (page: Page) => page.locator("main").getByText("Dashboard loop controls").first();

      async function endSession(page: Page): Promise<void> {
        await drive("end-session", {});
        // Some read polls every 5 s; the rest is room for a loaded host.
        await banner(page).getByText(ENDED).waitFor({ timeout: 15_000 });
      }

      async function expectStripGone(page: Page): Promise<void> {
        await banner(page).getByText(/^Live, machine seen /).waitFor();
        expect(await banner(page).getByText(ENDED).count()).toBe(0);
        // The strip goes at once, but a read the ended session refused says so ("Unavailable: your
        // session has ended") until it is answered again, which a loaded host takes its time over.
        await expect.poll(() => page.getByText(ENDED).count(), { timeout: 15_000 }).toBe(0);
      }

      const apiRequests = async (): Promise<number> => (await requests()).filter((request) => request.path.startsWith("/api/")).length;

      /** The count of API requests once two looks in a row, half a second apart, agree. */
      async function settledApiRequests(): Promise<number> {
        let last = -1;
        await expect
          .poll(
            async () => {
              const before = last;
              last = await apiRequests();
              return last === before;
            },
            { interval: 500, timeout: 15_000 },
          )
          .toBe(true);
        return last;
      }

      it("says so within a poll, keeps the loop's data and turns its controls off", async () => {
        const page = await openLoop();
        await endSession(page);
        expect(await banner(page).getByRole("status").innerText()).toMatch(/^Your session has ended\. What you see is from .*\d\d:\d\d.*\.$/);
        await signInButton(page).waitFor();
        expect(await loopData(page).isVisible()).toBe(true);
        for (const button of [toggle(page), ...["Stop…", "More stop options"].map((name) => page.getByRole("button", { name, exact: true }))]) {
          await expect.poll(() => button.isDisabled(), { message: String(button) }).toBe(true);
          expect(await reasonOf(page, button), String(button)).toBe("Your session has ended. Sign in first.");
        }
        await shot(page, "remote-session-ended.png");
        await page.context().close();
      });

      it("goes to the login from Sign in, and comes back to the same address, its query included", async () => {
        const path = `${LOOP}?x=1`;
        const page = await openLoop(path);
        await endSession(page);
        await signInButton(page).click();
        await expectLogin(page);
        await signIn(page, path);
        await loopData(page).waitFor();
        await expectStripGone(page);
        expect(page.url()).toBe(`${origin}${path}`);
        await page.context().close();
      });

      it("picks up a sign-in made in another tab when it is shown again, without a reload", async () => {
        const page = await openLoop();
        await page.evaluate(() => void Object.assign(window, { marked: true }));
        await endSession(page);

        const other = await page.context().newPage();
        await other.goto(`${origin}/p/preview/`);
        await expectLogin(other);
        await signIn(other, "/p/preview/");
        expect(await banner(page).getByText(ENDED).count()).toBe(1);

        await showAgain(page);
        await expectStripGone(page);
        await expect.poll(() => toggle(page).isEnabled()).toBe(true);
        expect(await page.evaluate(() => "marked" in window)).toBe(true);
        await page.context().close();
      });

      it("says so on the intake page too, in its own words", async () => {
        const path = "/p/preview/intake";
        const page = await openSignedIn(path);
        await page.getByRole("heading", { name: "Tickets" }).first().waitFor();
        await drive("end-session", {});
        // Its reads are a minute apart; coming back makes them go at once.
        await leaveAndReturn(page);
        const strip = banner(page);
        await strip.getByText("Tu sesión terminó.").waitFor({ timeout: 15_000 });
        await shot(page, "remote-session-ended-intake.png");
        await strip.getByRole("button", { name: "Iniciar sesión" }).click();
        await expectLogin(page);
        await signIn(page, path);
        await page.getByRole("heading", { name: "Tickets" }).first().waitFor();
        expect(await strip.count()).toBe(0);
        await page.context().close();
      });

      it("says a command the login answered was not sent, and never sends it later", async () => {
        const page = await openLoop();
        /** The commands the machine has applied to the loop: a stored one is applied within a second. */
        const applied = () =>
          page.evaluate(async () => {
            const { loops } = (await (await fetch("/api/p/preview/controls", { cache: "no-store" })).json()) as ControlsView;
            return loops.rafa!.commands.length;
          });
        const before = await applied();
        const offered = (await toggle(page).innerText()).trim();

        // Every read is held in the browser, so that the command is the first request to meet the login.
        let release = (): void => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        await page.route("**/api/**", async (route) => {
          if (route.request().method() === "GET") await released;
          await route.continue();
        });
        await drive("end-session", {});
        const ended = (await requests()).length;
        const sinceEnded = async () => (await requests()).slice(ended).filter((request) => request.path.startsWith("/api/"));
        await toggle(page).click();
        await page.getByText("this was not sent").waitFor();
        expect(await sinceEnded()).toEqual([{ method: "POST", path: "/api/p/preview/control", signedIn: false }]);
        expect(await page.getByText("Sent to the machine").count()).toBe(0);

        release();
        await page.unrouteAll({ behavior: "wait" });
        await signInButton(page).click();
        await expectLogin(page);
        await signIn(page, LOOP);
        await loopData(page).waitFor();
        await expectStripGone(page);
        expect((await sinceEnded()).filter((request) => request.method === "POST" && request.signedIn)).toEqual([]);
        expect(await page.getByText("Sent to the machine").count()).toBe(0);
        await expect.poll(() => toggle(page).isEnabled()).toBe(true);
        expect((await toggle(page).innerText()).trim()).toBe(offered);

        // One sent now is applied after any stored before it, so one more in all says the refused one never was.
        await toggle(page).click();
        await expect.poll(applied, { timeout: 15_000 }).toBeGreaterThan(before);
        expect(await applied()).toBe(before + 1);
        await page.context().close();
      });

      it("asks for nothing while signed out, but for one check each time it is shown", async () => {
        const page = await openLoop();
        await endSession(page);
        const quiet = await settledApiRequests();
        // An absence has no event to wait for: longer than the shortest poll, 5 s.
        await page.waitForTimeout(7_000);
        expect(await apiRequests()).toBe(quiet);

        for (let shown = 1; shown <= 3; shown += 1) {
          await showAgain(page);
          await expect.poll(apiRequests).toBeGreaterThanOrEqual(quiet + shown);
          expect(await settledApiRequests()).toBe(quiet + shown);
        }
        expect(await banner(page).getByText(ENDED).count()).toBe(1);
        await page.context().close();
      });

      it("calls a network that fails a failed read, never an ended session", async () => {
        const page = await openLoop();
        const unavailable = page.getByText(/^Unavailable: |^The machine's status could not be read: /);
        await page.context().setOffline(true);
        // The version wait already held outlives going offline, and with it open the
        // header's read is a minute apart. Coming back makes every polling read go at once.
        await leaveAndReturn(page);
        await unavailable.first().waitFor({ timeout: 15_000 });
        expect(await page.getByText(ENDED).count()).toBe(0);

        await page.context().setOffline(false);
        await leaveAndReturn(page);
        await expect.poll(() => unavailable.count(), { timeout: 15_000 }).toBe(0);
        await expectStripGone(page);
        await page.context().close();
      });
    });
  });
});
