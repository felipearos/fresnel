/**
 * The Settings page's Edit form (#691): its draft, its checks and what a
 * proposal came to, kept apart from the React so they are tested without a DOM.
 *
 * The checks are a hand-kept copy of `loop/project-config.ts`'s read of
 * `displayName`, `baseBranch` and the gate keys, message for message: the
 * page may not import the harness, and a form that offers Save for what the
 * proposal then refuses is two rules. `settings-form-parity.test.ts` runs
 * both over the same cases.
 */
import { jsonbTextBytes, RELAYED_COMMAND_BODY_MAX_BYTES, type ProjectEdit, type ProjectSettingsView, type ProposeProjectResult, type SetWorktreesResult } from "../contracts";
import type { Tone } from "./agents-model";
import type { FormFields } from "./form-draft-session";

export interface ProjectForm {
  displayName: string;
  baseBranch: string;
}

// The harness's own patterns, copied: see project-config.ts's BRANCH and ONE_LINE_BREAK.
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const ONE_LINE_BREAK = /[\n\r]/;

/**
 * The draft from the checkout's config, as `GET /api/settings` reads it, not
 * the base branch's: the server diffs the edit against the fetched base and
 * refuses "nothing to change" itself. A config without a display name seeds
 * an empty input.
 */
export function projectFormFromView(view: ProjectSettingsView): ProjectForm {
  return { displayName: view.config?.displayName ?? "", baseBranch: view.config?.baseBranch ?? "" };
}

function displayNameProblem(value: string): string | null {
  return value.trim() !== "" && !ONE_LINE_BREAK.test(value) ? null : "'displayName' must be a non-empty single-line string";
}

function baseBranchProblem(value: string): string | null {
  return BRANCH.test(value) ? null : "'baseBranch' must be a branch name";
}

/** Every reason the harness would refuse these values, in its words and its order. */
export function projectFormProblems(form: ProjectForm): string[] {
  return [baseBranchProblem(form.baseBranch), displayNameProblem(form.displayName)].filter(
    (problem): problem is string => problem !== null,
  );
}

/**
 * Only the keys the draft changes, or null when it changes nothing (and Save
 * has nothing to propose). An unchanged key is left out so the PR carries
 * only the operator's edit.
 */
export function projectEditFromForm(form: ProjectForm, view: ProjectSettingsView): ProjectEdit | null {
  const seed = projectFormFromView(view);
  const edit: ProjectEdit = {};
  if (form.displayName !== seed.displayName) edit.displayName = form.displayName;
  if (form.baseBranch !== seed.baseBranch) edit.baseBranch = form.baseBranch;
  return Object.keys(edit).length === 0 ? null : edit;
}

/**
 * The problems of the keys the draft would send. A config with no display
 * name seeds an empty input, which the full check refuses; left untouched it
 * is not sent, so it must not block a base-branch edit.
 */
export function projectEditProblems(form: ProjectForm, view: ProjectSettingsView): string[] {
  const edit = projectEditFromForm(form, view);
  if (edit === null) return [];
  return [
    edit.baseBranch === undefined ? null : baseBranchProblem(edit.baseBranch),
    edit.displayName === undefined ? null : displayNameProblem(edit.displayName),
  ].filter((problem): problem is string => problem !== null);
}

/**
 * The config keys the Gates form (#692) edits. The page may not import the
 * harness's `GATE_EDIT_KEYS`; `settings-form-parity.test.ts` pins the two
 * together, so a gate-related key the harness adds fails until this form
 * edits it too.
 */
export const GATES_FORM_KEYS = ["gates", "requiredChecks", "refuseFiles"] as const;

/** The Gates form's draft: the gates as rows, the two lists as textareas, one entry per line. */
export interface GatesForm {
  gates: { name: string; command: string }[];
  requiredChecks: string;
  refuseFiles: string;
}

// The harness's own gate-name pattern and reserved names, copied: see
// project-config.ts's GATE_NAME and RESERVED_GATE_NAMES (the parity test pins the list).
const GATE_NAME = /^[a-z][a-z0-9-]*$/;
export const RESERVED_GATE_NAMES: readonly string[] = ["env", "names", "rate-limit-max-seconds", "retry-max", "retry-max-seconds", "retry-seconds"];
/** The variable the harness exports a gate's command under. */
export const gateVar = (name: string): string => `RALPH_GATE_${name.toUpperCase().replace(/-/g, "_")}`;

export function gatesFormFromView(view: ProjectSettingsView): GatesForm {
  const config = view.config;
  return {
    gates: (config?.gates ?? []).map((gate) => ({ ...gate })),
    requiredChecks: (config?.requiredChecks ?? []).join("\n"),
    refuseFiles: (config?.refuseFiles ?? []).join("\n"),
  };
}

