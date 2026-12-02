/**
 * The setup form's guided view: which sections still need the operator,
 * which repository values were detected, the loop and check pickers, where a
 * validation problem belongs, and the pending card's steps.
 *
 * Pure, like `onboarding-model.ts` beside it: the form holds the state, the
 * server judges the config, and this only says how to show both.
 */
import type { SetupDefaultsView, SetupPrView, SetupRecap } from "../contracts";
import { listChips, mergesWithoutCi, requiredCheckNames, trackerHold, type SetupForm, type TrackerDraft } from "./onboarding-model";

/** The form's sections, in the order the header's checklist lists them. */
export type SectionId = "repository" | "loops" | "tracker" | "secrets";

export const SECTION_LABELS: Record<SectionId, string> = {
  repository: "Repository",
  loops: "Loops & merging",
  tracker: "Tracker",
  secrets: "Secrets",
};

/** The DOM id a checklist row or a problem link scrolls to. */
export const sectionAnchor = (id: SectionId): string => `setup-section-${id}`;

/* ------------------------------------------------------------ repository */

export type RepoField = "repo" | "baseBranch" | "owner" | "displayName";

export type Detected = NonNullable<SetupDefaultsView["detected"]>;

/** Everything detected: what a defaults read from an older server, which says nothing, is taken to mean. */
export const ALL_DETECTED: Detected = { repo: true, owner: true, baseBranch: true };

export const REPO_FIELDS: readonly { key: RepoField; label: string; hint: string }[] = [
  { key: "repo", label: "Repository", hint: "owner/name on GitHub" },
  { key: "baseBranch", label: "Base branch", hint: "the loops' PRs merge here" },
  { key: "owner", label: "Assign tickets to", hint: "the GitHub login a loop marks as a ticket's owner" },
  { key: "displayName", label: "Display name", hint: "how the dashboard names this project" },
];

/** What to do about a value git and gh could not supply, said where it is asked for. */
export function missingHint(key: RepoField): string {
  switch (key) {
    case "repo":
      return "No GitHub origin found in this checkout. Type owner/name.";
    case "owner":
      return "Couldn't read your gh login. Run gh auth login, or type it.";
    case "baseBranch":
      return "Guessed: origin names no default branch. Type the branch the config lands on.";
    case "displayName":
      return "Name the project as the dashboard should show it.";
  }
}

/**
 * The repository fields to show as inputs: all four while editing, else only
 * the ones that are blank or were guessed. The rest stand in the summary row.
 */
export function repoFieldsToAsk(form: SetupForm, detected: Detected, editing: boolean): RepoField[] {
  if (editing) return REPO_FIELDS.map((field) => field.key);
  return REPO_FIELDS.map((field) => field.key).filter(
    (key) => form[key].trim() === "" || (key !== "displayName" && !detected[key]),
  );
}

/* ------------------------------------------------------------ loops and checks */

const joinNames = (names: readonly string[]): string => names.join(", ");

const loopNames = (form: SetupForm): string[] => listChips(form, "loops").map((chip) => chip.name);

/** The loops text with `name` added, once; a blank or a repeat leaves it as it was. */
export function addLoop(form: SetupForm, name: string): string {
  const added = name.trim().split(/[\s,]+/).filter((part) => part !== "");
  const names = loopNames(form);
  for (const part of added) if (!names.includes(part)) names.push(part);
  return joinNames(names);
}

export function removeLoop(form: SetupForm, name: string): string {
  return joinNames(loopNames(form).filter((loop) => loop !== name));
}

/**
 * The tick list under "Before it merges": every check the base branch
 * reported, then any other the form names, each ticked when the form holds it.
 */
export function checkRows(form: SetupForm, seen: readonly string[]): { name: string; ticked: boolean }[] {
  const held = requiredCheckNames(form);
  const names = [...new Set([...seen, ...held])];
  return names.map((name) => ({ name, ticked: held.includes(name) }));
}

/** The required checks with `name` ticked or unticked. */
export function toggleCheck(form: SetupForm, name: string): string[] {
  const held = requiredCheckNames(form);
  return held.includes(name) ? held.filter((check) => check !== name) : [...held, name];
}

/** The required checks with one typed by hand ticked, whole: a matrix job's name holds commas. */
export function addCheck(form: SetupForm, name: string): string[] {
  const value = name.trim();
  const held = requiredCheckNames(form);
  if (value === "" || /[\n\r]/.test(value) || held.includes(value)) return held;
  return [...held, value];
}

