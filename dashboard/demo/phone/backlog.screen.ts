/** What the phone suite opens and measures of the Backlog. Its tests: `backlog.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/backlog")],
  budget: {
    "/backlog": 1.3,
  },
  sheets: [
    // A ticket with a reason, a migration and a pull request, and one that no loop takes until it is sent somewhere (#1002).
    { sheet: "waiting ticket", path: ofProject("/backlog"), open: [(page) => page.locator('[data-record="backlog-ticket:4160"]').click()], save: null },
    { sheet: "backlog filters", path: ofProject("/backlog"), open: [press("Filter")], save: /^Show \d+$/ },
    { sheet: "ticket without a repository", path: ofProject("/backlog"), open: [press(/^Show all \d+$/), (page) => page.locator('[data-record="backlog-ticket:4153"]').click()], save: /^Send to web$/, asksNothing: true },
  ],
};

export default screen;
