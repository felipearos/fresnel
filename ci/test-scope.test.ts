import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { ALWAYS_RUN, type Change, DEMO_BROWSER, demoInputs, importGraph, namedByInTree, namesFile, type ScopeInput, SHELL_BUILD, testScope, withoutMkdir } from "./test-scope";

subprocessSuite("runs git, and the selector with bun");

const change = (path: string, status: Change["status"] = "M"): Change => ({ path, status });

/** A tree given as who names and who imports what; anything not listed is named and imported by nothing. */
const input = (
  changes: Change[],
  tree: { named?: Record<string, string[]>; imported?: Record<string, string[]>; demo?: string[] } = {},
): ScopeInput => ({
  changes,
  namedBy: (path) => tree.named?.[path] ?? [],
  importers: (path) => tree.imported?.[path] ?? [],
  inDemo: (path) => tree.demo?.includes(path) ?? false,
});

describe("testScope", () => {
  it("runs what a TypeScript change can reach, and the guards", () => {
    expect(testScope(input([change("loop/speed.ts")]))).toEqual({ mode: "affected", related: ["loop/speed.ts", ...ALWAYS_RUN] });
  });

  it("adds a test that names a changed file as text, which no import graph shows", () => {
    const scope = testScope(input([change("dashboard/adapter.ts")], { named: { "dashboard/adapter.ts": ["dashboard/adapter-claims.test.ts"] } }));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/adapter.ts", "dashboard/adapter-claims.test.ts", ...ALWAYS_RUN] });
  });

  it("runs everything when a script or a test helper names a changed file", () => {
    for (const namer of ["ralph.sh", "runners/delegate.py", "test-support/test-ralph-fixture.ts"]) {
      const scope = testScope(input([change("loop/phase.ts")], { named: { "loop/phase.ts": [namer] }, demo: ["loop/phase.ts"] }));
      expect(scope).toEqual({ mode: "full", reason: `loop/phase.ts is reached by ${namer}` });
    }
  });

  it("runs everything when a script runs a module that imports the changed file", () => {
    // ralph.sh runs `bun loop/loop-state.ts`, which imports loop/timeline.ts.
    const scope = testScope(
      input([change("loop/timeline.ts")], {
        named: { "loop/timeline.ts": ["loop/timeline.test.ts"], "loop/loop-state.ts": ["ralph.sh"] },
        imported: { "loop/timeline.ts": ["loop/loop-state.ts"] },
        demo: ["loop/timeline.ts"],
      }),
    );
    expect(scope).toEqual({ mode: "full", reason: "loop/timeline.ts is reached by ralph.sh (through loop/loop-state.ts)" });
  });

  it("follows TypeScript that runs the changed file as a process", () => {
    // frontier-gate.ts spawns `bun claims/park-probe.ts`; the gate is run by a script.
    const scope = testScope(
      input([change("claims/park-probe.ts")], {
        named: { "claims/park-probe.ts": ["frontier/frontier-gate.ts"], "frontier/frontier-gate.ts": ["ralph.sh"] },
        demo: ["claims/park-probe.ts"],
      }),
    );
    expect(scope).toMatchObject({ mode: "full", reason: expect.stringContaining("through frontier/frontier-gate.ts") });
  });

  it("adds the tests found on the way up, and the modules passed through", () => {
    const scope = testScope(
      input([change("dashboard/format.ts")], {
        named: { "dashboard/view.ts": ["dashboard/view-text.test.ts"] },
        imported: { "dashboard/format.ts": ["dashboard/view.ts"] },
      }),
    );
    expect(scope).toEqual({
      mode: "affected",
      related: ["dashboard/format.ts", "dashboard/view.ts", "dashboard/view-text.test.ts", ...ALWAYS_RUN],
    });
  });

  it("adds a test that imports a module on the way up, without walking up from the test", () => {
    const scope = testScope(
      input([change("dashboard/adapter.ts")], {
        imported: { "dashboard/adapter.ts": ["end-to-end.test.ts"] },
        named: { "end-to-end.test.ts": ["evals/judge-opencode.sh"] },
      }),
    );
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/adapter.ts", "end-to-end.test.ts", ...ALWAYS_RUN] });
  });

  it("leaves out the demo's browser suites when a script reaches a change the demo is not built of", () => {
    const named = { "loop/phase.ts": ["ralph.sh"] };
    const most = { mode: "most", reason: "loop/phase.ts is reached by ralph.sh", skip: [...DEMO_BROWSER] };
    expect(testScope(input([change("loop/phase.ts")], { named, demo: [] }))).toEqual(most);
    // One changed file of the demo is enough to run them, wherever it stands in the list.
    for (const changes of [["loop/phase.ts", "records/learnings.ts"], ["records/learnings.ts", "loop/phase.ts"]]) {
      expect(testScope(input(changes.map((path) => change(path)), { named, demo: ["records/learnings.ts"] }))).toMatchObject({ mode: "full" });
    }
  });

  it("runs the demo's browser suites for a change it is built of outside its folders, though no script reaches it", () => {
    const path = "dashboard/aggregate.ts";
    expect(testScope(input([change(path)], { demo: [path] }))).toEqual({ mode: "affected", related: [...DEMO_BROWSER, path, ...ALWAYS_RUN] });
    expect(testScope(input([change(path)]))).toEqual({ mode: "affected", related: [path, ...ALWAYS_RUN] });
    // A test is in no bundle.
    const test = "dashboard/aggregate.test.ts";
    expect(testScope(input([change(test)], { demo: [test] }))).toEqual({ mode: "affected", related: [test, ...ALWAYS_RUN] });
  });

  it("still runs everything when a later change configures the suite", () => {
    const scope = testScope(input([change("loop/phase.ts"), change("bun.lock")], { named: { "loop/phase.ts": ["ralph.sh"] }, demo: [] }));
    expect(scope).toEqual({ mode: "full", reason: "bun.lock configures the suite" });
  });

  it("treats the harness's scripts and prompts as reached by it, and CI's own scripts as everything", () => {
    for (const path of ["ralph.sh", "usage/usage.py", "runners/delegate.sh", "prompts/prompt.md"]) {
      expect(testScope(input([change(path)], { demo: [] })), path).toMatchObject({ mode: "most" });
    }
    for (const path of ["ci/green-run.sh", ".buildkite/test.sh", "test-support/x.sh", "fixtures/loggd/.ralph/coder.md", "models/models.json"]) {
      expect(testScope(input([change(path)], { demo: [] })), path).toMatchObject({ mode: "full" });
    }
  });

  it("stops at an import cycle", () => {
    const scope = testScope(input([change("a/x.ts")], { imported: { "a/x.ts": ["a/y.ts"], "a/y.ts": ["a/x.ts"] } }));
    expect(scope).toEqual({ mode: "affected", related: ["a/x.ts", "a/y.ts", ...ALWAYS_RUN] });
  });

  it("adds the Vite build suites for a change under dashboard/ui", () => {
    const scope = testScope(input([change("dashboard/ui/settings.tsx")]));
    expect(scope).toEqual({ mode: "affected", related: [...SHELL_BUILD, "dashboard/ui/settings.tsx", ...ALWAYS_RUN] });
  });

  it("counts every screen's phone suite among them", () => {
    expect(SHELL_BUILD).toEqual(expect.arrayContaining(["dashboard/demo/phone/pages.e2e.test.ts", "dashboard/demo/phone/backlog.e2e.test.ts"]));
  });

  it("runs the phone suite for a change to what the demo answers, and not for one to its tests", () => {
    const phones = SHELL_BUILD.filter((path) => path.startsWith("dashboard/demo/phone/"));
    const answers = testScope(input([change("dashboard/demo/evals-pages.ts")]));
    expect(answers).toEqual({ mode: "affected", related: [...phones, "dashboard/demo/evals-pages.ts", ...ALWAYS_RUN] });
    const test = testScope(input([change("dashboard/demo/evals-pages.test.ts")]));
    expect(test).toEqual({ mode: "affected", related: ["dashboard/demo/evals-pages.test.ts", ...ALWAYS_RUN] });
  });

  it("measures the pages again when a screen declares something else, which no import shows", () => {
    const path = "dashboard/demo/phone/ci.screen.ts";
    const own = "dashboard/demo/phone/ci.e2e.test.ts";
    const scope = testScope(input([change(path)], { imported: { [path]: [own] } }));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/demo/phone/pages.e2e.test.ts", path, own, ...ALWAYS_RUN] });
  });

  it("builds the shell, and runs the tests that name it, for a change to its stylesheet", () => {
    const scope = testScope(input([change("dashboard/ui/globals.css")], { named: { "dashboard/ui/globals.css": ["dashboard/serve.test.ts", "components.json"] } }));
    expect(scope).toEqual({ mode: "affected", related: [...SHELL_BUILD, "dashboard/serve.test.ts", ...ALWAYS_RUN] });
  });

  it("does not walk up from documentation through code that names it", () => {
    const scope = testScope(
      input([change("dashboard/README.md")], {
        named: { "dashboard/README.md": ["dashboard/contracts.ts"], "dashboard/contracts.ts": ["ralph.sh"] },
      }),
    );
    expect(scope).toEqual({ mode: "affected", related: [...ALWAYS_RUN] });
  });

  it("runs everything for documentation a script reads", () => {
    expect(testScope(input([change("docs/x.md")], { named: { "docs/x.md": ["status.sh"] }, demo: ["docs/x.md"] }))).toMatchObject({ mode: "full" });
  });

  it("runs everything for a change outside TypeScript and Markdown", () => {
    for (const path of ["ralph.sh", "usage/usage.py", "models/models.json", "dashboard/remote/page.css", "ci/green-run.sh"]) {
      expect(testScope(input([change(path)], { demo: [path] })), path).toMatchObject({ mode: "full" });
    }
  });

  it("runs everything for the suite's own configuration, the CI scripts and this selector", () => {
    for (const path of ["vitest.config.ts", "package.json", "bun.lock", "tsconfig.json", "test-support/test-scratch.ts", "ci/test-scope.ts", ".buildkite/test.sh"]) {
      expect(testScope(input([change(path)])), path).toMatchObject({ mode: "full", reason: `${path} configures the suite` });
    }
  });

  it("runs everything when a file is deleted or renamed: what imported it is gone from the graph", () => {
    expect(testScope(input([change("loop/old.ts", "D")]))).toMatchObject({ mode: "full" });
    expect(testScope(input([change("loop/new.ts", "R")]))).toMatchObject({ mode: "full" });
  });

  it("treats documentation as text: only the tests that name it, and the guards", () => {
    const scope = testScope(input([change("dashboard/README.md")], { named: { "dashboard/README.md": ["dashboard/docs.test.ts"] } }));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/docs.test.ts", ...ALWAYS_RUN] });
  });

  it("runs everything for Markdown the harness or a fixture reads at run time", () => {
    for (const path of ["prompts/coder.md", ".ralph/plan.md", "fixtures/loggd/.ralph/coder.md", "examples/plan.md", ".claude/skills/x/SKILL.md"]) {
      expect(testScope(input([change(path)], { demo: [path] })), path).toMatchObject({ mode: "full" });
    }
  });

  it("ignores journal and learnings, and still runs the guards", () => {
    expect(testScope(input([change("journal/remi/1.md"), change("learnings/x.md")]))).toEqual({ mode: "affected", related: [...ALWAYS_RUN] });
  });

  it("runs a changed test file without walking up from it", () => {
    const scope = testScope(input([change("dashboard/a.test.ts")], { named: { "dashboard/a.test.ts": ["dashboard/contracts.ts"], "dashboard/contracts.ts": ["ralph.sh"] } }));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/a.test.ts", ...ALWAYS_RUN] });
  });

  it("lists each path once", () => {
    const scope = testScope(input([change("dashboard/a.ts"), change("dashboard/a.test.ts")], { named: { "dashboard/a.ts": ["dashboard/a.test.ts"] } }));
    expect(scope).toEqual({ mode: "affected", related: ["dashboard/a.ts", "dashboard/a.test.ts", ...ALWAYS_RUN] });
  });
});

