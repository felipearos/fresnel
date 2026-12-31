/** What the phone suite opens and measures of what every page shares: the header with its sheet of projects, and the bottom bar. Its tests: `frame.e2e.test.ts` and `frame-bars.e2e.test.ts`. */
import { chipOf, ofProject, projectsOf, updateOf, type Screen } from "./screen";

const screen: Screen = {
  pages: [],
  sheets: [
    { sheet: "projects", path: ofProject("/"), open: [(page) => chipOf(page).click()], save: null },
    { sheet: "update", path: ofProject("/"), open: [(page) => updateOf(page).click()], save: null },
    {
      // From a sheet that is gone once the dialog is open.
      sheet: "add project, from the projects",
      path: ofProject("/"),
      open: [(page) => chipOf(page).click(), (page) => projectsOf(page).getByRole("button", { name: "Add project" }).click(), (page) => projectsOf(page).waitFor({ state: "detached" })],
      save: /^Add project$/,
    },
  ],
};

export default screen;
