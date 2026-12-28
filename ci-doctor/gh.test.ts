/**
 * The doctor's real `gh` runner against a fake `gh` on PATH: it always ends
 * (#1250), it never rejects, and a call it ended never reads as a throttle.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { subprocessSuite } from "../test-support/test-timeouts";
import { ghRunner } from "./gh";

subprocessSuite("a fake gh that ignores SIGTERM");

/** Long enough for the fake to set its trap on a loaded host. */
const REACHED = 5000;

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "doctor-gh-"));
  writeFileSync(
    join(dir, "gh"),
    [
      "#!/usr/bin/env bash",
      'case "$1" in',
      "  ok) echo out; echo note >&2; exit 0 ;;",
      "  fail) echo partial; printf '\\nHTTP 502: bad gateway\\n' >&2; exit 1 ;;",
      "esac",
      "trap '' TERM",
      `echo $$ >> "${dir}/starts"`,
      "echo 'API rate limit exceeded'; echo 'API rate limit exceeded' >&2",
      "while :; do sleep 0.05; done",
      "",
    ].join("\n"),
  );
  chmodSync(join(dir, "gh"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
  // A project of its own with no config, so `gh issue` goes out as it came.
  vi.stubEnv("RALPH_PROJECT", dir);
});

afterAll(() => {
  vi.unstubAllEnvs();
  const starts = join(dir, "starts");
  for (const pid of existsSync(starts) ? readFileSync(starts, "utf8").trim().split("\n") : []) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // Already gone, which is what the test proves.
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("ghRunner", () => {
  it("resolves with stdout as gh printed it, and with the reason only on a failure", async () => {
    expect(await ghRunner(["ok"])).toEqual({ ok: true, stdout: "out\n", stderr: "" });
    expect(await ghRunner(["fail"])).toEqual({ ok: false, stdout: "partial\n", stderr: "HTTP 502: bad gateway" });
  });

  it("ends a write that never answers, once, and not as a throttle", async () => {
    const started = Date.now();
    const ran = await ghRunner(["issue", "create", "--body", "API rate limit exceeded"], {
      timeoutMs: REACHED,
      graceMs: 200,
    });
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(REACHED + 190);
    expect(ran).toEqual({
      ok: false,
      stdout: "",
      stderr: "gh issue create failed: timed out after 5s; if it was a write, it may have landed",
      unknown: true,
    });
    expect(classifyRateLimit(`${ran.stderr}\n${ran.stdout}`)).toBeNull();

    const pids = readFileSync(join(dir, "starts"), "utf8").trim().split("\n");
    expect(pids).toHaveLength(1);
    await vi.waitFor(() => expect(() => process.kill(Number(pids[0]), 0)).toThrow(), 20_000);
  });

  it("resolves as failed, with the reason, when there is no gh", async () => {
    const path = process.env.PATH;
    process.env.PATH = join(dir, "nowhere");
    try {
      const ran = await ghRunner(["ok"]);
      expect(ran).toEqual({ ok: false, stdout: "", stderr: expect.stringContaining("ENOENT") });
      expect(ran).not.toHaveProperty("unknown");
    } finally {
      process.env.PATH = path;
    }
  });
});
