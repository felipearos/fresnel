/**
 * What a screen declares for the phone suite, and the pieces its sheets are
 * opened with. Every `<screen>.screen.ts` in this folder default-exports one
 * `Screen`; `screens.ts` finds them by their file name, so a new screen, sheet
 * or budget touches no table that another ticket also edits (#1155).
 *
 * Nothing here may import `suite.ts` or `screens.ts`: the screens import this.
 */
import type { Locator, Page } from "playwright-core";

import { SHOWCASE_ID } from "../page-context";

export type Opener = (page: Page) => Promise<void>;

/** A sheet: where it is, what opens it, and the button that saves it (none: it only lists or explains). */
export interface Sheet {
  sheet: string;
  path: string;
  open: readonly Opener[];
  save: RegExp | null;
  /** It has a save button, and no field to fill first. */
  asksNothing?: true;
}

export interface Screen {
  /** The addresses the suite walks: each is measured as it opens. */
  pages: readonly string[];
  /** A page of tabs: the names drawn on them, and the other scopes of its spend, which have tabs of their own. */
  tabs?: readonly { page: string; tabs: readonly string[]; choices: readonly string[] }[];
  /** A page's views, chosen in the bottom bar. The screen's own tests open them; each needs a budget. */
  views?: readonly { page: string; names: readonly string[] }[];
  /**
   * How long each page may be, in screens of 390 by 844, as it opens: no fold
   * opened, nothing tapped but the tab. A number only goes down: the ticket that
   * shortens a page lowers it, and none is raised to let a page grow. Every page,
   * tab and view has a line; a sheet may have one, as those did that were over
   * two screens when the check was added (#989).
   *
   * A length still differs by a few px from host to host: `FONTS` in `suite.ts`
   * holds the latin letters only, so an arrow has the width of the host's own, and a line
   * may wrap for it. A page that close under a number takes the next one.
   */
  budget?: Readonly<Record<string, number>>;
  /** `phoneSuite` opens each of them; a screen with sheets needs its `<screen>.e2e.test.ts`. */
  sheets?: readonly Sheet[];
  /**
   * What the pages break today, one line per page and rule, under the ticket
   * that fixes it. Delete a line when its fault is fixed; never add one for a
   * page that passed.
   */
  knownFaults?: readonly string[];
}

export const ofProject = (page: string): string => `/p/${SHOWCASE_ID}${page}`;

/** The page that stands alone, for the team that reports: it has no notice about the harness. */
export const INTAKE = ofProject("/intake");

/** The bottom bar, and its last place, which opens the list of a project's other pages. */
export const barOf = (page: Page): Locator => page.locator("[data-bottom-bar]");
export const projectPlaceOf = (page: Page): Locator => barOf(page).getByRole("link", { name: /^Project\b/ });
/** From a page of a project to one the bar has no place for, as a finger goes: the Project page, then the row that starts with `name`. */
export async function toPage(page: Page, name: string): Promise<void> {
  await projectPlaceOf(page).tap();
  await page.locator("[data-project-page]").getByRole("link", { name: new RegExp(`^${name}\\b`) }).tap();
}
/** The project's name in the header, which opens the sheet of every project. */
export const chipOf = (page: Page): Locator => page.locator("[data-frame-header]").getByRole("button", { name: /switch project$/ });
export const projectsOf = (page: Page): Locator => page.locator("[data-detail-sheet]").getByRole("navigation", { name: "Projects" });
/** The button of the update strip, on every page, which opens its sheet. */
export const updateOf = (page: Page): Locator => page.locator("[data-harness-notice]").getByRole("button", { name: /^(Update|Details)$/ });
/** The title of a Settings page, which opens the sheet of sections (#1038). */
export const settingsTitle = (page: Page): Locator => page.locator("[data-frame-header] h1").getByRole("button");

export const press = (name: string | RegExp): Opener => (page) => page.getByRole("button", { name }).first().click();
/** On the Project page: the list of the agents' rules, and one of them out of it. */
export const rulesOf: Opener = async (page) => {
  await page.locator("[data-project-page]").getByRole("button", { name: /^Agent rules/ }).click();
  await page.locator("[data-detail-sheet]").getByRole("button", { name: /^Difficulty routing/ }).waitFor();
};
export const fromRules = (name: string): Opener => async (page) => {
  await rulesOf(page);
  await page.locator("[data-detail-sheet]").getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
};

/** The row of a gate on the Gates page (#1041). */
export const gateRow = (page: Page, name: string): Locator => page.getByRole("list", { name: "Gates" }).getByRole("button", { name: new RegExp(`^${name}\\b(?!-)`) });

/** An unsent edit: a gate found in package.json, added in two taps, with its sheet closed again. */
export async function addGate(page: Page, name = "lint-css"): Promise<void> {
  await page.getByRole("button", { name: /^Add gate/ }).tap();
  await page.locator("[data-detail-sheet]").getByRole("button", { name: `Add gate ${name}` }).tap();
  await page.locator("[data-detail-sheet]").getByRole("button", { name: "Close" }).tap();
  await page.locator("[data-detail-sheet]").waitFor({ state: "detached" });
  await gateRow(page, name).waitFor();
}
