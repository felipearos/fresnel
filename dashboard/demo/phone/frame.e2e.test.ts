// @vitest-environment node
/**
 * The phone tests of what every page shares: the header, the bottom bar and the menu behind More, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `frame.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { FACTORY_SECTIONS, PROJECT_SECTIONS } from "../../ui/settings-sections";
import { TOAST_MS } from "../../ui/toast-model";
import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, auditPageFrame, controlsUnderInsets, FIRST_LINE_MAX, GUTTER, type Insets } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import SCREEN from "./frame.screen";
import { barOf, INTAKE, menuOf, moreOf, ofProject, settingsTitle } from "./screen";
import { PHONE_PAGES } from "./screens";
import {
  boxOf,
  browser,
  demo,
  labelsOf,
  onEachScreen,
  open,
  openSheet,
  PAGES_AT_ONCE,
  panelsStill,
  phone,
  phoneSuite,
  placesOf,
  roomAboveDock,
  SCREENS,
  settled,
  still,
  stillPhone,
  toSettings,
  WALK_DEADLINE_MS,
} from "./suite";

/** An iPhone with a notch, upright and on its side. */
const UPRIGHT: Insets = { top: 47, right: 0, bottom: 34, left: 0 };
const SIDEWAYS: Insets = { top: 0, right: 47, bottom: 21, left: 47 };
const NONE: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Has the browser report `insets` as `env(safe-area-inset-*)`, and waits until the header has made room for them. */
async function withInsets(page: Page, insets: Insets): Promise<void> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets });
  await devtools.detach();
  // Also what proves the simulation took: without it every check below would pass on nothing.
  await page.waitForFunction(
    ({ top, right }) => {
      const px = (selector: string, side: "paddingTop" | "paddingRight"): number =>
        parseFloat(getComputedStyle(document.querySelector(selector)!)[side]);
      return px("[data-frame-header]", "paddingTop") === top && px('[data-slot="sidebar-inset"]', "paddingRight") === right;
    },
    insets,
    { timeout: RENDER_TIMEOUT_MS },
  );
  await panelsStill(page);
}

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

    it.each(SCREENS)("has no fault at $width px: header, sleep banner, harness notice, sidebar sheet, dialog and toast", async (screen) => {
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
        await page.locator("[data-frame-header]").getByRole("button", { name: "Wake project" }).click();
        const toast = page.locator('ol[aria-label="Notifications"] li').first();
        await toast.waitFor();
        // The press can leave the button's tooltip open, over the sleep banner: that is the tooltip's place, not a fault of the frame.
        await page.mouse.move(0, screen.height - 1);
        await page.keyboard.press("Escape");
        await page.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached" });
        problems.push(...(await frameProblems(page, "toast", screen.width)));
        expect(await toast.isVisible(), "the toast left before it was measured").toBe(true);

        await open(page, ofProject("/"));
        problems.push(...(await frameProblems(page, "header", screen.width)));

        // About the host, so every page has it; opened, it holds a path, a command and its copy button.
        const harness = page.locator("[data-harness-notice]");
        await harness.getByRole("button", { expanded: false }).click();
        await harness.getByRole("button", { name: "Copy update command" }).waitFor();
        problems.push(...(await frameProblems(page, "harness notice", screen.width)));
        await harness.getByRole("button", { expanded: true }).click();

        await moreOf(page).click();
        const sidebar = page.locator('[data-slot="sidebar"][data-mobile="true"]');
        await sidebar.waitFor();
        problems.push(...(await frameProblems(page, "sidebar sheet", screen.width)));
        // As a finger closes it: a tap beside the sheet.
        await page.touchscreen.tap(screen.width - 15, screen.height / 2);
        await sidebar.waitFor({ state: "detached" });

        await page.locator("[data-frame-header]").getByRole("button", { name: "Sleep project" }).click();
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
        const crumb = page.locator("[data-frame-header]").getByRole("button", { name: /switch project$/ });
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

    it("cuts the sleep and the harness notice to one line, and a tap shows all of it", async () => {
      await onEachScreen("/p/night-batch/", async (page, width) => {
        for (const selector of ["[data-sleep-banner]", "[data-harness-notice]"]) {
          const notice = page.locator(selector);
          await notice.getByRole("button", { expanded: false }).waitFor();
          expect((await boxOf(notice)).height, `${selector} at ${width}px`).toBeLessThanOrEqual(32);
          await notice.getByRole("button", { expanded: false }).tap();
          await notice.getByRole("button", { expanded: true }).waitFor();
          expect((await boxOf(notice)).height, `${selector} opened at ${width}px`).toBeGreaterThan(32);
          const cut = await notice.evaluate((box) =>
            [...box.querySelectorAll("button *")].filter((part) => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).overflow === "hidden").map((part) => part.textContent),
          );
          expect(cut).toEqual([]);
        }
        // Nothing hangs a hover text on it: a tap that focuses its button would open that over the header.
        expect(await page.locator('[data-sleep-banner][data-slot="tooltip-trigger"]').count()).toBe(0);
        const sleep = await page.locator("[data-sleep-banner]").innerText();
        expect(sleep).toContain("Agents wait before their next iteration until you wake the project.");
        const problems = await frameProblems(page, "opened notices", width);
        expect(problems, problems.join("\n")).toEqual([]);
      });
    });

    describe("the help button", () => {
      const REFRESHES = "Refreshes every 5 seconds.";
      /** Every page with an intro, and words of it. */
      const INTROS: Readonly<Record<string, string>> = {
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

  describe("the bottom bar (#991)", () => {
    /** The four pages the bar opens by itself: the name on the bar, the address and the title in the header. */
    const PLACES = [
      { label: "Agents", path: "/", title: "Agents" },
      { label: "Backlog", path: "/backlog", title: "Backlog" },
      { label: "Alerts", path: "/notifications", title: "Notifications" },
      { label: "CI", path: "/ci", title: "CI health" },
    ] as const;

    const placeOf = (page: Page, label: string): Locator => barOf(page).getByRole("link", { name: new RegExp(`^${label}`) });
    const toggleOf = (page: Page): Locator => page.locator("[data-frame-header]").getByRole("button", { name: "Toggle Sidebar" });

    /** Takes the demo's banner away with its rules, which lift the dock and the notes by themselves: what is measured is then the page's own CSS. */
    const withoutBanner = (page: Page): Promise<void> =>
      page.evaluate(() => {
        document.querySelector<HTMLElement>("[data-demo-banner]")!.style.display = "none";
        document.querySelector<HTMLStyleElement>("#demo-banner-css")!.disabled = true;
      });

    /** Runs `check` on a phone of its own, whose factory stands still: no count changes between two readings. */
    async function onStillPhone(check: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await check(page);
      } finally {
        await context.close();
      }
    }

    /** As a finger closes the sheet: a tap beside it. */
    async function closeSheet(page: Page): Promise<void> {
      const { width, height } = page.viewportSize()!;
      await page.touchscreen.tap(width - 15, height / 2);
      await menuOf(page).waitFor({ state: "detached" });
    }

    /** How far above `under` `note` ends, once it stands still: a toast slides in. NaN if it never does. */
    const gapUnder = (note: Locator, under: string): Promise<number> =>
      note.evaluate(
        (element, below) =>
          new Promise<number>((done) => {
            let [last, same, left] = [NaN, 0, 600];
            const look = (): void => {
              const { bottom } = element.getBoundingClientRect();
              same = bottom === last ? same + 1 : 0;
              last = bottom;
              left -= 1;
              if (same >= 5) done(document.querySelector(below)!.getBoundingClientRect().top - bottom);
              else if (left === 0) done(NaN);
              else requestAnimationFrame(look);
            };
            look();
          }),
        under,
      );

    it("opens each of its pages in one tap, and any other through More", async () => {
      await onStillPhone(async (page) => {
        for (const { label, path, title } of PLACES) {
          await open(page, ofProject("/ownership"));
          expect(await toggleOf(page).count(), "the header's own menu button").toBe(0);
          await placeOf(page, label).tap();
          await page.locator("[data-frame-header] h1", { hasText: title }).waitFor();
          expect(new URL(page.url()).pathname).toBe(ofProject(path));
          expect(await rendered(page)).toBe(true);
        }
        await moreOf(page).tap();
        await menuOf(page).getByRole("link", { name: "Labels", exact: true }).tap();
        await page.locator("[data-frame-header] h1", { hasText: "Labels" }).waitFor();
        expect(new URL(page.url()).pathname).toBe(ofProject("/labels"));
        await menuOf(page).waitFor({ state: "detached" });
      });
    });

    it("marks the one place you are at, which is More for a page behind it", async () => {
      await onStillPhone(async (page) => {
        const marked = (): Promise<string[]> =>
          barOf(page)
            .locator("[aria-current]")
            .evaluateAll((places) => places.map((place) => `${place.querySelector(":scope > span:not([aria-hidden]):not(:has(svg))")!.textContent}: ${place.getAttribute("aria-current")}`));
        for (const { label, path } of PLACES) {
          await open(page, ofProject(path));
          expect(await marked(), path).toEqual([`${label}: page`]);
        }
        for (const path of [ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), ofProject("/labels"), ofProject("/settings/gates"), "/settings/accounts"]) {
          await open(page, path);
          expect(await marked(), path).toEqual(["More: true"]);
        }
      });
    });

    it("goes back to the top of the page you are at, and to no other address", async () => {
      await onStillPhone(async (page) => {
        for (const { label, path } of PLACES) {
          await open(page, ofProject(path));
          await settled(page, SCREENS[0].width);
          const before = { url: page.url(), entries: await page.evaluate(() => history.length) };
          expect(await page.evaluate(() => (window.scrollTo({ top: 200, behavior: "instant" }), window.scrollY)), `${path} has nothing to scroll`).toBeGreaterThan(0);
          await placeOf(page, label).tap();
          await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
          expect({ url: page.url(), entries: await page.evaluate(() => history.length) }).toEqual(before);
        }
      });
    });

    it("counts the unread alerts as the Notifications page and the sidebar do", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/notifications"));
        const said = `${/\d+/.exec(await page.locator("[data-page-body]").getByRole("button", { name: /^Mark all \d+ read$/ }).innerText())![0]} unread`;
        const count = barOf(page).locator("[data-bar-count]");
        await count.waitFor();
        expect(`${await count.innerText()} unread`).toBe(said);
        await moreOf(page).tap();
        const row = menuOf(page).locator('[data-sidebar="menu-item"]').filter({ has: page.getByRole("link", { name: "Notifications", exact: true }) });
        expect(`${await row.locator('[data-sidebar="menu-badge"]').innerText()} unread`).toBe(said);
      });
    });

    it("has a dot on Agents where a loop waits on the operator, and none where no loop does", async () => {
      /** The loops of `project` that wait on the operator, by the demo's own answers. */
      const waitingIn = (page: Page, project: string): Promise<{ loops: number; waiting: string[] }> =>
        page.evaluate(async (id) => {
          const read = async (path: string) => (await fetch(`/api/p/${id}${path}`)).json();
          const { loops } = (await read("/loops")) as { loops: { loop: string; loopStatus: string; supervisor: string }[] };
          const waiting: string[] = [];
          for (const { loop, loopStatus, supervisor } of loops) {
            const { hold } = (await read(`/loops/${loop}/control`)) as { hold: { kind: string } | null };
            if (loopStatus === "failed" || (loopStatus === "blocked" && hold?.kind !== "pause") || (supervisor === "alive" && hold?.kind === "approval")) waiting.push(loop);
          }
          return { loops: loops.length, waiting };
        }, project);
      await onStillPhone(async (page) => {
        const dot = barOf(page).locator("[data-bar-dot]");
        await open(page, ofProject("/"));
        expect((await waitingIn(page, SHOWCASE_ID)).waiting).not.toEqual([]);
        await dot.waitFor();
        expect(await placeOf(page, "Agents").textContent()).toContain("an agent needs you");

        await open(page, "/p/storefront/");
        const calm = await waitingIn(page, "storefront");
        expect(calm.loops).toBeGreaterThan(0);
        expect(calm.waiting).toEqual([]);
        // The bar's other mark is drawn, so its reads are in.
        await barOf(page).locator("[data-bar-count]").waitFor();
        await settled(page, SCREENS[0].width);
        expect(await dot.count()).toBe(0);
      });
    });

    it("leaves the end of every page in sight, with a home bar and without", async () => {
      const deadline = Date.now() + WALK_DEADLINE_MS;
      const problems: string[] = [];
      // The one that has no bar.
      const waiting = PHONE_PAGES.filter((path) => path !== INTAKE);
      const measure = async (page: Page, path: string): Promise<void> => {
        await page.setViewportSize(SCREENS[0]);
        await open(page, path);
        await withoutBanner(page);
        for (const { width, height } of SCREENS) {
          await page.setViewportSize({ width, height });
          for (const insets of [NONE, UPRIGHT]) {
            await withInsets(page, insets);
            await settled(page, width);
            const { room, last, dock } = await page.evaluate(roomAboveDock);
            const where = `${path} at ${width}px${insets === UPRIGHT ? " with a home bar" : ""}`;
            // Without a bar there would be nothing to be clear of, and without content nothing to measure.
            if (dock < 44 || last === "") problems.push(`${where}: the dock is ${dock}px high, and the page ends in "${last}"`);
            else if (room < 0) problems.push(`${where}: the dock is ${-room}px over "${last}"`);
          }
        }
      };
      const worker = async (): Promise<void> => {
        await onStillPhone(async (page) => {
          for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
            if (Date.now() > deadline) problems.push(`${path}: not measured, the walk's ${WALK_DEADLINE_MS}ms were up`);
            else await measure(page, path).catch((error: unknown) => problems.push(`${path}: could not be measured: ${String(error)}`));
          }
        });
      };
      await Promise.all(Array.from({ length: PAGES_AT_ONCE }, worker));
      expect(problems, problems.join("\n")).toEqual([]);
    });

    it("has a toast and the settings' save bar end above it", async () => {
      await onStillPhone(async (page) => {
        // The toast stays, however long a loaded host takes to measure it.
        await page.addInitScript((life) => {
          const later = window.setTimeout.bind(window);
          window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            later(run, ms === life ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
        }, TOAST_MS * 2);
        const measure = async (what: string, note: Locator, under: string): Promise<void> => {
          await note.waitFor();
          await withoutBanner(page);
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            for (const insets of [NONE, UPRIGHT]) {
              await withInsets(page, insets);
              await settled(page, screen.width);
              const gap = await gapUnder(note, under);
              const where = `${what} at ${screen.width}px, home bar of ${insets.bottom}px`;
              expect(gap, where).toBeGreaterThanOrEqual(0);
              // Right above it: one that is far up is not where the dock could cover it.
              expect(gap, where).toBeLessThanOrEqual(32);
            }
          }
          await withInsets(page, NONE);
          await page.setViewportSize(SCREENS[0]);
        };
        await open(page, "/p/night-batch/");
        await page.locator("[data-frame-header]").getByRole("button", { name: "Wake project" }).tap();
        await measure("the toast", page.locator('ol[aria-label="Notifications"] li').first(), "[data-phone-dock]");

        await open(page, ofProject("/settings/gates"));
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        // In the dock itself, so measured against the bar of places (#1039).
        await measure("the save bar", page.locator("[data-save-bar]"), "[data-bottom-bar]");
      });
    });

    it("has a page's actions right above it, and the page's end clear of both", async () => {
      await onEachScreen(ofProject("/states"), async (page, width) => {
        const example = page.locator("#gallery-dock");
        const actions = page.locator("[data-action-bar]");
        const height = (): Promise<number> => page.evaluate(() => document.documentElement.scrollHeight);
        const before = await height();
        await example.getByRole("button", { name: "Action bar" }).tap();
        await actions.waitFor();
        await settled(page, width);
        const [above, bar] = [await boxOf(actions), await boxOf(barOf(page))];
        expect(bar.height).toBe(56);
        expect(above.y + above.height).toBeLessThanOrEqual(bar.y);
        expect(bar.y - (above.y + above.height)).toBeLessThanOrEqual(1);
        const buttons = await actions.getByRole("button").evaluateAll((all) => all.map((button) => button.getBoundingClientRect().height));
        expect(buttons).toHaveLength(2);
        expect(Math.min(...buttons)).toBeGreaterThanOrEqual(44);
        expect(await height()).toBe(before + above.height);
        const { room, last, dock } = await page.evaluate(roomAboveDock);
        expect(dock).toBeGreaterThanOrEqual(above.height + bar.height);
        expect(room, `the dock over "${last}" at ${width}px`).toBeGreaterThanOrEqual(0);

        await actions.getByRole("button", { name: "Discard" }).tap();
        await actions.waitFor({ state: "detached" });
        await expect.poll(height, { timeout: RENDER_TIMEOUT_MS }).toBe(before);
      }, stillPhone);
    });

    it("stands on the demo's banner, however many lines that takes", async () => {
      await onEachScreen(ofProject("/backlog"), async (page, width) => {
        for (const insets of [NONE, UPRIGHT]) {
          await withInsets(page, insets);
          await expect
            .poll(async () => {
              const [bar, banner] = [await boxOf(barOf(page)), await boxOf(page.locator("[data-demo-banner]"))];
              return Math.round(banner.y - (bar.y + bar.height));
            }, { timeout: RENDER_TIMEOUT_MS, message: `at ${width}px, home bar of ${insets.bottom}px` })
            .toBe(0);
        }
      });
    });

    it("draws a page's own places instead of the four, for as long as the page gives them", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/states"));
        const toggle = page.locator("#gallery-dock").getByRole("button", { name: "Other places" });
        const names = (): Promise<string[]> => labelsOf(placesOf(page));
        const four = [...PLACES.map(({ label }) => label), "More"];
        expect(await names()).toEqual(four);
        await toggle.tap();
        await expect.poll(names, { timeout: RENDER_TIMEOUT_MS }).toEqual(["Home", "Inbox", "Views"]);
        await toggle.tap();
        await expect.poll(names, { timeout: RENDER_TIMEOUT_MS }).toEqual(four);
      });
    });

    it("gives its room to the keyboard while a field is typed in", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/notifications"));
        const field = page.getByRole("searchbox", { name: "Search alerts" });
        const low = { width: SCREENS[0].width, height: 500 };
        await field.tap();
        await page.setViewportSize(low);
        await barOf(page).waitFor({ state: "hidden" });
        await field.blur();
        await barOf(page).waitFor({ state: "visible" });
        await field.focus();
        await barOf(page).waitFor({ state: "hidden" });
        // The keyboard goes, and the field's focus with it.
        await field.blur();
        await page.setViewportSize(SCREENS[0]);
        await settled(page, SCREENS[0].width);
        await barOf(page).waitFor({ state: "visible" });
      });
    });

    it("asks before a tap on it loses unsent settings", async () => {
      await onStillPhone(async (page) => {
        await open(page, ofProject("/settings/gates"));
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await page.locator("[data-save-bar]").waitFor();
        const question = page.getByRole("dialog", { name: "Leave without sending your changes?" });
        await placeOf(page, "Alerts").tap();
        await question.getByRole("button", { name: "Stay" }).tap();
        await question.waitFor({ state: "detached" });
        expect(new URL(page.url()).pathname).toBe(ofProject("/settings/gates"));
        await page.locator("[data-save-bar]").waitFor();
        await placeOf(page, "Alerts").tap();
        await question.getByRole("link", { name: "Leave" }).tap();
        await page.waitForURL(`**${ofProject("/notifications")}`);
        // Nothing is held any more, so the next tap goes at once.
        await placeOf(page, "Backlog").tap();
        await page.waitForURL(`**${ofProject("/backlog")}`);
      });
    });

    it("is not on the intake", async () => {
      await onStillPhone(async (page) => {
        await open(page, INTAKE);
        await settled(page, SCREENS[0].width);
        expect(await barOf(page).count()).toBe(0);
      });
    });

    it("is not on a desktop, where the header opens the sidebar", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        for (const path of ["/", "/backlog", "/settings/gates"]) {
          await open(page, ofProject(path));
          await toggleOf(page).waitFor();
          expect(await barOf(page).isVisible(), path).toBe(false);
        }
      } finally {
        await context.close();
      }
    });

    it("opens the project's pages in Settings, where the title opens the sections", async () => {
      await onStillPhone(async (page) => {
        const link = (name: string): Locator => menuOf(page).getByRole("link", { name, exact: true });
        const section = page.locator("[data-detail-sheet]").getByRole("link", { name: "Claude accounts" });
        await open(page, ofProject("/settings/gates"));
        await moreOf(page).tap();
        await link("Backlog").waitFor();
        expect(await link("Settings").getAttribute("aria-current")).toBe("true");
        expect(await link("Claude accounts").count()).toBe(0);
        await closeSheet(page);
        await settingsTitle(page).tap();
        await section.waitFor();
        expect(await menuOf(page).count()).toBe(0);

        await open(page, ofProject("/backlog"));
        await moreOf(page).tap();
        await link("Settings").tap();
        await page.waitForURL(`**${ofProject("/settings/general")}`);
        await menuOf(page).waitFor({ state: "detached" });
        await settingsTitle(page).tap();
        await section.waitFor();
      });
    });
  });

  describe("the way around Settings (#1038)", () => {
    const GATES = ofProject("/settings/gates");
    const DANGER = ofProject("/settings/danger");
    /** What the top line of each section says of its changes. */
    const WORDS: Readonly<Record<string, string>> = {
      general: "Changes open a PR",
      gates: "Changes open a PR",
      worktrees: "Changes open a PR",
      agents: "Saved on this machine",
      connectors: "Saved on this machine",
      prompts: "Read only",
      danger: "Saved on this machine",
    };
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const rowTo = (page: Page, path: string): Locator => sheetOf(page).locator(`a[href="${path}"]`);
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const topLine = (page: Page): Locator => page.locator("[data-settings-top-line]");
    const question = (page: Page): Locator => page.getByRole("dialog", { name: "Leave without sending your changes?" });
    const drawn = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    /** Opens the sheet from the title, and waits until it stands still. */
    async function openSections(page: Page): Promise<void> {
      await settingsTitle(page).tap();
      await sheetOf(page).waitFor();
      await still(page);
    }

    /** Waits for the section at `path` with no sheet over it, and none that comes after. */
    async function isAt(page: Page, path: string, title: string): Promise<void> {
      await page.waitForURL(`**${path}`);
      await settingsTitle(page).locator("[data-frame-title]", { hasText: title }).waitFor();
      await sheetOf(page).waitFor({ state: "detached" });
      await drawn(page);
      expect(await sheetOf(page).count(), path).toBe(0);
      expect(await settingsTitle(page).getAttribute("aria-expanded"), path).toBe("false");
    }

    /** Runs `check` on `path`, on a phone whose factory stands still; `before` adds to the page before it loads. */
    async function onStill(path: string, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await before?.(page);
        await open(page, path);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await check(page);
      } finally {
        await context.close();
      }
    }

    it("is two taps from every section to another, and one Back returns", async () => {
      await onStill(GATES, async (page) => {
        for (const [at, { id, title }] of PROJECT_SECTIONS.entries()) {
          const from = ofProject(`/settings/${id}`);
          const next = PROJECT_SECTIONS[(at + 1) % PROJECT_SECTIONS.length]!;
          await open(page, from);
          await settingsTitle(page).tap();
          await rowTo(page, ofProject(`/settings/${next.id}`)).tap();
          await isAt(page, ofProject(`/settings/${next.id}`), next.title);
          await page.evaluate(() => history.back());
          await isAt(page, from, title);
        }
      });
    });

    it("opens the same section of another project, and one Back returns from there too", async () => {
      await onStill(GATES, async (page) => {
        await openSections(page);
        await sheetOf(page).getByRole("button", { name: "Another project" }).tap();
        const others = sheetOf(page).getByRole("list", { name: "Projects" });
        await others.waitFor();
        expect(await others.locator(`a[href="${GATES}"]`).count()).toBe(0);
        for (const row of await others.getByRole("link").all()) {
          expect(await row.getAttribute("href")).toMatch(/^\/p\/[^/]+\/settings\/gates$/);
          expect((await boxOf(row)).height).toBeGreaterThanOrEqual(44);
        }
        await rowTo(page, "/p/storefront/settings/gates").tap();
        await isAt(page, "/p/storefront/settings/gates", "Gates");
        await page.evaluate(() => history.back());
        await isAt(page, GATES, "Gates");
      });
    });

    it("shows the seven sections at once, each a thumb high, with the current one marked", async () => {
      await onStill(GATES, async (page) => {
        expect((await boxOf(settingsTitle(page))).height).toBeGreaterThanOrEqual(44);
        await openSections(page);
        const own = sheetOf(page).getByRole("region").first();
        const rows = await own.getByRole("link").evaluateAll((links) =>
          links.map((link) => {
            const box = link.getBoundingClientRect();
            // The box that scrolls, not the sheet: its title is over what is scrolled away.
            const around = link.closest("[data-scroll-restoration-id]")!.getBoundingClientRect();
            return {
              title: link.textContent,
              current: link.getAttribute("aria-current"),
              high: box.height >= 44,
              inside: box.top >= around.top && box.bottom <= Math.min(around.bottom, window.innerHeight),
            };
          }),
        );
        expect(rows).toEqual(PROJECT_SECTIONS.map(({ id, title }) => ({ title, current: id === "gates" ? "page" : null, high: true, inside: true })));
        expect(await sheetOf(page).locator("[aria-current]").count()).toBe(1);
      });
    });

    it("lists the Factory's four first on a Factory page", async () => {
      await onStill("/settings/accounts", async (page) => {
        await openSections(page);
        const [first, second] = [sheetOf(page).getByRole("region").nth(0), sheetOf(page).getByRole("region").nth(1)];
        expect(await first.getByRole("link").allTextContents()).toEqual(FACTORY_SECTIONS.map(({ title }) => title));
        expect(await second.getByRole("link").allTextContents()).toEqual(PROJECT_SECTIONS.map(({ title }) => title));
        expect(await sheetOf(page).locator('[aria-current="page"]').allTextContents()).toEqual(["Claude accounts"]);
      });
    });

    it("counts an unsent edit beside its section, and keeps it on the way to General and back", async () => {
      await onStill(GATES, async (page) => {
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await saveBar(page).getByText("1 change").waitFor();
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          // The reason the repository cannot be changed now, in one line.
          expect((await boxOf(topLine(page).locator("[data-held]"))).height, `at ${screen.width}px`).toBeLessThan(20);
        }
        await openSections(page);
        expect(await rowTo(page, GATES).textContent()).toBe("Gates1 unsent");
        expect(await sheetOf(page).getByText("unsent").count()).toBe(1);
        await rowTo(page, ofProject("/settings/general")).tap();
        await isAt(page, ofProject("/settings/general"), "General");
        await saveBar(page).getByText("1 change").waitFor();
        await toSettings(page, GATES);
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();
        expect(await page.getByRole("button", { name: "Add gate lint-css" }).count()).toBe(0);
      });
    });

    it.each([
      { where: "a Factory page", to: "/settings/accounts", title: "Claude accounts", more: false },
      { where: "another project", to: "/p/storefront/settings/gates", title: "Gates", more: true },
    ])("asks before a move to $where loses an unsent edit", async ({ to, title, more }) => {
      await onStill(GATES, async (page) => {
        await page.getByRole("button", { name: "Add gate lint-css" }).tap();
        await saveBar(page).getByText("1 change").waitFor();
        const pick = async (): Promise<void> => {
          await openSections(page);
          if (more) await sheetOf(page).getByRole("button", { name: "Another project" }).tap();
          await rowTo(page, to).tap();
          await question(page).waitFor();
        };
        await pick();
        await question(page).getByRole("button", { name: "Stay" }).tap();
        await question(page).waitFor({ state: "detached" });
        await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();

        await pick();
        // Back is a Stay too: the question goes with the sheet under it.
        await page.evaluate(() => history.back());
        await question(page).waitFor({ state: "detached" });
        if (more) await sheetOf(page).getByRole("button", { name: "Close" }).tap();
        await isAt(page, GATES, "Gates");
        await saveBar(page).getByText("1 change").waitFor();

        await pick();
        await question(page).getByRole("link", { name: "Leave" }).tap();
        await isAt(page, to, title);
        await page.evaluate(() => history.back());
        await isAt(page, GATES, "Gates");
        await page.getByRole("button", { name: "Add gate lint-css" }).waitFor();
        expect(await saveBar(page).count()).toBe(0);
      });
    });

    it("cuts a long project name in the title, and never the section", async () => {
      const name = "The storefront of the northern warehouses and their returns desk";
      const renamed = (page: Page): Promise<unknown> =>
        page.addInitScript(
          ({ id, name }) => {
            let inner = window.fetch;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const answered = await inner(input, init);
              if (new URL(input instanceof Request ? input.url : input, location.href).pathname !== "/api/projects") return answered;
              const read = (await answered.json()) as { projects: { id: string }[] };
              return Response.json({ ...read, projects: read.projects.map((project) => (project.id === id ? { ...project, name } : project)) });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => { inner = next; } });
          },
          { id: SHOWCASE_ID, name },
        );
      await onStill(
        DANGER,
        async (page) => {
          for (const screen of SCREENS) {
            await page.setViewportSize(screen);
            await settingsTitle(page).getByText(name).waitFor();
            await settled(page, screen.width);
            const [scope, section] = await settingsTitle(page)
              .locator(":scope > span")
              .evaluateAll((parts) => [parts[0]!, parts.at(-1)!].map((part) => ({ text: part.textContent, cut: part.scrollWidth > part.clientWidth && getComputedStyle(part).overflow === "hidden" })));
            expect(scope, `at ${screen.width}px`).toEqual({ text: name, cut: true });
            expect(section, `at ${screen.width}px`).toEqual({ text: "Danger zone", cut: false });
            const { x, width } = await boxOf(settingsTitle(page).locator("[data-frame-title]"));
            expect(x + width).toBeLessThanOrEqual(screen.width);
            expect(await page.evaluate(auditPage)).toEqual([]);
          }
        },
        async (page) => void (await renamed(page)),
      );
    });

    it("says in one line where a section's changes go, in place of its title and intro", async () => {
      await onStill(GATES, async (page) => {
        for (const { id, title } of PROJECT_SECTIONS) {
          await open(page, ofProject(`/settings/${id}`));
          await topLine(page).waitFor();
          expect((await boxOf(topLine(page))).height, id).toBe(44);
          await topLine(page).getByText(WORDS[id]!, { exact: true }).waitFor();
          // Only the sections of one repository let you choose it.
          expect(await topLine(page).locator("[data-repository-chooser]").count(), id).toBe(["general", "gates", "worktrees", "prompts"].includes(id) ? 1 : 0);
          // Still there for a screen reader, in a pixel.
          const heading = await boxOf(page.getByRole("heading", { level: 2, name: title, exact: true }));
          expect([heading.width, heading.height], id).toEqual([1, 1]);
          for (const prose of await page.locator("[data-page-body] [data-page-prose]").all()) expect(await prose.isVisible(), id).toBe(false);
        }
      });
    });

    it("removes a project only from the red button of a sheet, where a refusal stays on show", async () => {
      const posts = (page: Page): Promise<string[]> => page.evaluate(() => (window as Window & { __posts?: string[] }).__posts!);
      await onStill(
        DANGER,
        async (page) => {
          const opener = page.getByRole("button", { name: "Remove project", exact: true });
          const red = sheetOf(page).getByRole("button", { name: "Remove kitchen-sink", exact: true });
          const refusal = sheetOf(page).getByText(/It would unregister a project from the machine/);
          expect((await boxOf(opener)).height).toBeGreaterThanOrEqual(44);
          await opener.tap();
          await still(page);
          for (const button of [red, sheetOf(page).getByRole("button", { name: "Cancel" })]) expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44);
          await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
          expect(await posts(page)).not.toContain("/api/projects/remove");

          await opener.tap();
          await still(page);
          await red.tap();
          await refusal.waitFor();
          expect((await posts(page)).filter((path) => path === "/api/projects/remove")).toHaveLength(1);
          await drawn(page);
          expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
          expect(await red.isEnabled()).toBe(true);
          expect(new URL(page.url()).pathname).toBe(DANGER);

          // Closed, the answer is still on the page; opened again, the sheet starts afresh.
          await sheetOf(page).getByRole("button", { name: "Cancel" }).tap();
          await sheetOf(page).waitFor({ state: "detached" });
          await page.locator("[data-removal-answer]").getByText(/It would unregister a project from the machine/).waitFor();
          await opener.tap();
          await still(page);
          expect(await refusal.count()).toBe(0);
        },
        // The demo answers inside the page, so no request of the browser's shows a command.
        (page) =>
          page.addInitScript(() => {
            const sent: string[] = [];
            (window as Window & { __posts?: string[] }).__posts = sent;
            let inner = window.fetch;
            const wrapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const method = init?.method ?? (input instanceof Request ? input.method : "GET");
              if (method === "POST") sent.push(new URL(input instanceof Request ? input.url : input, location.href).pathname);
              return inner(input, init);
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => { inner = next; } });
          }),
      );
    });

    it("stays in the sidebar on a desktop, with the page's title and the Danger zone's card", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await open(page, GATES);
        const sidebar = page.locator('[data-slot="sidebar"]');
        for (const { id } of PROJECT_SECTIONS) await sidebar.locator(`[data-slot="sidebar-menu-sub-button"][href="${ofProject(`/settings/${id}`)}"]`).waitFor();
        for (const { id } of FACTORY_SECTIONS) await sidebar.locator(`a[href="/settings/${id}"]`).waitFor();
        expect(await page.locator("[data-frame-header] h1").textContent()).toMatch(/^Settings\/.+\/Gates$/);
        expect(await settingsTitle(page).count()).toBe(0);
        expect((await boxOf(page.getByRole("heading", { level: 2, name: "Gates", exact: true }))).height).toBeGreaterThan(20);
        expect(await topLine(page).count()).toBe(0);

        await open(page, DANGER);
        await page.getByRole("group", { name: "Remove project" }).getByRole("button", { name: "Remove project…" }).waitFor();
        expect(await topLine(page).count()).toBe(0);
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the sheets", () => {
    it("the help of a dialog opened from the sidebar shows on a tap", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        await openSheet(page, ofProject("/"), SCREEN.sheets!.find(({ sheet }) => sheet === "add project, from the sidebar")!.open);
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
        await page.goto(`${demo!.origin}${ofProject("/settings/gates")}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        const help = page.getByRole("button", { name: "About Required CI checks" });
        const text = page.locator('[data-slot="tooltip-content"]');
        await help.tap();
        await text.waitFor();
        expect(await text.innerText()).toContain("must be green before a loop's PR merges");
        await help.tap();
        await text.waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
    });
  });
});
