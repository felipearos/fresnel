// @vitest-environment node
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { activitiesFor, lastTimelineActivity, readTimeline, stageEventFor } from "./timeline";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("runs the timeline CLI under bun");

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    fstatSync: vi.fn(actual.fstatSync),
    openSync: vi.fn(actual.openSync),
    readFileSync: vi.fn(actual.readFileSync),
    statSync: vi.fn(actual.statSync),
  };
});

const ROOT = dirname(__dirname);
const scratch: string[] = [];

afterEach(() => {
  for (const path of scratch.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

const assistant = (text: string): string =>
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "thinking", thinking: text }] },
  });

const delegated = (text: string): string =>
  JSON.stringify({ type: "text", part: { text } });

async function waitForFirstLine(path: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, "utf8").includes("\n")) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the orchestrator did not initialize the timeline");
}

describe("the shared iteration event sink", () => {
  it("recognizes a complete external stage boundary", () => {
    expect(
      stageEventFor({
        type: "ralph_stage",
        state: "started",
        invocation: "executor-1",
        runner: "opencode",
        model: "opencode-go/model",
        ralph_stage: "executor",
        ralph_iteration: 3,
        ralph_run: "ralph-run-test",
        ralph_received_at: "2026-08-27T11:00:00.000000Z",
      }),
    ).toMatchObject({
      stage: "executor",
      state: "started",
      invocation: "executor-1",
      runner: "opencode",
    });
  });

  it("shows a Codex command as soon as it starts", () => {
    expect(
      activitiesFor({
        type: "item.started",
        item: { type: "command_execution", command: "bun run typecheck" },
        ralph_stage: "review.spec",
        ralph_iteration: 3,
        ralph_received_at: "2026-08-27T11:00:00.000000Z",
      }),
    ).toEqual([
      {
        stage: "review.spec",
        label: "tool bash — bun run typecheck",
        at: "2026-08-27T11:00:00.000000Z",
        iteration: 3,
        run: null,
      },
    ]);
  });

  it("keeps a rate-limit event's status, folding an overage-absorbed rejection", () => {
    const label = (rate_limit_info: Record<string, unknown>) =>
      activitiesFor({
        type: "rate_limit_event",
        rate_limit_info,
        ralph_stage: "orchestrator",
        ralph_received_at: "2026-08-27T11:00:00.000000Z",
      })[0]?.label;

    expect(label({ status: "allowed", rateLimitType: "five_hour" })).toBe("rate limit allowed");
    expect(label({ status: "rejected", rateLimitType: "seven_day" })).toBe("rate limit rejected");
    expect(label({ status: "rejected", isUsingOverage: true })).toBe("rate limit overage");
    expect(label({})).toBe("rate limit unknown");
  });

  it("selects the newest numeric iteration when mtimes tie", () => {
    const root = mkdtempSync(join(tmpdir(), "loggd-timeline-current-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    const eventFor = (iteration: number) =>
      `${JSON.stringify({
        type: "text",
        part: { text: `iteration ${iteration}` },
        ralph_stage: "orchestrator",
        ralph_iteration: iteration,
        ralph_received_at: "2026-08-27T11:00:00.000000Z",
      })}\n`;
    const ninth = join(logs, "iter-20260827T110000-1-9.events.jsonl");
    const tenth = join(logs, "iter-20260827T110000-1-10.events.jsonl");
    writeFileSync(ninth, eventFor(9));
    writeFileSync(tenth, eventFor(10));
    const tied = new Date("2026-08-27T11:00:00Z");
    utimesSync(ninth, tied, tied);
    utimesSync(tenth, tied, tied);

    const timeline = readTimeline(root);
    expect(timeline.path).toBe(tenth);
    expect(timeline.activities[0]?.label).toBe("text — iteration 10");
  });

  it("orders concurrent receipts at microsecond precision", () => {
    const root = mkdtempSync(join(tmpdir(), "loggd-timeline-precision-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, "iter-20260827T110000-1-4.events.jsonl"),
      [
        {
          type: "text",
          part: { text: "later" },
          ralph_stage: "executor",
          ralph_iteration: 4,
          ralph_received_at: "2026-08-27T11:00:00.000950Z",
        },
        {
          type: "text",
          part: { text: "earlier" },
          ralph_stage: "mapper",
          ralph_iteration: 4,
          ralph_received_at: "2026-08-27T11:00:00.000900Z",
        },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n") + "\n",
    );

    expect(readTimeline(root).activities.map((item) => item.label)).toEqual([
      "text — earlier",
      "text — later",
    ]);
    expect(lastTimelineActivity(root).activity?.label).toBe("text — later");
  });

  it("keeps every line parseable while the orchestrator and stages append together", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loggd-timeline-concurrent-"));
    scratch.push(dir);
    const timeline = join(dir, "iteration.events.jsonl");
    // `RALPH_LOG_DIR` because both renderers put a codex orchestrator log under
    // it, defaulting to `.ralph/logs` relative to the cwd below — this checkout,
    // and a live loop's own folder when it runs the suite as its gate (#199).
    const env = { ...process.env, RALPH_ITERATION: "4", RALPH_LOG_DIR: dir };

    const orchestrator = spawn(
      "python3",
      [
        join(ROOT, "runners/stream-render.py"),
        "--events",
        timeline,
        "--final",
        join(dir, "final.txt"),
        "--signals",
        join(dir, "orchestrator-signals.jsonl"),
      ],
      { cwd: ROOT, env, stdio: ["pipe", "ignore", "pipe"] },
    );
    orchestrator.stdin.write(`${assistant("orchestrator ready")}\n`);
    await waitForFirstLine(timeline);

    const startStage = (stage: string, index: number) => {
      const child = spawn(
        "python3",
        [
          join(ROOT, "runners/delegate-render.py"),
          join(dir, `${stage}.usage`),
          "test/model",
          "opencode",
          join(dir, `${stage}.signals.jsonl`),
          "--timeline",
          timeline,
          "--stage",
          stage,
        ],
        { cwd: ROOT, env, stdio: ["pipe", "ignore", "pipe"] },
      );
      const payload = "x".repeat(6_000);
      child.stdin.end(
        Array.from({ length: 40 }, (_, event) =>
          delegated(`${stage}-${index}-${event}-${payload}`),
        ).join("\n") + "\n",
      );
      return child;
    };

    const mapper = startStage("mapper", 1);
    const executor = startStage("executor", 2);
    orchestrator.stdin.end(
      Array.from({ length: 40 }, (_, event) =>
        assistant(`orchestrator-${event}-${"y".repeat(6_000)}`),
      ).join("\n") + "\n",
    );

    const results = await Promise.all(
      [orchestrator, mapper, executor].map(
        (child) =>
          new Promise<number>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code) => resolve(code ?? -1));
          }),
      ),
    );
    expect(results).toEqual([0, 0, 0]);

    const events = readFileSync(timeline, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(121);
    expect(
      events.filter((event) => event.ralph_stage === "orchestrator"),
    ).toHaveLength(41);
    expect(
      events.filter((event) => event.ralph_stage === "mapper"),
    ).toHaveLength(40);
    expect(
      events.filter((event) => event.ralph_stage === "executor"),
    ).toHaveLength(40);
  });

  it("prints a past iteration in receipt order with every stage attributed", () => {
    const root = mkdtempSync(join(tmpdir(), "loggd-timeline-cli-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, "iter-20260827T100000-1.events.jsonl"),
      `${JSON.stringify({
        type: "text",
        part: { text: "old iteration" },
        ralph_stage: "mapper",
        ralph_iteration: 1,
        ralph_received_at: "2026-08-27T10:00:00.000000Z",
      })}\n`,
    );
    writeFileSync(
      join(logs, "iter-20260827T110000-1.events.jsonl"),
      [
        {
          type: "tool_use",
          part: { tool: "read", state: { input: { filePath: "src/late.ts" } } },
          ralph_stage: "mapper",
          ralph_iteration: 2,
          ralph_received_at: "2026-08-27T11:00:02.000000Z",
        },
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                name: "Bash",
                input: { command: "git status" },
              },
            ],
          },
          ralph_stage: "orchestrator",
          ralph_iteration: 2,
          ralph_received_at: "2026-08-27T11:00:01.000000Z",
        },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n") + "\n",
    );

    const result = spawnSync(
      "bun",
      [join(ROOT, "loop/timeline.ts"), "--iteration", "2"],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, RALPH_TIMELINE_ROOT: root },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "[2026-08-27T11:00:01.000000Z] [orchestrator] tool Bash — git status",
      "[2026-08-27T11:00:02.000000Z] [mapper] tool read — src/late.ts",
    ]);
    expect(result.stdout).not.toContain("old iteration");
  });
});

