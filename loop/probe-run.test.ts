// @vitest-environment node
/**
 * A gate that cannot read its question must say why, in one safe line, and must
 * get its answer back whatever the child does with its signals and its pipes.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { failureReason, runProbe, usefulLine } from "./probe-run";

subprocessSuite("bash scripts that fail, hang and ignore signals");

// Joined here so no scanner reads the source as a leaked token.
const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
const PLENTY = 20_000;
/** A limit meant to be reached, after the script has set itself up on a loaded host. */
const REACHED = 5000;

let dir: string;
let pids: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "probe-run-"));
  pids = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const file of pids) {
    if (!existsSync(file)) continue;
    try {
      process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
    } catch {
      // Already gone, which is what most of these tests prove.
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

const bash = (script: string, options = { timeoutMs: PLENTY }) => runProbe("bash", ["-c", script], options);

/** A file a script writes a pid to, so that process is ended after the test. */
const pidFile = (name: string): string => {
  const file = join(dir, name);
  pids.push(file);
  return file;
};

const isGone = (file: string): boolean => {
  // Read outside the try: a script that never wrote its pid proves nothing.
  const pid = Number(readFileSync(file, "utf8"));
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe("runProbe", () => {
  it("returns stdout and no reason when the command succeeds", async () => {
    expect(await bash("echo héllo; echo noise >&2")).toEqual({ ok: true, stdout: "héllo\n", reason: null });
  });

  it("gives the stderr line that says why, past gh's trailing hint", async () => {
    const run = await bash(
      "echo partial; echo 'error connecting to api.github.com' >&2;" +
        " echo 'check your internet connection or https://githubstatus.com' >&2; exit 1",
    );
    expect(run).toEqual({ ok: false, stdout: "partial\n", reason: "error connecting to api.github.com" });
  });

  it("falls back to the status, then the signal, when stderr is blank", async () => {
    expect((await bash("echo >&2; exit 3")).reason).toBe("bash exited with status 3");
    expect((await bash("kill -KILL $$")).reason).toBe("bash was killed by SIGKILL");
  });

  it("reports a command that cannot be spawned", async () => {
    const run = await runProbe(join(dir, "no-such-tool"), [], { timeoutMs: PLENTY });
    expect(run.ok).toBe(false);
    expect(run.reason).toContain("ENOENT");
    // A NUL makes spawn throw instead of emitting an error.
    expect((await runProbe("bash", ["\0"], { timeoutMs: PLENTY })).ok).toBe(false);
  });

  it("names the command and the bound when it times out, and keeps what was read", async () => {
    const run = await runProbe("/bin/bash", ["-c", "echo partial; echo 'some warning' >&2; exec sleep 60"], {
      timeoutMs: REACHED,
      graceMs: PLENTY,
    });
    expect(run).toEqual({ ok: false, stdout: "partial\n", reason: "bash timed out after 5s" });
  });

  it("does not call a timed-out command answered because it exits 0 on SIGTERM", async () => {
    const run = await bash("trap 'exit 0' TERM; while :; do sleep 0.05; done", { timeoutMs: 500 });
    expect(run).toMatchObject({ ok: false, reason: "bash timed out after 500ms" });
  });

  it("kills a child that ignores SIGTERM", async () => {
    const child = pidFile("child");
    const started = Date.now();
    const run = await runProbe("bash", ["-c", `trap '' TERM; echo $$ > ${child}; while :; do sleep 0.05; done`], {
      timeoutMs: REACHED,
      graceMs: 200,
    });
    expect(run).toMatchObject({ ok: false, reason: "bash timed out after 5s" });
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(REACHED + 190);
    await vi.waitFor(() => expect(isGone(child)).toBe(true), PLENTY);
  });

  it("settles while a grandchild still holds the pipes", async () => {
    const grandchild = pidFile("grandchild");
    const run = await runProbe("bash", ["-c", `sleep 300 & echo $! > ${grandchild}; echo partial`], {
      timeoutMs: REACHED,
      graceMs: 100,
    });
    expect(run).toEqual({ ok: false, stdout: "partial\n", reason: "bash timed out after 5s" });
    expect(isGone(grandchild)).toBe(false);
  });

  it("stops a command that prints without end", async () => {
    const run = await runProbe("bash", ["-c", "exec yes"], { timeoutMs: PLENTY, graceMs: 200 });
    expect(run).toMatchObject({ ok: false, reason: "bash printed more than 32 MB" });
  });

  it("redacts a secret that spans lines before it picks one of them", async () => {
    // Each line is under the redactor's length floor, so only the whole value matches.
    vi.stubEnv("ACME_SECRET", "ab12\ncd34\nef56");
    const run = await bash(`printf 'bad key: %s\\n' "$ACME_SECRET" >&2; exit 1`);
    expect(run.reason).toBe("bad key: [redacted:env:ACME_SECRET]");
  });
});

describe("usefulLine", () => {
  it("skips colour, stack frames and Bun's version line", () => {
    const stderr = [
      "12 |   throw new Error()",
      "\x1b[31merror\x1b[0m: HTTP 502",
      "      at main (/repo/next.ts:10:5)",
      "      at async run (native:7:39)",
      "",
      "Bun v1.4.5 (Linux x64)",
    ].join("\n");
    expect(usefulLine(stderr)).toBe("error: HTTP 502");
  });

  it("skips each of gh's hints", () => {
    for (const hint of [
      "check your internet connection or https://githubstatus.com",
      "Try authenticating with:  gh auth login",
      "To get started with GitHub CLI, please run:  gh auth login",
      "Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.",
    ]) {
      expect(usefulLine(`the reason\n${hint}\n`)).toBe("the reason");
    }
  });

  it("returns the first line when every line is a hint, and null when all are blank", () => {
    const hint = "To get started with GitHub CLI, please run:  gh auth login";
    expect(usefulLine(`\n${hint}\nTry authenticating with: gh auth login`)).toContain("To get started");
    expect(usefulLine(" \n\x1b[0m\n")).toBeNull();
  });
});

describe("failureReason", () => {
  it("prints long, broken text as one bounded line that keeps both ends", () => {
    const reason = failureReason(`Command failed: gh\r\n\t${"--json x\n".repeat(200)}\x07HTTP 403: rate limited\n`);
    expect(reason).toMatch(/^Command failed: gh --json x .* … .*HTTP 403: rate limited$/);
    expect(reason.length).toBeLessThanOrEqual(240);
  });

  it("redacts a token, also one the cut would split", () => {
    expect(failureReason(`bad credentials ${TOKEN}`)).toBe("bad credentials [redacted:github-token]");
    // The head keeps 80 characters: start the token so the cut falls inside it.
    const reason = failureReason(`${"x".repeat(59)} ${TOKEN} ${"y ".repeat(300)}`);
    expect(reason).not.toContain("ghp_");
    expect(reason).toContain(" … ");
  });

  it("redacts a token that colour touches or splits", () => {
    const split = `${TOKEN.slice(0, 12)}\x1b[0m${TOKEN.slice(12)}`;
    for (const shown of [TOKEN, split]) {
      expect(failureReason(`bad \x1b[31m${shown}\x1b[0m end`)).toBe("bad [redacted:github-token] end");
    }
  });

  it("never prints the text when the redactor throws", () => {
    const reason = failureReason(`bad credentials ${TOKEN}`, () => {
      throw new Error("no patterns");
    });
    expect(reason).toBe("the reason could not be redacted");
  });
});
