/**
 * The host connector store (felipearos/software-factory#160): a Connector's
 * token kept on this host, per project, so the dashboard can connect one
 * without a secrets manager:
 * `$XDG_CONFIG_HOME/ralph/connectors/<project-id>/<connector-id>.json`, else
 * `~/.config/ralph/connectors/<project-id>/<connector-id>.json`, holding
 * `{ "token": "..." }`.
 *
 * On the host and never in the repo, for the reason `tracker/credentials.ts`
 * gives: a token committed to `.ralph/` travels with every clone. Mode 0600
 * is required, not advised, so a loose file is refused rather than becoming
 * the norm. A missing file is an answer ("not connected"), not a failure.
 *
 *   bun connectors/store.ts test   sentry --project <id>   < {"token":…,"org"?:…,"project"?:…}
 *   bun connectors/store.ts save   sentry --project <id>   < the same
 *   bun connectors/store.ts remove sentry --project <id>
 *
 * The token comes on stdin, never argv: argv is readable by every local
 * user through `ps`. Every message is redacted of it, because a vendor error
 * may echo it back. Exit codes: 0 ok · 1 refused · 64 usage.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { loadProjectConfig, sentinelRules, type ProjectConfig, type SentinelRules } from "../loop/project-config";
import { projectRoot } from "../loop/paths";
import type { Fetch } from "../reporter/types";
import { checkToken, SENTRY_TOKEN_ENV } from "../sentinel/credentials";

type Env = Record<string, string | undefined>;

/** Each storable connector, and the role secret its stored token stands in for. */
export const STORABLE_CONNECTORS = {
  sentry: SENTRY_TOKEN_ENV,
} as const satisfies Record<string, string>;

export type StorableConnector = keyof typeof STORABLE_CONNECTORS;

const isStorable = (id: string): id is StorableConnector => Object.hasOwn(STORABLE_CONNECTORS, id);

/** The connector whose stored token stands in for env name `name`, or null. */
export function connectorForSecret(name: string): StorableConnector | null {
  for (const [connector, secret] of Object.entries(STORABLE_CONNECTORS)) {
    if (secret === name) return connector as StorableConnector;
  }
  return null;
}

export type StoredTokenReading =
  | { kind: "ok"; token: string }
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

export function readStoredToken(projectId: string, connector: StorableConnector, env: Env = process.env): StoredTokenReading {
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
  const token = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).token : undefined;
  if (typeof token !== "string" || token.trim() === "") {
    return { kind: "invalid", why: `${path} has no non-empty 'token'` };
  }
  return { kind: "ok", token: token.trim() };
}

/**
 * Write a token with mode 0600 from the first byte: created under a
 * temporary name with that mode, then renamed, so no reader ever sees it
 * looser or half-written.
 */
