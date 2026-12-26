/** What the phone suite opens and measures of Usage. Its tests: `usage.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/usage")],
  tabs: [{ page: "/usage", tabs: ["Tasks", "Loops", "Models", "Days"], choices: ["All projects", "This machine"] }],
  budget: {
    "/usage": 2.2,
    "/usage tab Tasks": 2.2,
    "/usage tab Loops": 2.6,
    "/usage tab Models": 1.9,
    // 2 px under two screens with the suite's fonts: see above.
    "/usage tab Days": 2.1,
  },
  sheets: [
    // The provider with the most to say, one behind the fold whose read failed, and the projects not read (#1034).
    { sheet: "usage provider", path: ofProject("/usage"), open: [press(/^Claude/)], save: null },
    { sheet: "usage provider with a failed read", path: ofProject("/usage"), open: [press(/^5 more providers/), press(/^Copilot/)], save: null },
    { sheet: "usage logs not read", path: ofProject("/usage"), open: [press(/1 project's logs not read/)], save: null },
  ],
};

export default screen;
