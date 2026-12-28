// @vitest-environment node
/**
 * Filing a learning as a ticket, from the page's side: the adapter against a
 * recording executor (what crosses the process boundary, and how each answer
 * the CLI may give is narrowed), then the route's validation. Nothing here
 * spawns: `review/findings.ts` is the harness's, faked by the executor.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createHarness } from "./cli-read";
import { createLearningsFileAdapter } from "./learnings-file-adapter";
import { parseLearningsFileRequest } from "./learnings-file-group";
import { createRecordingExecutor, type Answer } from "./recording-executor";
import { createHandler, type ProjectScope } from "./server";

const HARNESS = "/opt/ralph";
/** The checkout the page reads learnings from: not always the one the CLI is run from. */
const JOURNAL = "/opt/ralph-journal";
const ROOT = "/home/dev/loggd";
const URL = "https://github.com/felipearos/loggd/issues/2901";
const ok = (body: unknown) => ({ status: 0, stdout: `${JSON.stringify(body)}\n`, stderr: "" });

function adapterOver(answer: Answer) {
  const recorder = createRecordingExecutor({ fallback: answer });
  const harness = createHarness({ cliDir: HARNESS, bunPath: "/bin/bun", exec: recorder.exec, env: {} });
  return { adapter: createLearningsFileAdapter({ harness, root: ROOT, journal: JOURNAL }), calls: recorder.calls };
}

describe("the learnings-file adapter", () => {
  const file = (answer: Answer) => adapterOver(answer).adapter.file("ssh-key", "project");

  it("runs one verb for one entry in the project's checkout, publishing into the harness it reads", async () => {
    const { adapter, calls } = adapterOver(ok({ version: 1, slug: "ssh-key", url: URL }));
    expect(await adapter.file("ssh-key", "project")).toEqual({ slug: "ssh-key", url: URL, problem: null });
    expect(calls.map(({ invocation }) => invocation)).toEqual([
      {
        command: "/bin/bun",
        args: [join(HARNESS, "review/findings.ts"), "file", "ssh-key", "--scope", "project"],
        cwd: ROOT,
        env: { RALPH_JOURNAL_HOME: JOURNAL },
        timeoutMs: 240_000,
      },
    ]);
    // toEqual ignores an undefined key: the project's checkout is not named as a state root.
    expect(Object.keys(calls[0]!.invocation.env)).toEqual(["RALPH_JOURNAL_HOME"]);
  });

  it.each<[string, Answer, string]>([
    [
      "a refusal's own line, without the CLI's prefix",
      { status: 1, stdout: "", stderr: 'learning revised: …\nfindings: Error: ssh-key: its Fix already reads "#2818"\nleft the draft\n' },
      'ssh-key: its Fix already reads "#2818"',
    ],
    [
      "every problem of a config the CLI cannot read",
      { status: 1, stdout: "", stderr: "findings: ProjectConfigError: config.json is invalid:\n  - 'repo' is missing\n  - 'loops' is empty\n" },
      "ProjectConfigError: config.json is invalid: 'repo' is missing; 'loops' is empty",
    ],
    ["no answer in time", { status: null, stdout: "", stderr: "" }, "findings.ts file did not finish"],
    ["an exit without a word", { status: 1, stdout: "", stderr: "" }, "findings.ts file exited 1 without saying why"],
    ["something other than JSON", { status: 0, stdout: "nope", stderr: "" }, "findings.ts file answered something other than JSON"],
    ["another version", ok({ version: 2, slug: "ssh-key" }), 'findings.ts file printed an unexpected shape: {"version":2,"slug":"ssh-key"}'],
    ["no slug", ok({ version: 1, url: null }), 'findings.ts file printed an unexpected shape: {"version":1,"url":null}'],
    ["another entry's answer", ok({ version: 1, slug: "other", url: URL }), "findings.ts file printed an unexpected shape: an answer for 'other'"],
  ])("reads %s as the problem, with no ticket", async (_name, answer, problem) => {
    expect(await file(answer)).toEqual({ slug: "ssh-key", url: null, problem });
  });

  it("says queued, not filed, when the publish landed without a ticket, and passes on only a GitHub address", async () => {
    const queued = { slug: "ssh-key", url: null, problem: null };
    expect(await file(ok({ version: 1, slug: "ssh-key", url: null }))).toEqual(queued);
    expect(await file(ok({ version: 1, slug: "ssh-key", url: "javascript:alert(1)" }))).toEqual(queued);
  });
});

describe("the learnings-file route", () => {
  it("takes a slug and a scope, and nothing that is not one", () => {
    expect(parseLearningsFileRequest({ slug: "ssh-key", scope: "harness" })).toEqual({ slug: "ssh-key", scope: "harness" });
    expect(() => parseLearningsFileRequest({ slug: "--scope", scope: "project" })).toThrow(/slug/);
    expect(() => parseLearningsFileRequest({ slug: "ssh-key", scope: "both" })).toThrow(/scope/);
    expect(() => parseLearningsFileRequest([])).toThrow(/JSON object/);
  });

  it("answers POST only, and a bad body as a 400 before the CLI runs", async () => {
    let ran = 0;
    const learningsFile = { file: async (slug: string) => ((ran += 1), { slug, url: URL, problem: null }) };
    const scope: ProjectScope = {
      project: { id: "loggd", path: ROOT, addedAt: "2026-10-01T00:00:00.000Z", source: "local" },
      adapter: {
        read: async () => {
          throw new Error("not in this test");
        },
      },
      learningsFile,
    };
    const handler = createHandler({ projects: () => [scope], shell: "<html>shell</html>" });
    const at = "http://127.0.0.1/api/p/loggd/learnings/file";
    const headers = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
    expect((await handler(new Request(at, { headers }))).status).toBe(405);
    const bad = new Request(at, { method: "POST", headers, body: JSON.stringify({ slug: "Bad Slug", scope: "project" }) });
    expect((await handler(bad)).status).toBe(400);
    expect(ran).toBe(0);
    const good = new Request(at, { method: "POST", headers, body: JSON.stringify({ slug: "ssh-key", scope: "project" }) });
    const answer = await handler(good);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ slug: "ssh-key", url: URL, problem: null });
  });
});
