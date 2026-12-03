/**
 * Which Connectors a project has, Slot by Slot, whether each is connected,
 * and as whom (#159). Read-only: it reads the project's config and what this
 * host holds for it, and never writes anything.
 *
 * Every read goes through the injected `deps`, so the tests hand in fakes and
 * no test spawns a process. A failed read is `unknown` with its reason, never
 * `not-connected`: "we could not tell" and "it is not there" lead an operator
 * to different fixes. A secret's value is read only to learn that it exists;
 * it never reaches the report, a log or an error.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { CONNECTORS, SLOTS, type ConnectorCheck, type ConnectorEntry, type SlotId } from "./catalog";
import { loadProjectConfig, sentinelRules, verifierRules, type ProjectConfig } from "../loop/project-config";
import { currentProjectId } from "../loop/project-id";
import { readCredential, type CredentialReading } from "../tracker/credentials";
import { POSTHOG_TOKEN_ENV, SENTRY_TOKEN_ENV as SENTINEL_SENTRY_TOKEN_ENV } from "../sentinel/credentials";
import { connectorForSecret, legacySlackSettingsPath, readStoredSecret, storedTokenPath, type StoredTokenReading } from "./store";
import { NETLIFY_TOKEN_ENV, SENTRY_TOKEN_ENV as VERIFIER_SENTRY_TOKEN_ENV, VERCEL_TOKEN_ENV } from "../verifier/credentials";
import { parsePluginList, pluginsDir } from "../plugins/plugins";
import { readDotenvFile, type DotenvFileRead } from "../secrets/dotenv";
import { pipelineFromChecks } from "../ci/bk-log";
import { onePasswordSource } from "../secrets/onepassword";
import { dopplerSource, runProcess, secretSourceFor, type ProcessRunner, type SecretRead, type SecretSource, type SecretsRunner } from "../secrets/source";

/** The token a Buildkite check's log is read with (`bk-log.ts`). */
export const BUILDKITE_TOKEN_ENV = "RALPH_BUILDKITE_READ_TOKEN";

/** Bounds on the subprocesses (`gh`, `doppler`, `op`, Slack's status hook): a hung one must not hang the report. */
export const GH_TIMEOUT_MS = 10_000;
export const DOPPLER_TIMEOUT_MS = 10_000;
export const OP_TIMEOUT_MS = 10_000;
export const PLUGIN_TIMEOUT_MS = 10_000;

/** What the Slack plugin's status line says: posting to a channel, missing settings, or no answer. */
export type SlackStatus = { kind: "posting"; channel: string } | { kind: "missing"; why: string } | { kind: "unread"; why: string };

/**
 * Read `plugin.ts status`: `slack: posting <kinds> to <channel>` when its
 * settings are stored, else `slack: <why there are none>`. The line carries
 * the channel and never the token, which stays in the plugin's file.
 */
export function parseSlackStatus(stdout: string): SlackStatus {
  const line = stdout.split("\n").find((text) => text.startsWith("slack: "));
  if (line === undefined) return { kind: "unread", why: "Slack's status hook printed no slack line" };
  const posting = /^slack: posting .* to (\S+)\s*$/.exec(line);
  if (posting !== null) return { kind: "posting", channel: posting[1]! };
  const why = line.slice("slack: ".length).trim();
  // `no Slack settings at <path>: <error>`: a missing file is not connected;
  // any other error (unreadable, not JSON) is "could not tell". The error
  // itself is dropped, since a parser's message can quote the bot token.
  const unread = /^no Slack settings at (.+?\.json): (.*)$/.exec(why);
  // A store file the plugin refused (loose mode, not JSON) or could not
  // read is there all the same: "could not tell", never "not connected".
  if (/^the stored Slack settings (are refused|could not be read)/.test(why)) return { kind: "unread", why };
  if (unread !== null) {
    return /ENOENT/.test(unread[2]!)
      ? { kind: "missing", why: `no Slack settings at ${unread[1]}` }
      : { kind: "unread", why: `the Slack settings at ${unread[1]} could not be read` };
  }
  return { kind: "missing", why };
}

/** What the Discord plugin's status line says: posting, missing settings, or no answer. */
export type DiscordStatus = { kind: "posting" } | { kind: "missing"; why: string } | { kind: "unread"; why: string };

/**
 * Read the Discord plugin's `status`: `discord: posting <kinds>` when its
 * settings are stored, else `discord: <why there are none>`. The line never
 * carries the webhook URL, which is the secret itself.
 */
export function parseDiscordStatus(stdout: string): DiscordStatus {
  const line = stdout.split("\n").find((text) => text.startsWith("discord: "));
  if (line === undefined) return { kind: "unread", why: "Discord's status hook printed no discord line" };
  if (/^discord: posting\b/.test(line)) return { kind: "posting" };
  const why = line.slice("discord: ".length).trim();
  // A store file the plugin refused (loose mode, not JSON) or could not read
  // is there all the same: "could not tell", never "not connected". Only the
  // fixed head is kept, since a reader's error might quote the URL.
  const unread = /^the stored Discord settings (are refused|could not be read)/.exec(why);
  if (unread !== null) return { kind: "unread", why: `the stored Discord settings ${unread[1]}` };
  return { kind: "missing", why };
}

