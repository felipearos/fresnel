// @vitest-environment node
/**
 * The host connector store (#160): a token written 0600 in a 0700 directory,
 * a loose or malformed file refused without quoting the token, and the CLI's
 * test/save/remove proving the token against Sentry first — and never
 * printing it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { ProjectConfig, SentinelRules } from "../loop/project-config";
import { seedOf } from "../reporter/contract";
import { posthogEmulator } from "../reporter/posthog-emulator";
import { sentryEmulator } from "../reporter/sentry-emulator";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { NETLIFY_TOKEN_ENV, VERCEL_TOKEN_ENV } from "../verifier/credentials";
import { BUILDKITE_TOKEN_ENV } from "./status";
import {
  STORABLE_CONNECTORS,
  connectorForSecret,
  legacySlackSettingsPath,
  readStoredFile,
  readStoredSecret,
  readStoredToken,
  removeStoredToken,
  runStore,
  SLACK_AUTH_TEST_URL,
  storedTokenPath,
  writeStored,
  writeStoredToken,
  type StoreDeps,
  type StoreRun,
} from "./store";

subprocessSuite("bun connectors/store.ts");

const TOKEN = "sntrys_planted_secret_token_0123456789";

const scratchEnv = () => ({ XDG_CONFIG_HOME: scratchDir("connector-store-") });

const OWN: SentinelRules = {
  reporter: { kind: "sentry", org: "acme", project: "web", host: null, environment: "production" },
  enabled: true,
  lookbackHours: 24,
  minEvents: 10,
  minUsers: 3,
  maxPerDay: 5,
  mode: "observe",
  language: "en",
};

function deps(env: Record<string, string>, stdin: unknown, overrides: Partial<StoreDeps> = {}): StoreDeps {
  return {
    env,
    stdin: typeof stdin === "string" ? stdin : JSON.stringify(stdin),
    fetcher: sentryEmulator(seedOf([])),
    loadRules: () => OWN,
    loadConfig: () => CONFIG,
    ...overrides,
  };
}

const output = (run: StoreRun) => `${run.stdout}${run.stderr}`;

/** A project that reads Vercel deploys, runs on Buildkite and lists the Slack plugin. */
const CONFIG = {
  tracker: { kind: "github" },
  secrets: { runner: "none", withhold: [] },
  requiredChecks: ["buildkite/acme-app"],
  plugins: ["slack"],
  verifier: { deploy: { source: "vercel", project: "acme-web" }, sentry: { org: "acme", project: "acme-web" } },
} as unknown as ProjectConfig;

const RETRY = "bkua_planted_retry_token_9876543210";

/** The same project once its base branch has Slack off. */
const SLACK_OFF = { ...CONFIG, plugins: [] } as ProjectConfig;

/**
 * A fake vendor for Vercel, Buildkite and Slack: Buildkite's scopes per
 * bearer token, Slack's auth.test answer, Vercel's project read.
 */
function vendors(options: { scopes?: Record<string, string[]>; slack?: Record<string, unknown>; down?: boolean } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (options.down) throw new Error(`connect ECONNREFUSED near ${TOKEN}`);
    const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
    if (url.endsWith("/access-token")) {
      return Response.json({ scopes: options.scopes?.[bearer] ?? ["read_builds", "read_build_logs", "read_artifacts"] });
    }
    if (url === SLACK_AUTH_TEST_URL) return Response.json(options.slack ?? { ok: true, team: "Acme", user: "ralph" });
    if (url.startsWith("https://api.vercel.com/")) return Response.json({ name: "acme-web" });
    return new Response("not found", { status: 404 });
  };
  return { calls, fetcher };
}

