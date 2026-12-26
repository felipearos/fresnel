// @vitest-environment node
/**
 * The phone tests of Reconciliation, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `reconciliation.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage } from "../phone-audit";
import SCREEN from "./reconciliation.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("Reconciliation (#1067)", () => {
    const LEFTOVERS = ofProject("/reconciliation");
    type Answer = "as it is" | "hangs" | "fails" | "none" | "seven prunable" | "one" | "none in settings" | "in another repository" | "in two repositories";
    const rowsIn = (at: Page | Locator): Locator => at.locator('button[data-slot="record-row"]');
    const groupOf = (page: Page, state: string): Locator => page.getByRole("region", { name: new RegExp(`^${state}`, "i") });
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const actionBar = (page: Page): Locator => page.locator("[data-action-bar]");
    const SETTINGS = ofProject("/settings/worktrees");
    const cleanUpPanel = (page: Page): Locator => page.getByRole("region", { name: "Clean up worktrees" });

    /** On Worktrees settings with the panel's top in sight, between the header and what is at the foot, and still unconfirmed. */
    async function landsOnCleanUp(page: Page): Promise<void> {
      await cleanUpPanel(page).waitFor();
      expect(new URL(page.url()).pathname).toBe(SETTINGS);
      await page.waitForFunction(() => {
        const panel = document.querySelector('[aria-label="Clean up worktrees"]')?.getBoundingClientRect();
        const header = document.querySelector("[data-frame-header]")!.getBoundingClientRect();
        const dock = document.querySelector("[data-phone-dock]")!.getBoundingClientRect();
        // A phone's page may be too short to bring the row to the top: the focus says that the page went to it.
        const there = window.innerWidth < 768 ? document.activeElement?.getAttribute("aria-label") === "Clean up worktrees" : panel !== undefined && panel.top <= header.bottom + 24;
        return panel !== undefined && there && panel.top >= header.bottom && panel.top + 44 < dock.top;
      });
      // The panel's own buttons on a desktop, a row that opens them on a phone: neither has asked yet.
      const phoneRow = (await page.evaluate(() => window.innerWidth)) < 768;
      expect(await cleanUpPanel(page).getByRole("button", { name: phoneRow ? /worktree folders? (is|are) gone/ : "Clean up…" }).count()).toBe(1);
      expect(await cleanUpPanel(page).getByRole("button", { name: /^Prune/ }).count()).toBe(0);
    }

    /** Back on the page it came from, with every leftover still there. */
    async function backToLeftovers(page: Page): Promise<void> {
      await page.goBack();
      await page.getByText("4 leftovers, none is a roster loop", { exact: true }).waitFor();
      expect(new URL(page.url()).pathname).toBe(LEFTOVERS);
    }

    /** The page with its read answered as `answer` says; `answerNow` changes it for the polls that follow. */
    async function openLeftovers(viewport: { width: number; height: number }, answer: Answer, check: (page: Page) => Promise<void>): Promise<void> {
      const context = viewport.width < 768 ? await phone() : await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.addInitScript((first) => {
          const seen = window as Window & { __answer?: string };
          seen.__answer = first;
          // The demo puts its own `fetch` in place as it starts, so this one wraps whatever is there.
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const how = seen.__answer;
            const elsewhere = how === "in another repository" || how === "in two repositories";
            if ((how === "none in settings" || elsewhere) && pathname.endsWith("/settings")) {
              const { searchParams } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (searchParams.get("repo") === "docs") performance.mark("looked-in-docs");
              const answer = await inner(input, init);
              // The demo has no checkout of `docs`, so that one cannot be read.
              if (!answer.ok) return answer;
              const view = (await answer.json()) as { worktrees: { reconciliation: string | null }[] };
              // `/loops` lists tmp-bisect; here it is an entry of `web`, beside one of the first repository's own.
              const worktrees = view.worktrees.filter(({ reconciliation }) => how === "in two repositories" || reconciliation !== "prunable");
              if (elsewhere && searchParams.get("repo") === "web") {
                worktrees.push({ path: `/home/demo/worktrees/${how === "in two repositories" ? "kitchen-sink/tmp-bisect" : "web/gone-loop"}`, branch: null, main: false, loop: null, use: "unowned", reconciliation: "prunable" } as (typeof worktrees)[number]);
              }
              return Response.json({ ...view, worktrees });
            }
            if (how === "as it is" || how === "none in settings" || elsewhere || !pathname.endsWith("/loops")) return inner(input, init);
            if (how === "hangs") return new Promise<Response>(() => {});
            if (how === "fails") return Response.json({ message: "the host is away" }, { status: 500 });
            const data = (await (await inner(input, init)).json()) as object;
            const prunable = how === "none" ? [] : Array.from({ length: how === "one" ? 1 : 7 }, (_, at) => `/home/demo/worktrees/old-${at + 1}`);
            return Response.json({ ...data, reconciliation: { orphaned: [], prunable }, unattributed: [] });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        }, answer);
        await page.setViewportSize(viewport);
        await page.goto(`${demo!.origin}${LEFTOVERS}`, { timeout: RENDER_TIMEOUT_MS });
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await check(page);
      } finally {
        await context.close();
      }
    }

    const answerNow = (page: Page, answer: Answer): Promise<void> =>
      page.evaluate((next) => {
        (window as Window & { __answer?: string }).__answer = next;
      }, answer);

    it.each(SCREENS)("opens on every folder's name, in three groups that say what they are, at $width px", async (screen) => {
      await openLeftovers(screen, "as it is", async (page) => {
        await page.getByText("4 leftovers, none is a roster loop", { exact: true }).waitFor();
        await settled(page, screen.width);
        const groups = page.locator("[data-page-body] section");
        const texts = await Promise.all((await groups.all()).map(words));
        const parent = `/home/demo/worktrees/${SHOWCASE_ID}`;
        expect(texts.map((text) => text.toLowerCase())).toEqual([
          `orphaned 1 folder gone, git keeps the entry. nox-loop ${parent}`,
          `prunable 2 folder gone, safe to clean up. rex-loop ${parent} tmp-bisect ${parent}`,
          "unattributed 1 a record no roster loop owns. spike-loop record owned by zed",
        ]);
        // Whole and in sight: above the bars, and not cut at the end.
        const floor = (await boxOf(actionBar(page))).y;
        for (const title of await rowsIn(page).locator(".font-mono").all()) {
          const box = await boxOf(title);
          expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
          expect(box.y + box.height).toBeLessThanOrEqual(floor);
        }
        // The header has the title; the page draws no second one.
        expect(await page.locator("[data-page-body]").getByRole("heading", { name: "Reconciliation" }).count()).toBe(0);
        expect(await page.evaluate(auditPage)).toEqual([]);
      });
    });

    it.each([
      { name: "nox-loop", state: "Orphaned", more: {}, todo: "Git does not offer to remove it" },
      { name: "tmp-bisect", state: "Prunable", more: {}, todo: "Clean up in Settings removes only Git's entry." },
      { name: "spike-loop", state: "Unattributed", more: { Record: "record owned by zed", "Loop status": "Stale" }, todo: "A copied or moved record" },
    ])("opens $name with its whole path and what to do", async ({ name, state, more, todo }) => {
      await openLeftovers(SCREENS[0], "as it is", async (page) => {
        await rowsIn(page).filter({ hasText: name }).tap();
        const sheet = sheetOf(page);
        await sheet.waitFor();
        await still(page);
        const labels = await sheet.locator("dt").allInnerTexts();
        const values = await Promise.all((await sheet.locator("dd").all()).map(words));
        expect(labels).toEqual(["State", "Path", ...(state === "Unattributed" ? ["Record", "Loop status"] : []), "What to do"]);
        const said = Object.fromEntries(labels.map((label, at) => [label, values[at]!]));
        expect(said).toMatchObject({ State: state, Path: `/home/demo/worktrees/${SHOWCASE_ID}/${name}`, ...more });
        expect(said["What to do"]).toContain(todo);
      });
    });

    it.each(SCREENS)("leads from the bar to the Clean up panel, and Back returns, at $width px", async (screen) => {
      await openLeftovers(screen, "as it is", async (page) => {
        const link = actionBar(page).getByRole("link", { name: "Clean up 2 in Settings", exact: true });
        const [bar, button, places] = [await boxOf(actionBar(page)), await boxOf(link), await boxOf(page.locator("[data-bottom-bar]"))];
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(bar.y + bar.height).toBeLessThanOrEqual(places.y + 1);
        await link.tap();
        await landsOnCleanUp(page);
        await backToLeftovers(page);
      });
    });

    it("leads from a prunable entry's sheet to the Clean up panel, and from no other's", async () => {
      await openLeftovers(SCREENS[1], "as it is", async (page) => {
        const link = sheetOf(page).getByRole("link", { name: "Clean up in Settings", exact: true });
        const copy = sheetOf(page).getByRole("button", { name: "Copy path" });
        for (const name of ["nox-loop", "spike-loop"]) {
          await rowsIn(page).filter({ hasText: name }).tap();
          await copy.waitFor();
          expect(await link.count(), name).toBe(0);
          await page.goBack();
          await sheetOf(page).waitFor({ state: "detached" });
        }
        await rowsIn(page).filter({ hasText: "rex-loop" }).tap();
        await copy.waitFor();
        await still(page);
        const [main, beside] = [await boxOf(link), await boxOf(copy)];
        expect(main.height).toBeGreaterThanOrEqual(44);
        expect(beside.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(main.y - beside.y)).toBeLessThanOrEqual(1);
        expect(main.width).toBeGreaterThan(beside.width);
        await link.tap();
        await landsOnCleanUp(page);
        await backToLeftovers(page);
      });
    });

    it("opens the settings page at its top when it has nothing to clean up", async () => {
      await openLeftovers(SCREENS[0], "none in settings", async (page) => {
        await actionBar(page).getByRole("link").tap();
        // Back on the first repository, after the others, one of which cannot be read.
        const chooser = page.locator("[data-repository-chooser]");
        await page.waitForFunction(() => performance.getEntriesByName("looked-in-docs").length > 0);
        await chooser.getByRole("button", { name: "api", pressed: true }).waitFor();
        await page.getByRole("heading", { name: /^Worktrees on this machine/ }).waitFor();
        // Two frames on: a jump would have been made by then.
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        expect(new URL(page.url()).pathname).toBe(SETTINGS);
        expect(await cleanUpPanel(page).count()).toBe(0);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
        expect(await page.locator("[data-page-body]").getByText("could not be read").count()).toBe(0);
      });
    });

    it("finds the panel in another repository of the project, and says which", async () => {
      await openLeftovers(SCREENS[0], "in another repository", async (page) => {
        await actionBar(page).getByRole("link").tap();
        await landsOnCleanUp(page);
        await cleanUpPanel(page).getByRole("button").tap();
        await sheetOf(page).getByText("/home/demo/worktrees/web/gone-loop").waitFor();
        await still(page);
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await sheetOf(page).waitFor({ state: "detached" });
        await page.locator("[data-repository-chooser]").getByRole("button", { name: "web", pressed: true }).waitFor();
        await backToLeftovers(page);
      });
    });

    it("lands on the repository that lists the entry of the sheet, not on the first with something to clean up", async () => {
      await openLeftovers(SCREENS[0], "in two repositories", async (page) => {
        await rowsIn(page).filter({ hasText: "tmp-bisect" }).tap();
        await sheetOf(page).getByRole("link", { name: "Clean up in Settings", exact: true }).tap();
        await page.locator("[data-repository-chooser]").getByRole("button", { name: "web", pressed: true }).waitFor();
        await landsOnCleanUp(page);
        await cleanUpPanel(page).getByRole("button").tap();
        await sheetOf(page).getByText(/\/tmp-bisect$/).waitFor();
      });
    });

    it("copies the whole path, and says so when it cannot", async () => {
      await openLeftovers(SCREENS[0], "as it is", async (page) => {
        await page.evaluate(() => {
          const seen = window as Window & { __copied?: string[]; __refuse?: boolean };
          seen.__copied = [];
          const writeText = async (text: string) => {
            if (seen.__refuse) throw new Error("NotAllowedError");
            seen.__copied!.push(text);
          };
          Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
        });
        await rowsIn(page).filter({ hasText: "rex-loop" }).tap();
        const sheet = sheetOf(page);
        const copy = sheet.getByRole("button", { name: "Copy path" });
        await copy.waitFor();
        await still(page);
        expect((await boxOf(copy)).height).toBeGreaterThanOrEqual(44);
        // "Copied" goes by itself, so the wait is on before the tap.
        await Promise.all([sheet.getByText("Copied", { exact: true }).waitFor(), copy.tap()]);
        expect(await page.evaluate(() => (window as Window & { __copied?: string[] }).__copied)).toEqual([`/home/demo/worktrees/${SHOWCASE_ID}/rex-loop`]);
        await page.evaluate(() => {
          (window as Window & { __refuse?: boolean }).__refuse = true;
        });
        await copy.tap();
        await sheet.getByText("Copy failed. Select the text instead.").waitFor();
      });
    });

    it("shows 5 rows of a long group until the rest is asked for", async () => {
      await openLeftovers(SCREENS[0], "seven prunable", async (page) => {
        const group = groupOf(page, "Prunable");
        await group.waitFor();
        expect(await page.locator("[data-page-body] section").count()).toBe(1);
        expect(await rowsIn(group).count()).toBe(5);
        await group.getByRole("button", { name: "Show all 7" }).tap();
        await expect.poll(() => rowsIn(group).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(7);
        // On a low screen the list is under the bar, and the last row still comes clear of the bar.
        await page.setViewportSize({ width: 390, height: 560 });
        await settled(page, 390);
        const bar = await boxOf(actionBar(page));
        const under = await boxOf(rowsIn(group).last());
        expect(under.y + under.height).toBeGreaterThan(bar.y);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const clear = await boxOf(rowsIn(group).last());
        expect(clear.y + clear.height).toBeLessThanOrEqual(bar.y);
      });
    });

    it("closes an open sheet when its entry goes, also when it was the last", async () => {
      await openLeftovers(SCREENS[0], "one", async (page) => {
        await page.getByText("1 leftover, not a roster loop", { exact: true }).waitFor();
        await rowsIn(page).tap();
        await sheetOf(page).waitFor();
        await answerNow(page, "none");
        await sheetOf(page).waitFor({ state: "detached" });
        await page.getByText("Nothing to reconcile: every checkout and record belongs to a loop.", { exact: true }).waitFor();
        expect(await page.locator("[data-page-body] section").count()).toBe(0);
        expect(await actionBar(page).count()).toBe(0);
        expect(new URL(page.url()).pathname).toBe(LEFTOVERS);
      });
    });

    it("draws placeholder rows while it loads, and never says there is nothing", async () => {
      await openLeftovers(SCREENS[0], "hangs", async (page) => {
        const body = page.locator("[data-page-body]");
        const loading = body.getByRole("status").filter({ has: page.locator('[data-slot="skeleton"]') });
        await loading.waitFor();
        expect(await loading.locator(".rounded-full.size-4").count()).toBe(3);
        expect(await body.innerText()).not.toMatch(/Nothing to reconcile|leftover/);
        expect(await actionBar(page).count()).toBe(0);
      });
    });

    it("shows the problem alone when the first read fails", async () => {
      await openLeftovers(SCREENS[0], "fails", async (page) => {
        const body = page.locator("[data-page-body]");
        await body.getByText("The loops could not be read", { exact: true }).waitFor();
        expect(await body.innerText()).not.toMatch(/Nothing to reconcile|leftover/);
        expect(await rowsIn(body).count()).toBe(0);
        expect(await actionBar(page).count()).toBe(0);
      });
    });

    it("leaves a desktop as it was: the table with whole paths, and no phone piece", async () => {
      await openLeftovers({ width: 1280, height: 900 }, "as it is", async (page) => {
        const rows = page.locator("[data-page-body] tbody tr");
        await rows.first().waitFor();
        expect(await rows.count()).toBe(4);
        // The gap before the reason is a margin.
        expect(await words(rows.last())).toBe(`Unattributed /home/demo/worktrees/${SHOWCASE_ID}/spike-loop(record owned by zed)`);
        expect(await page.getByRole("heading", { name: "Reconciliation", level: 2 }).isVisible()).toBe(true);
        expect(await page.getByText("Checkouts Git still lists that are gone or prunable").isVisible()).toBe(true);
        expect(await page.locator('[data-slot="record-row"]').count()).toBe(0);
        expect(await page.getByRole("link", { name: /^Clean up/ }).count()).toBe(0);
      });
    });
  });
});