export type ConnectorState = "connected" | "not-connected" | "unknown";

export interface ConnectorStatus {
  id: ConnectorEntry["id"];
  slot: SlotId;
  name: string;
  builtin: boolean;
  state: ConnectorState;
  as: string | null;
  detail: string;
  /**
   * Which role's token connects it, where more than one could: Sentry's is
   * the sentinel's or the verifier's. Only the sentinel's is one the
   * dashboard's Disconnect switches off (#160).
   */
  via?: string;
  /**
   * Linear or Jira the config does not choose whose valid credential is
   * stored on this host all the same (a setup PR still open, or a tracker
   * taken back out): the dashboard holds a switch to the other tracker on
   * it, and can still disconnect it. Vercel, Netlify, Buildkite and Slack carry it, in
   * any state, when this project's store file for them exists (for Slack,
   * also its pre-store settings file or that file's `.migrated` copy), so a
   * token stored while the config no longer reads it can still be removed.
   */
  stored?: boolean;
}

export interface ConnectorsReport {
  project: string;
  /** `several`: whether more than one Connector may be on in the Slot at once (ADR 0001). */
  slots: { id: SlotId; title: string; several: boolean; connectors: ConnectorStatus[] }[];
  problems: string[];
}

export interface ConnectorsInput {
  /** The project root: the config, the dotenv file and the workflows are read under it. */
  root: string;
}

/** The connectors whose card offers Disconnect from the presence of their store file alone. */
export type StoredFileConnector = "posthog" | "vercel" | "netlify" | "buildkite" | "slack" | "discord";

export interface ConnectorsDeps {
  /** Throws when the config cannot be read or is invalid. */
  loadConfig(root: string): ProjectConfig;
  projectId(root: string): string;
  readCredential(projectId: string): CredentialReading;
  /** The host connector store's secret standing in for env name `name` (#160, #162); may throw. */
  readStoredSecret(projectId: string, name: string): StoredTokenReading;
  /** Whether this project's store holds a file for `connector` (Slack: or its pre-store file); a failed check is false. */
  storedFileExists(projectId: string, connector: StoredFileConnector): boolean;
  /**
   * The Slack plugin's own `status` line for this project. The core reaches a
   * plugin only as a subprocess (`plugin-boundary.test.ts`), so this runs it
   * rather than reading its settings file.
   */
  slackStatus(root: string, projectId: string): Promise<SlackStatus>;
  /** The Discord plugin's own `status` line for this project, run as a subprocess like Slack's. */
  discordStatus(root: string, projectId: string): Promise<DiscordStatus>;
  readDotenvFile(path: string): DotenvFileRead;
  secretSource(runner: SecretsRunner, env: Record<string, string | undefined>): SecretSource;
  run: ProcessRunner;
  /** The file names under `<root>/.github/workflows`; throws when it cannot be listed. */
  listWorkflows(root: string): string[];
  /** A file's text; throws when it cannot be read. */
  readText(path: string): string;
  env: Record<string, string | undefined>;
}

export const defaultDeps: ConnectorsDeps = {
  loadConfig: (root) => loadProjectConfig(root),
  projectId: (root) => currentProjectId(root),
  readCredential: (projectId) => readCredential(projectId),
  readStoredSecret: (projectId, name) => readStoredSecret(projectId, name),
  storedFileExists: (projectId, connector) => {
    try {
      if (existsSync(storedTokenPath(projectId, connector))) return true;
      if (connector !== "slack") return false;
      const legacy = legacySlackSettingsPath(projectId);
      return existsSync(legacy) || existsSync(`${legacy}.migrated`);
    } catch {
      return false;
    }
  },
  slackStatus: async (root, projectId) => {
    // The same call `plugins.ts status` makes for a plugin's panel line.
    const ran = await runBounded(runProcess, ["env", `RALPH_STATE_ROOT=${root}`, `RALPH_PROJECT_ID=${projectId}`, process.execPath, join(pluginsDir(), "slack", "plugin.ts"), "status"], PLUGIN_TIMEOUT_MS, "Slack's status hook");
    return ran.ok ? parseSlackStatus(ran.stdout) : { kind: "unread", why: ran.why };
  },
  discordStatus: async (root, projectId) => {
    const ran = await runBounded(runProcess, ["env", `RALPH_STATE_ROOT=${root}`, `RALPH_PROJECT_ID=${projectId}`, process.execPath, join(pluginsDir(), "discord", "plugin.ts"), "status"], PLUGIN_TIMEOUT_MS, "Discord's status hook");
    return ran.ok ? parseDiscordStatus(ran.stdout) : { kind: "unread", why: ran.why };
  },
  readDotenvFile,
  // Doppler and 1Password are held to the same 10s as the CLI's other calls:
  // their own defaults would outlast the dashboard's budget for the whole
  // report, and one slow read would blank every row instead of reading as one
  // unknown.
  secretSource: (runner, env) =>
    runner === "doppler"
      ? dopplerSource({ project: env.RALPH_SECRETS_PROJECT ?? "", config: env.RALPH_SECRETS_CONFIG ?? "", timeoutMs: DOPPLER_TIMEOUT_MS })
      : runner === "1password"
        ? onePasswordSource({ vault: env.RALPH_SECRETS_VAULT ?? "", item: env.RALPH_SECRETS_ITEM ?? "", timeoutMs: OP_TIMEOUT_MS })
        : secretSourceFor(runner, env),
  run: runProcess,
  listWorkflows: (root) => readdirSync(join(root, ".github", "workflows")),
  readText: (path) => readFileSync(path, "utf8"),
  env: process.env,
};

