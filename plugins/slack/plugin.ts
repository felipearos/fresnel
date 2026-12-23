#!/usr/bin/env bun
/**
 * The Slack plugin: a loop's alerts posted to a channel the team reads.
 *
 * Run by the plugin host (`ralph/plugins.ts`) as `plugin.ts <hook>` with the
 * payload on stdin, and answers with one JSON line. Only `notify` does
 * anything: an alert of a kind the settings name — `pr-opened` unless they say
 * otherwise — becomes one message in the channel. `loop/push-notification.ts`
 * records each occurrence once, so a PR is announced once however many
 * sessions touch it. `on-event` and `inbox` answer ok and do nothing.
 *
 * Built for a team that reviews and merges what a loop writes (`merge:
 * "human"`, a client app's loops 2026-10-26): the PR link lands where they already work,
 * instead of in a GitHub notification nobody reads.
 *
 * Off unless a project lists `slack` in `.ralph/config.json`'s `plugins`. Its
 * settings are on the host, never in `.ralph/`, because they hold a bot token:
 * the connector store (`connectors/store.ts`, #162), written when Slack is
 * connected from the dashboard's Connectors page —
 * `$XDG_CONFIG_HOME/ralph/connectors/<project id>/slack.json`, mode 0600:
 *
 *   {
 *     "token": "xoxb-…",          a bot token with chat:write, in the channel
 *     "channel": "C0…",           the channel id, not its name
 *     "kinds": ["pr-opened"],     optional; the alert kinds to post
 *     "template": "…"             optional; {loop} {pr} {url} {title} {ticket}
 *   }
 *
 * Before the store the same object lived at `~/.config/ralph/slack/<project
 * id>.json` (`RALPH_SLACK_CONFIG_DIR` moves it). A project with only that file
 * is migrated on first read: the old file is renamed `.json.migrated` first
 * (so of two loops migrating at once, one wins the rename and the other reads
 * the store it writes), the copy is made 0600, and its settings are written
 * into the store. A Disconnect removes the store, the old file and the copy,
 * so one that lands mid-migration is seen (the copy gone after the write) and
 * the store just written is removed again. A write that fails still posts
 * from the parsed settings, and the next read migrates from the copy: a
 * project configured before the store keeps notifying with no manual step.
 *
 * The bot token handed in by the secrets manager (`RALPH_SLACK_BOT_TOKEN`)
 * takes precedence over the stored one: from the plugin's environment when it
 * is there, else, for `notify`, read through the loop's secrets runner
 * (Doppler, a dotenv file or 1Password; `secrets/source.ts`), since plugins are not run
 * under `doppler run`. A secret that is absent or cannot be read keeps the
 * stored token. The channel, kinds and template still come from the
 * settings, so without them the plugin cannot post. The `status` hook never
 * asks the manager: it only says whether the settings are there.
 *
 * `plugin.ts status` prints the plugin's own panel line, for `status.sh`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { legacySlackSettingsPath, readStoredFile, storedTokenPath, writeStored } from "../../connectors/store";
import { secretSourceFor, type SecretSource, type SecretsRunner } from "../../secrets/source";
import { currentProjectId } from "../../loop/project-id";
import { projectRoot } from "../../loop/paths";
import { ticketTracker } from "../../tracker/project";

interface Answer {
  ok: boolean;
  why?: string;
}

interface Settings {
  token: string;
  channel: string;
  kinds: string[];
  template: string;
}

export const DEFAULT_TEMPLATE = "{loop} opened <{url}|PR #{pr}> for {ticket}: {title}";
const POST_TIMEOUT_MS = 15_000;

type Env = Record<string, string | undefined>;

/** Where this project's pre-store settings file lives; `RALPH_SLACK_CONFIG_DIR` moves the directory, for tests. */
export function settingsPath(projectId: string, env: Env = process.env): string {
  return legacySlackSettingsPath(projectId, env);
}

