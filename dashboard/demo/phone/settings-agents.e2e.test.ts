// @vitest-environment node
/**
 * The phone tests of a project's agents and their accounts, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-agents.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { barOf, ofProject } from "./screen";
import SCREEN from "./settings-agents.screen";
import { boxOf, browser, demo, onEachScreen, open, phoneSuite, still, stillPhone } from "./suite";

phoneSuite(SCREEN, () => {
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
        // The sheet opened anew knows nothing of that pick, so its answer is a toast.
        await page.getByRole("list", { name: "Notifications" }).getByText("dex", { exact: true }).waitFor();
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
});
