/**
 * `gh` and `ghSync`, the one way to run `gh` (#1251): one table of fakes, both
 * forms. Then `ghText`, the same call as text or a throw, for the GitHub adapter
 * and what builds on it: what it rejects with is what the gates print, and
 * stdin is how the reviewer posts its review body.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { classifyRateLimit } from "../frontier/github-rate-limit";
import { boundedRun } from "../loop/bounded-run";
import { subprocessSuite } from "../test-support/test-timeouts";
import {
  CommandError,
  CommandStoppedError,
  gh,
  ghSync,
  ghText,
  stoppedMessage,
  type GhOptions,
  type GhRun,
} from "./command";

subprocessSuite("a fake gh and a fake git that ignore SIGTERM, and bun");

/** Long enough for a fake to set itself up on a loaded host. */
const REACHED = 5000;
const MB = 1024 * 1024;

const killAll = (pids: readonly number[]): void => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone, which is what most of these tests prove.
    }
  }
};

interface Case {
  name: string;
  args: string[];
  options?: GhOptions;
  /** The whole answer: `toEqual`, so nothing else may be in it. */
  expected: GhRun;
}

const failed = (reason: string, rest: Partial<GhRun> = {}): GhRun => ({ outcome: "failed", stdout: "", reason, throttle: null, ...rest });
const unknown = (reason: string): GhRun => ({
  outcome: "unknown",
  stdout: "",
  reason: `${reason}; if it was a write, it may have landed`,
  throttle: null,
});

const THROTTLED = "HTTP/2.0 403 Forbidden\nRetry-After: 42\n\n{\"message\":\"no\"}\n";
/** A GraphQL answer with errors is still a 200, and holds what reviewers wrote. */
const PARTIAL = 'HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 10\n\n{"data":{"body":"handle the rate limit exceeded case"}}\n';
const PRETTY = '{\n  "message": "API rate limit exceeded"\n}\n';

/** What the fake does for each first argument. */
const FAKE: Record<string, string> = {
  ok: "echo out; echo note >&2",
  fail: "printf partial; printf '\\nHTTP 502: bad gateway\\nmore\\n\\n' >&2; exit 1",
  silent: "exit 3",
  cat: "cat",
  unread: "exit 0",
  where: 'pwd -P; echo "$GREETING"',
  throttled: `printf '%s' '${THROTTLED}'; echo 'gh: You have exceeded a secondary rate limit (HTTP 403)' >&2; exit 1`,
  partial: `printf '%s' '${PARTIAL}'; echo 'gh: Something went wrong' >&2; exit 1`,
  "throttled-stdout": `printf '%s' '${PRETTY}'; exit 1`,
  flood: "exec yes 'API rate limit exceeded'",
  hang: "echo 'API rate limit exceeded'; echo 'API rate limit exceeded' >&2; exec sleep 300",
  stubborn: "trap '' TERM; echo 'API rate limit exceeded' >&2; while :; do sleep 0.05; done",
  // The call itself is over; only the child it left behind holds the output open.
  background: 'sleep 300 & echo $! >> "$PIDS"; echo out',
};

const QUICK: Case[] = [
  { name: "a success, with stdout alone", args: ["ok"], expected: { outcome: "ok", stdout: "out\n", reason: null, throttle: null } },
  { name: "a failure, with its reason and what it printed", args: ["fail"], expected: failed("HTTP 502: bad gateway\nmore", { stdout: "partial" }) },
  { name: "a failure that said nothing", args: ["silent"], expected: failed("exited with status 3") },
  { name: "input on stdin", args: ["cat"], options: { input: "the body" }, expected: { outcome: "ok", stdout: "the body", reason: null, throttle: null } },
  { name: "an empty stdin without input", args: ["cat"], expected: { outcome: "ok", stdout: "", reason: null, throttle: null } },
  { name: "input that gh never read", args: ["unread"], options: { input: "x".repeat(4 * MB) }, expected: { outcome: "ok", stdout: "", reason: null, throttle: null } },
  {
    name: "a throttle, with what the headers say",
    args: ["throttled"],
    expected: failed("gh: You have exceeded a secondary rate limit (HTTP 403)", {
      stdout: THROTTLED,
      throttle: { kind: "secondary", retryAfterSeconds: 42 },
    }),
  },
  {
    name: "a partial answer whose body speaks of a rate limit, which is no throttle",
    args: ["partial"],
    expected: failed("gh: Something went wrong", { stdout: PARTIAL }),
  },
  {
    name: "a throttle told only on stdout, still visible in the reason",
    args: ["throttled-stdout"],
    expected: failed('"message": "API rate limit exceeded"', { stdout: PRETTY, throttle: { kind: "unspecified", retryAfterSeconds: null } }),
  },
  {
    name: "output over the cap",
    args: ["flood", "list"],
    options: { maxBytes: MB, graceMs: 200 },
    expected: unknown("gh flood list failed: printed more than 1 MB"),
  },
];