/**
 * A textarea as the list it stands for. Blank lines and the spaces around an
 * entry are dropped: they are how a textarea is typed in, not entries the
 * operator meant to send.
 */
export function gatesFormList(text: string): string[] {
  return text
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export function gatesFormLists(form: GatesForm): { requiredChecks: string[]; refuseFiles: string[] } {
  return { requiredChecks: gatesFormList(form.requiredChecks), refuseFiles: gatesFormList(form.refuseFiles) };
}

/**
 * `path.normalize` for a relative POSIX path, without node:path (the page runs
 * in a browser): only whether the result climbs out matters here.
 */
function climbsOut(value: string): boolean {
  const kept: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === ".." && kept.length > 0 && kept[kept.length - 1] !== "..") kept.pop();
    else kept.push(segment);
  }
  return kept[0] === "..";
}

// A copy of project-config.ts's relativePathProblem, message for message.
function relativePathProblem(value: string): string | null {
  if (value.trim() === "") return "must be a non-empty string";
  if (/[\s\0]/.test(value)) return "must not contain whitespace";
  if (value.startsWith("/")) return "must be relative to the project root";
  if (climbsOut(value)) return "must stay inside the project";
  return null;
}

// The server's own checks (dashboard/agents.ts's gateNameProblems): the
// config's name → command object cannot hold an empty or a repeated name.
export function gateListProblems(gates: GatesForm["gates"]): string[] {
  const problems: string[] = [];
  gates.forEach((gate, index) => {
    if (gate.name.trim() === "") problems.push(`gate name ${index + 1} must not be empty`);
  });
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of gates) {
    if (name.trim() === "") continue;
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  for (const name of repeated) problems.push(`gate name '${name}' is listed more than once`);
  return problems;
}

// Deduplicated: two rows sharing a bad name are one entry in the harness's
// name -> command object, so it names the problem once, and so does the form.
function gatesProblems(gates: GatesForm["gates"]): string[] {
  const problems = gateListProblems(gates);
  for (const { name, command } of gates) {
    // An empty name is already refused above; the harness's checks are of a named gate.
    if (name.trim() === "") continue;
    if (!GATE_NAME.test(name)) problems.push(`gate name '${name}' must be lowercase kebab-case`);
    else if (RESERVED_GATE_NAMES.includes(name)) problems.push(`gate name '${name}' is reserved: the harness exports its own ${gateVar(name)}`);
    if (command.trim() === "" || ONE_LINE_BREAK.test(command)) problems.push(`'gates.${name}' must be a one-line command`);
  }
  return [...new Set(problems)];
}

function requiredChecksProblems(checks: string[]): string[] {
  // One message for the whole list, as the harness gives it. After the split
  // no entry is blank or multi-line, so this holds only for a list built by hand.
  return checks.every((name) => name.trim() !== "" && !ONE_LINE_BREAK.test(name)) ? [] : ["'requiredChecks' must be an array of check names"];
}

function refuseFilesProblems(paths: string[]): string[] {
  return paths.flatMap((path, index) => {
    const problem = relativePathProblem(path);
    return problem === null ? [] : [`'refuseFiles[${index}]' ${problem}`];
  });
}

/** Every reason the server or the harness would refuse this draft, all at once, in their words. */
export function gatesFormProblems(form: GatesForm): string[] {
  const lists = gatesFormLists(form);
  return [...refuseFilesProblems(lists.refuseFiles), ...requiredChecksProblems(lists.requiredChecks), ...gatesProblems(form.gates)];
}

const sameList = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): boolean =>
  a.length === b.length && a.every((item, index) => same(item, b[index] as T));

/**
 * Only the keys the draft changes, or null when it changes nothing. Lists
 * are compared by value and order: reordering gates changes the order they
 * run in, so it is an edit.
 */
export function gatesEditFromForm(form: GatesForm, view: ProjectSettingsView): ProjectEdit | null {
  const seed = gatesFormFromView(view);
  const lists = gatesFormLists(form);
  const seedLists = gatesFormLists(seed);
  const edit: ProjectEdit = {};
  if (!sameList(form.gates, seed.gates, (a, b) => a.name === b.name && a.command === b.command)) {
    edit.gates = form.gates.map((gate) => ({ ...gate }));
  }
  if (!sameList(lists.requiredChecks, seedLists.requiredChecks, (a, b) => a === b)) edit.requiredChecks = lists.requiredChecks;
  if (!sameList(lists.refuseFiles, seedLists.refuseFiles, (a, b) => a === b)) edit.refuseFiles = lists.refuseFiles;
  return Object.keys(edit).length === 0 ? null : edit;
}

