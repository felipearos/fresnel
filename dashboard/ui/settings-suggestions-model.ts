/**
 * What the Settings page offers to add (`GET /api/settings/suggestions`), as
 * the page draws it, and the settings-PR strip. Pure, so each offer and the
 * strip's states are tested without React.
 *
 * An offer only ever adds to the draft: it fills the same fields a person
 * would type, and the review before the PR shows it like any other edit.
 */
import type { ProjectSettingsView, RestartResult, SettingsPrView, SettingsSuggestionsView } from "../contracts";
import { gatesFormList, type FieldProblem, type SettingsDraft, type SetupForm } from "./settings-form-model";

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

/** A project-relative path as the config and a copy step spell it: no leading `./`. */
const relativeName = (path: string): string => path.replace(/^(\.\/)+/, "");

// `cp [-flags] "$RALPH_MAIN_CHECKOUT/<from>" <to>`, quoted or not, braces or not.
const COPY_FROM_MAIN = /(?:^|[;&|]\s*|\s)cp\s+(?:-\S+\s+)*["']?\$\{?RALPH_MAIN_CHECKOUT\}?\/([^"'\s;&|]+)["']?\s+["']?([^"'\s;&|]+)["']?/g;

/**
 * The files a setup step copies into a new worktree from the main checkout,
 * as project-relative paths: what `cp "$RALPH_MAIN_CHECKOUT/<from>" <to>`
 * lands at (`<to>`, or `<from>`'s name when `<to>` is the worktree itself).
 * Read off the command's text, so a copy spelled another way is not seen;
 * the presets are spelled this way.
 */
export function copiedFiles(command: string): string[] {
  const files: string[] = [];
  for (const match of command.matchAll(COPY_FROM_MAIN)) {
    const from = relativeName(match[1] ?? "");
    const to = relativeName(match[2] ?? "");
    files.push(to === "" || to === "." ? (from.split("/").pop() ?? from) : to);
  }
  return files;
}

/**
 * The setup steps that copy in a file "Files that block startup" lists: such
 * a worktree refuses to start (`ralph.sh` exits on it), so every new loop
 * would die. Placed on the step's command, in plain words.
 */
export function copyConflicts(draft: SettingsDraft): FieldProblem[] {
  const blocking = new Set(gatesFormList(draft.gates.refuseFiles).map(relativeName));
  return draft.setup.steps.flatMap((step, index) =>
    copiedFiles(step.command)
      .filter((file) => blocking.has(file))
      .map((file) => {
        const text = `Copies ${file}, which Files that block startup lists: every new loop would refuse to start`;
        return { field: { kind: "step", index, part: "command" } as const, text, message: text };
      }),
  );
}

/**
 * The Add step menu's presets: a copy of each untracked env file the main
 * checkout holds, and the install its lockfile names, marked as the
 * dependency install. A preset whose step is already in the draft (by name,
 * or the install by flag) is left out, so the menu never offers a duplicate,
 * and so is a copy of a file `refuseFiles` lists: copied in, it would stop
 * every new loop from starting.
 */
export function setupPresets(suggestions: SettingsSuggestionsView | null, steps: readonly Step[], refuseFiles: readonly string[] = []): SetupPreset[] {
  if (suggestions === null) return [];
  const names = new Set(steps.map((step) => step.name));
  const blocking = new Set(refuseFiles.map(relativeName));
  const presets: SetupPreset[] = [];
  for (const file of suggestions.envFiles) {
    const name = copyStepName(file);
    if (names.has(name) || blocking.has(file)) continue;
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

/**
 * The blocking files to offer: the usual ones the list lacks, minus any a
 * setup step copies in, which listed would stop every new loop from starting.
 */
export function blockingFileOffers(current: readonly string[], steps: readonly Step[]): string[] {
  const copied = new Set(steps.flatMap((step) => copiedFiles(step.command)));
  return listOffers(BLOCKING_FILE_OFFERS, current).filter((file) => !copied.has(file));
}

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

/**
 * The loops a merged settings PR's restart is for: each roster loop whose
 * worktree is in use (its supervisor alive, or not seen dead), once each, in
 * the worktree list's order. A loop that is not running reads the new config
 * when it next starts, so it needs nothing.
 */
export function runningLoops(view: ProjectSettingsView | null): string[] {
  if (view === null || view.worktrees === null) return [];
  const loops: string[] = [];
  for (const worktree of view.worktrees) {
    if (worktree.use === "in-use" && worktree.loop !== null && !loops.includes(worktree.loop)) loops.push(worktree.loop);
  }
  return loops;
}

export type RestartTone = "good" | "warn" | "bad";

/** One loop's restart answer as the strip lists it: the controls page's own words for each outcome. */
export function restartLine(result: RestartResult): { loop: string; tone: RestartTone; text: string } {
  const look: Record<RestartResult["outcome"], { tone: RestartTone; label: string }> = {
    started: { tone: "good", label: "restarted" },
    "already-running": { tone: "warn", label: "a supervisor was already running" },
    failed: { tone: "bad", label: "stopped, but the start failed" },
    halted: { tone: "warn", label: "halted, nothing was started" },
    "not-for-this-loop": { tone: "bad", label: "went to the wrong loop" },
  };
  const { tone, label } = look[result.outcome] ?? { tone: "warn" as const, label: String(result.outcome) };
  return { loop: result.loop, tone, text: result.outcome === "started" || result.why === "" ? label : `${label}: ${result.why}` };
}
