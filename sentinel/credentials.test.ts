// @vitest-environment node
/**
 * The sentinel's token checker (felipearos/ralph#681): a read-only token is
 * usable, a write-scoped or invalid one is refused, an outage is neither (exit
 * 75, #653), and no message — which lands in the loop's log — ever
 * carries the token.
 */
import { describe, expect, it } from "vitest";

import type { SentinelRules } from "../loop/project-config";
import { seedOf } from "../reporter/contract";
import { posthogEmulator } from "../reporter/posthog-emulator";
import { sentryEmulator } from "../reporter/sentry-emulator";
import { checkToken, POSTHOG_API_ENV, POSTHOG_TOKEN_ENV, SENTRY_TOKEN_ENV } from "./credentials";

const TOKEN = "sntrys_secret_token_value";

const RULES: SentinelRules = {
  reporter: { kind: "sentry", org: "acme", project: "web", host: null, environment: null },
  enabled: true,
  lookbackHours: 24,
  minEvents: 10,
  minUsers: 3,
  maxPerDay: 5,
  mode: "observe",
  language: "en",
};

const env = { [SENTRY_TOKEN_ENV]: ` ${TOKEN} ` };

describe("sentinel/credentials --check-token sentry", () => {
  it("proves a read-only token on the configured project", async () => {
    const seen: string[] = [];
    const result = await checkToken("sentry", { env, rules: RULES, fetcher: sentryEmulator(seedOf([]), seen) });
    expect(result.code).toBe(0);
    expect(result.message).toContain("Sentry token ok, reads acme/web");
    expect(seen.length).toBeGreaterThan(0);
    expect(result.message).not.toContain(TOKEN);
  });

  it("refuses a token that can write, naming the scope", async () => {
    const seed = seedOf([], { scopes: ["project:read", "event:read", "project:write"] });
    const result = await checkToken("sentry", { env, rules: RULES, fetcher: sentryEmulator(seed) });
    expect(result.code).toBe(1);
    expect(result.message).toContain("project:write");
    expect(result.message).not.toContain(TOKEN);
  });

  it("refuses an invalid token", async () => {
    const result = await checkToken("sentry", { env, rules: RULES, fetcher: sentryEmulator(seedOf([], { tokenValid: false })) });
    expect(result.code).toBe(1);
    expect(result.message).not.toContain(TOKEN);
  });

  it("neither passes nor refuses the token on an outage (#653)", async () => {
    const result = await checkToken("sentry", { env, rules: RULES, fetcher: sentryEmulator({ ...seedOf([]), outage: "no network" }) });
    expect(result.code).toBe(75);
    expect(result.message).toContain("unproved");
    expect(result.message).not.toContain(TOKEN);
  });

  it("refuses with no token, and with no sentinel block", async () => {
    const fetcher = sentryEmulator(seedOf([]));
    const none = await checkToken("sentry", { env: {}, rules: RULES, fetcher });
    expect(none).toEqual({ code: 1, message: `sentinel-credentials: no ${SENTRY_TOKEN_ENV} in the environment` });
    const block = await checkToken("sentry", { env, rules: null, fetcher });
    expect(block.code).toBe(1);
    expect(block.message).toContain("no 'sentinel' block");
  });
});

const POSTHOG_RULES: SentinelRules = { ...RULES, reporter: { kind: "posthog", org: "", project: "4242", host: null, environment: null } };

