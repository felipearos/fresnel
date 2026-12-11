/**
 * The setup form's guided view: which sections still need the operator,
 * which repository values were detected, the loop and check pickers, where a
 * validation problem belongs, and the pending card's steps.
 *
 * It also holds the form's fields for the form draft session (#334): the
 * draft, the request body, how a submit's answer is read and settled, and the
 * config check's answer read through the session's settle step.
 *
 * Pure, like `onboarding-model.ts` beside it: the session holds the state, the
 * server judges the config, and this only says how to show both.
 */
import type { SetupDefaultsView, SetupPrView, SetupRecap, SetupSubmitResult, SetupValidation } from "../contracts";
import type { CommandError, Result } from "./command-model";
import { settleAnswer, type FormFields, type Outcome } from "./form-draft-session";
import {
  configFromForm,
  EMPTY_TRACKER,
  formFromConfig,
  listChips,
  mergesWithoutCi,
  requiredCheckNames,
  trackerBlock,
  trackerHold,
  type SetupForm,
  type TrackerDraft,
} from "./onboarding-model";
import type { SaveNotice } from "./rules-save-model";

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

/** Why the repository section cannot go on the PR yet (a blank field), or null. */
function repositoryHold(form: SetupForm): string | null {
  const blank = REPO_FIELDS.filter((field) => form[field.key].trim() === "");
  return blank.length > 0 ? `fill in ${blank.map((field) => field.label.toLowerCase()).join(", ")}` : null;
}

/** Why the loops section cannot go on the PR yet, or null. */
function loopsHold(form: SetupForm): string | null {
  if (loopNames(form).length === 0) return "name a loop";
  if (!mergesWithoutCi(form) && requiredCheckNames(form).length === 0) return "tick a check, or merge when the gates pass";
  return null;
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

  const guessed = REPO_FIELDS.some((field) => field.key !== "displayName" && !detected[field.key]);
  const repository = row("repository", repositoryHold(form), guessed ? "check the guessed values" : "detected");

  const loops = loopNames(form).length;
  const checks = requiredCheckNames(form).length;
  const merging = mergesWithoutCi(form) ? "merges when the gates pass" : `waits for ${plural(checks, "check")}`;
  const loopsRow = row("loops", loopsHold(form), `${plural(loops, "loop")} · ${merging}`);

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

/* ------------------------------------------------------------ the form draft session */

/**
 * The session's form: the setup form plus where the tickets live, so the
 * request body is built from the draft alone and a tracker choice survives a
 * new defaults read. Whether the tracker's token was saved is not part of it:
 * that is the view's, set by Connect.
 */
export type SetupDraft = SetupForm & { tracker: TrackerDraft };

export interface SetupBody {
  config: Record<string, unknown>;
  acknowledgeNoRequiredChecks?: true;
}

/**
 * The body `/api/setup` (or, as the validation candidate, `/api/setup/validate`)
 * is sent. A tracker still being connected is left off the candidate: its
 * blank team would only repeat what the checklist already says is left.
 */
export function setupBody(
  draft: SetupDraft,
  view: SetupDefaultsView,
  { forValidation, trackerSaved = false }: { forValidation: boolean; trackerSaved?: boolean },
): SetupBody {
  // The tracker goes in as its own block, never as a form key.
  const { tracker, ...form } = draft;
  const waits = forValidation && trackerHold(tracker, trackerSaved) !== null;
  return {
    config: configFromForm(view.config, form, waits ? null : trackerBlock(tracker)),
    ...(mergesWithoutCi(form) ? { acknowledgeNoRequiredChecks: true as const } : {}),
  };
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The form-only holds the checklist shows, in its order; not the tracker's, which needs `trackerSaved`. */
function setupProblems(draft: SetupDraft): string[] {
  return [repositoryHold(draft), loopsHold(draft), secretsHold(draft)].filter((hold): hold is string => hold !== null);
}

export const setupFields: FormFields<SetupDefaultsView, SetupDraft, SetupBody, SetupSubmitResult> = {
  fromView: (view) => ({ ...formFromConfig(view.config, { checksRead: view.checksRead ?? true }), tracker: EMPTY_TRACKER }),
  changedCount(a, b) {
    const { tracker: trackerA, ...formA } = a;
    const { tracker: trackerB, ...formB } = b;
    const keys = new Set([...Object.keys(formA), ...Object.keys(formB)]) as Set<keyof SetupForm>;
    let count = 0;
    for (const key of keys) if (!sameValue(formA[key], formB[key])) count++;
    return count + (sameValue(trackerA, trackerB) ? 0 : 1);
  },
  problems: setupProblems,
  body: (draft, view) => (view === undefined ? null : setupBody(draft, view, { forValidation: false })),
  notSaved: (draft): SaveNotice => ({ tone: "bad", text: "Setup PR not opened", items: setupProblems(draft) }),
  // Only an answer naming the PR it opened is one: an empty or unreadable 2xx is a failure, never a landed submit.
  answer(value) {
    if (typeof value !== "object" || value === null) return null;
    const { pr, branch } = value as { pr?: unknown; branch?: unknown };
    if (typeof pr !== "object" || pr === null) return null;
    const url = (pr as { url?: unknown }).url;
    if (typeof url !== "string" || url === "" || typeof branch !== "string") return null;
    return value as SetupSubmitResult;
  },
  settle: (answer) => ({ landed: true, notice: { tone: "good", text: "Setup PR opened", url: answer.pr.url } }),
  // A landed submit keeps what the operator sent: the defaults read is the
  // checkout's detection and never reflects the config the PR carries, so
  // following the next read would put the detected values back in the form.
  afterSave: (current) => current,
};

/** A validate answer the form can read: a boolean `valid` and a list of problems, each a string. */
function readCheck(value: unknown): SetupValidation | null {
  if (typeof value !== "object" || value === null) return null;
  const { valid, problems } = value as { valid?: unknown; problems?: unknown };
  if (typeof valid !== "boolean" || !Array.isArray(problems)) return null;
  if (!problems.every((problem) => typeof problem === "string")) return null;
  return { valid, problems: problems as string[] };
}

/**
 * The validation check's answer, through the session's settle step: it is not
 * a save, so only whether it failed and the problems it named are kept. A
 * cancelled check is a failed one too, so the form never sits "checking".
 */
export function settleCheck(result: Result<unknown, CommandError>, at: number): { failed: boolean; problems: string[] | null } {
  // The settle step carries the problems on its notice; the check shows them where they belong, not as a notice.
  const carry = (answer: SetupValidation) => ({ landed: true, notice: { tone: "good" as const, text: "Checked", items: answer.problems } });
  const settled = settleAnswer(result, "checked", readCheck, carry, at);
  const outcome = settled.outcome;
  if (outcome === null || outcome.kind === "refused") return { failed: true, problems: null };
  return { failed: false, problems: outcome.notice.items ?? [] };
}

/** Whether the session's save opened the setup PR. */
export function submitLanded(outcome: Outcome | null): boolean {
  return outcome !== null && outcome.kind === "notice" && outcome.verb === "saved" && outcome.notice.tone === "good";
}

/** The problems a refused submit named, shown where the check's go; null for any other refusal, which is the failure notice. */
export function submitProblems(outcome: Outcome | null): string[] | null {
  if (outcome === null || outcome.kind !== "refused") return null;
  return outcome.error.problems ?? null;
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
