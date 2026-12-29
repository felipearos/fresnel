/** What the phone suite opens and measures of the pieces of the phone pages, in the gallery of states. Its tests: `gallery.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [],
  sheets: [
    { sheet: "gallery record", path: ofProject("/states"), open: [press(/^Keep the streaming region/)], save: null },
    { sheet: "gallery second view", path: ofProject("/states"), open: [press(/^Keep the streaming region/), press("Read the log")], save: null },
    { sheet: "gallery without a foot", path: ofProject("/states"), open: [press(/^Nightly backup/)], save: null },
    { sheet: "gallery closes with its record", path: ofProject("/states"), open: [press(/^A leftover checkout/)], save: /^Remove$/, asksNothing: true },
    { sheet: "gallery form", path: ofProject("/states"), open: [press(/^Nightly review/)], save: /^Save$/ },
    { sheet: "gallery filters", path: ofProject("/states"), open: [press("Filter, 3 active")], save: /^Show 2$/ },
  ],
};

export default screen;
