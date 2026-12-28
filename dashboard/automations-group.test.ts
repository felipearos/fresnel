// @vitest-environment node
/**
 * Automations' registry rows (`automations-group.ts`) and the adapter under
 * them, sent through the composed local handler (`createHandler`) over a fake
 * executor: the argv and stdin each row hands `automations.ts`, how its
 * answers and refusals come back, and the bodies the rows refuse before any
 * CLI runs. Nothing is spawned.
 */
import { describe, expect, it } from "vitest";

import type { AutomationSpecView } from "./contracts";
import { AUTOMATIONS_INSTALL_FALLBACK, createAutomationsAdapter } from "./automations-adapter";
import { createHarness } from "./cli-read";
import type { ExecResult, Invocation } from "./executor";
import { createHandler } from "./server";

const SPEC: AutomationSpecView = {
  id: null,
  name: "Nightly loop stop",
  project: "acme-shop",
  action: { kind: "loop", op: "stop", loops: ["rafa"] },
  schedule: "0 22 * * 1-5",
  timezone: "America/Santiago",
  graceMinutes: 60,
  precheck: null,
  enabled: true,
};

const AUTOMATION = { ...SPEC, id: "nightly-loop-stop", createdAt: "x", updatedAt: "x", nextRunAt: null, lastRun: null };