/* ------------------------------------------------------------ secrets */

/** Why the secrets section cannot go on the PR yet, or null. */
export function secretsHold(form: SetupForm): string | null {
  if (form.secretsRunner === "dotenv" && form.secretsFile.trim() === "") return "name the dotenv file";
  if (form.secretsRunner === "doppler" && (form.secretsProject.trim() === "" || form.secretsConfig.trim() === "")) {
    return "pick the Doppler project and config";
  }
  if (form.secretsRunner === "1password" && (form.secretsVault.trim() === "" || form.secretsItem.trim() === "")) {
    return "pick the 1Password vault and name the item";
  }
  return null;
}

/* ------------------------------------------------------------ problems */

/**
 * The section a `project-config` problem is about, read off the key it
 * quotes first (`'gates.lint' …`, `gate name 'Test' …`). Null for one about
 * no field the form shows: an ignored setup file, say.
 */
export function problemSection(problem: string): SectionId | null {
  if (problem.startsWith("gate name ")) return "loops";
  const key = /'([A-Za-z]+)[.'[]/.exec(problem)?.[1];
  switch (key) {
    case "repo":
    case "owner":
    case "baseBranch":
    case "displayName":
      return "repository";
    case "loops":
    case "requiredChecks":
    case "gates":
      return "loops";
    case "tracker":
      return "tracker";
    case "secrets":
    case "envCheck":
      return "secrets";
    default:
      return null;
  }
}

const PLAIN: readonly [RegExp, (...groups: string[]) => string][] = [
  [/^'repo' must be 'owner\/name'$/, () => "The repository must be owner/name, e.g. acme/widget."],
  [/^'owner' must be a GitHub login$/, () => "Assign tickets to a GitHub login."],
  [/^'baseBranch' must be a branch name$/, () => "Name the base branch."],
  [/^'displayName' must be a non-empty single-line string$/, () => "Give the project a display name."],
  [/^'loops' must name at least one loop$/, () => "Name at least one loop."],
  [/^'gates\.([^']+)' must be a one-line command$/, (name) => `Gate ${name} needs a one-line command.`],
  [/^gate name '([^']+)' must be lowercase kebab-case$/, (name) => `Gate name ${name} must be lowercase-with-dashes.`],
  [/^'secrets\.file' must be the path of the dotenv file$/, () => "Name the dotenv file."],
  [/^'secrets\.vault' must be a 1Password vault name or id \(letters, digits, spaces, '\.', '_' and '-'\)$/, () => "Pick the 1Password vault."],
  [/^'secrets\.item' must be a 1Password item name or id \(letters, digits, spaces, '\.', '_' and '-'\)$/, () => "Name the 1Password item."],
  [
    /^'(.+)' is ignored by (.+):(\d+) \('(.+)'\), so setup could not commit it; un-ignore it on (.+) first$/,
    (path, source, line, _pattern, base) => `${path} is git-ignored (${source}:${line}), so setup can't commit it. Un-ignore it on ${base} first.`,
  ],
];

/** A problem in plain words where the form knows a better way to say it, else as `project-config` said it. */
export function problemText(problem: string): string {
  for (const [pattern, say] of PLAIN) {
    const match = pattern.exec(problem);
    if (match !== null) return say(...match.slice(1));
  }
  return problem;
}

/* ------------------------------------------------------------ the checklist */

