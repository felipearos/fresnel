/** What the phone suite opens and measures of a project's Gates settings. Its tests: `settings-gates.e2e.test.ts`. */
import type { Page } from "playwright-core";

import { RENDER_TIMEOUT_MS } from "../built-demo";
import { fakeGateRunner } from "./gate-runner";
import { gateRow, ofProject, press, type Screen, settingsTitle } from "./screen";

/** Opens a gate of a run that ended at `test`, with `fakeGateRunner` in place of the demo's own, which ends another way every three minutes. */
const ranGate = (name: string, says: string) => async (page: Page): Promise<void> => {
  await page.addInitScript(fakeGateRunner, "ended at test" as const);
  await page.reload({ timeout: RENDER_TIMEOUT_MS });
  await gateRow(page, name).filter({ hasText: says }).tap();
};

const screen: Screen = {
  pages: [ofProject("/settings/gates")],
  budget: {
    "/settings/gates": 1.2,
  },
  sheets: [
    // The header's title opens it, and its second view has the other projects (#1038).
    { sheet: "settings sections", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click()], save: null },
    { sheet: "settings sections, another project", path: ofProject("/settings/gates"), open: [(page) => settingsTitle(page).click(), press("Another project")], save: null },
    { sheet: "gate", path: ofProject("/settings/gates"), open: [ranGate("typecheck", "Passed")], save: /^Run$/ },
    { sheet: "gate that failed, with its output", path: ofProject("/settings/gates"), open: [ranGate("test", "Failed"), (page) => page.locator("[data-gate-output]").waitFor()], save: /^Run$/ },
    { sheet: "add gate", path: ofProject("/settings/gates"), open: [press(/^Add gate/)], save: /^Add all$/, asksNothing: true },
    { sheet: "new gate", path: ofProject("/settings/gates"), open: [press(/^Add gate/), press("Blank gate"), (page) => page.locator("[data-detail-sheet]").getByLabel("Name").waitFor()], save: null },
    { sheet: "required CI checks", path: ofProject("/settings/gates"), open: [press(/^Required CI checks/)], save: /^Done$/ },
    { sheet: "files that block startup", path: ofProject("/settings/gates"), open: [press(/^Files that block startup/)], save: /^Done$/ },
  ],
};

export default screen;
