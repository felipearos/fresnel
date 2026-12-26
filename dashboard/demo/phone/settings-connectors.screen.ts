/** What the phone suite opens and measures of a project's Connectors settings. Its tests: `settings-connectors.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/connectors")],
  budget: {
    "/settings/connectors": 2.5,
    "/settings/connectors sheet add connector": 2.5,
  },
  sheets: [
    { sheet: "add connector", path: ofProject("/settings/connectors"), open: [press("Add connector")], save: null },
    {
      sheet: "add connector, its form",
      path: ofProject("/settings/connectors"),
      open: [press("Add connector"), (page) => page.locator('[data-slot="dialog-content"]').getByRole("button", { name: "Add", exact: true }).first().click()],
      save: /^Connect$/,
    },
  ],
};

export default screen;
