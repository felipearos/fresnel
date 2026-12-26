/** What the phone suite opens and measures of a project's Prompts settings. No sheet and no test of its own yet: `pages.e2e.test.ts` measures it. */
import { ofProject, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/prompts")],
  budget: {
    "/settings/prompts": 1,
  },
};

export default screen;