/** The problems of the keys the draft would send, as `projectEditProblems` does for its form. */
export function gatesEditProblems(form: GatesForm, view: ProjectSettingsView): string[] {
  const edit = gatesEditFromForm(form, view);
  if (edit === null) return [];
  return [
    ...(edit.refuseFiles === undefined ? [] : refuseFilesProblems(edit.refuseFiles)),
    ...(edit.requiredChecks === undefined ? [] : requiredChecksProblems(edit.requiredChecks)),
    ...(edit.gates === undefined ? [] : gatesProblems(edit.gates)),
  ];
}

/**
 * The config keys the Worktree setup form (#694) edits, pinned to the
 * harness's `WORKTREE_SETUP_EDIT_KEYS` by `settings-form-parity.test.ts`.
 */
export const WORKTREE_SETUP_FORM_KEYS = ["worktreeSetup"] as const;

/**
 * The Worktree setup form's draft: one row per step, in the order they run.
 * The limit is the text its input holds; blank means the harness's default.
 */
export interface SetupForm {
  steps: { name: string; command: string; timeoutSeconds: string; installsDependencies: boolean }[];
}

// Copied, not imported: project-config.ts's WORKTREE_SETUP_MAX_SECONDS and
// WORKTREE_SETUP_DEFAULT_SECONDS. The sum cap exists because the dashboard runs
// every step inside one request its server drops after 255 s idle.
export const SETUP_MAX_SECONDS = 150;
export const SETUP_DEFAULT_SECONDS = 120;

export function setupFormFromView(view: ProjectSettingsView): SetupForm {
  return {
    steps: (view.config?.worktreeSetup ?? []).map((step) => ({
      name: step.name,
      command: step.command,
      timeoutSeconds: String(step.timeoutSeconds),
      installsDependencies: step.installsDependencies,
    })),
  };
}

/**
 * The limit a row's input stands for, as it would sit in the config: absent
 * when blank (the default), a number when the text reads as one, else the text
 * itself, which the harness then refuses as not a whole number.
 */
export function setupTimeoutValue(text: string): number | string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : text;
}

const validLimit = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= SETUP_MAX_SECONDS;

/** Every step's limit summed, the default for a blank one; a bad limit counts nothing, as in the harness. */
export function setupTotalSeconds(form: SetupForm): number {
  return form.steps.reduce((total, step) => {
    const limit = setupTimeoutValue(step.timeoutSeconds);
    if (limit === undefined) return total + SETUP_DEFAULT_SECONDS;
    return validLimit(limit) ? total + limit : total;
  }, 0);
}

// A copy of project-config.ts's worktreeSetupProblems, message for message,
// for the steps a form can build (always objects, no unknown keys, a boolean flag).
function setupStepsProblems(steps: SetupForm["steps"]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  steps.forEach((step, index) => {
    const at = `worktreeSetup[${index}]`;
    if (!GATE_NAME.test(step.name)) {
      problems.push(`'${at}.name' must be lowercase kebab-case; got ${JSON.stringify(step.name)}`);
    } else if (seen.has(step.name)) {
      problems.push(`'${at}.name' '${step.name}' is a duplicate; every step needs its own name`);
    } else {
      seen.add(step.name);
    }
    if (step.command.trim() === "" || ONE_LINE_BREAK.test(step.command)) problems.push(`'${at}.command' must be a one-line command`);
    const limit = setupTimeoutValue(step.timeoutSeconds);
    if (limit !== undefined && !validLimit(limit)) {
      problems.push(`'${at}.timeoutSeconds' must be a whole number of seconds from 1 to ${SETUP_MAX_SECONDS}; got ${JSON.stringify(limit)}`);
    }
  });
  const total = setupTotalSeconds({ steps });
  if (total > SETUP_MAX_SECONDS) {
    problems.push(
      `'worktreeSetup' may take at most ${SETUP_MAX_SECONDS} s in all (every step's 'timeoutSeconds', ${SETUP_DEFAULT_SECONDS} when unset), ` +
        `because the dashboard runs the steps inside one request and its server times out an idle request at 255 s; these add up to ${total} s`,
    );
  }
  return problems;
}

/** Every reason the harness would refuse this draft, all at once, in its words and order. */
export function setupFormProblems(form: SetupForm): string[] {
  return setupStepsProblems(form.steps);
}

/**
 * The edit Save sends, or null when the draft holds the seed's steps by value
 * and order (reordering changes the order they run in, so it is an edit, and
 * so is an emptied list: it clears the steps). The steps go out complete, a
 * blank limit as the default, since the route takes all four keys.
 */
