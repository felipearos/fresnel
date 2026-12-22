// @vitest-environment node
/**
 * The Claude stream is the public seam: JSONL in, four deliberately separate
 * outputs out. The human transcript may contain everything the model thought;
 * the final channel may contain only what the loop is allowed to classify.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ESCAPED_VALUES, SECRET_SAMPLES } from "../test-support/secret-samples";
import { subprocessSuite } from "../test-support/test-timeouts";
import { loadSignalConfig } from "./runner-failure";

subprocessSuite("runs stream-render.py under python3");

const ROOT = dirname(__dirname);
const RENDERER = join(dirname(__dirname), "runners/stream-render.py");
const scratch: string[] = [];

afterEach(() =>
  scratch
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);

const assistant = (
  content: unknown[],
  timestamp = "2026-08-27T12:00:00.000Z",
): string =>
  JSON.stringify({ type: "assistant", message: { content }, timestamp });

const user = (content: unknown[]): string =>
  JSON.stringify({ type: "user", message: { content } });

const result = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    result: "Finished safely.\n<ralph>DONE</ralph>",
    permission_denials: [
      {
        tool_name: "Bash",
        tool_use_id: "toolu_denied",
        tool_input: {
          command:
            'curl -H "Authorization: Bearer abcdefghijklmnop" example.test',
        },
      },
    ],
    usage: {
      input_tokens: 11,
      output_tokens: 22,
      cache_creation_input_tokens: 33,
      cache_read_input_tokens: 44,
      output_tokens_details: { thinking_tokens: 5 },
    },
    ...overrides,
  });

interface Rendered {
  status: number;
  stdout: string;
  stderr: string;
  events: string;
  final: string;
  signals: string;
}

function render(
  lines: string[] | Buffer,
  options: { renderer?: string; env?: Record<string, string> } = {},
): Rendered {
  const dir = mkdtempSync(join(tmpdir(), "loggd-stream-render-"));
  scratch.push(dir);
  const events = join(dir, "events.jsonl");
  const final = join(dir, "final.txt");
  const signals = join(dir, "signals.jsonl");
  const out = spawnSync(
    "python3",
    [
      options.renderer ?? RENDERER,
      "--events",
      events,
      "--final",
      final,
      "--signals",
      signals,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      input: Buffer.isBuffer(lines) ? lines : `${lines.join("\n")}\n`,
      // The renderer writes a codex orchestrator log under `RALPH_LOG_DIR`,
      // defaulting to `.ralph/logs` relative to the cwd (stream-render.py:180).
      // With the cwd above that is this checkout, and a live loop's own folder
      // when it runs the suite as its gate (#199).
      env: { ...process.env, RALPH_LOG_DIR: dir, ...options.env },
    },
  );
  const read = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  return {
    status: out.status ?? -1,
    stdout: out.stdout,
    stderr: out.stderr,
    events: read(events),
    final: read(final),
    signals: read(signals),
  };
}

describe("the orchestrator stream renderer", () => {
  it("appends a second session's events to the iteration's file, but starts a fresh final channel", () => {
    const dir = mkdtempSync(join(tmpdir(), "loggd-stream-render-append-"));
    scratch.push(dir);
    const args = ["--events", join(dir, "events.jsonl"), "--final", join(dir, "final.txt"), "--signals", join(dir, "signals.jsonl")];
    const session = (id: string, sigil: string): void => {
      spawnSync("python3", [RENDERER, ...args], {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, RALPH_LOG_DIR: dir },
        input: `${JSON.stringify({ type: "result", subtype: "success", session_id: id, result: sigil })}\n`,
      });
    };
    session("first", "<ralph>AWAIT_PR 7 ci</ralph>");
    session("second", "<ralph>DONE</ralph>");

    const sessions = readFileSync(join(dir, "events.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).session_id);
    expect(sessions).toEqual(["first", "second"]);
    expect(readFileSync(join(dir, "final.txt"), "utf8")).not.toContain("AWAIT_PR");
  });

  it("flushes the human timeline before the turn ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loggd-stream-render-live-"));
    scratch.push(dir);
    const child = spawn(
      "python3",
      [
        RENDERER,
        "--events",
        join(dir, "events.jsonl"),
        "--final",
        join(dir, "final.txt"),
        "--signals",
        join(dir, "signals.jsonl"),
      ],
      { cwd: ROOT, env: { ...process.env, RALPH_LOG_DIR: dir }, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stdin.write(
      `${assistant([{ type: "thinking", thinking: "still working" }])}\n`,
    );

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          reject(new Error("renderer did not flush while stdin remained open")),
        1_000,
      );
      const inspect = (): void => {
        if (stdout.includes("thinking: still working")) {
          clearTimeout(timeout);
          resolve();
        }
      };
      child.stdout.on("data", inspect);
      inspect();
    });
    expect(stdout).toContain("thinking: still working");
    expect(child.exitCode).toBeNull();

    child.stdin.end(`${result({ permission_denials: [] })}\n`);
    await new Promise<void>((resolve, reject) => {
      child.once("close", () => resolve());
      child.once("error", reject);
    });
  });

  it("renders a redacted timeline while keeping the final channel and accounting structured", () => {
    const secret = "super-secret-value-123456";
    const lines = [
      assistant([
        {
          type: "thinking",
          thinking: "I should not stop for <ralph>DONE</ralph> yet.",
        },
        { type: "text", text: "Checking the repository." },
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: { command: `printf ${secret}` },
        },
      ]),
      user([
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          is_error: false,
          content: `command returned ${secret}`,
        },
      ]),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "seven_day",
          resetsAt: 1788188400,
        },
      }),
      result(),
    ];

    const out = render(lines, { env: { STREAM_RENDER_TEST_SECRET: secret } });

    expect(out.status).toBe(0);
    expect(out.stdout).toMatch(
      /\[2026-08-27T12:00:00\.000Z] thinking: I should not stop/,
    );
    expect(out.stdout).toContain("text: Checking the repository.");
    expect(out.stdout).toContain(
      "tool: Bash — printf [redacted:env:STREAM_RENDER_TEST_SECRET]",
    );
    expect(out.stdout).toContain(
      "tool result: Bash — ok — command returned [redacted:env:STREAM_RENDER_TEST_SECRET]",
    );
    expect(out.stdout).toContain("rate limit: rejected — seven_day");
    expect(out.stdout).toContain(
      "usage: input 11, output 22, cache write 33, cache read 44, thinking 5",
    );
    expect(out.stdout).not.toContain(secret);

    expect(out.final).toBe("Finished safely.\n<ralph>DONE</ralph>\n");
    expect(out.final).not.toContain("I should not stop");

    const events = out.events
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            ralph_received_at?: unknown;
            ralph_stage?: unknown;
            usage?: unknown;
          },
      );
    expect(events).toHaveLength(lines.length);
    expect(
      events.every((event) => typeof event.ralph_received_at === "string"),
    ).toBe(true);
    expect(events.every((event) => event.ralph_stage === "orchestrator")).toBe(
      true,
    );
    expect(events.at(-1)?.usage).toEqual({
      input_tokens: 11,
      output_tokens: 22,
      cache_creation_input_tokens: 33,
      cache_read_input_tokens: 44,
      output_tokens_details: { thinking_tokens: 5 },
    });
    expect(out.events).not.toContain(secret);
    expect(out.events).toContain("[redacted:env:STREAM_RENDER_TEST_SECRET]");

    const signals = out.signals
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind?: unknown; source?: unknown });
    expect(signals.map((signal) => signal.kind)).toEqual([
      "usage-limit",
      "permission-denied",
    ]);
    // Both come from Claude's own events — a rejected rate-limit event and the
    // harness's `permission_denials` list — never from a tool result's text,
    // so a clean exit is still allowed to be classified by them.
    expect(signals.map((signal) => signal.source)).toEqual(["runner", "runner"]);
    expect(out.signals).not.toContain("abcdefghijklmnop");
    expect(out.signals).toContain("[redacted:bearer]");
  });

  it("turns red when the redactor is disabled by mutation", () => {
    const dir = mkdtempSync(join(tmpdir(), "loggd-stream-render-mutant-"));
    scratch.push(dir);
    mkdirSync(join(dir, "runners"));
    const mutant = join(dir, "runners/stream-render.py");
    copyFileSync(RENDERER, mutant);
    copyFileSync(join(dirname(__dirname), "runners/timeline.py"), join(dir, "runners/timeline.py"));
    copyFileSync(
      join(dirname(__dirname), "runners/runner-signals.json"),
      join(dir, "runners/runner-signals.json"),
    );
    const source = readFileSync(mutant, "utf8");
    const mutated = source.replace(
      "redact = build_redactor(config, os.environ)",
      "redact = lambda text: text  # mutation: redaction disabled",
    );
    expect(mutated).not.toBe(source);
    writeFileSync(mutant, mutated);

    const secret = "mutation-secret-value-123456";
    const out = render(
      [
        assistant([
          {
            type: "tool_use",
            id: "toolu_bash",
            name: "Bash",
            input: { command: `echo ${secret}` },
          },
        ]),
        user([
          { type: "tool_result", tool_use_id: "toolu_bash", content: secret },
        ]),
        result({ permission_denials: [] }),
      ],
      { renderer: mutant, env: { STREAM_RENDER_TEST_SECRET: secret } },
    );

    expect(() =>
      expect(`${out.stdout}\n${out.events}`).not.toContain(secret),
    ).toThrow();
  });

  it("redacts before truncating a tool target, so a secret prefix cannot escape", () => {
    const secret = "prefix-secret-value-1234567890";
    const command = `${"x".repeat(230)}${secret}`;
    const out = render(
      [
        assistant([
          { type: "tool_use", id: "toolu_bash", name: "Bash", input: { command } },
        ]),
        result({ permission_denials: [] }),
      ],
      { env: { STREAM_RENDER_TEST_SECRET: secret } },
    );

    expect(out.stdout).toContain("[redacted");
    expect(out.stdout).not.toContain(secret.slice(0, 10));
  });

  it("records rate-limit telemetry without treating usable capacity as failure", () => {
    const event = (rateLimitInfo: Record<string, unknown>): string =>
      JSON.stringify({ type: "rate_limit_event", rate_limit_info: rateLimitInfo });
    const out = render([
      event({ status: "allowed", rateLimitType: "five_hour" }),
      event({ status: "allowed_warning", rateLimitType: "seven_day" }),
      event({
        status: "rejected",
        rateLimitType: "overage",
        isUsingOverage: true,
      }),
      event({
        status: "rejected",
        rateLimitType: "overage",
        overageInUse: true,
      }),
      result({ permission_denials: [] }),
    ]);

    expect(out.status).toBe(0);
    expect(out.stdout).toContain("rate limit: allowed — five_hour");
    expect(out.stdout).toContain("rate limit: allowed_warning — seven_day");
    expect(out.stdout).toContain("rate limit: rejected — overage");
    expect(out.events).toContain('"status":"allowed_warning"');
    expect(out.signals).toBe("");
  });
});

describe("redaction keeps every event valid JSON", () => {
  const FINAL = "Finished safely.\n<ralph>DONE</ralph>\n";
  const toolResult = (content: unknown): string =>
    user([{ type: "tool_result", tool_use_id: "toolu_1", content }]);
  const parsed = (out: Rendered): Record<string, unknown>[] =>
    out.events.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  const contentOf = (event: Record<string, unknown> | undefined): unknown =>
    (event as { message: { content: { content: unknown }[] } }).message.content[0]?.content;

  it("has a sample for every secret pattern", () => {
    const labels = loadSignalConfig().secretPatterns.patterns.map((entry) => entry.label);
    expect(Object.keys(SECRET_SAMPLES).sort()).toEqual([...labels].sort());
  });

  it("redacts each secret pattern at the end of a string", () => {
    const samples = Object.entries(SECRET_SAMPLES);
    const out = render([
      ...samples.flatMap(([, secret]) => [toolResult(`value=${secret}`), toolResult(`first line\n${secret}`)]),
      result({ permission_denials: [] }),
    ]);

    expect(out.status).toBe(0);
    expect(out.final).toBe(FINAL);
    const events = parsed(out);
    expect(events).toHaveLength(samples.length * 2 + 1);
    for (const [index, [label, secret]] of samples.entries()) {
      expect(contentOf(events[index * 2]), label).toBe(`value=[redacted:${label}]`);
      expect(contentOf(events[index * 2 + 1]), label).toBe(`first line\n[redacted:${label}]`);
      expect(`${out.events}${out.stdout}`, label).not.toContain(secret);
    }
  });

  it("redacts an environment value that JSON has to escape", () => {
    for (const secret of ESCAPED_VALUES) {
      const out = render(
        [toolResult(`value=${secret}`), toolResult(JSON.stringify({ nested: secret })), result({ permission_denials: [] })],
        { env: { STREAM_RENDER_TEST_SECRET: secret } },
      );
      expect(out.status, secret).toBe(0);
      expect(out.final, secret).toBe(FINAL);
      const events = parsed(out);
      expect(contentOf(events[0])).toBe("value=[redacted:env:STREAM_RENDER_TEST_SECRET]");
      expect(contentOf(events[1])).toBe('{"nested":"[redacted:env:STREAM_RENDER_TEST_SECRET]"}');
    }
  });

  it("redacts keys and numbers as well as string values", () => {
    const out = render(
      [
        JSON.stringify({ type: "system", subtype: "init", [SECRET_SAMPLES["github-token"]!]: 1, pin: 1234567890 }),
        result({ permission_denials: [] }),
      ],
      { env: { STREAM_RENDER_TEST_SECRET: "34567890" } },
    );
    expect(out.status).toBe(0);
    expect(parsed(out)[0]).toMatchObject({
      "[redacted:github-token]": 1,
      pin: "12[redacted:env:STREAM_RENDER_TEST_SECRET]",
    });
  });

  it("replaces an event it cannot redact with a placeholder and renders the next", () => {
    // A credential that is itself a JSON object, passed on as structure: no
    // single string holds it, so nothing smaller than the event can go.
    const secret = '{"client":"acme-client","pin":"acme-pin"}';
    const deep = `{"type":"user","message":${'{"a":'.repeat(200_000)}"acme-deep"${"}".repeat(200_000)}}`;
    const out = render(
      [
        assistant([{ type: "tool_use", id: "toolu_1", name: "Write", input: JSON.parse(secret) }]),
        deep,
        toolResult("still here"),
        result({ permission_denials: [] }),
      ],
      { env: { STREAM_RENDER_TEST_SECRET: secret } },
    );

    expect(out.status).toBe(0);
    expect(out.final).toBe(FINAL);
    expect(out.signals).toBe("");
    const events = parsed(out);
    expect(events).toHaveLength(4);
    for (const event of events.slice(0, 2)) expect(event).toMatchObject({ type: "invalid", raw: "[redacted:event]" });
    expect(contentOf(events[2])).toBe("still here");
    expect(`${out.events}${out.stdout}${out.stderr}`).not.toContain("acme-");
  });

  describe("a turn that ended in an error", () => {
    const LOGIN =
      "Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again";
    const ended = (overrides: Record<string, unknown>) =>
      render([result({ permission_denials: [], ...overrides })]);
    const signalsOf = (out: Rendered): Record<string, unknown>[] =>
      out.signals
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    it("raises one ending signal that names the expired login", () => {
      const out = ended({ is_error: true, result: LOGIN });
      expect(signalsOf(out)).toEqual([
        { at: expect.any(String), kind: "authentication", evidence: LOGIN, source: "runner", ending: true },
      ]);
      expect(out.stdout).toContain(`turn error: authentication — ${LOGIN}`);
      expect(out.final).toBe(`${LOGIN}\n`);
    });

    it("calls an error it cannot name, or a benign line, runner-error and keeps the text", () => {
      for (const text of ["the flux capacitor is empty", "failed to refresh available models: timed out"]) {
        expect(signalsOf(ended({ is_error: true, result: text })), text).toMatchObject([
          { kind: "runner-error", evidence: text, ending: true },
        ]);
      }
    });

    it("raises nothing without the flag, whatever the final message discusses", () => {
      const text = `${LOGIN}. You've hit your usage limit.`;
      for (const flag of [{}, { is_error: false }, { is_error: "true" }]) {
        const out = ended({ result: text, ...flag });
        expect(out.signals).toBe("");
        expect(out.stdout).not.toContain("turn error");
      }
    });

    it("takes the evidence from the first field that says anything", () => {
      const cases: [Record<string, unknown>, string, string][] = [
        [{ result: "", error: { message: "stream error: 401 Unauthorized" } }, "authentication", "stream error: 401 Unauthorized"],
        [{ result: " ", error: { code: 7 } }, "runner-error", '{"code":7}'],
        [{ result: "", error: null, errors: ["one", "two"] }, "runner-error", "one two"],
        [{ result: "", subtype: "error_during_execution" }, "runner-error", "error_during_execution"],
        [{ result: "", subtype: "success" }, "runner-error", "the turn ended in an error"],
      ];
      for (const [overrides, kind, evidence] of cases) {
        expect(signalsOf(ended({ is_error: true, ...overrides }))).toMatchObject([{ kind, evidence }]);
      }
    });

    it("classifies the whole text, then bounds and redacts what it keeps", () => {
      const out = ended({ is_error: true, result: `Bearer abcdefghijklmnop ${"x ".repeat(400)}not logged in` });
      const [signal] = signalsOf(out);
      expect(signal).toMatchObject({ kind: "authentication" });
      expect(signal?.evidence).toContain("[redacted:bearer]");
      expect(String(signal?.evidence).length).toBeLessThanOrEqual(300);
      expect(`${out.signals}${out.stdout}`).not.toContain("abcdefghijklmnop");
    });

    it("raises nothing for an error the session went on from", () => {
      const failed = result({ is_error: true, result: LOGIN, permission_denials: [] });
      const fine = result({ is_error: false, permission_denials: [] });
      expect(render([failed, fine]).signals).toBe("");
      expect(signalsOf(render([fine, failed]))).toHaveLength(1);
    });

    it("leaves a permission denial of the same turn without the ending mark", () => {
      const [denial, error] = signalsOf(render([result({ is_error: true, result: LOGIN })]));
      expect(denial).toMatchObject({ kind: "permission-denied" });
      expect(denial).not.toHaveProperty("ending");
      expect(error).toMatchObject({ kind: "authentication", ending: true });
    });
  });

  it("renders on past an event with an unexpected shape or a lone surrogate", () => {
    const out = render([
      '{"type":"assistant","message":{"content":7}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"half \\ud800 pair"}]}}',
      result({ permission_denials: [] }),
    ]);
    expect(out.status).toBe(0);
    expect(out.final).toBe(FINAL);
    expect(out.stdout).toContain("half ? pair");
    expect(parsed(out)).toHaveLength(3);
  });

  it("renders on past a byte that is not UTF-8", () => {
    const bad = Buffer.from([0x68, 0x69, 0xff, 0x0a]);
    const out = render(Buffer.concat([bad, Buffer.from(`${result({ permission_denials: [] })}\n`)]));
    expect(out.status).toBe(0);
    expect(out.final).toBe(FINAL);
    expect(parsed(out)[0]).toMatchObject({ type: "invalid", raw: "hi?" });
  });
});
