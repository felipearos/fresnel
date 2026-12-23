/**
 * The host connector store (felipearos/software-factory#160, #162): a
 * Connector's secrets kept on this host, per project, so the dashboard can
 * connect one without a secrets manager:
 * `$XDG_CONFIG_HOME/ralph/connectors/<project-id>/<connector-id>.json`, else
 * `~/.config/ralph/connectors/<project-id>/<connector-id>.json`, holding one
 * JSON object: `{ "token": "..." }`, plus `retryToken` for Buildkite and
 * `channel`, `kinds`, `template` for Slack, and `kinds`, `template` for
 * Discord, whose `token` is its webhook URL.
 *
 * On the host and never in the repo, for the reason `tracker/credentials.ts`
 * gives: a token committed to `.ralph/` travels with every clone. Mode 0600
 * is required, not advised, so a loose file is refused rather than becoming
 * the norm. A missing file is an answer ("not connected"), not a failure.
 *
 *   bun connectors/store.ts test   sentry    --project <id>   < {"token":…,"org"?:…,"project"?:…}
 *   bun connectors/store.ts test   posthog   --project <id>   < {"token":…,"project"?:…,"host"?:…}
 *   bun connectors/store.ts test   vercel    --project <id>   < {"token":…}
 *   bun connectors/store.ts test   netlify   --project <id>   < {"token":…,"site"?:…}
 *   bun connectors/store.ts test   buildkite --project <id>   < {"token":…,"retryToken"?:…}
 *   bun connectors/store.ts test   slack     --project <id>   < {"token":…,"channel":"C…"}
 *   bun connectors/store.ts test   discord   --project <id>   < {"token":"https://discord.com/api/webhooks/…"}
 *   bun connectors/store.ts save   <connector> --project <id> < the same
 *   bun connectors/store.ts remove <connector> --project <id>
 *
 * The secrets come on stdin, never argv: argv is readable by every local
 * user through `ps`. Every message is redacted of each of them, because a
 * vendor error may echo one back. Exit codes: 0 ok · 1 refused · 64 usage.
 */
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { isReporterHost, loadProjectConfig, POSTHOG_PROJECT_ID, sentinelRules, verifierRules, type ProjectConfig, type SentinelRules, type VerifierRules } from "../loop/project-config";
import { projectRoot } from "../loop/paths";
import type { Fetch } from "../reporter/types";
import { CHECK_UNREACHABLE_EXIT } from "../secrets/check-exit";
import { checkToken, POSTHOG_TOKEN_ENV, SENTRY_TOKEN_ENV } from "../sentinel/credentials";

type Env = Record<string, string | undefined>;

/** The Slack plugin's bot token, as the loops are handed it. */
export const SLACK_TOKEN_ENV = "RALPH_SLACK_BOT_TOKEN";
/** The Discord plugin's webhook URL, as the loops are handed it (#165). */
export const DISCORD_WEBHOOK_ENV = "RALPH_DISCORD_WEBHOOK_URL";
// Spelled here rather than imported: `connectors/status.ts` imports this
// module, and `secrets/read.ts` loads it on every absent role secret, so its
// static imports stay the few the store itself needs. The vendor checks
// (`ci/bk-log.ts`, `verifier/credentials.ts`) are loaded by the CLI's
// checkers only, when a token is tested.
const VERCEL_TOKEN_ENV = "RALPH_VERIFIER_VERCEL_TOKEN";
const NETLIFY_TOKEN_ENV = "RALPH_VERIFIER_NETLIFY_TOKEN";
const BUILDKITE_READ_TOKEN_ENV = "RALPH_BUILDKITE_READ_TOKEN";
const BUILDKITE_RETRY_TOKEN_ENV = "RALPH_BUILDKITE_RETRY_TOKEN";

/**
 * Each storable connector, and for each field of its file that holds a
 * secret, the role env name that field stands in for. The key order is the
 * dashboard's (`STORABLE_CONNECTOR_IDS` in `dashboard/contracts.ts`).
 */
export const STORABLE_CONNECTORS = {
  sentry: { token: SENTRY_TOKEN_ENV },
  posthog: { token: POSTHOG_TOKEN_ENV },
  vercel: { token: VERCEL_TOKEN_ENV },
  netlify: { token: NETLIFY_TOKEN_ENV },
  buildkite: { token: BUILDKITE_READ_TOKEN_ENV, retryToken: BUILDKITE_RETRY_TOKEN_ENV },
  slack: { token: SLACK_TOKEN_ENV },
  discord: { token: DISCORD_WEBHOOK_ENV },
} as const satisfies Record<string, Record<string, string>>;

export type StorableConnector = keyof typeof STORABLE_CONNECTORS;

/**
 * Secret fields a file may leave out. A Buildkite retry token is only for
 * the CI doctor's retries: a missing one is "not connected", not a broken file.
 */
