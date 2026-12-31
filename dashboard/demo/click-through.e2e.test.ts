// @vitest-environment node
/**
 * Every page of the demo renders in every project, in a real browser (#106).
 *
 * The demo is a static folder (`bun dashboard/demo/build.ts`) whose boot puts
 * a simulated factory behind the shell's own `/api` reads. A unit test of the
 * router proves a route answers; only a browser proves the shell, as built,
 * draws each page from those answers without an error state. So this suite
 * builds the folder, serves it from a tiny static server (any unknown path
 * gets `index.html`, as a static host's fallback does), and clicks through
 * every page of every seeded project in headless chromium.
 *
 * The demo answers `/api` inside the page (`boot.ts` assigns `window.fetch`),
 * so those calls never reach the network and Playwright cannot see them. An
 * init script turns `window.fetch` into an accessor whose setter wraps the
 * function boot assigns, and records every same-origin `/api/...` call that
 * was not answered with a 2xx: method, path, status and the body's message.
 *
 * Every wait is a bounded predicate, never a fixed sleep (AGENTS.md, house
 * rule 4). A project's failures are collected and reported together, with the
 * URL and the recorded calls, so one run shows them all.
 *
 * The projects are walked two at a time, each in a browser context of its
 * own (its own page, world and failure lists). One after another on one page
 * they took 130 of this file's 144 s, and the file was the last to finish in
 * every full run of the suite on an idle host: the whole suite took as long
 * as this file did. For the same reason every other project is walked by
 * `click-through-walk.e2e.test.ts`; `click-session.ts` is what the two share.
 *
 * The browser is Playwright's chromium, found by `e2e-chromium.ts`; with none
 * on the host the suite is skipped, except on CI: there this suite is
 * the demo's gate, so a CI host without a browser fails rather than passing
 * with no page visited.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Page } from "playwright-core";

import { RENDER_TIMEOUT_MS, rendered } from "./built-demo";
import { builtDemoInBrowser, CHROMIUM, describeCall, drain, ERROR_STATE, errorStates, openSession, origin, type Session, unansweredCalls, walkProjects } from "./click-session";
import { SHOWCASE_ID } from "./page-context";
import { DEMO_CLOCK_PATH } from "./router";
import { DEMO_PROJECT_IDS } from "./world";

/** Where boot.ts keeps the visitor's world. */
const STORAGE_KEY = "software-factory.demo";

/** At 60x, how much faster than real time the simulated clock must at least run: a floor, not the exact speed. */
const MIN_SPEEDUP = 20;

/** The page the one-at-a-time tests share, and with it one world. */
let shared: Session | null = null;

/** The demo's clock, read in the page through the demo's own fetch (`DEMO_CLOCK_PATH`). */
async function demoClock(target: Page): Promise<{ speed: number; paused: boolean; elapsedMs: number }> {
  return await target.evaluate(async (path) => {
    const response = await fetch(path);
    return (await response.json()) as { speed: number; paused: boolean; elapsedMs: number };
  }, DEMO_CLOCK_PATH);
}

/**
 * Waits until the sheet a click opened has drawn: content with text and no
 * skeleton left (a lazy chunk or a read still loading). Then returns what
 * went wrong in it: error-state text inside it, unanswered calls, network
 * failures and page errors.
 */
async function sheetProblems(session: Session, name: string): Promise<string[]> {
  const target = session.page;
  const problems: string[] = [];
  const sheet = target.locator('[data-slot="sheet-content"]');
  try {
    await target.waitForFunction(
      () => {
        const content = document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
        if (content === null || content.innerText.trim() === "") return false;
        return content.querySelector('[data-slot="skeleton"]') === null;
      },
      undefined,
      { timeout: RENDER_TIMEOUT_MS, polling: 100 },
    );
  } catch {
    problems.push(`${name}: the sheet did not finish drawing in ${RENDER_TIMEOUT_MS}ms`);
  }
  const text = (await sheet.count()) > 0 ? await sheet.first().innerText() : "";
  for (const line of text.split("\n").filter((entry) => ERROR_STATE.test(entry))) problems.push(`${name}: error state "${line.trim()}"`);
  for (const call of await unansweredCalls(target)) problems.push(`${name}: unanswered ${describeCall(call)}`);
  problems.push(...drain(session, name));
  return problems;
}

