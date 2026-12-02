// @vitest-environment node
/**
 * The project's Connectors, from the page's side (#159): the route through
 * the real handler over the adapter and a recording executor — what crosses
 * the process boundary, how the CLI's report is narrowed, and that a failed
 * read is still a 200 view. Nothing here spawns: `connectors.ts` is the
 * harness's, faked by the executor.
 */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { createConnectorsAdapter } from "./connectors-adapter";
import { coderRoster, type ConnectorsView, type RuntimeSnapshot } from "./contracts";
import type { Answer } from "./recording-executor";
import { createRecordingExecutor } from "./recording-executor";
import { createHandler, type ProjectScope } from "./server";

const HARNESS = "/opt/ralph";
const ROOT = "/home/dev/acme";
const CONFIG_CHECKOUT = "/home/dev/acme-loop";
const PROJECT = "acme";
const SCRIPT = join(HARNESS, "connectors", "connectors.ts");

const REPORT = {
  project: "example-org/acme",
  slots: [
    {
      id: "tracker",
      title: "Tracker",
      connectors: [
        {
          id: "github",
          slot: "tracker",
          name: "GitHub Issues",
          builtin: true,
          state: "connected",
          as: "acme-bot",
          detail: "gh is signed in",
          // Never part of the contract: must not reach the page.
          token: "ghp_secret",
        },
        { id: "linear", slot: "tracker", name: "Linear", builtin: true, state: "sideways", as: null, detail: "" },
      ],
    },
  ],
  problems: ["the dotenv file is missing"],
  token: "top-level-secret",
};

const ok = (body: unknown) => ({ status: 0, stdout: typeof body === "string" ? body : JSON.stringify(body), stderr: "" });

const runtime: RuntimeSnapshot = { roster: coderRoster("ralph"), loops: [], reconciliation: { orphaned: [], prunable: [] } };

function serve(answer: Answer) {
  const recorder = createRecordingExecutor({ fallback: answer });
  const scope: ProjectScope = {
    project: { id: PROJECT, path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
    adapter: { read: vi.fn(async () => runtime) },
    connectors: createConnectorsAdapter({
      cliDir: HARNESS,
      root: ROOT,
      project: PROJECT,
      bunPath: "/bin/bun",
      exec: recorder.exec,
      configCheckout: () => CONFIG_CHECKOUT,
    }),
  };
  return { recorder, handler: createHandler({ projects: () => [scope], shell: "", clock: () => ({ nowMs: 0 }) }) };
}

const request = (method = "GET") =>
  new Request(`http://127.0.0.1/api/p/${PROJECT}/connectors`, {
    method,
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: "{}" }),
  });

describe("GET /api/connectors", () => {
  it("runs exactly the declared surface in the config checkout", async () => {
    const { recorder, handler } = serve(ok(REPORT));
    expect((await handler(request())).status).toBe(200);
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]!.invocation).toMatchObject({ command: "/bin/bun", args: [SCRIPT, "--json"], cwd: CONFIG_CHECKOUT });
    // The credentials the CLI reads are filed under the project id, so it is named, never guessed from the checkout.
    expect(recorder.calls[0]!.invocation.env).toMatchObject({ RALPH_PROJECT_ID: PROJECT });
  });

  it("passes the report through narrowed, dropping fields outside the contract", async () => {
    const { handler } = serve(ok(REPORT));
    const response = await handler(request());
    const text = await response.clone().text();
    expect(text).not.toContain("secret");
    expect((await response.json()) as ConnectorsView).toEqual({
      project: "example-org/acme",
      slots: [
        {
          id: "tracker",
          title: "Tracker",
          connectors: [
            { id: "github", slot: "tracker", name: "GitHub Issues", builtin: true, state: "connected", as: "acme-bot", detail: "gh is signed in" },
            // A state the page does not know is one it cannot vouch for.
            { id: "linear", slot: "tracker", name: "Linear", builtin: true, state: "unknown", as: null, detail: "" },
          ],
        },
      ],
      problems: ["the dotenv file is missing"],
    });
  });

  it.each([
    ["a non-zero exit", { status: 3, stdout: "", stderr: "no project root" }, /exited 3: no project root/],
    ["a run that never finished", { status: null, stdout: "", stderr: "timed out" }, /did not finish: timed out/],
    ["garbage on stdout", ok("not json"), /did not print JSON/],
    ["JSON of the wrong shape", ok({ slots: "nope" }), /unexpected shape/],
    ["an executor that rejects", { throw: new Error("spawn bun ENOENT") }, /ENOENT/],
  ] as const)("answers %s with a 200 view and a problem", async (_name, answer, problem) => {
    const { handler } = serve(answer as Answer);
    const response = await handler(request());
    expect(response.status).toBe(200);
    const view = (await response.json()) as ConnectorsView;
    expect(view.project).toBe(PROJECT);
    expect(view.slots).toEqual([]);
    expect(view.problems).toHaveLength(1);
    expect(view.problems[0]).toMatch(problem);
  });

  it("leaves a malformed slot out with a problem naming its place, never its content", async () => {
    const { handler } = serve(ok({ ...REPORT, slots: [{ title: "acme-planted-slot" }, REPORT.slots[0]] }));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots.map((slot) => slot.id)).toEqual(["tracker"]);
    expect(view.problems).toEqual(["the dotenv file is missing", "connectors.ts printed a malformed slot (entry 1) and left it out"]);
    expect(JSON.stringify(view)).not.toContain("acme-planted-slot");
  });

  it("leaves a malformed connector out with a problem naming its slot and place, never its content", async () => {
    const [github] = REPORT.slots[0]!.connectors;
    const slots = [{ id: "tracker", title: "Tracker", connectors: [github, { id: "acme-planted-connector", state: "connected" }] }];
    const { handler } = serve(ok({ ...REPORT, slots }));
    const view = (await (await handler(request())).json()) as ConnectorsView;
    expect(view.slots[0]!.connectors.map((connector) => connector.id)).toEqual(["github"]);
    expect(view.problems).toEqual(["the dotenv file is missing", "connectors.ts printed a malformed connector in slot tracker (entry 2) and left it out"]);
    expect(JSON.stringify(view)).not.toContain("acme-planted-connector");
  });

  it("refuses anything but GET with a 405 and runs nothing", async () => {
    const { recorder, handler } = serve(ok(REPORT));
    const response = await handler(request("POST"));
    expect(response.status).toBe(405);
    expect(recorder.calls).toHaveLength(0);
  });
});