const OPTIONAL_FIELDS: Partial<Record<StorableConnector, readonly string[]>> = { buildkite: ["retryToken"] };

const isStorable = (id: string): id is StorableConnector => Object.hasOwn(STORABLE_CONNECTORS, id);

const secretFields = (connector: StorableConnector): string[] => Object.keys(STORABLE_CONNECTORS[connector]);

const isOptional = (connector: StorableConnector, field: string): boolean => OPTIONAL_FIELDS[connector]?.includes(field) ?? false;

/** The connector and field whose stored secret stands in for env name `name`, or null. */
export function connectorForSecret(name: string): { connector: StorableConnector; field: string } | null {
  for (const [connector, fields] of Object.entries(STORABLE_CONNECTORS)) {
    for (const [field, secret] of Object.entries(fields)) {
      if (secret === name) return { connector: connector as StorableConnector, field };
    }
  }
  return null;
}

export type StoredTokenReading =
  | { kind: "ok"; token: string }
  | { kind: "not-connected" }
  | { kind: "invalid"; why: string };

export type StoredFileReading =
  | { kind: "ok"; record: Record<string, unknown> }
  | { kind: "not-connected" }
  | { kind: "invalid"; why: string };

/** A project id is one path segment: it names a directory, and must never climb out of the store. */
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function storeDir(projectId: string, env: Env = process.env): string {
  if (!PROJECT_ID.test(projectId) || projectId.includes("..")) {
    throw new Error(`'${projectId}' is not a project id`);
  }
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return join(xdg ? xdg : join(homedir(), ".config"), "ralph", "connectors", projectId);
}

export function storedTokenPath(projectId: string, connector: StorableConnector, env: Env = process.env): string {
  if (!isStorable(connector)) throw new Error(`'${connector}' is not a storable connector`);
  return join(storeDir(projectId, env), `${connector}.json`);
}

