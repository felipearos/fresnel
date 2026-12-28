/** What the phone suite opens and measures of what every page shares: the header, the bottom bar and the menu behind More. Its tests: `frame.e2e.test.ts` and `frame-bars.e2e.test.ts`. */
import { moreOf, ofProject, type Screen } from "./screen";

const screen: Screen = {
  pages: [],
  sheets: [
    {
      // From the sidebar, whose own sheet once closed and took this one with it.
      sheet: "add project, from the sidebar",
      path: ofProject("/"),
      open: [
        (page) => moreOf(page).click(),
        (page) => page.locator('[data-slot="sidebar"][data-mobile="true"]').getByRole("button", { name: "Add project" }).click(),
      ],
      save: /^Add project$/,
    },
  ],
};

export default screen;
