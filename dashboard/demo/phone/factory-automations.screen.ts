/** What the phone suite opens and measures of the Factory's Automations. Its tests: `factory-automations.e2e.test.ts`. */
import { SHOWCASE_ID } from "../page-context";
import { press, type Screen } from "./screen";

export const AUTOMATIONS = "/settings/automations";

const screen: Screen = {
  pages: ["/settings/automations"],
  budget: {
    "factory:/settings/automations": 1.2,
  },
  sheets: [
    { sheet: "automation editor, agent prompt", path: AUTOMATIONS, open: [press("New automation"), press(/^More options/)], save: /^Create$/ },
    {
      sheet: "automation editor, loop action",
      path: AUTOMATIONS,
      open: [press("New automation"), (page) => page.getByRole("radio", { name: "Loop action" }).click(), press(/^More options/)],
      save: /^Create$/,
    },
    {
      // The one demo project of several repositories: only there is Repository drawn.
      sheet: "automation editor, with a repository",
      path: AUTOMATIONS,
      open: [
        press("New automation"),
        (page) => page.locator("#automation-project").click(),
        (page) => page.getByRole("option", { name: SHOWCASE_ID, exact: true }).click(),
        (page) => page.locator("#automation-repo").waitFor(),
      ],
      save: /^Create$/,
    },
    // The demo's fullest of each kind: one with a precheck and a branch, one with loops as chips. Edit is in the automation's own sheet, which stays under the editor.
    { sheet: "automation editor, an existing prompt", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/), press("Edit"), press(/^More options/)], save: /^Save$/ },
    { sheet: "automation editor, an existing loop action", path: AUTOMATIONS, open: [press(/^Pause two coders/), press("Edit"), press(/^More options/)], save: /^Save$/ },
    { sheet: "automation", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/)], save: /^Run now$/, asksNothing: true },
    { sheet: "automation, asked to delete", path: AUTOMATIONS, open: [press(/^Nightly flake hunt/), press("Delete")], save: /^Delete$/, asksNothing: true },
    // The newest run of this one kept its worktree.
    { sheet: "automation run", path: AUTOMATIONS, open: [(page) => page.getByRole("tab", { name: "Runs" }).click(), press(/^Weekly architecture review/)], save: null },
  ],
};

export default screen;