function harness(answer: (invocation: Invocation) => ExecResult) {
  const calls: Invocation[] = [];
  const adapter = createAutomationsAdapter({
    harness: createHarness({
      cliDir: "/harness",
      bunPath: "bun",
      exec: async (invocation) => {
        calls.push(invocation);
        return answer(invocation);
      },
      env: {},
    }),
  });
  const handler = createHandler({ projects: () => [], shell: "<html></html>", automations: adapter });
  const send = (method: string, path: string, body?: unknown) =>
    handler(new Request(`http://127.0.0.1${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  return { calls, send };
}

const ok = (value: unknown): ExecResult => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });

describe("GET /api/automations", () => {
  it("runs list --json in the harness and passes the view through", async () => {
    const { calls, send } = harness(() =>
      ok({ automations: [AUTOMATION, { no: "id" }], runs: [], timer: { active: true, lastTickAt: null, installCommand: "bun automations.ts install-timer" } }),
    );
    const response = await send("GET", "/api/automations");
    const body = await response.json();
    expect(calls).toEqual([
      { command: "bun", args: ["/harness/automations/automations.ts", "list", "--json"], cwd: "/harness", env: {}, timeoutMs: 30_000 },
    ]);
    expect(body.automations.map((entry: { id: string }) => entry.id)).toEqual(["nightly-loop-stop"]);
    expect(body.timer.active).toBe(true);
    expect(body.problem).toBeNull();
  });

  it("names the install command itself when the CLI does not", async () => {
    const { send } = harness(() => ok({ automations: [], runs: [] }));
    expect(await (await send("GET", "/api/automations")).json()).toEqual({
      automations: [],
      runs: [],
      timer: { active: false, lastTickAt: null, installCommand: AUTOMATIONS_INSTALL_FALLBACK },
      problem: null,
    });
  });

  it.each<[string, ExecResult, string]>([
    [
      "the CLI's own line, among others",
      { status: 1, stdout: "", stderr: "reading the config\nautomations: config unreadable\nusage: automations.ts list\n" },
      "config unreadable",
    ],
    ["no answer in time", { status: null, stdout: "", stderr: "" }, "automations.ts list did not finish"],
    ["an exit without a word", { status: 1, stdout: "", stderr: "" }, "automations.ts list exited 1 without saying why"],
    ["something other than JSON", { status: 0, stdout: "nope", stderr: "" }, "automations.ts list answered something other than JSON"],
    ["an array", ok([]), "automations.ts list printed an unexpected shape"],
    ["a missing list", ok({ automations: [] }), "automations.ts list printed no 'automations' or 'runs' list"],
  ])("answers %s as an empty view with its problem, never a 500", async (_name, result, problem) => {
    const { send } = harness(() => result);
    const response = await send("GET", "/api/automations");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ automations: [], runs: [], problem });
  });
});

describe("the writes", () => {
  it("hands a save's spec to the CLI on stdin, never argv", async () => {
    const { calls, send } = harness(() => ok({ automation: AUTOMATION }));
    const response = await send("POST", "/api/automations", SPEC);
    expect(response.status).toBe(200);
    expect((await response.json()).automation.id).toBe("nightly-loop-stop");
    expect(calls[0]!.args).toEqual(["/harness/automations/automations.ts", "save", "--json"]);
    expect(JSON.parse(calls[0]!.input!)).toEqual(SPEC);
  });

  it("answers the CLI's refusal as a 422 with its sentence", async () => {
    const { send } = harness(() => ({ status: 2, stdout: "", stderr: "automations: '0 25 * * *': hour 25 is out of range\n" }));
    const response = await send("POST", "/api/automations", SPEC);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "AutomationRefused", message: "'0 25 * * *': hour 25 is out of range" });
  });

  it.each<[string, ExecResult, string]>([
    ["a fault on the host", { status: 1, stdout: "", stderr: "automations: ENOSPC: no space left on device\n" }, "ENOSPC: no space left on device"],
    ["no answer in time", { status: null, stdout: "", stderr: "" }, "automations.ts save did not finish"],
    ["a bad answer", ok({ automation: { name: "no id" } }), "automations.ts save printed no 'automation'"],
  ])("answers %s as a 502, not as the operator's mistake", async (_name, result, message) => {
    const { send } = harness(() => result);
    const response = await send("POST", "/api/automations", SPEC);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "AutomationFailed", message });
  });

  it.each([
    ["/api/automations/remove", "automations.ts remove did not say it removed the automation"],
    ["/api/automations/run", "automations.ts run printed no 'run'"],
  ])("%s fails when the CLI does not say it was done", async (path, message) => {
    const { send } = harness(() => ok({ removed: "yes" }));
    const response = await send("POST", path, { id: "a1" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "AutomationFailed", message });
  });

  it.each([
    ["/api/automations/remove", { id: "a1" }, ["remove", "--json", "--id", "a1"], { removed: true }],
    ["/api/automations/enabled", { id: "a1", enabled: false }, ["disable", "--json", "--id", "a1"], { automation: AUTOMATION }],
    ["/api/automations/enabled", { id: "a1", enabled: true }, ["enable", "--json", "--id", "a1"], { automation: AUTOMATION }],
    ["/api/automations/run", { id: "a1" }, ["run", "--json", "--id", "a1"], { run: { id: "a1-3" } }],
  ])("%s %o runs %o", async (path, body, argv, answer) => {
    const { calls, send } = harness(() => ok(answer));
    const response = await send("POST", path, body);
    expect(response.status).toBe(200);
    expect(calls[0]!.args).toEqual(["/harness/automations/automations.ts", ...argv]);
    expect(calls[0]!.timeoutMs).toBe(30_000);
  });

  it("refuses a bad id before any CLI runs", async () => {
    const { calls, send } = harness(() => ok({}));
    for (const id of ["../x", "--all", "", "A B"]) {
      expect((await send("POST", "/api/automations/run", { id })).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("answers 405 to another method, and 404 to another path", async () => {
    const { send } = harness(() => ok({}));
    const wrong = await send("GET", "/api/automations/run");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("POST");
    expect((await send("GET", "/api/automationsx")).status).toBe(404);
  });
});

describe("POST /api/automations narrows its body to a spec", () => {
  it("takes a prompt spec, a blank base as the default branch and a blank precheck as none", async () => {
    const { calls, send } = harness(() => ok({ automation: AUTOMATION }));
    const response = await send("POST", "/api/automations", {
      ...SPEC,
      project: null,
      action: { kind: "prompt", prompt: " /improve ", runner: "codex", base: "  ", keepWorkspace: true },
      precheck: { command: " ", timeoutSeconds: 60 },
    });
    expect(response.status).toBe(200);
    const spec = JSON.parse(calls[0]!.input!) as AutomationSpecView;
    expect(spec.action).toEqual({ kind: "prompt", prompt: "/improve", runner: "codex", base: null, keepWorkspace: true });
    expect(spec.precheck).toBeNull();
    expect(spec.project).toBeNull();
  });

  it("passes on the repository a prompt runs in", async () => {
    const { calls, send } = harness(() => ok({ automation: AUTOMATION }));
    const action = { kind: "prompt", prompt: "/improve", runner: "codex", base: null, keepWorkspace: false, repo: "web" };
    await send("POST", "/api/automations", { ...SPEC, action });
    expect(JSON.parse(calls[0]!.input!).action).toEqual(action);
  });

  it.each([
    ["no name", { ...SPEC, name: " " }],
    ["a two-line name", { ...SPEC, name: "a\nb" }],
    ["an unknown op", { ...SPEC, action: { kind: "loop", op: "reap", loops: [] } }],
    ["a loop name with a slash", { ...SPEC, action: { kind: "loop", op: "stop", loops: ["../x"] } }],
    ["an unknown runner", { ...SPEC, action: { kind: "prompt", prompt: "x", runner: "gpt", base: null, keepWorkspace: false } }],
    ["a base that is a flag", { ...SPEC, action: { kind: "prompt", prompt: "x", runner: "claude", base: "--force", keepWorkspace: false } }],
    ["a grace over a week", { ...SPEC, graceMinutes: 10_081 }],
    ["a precheck timeout over the cap", { ...SPEC, precheck: { command: "true", timeoutSeconds: 601 } }],
    ["no enabled", { ...SPEC, enabled: undefined }],
  ])("refuses %s", async (_why, body) => {
    const { calls, send } = harness(() => ok({ automation: AUTOMATION }));
    expect((await send("POST", "/api/automations", body)).status).toBe(400);
    expect(calls).toEqual([]);
  });
});
