/** What the phone suite opens and measures of Ownership. Its tests: `ownership.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/ownership")],
  budget: {
    "/ownership": 1,
  },
  sheets: [
    // Three buttons; a loop with no button, so a link in its claim; and no claim at all (#1064).
    { sheet: "contested ticket", path: ofProject("/ownership"), open: [press(/Export the monthly/)], save: null },
    { sheet: "claimed ticket of three loops", path: ofProject("/ownership"), open: [press(/^Active 7/), press(/Move the settings page/), (page) => page.locator("[data-detail-sheet] li").getByRole("link", { name: "Open lux" }).waitFor()], save: null },
    { sheet: "claimed ticket without a claim", path: ofProject("/ownership"), open: [press(/veri, no claim found/)], save: null },
  ],
};

export default screen;