describe("the timeline --json contract", () => {
  const ESC = "";

  const fixture = (): string => {
    const root = mkdtempSync(join(tmpdir(), "loggd-timeline-json-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(
      join(logs, "iter-20260827T110000-1-2.events.jsonl"),
      [
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                content: `${ESC}[31mFAIL${ESC}[0m src/late.test.ts`,
              },
            ],
          },
          ralph_stage: "executor",
          ralph_iteration: 2,
          ralph_run: "ralph-run-json",
          ralph_received_at: "2026-08-27T11:00:02.000000Z",
        },
        {
          type: "assistant",
          message: {
            content: [
              { type: "tool_use", name: "Bash", input: { command: "git status" } },
            ],
          },
          ralph_stage: "orchestrator",
          ralph_iteration: 2,
          ralph_run: "ralph-run-json",
          ralph_received_at: "2026-08-27T11:00:01.000000Z",
        },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n") + "\n",
    );
    return root;
  };

  const run = (root: string, args: string[]) =>
    spawnSync("bun", [join(ROOT, "loop/timeline.ts"), ...args], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, RALPH_TIMELINE_ROOT: root },
    });

  it("emits the activity list as versioned JSON with no ANSI escape codes", () => {
    const root = fixture();
    const result = run(root, ["--json"]);

    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(ESC);
    expect(JSON.parse(result.stdout)).toEqual({
      version: 1,
      exists: true,
      path: join(root, ".ralph", "logs", "iter-20260827T110000-1-2.events.jsonl"),
      activities: [
        {
          stage: "orchestrator",
          label: "tool Bash — git status",
          at: "2026-08-27T11:00:01.000000Z",
          iteration: 2,
          run: "ralph-run-json",
        },
        {
          stage: "executor",
          label: "tool result ok — FAIL src/late.test.ts",
          at: "2026-08-27T11:00:02.000000Z",
          iteration: 2,
          run: "ralph-run-json",
        },
      ],
    });
  });

  it("carries exactly the activities the text mode renders, under the same filters", () => {
    const root = fixture();
    const text = run(root, ["--iteration", "2"]);
    const json = run(root, ["--iteration", "2", "--json"]);

    expect(text.status).toBe(0);
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout) as {
      activities: { stage: string; label: string; at: string }[];
    };
    expect(parsed.activities.map((item) => `[${item.at}] [${item.stage}] ${item.label}`)).toEqual(
      // The text mode is left byte-for-byte as it was, escape codes included.
      text.stdout.replaceAll(/\[[0-9;]*m/g, "").trim().split("\n"),
    );
    expect(text.stdout).toContain(`${ESC}[31mFAIL`);
    expect(text.stdout).not.toContain("{");
  });

  it("reports a missing timeline as absent JSON rather than a stderr line", () => {
    const root = mkdtempSync(join(tmpdir(), "loggd-timeline-json-empty-"));
    scratch.push(root);

    const json = run(root, ["--json"]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      version: 1,
      exists: false,
      path: null,
      activities: [],
    });

    const text = run(root, []);
    expect(text.status).toBe(1);
    expect(text.stdout).toBe("");
    expect(text.stderr).toContain("timeline: no matching iteration event file");
  });

  it("does not match a filter it cannot satisfy", () => {
    const json = run(fixture(), ["--iteration", "9", "--json"]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ exists: false, activities: [] });
  });
});

