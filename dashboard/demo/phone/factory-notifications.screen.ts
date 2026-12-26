/** What the phone suite opens and measures of the Factory's Notifications settings. Its tests: `factory-notifications.e2e.test.ts`. */
import { type Opener, press, type Screen } from "./screen";

const PATH = "/settings/notifications";
/** The demo's desktop, whose last alert failed and whose alerts come from one project. */
export const DESKTOP = "b8027e6d15fc394a";
/** The demo's entry that no send can use. */
export const BROKEN = "70c4d2e9a61b385f";
const device = (id: string): Opener => (page) => page.locator(`[data-record="push-device:${id}"]`).click();

const screen: Screen = {
  pages: [PATH],
  budget: {
    "factory:/settings/notifications": 1,
  },
  sheets: [
    { sheet: "push device", path: PATH, open: [device(DESKTOP)], save: /^Choose alerts$/, asksNothing: true },
    { sheet: "push device, renamed", path: PATH, open: [device(DESKTOP), press("Rename")], save: /^Save$/ },
    { sheet: "push device, asked to remove", path: PATH, open: [device(DESKTOP), press("Remove…")], save: /^Remove it$/, asksNothing: true },
    { sheet: "push device that cannot be used", path: PATH, open: [device(BROKEN)], save: /^Remove…$/, asksNothing: true },
    // Its projects are listed too, since it is limited to one.
    { sheet: "alerts of a push device (#873)", path: PATH, open: [device(DESKTOP), press("Choose alerts"), press(/^For information/)], save: /^Save$/ },
  ],
};

export default screen;
