/**
 * What the Settings page offers to add (`GET /api/settings/suggestions`), as
 * the page draws it, and the settings-PR strip. Pure, so each offer and the
 * strip's states are tested without React.
 *
 * An offer only ever adds to the draft: it fills the same fields a person
 * would type, and the review before the PR shows it like any other edit.
 */
import type { SettingsPrView, SettingsSuggestionsView } from "../contracts";
import type { SetupForm } from "./settings-form-model";

type Step = SetupForm["steps"][number];

/** One entry of the Add step menu: a step filled in, ready to edit. */
export interface SetupPreset {
  id: string;
  label: string;
  /** Why it is offered, in the menu's second line. */
  detail: string;
  step: Step;
}

/** A copy of an env file takes a moment; its limit leaves the budget to the install. */
const COPY_SECONDS = "10";

/** `copy-env` for `.env`, `copy-env-local` for `.env.local`: a kebab name the config takes. */
const copyStepName = (file: string): string => `copy${file.replace(/\./g, "-").replace(/-{2,}/g, "-")}`;

/**
 * The Add step menu's presets: a copy of each untracked env file the main
 * checkout holds, and the install its lockfile names, marked as the
 * dependency install. A preset whose step is already in the draft (by name,
 * or the install by flag) is left out, so the menu never offers a duplicate.
 */
export function setupPresets(suggestions: SettingsSuggestionsView | null, steps: readonly Step[]): SetupPreset[] {
  if (suggestions === null) return [];
  const names = new Set(steps.map((step) => step.name));
  const presets: SetupPreset[] = [];
  for (const file of suggestions.envFiles) {
    const name = copyStepName(file);
    if (names.has(name)) continue;
    presets.push({
      id: name,
      label: `Copy ${file} from the main checkout`,
      detail: "A new worktree has no untracked files.",
      step: { name, command: `cp "$RALPH_MAIN_CHECKOUT/${file}" ${file}`, timeoutSeconds: COPY_SECONDS, installsDependencies: false },
    });
  }
  if (suggestions.install !== null && !names.has("install") && !steps.some((step) => step.installsDependencies)) {
    presets.push({
      id: "install",
      label: "Install dependencies",
      detail: `${suggestions.packageManager} lockfile found`,
      step: { name: "install", command: suggestions.install, timeoutSeconds: "", installsDependencies: true },
    });
  }
  return presets;
}

/** The gates `package.json` suggests that the draft does not have yet, by name. */
export function gateOffers(suggestions: SettingsSuggestionsView | null, gates: readonly { name: string }[]): { name: string; command: string }[] {
  if (suggestions === null) return [];
  const names = new Set(gates.map((gate) => gate.name));
  return suggestions.gates.filter((gate) => !names.has(gate.name));
}

/** Entries to offer for a list field: those not in it yet, in the order given. */
export function listOffers(candidates: readonly string[], current: readonly string[]): string[] {
  return candidates.filter((candidate) => !current.includes(candidate));
}

/** Files that shadow the injected env in most projects: the usual entries of "Files that block startup". */
export const BLOCKING_FILE_OFFERS = [".env.local", ".env.development.local"] as const;

/** How a settings PR stands on the strip. */
export type SettingsPrStage = "open" | "merged";

export interface SettingsPrItem {
  number: number;
  title: string;
  url: string;
  stage: SettingsPrStage;
}

/**
 * The strip's rows: open PRs first, then merged ones the operator has not
 * dismissed. A merged PR's change waits for the loops to restart, which the
 * dashboard cannot see happen, so the operator says when it is done.
 */
export function settingsPrStrip(prs: readonly SettingsPrView[] | null | undefined, dismissed: readonly string[]): SettingsPrItem[] {
  if (prs === null || prs === undefined) return [];
  const item = (pr: SettingsPrView, stage: SettingsPrStage): SettingsPrItem => ({ number: pr.number, title: pr.title, url: pr.url, stage });
  return [
    ...prs.filter((pr) => pr.state === "open").map((pr) => item(pr, "open")),
    ...prs.filter((pr) => pr.state === "merged" && !dismissed.includes(pr.url)).map((pr) => item(pr, "merged")),
  ];
}