describe("ruling out the logs of other runs (#1205)", () => {
  const RUN = "my-loop-run-20261225T120000-500";
  const RUN_START = new Date(2026, 11, 25, 12, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;

  const logsDir = (): { root: string; logs: string } => {
    const root = mkdtempSync(join(tmpdir(), "ralph-timeline-runs-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    return { root, logs };
  };

  const write = (logs: string, name: string, run: string, iteration: number, modified = RUN_START): string => {
    const path = join(logs, `${name}.events.jsonl`);
    writeFileSync(
      path,
      `${JSON.stringify({
        type: "text",
        part: { text: `${run} ${iteration}` },
        ralph_stage: "orchestrator",
        ralph_iteration: iteration,
        ralph_run: run,
        ralph_received_at: "2026-12-25T12:00:00.000000Z",
      })}\n`,
    );
    utimesSync(path, modified, modified);
    return path;
  };

  /** Old logs, touched later than the run's own so that they sort first. */
  const oldLogs = (logs: string, count: number): void => {
    for (let index = 0; index < count; index += 1) {
      write(logs, `iter-20261225T110000-${1000 + index}-1`, `my-loop-run-20261225T100000-${1000 + index}`, 1,
        new Date(RUN_START.getTime() + DAY));
    }
  };

  const reading = (root: string, options: { run?: string; iteration?: number }) => {
    vi.mocked(readFileSync).mockClear();
    vi.mocked(statSync).mockClear();
    const timeline = readTimeline(root, options);
    const logsOf = (calls: unknown[][]) =>
      calls.map(([path]) => String(path)).filter((path) => path.endsWith(".events.jsonl"));
    return {
      timeline,
      opened: logsOf(vi.mocked(readFileSync).mock.calls),
      statted: logsOf(vi.mocked(statSync).mock.calls),
    };
  };

  it("opens no log for a run that has none yet", () => {
    const { root, logs } = logsDir();
    oldLogs(logs, 120);
    for (const options of [{ run: RUN }, { run: RUN, iteration: 1 }]) {
      const { timeline, opened, statted } = reading(root, options);
      expect(timeline).toEqual({ exists: false, path: null, events: [], activities: [] });
      expect(opened).toEqual([]);
      expect(statted).toEqual([]);
    }
  });

  it("gives a run with logs its own events, with and without an iteration", () => {
    const { root, logs } = logsDir();
    oldLogs(logs, 20);
    const first = write(logs, "iter-20261225T120001-500-1", RUN, 1);
    const second = write(logs, "iter-20261225T130000-500-2", RUN, 2, new Date(RUN_START.getTime() + 3_600_000));

    const latest = reading(root, { run: RUN });
    expect(latest.timeline.path).toBe(second);
    expect(latest.timeline.events).toHaveLength(1);
    expect(latest.timeline.activities.map((item) => item.label)).toEqual([`text — ${RUN} 2`]);
    expect(latest.opened).toEqual([second]);

    const earlier = reading(root, { run: RUN, iteration: 1 });
    expect(earlier.timeline.path).toBe(first);
    expect(earlier.timeline.activities.map((item) => item.label)).toEqual([`text — ${RUN} 1`]);
    expect(earlier.opened).toEqual([second, first]);
  });

  it("does not take a reused pid for the run", () => {
    const { root, logs } = logsDir();
    write(logs, "iter-20261220T120000-500-1", "my-loop-run-20261220T110000-500", 1);
    const near = write(logs, "iter-20261225T080000-500-1", "my-loop-run-20261225T070000-500", 1);

    const { timeline, opened } = reading(root, { run: RUN });
    expect(timeline.exists).toBe(false);
    expect(opened).toEqual([near]);
  });

  it("finds the log of a supervisor that inherited its run id, under its own pid", () => {
    const { root, logs } = logsDir();
    oldLogs(logs, 20);
    const path = write(logs, "iter-20261225T140000-900-1", RUN, 1);
    const { timeline, opened } = reading(root, { run: RUN, iteration: 1 });
    expect(timeline.path).toBe(path);
    expect(opened).toEqual([path]);
  });

  it("finds an iteration stamped before its run, as when the clock goes back an hour", () => {
    const { root, logs } = logsDir();
    const path = write(logs, "iter-20261225T110500-500-1", RUN, 1);
    expect(reading(root, { run: RUN }).timeline.path).toBe(path);
  });

  it("opens a log with another name only when it was written since the run started", () => {
    const { root, logs } = logsDir();
    write(logs, "iter-old", "other", 1, new Date(RUN_START.getTime() - 2 * DAY));
    expect(reading(root, { run: RUN }).opened).toEqual([]);

    const recent = write(logs, "iter-recent", RUN, 1);
    const { timeline, opened } = reading(root, { run: RUN });
    expect(timeline.path).toBe(recent);
    expect(opened).toEqual([recent]);
  });

  it("rules nothing out without a run, or for a run id set by hand", () => {
    const { root, logs } = logsDir();
    const byHand = write(logs, "iter-20261201T120000-7-1", "by-hand", 1, new Date(RUN_START.getTime() - 20 * DAY));
    const newest = write(logs, "iter-20261225T110000-9-1", "my-loop-run-20261225T100000-9", 1);

    expect(reading(root, {}).timeline.path).toBe(newest);
    expect(reading(root, { iteration: 1 }).timeline.path).toBe(newest);
    expect(reading(root, { run: "by-hand" }).timeline.path).toBe(byHand);
  });
});

describe("the last activity out of a log's tail", () => {
  const RUN = "by-hand";
  const KB = 1024;
  const at = (second: number): string => new Date(Date.UTC(2026, 11, 25, 12, 0, second)).toISOString();

  const event = (text: string, second: number, extra: Record<string, unknown> = {}): string =>
    `${JSON.stringify({
      type: "text",
      part: { text },
      ralph_stage: "executor",
      ralph_received_at: at(second),
      ralph_iteration: 1,
      ralph_run: RUN,
      ...extra,
    })}\n`;
  /** `bytes` of events, all received at `second`. */
  const filler = (bytes: number, second = 0): string => {
    const line = event("filler ".repeat(100), second);
    return line.repeat(Math.ceil(bytes / line.length));
  };

  const logOf = (content: string | Buffer): { root: string; path: string } => {
    const root = mkdtempSync(join(tmpdir(), "ralph-timeline-tail-"));
    scratch.push(root);
    const logs = join(root, ".ralph", "logs");
    mkdirSync(logs, { recursive: true });
    const path = join(logs, "iter-1.events.jsonl");
    writeFileSync(path, content);
    return { root, path };
  };

  /** The answer, checked against the full parse, and whether the whole log was read for it. */
  const last = (root: string, options: { run?: string; iteration?: number } = { run: RUN, iteration: 1 }) => {
    vi.mocked(readFileSync).mockClear();
    const found = lastTimelineActivity(root, options);
    const whole = vi.mocked(readFileSync).mock.calls.length > 0;
    const full = readTimeline(root, options);
    expect(found).toEqual({ exists: full.exists, activity: full.activities.at(-1) ?? null });
    return { ...found, label: found.activity?.label, whole };
  };

  it("does not read the whole of a log whose tail has the answer", () => {
    const { root } = logOf(filler(900 * KB) + event("newest", 5));
    expect(last(root)).toMatchObject({ label: "text — newest", whole: false });
  });

  it("finds a later stamp before the tail, wherever the scan's chunks cut it", () => {
    // The scan reads 256 KB at a time: walk the late event's stamp over that edge.
    const late = event("late", 9);
    const stampAt = late.indexOf('"ralph_received_at"');
    for (let shift = -130; shift <= 60; shift += 5) {
      const padding = event("", 0);
      const before = 256 * KB + shift - stampAt;
      const head = event("x".repeat(before - padding.length), 0);
      expect(head.length).toBe(before);
      const { root } = logOf(head + late + filler(100 * KB, 1));
      expect(last(root).label).toBe("text — late");
    }
  });

  it("takes the later line on a tie, as the full parse does", () => {
    const { root } = logOf(filler(200 * KB, 5) + event("tied", 5));
    expect(last(root)).toMatchObject({ label: "text — tied", whole: false });
  });

  it("reads past a line longer than the tail", () => {
    const { root } = logOf(filler(900 * KB) + event("long ".repeat(40 * KB), 5));
    expect(last(root)).toMatchObject({ whole: false, activity: { at: at(5) } });
    const only = logOf(event("one line ".repeat(40 * KB), 5));
    expect(last(only.root)).toMatchObject({ whole: true, activity: { at: at(5) } });
  });

  it("reads further back past a tail without one activity of the run", () => {
    const { root } = logOf(
      filler(900 * KB) + event("ours", 5) + event("theirs", 6, { ralph_run: "other" }).repeat(500),
    );
    expect(last(root).label).toBe("text — ours");
    expect(last(root, {}).label).toBe("text — theirs");
    expect(last(root, { run: "nobody" })).toMatchObject({ exists: false, activity: null });
  });

  it("cuts a multi-byte character without a wrong label", () => {
    const line = event("日本語 café 🚀 ".repeat(20), 5);
    for (let shift = 0; shift < 6; shift += 1) {
      const { root } = logOf(event("x".repeat(shift), 0) + line.repeat(400));
      expect(last(root)).toMatchObject({ whole: false, activity: { at: at(5) } });
    }
  });

  it("parses the whole log when an earlier stamp cannot be read from its bytes", () => {
    for (const odd of [
      event("spaced", 9).replace('"ralph_received_at":', '"ralph_received_at" : '),
      event("escaped", 9).replace("2026-12", "2026\\u002d12"),
    ]) {
      const { root } = logOf(odd + filler(200 * KB, 1));
      expect(last(root)).toMatchObject({ whole: true, activity: { at: at(9) } });
    }
  });

  it("is not misled by a stamp quoted inside an event's text", () => {
    const { root } = logOf(event(event("quoted", 9), 0) + filler(200 * KB, 1));
    expect(last(root).whole).toBe(false);
  });

  it("skips a line still being written, and has it once it is whole", () => {
    const next = event("next é", 6);
    const { root, path } = logOf(filler(200 * KB) + event("done", 5));
    const bytes = Buffer.from(next);
    const torn = bytes.indexOf(0xc3) + 1; // half of the é
    appendFileSync(path, bytes.subarray(0, torn));
    expect(last(root)).toMatchObject({ label: "text — done", whole: false });
    appendFileSync(path, bytes.subarray(torn));
    expect(last(root)).toMatchObject({ label: "text — next é", whole: false });
  });

  it("falls back to the full read when the log is cut short, or the tail cannot be opened", () => {
    const { root, path } = logOf(filler(200 * KB) + event("newest", 5));
    const real = statSync(path);
    vi.mocked(fstatSync).mockReturnValueOnce({ ...real, size: real.size + 10 } as never);
    expect(last(root)).toMatchObject({ label: "text — newest", whole: true });
    vi.mocked(openSync).mockImplementationOnce(() => {
      throw new Error("EMFILE");
    });
    expect(last(root)).toMatchObject({ label: "text — newest", whole: true });
  });

  it("has nothing for a missing folder, an empty log and a corrupt one", () => {
    expect(last(join(tmpdir(), "no-such-worktree"))).toMatchObject({ exists: false });
    expect(last(logOf("").root)).toMatchObject({ exists: false });
    expect(last(logOf("").root, {})).toMatchObject({ exists: true, activity: null });
    const noise = Buffer.alloc(200 * KB, 0xff);
    expect(last(logOf(noise).root)).toMatchObject({ exists: false });
    expect(last(logOf(Buffer.concat([Buffer.from(event("kept\n", 3)), noise])).root).activity?.at).toBe(at(3));
  });

  it("agrees with the full parse over generated logs", () => {
    let seed = 1206;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    let fromTail = 0;
    for (let round = 0; round < 80; round += 1) {
      const target = pick([1, 60, 70, 300, 700]) * KB;
      // How far a stamp may lag its place in the log: not at all, or a lot.
      const disorder = pick([0, 0, 2, 40]);
      // One stamp that is no string sends the whole log to the full parse, so
      // only some logs have them.
      const stamps = pick([[undefined, ""], [undefined, ""], [undefined, "", 7]]);
      const parts: string[] = [];
      let size = 0;
      for (let line = 0; size < target; line += 1) {
        const text = pick(["ok ", "é🚀 ", 'a "quote" \\ \n', "日本 "]).repeat(
          Math.floor(random() ** 6 * 20 * KB),
        );
        const made = pick([
          () => event(text, line - Math.floor(random() * disorder)),
          () => event(text, line, { type: "result" }),
          () => event(text, line, { type: "user", message: { content: [{ type: "tool_result", content: text }] } }),
          () => event(text, line, { ralph_run: pick([RUN, "other"]), ralph_iteration: pick([1, 1, 2]) }),
          () => event(text, line, { ralph_received_at: pick([...stamps, at(line)]) }),
          () => event(text, line).slice(0, -Math.ceil(random() * 40)) + pick(["", "\n"]),
          () => pick(["\n", "null\n", "[]\n", "{torn\n"]),
        ])();
        parts.push(made);
        size += Buffer.byteLength(made);
      }
      const { root } = logOf(parts.join(""));
      for (const options of [{ run: RUN, iteration: 1 }, { run: RUN }, { iteration: 2 }, {}]) {
        if (!last(root, options).whole) fromTail += 1;
      }
    }
    // The comparison means nothing if every log took the full read.
    expect(fromTail).toBeGreaterThanOrEqual(80);
  });
});