type Judgement = Pick<ConnectorStatus, "state" | "as" | "detail" | "via" | "stored">;

/**
 * `renamed`: the entry looked under came from a `<NAME>_SECRET` rename this
 * process can see, so an absent one names that rename rather than the default.
 */
type Presence = { kind: "present"; onHost?: boolean } | { kind: "absent"; renamed: boolean } | { kind: "unread"; why: string };

type Login = { ok: true; login: string } | { ok: false; why: string };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();

const TRACKER_NAMES: Record<ProjectConfig["tracker"]["kind"], string> = {
  github: "GitHub issues",
  linear: "Linear",
  jira: "Jira",
  local: "Local",
};

/**
 * A bounded CLI call that never throws: a spawn error is a failure like any
 * other. `label` names it in every failure: `argv[0]` unless that is only a
 * wrapper (`env`) an operator would not recognise.
 */
async function runBounded(run: ProcessRunner, argv: string[], timeoutMs: number, label: string = argv[0] ?? "the command"): Promise<{ ok: true; stdout: string } | { ok: false; why: string }> {
  try {
    const result = await run(argv, timeoutMs);
    if (result.timedOut) return { ok: false, why: `${label} did not answer within ${Math.round(timeoutMs / 1000)}s` };
    if (result.code !== 0) {
      const said = result.stderr.replace(/\s+/g, " ").trim().slice(0, 200);
      return { ok: false, why: `${label} exited ${result.code ?? "abnormally"}${said ? `: ${said}` : ""}` };
    }
    return { ok: true, stdout: result.stdout };
  } catch (error) {
    return { ok: false, why: `${label} could not be run (${messageOf(error)})` };
  }
}

/** The workplace `doppler me --json` names, or null when its JSON is not that shape. */
export function dopplerWorkplace(stdout: string): string | null {
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value !== "object" || value === null) return null;
    const workplace = (value as { workplace?: unknown }).workplace;
    if (typeof workplace !== "object" || workplace === null) return null;
    const name = (workplace as { name?: unknown }).name;
    return typeof name === "string" && name.trim() !== "" ? name.trim() : null;
  } catch {
    return null;
  }
}

/**
 * The account `op whoami --format json` names: its `email`, with the sign-in
 * address (`url`) when it gives one, or null when its JSON is not that shape.
 */
export function onePasswordAccount(stdout: string): string | null {
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value !== "object" || value === null) return null;
    const email = (value as { email?: unknown }).email;
    if (typeof email !== "string" || email.trim() === "") return null;
    const url = (value as { url?: unknown }).url;
    return typeof url === "string" && url.trim() !== "" ? `${email.trim()} · ${url.trim()}` : email.trim();
  } catch {
    return null;
  }
}

/** The environment a named-secret read sees, mapped from the config the way `ralph.sh` exports it. */
function secretsEnv(config: ProjectConfig, root: string, env: Record<string, string | undefined>): Record<string, string | undefined> {
  const secrets = config.secrets;
  return {
    ...env,
    RALPH_SECRETS_PROJECT: secrets.runner === "doppler" ? secrets.project : "",
    RALPH_SECRETS_CONFIG: secrets.runner === "doppler" ? secrets.config : "",
    RALPH_SECRETS_FILE: secrets.runner === "dotenv" ? resolve(root, secrets.file) : "",
    RALPH_SECRETS_VAULT: secrets.runner === "1password" ? secrets.vault : "",
    RALPH_SECRETS_ITEM: secrets.runner === "1password" ? secrets.item : "",
  };
}

/** Everything the per-Connector checks share, each read at most once. */
class Reads {
  private readonly presence = new Map<string, Promise<Presence>>();
  private login: Promise<Login> | null = null;
  private readonly source: SecretSource | null;
  private readonly sourceProblem: string | null;

  constructor(
    readonly config: ProjectConfig,
    readonly projectId: string,
    readonly root: string,
    readonly deps: ConnectorsDeps,
  ) {
    let source: SecretSource | null = null;
    let problem: string | null = null;
    try {
      source = deps.secretSource(config.secrets.runner, secretsEnv(config, root, deps.env));
    } catch (error) {
      problem = messageOf(error);
    }
    this.source = source;
    this.sourceProblem = problem;
  }

  /** Whether a named secret is stored: the value is dropped here and goes no further. */
  secret(name: string): Promise<Presence> {
    let read = this.presence.get(name);
    if (read === undefined) {
      read = this.readSecret(name);
      this.presence.set(name, read);
    }
    return read;
  }

