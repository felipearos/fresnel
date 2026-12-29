/**
 * What the Settings page offers to add (`GET /api/settings/suggestions`), as
 * the page draws it, and the settings-PR strip. Pure, so each offer and the
 * strip's states are tested without React.
 *
 * An offer only ever adds to the draft: it fills the same fields a person
 * would type, and the review before the PR shows it like any other edit.
 */
import type { ProjectSettingsView, RestartResult, SettingsPrView, SettingsSuggestionsView } from "../contracts";
import { gatesFormList, kebabName, type FieldProblem, type SettingsDraft, type SetupForm } from "./settings-form-model";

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

/**
 * `copy-env` for `.env`, `copy-env-local` for `.env.local`: through the same
 * `kebabName` a typed name goes through, so `.env.Production` or
 * `.env.my_local` still make a name the config takes.
 */
const copyStepName = (file: string): string => kebabName(`copy${file.replace(/\./g, "-")}`).replace(/-+$/, "");

/** A project-relative path as the config and a copy step spell it: no leading `./`. */
const relativeName = (path: string): string => path.replace(/^(\.\/)+/, "");

/** One shell word with its quotes removed, and whether it was a control operator (`;`, `&&`, `||`, `|`, `&`). */
type Word = { text: string; operator: boolean };

/**
 * A command line split into words the way a shell would for this purpose:
 * single and double quotes group (and are dropped), an unquoted `#` at the
 * start of a word comments out the rest of the line, `;`, `&`, `|` (and
 * `&&`, `||`) and a newline end a command, and a redirection (`>`, `>>`,
 * `2>`, `&>`, `<`, `2>&1`, `>/dev/null`) is dropped with its target, so it
 * is never read as an operand. No expansion: `$RALPH_MAIN_CHECKOUT` stays as
 * written.
 */
function shellWords(command: string): Word[] {
  const words: Word[] = [];
  let at = 0;

  /** The word from `at`, quotes grouped and dropped; stops at whitespace, an operator or a redirection. */
  const readWord = (): string => {
    let text = "";
    let quote: '"' | "'" | null = null;
    while (at < command.length) {
      const char = command[at]!;
      if (quote !== null) {
        if (char === quote) quote = null;
        else text += char;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (/\s/.test(char) || ";&|<>".includes(char)) {
        break;
      } else {
        text += char;
      }
      at++;
    }
    return text;
  };

  /** A redirection at `at` (its fd, if any, already read): skip the operator and its target. */
  const skipRedirection = (): void => {
    // `>`, `>>`, `<`, `<<`, `>|`, `<>`; then `&N` / `&-` duplicates an fd and has no word target.
    if (command[at] === "&" && command[at + 1] === ">") at++;
    at++;
    while (at < command.length && (command[at] === ">" || command[at] === "<" || command[at] === "|")) at++;
    if (command[at] === "&") {
      at++;
      while (at < command.length && /[0-9-]/.test(command[at]!)) at++;
      return;
    }
    while (at < command.length && /[ \t]/.test(command[at]!)) at++;
    readWord();
  };

  while (at < command.length) {
    const char = command[at]!;
    if (char === "\n" || char === ";" || char === "|" || (char === "&" && command[at + 1] !== ">")) {
      // `&&` and `||` are two of these in a row: an operator either way.
      words.push({ text: char, operator: true });
      at++;
    } else if (/\s/.test(char)) {
      at++;
    } else if (char === "#") {
      // Only at a word's start, which is where the loop always stands: the rest of the line is a comment.
      const newline = command.indexOf("\n", at);
      at = newline === -1 ? command.length : newline;
    } else if (char === ">" || char === "<" || char === "&") {
      skipRedirection();
    } else {
      const start = at;
      const text = readWord();
      // `2>` / `2>>` / `2<`: the digits were the redirection's fd, not a word.
      if ((command[at] === ">" || command[at] === "<") && /^[0-9]+$/.test(command.slice(start, at))) {
        skipRedirection();
        continue;
      }
      words.push({ text, operator: false });
    }
  }
  return words;
}

const MAIN_CHECKOUT = /^\$(?:RALPH_MAIN_CHECKOUT|\{RALPH_MAIN_CHECKOUT\})\//;
// The worktree a step runs in, however the destination spells it.
const HERE = /^(?:\$PWD|\$\{PWD\})(?:\/|$)/;

/** A destination as a project-relative path: the worktree prefix (`./`, `$PWD/`, `${PWD}/`) dropped. */
const destination = (word: string): string => relativeName(word.replace(HERE, ""));

/**
 * The files a setup step copies into a new worktree from the main checkout,
 * as project-relative paths: where each `cp` whose source names
 * `$RALPH_MAIN_CHECKOUT/` lands (its destination, or the source's own name
 * when the destination is the worktree itself or there are several sources).
 * Read off the command's words, so a copy spelled another way is not seen:
 * a warning that helps, never a check that refuses.
 */
export function copiedFiles(command: string): string[] {
  const words = shellWords(command);
  const files: string[] = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    // `cp` at the start of a command only: after an operator, or first.
    if (word.operator || word.text !== "cp" || (at > 0 && !words[at - 1]!.operator)) continue;
    const operands: string[] = [];
    for (let next = at + 1; next < words.length && !words[next]!.operator; next++) {
      const text = words[next]!.text;
      if (operands.length === 0 && text.startsWith("-")) continue;
      operands.push(text);
    }
    if (operands.length < 2) continue;
    const target = destination(operands[operands.length - 1]!);
    const into = target === "" || target === "." || operands.length > 2;
    for (const source of operands.slice(0, -1)) {
      if (!MAIN_CHECKOUT.test(source)) continue;
      const name = source.replace(MAIN_CHECKOUT, "").split("/").pop() ?? "";
      files.push(into ? (target === "" || target === "." ? name : `${target.replace(/\/+$/, "")}/${name}`) : target);
    }
  }
  return files;
}