const limits: GhOptions = { timeoutMs: REACHED, graceMs: 200 };
const HUNG: Case[] = [
  {
    name: "a call that never answers, whose body quotes a throttle",
    args: ["hang", "create", "--body", "API rate limit exceeded"],
    options: limits,
    expected: unknown("gh hang create failed: timed out after 5s"),
  },
  { name: "a gh that ignores SIGTERM", args: ["stubborn", "x"], options: limits, expected: unknown("gh stubborn x failed: timed out after 5s") },
  { name: "a child left holding the output open", args: ["background", "x"], options: limits, expected: unknown("gh background x failed: timed out after 5s") },
];

describe("gh and ghSync", () => {
  let dir = "";
  const pids = (): number[] => {
    const file = join(dir, "pids");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "gh-"));
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/usr/bin/env bash",
        `PIDS="${dir}/pids"`,
        // `exec` keeps the pid, so a fake that hangs can be found again.
        'case "$1" in hang|stubborn) echo $$ >> "$PIDS" ;; esac',
        'case "$1" in',
        ...Object.entries(FAKE).map(([arg, body]) => `  ${arg}) ${body} ;;`),
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(dir, "gh"), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    killAll(pids());
    rmSync(dir, { recursive: true, force: true });
  });

  const forms: [string, (args: string[], options?: GhOptions) => Promise<GhRun>][] = [
    ["gh", gh],
    ["ghSync", async (args, options) => ghSync(args, options)],
  ];

  describe.each(forms)("%s", (_form, call) => {
    it.each(QUICK)("answers $name", async ({ args, options, expected }) => {
      expect(await call(args, options)).toEqual(expected);
    });

    it("runs in the directory and environment it is given", async () => {
      const env = { PATH: process.env.PATH, GREETING: "hello" };
      expect((await call(["where"], { cwd: dir, env })).stdout).toBe(`${realpathSync(dir)}\nhello\n`);
    });

    it("answers a missing gh with why it could not start", async () => {
      const answer = await call(["ok"], { env: { PATH: join(dir, "nowhere") } });
      expect(answer).toEqual(failed(expect.stringContaining("ENOENT") as unknown as string));
    });
  });

  /** `ghSync` in a Bun process of its own, as a gate runs it: it blocks, so here the cases could not wait together. */
  const syncInBun = async ({ args, options }: Case): Promise<GhRun> => {
    const ran = await boundedRun("bun", [join(dir, "sync.ts"), JSON.stringify({ args, options })], { timeoutMs: 25_000 });
    expect(ran).toMatchObject({ stderr: "", end: { how: "exited", code: 0 } });
    return JSON.parse(ran.stdout) as GhRun;
  };

  // Every case waits out its limit, so both forms wait together.
  it("end the calls that never end, as unknown and never as a throttle", async () => {
    writeFileSync(
      join(dir, "sync.ts"),
      [
        `import { ghSync } from ${JSON.stringify(join(import.meta.dirname, "command.ts"))};`,
        'const { args, options } = JSON.parse(process.argv[2] ?? "");',
        "console.log(JSON.stringify(ghSync(args, options)));",
      ].join("\n"),
    );
    const started = Date.now();
    const [answers, syncAnswers] = await Promise.all([
      Promise.all(HUNG.map(({ args, options }) => gh(args, options))),
      Promise.all(HUNG.map(syncInBun)),
    ]);
    // Timers may fire a millisecond early against the wall clock.
    expect(Date.now() - started).toBeGreaterThanOrEqual(REACHED - 10);
    const expected = HUNG.map((hung) => hung.expected);
    expect(answers).toEqual(expected);
    expect(syncAnswers).toEqual(expected);
  });
});