  private async readSecret(name: string): Promise<Presence> {
    const answer = await this.readManaged(name);
    if (answer.kind === "present") return answer;
    // A token saved in the host connector store stands in for a missing
    // manager entry, as `secrets/read.ts` hands it to the loops (#160). It
    // is filed under the default name. A project that renames the entry
    // (`<NAME>_SECRET`) is not offered the store: `ralph.sh` then asks
    // `read.ts` for the renamed entry, which no Connector stands in for, so
    // counting the store here would show connected a token the loop never gets.
    if (connectorForSecret(name) === null || this.projectId === "") return answer;
    if (this.deps.env[`${name}_SECRET`]?.trim()) return answer;
    const fromStore = answer.kind === "absent" || this.config.secrets.runner === "none";
    if (!fromStore) return answer;
    let reading: StoredTokenReading;
    try {
      reading = this.deps.readStoredSecret(this.projectId, name);
    } catch (error) {
      return answer.kind === "absent" ? { kind: "unread", why: `the token stored on this host could not be read: ${messageOf(error)}` } : answer;
    }
    if (reading.kind === "ok") return { kind: "present", onHost: true };
    if (reading.kind === "invalid") return { kind: "unread", why: `the token stored on this host is refused: ${reading.why}` };
    return answer;
  }

  private async readManaged(name: string): Promise<Presence> {
    // `ralph.sh` reads `${NAME}_SECRET:-NAME`: a project may store the token
    // under its own name, so look under that one.
    const rename = this.deps.env[`${name}_SECRET`]?.trim() || "";
    const stored = rename || name;
    // With no secrets runner the token rides in the loops' own launch
    // environment, which this process does not share: absent here says
    // nothing about the loops, and present proves nothing either (this
    // process's environment, and any .env bun loads in the checkout, is not
    // the loops'). So it is "could not tell", and nothing is read.
    if (this.config.secrets.runner === "none") {
      // Named by its default entry, never by the rename: the override is
      // this process's environment, and the report echoes none of it.
      return { kind: "unread", why: `the project has no secrets runner, so ${name} would be in the loops' own environment, which this read cannot see` };
    }
    return this.readStored(stored, rename !== "");
  }

  private async readStored(name: string, renamed: boolean): Promise<Presence> {
    if (this.source === null) return { kind: "unread", why: `the secrets source could not be built (${this.sourceProblem})` };
    let answer: SecretRead;
    try {
      answer = await this.source.read(name);
    } catch (error) {
      return { kind: "unread", why: messageOf(error) };
    }
    if (answer.kind === "value") return { kind: "present" };
    if (answer.kind === "absent") return { kind: "absent", renamed };
    return { kind: "unread", why: answer.why };
  }

  /** Whether this project's store file for `connector` exists; never throws, a failed check is not stored. */
  storedFile(connector: StoredFileConnector): boolean {
    if (this.projectId === "") return false;
    try {
      return this.deps.storedFileExists(this.projectId, connector) === true;
    } catch {
      return false;
    }
  }

  /** The `gh` login: one call shared by every Connector that names it. */
  ghLogin(): Promise<Login> {
    this.login ??= runBounded(this.deps.run, ["gh", "api", "user", "--jq", ".login"], GH_TIMEOUT_MS).then((result): Login => {
      if (!result.ok) return result;
      const login = result.stdout.trim();
      return login === "" ? { ok: false, why: "gh answered with no login" } : { ok: true, login };
    });
    return this.login;
  }
}

/** A role block that is switched off reads as no block: its gate never runs. */
const activeRole = <T extends { enabled: boolean }>(rules: T | null): T | null => (rules !== null && rules.enabled ? rules : null);

/**
 * How a not-chosen Connector's detail starts: the dashboard's copy
 * (`dashboard/contracts.ts`) tells a chosen-but-unconnected card, which it
 * lets Disconnect, from one the config never names.
 */
export const NOT_CHOSEN_PREFIX = "not chosen: ";

const notChosen = (detail: string): Judgement => ({ state: "not-connected", as: null, detail: `${NOT_CHOSEN_PREFIX}${detail}` });

/** A Connector that is chosen and needs one token: connected, missing or unreadable. */
async function byToken(reads: Reads, name: string, as: string | null, connected: string, missing: string): Promise<Judgement> {
  const presence = await reads.secret(name);
  if (presence.kind === "present") return { state: "connected", as, detail: connected };
  if (presence.kind === "absent") {
    // `ralph.sh` reads `${NAME}_SECRET:-NAME` from the supervisor's launch
    // environment, which this process does not share: say where this read
    // looked, so a rename made only there reads as the blind spot it is.
    const where = presence.renamed
      ? `looked under the ${name}_SECRET rename`
      : `looked under ${name}; a ${name}_SECRET rename in the loops' launch environment is out of this read's sight`;
    return { state: "not-connected", as: null, detail: `${missing} (${where})` };
  }
  return { state: "unknown", as: null, detail: `${name} could not be read: ${presence.why}` };
}

/**
 * A built-in that is chosen and needs nothing but `gh`. Without a login read
 * it is unknown, as GitHub Actions is: a signed-out `gh` reads no issue, so
 * a green Connected there would be a lie.
 */
