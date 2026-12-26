// @vitest-environment node
/**
 * Push alerts in a real browser (#872): turning them on and off from the
 * Notifications page, what the service worker shows for a push, and where a
 * tap goes.
 *
 * It drives the remote preview (`remote/preview.ts`), so a registration goes
 * through the hosted function and the relay. Two things are stood in for: the
 * browser's push service, which is on the internet, and the tap itself, which
 * no browser protocol can make. The push is Chromium's own, over DevTools.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page, type Worker } from "playwright-core";

import type { ProjectSettingsView, PushView } from "./contracts";
import { findChromium } from "./e2e-chromium";
import { bunPath } from "./fixtures";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("starts the remote preview and a headless chromium", 120_000);

const CHROMIUM = findChromium();
const PAGE = "/settings/notifications";
const LOOP = "/p/preview/loops/rafa";
const ELSEWHERE = "/p/preview/loops/rosa?ticket=7";
const TURN_ON = "Turn on alerts";
/** Vitest polls for one second, too short for the relay and the browser on a loaded host. */
const SOON = { timeout: 15_000 };

let preview: ChildProcess | null = null;
let origin = "";
let browser: Browser | null = null;

async function startPreview(): Promise<string> {
  const child = spawn(bunPath(), [join(import.meta.dirname, "remote", "preview.ts")], {
    env: { ...process.env, RALPH_REMOTE_PREVIEW_PORT: "0", RALPH_PREVIEW_HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  preview = child;
  return await new Promise<string>((resolve, reject) => {
    let said = "";
    const timer = setTimeout(() => reject(new Error(`the remote preview did not start in 80s:\n${said}`)), 80_000);
    const read = (chunk: Buffer): void => {
      said += chunk.toString();
      const found = /remote preview on (http:\/\/[^\s]+)/.exec(said);
      if (found === null) return;
      clearTimeout(timer);
      resolve(found[1]!);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the remote preview exited (${String(code)}):\n${said}`));
    });
  });
}

/**
 * A profile of its own whose push service is a stand-in: a subscription is a
 * line in local storage, and each question to the operator is counted there.
 */
async function profile(options: BrowserContextOptions = {}, permission: "granted" | "ask" = "granted"): Promise<BrowserContext> {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  if (permission === "granted") await context.grantPermissions(["notifications"], { origin });
  await context.addInitScript(() => {
    if (!("PushManager" in window) || !("Notification" in window)) return;
    const count = (what: string): void => localStorage.setItem(what, String(Number(localStorage.getItem(what) ?? 0) + 1));
    const held = (): PushSubscription | null => {
      const kept = localStorage.getItem("test-subscription");
      if (kept === null) return null;
      const { endpoint, key } = JSON.parse(kept) as { endpoint: string; key: number[] };
      return {
        endpoint,
        options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(key).buffer },
        toJSON: () => ({ endpoint, keys: { p256dh: "test-p256dh", auth: "test-auth" } }),
        unsubscribe: async () => {
          localStorage.removeItem("test-subscription");
          return true;
        },
      } as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async () => held();
    PushManager.prototype.subscribe = async (asked) => {
      count("test-subscribed");
      const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
      localStorage.setItem("test-subscription", JSON.stringify({ endpoint, key: [...(asked!.applicationServerKey as Uint8Array)] }));
      return held()!;
    };
    const ask = Notification.requestPermission.bind(Notification);
    Notification.requestPermission = () => {
      count("test-asked");
      return ask();
    };
  });
  return context;
}

/** What the cases use of a service worker's scope: this suite is typed as a page's, which has none of it. */
interface WorkerScope {
  /** What a tap did with the windows, in order. */
  went: string[];
  /** How many alerts the browser has finished showing. */
  shown: number;
  setTimeout: typeof setTimeout;
  registration: ServiceWorkerRegistration;
  clients: { openWindow: (href: string) => Promise<null> };
  WindowClient: { prototype: { focus: () => Promise<unknown> } };
  NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
  dispatchEvent: (event: Event) => boolean;
}

const hostDevices = async (): Promise<PushView["devices"]> => ((await (await fetch(`${origin}/api/push`)).json()) as PushView).devices;
const thisDevice = (page: Page) => page.getByRole("group", { name: "This device" });

describe.skipIf(CHROMIUM === null)("push alerts", () => {
  beforeAll(async () => {
    origin = await startPreview();
    browser = await chromium.launch({ executablePath: CHROMIUM!, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    preview?.kill("SIGTERM");
  });

  describe("on the Notifications page", () => {
    it("turn on for this device after a tap, and off again, here and on the host", async () => {
      const context = await profile();
      const page = await context.newPage();
      await page.goto(`${origin}${PAGE}`);
      const before = await hostDevices();
      await page.getByRole("button", { name: TURN_ON }).click();
      await thisDevice(page).getByText("Alerts are on for this device").waitFor();
      await expect.poll(async () => (await hostDevices()).length, SOON).toBe(before.length + 1);
      const added = (await hostDevices()).find(({ id }) => !before.some((device) => device.id === id))!;
      expect(added).toMatchObject({ name: "Chrome on Linux", origin });
      // The page finds its own row by hashing its own address.
      await page.getByRole("listitem").filter({ hasText: "This device" }).filter({ hasText: added.name }).waitFor();

      // Another visit, which has only the host's list and the subscription to go by.
      await page.reload();
      await thisDevice(page).getByRole("button", { name: "Turn off" }).click();
      await page.getByRole("button", { name: TURN_ON }).waitFor();
      await expect.poll(hostDevices, SOON).toEqual(before);
      expect(await page.evaluate(() => localStorage.getItem("test-subscription"))).toBeNull();
      await context.close();
    });

    it("on a phone, put this device first in the list once they are on, and turn off with its removal (#1049)", async () => {
      const context = await profile({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      await page.goto(`${origin}${PAGE}`);
      const before = await hostDevices();
      await page.getByRole("button", { name: TURN_ON }).tap();
      await page.getByText("Alerts are on for this device").waitFor();
      const first = page.locator('[data-record^="push-device:"]').first();
      await first.filter({ hasText: "This device" }).tap();
      const sheet = page.locator("[data-detail-sheet]");
      await sheet.getByRole("button", { name: "Remove…" }).tap();
      await sheet.getByRole("button", { name: "Turn off and remove" }).tap();
      await sheet.waitFor({ state: "detached" });
      await page.getByText("Alerts are off for this device.", { exact: true }).waitFor();
      await page.getByRole("button", { name: TURN_ON }).waitFor();
      await expect.poll(hostDevices, SOON).toEqual(before);
      expect(await page.evaluate(() => localStorage.getItem("test-subscription"))).toBeNull();
      await context.close();
    });

    it("are said to be off, and are repaired, when the host does not know the subscription or its key", async () => {
      const cases = [
        { key: [4, ...Array<number>(64).fill(0)], text: /does not have it in its list/ },
        { key: [4, ...Array<number>(64).fill(9)], text: /a key the host no longer uses/ },
      ];
      await Promise.all(
        cases.map(async ({ key, text }) => {
          const context = await profile();
          await context.addInitScript((made) => {
            if (localStorage.getItem("test-seeded") !== null) return;
            localStorage.setItem("test-seeded", "1");
            localStorage.setItem("test-subscription", JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/left-over", key: made }));
          }, key);
          const page = await context.newPage();
          await page.goto(`${origin}${PAGE}`);
          await thisDevice(page).getByText(text).waitFor();
          await page.getByRole("button", { name: TURN_ON }).click();
          await thisDevice(page).getByRole("button", { name: "Turn off" }).waitFor();
          // A new address: the old one may be dead, which is why the host dropped it.
          expect(await page.evaluate(() => localStorage.getItem("test-subscription"))).not.toContain("left-over");
          await thisDevice(page).getByRole("button", { name: "Turn off" }).click();
          await page.getByRole("button", { name: TURN_ON }).waitFor();
          await context.close();
        }),
      );
    });

    it("say why they cannot be turned on, each reason in its own words", async () => {
      const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
      const cases: Array<{ text: RegExp; options?: BrowserContextOptions; prepare?: (context: BrowserContext) => Promise<unknown>; tap?: boolean }> = [
        { text: /Add to Home Screen/, options: { userAgent: iphone } },
        {
          text: /were blocked in this browser/,
          prepare: (context) => context.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "denied" })),
        },
        { text: /plain http/, prepare: (context) => context.addInitScript(() => Object.defineProperty(window, "isSecureContext", { value: false })) },
        { text: /cannot receive push/, prepare: (context) => context.addInitScript(() => Reflect.deleteProperty(window, "PushManager")) },
        {
          text: /This is the demo/,
          prepare: (context) =>
            context.route(`${origin}${PAGE}`, async (route) => {
              const response = await route.fetch();
              await route.fulfill({ response, body: (await response.text()).replace("<head>", '<head><meta name="ralph-demo" content="1">') });
            }),
        },
        {
          text: /store needs an update/,
          tap: true,
          prepare: (context) =>
            context.route("**/api/push/devices", (route) => route.fulfill({ status: 503, json: { error: "StoreOutdated", message: "the hosted store needs an update first" } })),
        },
      ];
      await Promise.all(
        cases.map(async ({ text, options, prepare, tap }) => {
          const context = await profile(options);
          await prepare?.(context);
          const page = await context.newPage();
          await page.goto(`${origin}${PAGE}`);
          if (tap) await page.getByRole("button", { name: TURN_ON }).click();
          await thisDevice(page).getByRole("status").getByText(text).waitFor();
          expect(await page.getByRole("button", { name: TURN_ON }).count()).toBe(0);
          await context.close();
        }),
      );
    });

    it("are chosen by kind and by project for a device that is not this one, and one part at a time", async () => {
      const context = await profile();
      const page = await context.newPage();
      await page.goto(`${origin}${PAGE}`);
      const { id, choices } = (await hostDevices()).find(({ name }) => name === "Work desktop")!;
      expect(choices).toEqual({ kinds: {}, projects: null });
      const chosen = async () => (await hostDevices()).find((device) => device.id === id)!.choices!;
      const row = page.getByRole("listitem").filter({ hasText: "Work desktop" });
      const form = page.getByRole("form", { name: "Alerts for Work desktop" });
      const save = form.getByRole("button", { name: "Save" });

      await row.getByRole("button", { name: "Choose alerts" }).click();
      const needsYou = form.getByRole("group", { name: /Needs you/ });
      expect(await needsYou.getByRole("checkbox", { name: "Gate failed" }).isChecked()).toBe(true);
      expect(await form.getByRole("group", { name: /For information/ }).getByRole("checkbox", { name: "PR merged" }).isChecked()).toBe(false);
      expect(await save.isDisabled()).toBe(true);
      await needsYou.getByRole("checkbox", { name: "Gate failed" }).click();
      await form.getByRole("checkbox", { name: "PR merged" }).click();
      await save.click();
      await expect.poll(chosen, SOON).toEqual({ kinds: { "gate-failure": false, "pr-merged": true }, projects: null });
      await form.waitFor({ state: "detached" });

      await row.getByRole("button", { name: "Choose alerts" }).click();
      await form.getByRole("radio", { name: "Only these projects" }).click();
      // An empty list is not a choice.
      await form.getByText("Choose at least one project.").waitFor();
      expect(await save.isDisabled()).toBe(true);
      const projects = form.getByRole("group", { name: "Projects" }).getByRole("checkbox");
      await projects.first().click();
      await save.click();
      await expect.poll(async () => (await chosen()).projects?.length, SOON).toBe(1);
      const { kinds, projects: only } = await chosen();
      expect(kinds).toEqual({ "gate-failure": false, "pr-merged": true });
      await row.getByText(`Gets 15 of 26 kinds of alert, from ${only![0]!}`).waitFor();
      await context.close();
    });

    it("are never asked for by loading a page", async () => {
      const context = await profile({}, "ask");
      const page = await context.newPage();
      for (const path of ["/factory", LOOP, "/p/preview/notifications", "/p/preview/backlog", "/p/preview/ci", "/settings", PAGE]) {
        await page.goto(`${origin}${path}`);
        await page.locator("#root :is(h1, h2, h3)").filter({ visible: true }).first().waitFor();
      }
      await page.getByRole("button", { name: TURN_ON }).waitFor();
      expect(await page.evaluate(() => [localStorage.getItem("test-asked"), localStorage.getItem("test-subscribed")])).toEqual([null, null]);
      await context.close();
    });
  });

  describe("in the service worker", () => {
    interface Shown {
      title: string;
      body: string;
      tag: string;
    }

    /** A page the worker controls, and a way to push to that worker and to tap what it shows. */
    async function installed(path: string) {
      const context = await profile();
      const page = await context.newPage();
      await page.goto(`${origin}${path}`);
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      const worker: Worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
      await worker.evaluate(() => {
        const scope = self as unknown as WorkerScope;
        // Only a real tap may focus or open a window, so both are recorded instead.
        scope.went = [];
        scope.WindowClient.prototype.focus = async function () {
          scope.went.push("focus");
          return this;
        };
        scope.clients.openWindow = async (href) => {
          scope.went.push(href);
          return null;
        };
        scope.shown = 0;
        const show = scope.registration.showNotification.bind(scope.registration);
        scope.registration.showNotification = async (title, options) => {
          await show(title, options);
          scope.shown += 1;
        };
        // A page on a loaded host may need longer to answer than a tap allows.
        const later = setTimeout;
        scope.setTimeout = ((run: () => void, ms?: number) => later(run, (ms ?? 0) * 40)) as typeof setTimeout;
      });
      const devtools = await context.newCDPSession(page);
      const registrationId = await new Promise<string>((resolve) => {
        devtools.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
          const found = registrations.find(({ scopeURL }) => scopeURL === `${origin}/`);
          if (found !== undefined) resolve(found.registrationId);
        });
        void devtools.send("ServiceWorker.enable");
      });
      const push = async (data: string): Promise<Shown> => {
        const finished = () => worker.evaluate(() => (self as unknown as WorkerScope).shown);
        const before = await finished();
        await devtools.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data });
        // Never poll `getNotifications()` for it: Chromium drops an alert that is stored but not
        // yet on screen when that is read, so a read too early loses the alert for good.
        await expect.poll(finished, SOON).toBe(before + 1);
        const shown = await worker.evaluate(async () =>
          (await (self as unknown as WorkerScope).registration.getNotifications()).map(({ title, body, tag }) => ({ title, body, tag })),
        );
        expect(shown).toHaveLength(1);
        return shown[0]!;
      };
      /** Taps the one alert shown; answers what the worker did with the windows, and leaves nothing on screen. */
      const tap = () =>
        worker.evaluate(async () => {
          const scope = self as unknown as WorkerScope;
          scope.went = [];
          const [notification] = await scope.registration.getNotifications();
          const event = new scope.NotificationEvent("notificationclick", { notification: notification! });
          let work: Promise<unknown> = Promise.resolve();
          // An event made by a script may not call the real one.
          Object.defineProperty(event, "waitUntil", { value: (until: Promise<unknown>) => (work = until) });
          scope.dispatchEvent(event);
          await work;
          return { went: scope.went, left: (await scope.registration.getNotifications()).length };
        });
      const alert = (navigate: string) => JSON.stringify({ web_push: 8030, notification: { title: "preview · rosa", body: "Ticket #7 blocked", tag: "preview/ticket-blocked/7", navigate } });
      return { context, page, push, tap, alert };
    }

    it("shows a push's title, text and tag, and something for one it cannot read", async () => {
      const { context, push, tap, alert } = await installed(LOOP);
      expect(await push(alert(`${origin}${ELSEWHERE}`))).toEqual({ title: "preview · rosa", body: "Ticket #7 blocked", tag: "preview/ticket-blocked/7" });
      await tap();
      for (const unreadable of ["", "not json", "null", '{"notification":{"body":"no title"}}']) {
        expect((await push(unreadable)).title, `for ${JSON.stringify(unreadable)}`).toBe("Fresnel: something needs you");
        expect(await tap()).toEqual({ went: ["focus"], left: 0 });
      }
      await context.close();
    });

    it("moves an open window to the address with no reload, a search typed in it or not", async () => {
      const { context, page, push, tap, alert } = await installed("/p/preview/backlog");
      await page.getByRole("searchbox").first().fill("rafa");
      await page.evaluate(() => void ((window as { stayed?: boolean }).stayed = true));
      await push(alert(`${origin}${ELSEWHERE}`));
      expect(await tap()).toEqual({ went: ["focus"], left: 0 });
      await page.waitForURL(`${origin}${ELSEWHERE}`);
      await page.getByRole("heading", { name: "rosa" }).first().waitFor();
      expect(await page.evaluate(() => (window as { stayed?: boolean }).stayed)).toBe(true);
      await context.close();
    });

    it("opens another window when the open one holds unsaved text, until that text is gone", async () => {
      const { context, page, push, tap, alert } = await installed(PAGE);
      await page.getByRole("button", { name: "Rename" }).first().click();
      const name = page.getByRole("textbox", { name: /^New name for/ });
      await name.fill("Half a thought");
      await push(alert(`${origin}${ELSEWHERE}`));
      expect(await tap()).toEqual({ went: [`${origin}${ELSEWHERE}`], left: 0 });
      expect(new URL(page.url()).pathname).toBe(PAGE);
      expect(await name.inputValue()).toBe("Half a thought");

      await page.getByRole("button", { name: "Cancel" }).click();
      await push(alert(`${origin}${ELSEWHERE}`));
      expect(await tap()).toEqual({ went: ["focus"], left: 0 });
      await page.waitForURL(`${origin}${ELSEWHERE}`);
      await context.close();
    });

    it("counts a draft whose field is no longer on the page, and leaves the intake page where it is", async () => {
      const { context, page, push, tap, alert } = await installed("/p/preview/intake");
      await push(alert(`${origin}${ELSEWHERE}`));
      expect(await tap()).toEqual({ went: [`${origin}${ELSEWHERE}`], left: 0 });

      // The preview's machine has no settings to relay, and the form needs some.
      const config = { repo: "example-org/preview", owner: "example-org", baseBranch: "main", displayName: "Preview", gates: [], requiredChecks: [], refuseFiles: [], worktreeSetup: [] };
      const dir = "/home/dev/worktrees";
      const settings: ProjectSettingsView = {
        project: "preview",
        checkout: { path: "/home/dev/preview", addedAt: null },
        worktreesDir: dir,
        worktreesDefault: true,
        defaultWorktreesDir: dir,
        config,
        problems: [],
        worktrees: [],
        worktreesProblem: null,
      };
      expect((await fetch(`${origin}/__remote-preview/snapshot`, { method: "POST", body: JSON.stringify({ key: "settings", value: settings }) })).status).toBe(200);
      await page.goto(`${origin}/p/preview/settings/general`);
      await page.getByRole("textbox", { name: "Display name" }).fill("Half a thought");
      await page.locator('a[href="/p/preview/settings/gates"]').first().click();
      await page.getByRole("heading", { name: "Gates" }).first().waitFor();
      expect(await page.getByRole("textbox", { name: "Display name" }).count()).toBe(0);
      await push(alert(`${origin}${ELSEWHERE}`));
      expect(await tap()).toEqual({ went: [`${origin}${ELSEWHERE}`], left: 0 });
      expect(new URL(page.url()).pathname).toBe("/p/preview/settings/gates");
      await context.close();
    });

    it("opens a window when there is none, and never an address on another origin", async () => {
      const { context, page, push, tap, alert } = await installed(LOOP);
      await push(alert("https://elsewhere.example.test/p/preview"));
      expect(await tap()).toEqual({ went: ["focus"], left: 0 });
      await page.waitForURL((url) => url.origin === origin && url.pathname !== LOOP);

      await push(alert(`${origin}${ELSEWHERE}`));
      await page.goto("about:blank");
      expect(await tap()).toEqual({ went: [`${origin}${ELSEWHERE}`], left: 0 });
      await context.close();
    });
  });
});