/** The whole stored record, refused when other users can read it or it is not a JSON object. */
export function readStoredFile(projectId: string, connector: StorableConnector, env: Env = process.env): StoredFileReading {
  const path = storedTokenPath(projectId, connector, env);
  if (!existsSync(path)) return { kind: "not-connected" };
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    return { kind: "invalid", why: `mode ${mode.toString(8)} lets other users read it; run chmod 600 ${path}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // Not the parser's message: it quotes the text it choked on, which is the token.
    return { kind: "invalid", why: `${path} is not valid JSON` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "invalid", why: `${path} is not a JSON object` };
  }
  return { kind: "ok", record: parsed as Record<string, unknown> };
}

function readStoredField(projectId: string, connector: StorableConnector, field: string, env: Env): StoredTokenReading {
  const file = readStoredFile(projectId, connector, env);
  if (file.kind !== "ok") return file;
  const value = file.record[field];
  if (isOptional(connector, field) && (value === undefined || value === null || (typeof value === "string" && value.trim() === ""))) {
    return { kind: "not-connected" };
  }
  if (typeof value !== "string" || value.trim() === "") {
    return { kind: "invalid", why: `${storedTokenPath(projectId, connector, env)} has no non-empty '${field}'` };
  }
  return { kind: "ok", token: value.trim() };
}

export function readStoredToken(projectId: string, connector: StorableConnector, env: Env = process.env): StoredTokenReading {
  return readStoredField(projectId, connector, "token", env);
}

/** The stored secret that stands in for env name `name`; not connected when no connector stores it. */
export function readStoredSecret(projectId: string, name: string, env: Env = process.env): StoredTokenReading {
  const target = connectorForSecret(name);
  if (target === null) return { kind: "not-connected" };
  return readStoredField(projectId, target.connector, target.field, env);
}

/**
 * Write a record with mode 0600 from the first byte: created under a
 * temporary name with that mode, then renamed, so no reader ever sees it
 * looser or half-written. Secret fields are trimmed; an empty optional one
 * is left out, and an empty required one refused.
 *
 * `exclusive` creates the record only when there is none: the temporary file
 * is hard-linked into place instead of renamed over it, and a record already
 * there throws an error whose `code` is `EEXIST`. The Slack plugin's
 * migration writes this way, so a dashboard save that landed after it read
 * the store is never overwritten by the older settings it migrates.
 */
export function writeStored(
  projectId: string,
  connector: StorableConnector,
  record: Record<string, unknown>,
  env: Env = process.env,
  options: { exclusive?: boolean } = {},
): string {
  const out: Record<string, unknown> = { ...record };
  for (const field of secretFields(connector)) {
    const value = out[field];
    const blank = value === undefined || value === null || (typeof value === "string" && value.trim() === "");
    if (blank && isOptional(connector, field)) {
      delete out[field];
      continue;
    }
    // Named by field, never by value.
    if (typeof value !== "string" || blank) throw new Error(`refusing to store an empty '${field}'`);
    out[field] = value.trim();
  }
  const path = storedTokenPath(projectId, connector, env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  chmodSync(partial, 0o600);
  if (options.exclusive !== true) {
    renameSync(partial, path);
    return path;
  }
  try {
    linkSync(partial, path);
  } finally {
    // Linked or not, the temporary name goes: on EEXIST the other writer's record stays as it is.
    try {
      unlinkSync(partial);
    } catch {
      // Already gone; nothing to tidy.
    }
  }
  return path;
}

export function writeStoredToken(projectId: string, connector: StorableConnector, token: string, env: Env = process.env): string {
  if (token.trim() === "") throw new Error("refusing to store an empty token");
  return writeStored(projectId, connector, { token }, env);
}

/**
 * The Slack plugin's settings file from before the store (#162):
 * `RALPH_SLACK_CONFIG_DIR`, else `~/.config/ralph/slack/<project id>.json`.
 * Spelled here, not imported: the core never imports plugin code. The plugin
 * migrates it into the store on first read and leaves a `.migrated` copy.
 */
export function legacySlackSettingsPath(projectId: string, env: Env = process.env): string {
  return join(env.RALPH_SLACK_CONFIG_DIR ?? join(homedir(), ".config", "ralph", "slack"), `${projectId}.json`);
}

/**
 * True when a stored token was removed, false when there was none. Removing
 * Slack also removes its pre-store settings file and that file's `.migrated`
 * copy, so a disconnect leaves nothing the plugin could reconnect from.
 */
export function removeStoredToken(projectId: string, connector: StorableConnector, env: Env = process.env): boolean {
  const path = storedTokenPath(projectId, connector, env);
  const paths = connector === "slack" ? [path, legacySlackSettingsPath(projectId, env), `${legacySlackSettingsPath(projectId, env)}.migrated`] : [path];
  let removed = false;
  for (const target of paths) {
    if (!existsSync(target)) continue;
    rmSync(target);
    removed = true;
  }
  return removed;
}

// ── CLI ────────────────────────────────────────────────────────────────────

export const USAGE = "usage: bun connectors/store.ts <test|save|remove> <sentry|posthog|vercel|netlify|buildkite|slack|discord> --project <id>";

const VERBS = ["test", "save", "remove"] as const;
type Verb = (typeof VERBS)[number];

/** A Sentry org or project slug. */
const SLUG = /^[a-z0-9_-]+$/;

/** A Slack conversation id: a channel, a private group or a DM. A `#name` is not one, and the plugin posts by id. */
const SLACK_CHANNEL_ID = /^[CGD][A-Z0-9]{6,}$/;

export const SLACK_AUTH_TEST_URL = "https://slack.com/api/auth.test";
const SLACK_TIMEOUT_MS = 15_000;

/**
 * A Discord channel webhook: the stable host or its ptb/canary twins, the
 * legacy discordapp.com, then the webhook's id and token. Anything else is
 * refused before a request, so a pasted URL never goes to another host.
 */
const DISCORD_WEBHOOK_URL = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9_-]+\/?$/;
const DISCORD_TIMEOUT_MS = 15_000;
/** Each Buildkite call's bound: well inside the 30 s the dashboard gives the whole CLI run before it kills it. */
export const BUILDKITE_TIMEOUT_MS = 12_000;

/** `fetcher` with every call bounded to `ms`, keeping a signal the caller gave. */
function boundedFetcher(fetcher: Fetch, ms: number): Fetch {
  return (url, init) => {
    const timeout = AbortSignal.timeout(ms);
    return fetcher(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
  };
}

const CHECK_PREFIX = "sentinel-credentials: ";
const VERIFIER_PREFIX = "verifier-credentials: ";

/**
 * Whether a checked token may be saved: a proved one, or one whose vendor
 * could not be asked. The save is not what hands it to a loop: `ralph.sh`
 * runs the same check first, and again until the vendor answers (#653).
 */
const storable = (code: number): boolean => code === 0 || code === CHECK_UNREACHABLE_EXIT;

export interface StoreDeps {
  env: Env;
  /** What the CLI read on stdin; only `test` and `save` read it. */
  stdin: string;
  fetcher?: Fetch;
  /** The project's own `sentinel` rules (null: no block); may throw when the config cannot be read. */
  loadRules: () => SentinelRules | null;
  /** The project's whole config, for Vercel, Netlify, Buildkite and Slack; may throw when it cannot be read. */
  loadConfig: () => ProjectConfig;
}

export interface StoreRun {
  code: number;
  stdout: string;
  stderr: string;
}

const usage = (why: string): StoreRun => ({ code: 64, stdout: "", stderr: `connectors/store: ${why}\n${USAGE}\n` });

const refused = (message: string): StoreRun => ({ code: 1, stdout: `${JSON.stringify({ ok: false, message })}\n`, stderr: "" });

const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0]!;

type ReporterKind = SentinelRules["reporter"]["kind"];

/**
 * The rules for a reporter named on stdin: the defaults `sentinelRules` gives
 * any block, every environment read. `org` is Sentry's ("" for PostHog),
 * `host` PostHog's (null for Sentry, and for PostHog Cloud US).
 */
function explicitRules(kind: ReporterKind, org: string, project: string, host: string | null): SentinelRules {
  const config = { sentinel: { reporter: { kind, project } } } as ProjectConfig;
  return { ...sentinelRules(config)!, reporter: { kind, org, project, host, environment: null } };
}

/** Whether the project's own config already reads reporter `kind` through an active sentinel block. */
function configuredFrom(rules: SentinelRules | null, kind: ReporterKind): boolean {
  if (rules === null || !rules.enabled || rules.reporter.kind !== kind || rules.reporter.project === "") return false;
  return kind === "posthog" || rules.reporter.org !== "";
}

/** The stdin fields: `token`, and the connector's other string fields. */
type Input = { token: string } & Record<string, string | undefined>;

/** The string fields each connector reads from stdin beside `token`. */
const INPUT_FIELDS: Record<StorableConnector, readonly string[]> = {
  sentry: ["org", "project"],
  posthog: ["project", "host"],
  vercel: [],
  netlify: ["site"],
  buildkite: ["retryToken"],
  slack: ["channel"],
  discord: [],
};

function parseInput(connector: StorableConnector, stdin: string): Input | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch {
    // Never echo the input, nor the parser's message that quotes it: it carries the token.
    return "stdin is not a JSON object";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "stdin is not a JSON object";
  const record = parsed as Record<string, unknown>;
  if (typeof record.token !== "string" || record.token.trim() === "") return "stdin needs a non-empty string 'token'";
  const input: Input = { token: record.token.trim() };
  for (const key of INPUT_FIELDS[connector]) {
    if (record[key] !== undefined && typeof record[key] !== "string") return `'${key}' must be a string`;
    input[key] = record[key] as string | undefined;
  }
  return input;
}

/** A proved input: what the page shows it as, and the record a save writes. */
interface Checked {
  as: string;
  message: string;
  configured: boolean;
  record: Record<string, unknown>;
}

type Checker = (projectId: string, input: Input, deps: StoreDeps) => Promise<Checked | StoreRun>;

const CHECKERS: Record<StorableConnector, Checker> = {
  sentry: checkSentry,
  posthog: checkPostHog,
  vercel: checkVercel,
  netlify: checkNetlify,
  buildkite: checkBuildkite,
  slack: checkSlack,
  discord: checkDiscord,
};

/** The CLI's whole behaviour, without the process: argv after the script, and its deps. */
export async function runStore(argv: string[], deps: StoreDeps): Promise<StoreRun> {
  const [verb, connector, flag, projectId, ...rest] = argv;
  if (!(VERBS as readonly string[]).includes(verb ?? "")) return usage(`unknown verb ${JSON.stringify(verb ?? "")}`);
  if (!isStorable(connector ?? "")) return usage(`unknown connector ${JSON.stringify(connector ?? "")}`);
  if (flag !== "--project" || projectId === undefined || rest.length > 0) return usage("missing --project <id>");
  if (!PROJECT_ID.test(projectId) || projectId.includes("..")) return usage(`'${projectId}' is not a project id`);
  const id = connector as StorableConnector;

  if ((verb as Verb) === "remove") {
    if (id === "slack" || id === "discord") {
      const held = pluginStillListed(id, deps);
      if (held !== null) return refused(held);
    }
    try {
      return { code: 0, stdout: `${JSON.stringify({ removed: removeStoredToken(projectId, id, deps.env) })}\n`, stderr: "" };
    } catch (error) {
      // A refusal the page can show, not an uncaught throw whose reason only stderr held.
      return refused(`the stored token could not be removed: ${firstLine(error)}`);
    }
  }

  const input = parseInput(id, deps.stdin);
  if (typeof input === "string") return usage(input);
  // Every secret the input carries, not just `token`: a vendor error, or a
  // field echoed back, could carry any of them. Never let one reach the dashboard.
  const secrets = secretFields(id)
    .map((field) => input[field]?.trim() ?? "")
    .filter((value) => value !== "");
  let run: StoreRun;
  try {
    run = await testOrSave(verb as "test" | "save", projectId, id, input, deps);
  } catch (error) {
    // A checker that throws is a refusal the page can show, never an uncaught throw.
    run = refused(`the ${id} credentials could not be checked: ${firstLine(error)}`);
  }
  const redact = (text: string) => secrets.reduce((out, secret) => out.split(secret).join("<redacted>"), text);
  return { code: run.code, stdout: redact(run.stdout), stderr: redact(run.stderr) };
}

/**
 * Why a notify plugin's (Slack's, Discord's) stored settings must stay, or
 * null when they may go. The
 * dashboard removes them only once the base branch has the plugin off, but it
 * judges that from the PR it tried to open; the checkout the loops run is
 * re-checked here, so a branch not yet pulled (or loops not yet restarted
 * on it) never loses the settings they still post with. A checkout with no
 * config at all runs no loop that could read them.
 */
function pluginStillListed(plugin: "slack" | "discord", deps: StoreDeps): string | null {
  // As `plugins.ts enabledPlugins` reads the project's part (the host's list,
  // #868, does not hold a project's Disconnect back): a run's RALPH_PLUGINS overrides the checkout's list, so a plugin turned on there
  // still posts with the stored settings whatever the config says.
  // Split as `plugins.ts parsePluginList` splits it, not imported: that module
  // pulls the frontier in, and the secrets reader loads this one.
  const override = deps.env.RALPH_PLUGINS;
  if (override !== undefined && override.split(/[\s,]+/).includes(plugin)) {
    return `this run's RALPH_PLUGINS still lists ${plugin}: take it out and restart the loops, then Disconnect again`;
  }
  let plugins: readonly string[];
  try {
    plugins = deps.loadConfig().plugins ?? [];
  } catch (error) {
    if (configMissing(error)) return null;
    return `the project's checkout config could not be read (${firstLine(error)}), so the stored settings are kept`;
  }
  if (plugins.includes(plugin)) {
    return `the project's checkout still lists ${plugin} in plugins: pull its base branch and restart the loops, then Disconnect again`;
  }
  return null;
}

/** A config read that failed because there is no file: `loadProjectConfig` names the errno in its message. */
function configMissing(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return true;
  return error instanceof Error && /\(ENOENT\)/.test(error.message);
}

async function testOrSave(verb: "test" | "save", projectId: string, connector: StorableConnector, input: Input, deps: StoreDeps): Promise<StoreRun> {
  const checked = await CHECKERS[connector](projectId, input, deps);
  if ("code" in checked) return checked;
  const { as, message, configured, record } = checked;

  if (verb === "test") return { code: 0, stdout: `${JSON.stringify({ ok: true, as, message })}\n`, stderr: "" };

  try {
    writeStored(projectId, connector, record, deps.env);
  } catch (error) {
    return refused(`the token could not be stored: ${firstLine(error)}`);
  }
  return { code: 0, stdout: `${JSON.stringify({ saved: true, as, configured, message })}\n`, stderr: "" };
}

async function checkSentry(_projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  const { token, org, project } = input;

  // The project's own rules: the target when stdin names none, and what `configured` reports on.
  let own: SentinelRules | null = null;
  let ownProblem: string | null = null;
  try {
    own = deps.loadRules();
  } catch (error) {
    ownProblem = `the project's config could not be read: ${firstLine(error)}`;
  }
  const other = otherReporter(own, "sentry");
  if (other !== null) return refused(other);

  let rules: SentinelRules;
  if (org !== undefined || project !== undefined) {
    if (org === undefined || project === undefined) return refused("name both 'org' and 'project', or neither");
    if (!SLUG.test(org) || !SLUG.test(project)) return refused("'org' and 'project' must be Sentry slugs (a-z, 0-9, _ and -)");
    // A project that already reads Sentry is read where its config says: a
    // token proved against another org/project would be stored, reported as
    // set up, and then withheld by the loop's own check of the real one.
    if (configuredFrom(own, "sentry") && (own!.reporter.org !== org || own!.reporter.project !== project)) {
      return refused(`the project's sentinel already reads ${own!.reporter.org}/${own!.reporter.project}; test the token against that, or change the config by hand`);
    }
    rules = explicitRules("sentry", org, project, null);
  } else if (ownProblem !== null) {
    return refused(`${ownProblem}; name the Sentry 'org' and 'project' instead`);
  } else if (own === null || own.reporter.org === "" || own.reporter.project === "") {
    return refused("no Sentry org and project: name 'org' and 'project', or give the project a 'sentinel' block");
  } else {
    rules = own;
  }

  const check = await checkToken("sentry", {
    env: { ...deps.env, [SENTRY_TOKEN_ENV]: token },
    rules,
    fetcher: deps.fetcher,
  });
  const message = check.message.startsWith(CHECK_PREFIX) ? check.message.slice(CHECK_PREFIX.length) : check.message;
  if (!storable(check.code)) return refused(message);
  // An unproved check (Sentry unreachable) stores anyway: the supervisor proves it before any loop gets it. The message says so.
  return { as: `${rules.reporter.org}/${rules.reporter.project}`, message, configured: configuredFrom(own, "sentry"), record: { token } };
}

/** PostHog Cloud US when absent, and a trailing slash ignored: `https://eu.posthog.com/` is the config's `https://eu.posthog.com`. */
const POSTHOG_DEFAULT_HOST = "https://us.posthog.com";
/**
 * Why a key for `kind` is refused while an active sentinel reads the other
 * reporter, or null. Its setup PR would be refused ("already set up"), so the
 * key would sit on the host with nothing reading it and no card to remove it.
 * A switched-off sentinel is not one: connecting re-enables it on the new kind.
 */
function otherReporter(own: SentinelRules | null, kind: ReporterKind): string | null {
  if (own === null || !own.enabled || own.reporter.kind === kind) return null;
  const names: Record<ReporterKind, string> = { sentry: "Sentry", posthog: "PostHog" };
  return `the project's sentinel reads ${names[own.reporter.kind]}; disconnect ${names[own.reporter.kind]} first, then connect ${names[kind]}. Nothing was stored`;
}

function sameHost(a: string | null, b: string | null): boolean {
  const norm = (host: string | null) => (host ?? POSTHOG_DEFAULT_HOST).replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

async function checkPostHog(_projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  const { token } = input;
  const project = input.project?.trim() === "" ? undefined : input.project?.trim();
  const host = input.host?.trim() === "" ? undefined : input.host?.trim();

  // The project's own rules: the target when stdin names none, and what `configured` reports on.
  let own: SentinelRules | null = null;
  let ownProblem: string | null = null;
  try {
    own = deps.loadRules();
  } catch (error) {
    ownProblem = `the project's config could not be read: ${firstLine(error)}`;
  }
  const configured = configuredFrom(own, "posthog");
  const other = otherReporter(own, "posthog");
  if (other !== null) return refused(other);

  let rules: SentinelRules;
  if (project !== undefined || host !== undefined) {
    if (project === undefined) return refused("name the PostHog 'project' when naming its 'host'");
    if (!POSTHOG_PROJECT_ID.test(project)) return refused("'project' must be a PostHog project id (digits)");
    if (host !== undefined && !isReporterHost(host)) return refused("'host' must be an https URL with no path, like 'https://eu.posthog.com'");
    // A project that already reads PostHog is read where its config says: a
    // token proved against another project or host would be stored, reported
    // as set up, and then withheld by the loop's own check of the real one.
    if (configured && (own!.reporter.project !== project || !sameHost(own!.reporter.host, host ?? null))) {
      const where = `project ${own!.reporter.project}${own!.reporter.host !== null ? ` on ${own!.reporter.host}` : ""}`;
      return refused(`the project's sentinel already reads PostHog ${where}; test the token against that, or change the config by hand`);
    }
    rules = explicitRules("posthog", "", project, host ?? null);
  } else if (ownProblem !== null) {
    return refused(`${ownProblem}; name the PostHog 'project' instead`);
  } else if (!configured) {
    return refused("no PostHog project: name 'project', or give the project a 'sentinel' block that reads PostHog");
  } else {
    rules = own!;
  }

  const check = await checkToken("posthog", {
    env: { ...deps.env, [POSTHOG_TOKEN_ENV]: token },
    rules,
    fetcher: deps.fetcher,
  });
  const message = check.message.startsWith(CHECK_PREFIX) ? check.message.slice(CHECK_PREFIX.length) : check.message;
  if (!storable(check.code)) return refused(message);
  // An unproved check (PostHog unreachable) stores anyway, as Sentry's does; the message says so.
  const as = `project ${rules.reporter.project}${rules.reporter.host !== null ? ` on ${rules.reporter.host}` : ""}`;
  return { as, message, configured, record: { token } };
}

async function checkVercel(_projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  let rules: VerifierRules | null;
  try {
    rules = verifierRules(deps.loadConfig());
  } catch (error) {
    return refused(`the project's config could not be read: ${firstLine(error)}`);
  }
  // The token is only ever read by the verifier's deploy check: stored for a
  // project whose verifier does not read Vercel, it would show connected and do nothing.
  if (rules === null || !rules.enabled || rules.deploy.source !== "vercel") {
    return refused("the project's verifier does not read Vercel deploys; set it up on the Agents page first");
  }
  const { vercelCheck } = await import("../verifier/credentials");
  const check = await vercelCheck(rules, input.token, deps.fetcher ?? fetch);
  const message = check.message.startsWith(VERIFIER_PREFIX) ? check.message.slice(VERIFIER_PREFIX.length) : check.message;
  if (!storable(check.code)) return refused(message);
  return { as: rules.deploy.project, message, configured: true, record: { token: input.token } };
}

async function checkNetlify(_projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  let rules: VerifierRules | null;
  try {
    rules = verifierRules(deps.loadConfig());
  } catch (error) {
    return refused(`the project's config could not be read: ${firstLine(error)}`);
  }
  // The token is only ever read by the verifier's deploy check, so a project
  // without one has no use for it. Unlike Vercel, a verifier reading another
  // source is accepted: the setup PR the dashboard opens next points it here.
  if (rules === null || !rules.enabled) return refused("the project has no verifier; set it up on the Agents page first");
  const own = rules.deploy.source === "netlify" ? rules.deploy.site : null;
  const site = input.site?.trim() || own;
  if (!site) return refused("name the Netlify site (its id or *.netlify.app name)");
  // A verifier already reading Netlify reads it where its config says: a
  // token proved against another site would overwrite the one the loops
  // check against that site, long before any PR repointing it merged.
  if (own !== null && own !== "" && own !== site) {
    return refused(`the verifier reads Netlify site ${own}; change verifier.deploy.site by hand, or type ${own}`);
  }
  const { netlifySiteCheck } = await import("../verifier/credentials");
  const check = await netlifySiteCheck(site, input.token, deps.fetcher ?? fetch);
  const message = check.message.startsWith(VERIFIER_PREFIX) ? check.message.slice(VERIFIER_PREFIX.length) : check.message;
  if (!storable(check.code)) return refused(message);
  // `configured: false` tells the dashboard the config does not read this site yet, so it opens the setup PR.
  return { as: site, message, configured: own === site, record: { token: input.token } };
}

async function checkBuildkite(projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  const { Buildkite, checkRetryToken, checkToken: checkBuildkiteToken, pipelineFromChecks } = await import("../ci/bk-log");
  const fetcher = boundedFetcher(deps.fetcher ?? fetch, BUILDKITE_TIMEOUT_MS);
  let retryToken = input.retryToken?.trim() ?? "";
  let carried = false;
  if (retryToken === "") {
    // The connect form leaves the retry token blank to keep it: a save of
    // the read token alone must not drop the CI doctor's retries. Carried
    // over is still checked, so a revoked one is dropped rather than kept.
    try {
      const existing = readStoredFile(projectId, "buildkite", deps.env);
      const stored = existing.kind === "ok" ? existing.record.retryToken : undefined;
      if (typeof stored === "string" && stored.trim() !== "") {
        retryToken = stored.trim();
        carried = true;
      }
    } catch {
      // Unreadable: nothing to carry over; the save still writes the read token.
    }
  }
  // `runStore` redacts what stdin carried; a carried-over token is redacted here.
  const hideCarried = (text: string): string => (carried ? text.split(retryToken).join("<redacted>") : text);
  const messages: string[] = [];
  // A carried-over retry token that no longer passes is dropped, not a
  // refusal: the operator came to save the read token, and a revoked retry
  // token they never pasted must not block that. A pasted one is refused.
  const dropCarried = (reason: string): void => {
    messages.push(
      `the stored retry token no longer passes (${hideCarried(reason)}) and was dropped; paste a new one to restore the CI doctor's retries`,
    );
    retryToken = "";
  };
  try {
    const read = await checkBuildkiteToken(new Buildkite(input.token, fetcher));
    if (read.code !== 0) return refused(`the read token: ${read.message}`);
    messages.push(read.message);
  } catch (error) {
    // `HelperError`: Buildkite unreachable or refusing the token. Unproved is
    // refused here: unlike Sentry's, a Buildkite token's scopes are the check.
    return refused(`the read token could not be checked: ${firstLine(error)}`);
  }
  if (retryToken !== "") {
    try {
      const retry = await checkRetryToken(new Buildkite(retryToken, fetcher));
      if (retry.code !== 0) {
        if (!carried) return refused(`the retry token: ${retry.message}`);
        dropCarried(retry.message);
      } else {
        messages.push(hideCarried(retry.message));
      }
    } catch (error) {
      if (!carried) return refused(`the retry token could not be checked: ${firstLine(error)}`);
      // Only Buildkite refusing the token (401/403) proves it unusable. An
      // outage, a timeout or a 5xx proves nothing, and dropping on one would
      // cost the unattended CI doctor its retries: keep it, and say so.
      if (/^Buildkite 40[13] /.test(firstLine(error))) dropCarried(firstLine(error));
      else messages.push(`the stored retry token could not be checked (${hideCarried(firstLine(error))}) and was kept`);
    }
  }
  let pipeline: string | null = null;
  try {
    pipeline = pipelineFromChecks(deps.loadConfig().requiredChecks);
  } catch {
    // The token is proved without the config; only the name it shows as needs it.
  }
  const record: Record<string, unknown> = { token: input.token };
  if (retryToken !== "") record.retryToken = retryToken;
  return { as: pipeline ?? "Buildkite", message: messages.join("; "), configured: true, record };
}

async function checkSlack(projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  const channel = input.channel?.trim() ?? "";
  if (!SLACK_CHANNEL_ID.test(channel)) return refused("use the channel id (C…), not its name");
  let body: Record<string, unknown>;
  let scopes: string | null;
  try {
    const response = await (deps.fetcher ?? fetch)(SLACK_AUTH_TEST_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${input.token}` },
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    scopes = response.headers?.get("x-oauth-scopes") ?? null;
    const parsed: unknown = await response.json();
    body = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch (error) {
    return refused(`Slack could not be reached: ${firstLine(error)}`);
  }
  if (body.ok !== true) {
    return refused(`Slack refused the token: ${typeof body.error === "string" && body.error !== "" ? body.error : "no reason given"}`);
  }
  // `auth.test` names the token's scopes in this header. Without chat:write
  // the plugin's every post fails, so the token is refused here, not at the
  // first alert. No header (a proxy, an older API) proves nothing: accept.
  // A legacy bot token carries the umbrella `bot` scope instead, and posts.
  const granted = scopes === null ? [] : scopes.split(",").map((scope) => scope.trim());
  if (scopes !== null && !granted.includes("chat:write") && !granted.includes("bot")) {
    return refused("the token lacks the chat:write scope, so it cannot post");
  }
  const team = typeof body.team === "string" && body.team.trim() !== "" ? body.team.trim() : null;

  // The plugin's other settings (which events, how they read) are not on the
  // connect form: a save keeps whatever the store already holds, else what
  // the pre-store settings file (or its `.migrated` copy) held.
  const record: Record<string, unknown> = { token: input.token, channel };
  let carried: Record<string, unknown> | null = null;
  try {
    const existing = readStoredFile(projectId, "slack", deps.env);
    if (existing.kind === "ok") carried = existing.record;
    else if (existing.kind === "not-connected") carried = legacySlackRecord(projectId, deps.env);
  } catch {
    // An unreadable old file only loses the carried-over settings; the save still writes.
  }
  if (carried !== null) {
    const { kinds, template } = carried;
    if (Array.isArray(kinds) && kinds.every((kind) => typeof kind === "string")) record.kinds = kinds;
    if (typeof template === "string") record.template = template;
  }
  let configured = false;
  try {
    configured = (deps.loadConfig().plugins ?? []).includes("slack");
  } catch {
    // Unreadable config: not configured, as far as this can tell.
  }
  return {
    as: team === null ? `#${channel}` : `${team} #${channel}`,
    message: `Slack token ok${team === null ? "" : `, team ${team}`}`,
    configured,
    record,
  };
}

async function checkDiscord(projectId: string, input: Input, deps: StoreDeps): Promise<Checked | StoreRun> {
  // Never quoted back: the URL is the secret.
  if (!DISCORD_WEBHOOK_URL.test(input.token)) return refused("not a Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>)");
  let body: Record<string, unknown> = {};
  try {
    // A GET reads the webhook's own record and posts nothing, so testing
    // the connection never writes into the team's channel.
    const response = await (deps.fetcher ?? fetch)(input.token, { method: "GET", signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS) });
    if (!response.ok) return refused(`Discord refused the webhook: ${response.status}`);
    try {
      const parsed: unknown = await response.json();
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      // A 2xx proves the webhook; only the name it shows as is lost.
    }
  } catch (error) {
    return refused(`Discord could not be reached: ${firstLine(error)}`);
  }
  const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : "Discord webhook";

  // Which events and how they read are not on the connect form: a save keeps what the store holds.
  const record: Record<string, unknown> = { token: input.token };
  try {
    const existing = readStoredFile(projectId, "discord", deps.env);
    if (existing.kind === "ok") {
      const { kinds, template } = existing.record;
      if (Array.isArray(kinds) && kinds.every((kind) => typeof kind === "string")) record.kinds = kinds;
      if (typeof template === "string") record.template = template;
    }
  } catch {
    // Unreadable: nothing to carry over; the save still writes.
  }
  let configured = false;
  try {
    configured = (deps.loadConfig().plugins ?? []).includes("discord");
  } catch {
    // Unreadable config: not configured, as far as this can tell.
  }
  return { as: name, message: `Discord webhook ok, posting as ${name}`, configured, record };
}

/** The pre-store Slack settings, else their `.migrated` copy, as a JSON object; null when neither parses. */
function legacySlackRecord(projectId: string, env: Env): Record<string, unknown> | null {
  const old = legacySlackSettingsPath(projectId, env);
  for (const path of [old, `${old}.migrated`]) {
    if (!existsSync(path)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Unparseable: nothing to carry over from it.
    }
  }
  return null;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const needsStdin = argv[0] === "test" || argv[0] === "save";
  const result = await runStore(argv, {
    env: process.env,
    stdin: needsStdin ? readFileSync(0, "utf8") : "",
    loadRules: () => sentinelRules(loadProjectConfig(projectRoot())),
    loadConfig: () => loadProjectConfig(projectRoot()),
  });
  if (result.stdout !== "") process.stdout.write(result.stdout);
  if (result.stderr !== "") process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