async function withLogin(reads: Reads, chosen: string): Promise<Judgement> {
  const login = await reads.ghLogin();
  return login.ok
    ? { state: "connected", as: login.login, detail: chosen }
    : { state: "unknown", as: null, detail: `${chosen}, but the gh login could not be read (${login.why})` };
}

/**
 * A Linear or Jira the config does not choose, marked `stored` when a valid
 * credential of its kind is on this host anyway: a setup PR still open has
 * stored it, and connecting the other tracker would overwrite it. A missing,
 * unreadable or unusable one is just not stored: the card stays not chosen.
 */
function storedButNotChosen(reads: Reads, kind: "linear" | "jira", why: string): Judgement {
  const plain = notChosen(why);
  if (reads.projectId === "") return plain;
  let reading: CredentialReading;
  try {
    reading = reads.deps.readCredential(reads.projectId);
  } catch {
    return plain;
  }
  if (reading.status !== "ok" || reading.credential.kind !== kind) return plain;
  return { ...plain, detail: `${plain.detail}; a ${TRACKER_NAMES[kind]} token is stored on this host`, stored: true };
}

async function credentialCheck(reads: Reads, kind: "linear" | "jira"): Promise<Judgement> {
  const tracker = reads.config.tracker;
  const name = TRACKER_NAMES[kind];
  if (tracker.kind !== kind) return storedButNotChosen(reads, kind, `the project's tracker is ${TRACKER_NAMES[tracker.kind]}`);
  // The credential is filed under the project id: without one, any file read would be the wrong project's.
  if (reads.projectId === "") return { state: "unknown", as: null, detail: `the ${name} credential could not be looked up: the project id is unknown` };
  let reading: CredentialReading;
  try {
    reading = reads.deps.readCredential(reads.projectId);
  } catch (error) {
    return { state: "unknown", as: null, detail: `the ${name} credential could not be read: ${messageOf(error)}` };
  }
  if (reading.status === "not-connected") return { state: "not-connected", as: null, detail: "no token stored on this host" };
  // A JSON parser's message quotes the text it choked on, which in a
  // hand-edited credential can be the token itself: name the fault, not it.
  if (reading.status === "invalid") {
    const problem = reading.problem.startsWith("not valid JSON") ? "it is not valid JSON" : reading.problem;
    return { state: "unknown", as: null, detail: `the ${name} credential stored on this host is unusable: ${problem}` };
  }
  // The tracker refuses a credential filed for the other kind
  // (tracker/index.ts), so the page must not call it connected.
  if (reading.credential.kind !== kind) {
    return { state: "not-connected", as: null, detail: `the credential stored on this host is for ${TRACKER_NAMES[reading.credential.kind]}, not ${name}` };
  }
  const as = reading.credential.kind === "jira" ? reading.credential.email : null;
  return { state: "connected", as, detail: `the project's tracker is ${name} and its token is stored on this host` };
}

async function sentryCheck(reads: Reads): Promise<Judgement> {
  // The sentinel and the verifier each read Sentry with their own token; the
  // Connector is connected when any user it is configured for has its token.
  const users: { who: string; token: string; as: string }[] = [];
  // A role switched off (`enabled: false`) never reads Sentry, so it does not choose it.
  const sentinel = activeRole(sentinelRules(reads.config));
  if (sentinel !== null && sentinel.reporter.kind === "sentry") {
    users.push({ who: "sentinel", token: SENTINEL_SENTRY_TOKEN_ENV, as: `${sentinel.reporter.org}/${sentinel.reporter.project}` });
  }
  const verifier = activeRole(verifierRules(reads.config));
  if (verifier !== null && reads.config.verifier?.sentry !== undefined) {
    users.push({ who: "verifier", token: VERIFIER_SENTRY_TOKEN_ENV, as: `${verifier.sentry.org}/${verifier.sentry.project}` });
  }
  if (users.length === 0) return notChosen("neither the sentinel nor the verifier reads Sentry");
  // Read together: two slow Doppler reads in a row would eat the dashboard's budget.
  const presences = await Promise.all(users.map((user) => reads.secret(user.token)));
  const unread: string[] = [];
  for (const [index, user] of users.entries()) {
    const presence = presences[index]!;
    if (presence.kind === "present") {
      return {
        state: "connected",
        as: user.as,
        detail: `the ${user.who} reads Sentry and its token is stored${presence.onHost === true ? " on this host" : ""}`,
        via: user.who,
      };
    }
    if (presence.kind === "unread") unread.push(`${user.token} could not be read: ${presence.why}`);
  }
  if (unread.length > 0) return { state: "unknown", as: null, detail: unread.join("; ") };
  return { state: "not-connected", as: null, detail: `Sentry is configured but no token is stored (${users.map((user) => user.token).join(", ")})` };
}

