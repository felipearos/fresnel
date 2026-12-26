/** What the phone suite opens and measures of a project's Gates settings. Its tests: `settings-gates.e2e.test.ts`. */
import { ofProject, press, type Screen, settingsTitle } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/gates")],
  budget: {
    // Its Run all ends another way every three minutes: 2.8 screens as most, 3.6 with a failed or timed out gate's output open.
    "/settings/gates": 3.7,
  },
  sheets: [
    // The header's title opens it, and its second view has the other projects (#1038).
    { sheet: "settings sections", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click()], save: null },
    { sheet: "settings sections, another project", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click(), press("Another project")], save: null },
  ],
};

export default screen;
