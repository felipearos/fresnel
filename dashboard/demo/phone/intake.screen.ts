/** What the phone suite opens and measures of Intake. Its tests: `intake.e2e.test.ts`. */
import type { Page } from "playwright-core";

import { INTAKE, press, type Screen } from "./screen";

/** Goes from Tickets to Métricas, through the menu where the screen has no sidebar. */
export async function openMetrics(page: Page): Promise<void> {
  await goToSection(page, /^Métricas/);
  await page.getByRole("heading", { level: 2, name: "Métricas", exact: true }).waitFor();
}

export async function goToSection(page: Page, name: RegExp): Promise<void> {
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "Mostrar u ocultar menú" }).tap();
  await page.getByRole("navigation", { name: "Navegación principal" }).getByRole("button", { name }).tap();
  // The menu's sheet lies over the page until it has slid away.
  await page.locator('[data-slot="sidebar"][data-mobile="true"]').waitFor({ state: "detached" });
}

const screen: Screen = {
  pages: [INTAKE],
  budget: {
    "/intake": 1.5,
  },
  sheets: [
    { sheet: "intake ticket", path: INTAKE, open: [(page) => page.locator('[data-slot="record-row"]').first().click()], save: null },
    // With a column chosen, which adds the direction: the sheet at its longest.
    { sheet: "intake filters", path: INTAKE, open: [press("Filtros"), (page) => page.getByRole("radio", { name: "Fecha y hora", exact: true }).click()], save: /^Ver \d+ tickets$/ },
    { sheet: "intake metrics row", path: INTAKE, open: [openMetrics, (page) => page.locator('[data-record^="intake-metrics:"]').first().click()], save: null },
    { sheet: "intake metrics sort", path: INTAKE, open: [openMetrics, press("Ordenar"), (page) => page.getByRole("radio", { name: "Reportes", exact: true }).click()], save: /^Listo$/ },
  ],
};

export default screen;
