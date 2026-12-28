// @vitest-environment node
/** The command each change of a project's repositories runs, and what is made of its answer (#926). */
import { describe, expect, it } from "vitest";

import { createHarness } from "./cli-read";
import type { Env, ProjectReposRequest } from "./contracts";
import type { ExecResult, Executor, Invocation } from "./executor";
import { createProjectReposAdapter, projectReposArgs } from "./project-repos-adapter";

const adapterOver = (exec: Executor, env: Env = {}) =>
  createProjectReposAdapter({ harness: createHarness({ cliDir: "/harness", bunPath: "bun", exec, env }), root: "/srv/acme-api" });

describe("the argv of a change", () => {
  it("puts what was typed after `--`, or in an option's own word, so it cannot be read as an option", () => {
    const cases: [ProjectReposRequest, string[]][] = [
      [{ action: "rename", name: "--json" }, ["--json", "--", "--json"]],
      [{ action: "add", path: "/srv/acme-web" }, ["--json", "--", "/srv/acme-web"]],
      [
        { action: "add", path: "/srv/acme-web", key: "--x", label: "web only", homeKey: "api", homeLabel: "repo:api", dryRun: true },
        ["--json", "--dry-run", "--key=--x", "--label=web only", "--home-key=api", "--home-label=repo:api", "--", "/srv/acme-web"],
      ],
      [{ action: "cap", max: 6 }, ["--json", "--", "6"]],
      [{ action: "cap", max: null, dryRun: true }, ["--json", "--dry-run", "--", "none"]],
      [{ action: "remove", key: "-web", dryRun: true }, ["--json", "--dry-run", "--", "-web"]],
      [{ action: "route", ticket: 12, repo: "web" }, ["--json", "--", "12", "web"]],
    ];
    for (const [request, argv] of cases) expect(projectReposArgs(request)).toEqual(argv);
  });
});

describe("the answer to a change", () => {
  const seen: Invocation[] = [];
  const run = (result: Partial<ExecResult>) =>
    adapterOver(
      async (invocation) => {
        seen.push(invocation);
        return { status: 0, stdout: "", stderr: "", ...result };
      },
      { RALPH_PROJECT: "/srv/another", RALPH_PROJECT_ID: "another", KEPT: "yes" },
    ).run({ action: "remove", key: "web" });
  const said = (answer: Record<string, unknown>): string => JSON.stringify({ ok: true, dryRun: false, refusals: [], steps: [], notes: [], project: null, ...answer });

  it("is run in the project's checkout, whatever project the server was started in", async () => {
    await run({ stdout: said({}) });
    expect(seen).toEqual([
      { command: "bun", cwd: "/srv/acme-api", args: ["/harness/projects/projects.ts", "remove", "--json", "--", "web"], env: { KEPT: "yes" }, timeoutMs: 230_000 },
    ]);
    // toEqual ignores an undefined key, and a variable set to undefined is still one too many.
    expect(Object.keys(seen[0]!.env)).toEqual(["KEPT"]);
  });

  it("puts an agent on the project's roster, or takes it off, and sets the tracker, each after `--` (#927, #928)", async () => {
    const calls: string[][] = [];
    const adapter = adapterOver(async ({ args }) => {
      calls.push(args.slice(1));
      return { status: 0, stdout: said({}), stderr: "" };
    });
    expect(await adapter.loop({ add: "nova", role: "coder" }, true)).toMatchObject({ ok: true });
    await adapter.loop({ add: "tia", role: "triager" }, false);
    await adapter.loop({ remove: "-nova" }, false);
    await adapter.tracker({ kind: "linear", team: "ACM" });
    await adapter.tracker(null);
    expect(calls).toEqual([
      ["add-loop", "--json", "--dry-run", "--role=coder", "--", "nova"],
      ["add-loop", "--json", "--role=triager", "--", "tia"],
      ["remove-loop", "--json", "--", "-nova"],
      ["tracker", "--json", "--", '{"kind":"linear","team":"ACM"}'],
      ["tracker", "--json", "--", "github"],
    ]);
  });

  it("carries the steps, the notes and the repositories, or every refusal", async () => {
    const project = { id: "acme", repos: [{ key: "api", slug: "example-org/acme-api", label: "repo:api", path: "/srv/acme-api" }, { key: 7 }] };
    expect(await run({ stdout: said({ steps: ["a"], notes: ["b"], project }) })).toEqual({
      ok: true,
      value: { dryRun: false, steps: ["a"], notes: ["b"], repos: [{ key: "api", slug: "example-org/acme-api", label: "repo:api" }] },
    });
    expect(await run({ status: 1, stdout: said({ ok: false, refusals: ["one", "two"] }) })).toEqual({ ok: false, refusals: ["one", "two"] });
  });

  it("never reads as done when it did not say so", async () => {
    const unfinished = "projects.ts remove did not finish. Run it again: it goes on where it stopped";
    const cases: [Partial<ExecResult>, string][] = [
      [{ status: null }, unfinished],
      // What the real executor says for a child it killed in silence.
      [{ status: null, stderr: "Command failed: bun /harness/projects/projects.ts remove" }, unfinished],
      [{ status: null, stderr: "projects: labelling 12 tickets\n" }, `${unfinished}: labelling 12 tickets`],
      // Killed after it had answered: it may not have released the project's lock.
      [{ status: null, stdout: said({}), stderr: "a warning\n" }, unfinished],
      [{ status: 2, stderr: "projects: unknown option --x\nusage: …\n" }, "unknown option --x"],
      [{ status: 2, stderr: "usage: bun projects/projects.ts show\n       | remove <key>\n" }, "| remove <key>"],
      [{ status: 1 }, "projects.ts remove exited 1 without saying why"],
      [{ status: 1, stdout: "[]" }, "projects.ts remove exited 1 without saying why"],
      [{ status: 1, stdout: "[]", stderr: "projects: no such repository\n" }, "no such repository"],
      [{ stdout: "nope", stderr: "a warning\n" }, "projects.ts remove answered something other than JSON"],
      [{ stdout: "[]", stderr: "a warning\n" }, "projects.ts remove printed an unexpected shape"],
      [{ stdout: said({ steps: "a" }) }, "projects.ts remove printed an unexpected shape"],
      [{ status: 1, stdout: said({}), stderr: "a warning\n" }, "projects.ts remove exited 1"],
      [{ stdout: said({ ok: false }) }, "projects.ts remove exited 0"],
    ];
    for (const [result, failed] of cases) expect(await run(result)).toEqual({ ok: false, failed });
  });
});
