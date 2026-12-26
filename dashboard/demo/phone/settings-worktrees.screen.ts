/** What the phone suite opens and measures of a project's Worktrees settings. Its tests: `settings-worktrees.e2e.test.ts`. */
import type { Page } from "playwright-core";

import { ofProject, press, type Screen } from "./screen";

const WORKTREES = ofProject("/settings/worktrees");

/** The first row of the closed fold's list. */
const firstWorktree = (page: Page): Promise<void> => page.locator('[data-record^="settings-worktree:worktree"]').first().click();

const screen: Screen = {
  pages: [WORKTREES],
  budget: {
    "/settings/worktrees": 1.3,
  },
  sheets: [
    { sheet: "clean up worktrees", path: WORKTREES, open: [press(/^1 worktree folder is gone/)], save: /^Clean up$/, asksNothing: true },
    { sheet: "clean up worktrees, asked first", path: WORKTREES, open: [press(/^1 worktree folder is gone/), press("Clean up")], save: /^Prune 1 registration$/, asksNothing: true },
    { sheet: "agent worktrees folder", path: WORKTREES, open: [press(/^Agent worktrees folder/)], save: /^Save$/ },
    { sheet: "setup step", path: WORKTREES, open: [press(/seed-test-database/)], save: /^Done$/ },
    { sheet: "add step", path: WORKTREES, open: [press(/^Add step/)], save: /^Custom step$/, asksNothing: true },
    { sheet: "new step", path: WORKTREES, open: [press(/^Add step/), press("Custom step"), (page) => page.locator("[data-detail-sheet]").getByLabel("Name").waitFor()], save: /^Done$/ },
    { sheet: "worktree", path: WORKTREES, open: [press(/^Worktrees on this machine/), firstWorktree], save: null },
  ],
};

export default screen;
