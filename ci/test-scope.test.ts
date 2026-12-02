import { describe, expect, it } from "vitest";

import { ALWAYS_RUN, type Change, type ScopeInput, testScope } from "./test-scope";

const change = (path: string, status: Change["status"] = "M"): Change => ({ path, status });

const input = (overrides: Partial<ScopeInput>): ScopeInput => ({
  branch: "remi/105-x",
  changes: [change("dashboard/ui/settings.tsx")],
  namedBy: () => [],
  ...overrides,
});

describe("testScope", () => {
  it("runs everything on main and on a merge-queue branch: they gate main", () => {
    expect(testScope(input({ branch: "main" }))).toMatchObject({ mode: "full" });
    expect(testScope(input({ branch: "mergify/merge-queue/abc123" }))).toMatchObject({ mode: "full" });
  });

  it("runs only what a TypeScript change can reach on any other branch", () => {
    const scope = testScope(input({}));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/ui/settings.tsx", ...ALWAYS_RUN] });
  });

  it("adds a test file that names a changed file as text, which no import graph shows", () => {
    const scope = testScope(
      input({
        changes: [change("dashboard/adapter.ts")],
        namedBy: (path) => (path === "dashboard/adapter.ts" ? ["dashboard/adapter-claims.test.ts"] : []),
      }),
    );
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/adapter.ts", "dashboard/adapter-claims.test.ts", ...ALWAYS_RUN] });
  });

  it("runs everything when a script or a test helper names a changed file: it runs that file outside the graph", () => {
    for (const namer of ["ralph.sh", "runners/delegate.py", "test-support/test-ralph-fixture.ts"]) {
      const scope = testScope(input({ changes: [change("loop/phase.ts")], namedBy: () => [namer] }));
      expect(scope).toEqual({ mode: "full", reason: `loop/phase.ts is named by ${namer}` });
    }
  });

  it("follows a stylesheet through the import graph like a module", () => {
    expect(testScope(input({ changes: [change("dashboard/ui/globals.css")] }))).toEqual({
      mode: "affected",
      related: ["dashboard/ui/globals.css", ...ALWAYS_RUN],
    });
  });

  it("runs everything for a change outside TypeScript, CSS and Markdown", () => {
    for (const path of ["ralph.sh", "usage/usage.py", "models/models.json", "bun.lock", ".buildkite/pipeline.yml"]) {
      expect(testScope(input({ changes: [change(path)] }))).toMatchObject({ mode: "full" });
    }
  });

  it("runs everything for the suite's own configuration and setup", () => {
    for (const path of ["vitest.config.ts", "package.json", "tsconfig.json", "test-support/test-scratch.ts"]) {
      expect(testScope(input({ changes: [change(path)] }))).toMatchObject({ mode: "full" });
    }
  });

  it("runs everything when a file is deleted or renamed: what imported it is gone from the graph", () => {
    expect(testScope(input({ changes: [change("loop/old.ts", "D")] }))).toMatchObject({ mode: "full" });
    expect(testScope(input({ changes: [change("loop/new.ts", "R")] }))).toMatchObject({ mode: "full" });
  });

  it("treats Markdown as text: only the tests that name it, and the guards", () => {
    const scope = testScope(
      input({
        changes: [change("dashboard/README.md")],
        namedBy: (path) => (path === "dashboard/README.md" ? ["dashboard/docs.test.ts"] : []),
      }),
    );
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/docs.test.ts", ...ALWAYS_RUN] });
  });

  it("runs everything for a prompt, which the supervisor reads at run time", () => {
    expect(testScope(input({ changes: [change("prompts/coder.md")] }))).toMatchObject({ mode: "full" });
  });

  it("ignores journal and learnings, and still runs the guards", () => {
    const scope = testScope(input({ changes: [change("journal/remi/1.md"), change("learnings/x.md")] }));
    expect(scope).toEqual({ mode: "affected", related: [...ALWAYS_RUN] });
  });

  it("lists each path once", () => {
    const scope = testScope(
      input({
        changes: [change("dashboard/a.ts"), change("dashboard/a.test.ts")],
        namedBy: () => ["dashboard/a.test.ts"],
      }),
    );
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/a.ts", "dashboard/a.test.ts", ...ALWAYS_RUN] });
  });
});
