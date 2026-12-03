// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { FIXTURE_VALUE, writeFakeDoppler } from "./doppler-fixture";
import { writeFakeOp } from "./onepassword-fixture";
import { defaultReadDeps, main, type ReadDeps } from "./read";
import type { StoredTokenReading } from "../connectors/store";
import { POSTHOG_TOKEN_ENV, SENTRY_TOKEN_ENV } from "../sentinel/credentials";

subprocessSuite("bun secrets/read.ts, with a fake doppler on PATH");

const BUN = execFileSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
const READ = join(import.meta.dirname, "read.ts");

/** The CLI run as bash runs it, with only the environment given here. */
const readSecret = (args: string[], env: Record<string, string>) =>
  spawnSync(BUN, [READ, ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env }, timeout: 25_000 });

const viaDoppler = (): Record<string, string> => ({
  PATH: `${writeFakeDoppler(scratchDir("ralph-read-doppler-"))}:${process.env.PATH ?? ""}`,
  RALPH_NAMED_SECRETS_RUNNER: "doppler",
  RALPH_SECRETS_PROJECT: "proj",
  RALPH_SECRETS_CONFIG: "prd",
});

describe("bun secrets/read.ts", () => {
  it("prints a Doppler value with no trailing newline, and nothing else anywhere", () => {
    const out = readSecret(["STORED"], viaDoppler());
    expect(out.status).toBe(0);
    expect(out.stdout).toBe(FIXTURE_VALUE);
    expect(out.stderr).not.toContain("tok_fixture");
  });

  it("exits 3 with nothing on stdout for an absent secret", () => {
    const out = readSecret(["NOT_THERE"], viaDoppler());
    expect(out.status).toBe(3);
    expect(out.stdout).toBe("");
  });

  it("exits 4 with the reason on one stderr line for an unread secret", () => {
    const out = readSecret(["LOCKED"], viaDoppler());
    expect(out.status).toBe(4);
    expect(out.stdout).toBe("");
    expect(out.stderr).toBe("Doppler Error: failed to unlock correct collection /org/freedesktop/secrets \n");
  });

  it("falls back to RALPH_SECRETS_RUNNER when the named-secrets runner is unset", () => {
    const { RALPH_NAMED_SECRETS_RUNNER: _unused, ...env } = viaDoppler();
    const out = readSecret(["STORED"], { ...env, RALPH_SECRETS_RUNNER: "doppler" });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe(FIXTURE_VALUE);
  });

  it("reads the environment when no runner is configured, never Doppler", () => {
    const env = { ...viaDoppler(), RALPH_NAMED_SECRETS_RUNNER: "", API_TOKEN: "tok_env" };
    expect(readSecret(["API_TOKEN"], env)).toMatchObject({ status: 0, stdout: "tok_env" });
    // STORED is only in the fake Doppler: an environment read must not find it.
    expect(readSecret(["STORED"], env)).toMatchObject({ status: 3, stdout: "" });
  });

  it("reads the file named by RALPH_SECRETS_FILE under the dotenv runner", () => {
    const file = join(scratchDir("ralph-read-dotenv-"), "secrets.env");
    writeFileSync(file, 'API_TOKEN="tok_file"\n');
    const env = { RALPH_NAMED_SECRETS_RUNNER: "dotenv", RALPH_SECRETS_FILE: file, API_TOKEN: "tok_env" };
    expect(readSecret(["API_TOKEN"], env)).toMatchObject({ status: 0, stdout: "tok_file" });
    expect(readSecret(["NOT_THERE"], env)).toMatchObject({ status: 3, stdout: "" });
  });

  it("reads the configured 1Password item through op under the 1password runner", () => {
    const env = {
      PATH: `${writeFakeOp(scratchDir("ralph-read-op-"))}:${process.env.PATH ?? ""}`,
      RALPH_NAMED_SECRETS_RUNNER: "1password",
      RALPH_SECRETS_VAULT: "acme-vault",
      RALPH_SECRETS_ITEM: "acme-item",
    };
    expect(readSecret(["STORED"], env)).toMatchObject({ status: 0, stdout: FIXTURE_VALUE });
    expect(readSecret(["NOT_THERE"], env)).toMatchObject({ status: 3, stdout: "" });
  });

  it("exits 2 on a usage error", () => {
    expect(readSecret([], {}).status).toBe(2);
    expect(readSecret(["A", "B"], {}).status).toBe(2);
  });
});