describe("sentinel/credentials --check-token posthog (#163)", () => {
  const posthogEnv = { [POSTHOG_TOKEN_ENV]: ` ${TOKEN} ` };

  it("proves a read-only key on the configured project, at the host the override names", async () => {
    const seen: string[] = [];
    const result = await checkToken("posthog", {
      env: { ...posthogEnv, [POSTHOG_API_ENV]: "http://127.0.0.1:9" },
      rules: POSTHOG_RULES,
      fetcher: posthogEmulator(seedOf([]), seen),
    });
    expect(result.code).toBe(0);
    expect(result.message).toContain("PostHog token ok, reads project 4242");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((url) => url.startsWith("http://127.0.0.1:9/"))).toBe(true);
    expect(result.message).not.toContain(TOKEN);
  });

  it("reads the configured host when nothing overrides it", async () => {
    const seen: string[] = [];
    const rules = { ...POSTHOG_RULES, reporter: { ...POSTHOG_RULES.reporter, host: "https://eu.posthog.com" } };
    const result = await checkToken("posthog", { env: posthogEnv, rules, fetcher: posthogEmulator(seedOf([]), seen) });
    expect(result.code).toBe(0);
    expect(seen.every((url) => url.startsWith("https://eu.posthog.com/"))).toBe(true);
  });

  it("refuses a key that can write, naming the scope and the read scopes to store", async () => {
    const seed = seedOf([], { scopes: ["error_tracking:read", "query:read", "project:write"] });
    const result = await checkToken("posthog", { env: posthogEnv, rules: POSTHOG_RULES, fetcher: posthogEmulator(seed) });
    expect(result.code).toBe(1);
    expect(result.message).toContain("PostHog refused");
    expect(result.message).toContain("project 4242");
    expect(result.message).toContain("project:write");
    expect(result.message).toContain("error_tracking:read, query:read, project:read");
    expect(result.message).not.toContain(TOKEN);
  });

  it("neither passes nor refuses the key on an outage (#653)", async () => {
    const fetcher = posthogEmulator({ ...seedOf([]), outage: "no network" });
    const result = await checkToken("posthog", { env: posthogEnv, rules: POSTHOG_RULES, fetcher });
    expect(result.code).toBe(75);
    expect(result.message).toContain("PostHog could not be reached");
    expect(result.message).toContain("unproved");
    expect(result.message).not.toContain(TOKEN);
  });

  it("refuses a token of a kind the sentinel does not read, either way round", async () => {
    const seen: string[] = [];
    const sentryOnPostHog = await checkToken("sentry", { env, rules: POSTHOG_RULES, fetcher: sentryEmulator(seedOf([]), seen) });
    expect(sentryOnPostHog.code).toBe(1);
    expect(sentryOnPostHog.message).toContain("the sentinel reads PostHog, not Sentry");
    const posthogOnSentry = await checkToken("posthog", { env: posthogEnv, rules: RULES, fetcher: posthogEmulator(seedOf([]), seen) });
    expect(posthogOnSentry.code).toBe(1);
    expect(posthogOnSentry.message).toContain("the sentinel reads Sentry, not PostHog");
    // Refused before any call: a stray token is never sent to a reporter.
    expect(seen).toEqual([]);
  });

  it("refuses with no PostHog token, even beside a Sentry one", async () => {
    const result = await checkToken("posthog", { env, rules: POSTHOG_RULES, fetcher: posthogEmulator(seedOf([])) });
    expect(result).toEqual({ code: 1, message: `sentinel-credentials: no ${POSTHOG_TOKEN_ENV} in the environment` });
  });
});

describe("an answer about the service, not the token (#653)", () => {
  it.each([
    ["sentry", { [SENTRY_TOKEN_ENV]: TOKEN }, RULES],
    ["posthog", { [POSTHOG_TOKEN_ENV]: TOKEN }, POSTHOG_RULES],
  ] as const)("exits 75 on a %s 5xx or 429, and 1 on a 401", async (kind, tokenEnv, rules) => {
    const code = async (status: number) =>
      (await checkToken(kind, { env: tokenEnv, rules, fetcher: async () => new Response("{}", { status }) })).code;
    expect(await code(503)).toBe(75);
    expect(await code(429)).toBe(75);
    expect(await code(401)).toBe(1);
    // An answer that is no outage proves nothing by being asked again.
    expect(await code(410)).toBe(1);
    const masked = { env: { [Object.keys(tokenEnv)[0]!]: "abc••••" }, rules, fetcher: async () => { throw new Error("never asked"); } };
    expect(await checkToken(kind, masked)).toMatchObject({ code: 1, message: expect.stringContaining("store it again") });
  });
});
