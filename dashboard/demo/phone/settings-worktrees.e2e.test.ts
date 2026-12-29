// @vitest-environment node
/**
 * The phone tests of a project's Worktrees settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-worktrees.screen.ts`.
 */
import type { Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { barOf, ofProject } from "./screen";
import SCREEN from "./settings-worktrees.screen";
import { boxOf, browser, demo, fieldsOf, open, phoneSuite, SCREENS, settled, still, stillPhone } from "./suite";

phoneSuite(SCREEN, () => {
  describe("a project's Worktrees settings (#1042)", () => {
    const WORKTREES = ofProject("/settings/worktrees");
    const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
    const saveBar = (page: Page): Locator => page.locator("[data-save-bar]");
    const cleanUp = (page: Page): Locator => page.getByRole("region", { name: "Clean up worktrees" }).getByRole("button");
    const folderRow = (page: Page): Locator => page.locator("[data-setting-row]").filter({ hasText: "Agent worktrees folder" });
    const stepRows = (page: Page): Locator => page.getByRole("list", { name: "Setup steps" }).getByRole("button");
    const stepRow = (page: Page, name: string): Locator => stepRows(page).filter({ hasText: name });
    const fold = (page: Page): Locator => page.getByRole("button", { name: /^Worktrees on this machine/ });
    const worktreeRows = (page: Page): Locator => page.locator('[data-record^="settings-worktree:worktree"]');
    const button = (page: Page, name: string | RegExp): Locator => sheetOf(page).getByRole("button", { name });
    const words = async (at: Locator): Promise<string> => (await at.innerText()).replace(/\s+/g, " ").trim();
    const names = async (page: Page): Promise<string[]> => (await Promise.all((await stepRows(page).all()).map(words))).map((text) => text.split(" ")[1]!);
    const opened = async (page: Page, row: Locator): Promise<void> => {
      await row.tap();
      await sheetOf(page).waitFor();
      await still(page);
    };
    const gone = (page: Page): Promise<void> => sheetOf(page).waitFor({ state: "detached" });
    const closed = async (page: Page): Promise<void> => {
      await button(page, "Close").tap();
      await gone(page);
    };

    it("have the dead registration on the first screen, a row per step and the worktrees in one line", async () => {
      await onWorktrees(async (page) => {
        for (const screen of SCREENS) {
          await page.setViewportSize(screen);
          await settled(page, screen.width);
          expect(await words(cleanUp(page))).toBe("1 worktree folder is gone Git still has it registered");
          const [row, places] = [await boxOf(cleanUp(page)), await boxOf(barOf(page))];
          expect(row.y + row.height, `at ${screen.width}px`).toBeLessThanOrEqual(places.y);
          expect(await words(stepRow(page, "install"))).toBe("2 install (dependency install) 80 s bun install --frozen-lockfile");
          for (const step of await stepRows(page).all()) expect((await boxOf(step)).height).toBe(56);
          expect(await page.locator("[data-step-time]").innerText()).toBe("10 s left of 150 s");
          expect(await page.locator("[data-page-body] :is(input, textarea, table)").count()).toBe(0);
          expect(await worktreeRows(page).count()).toBe(0);
        }
      });
    });

    it("ask before cleaning up, and report what was pruned and skipped in the sheet", async () => {
      await onWorktrees(async (page) => {
        await opened(page, cleanUp(page));
        expect(await words(sheetOf(page))).toMatch(/\/rulo-loop .*git worktree add refuse that path/);
        const ask = await boxOf(button(page, "Clean up"));
        await button(page, "Clean up").tap();
        // The second of a double tap lands on Cancel.
        await button(page, "Prune 1 registration").waitFor();
        await page.touchscreen.tap(ask.x + ask.width / 2, ask.y + ask.height / 2);
        await button(page, "Clean up").waitFor();
        expect(await sent(page)).toEqual([]);

        await button(page, "Clean up").tap();
        await button(page, "Prune 1 registration").tap();
        await sheetOf(page).getByText("Pruned 1 registration, skipped 1", { exact: true }).waitFor();
        const report = await words(sheetOf(page));
        expect(report).toMatch(/Pruned: \S+\/rulo-loop Skipped: \S+\/remo-loop .*locked/);
        expect(await sent(page)).toEqual([{ path: "cleanup", body: { paths: [expect.stringMatching(/\/rulo-loop$/)], confirm: true } }]);
        // Nothing is left to clean up, and the row says what was done.
        await button(page, "Clean up").waitFor({ state: "detached" });
        await closed(page);
        expect(await words(cleanUp(page))).toBe("Pruned 1 registration, skipped 1");
      }, "takes");
    });

    it("keep a refused clean-up in its sheet", async () => {
      await onWorktrees(async (page) => {
        await opened(page, cleanUp(page));
        await button(page, "Clean up").tap();
        await button(page, "Prune 1 registration").tap();
        await sheetOf(page).getByText("The request failed").waitFor();
        await button(page, "Clean up").waitFor();
      });
    });

    it("say while a folder is typed whether it can be used, and keep a refusal in the sheet", async () => {
      await onWorktrees(async (page) => {
        await opened(page, folderRow(page));
        const field = sheetOf(page).getByRole("textbox", { name: "Agent worktrees folder" });
        const save = button(page, "Save");
        expect(await save.isDisabled()).toBe(true);
        await field.fill("agents");
        await sheetOf(page).getByText(/absolute path/).waitFor();
        expect(await save.isDisabled()).toBe(true);
        await field.fill("/opt/agents");
        await sheetOf(page).getByText(/^\/opt is not writable/).waitFor();
        await field.fill("/home/demo/elsewhere");
        await sheetOf(page).getByText("Writable; created on the next Add agent").waitFor();
        await save.tap();
        await sheetOf(page).getByText(/^Not saved:/).waitFor();
        expect(await field.inputValue()).toBe("/home/demo/elsewhere");
        await closed(page);
        expect(await words(folderRow(page))).toBe("Agent worktrees folder Edited Has a problem: /home/demo/elsewhere");
        // It is no part of the config's draft, so its own sheet puts it away.
        expect(await saveBar(page).count()).toBe(0);
        await opened(page, folderRow(page));
        await button(page, "Keep this folder").tap();
        await button(page, "Keep this folder").waitFor({ state: "detached" });
        expect(await sheetOf(page).getByText(/^Not saved:/).count()).toBe(0);
        await closed(page);
        expect(await words(folderRow(page))).toBe("Agent worktrees folder /home/demo/agents/kitchen-sink");
      });
    });

    it("save the folder, and go back to the default with a button of its own", async () => {
      await onWorktrees(async (page) => {
        await opened(page, folderRow(page));
        await sheetOf(page).getByRole("textbox").fill("/home/demo/elsewhere");
        await button(page, "Save").tap();
        await gone(page);
        await folderRow(page).filter({ hasText: /elsewhere$/ }).waitFor();
        await opened(page, folderRow(page));
        await button(page, "Reset to default").tap();
        await gone(page);
        await folderRow(page).filter({ hasText: /\(default\)$/ }).waitFor();
        expect((await sent(page)).map(({ body }) => body)).toEqual([{ folder: "/home/demo/elsewhere" }, { folder: null }]);
        await opened(page, folderRow(page));
        expect(await button(page, "Reset to default").count()).toBe(0);
      }, "takes");
    });

    it("leave a step's sheet open when the save of the folder before it is answered", async () => {
      await onWorktrees(async (page) => {
        await opened(page, folderRow(page));
        await sheetOf(page).getByRole("textbox").fill("/home/demo/elsewhere");
        await page.evaluate(() => {
          const at = window as Window & Held;
          at.__hold = new Promise((resolve) => (at.__release = resolve));
        });
        await button(page, "Save").tap();
        await page.waitForFunction(() => (window as Window & { __sent?: Sent[] }).__sent?.length === 1);
        await closed(page);
        await opened(page, stepRow(page, "install"));
        const heading = await sheetOf(page).getByRole("heading").innerText();
        // Until the answer the row shows what is typed, which is the same folder.
        await folderRow(page).filter({ hasText: "Edited" }).waitFor();
        await page.evaluate(() => (window as Window & Held).__release!());
        await folderRow(page).filter({ hasNotText: "Edited" }).filter({ hasText: /elsewhere$/ }).waitFor();
        await page.getByText("Saved: new worktrees go in /home/demo/elsewhere").first().waitFor();
        await still(page);
        expect(await sheetOf(page).getAttribute("data-state")).toBe("open");
        expect(await sheetOf(page).getByRole("heading").innerText()).toBe(heading);
      }, "takes");
    });

    it("take a save whose answer was lost for done once the folder is read again", async () => {
      await onWorktrees(async (page) => {
        await opened(page, folderRow(page));
        await button(page, "Reset to default").tap();
        await folderRow(page).filter({ hasText: /\(default\)$/ }).waitFor();
        await closed(page);
        expect(await words(folderRow(page))).toBe("Agent worktrees folder /home/demo/worktrees (default)");
      }, "loses the answer");
    });

    it("edit, move and remove a step from its sheet, each in the save bar", async () => {
      await onWorktrees(async (page) => {
        const saved = await names(page);
        expect(saved).toEqual(["copy-env", "install", "codegen", "seed-test-database"]);
        await opened(page, stepRow(page, "codegen"));
        await sheetOf(page).getByLabel("Command").fill("bun run codegen --all");
        await sheetOf(page).getByLabel("Time limit in seconds").fill("25");
        // Through the name of another step, and the sheet stays on this one.
        await sheetOf(page).getByLabel("Name").fill("install");
        await sheetOf(page).getByText("Another step has this name").waitFor();
        await sheetOf(page).getByLabel("Name").fill("codegen");
        expect(await sheetOf(page).getByLabel("Command").inputValue()).toBe("bun run codegen --all");
        await button(page, "Done").tap();
        await gone(page);
        expect(await words(stepRow(page, "codegen"))).toBe("3 codegen Edited 25 s bun run codegen --all");
        expect(await page.locator("[data-step-time]").innerText()).toBe("5 s left of 150 s");
        await saveBar(page).getByText("1 change").waitFor();

        await opened(page, stepRow(page, "seed-test-database"));
        await button(page, "Move up").tap();
        await sheetOf(page).getByText("Step 3 of 4").waitFor();
        await button(page, "Move up").tap();
        await sheetOf(page).getByText("Step 2 of 4").waitFor();
        await button(page, "Move down").tap();
        await sheetOf(page).getByText("Step 3 of 4").waitFor();
        expect(await sheetOf(page).getByLabel("Name").inputValue()).toBe("seed-test-database");
        await closed(page);
        expect(await names(page)).toEqual(["copy-env", "install", "seed-test-database", "codegen"]);

        await opened(page, stepRow(page, "copy-env"));
        await button(page, "Remove step").tap();
        await gone(page);
        await stepRow(page, "copy-env").waitFor({ state: "detached" });
        expect(await names(page)).toEqual(["install", "seed-test-database", "codegen"]);
        await saveBar(page).getByText("2 changes").waitFor();
      });
    });

    it("remove the step that was just moved, and no other, and leave the focus on Add step", async () => {
      await onWorktrees(async (page) => {
        expect(await names(page)).toEqual(["copy-env", "install", "codegen", "seed-test-database"]);
        await opened(page, stepRow(page, "codegen"));
        await button(page, "Move up").tap();
        await sheetOf(page).getByText("Step 2 of 4").waitFor();
        await button(page, "Remove step").tap();
        await gone(page);
        await stepRow(page, "codegen").waitFor({ state: "detached" });
        expect(await names(page)).toEqual(["copy-env", "install", "seed-test-database"]);
        await page.waitForFunction(() => document.activeElement?.matches("[data-step-add] button"));
      });
    });

    it("remove a step once its sheet is away, also after a second tap on the way out", async () => {
      await onWorktrees(async (page) => {
        await opened(page, stepRow(page, "codegen"));
        const early = await button(page, "Remove step").evaluate(async (remove: HTMLElement) => {
          const sheet = remove.closest("[data-detail-sheet]")!;
          remove.click();
          // Drawn between the two, as it is between two taps.
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          remove.click();
          let seen = false;
          while (sheet.isConnected) {
            seen ||= sheet.textContent!.includes("no longer in the list");
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          return seen;
        });
        expect(early).toBe(false);
        await stepRow(page, "codegen").waitFor({ state: "detached" });
        expect(await names(page)).toEqual(["copy-env", "install", "seed-test-database"]);
        await page.waitForFunction(() => document.activeElement?.matches("[data-step-add] button"));
      });
    });

    it("add a suggested step in two taps and a custom one by name, and lead back to what is over the limit", async () => {
      await onWorktrees(async (page) => {
        const add = page.getByRole("button", { name: /^Add step/ });
        await add.filter({ hasText: "1 suggested" }).waitFor();
        await opened(page, add);
        await button(page, "Add step copy-env-test-local").tap();
        await sheetOf(page).getByText("Added copy-env-test-local.").waitFor();
        await closed(page);
        expect(await words(stepRow(page, "copy-env-test-local"))).toMatch(/^5 copy-env-test-local New 10 s cp /);
        await saveBar(page).getByText("1 change").waitFor();

        await opened(page, add);
        await button(page, "Custom step").tap();
        await sheetOf(page).getByLabel("Name").fill("warm-cache");
        await sheetOf(page).getByLabel("Command").fill("bun run warm");
        await closed(page);
        const time = page.locator("[data-step-time]");
        expect(await time.innerText()).toBe("120 s over the 150 s limit");
        await saveBar(page).getByRole("button", { name: "Fix 1 problem" }).tap();
        await page.waitForFunction(() => document.activeElement?.hasAttribute("data-step-time"));

        // A step with a problem of its own comes first.
        await opened(page, stepRow(page, "warm-cache"));
        await sheetOf(page).getByLabel("Command").fill("");
        await closed(page);
        await saveBar(page).getByRole("button", { name: "Fix 2 problems" }).tap();
        await sheetOf(page).getByLabel("Command").waitFor();
        expect(await sheetOf(page).getByLabel("Name").inputValue()).toBe("warm-cache");
      });
    });

    it("list the worktrees behind a closed fold, strays first, eight and then all, each whole in its sheet", async () => {
      await onWorktrees(async (page) => {
        const [, all, used, idle, unowned] = /(\d+): (\d+) in use, (\d+) idle, (\d+) unowned$/.exec(await words(fold(page)))!.map(Number) as [number, number, number, number, number];
        expect(used + idle + unowned).toBe(all);
        expect(unowned).toBe(5);
        await fold(page).tap();
        await worktreeRows(page).first().waitFor();
        expect(await worktreeRows(page).count()).toBe(8);
        const said = await Promise.all((await worktreeRows(page).all()).map(words));
        expect(said.map((text) => text.split(" · ").at(-1))).toEqual([...Array(5).fill("unowned"), ...Array(3).fill("idle")]);
        expect(said[0]).toMatch(/^olaf olaf\/388-export-orders-as-csv/);
        expect(said[1]).toMatch(/^scratch-router-spike /);
        // The fold's rows widen no page.
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        await page.getByRole("button", { name: `Show all ${all}` }).tap();
        await page.waitForFunction((count) => document.querySelectorAll('[data-record^="settings-worktree:worktree"]').length === count, all);

        await opened(page, worktreeRows(page).filter({ hasText: "olaf" }).first());
        expect(await fieldsOf(page)).toEqual({
          Path: expect.stringMatching(/^\/home\/demo\/.*\/olaf-loop$/),
          Branch: "olaf/388-export-orders-as-csv",
          Loop: "olaf",
          Use: "unowned",
          Note: "unattributed",
        });
        await closed(page);
        // Nothing remembers it: closed again on the next visit.
        await page.reload({ timeout: RENDER_TIMEOUT_MS });
        await fold(page).waitFor();
        expect(await worktreeRows(page).count()).toBe(0);
      });
    });

    it("open the fold by itself to say why the worktrees could not be listed", async () => {
      await onWorktrees(async (page) => {
        await page.getByText("git worktree list exited 128").waitFor();
        expect(await fold(page).getAttribute("aria-expanded")).toBe("true");
        expect(await cleanUp(page).count()).toBe(0);
      }, "cannot list");
    });

    it("stay the table and the open fields on a desktop", async () => {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        await page.goto(`${demo!.origin}${WORKTREES}`, { timeout: RENDER_TIMEOUT_MS });
        await page.getByRole("textbox", { name: "Step 2 command" }).waitFor();
        await page.getByRole("columnheader", { name: "Worktree" }).waitFor();
        await page.getByRole("region", { name: "Clean up worktrees" }).getByRole("button", { name: "Clean up…" }).waitFor();
        await page.getByRole("button", { name: "Change", exact: true }).click();
        const field = page.getByRole("textbox", { name: "Agent worktrees folder" });
        await field.fill("/opt/agents");
        await page.getByText(/^\/opt is not writable/).waitFor();
        await page.getByRole("button", { name: "Cancel" }).click();
        await field.waitFor({ state: "detached" });
        expect(await page.locator("[data-setting-row], [data-step-add], [data-slot='fold']").count()).toBe(0);
      } finally {
        await context.close();
      }
    });

    interface Sent {
      path: string;
      body: unknown;
    }
    /** While `__hold` is set, a save of the folder is answered only after `__release`. */
    interface Held {
      __hold?: Promise<void>;
      __release?: () => void;
    }
    const sent = (page: Page): Promise<Sent[]> => page.evaluate(() => (window as Window & { __sent?: Sent[] }).__sent ?? []);

    /** Runs `check` on Worktrees, on a phone whose factory stands still. The demo refuses every write here; a host that "takes" them answers as the live one. */
    async function onWorktrees(check: (page: Page) => Promise<void>, host: "refuses" | "takes" | "loses the answer" | "cannot list" = "refuses"): Promise<void> {
      const context = await stillPhone();
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(RENDER_TIMEOUT_MS);
        if (host !== "refuses") {
          await page.addInitScript((how) => {
            const seen = window as Window & Held & { __sent?: Sent[] };
            seen.__sent = [];
            let pruned = false;
            let folder: string | null | undefined;
            // The demo puts its own `fetch` in place as it starts, so this one wraps whatever is there.
            let inner = window.fetch;
            const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
              const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
              if (init?.method === "POST" && /\/settings\/worktrees(\/cleanup)?$/.test(pathname)) {
                const body = JSON.parse(String(init.body)) as { paths: string[]; folder: string | null };
                seen.__sent!.push({ path: pathname.split("/").at(-1)!, body });
                if (pathname.endsWith("/cleanup")) {
                  pruned = true;
                  const locked = { path: "/home/demo/worktrees/remo-loop", branch: "remo/402-show-stock-left", reason: "orphaned: git holds it locked", registered: true };
                  return Response.json({ project: "", outcome: "done", pruned: body.paths.map((path) => ({ path, branch: null })), skipped: [locked], why: "" });
                }
                await seen.__hold;
                folder = body.folder;
                if (how === "loses the answer") return Response.json({ message: "the server went away" }, { status: 502 });
                return Response.json({ project: "", worktreesDir: folder ?? "/home/demo/worktrees", worktreesDefault: folder === null, defaultWorktreesDir: "/home/demo/worktrees" });
              }
              const answer = await inner(input, init);
              if (!pathname.endsWith("/settings") || !answer.ok) return answer;
              const view = (await answer.json()) as { worktrees: { reconciliation: string | null }[] | null };
              if (how === "cannot list") return Response.json({ ...view, worktrees: null, worktreesProblem: "cannot list the project's worktrees: git worktree list exited 128" });
              return Response.json({
                ...view,
                ...(pruned && { worktrees: view.worktrees!.filter(({ reconciliation }) => reconciliation !== "prunable") }),
                ...(folder !== undefined && { worktreesDir: folder ?? "/home/demo/worktrees", worktreesDefault: folder === null }),
              });
            };
            Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (next: typeof fetch) => void (inner = next) });
          }, host);
        }
        await open(page, WORKTREES);
        await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
        await stepRows(page).first().waitFor();
        await check(page);
      } finally {
        await context.close();
      }
    }
  });
});
