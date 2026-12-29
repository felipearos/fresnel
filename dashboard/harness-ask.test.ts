/**
 * `createHarness`: the invocation one ask becomes, how its answer is read, and the reason given
 * for every way a command can fail. An adapter that asks through it needs none of this in its own
 * suite, which keeps only that adapter's argv and narrow. The executor is a recording one.
 */
import { describe, expect, it } from "vitest";

import { createHarness, RalphContractError, type HarnessCall, type HarnessPlace, type HarnessSurface } from "./cli-read";
import type { Env } from "./contracts";
import type { ExecResult, Executor } from "./executor";
import { createRecordingExecutor, type Answer } from "./recording-executor";

interface Sleep {
  asleep: boolean;
}

const narrowSleep = (value: unknown): Sleep => {
  const asleep = (value as { asleep?: unknown } | null)?.asleep;
  if (typeof asleep !== "boolean") throw new Error("printed an unexpected shape");
  return { asleep };
};

const surface = (overrides: Partial<HarnessSurface<Sleep>> = {}): HarnessSurface<Sleep> => ({
  script: "loop/project-sleep.ts",
  args: ["status", "--json"],
  timeoutMs: 1234,
  narrow: narrowSleep,
  ...overrides,
});

const AWAKE: ExecResult = { status: 0, stdout: '{"asleep":false}\n', stderr: "" };
const failed = (stderr: string, status: number | null = 1, stdout = ""): ExecResult => ({ status, stdout, stderr });

const ask = (answer: Answer, overrides: Partial<HarnessSurface<Sleep>> = {}) =>
  createHarness({ cliDir: "/h", bunPath: "/bin/bun", exec: createRecordingExecutor({ fallback: answer }).exec, env: {} })
    .at({ root: "/w" })
    .ask(surface(overrides));

/** The invocation one ask makes, with `{ A: "1" }` as the server's environment unless told otherwise. */
const invoked = async (
  place: HarnessPlace,
  options: { surface?: Partial<HarnessSurface<Sleep>>; call?: HarnessCall; env?: Env } = {},
) => {
  const rec = createRecordingExecutor({ fallback: AWAKE });
  const harness = createHarness({ cliDir: "/x/../h", bunPath: "/bin/bun", exec: rec.exec, env: options.env ?? { A: "1" } });
  await harness.at(place).ask(surface(options.surface), options.call);
  expect(rec.calls).toHaveLength(1);
  return rec.calls[0]!.invocation;
};

describe("the invocation", () => {
  const base = { command: "/bin/bun", args: ["/h/loop/project-sleep.ts", "status", "--json"], timeoutMs: 1234 };

  it.each<[string, HarnessPlace, string, Env]>([
    ["nothing", {}, "/h", {}],
    ["a root", { root: "/w/../p" }, "/p", { RALPH_STATE_ROOT: "/p" }],
    ["a config", { config: "/w/../p" }, "/h", { RALPH_PROJECT: "/p" }],
    ["an id", { id: "acme" }, "/h", { RALPH_PROJECT_ID: "acme" }],
    ["a folder", { folder: "/w/../f" }, "/f", {}],
    ["a folder and a root", { folder: "/f", root: "/p" }, "/f", { RALPH_STATE_ROOT: "/p" }],
    ["a journal", { journal: "/w/../j" }, "/h", { RALPH_JOURNAL_HOME: "/j" }],
    [
      "everything",
      { root: "/p", folder: "/f", config: "/c", id: "acme", journal: "/j" },
      "/f",
      { RALPH_STATE_ROOT: "/p", RALPH_PROJECT: "/c", RALPH_PROJECT_ID: "acme", RALPH_JOURNAL_HOME: "/j" },
    ],
  ])("for a place that names %s", async (_name, place, cwd, env) => {
    const invocation = await invoked(place);
    expect(invocation).toEqual({ ...base, cwd, env: { A: "1", ...env } });
    // toEqual ignores an undefined key, and a variable set to undefined is still one too many.
    expect(Object.keys(invocation.env).sort()).toEqual(["A", ...Object.keys(env)].sort());
    expect("input" in invocation).toBe(false);
  });

  it("appends the call's args and passes its input, an empty one too", async () => {
    expect(await invoked({}, { call: { args: ["--by", "me"], input: "secret" } })).toEqual({
      ...base,
      args: [...base.args, "--by", "me"],
      cwd: "/h",
      env: { A: "1" },
      input: "secret",
    });
    expect((await invoked({}, { call: { input: "" } })).input).toBe("");
  });

  it("removes the variables of `without`, and the place wins over it", async () => {
    const env = { A: "1", RALPH_PLUGINS: "x", RALPH_PROJECT: "/old", RALPH_STATE_ROOT: "/old" };
    const without = ["RALPH_PLUGINS", "RALPH_PROJECT", "RALPH_STATE_ROOT"];
    const invocation = await invoked({ root: "/p" }, { surface: { without }, env });
    expect(invocation).toEqual({ ...base, cwd: "/p", env: { A: "1", RALPH_STATE_ROOT: "/p" } });
    expect(Object.keys(invocation.env).sort()).toEqual(["A", "RALPH_STATE_ROOT"]);
    // The caller's environment is copied, not edited.
    expect(env.RALPH_PLUGINS).toBe("x");
  });

  it("adds the surface's own variables over the inherited ones, and the place wins over them", async () => {
    const invocation = await invoked({ id: "acme" }, { surface: { env: { WAIT: "20", RALPH_PROJECT_ID: "other" } }, env: { A: "1", WAIT: "900" } });
    expect(invocation).toEqual({ ...base, cwd: "/h", env: { A: "1", WAIT: "20", RALPH_PROJECT_ID: "acme" } });
  });
});