export function writeStoredToken(projectId: string, connector: StorableConnector, token: string, env: Env = process.env): string {
  if (token.trim() === "") throw new Error("refusing to store an empty token");
  const path = storedTokenPath(projectId, connector, env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify({ token: token.trim() }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(partial, 0o600);
  renameSync(partial, path);
  return path;
}

/** True when a stored token was removed, false when there was none. */
export function removeStoredToken(projectId: string, connector: StorableConnector, env: Env = process.env): boolean {
  const path = storedTokenPath(projectId, connector, env);
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

// ── CLI ────────────────────────────────────────────────────────────────────

export const USAGE = "usage: bun connectors/store.ts <test|save|remove> sentry --project <id>";

const VERBS = ["test", "save", "remove"] as const;
type Verb = (typeof VERBS)[number];

/** A Sentry org or project slug. */
const SLUG = /^[a-z0-9_-]+$/;

const CHECK_PREFIX = "sentinel-credentials: ";

export interface StoreDeps {
  env: Env;
  /** What the CLI read on stdin; only `test` and `save` read it. */
  stdin: string;
  fetcher?: Fetch;
  /** The project's own `sentinel` rules (null: no block); may throw when the config cannot be read. */
  loadRules: () => SentinelRules | null;
}

export interface StoreRun {
  code: number;
  stdout: string;
  stderr: string;
}

const usage = (why: string): StoreRun => ({ code: 64, stdout: "", stderr: `connectors/store: ${why}\n${USAGE}\n` });

const refused = (message: string): StoreRun => ({ code: 1, stdout: `${JSON.stringify({ ok: false, message })}\n`, stderr: "" });

/** The rules for an org/project named on stdin: the defaults `sentinelRules` gives any block, every environment read. */
function explicitRules(org: string, project: string): SentinelRules {
  const config = { sentinel: { reporter: { kind: "sentry", org, project } } } as ProjectConfig;
  return { ...sentinelRules(config)!, reporter: { kind: "sentry", org, project, environment: null } };
}

/** Whether the project's own config already reads Sentry through an active sentinel block. */
function configuredFrom(rules: SentinelRules | null): boolean {
  return rules !== null && rules.enabled && rules.reporter.kind === "sentry" && rules.reporter.org !== "" && rules.reporter.project !== "";
}

interface Input {
  token: string;
  org?: string;
  project?: string;
}

function parseInput(stdin: string): Input | string {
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
  for (const key of ["org", "project"] as const) {
    if (record[key] !== undefined && typeof record[key] !== "string") return `'${key}' must be a string`;
  }
  return { token: record.token.trim(), org: record.org as string | undefined, project: record.project as string | undefined };
}

/** The CLI's whole behaviour, without the process: argv after the script, and its deps. */
export async function runStore(argv: string[], deps: StoreDeps): Promise<StoreRun> {
  const [verb, connector, flag, projectId, ...rest] = argv;
  if (!(VERBS as readonly string[]).includes(verb ?? "")) return usage(`unknown verb ${JSON.stringify(verb ?? "")}`);
  if (!isStorable(connector ?? "")) return usage(`unknown connector ${JSON.stringify(connector ?? "")}`);
  if (flag !== "--project" || projectId === undefined || rest.length > 0) return usage("missing --project <id>");
  if (!PROJECT_ID.test(projectId) || projectId.includes("..")) return usage(`'${projectId}' is not a project id`);
  const id = connector as StorableConnector;

  if ((verb as Verb) === "remove") {
    try {
      return { code: 0, stdout: `${JSON.stringify({ removed: removeStoredToken(projectId, id, deps.env) })}\n`, stderr: "" };
    } catch (error) {
      // A refusal the page can show, not an uncaught throw whose reason only stderr held.
      return refused(`the stored token could not be removed: ${(error as Error).message.split("\n")[0]}`);
    }
  }

  const input = parseInput(deps.stdin);
  if (typeof input === "string") return usage(input);
  const { token } = input;
  const run = await testOrSave(verb as "test" | "save", projectId, id, input, deps);
  // A vendor error, or a slug echoed back, could carry the token: never let it reach the dashboard.
  const redact = (text: string) => text.split(token).join("<redacted>");
  return { code: run.code, stdout: redact(run.stdout), stderr: redact(run.stderr) };
}

async function testOrSave(verb: "test" | "save", projectId: string, connector: StorableConnector, input: Input, deps: StoreDeps): Promise<StoreRun> {
  const { token, org, project } = input;

  // The project's own rules: the target when stdin names none, and what `configured` reports on.
  let own: SentinelRules | null = null;
  let ownProblem: string | null = null;
  try {
    own = deps.loadRules();
  } catch (error) {
    ownProblem = `the project's config could not be read: ${(error as Error).message.split("\n")[0]}`;
  }

  let rules: SentinelRules;
  if (org !== undefined || project !== undefined) {
    if (org === undefined || project === undefined) return refused("name both 'org' and 'project', or neither");
    if (!SLUG.test(org) || !SLUG.test(project)) return refused("'org' and 'project' must be Sentry slugs (a-z, 0-9, _ and -)");
    // A project that already reads Sentry is read where its config says: a
    // token proved against another org/project would be stored, reported as
    // set up, and then withheld by the loop's own check of the real one.
    if (configuredFrom(own) && (own!.reporter.org !== org || own!.reporter.project !== project)) {
      return refused(`the project's sentinel already reads ${own!.reporter.org}/${own!.reporter.project}; test the token against that, or change the config by hand`);
    }
    rules = explicitRules(org, project);
  } else if (ownProblem !== null) {
    return refused(`${ownProblem}; name the Sentry 'org' and 'project' instead`);
  } else if (own === null || own.reporter.org === "" || own.reporter.project === "") {
    return refused("no Sentry org and project: name 'org' and 'project', or give the project a 'sentinel' block");
  } else {
    rules = own;
  }

  const check = await checkToken("sentry", {
    env: { ...deps.env, [STORABLE_CONNECTORS[connector]]: token },
    rules,
    fetcher: deps.fetcher,
  });
  const message = check.message.startsWith(CHECK_PREFIX) ? check.message.slice(CHECK_PREFIX.length) : check.message;
  if (check.code !== 0) return refused(message);
  const as = `${rules.reporter.org}/${rules.reporter.project}`;

  if (verb === "test") return { code: 0, stdout: `${JSON.stringify({ ok: true, as, message })}\n`, stderr: "" };

  // An unproved check (Sentry unreachable) stores anyway, as the supervisor hands such a token over; the message says so.
  try {
    writeStoredToken(projectId, connector, token, deps.env);
  } catch (error) {
    return refused(`the token could not be stored: ${(error as Error).message.split("\n")[0]}`);
  }
  return { code: 0, stdout: `${JSON.stringify({ saved: true, as, configured: configuredFrom(own), message })}\n`, stderr: "" };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const needsStdin = argv[0] === "test" || argv[0] === "save";
  const result = await runStore(argv, {
    env: process.env,
    stdin: needsStdin ? readFileSync(0, "utf8") : "",
    loadRules: () => sentinelRules(loadProjectConfig(projectRoot())),
  });
  if (result.stdout !== "") process.stdout.write(result.stdout);
  if (result.stderr !== "") process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