/** The relative modules `file` loads when it runs: a type-only import is erased. */
function runtimeImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [
    ...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;"']*?\bfrom\s+["'](\.{1,2}\/[^"']+)["']/gm),
    ...source.matchAll(/^\s*import\s+["'](\.{1,2}\/[^"']+)["']/gm),
    ...source.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']/g),
  ].map((match) => `${resolve(dirname(file), match[1] ?? "").replace(/\.ts$/, "")}.ts`);
}

describe("what tracker/command.ts loads", () => {
  const reachable = (from: string): string[] => {
    const root = resolve(import.meta.dirname, "..");
    const seen = new Set<string>();
    const queue = runtimeImports(join(root, from));
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      queue.push(...runtimeImports(file));
    }
    return [...seen].map((file) => relative(root, file)).sort();
  };

  it("is the bounded run and the throttle classifier, so it cannot reach the frontier that imports it", () => {
    expect(reachable("tracker/command.ts")).toEqual(["frontier/github-rate-limit.ts", "loop/bounded-run.ts"]);
  });

  it("is found by a scan that does follow imports", () => {
    // A scan that stopped matching would find too little, here as well.
    expect(reachable("tracker/github.ts")).toEqual(expect.arrayContaining(["tracker/command.ts", "loop/bounded-run.ts"]));
  });
});

describe("ghText", () => {
  let dir = "";

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "gh-text-")));
    // `fail` opens stderr with a blank line, as gh does for some refusals.
    writeFileSync(
      join(dir, "gh"),
      [
        "#!/usr/bin/env bash",
        'case "$1" in',
        "  echo) cat ;;",
        "  where) pwd ;;",
        "  fail) printf partial; printf '\\nHTTP 502: bad gateway\\nmore detail\\n' >&2; exit 1 ;;",
        "  silent) exit 3 ;;",
        "  hang) echo 'API rate limit exceeded'; exec sleep 300 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    chmodSync(join(dir, "gh"), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const failureOf = async (call: Promise<string>): Promise<CommandError> => {
    const failure = await call.then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandError);
    return failure as CommandError;
  };

  it("runs where it is told, hands stdin over and resolves with stdout alone", async () => {
    await expect(ghText({ cwd: dir })(["where"])).resolves.toBe(`${dir}\n`);
    await expect(ghText({ input: "the review body" })(["echo"])).resolves.toBe("the review body");
    await expect(ghText()(["echo"])).resolves.toBe("");
  });

  it("names the first three args and gh's reason, keeping stdout", async () => {
    const failure = await failureOf(ghText()(["fail", "create", "--title", "t", "--body", "line one\nline two"]));
    expect(failure.message).toBe("gh fail create --title failed: HTTP 502: bad gateway\nmore detail");
    expect(failure.stdout).toBe("partial");
    expect(failure).not.toBeInstanceOf(CommandStoppedError);
    expect((await failureOf(ghText()(["silent"]))).message).toBe("gh silent failed: exited with status 3");
  });

  it("rejects as stopped, and never as a throttle, when the limit one call asked for ended it", async () => {
    const failure = await failureOf(ghText({ timeoutMs: 240_000 })(["hang", "create", "--body", "API rate limit exceeded"], { timeoutMs: REACHED, graceMs: 200 }));
    expect(failure).toBeInstanceOf(CommandStoppedError);
    expect(failure.message).toBe("gh hang create failed: timed out after 5s; if it was a write, it may have landed");
    expect(failure.stdout).toBe("");
    expect(classifyRateLimit(failure.message)).toBeNull();
  });

  it("words output over the cap the same way", () => {
    expect(stoppedMessage("gh", ["issue", "list", "--json", "body"], { how: "printed-too-much", maxBytes: 64 * MB })).toBe(
      "gh issue list failed: printed more than 64 MB; if it was a write, it may have landed",
    );
  });
});
