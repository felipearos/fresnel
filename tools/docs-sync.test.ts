import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { brokenLinks, hook, reminders, staleCommandPaths } from "./docs-sync";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("git, and bun running docs-sync.ts hook");

const docs = (texts: Record<string, string>) => (path: string) => texts[path] ?? "";
const AGENTS = "- `ralph.sh` — the supervisor\n- `dashboard/` — the operator page\n";

describe("reminders", () => {
  it("asks for the area's doc when its code changed and the doc did not", () => {
    const found = reminders([{ path: "dashboard/server.ts", added: false }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual(["the dashboard changed (`dashboard/server.ts`) but `dashboard/README.md` did not"]);
  });

  it("is satisfied when any of the area's docs changed too", () => {
    const changes = [
      { path: "roles/roles.ts", added: false },
      { path: "docs/adding-an-agent.md", added: false },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("ignores tests, fixtures and records", () => {
    const changes = [
      { path: "dashboard/server.test.ts", added: false },
      { path: "fixtures/loggd/.ralph/prompt.md", added: false },
      { path: "journal/loggd/x.md", added: true },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("asks for the demo when the dashboard's routes or pages changed without it (#106)", () => {
    const changes = [
      { path: "dashboard/route-table.ts", added: false },
      { path: "dashboard/ui/usage.tsx", added: false },
      { path: "dashboard/README.md", added: false },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([
      "the dashboard's routes or pages changed (`dashboard/route-table.ts`, `dashboard/ui/usage.tsx`) but nothing under `dashboard/demo/` did: " +
        "decide the demo's answer in `dashboard/demo/parity.test.ts` and run `dashboard/demo/click-through.e2e.test.ts`",
    ]);
  });

  it("is satisfied by any demo change, a test included, and ignores a page's model", () => {
    const withDemo = [
      { path: "dashboard/ui/usage.tsx", added: false },
      { path: "dashboard/README.md", added: false },
      { path: "dashboard/demo/parity.test.ts", added: false },
    ];
    expect(reminders(withDemo, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
    const modelOnly = [
      { path: "dashboard/ui/usage-format.ts", added: false },
      { path: "dashboard/README.md", added: false },
    ];
    expect(reminders(modelOnly, [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("is not satisfied by a Markdown edit under the demo (#106)", () => {
    const changes = [
      { path: "dashboard/route-table.ts", added: false },
      { path: "dashboard/README.md", added: false },
      { path: "dashboard/demo/README.md", added: false },
    ];
    expect(reminders(changes, [], docs({ "AGENTS.md": AGENTS }))).toEqual([
      "the dashboard's routes or pages changed (`dashboard/route-table.ts`) but nothing under `dashboard/demo/` did: " +
        "decide the demo's answer in `dashboard/demo/parity.test.ts` and run `dashboard/demo/click-through.e2e.test.ts`",
    ]);
  });

  it("names a new source file AGENTS.md does not list", () => {
    const found = reminders([{ path: "widget.ts", added: true }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual(['new file `widget.ts` is not in AGENTS.md "Where things live"']);
  });

  it("accepts a new file under a directory AGENTS.md lists", () => {
    expect(reminders([{ path: "dashboard/new-panel.ts", added: true }, { path: "dashboard/README.md", added: false }], [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("names a RALPH_ setting the manual does not describe", () => {
    const found = reminders([], ['+const x = env.RALPH_NEW_KNOB ?? "1";', "+env.RALPH_OLD"], docs({ "AGENTS.md": AGENTS, "docs/operations.md": "`RALPH_OLD` does a thing" }));
    expect(found).toEqual(["setting `RALPH_NEW_KNOB` is not described in docs/operations.md"]);
  });
});

describe("hook", () => {
  it("stays silent in a loop, a bypassed session, and a stop it already blocked", () => {
    expect(hook({}, { RALPH_LOOP_NAME: "ralph" })).toBeNull();
    expect(hook({ permission_mode: "bypassPermissions" }, {})).toBeNull();
    expect(hook({ stop_hook_active: true }, {})).toBeNull();
  });
});

/** A repository whose `origin/main` is its first commit, so the hook has a base to diff against. */
function repoWithBase(): string {
  const root = scratchDir("docs-sync-hook-");
  const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "AGENTS.md"), "- `ralph.sh` — the supervisor\n");
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "docs", "operations.md"), "manual\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

describe("hook on a real repository", () => {
  it("blocks once with the reminders, then stays quiet for the same changes", () => {
    const root = repoWithBase();
    writeFileSync(join(root, "widget.ts"), "export const knob = process.env.RALPH_WIDGET_KNOB;\n");
    const first = hook({ cwd: root }, {});
    expect(first).not.toBeNull();
    const parsed = JSON.parse(first!) as { decision: string; reason: string };
    expect(parsed.decision).toBe("block");
    expect(parsed.reason).toContain("`widget.ts`");
    expect(parsed.reason).toContain("`RALPH_WIDGET_KNOB`");
    expect(hook({ cwd: root }, {})).toBeNull();
  });

  it("says nothing when nothing changed, or outside a repository", () => {
    expect(hook({ cwd: repoWithBase() }, {})).toBeNull();
    expect(hook({ cwd: scratchDir("docs-sync-nogit-") }, {})).toBeNull();
  });

  it("exits 0 from the command line whatever it is fed", () => {
    for (const input of ["not json", "", JSON.stringify({ cwd: "/nonexistent" })]) {
      const run = spawnSync("bun", [join(dirname(import.meta.dirname), "tools/docs-sync.ts"), "hook"], { input, encoding: "utf8" });
      expect(run.status, input).toBe(0);
    }
  });
});

describe("brokenLinks", () => {
  it("finds a relative link to a missing file and skips URLs, anchors and code", () => {
    const root = scratchDir("docs-sync-");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "here.md"), "x");
    writeFileSync(
      join(root, "docs", "a.md"),
      "[ok](../here.md#part) [web](https://example.com) [self](#top) [gone](missing.md)\n```\n[code](nope.md)\n```\n",
    );
    expect(brokenLinks(root)).toEqual(["docs/a.md → missing.md"]);
  });

  it("does not follow a directory link, even one back to an ancestor", () => {
    const root = scratchDir("docs-sync-link-");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "a.md"), "[gone](missing.md)\n");
    symlinkSync(root, join(root, "docs", "loop"));
    expect(brokenLinks(root)).toEqual(["docs/a.md → missing.md"]);
  });

  it("finds none in this repository's docs", () => {
    expect(brokenLinks(dirname(import.meta.dirname))).toEqual([]);
  });
});

describe("staleCommandPaths", () => {
  it("finds a ~/ralph or $RALPH_HOME script that is not in the checkout, in code blocks too", () => {
    const root = scratchDir("docs-sync-cmd-");
    mkdirSync(join(root, "loop"));
    writeFileSync(join(root, "loop", "preflight.ts"), "");
    writeFileSync(
      join(root, "a.md"),
      "Run `bun ~/ralph/loop/preflight.ts`.\n```bash\nbun ~/ralph/preflight.ts\nbun \"$RALPH_HOME/gone.sh\"\nbun ${RALPH_HOME}/loop/preflight.ts\n```\nHost file: `~/ralph/jav.json`.\n",
    );
    expect(staleCommandPaths(root)).toEqual(["a.md → ~/ralph/preflight.ts", "a.md → $RALPH_HOME/gone.sh"]);
  });

  it("finds none in this repository's docs", () => {
    expect(staleCommandPaths(dirname(import.meta.dirname))).toEqual([]);
  });
});
