/** What the phone suite opens and measures of Labels. Its tests: `labels.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/labels")],
  budget: {
    "/labels": 1.2,
  },
  sheets: [
    // The label that every coder needs, so its list of loops is the longest; and the one with the longest name (#1058).
    { sheet: "missing label", path: ofProject("/labels"), open: [press(/migration-applied/)], save: /^Copy command$/, asksNothing: true },
    { sheet: "label on the repository", path: ofProject("/labels"), open: [press(/^Other labels/), press(/customer-reported-and/)], save: null },
    { sheet: "create commands", path: ofProject("/labels"), open: [press("Show the 4 create commands")], save: /^Copy all$/, asksNothing: true },
  ],
};

export default screen;