describe("an answer", () => {
  it("is the narrowed value", async () => {
    expect(await ask(AWAKE)).toEqual({ ok: true, value: { asleep: false }, status: 0 });
  });

  it("is read from a non-zero exit only when the surface answers on failure", async () => {
    const refusal = failed("project-sleep: refused", 3, '{"asleep":true}');
    expect(await ask(refusal, { answersOnFailure: true })).toEqual({ ok: true, value: { asleep: true }, status: 3 });
    expect(await ask(refusal)).toEqual({ ok: false, why: "refused", status: 3 });
  });

  it("says when its command was killed after printing it", async () => {
    const killed = failed("", null, '{"asleep":true}');
    expect(await ask(killed, { answersOnFailure: true })).toEqual({ ok: true, value: { asleep: true }, status: null });
  });

  it.each(["# Not JSON\n", '{"asleep":true}\n', ""])("of a text surface is narrowed from the raw stdout %j", async (stdout) => {
    const seen: unknown[] = [];
    const narrow = (value: unknown): Sleep => {
      seen.push(value);
      return { asleep: true };
    };
    const answer = await ask({ status: 0, stdout, stderr: "" }, { parse: "text", narrow });
    expect(answer).toEqual({ ok: true, value: { asleep: true }, status: 0 });
    expect(seen).toEqual([stdout]);
  });

  it.each(["", "not json", '{"other":1}'])("falls to the reason when a failure's stdout is %j", async (stdout) => {
    expect(await ask(failed("project-sleep: refused", 3, stdout), { answersOnFailure: true })).toEqual({
      ok: false,
      why: "refused",
      status: 3,
    });
  });

  it("that is not JSON is named without quoting it", async () => {
    const answer = await ask({ status: 0, stdout: "token-abc", stderr: "" });
    expect(answer).toEqual({ ok: false, why: "project-sleep.ts status answered something other than JSON", status: 0 });
    expect(JSON.stringify(answer)).not.toContain("token-abc");
  });

  it("of an unexpected shape ends the sentence with what the narrow threw", async () => {
    const odd: ExecResult = { status: 0, stdout: "{}", stderr: "" };
    const why = "project-sleep.ts status printed an unexpected shape";
    expect(await ask(odd)).toEqual({ ok: false, why, status: 0 });
    const narrow = (): Sleep => {
      throw new RalphContractError("sleep", "printed an unexpected shape");
    };
    expect(await ask(odd, { narrow })).toEqual({ ok: false, why, status: 0 });
  });
});

