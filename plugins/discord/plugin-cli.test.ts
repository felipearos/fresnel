/**
 * The Discord plugin as the plugin host runs it: `plugin.ts <hook>` with the
 * payload on stdin and one JSON line out. The function-level suite beside it
 * calls the exports; this one pins the executable's own stdin, dispatch and
 * stdout contract. No hook here reaches the network: `notify` stops before a
 * post when nothing is stored, or when the alert's kind is not posted.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { writeStored } from "../../connectors/store";
import { subprocessSuite } from "../../test-support/test-timeouts";

subprocessSuite("bun plugins/discord/plugin.ts");

const PLUGIN = join(__dirname, "plugin.ts");
const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || "bun";
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/planted_webhook_secret_0123456789";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project root and a connector store, with or without a stored Discord record. */
function setup(stored: Record<string, unknown> | null) {
  const dir = mkdtempSync(join(tmpdir(), "discord-cli-"));
  scratch.push(dir);
  const root = join(dir, "project");
  mkdirSync(root);
  const env: Record<string, string> = {
    XDG_CONFIG_HOME: join(dir, "xdg"),
    RALPH_PROJECT_ID: "acme-pwa",
    RALPH_LOOP_NAME: "ralph",
    RALPH_STATE_ROOT: root,
  };
  if (stored !== null) writeStored("acme-pwa", "discord", stored, env);
  return { root, env };
}

function run(hook: string, stdin: unknown, setupEnv: Record<string, string>, cwd: string) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Nothing from this host's own secrets or plugins may steer the run.
    if (value !== undefined && !key.startsWith("RALPH_") && !key.startsWith("DOPPLER_")) env[key] = value;
  }
  return spawnSync(BUN, [PLUGIN, hook], {
    encoding: "utf8",
    cwd,
    env: { ...env, ...setupEnv },
    input: stdin === null ? "" : JSON.stringify(stdin),
    timeout: 30_000,
  });
}

describe("the Discord plugin's executable", () => {
  it("prints its panel line for `status`, without reading stdin", () => {
    const { root, env } = setup({ token: WEBHOOK, kinds: ["pr-opened", "gate-failure"] });
    const out = run("status", null, env, root);
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe("discord: posting pr-opened, gate-failure");
    expect(out.stdout).not.toContain(WEBHOOK);
  });

  it("answers ok as one JSON line for `on-event` and `inbox`", () => {
    const { root, env } = setup(null);
    for (const hook of ["on-event", "inbox"]) {
      const out = run(hook, { event: { kind: "iteration-start" } }, env, root);
      expect(out.status).toBe(0);
      expect(out.stdout.trim().split("\n")).toEqual([JSON.stringify({ ok: true })]);
    }
  });

  it("answers `notify` with no stored settings as a refusal, and an unposted kind as ok, posting nothing", () => {
    const empty = setup(null);
    const missing = run("notify", { alert: { kind: "pr-opened", subject: "PR opened", body: "https://example.test/pr" } }, empty.env, empty.root);
    expect(missing.status).toBe(0);
    const answer = JSON.parse(missing.stdout.trim()) as { ok: boolean; why?: string };
    expect(answer.ok).toBe(false);
    expect(answer.why).toMatch(/discord/i);

    const stored = setup({ token: WEBHOOK, kinds: ["pr-opened"] });
    const skipped = run("notify", { alert: { kind: "gate-failure", subject: "CI failed" } }, stored.env, stored.root);
    expect(skipped.status).toBe(0);
    expect(JSON.parse(skipped.stdout.trim())).toEqual({ ok: true });
  });

  it("answers an unknown hook, and unreadable stdin, as a refusal rather than a crash", () => {
    const { root, env } = setup(null);
    const unknown = run("bogus", {}, env, root);
    expect(JSON.parse(unknown.stdout.trim())).toEqual({ ok: false, why: "unknown hook 'bogus'" });

    const garbled = spawnSync(BUN, [PLUGIN, "notify"], { encoding: "utf8", cwd: root, env: { ...process.env, ...env }, input: "not json", timeout: 30_000 });
    expect(JSON.parse(garbled.stdout.trim()).ok).toBe(false);
  });
});
