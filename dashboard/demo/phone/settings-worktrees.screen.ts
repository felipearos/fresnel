/** What the phone suite opens and measures of a project's Worktrees settings. No sheet and no test of its own yet: `pages.e2e.test.ts` measures it. */
import { ofProject, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/worktrees")],
  budget: {
    "/settings/worktrees": 4,
  },
};

export default screen;
