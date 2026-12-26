/** What the phone suite opens and measures of a project's Danger zone. Its tests: `settings-danger.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/danger")],
  budget: {
    "/settings/danger": 1,
  },
  sheets: [
    { sheet: "project removal", path: ofProject("/settings/danger"), open: [press("Remove project")], save: /^Remove kitchen-sink$/, asksNothing: true },
  ],
};

export default screen;