describe("the host connector store fallback (#160)", () => {
  const STORED_TOKEN = "tok_stored_on_host";

  /** `main` in-process, with a fake store that records who asked it. */
  const run = async (name: string, env: Record<string, string | undefined>, stored: StoredTokenReading) => {
    const asked: string[] = [];
    let stdout = "";
    let stderr = "";
    const deps: ReadDeps = {
      connectorFor: defaultReadDeps.connectorFor,
      projectId: async () => "acme-app",
      readStored: async (projectId, secret) => {
        asked.push(`${projectId}/${secret}`);
        return stored;
      },
    };
    const code = await main([name], env, { stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) }, deps);
    return { code, stdout, stderr, asked };
  };

  it("hands over the stored token when the manager has no entry", async () => {
    const out = await run(SENTRY_TOKEN_ENV, {}, { kind: "ok", token: STORED_TOKEN });
    expect(out).toMatchObject({ code: 0, stdout: STORED_TOKEN, stderr: "" });
    expect(out.asked).toEqual([`acme-app/${SENTRY_TOKEN_ENV}`]);
  });

  it("prints the manager's value over a stored token, never reading the store", async () => {
    const out = await run(SENTRY_TOKEN_ENV, { [SENTRY_TOKEN_ENV]: "tok_manager" }, { kind: "ok", token: STORED_TOKEN });
    expect(out).toMatchObject({ code: 0, stdout: "tok_manager" });
    expect(out.asked).toEqual([]);
  });

  it("keeps an unread manager unread, never reading the store", async () => {
    const env = { RALPH_NAMED_SECRETS_RUNNER: "dotenv", RALPH_SECRETS_FILE: join(scratchDir("ralph-read-missing-"), "gone.env") };
    const out = await run(SENTRY_TOKEN_ENV, env, { kind: "ok", token: STORED_TOKEN });
    expect(out.code).toBe(4);
    expect(out.stdout).toBe("");
    expect(out.asked).toEqual([]);
  });

  it("reads a refused stored token as absent, saying why on one stderr line without the token", async () => {
    const out = await run(SENTRY_TOKEN_ENV, {}, { kind: "invalid", why: "mode 644 lets other users read it; run chmod 600 /home/acme/x.json" });
    expect(out.code).toBe(3);
    expect(out.stdout).toBe("");
    expect(out.stderr).toMatch(/refused: mode 644/);
    expect(out.stderr.trim().split("\n")).toHaveLength(1);
    expect(out.stderr).not.toContain(STORED_TOKEN);
  });

  it("reads a store with nothing connected as absent", async () => {
    expect(await run(SENTRY_TOKEN_ENV, {}, { kind: "not-connected" })).toMatchObject({ code: 3, stdout: "", stderr: "" });
  });

  it("never asks the store for a name no Connector stands in for", async () => {
    const out = await run("ACME_UNRELATED_TOKEN", {}, { kind: "ok", token: STORED_TOKEN });
    expect(out).toMatchObject({ code: 3, stdout: "" });
    expect(out.asked).toEqual([]);
  });

  it("hands over the stored field each env name stands for, through the default deps (#162)", async () => {
    const xdg = scratchDir("ralph-read-store-fields-");
    const dir = join(xdg, "ralph", "connectors", "acme-app");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "buildkite.json"), JSON.stringify({ token: "tok_read", retryToken: "tok_retry" }), { mode: 0o600 });
    const env = { XDG_CONFIG_HOME: xdg, RALPH_PROJECT_ID: "acme-app" };
    const read = async (name: string) => {
      let stdout = "";
      const code = await main([name], env, { stdout: (text) => (stdout += text), stderr: () => {} });
      return { code, stdout };
    };
    expect(await read("RALPH_BUILDKITE_READ_TOKEN")).toEqual({ code: 0, stdout: "tok_read" });
    expect(await read("RALPH_BUILDKITE_RETRY_TOKEN")).toEqual({ code: 0, stdout: "tok_retry" });
    // A file without the optional retry token is not connected for that name: absent, not refused.
    writeFileSync(join(dir, "buildkite.json"), JSON.stringify({ token: "tok_read" }), { mode: 0o600 });
    expect(await read("RALPH_BUILDKITE_RETRY_TOKEN")).toEqual({ code: 3, stdout: "" });
  });

  it("reads a project id that cannot be found as absent, not a crash", async () => {
    let stdout = "";
    const code = await main([SENTRY_TOKEN_ENV], {}, { stdout: (text) => (stdout += text), stderr: () => {} }, {
      connectorFor: defaultReadDeps.connectorFor,
      projectId: async () => {
        throw new Error("RALPH_PROJECT_ID must be a project id");
      },
      readStored: async () => ({ kind: "ok", token: STORED_TOKEN }),
    });
    expect(code).toBe(3);
    expect(stdout).toBe("");
  });

  it("hands over a real 0600 stored file through the default deps, keyed on RALPH_PROJECT_ID", async () => {
    const xdg = scratchDir("ralph-read-store-");
    const dir = join(xdg, "ralph", "connectors", "acme-app");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "sentry.json"), JSON.stringify({ token: STORED_TOKEN }), { mode: 0o600 });
    let stdout = "";
    const env = { XDG_CONFIG_HOME: xdg, RALPH_PROJECT_ID: "acme-app" };
    const code = await main([SENTRY_TOKEN_ENV], env, { stdout: (text) => (stdout += text), stderr: () => {} });
    expect(code).toBe(0);
    expect(stdout).toBe(STORED_TOKEN);
    // Another project's store is not this one's.
    let other = "";
    expect(await main([SENTRY_TOKEN_ENV], { ...env, RALPH_PROJECT_ID: "acme-other" }, { stdout: (text) => (other += text), stderr: () => {} })).toBe(3);
    expect(other).toBe("");
  });

  it("hands over a stored PostHog key through the default deps (#163)", async () => {
    const xdg = scratchDir("ralph-read-store-");
    const dir = join(xdg, "ralph", "connectors", "acme-app");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "posthog.json"), JSON.stringify({ token: STORED_TOKEN }), { mode: 0o600 });
    let stdout = "";
    const code = await main([POSTHOG_TOKEN_ENV], { XDG_CONFIG_HOME: xdg, RALPH_PROJECT_ID: "acme-app" }, { stdout: (text) => (stdout += text), stderr: () => {} });
    expect(code).toBe(0);
    expect(stdout).toBe(STORED_TOKEN);
  });

  it("reads as absent when the store module cannot be loaded, as a harness copy without connectors/ does", async () => {
    let stdout = "";
    const code = await main([SENTRY_TOKEN_ENV], {}, { stdout: (text) => (stdout += text), stderr: () => {} }, {
      connectorFor: async () => {
        throw new Error("Cannot find module '../connectors/store'");
      },
      projectId: async () => "acme-app",
      readStored: async () => ({ kind: "ok", token: STORED_TOKEN }),
    });
    expect(code).toBe(3);
    expect(stdout).toBe("");
  });
});
