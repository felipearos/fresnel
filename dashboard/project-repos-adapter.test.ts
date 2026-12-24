// @vitest-environment node
/** The command each change of a project's repositories runs, and what is made of its answer (#926). */
import { describe, expect, it } from "vitest";

import type { ProjectReposRequest } from "./contracts";
import type { ExecResult, Invocation } from "./executor";
import { createProjectReposAdapter, projectReposArgs } from "./project-repos-adapter";

describe("the argv of a change", () => {
  it("puts what was typed after `--`, or in an option's own word, so it cannot be read as an option", () => {
    const cases: [ProjectReposRequest, string[]][] = [
      [{ action: "rename", name: "--json" }, ["rename", "--json", "--", "--json"]],
      [{ action: "add", path: "/srv/acme-web" }, ["add", "--json", "--", "/srv/acme-web"]],
      [
        { action: "add", path: "/srv/acme-web", key: "--x", label: "web only", homeKey: "api", homeLabel: "repo:api", dryRun: true },
        ["add", "--json", "--dry-run", "--key=--x", "--label=web only", "--home-key=api", "--home-label=repo:api", "--", "/srv/acme-web"],
      ],
      [{ action: "cap", max: 6 }, ["cap", "--json", "--", "6"]],
      [{ action: "cap", max: null, dryRun: true }, ["cap", "--json", "--dry-run", "--", "none"]],
      [{ action: "remove", key: "-web", dryRun: true }, ["remove", "--json", "--dry-run", "--", "-web"]],
      [{ action: "route", ticket: 12, repo: "web" }, ["route", "--json", "--", "12", "web"]],
    ];
    for (const [request, argv] of cases) expect(projectReposArgs(request)).toEqual(argv);
  });
});

describe("the answer to a change", () => {
  const seen: Invocation[] = [];
  const run = (result: Partial<ExecResult>) =>
    createProjectReposAdapter({
      cliDir: "/harness",
      root: "/srv/acme-api",
      bunPath: "bun",
      env: { RALPH_PROJECT: "/srv/another", RALPH_PROJECT_ID: "another", KEPT: "yes" },
      exec: async (invocation) => {
        seen.push(invocation);
        return { status: 0, stdout: "", stderr: "", ...result };
      },
    }).run({ action: "remove", key: "web" });
  const said = (answer: Record<string, unknown>): string => JSON.stringify({ ok: true, dryRun: false, refusals: [], steps: [], notes: [], project: null, ...answer });

  it("is run in the project's checkout, whatever project the server was started in", async () => {
    await run({ stdout: said({}) });
    expect(seen[0]).toMatchObject({ command: "bun", cwd: "/srv/acme-api", args: ["/harness/projects/projects.ts", "remove", "--json", "--", "web"] });
    expect(seen[0]!.env).toMatchObject({ KEPT: "yes" });
    expect(Object.keys(seen[0]!.env).filter((name) => name.startsWith("RALPH_PROJECT"))).toEqual([]);
  });

  it("puts an agent on the project's roster, or takes it off, and sets the tracker, each after `--` (#927, #928)", async () => {
    const calls: string[][] = [];
    const adapter = createProjectReposAdapter({
      cliDir: "/harness", root: "/srv/acme-api", bunPath: "bun", env: {},
      exec: async ({ args }) => {
        calls.push(args.slice(1));
        return { status: 0, stdout: said({}), stderr: "" };
      },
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
    const cases: [Partial<ExecResult>, RegExp][] = [
      [{ status: null }, /did not finish. Run it again/],
      [{ status: 2, stderr: "projects: bad\nusage: …\n" }, /exited 2 with no answer: usage/],
      [{ stdout: "[]" }, /unexpected shape/],
      [{ stdout: said({ steps: "a" }) }, /unexpected shape/],
      [{ status: 1, stdout: said({}) }, /exited 1/],
      [{ stdout: said({ ok: false }) }, /exited 0/],
    ];
    for (const [result, why] of cases) expect(await run(result), String(why)).toMatchObject({ ok: false, failed: expect.stringMatching(why) });
  });
});
