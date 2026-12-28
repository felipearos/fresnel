// @vitest-environment node
/**
 * The phone tests of a project's Agents page, in the built demo.
 * The support agents and the sheets are in `agents-support.e2e.test.ts`.
 * `suite.ts` says how the phone suite works; what is measured is in `agents.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { auditPage, GUTTER } from "../phone-audit";
import { SHOWCASE_ROSTER } from "../showcase";
import SCREEN from "./agents.screen";
import { ofProject } from "./screen";
import { boxOf, browser, demo, onCommandsAt, onEachScreen, phone, phoneSuite, SCREENS, settled, still } from "./suite";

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
});
