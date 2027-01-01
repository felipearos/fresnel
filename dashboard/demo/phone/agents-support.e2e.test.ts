// @vitest-environment node
/**
 * The phone tests of the support agents on a project's Agents page and of the page's sheets, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `agents.screen.ts`.
 * In a file of its own for the time it takes: one file is one worker's, and CI ends with its longest.
 */
import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { SHOWCASE_ID } from "../page-context";
import { auditPage } from "../phone-audit";
import { ofProject } from "./screen";
import { boxOf, browser, demo, onEachScreen, outOfReach, phone, phoneSuite, SCREENS, settled, still } from "./suite";

phoneSuite(null, () => {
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

        for (const [panel, all] of [["Triage", 6], ["Following", 6], ["Reviewer", 9]] as const) {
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
        await foldOf(page, "Reviewer").getByRole("button", { name: "Show all 9" }).tap();
        holds(await sheetWords(page, row("Reviewer", /^Move the billing/)), ["#7115", "State failed", "Head 0", "3 attempts", "claude/claude-opus-5-5", "answered: 2 findings", "no answer: runner timed out after 900s", "updated", "Open PR #7115"], "a failed review");
        holds(await sheetWords(page, row("Reviewer", /^Cache the workspace/)), ["3 inline · 1 outside the diff · review 880412"], "a posted review");
        holds(await sheetWords(page, row("Reviewer", /^Bump the lockfile/)), ["Why skipped lockfile-only diff"], "a skipped review");
        holds(await sheetWords(page, row("Reviewer", /^Cover the audit log/)), ["Why skipped a tests-only diff"], "a tests-only pull request");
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
          // In the list: the strip across the page has an Update of its own.
          await list.getByRole("button", { name: "Update", exact: true }).first().tap();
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
