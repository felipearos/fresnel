// @vitest-environment node
/**
 * The project's sleep, from the page's side: the adapter against a recording
 * executor (what crosses the process boundary, and how every answer the CLI
 * may give is narrowed), then the route through the real handler. Nothing
 * here spawns: `loop/project-sleep.ts` is the harness's, and is faked by the
 * executor the way every adapter suite fakes its CLI.
 */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createHarness } from "./cli-read";
import { coderRoster, PROJECT_SLEEP_WHY_MAX, type ProjectSleepView, type RuntimeSnapshot } from "./contracts";
import {
  createProjectSleepAdapter,
  PROJECT_SLEEP_SURFACE,
  type ProjectSleepAdapter,
} from "./project-sleep-adapter";
import { parseProjectSleepRequest } from "./project-sleep-group";
import { createRecordingExecutor } from "./recording-executor";
import { createHandler, type ProjectScope } from "./server";

const HARNESS = "/opt/ralph";
const ROOT = "/home/dev/loggd";
const SINCE = "2026-11-05T03:00:00.000Z";

const AWAKE = { version: 1, asleep: false, since: null, why: null, by: null };
const ASLEEP = { version: 1, asleep: true, since: SINCE, why: "deploy freeze", by: "dashboard" };

const ok = (body: unknown) => ({ status: 0, stdout: JSON.stringify(body), stderr: "" });

function adapterOver(answer: Parameters<typeof createRecordingExecutor>[0]) {
  const recorder = createRecordingExecutor(answer);
  const harness = createHarness({ cliDir: HARNESS, bunPath: "/bin/bun", exec: recorder.exec, env: {} });
  const adapter = createProjectSleepAdapter({ harness, root: ROOT });
  return { adapter, calls: recorder.calls };
}

describe("the sleep adapter", () => {
  it("reads the status in the project's checkout, with its state root set", async () => {
    const { adapter, calls } = adapterOver({ fallback: ok(AWAKE) });
    expect(await adapter.status()).toEqual({ asleep: false, since: null, why: null, by: null, until: null, problem: null });
    expect(calls.map(({ invocation }) => invocation)).toEqual([
      {
        command: "/bin/bun",
        args: [join(HARNESS, "loop/project-sleep.ts"), "status", "--json"],
        cwd: ROOT,
        env: { RALPH_STATE_ROOT: ROOT },
        timeoutMs: 20_000,
      },
    ]);
  });

  it("sleeps with the reason and the page as its author", async () => {
    const { adapter, calls } = adapterOver({ fallback: ok(ASLEEP) });
    expect(await adapter.sleep("deploy freeze", null)).toEqual({
      asleep: true,
      since: SINCE,
      why: "deploy freeze",
      by: "dashboard",
      until: null,
      problem: null,
    });
    expect(calls[0]!.invocation.args).toEqual([
      join(HARNESS, "loop/project-sleep.ts"),
      "sleep",
      "--json",
      "--why",
      "deploy freeze",
      "--by",
      "dashboard",
    ]);
  });

  it("sleeps without a reason by leaving --why out", async () => {
    const { adapter, calls } = adapterOver({ fallback: ok({ ...ASLEEP, why: null }) });
    expect((await adapter.sleep(null, null)).why).toBeNull();
    expect(calls[0]!.invocation.args.slice(1)).toEqual(["sleep", "--json", "--by", "dashboard"]);
  });

  it("sleeps until a wake time by passing --until", async () => {
    const until = "2999-12-07T11:00:00.000Z";
    const { adapter, calls } = adapterOver({ fallback: ok({ ...ASLEEP, until }) });
    expect((await adapter.sleep("x", until)).until).toBe(until);
    expect(calls[0]!.invocation.args.slice(1)).toEqual(["sleep", "--json", "--why", "x", "--until", until, "--by", "dashboard"]);
  });

  it("wakes with the one verb", async () => {
    const { adapter, calls } = adapterOver({ fallback: ok(AWAKE) });
    expect((await adapter.wake()).asleep).toBe(false);
    expect(calls[0]!.invocation.args.slice(1)).toEqual(["wake", "--json"]);
  });

  it("shows only the CLI's own reason of a failure, on an awake-shaped view", async () => {
    const stderr = "reading the marker\nproject-sleep: not a git checkout\nusage: project-sleep.ts status\n";
    const { adapter } = adapterOver({ fallback: { status: 1, stdout: "", stderr } });
    expect(await adapter.status()).toEqual({ asleep: false, since: null, why: null, by: null, until: null, problem: "not a git checkout" });
  });

  it("declares exactly the three verbs of one script", () => {
    expect(Object.keys(PROJECT_SLEEP_SURFACE).sort()).toEqual(["sleep", "status", "wake"]);
    expect(new Set(Object.values(PROJECT_SLEEP_SURFACE).map((surface) => surface.script))).toEqual(new Set(["loop/project-sleep.ts"]));
  });
});