export function setupEditFromForm(form: SetupForm, view: ProjectSettingsView): ProjectEdit | null {
  const seed = setupFormFromView(view);
  const limitOf = (text: string): number | string => setupTimeoutValue(text) ?? SETUP_DEFAULT_SECONDS;
  const same = sameList(
    form.steps,
    seed.steps,
    (a, b) =>
      a.name === b.name && a.command === b.command && limitOf(a.timeoutSeconds) === limitOf(b.timeoutSeconds) && a.installsDependencies === b.installsDependencies,
  );
  if (same) return null;
  return {
    worktreeSetup: form.steps.map((step) => ({
      name: step.name,
      command: step.command,
      // Only sent once the problems are empty, so the limit is a whole number here.
      timeoutSeconds: limitOf(step.timeoutSeconds) as number,
      installsDependencies: step.installsDependencies,
    })),
  };
}

/** The problems of the draft when it would send anything, as `gatesEditProblems` does for its form. */
export function setupEditProblems(form: SetupForm, view: ProjectSettingsView): string[] {
  return setupEditFromForm(form, view) === null ? [] : setupFormProblems(form);
}

export interface ProjectSaveNotice {
  tone: Tone;
  text: string;
  url?: string;
}

/**
 * A PR that opened with warnings (a required check nothing has reported, say)
 * is not refused, but it is not plainly good either: the operator should read
 * them before merging.
 */
function withWarnings(text: string, url: string, warnings: readonly string[]): ProjectSaveNotice {
  if (warnings.length === 0) return { tone: "good", text, url };
  return { tone: "warn", text: `${text} Warnings: ${warnings.join("; ")}`, url };
}

export function projectSaveNotice(result: ProposeProjectResult): ProjectSaveNotice {
  switch (result.outcome) {
    case "proposed":
      return withWarnings("Proposed. The change applies once the PR is merged and the loops are restarted.", result.pr.url, result.warnings);
    case "reused":
      return withWarnings("A PR for this change is already open. It applies once that PR is merged and the loops are restarted.", result.pr.url, result.warnings);
    case "refused":
      return { tone: "bad", text: `Not proposed: ${result.why}` };
    case "pr-failed":
      return { tone: "warn", text: `The settings branch may be pushed, but the PR was not opened: ${result.why}` };
    case "saved":
      return { tone: "good", text: "Saved." };
  }
}

/**
 * The shape checks only, in `checkWorktreesFolder`'s words where it has them:
 * whether the folder is writable or inside another project's checkout only
 * the server can tell. The text is checked as sent, untrimmed, so the page
 * and the server see the same string; `settings-form-parity.test.ts` holds the
 * wording to the server's.
 */
export function worktreesFolderProblems(text: string): string[] {
  if (text.trim() === "") return ["enter a folder, or use the default"];
  if (!text.startsWith("/")) return [`must be an absolute path; got '${text}'`];
  return [];
}

export function worktreesSaveNotice(result: SetWorktreesResult): ProjectSaveNotice {
  return {
    tone: "good",
    text: `Saved: new worktrees go in ${result.worktreesDir}${result.worktreesDefault ? " (default)" : ""}`,
  };
}

/* ------------------------------------------------------- the shared draft */

/**
 * The Settings page's one draft: the Project fields, the Gates band and the
 * Worktree setup steps are edited in place and proposed together, as one
 * config PR, so renaming a project and adding a gate is one PR to merge
 * rather than two that touch the same file.
 */
export interface SettingsDraft {
  project: ProjectForm;
  gates: GatesForm;
  setup: SetupForm;
}

export function settingsDraftFromView(view: ProjectSettingsView): SettingsDraft {
  return { project: projectFormFromView(view), gates: gatesFormFromView(view), setup: setupFormFromView(view) };
}

/** Every key the draft changes, merged into the one body `POST /api/settings/project` takes; null when it changes nothing. */
export function settingsEditFromDraft(draft: SettingsDraft, view: ProjectSettingsView): ProjectEdit | null {
  const edit: ProjectEdit = {
    ...projectEditFromForm(draft.project, view),
    ...gatesEditFromForm(draft.gates, view),
    ...setupEditFromForm(draft.setup, view),
  };
  return Object.keys(edit).length === 0 ? null : edit;
}

/** The problems of every key the draft would send, in the server's words. */
export function settingsEditProblems(draft: SettingsDraft, view: ProjectSettingsView): string[] {
  return [...projectEditProblems(draft.project, view), ...gatesEditProblems(draft.gates, view), ...setupEditProblems(draft.setup, view)];
}

type EditKey = keyof ProjectEdit;

const CHANGE_ORDER: readonly EditKey[] = ["displayName", "baseBranch", "gates", "requiredChecks", "refuseFiles", "worktreeSetup"];

export const SETTINGS_KEY_LABELS: Record<EditKey, string> = {
  displayName: "Display name",
  baseBranch: "Base branch",
  gates: "Gates",
  requiredChecks: "Required CI checks",
  refuseFiles: "Files that block startup",
  worktreeSetup: "Worktree setup",
};