describe("the reason of a failure", () => {
  const CRASH = `progress
1 | console.error("progress"); const fs=require("fs"); fs.readFileSync("/nope")
                                                          ^
ENOENT: no such file or directory, open '/nope'
    path: "/nope",
 syscall: "open",
   errno: -2,
    code: "ENOENT"

      at <anonymous> (/tmp/a.ts:1:55)

Bun v1.4.5 (Linux x64)
`;

  it.each([
    ["the script's own line, without its name", "project-sleep: no such project\n", "no such project"],
    ["the script's own line before its usage", "project-sleep: unknown flag --x\nusage: project-sleep.ts status\n", "unknown flag --x"],
    ["the script's own line after progress", "reading\nproject-sleep: no such project\n", "no such project"],
    ["the last of the script's own lines", "project-sleep: reading\nproject-sleep: no such project\n", "no such project"],
    ["another line when nothing follows the name", "no such project\nproject-sleep: \n", "no such project"],
    ["the script's own line without the `Error: ` of a printed error", "project-sleep: Error: no such project\n", "no such project"],
    ["the script's own line with only one `Error: ` removed", "project-sleep: Error: Error: boom\n", "Error: boom"],
    ["the script's own earlier line when only `Error: ` follows the name", "project-sleep: refused\nproject-sleep: Error: \n", "refused"],
    ["another line when only `Error: ` follows the name", "no such project\nproject-sleep: Error: \n", "no such project"],
    ["the lines under the script's own heading", "project-sleep: Error: config.json is invalid:\n  - 'a' is missing\n  - 'b' is not a list\nusage: …\n", "config.json is invalid: 'a' is missing; 'b' is not a list"],
    ["a heading alone when only a stack trace is under it", "project-sleep: could not read:\n    at main (/a.js:1:1)\n", "could not read:"],
    ["the script's own line without what is under it when it is no heading", "project-sleep: refused\n  progress\n", "refused"],
    ["the last line after progress", "reading\n  no such project  \n\n", "no such project"],
    ["the message of a crash", CRASH, "ENOENT: no such file or directory, open '/nope'"],
    ["a thrown error's line as it is", "1 | throw x\n    ^\nerror: boom here\n      at /tmp/a.ts:1:7\n\nBun v1.4.5 (Linux x64)\n", "error: boom here"],
    ["the message above a Node.js version line", "Error: boom\n    at main (/a.js:1:1)\n\nNode.js v22.1.0\n", "Error: boom"],
    ["a sentence that starts with at", "at least one loop is needed\n", "at least one loop is needed"],
  ])("is %s", async (_name, stderr, why) => {
    expect(await ask(failed(stderr))).toEqual({ ok: false, why, status: 1 });
  });

  it("knows a script that names itself with its folder, before its usage", async () => {
    const stderr = "connectors/store: missing --project <id>\nusage: bun connectors/store.ts <test>\n";
    expect(await ask(failed(stderr, 64), { script: "connectors/store.ts", args: ["test"] })).toEqual({ ok: false, why: "missing --project <id>", status: 64 });
  });

  it("names the command and the status when stderr is empty", async () => {
    expect(await ask(failed("", 7))).toEqual({ ok: false, why: "project-sleep.ts status exited 7 without saying why", status: 7 });
    const flagsOnly = await ask(failed("\n", 7), { script: "connectors/connectors.ts", args: ["--json"] });
    expect(flagsOnly).toEqual({ ok: false, why: "connectors.ts exited 7 without saying why", status: 7 });
  });

  it("says a command that timed out did not finish", async () => {
    expect(await ask(failed("", null))).toEqual({ ok: false, why: "project-sleep.ts status did not finish", status: null });
  });

  // The real executor puts this line in stderr for a child that printed nothing.
  it.each<[number | null, string]>([
    [null, "project-sleep.ts status did not finish"],
    [7, "project-sleep.ts status exited 7 without saying why"],
  ])("does not take the executor's own `Command failed` line for one (status %j)", async (status, why) => {
    expect(await ask(failed("Command failed: /bin/bun /h/loop/project-sleep.ts status --json", status))).toEqual({ ok: false, why, status });
  });

  it("is the error of an executor that rejects or throws", async () => {
    const why = "spawn /bin/bun ENOENT";
    expect(await ask({ throw: new Error(why) })).toEqual({ ok: false, why, status: null });
    const throws: Executor = () => {
      throw new Error(why);
    };
    const harness = createHarness({ cliDir: "/h", bunPath: "/bin/bun", exec: throws, env: {} });
    expect(await harness.at({}).ask(surface())).toEqual({ ok: false, why, status: null });
  });
});
