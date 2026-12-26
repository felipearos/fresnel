// @vitest-environment node
/**
 * The phone tests of a project's Agents page, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `agents.screen.ts`.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage, GUTTER } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import SCREEN from "./agents.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, onCommandsAt, onEachScreen, outOfReach, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(SCREEN, () => {
  describe("the Agents page (#996)", () => {
    const AGENTS = ofProject("/");
    const NEEDS = ["gus", "jax", "ivy", "nox", "lux", "hal", "moe", "pia", "fay"];
    const COUNTERS = ["failing", "attention", "unknown", "contested tickets", "need a migration", "untriaged", "ready tickets", "healthy"];

    const group = (page: Page, name: string): Locator => page.getByRole("region", { name });
    const rowsIn = (scope: Page | Locator): Locator => scope.locator('[data-record^="agent:"]');
    const rowOf = (page: Page, loop: string): Locator => page.locator(`[data-record="agent:${loop}"]`);
    const namesIn = (scope: Page | Locator): Promise<string[]> => rowsIn(scope).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-record")!.slice("agent:".length)));
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const strip = (page: Page): Locator => page.getByRole("list", { name: "Agents and tickets" });
    const notRunning = (page: Page): Locator => page.getByRole("button", { name: /^Not running/ });

    async function openAgent(page: Page, loop: string): Promise<void> {
      await rowOf(page, loop).evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
      await rowOf(page, loop).tap();
      await sheetOf(page).getByRole("heading", { name: loop, exact: true }).waitFor();
      await still(page);
    }

    async function closeAgent(page: Page): Promise<void> {
      await page.goBack();
      await sheetOf(page).waitFor({ state: "detached" });
    }

    /** The texts under `root` that end in dots, sideways or after some lines. */
    const cutUnder = (root: Locator): Promise<string[]> =>
      root.evaluate((element) =>
        [...element.querySelectorAll<HTMLElement>("*")]
          .filter((part) => {
            const { textOverflow, webkitLineClamp } = getComputedStyle(part);
            return (textOverflow === "ellipsis" && part.scrollWidth > part.clientWidth) || (webkitLineClamp !== "none" && part.scrollHeight > part.clientHeight + 1);
          })
          .map((part) => part.innerText.trim()),
      );

    it("puts who needs you first, with the question on the first screen, then who runs, then who does not", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        const needs = group(page, "Needs you 9");
        expect(await namesIn(needs)).toEqual(NEEDS);
        const question = needs.getByText("this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?");
        const { y, height } = await boxOf(question);
        expect(y + (await page.evaluate(() => window.scrollY)) + height).toBeLessThan(500);
        expect(await rowOf(page, "gus").innerText()).toMatch(/^gus\s+Decision \d+[mh]\s/);
        expect(await rowOf(page, "ivy").innerText()).toMatch(/Failed \d+m\s+retrying, attempt 2 of 5$/);

        const running = group(page, "Running 14");
        expect(await namesIn(running)).toEqual(["ada", "bo", "cleo", "dex", "eli", "wes"]);
        expect(await rowOf(page, "ada").innerText()).toMatch(/Implement 2\/5\s+#4101 Export the monthly report as CSV$/);
        await running.getByRole("button", { name: "Show all 14" }).tap();
        expect(await rowsIn(running).count()).toBe(14);
        expect((await namesIn(running)).slice(6)).toEqual(["ori", "medi", "doc", "tria", "clara", "veri", "senti", "revi"]);

        // The session remembers the fold, so the second screen finds it open.
        if (width === SCREENS[0].width) {
          expect(await notRunning(page).getAttribute("aria-expanded")).toBe("false");
          expect(await notRunning(page).innerText()).toMatch(/2\s+1 completed, 1 idle$/);
          await notRunning(page).tap();
        }
        await rowOf(page, "quin").waitFor();

        const heights = await rowsIn(page).evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
        expect(heights).toHaveLength(25);
        expect(heights.filter((height) => height < 56 || height > 76)).toEqual([]);
        const faults = await page.evaluate(auditPage);
        expect(faults.map(({ rule, element, detail }) => `${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);

        // The panels come after the agents, and Add agent as wide as the page between them.
        const add = await boxOf(page.getByRole("button", { name: "Add agent" }));
        expect(add.width).toBe(width - 2 * GUTTER);
        expect(add.y).toBeGreaterThan((await boxOf(notRunning(page))).y);
        expect((await boxOf(page.getByText("Triage", { exact: true }).last())).y).toBeGreaterThan(add.y);
      });
    });

    it("opens an agent from any part of its row, and its sheet cuts nothing for any state", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        for (const [loop, x] of [["gus", 4], ["jax", width - 4]] as const) {
          // The second screen can come back scrolled to where the first was left.
          await rowOf(page, loop).evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
          const row = await boxOf(rowOf(page, loop));
          await page.touchscreen.tap(x, row.y + row.height / 2);
          await sheetOf(page).getByRole("heading", { name: loop, exact: true }).waitFor();
          await closeAgent(page);
        }
        await page.getByRole("button", { name: "Show all 14" }).tap();
        if ((await notRunning(page).getAttribute("aria-expanded")) === "false") await notRunning(page).tap();
        for (const loop of ["gus", "ivy", "jax", "lux", "nox", "pia", "fay", "dex", "eli", "doc", "kai"]) {
          await openAgent(page, loop);
          expect(await cutUnder(sheetOf(page)), `${loop} at ${width}px`).toEqual([]);
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${loop} at ${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);
          await still(page);
          await closeAgent(page);
        }
      });
    });

    it("says in the sheet what the card says, and goes to the ticket and to the agent's page", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await rowOf(page, "ivy").waitFor();
        const says = async (loop: string, words: readonly string[]): Promise<void> => {
          await openAgent(page, loop);
          const text = (await sheetOf(page).innerText()).replace(/\s+/g, " ").toLowerCase();
          // In any case: a badge capitalises its word on the screen.
          expect(words.filter((word) => !text.includes(word.toLowerCase())), loop).toEqual([]);
          await closeAgent(page);
        };
        await says("ivy", ["coder", "failed", "the executor exited 1 three times running: the API answered 529 (overloaded)", "Investigate", "Runner failure", "the API answered 529 (overloaded) on three attempts in a row", "attempt 2 of 5", "#4108 Group notifications by project", "Iteration", "Stage", "Supervisor", "dead", "Worktree", "run-ivy-01", "Claims"]);
        await says("pia", ["State record unreadable", "Supervisor", "unknown"]);
        await says("eli", ["#4105", "Repositories", "web"]);
        await says("dex", ["the correctness reviewer timed out once and was retried", "Phase 4/5"]);
        await says("fay", ["Paused before review", "hold until the design review on Thursday"]);

        // The decision is answered from the sheet, as under the card.
        await openAgent(page, "gus");
        await sheetOf(page).getByText("two partners still call; ship it now or wait for the deprecation window?").waitFor();
        for (const name of ["Stop loop…", "Continue"]) expect(await sheetOf(page).getByRole("button", { name, exact: true }).isEnabled(), name).toBe(true);
        await sheetOf(page).getByRole("link", { name: "#4107", exact: true }).first().tap();
        await page.locator("[data-panel-sheet]").waitFor();
        await page.goBack();
        await page.locator("[data-panel-sheet]").waitFor({ state: "detached" });
        await sheetOf(page).getByRole("heading", { name: "gus", exact: true }).waitFor();
        const open = sheetOf(page).getByRole("button", { name: "Open page" });
        expect((await boxOf(open)).height).toBeGreaterThanOrEqual(44);
        await open.tap();
        await expect.poll(() => new URL(page.url()).pathname, { timeout: RENDER_TIMEOUT_MS }).toBe(ofProject("/loops/gus"));
        await page.goBack();
        await sheetOf(page).getByRole("heading", { name: "gus", exact: true }).waitFor();

        await sheetOf(page).getByRole("button", { name: "Continue", exact: true }).tap();
        // The showcase stands still, so the demo refuses it; the sheet is where that is said.
        await sheetOf(page).getByRole("button", { name: "Dismiss" }).waitFor();
      } finally {
        await context.close();
      }
    });

    it("counts without zeros, and each counter goes to what it counts", async () => {
      await onEachScreen(AGENTS, async (page) => {
        const words = (await strip(page).getByRole("listitem").allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
        const labels = words.map((text) => text.replace(/^\d+ /, ""));
        expect(words.filter((text) => !/^[1-9]\d* /.test(text))).toEqual([]);
        expect(labels).toEqual(COUNTERS.filter((label) => labels.includes(label)));
        expect(labels).toEqual(expect.arrayContaining(["failing", "attention", "unknown", "ready tickets", "healthy"]));

        const focused = (): Promise<string | null> => page.evaluate(() => document.activeElement?.getAttribute("data-record") ?? document.activeElement?.id ?? null);
        for (const [label, place] of [["failing", "agent:jax"], ["attention", "agent:gus"], ["unknown", "agent:pia"], ["healthy", "agents-running"]] as const) {
          await strip(page).getByRole("button", { name: new RegExp(`^\\d+ ${label}$`) }).tap();
          await expect.poll(focused, { timeout: RENDER_TIMEOUT_MS }).toBe(place);
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        const links = await strip(page).getByRole("link").evaluateAll((all) => all.map((link) => [link.textContent!.replace(/^\d+ /, ""), new URL((link as HTMLAnchorElement).href).pathname]));
        expect(links.length).toBeGreaterThan(0);
        for (const [label, path] of links) expect(path, label).toBe(ofProject(label === "contested tickets" ? "/ownership" : "/backlog"));
      });
    });

    it("keeps an agent's chat when its sheet closes, and an open Add agent dialog when the phone turns", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await openAgent(page, "ivy");
        await sheetOf(page).getByRole("button", { name: "Investigate" }).tap();
        await page.locator("[data-chat-panel]").waitFor();
        await page.goBack();
        await page.locator("[data-chat-panel]").waitFor({ state: "detached" });
        await sheetOf(page).waitFor({ state: "detached" });
        await openAgent(page, "ivy");
        await sheetOf(page).getByRole("button", { name: "Continue chat" }).waitFor();
        await closeAgent(page);

        await page.getByRole("button", { name: "Add agent" }).tap();
        const name = page.getByRole("dialog").getByRole("textbox").first();
        await name.fill("zoe");
        await page.setViewportSize({ width: 844, height: 390 });
        await page.locator("main [data-link-card]").first().waitFor({ state: "attached" });
        expect(await name.inputValue()).toBe("zoe");
      } finally {
        await context.close();
      }
    });

    it("keeps the menu of a long press on the row, and the press opens no sheet", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        const { x, y, width, height } = await boxOf(rowOf(page, "jax"));
        const finger = await context.newCDPSession(page);
        const at = [{ x: x + width / 2, y: y + height / 2 }];
        await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at });
        const menu = page.getByRole("menu", { name: "jax actions" });
        await menu.waitFor();
        await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await menu.getByRole("menuitem", { name: "Retry & start" }).waitFor();
        expect(await sheetOf(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    describe("the foot of an agent's sheet (#997)", () => {
      const footOf = (page: Page): Locator => page.locator("[data-agent-foot]");
      const inFoot = (page: Page, name: string): Locator => footOf(page).getByRole("button", { name, exact: true });
      const pressedMenu = (page: Page, loop: string): Locator => page.getByRole("menu", { name: `${loop} actions` });
      const moreMenu = (page: Page): Locator => page.getByRole("menu", { name: "More" });
      const dialogOf = (page: Page): Locator => page.locator('[data-slot="dialog-content"]');

      const onCommands = (check: (page: Page, sent: () => Promise<number>) => Promise<void>, screen?: (typeof SCREENS)[number]): Promise<void> =>
        onCommandsAt(AGENTS, async (page, sent) => {
          await rowOf(page, "gus").waitFor();
          await check(page, sent);
        }, screen);

      it("leads with the action of the agent's state, 44 px high, and More opens inside the screen", async () => {
        const MAIN = { gus: "Continue", fay: "Resume", jax: "Retry & start", lux: "Pick up where it left off", quin: "Start", ada: null, pia: null, kai: "Start" };
        await onEachScreen(AGENTS, async (page, width) => {
          await page.getByRole("button", { name: "Show all 14" }).tap();
          if ((await notRunning(page).getAttribute("aria-expanded")) === "false") await notRunning(page).tap();
          for (const [loop, main] of Object.entries(MAIN)) {
            await openAgent(page, loop);
            const names = [...(loop === "gus" ? ["Stop loop…"] : []), ...(main === null ? [] : [main]), "More", "Open page"];
            expect(await footOf(page).getByRole("button").allInnerTexts(), loop).toEqual(names);
            for (const name of names) expect((await boxOf(inFoot(page, name))).height, `${loop}: ${name}`).toBeGreaterThanOrEqual(44);
            if (loop === "gus") {
              const stop = await boxOf(inFoot(page, "Stop loop…"));
              expect((await boxOf(inFoot(page, "Continue"))).x - (stop.x + stop.width), "between Stop loop and Continue").toBeGreaterThanOrEqual(44);
            }
            await inFoot(page, "More").tap();
            await moreMenu(page).getByRole("menuitem", { name: "Models" }).waitFor();
            await still(page);
            // An open menu is modal, so what is under it is meant to be out of reach.
            const faults = (await page.evaluate(auditPage)).filter(({ rule }) => rule !== "covered");
            expect(faults.map(({ rule, element, detail }) => `${loop} at ${width}px: ${rule}: ${element} (${detail})`)).toEqual([]);
            const menu = await boxOf(moreMenu(page));
            expect([menu.x >= 0, menu.x + menu.width <= width, menu.y >= 0], `${loop}: the menu at ${width}px`).toEqual([true, true, true]);
            await page.keyboard.press("Escape");
            await moreMenu(page).waitFor({ state: "detached" });
            await closeAgent(page);
          }
        });
      });

      it("offers under More what a long press on the row does, with what ends the run last", async () => {
        await onCommands(async (page) => {
          for (const loop of ["gus", "lux", "jax"]) {
            await rowOf(page, loop).click({ button: "right" });
            // A submenu is flat under More, so its own line stands for its items.
            const pressed = (await pressedMenu(page, loop).getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).filter((text) => text !== "Stop");
            await page.keyboard.press("Escape");
            await pressedMenu(page, loop).waitFor({ state: "detached" });
            await openAgent(page, loop);
            await inFoot(page, "More").tap();
            await moreMenu(page).waitFor();
            const offered = (await moreMenu(page).getByRole("menuitem").allInnerTexts()).map((text) => text.trim());
            expect(offered, loop).toEqual(expect.arrayContaining(pressed));
            if (loop === "gus") expect(offered.slice(-5)).toEqual(["Stop loop…", "Stop after this iteration…", "Stop after this phase…", "Stop right now…", "Restart with current lineup…"]);
            await page.keyboard.press("Escape");
            await moreMenu(page).waitFor({ state: "detached" });
            await closeAgent(page);
          }
          await openAgent(page, "gus");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Models" }).tap();
          await page.getByRole("dialog", { name: /Model lineup/ }).waitFor();
          // Back leaves the sheet and what was over it, and neither is there when it opens next.
          await page.goBack();
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await openAgent(page, "gus");
          expect(await page.getByRole("dialog", { name: /Model lineup/ }).count()).toBe(0);
        });
      });

      it.each(SCREENS)("continues a held agent in two taps, with the whole question on the screen ($width px)", async (screen) => {
        await onCommands(async (page, sent) => {
          await rowOf(page, "gus").tap();
          const question = sheetOf(page).getByText("this removes a public endpoint two partners still call; ship it now or wait for the deprecation window?");
          await question.waitFor();
          await still(page);
          const { y, height } = await boxOf(question);
          expect(y + height).toBeLessThanOrEqual((await boxOf(footOf(page))).y);
          expect(await sent()).toBe(0);
          await inFoot(page, "Continue").tap();
          await expect.poll(sent, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        }, screen);
      });

      it.each(SCREENS)("asks before Stop loop, a stop and a give back, from the sheet and from the long press ($width px)", async (screen) => {
        await onCommands(async (page, sent) => {
          const asks = async (title: RegExp): Promise<void> => {
            await dialogOf(page).getByRole("heading", { name: title }).waitFor();
            await still(page);
            const faults = await page.evaluate(auditPage);
            expect(faults.map(({ rule, element, detail }) => `${title}: ${rule}: ${element} (${detail})`)).toEqual([]);
            expect(await sent(), String(title)).toBe(0);
            await dialogOf(page).getByRole("button", { name: "Cancel" }).tap();
            await dialogOf(page).waitFor({ state: "detached" });
          };
          await rowOf(page, "gus").click({ button: "right" });
          await pressedMenu(page, "gus").getByRole("menuitem", { name: "Stop loop…" }).click();
          await asks(/^Stop gus instead of continuing\?$/);

          await openAgent(page, "gus");
          await inFoot(page, "Stop loop…").tap();
          await asks(/^Stop gus instead of continuing\?$/);
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Stop after this iteration…" }).tap();
          await asks(/^Stop gus after this iteration\?$/);
          await closeAgent(page);

          await openAgent(page, "lux");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: /^Give #\d+ back…$/ }).first().tap();
          await asks(/^Give #\d+ back\?$/);
          await closeAgent(page);

          await openAgent(page, "gus");
          await inFoot(page, "Stop loop…").tap();
          await dialogOf(page).getByRole("button", { name: "Stop loop" }).tap();
          await expect.poll(sent, { timeout: RENDER_TIMEOUT_MS }).toBe(1);
        }, screen);
      });

      it("says in the sheet that a stop is on its way, each time it opens", async () => {
        const context = await phone();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await context.addInitScript(() => {
            let inner = window.fetch;
            let stopped: Record<string, unknown> | null = null;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (init?.method === "POST" && pathname.endsWith("/control")) {
                const at = new Date().toISOString();
                stopped = { kind: "blocked", why: "stopped from the dashboard", at, confirmation: "pending", iteration: null, issue: null };
                return Response.json({ loop: "ada", action: "stop", key: "k", run: null, outcome: "applied", recorded: true, why: "recorded", at, issue: null, stop: stopped });
              }
              const answered = await inner(input, init);
              if (stopped === null || !pathname.endsWith("/controls")) return answered;
              const { loops } = (await answered.json()) as { loops: Record<string, object> };
              return Response.json({ loops: { ...loops, ada: { ...loops.ada, stop: stopped } } });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          });
          await page.goto(`${demo!.origin}${AGENTS}`);
          await openAgent(page, "ada");
          await inFoot(page, "More").tap();
          await moreMenu(page).getByRole("menuitem", { name: "Stop after this iteration…" }).tap();
          await dialogOf(page).getByRole("button", { name: "Stop", exact: true }).tap();
          await sheetOf(page).getByText("Stop pending", { exact: true }).waitFor();
          await closeAgent(page);
          await openAgent(page, "ada");
          await sheetOf(page).getByText("Stop pending", { exact: true }).waitFor();
        } finally {
          await context.close();
        }
      });

      it.each(SCREENS)("says on the row that an answer waits when the sheet closed before it, until it is read ($width px)", async (screen) => {
        await onCommands(async (page) => {
          await page.evaluate(() => void ((window as unknown as { __hold: boolean }).__hold = true));
          await openAgent(page, "gus");
          await inFoot(page, "Continue").tap();
          await footOf(page).getByRole("button", { name: "Continue…" }).waitFor();
          await closeAgent(page);
          await rowOf(page, "gus").getByText("Continue sent · this removes a public endpoint").waitFor();
          await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
          // The showcase stands still, so the demo refuses it.
          await rowOf(page, "gus").getByText("tap to see why").waitFor();
          await openAgent(page, "gus");
          await footOf(page).getByRole("button", { name: "Dismiss" }).waitFor();
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
          await closeAgent(page);
          await rowOf(page, "gus").getByText("this removes a public endpoint").waitFor();
        }, screen);
      });
    });

    describe("without the whole crew", () => {
      type Answer = "calm" | "none" | "fails" | "hangs" | "controls hang" | "ada fails after a command" | "gus died";

      /** The page with its dashboard read answered as `answer` says; the demo puts its own `fetch` in place as it starts, so this one wraps whatever is there. */
      async function withCrew(answer: Answer, check: (page: Page) => Promise<void>): Promise<void> {
        const context = await phone();
        try {
          await context.addInitScript((how) => {
            let inner = window.fetch;
            const never = new Promise<Response>(() => {});
            let sent = false;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (init?.method === "POST" && pathname.endsWith("/control")) sent = true;
              if (how === "controls hang" && /\/controls?$/.test(pathname)) return never;
              if (how === "controls hang" || !pathname.endsWith("/loops")) return inner(input, init);
              if (how === "hangs") return never;
              if (how === "fails") return Response.json({ message: "the host is away" }, { status: 500 });
              const answered = await inner(input, init);
              const data = (await answered.json()) as { loops: { loop: string }[] };
              if (how === "ada fails after a command" || how === "gus died") {
                const change = how === "gus died" ? { gus: { loopStatus: "stale", supervisor: "dead" } } : sent ? { ada: { loopStatus: "failed" } } : {};
                return Response.json({ ...data, loops: data.loops.map((entry) => ({ ...entry, ...(change as Record<string, object>)[entry.loop] })) });
              }
              return Response.json({ ...data, loops: how === "none" ? [] : data.loops.filter(({ loop }) => ["ada", "quin"].includes(loop)) });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          }, answer);
          const page = await context.newPage();
          page.setDefaultTimeout(RENDER_TIMEOUT_MS);
          await page.goto(`${demo!.origin}${AGENTS}`);
          await check(page);
          await settled(page, SCREENS[0].width);
          const faults = await page.evaluate(auditPage);
          expect(faults.map(({ rule, element, detail }) => `${rule}: ${element} (${detail})`)).toEqual([]);
        } finally {
          await context.close();
        }
      }

      it("says that nobody needs you", async () => {
        await withCrew("calm", async (page) => {
          await page.getByText("Nobody needs you", { exact: true }).waitFor();
          expect(await namesIn(group(page, "Running 1"))).toEqual(["ada"]);
          expect(await strip(page).innerText()).not.toMatch(/failing|attention/);
        });
      });

      it("offers Add agent as the main button when there are no agents", async () => {
        await withCrew("none", async (page) => {
          await page.getByText("No agents yet", { exact: true }).waitFor();
          expect(await page.getByRole("button", { name: "Add agent" }).getAttribute("data-variant")).toBe("default");
          expect(await page.getByText("Nobody needs you").count()).toBe(0);
        });
      });

      it("holds the place of the strip and of six rows while it loads, with no title", async () => {
        await withCrew("hangs", async (page) => {
          const waiting = page.locator('[data-agents-phone] [aria-busy="true"]');
          await waiting.last().waitFor();
          expect(await waiting.count()).toBe(2);
          expect(await waiting.last().locator(".h-14").count()).toBe(6);
          expect(await page.locator("[data-agents-phone] h2").count()).toBe(0);
        });
      });

      it("says why the agents could not be read, and still offers Add agent", async () => {
        await withCrew("fails", async (page) => {
          await page.getByText("The loops could not be read").waitFor();
          await page.getByRole("button", { name: "Add agent" }).waitFor();
          expect(await rowsIn(page).count()).toBe(0);
        });
      });

      it("shows the agents though what they wait for never arrives", async () => {
        await withCrew("controls hang", async (page) => {
          await rowOf(page, "gus").waitFor();
          expect(await rowOf(page, "gus").innerText()).toContain("Paused");
        });
      });

      it("goes where a counter tapped before the rows came points", async () => {
        await withCrew("controls hang", async (page) => {
          await strip(page).getByRole("button", { name: /^\d+ failing$/ }).tap();
          expect(await rowsIn(page).count(), "the rows came before the tap").toBe(0);
          await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-record")), { timeout: RENDER_TIMEOUT_MS }).toBe("agent:jax");
        });
      });

      it("keeps a command's answer when the command moves its agent to another group", async () => {
        await withCrew("ada fails after a command", async (page) => {
          await rowOf(page, "ada").click({ button: "right" });
          await page.getByRole("menu", { name: "ada actions" }).getByRole("menuitem", { name: /^Pause/ }).first().click();
          await page.getByRole("menuitem", { name: "After this iteration" }).click();
          await group(page, "Needs you 10").locator('[data-record="agent:ada"]').waitFor();
          await group(page, "Needs you 10").getByRole("button", { name: "Dismiss" }).waitFor();
        });
      });

      it("does not say that a dead agent waits for an answer", async () => {
        await withCrew("gus died", async (page) => {
          expect(await rowOf(page, "gus").innerText()).toContain("Stale");
          await openAgent(page, "gus");
          expect(await sheetOf(page).getByText("gus is waiting for you").count()).toBe(0);
          await closeAgent(page);
        });
      });
    });

    it("stays the page of cards on a wide screen", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        const cards = page.locator("[data-page-body] [data-link-card]");
        await cards.first().waitFor();
        expect(await cards.locator("[data-card-link]").allInnerTexts()).toEqual(SHOWCASE_ROSTER.map(({ name }) => name));
        expect(await page.locator("[data-agents-phone]").count()).toBe(0);
        // The panels above the cards, and Add agent above them.
        const top = async (part: Locator): Promise<number> => (await boxOf(part)).y;
        const triage = await top(page.locator("[data-page-body]").getByText("Triage", { exact: true }).first());
        expect(await top(page.getByRole("button", { name: "Add agent" }))).toBeLessThan(triage);
        expect(triage).toBeLessThan(await top(cards.first()));
      } finally {
        await context.close();
      }
    });
  });

  describe("the support agents (#998)", () => {
    const AGENTS = ofProject("/");
    const PANELS = ["Triage", "Following", "Sentinel", "Reviewer"] as const;
    type Panel = (typeof PANELS)[number];

    const foldOf = (page: Page, panel: Panel): Locator => page.locator(`[data-support-fold="${panel.toLowerCase()}"]`);
    const headOf = (page: Page, panel: Panel): Locator => foldOf(page, panel).getByRole("button", { name: new RegExp(`^${panel}`) });
    const rowsOf = (page: Page, panel: Panel): Locator => foldOf(page, panel).locator('[data-slot="record-row"]');
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const said = async (locator: Locator): Promise<string> => (await locator.innerText()).replace(/\s+/g, " ").trim();
    const faultsOf = async (page: Page, what: string): Promise<string[]> => (await page.evaluate(auditPage)).map(({ rule, element, detail }) => `${what}: ${rule}: ${element} (${detail})`);

    /** Opens the fold unless this visit remembers it open. */
    async function unfold(page: Page, panel: Panel): Promise<void> {
      if ((await headOf(page, panel).getAttribute("aria-expanded")) === "false") await headOf(page, panel).tap();
    }

    /** The words of the sheet that `row` opens; Back closes it again. */
    async function sheetWords(page: Page, row: Locator): Promise<string> {
      await row.tap();
      await still(page);
      const words = await said(sheetOf(page));
      await page.goBack();
      await sheetOf(page).waitFor({ state: "detached" });
      return words;
    }

    it("are four closed lines in less than half a screen, trouble in amber", async () => {
      await onEachScreen(AGENTS, async (page, width) => {
        const lines: Record<Panel, [string, boolean]> = {
          Triage: ["Triage 19 waiting, staffing next", false],
          Following: ["Following Warning: 6 in progress, 1 overdue", true],
          Sentinel: ["Sentinel Warning: 50 of 50 filed today, cap reached", true],
          Reviewer: ["Reviewer Warning: 6 of 25 reviews today, 1 failed", true],
        };
        for (const panel of PANELS) {
          const head = headOf(page, panel);
          expect(await head.getAttribute("aria-expanded"), panel).toBe("false");
          const [words, amber] = lines[panel];
          expect((await head.textContent())!.replace(/\s+/g, " ").trim()).toBe(words);
          expect(await head.locator(".text-status-warn").count(), panel).toBe(amber ? 1 : 0);
        }
        const [first, last] = [await boxOf(foldOf(page, "Triage")), await boxOf(foldOf(page, "Reviewer"))];
        expect(last.y + last.height - first.y, `at ${width}px`).toBeLessThan(SCREENS[0].height / 2);
        expect(await page.locator("main [data-slot=card]").count()).toBe(0);
      });
    });

    it("have no fault with every fold open, each group in turn", async () => {
      const problems: string[] = [];
      await onEachScreen(AGENTS, async (page, width) => {
        for (const panel of PANELS) await unfold(page, panel);
        problems.push(...(await faultsOf(page, `all open at ${width}px`)));
        for (const panel of ["Following", "Sentinel"] as const) {
          const chips = foldOf(page, panel).getByRole("group").getByRole("button");
          for (const chip of await chips.all()) {
            await chip.tap();
            expect(await chip.getAttribute("aria-pressed")).toBe("true");
            // Polled, as the strip scrolls after the tap; and it does by whole pixels.
            await expect.poll(async () => { const { x, width: wide } = await boxOf(chip); return x >= -1 && x + wide <= width + 1; }, { timeout: RENDER_TIMEOUT_MS, message: `${await said(chip)} at ${width}px is out of view` }).toBe(true);
            const count = Number(/\d+$/.exec(await said(chip))![0]);
            expect(await rowsOf(page, panel).count()).toBe(Math.min(count, 5));
            problems.push(...(await faultsOf(page, `${panel}, ${await said(chip)} at ${width}px`)));
          }
        }
        for (const panel of PANELS) expect(await foldOf(page, panel).getByRole("button", { name: /^Show all/ }).count(), panel).toBeLessThanOrEqual(1);
      });
      expect(problems, problems.join("\n")).toEqual([]);
    });

    it("start on what needs a person, and show five rows until the rest is asked for", async () => {
      await onEachScreen(AGENTS, async (page) => {
        for (const panel of PANELS) await unfold(page, panel);
        const picked = (panel: Panel): Promise<string> => said(foldOf(page, panel).locator('[aria-pressed="true"]'));
        expect(await picked("Following")).toBe("In progress 6");
        expect(await picked("Sentinel")).toBe("Failed to file 2");
        expect(await foldOf(page, "Following").getByText(/overdue by/).evaluate((element) => element.className)).toContain("text-status-warn");

        for (const [panel, all] of [["Triage", 6], ["Following", 6], ["Reviewer", 8]] as const) {
          expect(await rowsOf(page, panel).count(), panel).toBe(5);
          await foldOf(page, panel).getByRole("button", { name: `Show all ${all}` }).tap();
          expect(await rowsOf(page, panel).count(), panel).toBe(all);
        }
      });
    });

    it("lose no field of the wide screen's rows, in the folds or in their sheets", async () => {
      const context = await phone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const panel of PANELS) {
          await headOf(page, panel).waitFor();
          await unfold(page, panel);
        }
        const holds = (text: string, words: readonly string[], what: string): void => expect(words.filter((word) => !text.includes(word)), what).toEqual([]);
        const row = (panel: Panel, name: RegExp): Locator => foldOf(page, panel).getByRole("button", { name }).first();
        const chip = (panel: Panel, name: RegExp): Promise<void> => foldOf(page, panel).getByRole("group").getByRole("button", { name }).tap();

        holds(await said(foldOf(page, "Triage")), ["2 staffing, next", "3 routing", "9 intake", "1 oversize", "4 rescue", "19 waiting in the intake", "3 untriaged", "tria", "17 writes in the last hour", "20 mutations is the cap", "split into #4141, #4142, #4143", "gave up"], "triage");
        holds(await said(foldOf(page, "Following")), ["read "], "following");
        holds(await sheetWords(page, row("Following", /^#4098/)), ["#4098", "#7098", "Mode act", "Round 1", "Check-ins 1/4", "+6 h", "Open ticket #4098", "Open PR #7098"], "a watch");
        await chip("Following", /^Finished/);
        await foldOf(page, "Following").getByRole("button", { name: "Show all 9" }).tap();
        holds(await sheetWords(page, row("Following", /^#4081/)), ["Verdict verified", "observe mode records the verdict and writes nothing.", "observe mode: would have been revert"], "a judged watch");
        await chip("Following", /^Would have acted/);
        holds(await sheetWords(page, row("Following", /^#4092/)), ["Would have been ticket", "the widths reset on the smallest breakpoint", "at +6 h check-in"], "an action held back");
        await chip("Following", /^Not verifiable/);
        holds(await sheetWords(page, row("Following", /^The sort order/)), ["The sort order survives a reload", "needs a signed-in session", "#4093"], "a criterion");

        holds(await said(foldOf(page, "Sentinel")), ["50 of 50 filed today", "cap reached, alert sent"], "sentinel");
        const failed = await sheetWords(page, row("Sentinel", /^Payment webhook/));
        holds(failed, ["Failed to file", "52 events · 11 users", "3 attempts to file", "updated", "Open error report"], "a failed issue");
        await chip("Sentinel", /^Filed/);
        await row("Sentinel", /^Login redirect/).tap();
        await still(page);
        holds(await said(sheetOf(page)), ["regressed after #3977 (recurrence 2)", "Open ticket #4125"], "a filed issue");
        expect(await sheetOf(page).getByRole("link", { name: "Open error report" }).getAttribute("href")).toBe("https://sentry.example.org/issues/9120");
        // The ticket lies over the sheet, and Back returns to it.
        await sheetOf(page).getByRole("link", { name: "Open ticket #4125" }).tap();
        await page.locator("[data-panel-sheet]").waitFor();
        await page.goBack();
        await page.locator("[data-panel-sheet]").waitFor({ state: "detached" });
        await page.goBack();
        await sheetOf(page).waitFor({ state: "detached" });
        await chip("Sentinel", /^Would have filed/);
        holds(await sheetWords(page, row("Sentinel", /^would have filed: Production error: the export/)), ["Export worker killed: out of memory", "would have filed: Production error: the export worker runs out of memory on large workspaces"], "a draft held back");

        holds(await said(foldOf(page, "Reviewer")), ["Comment mode: reviews are posted to the pull request", "6 of 25 reviews today (UTC)"], "reviewer");
        await foldOf(page, "Reviewer").getByRole("button", { name: "Show all 8" }).tap();
        holds(await sheetWords(page, row("Reviewer", /^Move the billing/)), ["#7115", "State failed", "Head 0", "3 attempts", "claude/claude-opus-5-5", "answered: 2 findings", "no answer: runner timed out after 900s", "updated", "Open PR #7115"], "a failed review");
        holds(await sheetWords(page, row("Reviewer", /^Cache the workspace/)), ["3 inline · 1 outside the diff · review 880412"], "a posted review");
        holds(await sheetWords(page, row("Reviewer", /^Bump the lockfile/)), ["Why skipped lockfile-only diff"], "a skipped review");
      } finally {
        await context.close();
      }
    });

    it("open by themselves when their read failed and say why, and stay absent without their agent", async () => {
      const context = await phone();
      try {
        await context.addInitScript(() => {
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const answered = await inner(input, init);
            if (pathname.endsWith("/sentinel")) return Response.json({ rostered: true, rules: null, issues: null, problem: "the store is locked" });
            if (pathname.endsWith("/reviewer")) return Response.json({ rostered: false, rules: null, pulls: null, problem: null });
            if (!pathname.endsWith("/loops")) return answered;
            const data = (await answered.json()) as { frontier: object };
            return Response.json({ ...data, frontier: { ...data.frontier, view: null, problem: "the tracker timed out" }, following: { readAt: new Date().toISOString(), view: null, problem: "the watch store is torn" } });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const [panel, why] of [["Triage", "the tracker timed out"], ["Following", "the watch store is torn"], ["Sentinel", "the store is locked"]] as const) {
          await foldOf(page, panel).getByText(why).waitFor();
          expect(await headOf(page, panel).getAttribute("aria-expanded"), panel).toBe("true");
        }
        await settled(page, SCREENS[0].width);
        expect(await faultsOf(page, "failed reads")).toEqual([]);
        expect(await foldOf(page, "Reviewer").count()).toBe(0);
        // Closed by the operator, it stays closed and still says so.
        await headOf(page, "Following").tap();
        expect(await said(headOf(page, "Following"))).toContain("Could not be read");
      } finally {
        await context.close();
      }
    });

    it("start on a group past the edge in view, and keep it when a poll brings a failure", async () => {
      const context = await phone();
      try {
        await context.addInitScript(() => {
          // The panel's poll comes once a minute; here, twice a second.
          const { setTimeout: later, setInterval: every } = window;
          const soon = (ms?: number): number | undefined => (ms === 60_000 ? 500 : ms);
          window.setTimeout = ((run: () => void, ms?: number, ...rest: []) => later(run, soon(ms), ...rest)) as typeof window.setTimeout;
          window.setInterval = ((run: () => void, ms?: number, ...rest: []) => every(run, soon(ms), ...rest)) as typeof window.setInterval;
          let inner = window.fetch;
          const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
            const answered = await inner(input, init);
            if (!pathname.endsWith("/sentinel")) return answered;
            const data = (await answered.json()) as { issues: { issues: { state: string }[] } };
            // None until the test says so.
            const failing = (window as Window & { __failing?: boolean }).__failing === true;
            const issues = data.issues.issues.filter(({ state }) => state === "observed" || (failing && state === "failed"));
            return Response.json({ ...data, issues: { ...data.issues, issues } });
          };
          Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        await headOf(page, "Sentinel").tap();
        const picked = foldOf(page, "Sentinel").locator('[aria-pressed="true"]');
        expect(await said(picked)).toBe("Observed 3");
        await expect.poll(async () => { const { x, width } = await boxOf(picked); return x >= -1 && x + width <= SCREENS[0].width + 1; }, { timeout: RENDER_TIMEOUT_MS }).toBe(true);
        await page.evaluate(() => void ((window as Window & { __failing?: boolean }).__failing = true));
        await foldOf(page, "Sentinel").getByRole("button", { name: /^Failed to file 2$/ }).waitFor();
        expect(await said(picked)).toBe("Observed 3");
      } finally {
        await context.close();
      }
    });

    it("stay four open cards on a wide screen", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`);
        for (const panel of PANELS) await page.locator("[data-page-body] [data-slot=card-title]").getByText(panel, { exact: true }).waitFor();
        for (const text of ["not verifiable live", "Observed (over the bar, not drafted yet)", "runner timed out after 900s"]) await page.getByText(text).first().waitFor();
        expect(await page.locator("[data-support-fold]").count()).toBe(0);
      } finally {
        await context.close();
      }
    });
  });

  describe("the sheets", () => {
    describe("agents being set up, and older models (#999)", () => {
      const AGENTS = ofProject("/");
      const LONG = "the correctness reviewer needs a token that this host does not have yet";
      const pr = (number: number, more: object) => ({ url: `https://github.com/acme/kitchen-sink/pull/${number}`, branch: "ralph-roster/add", state: "open", checks: "passing", mergeable: true, ...more });
      const labels = { key: "labels", label: "claim labels exist", state: "fail", effect: "blocks", reason: LONG };
      /** One for each next step a new agent can have. */
      const PENDING = [
        { name: "kip", role: "coder", status: "pending-merge", pr: pr(31, {}), readiness: [labels] },
        { name: "nova", role: "ci-doctor", status: "pending-merge", pr: pr(32, { checks: "failing", mergeable: false }), readiness: [] },
        { name: "juno", role: null, status: "pending-merge", pr: null, readiness: [] },
        { name: "pax", role: "reviewer", status: "pending-merge", pr: pr(33, { state: "merged" }), readiness: [] },
        { name: "vela", role: "pr-medic", status: "ready", pr: pr(34, { state: "merged" }), readiness: [{ ...labels, state: "pass" }] },
      ].map((agent) => ({ worktree: `/work/${agent.name}`, ...agent }));
      const outdated = (block: string, more: object = {}) => ({
        project: SHOWCASE_ID,
        block,
        policy: "ask",
        skip: [],
        snoozedUntil: null,
        malformed: false,
        outdated: [{ stage: "orchestrator", model: "claude-opus-5-1", latest: "claude-opus-5-6" }, { stage: "implement", model: "claude-opus-5-1", latest: "claude-opus-5-6" }],
        ask: true,
        ...more,
      });
      const OLDER = [outdated("ada"), outdated("bo"), outdated("cleo", { policy: "pinned", ask: false })];

      interface Setup {
        pending?: readonly object[];
        older?: readonly object[];
      }
      type Asked = Window & { __asked: { path: string; body: unknown }[]; __hold?: Promise<void>; __release?: () => void; __list: (pending: readonly object[]) => void };

      /** The two reads answered here, since the demo has neither state, and the writes about them noted and answered. */
      async function withSetup({ pending = PENDING, older = OLDER }: Setup, use: (page: Page) => Promise<void>, context?: BrowserContext): Promise<void> {
        const own = context ?? (await phone());
        try {
          await own.addInitScript(
            ({ pending, older }) => {
              const asked: Asked["__asked"] = [];
              (window as unknown as Asked).__asked = asked;
              let listed = pending as { name: string }[];
              let behind = older as { block: string }[];
              (window as unknown as Asked).__list = (next) => void (listed = next as { name: string }[]);
              let inner = window.fetch;
              const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
                if (init?.method === "POST" && pathname.endsWith("/agents")) return Response.json({ name: "kip", outcome: "refused", worktree: null, pr: null, setup: null, why: "origin still has a branch of that name" });
                if (init?.method === "POST" && /\/(agents\/(merge|start|setup|roster-pr|delete|labels)|lineup\/updates\/answer)$/.test(pathname)) {
                  const body = JSON.parse(String(init.body)) as { name: string; block: string; answer: string };
                  asked.push({ path: pathname.replace(/^.*?\/(agents|lineup)\//, "$1/"), body });
                  const { name } = body;
                  if (pathname.endsWith("/merge")) return Response.json({ name, outcome: "refused", pr: null, why: "a check went red" });
                  if (pathname.endsWith("/start")) return Response.json({ loop: name, outcome: "started", why: "", detail: "" });
                  if (pathname.endsWith("/setup")) {
                    await (window as unknown as Asked).__hold;
                    const step = { name: "install", command: "bun install", state: "failed", durationMs: 1200, exitCode: 1, output: "no space left on device", truncated: false, limitMs: 60000, error: null };
                    return Response.json({ name, worktree: `/work/${name}`, outcome: "failed", why: "install failed", setup: { ranAt: new Date().toISOString(), steps: [step] } });
                  }
                  if (pathname.endsWith("/delete")) {
                    listed = listed.filter((agent) => agent.name !== name);
                    return Response.json({ name, worktree: null, outcome: "deleted", pr: null, closedPr: "closed", branchLeft: false, why: "The worktree is gone." });
                  }
                  if (pathname.endsWith("/answer")) {
                    behind = behind.filter((agent) => agent.block !== body.block);
                    const change = { project: null, block: body.block, stage: "orchestrator", from: "claude-opus-5-1", to: "claude-opus-5-6" };
                    return Response.json({ root: "/", project: "kitchen-sink", block: body.block, answer: body.answer, changes: [change], agent: null });
                  }
                }
                const answered = await inner(input, init);
                if (init?.method !== undefined && init.method !== "GET") return answered;
                if (/\/api\/p\/[^/]+\/agents$/.test(pathname)) return Response.json({ ...((await answered.json()) as object), pending: listed });
                if (pathname.endsWith("/lineup/updates")) return Response.json({ ...((await answered.json()) as object), agents: behind });
                return answered;
              };
              Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
            },
            { pending, older },
          );
          const page = await own.newPage();
          await openPage(page);
          await use(page);
        } finally {
          await own.close();
        }
      }

      async function openPage(page: Page): Promise<void> {
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${AGENTS}`, { timeout: RENDER_TIMEOUT_MS });
        expect(await rendered(page)).toBe(true);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      }

      const asked = (page: Page) => page.evaluate(() => (window as unknown as Asked).__asked);
      const setting = (page: Page): Locator => page.getByRole("region", { name: /^Setting up/ });
      const sheet = (page: Page): Locator => page.locator("[data-detail-sheet]");
      const dialog = (page: Page): Locator => page.locator('[data-slot="dialog-content"]');
      const button = (scope: Locator, name: string | RegExp): Locator => scope.getByRole("button", { name, exact: true });
      const openRow = async (page: Page, name: string): Promise<void> => {
        await page.locator(`[data-record="setting-up:${name}"]`).evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
        await page.locator(`[data-record="setting-up:${name}"]`).tap();
        await sheet(page).getByRole("heading", { name, exact: true }).waitFor();
        await still(page);
      };
      const more = async (page: Page, item: string): Promise<void> => {
        await button(sheet(page), "More").tap();
        await page.getByRole("menuitem", { name: item, exact: true }).tap();
      };
      /** What the audit finds on both screens, and what a keyboard would leave out of reach. */
      async function faults(page: Page, what: string, save: string | null): Promise<string[]> {
        const found: string[] = [];
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          for (const { rule, element, detail } of await page.evaluate(auditPage)) found.push(`${what} at ${screen.width}px: ${rule}: ${element} (${detail})`);
        }
        if (save !== null) {
          await page.setViewportSize({ width: 390, height: 500 });
          await settled(page, 390);
          await still(page);
          found.push(...(await page.evaluate(outOfReach, save)).problems.map((problem) => `${what} at 390 by 500px: ${problem}`));
        }
        await page.setViewportSize(SCREENS[0]);
        await settled(page, SCREENS[0].width);
        return found;
      }

      it("lists each agent with its next step after Needs you, and its sheet has that step in the foot", async () => {
        await withSetup({}, async (page) => {
          // The rows come with a chunk of their own, and reading them all does not wait for one.
          await setting(page).locator("[data-record]").first().waitFor();
          const rows = await setting(page).locator("[data-record]").allInnerTexts();
          expect(rows.map((text) => text.replace(/\s+/g, " ").trim())).toEqual([
            "kip coder Merge PR #31, checks passed",
            "nova ci-doctor Open PR #32, checks failing, has conflicts",
            "juno role unknown Choose its role, then open the roster PR again",
            "pax reviewer PR #33 merged, waiting for the base branch",
            "vela pr-medic Start it",
          ]);
          const top = async (name: RegExp): Promise<number> => (await boxOf(page.getByRole("region", { name }))).y;
          expect(await top(/^Needs you/)).toBeLessThan(await top(/^Setting up/));
          expect(await top(/^Setting up/)).toBeLessThan(await top(/^Running/));

          const problems = await faults(page, "the page", null);
          for (const [name, step] of [["kip", "Merge PR #31…"], ["nova", "Open PR #32"], ["juno", "Open roster PR again"], ["pax", "Refresh"], ["vela", "Start vela"]] as const) {
            await openRow(page, name);
            const main = sheet(page).locator("[data-sheet-foot]").locator("button, a").filter({ hasText: step });
            expect((await boxOf(main)).height, name).toBeGreaterThanOrEqual(44);
            problems.push(...(await faults(page, name, null)));
            await page.goBack();
            await sheet(page).waitFor({ state: "detached" });
          }
          expect(problems, problems.join("\n")).toEqual([]);
        });
      });

      it("asks before it merges, says why a merge was refused, and shows what a setup run printed", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "kip");
          expect(await sheet(page).getByRole("link", { name: /^PR #31/ }).getAttribute("href")).toBe("https://github.com/acme/kitchen-sink/pull/31");
          await button(sheet(page), "Merge PR #31…").tap();
          await sheet(page).getByRole("heading", { name: "Merge PR #31?" }).waitFor();
          expect(await faults(page, "the merge question", "^Merge into the base branch$")).toEqual([]);
          // Back takes the question away, and nothing was sent.
          await page.goBack();
          await sheet(page).getByRole("heading", { name: "kip", exact: true }).waitFor();
          expect(await asked(page)).toEqual([]);
          await button(sheet(page), "Merge PR #31…").tap();
          await button(sheet(page), "Merge into the base branch").tap();
          await sheet(page).getByText("a check went red").waitFor();
          expect(await asked(page)).toEqual([{ path: "agents/merge", body: { name: "kip", confirm: true } }]);

          await more(page, "Rerun setup");
          await sheet(page).getByRole("list", { name: "Setup steps" }).getByText("install", { exact: true }).waitFor();
          await sheet(page).getByText("Output", { exact: true }).tap();
          await sheet(page).getByText("no space left on device").waitFor();
          expect(await faults(page, "a failed setup", null)).toEqual([]);
          await button(sheet(page), "More").tap();
          await page.getByRole("menuitem", { name: "Retry labels" }).waitFor();
        });
      });

      it("says what Cancel removes, and keeps its answer in the sheet once the agent is gone", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "vela");
          await more(page, "Retire vela…");
          await sheet(page).getByText("open a PR taking it off the roster").waitFor();
          expect(await sheet(page).getByRole("checkbox").count()).toBe(0);
          await button(sheet(page), "Keep").tap();
          await sheet(page).getByRole("heading", { name: "vela", exact: true }).waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });

          await openRow(page, "kip");
          await more(page, "Cancel kip…");
          for (const line of ["remove its worktree", "close PR #31 and delete its branch"]) await sheet(page).getByText(line, { exact: true }).waitFor();
          await sheet(page).getByRole("checkbox").tap();
          expect(await faults(page, "the cancel question", "^Cancel kip$")).toEqual([]);
          await button(sheet(page), "Cancel kip").tap();
          await sheet(page).getByText("Cancelled kip", { exact: true }).waitFor();
          await sheet(page).getByText("This is no longer in the list.", { exact: false }).waitFor();
          expect(await asked(page)).toEqual([{ path: "agents/delete", body: { name: "kip", confirm: true, deleteLabels: true } }]);
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          expect(await setting(page).locator("[data-record]").count()).toBe(4);
        });
      });

      it("starts an agent from its sheet, which closes, and opens the setup dialog over it", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "vela");
          await button(sheet(page), "Open setup").tap();
          await dialog(page).getByRole("heading", { name: "Setting up vela" }).waitFor();
          await still(page);
          expect(await faults(page, "the setup dialog", "^Start vela$")).toEqual([]);
          await button(dialog(page), "Close").tap();
          await dialog(page).waitFor({ state: "detached" });
          await button(sheet(page), "Start vela").tap();
          await sheet(page).waitFor({ state: "detached" });
          await page.getByText("Started vela", { exact: true }).waitFor();
        });
      });

      it("fits Add agent on one screen, with no keyboard until a field is tapped", async () => {
        await withSetup({}, async (page) => {
          await page.getByRole("button", { name: "Add agent" }).tap();
          await dialog(page).waitFor();
          await still(page);
          expect(await page.evaluate(() => document.activeElement?.getAttribute("data-slot"))).toBe("dialog-content");
          const roles = dialog(page).getByRole("group", { name: "New agent role" }).getByRole("button");
          expect(await roles.count()).toBe(8);
          const create = button(dialog(page), "Create agent");
          const scroller = await boxOf(dialog(page).locator("form").locator(".."));
          for (const part of [page.locator("#new-agent-name"), ...(await roles.all())]) {
            const { y, height } = await boxOf(part);
            expect(y).toBeGreaterThanOrEqual(scroller.y);
            expect(y + height).toBeLessThanOrEqual(scroller.y + scroller.height);
          }
          const foot = await boxOf(create);
          expect(foot.y).toBeGreaterThanOrEqual(scroller.y + scroller.height);
          expect(foot.y + foot.height).toBeLessThanOrEqual(SCREENS[0].height);

          // A role is one line until it is picked.
          const reviewer = roles.filter({ hasText: "reviewer" });
          const { height: line } = await boxOf(reviewer);
          expect(line).toBeLessThanOrEqual(46);
          await reviewer.tap();
          expect((await boxOf(reviewer)).height).toBeGreaterThan(line);
          await reviewer.getByText(/advisory summary comment/).waitFor();

          expect(await dialog(page).getByText(/Taken:/).count()).toBe(0);
          await page.locator("#new-agent-name").fill("ada");
          await dialog(page).getByText(/^ada is taken\. Taken: ada, /).waitFor();
          expect(await create.isDisabled()).toBe(true);
          await page.locator("#new-agent-name").fill("zed");
          expect(await dialog(page).getByText(/Taken:/).count()).toBe(0);

          const makes = dialog(page).getByRole("button", { name: /^Create agent will make/ });
          expect(await makes.getAttribute("aria-expanded")).toBe("false");
          await makes.tap();
          await dialog(page).getByText("zed-wip, zed-blocked, zed-done").waitFor();
          expect(await faults(page, "add agent, all of it open", "^Create agent$")).toEqual([]);
        });
      });

      it("counts the agents on an older model on a closed fold, and answers from it", async () => {
        await withSetup({ pending: [] }, async (page) => {
          expect(await setting(page).count()).toBe(0);
          const fold = page.getByRole("button", { name: /^Model updates/ });
          await fold.waitFor();
          expect(await fold.getAttribute("aria-expanded")).toBe("false");
          expect(await fold.innerText()).toMatch(/3 agents run an older model, 1 not asking$/);
          expect((await boxOf(fold)).y).toBeGreaterThan((await boxOf(page.getByRole("button", { name: "Add agent" }))).y);
          expect((await boxOf(fold)).y).toBeLessThan((await boxOf(page.getByText("Triage", { exact: true }).last())).y);
          await fold.tap();
          const list = page.getByRole("list", { name: "Agents on an older model" });
          await list.waitFor();
          expect(await faults(page, "the fold", null)).toEqual([]);
          await list.getByRole("button", { name: "Update", exact: true }).first().tap();
          await page.getByRole("list", { name: "Waiting for the next start" }).getByText(/^ada: moved 1 stage/).waitFor();
          // Its row stays until the list is read again, and the next tap is for the one after it.
          await expect.poll(() => fold.innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/2 agents run an older model, 1 not asking$/);
          await page.getByRole("button", { name: "Update", exact: true }).first().tap();
          // Everybody moved or stays by choice: the count is down to the pinned one.
          await expect.poll(() => fold.innerText(), { timeout: RENDER_TIMEOUT_MS }).toMatch(/1 agent runs an older model, not asking$/);
          expect((await asked(page)).map(({ body }) => body)).toEqual([{ block: "ada", answer: "update" }, { block: "bo", answer: "update" }]);
        });
      });

      it("says on the row that a command failed until its sheet was opened, then the next step again", async () => {
        await withSetup({}, async (page) => {
          const row = page.locator('[data-record="setting-up:kip"]');
          await page.evaluate(() => {
            const steered = window as unknown as Asked;
            steered.__hold = new Promise((resolve) => (steered.__release = resolve));
          });
          await openRow(page, "kip");
          await more(page, "Rerun setup");
          await sheet(page).getByText("Working…").waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          await row.getByText("Command sent, waiting for its answer").waitFor();
          await page.evaluate(() => (window as unknown as Asked).__release!());
          await row.getByText("Command failed, open to see why").waitFor();
          await openRow(page, "kip");
          await sheet(page).getByRole("list", { name: "Setup steps" }).waitFor();
          await button(sheet(page), "Close").tap();
          await sheet(page).waitFor({ state: "detached" });
          await row.getByText("Merge PR #31, checks passed").waitFor();
        });
      });

      it("takes the merge question away when the checks turn red under it", async () => {
        await withSetup({}, async (page) => {
          await openRow(page, "kip");
          await button(sheet(page), "Merge PR #31…").tap();
          await button(sheet(page), "Merge into the base branch").waitFor();
          const red = PENDING.map((agent) => (agent.name === "kip" ? { ...agent, pr: pr(31, { checks: "failing" }) } : agent));
          await page.evaluate((next) => (window as unknown as Asked).__list(next), red);
          await sheet(page).getByRole("heading", { name: "kip", exact: true }).waitFor();
          await sheet(page).locator("[data-sheet-foot]").getByRole("link", { name: "Open PR #31" }).waitFor();
          expect(await asked(page)).toEqual([]);
        });
      });

      it("shows why Create was refused above a keyboard, with every role in reach", async () => {
        await withSetup({}, async (page) => {
          await page.getByRole("button", { name: "Add agent" }).tap();
          await dialog(page).waitFor();
          await page.setViewportSize({ width: 390, height: 500 });
          await settled(page, 390);
          await still(page);
          const inView = async (part: Locator): Promise<void> => {
            const { y, height } = await boxOf(part);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(y + height).toBeLessThanOrEqual(500);
          };
          for (const role of await dialog(page).getByRole("group", { name: "New agent role" }).getByRole("button").all()) {
            await role.tap();
            expect(await role.getAttribute("aria-pressed")).toBe("true");
          }
          await button(dialog(page), "Create agent").tap();
          const why = dialog(page).getByText("origin still has a branch of that name");
          await why.waitFor();
          await settled(page, 390);
          await inView(why);
          await inView(button(dialog(page), "Create agent"));
        });
      });

      it("shows the agents while the code that adds one is still on its way", async () => {
        const context = await phone();
        let held = 0;
        await context.route(/\/agents-[^/]+\.js$/, () => void held++);
        await withSetup(
          {},
          async (page) => {
            await page.getByRole("region", { name: /^Needs you/ }).waitFor();
            await page.getByRole("region", { name: /^Running/ }).waitFor();
            await expect.poll(() => held, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(0);
            expect(await setting(page).count()).toBe(0);
          },
          context,
        );
      });

      it("has no fold and no group when there is nothing to say", async () => {
        await withSetup({ pending: [], older: [] }, async (page) => {
          await page.getByRole("region", { name: /^Needs you/ }).waitFor();
          expect(await setting(page).count()).toBe(0);
          expect(await page.getByText("Model updates", { exact: true }).count()).toBe(0);
        });
      });

      it("keeps the cards, the panel and the dialog on a wide screen, and the dialog when the screen turns", async () => {
        const wide = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
        await withSetup(
          {},
          async (page) => {
            const cards = page.locator('[aria-label="Agents being set up"]');
            await cards.waitFor();
            expect(await setting(page).count()).toBe(0);
            for (const name of ["Merge PR #31…", "Start vela", "Refresh"]) await button(cards, name).waitFor();
            await page.locator('[data-slot="card-title"]').getByText("Model updates", { exact: true }).waitFor();
            await page.getByRole("button", { name: "Add agent" }).click();
            await dialog(page).getByText(/Taken: /).waitFor();
            expect(await page.evaluate(() => document.activeElement?.id)).toBe("new-agent-name");
            await dialog(page).getByText("Create agent will make", { exact: true }).waitFor();
            await dialog(page).getByText(/^reviews open pull requests/).waitFor();
            await page.locator("#new-agent-name").fill("zed");
            await page.setViewportSize(SCREENS[0]);
            // By its id: what is behind an open dialog has no role.
            await page.locator("#agents-setting-up").waitFor({ state: "attached" });
            expect(await page.locator("#new-agent-name").inputValue()).toBe("zed");
          },
          wide,
        );
      });
    });
  });
});