/**
 * One changed key as the review dialog lists it: the lines it drops and adds,
 * or that only its order moved, and how many changes it makes (`count`): a
 * scalar is one, a gate or step added, removed or edited is one each, and so
 * is a list entry added or removed; a list only reordered is one. When the
 * order moved (`reordered`), alone or with other changes, the review shows
 * `before` and `after` whole beside the lines dropped and added.
 */
export interface ChangeRow {
  key: EditKey;
  label: string;
  removed: string[];
  added: string[];
  reordered: boolean;
  /** The whole list before and after, in order: what a reorder shows, since it has no line to drop or add. */
  before: string[];
  after: string[];
  count: number;
}

const stepLine = (step: { name: string; command: string; timeoutSeconds: number; installsDependencies: boolean }): string =>
  `${step.name}: ${step.command} (${step.timeoutSeconds} s${step.installsDependencies ? ", dependency install" : ""})`;

/** A gate or step as `[name, line]`, so a count can match entries by name and still tell an edit by its line. */
function entriesOf(key: EditKey, source: ProjectEdit | NonNullable<ProjectSettingsView["config"]>): [string, string][] {
  switch (key) {
    case "displayName":
    case "baseBranch": {
      const value = source[key];
      return value === undefined || value === null ? [] : [[value, value]];
    }
    case "gates":
      return (source.gates ?? []).map((gate) => [gate.name, `${gate.name}: ${gate.command}`]);
    case "requiredChecks":
    case "refuseFiles":
      return (source[key] ?? []).map((entry) => [entry, entry]);
    case "worktreeSetup":
      return (source.worktreeSetup ?? []).map((step) => [
        step.name,
        stepLine({ ...step, timeoutSeconds: step.timeoutSeconds ?? SETUP_DEFAULT_SECONDS, installsDependencies: step.installsDependencies ?? false }),
      ]);
  }
}

/** `from` less `less`, as multisets: a line listed twice and dropped once is dropped once. */
function multisetMinus(from: readonly string[], less: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const line of less) left.set(line, (left.get(line) ?? 0) + 1);
  return from.filter((line) => {
    const count = left.get(line) ?? 0;
    if (count === 0) return true;
    left.set(line, count - 1);
    return false;
  });
}

/**
 * Whether the entries both sides keep stand in a different order, matched by
 * name: a gate or step edited in place keeps its name, so an edit alone is
 * no reorder, while one moved alongside an edit, an addition or a removal is.
 */
function orderChanged(before: [string, string][], after: [string, string][]): boolean {
  const beforeNames = before.map(([name]) => name);
  const afterNames = after.map(([name]) => name);
  const kept = (names: string[], other: string[]): string[] => multisetMinus(names, multisetMinus(names, other));
  const a = kept(beforeNames, afterNames);
  const b = kept(afterNames, beforeNames);
  return a.some((name, index) => name !== b[index]);
}

/** How many changes one key's edit makes; see `ChangeRow.count`. */
function changeCount(key: EditKey, before: [string, string][], after: [string, string][], removed: string[], added: string[]): number {
  if (key === "displayName" || key === "baseBranch") return 1;
  let count: number;
  if (key === "gates" || key === "worktreeSetup") {
    // By name: a gate whose command changed is one edit, not a removal and an addition.
    const nameOf = (line: string, side: [string, string][]): string => side.find(([, entry]) => entry === line)?.[0] ?? line;
    const removedNames = removed.map((line) => nameOf(line, before));
    const addedNames = added.map((line) => nameOf(line, after));
    const edited = multisetMinus(addedNames, multisetMinus(addedNames, removedNames)).length;
    count = removedNames.length + addedNames.length - edited;
  } else {
    count = removed.length + added.length;
  }
  // A list the edit only reordered still changes the order its entries run in.
  return Math.max(count, 1);
}

/** The edit as review rows, old against new, in the order the server's PR names the keys. */
export function settingsChangeRows(edit: ProjectEdit | null, view: ProjectSettingsView): ChangeRow[] {
  if (edit === null || view.config === null) return [];
  const config = view.config;
  return CHANGE_ORDER.filter((key) => edit[key] !== undefined).map((key) => {
    const before = entriesOf(key, config);
    const after = entriesOf(key, edit);
    const removed = multisetMinus(
      before.map(([, line]) => line),
      after.map(([, line]) => line),
    );
    const added = multisetMinus(
      after.map(([, line]) => line),
      before.map(([, line]) => line),
    );
    return {
      key,
      label: SETTINGS_KEY_LABELS[key],
      removed,
      added,
      reordered: orderChanged(before, after),
      before: before.map(([, line]) => line),
      after: after.map(([, line]) => line),
      count: changeCount(key, before, after, removed, added),
    };
  });
}

