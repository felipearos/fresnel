/** What the phone suite opens and measures of a project's Prompts settings. Its tests: `settings-prompts.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const PATH = ofProject("/settings/prompts");

const screen: Screen = {
  pages: [PATH],
  budget: {
    "/settings/prompts": 1,
  },
  sheets: [
    // They only show a text.
    { sheet: "prompt fragment", path: PATH, open: [press(/^Prompt fragment/)], save: null },
    { sheet: "broken prompt fragment", path: PATH, open: [press(/^Coder fragment/)], save: null },
    { sheet: "rendered prompt", path: PATH, open: [press(/^coder, as /)], save: null },
  ],
};

export default screen;
