/** What the phone suite opens and measures of Intake. Its tests: `intake.e2e.test.ts`. */
import { INTAKE, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [INTAKE],
  budget: {
    "/intake": 1.5,
  },
  sheets: [
    { sheet: "intake ticket", path: INTAKE, open: [(page) => page.locator('[data-slot="record-row"]').first().click()], save: null },
    // With a column chosen, which adds the direction: the sheet at its longest.
    { sheet: "intake filters", path: INTAKE, open: [press("Filtros"), (page) => page.getByRole("radio", { name: "Fecha y hora", exact: true }).click()], save: /^Ver \d+ tickets$/ },
  ],
};

export default screen;
