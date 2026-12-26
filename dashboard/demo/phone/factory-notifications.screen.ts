/** What the phone suite opens and measures of the Factory's Notifications settings. Its tests: `factory-notifications.e2e.test.ts`. */
import type { Screen } from "./screen";

const screen: Screen = {
  pages: ["/settings/notifications"],
  budget: {
    "factory:/settings/notifications": 1.5,
  },
};

export default screen;