export interface SectionStatus {
  id: SectionId;
  label: string;
  /** Nothing holds this section: the PR can carry it as it is. */
  done: boolean;
  /** What it holds, or what is left to do in it. */
  detail: string;
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

export interface ChecklistInput {
  form: SetupForm;
  detected: Detected;
  tracker: TrackerDraft;
  trackerSaved: boolean;
  /** The last validation's problems; null before the first one answers. */
  problems: readonly string[] | null;
}

/** The header's checklist: one row per section, done or what is left. */
export function sectionStatuses({ form, detected, tracker, trackerSaved, problems }: ChecklistInput): SectionStatus[] {
  const problemsIn = (id: SectionId): number => (problems ?? []).filter((problem) => problemSection(problem) === id).length;
  const row = (id: SectionId, hold: string | null, detail: string): SectionStatus => {
    const count = problemsIn(id);
    if (hold !== null) return { id, label: SECTION_LABELS[id], done: false, detail: hold };
    if (count > 0) return { id, label: SECTION_LABELS[id], done: false, detail: `${plural(count, "problem")} to fix` };
    return { id, label: SECTION_LABELS[id], done: true, detail };
  };

  const blank = REPO_FIELDS.filter((field) => form[field.key].trim() === "");
  const guessed = REPO_FIELDS.some((field) => field.key !== "displayName" && !detected[field.key]);
  const repository = row(
    "repository",
    blank.length > 0 ? `fill in ${blank.map((field) => field.label.toLowerCase()).join(", ")}` : null,
    guessed ? "check the guessed values" : "detected",
  );

  const loops = loopNames(form).length;
  const checks = requiredCheckNames(form).length;
  const loopsHold =
    loops === 0
      ? "name a loop"
      : !mergesWithoutCi(form) && checks === 0
        ? "tick a check, or merge when the gates pass"
        : null;
  const merging = mergesWithoutCi(form) ? "merges when the gates pass" : `waits for ${plural(checks, "check")}`;
  const loopsRow = row("loops", loopsHold, `${plural(loops, "loop")} · ${merging}`);

  const trackerRow = row(
    "tracker",
    trackerHold(tracker, trackerSaved),
    tracker.kind === "github" ? "GitHub issues" : `${tracker.kind === "linear" ? "Linear" : "Jira"} · ${tracker.key}`,
  );

  const secretsDetail =
    form.secretsRunner === "dotenv"
      ? form.secretsFile.trim()
      : form.secretsRunner === "doppler"
        ? `Doppler · ${form.secretsProject.trim()}/${form.secretsConfig.trim()}`
        : form.secretsRunner === "1password"
          ? `1Password · ${form.secretsVault.trim()}/${form.secretsItem.trim()}`
          : form.secretsRunner === "none"
            ? "none"
            : form.secretsRunner;
  const secretsRow = row("secrets", secretsHold(form), secretsDetail);

  return [repository, loopsRow, trackerRow, secretsRow];
}

/* ------------------------------------------------------------ the pending card */

export type StepState = "done" | "running" | "failed" | "todo";

export interface PendingStep {
  label: string;
  state: StepState;
  detail: string | null;
}

/** What the recap says the loops claim from. */
export function trackerText(tracker: SetupRecap["tracker"]): string {
  if (tracker.kind === "github") return "GitHub issues";
  return `${tracker.kind === "linear" ? "Linear" : "Jira"} ${tracker.key}`;
}

/** The pending card's one-line recap of what the setup PR sets up. */
export function recapLine(recap: SetupRecap): string {
  const checks = recap.requiredChecks.length === 0 ? "merges when the gates pass" : `waits for ${recap.requiredChecks.join(", ")}`;
  const secrets = recap.secrets;
  const secretsText =
    secrets.runner === "none"
      ? "no secrets"
      : secrets.runner === "dotenv" && "file" in secrets
        ? `secrets from ${secrets.file}`
        : secrets.runner === "doppler" && "project" in secrets
          ? `Doppler ${secrets.project}/${secrets.config}`
          : secrets.runner === "1password" && "vault" in secrets
            ? `1Password ${secrets.vault}/${secrets.item}`
            : `secrets via ${secrets.runner}`;
  return [trackerText(recap.tracker), plural(recap.loops.length, "loop"), checks, secretsText].join(" · ");
}

/** The steps between an open setup PR and running loops, with where each one stands. */
export function pendingSteps(pr: SetupPrView, baseBranch: string): PendingStep[] {
  const checks = pr.checks ?? null;
  const ci: PendingStep =
    checks === null
      ? { label: "CI", state: "todo", detail: "couldn't read the PR's checks" }
      : checks.total === 0
        ? { label: "CI", state: "running", detail: "waiting for checks to report" }
        : checks.failed > 0
          ? { label: "CI", state: "failed", detail: `${checks.failed} of ${checks.total} failed` }
          : checks.pending > 0
            ? { label: "CI running", state: "running", detail: `${checks.passed} of ${checks.total} passed` }
            : { label: "CI passed", state: "done", detail: plural(checks.total, "check") };
  const recap = pr.recap ?? null;
  const loops = recap === null || recap.loops.length === 0 ? "the loops" : recap.loops.join(", ");
  return [
    { label: "PR opened", state: "done", detail: "on ralph-setup" },
    ci,
    { label: `Merge into ${baseBranch}`, state: "todo", detail: null },
    {
      label: "Loops start",
      state: "todo",
      detail: recap === null ? "agents can start once it merges" : `${loops} claim from ${trackerText(recap.tracker)}`,
    },
  ];
}