describe("connectors/store library", () => {
  it("maps every role secret to its connector and field", () => {
    expect(connectorForSecret("RALPH_SENTINEL_SENTRY_TOKEN")).toEqual({ connector: "sentry", field: "token" });
    expect(connectorForSecret("RALPH_SENTINEL_POSTHOG_TOKEN")).toEqual({ connector: "posthog", field: "token" });
    expect(connectorForSecret("RALPH_VERIFIER_VERCEL_TOKEN")).toEqual({ connector: "vercel", field: "token" });
    expect(connectorForSecret("RALPH_BUILDKITE_READ_TOKEN")).toEqual({ connector: "buildkite", field: "token" });
    expect(connectorForSecret("RALPH_BUILDKITE_RETRY_TOKEN")).toEqual({ connector: "buildkite", field: "retryToken" });
    expect(connectorForSecret("RALPH_SLACK_BOT_TOKEN")).toEqual({ connector: "slack", field: "token" });
    expect(connectorForSecret("RALPH_DISCORD_WEBHOOK_URL")).toEqual({ connector: "discord", field: "token" });
    expect(connectorForSecret("SOMETHING_ELSE")).toBeNull();
  });

  it("round-trips Buildkite with and without a retry token", () => {
    const env = scratchEnv();
    writeStored("acme-app", "buildkite", { token: TOKEN, retryToken: RETRY }, env);
    expect(readStoredSecret("acme-app", "RALPH_BUILDKITE_READ_TOKEN", env)).toEqual({ kind: "ok", token: TOKEN });
    expect(readStoredSecret("acme-app", "RALPH_BUILDKITE_RETRY_TOKEN", env)).toEqual({ kind: "ok", token: RETRY });
    const path = writeStored("acme-app", "buildkite", { token: TOKEN, retryToken: "" }, env);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN } });
    expect(readStoredSecret("acme-app", "RALPH_BUILDKITE_READ_TOKEN", env)).toEqual({ kind: "ok", token: TOKEN });
    // The optional field missing is not connected; the required one missing is a broken file.
    expect(readStoredSecret("acme-app", "RALPH_BUILDKITE_RETRY_TOKEN", env)).toEqual({ kind: "not-connected" });
    writeFileSync(path, JSON.stringify({ retryToken: RETRY }), { mode: 0o600 });
    const broken = readStoredSecret("acme-app", "RALPH_BUILDKITE_READ_TOKEN", env);
    expect(broken.kind).toBe("invalid");
    expect(JSON.stringify(broken)).not.toContain(RETRY);
  });

  it("lives under the XDG config home, per project, and refuses a climbing id", () => {
    expect(storedTokenPath("acme-app", "sentry", { XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/ralph/connectors/acme-app/sentry.json");
    expect(() => storedTokenPath("../etc", "sentry", {})).toThrow(/not a project id/);
    expect(() => storedTokenPath("a..b", "sentry", {})).toThrow(/not a project id/);
  });

  it("writes 0600 in a 0700 directory and reads back", () => {
    const env = scratchEnv();
    const path = writeStoredToken("acme-app", "sentry", TOKEN, env);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(readStoredToken("acme-app", "sentry", env)).toEqual({ kind: "ok", token: TOKEN });
  });

  it("creates a record exclusively: EEXIST when one is there, which stays as it was, and no temporary file left", () => {
    const env = scratchEnv();
    const path = writeStored("acme-app", "slack", { token: "xoxb-first", channel: "C0FIRST00" }, env, { exclusive: true });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readStoredFile("acme-app", "slack", env)).toEqual({ kind: "ok", record: { token: "xoxb-first", channel: "C0FIRST00" } });
    let thrown: unknown = null;
    try {
      writeStored("acme-app", "slack", { token: "xoxb-second", channel: "C0SECOND0" }, env, { exclusive: true });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as NodeJS.ErrnoException | null)?.code).toBe("EEXIST");
    expect(readStoredFile("acme-app", "slack", env)).toEqual({ kind: "ok", record: { token: "xoxb-first", channel: "C0FIRST00" } });
    expect(readdirSync(dirname(path))).toEqual(["slack.json"]);
  });

  it("reports a missing file as not connected", () => {
    expect(readStoredToken("acme-app", "sentry", scratchEnv())).toEqual({ kind: "not-connected" });
  });

  it("refuses a file other users can read, without quoting the token", () => {
    const env = scratchEnv();
    const path = writeStoredToken("acme-app", "sentry", TOKEN, env);
    chmodSync(path, 0o644);
    const reading = readStoredToken("acme-app", "sentry", env);
    expect(reading.kind).toBe("invalid");
    const why = reading.kind === "invalid" ? reading.why : "";
    expect(why).toContain(`chmod 600 ${path}`);
    expect(why).toContain("644");
    expect(why).not.toContain(TOKEN);
  });

  it("refuses a file that is not JSON or has no token, without quoting it", () => {
    const env = scratchEnv();
    const path = storedTokenPath("acme-app", "sentry", env);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `{"token": ${TOKEN}`, { mode: 0o600 });
    const broken = readStoredToken("acme-app", "sentry", env);
    expect(broken.kind).toBe("invalid");
    expect(JSON.stringify(broken)).not.toContain(TOKEN);
    writeFileSync(path, JSON.stringify({ token: "  " }), { mode: 0o600 });
    expect(readStoredToken("acme-app", "sentry", env)).toMatchObject({ kind: "invalid" });
  });

  it("removes a stored token, and says false when there was none", () => {
    const env = scratchEnv();
    writeStoredToken("acme-app", "sentry", TOKEN, env);
    expect(removeStoredToken("acme-app", "sentry", env)).toBe(true);
    expect(removeStoredToken("acme-app", "sentry", env)).toBe(false);
    expect(readStoredToken("acme-app", "sentry", env)).toEqual({ kind: "not-connected" });
  });
});