/** A parsed settings object checked: token and channel required, the kinds and the template defaulted. */
function validate(raw: unknown, path: string): Settings | string {
  const spelt = (raw ?? {}) as Record<string, unknown>;
  if (typeof spelt.token !== "string" || spelt.token.trim() === "") return `${path} has no 'token'`;
  if (typeof spelt.channel !== "string" || spelt.channel.trim() === "") return `${path} has no 'channel'`;
  const kinds = Array.isArray(spelt.kinds) && spelt.kinds.every((kind) => typeof kind === "string") ? (spelt.kinds as string[]) : ["pr-opened"];
  const template = typeof spelt.template === "string" && spelt.template.trim() !== "" ? spelt.template : DEFAULT_TEMPLATE;
  return { token: spelt.token.trim(), channel: spelt.channel.trim(), kinds, template };
}

function parseFile(path: string): { raw: unknown } | string {
  try {
    return { raw: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return `no Slack settings at ${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The settings, or why there are none. A missing file is a plugin that cannot post, said once per alert. */
export function readSettings(path: string): Settings | string {
  const parsed = parseFile(path);
  return typeof parsed === "string" ? parsed : validate(parsed.raw, path);
}

/** What the migration writes with; a test injects a failing one. */
export interface LoadDeps {
  /** False: read the pre-store file, or its `.migrated` copy, in place and change nothing. */
  migrate: boolean;
  writeStored: typeof writeStored;
  rename: (from: string, to: string) => void;
  chmod: (path: string, mode: number) => void;
  remove: (path: string) => void;
}

export const LOAD_DEPS: LoadDeps = { migrate: true, writeStored, rename: renameSync, chmod: chmodSync, remove: (path) => rmSync(path, { force: true }) };

const noSettings = (projectId: string): string =>
  `no Slack settings stored for ${projectId} (connect Slack from the dashboard's Connectors page)`;

/** The store's answer: the settings, why they are refused, or null when it holds no record. Never throws. */
function fromStore(projectId: string, env: Env): Settings | string | null {
  try {
    const storePath = storedTokenPath(projectId, "slack", env);
    const stored = readStoredFile(projectId, "slack", env);
    if (stored.kind === "invalid") return `the stored Slack settings are refused: ${stored.why}`;
    if (stored.kind === "ok") return validate(stored.record, storePath);
    return null;
  } catch (error) {
    return `the stored Slack settings could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** A pre-store file's settings, parsed and checked, with the raw object a migration writes from. */
function parseSettings(path: string): { settings: Settings; raw: Record<string, unknown> } | string {
  const parsed = parseFile(path);
  if (typeof parsed === "string") return parsed;
  const settings = validate(parsed.raw, path);
  return typeof settings === "string" ? settings : { settings, raw: parsed.raw as Record<string, unknown> };
}

/**
 * The settings this project posts with, or why there are none: the connector
 * store first; else the pre-store file, migrated into the store and renamed
 * `.migrated`; then `RALPH_SLACK_BOT_TOKEN`, when set, replaces the token.
 * Never throws: a store that cannot be read or written is a reason, or (for
 * the migration) the old file's settings used as they are.
 */
export function loadSettings(projectId: string, env: Env = process.env, deps: LoadDeps = LOAD_DEPS): Settings | string {
  const settings = storedOrMigrated(projectId, env, deps);
  if (typeof settings === "string") return settings;
  // Spelled out, not `env[SLACK_TOKEN_ENV]`: the docs check (end-to-end.test.ts) finds a read by its name.
  const token = env.RALPH_SLACK_BOT_TOKEN?.trim() ?? "";
  return token === "" ? settings : { ...settings, token };
}

function storedOrMigrated(projectId: string, env: Env, deps: LoadDeps): Settings | string {
  const stored = fromStore(projectId, env);
  if (stored !== null) return stored;

  const old = settingsPath(projectId, env);
  const migrated = `${old}.migrated`;
  if (!deps.migrate) {
    // The read-only path: whichever copy is there, read where it lies.
    if (existsSync(old)) return readSettings(old);
    if (existsSync(migrated)) return readSettings(migrated);
    return noSettings(projectId);
  }

  if (existsSync(old)) {
    // The rename first: it is the claim. Of two loops migrating at once only
    // one renames; a Disconnect that removed the file wins the same way.
    try {
      deps.rename(old, migrated);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fromStore(projectId, env) ?? noSettings(projectId);
      // Cannot rename (a read-only directory): post from the old file as it
      // is, and try the migration again next time.
      return readSettings(old);
    }
  } else if (!existsSync(migrated)) {
    return noSettings(projectId);
  }
  // Here the `.migrated` copy holds the settings: just renamed, or left by
  // an earlier migration whose store write failed.
  const parsed = parseSettings(migrated);
  if (typeof parsed === "string") return parsed;
  try {
    // It holds a token: never looser than the store it stands in for.
    deps.chmod(migrated, 0o600);
  } catch {
    // Best effort; a later Disconnect removes it all the same.
  }

  // As spelled: the token, the channel, and the kinds and template only when the file names them.
  const spelt = parsed.raw;
  const record: Record<string, unknown> = { token: spelt.token, channel: spelt.channel };
  if (spelt.kinds !== undefined) record.kinds = spelt.kinds;
  if (spelt.template !== undefined) record.template = spelt.template;
  let written: string;
  try {
    // Exclusive: a dashboard save that landed after the store read above
    // must not be overwritten by the older settings being migrated.
    written = deps.writeStored(projectId, "slack", record, env, { exclusive: true });
  } catch (error) {
    // Another writer won: its record is the settings now. The `.migrated`
    // copy stays, as after any migration.
    if ((error as NodeJS.ErrnoException | null)?.code === "EEXIST") return fromStore(projectId, env) ?? noSettings(projectId);
    // The copy still holds the settings: post from them, and migrate from it next time.
    return parsed.settings;
  }
  if (!existsSync(migrated)) {
    // A Disconnect ran between the rename and the write: it removed the
    // copy, and the store it found empty is the one just written. Undo it,
    // so the disconnect holds.
    try {
      deps.remove(written);
    } catch {
      // Nothing more to do: the next Disconnect removes it.
    }
    return noSettings(projectId);
  }
  return parsed.settings;
}

/**
 * What the `status` hook reads with: the old file is read in place, never
 * migrated. The dashboard runs this hook, and the dashboard only looks
 * (house rule 3); the loop's own first `notify` does the migration.
 */
export const READ_ONLY_DEPS: LoadDeps = {
  migrate: false,
  writeStored: () => {
    throw new Error("the status read migrates nothing");
  },
  rename: () => {
    throw new Error("the status read migrates nothing");
  },
  chmod: () => {},
  remove: () => {},
};

/** How `notify` reaches the secrets manager; a test injects a fake. */
export type ManagedSource = (runner: SecretsRunner, env: Env) => SecretSource;

/**
 * The bot token from the loop's secrets runner, or null to keep the stored
 * one: no runner that can be asked, an absent or unread secret, or a read
 * that throws. The value goes nowhere but the returned settings.
 */
async function managedToken(env: Env, source: ManagedSource): Promise<string | null> {
  const runner = env.RALPH_NAMED_SECRETS_RUNNER || env.RALPH_SECRETS_RUNNER;
  if (runner !== "doppler" && runner !== "dotenv" && runner !== "1password") return null;
  try {
    const read = await source(runner, env).read("RALPH_SLACK_BOT_TOKEN");
    return read.kind === "value" && read.value.trim() !== "" ? read.value.trim() : null;
  } catch {
    return null;
  }
}

/** The `status` hook's line, in the shape `connectors/status.ts` `parseSlackStatus` reads. */
export function statusLine(projectId: string, env: Env = process.env, deps: LoadDeps = READ_ONLY_DEPS): string {
  const settings = loadSettings(projectId, env, deps);
  return typeof settings === "string" ? `slack: ${settings}` : `slack: posting ${settings.kinds.join(", ")} to ${settings.channel}`;
}

/** The PR number out of a PR link: `loop/push-notification.ts`'s `pr-opened` body is the link. */
export function prNumberOf(url: string): string | null {
  return /\/pull\/(\d+)\b/.exec(url)?.[1] ?? null;
}

export function render(template: string, values: Record<string, string>): string {
  return template.replace(/\{(loop|pr|url|title|ticket)\}/g, (_, name: string) => values[name] ?? "");
}

/**
 * The PR's title, for a message a person can act on without opening it. A
 * read that fails leaves it out: the link is what matters, and a plugin that
 * held an alert for a title would be failing the loop's one job for it.
 */
function prTitle(url: string): string {
  const read = spawnSync("gh", ["pr", "view", url, "--json", "title", "--jq", ".title"], { encoding: "utf8", timeout: 15_000 });
  return read.status === 0 ? read.stdout.trim() : "";
}

/** `OAI-32` on Jira, `AND-184` on Linear, `#184` on GitHub, `owner/name#184` when that is another repository's (#924). */
export function ticketRef(root: string, ticket: unknown): string {
  const number = typeof ticket === "number" ? ticket : Number(ticket);
  if (!Number.isInteger(number) || number <= 0) return "";
  try {
    return ticketTracker(root)?.ref(number) ?? `#${number}`;
  } catch {
    return `#${number}`;
  }
}

/**
 * What a template's placeholders stand for, for one alert. Exported for the
 * Discord plugin (#165), so both chats say the same thing about an alert.
 */
export function alertValues(root: string, alert: Record<string, unknown>, env: Env = process.env): Record<string, string> {
  const url = String(alert.body ?? "").trim();
  const pr = prNumberOf(url) ?? "";
  const loop = env.RALPH_LOOP_NAME ?? "ralph";
  return {
    loop: `${loop[0]!.toUpperCase()}${loop.slice(1)}`,
    pr,
    url,
    title: pr === "" ? String(alert.subject ?? "") : prTitle(url),
    ticket: ticketRef(root, alert.ticket),
  };
}

export async function post(settings: Settings, text: string, fetcher: typeof fetch = fetch): Promise<Answer> {
  try {
    const response = await fetcher("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${settings.token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel: settings.channel, text, unfurl_links: false }),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    const json = (await response.json()) as { ok?: boolean; error?: string };
    // `not_in_channel` is the one an operator hits first: the bot must be invited.
    return json.ok === true ? { ok: true } : { ok: false, why: `Slack refused the post: ${json.error ?? `HTTP ${response.status}`}` };
  } catch (error) {
    return { ok: false, why: `Slack could not be reached: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function notify(
  root: string,
  alert: Record<string, unknown>,
  env = process.env,
  fetcher: typeof fetch = fetch,
  deps: LoadDeps = LOAD_DEPS,
  source: ManagedSource = secretSourceFor,
): Promise<Answer> {
  const loaded = loadSettings(currentProjectId(root, env), env, deps);
  if (typeof loaded === "string") return { ok: false, why: loaded };
  // An alert this project does not post is settled before the secrets
  // manager is asked: no read, and no wait on one, for a message never sent.
  const kind = String(alert.kind ?? "");
  if (!loaded.kinds.includes(kind)) return { ok: true };
  let settings = loaded;
  // Plugins do not run under `doppler run`: when the environment did not
  // hand the token in, ask the manager the loop reads its secrets from.
  if ((env.RALPH_SLACK_BOT_TOKEN?.trim() ?? "") === "") {
    const token = await managedToken(env, source);
    if (token !== null) settings = { ...settings, token };
  }
  return post(settings, render(settings.template, alertValues(root, alert, env)), fetcher);
}

async function main(): Promise<Answer | null> {
  const root = process.env.RALPH_STATE_ROOT ?? projectRoot();
  const hook = process.argv[2];
  if (hook === "status") {
    console.log(statusLine(currentProjectId(root, process.env), process.env));
    return null;
  }
  const input = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
  switch (hook) {
    case "on-event":
    case "inbox":
      return { ok: true };
    case "notify":
      return notify(root, (input.alert ?? {}) as Record<string, unknown>);
    default:
      return { ok: false, why: `unknown hook '${String(hook)}'` };
  }
}

if (import.meta.main) {
  let result: Answer | null;
  try {
    result = await main();
  } catch (error) {
    result = { ok: false, why: error instanceof Error ? error.message : String(error) };
  }
  if (result !== null) console.log(JSON.stringify(result));
}
