/** What the phone suite opens and measures of CI health. Its tests: `ci.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/ci")],
  budget: {
    "/ci": 1.3,
  },
  sheets: [
    { sheet: "ci case", path: ofProject("/ci"), open: [press(/is on it: exports a month/)], save: null },
    { sheet: "ci incident", path: ofProject("/ci"), open: [press(/^the CI agents are not picking up/)], save: null },
    { sheet: "ci parked ticket", path: ofProject("/ci"), open: [press(/^Parked tickets 3/), press(/^#4138/)], save: null },
    { sheet: "ci revert", path: ofProject("/ci"), open: [press(/^History/), press(/^[0-9a-f]{7} open/)], save: null },
    { sheet: "ci test filters", path: ofProject("/ci"), open: [press(/^Tests 10/), press("Filter")], save: /^Show 10$/ },
  ],
};

export default screen;