describe("what counts as naming a file", () => {
  it("is not the end of a longer name", () => {
    expect(namesFile("cpSync(join(HARNESS, 'loop/project-config.ts'))", "config.ts")).toBe(false);
    expect(namesFile("cpSync(join(HARNESS, 'loop/project-config.ts'), 'lineup/config.ts')", "lineup/config.ts")).toBe(true);
    expect(namesFile("config.ts", "config.ts")).toBe(true);
  });

  it("is not another file of the same name, when the text says which folder it is in", () => {
    const controls = "dashboard/demo/controls.ts";
    expect(namesFile("join(HARNESS, 'loop/controls.ts')", controls)).toBe(false);
    expect(namesFile("join(HERE, '../../loop/controls.ts')", controls)).toBe(false);
    expect(namesFile("'  *controls.ts)' … 'loop/controls.ts'", controls)).toBe(false);
    // Any way of writing this one counts, and so does one that does not say.
    for (const text of ["'dashboard/demo/controls.ts'", "'./demo/controls.ts'", "join(HERE, 'controls.ts')", "`${dir}/controls.ts`", "'  *controls.ts)'", "'loop/controls.ts', 'controls.ts'", "$RALPH_HOME/dashboard/demo/controls.ts"]) {
      expect(namesFile(text, controls), text).toBe(true);
    }
  });

  it("is not a line that makes a directory", () => {
    const code = "mkdirSync(join(home, 'dashboard', 'ui'));\ncpSync(join(HARNESS, 'tracker'), join(home, 'tracker'));";
    expect(withoutMkdir(code)).not.toContain("'dashboard'");
    expect(withoutMkdir(code)).toContain("'tracker'");
  });

  it("holds in this tree: the ralph fixture copies tracker/ whole, and only makes dashboard/", () => {
    const fixture = "test-support/test-ralph-fixture.ts";
    expect(namedByInTree("tracker/github.ts")).toContain(fixture);
    expect(namedByInTree("loop/project-config.ts")).toContain(fixture);
    expect(namedByInTree("dashboard/README.md")).not.toContain(fixture);
    expect(namedByInTree("lineup/config.ts")).not.toContain(fixture);
    expect(namedByInTree("dashboard/demo/controls.ts")).not.toContain(fixture);
    expect(namedByInTree("loop/controls.ts")).toContain(fixture);
  });

  it("knows what the demo is built of in this tree: its folders and what they import, not the supervisor", () => {
    const { files, imports } = importGraph();
    const inDemo = demoInputs(files, imports);
    for (const path of ["dashboard/ui/globals.css", "dashboard/demo/boot.ts", "dashboard/vite-config.ts", "dashboard/contracts.ts", "dashboard/aggregate.ts", "dashboard/health.ts", "records/learnings.ts"]) expect(inDemo(path), path).toBe(true);
    for (const path of ["loop/loop-state.ts", "frontier/next-tasks.ts", "dashboard/server.ts", "claims/claim-lease.ts"]) expect(inDemo(path), path).toBe(false);
  });
});