describe("narrowing the CLI's answer", () => {
  const run = (stdout: string) => adapterOver({ fallback: { status: 0, stdout, stderr: "" } }).adapter.status();

  it("keeps a well-formed view and drops what it does not know", async () => {
    expect(await run(JSON.stringify({ ...ASLEEP, extra: 1 }))).toEqual({
      asleep: true,
      since: SINCE,
      why: "deploy freeze",
      by: "dashboard",
      until: null,
      problem: null,
    });
    // An awake view's stray fields are not carried: awake has no since.
    expect(await run(JSON.stringify({ ...AWAKE, since: SINCE }))).toMatchObject({ asleep: false, since: null, problem: null });
  });

  it("carries a wake time, and drops one it cannot read without calling it a problem", async () => {
    const until = "2026-12-07T11:00:00.000Z";
    expect(await run(JSON.stringify({ ...ASLEEP, until }))).toMatchObject({ asleep: true, until, problem: null });
    expect(await run(JSON.stringify({ ...ASLEEP, until: "soon-ish" }))).toMatchObject({ asleep: true, until: null, problem: null });
    expect(await run(JSON.stringify({ ...ASLEEP, until: 42 }))).toMatchObject({ asleep: true, until: null, problem: null });
    // Awake has no wake time, whatever the CLI printed.
    expect(await run(JSON.stringify({ ...AWAKE, until }))).toMatchObject({ asleep: false, until: null, problem: null });
  });

  it("reads blank reasons and authors as none", async () => {
    expect(await run(JSON.stringify({ ...ASLEEP, why: "  ", by: "" }))).toMatchObject({ why: null, by: null, until: null, problem: null });
  });

  it.each([
    ["an array", [], "printed an unexpected shape: []"],
    ["another version", { version: 2, asleep: false }, 'printed an unexpected shape: {"version":2,"asleep":false}'],
    ["a missing asleep", { version: 1 }, 'printed an unexpected shape: {"version":1}'],
    ["asleep as text", { version: 1, asleep: "yes" }, 'printed an unexpected shape: {"version":1,"asleep":"yes"}'],
    ["a long answer, cut short", "x".repeat(300), `printed an unexpected shape: "${"x".repeat(199)}`],
    ["asleep with no since", { ...ASLEEP, since: null }, "reports the project asleep without a readable 'since'"],
    ["asleep with an unreadable since", { ...ASLEEP, since: "yesterday-ish" }, "reports the project asleep without a readable 'since'"],
  ])("reads %s as a problem on an awake-shaped view", async (_name, answer, ending) => {
    expect(await run(JSON.stringify(answer))).toEqual({
      asleep: false,
      since: null,
      why: null,
      by: null,
      until: null,
      problem: `project-sleep.ts status ${ending}`,
    });
  });
});

describe("the sleep request", () => {
  it("takes a sleep with or without a reason, and a wake", () => {
    expect(parseProjectSleepRequest({ asleep: true })).toEqual({ asleep: true, why: null, until: null });
    expect(parseProjectSleepRequest({ asleep: true, why: "  release day " })).toEqual({ asleep: true, why: "release day", until: null });
    expect(parseProjectSleepRequest({ asleep: true, why: "" })).toEqual({ asleep: true, why: null, until: null });
    expect(parseProjectSleepRequest({ asleep: false })).toEqual({ asleep: false });
  });

  const NOW = new Date("2026-12-02T12:00:00.000Z");

  it("takes a future wake time with a Z or an offset, normalised to UTC", () => {
    const sleepUntil = (until: unknown) => parseProjectSleepRequest({ asleep: true, until }, NOW);
    expect(sleepUntil("2026-12-07T11:00:00.000Z")).toEqual({ asleep: true, why: null, until: "2026-12-07T11:00:00.000Z" });
    expect(sleepUntil("2026-12-07T11:00Z")).toMatchObject({ until: "2026-12-07T11:00:00.000Z" });
    expect(sleepUntil("2026-12-07T08:00:30-03:00")).toMatchObject({ until: "2026-12-07T11:00:30.000Z" });
    expect(sleepUntil(null)).toMatchObject({ until: null });
  });

  it.each([
    ["a past wake time", "2026-12-01T11:00:00.000Z"],
    ["a wake time of now", NOW.toISOString()],
    ["garbage", "tomorrow morning"],
    ["a bare local time", "2999-12-07T08:00"],
    ["an impossible date", "2999-02-31T08:00Z"],
    ["a number", 1796240356000],
    ["an object", { at: "2999-12-07T11:00Z" }],
  ])("refuses %s as until", (_name, until) => {
    expect(() => parseProjectSleepRequest({ asleep: true, until }, NOW)).toThrow();
  });

  it.each([
    ["no object", null],
    ["an array", []],
    ["no asleep", {}],
    ["asleep as text", { asleep: "true" }],
    ["why as a number", { asleep: true, why: 3 }],
    ["why on a wake", { asleep: false, why: "done" }],
    ["until on a wake", { asleep: false, until: "2999-12-07T11:00:00.000Z" }],
    ["two lines of why", { asleep: true, why: "one\ntwo" }],
    ["an overlong why", { asleep: true, why: "x".repeat(PROJECT_SLEEP_WHY_MAX + 1) }],
  ])("refuses %s", (_name, body) => {
    expect(() => parseProjectSleepRequest(body)).toThrow();
  });
});