describe("connectors/store CLI core", () => {
  it("tests a read-only token against the project's own sentinel block", async () => {
    const run = await runStore(["test", "sentry", "--project", "acme-app"], deps(scratchEnv(), { token: TOKEN }));
    expect(run.code).toBe(0);
    const line = JSON.parse(run.stdout);
    expect(line).toMatchObject({ ok: true, as: "acme/web" });
    expect(line.message).toContain("Sentry token ok");
    expect(output(run)).not.toContain(TOKEN);
  });

  it("tests against an org and project named on stdin", async () => {
    const seen: string[] = [];
    const run = await runStore(
      ["test", "sentry", "--project", "acme-app"],
      deps(scratchEnv(), { token: TOKEN, org: "acme", project: "web" }, { fetcher: sentryEmulator(seedOf([]), seen), loadRules: () => null }),
    );
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, as: "acme/web" });
    expect(seen.some((url) => url.includes("/acme/"))).toBe(true);
  });

  it("refuses a bad slug, a lone org, and no target at all", async () => {
    const env = scratchEnv();
    const bad = await runStore(["test", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN, org: "Acme Org", project: "web" }));
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).ok).toBe(false);
    const lone = await runStore(["test", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN, org: "acme" }));
    expect(lone.code).toBe(1);
    const none = await runStore(["test", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN }, { loadRules: () => null }));
    expect(none.code).toBe(1);
    expect(JSON.parse(none.stdout).message).toContain("sentinel");
    const unreadable = await runStore(
      ["test", "sentry", "--project", "acme-app"],
      deps(env, { token: TOKEN }, { loadRules: () => { throw new Error("broken config"); } }),
    );
    expect(unreadable.code).toBe(1);
    expect(JSON.parse(unreadable.stdout).message).toContain("broken config");
  });

  it("refuses an org and project other than the ones the project's sentinel already reads", async () => {
    const env = scratchEnv();
    const other = await runStore(["save", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN, org: "acme-old", project: "api" }));
    expect(other.code).toBe(1);
    expect(JSON.parse(other.stdout).message).toContain("already reads acme/web");
    expect(other.stdout).not.toContain(TOKEN);
    expect(readStoredToken("acme-app", "sentry", env).kind).toBe("not-connected");
  });

  it("refuses a write-capable token on test and save, and writes nothing", async () => {
    const env = scratchEnv();
    const fetcher = sentryEmulator(seedOf([], { scopes: ["project:read", "event:read", "project:write"] }));
    for (const verb of ["test", "save"]) {
      const run = await runStore([verb, "sentry", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
      expect(run.code).toBe(1);
      const line = JSON.parse(run.stdout);
      expect(line.ok).toBe(false);
      expect(line.message).toContain("project:write");
      expect(output(run)).not.toContain(TOKEN);
    }
    expect(existsSync(storedTokenPath("acme-app", "sentry", env))).toBe(false);
  });

  it("saves a proved token 0600 and says whether the project already reads Sentry", async () => {
    const env = scratchEnv();
    const run = await runStore(["save", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN }));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ saved: true, as: "acme/web", configured: true });
    expect(output(run)).not.toContain(TOKEN);
    expect(readStoredToken("acme-app", "sentry", env)).toEqual({ kind: "ok", token: TOKEN });

    const fresh = await runStore(
      ["save", "sentry", "--project", "acme-app"],
      deps(env, { token: TOKEN, org: "acme", project: "web" }, { loadRules: () => { throw new Error("unreadable"); } }),
    );
    expect(JSON.parse(fresh.stdout)).toMatchObject({ saved: true, configured: false });
  });

  it("saves an unproved token when Sentry is unreachable, and says so", async () => {
    const env = scratchEnv();
    const fetcher = sentryEmulator({ ...seedOf([]), outage: `no network near ${TOKEN}` });
    const run = await runStore(["save", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
    expect(run.code).toBe(0);
    const line = JSON.parse(run.stdout);
    expect(line.saved).toBe(true);
    expect(line.message).toContain("unproved");
    expect(output(run)).not.toContain(TOKEN);
    expect(readStoredToken("acme-app", "sentry", env).kind).toBe("ok");
  });

  describe("PostHog (#163)", () => {
    const OWN_POSTHOG: SentinelRules = { ...OWN, reporter: { kind: "posthog", org: "", project: "4242", host: "https://eu.posthog.com", environment: null } };
    const posthog = (env: Record<string, string>, stdin: unknown, overrides: Partial<StoreDeps> = {}) =>
      deps(env, stdin, { fetcher: posthogEmulator(seedOf([])), loadRules: () => OWN_POSTHOG, ...overrides });

    it("tests a read-only key against the project's own posthog sentinel block", async () => {
      const seen: string[] = [];
      const run = await runStore(["test", "posthog", "--project", "acme-app"], posthog(scratchEnv(), { token: TOKEN }, { fetcher: posthogEmulator(seedOf([]), seen) }));
      expect(run.code).toBe(0);
      const line = JSON.parse(run.stdout);
      expect(line).toMatchObject({ ok: true, as: "project 4242 on https://eu.posthog.com" });
      expect(line.message).toContain("PostHog token ok");
      expect(seen.every((url) => url.startsWith("https://eu.posthog.com/"))).toBe(true);
      expect(output(run)).not.toContain(TOKEN);
    });

    it("tests against a project named on stdin when no sentinel, or a switched-off Sentry one, reads anything", async () => {
      for (const own of [null, { ...OWN, enabled: false }]) {
        const run = await runStore(["test", "posthog", "--project", "acme-app"], posthog(scratchEnv(), { token: TOKEN, project: "4242" }, { loadRules: () => own }));
        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, as: "project 4242" });
      }
    });

    it("saves a proved key 0600, never printing it, and says the project already reads it", async () => {
      const env = scratchEnv();
      const run = await runStore(["save", "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN }));
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ saved: true, as: "project 4242 on https://eu.posthog.com", configured: true });
      expect(output(run)).not.toContain(TOKEN);
      const path = storedTokenPath("acme-app", "posthog", env);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readStoredToken("acme-app", "posthog", env)).toEqual({ kind: "ok", token: TOKEN });
      expect(readStoredSecret("acme-app", "RALPH_SENTINEL_POSTHOG_TOKEN", env)).toEqual({ kind: "ok", token: TOKEN });

      const fresh = await runStore(["save", "posthog", "--project", "acme-app"], posthog(scratchEnv(), { token: TOKEN, project: "4242" }, { loadRules: () => null }));
      expect(JSON.parse(fresh.stdout)).toMatchObject({ saved: true, configured: false });

      expect(JSON.parse((await runStore(["remove", "posthog", "--project", "acme-app"], posthog(env, ""))).stdout)).toEqual({ removed: true });
      expect(readStoredToken("acme-app", "posthog", env)).toEqual({ kind: "not-connected" });
    });

    it("refuses an all-access key on test and save, naming the scope, and writes nothing", async () => {
      const env = scratchEnv();
      const fetcher = posthogEmulator(seedOf([], { scopes: ["*"] }));
      for (const verb of ["test", "save"]) {
        const run = await runStore([verb, "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN }, { fetcher }));
        expect(run.code).toBe(1);
        const line = JSON.parse(run.stdout);
        expect(line.ok).toBe(false);
        expect(line.message).toContain("*");
        expect(output(run)).not.toContain(TOKEN);
      }
      expect(existsSync(storedTokenPath("acme-app", "posthog", env))).toBe(false);
    });

    it("refuses a non-digit project, a bad host, a mismatch with the configured project, and no target", async () => {
      const env = scratchEnv();
      const word = await runStore(["test", "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN, project: "acme-web" }, { loadRules: () => null }));
      expect(word.code).toBe(1);
      expect(JSON.parse(word.stdout).message).toContain("digits");
      const path = await runStore(
        ["test", "posthog", "--project", "acme-app"],
        posthog(env, { token: TOKEN, project: "4242", host: "https://eu.posthog.com/api" }, { loadRules: () => null }),
      );
      expect(path.code).toBe(1);
      expect(JSON.parse(path.stdout).message).toContain("'host'");
      for (const stdin of [{ token: TOKEN, project: "77" }, { token: TOKEN, project: "4242" }]) {
        const other = await runStore(["save", "posthog", "--project", "acme-app"], posthog(env, stdin));
        expect(other.code).toBe(1);
        expect(JSON.parse(other.stdout).message).toContain("already reads PostHog project 4242 on https://eu.posthog.com");
        expect(output(other)).not.toContain(TOKEN);
      }
      expect(readStoredToken("acme-app", "posthog", env).kind).toBe("not-connected");
      const none = await runStore(["test", "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN }, { loadRules: () => null }));
      expect(none.code).toBe(1);
      expect(JSON.parse(none.stdout).message).toContain("no PostHog project");
    });

    it("refuses a PostHog key while an active sentinel reads Sentry, storing nothing (#163)", async () => {
      const env = scratchEnv();
      const run = await runStore(["save", "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN, project: "4242" }, { loadRules: () => OWN }));
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout).message).toContain("reads Sentry; disconnect Sentry first, then connect PostHog");
      expect(readStoredToken("acme-app", "posthog", env).kind).toBe("not-connected");
    });

    it("refuses a Sentry token while an active sentinel reads PostHog, storing nothing (#163)", async () => {
      const env = scratchEnv();
      const run = await runStore(["save", "sentry", "--project", "acme-app"], deps(env, { token: TOKEN, org: "acme", project: "web" }, { loadRules: () => OWN_POSTHOG }));
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout).message).toContain("reads PostHog; disconnect PostHog first, then connect Sentry");
      expect(readStoredToken("acme-app", "sentry", env).kind).toBe("not-connected");
    });

    it("reads a trailing slash, or the US default spelled out, as the configured host", async () => {
      const env = scratchEnv();
      for (const host of ["https://eu.posthog.com/", "https://EU.posthog.com"]) {
        const run = await runStore(["test", "posthog", "--project", "acme-app"], posthog(env, { token: TOKEN, project: "4242", host }));
        expect(run.code).toBe(0);
      }
    });
  });

  it("answers usage with 64, and bad stdin without echoing it", async () => {
    const env = scratchEnv();
    for (const argv of [["list", "sentry", "--project", "p"], ["test", "acme-chat", "--project", "p"], ["test", "sentry"], ["remove", "sentry", "--project", "../x"]]) {
      const run = await runStore(argv, deps(env, { token: TOKEN }));
      expect(run.code).toBe(64);
      expect(run.stderr).toContain("usage:");
    }
    const garbled = await runStore(["save", "sentry", "--project", "p"], deps(env, `{"token": ${TOKEN}`));
    expect(garbled.code).toBe(64);
    expect(output(garbled)).not.toContain(TOKEN);
  });
});

describe("connectors/store CLI core: Vercel, Buildkite and Slack (#162)", () => {
  it("spells each role secret's name as its own module does (the store keeps its imports few)", () => {
    expect(STORABLE_CONNECTORS.vercel.token).toBe(VERCEL_TOKEN_ENV);
    expect(STORABLE_CONNECTORS.netlify.token).toBe(NETLIFY_TOKEN_ENV);
    expect(STORABLE_CONNECTORS.buildkite.token).toBe(BUILDKITE_TOKEN_ENV);
  });

  it("tests and saves a Vercel token against the project's verifier", async () => {
    const env = scratchEnv();
    const { calls, fetcher } = vendors();
    const run = await runStore(["save", "vercel", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ saved: true, as: "acme-web", configured: true });
    expect(calls.some((call) => call.url.includes("/v9/projects/acme-web"))).toBe(true);
    expect(readStoredSecret("acme-app", "RALPH_VERIFIER_VERCEL_TOKEN", env)).toEqual({ kind: "ok", token: TOKEN });
  });

  it("refuses a Vercel token for a project whose verifier does not read Vercel", async () => {
    const env = scratchEnv();
    const noVerifier = { ...CONFIG, verifier: undefined } as ProjectConfig;
    const run = await runStore(["save", "vercel", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher: vendors().fetcher, loadConfig: () => noVerifier }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).message).toBe("the project's verifier does not read Vercel deploys; set it up on the Agents page first");
    expect(existsSync(storedTokenPath("acme-app", "vercel", env))).toBe(false);
  });

  describe("Netlify (#164)", () => {
    /** Netlify's site read: 200 for a site in `sites`, `status` otherwise; every call recorded. */
    const netlify = (sites: string[], status = 404) => {
      const calls: { url: string; init: RequestInit }[] = [];
      const fetcher = async (url: string, init: RequestInit): Promise<Response> => {
        calls.push({ url, init });
        const site = decodeURIComponent(url.replace("https://api.netlify.com/api/v1/sites/", ""));
        return sites.includes(site) ? Response.json({ name: site }) : new Response(`no ${TOKEN}`, { status });
      };
      return { calls, fetcher };
    };
    const onNetlify = (site: string) => ({ ...CONFIG, verifier: { ...(CONFIG.verifier as object), deploy: { source: "netlify", site } } }) as unknown as ProjectConfig;

    it("tests a token against the site typed, unconfigured while the verifier reads Vercel", async () => {
      const env = scratchEnv();
      const { calls, fetcher } = netlify(["acme-web"]);
      const tested = await runStore(["test", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher }));
      expect(tested.code).toBe(0);
      expect(JSON.parse(tested.stdout)).toEqual({ ok: true, as: "acme-web", message: "Netlify token ok, reads acme-web" });
      expect(calls[0]!.url).toBe("https://api.netlify.com/api/v1/sites/acme-web");
      const saved = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher }));
      expect(JSON.parse(saved.stdout)).toMatchObject({ saved: true, as: "acme-web", configured: false });
      expect(readStoredSecret("acme-app", NETLIFY_TOKEN_ENV, env)).toEqual({ kind: "ok", token: TOKEN });
      expect(output(tested) + output(saved)).not.toContain(TOKEN);
    });

    it("is configured when the verifier already reads that site, and falls back to the config's site", async () => {
      const env = scratchEnv();
      const { calls, fetcher } = netlify(["acme-web"]);
      const typed = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher, loadConfig: () => onNetlify("acme-web") }));
      expect(JSON.parse(typed.stdout)).toMatchObject({ saved: true, as: "acme-web", configured: true });
      const fallback = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher, loadConfig: () => onNetlify("acme-web") }));
      expect(JSON.parse(fallback.stdout)).toMatchObject({ saved: true, as: "acme-web", configured: true });
      expect(calls.map((call) => call.url)).toEqual(Array(2).fill("https://api.netlify.com/api/v1/sites/acme-web"));
    });

    it("refuses a site other than the one the verifier already reads, keeping the stored token", async () => {
      const env = scratchEnv();
      writeStoredToken("acme-app", "netlify", "the-live-token-for-acme-web", env);
      const { calls, fetcher } = netlify(["acme-web", "example-docs"]);
      for (const verb of ["test", "save"]) {
        const other = await runStore([verb, "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "example-docs" }, { fetcher, loadConfig: () => onNetlify("acme-web") }));
        expect(other.code).toBe(1);
        expect(JSON.parse(other.stdout).message).toBe("the verifier reads Netlify site acme-web; change verifier.deploy.site by hand, or type acme-web");
      }
      expect(calls).toHaveLength(0);
      expect(readStoredSecret("acme-app", NETLIFY_TOKEN_ENV, env)).toEqual({ kind: "ok", token: "the-live-token-for-acme-web" });
    });

    it("refuses with no site named and none in the config, and with no verifier", async () => {
      const env = scratchEnv();
      const { calls, fetcher } = netlify(["acme-web"]);
      const noSite = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "  " }, { fetcher }));
      expect(noSite.code).toBe(1);
      expect(JSON.parse(noSite.stdout).message).toBe("name the Netlify site (its id or *.netlify.app name)");
      for (const verifier of [undefined, { ...(CONFIG.verifier as object), enabled: false }]) {
        const loadConfig = () => ({ ...CONFIG, verifier }) as unknown as ProjectConfig;
        const run = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher, loadConfig }));
        expect(run.code).toBe(1);
        expect(JSON.parse(run.stdout).message).toBe("the project has no verifier; set it up on the Agents page first");
      }
      const unreadable = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher, loadConfig: () => { throw new Error("bad json"); } }));
      expect(JSON.parse(unreadable.stdout).message).toContain("could not be read");
      expect(calls).toHaveLength(0);
      expect(existsSync(storedTokenPath("acme-app", "netlify", env))).toBe(false);
    });

    it("refuses a token Netlify rejects, clearly and without printing it, and removes a stored one", async () => {
      const env = scratchEnv();
      const run = await runStore(["save", "netlify", "--project", "acme-app"], deps(env, { token: TOKEN, site: "acme-web" }, { fetcher: netlify([], 401).fetcher }));
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout).message).toBe(
        "Netlify refused RALPH_VERIFIER_NETLIFY_TOKEN (401): the token is invalid or revoked; store a fresh personal access token",
      );
      expect(output(run)).not.toContain(TOKEN);
      expect(existsSync(storedTokenPath("acme-app", "netlify", env))).toBe(false);
      writeStoredToken("acme-app", "netlify", TOKEN, env);
      const removed = await runStore(["remove", "netlify", "--project", "acme-app"], deps(env, ""));
      expect(JSON.parse(removed.stdout)).toEqual({ removed: true });
      expect(existsSync(storedTokenPath("acme-app", "netlify", env))).toBe(false);
    });
  });

  it("saves a Buildkite read token and its retry token, shown as the pipeline", async () => {
    const env = scratchEnv();
    const { fetcher } = vendors({ scopes: { [RETRY]: ["write_builds"] } });
    const run = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN, retryToken: RETRY }, { fetcher }));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ saved: true, as: "acme-app", configured: true });
    expect(output(run)).not.toContain(TOKEN);
    expect(output(run)).not.toContain(RETRY);
    expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN, retryToken: RETRY } });

    const bare = await runStore(["test", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher, loadConfig: () => ({ ...CONFIG, requiredChecks: [] }) }));
    expect(JSON.parse(bare.stdout)).toMatchObject({ ok: true, as: "Buildkite" });
  });

  it("carries a stored retry token over a save that leaves it blank, and bounds every Buildkite call", async () => {
    const env = scratchEnv();
    writeStored("acme-app", "buildkite", { token: "bkua_old_read", retryToken: RETRY }, env);
    const { calls, fetcher } = vendors({ scopes: { [RETRY]: ["write_builds"] } });
    const run = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN, retryToken: " " }, { fetcher }));
    expect(run.code).toBe(0);
    expect(output(run)).not.toContain(RETRY);
    expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN, retryToken: RETRY } });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) expect(call.init.signal).toBeInstanceOf(AbortSignal);

    // A carried-over token a vendor echoes back is redacted like one from stdin.
    const echo = async (_url: string, init: RequestInit): Promise<Response> => {
      const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
      if (bearer === RETRY) return Response.json({ message: `token ${RETRY} is revoked` }, { status: 401 });
      return Response.json({ scopes: ["read_builds", "read_build_logs", "read_artifacts"] });
    };
    const revoked = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher: echo }));
    expect(output(revoked)).not.toContain(RETRY);
    writeStored("acme-app", "buildkite", { token: TOKEN, retryToken: RETRY }, env);

    // An unreadable store file carries nothing over: the read token alone is saved.
    chmodSync(storedTokenPath("acme-app", "buildkite", env), 0o644);
    const loose = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
    expect(loose.code).toBe(0);
    expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN } });
  });

  it("keeps a signal the caller gave on a bounded Buildkite call", async () => {
    const env = scratchEnv();
    const seen: (AbortSignal | null | undefined)[] = [];
    const fetcher = async (url: string, init: RequestInit): Promise<Response> => {
      seen.push(init.signal);
      return vendors().fetcher(url, init);
    };
    const run = await runStore(["test", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
    expect(run.code).toBe(0);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    for (const signal of seen) expect(signal?.aborted).toBe(false);
  });

  it("refuses a Buildkite read token with a write scope, and a retry token wider than write_builds", async () => {
    const env = scratchEnv();
    const write = await runStore(
      ["save", "buildkite", "--project", "acme-app"],
      deps(env, { token: TOKEN }, { fetcher: vendors({ scopes: { [TOKEN]: ["read_builds", "write_builds"] } }).fetcher }),
    );
    expect(write.code).toBe(1);
    expect(JSON.parse(write.stdout).message).toContain("the read token");
    expect(JSON.parse(write.stdout).message).toContain("write_builds");
    const wide = await runStore(
      ["save", "buildkite", "--project", "acme-app"],
      deps(env, { token: TOKEN, retryToken: RETRY }, { fetcher: vendors({ scopes: { [RETRY]: ["write_builds", "write_pipelines"] } }).fetcher }),
    );
    expect(wide.code).toBe(1);
    expect(JSON.parse(wide.stdout).message).toContain("the retry token");
    expect(existsSync(storedTokenPath("acme-app", "buildkite", env))).toBe(false);
  });

  it("refuses, never throws, when Buildkite is unreachable, and redacts every token", async () => {
    const env = scratchEnv();
    const run = await runStore(["test", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN, retryToken: RETRY }, { fetcher: vendors({ down: true }).fetcher }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).message).toContain("the read token could not be checked");
    expect(output(run)).not.toContain(TOKEN);
  });

  it("redacts the retry token from a vendor message that echoes it", async () => {
    const env = scratchEnv();
    const echo = async (url: string, init: RequestInit): Promise<Response> => {
      const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
      if (bearer === RETRY) return Response.json({ message: `token ${RETRY} is revoked` }, { status: 401 });
      return Response.json({ scopes: ["read_builds", "read_build_logs", "read_artifacts"] });
    };
    const run = await runStore(["test", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN, retryToken: RETRY }, { fetcher: echo }));
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("<redacted>");
    expect(output(run)).not.toContain(RETRY);
  });

  it("refuses a Slack channel name, and a token auth.test refuses", async () => {
    const env = scratchEnv();
    const named = await runStore(["test", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "#general" }, { fetcher: vendors().fetcher }));
    expect(named.code).toBe(1);
    expect(JSON.parse(named.stdout).message).toBe("use the channel id (C…), not its name");
    const bad = await runStore(
      ["save", "slack", "--project", "acme-app"],
      deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher: vendors({ slack: { ok: false, error: "invalid_auth" } }).fetcher }),
    );
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).message).toContain("invalid_auth");
    expect(existsSync(storedTokenPath("acme-app", "slack", env))).toBe(false);
  });

  it("saves a Slack token as the team and channel, keeping the stored kinds and template", async () => {
    const env = scratchEnv();
    writeStored("acme-app", "slack", { token: "xoxb-old", channel: "C0OLD0000", kinds: ["pr-merged"], template: "{{title}}" }, env);
    const { calls, fetcher } = vendors();
    const run = await runStore(["save", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher }));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ saved: true, as: "Acme #C0ACME123", configured: true });
    expect(output(run)).not.toContain(TOKEN);
    const auth = calls.find((call) => call.url === SLACK_AUTH_TEST_URL)!;
    expect(auth.init.method).toBe("POST");
    expect(auth.init.signal).toBeDefined();
    expect(readStoredFile("acme-app", "slack", env)).toEqual({
      kind: "ok",
      record: { token: TOKEN, channel: "C0ACME123", kinds: ["pr-merged"], template: "{{title}}" },
    });

    const unlisted = await runStore(
      ["test", "slack", "--project", "acme-app"],
      deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher: vendors({ slack: { ok: true } }).fetcher, loadConfig: () => ({ ...CONFIG, plugins: [] }) }),
    );
    expect(JSON.parse(unlisted.stdout)).toMatchObject({ ok: true, as: "#C0ACME123" });
  });

  it("carries Slack's kinds and template from the pre-store file, else its migrated copy, when the store has none", async () => {
    const env = { ...scratchEnv(), RALPH_SLACK_CONFIG_DIR: scratchDir("slack-legacy-") };
    const legacy = legacySlackSettingsPath("acme-app", env);
    writeFileSync(`${legacy}.migrated`, JSON.stringify({ token: "xoxb-old", channel: "C0OLD0000", kinds: ["gate-failure"], template: "{url}" }), { mode: 0o600 });
    const { fetcher } = vendors();
    const fromMigrated = await runStore(["save", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher }));
    expect(fromMigrated.code).toBe(0);
    expect(readStoredFile("acme-app", "slack", env)).toEqual({
      kind: "ok",
      record: { token: TOKEN, channel: "C0ACME123", kinds: ["gate-failure"], template: "{url}" },
    });

    removeStoredToken("acme-app", "slack", env);
    writeFileSync(legacy, JSON.stringify({ token: "xoxb-old", channel: "C0OLD0000", kinds: ["pr-opened", "pr-merged"] }), { mode: 0o600 });
    writeFileSync(`${legacy}.migrated`, JSON.stringify({ token: "xoxb-older", channel: "C0OLD0000", template: "{title}" }), { mode: 0o600 });
    await runStore(["save", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher }));
    expect(readStoredFile("acme-app", "slack", env)).toEqual({ kind: "ok", record: { token: TOKEN, channel: "C0ACME123", kinds: ["pr-opened", "pr-merged"] } });

    // An old file that does not parse is skipped, not a refusal.
    removeStoredToken("acme-app", "slack", env);
    writeFileSync(legacy, "not json", { mode: 0o600 });
    const broken = await runStore(["save", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher }));
    expect(broken.code).toBe(0);
    expect(readStoredFile("acme-app", "slack", env)).toEqual({ kind: "ok", record: { token: TOKEN, channel: "C0ACME123" } });
  });

  it("removes any storable connector", async () => {
    const env = { ...scratchEnv(), RALPH_SLACK_CONFIG_DIR: scratchDir("slack-legacy-") };
    writeStored("acme-app", "slack", { token: TOKEN, channel: "C0ACME123" }, env);
    const run = await runStore(["remove", "slack", "--project", "acme-app"], deps(env, "", { loadConfig: () => SLACK_OFF }));
    expect(JSON.parse(run.stdout)).toEqual({ removed: true });
    expect(readStoredFile("acme-app", "slack", env)).toEqual({ kind: "not-connected" });
  });

  it("removes Slack's pre-store settings file and its migrated copy too, so a disconnect leaves nothing to reconnect from", async () => {
    const env = { ...scratchEnv(), RALPH_SLACK_CONFIG_DIR: scratchDir("slack-legacy-") };
    const legacy = legacySlackSettingsPath("acme-app", env);
    expect(legacy).toBe(join(env.RALPH_SLACK_CONFIG_DIR, "acme-app.json"));
    writeFileSync(legacy, JSON.stringify({ token: TOKEN, channel: "C0ACME123" }), { mode: 0o600 });
    writeFileSync(`${legacy}.migrated`, JSON.stringify({ token: TOKEN, channel: "C0ACME123" }), { mode: 0o600 });
    // Only the old files, no store record: still something removed.
    const run = await runStore(["remove", "slack", "--project", "acme-app"], deps(env, "", { loadConfig: () => SLACK_OFF }));
    expect(JSON.parse(run.stdout)).toEqual({ removed: true });
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(`${legacy}.migrated`)).toBe(false);
    const again = await runStore(["remove", "slack", "--project", "acme-app"], deps(env, "", { loadConfig: () => SLACK_OFF }));
    expect(JSON.parse(again.stdout)).toEqual({ removed: false });
  });

  it("drops a carried-over retry token that no longer passes, saving the read token, and says so redacted", async () => {
    const env = scratchEnv();
    writeStored("acme-app", "buildkite", { token: "bkua_old_read", retryToken: RETRY }, env);
    const revokedRetry = async (_url: string, init: RequestInit): Promise<Response> => {
      const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
      if (bearer === RETRY) return Response.json({ message: `token ${RETRY} is revoked` }, { status: 401 });
      return Response.json({ scopes: ["read_builds", "read_build_logs", "read_artifacts"] });
    };
    const run = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher: revokedRetry }));
    expect(run.code).toBe(0);
    const saved = JSON.parse(run.stdout);
    expect(saved).toMatchObject({ saved: true });
    expect(saved.message).toContain("the stored retry token no longer passes (");
    expect(saved.message).toContain("and was dropped; paste a new one to restore the CI doctor's retries");
    expect(output(run)).not.toContain(RETRY);
    expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN } });

  });

  it("keeps a carried-over retry token whose check fails on an outage, a timeout or a server error", async () => {
    const env = scratchEnv();
    const failures: Array<() => Promise<Response>> = [
      async () => {
        throw new Error(`connect ECONNREFUSED for ${RETRY}`);
      },
      async () => Response.json({ message: `upstream down for ${RETRY}` }, { status: 503 }),
      async () => Response.json({ message: "slow down" }, { status: 429 }),
    ];
    for (const fail of failures) {
      writeStored("acme-app", "buildkite", { token: "bkua_old_read", retryToken: RETRY }, env);
      const fetcher = async (_url: string, init: RequestInit): Promise<Response> => {
        const bearer = String((init.headers as Record<string, string>).Authorization ?? "").replace(/^Bearer /, "");
        if (bearer === RETRY) return fail();
        return Response.json({ scopes: ["read_builds", "read_build_logs", "read_artifacts"] });
      };
      const run = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN }, { fetcher }));
      expect(run.code).toBe(0);
      const saved = JSON.parse(run.stdout);
      expect(saved).toMatchObject({ saved: true });
      expect(saved.message).toContain("the stored retry token could not be checked (");
      expect(saved.message).toContain("and was kept");
      expect(output(run)).not.toContain(RETRY);
      expect(readStoredFile("acme-app", "buildkite", env)).toEqual({ kind: "ok", record: { token: TOKEN, retryToken: RETRY } });
    }
  });

  it("still refuses a pasted retry token that does not pass, storing nothing", async () => {
    const env = scratchEnv();
    const { fetcher } = vendors({ scopes: { [RETRY]: ["write_builds", "write_pipelines"] } });
    const run = await runStore(["save", "buildkite", "--project", "acme-app"], deps(env, { token: TOKEN, retryToken: RETRY }, { fetcher }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout).message).toContain("the retry token");
    expect(output(run)).not.toContain(RETRY);
    expect(existsSync(storedTokenPath("acme-app", "buildkite", env))).toBe(false);
  });

  it("refuses a Slack token whose scopes leave out chat:write, and accepts one with it, with the legacy bot scope or with no scope header", async () => {
    const env = scratchEnv();
    const withScopes = (scopes: string | null) => async (): Promise<Response> =>
      Response.json({ ok: true, team: "Acme" }, scopes === null ? {} : { headers: { "x-oauth-scopes": scopes } });
    const lacking = await runStore(
      ["save", "slack", "--project", "acme-app"],
      deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher: withScopes("channels:read,users:read") }),
    );
    expect(lacking.code).toBe(1);
    expect(JSON.parse(lacking.stdout).message).toBe("the token lacks the chat:write scope, so it cannot post");
    expect(existsSync(storedTokenPath("acme-app", "slack", env))).toBe(false);

    // A legacy bot token's umbrella `bot` scope posts too.
    for (const scopes of ["channels:read, chat:write", "bot,incoming-webhook", null]) {
      const run = await runStore(["test", "slack", "--project", "acme-app"], deps(env, { token: TOKEN, channel: "C0ACME123" }, { fetcher: withScopes(scopes) }));
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout)).toMatchObject({ ok: true });
    }
  });

  it("refuses to remove Slack while the checkout still lists it, or its config cannot be read, and keeps the settings", async () => {
    const env = { ...scratchEnv(), RALPH_SLACK_CONFIG_DIR: scratchDir("slack-legacy-") };
    writeStored("acme-app", "slack", { token: TOKEN, channel: "C0ACME123" }, env);
    const listed = await runStore(["remove", "slack", "--project", "acme-app"], deps(env, ""));
    expect(listed.code).toBe(1);
    expect(JSON.parse(listed.stdout)).toEqual({
      ok: false,
      message: "the project's checkout still lists slack in plugins: pull its base branch and restart the loops, then Disconnect again",
    });
    expect(readStoredFile("acme-app", "slack", env).kind).toBe("ok");

    const unreadable = await runStore(
      ["remove", "slack", "--project", "acme-app"],
      deps(env, "", {
        loadConfig: () => {
          throw new Error("/acme/.ralph/config.json: not valid JSON");
        },
      }),
    );
    expect(unreadable.code).toBe(1);
    expect(JSON.parse(unreadable.stdout).message).toContain("could not be read");
    expect(JSON.parse(unreadable.stdout).message).toContain("so the stored settings are kept");
    expect(readStoredFile("acme-app", "slack", env).kind).toBe("ok");

    // No config file at all: no loop reads the settings, so they go.
    const missing = await runStore(
      ["remove", "slack", "--project", "acme-app"],
      deps(env, "", {
        loadConfig: () => {
          throw new Error("cannot read /acme/.ralph/config.json (ENOENT); a project opts in to the harness by committing .ralph/config.json");
        },
      }),
    );
    expect(JSON.parse(missing.stdout)).toEqual({ removed: true });

    // Other connectors are removed whatever the checkout lists.
    writeStored("acme-app", "vercel", { token: TOKEN }, env);
    const vercel = await runStore(["remove", "vercel", "--project", "acme-app"], deps(env, ""));
    expect(JSON.parse(vercel.stdout)).toEqual({ removed: true });
  });
});