async function posthogCheck(reads: Reads): Promise<Judgement> {
  // Only the sentinel reads PostHog (#163), and only while it is switched on.
  const sentinel = activeRole(sentinelRules(reads.config));
  if (sentinel === null || sentinel.reporter.kind !== "posthog") return notChosen("the sentinel does not read PostHog");
  const reporter = sentinel.reporter;
  const as = `project ${reporter.project}${reporter.host !== null ? ` on ${reporter.host}` : ""}`;
  const presence = await reads.secret(POSTHOG_TOKEN_ENV);
  if (presence.kind === "present") {
    return {
      state: "connected",
      as,
      detail: `the sentinel reads PostHog and its token is stored${presence.onHost === true ? " on this host" : ""}`,
      via: "sentinel",
    };
  }
  if (presence.kind === "unread") return { state: "unknown", as: null, detail: `${POSTHOG_TOKEN_ENV} could not be read: ${presence.why}` };
  return { state: "not-connected", as: null, detail: `PostHog is configured but no token is stored (${POSTHOG_TOKEN_ENV})` };
}

async function buildkiteCheck(reads: Reads): Promise<Judgement> {
  // The pipeline `bk-log.ts` reads logs from: exactly one required
  // `buildkite/<slug>` check, or none it can name.
  const pipeline = pipelineFromChecks(reads.config.requiredChecks);
  if (pipeline === null) {
    const any = reads.config.requiredChecks.some((name) => name.trim().startsWith("buildkite/"));
    if (!any) return notChosen("no required check is a Buildkite pipeline");
    return { state: "unknown", as: null, detail: "more than one required check is a Buildkite pipeline, so bk-log.ts cannot tell which to read" };
  }
  const check = `buildkite/${pipeline}`;
  return byToken(
    reads,
    BUILDKITE_TOKEN_ENV,
    pipeline,
    `the required check ${check} runs on Buildkite and its read token is stored`,
    `the required check ${check} runs on Buildkite but the read token (${BUILDKITE_TOKEN_ENV}) is missing`,
  );
}

