// @vitest-environment node
/**
 * The phone tests of Labels, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `labels.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage } from "../phone-audit";
import SCREEN from "./labels.screen";
import { barOf, ofProject } from "./screen";
import { boxOf, browser, demo, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("Labels (#1058, #1059)", () => {
    const LABELS = ofProject("/labels");
    const foldOf = (page: Page, title: string): Locator => page.locator('[data-slot="fold"]').filter({ has: page.getByRole("button", { name: new RegExp(`^${title}`) }) });
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();

    async function openLabels(viewport: { width: number; height: number }, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${LABELS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await settled(page, viewport.width);
        await check(page);
      } finally {
        await context.close();
      }
    }

    it.each(SCREENS)("opens on the missing labels, with the rest folded, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        const rows = rowsIn(page);
        expect(await rows.count()).toBe(4);
        const texts = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        expect(texts).toEqual(["bo-blocked Needed by bo", "bo-done Needed by bo", "inconclusive Needed by veri", "migration-applied Needed by ada, bo and 16 more"]);
        // In sight, so over the button that is always there.
        const last = (await rows.last().boundingBox())!;
        expect(last.y + last.height).toBeLessThanOrEqual((await page.locator("[data-action-bar]").boundingBox())!.y);
        const folds = page.locator('[data-slot="fold"]');
        expect(await folds.getByRole("button").evaluateAll((all) => all.map((one) => one.getAttribute("aria-expanded")))).toEqual(["false", "false", "false"]);
        expect(await words(folds.nth(0))).toMatch(/^Could not be read 1 .*cannot work out/);
        expect(await words(folds.nth(1))).toBe("On the repository 83 Needed by the loops");
        expect(await words(folds.nth(2))).toBe("Other labels 9 Needed by no loop");
      });
    });

    it.each(SCREENS)("has no fault with every fold open, 10 rows in each until the rest is asked for, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        for (const title of ["Could not be read", "On the repository", "Other labels"]) await foldOf(page, title).getByRole("button").first().tap();
        const present = foldOf(page, "On the repository");
        await expect.poll(() => rowsIn(present).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(10);
        expect(await rowsIn(foldOf(page, "Other labels")).count()).toBe(9);
        await present.getByRole("button", { name: "Show all 83" }).tap();
        await expect.poll(() => rowsIn(present).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(83);
        await settled(page, screen.width);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    /** Keeps what is copied in `__copied`, until `__refuse` is set. */
    async function clipboardOf(page: Page): Promise<void> {
      await page.evaluate(() => {
        const seen = window as Window & { __copied?: string[]; __refuse?: boolean };
        seen.__copied = [];
        const writeText = async (text: string) => {
          if (seen.__refuse) throw new Error("NotAllowedError");
          seen.__copied!.push(text);
        };
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      });
    }

    const headOf = async (page: Page): Promise<string[]> => {
      const title = page.locator("[data-page-body] h2").first();
      return [(await title.innerText()).trim(), await words(title.locator("xpath=following-sibling::p"))];
    };
    const showCommands = (page: Page): Locator => page.locator("[data-action-bar]").getByRole("button", { name: "Show the 4 create commands" });

    it.each(SCREENS)("answers in its first two lines, and keeps the fix over the bottom bar and off the last row, at $width px", async (screen) => {
      await openLabels(screen, async (page) => {
        expect(await headOf(page)).toEqual(["4 labels missing", "19 loops cannot start"]);
        const refresh = await boxOf(page.getByRole("button", { name: "Refresh" }));
        expect([refresh.width, refresh.height]).toEqual([44, 44]);
        const [button, places] = [await boxOf(showCommands(page)), await boxOf(barOf(page))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(button.y + button.height).toBeLessThanOrEqual(places.y);
        await foldOf(page, "Other labels").getByRole("button").first().tap();
        await rowsIn(foldOf(page, "Other labels")).last().waitFor();
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await settled(page, screen.width);
        const last = await boxOf(rowsIn(page).last());
        expect(last.y + last.height).toBeLessThanOrEqual((await boxOf(page.locator("[data-action-bar]"))).y);
      });
    });

    it("copies every create command at once, a line each in the order of the rows, and leaves them to select when it may not", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await clipboardOf(page);
        const names = await rowsIn(page).locator(".font-mono").allInnerTexts();
        await showCommands(page).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.getByText("Create 4 missing labels").waitFor();
        await sheet.getByText("Run these where you are signed in to GitHub, then refresh.").waitFor();
        await still(page);
        const commands = await sheet.locator("code").allInnerTexts();
        expect(commands.map((command) => command.replace(/^gh label create (\S+) --repo \S+$/, "$1"))).toEqual(names);
        const copy = sheet.getByRole("button", { name: "Copy all" });
        expect((await boxOf(copy)).height).toBeGreaterThanOrEqual(44);
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([commands.join("\n")]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
        // What a person's own selection gives: the same lines.
        const selected = await sheet.locator("code").first().evaluate((code) => {
          getSelection()!.selectAllChildren(code.parentElement!);
          return getSelection()!.toString();
        });
        expect(selected.split("\n").filter((line) => line !== "")).toEqual(commands);
      });
    });

    it("takes the button and its open sheet away once no label is missing", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await showCommands(page).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await readsAs(page, "fixed");
        await sheet.waitFor({ state: "detached" });
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        // One loop's labels are still unread in this project.
        expect(await headOf(page)).toEqual(["No missing label found", "The check is not complete"]);
      });
    });

    it("keeps the labels when a later read fails, with one line that opens the reason", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await readsAs(page, "failed");
        const line = page.getByRole("button", { name: "Last refresh failed. These are the labels from before." });
        await line.waitFor();
        expect((await boxOf(line)).height).toBeGreaterThanOrEqual(44);
        expect(await page.locator("[data-old-data]").count()).toBe(0);
        expect(await rowsIn(page).count()).toBe(4);
        const why = page.getByText("the host is away");
        expect(await why.count()).toBe(0);
        await line.tap();
        await why.waitFor();
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it("draws placeholders and no button while it loads, then Try again when the first read fails", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/reconciliation")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.evaluate(() => {
          const answered = window.fetch;
          const seen = window as Window & { __fail?: () => void; __mend?: () => void };
          const held = new Promise<Response>((give) => {
            seen.__fail = () => give(Response.json({ message: "the host is away" }, { status: 500 }));
          });
          seen.__mend = () => void (window.fetch = answered);
          window.fetch = ((...asked: Parameters<typeof window.fetch>) => {
            const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
            return new URL(url, location.href).pathname.endsWith("/labels") ? held.then((response) => response.clone()) : answered(...asked);
          }) as typeof window.fetch;
        });
        await page.locator("[data-phone-dock]").getByRole("button", { name: /^More/ }).tap();
        await page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("link", { name: "Labels", exact: true }).tap();
        const refresh = page.getByRole("button", { name: "Refresh" });
        await refresh.waitFor();
        expect(await refresh.isDisabled()).toBe(true);
        expect(await page.locator('[data-page-body] [data-slot="skeleton"]').count()).toBeGreaterThanOrEqual(7);
        for (const none of ['[data-action-bar]', '[data-slot="fold"]']) expect(await page.locator(none).count(), none).toBe(0);
        await page.evaluate(() => (window as Window & { __fail?: () => void }).__fail!());
        const again = page.getByRole("button", { name: "Try again" });
        await page.getByText(/^The labels could not be read \(.*the host is away/).waitFor();
        expect((await boxOf(again)).height).toBeGreaterThanOrEqual(44);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        await page.evaluate(() => (window as Window & { __mend?: () => void }).__mend!());
        await again.tap();
        await page.getByText("19 loops cannot start").waitFor();
      } finally {
        await context.close();
      }
    });

    it("opens a missing label with its loops by role, and copies exactly its command", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await clipboardOf(page);
        await rowsIn(page).filter({ hasText: "migration-applied" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await still(page);
        expect(await sheet.locator("dt").allInnerTexts()).toEqual(["State", "What it stops", "Needed by", "Create command"]);
        expect(await words(sheet.locator("dd").nth(0))).toBe("Missing from the repository");
        expect(await words(sheet.locator("dd").nth(1))).toBe("ada, bo and 16 more cannot start");
        const roles = await sheet.locator("dd").nth(2).locator("li").allInnerTexts();
        const named = roles.flatMap((role) => role.replace(/^[^:]+:/, "").split(",").map((loop) => loop.trim()));
        expect(new Set(named).size).toBe(18);
        expect(roles[0]).toMatch(/^coder: ada, bo, /);
        const command = await sheet.locator("code").innerText();
        expect(command).toMatch(/^gh label create migration-applied --repo \S+$/);
        const copy = sheet.getByRole("button", { name: "Copy command" });
        expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        // "Copied" goes by itself, so the wait is on before the tap.
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([command]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
      });
    });

    it("opens a label no loop needs, whole, with its issues on GitHub", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await foldOf(page, "Other labels").getByRole("button").first().tap();
        await rowsIn(page).filter({ hasText: "customer-reported" }).tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        await still(page);
        const text = await words(sheet);
        for (const part of ["customer-reported-and-waiting-on-a-reply-from-support", "On the repository", "even when the answer is that nothing has changed yet", "No loop needs this label"]) expect(text).toContain(part);
        const link = sheet.getByRole("link", { name: "Open on GitHub" });
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await link.getAttribute("href")).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\?q=label%3A%22customer-reported-and-waiting-on-a-reply-from-support%22$/);
      });
    });

    /** From here on every read of the labels is `how` it says. */
    async function readsAs(page: Page, how: "created" | "deleted" | "unread" | "fixed" | "failed"): Promise<void> {
      await page.evaluate((change) => {
        const answered = window.fetch;
        window.fetch = (async (...asked: Parameters<typeof window.fetch>) => {
          const response = await answered(...asked);
          const url = asked[0] instanceof Request ? asked[0].url : String(asked[0]);
          if (!new URL(url, location.href).pathname.endsWith("/labels")) return response;
          if (change === "failed") return Response.json({ message: "the host is away" }, { status: 500 });
          const body = await response.json();
          type Label = { name: string; usedBy: unknown[]; onRepo: boolean | null };
          const labels = body.labels as Label[];
          if (change === "deleted") body.labels = labels.filter(({ name }) => name !== "migration-applied");
          if (change === "created") body.labels = labels.map((label) => (label.name === "migration-applied" ? { ...label, onRepo: true } : label));
          if (change === "fixed") body.labels = labels.map((label) => ({ ...label, onRepo: true }));
          if (change === "unread") body.labels = labels.filter(({ usedBy }) => usedBy.length > 0).map((label) => ({ ...label, onRepo: null, color: null, description: null }));
          return Response.json(body);
        }) as typeof window.fetch;
      }, how);
      // Under an open sheet the button takes no tap.
      await page.getByRole("button", { name: "Refresh", includeHidden: true }).evaluate((button: HTMLElement) => button.click());
    }

    it("keeps an open sheet with the latest read, and closes it with its label", async () => {
      await openLabels(SCREENS[0], async (page) => {
        const sheet = page.locator("[data-detail-sheet]");
        await rowsIn(page).filter({ hasText: "migration-applied" }).tap();
        await sheet.waitFor();
        await readsAs(page, "created");
        await sheet.getByRole("link", { name: "Open on GitHub" }).waitFor();
        expect(await words(sheet)).toContain("On the repository");
        await readsAs(page, "deleted");
        await sheet.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(LABELS);
      });
    });

    it("calls no label missing or present when the repository could not be read", async () => {
      await openLabels(SCREENS[0], async (page) => {
        await readsAs(page, "unread");
        const unchecked = foldOf(page, "Not checked");
        await unchecked.waitFor();
        expect(await words(unchecked)).toBe("Not checked 87 Needed by the loops");
        expect(await headOf(page)).toEqual(["Labels not checked", "The repository's labels could not be read"]);
        expect(await foldOf(page, "On the repository").count()).toBe(0);
        expect(await rowsIn(page).count()).toBe(0);
        await unchecked.getByRole("button").first().tap();
        await rowsIn(page).first().tap();
        const sheet = page.locator("[data-detail-sheet]");
        await sheet.waitFor();
        expect(await words(sheet.locator("dd").first())).toBe("Not checked");
      });
    });

    it("leaves a desktop as it was: both cards, every label, and no phone piece", async () => {
      await openLabels({ width: 1280, height: 900 }, async (page) => {
        expect(await page.locator('[data-slot="card"] li').count()).toBe(96);
        expect(await page.getByText("Other labels on the repository, needed by no loop").isVisible()).toBe(true);
        for (const piece of ["fold", "record-row"]) expect(await page.locator(`[data-slot="${piece}"]`).count()).toBe(0);
        expect(await page.locator("[data-action-bar]").count()).toBe(0);
        expect(await page.getByText("loops cannot start").count()).toBe(0);
      });
    });
  });
});
