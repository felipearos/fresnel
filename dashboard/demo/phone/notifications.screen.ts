/** What the phone suite opens and measures of a project's Notifications. Its tests: `notifications.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/notifications")],
  budget: {
    "/notifications": 1.3,
  },
  sheets: [
    // The alert with the most to open: a pull request, a ticket and its loop.
    { sheet: "alert", path: ofProject("/notifications"), open: [press(/CI is red on PR #7102/)], save: null },
    { sheet: "alert filters", path: ofProject("/notifications"), open: [press("Filter")], save: /^Show 45$/ },
  ],
};

export default screen;
