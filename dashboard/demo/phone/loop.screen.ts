/** What the phone suite opens and measures of one loop's page. Its tests: `loop.e2e.test.ts`. */
import { SHOWCASE_ROSTER } from "../showcase";
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`)],
  budget: {
    "/loops/ada": 1.3,
    "/loops/ada sheet models": 2.5,
  },
  sheets: [
    { sheet: "models", path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), open: [press("Controls"), (page) => page.locator("[data-loop-controls]").getByRole("button", { name: /^Models/ }).click()], save: /^Save lineup$/ },
    { sheet: "controls", path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`), open: [press("Controls"), (page) => page.locator("[data-loop-controls]").waitFor()], save: null },
    {
      sheet: "answer of a command",
      path: ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`),
      open: [
        (page) => page.locator("[data-action-bar]").getByRole("button", { name: "Pause", exact: true }).click(),
        (page) => page.locator("[data-bar-answer] button").first().click(),
      ],
      save: null,
    },
  ],
};

export default screen;
