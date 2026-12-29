// @vitest-environment node
/**
 * The phone tests of the Factory's Claude accounts, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `factory-accounts.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./factory-accounts.screen";
import { boxOf, browser, demo, onEachScreen, open, phone, phoneSuite, SCREENS, settled, showcased, still, stillPhone, stoodStill } from "./suite";

phoneSuite(SCREEN, () => {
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
            // The harness writes the directory's account first: a read meanwhile has it among neither.
            const taking = body.action === "add" && at.__refuse === null ? view!.detected.find((entry) => entry.configDir === body.dir) : undefined;
            if (taking !== undefined) taking.registeredAs = body.name;
            await at.__hold;
            if (at.__refuse !== null) return Response.json({ ok: false, message: at.__refuse, view });
            const { accounts, detected } = view!;
            if (body.action === "add") {
              const found = detected.find((entry) => entry.configDir === body.dir);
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
        // The step back lands after the answer: until it does, both views hold the line.
        await sheet(page).getByRole("heading", { name: "backup", exact: true }).waitFor();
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

    const hold = (page: Page) =>
      page.evaluate(() => {
        const at = window as unknown as Registry;
        at.__hold = new Promise((resolve) => (at.__release = resolve));
      });
    const release = (page: Page) => page.evaluate(() => (window as unknown as Registry).__release());

    it("keeps the sheet of a login being registered when a read has it among neither the found ones nor the accounts", async () => {
      await withRegistry(async (page) => {
        await unfold(page);
        await page.locator('[data-record^="claude-account:found:"]').filter({ hasText: "robin@example.org" }).tap();
        await still(page);
        await hold(page);
        await button(sheet(page), "Register").tap();
        await button(sheet(page), "Registering…").waitFor();
        // Left and come back to, the page reads at once: its own poll is a minute away.
        await page.evaluate(() => {
          for (const state of ["hidden", "visible"]) {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        });
        await page.locator('[data-record^="claude-account:found:"]').filter({ hasText: "robin@example.org" }).waitFor({ state: "detached" });
        await still(page);
        expect(await sheet(page).getAttribute("data-state")).toBe("open");
        expect(await sheet(page).getByText("This is no longer in the list.").count()).toBe(0);
        await release(page);
        await sheet(page).getByRole("heading", { name: "work", exact: true }).waitFor();
        await sheet(page).getByText("Added work").waitFor();
      });
    });

    it("leaves the next account's sheet open when the removal of the one before it is answered", async () => {
      await withRegistry(async (page) => {
        await opened(page, "account:backup");
        await button(sheet(page), "Remove…").tap();
        await hold(page);
        await button(sheet(page), "Remove backup").tap();
        await button(sheet(page), "Removing…").waitFor();
        await closed(page);
        await opened(page, "account:spare");
        await release(page);
        await page.locator("[data-page-body]").getByText("remove backup: done").waitFor();
        await row(page, "account:backup").waitFor({ state: "detached" });
        await still(page);
        expect(await sheet(page).getAttribute("data-state")).toBe("open");
        expect(await sheet(page).getByRole("heading", { name: "spare", exact: true }).isVisible()).toBe(true);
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
        await steer(page, { __refuse: "an agent holds it" });
        await hold(page);
        await button(sheet(page), "Remove backup").tap();
        await button(sheet(page), "Removing…").waitFor();
        expect(await button(sheet(page), "Cancel").isDisabled()).toBe(true);
        await button(sheet(page), "Back").tap();
        await sheet(page).getByRole("heading", { name: "backup", exact: true }).waitFor();
        await release(page);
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
});
