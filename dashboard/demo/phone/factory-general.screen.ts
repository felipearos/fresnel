/** What the phone suite opens and measures of the Factory's General settings. It has no sheet. Its tests: `factory-general.e2e.test.ts`. */
import type { Screen } from "./screen";

const screen: Screen = {
  pages: ["/settings/general"],
  budget: {
    "factory:/settings/general": 1,
  },
};

export default screen;