/** Every change the rows make, for the foot bar's "N changes". */
export const settingsChangeTotal = (rows: readonly ChangeRow[]): number => rows.reduce((total, row) => total + row.count, 0);

/** The same count per band, for the section nav's badges. */
export function settingsSectionChanges(rows: readonly ChangeRow[]): { project: number; gates: number; worktrees: number } {
  const sum = (keys: readonly EditKey[]): number => settingsChangeTotal(rows.filter((row) => keys.includes(row.key)));
  return { project: sum(["displayName", "baseBranch"]), gates: sum(["gates", "requiredChecks", "refuseFiles"]), worktrees: sum(["worktreeSetup"]) };
}

/**
 * The draft carried onto a new snapshot, three ways per key with the snapshot
 * it was seeded from as the base: a key the operator left as it was follows
 * the new snapshot (a base branch changed elsewhere, a gate merged since);
 * a key they edited keeps their edit. Without this, an edit of one key would
 * send every other key's old value back and silently revert it.
 */
export function rebaseSettingsDraft(draft: SettingsDraft, from: ProjectSettingsView, to: ProjectSettingsView): SettingsDraft {
  return mergeSettingsDrafts(draft, settingsDraftFromView(from), settingsDraftFromView(to));
}

/**
 * The draft once a proposal of `submitted` succeeded: what was sent now
 * lives in its PR, so every key still as it was sent goes back to what the
 * loops read, while a key edited after Send (the request takes a few
 * seconds) keeps that later edit. `view` must be the newest snapshot the
 * draft was rebased onto, not the one at Send: settled to an older value, a
 * sent key would read as an unsent edit against the newer snapshot.
 */
export function settledSettingsDraft(current: SettingsDraft, submitted: SettingsDraft, view: ProjectSettingsView): SettingsDraft {
  return mergeSettingsDrafts(current, submitted, settingsDraftFromView(view));
}

/* The per-key equality the merge and the change count share: a key is "the same" by these, or it is a change. */
const sameText = (a: string, b: string): boolean => a === b;
const sameLines = (a: string, b: string): boolean => sameList(gatesFormList(a), gatesFormList(b), sameText);
const sameGates = (a: GatesForm["gates"], b: GatesForm["gates"]): boolean => sameList(a, b, (x, y) => x.name === y.name && x.command === y.command);
const stepLimit = (text: string): number | string => setupTimeoutValue(text) ?? SETUP_DEFAULT_SECONDS;
const sameSteps = (a: SetupForm["steps"], b: SetupForm["steps"]): boolean =>
  sameList(
    a,
    b,
    (x, y) => x.name === y.name && x.command === y.command && stepLimit(x.timeoutSeconds) === stepLimit(y.timeoutSeconds) && x.installsDependencies === y.installsDependencies,
  );

/** Three ways per key: `mine` where it differs from `base`, else `theirs`. */
function mergeSettingsDrafts(draft: SettingsDraft, base: SettingsDraft, next: SettingsDraft): SettingsDraft {
  const pick = <T>(mine: T, theirs: T, original: T, same: (a: T, b: T) => boolean): T => (same(mine, original) ? theirs : mine);
  return {
    project: {
      displayName: pick(draft.project.displayName, next.project.displayName, base.project.displayName, sameText),
      baseBranch: pick(draft.project.baseBranch, next.project.baseBranch, base.project.baseBranch, sameText),
    },
    gates: {
      gates: pick(draft.gates.gates, next.gates.gates, base.gates.gates, sameGates),
      requiredChecks: pick(draft.gates.requiredChecks, next.gates.requiredChecks, base.gates.requiredChecks, sameLines),
      refuseFiles: pick(draft.gates.refuseFiles, next.gates.refuseFiles, base.gates.refuseFiles, sameLines),
    },
    setup: { steps: pick(draft.setup.steps, next.setup.steps, base.setup.steps, sameSteps) },
  };
}

/** The keys that differ between two drafts, by the merge's own per-key equality; 0 = the same draft. */
export function settingsDraftChangedCount(a: SettingsDraft, b: SettingsDraft): number {
  const same = [
    sameText(a.project.displayName, b.project.displayName),
    sameText(a.project.baseBranch, b.project.baseBranch),
    sameGates(a.gates.gates, b.gates.gates),
    sameLines(a.gates.requiredChecks, b.gates.requiredChecks),
    sameLines(a.gates.refuseFiles, b.gates.refuseFiles),
    sameSteps(a.setup.steps, b.setup.steps),
  ];
  return same.filter((key) => !key).length;
}

