/** What the phone suite opens and measures of Learnings. Its tests: `learnings.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/learnings")],
  budget: {
    "/learnings": 1,
  },
  sheets: [
    // A learning in each state its foot has in the demo (#1061); a row is found by its title, or by where its fix stands.
    { sheet: "learning with a ticket to open", path: ofProject("/learnings"), open: [press(/^The 10 000-row import test/)], save: null },
    { sheet: "learning to file now", path: ofProject("/learnings"), open: [press(/^The correctness reviewer/)], save: /^File now$/, asksNothing: true },
    { sheet: "learning that cannot be filed", path: ofProject("/learnings"), open: [press(/^The staging database/)], save: null },
    { sheet: "learning not filed", path: ofProject("/learnings"), open: [press(/^A migration PR/), press("File now"), (page) => page.getByRole("button", { name: "Retry" }).waitFor()], save: /^Retry$/, asksNothing: true },
    { sheet: "learning to file", path: "/p/storefront/learnings", open: [press(/^The preview deploy/)], save: /^File ticket$/, asksNothing: true },
    { sheet: "learning with a ticket that has no address", path: "/p/storefront/learnings", open: [press(/^The cart e2e/)], save: null },
    { sheet: "learning for a person", path: "/p/storefront/learnings", open: [press("Show all 11"), press(/Operator$/)], save: /^File ticket$/, asksNothing: true },
    { sheet: "learning copied from another", path: "/p/storefront/learnings", open: [press("Show all 11"), press(/Duplicate$/)], save: null },
  ],
};

export default screen;