async function githubActionsCheck(reads: Reads): Promise<Judgement> {
  let files: string[];
  try {
    files = reads.deps.listWorkflows(reads.root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return notChosen("the project has no .github/workflows directory");
    return { state: "unknown", as: null, detail: `.github/workflows could not be listed: ${messageOf(error)}` };
  }
  if (!files.some((file) => /\.ya?ml$/.test(file))) return notChosen("the project has no workflow file under .github/workflows");
  const login = await reads.ghLogin();
  if (!login.ok) return { state: "unknown", as: null, detail: `the project has GitHub Actions workflows but the gh login could not be read (${login.why})` };
  return { state: "connected", as: login.login, detail: "the project has GitHub Actions workflows and gh is signed in" };
}

async function slackCheck(reads: Reads): Promise<Judgement> {
  // The same rule as `plugins.ts enabledPlugins`: a run's RALPH_PLUGINS, when
  // set, replaces the config's list outright.
  const override = reads.deps.env.RALPH_PLUGINS;
  if (override !== undefined) {
    if (!parsePluginList(override).includes("slack")) return notChosen("this run's RALPH_PLUGINS does not list slack");
  } else if (!(reads.config.plugins ?? []).includes("slack")) {
    return notChosen("the project's config does not list slack under plugins");
  }
  if (reads.projectId === "") return { state: "unknown", as: null, detail: "the Slack settings could not be looked up: the project id is unknown" };
  let status: SlackStatus;
  try {
    status = await reads.deps.slackStatus(reads.root, reads.projectId);
  } catch (error) {
    status = { kind: "unread", why: messageOf(error) };
  }
  if (status.kind === "unread") return { state: "unknown", as: null, detail: `Slack's status could not be read: ${status.why}` };
  if (status.kind === "missing") return { state: "not-connected", as: null, detail: status.why };
  return { state: "connected", as: `#${status.channel.replace(/^#/, "")}`, detail: "Slack is listed under the config's plugins and its settings are stored on this host" };
}

async function discordCheck(reads: Reads): Promise<Judgement> {
  // The same plugin-list rule as Slack's: a run's RALPH_PLUGINS, when set,
  // replaces the config's list outright.
  const override = reads.deps.env.RALPH_PLUGINS;
  if (override !== undefined) {
    if (!parsePluginList(override).includes("discord")) return notChosen("this run's RALPH_PLUGINS does not list discord");
  } else if (!(reads.config.plugins ?? []).includes("discord")) {
    return notChosen("the project's config does not list discord under plugins");
  }
  if (reads.projectId === "") return { state: "unknown", as: null, detail: "the Discord settings could not be looked up: the project id is unknown" };
  let status: DiscordStatus;
  try {
    status = await reads.deps.discordStatus(reads.root, reads.projectId);
  } catch (error) {
    status = { kind: "unread", why: messageOf(error) };
  }
  if (status.kind === "unread") return { state: "unknown", as: null, detail: `Discord's status could not be read: ${status.why}` };
  if (status.kind === "missing") return { state: "not-connected", as: null, detail: status.why };
  // A webhook has no name the status line carries, and its URL is the secret.
  return { state: "connected", as: "webhook", detail: "Discord is listed under the config's plugins and its webhook is stored on this host" };
}

async function dotenvCheck(reads: Reads): Promise<Judgement> {
  const secrets = reads.config.secrets;
  if (secrets.runner !== "dotenv") return notChosen(`the project's secrets runner is ${secrets.runner}`);
  const path = resolve(reads.root, secrets.file);
  const shown = relative(reads.root, path) || path;
  let read: DotenvFileRead;
  try {
    read = reads.deps.readDotenvFile(path);
  } catch (error) {
    return { state: "unknown", as: null, detail: `${shown} could not be read: ${messageOf(error)}` };
  }
  // `why` names an error code or a line number, never the file's contents.
  if (read.kind === "ok") return { state: "connected", as: shown, detail: `the project's secrets come from ${shown}, which reads cleanly` };
  if (read.kind === "missing") return { state: "not-connected", as: null, detail: `the project's secrets runner is dotenv but ${shown} does not exist` };
  return { state: "unknown", as: null, detail: `${shown} is ${read.kind}: ${read.why}` };
}

async function dopplerCheck(reads: Reads): Promise<Judgement> {
  const secrets = reads.config.secrets;
  if (secrets.runner !== "doppler") return notChosen(`the project's secrets runner is ${secrets.runner}`);
  const me = await runBounded(reads.deps.run, ["doppler", "me", "--json"], DOPPLER_TIMEOUT_MS);
  if (!me.ok) {
    // Doppler says "you must provide a token" when nobody ran `doppler login`
    // (the same reading as the dashboard's onboarding); anything else is not
    // fixed by signing in, so it stays unknown.
    if (/token|login|unauthori[sz]ed|authenticat/i.test(me.why)) {
      return { state: "not-connected", as: null, detail: `Doppler is not signed in on this host (${me.why})` };
    }
    return { state: "unknown", as: null, detail: `doppler me failed: ${me.why}` };
  }
  const workplace = dopplerWorkplace(me.stdout);
  if (workplace === null) return { state: "unknown", as: null, detail: "doppler me answered, but not with a workplace" };
  return { state: "connected", as: workplace, detail: `the project's secrets come from Doppler (${secrets.project}/${secrets.config}) and it is signed in` };
}

/**
 * The fixed part of Qodo's not-chosen detail when the prompt fragment has no
 * Qodo step: the dashboard tells it from "switched off" (connecting needs a
 * prompt edit, not a config PR), through its copy in `dashboard/contracts.ts`.
 */
export const QODO_NO_STEP = "does not mention qodo-review.ts";

async function onePasswordCheck(reads: Reads): Promise<Judgement> {
  const secrets = reads.config.secrets;
  if (secrets.runner !== "1password") return notChosen(`the project's secrets runner is ${secrets.runner}`);
  // whoami (and, when it says signed out, the vault list): neither returns a secret value.
  const me = await runBounded(reads.deps.run, ["op", "whoami", "--format", "json"], OP_TIMEOUT_MS);
  if (!me.ok) {
    // op says "You are not currently signed in" (or that the session expired)
    // when nobody is signed in on this host; anything else is not fixed by
    // signing in, so it stays unknown.
    if (/not (currently )?signed in|signin|sign in|session expired|unauthori[sz]ed|authenticat/i.test(me.why)) {
      // Through the desktop app's CLI integration whoami says "not signed
      // in" until another command has authorised the process, while `op
      // vault list` answers (names only, no secret value): a listing means
      // op is signed in, under no account it names.
      const vaults = await runBounded(reads.deps.run, ["op", "vault", "list", "--format", "json"], OP_TIMEOUT_MS);
      if (vaults.ok) {
        return { state: "connected", as: null, detail: `the project's secrets come from 1Password (${secrets.vault}/${secrets.item}) and op answers through the desktop app` };
      }
      return { state: "not-connected", as: null, detail: `1Password is not signed in on this host (${me.why})` };
    }
    return { state: "unknown", as: null, detail: `op whoami failed: ${me.why}` };
  }
  const account = onePasswordAccount(me.stdout);
  if (account === null) return { state: "unknown", as: null, detail: "op whoami answered, but not with an account" };
  return { state: "connected", as: account, detail: `the project's secrets come from 1Password (${secrets.vault}/${secrets.item}) and op is signed in` };
}

/**
 * Why a deploy connector is not chosen when the project has no active
 * verifier at all. Exported because the dashboard holds Add on exactly this
 * text: a token stored for no verifier would show connected and do nothing.
 */
export const NO_VERIFIER = "the project has no verifier";

async function qodoCheck(reads: Reads): Promise<Judgement> {
  // The fragment first: without the step, switching Qodo on in the config
  // would connect nothing, so the card must say a prompt edit is needed.
  const fragment = reads.config.promptFragment;
  let text: string;
  try {
    text = reads.deps.readText(resolve(reads.root, fragment));
  } catch (error) {
    return { state: "unknown", as: null, detail: `the prompt fragment ${fragment} could not be read: ${messageOf(error)}` };
  }
  if (!text.includes("qodo-review.ts")) return notChosen(`the prompt fragment ${fragment} ${QODO_NO_STEP}`);
  // Optional chaining: a config built by hand (not through the read, which
  // always defaults the block) reads as on, the behaviour it had before.
  if (reads.config.qodo?.enabled === false) {
    return notChosen("the project's config turns Qodo's review wait off (qodo.enabled is false)");
  }
  return { state: "connected", as: null, detail: `the prompt fragment ${fragment} has the loop answer Qodo's review` };
}

/** `judged`, marked `stored` when this project's store file for `connector` exists, whatever its state. */
const markStored = (reads: Reads, connector: StoredFileConnector, judged: Judgement): Judgement =>
  reads.storedFile(connector) ? { ...judged, stored: true } : judged;

async function judge(check: ConnectorCheck, reads: Reads): Promise<Judgement> {
  const config = reads.config;
  switch (check) {
    case "github-issues":
      if (config.tracker.kind !== "github") return notChosen(`the project's tracker is ${TRACKER_NAMES[config.tracker.kind]}`);
      return withLogin(reads, "the project's tracker is GitHub issues");
    case "local-tracker":
      if (config.tracker.kind !== "local") return notChosen(`the project's tracker is ${TRACKER_NAMES[config.tracker.kind]}`);
      return { state: "connected", as: null, detail: `the project's tracker is the local file ${config.tracker.file}` };
    case "linear-credential":
      return credentialCheck(reads, "linear");
    case "jira-credential":
      return credentialCheck(reads, "jira");
    case "sentry-token":
      return sentryCheck(reads);
    case "posthog-token":
      // Marked even when not chosen: a key left stored after the sentinel
      // moved off PostHog (or its setup PR closed unmerged) keeps its Disconnect.
      return markStored(reads, "posthog", await posthogCheck(reads));
    case "github-deployments": {
      const verifier = activeRole(verifierRules(config));
      if (verifier === null || verifier.deploy.source !== "github-deployments") return notChosen("the verifier does not read GitHub Deployments");
      return withLogin(reads, `the verifier reads GitHub Deployments (${verifier.deploy.environment})`);
    }
    case "vercel-token": {
      const verifier = activeRole(verifierRules(config));
      if (verifier === null || verifier.deploy.source !== "vercel") return markStored(reads, "vercel", notChosen("the verifier does not read Vercel deploys"));
      return markStored(reads, "vercel", await byToken(
        reads,
        VERCEL_TOKEN_ENV,
        verifier.deploy.project,
        "the verifier reads Vercel deploys and its token is stored",
        `the verifier reads Vercel deploys but its token (${VERCEL_TOKEN_ENV}) is missing`,
      ));
    }
    case "netlify-token": {
      const verifier = activeRole(verifierRules(config));
      if (verifier === null) return markStored(reads, "netlify", notChosen(NO_VERIFIER));
      if (verifier.deploy.source !== "netlify") return markStored(reads, "netlify", notChosen("the verifier does not read Netlify deploys"));
      return markStored(reads, "netlify", await byToken(
        reads,
        NETLIFY_TOKEN_ENV,
        verifier.deploy.site,
        "the verifier reads Netlify deploys and its token is stored",
        `the verifier reads Netlify deploys but its token (${NETLIFY_TOKEN_ENV}) is missing`,
      ));
    }
    case "buildkite-token":
      return markStored(reads, "buildkite", await buildkiteCheck(reads));
    case "github-actions-workflows":
      return githubActionsCheck(reads);
    case "slack-settings":
      return markStored(reads, "slack", await slackCheck(reads));
    case "discord-settings":
      return markStored(reads, "discord", await discordCheck(reads));
    case "dotenv-file":
      return dotenvCheck(reads);
    case "doppler-login":
      return dopplerCheck(reads);
    case "op-signin":
      return onePasswordCheck(reads);
    case "qodo-fragment":
      return qodoCheck(reads);
  }
}

function report(project: string, problems: string[], judged: Judgement[]): ConnectorsReport {
  const entries: readonly ConnectorEntry[] = CONNECTORS;
  const statuses = entries.map((entry, index): ConnectorStatus => ({
    id: entry.id,
    slot: entry.slot,
    name: entry.name,
    builtin: entry.builtin,
    ...judged[index]!,
  }));
  return {
    project,
    slots: SLOTS.map((slot) => ({ id: slot.id, title: slot.title, several: slot.several, connectors: statuses.filter((status) => status.slot === slot.id) })),
    problems,
  };
}

/** The project's Connectors, Slot by Slot. Never throws: a failed read is `unknown`. */
export async function connectorStatuses(input: ConnectorsInput, deps: ConnectorsDeps = defaultDeps): Promise<ConnectorsReport> {
  const problems: string[] = [];
  let project = "";
  try {
    project = deps.projectId(input.root);
  } catch (error) {
    problems.push(`the project id could not be read: ${messageOf(error)}`);
  }
  let config: ProjectConfig;
  try {
    config = deps.loadConfig(input.root);
  } catch (error) {
    const why = `the project config could not be loaded: ${messageOf(error)}`;
    problems.push(why);
    return report(project, problems, CONNECTORS.map(() => ({ state: "unknown", as: null, detail: why })));
  }
  const reads = new Reads(config, project, input.root, deps);
  const judged = await Promise.all(
    CONNECTORS.map((entry) =>
      judge(entry.check, reads).catch((error: unknown): Judgement => ({ state: "unknown", as: null, detail: `the check failed: ${messageOf(error)}` })),
    ),
  );
  return report(project, problems, judged);
}