/** The settings form's fields for the form draft session (#332): the merge per key is its rebase and its after-save rule. */
export const settingsFields: FormFields<ProjectSettingsView, SettingsDraft, ProjectEdit, ProposeProjectResult> = {
  fromView: settingsDraftFromView,
  changedCount: settingsDraftChangedCount,
  problems: (form, view) => (view === undefined ? [] : settingsEditProblems(form, view)),
  body: (form, view) => (view === undefined || view.config === null ? null : settingsEditFromDraft(form, view)),
  notSaved(form, view) {
    // No config to propose against: the edit is not "nothing", the config is unreadable.
    if (view !== undefined && view.config === null) return { tone: "bad", text: "Not proposed: the config could not be read" };
    const problems = view === undefined ? [] : settingsEditProblems(form, view);
    return { tone: "bad", text: `Not proposed: ${problems.length > 0 ? problems.join("; ") : "nothing has changed"}` };
  },
  // An answer without an outcome is not one the form can read: the session refuses it as empty.
  answer: (value) =>
    typeof value === "object" && value !== null && (value as { outcome?: unknown }).outcome !== undefined ? (value as ProposeProjectResult) : null,
  // Proposed or reused: the PR holds what was sent, so the after-save rule takes those keys back to the view.
  settle: (answer) => ({ landed: answer.outcome === "proposed" || answer.outcome === "reused", notice: projectSaveNotice(answer) }),
  rebase: rebaseSettingsDraft,
  afterSave: settledSettingsDraft,
  // A proposal's answer stays until the operator dismisses it, not cleared by the next keystroke.
  keepsOutcome: true,
};

/**
 * A typed gate or step name as the harness takes it: lowercase, words joined
 * by dashes, nothing else. Run on every keystroke, so a trailing dash stays
 * (the next letter follows it); a leading one, which no name may start with, goes.
 */
export function kebabName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+/, "");
}

export type RowState = "same" | "changed" | "new";

/** Whether a gate row is the saved gate of its name, an edit of it, or a gate the config does not have. */
export function gateRowState(row: GatesForm["gates"][number], seed: readonly GatesForm["gates"][number][]): RowState {
  const saved = seed.find((gate) => gate.name === row.name);
  if (saved === undefined) return "new";
  return saved.command === row.command ? "same" : "changed";
}

/** As `gateRowState`, for a setup step; a blank limit is the default, as the edit sends it. */
export function stepRowState(row: SetupForm["steps"][number], seed: SetupForm["steps"]): RowState {
  const saved = seed.find((step) => step.name === row.name);
  if (saved === undefined) return "new";
  const limit = (text: string): number | string => setupTimeoutValue(text) ?? SETUP_DEFAULT_SECONDS;
  const same =
    saved.command === row.command && limit(saved.timeoutSeconds) === limit(row.timeoutSeconds) && saved.installsDependencies === row.installsDependencies;
  return same ? "same" : "changed";
}

/** Each step's share of the setup budget, as the stacked bar draws it. */
export function setupBudget(form: SetupForm): { segments: { name: string; seconds: number }[]; total: number; max: number; over: boolean } {
  const segments = form.steps.map((step) => {
    const limit = setupTimeoutValue(step.timeoutSeconds);
    return { name: step.name, seconds: limit === undefined ? SETUP_DEFAULT_SECONDS : validLimit(limit) ? limit : 0 };
  });
  const total = setupTotalSeconds(form);
  return { segments, total, max: SETUP_MAX_SECONDS, over: total > SETUP_MAX_SECONDS };
}

/* --------------------------------------------- problems, on their fields */

export type ProblemField =
  | { kind: "displayName" }
  | { kind: "baseBranch" }
  | { kind: "gate"; index: number; part: "name" | "command" }
  | { kind: "requiredChecks" }
  | { kind: "refuseFiles"; index: number }
  | { kind: "step"; index: number; part: "name" | "command" | "timeoutSeconds" }
  | { kind: "setupTotal" }
  | { kind: "other" };

/** A problem on the field that caused it: `text` in plain words for the page, `message` in the server's. */
export interface FieldProblem {
  field: ProblemField;
  text: string;
  message: string;
}

/** The settings section a problem's field is on; null for one on no field. */
export function fieldSettingsSection(field: ProblemField): "general" | "gates" | "worktrees" | null {
  switch (field.kind) {
    case "displayName":
    case "baseBranch":
      return "general";
    case "gate":
    case "requiredChecks":
    case "refuseFiles":
      return "gates";
    case "step":
    case "setupTotal":
      return "worktrees";
    case "other":
      return null;
  }
}