describe("the work not committed yet", () => {
  /** Runs `code` with bun in `cwd`, with the selector imported as `scope`, and reads the JSON it prints. */
  const inTree = (cwd: string, code: string): unknown => {
    const script = `import * as scope from ${JSON.stringify(join(import.meta.dirname, "test-scope.ts"))}; console.log(JSON.stringify(${code}));`;
    const out = spawnSync("bun", ["-e", script], { cwd, encoding: "utf8" });
    expect(out.stderr).toBe("");
    return JSON.parse(out.stdout);
  };

  it("counts only with `worktree`: edits, new files, and a deletion", () => {
    const root = scratchDir("test-scope-");
    const git = (...args: string[]) => expect(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd: root }).status).toBe(0);
    mkdirSync(join(root, "loop"));
    for (const name of ["kept", "edited", "gone"]) writeFileSync(join(root, `loop/${name}.ts`), `export const ${name} = 1;\n`);
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    writeFileSync(join(root, "loop/edited.ts"), "export const edited = 2;\n");
    rmSync(join(root, "loop/gone.ts"));
    writeFileSync(join(root, "loop/fresh.ts"), 'import { edited } from "./edited";\nexport const path = "kept.ts";\n');

    expect(inTree(root, 'scope.changesSince("main")')).toEqual([]);
    expect(inTree(root, 'scope.changesSince("main", true)')).toEqual([
      { status: "M", path: "loop/edited.ts" },
      { status: "D", path: "loop/gone.ts" },
      { path: "loop/fresh.ts", status: "A" },
    ]);
    // The new file is walked too: what it names and what it imports.
    expect(inTree(root, 'scope.namedByInTree("loop/kept.ts", true)')).toEqual(["loop/fresh.ts"]);
    expect(inTree(root, 'scope.namedByInTree("loop/kept.ts")')).toEqual([]);
    expect(inTree(root, 'scope.importGraph(true).importers("loop/edited.ts")')).toEqual(["loop/fresh.ts"]);
  });
});