describe.runIf(CHROMIUM === null && [process.env.GITHUB_ACTIONS, process.env.BUILDKITE].some((value) => (value ?? "") !== ""))("the demo gate on CI", () => {
  it("has a chromium to click through with", () => {
    expect.fail(
      "no chromium on this CI host, so the demo click-through would be skipped: " +
        "install one with `bun x playwright-core install chromium` or point RALPH_TEST_E2E_CHROMIUM at one",
    );
  });
});

builtDemoInBrowser(() => {
  beforeAll(async () => {
    shared = await openSession();
  });

  afterAll(async () => {
    await shared?.context.close();
  });

  it("shows the demo banner and every seeded project in the rail", async () => {
    const target = shared!.page;
    // Only that it drew: what each page shows is the per-project test's to judge.
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    const banner = target.locator("[data-demo-banner]");
    await expect.poll(() => banner.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await banner.innerText()).toContain("Demo");

    const railIds = async (): Promise<string[]> =>
      await target.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Projects"] a')]
          .filter((link) => link.getAttribute("aria-label") !== "All projects")
          .map((link) => /\/p\/([^/]+)/.exec(new URL(link.href).pathname)?.[1] ?? link.innerText.trim()),
      );
    // The AC's six is a floor; the seeded world has every one of DEMO_PROJECT_IDS.
    await expect.poll(async () => (await railIds()).length, { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(6);
    const ids = await railIds();
    for (const id of DEMO_PROJECT_IDS) expect(ids, `the rail lacks ${id}`).toContain(id);
  });

  it("changes what it shows over time at 60x", async () => {
    const target = shared!.page;
    const speedSelect = "[data-demo-banner] select";
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.locator(speedSelect).isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    // The world is shared with the tests after this one: its speed goes back as it was.
    const speedBefore = await target.inputValue(speedSelect);
    try {
      await target.selectOption(speedSelect, "60");
      await expect.poll(() => target.inputValue(speedSelect), { timeout: RENDER_TIMEOUT_MS }).toBe("60");
      await expect.poll(async () => (await demoClock(target)).speed, { timeout: RENDER_TIMEOUT_MS }).toBe(60);

      // The control did something: the simulated clock runs well ahead of the real one.
      // Real time is read around each clock read, so a slow read only makes the bar higher.
      const realStart = Date.now();
      const simStart = (await demoClock(target)).elapsedMs;
      let last = { real: 0, sim: 0 };
      await expect
        .poll(
          async () => {
            const sim = (await demoClock(target)).elapsedMs - simStart;
            const real = Date.now() - realStart;
            last = { real, sim };
            return real >= 1_000 && sim >= MIN_SPEEDUP * real;
          },
          { timeout: 60_000, interval: 250, message: `the simulated clock did not run ${MIN_SPEEDUP}x faster than real time: ${JSON.stringify(last)}` },
        )
        .toBe(true);

      const before = await target.locator("#root").innerText();
      await expect.poll(() => target.locator("#root").innerText(), { timeout: 60_000, interval: 500 }).not.toBe(before);
    } finally {
      await target.selectOption(speedSelect, speedBefore);
      await expect.poll(() => target.inputValue(speedSelect), { timeout: RENDER_TIMEOUT_MS }).toBe(speedBefore);
    }
  });

  walkProjects(1);

  it("draws the lineup editor and the difficulty routing sheet, each opened by a click", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    // The first project whose roster has a coder, read through the demo's own fetch.
    const found = await target.evaluate(async (ids) => {
      for (const project of ids) {
        const response = await fetch(`/api/p/${project}/agents`);
        if (!response.ok) continue;
        const body = (await response.json()) as { roster?: { name: string; role: string }[] };
        const coder = (body.roster ?? []).find((entry) => entry.role === "coder");
        if (coder !== undefined) return { project, loop: coder.name };
      }
      return null;
    }, [...DEMO_PROJECT_IDS]);
    expect(found, "no demo project has a coder loop").not.toBeNull();
    const { project, loop } = found!;
    await target.goto(`${origin}/p/${project}/`);
    expect(await rendered(target)).toBe(true);
    drain(shared!, "before the sheets");
    const sheet = target.locator('[data-slot="sheet-content"]');
    const problems: string[] = [];

    // The lineup editor: the loop's context menu (`controls.tsx`, the "<loop> actions"
    // trigger around its agent card, and around its sidebar row: either opens the
    // same menu), whose Models item opens the "Model lineup" sheet.
    const card = target.locator(`[tabindex="0"][aria-label="${loop} actions"]`).first();
    await expect.poll(() => card.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    await card.click({ button: "right" });
    await target.getByRole("menuitem", { name: /^Models/ }).click();
    await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await sheet.innerText()).toContain("Model lineup");
    problems.push(...(await sheetProblems(shared!, `/p/${project}/ lineup editor of ${loop}`)));
    await target.keyboard.press("Escape");
    await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);

    // The difficulty routing sheet (`JavSettings`): the header's Agents menu
    // (`agents-menu.tsx`, a button named "Agents: …"), then its Difficulty routing item.
    await target.getByRole("button", { name: /^Agents:/ }).click();
    await target.getByRole("menuitem", { name: /Difficulty routing/ }).click();
    await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await sheet.innerText()).toContain("Difficulty routing");
    problems.push(...(await sheetProblems(shared!, `/p/${project}/ difficulty routing`)));
    await target.keyboard.press("Escape");
    await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);

    expect(problems).toEqual([]);
  });

  // The save below changes the shared world's models.json; the reset test after
  // this one throws that world away, so no later test reads the saved lineup.
  it("keeps a lineup edit across closing the sheet, then saves it, in the kitchen-sink project", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${SHOWCASE_ID}/`);
    expect(await rendered(target)).toBe(true);
    // A coder of the kitchen-sink roster, read through the demo's own fetch.
    const loop = await target.evaluate(async (project) => {
      const response = await fetch(`/api/p/${project}/agents`);
      if (!response.ok) return null;
      const body = (await response.json()) as { roster?: { name: string; role: string }[] };
      return (body.roster ?? []).find((entry) => entry.role === "coder")?.name ?? null;
    }, SHOWCASE_ID);
    expect(loop, `the ${SHOWCASE_ID} project has no coder loop`).not.toBeNull();
    drain(shared!, "before the lineup sheet");
    const sheet = target.locator('[data-slot="sheet-content"]');
    // The save bar: its live region holds the change count, the verdict and the saved line.
    const bar = sheet.locator('[aria-live="polite"]').first();
    // The executor, not the orchestrator: its save is "Save lineup", not "Save for next start".
    const model = sheet.getByRole("combobox", { name: "Executor model" });
    const problems: string[] = [];

    const open = async (): Promise<void> => {
      const card = target.locator(`[tabindex="0"][aria-label="${loop} actions"]`).first();
      await expect.poll(() => card.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      await card.click({ button: "right" });
      await target.getByRole("menuitem", { name: /^Models/ }).click();
      await expect.poll(() => sheet.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
      // The models are asked of the harnesses first: the cell is a Select once they answered.
      await expect.poll(() => model.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    };
    const close = async (): Promise<void> => {
      await target.keyboard.press("Escape");
      await expect.poll(() => sheet.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    };

    await open();
    problems.push(...(await sheetProblems(shared!, `/p/${SHOWCASE_ID}/ lineup editor of ${loop}`)));
    const before = (await model.innerText()).trim();

    // Another model of the executor's list: the first option that is not the one shown, nor "Other id…".
    await model.click();
    const options = target.getByRole("option");
    await expect.poll(() => options.count(), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThan(1);
    const texts = await options.allInnerTexts();
    const pick = texts.findIndex((text) => text.trim() !== "Other id…" && !text.includes(before));
    expect(pick, `no other executor model to pick than ${before}: ${texts.join(" | ")}`).toBeGreaterThanOrEqual(0);
    await options.nth(pick).click();
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).not.toBe(before);
    const chosen = (await model.innerText()).trim();

    // The bar counts the change, and the preview (after its debounce) calls the draft valid.
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("1 unsaved change");
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("Valid");

    // Closing the sheet keeps the draft: reopened, the edit and its count are still there.
    await close();
    await open();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("1 unsaved change");
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).toBe(chosen);

    // Saved, the bar says so.
    const save = sheet.getByRole("button", { name: "Save lineup" });
    await expect.poll(() => save.isEnabled(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    await save.click();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("Saved 1 change at");

    // Reopened after the save: nothing unsaved, and the cell shows the saved model.
    await close();
    await open();
    await expect.poll(() => bar.innerText(), { timeout: RENDER_TIMEOUT_MS }).toContain("No unsaved changes");
    await expect.poll(async () => (await model.innerText()).trim(), { timeout: RENDER_TIMEOUT_MS }).toBe(chosen);
    problems.push(...(await sheetProblems(shared!, `/p/${SHOWCASE_ID}/ lineup editor of ${loop}, after the save`)));
    await close();

    expect(problems).toEqual([]);
  });

  // Before the reset, like the saves above: the panel's tabs are kept in this browser.
  it("works the side panel's tabs with the keyboard alone (#627)", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/backlog`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("button", { name: "Toggle side panel" }).click();
    const panel = target.getByRole("complementary", { name: "Side panel" });
    const tabs = panel.getByRole("tab");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(2);
    /** What has focus, the selected tab, and the tab that names the panel's body. */
    const at = () =>
      target.evaluate(() => {
        const aside = document.querySelector('aside[aria-label="Side panel"]')!;
        const selected = aside.querySelector('[role="tab"][aria-selected="true"]');
        const body = aside.querySelector('[role="tabpanel"]');
        return {
          focus: (document.activeElement?.getAttribute("title") ?? document.activeElement?.textContent ?? "").trim(),
          selected: selected?.getAttribute("title") ?? null,
          labelled: body !== null && selected !== null && body.getAttribute("aria-labelledby") === selected.id,
        };
      });
    const titles = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute("title") ?? ""));
    const on = (title: string | undefined) => ({ focus: title, selected: title, labelled: true });

    // One Tab press, from the control before the strip, reaches the active tab; one more, its close button.
    await target.getByRole("separator").focus();
    await target.keyboard.press("Tab");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[1]));
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("End");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[1]));

    await target.keyboard.press("Delete");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual(on(titles[0]));
    await target.keyboard.press("Tab");
    expect(await target.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(`Close ${titles[0]}`);
    // The last tab closed: focus is on the launcher's first list, and nothing is a tab panel.
    await target.keyboard.press("Enter");
    await expect.poll(() => tabs.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toEqual({ focus: titles[0], selected: null, labelled: false });
  });

  it("moves between the ticket drawer's tabs with the arrow keys (#627)", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await target.getByRole("tab", { name: "Pipeline" }).click();
    await target.locator("[data-chip] > .font-mono").first().click();
    const drawer = target.locator('[data-slot="sheet-content"]');
    const strip = drawer.getByRole("tablist", { name: "Ticket views" });
    await expect.poll(() => strip.isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    /** The focused tab's words, when it is also the selected one and names the drawer's body. */
    const at = () =>
      target.evaluate(() => {
        const focused = document.activeElement;
        const body = focused === null ? null : document.getElementById(focused.getAttribute("aria-controls") ?? "");
        const shown = focused?.getAttribute("aria-selected") === "true" && body?.getAttribute("aria-labelledby") === focused.id;
        return shown ? (focused?.textContent ?? "").trim() : null;
      });
    await strip.getByRole("tab", { name: /^Ticket/ }).focus();
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Ticket #/);
    await target.keyboard.press("ArrowRight");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toBe("Pipeline");
    await target.keyboard.press("Home");
    await expect.poll(at, { timeout: RENDER_TIMEOUT_MS }).toMatch(/^Ticket #/);
  });

  it("scrolls and unfolds a pipeline column in place, and switches rows in one click", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/`);
    expect(await rendered(target)).toBe(true);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await target.getByRole("tab", { name: "Pipeline" }).click();
    const rowOf = (id: string) => target.locator(`[data-pipeline-row="${id}"]`);
    const openRows = () =>
      target.locator("[data-pipeline-row]").evaluateAll((all) =>
        all.filter((row) => row.querySelector('button[aria-label^="Collapse "]') !== null).map((row) => row.getAttribute("data-pipeline-row")),
      );
    // The showcase has the most in flight, so it is drawn first and is the tallest row open: folding it moves the rest the most.
    const upper = SHOWCASE_ID;
    const lower = DEMO_PROJECT_IDS[0]!;
    await expect.poll(() => rowOf(lower).count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);

    await rowOf(upper).getByRole("button", { name: `Expand ${upper}` }).click();
    await expect.poll(openRows, { timeout: RENDER_TIMEOUT_MS }).toEqual([upper]);
    // The open row folds as the one below opens: the click must not be lost to the rows moving.
    await rowOf(lower).getByRole("button", { name: `Expand ${lower}` }).click();
    await expect.poll(openRows, { timeout: RENDER_TIMEOUT_MS }).toEqual([lower]);
    // Its name is under neither the page's header nor the top of the window.
    await expect.poll(() => rowOf(lower).evaluate((row) => row.getBoundingClientRect().top), { timeout: RENDER_TIMEOUT_MS }).toBeGreaterThanOrEqual(48);

    const queued = rowOf(lower).locator("td").nth(1);
    const cards = () => queued.locator("button:not([aria-controls])").count();
    const folded = await cards();
    await queued.getByRole("button", { name: /^\+\d+ more$/ }).first().click();
    const fewer = queued.getByRole("button", { name: "Show fewer" });
    await expect.poll(() => fewer.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(1);
    expect(await cards()).toBeGreaterThan(folded);
    // The column scrolls, and the button that folds the list stays inside what it shows.
    const scrolled = await fewer.evaluate((button) => {
      const column = button.closest(".overflow-y-auto")!;
      column.scrollTop = 200;
      const [box, view] = [button.getBoundingClientRect(), column.getBoundingClientRect()];
      return { top: column.scrollTop, inView: box.top >= view.top && box.bottom <= view.bottom };
    });
    expect(scrolled).toEqual({ top: 200, inView: true });
    await fewer.click();
    await expect.poll(() => fewer.count(), { timeout: RENDER_TIMEOUT_MS }).toBe(0);
  });

  it("marks a ticket of yours in the Backlog's tree with the person, its reason in the tip", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${SHOWCASE_ID}/backlog`);
    const row = target.locator('li[data-issue="4169"]').filter({ hasText: "Choose how long the trial lasts" });
    const mark = row.getByRole("img", { name: "waits on you: assigned to you", exact: true });
    await mark.waitFor({ timeout: RENDER_TIMEOUT_MS });
    expect(await row.innerText()).not.toContain("assigned to you");
    await mark.hover();
    await target.getByRole("tooltip").filter({ hasText: "waits on you: assigned to you" }).waitFor({ timeout: RENDER_TIMEOUT_MS });
    // Anyone else's ticket still says who acts in a line of its own.
    expect(await target.locator('li[data-issue="4108"]').innerText()).toContain("works on it");
    // A blocked one of yours wears both marks: it is yours, and it cannot start yet.
    await target.getByRole("searchbox", { name: "Search the backlog" }).fill("4095");
    const blocked = target.locator('li[data-issue="4095"]').filter({ has: target.getByRole("img", { name: /^waits on you: / }) }).filter({ hasText: "○" });
    await blocked.waitFor({ timeout: RENDER_TIMEOUT_MS });
  });

  it("marks the tickets open in other apps on the Backlog's rows", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${SHOWCASE_ID}/backlog`);
    const rows = target.locator('li[data-issue="4169"]');
    await rows.getByRole("img", { name: "open in T3 Code, working now: Trial length" }).waitFor({ timeout: RENDER_TIMEOUT_MS });
    // Tied by its pull request in one app and by its number in the other, and each app once.
    expect(await target.locator('li[data-issue="4167"] [data-ticket-app]').evaluateAll((marks) => marks.map((mark) => mark.getAttribute("data-ticket-app")))).toEqual(["workbench", "t3-code"]);
    expect(await target.locator('li[data-issue="4108"] [data-ticket-app]').count()).toBe(0);
    // The other view of the same tickets wears them too.
    await target.getByText("By state", { exact: true }).click();
    await target.getByRole("row").filter({ hasText: "Choose how long the trial lasts" }).getByRole("img", { name: "open in T3 Code, working now: Trial length" }).waitFor({ timeout: RENDER_TIMEOUT_MS });
  });

  it("gives each page its own browser title, through links, back and forward (#618)", async () => {
    const target = shared!.page;
    const [project, other] = DEMO_PROJECT_IDS;
    const titled = (title: string) => expect.poll(() => target.title(), { timeout: RENDER_TIMEOUT_MS }).toBe(title);
    const backlog = `Backlog · ${project} · Ralph dashboard`;
    await target.goto(`${origin}/p/${project}/backlog`);
    await titled(backlog);
    // From here on every move is in the app: no page load sets the title anew.
    const pages = target.locator('[data-slot="sidebar"]');
    const link = pages.locator(`a[href^="/p/${project}/loops/"]`).first();
    const loop = decodeURIComponent((await link.getAttribute("href"))?.split("/")[4] ?? "");
    expect(loop).not.toBe("");
    await link.click();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await pages.locator(`a[href="/p/${project}/usage"]`).first().click();
    await titled(`Usage · ${project} · Ralph dashboard`);
    await target.goBack();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await target.goBack();
    await titled(backlog);
    await target.goForward();
    await titled(`${loop} · ${project} · Ralph dashboard`);
    await target.getByRole("navigation", { name: "Projects" }).getByRole("link", { name: "All projects" }).click();
    await titled("All projects · Ralph dashboard");
    await target.goto(`${origin}/p/${other}/backlog`);
    await titled(`Backlog · ${other} · Ralph dashboard`);
  });

  it("resets the demo to a fresh world", async () => {
    const target = shared!.page;
    await target.goto(`${origin}/p/${DEMO_PROJECT_IDS[0]}/`);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS }).not.toBeNull();
    const before = await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY);

    // Reset reloads the page, but it is on a `/p/` URL already: a marker on this
    // document tells the old page from the new one, so the checks below read the new.
    await target.evaluate(() => {
      window.__beforeReset = true;
    });
    await target.getByRole("button", { name: "Reset demo" }).click();
    await expect
      .poll(
        async () => {
          try {
            return await target.evaluate(() => window.__beforeReset === undefined && window.location.pathname.startsWith("/p/"));
          } catch {
            // The document is being replaced mid-read: not there yet.
            return false;
          }
        },
        { timeout: RENDER_TIMEOUT_MS, interval: 100 },
      )
      .toBe(true);
    expect(await rendered(target)).toBe(true);
    await expect.poll(() => target.locator("[data-demo-banner]").isVisible(), { timeout: RENDER_TIMEOUT_MS }).toBe(true);
    expect(await errorStates(target)).toEqual([]);
    await expect
      .poll(() => target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY), { timeout: RENDER_TIMEOUT_MS })
      .not.toBe(before);
    expect(await target.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).not.toBeNull();
  });
});