describe("connectors/store CLI core: Discord (#165)", () => {
  const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/planted_webhook_secret_0123456789";
  const DISCORD_ON = { ...CONFIG, plugins: ["discord"] } as ProjectConfig;

  /** A fake Discord: records each request, answers `status` with the webhook's record. */
  function discord(status = 200, body: unknown = { id: "123456789012345678", name: "Acme alerts", channel_id: "42" }) {
    const requests: { url: string; method: string }[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), method: init?.method ?? "GET" });
      return Response.json(body, { status });
    }) as typeof fetch;
    return { requests, fetcher };
  }

  it("refuses a URL that is not a Discord webhook, without echoing it or making a request", async () => {
    const env = scratchEnv();
    for (const token of ["https://example.test/api/webhooks/1/abc", "http://discord.com/api/webhooks/1/abc", "https://discord.com/api/webhooks/abc", "not-a-url-at-all"]) {
      const { requests, fetcher } = discord();
      const run = await runStore(["save", "discord", "--project", "acme-app"], deps(env, { token }, { fetcher, loadConfig: () => DISCORD_ON }));
      expect(run.code).toBe(1);
      expect(JSON.parse(run.stdout).message).toContain("not a Discord webhook URL");
      expect(output(run)).not.toContain(token);
      expect(requests).toEqual([]);
    }
    expect(existsSync(storedTokenPath("acme-app", "discord", env))).toBe(false);
  });

  it("accepts the ptb, canary and discordapp.com hosts", async () => {
    const env = scratchEnv();
    for (const host of ["ptb.discord.com", "canary.discord.com", "discordapp.com"]) {
      const run = await runStore(["test", "discord", "--project", "acme-app"], deps(env, { token: `https://${host}/api/webhooks/1/abc_DEF-1` }, { fetcher: discord().fetcher }));
      expect(run.code).toBe(0);
    }
  });

  it("tests with a GET (never a post), and saves the URL shown as the webhook's name, keeping the stored kinds and template", async () => {
    const env = scratchEnv();
    const { requests, fetcher } = discord();
    const tested = await runStore(["test", "discord", "--project", "acme-app"], deps(env, { token: WEBHOOK }, { fetcher }));
    expect(tested.code).toBe(0);
    expect(JSON.parse(tested.stdout)).toMatchObject({ ok: true, as: "Acme alerts" });
    expect(output(tested)).not.toContain(WEBHOOK);
    expect(requests).toEqual([{ url: WEBHOOK, method: "GET" }]);
    expect(existsSync(storedTokenPath("acme-app", "discord", env))).toBe(false);

    writeStored("acme-app", "discord", { token: "https://discord.com/api/webhooks/1/old", kinds: ["pr-merged"], template: "{url}" }, env);
    const saved = await runStore(["save", "discord", "--project", "acme-app"], deps(env, { token: WEBHOOK }, { fetcher, loadConfig: () => DISCORD_ON }));
    expect(saved.code).toBe(0);
    expect(JSON.parse(saved.stdout)).toMatchObject({ saved: true, as: "Acme alerts", configured: true });
    expect(output(saved)).not.toContain(WEBHOOK);
    expect(readStoredFile("acme-app", "discord", env)).toEqual({ kind: "ok", record: { token: WEBHOOK, kinds: ["pr-merged"], template: "{url}" } });
    expect(statSync(storedTokenPath("acme-app", "discord", env)).mode & 0o777).toBe(0o600);

    // Not listed in plugins: stored, but not configured; no name: a generic one.
    const unnamed = await runStore(["save", "discord", "--project", "acme-app"], deps(env, { token: WEBHOOK }, { fetcher: discord(200, {}).fetcher }));
    expect(JSON.parse(unnamed.stdout)).toMatchObject({ saved: true, as: "Discord webhook", configured: false });
  });

  it("refuses a webhook Discord answers 404 for, and one it cannot reach, storing nothing", async () => {
    const env = scratchEnv();
    const missing = await runStore(["save", "discord", "--project", "acme-app"], deps(env, { token: WEBHOOK }, { fetcher: discord(404, { message: "Unknown Webhook", code: 10015 }).fetcher }));
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout).message).toBe("Discord refused the webhook: 404");
    const down = (async () => {
      throw new Error(`fetch failed: ${WEBHOOK}`);
    }) as unknown as typeof fetch;
    const unreachable = await runStore(["save", "discord", "--project", "acme-app"], deps(env, { token: WEBHOOK }, { fetcher: down }));
    expect(unreachable.code).toBe(1);
    expect(JSON.parse(unreachable.stdout).message).toContain("Discord could not be reached");
    expect(output(unreachable)).not.toContain(WEBHOOK);
    expect(existsSync(storedTokenPath("acme-app", "discord", env))).toBe(false);
  });

  it("refuses to remove Discord while the checkout still lists it, and removes it once it does not", async () => {
    const env = scratchEnv();
    writeStored("acme-app", "discord", { token: WEBHOOK }, env);
    const listed = await runStore(["remove", "discord", "--project", "acme-app"], deps(env, "", { loadConfig: () => DISCORD_ON }));
    expect(listed.code).toBe(1);
    expect(JSON.parse(listed.stdout)).toEqual({
      ok: false,
      message: "the project's checkout still lists discord in plugins: pull its base branch and restart the loops, then Disconnect again",
    });
    expect(readStoredFile("acme-app", "discord", env).kind).toBe("ok");

    // RALPH_PLUGINS overrides the checkout's list, so Discord enabled there keeps its settings too.
    const overridden = await runStore(["remove", "discord", "--project", "acme-app"], deps({ ...env, RALPH_PLUGINS: "slack, discord" }, ""));
    expect(overridden.code).toBe(1);
    expect(JSON.parse(overridden.stdout)).toEqual({
      ok: false,
      message: "this run's RALPH_PLUGINS still lists discord: take it out and restart the loops, then Disconnect again",
    });
    expect(readStoredFile("acme-app", "discord", env).kind).toBe("ok");

    // Slack listed is not Discord listed.
    const off = await runStore(["remove", "discord", "--project", "acme-app"], deps(env, ""));
    expect(JSON.parse(off.stdout)).toEqual({ removed: true });
    expect(readStoredFile("acme-app", "discord", env)).toEqual({ kind: "not-connected" });
  });
});