describe("the sleep route", () => {
  const PROJECT = "loggd";
  const runtime: RuntimeSnapshot = {
    roster: coderRoster("ralph", "rafa"),
    loops: [],
    reconciliation: { orphaned: [], prunable: [] },
  };

  function serve(sleep: ProjectSleepAdapter) {
    const scope: ProjectScope = {
      project: { id: PROJECT, path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
      adapter: { read: vi.fn(async () => runtime) },
      sleep,
    };
    return createHandler({ projects: () => [scope], shell: "", clock: () => ({ nowMs: 0 }) });
  }

  const request = (method: string, body?: unknown) =>
    new Request(`http://127.0.0.1/api/p/${PROJECT}/sleep`, {
      method,
      headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });

  function fake(): ProjectSleepAdapter & { calls: string[] } {
    const calls: string[] = [];
    let view: ProjectSleepView = { asleep: false, since: null, why: null, by: null, until: null, problem: null };
    return {
      calls,
      status: async () => (calls.push("status"), view),
      sleep: async (why, until) => (
        calls.push(`sleep ${why}${until === null ? "" : ` until ${until}`}`),
        (view = { asleep: true, since: SINCE, why, by: "dashboard", until, problem: null })
      ),
      wake: async () => (calls.push("wake"), (view = { asleep: false, since: null, why: null, by: null, until: null, problem: null })),
    };
  }

  it("reads the status on GET", async () => {
    const sleep = fake();
    const response = await serve(sleep)(request("GET"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ asleep: false, since: null, why: null, by: null, until: null, problem: null });
    expect(sleep.calls).toEqual(["status"]);
  });

  it("sleeps and wakes on POST, answering the new view", async () => {
    const sleep = fake();
    const handler = serve(sleep);
    const slept = await handler(request("POST", { asleep: true, why: "deploy freeze" }));
    expect(slept.status).toBe(200);
    expect(await slept.json()).toMatchObject({ asleep: true, since: SINCE, why: "deploy freeze", by: "dashboard" });
    const woken = await handler(request("POST", { asleep: false }));
    expect(await woken.json()).toMatchObject({ asleep: false, since: null });
    expect(sleep.calls).toEqual(["sleep deploy freeze", "wake"]);
  });

  it("sleeps until a wake time, passing it to the CLI and answering it", async () => {
    const sleep = fake();
    const until = "2999-12-07T11:00:00.000Z";
    const slept = await serve(sleep)(request("POST", { asleep: true, until }));
    expect(slept.status).toBe(200);
    expect(await slept.json()).toMatchObject({ asleep: true, until });
    expect(sleep.calls).toEqual([`sleep null until ${until}`]);
  });

  it("normalises a short wake time before passing it on", async () => {
    const sleep = fake();
    const slept = await serve(sleep)(request("POST", { asleep: true, until: "2999-12-07T11:00Z" }));
    expect(await slept.json()).toMatchObject({ until: "2999-12-07T11:00:00.000Z" });
    expect(sleep.calls).toEqual(["sleep null until 2999-12-07T11:00:00.000Z"]);
  });

  it("answers a failed CLI as a 200 view with its problem", async () => {
    const handler = serve(adapterOver({ fallback: { status: 1, stdout: "", stderr: "no git common dir" } }).adapter);
    const response = await handler(request("POST", { asleep: true }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ asleep: false, problem: "no git common dir" });
  });

  it.each([
    ["not json", "{"],
    ["no asleep", { why: "x" }],
    ["why on a wake", { asleep: false, why: "x" }],
    ["a past until", { asleep: true, until: "2000-01-01T00:00:00.000Z" }],
    ["a garbage until", { asleep: true, until: "soon" }],
    ["a bare local until", { asleep: true, until: "2999-12-07T08:00" }],
    ["a non-string until", { asleep: true, until: 5 }],
    ["until on a wake", { asleep: false, until: "2999-12-07T11:00:00.000Z" }],
  ])(
    "refuses a body with %s as a 400, running nothing",
    async (_name, body) => {
      const sleep = fake();
      const response = await serve(sleep)(request("POST", body));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "ControlRequestError", message: expect.any(String) });
      expect(sleep.calls).toEqual([]);
    },
  );

  it("answers any other method 405, running nothing", async () => {
    const sleep = fake();
    const response = await serve(sleep)(request("DELETE"));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
    expect(sleep.calls).toEqual([]);
  });

  it("is not served for a project with no sleep adapter", async () => {
    const scope: ProjectScope = {
      project: { id: PROJECT, path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
      adapter: { read: vi.fn(async () => runtime) },
    };
    const handler = createHandler({ projects: () => [scope], shell: "", clock: () => ({ nowMs: 0 }) });
    expect((await handler(request("GET"))).status).toBe(404);
  });
});
