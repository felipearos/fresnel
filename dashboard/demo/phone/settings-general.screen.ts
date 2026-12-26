/** What the phone suite opens and measures of a project's General settings. Its tests: `settings-general.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/general")],
  budget: {
    "/settings/general": 1.4,
  },
  sheets: [
    { sheet: "setting of the config", path: ofProject("/settings/general"), open: [press(/^Base branch/)], save: /^Done$/ },
    { sheet: "setting saved on the machine", path: ofProject("/settings/general"), open: [press(/^Most open pull requests/)], save: /^Save$/ },
    { sheet: "agents without a worktree", path: ofProject("/settings/general"), open: [press(/no worktree in a repository$/)], save: /^Create their worktrees$/, asksNothing: true },
    { sheet: "repository in trouble", path: ofProject("/settings/general"), open: [press(/kitchen-sink-docs/)], save: /^Remove from project$/, asksNothing: true },
    { sheet: "repository, asked to remove", path: ofProject("/settings/general"), open: [press(/kitchen-sink-docs/), press("Remove from project")], save: /^Remove repository$/, asksNothing: true },
  ],
};

export default screen;
