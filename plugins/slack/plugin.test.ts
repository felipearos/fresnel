import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readStoredFile, removeStoredToken, storedTokenPath, writeStored } from "../../connectors/store";
import type { SecretRead, SecretsRunner } from "../../secrets/source";
import { parseSlackStatus } from "../../connectors/status";
import { DEFAULT_TEMPLATE, LOAD_DEPS, loadSettings, notify, prNumberOf, readSettings, render, settingsPath, statusLine, type LoadDeps } from "./plugin";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project root (no `.ralph/config.json`, so a GitHub tracker), a pre-store settings directory and a connector store. */
function setup(settings: object | null, stored: Record<string, unknown> | null = null) {
  const dir = mkdtempSync(join(tmpdir(), "slack-plugin-"));
  scratch.push(dir);
  const root = join(dir, "project");
  const config = join(dir, "slack");
  mkdirSync(root);
  mkdirSync(config);
  const env: Record<string, string> = {
    RALPH_SLACK_CONFIG_DIR: config,
    XDG_CONFIG_HOME: join(dir, "xdg"),
    RALPH_PROJECT_ID: "acme-pwa",
    RALPH_LOOP_NAME: "ralph",
  };
  if (settings !== null) writeFileSync(settingsPath("acme-pwa", env), JSON.stringify(settings));
  if (stored !== null) writeStored("acme-pwa", "slack", stored, env);
  return { root, env };
}