// relativePathProblem's four answers, as an operator reads them.
const REFUSE_PATH_WORDS: Record<string, string> = {
  "must be a non-empty string": "An empty path",
  "must not contain whitespace": "no spaces in a path",
  "must be relative to the project root": "use a path inside the project, without a leading /",
  "must stay inside the project": "the path climbs out of the project",
};

function refusePathWords(path: string, problem: string): string {
  const words = REFUSE_PATH_WORDS[problem] ?? problem;
  return path === "" ? words : `${path}: ${words}`;
}

const NAME_RULE = "Use lowercase letters, digits and dashes, starting with a letter";

/**
 * The server-worded problems (the parity checks keep that wording) placed
 * on the fields they are about, with words an operator reads at a glance. A
 * gate problem names the gate, not its row, so it lands on every row of that
 * name; a message this does not know stays whole, on no field.
 */
export function fieldProblems(messages: readonly string[], draft: SettingsDraft): FieldProblem[] {
  const out: FieldProblem[] = [];
  const gateRows = (name: string): number[] =>
    draft.gates.gates.flatMap((gate, index) => (gate.name === name ? [index] : []));
  const onGates = (message: string, name: string, part: "name" | "command", text: string): void => {
    const rows = gateRows(name);
    if (rows.length === 0) out.push({ field: { kind: "other" }, text: message, message });
    for (const index of rows) out.push({ field: { kind: "gate", index, part }, text, message });
  };
  for (const message of messages) {
    let match: RegExpMatchArray | null;
    if (message.startsWith("'displayName' ")) out.push({ field: { kind: "displayName" }, text: "Enter a name, on one line", message });
    else if (message.startsWith("'baseBranch' ")) out.push({ field: { kind: "baseBranch" }, text: "Not a branch name", message });
    else if ((match = message.match(/^gate name (\d+) must not be empty$/)))
      out.push({ field: { kind: "gate", index: Number(match[1]) - 1, part: "name" }, text: "Name this gate", message });
    else if ((match = message.match(/^gate name '(.*)' is listed more than once$/))) onGates(message, match[1]!, "name", "Another gate has this name");
    else if ((match = message.match(/^gate name '(.*)' must be lowercase kebab-case$/))) onGates(message, match[1]!, "name", NAME_RULE);
    else if ((match = message.match(/^gate name '(.*)' is reserved: the harness exports its own (\S+)$/)))
      onGates(message, match[1]!, "name", `Reserved: the harness sets $${match[2]} itself`);
    else if ((match = message.match(/^'gates\.(.*)' must be a one-line command$/))) onGates(message, match[1]!, "command", "Enter a one-line command");
    else if (message.startsWith("'requiredChecks' ")) out.push({ field: { kind: "requiredChecks" }, text: "Check names only", message });
    else if ((match = message.match(/^'refuseFiles\[(\d+)\]' (.*)$/))) {
      const index = Number(match[1]);
      const path = gatesFormList(draft.gates.refuseFiles)[index] ?? "";
      out.push({ field: { kind: "refuseFiles", index }, text: refusePathWords(path, match[2]!), message });
    } else if ((match = message.match(/^'worktreeSetup\[(\d+)\]\.(name|command|timeoutSeconds)' (.*)$/))) {
      const index = Number(match[1]);
      const part = match[2] as "name" | "command" | "timeoutSeconds";
      const rest = match[3]!;
      const text =
        part === "command"
          ? "Enter a one-line command"
          : part === "timeoutSeconds"
            ? `1 to ${SETUP_MAX_SECONDS} seconds`
            : rest.includes("is a duplicate")
              ? "Another step has this name"
              : (draft.setup.steps[index]?.name ?? "") === ""
                ? "Name this step"
                : NAME_RULE;
      out.push({ field: { kind: "step", index, part }, text, message });
    } else if ((match = message.match(/^'worktreeSetup' may take at most .*add up to (\d+) s$/)))
      out.push({ field: { kind: "setupTotal" }, text: `The steps add up to ${match[1]} s; the limit is ${SETUP_MAX_SECONDS} s`, message });
    else out.push({ field: { kind: "other" }, text: message, message });
  }
  return out;
}

/** What the remote function adds to a relayed body: a UUID `id` and `"via": "remote"`. */
const RELAY_STAMP = { id: "00000000-0000-0000-0000-000000000000", via: "remote" };

/**
 * Whether an edit is too long to relay (9B): the remote function stores the
 * body with its stamps and refuses one past the cap with a bare 413. The page
 * says so beside the edit instead, and the local page proposes it as usual.
 */
export function relayedEditTooLarge(edit: ProjectEdit | null): boolean {
  if (edit === null) return false;
  // As the store's check reads it: jsonb's text, a space after each ':' and ','.
  return jsonbTextBytes({ ...edit, ...RELAY_STAMP }) > RELAYED_COMMAND_BODY_MAX_BYTES;
}
