/**
 * The add-project dialog's and the setup form's view logic.
 *
 * Pure: the components hand in what the operator typed and what the server
 * answered. The server is the judge of every rule; this only shapes requests,
 * explains refusals, and maps a config to the form and back.
 */
import {
  GITHUB_REPO,
  type GithubRepoView,
  type ProjectSetupView,
  type TrackerConnectRequest,
} from "../contracts";
import type { CommandError } from "./command-model";

export type AddTab = "local" | "github";

/**
 * A checkout path as typed or pasted: trimmed, a `file://` prefix and
 * trailing slashes dropped. `~` is left for the server, which knows the
 * host's home.
 */
export function pathOf(input: string): string {
  const value = input.trim().replace(/^file:\/\//, "");
  return value.length > 1 ? value.replace(/\/+$/, "") || "/" : value;
}

/**
 * A GitHub repo as typed or pasted, read as `owner/name` when it plainly is
 * one: a github.com URL (with or without a path after the name), an SSH
 * remote, or a `.git` suffix. Anything else comes back trimmed, for the
 * owner/name check to name.
 */
export function repoOf(input: string): string {
  const value = input.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i.exec(value)
    ?? /^git@github\.com:([^/\s]+)\/([^/\s]+)$/i.exec(value);
  const [owner, name] = url === null ? value.split("/") : [url[1]!, url[2]!];
  if (url === null && value.split("/").length !== 2) return value.replace(/\/+$/, "");
  return `${owner}/${(name ?? "").replace(/\.git$/i, "").replace(/\/+$/, "")}`;
}

/**
 * What the input will be sent as, when that differs from what was typed and
 * is valid: the dialog says "Read as acme/widget" under a pasted URL rather
 * than refusing it. Null when there is nothing to point out.
 */
export function readAs(tab: AddTab, input: string): string | null {
  const typed = input.trim();
  const value = tab === "local" ? pathOf(input) : repoOf(input);
  if (value === typed || value === "") return null;
  if (tab === "github" && !GITHUB_REPO.test(value)) return null;
  return value;
}

/** The body `POST /api/projects` takes, or why the input cannot be sent yet. */
export function addRequest(
  tab: AddTab,
  input: string,
  parent: string | null = null,
  typedName = "",
):
  | { body: ({ source: "local"; path: string } | { source: "github"; repo: string; parent?: string }) & { name?: string } }
  | { error: string } {
  // Left out when blank: the project then goes by its folder, with no file of its own.
  const name = typedName.trim() === "" ? {} : { name: typedName.trim() };
  if (tab === "local") {
    const value = pathOf(input);
    if (value === "") return { error: "Enter the checkout's path, or pick one above." };
    if (!value.startsWith("/") && value !== "~" && !value.startsWith("~/")) {
      return { error: "Use a full path, starting with / or ~/." };
    }
    return { body: { source: "local", path: value, ...name } };
  }
  const value = repoOf(input);
  if (value === "") return { error: "Pick a repository or paste owner/name." };
  if (!GITHUB_REPO.test(value)) return { error: "Use the owner/name form, e.g. acme/widget, or paste its GitHub URL." };
  const folder = parent?.trim() ?? "";
  return { body: { source: "github", repo: value, ...(folder === "" ? {} : { parent: folder }), ...name } };
}

/** `path` with the host's home written as `~`, the way the dialog shows folders. */
export function tildify(path: string, home: string | null): string {
  if (home === null || home === "/" || home === "") return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * Where a GitHub add will clone, as the footer names it: `owner/name` into
 * `<parent>/<name>`. Null until the input reads as a whole `owner/name`.
 */
export function cloneTarget(input: string, parent = "~"): { repo: string; folder: string } | null {
  const repo = repoOf(input);
  if (!GITHUB_REPO.test(repo)) return null;
  return { repo, folder: `${parent.replace(/\/+$/, "")}/${repo.slice(repo.indexOf("/") + 1)}` };
}

/**
 * Repos whose name or description contain the query, case-insensitively. A
 * query that is exactly one repo's name is a pick, not a filter: the whole
 * list stays, with that repo in it.
 */
export function filterRepos(repos: readonly GithubRepoView[], query: string): GithubRepoView[] {
  const needle = query.trim().toLowerCase();
  if (needle === "" || repos.some((repo) => repo.nameWithOwner.toLowerCase() === needle)) return [...repos];
  return repos.filter(
    (repo) => repo.nameWithOwner.toLowerCase().includes(needle) || (repo.description ?? "").toLowerCase().includes(needle),
  );
}

export interface RefusalView {
  /** What the notice says, through `CommandNotice`. */
  error: CommandError;
  /** A checkout already at the clone target, offered for local registration. */
  registerLocal: string | null;
}

/**
 * A refused add as the dialog shows it. Only `CloneTargetExists` offers its
 * path: the server names other paths too (the harness checkout), and those
 * must never be registered.
 */
export function refusalView(error: CommandError): RefusalView {
  return { error, registerLocal: error.kind === "CloneTargetExists" && error.path !== undefined ? error.path : null };
}

/**
 * A server refusal about what was typed, shown under the field rather than
 * in the dialog's alert: the path is wrong, not the host. Null for every
 * other refusal, which keeps the alert (and `CloneTargetExists` its offer).
 */
export function fieldRefusal(error: CommandError): string | null {
  switch (error.kind) {
    case "RelativePath":
    case "NoSuchDirectory":
    case "NotAGitRepository":
    case "InvalidRepo":
    case "AlreadyRegistered":
      return error.message;
    default:
      return null;
  }
}


/** What stands in for the agents grid: nothing when ready, else the form or the pending PR. */
export type SetupPanel =
  | { kind: "none" }
  | { kind: "form"; baseBranch: string }
  | { kind: "pending"; url: string; number: number | null; baseBranch: string };

export function setupPanel(view: ProjectSetupView | null): SetupPanel {
  if (view === null || view.status === "ready") return { kind: "none" };
  if (view.status === "setup-pending" && view.pr !== null) {
    return { kind: "pending", url: view.pr.url, number: view.pr.number, baseBranch: view.baseBranch };
  }
  return { kind: "form", baseBranch: view.baseBranch };
}

/**
 * What the header and the sidebar say about a project that is not ready, in
 * place of the error and the skeletons its failing reads would show. Null when
 * the project is ready or its status is not known yet.
 */
export interface SetupStamp {
  label: string;
  detail: string;
}

export function setupStamp(view: ProjectSetupView | null): SetupStamp | null {
  if (view === null || view.status === "ready") return null;
  if (view.status === "setup-pending") {
    return { label: "Setup PR open", detail: `Agents can start once the setup PR merges into ${view.baseBranch}.` };
  }
  return { label: "Needs setup", detail: `Its .ralph/config.json is not on origin/${view.baseBranch} yet.` };
}

/** The setup form's editable fields; the rest of the config keeps its defaults. */
export interface SetupForm {
  repo: string;
  owner: string;
  baseBranch: string;
  displayName: string;
  /** One `name: command` per line. */
  gates: string;
  /** Comma- or space-separated loop names. */
  loops: string;
  /**
   * The check names, each whole: a name may hold spaces (`Vercel – app`) and
   * commas (a matrix job's `test (ubuntu, 18)`), so it is never joined into
   * text and split again.
   */
  requiredChecks: string[];
  /**
   * When a loop merges: once the required checks pass on CI, or as soon as
   * its own gates pass. Choosing `gates` is the acknowledgement the server
   * wants for an empty `requiredChecks`; the ticked checks are kept, unsent,
   * so switching back does not lose them.
   */
  mergeMode: "ci" | "gates";
  /**
   * Where the loops' secrets come from: none, or a dotenv file on the host.
   * Any other runner the defaults name (doppler) is held as its raw string,
   * so leaving the choice alone passes the defaults' block through untouched.
   */
  secretsRunner: SecretsChoice | (string & {});
  /** The dotenv file's path, relative to the project root or absolute; only sent for `dotenv`. */
  secretsFile: string;
  /** The Doppler project and config the loops run under; only sent for `doppler`. */
  secretsProject: string;
  secretsConfig: string;
  /** The 1Password vault and item the loops read; only sent for `1password`. */
  secretsVault: string;
  secretsItem: string;
}

/** The secrets runners the form offers, each one the harness runs (`ralph.sh`'s `RALPH_SECRETS_RUNNER`). */
export type SecretsChoice = "none" | "dotenv" | "doppler" | "1password";

const secretsOf = (config: Record<string, unknown>): Record<string, unknown> | null =>
  typeof config.secrets === "object" && config.secrets !== null && !Array.isArray(config.secrets)
    ? (config.secrets as Record<string, unknown>)
    : null;

/**
 * The `secrets` block the candidate config carries. The withhold list is the
 * defaults' own, since the form does not edit it. A blank dotenv path is still
 * sent: the server names the problem rather than the form quietly falling
 * back to none. A runner the form does not offer, left as the defaults had
 * it, keeps the defaults' block whole (a doppler scope and all).
 */
function secretsFromForm(defaults: Record<string, unknown>, form: SetupForm): Record<string, unknown> {
  const base = secretsOf(defaults);
  const withhold = Array.isArray(base?.withhold) ? base.withhold : [];
  if (form.secretsRunner === "dotenv") return { runner: "dotenv", file: form.secretsFile.trim(), withhold };
  if (form.secretsRunner === "doppler") {
    return { runner: "doppler", project: form.secretsProject.trim(), config: form.secretsConfig.trim(), withhold };
  }
  if (form.secretsRunner === "1password") {
    return { runner: "1password", vault: form.secretsVault.trim(), item: form.secretsItem.trim(), withhold };
  }
  if (form.secretsRunner !== "none" && base !== null && base.runner === form.secretsRunner) return base;
  return { runner: form.secretsRunner, withhold };
}

const checkNames = (names: readonly string[]): string[] => names.map((name) => name.trim()).filter((name) => name !== "");

const loopNames = (text: string): string[] => text.split(/[\s,]+/).filter((name) => name !== "");

/** One entry of a list field as the config will hold it; a repeat is marked, not dropped, since the server refuses it. */
export interface ListChip {
  name: string;
  repeated: boolean;
}

/**
 * The loops or required checks as `configFromForm` will split them, so the
 * chips under each input show exactly what the config gets: a trailing comma
 * or a name typed twice is visible before Check.
 */
export function listChips(form: SetupForm, key: "loops" | "requiredChecks"): ListChip[] {
  const names = key === "loops" ? loopNames(form.loops) : checkNames(form.requiredChecks);
  const seen = new Set<string>();
  return names.map((name) => {
    const repeated = seen.has(name);
    seen.add(name);
    return { name, repeated };
  });
}

/** One gate line as `configFromForm` will read it; `line` is 1-based, for the editor's gutter. */
export interface GateChip {
  name: string;
  line: number;
  /** A line with no `:` (sent whole as the name), or a name an earlier line already took. */
  problem: "no-colon" | "repeated" | null;
}

/**
 * The gates as the config will hold them, one per non-blank line. A problem
 * is shown, not fixed: the line still goes to the server, which names it.
 */
export function gateChips(form: SetupForm): GateChip[] {
  const seen = new Set<string>();
  const chips: GateChip[] = [];
  form.gates.split("\n").forEach((text, index) => {
    if (text.trim() === "") return;
    const at = text.indexOf(":");
    const name = (at === -1 ? text : text.slice(0, at)).trim();
    const problem = at === -1 ? "no-colon" : seen.has(name) ? "repeated" : null;
    seen.add(name);
    chips.push({ name, line: index + 1, problem });
  });
  return chips;
}

/**
 * Whether loops will merge without waiting for CI: the operator chose to
 * merge when the gates pass, which sends the acknowledgement the server
 * wants for an empty `requiredChecks`.
 */
export const mergesWithoutCi = (form: SetupForm): boolean => form.mergeMode === "gates";

/** The required check names the form holds, as the config would get them while waiting for CI. */
export const requiredCheckNames = (form: SetupForm): string[] => [...new Set(checkNames(form.requiredChecks))];

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * The form a candidate config opens as. `checksRead` says whether the base
 * branch's checks could be read at all: an empty list from a read that
 * failed is not "this project has no CI", so it never preselects merging on
 * the gates; the operator picks.
 */
export function formFromConfig(config: Record<string, unknown>, { checksRead = true }: { checksRead?: boolean } = {}): SetupForm {
  const gates = typeof config.gates === "object" && config.gates !== null ? (config.gates as Record<string, unknown>) : {};
  return {
    repo: text(config.repo),
    owner: text(config.owner),
    baseBranch: text(config.baseBranch),
    displayName: text(config.displayName),
    gates: Object.entries(gates)
      .map(([name, command]) => `${name}: ${text(command)}`)
      .join("\n"),
    loops: Array.isArray(config.loops) ? config.loops.map(String).join(", ") : "",
    requiredChecks: Array.isArray(config.requiredChecks) ? config.requiredChecks.map(String) : [],
    // Checks found on the base branch mean wait for them; a read that found
    // none means merge on the gates; a read that failed waits for CI, which
    // holds the form until the operator ticks a check or chooses the gates.
    mergeMode: (Array.isArray(config.requiredChecks) && config.requiredChecks.length > 0) || !checksRead ? "ci" : "gates",
    // No block, or one without a runner, is today's default: none.
    secretsRunner: text(secretsOf(config)?.runner) || "none",
    secretsFile: text(secretsOf(config)?.file),
    secretsProject: text(secretsOf(config)?.project),
    secretsConfig: text(secretsOf(config)?.config),
    secretsVault: text(secretsOf(config)?.vault),
    secretsItem: text(secretsOf(config)?.item),
  };
}

/**
 * The files the setup PR writes, as the header lists them: the config and the
 * three the defaults name, project-relative, so a fragment kept outside
 * `.ralph/` is shown where it really goes. Before the defaults load, the
 * paths `onboarding.ts` defaults to.
 */
export function setupFiles(defaults: Record<string, unknown> | null): string[] {
  const path = (key: string, fallback: string): string => {
    const value = defaults === null ? "" : text(defaults[key]);
    return value === "" ? fallback : value;
  };
  return [".ralph/config.json", path("promptFragment", ".ralph/prompt.md"), path("coderFragment", ".ralph/coder.md"), path("plan", ".ralph/plan.md")];
}

/**
 * The candidate config: the defaults with the form's fields over them. A gate
 * line without a `:` keeps its whole text as the name, so the server names
 * the problem rather than the form dropping the line.
 */
export function configFromForm(
  defaults: Record<string, unknown>,
  form: SetupForm,
  tracker: Record<string, unknown> | null = null,
): Record<string, unknown> {
  const gates: Record<string, string> = {};
  for (const line of form.gates.split("\n")) {
    if (line.trim() === "") continue;
    const at = line.indexOf(":");
    if (at === -1) gates[line.trim()] = "";
    else gates[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return {
    ...defaults,
    repo: form.repo.trim(),
    owner: form.owner.trim(),
    baseBranch: form.baseBranch.trim(),
    displayName: form.displayName.trim(),
    gates,
    loops: loopNames(form.loops),
    requiredChecks: form.mergeMode === "gates" ? [] : checkNames(form.requiredChecks),
    secrets: secretsFromForm(defaults, form),
    ...(tracker === null ? {} : { tracker }),
  };
}

/**
 * The Tracker connector's state (felipearos/ralph#338): which tracker holds
 * the project's tickets, the token to reach it, and what the operator picked
 * from what the token can see. GitHub needs none of it: `gh` has its own
 * login, and a config without a `tracker` block means GitHub issues.
 */
export interface TrackerDraft {
  kind: "github" | "linear" | "jira";
  /** Linear's personal API key. */
  apiKey: string;
  /** Jira's site, account email and API token. */
  site: string;
  email: string;
  apiToken: string;
  /** The Linear team key or Jira project key picked from the token's list. */
  key: string;
  /** Linear's workspace URL key, read off the token. */
  workspace: string;
  claimed: string;
  done: string;
  /** Only issues carrying it are this project's, when the team or project holds several repos'. */
  scopeLabel: string;
}

export const EMPTY_TRACKER: TrackerDraft = {
  kind: "github",
  apiKey: "",
  site: "",
  email: "",
  apiToken: "",
  key: "",
  workspace: "",
  claimed: "",
  done: "",
  scopeLabel: "",
};

/** A Jira site as the config wants it: the host, whatever the operator pasted around it. */
const jiraSite = (site: string): string => site.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

/** What the Test button sends, or null while the token is not filled in (or on GitHub). */
export function connectRequest(draft: TrackerDraft): TrackerConnectRequest | null {
  const key = draft.key.trim();
  if (draft.kind === "linear") {
    if (draft.apiKey.trim() === "") return null;
    return { kind: "linear", apiKey: draft.apiKey.trim(), ...(key === "" ? {} : { team: key }) };
  }
  if (draft.kind === "jira") {
    if (draft.site.trim() === "" || draft.email.trim() === "" || draft.apiToken.trim() === "") return null;
    return {
      kind: "jira",
      site: jiraSite(draft.site),
      email: draft.email.trim(),
      apiToken: draft.apiToken.trim(),
      ...(key === "" ? {} : { project: key }),
    };
  }
  return null;
}

/**
 * The claimed and done states to preselect: the names Linear and Jira ship
 * with when the team or project has them, else its first state for each, so
 * the operator changes a pick rather than starting from nothing.
 */
export function defaultStates(states: readonly string[]): { claimed: string; done: string } {
  const named = (wanted: string): string | undefined => states.find((state) => state.toLowerCase() === wanted.toLowerCase());
  return { claimed: named("In Progress") ?? states[0] ?? "", done: named("Done") ?? states.at(-1) ?? "" };
}

/** The `tracker` block the config carries, or null for GitHub, which needs none. */
export function trackerBlock(draft: TrackerDraft): Record<string, unknown> | null {
  if (draft.kind === "github") return null;
  const scope = draft.scopeLabel.trim() === "" ? {} : { scopeLabel: draft.scopeLabel.trim() };
  const states = { claimed: draft.claimed, done: draft.done };
  return draft.kind === "linear"
    ? { kind: "linear", team: draft.key.trim(), workspace: draft.workspace, ...scope, states }
    : { kind: "jira", site: jiraSite(draft.site), project: draft.key.trim(), ...scope, states };
}

/**
 * Why the setup PR cannot open yet on account of the tracker, or null when it
 * can. Connect tests the token and saves it in one step, so a Linear or Jira
 * config is never sent with a token the loops could not reach.
 */
export function trackerHold(draft: TrackerDraft, saved: boolean): string | null {
  if (draft.kind === "github") return null;
  const name = draft.kind === "linear" ? "Linear" : "Jira";
  if (!saved) return `connect ${name}`;
  if (draft.key.trim() === "") return `pick the ${draft.kind === "linear" ? "Linear team" : "Jira project"}`;
  if (draft.claimed === "" || draft.done === "") return "pick the claimed and finished states";
  return null;
}

/**
 * Whether `op://<vault>/…` can carry `value` as a 1Password vault or item:
 * the harness's own rule (`isOnePasswordName` in `loop/project-config.ts`),
 * copied because the dashboard never imports ralph TypeScript.
 */
export const isOnePasswordName = (value: string): boolean =>
  /^[A-Za-z0-9._ -]+$/.test(value) && value.trim() === value && !value.startsWith("-");

/** One vault the 1Password picker offers: what the config is written with, and what the operator reads. */
export interface VaultOption {
  value: string;
  label: string;
}

/**
 * The vault picker's options, from what `op vault list` showed. A vault goes
 * into the config by its name when the config rule accepts that name, and by
 * its id otherwise (`Acme (prod)`, `Bob's`), labelled with the name either
 * way, so a listed vault is never one the config then refuses. A vault
 * already configured that this sign-in does not list (by id or by name) stays
 * pickable, first.
 */
export function vaultOptions(listed: readonly { id: string; name: string }[], configured: string): VaultOption[] {
  const options = listed.map(({ id, name }) =>
    isOnePasswordName(name) ? { value: name, label: name } : { value: id, label: `${name} (by id)` },
  );
  const known = configured === "" || listed.some(({ id, name }) => id === configured || name === configured);
  return known ? options : [{ value: configured, label: configured }, ...options];
}
