// @vitest-environment node
/**
 * The phone tests of the Factory's Notifications settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory-notifications.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import type { PushView } from "../../contracts";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import SCREEN, { BROKEN, DESKTOP } from "./factory-notifications.screen";
import { barOf, moreOf, ofProject } from "./screen";
import { boxOf, browser, demo, onEachScreen, open, phone, phoneSuite, SCREENS, settled, still, stillPhone, stoodStill, toSettings } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the push devices (#1049)", () => {
    const PATH = "/settings/notifications";
    const PHONE = "3f9a1c27d4e80b56";
    const sheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const body = (page: Page): Locator => page.locator("[data-page-body]");
    const row = (page: Page, id: string): Locator => page.locator(`[data-record="push-device:${id}"]`);
    const button = (scope: Page | Locator, name: string | RegExp): Locator => scope.getByRole("button", { name, exact: true });
    const said = async (rows: Locator): Promise<string[]> => (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
    const opened = async (page: Page, id: string): Promise<void> => {
      await row(page, id).tap();
      await sheet(page).waitFor();
      await still(page);
    };
    const closed = async (page: Page): Promise<void> => {
      await button(sheet(page), "Close").tap();
      await sheet(page).waitFor({ state: "detached" });
    };

    type Host = Window & { __refuse: string | null; __view: Partial<PushView> | null; __sent: { action: string }[]; __hold: Promise<void> | null; __release: () => void };
    const steer = (page: Page, next: Partial<Pick<Host, "__refuse" | "__view">>) => page.evaluate((set) => void Object.assign(window, set), next);

    /** The demo answers the changes itself; this says no in its place, or has its next read say something else. */
    async function withHost(use: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        await context.addInitScript(() => {
          const at = window as unknown as Host;
          Object.assign(at, { __refuse: null, __view: null, __sent: [], __hold: null });
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            if (pathname.endsWith("/api/push")) {
              const answer = await inner(input, init);
              return at.__view === null ? answer : Response.json({ ...((await answer.json()) as PushView), ...at.__view });
            }
            if (!pathname.endsWith("/api/push/devices")) return inner(input, init);
            at.__sent.push(JSON.parse(String(init!.body)) as { action: string });
            await at.__hold;
            return at.__refuse === null ? inner(input, init) : Response.json({ error: "PushRefused", message: at.__refuse }, { status: 409 });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, PATH);
        await row(page, DESKTOP).waitFor();
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await use(page);
      } finally {
        await context.close();
      }
    }
    const sent = (page: Page) => page.evaluate(() => (window as unknown as Host).__sent);

    it("says first whether this device gets alerts, then lists every device with its one fact, those in need first", async () => {
      await onEachScreen(
        PATH,
        async (page, width) => {
          await row(page, DESKTOP).waitFor();
          expect(await said(page.locator('[data-record^="push-device:"]'))).toEqual([
            "Work desktop Failing · the push service did not answer within 8 s",
            "iPhone Silent · Gets no alerts",
            "Unnamed device Cannot be used · its file is not valid JSON",
            "Pixel phone 15 of 26 kinds · all projects",
          ]);
          const text = await body(page).innerText();
          const order = ["This is the demo", "All devices", "Work desktop", "Send test"].map((part) => text.indexOf(part));
          expect(order[0], `at ${width}px`).toBeGreaterThanOrEqual(0);
          expect(order).toEqual([...order].sort((a, b) => a - b));
          for (const only of ["Choose alerts", "Rename", "Remove…"]) expect(await button(page, only).count(), `${only} is in the sheet`).toBe(0);
        },
        stillPhone,
      );
    });

    it("puts the host's warning over everything", async () => {
      await withHost(async (page) => {
        await steer(page, { __view: { alerts: { on: false, why: null } } });
        // Any change is followed by a read.
        await button(page, "Send test").tap();
        await opened(page, PHONE);
        await button(sheet(page), "Rename").tap();
        await sheet(page).getByLabel("New name").fill("Pocket");
        await button(sheet(page), "Save").tap();
        await sheet(page).getByText("Renamed to Pocket.").waitFor();
        await closed(page);
        const warning = await boxOf(body(page).getByText(/^The host is not sending its alerts/));
        expect(warning.y).toBeLessThan((await boxOf(page.getByRole("heading", { name: "This device" }))).y);
        expect(await body(page).getByText("Renamed to Pocket.").count(), "read in the sheet, so gone with it").toBe(0);
      });
    });

    it("tells the whole reason in the sheet, and keeps a typed name when the host refuses it", async () => {
      await withHost(async (page) => {
        await opened(page, DESKTOP);
        const text = await sheet(page).innerText();
        for (const part of ["the push service did not answer within 8 s", "https://dashboard.example.test", "Gets 15 of 26 kinds of alert, from storefront", "Last sent"]) expect(text).toContain(part);

        await button(sheet(page), "Rename").tap();
        const name = sheet(page).getByLabel("New name");
        expect(await name.evaluate((field) => field === document.activeElement)).toBe(true);
        expect(await name.inputValue()).toBe("Work desktop");
        await name.fill(" ");
        expect(await button(sheet(page), "Save").isDisabled()).toBe(true);
        await name.fill("Tower");
        await steer(page, { __refuse: "the device list is locked" });
        await button(sheet(page), "Save").tap();
        await sheet(page).getByText("the device list is locked").waitFor();
        expect(await name.inputValue()).toBe("Tower");
        await steer(page, { __refuse: null });
        await button(sheet(page), "Save").tap();
        await sheet(page).getByRole("heading", { name: "Tower" }).waitFor();
        await sheet(page).getByText("Renamed to Tower.").waitFor();
        await closed(page);

        await opened(page, "c2a95d0e7b1f4386");
        expect(await sheet(page).innerText()).toContain("Gets no project's alerts: the ones it was set to have left this host");
      });
    });

    it("chooses alerts with Save always in sight, and a refusal or a stray tap keeps the ticks", async () => {
      await withHost(async (page) => {
        await opened(page, PHONE);
        await button(sheet(page), "Choose alerts").tap();
        const form = sheet(page).getByRole("form", { name: "Alerts for Pixel phone" });
        await form.waitFor();
        const save = button(sheet(page), "Save");
        expect(await save.isDisabled()).toBe(true);
        expect(await form.getByRole("checkbox").count(), "the fifteen that need the operator").toBe(15);
        await button(form, "For information · 0 of 11 on").tap();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          await still(page);
          for (const part of ["Needs you · 15 of 15 on", "For information · 0 of 11 on", "Only these projects"]) {
            await form.getByText(part).scrollIntoViewIfNeeded();
            const box = await boxOf(save);
            expect(box.y + box.height, `Save at ${screen.width}px, at ${part}`).toBeLessThanOrEqual(screen.height);
          }
          const heights = await form.locator("label").evaluateAll((rows) => rows.map((each) => each.getBoundingClientRect().height));
          expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
        }

        await form.getByRole("checkbox", { name: "Gate failed" }).tap();
        await form.getByRole("checkbox", { name: "PR merged" }).tap();
        await button(form, "Needs you · 14 of 15 on").waitFor();
        await button(form, "For information · 1 of 11 on").waitFor();
        await steer(page, { __refuse: "the device list is locked" });
        await save.tap();
        await sheet(page).getByText("the device list is locked").waitFor();
        expect(await form.getByRole("checkbox", { name: "Gate failed" }).isChecked()).toBe(false);

        // Closed by accident: the page still knows of it, and so does what would lose it.
        await closed(page);
        await body(page).getByText("Changed here and not saved yet: Pixel phone.").waitFor();
        await barOf(page).getByRole("link", { name: "Agents" }).tap();
        await page.getByRole("dialog", { name: /^Leave without sending/ }).getByRole("button", { name: "Stay" }).tap();
        await opened(page, PHONE);
        await sheet(page).getByText("Your choice of alerts is not saved yet.").waitFor();
        await button(sheet(page), "Choose alerts").tap();
        await button(form, "Needs you · 14 of 15 on").waitFor();

        // Back to one change, which moves the count.
        await button(form, "For information · 1 of 11 on").tap();
        await form.getByRole("checkbox", { name: "PR merged" }).tap();
        await steer(page, { __refuse: null });
        await save.tap();
        await sheet(page).getByText("Saved. The next alert follows it.").waitFor();
        await sheet(page).getByText("Gets 14 of 26 kinds of alert, from all projects").waitFor();
        expect(await sheet(page).getByText("Your choice of alerts is not saved yet.").count()).toBe(0);
        expect((await sent(page)).at(-1)).toEqual({ action: "choose", device: PHONE, kinds: { "gate-failure": false } });
      });
    });

    it("forgets a tick taken back, so what another page chose meanwhile shows, and says a typed name is not saved", async () => {
      await withHost(async (page) => {
        await opened(page, PHONE);
        await button(sheet(page), "Choose alerts").tap();
        const gate = sheet(page).getByRole("checkbox", { name: "Gate failed" });
        await gate.tap();
        await gate.tap();
        await button(sheet(page), "Back").tap();
        const { devices } = (await page.evaluate(async () => (await fetch("/api/push")).json())) as PushView;
        await steer(page, { __view: { devices: devices.map((device) => (device.id === PHONE ? { ...device, choices: { kinds: { "gate-failure": false }, projects: null } } : device)) } });
        // Any change is followed by a read, a refused one too.
        await steer(page, { __refuse: "the device list is locked" });
        await button(sheet(page), "Rename").tap();
        await sheet(page).getByLabel("New name").fill("Pocket");
        await button(sheet(page), "Save").tap();
        await sheet(page).getByText("Gets 14 of 26 kinds of alert, from all projects").waitFor();
        await closed(page);
        await body(page).getByText("Changed here and not saved yet: Pixel phone.").waitFor();
        await opened(page, PHONE);
        expect(await sheet(page).getByLabel("New name").inputValue()).toBe("Pocket");
        await button(sheet(page), "Cancel").tap();
        await button(sheet(page), "Choose alerts").tap();
        await gate.waitFor();
        expect(await gate.isChecked()).toBe(false);
      });
    });

    it("keeps the ticks of a phone turned on its side, and back", async () => {
      await withHost(async (page) => {
        await page.setViewportSize({ width: 844, height: 390 });
        await page.getByRole("listitem").filter({ hasText: "Pixel phone" }).getByRole("button", { name: "Choose alerts" }).tap();
        const wide = page.getByRole("form", { name: "Alerts for Pixel phone" });
        await wide.getByRole("checkbox", { name: "Gate failed" }).tap();
        await page.setViewportSize(SCREENS[0]);
        await body(page).getByText("Changed here and not saved yet: Pixel phone.").waitFor();
        await page.setViewportSize({ width: 844, height: 390 });
        await wide.waitFor();
        expect(await wide.getByRole("checkbox", { name: "Gate failed" }).isChecked()).toBe(false);
      });
    });

    it("asks before a removal, says a refusal beside the button, and offers nothing else for a device that cannot be used", async () => {
      await withHost(async (page) => {
        await opened(page, BROKEN);
        await sheet(page).getByText("its file is not valid JSON").waitFor();
        expect(await said(sheet(page).locator("[data-sheet-foot] button"))).toEqual(["Remove…"]);
        await closed(page);

        await opened(page, DESKTOP);
        await button(sheet(page), "Remove…").tap();
        await sheet(page).getByRole("heading", { name: "Remove Work desktop?" }).waitFor();
        await button(sheet(page), "Cancel").tap();
        await button(sheet(page), "Remove…").tap();
        expect(await sent(page)).toEqual([]);
        await steer(page, { __refuse: "the device list is locked" });
        await button(sheet(page), "Remove it").tap();
        await sheet(page).getByText("the device list is locked").waitFor();
        await steer(page, { __refuse: null });
        await button(sheet(page), "Remove it").tap();
        await sheet(page).waitFor({ state: "detached" });
        await body(page).getByText("Removed Work desktop.").waitFor();
        await row(page, DESKTOP).waitFor({ state: "detached" });
      });
    });

    it("leaves the next device's sheet open when the removal of the one before it is answered", async () => {
      await withHost(async (page) => {
        await opened(page, DESKTOP);
        await button(sheet(page), "Remove…").tap();
        await page.evaluate(() => {
          const at = window as unknown as Host;
          at.__hold = new Promise((resolve) => (at.__release = resolve));
        });
        await button(sheet(page), "Remove it").tap();
        await button(sheet(page), "Removing…").waitFor();
        await closed(page);
        await opened(page, PHONE);
        const name = await sheet(page).getByRole("heading").innerText();
        await page.evaluate(() => (window as unknown as Host).__release());
        await body(page).getByText("Removed Work desktop.").waitFor();
        await row(page, DESKTOP).waitFor({ state: "detached" });
        await still(page);
        expect(await sheet(page).getAttribute("data-state")).toBe("open");
        expect(await sheet(page).getByRole("heading").innerText()).toBe(name);
      });
    });

    it("keeps a refusal in sight when the device is gone and its sheet closes by itself", async () => {
      await withHost(async (page) => {
        await opened(page, DESKTOP);
        await button(sheet(page), "Rename").tap();
        await sheet(page).getByLabel("New name").fill("Tower");
        await steer(page, { __refuse: `there is no device ${DESKTOP}`, __view: { devices: [] } });
        await button(sheet(page), "Save").tap();
        await sheet(page).waitFor({ state: "detached" });
        await body(page).getByText(`there is no device ${DESKTOP}`).waitFor();
      });
    });

    it("sends a test and shows what happened to each device, or why it was refused, clear of the bar", async () => {
      await withHost(async (page) => {
        await steer(page, { __refuse: "the device list is locked" });
        await button(page, "Send test").tap();
        const refusal = body(page).getByText("the device list is locked");
        await refusal.waitFor();
        expect((await boxOf(refusal)).y).toBeGreaterThan((await boxOf(button(page, "Send test"))).y);
        await steer(page, { __refuse: null });
        await button(page, "Send test").tap();
        const last = body(page).getByText("Skipped: its file is not valid JSON");
        await last.waitFor();
        await body(page).getByText("Not taken: the push service did not answer within 8 s").waitFor();
        const [line, bar] = [await boxOf(last), await boxOf(barOf(page))];
        expect(line.y + line.height).toBeLessThanOrEqual(bar.y);
      });
    });

    it("is the two cards on a desktop", async () => {
      const context = await stoodStill(await browser!.newContext({ viewport: { width: 1280, height: 900 } }));
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${PATH}`, { timeout: RENDER_TIMEOUT_MS });
        const list = page.getByRole("group", { name: "All devices" });
        await list.getByRole("button", { name: "Choose alerts" }).first().waitFor();
        expect(await list.getByRole("button", { name: "Rename" }).count()).toBe(3);
        expect(await list.getByRole("button", { name: "Remove" }).count()).toBe(4);
        await list.getByRole("listitem").filter({ hasText: "Work desktop" }).getByRole("button", { name: "Choose alerts" }).click();
        expect(await page.getByRole("form", { name: "Alerts for Work desktop" }).getByRole("checkbox").count()).toBeGreaterThan(26);
        expect(await page.locator('[data-slot="record-row"], [data-detail-sheet]').count()).toBe(0);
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
  });
});
