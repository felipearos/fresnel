/** What the phone suite opens and measures of Evals. Its tests: `evals.e2e.test.ts`, `evals-new-run.e2e.test.ts` and `evals-cases.e2e.test.ts`. */
import { ofProject, type Opener, press, type Screen } from "./screen";

/** The first case of a finished eval run, once `words` of it are drawn. */
const evalCase = (run: string, words: RegExp): readonly Opener[] => [
  (page) => page.locator(`[data-record="evals-run:${run}"]`).click(),
  (page) => page.locator("[data-detail-sheet] [data-slot=record-list] li button").first().click(),
  (page) => page.locator("[data-detail-sheet]").getByText(words).first().waitFor(),
];
/** The first row of another tab of Evals that has `words`. */
const evalRow = (name: string, words: string): readonly Opener[] => [
  (page) => page.getByRole("tab", { name: new RegExp(`^${name}`) }).click(),
  (page) => page.locator("[data-page-body] [data-record]").filter({ hasText: words }).first().click(),
];

const screen: Screen = {
  pages: [ofProject("/evals")],
  tabs: [{ page: "/evals", tabs: ["Runs", "Inbox", "Proposals", "Test set", "Suggestions"], choices: [] }],
  budget: {
    "/evals": 1.5,
    "/evals tab Runs": 1.5,
    "/evals tab Test set": 2.2,
    "/evals tab Suggestions": 1.5,
    "/evals tab Inbox": 1.5,
    "/evals tab Proposals": 1.7,
  },
  sheets: [
    { sheet: "running eval run", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-59"]').click()], save: /^Stop \(resumable\)$/, asksNothing: true },
    { sheet: "running eval run, asked to stop", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-59"]').click(), press("Stop (resumable)")], save: /^Stop run$/, asksNothing: true },
    { sheet: "finished eval run", path: ofProject("/evals"), open: [(page) => page.locator('[data-record="evals-run:eval-56"]').click()], save: null },
    {
      // The one with the most in it: every fold open, and an arm too.
      sheet: "finished eval run, all of it open",
      path: ofProject("/evals"),
      open: [
        (page) => page.locator('[data-record="evals-run:nightly-31"]').click(),
        (page) => page.locator("[data-detail-sheet] h3 button").first().waitFor(),
        (page) => page.evaluate(() => {
          for (const fold of document.querySelectorAll<HTMLElement>('[data-detail-sheet] h3 > button[aria-expanded="false"]')) fold.click();
        }),
        (page) => page.locator("[data-detail-sheet] li > [data-slot=collapsible] > button").first().click(),
      ],
      save: null,
    },
    { sheet: "eval case, contested", path: ofProject("/evals"), open: evalCase("eval-56", /^Contested by /), save: /^I disagree$/, asksNothing: true },
    {
      sheet: "eval case, disagreeing",
      path: ofProject("/evals"),
      open: [...evalCase("eval-56", /^Contested by /), press("I disagree"), (page) => page.locator("[data-case-form]").getByRole("textbox", { name: "Why" }).waitFor()],
      save: /^Record verdict$/,
    },
    {
      sheet: "eval case, not in the test set",
      path: ofProject("/evals"),
      open: [...evalCase("eval-55", /this one is not in the set\.$/), press("Add this case to the test set"), (page) => page.locator("[data-case-form]").getByPlaceholder("2731, 2740").waitFor()],
      save: /^Add$/,
    },
    { sheet: "eval inbox entry", path: ofProject("/evals"), open: evalRow("Inbox", "PR #870"), save: /^Start$/, asksNothing: true },
    { sheet: "eval inbox entry, asked to dismiss", path: ofProject("/evals"), open: [...evalRow("Inbox", "PR #870"), press("Dismiss")], save: /^Confirm dismiss$/, asksNothing: true },
    { sheet: "eval proposal", path: ofProject("/evals"), open: evalRow("Proposals", "Passed"), save: /^Open PR$/, asksNothing: true },
    { sheet: "eval proposal that waits in the Inbox", path: ofProject("/evals"), open: evalRow("Proposals", "In Inbox"), save: /^Go to Inbox$/, asksNothing: true },
    { sheet: "eval suggestion", path: ofProject("/evals"), open: evalRow("Suggestions", "+5"), save: /^Add to test set$/, asksNothing: true },
    { sheet: "eval suggestion, being added", path: ofProject("/evals"), open: [...evalRow("Suggestions", "+5"), press("Add to test set"), (page) => page.getByLabel("Merged PRs").waitFor()], save: /^Add$/ },
    { sheet: "test-set case", path: ofProject("/evals"), open: evalRow("Test set", "Saturated"), save: /^Keep$/, asksNothing: true },
    { sheet: "test-set case, asked to retire", path: ofProject("/evals"), open: [...evalRow("Test set", "Saturated"), press(/^Retire$/)], save: /^Confirm retire$/, asksNothing: true },
    { sheet: "test-set case, being edited", path: ofProject("/evals"), open: [...evalRow("Test set", "Saturated"), press(/^Edit$/), (page) => page.getByLabel("Notes").waitFor()], save: /^Save$/ },
    { sheet: "test-set case, getting a check", path: ofProject("/evals"), open: [...evalRow("Test set", "Saturated"), press(/^Attach check$/), (page) => page.getByRole("textbox", { name: "Test file" }).waitFor()], save: /^Attach check$/ },
    { sheet: "test-set suggestion", path: ofProject("/evals"), open: evalRow("Test set", "Retire suggestion"), save: /^Confirm$/, asksNothing: true },
    { sheet: "test-set form for a case", path: ofProject("/evals"), open: [(page) => page.getByRole("tab", { name: /^Test set/ }).click(), press(/^Add case$/)], save: /^Add$/ },
    { sheet: "noise floor", path: ofProject("/evals"), open: [(page) => page.getByRole("tab", { name: /^Test set/ }).click(), press(/^Noise floor/)], save: /^Measure noise floor$/ },
    { sheet: "new eval run", path: ofProject("/evals"), open: [press("New run")], save: /^Start$/ },
    { sheet: "new eval run, all of it open", path: ofProject("/evals"), open: [press("New run"), press("Set them"), press(/^live, /), press(/^candidate, /), press(/^Judging & limits/)], save: /^Start$/ },
    {
      sheet: "new eval run, asked why it goes to the inbox",
      path: ofProject("/evals"),
      open: [press("New run"), (page) => page.getByPlaceholder("2731, 2740").fill("2731"), press("Add to inbox")],
      save: /^Add$/,
    },
    {
      sheet: "new eval run, of a clerk's tickets",
      path: ofProject("/evals"),
      open: [
        press("New run"),
        (page) => page.getByRole("combobox", { name: "Source" }).click(),
        (page) => page.getByRole("option", { name: "A clerk's person tickets", exact: true }).click(),
        (page) => page.getByLabel("Tickets (cap)").waitFor(),
      ],
      save: /^Start$/,
    },
    {
      // Hand-picked, so every case of the set is a row.
      sheet: "new eval run, over the test set",
      path: ofProject("/evals"),
      open: [
        press("New run"),
        (page) => page.getByRole("combobox", { name: "Source" }).click(),
        (page) => page.getByRole("option", { name: "Test set", exact: true }).click(),
        (page) => page.getByRole("combobox", { name: "Cases" }).click(),
        (page) => page.getByRole("option", { name: "Hand-picked", exact: true }).click(),
        (page) => page.locator("[data-detail-sheet]").getByRole("checkbox").first().waitFor(),
      ],
      save: /^Start$/,
    },
  ],
};

export default screen;
