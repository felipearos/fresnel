/** What the phone suite opens and measures of All projects. Its tests: `factory.e2e.test.ts`. */
import type { Locator, Page } from "playwright-core";

import { SHOWCASE_ID } from "../page-context";
import { barOf, menuOf, moreOf, press, type Screen } from "./screen";

/** The views of All projects, by their names in a phone's bottom bar and on a desktop's tabs. */
export const FACTORY_PHONE_VIEWS = ["Overview", "Agents", "Pipeline"] as const;
/** A view of All projects in the bar, by the start of its name: Overview's goes on while something needs you. */
export const viewOf = (page: Page, name: string): Locator => barOf(page).getByRole("button", { name: new RegExp(`^${name}\\b`) });

const screen: Screen = {
  pages: ["/factory"],
  views: [{ page: "/factory", names: FACTORY_PHONE_VIEWS }],
  budget: {
    "factory:/factory": 1.5,
    "factory:/factory tab Overview": 1.5,
    "factory:/factory tab Agents": 2.0,
    "factory:/factory tab Pipeline": 2.5,
  },
  sheets: [
    { sheet: "add project", path: "/factory", open: [press("Add project")], save: /^Add project$/ },
    {
      // From a menu that is gone once the dialog is open (#1028).
      sheet: "add project, from All projects' More",
      path: "/factory",
      open: [(page) => moreOf(page).click(), (page) => menuOf(page).getByRole("button", { name: "Add project" }).click(), (page) => menuOf(page).waitFor({ state: "detached" })],
      save: /^Add project$/,
    },
    { sheet: "add project, cloned", path: "/factory", open: [press("Add project"), press(/^Clone from GitHub/)], save: /^Clone and add$/ },
    // The longest project, and a reason's tickets behind "Show all" (#1024).
    { sheet: "floor project", path: "/factory", open: [(page) => page.locator(`[data-record="floor-project:${SHOWCASE_ID}"]`).click()], save: null },
    { sheet: "floor tickets", path: "/factory", open: [press(/^Show all \d+$/), press(/^5 tickets stuck on a blocked label/)], save: null },
    // One agent's stretches, from the demo's own first poll (#1027).
    { sheet: "floor history", path: "/factory", open: [(page) => viewOf(page, "Agents").click(), press(/^Last 2 hours/), (page) => page.locator("[data-floor-history] li button").first().click()], save: null },
    // A ticket with every action it can have in the demo, and its pull request over it (#1026).
    { sheet: "floor ticket", path: "/factory", open: [(page) => viewOf(page, "Pipeline").click(), (page) => page.locator('[data-record="floor-ticket:kitchen-sink:4102"]').click()], save: null },
    {
      sheet: "floor ticket's pull request",
      path: "/factory",
      open: [
        (page) => viewOf(page, "Pipeline").click(),
        (page) => page.locator('[data-record="floor-ticket:kitchen-sink:4102"]').click(),
        (page) => page.locator('[data-detail-sheet] [data-slot="record-row"]').first().click(),
      ],
      save: null,
    },
  ],
};

export default screen;
