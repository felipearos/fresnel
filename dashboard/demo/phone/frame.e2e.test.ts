// @vitest-environment node
/**
 * The phone tests of what every page shares, in the built demo: the header with its sheet of projects, the notices and the sheets.
 * The bottom bar and the way around Settings are in `frame-bars.e2e.test.ts`.
 * `suite.ts` says how the phone suite works; what is measured is in `frame.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { FACTORY_SECTIONS, PROJECT_SECTIONS } from "../../ui/settings-sections";
import { TOAST_MS } from "../../ui/toast-model";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { auditPage, auditPageFrame, controlsUnderInsets, FIRST_LINE_MAX, GUTTER } from "../phone-audit";
import SCREEN from "./frame.screen";
import { chipOf, ofProject, projectsOf, updateOf } from "./screen";
import { boxOf, browser, demo, onEachScreen, open, openSheet, PAGES_AT_ONCE, panelsStill, phone, phoneSuite, SCREENS } from "./suite";
import { NONE, SIDEWAYS, UPRIGHT, withInsets } from "./insets";

phoneSuite(SCREEN, () => {
  describe("the frame", () => {
    /** What is wrong with the frame as it stands: the seven rules, then its controls under a notch. */
    async function frameProblems(page: Page, what: string, width: number): Promise<string[]> {
      await panelsStill(page);
      const faults = (await page.evaluate(auditPage)).filter(({ region }) => region === "frame");
      const problems = faults.map(({ rule, element, detail }) => `${what} at ${width}px: ${rule}: ${element} (${detail})`);
      await withInsets(page, UPRIGHT);
      // `auditPage` stops every animation, so an open dialog grows in again after it, and is moving to its place between the insets.
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('[data-slot="sheet-content"], [data-slot="dialog-content"]')].every((box) =>
            box.getAnimations().every(({ playState }) => playState === "finished"),
          ),
        undefined,
        { timeout: RENDER_TIMEOUT_MS, polling: "raf" },
      );
      for (const name of await page.evaluate(controlsUnderInsets, UPRIGHT)) problems.push(`${what} at ${width}px: under the notch or the home bar: ${name}`);
      await withInsets(page, NONE);
      return problems;
    }

    it.each(SCREENS)("has no fault at $width px: header, sleep banner, update strip, projects sheet, dialog and toast", async (screen) => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        // An error toast leaves after a few seconds, which a loaded host can spend measuring it: here it stays.
        await page.addInitScript((life) => {
          const later = window.setTimeout.bind(window);
          window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            later(run, ms === life ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
        }, TOAST_MS * 2);
        await page.setViewportSize(screen);
        const problems: string[] = [];

        // The one seeded project that is asleep: its banner is under the header.
        await open(page, "/p/night-batch/");
        await page.locator("[data-sleep-banner]").waitFor();
        problems.push(...(await frameProblems(page, "sleep banner", screen.width)));

        // The demo refuses to wake a project, and the refusal is a toast.
        await page.locator("[data-sleep-banner]").getByRole("button", { name: "Wake", exact: true }).click();
        const toast = page.locator('ol[aria-label="Notifications"] li').first();
        await toast.waitFor();
        problems.push(...(await frameProblems(page, "toast", screen.width)));
        expect(await toast.isVisible(), "the toast left before it was measured").toBe(true);

        await open(page, ofProject("/"));
        problems.push(...(await frameProblems(page, "header", screen.width)));

        // About the host, so every page has it.
        const sheet = page.locator("[data-detail-sheet]");
        await updateOf(page).click();
        await sheet.getByRole("button", { name: "Update all agents" }).waitFor();
        problems.push(...(await frameProblems(page, "update sheet", screen.width)));
        await sheet.getByRole("button", { name: "Not now" }).click();
        await sheet.waitFor({ state: "detached" });

        await chipOf(page).click();
        await projectsOf(page).waitFor();
        problems.push(...(await frameProblems(page, "projects sheet", screen.width)));
        await page.locator("[data-detail-sheet]").getByRole("button", { name: "Close" }).click();
        await projectsOf(page).waitFor({ state: "detached" });

        await open(page, ofProject("/project"));
        await page.locator("[data-project-page]").getByRole("button", { name: /^Sleep project/ }).click();
        const dialog = page.locator('[data-slot="dialog-content"]');
        await dialog.waitFor();
        problems.push(...(await frameProblems(page, "dialog", screen.width)));
        // A keyboard leaves half the screen, and the dialog is then taller than what is left.
        await page.setViewportSize({ width: screen.width, height: 380 });
        problems.push(...(await frameProblems(page, "dialog on a short screen", screen.width)));
        await page.setViewportSize(screen);

        // A sheet over the whole screen, its head and foot at the edges: here for the notch, its faults are "the sheets"' to find.
        await open(page, "/settings/automations");
        await page.getByRole("button", { name: "New automation" }).first().click();
        await page.locator('[data-slot="sheet-content"] textarea').first().waitFor();
        problems.push(...(await frameProblems(page, "automation editor", screen.width)));

        expect(problems, problems.join("\n")).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it("puts a page's first line right under the notch, the header and the notice", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await open(page, ofProject("/backlog"));
        await withInsets(page, UPRIGHT);
        // The notch pushes the page down by its own height, and by nothing else.
        expect(await page.evaluate(auditPageFrame, { firstLine: FIRST_LINE_MAX + UPRIGHT.top, gutter: GUTTER, notice: true })).toEqual([]);
        expect((await boxOf(page.locator("[data-harness-notice]"))).y).toBe(48 + UPRIGHT.top);
      } finally {
        await context.close();
      }
    });

    it("keeps the project's mark and chevron off the page's title where neither name fits", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 320, height: 568 });
        await open(page, ofProject("/reconciliation"));
        const crumb = chipOf(page);
        const right = async (part: Locator): Promise<number> => {
          const { x, width } = await boxOf(part);
          return x + width;
        };
        expect(await right(crumb.locator("svg").last())).toBeLessThanOrEqual(await right(crumb));
        expect(await right(crumb)).toBeLessThanOrEqual((await boxOf(page.locator("[data-frame-header] h1"))).x);
      } finally {
        await context.close();
      }
    });

    it("cuts the sleep notice to one line, whose time is short and whole, and a tap shows all of it", async () => {
      await onEachScreen("/p/night-batch/", async (page, width) => {
        const notice = page.locator("[data-sleep-banner]");
        const closed = notice.getByRole("button", { expanded: false });
        await closed.waitFor();
        // It holds the button that wakes the project, so it is as high as a thumb.
        expect((await boxOf(notice)).height, `at ${width}px`).toBeLessThanOrEqual(45);
        // No seconds, zone or reason, which the opened notice has.
        const line = await closed.innerText();
        expect(line).toMatch(/^Asleep since (\w+ \d+, )?\d\d:\d\d( [AP]M)?( — wakes|$)/);
        const time = await closed.evaluate((button) => {
          const words = button.querySelector("span")!;
          const text = [...words.childNodes].find((node) => (node.textContent ?? "").startsWith("Asleep"))!;
          const range = document.createRange();
          range.setStart(text, 0);
          range.setEnd(text, /:\d\d(.[AP]M)?/.exec(text.textContent!)!.index + 3);
          return { right: range.getBoundingClientRect().right, room: words.getBoundingClientRect().right };
        });
        expect(time.right, `the time is cut at ${width}px`).toBeLessThanOrEqual(time.room);
        await closed.tap();
        await notice.getByRole("button", { expanded: true }).waitFor();
        expect((await boxOf(notice)).height, `opened at ${width}px`).toBeGreaterThan(45);
        const cut = await notice.evaluate((box) =>
          [...box.querySelectorAll("button *")].filter((part) => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).overflow === "hidden").map((part) => part.textContent),
        );
        expect(cut).toEqual([]);
        expect(await notice.innerText()).toMatch(/Asleep since \S+, \d+:\d\d:\d\d/);
        // Nothing hangs a hover text on it: a tap that focuses its button would open that over the header.
        expect(await page.locator('[data-sleep-banner][data-slot="tooltip-trigger"]').count()).toBe(0);
        const sleep = await page.locator("[data-sleep-banner]").innerText();
        expect(sleep).toContain("Agents wait before their next iteration until you wake the project.");
        const problems = await frameProblems(page, "the opened notice", width);
        expect(problems, problems.join("\n")).toEqual([]);
      });
    });

    it("updates every agent from the strip, and says how far it has got until only what needs a person is left", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ofProject("/backlog"));
        const strip = page.locator("[data-harness-notice]");
        expect(await strip.innerText()).toMatch(/^Update ready · 3 changes\s+Update$/);
        await updateOf(page).tap();
        const sheet = page.locator("[data-detail-sheet]");
        const words = await sheet.innerText();
        for (const said of ["Update the agents?", "claims: one lane for the migrations of a project (#853)", "14 in Kitchen sink", "Finishes first", "Needs one restart from you", "cannot be installed"]) expect(words).toContain(said);
        // Neither a command nor, but for the copy that is stuck, a folder.
        expect(words).not.toContain("git ");
        await sheet.getByRole("button", { name: "Update all agents" }).tap();
        await sheet.waitFor({ state: "detached" });
        await strip.getByText(/^Updating/).waitFor();

        // It is the server's, so a page opened now says the same.
        await page.reload();
        await strip.getByText(/^Updating · \d+ of 14 agents$/).waitFor();
        await updateOf(page).tap();
        await sheet.getByText("bo finishes #4102").waitFor();
        expect(await sheet.innerText()).toContain("You can close the app. It goes on without you.");
        expect(await sheet.getByRole("button", { name: /^(Update all agents|Try again)$/ }).count()).toBe(0);
        // The sheet stays open through the end of it, and then offers what is left.
        await page.locator('[data-harness-sheet="blocked"]').waitFor({ timeout: 3 * RENDER_TIMEOUT_MS });
        expect(await sheet.innerText()).toContain("fay is paused, and updates when you resume it");
        await sheet.getByRole("link", { name: /^ada/ }).tap();
        await page.waitForURL(/\/loops\/ada$/);
        await sheet.waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
    });

    describe("the help button", () => {
      const REFRESHES = "Refreshes every 5 seconds.";
      /** Every page with an intro, and words of it. */
      const INTROS: Readonly<Record<string, string>> = {
        [ofProject("/project")]: "The project's other pages.",
        [ofProject("/notifications")]: "The newest alerts across every loop.",
        [ofProject("/backlog")]: "The frontier as the loops read it",
        [ofProject("/usage")]: "What the loops cost",
        [ofProject("/ownership")]: "Claimed and in-flight tickets",
        [ofProject("/reconciliation")]: "Checkouts Git still lists",
        [ofProject("/labels")]: "The labels this project's loops need",
        "/factory": "Every project's agents on one page",
        ...Object.fromEntries(PROJECT_SECTIONS.map(({ id, blurb }) => [ofProject(`/settings/${id}`), blurb])),
        ...Object.fromEntries(FACTORY_SECTIONS.map(({ id, blurb }) => [`/settings/${id}`, blurb])),
      };
      const help = (page: Page): Locator => page.locator("[data-frame-header]").getByRole("button", { name: "About this page" });

      it("is on the intake too, in its language, with the text of the open tab", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await open(page, ofProject("/intake"));
          const button = page.locator("[data-frame-header]").getByRole("button", { name: "Acerca de esta página" });
          const said = page.locator("[data-page-help]");
          const ofRecent = "Los mismos tickets que muestra el canvas del canal";
          await button.tap();
          expect(await said.innerText()).toContain(ofRecent);
          expect(await said.innerText()).toContain("Actualización automática cada minuto.");
          await page.keyboard.press("Escape");
          await said.waitFor({ state: "detached" });
          await page.getByRole("tab", { name: /^Backlog/ }).tap();
          await button.tap();
          expect(await said.innerText()).not.toContain(ofRecent);
          await page.keyboard.press("Escape");
          await said.waitFor({ state: "detached" });

          // The tickets stay mounted behind the other section, which has a help of its own.
          await page.getByRole("tab", { name: /^Recientes/ }).tap();
          // No second gutter: the first row reaches the screen's edges, and its title is in line with the page's own text.
          expect(Math.round((await boxOf(page.locator('[data-slot="record-row"] .line-clamp-2').first())).x)).toBe(GUTTER);
          await page.locator('[data-sidebar="trigger"]').click();
          await page.getByRole("button", { name: /Métricas/ }).click();
          // The header's: the page's own title is a wide screen's.
          await page.getByRole("heading", { level: 1, name: "Métricas", exact: true }).waitFor();
          await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: "detached" });
          await button.tap();
          expect(await said.innerText()).not.toContain(ofRecent);
        } finally {
          await context.close();
        }
      });

      it("shows the intro of every page that has one, and how the page refreshes", async () => {
        const problems: string[] = [];
        const waiting = Object.entries(INTROS);
        const worker = async (): Promise<void> => {
          const context = await phone();
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
              const [path, intro] = next;
              await open(page, path);
              await help(page).tap();
              const said = await page.locator("[data-page-help]").innerText();
              if (!said.includes(intro)) problems.push(`${path}: the help does not say "${intro}": ${said}`);
              // Settings has never had the note: nothing there is drawn from the loops' feed.
              if (!path.includes("/settings/") && !said.includes(REFRESHES)) problems.push(`${path}: the help does not say how it refreshes`);
            }
          } finally {
            await context.close();
          }
        };
        await Promise.all(Array.from({ length: PAGES_AT_ONCE }, worker));
        expect(problems, problems.join("\n")).toEqual([]);
      });

      it("changes with the page's tab, and passes the rules of the frame", async () => {
        await onEachScreen(ofProject("/evals"), async (page, width) => {
          const text = page.locator("[data-page-help]");
          for (const [tab, intro] of [["Suggestions", "Merged PRs the loops struggled with"], ["Proposals", "What the improver proposed"]] as const) {
            await page.getByRole("tab", { name: tab }).tap();
            await help(page).tap();
            await text.getByText(intro).waitFor();
            expect(await text.locator("p").count()).toBe(2);
            // Until it stands still: it opens by growing.
            await text.evaluate((box) => Promise.all(box.getAnimations().map(({ finished }) => finished)));
            const problems = await frameProblems(page, `help of ${tab}`, width);
            expect(problems, problems.join("\n")).toEqual([]);
            await page.keyboard.press("Escape");
            await text.waitFor({ state: "detached" });
          }
        });
      });
    });

    it("says when a page shows old data, on a project's pages and on All projects, until a good read", async () => {
      // All projects polls every 15 seconds and a loaded host reads slowly: two polls and some.
      const POLLED_MS = 60_000;
      const context = await phone();
      try {
        await Promise.all(
          [ofProject("/"), ofProject("/backlog"), ofProject("/ci"), "/factory"].map(async (path) => {
            const page = await context.newPage();
            page.setDefaultTimeout(RENDER_TIMEOUT_MS);
            await open(page, path);
            const line = page.locator("[data-old-data]");
            expect(await line.count(), path).toBe(0);
            // The demo answers `fetch` inside the page, so the failure is put there too.
            await page.evaluate(() => {
              const real = window.fetch;
              const seen = window as Window & { __mend?: () => void };
              window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
                String(input instanceof Request ? input.url : input).includes("/api/")
                  ? Promise.resolve(Response.json({ message: "the host is away" }, { status: 500 }))
                  : real(input, init)) as typeof window.fetch;
              seen.__mend = () => void (window.fetch = real);
            });
            await line.waitFor({ timeout: POLLED_MS });
            expect(await line.innerText(), path).toMatch(/^Data from \d{1,2}:\d{2}.*, the last read failed$/);
            const { y, height } = await boxOf(line);
            expect([y, height], path).toEqual([48, 32]);
            const problems = (await page.evaluate(auditPage)).filter(({ region }) => region === "frame");
            expect(problems, path).toEqual([]);
            // What was read before is still there, under it.
            expect((await page.locator("[data-page-body]").innerText()).length, path).toBeGreaterThan(100);
            await page.evaluate(() => (window as Window & { __mend?: () => void }).__mend!());
            await line.waitFor({ state: "detached", timeout: POLLED_MS });
          }),
        );
      } finally {
        await context.close();
      }
    });

    it("is not on a desktop: the intro, the title and the footer stay on the page", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, ofProject("/backlog"));
        await page.locator("[data-page-body]").getByRole("heading", { name: "Backlog", exact: true }).waitFor();
        await page.getByText("The frontier as the loops read it").waitFor();
        await page.locator("footer", { hasText: "Refreshes every 5 seconds." }).waitFor();
        expect(await page.getByRole("button", { name: "About this page" }).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    it("keeps clear of the notch on a phone on its side", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 844, height: 390 });
        await open(page, ofProject("/"));
        await withInsets(page, SIDEWAYS);
        // Polled: the sidebar slides to its new place.
        await expect.poll(() => page.evaluate(controlsUnderInsets, SIDEWAYS), { timeout: RENDER_TIMEOUT_MS }).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  describe("the sheets", () => {
    it("the help of a dialog opened from the projects shows on a tap", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await openSheet(page, ofProject("/"), SCREEN.sheets!.find(({ sheet }) => sheet === "add project, from the projects")!.open);
        await page.locator('[data-slot="dialog-content"]').getByRole("button", { name: /^About/ }).first().tap();
        await page.locator('[data-slot="tooltip-content"]').waitFor();
      } finally {
        await context.close();
      }
    });

    it("a tap on a help button shows its text, and a second tap hides it", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${ofProject("/settings/worktrees")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const help = page.getByRole("button", { name: "About setup steps" });
        const text = page.locator('[data-slot="tooltip-content"]');
        await help.tap();
        await text.waitFor();
        expect(await text.innerText()).toContain("right after git worktree add");
        await help.tap();
        await text.waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
    });
  });
});