const HARNESS = resolve(__dirname, "..");
const CLI = join(HARNESS, "connectors", "store.ts");

/** bun by its absolute path, as the dashboard runs it. */
function bunPath(): string {
  try {
    return execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim() || process.execPath;
  } catch {
    return process.execPath;
  }
}

describe("connectors/store.ts end to end", () => {
  it("saves from stdin (unproved: Sentry unreachable), then removes", () => {
    const xdg = scratchDir("connector-store-cli-");
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: xdg, RALPH_SENTINEL_SENTRY_API: "http://127.0.0.1:1/api/0" };
    // The scratch dir is the project: no config there, so `configured` is false.
    delete env.RALPH_PROJECT;
    const bun = bunPath();
    const save = spawnSync(bun, [CLI, "save", "sentry", "--project", "acme-app"], {
      env,
      cwd: xdg,
      input: JSON.stringify({ token: TOKEN, org: "acme", project: "web" }),
      encoding: "utf8",
    });
    expect(save.status).toBe(0);
    expect(`${save.stdout}${save.stderr}`).not.toContain(TOKEN);
    expect(JSON.parse(save.stdout)).toMatchObject({ saved: true, as: "acme/web", configured: false });
    expect(readStoredToken("acme-app", "sentry", { XDG_CONFIG_HOME: xdg })).toEqual({ kind: "ok", token: TOKEN });

    const remove = spawnSync(bun, [CLI, "remove", "sentry", "--project", "acme-app"], { env, cwd: xdg, encoding: "utf8" });
    expect(remove.status).toBe(0);
    expect(JSON.parse(remove.stdout)).toEqual({ removed: true });
  });
});
