/** What the phone suite opens and measures of one loop's page. Its tests: `loop.e2e.test.ts` and `loop-controls.e2e.test.ts`. */
import { SHOWCASE_ROSTER } from "../showcase";
import { ofProject, type Opener, press, type Screen } from "./screen";

const ADA = ofProject(`/loops/${SHOWCASE_ROSTER[0]!.name}`);

const IVY = ofProject("/loops/ivy");

const MODELS: readonly Opener[] = [press("Controls"), (page) => page.locator("[data-loop-controls]").getByRole("button", { name: /^Models/ }).click()];

const screen: Screen = {
  pages: [ADA],
  budget: {
    "/loops/ada": 1.3,
    "/loops/ada sheet models": 1.2,
  },
  sheets: [
    { sheet: "models", path: ADA, open: MODELS, save: /^Save lineup$/, asksNothing: true },
    { sheet: "models, a stage open", path: ADA, open: [...MODELS, press(/^Executor/)], save: /^Save lineup$/ },
    {
      sheet: "chat with an answer",
      path: IVY,
      open: [
        press("Controls"),
        (page) => page.locator("[data-loop-controls]").getByRole("button", { name: "Ask ivy", exact: true }).click(),
        (page) => page.locator('[data-chat-panel] [data-chat-transcript] button:enabled').first().click(),
        (page) => page.locator('[data-chat-panel] [data-chat="agent"]').getByRole("button", { name: "Copy answer" }).waitFor(),
      ],
      save: null,
    },
    { sheet: "controls", path: ADA, open: [press("Controls"), (page) => page.locator("[data-loop-controls]").waitFor()], save: null },
    {
      sheet: "answer of a command",
      path: ADA,
      open: [
        (page) => page.locator("[data-action-bar]").getByRole("button", { name: "Pause", exact: true }).click(),
        (page) => page.locator("[data-bar-answer] button").first().click(),
      ],
      save: null,
    },
    // The rows of the opened sections (#1011).
    { sheet: "issue of a loop", path: ADA, open: [press(/^Issues/), press(/^#3901/)], save: null },
    { sheet: "agent of a loop", path: ADA, open: [press(/^Activity/), press(/^executor/)], save: null },
    { sheet: "repository of a loop", path: ADA, open: [press(/^Repositories/), press(/^api/)], save: null },
    { sheet: "plugin", path: ADA, open: [press(/^Plugins/), press(/^Slack/)], save: null },
    { sheet: "plugin, asked to turn off", path: ADA, open: [press(/^Plugins/), press(/^Slack/), press("Turn the plugin off for this project")], save: /^Disable$/, asksNothing: true },
    { sheet: "filters of a loop's alerts", path: ADA, open: [press(/^Notifications/), (page) => page.locator('[data-slot="filter-button"]').click()], save: null },
    { sheet: "task of a loop's cost", path: ADA, open: [press(/^Cost/), press(/^#525/)], save: null },
    { sheet: "model of a loop's cost", path: ADA, open: [press(/^Cost/), press(/^claude-opus/)], save: null },
    { sheet: "run of a loop", path: ADA, open: [press(/^Runs/), press(/interrupted/)], save: null },
    { sheet: "command of a loop", path: ofProject("/loops/dex"), open: [press(/^Control history/), press(/^resume/)], save: null },
    { sheet: "claim of a loop", path: ADA, open: [press(/^Run run-/), press(/^#4101.*active/)], save: null },
    { sheet: "journal entry of a loop", path: ADA, open: [press(/^Run run-/), press(/^Show the row count/)], save: null },
  ],
};

export default screen;
