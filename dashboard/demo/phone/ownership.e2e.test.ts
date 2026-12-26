// @vitest-environment node
/**
 * The phone tests of Ownership, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `ownership.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./ownership.screen";
import { ofProject } from "./screen";
import { browser, demo, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("Ownership (#1064, #1065)", () => {
    const OWNERSHIP = ofProject("/ownership");
    const foldOf = (page: Page, title: string): Locator => page.locator('[data-slot="fold"]').filter({ has: page.getByRole("button", { name: new RegExp(`^${title} `) }) });
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();

    async function openOwnership(viewport: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${OWNERSHIP}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, viewport.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    it.each(SCREENS)("opens on the contested ticket, with the lapsed and the healthy ones folded, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const rows = rowsIn(page);
        expect((await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
          "Export the monthly report as CSV #4101 · ada and nox",
          "Title unknown #4093 · veri, no claim found",
          "Let an admin rename a workspace #4111 · quin, claim not confirmed",
          "Title unknown #4131 · tria, no claim found",
        ]);
        expect(await rows.first().getByRole("img", { name: "contested", includeHidden: true }).count()).toBe(1);
        const folds = page.locator('[data-slot="fold"]');
        expect(await folds.locator("h2 button").evaluateAll((all) => all.map((one) => one.getAttribute("aria-expanded")))).toEqual(["true", "true", "false", "false"]);
        expect(await words(folds.nth(2))).toBe("Expired 3 No owner");
        expect(await words(folds.nth(3))).toMatch(/^Active 7 bo, cleo, dex \+4$/);
        expect(await page.locator("table").count()).toBe(0);
      });
    });

    it.each(SCREENS)("has no fault with every group open, 5 rows in one until the rest is asked for, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        for (const title of ["Expired", "Active"]) await foldOf(page, title).getByRole("button").first().tap();
        await expect.poll(() => rowsIn(foldOf(page, "Expired")).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(3);
        const active = foldOf(page, "Active");
        await expect.poll(() => rowsIn(active).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(5);
        await active.getByRole("button", { name: "Show all 7" }).tap();
        await expect.poll(() => rowsIn(active).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(7);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it("shows both claims of the contested ticket, and goes to each loop and to the ticket", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const sheet = sheetOf(page);
        const openSheet = async (): Promise<void> => {
          await rowsIn(page).first().tap();
          await sheet.waitFor();
          await still(page);
        };
        await openSheet();
        expect(await words(sheet)).toContain("More than one loop holds or works on this ticket. Open a loop to stop it.");
        const claims = sheet.locator("ul > li");
        expect(await claims.count()).toBe(2);
        expect(await claims.locator("dt").allInnerTexts()).toEqual(["Taken", "Expires", "Evidence", "Taken", "Expires", "Evidence"]);
        // ada holds a lease; nox only a label, which nobody can date.
        expect(await words(claims.nth(0))).toMatch(/^ada active Taken .*\d.* Expires .*\d.* Evidence leased · /i);
        expect(await words(claims.nth(1))).toMatch(/^nox unknown Taken unknown Expires unknown Evidence labeled$/i);
        const foot = sheet.locator("[data-sheet-foot] a");
        expect(await foot.allInnerTexts()).toEqual(["Open ada", "Open nox", "Open ticket"]);
        for (const button of await foot.all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        for (const loop of ["ada", "nox"]) {
          await sheet.getByRole("link", { name: `Open ${loop}` }).tap();
          await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject(`/loops/${loop}`));
          await sheet.waitFor({ state: "detached" });
          // Back is where the operator was: over the page, with the sheet open.
          await page.goBack();
          await sheet.waitFor();
          await still(page);
        }
        await sheet.getByRole("link", { name: "Open ticket" }).tap();
        await expect.poll(() => new URL(page.url()).searchParams.get("ticket"), { timeout: RENDER_TIMEOUT_MS }).toBe("4101");
      });
    });

    type Change = "settled" | "gone" | "renamed" | "clash" | "github down" | "nothing, github down";

    /** From here on every read is changed by `how`. */
    async function readsAs(page: Page, how: Change): Promise<void> {
      await page.evaluate((change) => {
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
          if (!new URL(url, location.href).pathname.endsWith("/loops")) return response;
          const body = await response.json();
          type Entry = { issue: number; title: string | null; status: string; owner: string | null };
          const issues = body.ownership.issues as Entry[];
          const withFields = (issue: number, fields: Partial<Entry>): Entry[] => issues.map((entry) => (entry.issue === issue ? { ...entry, ...fields } : entry));
          if (change === "gone") body.ownership.issues = issues.filter(({ issue }) => issue !== 4101);
          if (change === "settled") body.ownership.issues = withFields(4101, { status: "active", owner: "ada" });
          if (change === "renamed") body.ownership.issues = withFields(4111, { title: "A new title" });
          if (change === "clash") body.ownership.issues = withFields(4111, { status: "contested", owner: null });
          if (change === "nothing, github down") body.ownership.issues = [];
          if (change.endsWith("github down")) body.ownership.sources.github = "unavailable";
          return Response.json(body);
        }) as typeof window.fetch;
      }, how);
    }

    it("follows an open ticket through its groups, and keeps its last facts when it leaves the list", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const sheet = sheetOf(page);
        await rowsIn(page).first().tap();
        await sheet.waitFor();
        await readsAs(page, "settled");
        await sheet.getByText("One loop holds a claim that is still running.").waitFor();
        await readsAs(page, "gone");
        await sheet.getByText("No longer claimed or in flight.").waitFor();
        expect(await words(sheet)).toContain("Export the monthly report as CSV");
        expect(await sheet.locator("ul > li").count()).toBe(2);
      });
    });

    it.each(SCREENS)("counts the tickets by status, and a tap opens the group clear of the header, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const strip = page.getByRole("list", { name: "Tickets by status" });
        expect((await strip.locator("li").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim())).toEqual(["1 contested", "3 unknown", "3 expired", "7 active"]);
        await strip.getByRole("button", { name: "7 active" }).tap();
        const header = foldOf(page, "Active").getByRole("button").first();
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        // The heading was on the screen before the tap too, so its place alone would not show that the page went there.
        await expect.poll(() => header.evaluate((button) => button === document.activeElement && window.scrollY > 0), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        const box = (await header.boundingBox())!;
        const frame = (await page.locator("[data-frame-header]").boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(frame.y + frame.height);
        expect(box.y + box.height).toBeLessThanOrEqual(screen.height);
      });
    });

    it("keeps Contested closed for the clash it had, and opens it for a new one", async () => {
      await openOwnership(SCREENS[0], async (page) => {
        const header = foldOf(page, "Contested").getByRole("button").first();
        await header.tap();
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("false");
        await readsAs(page, "renamed");
        await page.getByText("A new title").waitFor();
        expect(await header.getAttribute("aria-expanded")).toBe("false");
        // The session remembers it, also over a reload.
        await page.reload();
        expect(await rendered(page)).toBe(true);
        await header.waitFor();
        expect(await header.getAttribute("aria-expanded")).toBe("false");
        await readsAs(page, "clash");
        await expect.poll(() => header.getAttribute("aria-expanded"), { timeout: RENDER_TIMEOUT_MS }).toBe("true");
        expect(await rowsIn(foldOf(page, "Contested")).count()).toBe(2);
      });
    });

    it.each(SCREENS)("says what it could not read, and never that nothing is contested then, at $width px", async (screen) => {
      await openOwnership(screen, async (page) => {
        const calm = page.getByText("No contested tickets.");
        const unread = page.getByText("Could not read GitHub. Some claims show as unknown.");
        await readsAs(page, "settled");
        await calm.waitFor();
        await readsAs(page, "github down");
        await unread.waitFor();
        expect(await calm.count()).toBe(0);
        expect(await page.getByText("Unavailable:").count()).toBe(0);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
        await readsAs(page, "nothing, github down");
        await page.getByText("No tickets to show. This may be incomplete.").waitFor();
        expect(await unread.count()).toBe(1);
        expect(await calm.count()).toBe(0);
      });
    });

    it("draws four placeholder rows, and no table, while the first read is out", async () => {
      const context = await phone();
      try {
        // The demo puts its own `fetch` in place as it boots, so the hold is on whatever is put there.
        await context.addInitScript(() => {
          let real = window.fetch;
          const held = ((...asked: Parameters<typeof window.fetch>) => {
            const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
            return new URL(url, location.href).pathname.endsWith("/loops") ? new Promise<Response>(() => {}) : real(...asked);
          }) as typeof window.fetch;
          Object.defineProperty(window, "fetch", { configurable: true, get: () => held, set: (next: typeof window.fetch) => void (real = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${OWNERSHIP}`, { timeout: RENDER_TIMEOUT_MS });
        const body = page.locator("[data-report-page]");
        await body.locator('[data-slot="skeleton"]').first().waitFor();
        expect(await body.locator(".divide-y > div").count()).toBe(4);
        expect(await page.locator("table").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("leaves a desktop its table of every ticket, and no phone piece", async () => {
      await openOwnership({ width: 1280, height: 900 }, async (page) => {
        const table = page.locator("[data-report-page] table");
        expect(await table.locator("thead th").allInnerTexts()).toEqual(["Issue", "Owner", "Status", "Claims", "Working", "Title"]);
        expect(await table.locator("tbody tr").count()).toBe(14);
        for (const piece of ["fold", "record-row", "summary-strip"]) expect(await page.locator(`[data-slot="${piece}"]`).count()).toBe(0);
        await readsAs(page, "github down");
        await page.getByText("Unavailable: github").waitFor();
        expect(await page.getByText("Claims that source would confirm show as unknown.").count()).toBe(1);
        expect(await page.getByText("Could not read GitHub").count()).toBe(0);
      });
    });
  });
});
