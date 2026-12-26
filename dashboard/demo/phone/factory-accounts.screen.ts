/** What the phone suite opens and measures of the Factory's Claude accounts. Its tests: `factory-accounts.e2e.test.ts`. */
import { type Opener, press, type Screen } from "./screen";

const account = (key: string): Opener => (page) => page.locator(`[data-record="claude-account:${key}"]`).click();

const screen: Screen = {
  pages: ["/settings/accounts"],
  budget: {
    "factory:/settings/accounts": 1,
  },
  sheets: [
    { sheet: "Claude account, out of usage", path: "/settings/accounts", open: [account("account:backup")], save: /^Try again now$/, asksNothing: true },
    { sheet: "Claude account, not logged in", path: "/settings/accounts", open: [account("account:spare")], save: /^Log in…$/, asksNothing: true },
    { sheet: "Claude account, available", path: "/settings/accounts", open: [account("account:main")], save: /^Remove…$/, asksNothing: true },
    { sheet: "Claude account, asked to remove", path: "/settings/accounts", open: [account("account:main"), press("Remove…")], save: /^Remove main$/, asksNothing: true },
    {
      sheet: "Claude account found on the machine",
      path: "/settings/accounts",
      open: [press("5 found"), (page) => page.locator('[data-record^="claude-account:found:"]').first().click()],
      save: /^Register$/,
    },
    { sheet: "new Claude account", path: "/settings/accounts", open: [account("new"), press("Custom directory")], save: /^Add$/ },
  ],
};

export default screen;
