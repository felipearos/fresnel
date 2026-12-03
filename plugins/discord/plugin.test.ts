import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { storedTokenPath, writeStored } from "../../connectors/store";
import type { SecretRead, SecretsRunner } from "../../secrets/source";
import { notify as slackNotify } from "../slack/plugin";
import { CONTENT_LIMIT, DEFAULT_TEMPLATE, fitContent, loadSettings, notify, statusLine } from "./plugin";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/planted_webhook_secret_0123456789";

/** A project root (no `.ralph/config.json`, so a GitHub tracker) and a connector store. */
function setup(stored: Record<string, unknown> | null) {
  const dir = mkdtempSync(join(tmpdir(), "discord-plugin-"));
  scratch.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const env: Record<string, string> = {
    XDG_CONFIG_HOME: join(dir, "xdg"),
    RALPH_SLACK_CONFIG_DIR: join(dir, "slack"),
    RALPH_PROJECT_ID: "acme-pwa",
    RALPH_LOOP_NAME: "ralph",
  };
  if (stored !== null) writeStored("acme-pwa", "discord", stored, env);
  return { root, env };
}

/** A fake Discord webhook: records every request and answers `status` with `body`. */
function discord(status = 204, body: string | null = null) {
  const posts: { url: string; method: string; contentType: string | null; body: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    posts.push({
      url: String(url),
      method: String(init.method),
      contentType: new Headers(init.headers).get("content-type"),
      body: JSON.parse(String(init.body)),
    });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { posts, fetcher };
}

// No `/pull/<n>` in the link, so neither plugin shells out to `gh` for a title.
const ALERT = { kind: "pr-opened", subject: "PR opened for #32", body: "https://example.test/pr", ticket: 32 };

describe("the Discord plugin", () => {
  it("posts a pr-opened alert to the stored webhook as JSON content, parsing no mentions", async () => {
    const { root, env } = setup({ token: WEBHOOK, template: "{loop}: {url} ({ticket}) {title}" });
    const { posts, fetcher } = discord();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([
      {
        url: WEBHOOK,
        method: "POST",
        contentType: "application/json",
        body: { content: "Ralph: https://example.test/pr (#32) PR opened for #32", allowed_mentions: { parse: [] } },
      },
    ]);
  });

  it("cuts a long alert to Discord's 2000-character limit rather than have it refused", async () => {
    const { root, env } = setup({ token: WEBHOOK, kinds: ["gate-failure"], template: "{title}" });
    const { posts, fetcher } = discord();
    const long = "x".repeat(5000);
    expect(await notify(root, { kind: "gate-failure", subject: long, body: "", ticket: 32 }, env, fetcher)).toEqual({ ok: true });
    const content = String((posts[0]!.body as { content: string }).content);
    expect(Array.from(content)).toHaveLength(CONTENT_LIMIT);
    expect(content.endsWith("…")).toBe(true);
    expect(fitContent("short")).toBe("short");
  });

  it("says what the Slack plugin says for the same alert, in Discord's link syntax", async () => {
    const { root, env } = setup({ token: WEBHOOK });
    writeStored("acme-pwa", "slack", { token: "xoxb-test", channel: "C0PWA" }, env);
    const { posts, fetcher } = discord();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    let slackText = "";
    const slack = (async (_url: string, init: RequestInit) => {
      slackText = String(JSON.parse(String(init.body)).text);
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    expect(await slackNotify(root, ALERT, env, slack)).toEqual({ ok: true });
    expect(slackText).toBe("Ralph opened <https://example.test/pr|PR #> for #32: PR opened for #32");
    expect(posts[0]!.body.content).toBe("Ralph opened [PR #](<https://example.test/pr>) for #32: PR opened for #32");
    expect(DEFAULT_TEMPLATE).toBe("{loop} opened [PR #{pr}](<{url}>) for {ticket}: {title}");
  });

  it("posts nothing for a kind the settings do not name, and asks the secrets manager nothing", async () => {
    const { root, env } = setup({ token: WEBHOOK, kinds: ["pr-opened", "gate-failure"] });
    const asked: SecretsRunner[] = [];
    const source = (runner: SecretsRunner) => {
      asked.push(runner);
      return { kind: "fake", read: async () => ({ kind: "value", value: WEBHOOK }) as SecretRead };
    };
    const { posts, fetcher } = discord();
    const doppler = { ...env, RALPH_SECRETS_RUNNER: "doppler" };
    expect(await notify(root, { ...ALERT, kind: "pr-merged" }, doppler, fetcher, source)).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(posts).toEqual([]);
    expect(await notify(root, { ...ALERT, kind: "gate-failure" }, env, fetcher)).toEqual({ ok: true });
    expect(posts).toHaveLength(1);
    expect(statusLine("acme-pwa", env)).toBe("discord: posting pr-opened, gate-failure");
  });

  it("answers not ok, without posting, when the host has no settings, and says so in the status line", async () => {
    const { root, env } = setup(null);
    const { posts, fetcher } = discord();
    const why = "no Discord settings stored for acme-pwa (connect Discord from the dashboard's Connectors page)";
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: false, why });
    // The URL alone, with no stored record, does not post either: the kinds and template live in the store.
    expect(await notify(root, ALERT, { ...env, RALPH_DISCORD_WEBHOOK_URL: WEBHOOK }, fetcher)).toEqual({ ok: false, why });
    expect(posts).toEqual([]);
    expect(statusLine("acme-pwa", env)).toBe(`discord: ${why}`);
  });

  it("refuses a loose store file and a record with no URL, without quoting it", () => {
    const { env } = setup({ token: WEBHOOK });
    chmodSync(storedTokenPath("acme-pwa", "discord", env), 0o644);
    const loose = statusLine("acme-pwa", env);
    expect(loose).toMatch(/^discord: the stored Discord settings are refused: .*chmod 600/);
    expect(loose).not.toContain(WEBHOOK);

    writeStored("acme-pwa", "discord", { token: WEBHOOK }, env);
    expect(loadSettings("acme-pwa", env)).toEqual({ url: WEBHOOK, kinds: ["pr-opened"], template: DEFAULT_TEMPLATE });
  });

  it("names Discord's refusal and status, never the webhook URL", async () => {
    const { root, env } = setup({ token: WEBHOOK });
    const unknown = discord(404, JSON.stringify({ message: "Unknown Webhook", code: 10015 }));
    expect(await notify(root, ALERT, env, unknown.fetcher)).toEqual({ ok: false, why: "Discord refused the post: HTTP 404: Unknown Webhook" });
    const plain = discord(502, "<html>bad gateway</html>");
    expect(await notify(root, ALERT, env, plain.fetcher)).toEqual({ ok: false, why: "Discord refused the post: HTTP 502" });

    const down = (async () => {
      throw new Error(`fetch failed for ${WEBHOOK}`);
    }) as unknown as typeof fetch;
    const answer = await notify(root, ALERT, env, down);
    expect(answer.ok).toBe(false);
    expect(answer.why).toMatch(/^Discord could not be reached: /);
    expect(answer.why).not.toContain(WEBHOOK);
    expect(answer.why).not.toContain("planted_webhook_secret");
  });

  it("takes the URL from RALPH_DISCORD_WEBHOOK_URL over the stored one", async () => {
    const { root, env } = setup({ token: WEBHOOK });
    const other = "https://discord.com/api/webhooks/1/from_the_environment";
    const { posts, fetcher } = discord();
    expect(await notify(root, ALERT, { ...env, RALPH_DISCORD_WEBHOOK_URL: other }, fetcher)).toEqual({ ok: true });
    expect(posts.at(-1)!.url).toBe(other);
    // Blank is unset.
    expect(await notify(root, ALERT, { ...env, RALPH_DISCORD_WEBHOOK_URL: " " }, fetcher)).toEqual({ ok: true });
    expect(posts.at(-1)!.url).toBe(WEBHOOK);
  });

  it("reads the URL through the secrets runner when the environment has none, keeping the stored one otherwise", async () => {
    const { root, env } = setup({ token: WEBHOOK });
    const managed = "https://discord.com/api/webhooks/2/from_the_manager";
    const asked: SecretsRunner[] = [];
    const source = (answer: SecretRead | Error) => (runner: SecretsRunner) => {
      asked.push(runner);
      return {
        kind: "fake",
        read: async (name: string) => {
          expect(name).toBe("RALPH_DISCORD_WEBHOOK_URL");
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    };
    const { posts, fetcher } = discord();
    const doppler = { ...env, RALPH_SECRETS_RUNNER: "doppler" };
    expect(await notify(root, ALERT, doppler, fetcher, source({ kind: "value", value: managed }))).toEqual({ ok: true });
    expect(posts.at(-1)!.url).toBe(managed);
    // A 1Password project holds the URL as a field of its configured item.
    asked.length = 0;
    const onePassword = { ...env, RALPH_SECRETS_RUNNER: "1password", RALPH_SECRETS_VAULT: "v", RALPH_SECRETS_ITEM: "i" };
    expect(await notify(root, ALERT, onePassword, fetcher, source({ kind: "value", value: managed }))).toEqual({ ok: true });
    expect(posts.at(-1)!.url).toBe(managed);
    expect(asked).toEqual(["1password"]);
    for (const answer of [{ kind: "absent" } as const, { kind: "unread", why: "doppler did not answer" } as const, new Error("spawn failed")]) {
      expect(await notify(root, ALERT, doppler, fetcher, source(answer))).toEqual({ ok: true });
      expect(posts.at(-1)!.url).toBe(WEBHOOK);
    }
    // The environment's URL wins without asking.
    asked.length = 0;
    await notify(root, ALERT, { ...doppler, RALPH_DISCORD_WEBHOOK_URL: managed }, fetcher, source({ kind: "value", value: "unused" }));
    expect(posts.at(-1)!.url).toBe(managed);
    expect(asked).toEqual([]);
  });
});
