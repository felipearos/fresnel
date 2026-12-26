/** What the phone suite opens and measures of Usage. Its tests: `usage.e2e.test.ts`. */
import { ofProject, type Opener, press, type Screen } from "./screen";

const usageTab = (name: RegExp): Opener => (page) => page.locator("[data-tables-phone]").getByRole("tab", { name }).click();

const screen: Screen = {
  pages: [ofProject("/usage")],
  tabs: [{ page: "/usage", tabs: ["Tasks", "Loops", "Models", "Days"], choices: ["All projects", "This machine"] }],
  budget: {
    "/usage": 1.9,
    "/usage tab Tasks": 1.9,
    "/usage tab Loops": 1.9,
    "/usage tab Models": 1.9,
    "/usage tab Days": 1.9,
  },
  sheets: [
    // The provider with the most to say, one behind the fold whose read failed, and the projects not read (#1034).
    { sheet: "usage provider", path: ofProject("/usage"), open: [press(/^Claude/)], save: null },
    { sheet: "usage provider with a failed read", path: ofProject("/usage"), open: [press(/^5 more providers/), press(/^Copilot/)], save: null },
    // Pending, with tokens nobody priced; and one with no ticket to open (#1036).
    { sheet: "usage task", path: ofProject("/usage"), open: [press(/^#\d+.*pending/)], save: null },
    { sheet: "usage task with no issue", path: ofProject("/usage"), open: [press(/^Show all 12$/), press(/^No issue.*bo/)], save: null },
    { sheet: "usage loop", path: ofProject("/usage"), open: [usageTab(/^Loops/), press(/in 7 days/)], save: null },
    { sheet: "usage project", path: ofProject("/usage"), open: [press(/^Spend scope/), (page) => page.getByRole("menuitemradio", { name: "All projects", exact: true }).click(), press(/in 24 hours/)], save: null },
    { sheet: "usage day", path: ofProject("/usage"), open: [usageTab(/^Days/), press(/^[A-Z][a-z]{2} \d+.*tokens$/)], save: null },
    { sheet: "usage logs not read", path: ofProject("/usage"), open: [press(/1 project's logs not read/)], save: null },
  ],
};

export default screen;