/** A fake Slack: records every post and answers `answer`. */
function slack(answer: object = { ok: true }) {
  const posts: { auth: string | null; body: Record<string, unknown> }[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    posts.push({ auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { posts, fetcher };
}

// No `/pull/<n>` in the link, so the plugin never shells out to `gh` for a title.
const ALERT = { kind: "pr-opened", subject: "PR opened for #32", body: "https://example.test/pr", ticket: 32 };

describe("the Slack plugin", () => {
  it("posts a pr-opened alert to the configured channel with the bot token", async () => {
    const { root, env } = setup({ token: "xoxb-test", channel: "C0PWA", template: "{loop}: {url} ({ticket}) {title}" });
    const { posts, fetcher } = slack();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([
      {
        auth: "Bearer xoxb-test",
        body: { channel: "C0PWA", text: "Ralph: https://example.test/pr (#32) PR opened for #32", unfurl_links: false },
      },
    ]);
  });

  it("posts nothing for a kind the settings do not name, and answers ok", async () => {
    const { root, env } = setup({ token: "xoxb-test", channel: "C0PWA" });
    const { posts, fetcher } = slack();
    expect(await notify(root, { ...ALERT, kind: "gate-failure" }, env, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([]);
  });

  it("answers not ok, without posting, when the host has no settings", async () => {
    const { root, env } = setup(null);
    const { posts, fetcher } = slack();
    const answer = await notify(root, ALERT, env, fetcher);
    expect(answer.ok).toBe(false);
    expect(answer.why).toBe("no Slack settings stored for acme-pwa (connect Slack from the dashboard's Connectors page)");
    expect(posts).toEqual([]);
    const line = statusLine("acme-pwa", env);
    expect(line).toBe("slack: no Slack settings stored for acme-pwa (connect Slack from the dashboard's Connectors page)");
    expect(parseSlackStatus(line)).toMatchObject({ kind: "missing" });
  });

  it("posts from the connector store", async () => {
    const { root, env } = setup(null, { token: "xoxb-stored", channel: "C0STORE", kinds: ["pr-opened", "gate-failure"], template: "{loop}: {url}" });
    const { posts, fetcher } = slack();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([{ auth: "Bearer xoxb-stored", body: { channel: "C0STORE", text: "Ralph: https://example.test/pr", unfurl_links: false } }]);
    const line = statusLine("acme-pwa", env);
    expect(line).toBe("slack: posting pr-opened, gate-failure to C0STORE");
    expect(parseSlackStatus(line)).toEqual({ kind: "posting", channel: "C0STORE" });
  });

  it("prefers the store over a pre-store file, and refuses a loose store file without throwing", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" }, { token: "xoxb-stored", channel: "C0STORE" });
    const { posts, fetcher } = slack();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts.map((post) => post.body.channel)).toEqual(["C0STORE"]);
    expect(existsSync(settingsPath("acme-pwa", env))).toBe(true);

    chmodSync(storedTokenPath("acme-pwa", "slack", env), 0o644);
    const loose = loadSettings("acme-pwa", env);
    expect(typeof loose).toBe("string");
    expect(loose).toContain("chmod 600");
    expect(statusLine("acme-pwa", env)).toMatch(/^slack: the stored Slack settings are refused: /);
  });

  it("migrates a pre-store file on first read: posts, stores it 0600, renames the old one, then posts from the store", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD", template: "{loop} {url}" });
    const old = settingsPath("acme-pwa", env);
    const { posts, fetcher } = slack();
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([{ auth: "Bearer xoxb-old", body: { channel: "C0OLD", text: "Ralph https://example.test/pr", unfurl_links: false } }]);

    const store = storedTokenPath("acme-pwa", "slack", env);
    expect(statSync(store).mode & 0o777).toBe(0o600);
    // As spelled: no kinds were named, so none are written.
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "ok", record: { token: "xoxb-old", channel: "C0OLD", template: "{loop} {url}" } });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(`${old}.migrated`)).toBe(true);

    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(statusLine("acme-pwa", env)).toBe("slack: posting pr-opened to C0OLD");
  });

  it("reads the pre-store file in place for the status hook, migrating nothing (the dashboard only looks)", () => {
    const { env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    expect(statusLine("acme-pwa", env)).toBe("slack: posting pr-opened to C0OLD");
    expect(existsSync(old)).toBe(true);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });
  });

  it("still posts when the migration cannot write, then migrates from the .migrated copy, made 0600", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    chmodSync(old, 0o644);
    const { posts, fetcher } = slack();
    const failingWrite: LoadDeps = {
      ...LOAD_DEPS,
      writeStored: () => {
        throw new Error("EACCES: read-only store");
      },
    };
    expect(await notify(root, ALERT, env, fetcher, failingWrite)).toEqual({ ok: true });
    expect(posts.map((post) => post.auth)).toEqual(["Bearer xoxb-old"]);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });
    // Renamed first, and tightened: the copy holds a token.
    expect(existsSync(old)).toBe(false);
    expect(statSync(`${old}.migrated`).mode & 0o777).toBe(0o600);
    // The status hook reads the copy in place.
    expect(statusLine("acme-pwa", env)).toBe("slack: posting pr-opened to C0OLD");
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });

    // The next notify migrates from the copy.
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: true });
    expect(posts.map((post) => post.auth)).toEqual(["Bearer xoxb-old", "Bearer xoxb-old"]);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "ok", record: { token: "xoxb-old", channel: "C0OLD" } });
    expect(existsSync(`${old}.migrated`)).toBe(true);
  });

  it("posts from the old file in place when it cannot be renamed, and writes nothing", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    const { posts, fetcher } = slack();
    const failingRename: LoadDeps = {
      ...LOAD_DEPS,
      rename: () => {
        throw Object.assign(new Error("EXDEV: cross-device link"), { code: "EXDEV" });
      },
    };
    expect(await notify(root, ALERT, env, fetcher, failingRename)).toEqual({ ok: true });
    expect(posts.map((post) => post.auth)).toEqual(["Bearer xoxb-old"]);
    expect(existsSync(old)).toBe(true);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });
  });

  it("reads the store another loop wrote when it lost the rename, and no settings when a Disconnect removed the file", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    const enoent = () => Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
    const { posts, fetcher } = slack();
    const otherLoop: LoadDeps = {
      ...LOAD_DEPS,
      rename: (from, to) => {
        // The other loop renames and writes the store first.
        renameSync(from, to);
        writeStored("acme-pwa", "slack", { token: "xoxb-other", channel: "C0OTHER" }, env);
        throw enoent();
      },
    };
    expect(await notify(root, ALERT, env, fetcher, otherLoop)).toEqual({ ok: true });
    expect(posts.map((post) => [post.auth, post.body.channel])).toEqual([["Bearer xoxb-other", "C0OTHER"]]);

    removeStoredToken("acme-pwa", "slack", env);
    writeFileSync(old, JSON.stringify({ token: "xoxb-old", channel: "C0OLD" }));
    const disconnect: LoadDeps = {
      ...LOAD_DEPS,
      rename: () => {
        removeStoredToken("acme-pwa", "slack", env);
        throw enoent();
      },
    };
    expect(await notify(root, ALERT, env, fetcher, disconnect)).toEqual({
      ok: false,
      why: "no Slack settings stored for acme-pwa (connect Slack from the dashboard's Connectors page)",
    });
    expect(posts).toHaveLength(1);
  });

  it("removes the store it just wrote when a Disconnect ran between the rename and the write", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    const { posts, fetcher } = slack();
    const disconnectMidway: LoadDeps = {
      ...LOAD_DEPS,
      writeStored: (projectId, connector, record, writeEnv) => {
        // The Disconnect found no store yet and removed the copy.
        removeStoredToken("acme-pwa", "slack", env);
        return writeStored(projectId, connector, record, writeEnv);
      },
    };
    const answer = await notify(root, ALERT, env, fetcher, disconnectMidway);
    expect(answer).toEqual({ ok: false, why: "no Slack settings stored for acme-pwa (connect Slack from the dashboard's Connectors page)" });
    expect(posts).toEqual([]);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(`${old}.migrated`)).toBe(false);
  });

  it("keeps a dashboard save that landed between the migration's store read and its write", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    const { posts, fetcher } = slack();
    const saveMidway: LoadDeps = {
      ...LOAD_DEPS,
      writeStored: (projectId, connector, record, writeEnv, options) => {
        // The dashboard saves new settings after the migration found the store empty.
        writeStored("acme-pwa", "slack", { token: "xoxb-new", channel: "C0NEW" }, env);
        return writeStored(projectId, connector, record, writeEnv, options);
      },
    };
    expect(await notify(root, ALERT, env, fetcher, saveMidway)).toEqual({ ok: true });
    expect(posts.map((post) => [post.auth, post.body.channel])).toEqual([["Bearer xoxb-new", "C0NEW"]]);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "ok", record: { token: "xoxb-new", channel: "C0NEW" } });
    expect(existsSync(`${old}.migrated`)).toBe(true);
  });

  it("asks the secrets manager nothing for a kind the settings do not post", async () => {
    const { root, env } = setup(null, { token: "xoxb-stored", channel: "C0STORE" });
    const asked: SecretsRunner[] = [];
    const source = (runner: SecretsRunner) => {
      asked.push(runner);
      return { kind: "fake", read: async () => ({ kind: "value", value: "xoxb-manager" }) as SecretRead };
    };
    const { posts, fetcher } = slack();
    const doppler = { ...env, RALPH_SECRETS_RUNNER: "doppler" };
    expect(await notify(root, { ...ALERT, kind: "gate-failure" }, doppler, fetcher, LOAD_DEPS, source)).toEqual({ ok: true });
    expect(asked).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("takes the bot token from RALPH_SLACK_BOT_TOKEN over the stored one, and the rest from the settings", async () => {
    const { root, env } = setup(null, { token: "xoxb-stored", channel: "C0STORE" });
    const { posts, fetcher } = slack();
    expect(await notify(root, ALERT, { ...env, RALPH_SLACK_BOT_TOKEN: "xoxb-doppler" }, fetcher)).toEqual({ ok: true });
    expect(posts).toEqual([{ auth: "Bearer xoxb-doppler", body: expect.objectContaining({ channel: "C0STORE" }) }]);
    // Blank is unset.
    expect(await notify(root, ALERT, { ...env, RALPH_SLACK_BOT_TOKEN: " " }, fetcher)).toEqual({ ok: true });
    expect(posts[1]!.auth).toBe("Bearer xoxb-stored");
    expect(statusLine("acme-pwa", { ...env, RALPH_SLACK_BOT_TOKEN: "xoxb-doppler" })).toBe("slack: posting pr-opened to C0STORE");
  });

  it("reads the bot token through the secrets runner when the environment has none, keeping the stored one otherwise", async () => {
    const { root, env } = setup(null, { token: "xoxb-stored", channel: "C0STORE" });
    const asked: SecretsRunner[] = [];
    const source = (answer: SecretRead | Error) => (runner: SecretsRunner) => {
      asked.push(runner);
      return {
        kind: "fake",
        read: async (name: string) => {
          expect(name).toBe("RALPH_SLACK_BOT_TOKEN");
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    };
    const { posts, fetcher } = slack();
    const doppler = { ...env, RALPH_SECRETS_RUNNER: "doppler" };
    expect(await notify(root, ALERT, doppler, fetcher, LOAD_DEPS, source({ kind: "value", value: "xoxb-manager" }))).toEqual({ ok: true });
    expect(posts.at(-1)!.auth).toBe("Bearer xoxb-manager");
    // The named-secrets runner wins over the loop's.
    const dotenv = { ...env, RALPH_SECRETS_RUNNER: "none", RALPH_NAMED_SECRETS_RUNNER: "dotenv" };
    await notify(root, ALERT, dotenv, fetcher, LOAD_DEPS, source({ kind: "value", value: "xoxb-dotenv" }));
    expect(posts.at(-1)!.auth).toBe("Bearer xoxb-dotenv");
    // A 1Password project holds the token as a field of its configured item.
    const onePassword = { ...env, RALPH_SECRETS_RUNNER: "1password", RALPH_SECRETS_VAULT: "v", RALPH_SECRETS_ITEM: "i" };
    await notify(root, ALERT, onePassword, fetcher, LOAD_DEPS, source({ kind: "value", value: "xoxb-1password" }));
    expect(posts.at(-1)!.auth).toBe("Bearer xoxb-1password");
    expect(asked).toEqual(["doppler", "dotenv", "1password"]);

    for (const answer of [{ kind: "absent" } as const, { kind: "unread", why: "doppler did not answer" } as const, new Error("spawn failed")]) {
      expect(await notify(root, ALERT, doppler, fetcher, LOAD_DEPS, source(answer))).toEqual({ ok: true });
      expect(posts.at(-1)!.auth).toBe("Bearer xoxb-stored");
    }

    // The environment's token wins without asking; no runner, nothing asked.
    asked.length = 0;
    await notify(root, ALERT, { ...doppler, RALPH_SLACK_BOT_TOKEN: "xoxb-env" }, fetcher, LOAD_DEPS, source({ kind: "value", value: "xoxb-manager" }));
    expect(posts.at(-1)!.auth).toBe("Bearer xoxb-env");
    await notify(root, ALERT, { ...env, RALPH_SECRETS_RUNNER: "none" }, fetcher, LOAD_DEPS, source({ kind: "value", value: "xoxb-manager" }));
    expect(posts.at(-1)!.auth).toBe("Bearer xoxb-stored");
    expect(asked).toEqual([]);
  });

  it("cannot post with only RALPH_SLACK_BOT_TOKEN and no settings", async () => {
    const { root, env } = setup(null);
    const { posts, fetcher } = slack();
    const answer = await notify(root, ALERT, { ...env, RALPH_SLACK_BOT_TOKEN: "xoxb-doppler" }, fetcher);
    expect(answer).toEqual({ ok: false, why: "no Slack settings stored for acme-pwa (connect Slack from the dashboard's Connectors page)" });
    expect(posts).toEqual([]);
  });

  it("names Slack's refusal, so the plugin health says the bot is not in the channel", async () => {
    const { root, env } = setup({ token: "xoxb-test", channel: "C0PWA" });
    const { fetcher } = slack({ ok: false, error: "not_in_channel" });
    expect(await notify(root, ALERT, env, fetcher)).toEqual({ ok: false, why: "Slack refused the post: not_in_channel" });
  });

  it("refuses settings without a token or a channel, and defaults the kinds and the template", () => {
    const { env } = setup(null);
    const path = settingsPath("acme-pwa", env);
    writeFileSync(path, JSON.stringify({ channel: "C0PWA" }));
    expect(readSettings(path)).toContain("has no 'token'");
    writeFileSync(path, JSON.stringify({ token: "xoxb-test" }));
    expect(readSettings(path)).toContain("has no 'channel'");
    writeFileSync(path, JSON.stringify({ token: "xoxb-test", channel: "C0PWA" }));
    expect(readSettings(path)).toEqual({ token: "xoxb-test", channel: "C0PWA", kinds: ["pr-opened"], template: DEFAULT_TEMPLATE });
  });

  it("reads the PR number out of its link and fills only the placeholders it knows", () => {
    expect(prNumberOf("https://github.com/example-org/acme-pwa/pull/41")).toBe("41");
    expect(prNumberOf("https://example.test/pr")).toBeNull();
    expect(render(DEFAULT_TEMPLATE, { loop: "Ralph", url: "https://x/pull/41", pr: "41", ticket: "OAI-32", title: "Pull to refresh" })).toBe(
      "Ralph opened <https://x/pull/41|PR #41> for OAI-32: Pull to refresh",
    );
    expect(render("{other} {pr}", { pr: "41" })).toBe("{other} 41");
  });
});
