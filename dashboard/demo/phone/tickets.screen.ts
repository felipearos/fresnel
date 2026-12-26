/** What the phone suite opens and measures of a ticket and a pull request, each at its own address. Its tests: `tickets.e2e.test.ts`. */
import { RENDER_TIMEOUT_MS } from "../built-demo";
import { ofProject, type Opener, press, type Screen } from "./screen";

/**
 * Waits for the full read (#1014), never the header that the backlog alone
 * can draw: `count` pieces of the sheet, and the words its last one holds.
 */
const full = (pieces: string, count: number, last: string | RegExp): Opener => async (page) => {
  // Not `expect.poll`: the rows run side by side, where the shared `expect` has no test to belong to.
  await page.waitForFunction(
    ([selector, wanted]) => document.querySelector("[data-panel-sheet]")?.querySelectorAll(selector).length === wanted,
    [pieces, count] as const,
    { timeout: RENDER_TIMEOUT_MS },
  );
  await page.locator("[data-panel-sheet]").locator(pieces).last().getByText(last).first().waitFor();
};
const tab = (name: RegExp): Opener => (page) => page.locator("[data-panel-sheet]").getByRole("tab", { name }).click();

const screen: Screen = {
  pages: [],
  budget: {
    // 5 px under one screen with the suite's fonts: a line that wraps on another host would be over it.
    "/backlog?ticket=4102 sheet ticket": 1.1,
    "/backlog?pull=7102 sheet pull request, Summary": 1.8,
    "/backlog?pull=7102 sheet pull request, Timeline": 1.2,
    "/backlog?pull=7102 sheet pull request, Code": 1,
  },
  sheets: [
    // The demo's full reads: a ticket in flight, and the busiest pull request on each of its tabs.
    { sheet: "ticket", path: ofProject("/backlog?ticket=4102"), open: [full("article", 1, /^CI is red on PR/)], save: null },
    { sheet: "ticket, all of it open", path: ofProject("/backlog?ticket=4102"), open: [full("article", 1, /^CI is red on PR/), press("Show 3 earlier comments"), press(/^Details/), press("Show more")], save: null },
    { sheet: "ticket without its full read", path: ofProject("/backlog?ticket=4097"), open: [(page) => page.getByRole("button", { name: "Try again" }).waitFor()], save: null },
    { sheet: "pull request, Summary", path: ofProject("/backlog?pull=7102"), open: [full("[data-threads] > li", 3, /^table\.test\.ts/)], save: null },
    {
      sheet: "pull request, all of it open",
      path: ofProject("/backlog?pull=7102"),
      open: [
        full("[data-threads] > li", 3, /^table\.test\.ts/),
        press("Show 2 earlier comments"),
        press(/^column-widths\.ts/),
        press(/^table\.tsx/),
        press(/^table\.test\.ts/),
        // Three comments, and six in the threads.
        full("article", 9, "Good, thank you."),
        press(/^Show 11 passed/),
        press(/^Details/),
      ],
      save: null,
    },
    { sheet: "pull request, review comments unread", path: ofProject("/backlog?pull=7107"), open: [(page) => page.getByText(/^The review comments could not be read/).waitFor()], save: null },
    { sheet: "pull request without its full read", path: ofProject("/backlog?pull=7096"), open: [(page) => page.getByRole("button", { name: "Try again" }).waitFor(), press(/^Details/)], save: null },
    { sheet: "pull request, Timeline", path: ofProject("/backlog?pull=7102"), open: [tab(/^Timeline/), full('[role="tabpanel"] > ol > li', 10, /^Test that the widths/)], save: null },
    {
      sheet: "pull request, Timeline with its commits and a comment open",
      path: ofProject("/backlog?pull=7102"),
      open: [tab(/^Timeline/), press("Show all 12"), press(/added 3 commits/), press("Show more"), full('[role="tabpanel"] > ol > li', 10, /^Keep each column/)],
      save: null,
    },
    // The threads in the patch come with the other read, so they are waited for too.
    { sheet: "pull request, Code", path: ofProject("/backlog?pull=7102"), open: [tab(/^Code/), full("[data-file]", 4, "view-settings.tsx"), (page) => page.getByText("1 thread", { exact: true }).last().waitFor()], save: null },
    { sheet: "pull request, Code with a file open", path: ofProject("/backlog?pull=7102"), open: [tab(/^Code/), press(/table\.tsx/), full("[data-line-thread]", 1, /^The print page used/)], save: null },
  ],
};

export default screen;