/**
 * The setup steps that copy in a file "Files that block startup" lists: such
 * a worktree refuses to start (`ralph.sh` exits on it), so every new loop
 * would die. Warnings, placed on the step's command in plain words, that
 * never hold the proposal: they are read off the command's text, which a
 * copy can always spell some other way.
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
 * The Add step menu's presets: a copy of each untracked env file the main checkout
 * holds, and the install its lockfile names, marked as the dependency install. A
 * preset whose step is already in the draft (a copy by the file it copies,
 * whatever the step is called, the install by its flag) is left out, so the menu
 * never offers a duplicate, and so is a copy of a file `refuseFiles` lists: copied
 * in, it would stop every new loop from starting. A name already taken gets a
 * suffix (`-2`).
 */
export function setupPresets(suggestions: SettingsSuggestionsView | null, steps: readonly Step[], refuseFiles: readonly string[] = []): SetupPreset[] {
  if (suggestions === null) return [];
  // Taken names, the draft's and each preset's as it is made: two files can kebab to one name.
  const names = new Set(steps.map((step) => step.name));
  const unique = (base: string): string => {
    let name = base;
    for (let suffix = 2; names.has(name); suffix++) name = `${base}-${suffix}`;
    names.add(name);
    return name;
  };
  // Whether a copy is in the draft is about the file it copies, not what its step is called.
  const copied = new Set(steps.flatMap((step) => copiedFiles(step.command)));
  const blocking = new Set(refuseFiles.map(relativeName));
  const presets: SetupPreset[] = [];
  for (const file of suggestions.envFiles) {
    if (copied.has(file) || blocking.has(file)) continue;
    const name = unique(copyStepName(file));
    presets.push({
      // Keyed by the file: `.env.foo_bar` and `.env.foo-bar` share a name stem, never a key.
      id: `copy:${file}`,
      label: `Copy ${file} from the main checkout`,
      detail: "A new worktree has no untracked files.",
      step: { name, command: `cp "$RALPH_MAIN_CHECKOUT/${file}" ${file}`, timeoutSeconds: COPY_SECONDS, installsDependencies: false },
    });
  }
  if (suggestions.install !== null && !steps.some((step) => step.installsDependencies)) {
    presets.push({
      id: "install",
      label: "Install dependencies",
      detail: `${suggestions.packageManager} lockfile found`,
      step: { name: unique("install"), command: suggestions.install, timeoutSeconds: "", installsDependencies: true },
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

/** Files that shadow the injected env in most projects: the usual entries of "Files that block startup". A fixed list, so it is offered on the remote page too. */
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

/** The strip as one row on a phone (#1039). */
export interface SettingsPrsRow {
  /** Amber only when a merged change waits for the operator; an open PR waits for its review. */
  tone: "warn" | "info";
  title: string;
  detail: string | null;
}

/** What the phone's row says of the strip's items; null when there is nothing to open. */
export function settingsPrsRow(items: readonly SettingsPrItem[]): SettingsPrsRow | null {
  const merged = items.filter((item) => item.stage === "merged").length;
  const open = items.length - merged;
  if (merged > 0) {
    return {
      tone: "warn",
      title: merged === 1 ? "1 merged change waits for a restart" : `${merged} merged changes wait for a restart`,
      detail: open > 0 ? `${open} more open` : null,
    };
  }
  if (open === 0) return null;
  return open === 1
    ? { tone: "info", title: "1 settings PR is open", detail: "It applies once merged and the loops restart" }
    : { tone: "info", title: `${open} settings PRs are open`, detail: "They apply once merged and the loops restart" };
}

/** The phone sheet's order: the merged ones first, since they are what its button is for. */
export function settingsPrsSheetOrder(items: readonly SettingsPrItem[]): SettingsPrItem[] {
  return [...items.filter((item) => item.stage === "merged"), ...items.filter((item) => item.stage === "open")];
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
