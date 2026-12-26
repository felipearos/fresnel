/** What the phone suite opens and measures of the changes to a project's settings, from the save bar to their pull requests. Its tests: `settings-changes.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [],
  sheets: [
    { sheet: "a settings change", path: ofProject("/settings/gates"), open: [press("Add gate lint-css"), press("Review and open PR")], save: /^Open PR against /, asksNothing: true },
    {
      sheet: "a settings change, asked to discard",
      path: ofProject("/settings/gates"),
      open: [press("Add gate lint-css"), press("Review and open PR"), press("Discard all")],
      save: /^Open PR against /,
      asksNothing: true,
    },
    { sheet: "settings PRs", path: ofProject("/settings/gates"), open: [press(/merged changes wait for a restart/)], save: /^Restart \d+ loops$/, asksNothing: true },
    {
      sheet: "settings PRs, asked to restart",
      path: ofProject("/settings/gates"),
      open: [press(/merged changes wait for a restart/), press(/^Restart \d+ loops$/)],
      save: /^Confirm restart$/,
      asksNothing: true,
    },
  ],
};

export default screen;
