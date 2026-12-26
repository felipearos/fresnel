/** What the phone suite opens and measures of a project's Connectors settings. Its tests: `settings-connectors.e2e.test.ts`. */
import { ofProject, type Opener, press, type Screen } from "./screen";

const PATH = ofProject("/settings/connectors");
const inSheet = (name: string | RegExp): Opener => (page) => page.locator("[data-detail-sheet]").getByRole("button", { name }).click();
/** A form of Add connector. The project's Slots hold back the rest, which stand in the same frame. */
const form = (name: string, save: RegExp) => ({ sheet: `add connector, ${name}`, path: PATH, open: [press("Add connector"), inSheet(name)], save });

const screen: Screen = {
  pages: [PATH],
  budget: {
    "/settings/connectors": 1,
  },
  sheets: [
    { sheet: "connectors of a Slot", path: PATH, open: [press(/^Deploys/)], save: /^Add or change$/, asksNothing: true },
    { sheet: "add connector", path: PATH, open: [press("Add connector")], save: null },
    { sheet: "add connector, disconnecting", path: PATH, open: [press("Add connector"), inSheet("Disconnect Discord")], save: null },
    form("Add Vercel", /^Connect$/),
    form("Add Netlify", /^Connect$/),
    form("Add Linear", /^Save for every repository$/),
    form("Add Jira", /^Save for every repository$/),
    form("Another app", /^Create with agent$/),
  ],
};

export default screen;
