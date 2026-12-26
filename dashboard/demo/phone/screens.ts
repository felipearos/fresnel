/**
 * Every screen the phone suite knows, put together from the
 * `<screen>.screen.ts` files of this folder. They are found by name and listed
 * nowhere: a list would be one more place where two phone tickets conflict (#1155).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { budgetLine } from "../phone-audit";
import { ofProject, type Screen, type Sheet } from "./screen";

const SUFFIX = ".screen.ts";

/** The screens by the name of their file, in its order. */
export const PHONE_SCREENS: Readonly<Record<string, Screen>> = Object.fromEntries(
  await Promise.all(
    readdirSync(import.meta.dirname)
      .filter((file) => file.endsWith(SUFFIX))
      .sort()
      .map(async (file) => [file.slice(0, -SUFFIX.length), ((await import(join(import.meta.dirname, file))) as { default: Screen }).default] as const),
  ),
);

const all = Object.values(PHONE_SCREENS);

/** Every page the suite measures, by its address. */
export const PHONE_PAGES: readonly string[] = all.flatMap(({ pages }) => pages);

/** The pages of tabs. */
export const TABBED = all.flatMap(({ tabs = [] }) => tabs);

export const KNOWN_FAULTS: readonly string[] = all.flatMap(({ knownFaults = [] }) => knownFaults);

export const SHEETS: readonly Sheet[] = all.flatMap(({ sheets = [] }) => sheets);

/** The screens' budgets as one. A line two screens give would be decided by the order of their files, so it is an error. */
export function oneBudget(screens: Readonly<Record<string, Pick<Screen, "budget">>>): Record<string, number> {
  const givenBy = new Map<string, string>();
  const budget: Record<string, number> = {};
  for (const [name, screen] of Object.entries(screens)) {
    for (const [line, length] of Object.entries(screen.budget ?? {})) {
      const other = givenBy.get(line);
      if (other !== undefined) throw new Error(`${line} has a budget in ${other}${SUFFIX} and in ${name}${SUFFIX}`);
      givenBy.set(line, name);
      budget[line] = length;
    }
  }
  return budget;
}

export const PHONE_BUDGET: Readonly<Record<string, number>> = oneBudget(PHONE_SCREENS);

/** The lines `PHONE_BUDGET` must have: every page, every tab, every view. */
export const BUDGETED: readonly string[] = [
  ...PHONE_PAGES.map((path) => budgetLine(path)),
  ...TABBED.flatMap(({ page, tabs }) => tabs.map((tab) => budgetLine(ofProject(page), { tab }))),
  ...all.flatMap(({ views = [] }) => views.flatMap(({ page, names }) => names.map((tab) => budgetLine(page, { tab })))),
];

/** The lines of sheets, which are checked beside the list of the sheets. */
export const SHEET_BUDGETS = Object.keys(PHONE_BUDGET).filter((line) => /^\S+ sheet /.test(line));
