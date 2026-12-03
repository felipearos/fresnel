#!/usr/bin/env bun
/**
 * The Discord plugin: a loop's alerts posted to a channel the team reads
 * (#165), the same alerts the Slack plugin posts, through a channel webhook.
 *
 * Run by the plugin host (`plugins/plugins.ts`) as `plugin.ts <hook>` with the
 * payload on stdin, and answers with one JSON line. Only `notify` does
 * anything: an alert of a kind the settings name — `pr-opened` unless they say
 * otherwise — becomes one message in the channel. `loop/push-notification.ts`
 * records each occurrence once, so a PR is announced once however many
 * sessions touch it. `on-event` and `inbox` answer ok and do nothing.
 *
 * Off unless a project lists `discord` in `.ralph/config.json`'s `plugins`.
 * Its settings are on the host, never in `.ralph/`, because the webhook URL
 * is a secret (whoever holds it posts as the webhook): the connector store
 * (`connectors/store.ts`), written when Discord is connected —
 * `$XDG_CONFIG_HOME/ralph/connectors/<project id>/discord.json`, mode 0600:
 *
 *   {
 *     "token": "https://discord.com/api/webhooks/…",   the channel webhook URL
 *     "kinds": ["pr-opened"],     optional; the alert kinds to post
 *     "template": "…"             optional; {loop} {pr} {url} {title} {ticket}
 *   }
 *
 * The URL sits under `token` because the store's every record names its
 * secret that way. The one handed in by the secrets manager
 * (`RALPH_DISCORD_WEBHOOK_URL`) takes precedence over the stored one, as
 * Slack's bot token does: from the plugin's environment when it is there,
 * else, for `notify`, read through the loop's secrets runner (Doppler, a
 * dotenv file or 1Password; `secrets/source.ts`), since plugins are not run under
 * `doppler run`. A secret that is absent or cannot be read keeps the stored
 * URL. The kinds and template still come from the store, so without a stored
 * record the plugin cannot post. The `status` hook never asks the manager.
 *
 * The message's words are Slack's (`alertValues` there), so the two chats
 * never drift apart; only the link syntax is Discord's markdown. The URL is
 * never written into an answer: a `why` lands in logs and on the dashboard.
 *
 * `plugin.ts status` prints the plugin's own panel line, for `status.sh`.
 */
import { readFileSync } from "node:fs";
import { readStoredFile, storedTokenPath } from "../../connectors/store";
import { secretSourceFor, type SecretSource, type SecretsRunner } from "../../secrets/source";
import { currentProjectId } from "../../loop/project-id";
import { projectRoot } from "../../loop/paths";
import { alertValues, render } from "../slack/plugin";

interface Answer {
  ok: boolean;
  why?: string;
}

interface Settings {
  url: string;
  kinds: string[];
  template: string;
}

/** Discord markdown: the `<…>` around the link keeps Discord from unfurling a preview of the PR. */
export const DEFAULT_TEMPLATE = "{loop} opened [PR #{pr}](<{url}>) for {ticket}: {title}";
const POST_TIMEOUT_MS = 15_000;
/** Discord refuses a webhook message whose `content` is longer (HTTP 400), so a long alert is cut, never lost. */
export const CONTENT_LIMIT = 2000;

/** `text` cut to Discord's limit, ending in an ellipsis when it was cut. */
export function fitContent(text: string): string {
  const chars = Array.from(text);
  return chars.length <= CONTENT_LIMIT ? text : `${chars.slice(0, CONTENT_LIMIT - 1).join("")}…`;
}

type Env = Record<string, string | undefined>;

const noSettings = (projectId: string): string =>
  `no Discord settings stored for ${projectId} (connect Discord from the dashboard's Connectors page)`;

/** A stored record checked: the URL required, the kinds and the template defaulted. Never quotes the URL. */
function validate(raw: Record<string, unknown>, path: string): Settings | string {
  if (typeof raw.token !== "string" || raw.token.trim() === "") return `${path} has no 'token' (the webhook URL)`;
  const kinds = Array.isArray(raw.kinds) && raw.kinds.every((kind) => typeof kind === "string") ? (raw.kinds as string[]) : ["pr-opened"];
  const template = typeof raw.template === "string" && raw.template.trim() !== "" ? raw.template : DEFAULT_TEMPLATE;
  return { url: raw.token.trim(), kinds, template };
}

