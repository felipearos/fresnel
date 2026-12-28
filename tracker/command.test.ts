/**
 * `run`, the runner of the GitHub adapter and the frontier, always ends (#1250),
 * and a call it ended never reads as a throttle. And the one bounded `gh` the
 * verifier's, the sentinel's and the reviewer's gates share (#314), run against
 * a fake `gh` on PATH: what it rejects with is what those gates print, and
 * stdin is how the reviewer posts its review body.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { subprocessSuite } from "../test-support/test-timeouts";
import { boundedGh, boundedTrackerGh, CommandError, CommandStoppedError, run, stoppedMessage } from "./command";

subprocessSuite("a fake gh and a fake git that ignore SIGTERM");

describe("boundedGh", () => {
  let dir = "";
  let path = "";

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "bounded-gh-"));
    // Echoes stdin on `echo`; on `fail`, prints partial stdout and a stderr
    // that opens with a blank line, then exits 1.
    writeFileSync(
      join(dir, "gh"),
      ["#!/usr/bin/env bash", 'if [ "$1" = echo ]; then cat; exit 0; fi', 'printf "partial"', 'printf "\\nHTTP 502: bad gateway\\nmore detail\\n" >&2', "exit 1", ""].join("\n"),
    );
    chmodSync(join(dir, "gh"), 0o755);
    path = process.env.PATH ?? "";
    process.env.PATH = `${dir}:${path}`;
  });

  afterAll(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });

  it("hands stdin to gh and resolves with its stdout", async () => {
    await expect(boundedGh(dir)(["echo"], "the review body")).resolves.toBe("the review body");
  });

  it("takes a tracker's limit as a limit, never as stdin", async () => {
    await expect(boundedTrackerGh(dir)(["echo"], { timeoutMs: 20_000 })).resolves.toBe("");
    await expect(boundedTrackerGh(dir)(["echo"])).resolves.toBe("");
  });

  it("names the first three args and gh's first non-blank stderr line, keeping stdout", async () => {
    const failure = await boundedGh(dir)(["fail", "create", "--title", "t", "--body", "line one\nline two"]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandError);
    expect((failure as CommandError).message).toBe("gh fail create --title failed: HTTP 502: bad gateway");
    expect((failure as CommandError).stdout).toBe("partial");
  });
});

describe("run", () => {
  /** Long enough for a fake to set its trap on a loaded host. */
  const REACHED = 5000;
  let dir = "";

  const pidsOf = (bin: string): number[] => {
    const file = join(dir, `${bin}.starts`);
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "run-"));
    for (const bin of ["gh", "git"]) {
      writeFileSync(
        join(dir, bin),
        [
          "#!/usr/bin/env bash",
          'case "$1" in',
          "  ok) echo out; echo note >&2; exit 0 ;;",
          "  fail) printf partial; echo 'HTTP 502: bad gateway' >&2; exit 1 ;;",
          "  silent) exit 3 ;;",
          "esac",
          "trap '' TERM",
          `echo $$ >> "${dir}/${bin}.starts"`,
          "echo 'API rate limit exceeded'; echo 'API rate limit exceeded' >&2",
          "while :; do sleep 0.05; done",
          "",
        ].join("\n"),
      );
      chmodSync(join(dir, bin), 0o755);
    }
    vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    for (const pid of [...pidsOf("gh"), ...pidsOf("git")]) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone, which is what the test proves.
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const failureOf = async (call: Promise<string>): Promise<CommandError> => {
    const failure = await call.then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandError);
    return failure as CommandError;
  };

  it("resolves with stdout alone", async () => {
    await expect(run("gh", ["ok"])).resolves.toBe("out\n");
  });

  it("names the whole command and its stderr when it fails, keeping stdout", async () => {
    const failure = await failureOf(run("gh", ["fail", "list", "--state", "open"]));
    expect(failure.message).toBe("gh fail list --state open failed: HTTP 502: bad gateway\n");
    expect(failure.stdout).toBe("partial");
    expect((await failureOf(run("gh", ["silent"]))).message).toBe("gh silent failed: exited with status 3");
  });

  it("rejects, and does not throw, when there is no such binary", async () => {
    const call = run(join(dir, "no-such-tool"), ["ok"]);
    expect((await failureOf(call)).message).toContain("ENOENT");
  });

  // The two wait out their limit together, so the file stays quick.
  it("ends a gh write and a git call that never answer, once each, and not as a throttle", async () => {
    const limits = { timeoutMs: REACHED, graceMs: 200 };
    const started = Date.now();
    const [write, fetch] = await Promise.all([
      failureOf(run("gh", ["issue", "create", "--body", "API rate limit exceeded"], limits)),
      failureOf(run("git", ["fetch", "origin", "main"], limits)),
    ]);
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(REACHED + 190);
    expect(write.message).toBe("gh issue create failed: timed out after 5s; if it was a write, it may have landed");
    expect(fetch.message).toBe("git fetch origin failed: timed out after 5s; if it was a write, it may have landed");
    for (const failure of [write, fetch]) {
      expect(failure).toBeInstanceOf(CommandStoppedError);
      expect(failure.stdout).toBe("");
      expect(classifyRateLimit(failure.message)).toBeNull();
    }
    for (const bin of ["gh", "git"]) {
      const pids = pidsOf(bin);
      expect(pids).toHaveLength(1);
      await vi.waitFor(() => expect(() => process.kill(pids[0]!, 0)).toThrow(), 20_000);
    }
  });

  it("words output over the cap the same way", () => {
    expect(stoppedMessage("gh", ["issue", "list", "--json", "body"], { how: "printed-too-much", maxBytes: 32 * 1024 * 1024 })).toBe(
      "gh issue list failed: printed more than 32 MB; if it was a write, it may have landed",
    );
  });
});
