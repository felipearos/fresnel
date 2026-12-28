/**
 * What the phone tests of the eval runs and of their cases share: the page opened on the runs,
 * its rows, a run's sheet, and an answer given in the demo's place.
 */
import type { Locator, Page } from "playwright-core";
import { expect } from "vitest";

import { RENDER_TIMEOUT_MS, rendered } from "../built-demo";
import { ofProject } from "./screen";
import { demo, still, stillPhone } from "./suite";

export function evalRuns() {
  const EVALS = ofProject("/evals");
  const rows = (page: Page): Locator => page.locator('[data-record^="evals-run:"]');
  const rowOf = (page: Page, dir: string): Locator => page.locator(`[data-record="evals-run:${dir}"]`);
  const sheetOf = (page: Page): Locator => page.locator("[data-detail-sheet]");
  const footOf = (page: Page): Locator => sheetOf(page).locator("[data-sheet-foot]");
  const foldOf = (page: Page, title: string): Locator => sheetOf(page).locator('[data-slot="fold"]').filter({ has: page.getByRole("heading", { level: 3, name: new RegExp(`^${title}`) }) });
  const headerOf = (page: Page, title: string): Locator => foldOf(page, title).getByRole("heading", { level: 3 }).getByRole("button");
  const showAll = (page: Page): Locator => page.locator("[data-page-body]").getByRole("button", { name: /^Show all \d+$/ });
  const said = (text: string): string => text.replace(/\s+/g, " ").trim();

  /** `before` runs ahead of the page's own code. */
  async function onRuns(screen: { width: number; height: number }, check: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>): Promise<void> {
    const context = await stillPhone();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(RENDER_TIMEOUT_MS);
      await page.setViewportSize(screen);
      await before?.(page);
      await page.goto(`${demo!.origin}${EVALS}`, { timeout: RENDER_TIMEOUT_MS });
      expect(await rendered(page)).toBe(true);
      // The demo's own bar covers the foot of a sheet; no phone has it.
      await page.addStyleTag({ content: "[data-demo-banner] { display: none !important } :root { --demo-banner-height: 0px !important }" });
      await rows(page).first().waitFor();
      await check(page);
    } finally {
      await context.close();
    }
  }

  async function openRun(page: Page, dir: string): Promise<void> {
    if ((await rowOf(page, dir).count()) === 0) await showAll(page).tap();
    await rowOf(page, dir).tap();
    await sheetOf(page).waitFor();
    await still(page);
  }

  async function closeRun(page: Page): Promise<void> {
    await sheetOf(page).getByRole("button", { name: "Close" }).tap();
    await sheetOf(page).waitFor({ state: "detached" });
  }

  /** The scroll box of the view in sight: the run's stays under a case's, hidden. */
  const boxIn = (page: Page): Locator => sheetOf(page).locator("[data-scroll-restoration-id]:not([hidden])");
  /** What reaches past the side of the sheet's own box, which scrolls up and down only. */
  const sideways = (page: Page): Promise<number> => boxIn(page).evaluate((box) => box.scrollWidth - box.clientWidth);

  /** Answers one of the page's writes, which the demo refuses, and keeps what was sent. */
  async function answerWrite(page: Page, path: string, answer: unknown, held = false): Promise<void> {
    await page.evaluate(
      ([end, given, waits]) => {
        const seen = window as Window & { __sent?: unknown[]; __answer?: () => void };
        seen.__sent = [];
        const asked = waits ? new Promise<void>((resolve) => (seen.__answer = resolve)) : null;
        const real = window.fetch;
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
          if (!pathname.endsWith(end)) return real(input, init);
          seen.__sent!.push(JSON.parse(String(init?.body)));
          await asked;
          return Response.json(given);
        }) as typeof window.fetch;
      },
      [path, answer, held] as const,
    );
  }
  /** Lets a `held` answer go. */
  const letAnswer = (page: Page): Promise<void> => page.evaluate(() => (window as Window & { __answer?: () => void }).__answer!());
  const sent = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as Window & { __sent?: unknown[] }).__sent ?? []);

  return { EVALS, rows, rowOf, sheetOf, footOf, foldOf, headerOf, showAll, said, onRuns, openRun, closeRun, boxIn, sideways, answerWrite, letAnswer, sent };
}