/**
 * The settings this project posts with, or why there are none: the
 * connector store, then `RALPH_DISCORD_WEBHOOK_URL`, when set, replaces the
 * URL. Never throws: a store that cannot be read is a reason.
 */
export function loadSettings(projectId: string, env: Env = process.env): Settings | string {
  let settings: Settings | string;
  try {
    const stored = readStoredFile(projectId, "discord", env);
    if (stored.kind === "invalid") return `the stored Discord settings are refused: ${stored.why}`;
    if (stored.kind === "not-connected") return noSettings(projectId);
    settings = validate(stored.record, storedTokenPath(projectId, "discord", env));
  } catch (error) {
    return `the stored Discord settings could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (typeof settings === "string") return settings;
  // Spelled out, not through a constant: the docs check (end-to-end.test.ts) finds a read by its name.
  const url = env.RALPH_DISCORD_WEBHOOK_URL?.trim() ?? "";
  return url === "" ? settings : { ...settings, url };
}

/** How `notify` reaches the secrets manager; a test injects a fake. */
export type ManagedSource = (runner: SecretsRunner, env: Env) => SecretSource;

/**
 * The webhook URL from the loop's secrets runner, or null to keep the stored
 * one: no runner that can be asked, an absent or unread secret, or a read
 * that throws. The value goes nowhere but the returned settings.
 */
async function managedUrl(env: Env, source: ManagedSource): Promise<string | null> {
  const runner = env.RALPH_NAMED_SECRETS_RUNNER || env.RALPH_SECRETS_RUNNER;
  if (runner !== "doppler" && runner !== "dotenv" && runner !== "1password") return null;
  try {
    const read = await source(runner, env).read("RALPH_DISCORD_WEBHOOK_URL");
    return read.kind === "value" && read.value.trim() !== "" ? read.value.trim() : null;
  } catch {
    return null;
  }
}

/** The `status` hook's line: what it posts, or why it cannot. */
export function statusLine(projectId: string, env: Env = process.env): string {
  const settings = loadSettings(projectId, env);
  return typeof settings === "string" ? `discord: ${settings}` : `discord: posting ${settings.kinds.join(", ")}`;
}

/** `text` with the webhook URL, and the token that ends it, cut out: an error message may quote the URL it failed on. */
function hideUrl(text: string, url: string): string {
  const secret = url.split("/").filter((part) => part !== "").at(-1) ?? "";
  return [url, secret].filter((part) => part.length >= 8).reduce((out, part) => out.split(part).join("<redacted>"), text);
}

export async function post(settings: Settings, text: string, fetcher: typeof fetch = fetch): Promise<Answer> {
  try {
    const response = await fetcher(settings.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // No mention is parsed: a PR title naming `@everyone` must not ping the server.
      body: JSON.stringify({ content: fitContent(text), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    // Discord answers 204 No Content to a webhook post that landed.
    if (response.ok) return { ok: true };
    let reason = "";
    try {
      const json = JSON.parse(await response.text()) as { message?: unknown };
      if (typeof json.message === "string" && json.message.trim() !== "") reason = `: ${json.message.trim()}`;
    } catch {
      // Not JSON: the status alone says it.
    }
    return { ok: false, why: hideUrl(`Discord refused the post: HTTP ${response.status}${reason}`, settings.url) };
  } catch (error) {
    return { ok: false, why: hideUrl(`Discord could not be reached: ${error instanceof Error ? error.message : String(error)}`, settings.url) };
  }
}

export async function notify(
  root: string,
  alert: Record<string, unknown>,
  env = process.env,
  fetcher: typeof fetch = fetch,
  source: ManagedSource = secretSourceFor,
): Promise<Answer> {
  const loaded = loadSettings(currentProjectId(root, env), env);
  if (typeof loaded === "string") return { ok: false, why: loaded };
  // An alert this project does not post is settled before the secrets
  // manager is asked: no read, and no wait on one, for a message never sent.
  const kind = String(alert.kind ?? "");
  if (!loaded.kinds.includes(kind)) return { ok: true };
  let settings = loaded;
  // Plugins do not run under `doppler run`: when the environment did not
  // hand the URL in, ask the manager the loop reads its secrets from.
  if ((env.RALPH_DISCORD_WEBHOOK_URL?.trim() ?? "") === "") {
    const url = await managedUrl(env, source);
    if (url !== null) settings = { ...settings, url };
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
