/**
 * The doctor's real `gh` runner against a fake `gh` on PATH: it always ends
 * (#1250), it never rejects, and a call it ended never reads as a throttle.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { classifyRateLimit, isRateLimited } from "../frontier/github-rate-limit";
import { MARKER_NAME } from "../projects/project-file";
import { subprocessSuite } from "../test-support/test-timeouts";
import { ghFailed, ghOk, ghUnknown } from "../test-support/gh-run";
import type { GhRun } from "../tracker/command";
import { failureText, ticketsGh, writeComment } from "./gh";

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

describe("ticketsGh", () => {
  it("resolves with stdout as gh printed it, and with the reason only on a failure", async () => {
    expect(await ticketsGh(["ok"])).toEqual(ghOk("out\n"));
    expect(await ticketsGh(["fail"])).toEqual(ghFailed("HTTP 502: bad gateway", "partial\n"));
  });

  it("ends a write that never answers, once, and not as a throttle", async () => {
    const started = Date.now();
    const ran = await ticketsGh(["issue", "create", "--body", "API rate limit exceeded"], {
      timeoutMs: REACHED,
      graceMs: 200,
    });
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(REACHED + 190);
    expect(ran).toEqual(ghUnknown("gh issue create failed: timed out after 5s; if it was a write, it may have landed"));
    expect(classifyRateLimit(failureText(ran))).toBeNull();

    const pids = readFileSync(join(dir, "starts"), "utf8").trim().split("\n");
    expect(pids).toHaveLength(1);
    await vi.waitFor(() => expect(() => process.kill(Number(pids[0]), 0)).toThrow(), 20_000);
  });

  it("runs nothing for a ticket while the project cannot be read, and says why", async () => {
    const root = join(dir, "broken");
    mkdirSync(join(root, ".git"), { recursive: true });
    writeFileSync(join(root, ".git", MARKER_NAME), "{");
    vi.stubEnv("RALPH_PROJECT", root);
    try {
      expect(await ticketsGh(["issue", "create"])).toEqual({
        outcome: "failed",
        stdout: "",
        reason: expect.stringContaining("not valid JSON"),
        throttle: null,
      });
    } finally {
      vi.stubEnv("RALPH_PROJECT", dir);
    }
  });

  it("resolves as failed, with the reason, when there is no gh", async () => {
    const path = process.env.PATH;
    process.env.PATH = join(dir, "nowhere");
    try {
      const ran = await ticketsGh(["ok"]);
      expect(ran).toEqual({ outcome: "failed", stdout: "", reason: expect.stringContaining("ENOENT"), throttle: null });
    } finally {
      process.env.PATH = path;
    }
  });
});

describe("writeComment", () => {
  const STOPPED: GhRun = ghUnknown("gh issue comment failed: timed out after 120s");
  const comments = (...rows: { body: string; createdAt: string }[]): GhRun => ghOk(JSON.stringify({ comments: rows }));
  const now = (): string => new Date().toISOString();

  /** A runner whose comment ends as `wrote` and whose look answers `look()`. */
  const runner = (look: () => GhRun, wrote: GhRun = STOPPED) => {
    const calls: string[][] = [];
    const gh = async (args: string[]): Promise<GhRun> => {
      calls.push(args);
      return args[1] === "comment" ? wrote : look();
    };
    return { gh, calls };
  };

  it.each(["issue", "pr"] as const)("takes a comment that timed out and landed on the %s for sent", async (target) => {
    const io = runner(() => comments({ body: "hello", createdAt: now() }));
    await writeComment(io, target, 7, "hello");
    expect(io.calls).toEqual([
      [target, "comment", "7", "--body", "hello"],
      [target, "view", "7", "--json", "comments"],
    ]);
  });

  it.each([
    ["it is not there", () => comments(), "did not find it"],
    [
      "only an older one says the same",
      () => comments({ body: "hello", createdAt: new Date(Date.now() - 3_600_000).toISOString() }),
      "did not find it",
    ],
    ["the look is throttled", (): GhRun => ghFailed("API rate limit exceeded"), "could not be read back"],
    ["the look is not JSON", (): GhRun => ghOk("API rate limit exceeded"), "could not be read back"],
    ["the look has no comments", (): GhRun => ghOk("{}"), "could not be read back"],
  ])("says so, not as a throttle, and does not send it again when %s", async (_name, look, words) => {
    const io = runner(look);
    const error: unknown = await writeComment(io, "issue", 7, "hello").catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(words);
    expect(isRateLimited(error)).toBe(false);
    expect(classifyRateLimit((error as Error).message)).toBeNull();
    expect(io.calls.map((args) => args[1])).toEqual(["comment", "view"]);
  });

  it("does not look when gh itself answered, and a throttle stays a throttle", async () => {
    const io = runner(() => comments(), ghFailed("API rate limit exceeded"));
    await expect(writeComment(io, "issue", 7, "hello")).rejects.toSatisfy(isRateLimited);
    expect(io.calls).toHaveLength(1);
  });
});
