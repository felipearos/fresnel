import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readStoredFile, storedTokenPath, writeStored } from "../../connectors/store";
import { parseSlackStatus } from "../../connectors/status";
import { DEFAULT_TEMPLATE, loadSettings, notify, prNumberOf, readSettings, render, settingsPath, statusLine } from "./plugin";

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

  it("still posts from the pre-store file when the migration cannot write or rename", async () => {
    const { root, env } = setup({ token: "xoxb-old", channel: "C0OLD" });
    const old = settingsPath("acme-pwa", env);
    const { posts, fetcher } = slack();
    const failingWrite = {
      writeStored: () => {
        throw new Error("EACCES: read-only store");
      },
      rename: () => {},
    };
    expect(await notify(root, ALERT, env, fetcher, failingWrite)).toEqual({ ok: true });
    expect(posts.map((post) => post.auth)).toEqual(["Bearer xoxb-old"]);
    expect(readStoredFile("acme-pwa", "slack", env)).toEqual({ kind: "not-connected" });
    expect(existsSync(old)).toBe(true);
    expect(statusLine("acme-pwa", env, failingWrite)).toBe("slack: posting pr-opened to C0OLD");

    const failingRename = {
      writeStored,
      rename: () => {
        throw new Error("EXDEV");
      },
    };
    expect(await notify(root, ALERT, env, fetcher, failingRename)).toEqual({ ok: true });
    expect(posts.map((post) => post.auth)).toEqual(["Bearer xoxb-old", "Bearer xoxb-old"]);
    expect(existsSync(old)).toBe(true);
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
