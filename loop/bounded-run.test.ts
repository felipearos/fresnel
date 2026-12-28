// @vitest-environment node
/**
 * The run every bounded call sits on (#1250): how it ended is told apart, and
 * it ends. `probe-run.test.ts` covers the rest through `runProbe`.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { boundedRun, boundedRunSync, stoppedReason, type BoundedRunOptions } from "./bounded-run";

subprocessSuite("bash scripts that hang and ignore signals, and bun");

const PLENTY = 20_000;
/** A limit meant to be reached, after the script has set itself up on a loaded host. */
const REACHED = 5000;

let dir = "";
let grandchild = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "bounded-run-"));
  grandchild = join(dir, "grandchild");
});
afterAll(() => {
  try {
    if (existsSync(grandchild)) process.kill(Number(readFileSync(grandchild, "utf8")), "SIGKILL");
  } catch {
    // Already gone.
  }
  rmSync(dir, { recursive: true, force: true });
});

const bash = (script: string, options = {}) => boundedRun("bash", ["-c", script], { timeoutMs: PLENTY, ...options });

describe("boundedRun", () => {
  it.concurrent("returns both streams and how the command exited", async () => {
    const [failed, killed] = await Promise.all([bash("echo out; echo err >&2; exit 3"), bash("kill -KILL $$")]);
    expect(failed).toEqual({ stdout: "out\n", stderr: "err\n", end: { how: "exited", code: 3, signal: null } });
    expect(killed.end).toEqual({ how: "exited", code: null, signal: "SIGKILL" });
  });

  it.concurrent("says so when the command could not start, also when spawn throws", async () => {
    const missing = await boundedRun(join(dir, "no-such-tool"), [], { timeoutMs: PLENTY });
    expect(missing.end).toMatchObject({ how: "not-started", message: expect.stringContaining("ENOENT") });
    // A NUL makes spawn throw instead of emitting an error.
    expect((await boundedRun("bash", ["\0"], { timeoutMs: PLENTY })).end.how).toBe("not-started");
    expect(boundedRunSync("bash", ["\0"], { timeoutMs: PLENTY })).toMatchObject({ stdout: "", stderr: "", end: { how: "not-started" } });
    expect(boundedRunSync(join(dir, "no-such-tool"), [], { timeoutMs: PLENTY })).toEqual({
      stdout: "",
      stderr: "",
      end: { how: "not-started", message: expect.stringContaining("ENOENT") },
    });
  });

  it.concurrent("says so when the host is out of file descriptors, and raises nothing", async () => {
    const script = join(dir, "no-descriptors.ts");
    writeFileSync(
      script,
      [
        'import { openSync } from "node:fs";',
        `import { boundedRun } from ${JSON.stringify(join(import.meta.dirname, "bounded-run.ts"))};`,
        'try { for (;;) openSync("/dev/null", "r"); } catch {}',
        'const { end } = await boundedRun("true", [], { timeoutMs: 20_000 });',
        "console.log(JSON.stringify(end));",
      ].join("\n"),
    );
    // Bun, as the gates run: an uncaught exception would end it with status 1.
    const run = await bash(`ulimit -n 64; exec bun ${script}`);
    expect(run).toMatchObject({ stderr: "", end: { how: "exited", code: 0 } });
    expect(JSON.parse(run.stdout)).toMatchObject({ how: "not-started", message: expect.stringContaining("EMFILE") });
  });

  it.concurrent("calls a command that exits 0 on our SIGTERM timed out", async () => {
    const run = await bash("trap 'echo trapped; exit 0' TERM; while :; do sleep 0.05; done", {
      timeoutMs: REACHED,
      graceMs: PLENTY,
    });
    expect(run).toEqual({ stdout: "trapped\n", stderr: "", end: { how: "timed-out", timeoutMs: REACHED } });
  });

  it.concurrent("settles while a grandchild still holds the pipes", async () => {
    const run = await bash(`sleep 300 & echo $! > ${grandchild}; echo partial`, { timeoutMs: REACHED, graceMs: 100 });
    expect(run).toMatchObject({ stdout: "partial\n", end: { how: "timed-out" } });
    // Signal 0 throws when the process is gone: it was alive and holding the pipes.
    expect(process.kill(Number(readFileSync(grandchild, "utf8")), 0)).toBe(true);
  });

  it.concurrent("stops a command that prints more than the cap on either stream", async () => {
    const maxBytes = 1024 * 1024;
    const runs = await Promise.all([bash("exec yes", { maxBytes }), bash("exec yes >&2", { maxBytes })]);
    for (const { stdout, stderr, end } of runs) {
      expect(end).toEqual({ how: "printed-too-much", maxBytes });
      expect(Buffer.byteLength(stdout + stderr)).toBeLessThanOrEqual(maxBytes);
    }
  });
});

/** More than a pipe holds, so a child that does not read it leaves the write unfinished. */
const UNREAD = "x".repeat(4 * 1024 * 1024);

describe.each([
  ["boundedRun", boundedRun],
  ["boundedRunSync", async (...args: Parameters<typeof boundedRunSync>) => boundedRunSync(...args)],
])("%s", (_name, runIt) => {
  const script = (text: string, options: Partial<BoundedRunOptions> = {}) =>
    runIt("bash", ["-c", text], { timeoutMs: PLENTY, ...options });

  it("runs in the directory and environment it is given, with its input on stdin", async () => {
    const env = { PATH: process.env.PATH, GREETING: "hello" };
    const ran = await script('pwd -P; echo "$GREETING"; cat', { cwd: dir, env, input: "from stdin" });
    expect(ran.stdout).toBe(`${realpathSync(dir)}\nhello\nfrom stdin`);
    // No input is an empty stdin, not the terminal's or a pipe nobody closes.
    expect((await script("cat; echo done")).stdout).toBe("done\n");
  });

  it("takes the exit of a child that never read its input as its answer", async () => {
    expect((await script("exit 0", { input: UNREAD })).end).toEqual({ how: "exited", code: 0, signal: null });
    expect((await script("exit 3", { input: UNREAD })).end).toEqual({ how: "exited", code: 3, signal: null });
    expect((await script("kill -KILL $$", { input: UNREAD })).end).toEqual({ how: "exited", code: null, signal: "SIGKILL" });
  });
});

it("raises nothing under Bun, which the gates run on, when a child does not read its input", async () => {
  const file = join(dir, "unread-input.ts");
  writeFileSync(
    file,
    [
      `import { boundedRun, boundedRunSync } from ${JSON.stringify(join(import.meta.dirname, "bounded-run.ts"))};`,
      'const options = { timeoutMs: 20_000, input: "x".repeat(4 * 1024 * 1024) };',
      'const ends = [(await boundedRun("true", [], options)).end, boundedRunSync("true", [], options).end];',
      "console.log(JSON.stringify(ends));",
    ].join("\n"),
  );
  const ran = await boundedRun("bun", [file], { timeoutMs: PLENTY });
  expect(ran).toMatchObject({ stderr: "", end: { how: "exited", code: 0 } });
  const exited = { how: "exited", code: 0, signal: null };
  expect(JSON.parse(ran.stdout)).toEqual([exited, exited]);
});

describe("stoppedReason", () => {
  it("names the limit that was reached", () => {
    expect(stoppedReason({ how: "timed-out", timeoutMs: 120_000 })).toBe("timed out after 120s");
    expect(stoppedReason({ how: "timed-out", timeoutMs: 500 })).toBe("timed out after 500ms");
    expect(stoppedReason({ how: "printed-too-much", maxBytes: 32 * 1024 * 1024 })).toBe("printed more than 32 MB");
  });
});
