/** What the phone suite opens and measures of the Factory's General settings. No sheet and no test of its own yet: `pages.e2e.test.ts` measures it. */
import type { Screen } from "./screen";

const screen: Screen = {
  pages: ["/settings/general"],
  budget: {
    "factory:/settings/general": 1,
  },
};

export default screen;
