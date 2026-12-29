import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";

import { AREAS, type Area, brokenLinks, covers, hook, reminders, staleCommandPaths } from "./docs-sync";
import { ROLES, roleDescriptor } from "../roles/roles";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("git, and bun running docs-sync.ts hook");

const docs = (texts: Record<string, string>) => (path: string) => texts[path] ?? "";
const AGENTS = "- `ralph.sh` — the supervisor\n- `dashboard/` — the operator page\n";

describe("reminders", () => {
  it("asks for the area's doc when its code changed and the doc did not", () => {
    const found = reminders([{ path: "lineup/server.ts", added: false }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual(["the lineup editor changed (`lineup/server.ts`) but `lineup/README.md` did not"]);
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
      { path: "roles/roles.test.ts", added: false },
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
    const modelOnly = [{ path: "dashboard/ui/usage-format.ts", added: false }];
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
    expect(reminders([{ path: "dashboard/new-panel.ts", added: true }], [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("names a RALPH_ setting the manual does not describe", () => {
    const found = reminders([], ['+const x = env.RALPH_NEW_KNOB ?? "1";', "+env.RALPH_OLD"], docs({ "AGENTS.md": AGENTS, "docs/operations.md": "`RALPH_OLD` does a thing" }));
    expect(found).toEqual(["setting `RALPH_NEW_KNOB` is not described in docs/operations.md"]);
  });
});

describe("areas", () => {
  const ROOT = dirname(import.meta.dirname);
  const ROLE_DOCS = "`docs/operations.md` and `docs/adding-an-agent.md`";
  const SETUP_DOCS = "`docs/operations.md` and `README.md`";
  const SUPERVISOR_DOCS = "`docs/operations.md`";
  const DASHBOARD = "the dashboard's routes, configuration or hosted setup";
  const DASHBOARD_DOCS = "`dashboard/README.md`";

  it.each([
    ["roles/roles.ts", "a role", ROLE_DOCS],
    ["reviewer/gate.ts", "a role", ROLE_DOCS],
    ["loop/project-config.ts", "project setup", SETUP_DOCS],
    ["loop/preflight.ts", "project setup", SETUP_DOCS],
    ["models/models.ts", "the supervisor", SUPERVISOR_DOCS],
    ["models/models.json", "the supervisor", SUPERVISOR_DOCS],
    ["models/jav.ts", "the supervisor", SUPERVISOR_DOCS],
    ["loop/controls.ts", "the supervisor", SUPERVISOR_DOCS],
    ["usage/usage-guard.ts", "the supervisor", SUPERVISOR_DOCS],
    ["runners/claude-account.ts", "the supervisor", SUPERVISOR_DOCS],
    ["dashboard/config.ts", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/schema.sql", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/roles.sql", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/intake.sql", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/migrations/20261223-push-device-command.sql", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/systemd/ralph-bridge.service", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/install-units.sh", DASHBOARD, DASHBOARD_DOCS],
    ["dashboard/remote/build-static.ts", DASHBOARD, DASHBOARD_DOCS],
    ["api/index.ts", DASHBOARD, DASHBOARD_DOCS],
    ["vercel.json", DASHBOARD, DASHBOARD_DOCS],
  ])("asks for the doc of %s, which is %s (#1249, #1275)", (path, area, areaDocs) => {
    // A row whose file has moved would go on passing over a path nobody can change.
    expect(existsSync(join(ROOT, path)), `${path} is gone: name where it is now`).toBe(true);
    expect(reminders([{ path, added: false }], [], docs({ "AGENTS.md": AGENTS }))).toEqual([`${area} changed (\`${path}\`) but ${areaDocs} did not`]);
  });

  const DEMO = "nothing under `dashboard/demo/` did";

  it.each([
    ["a page's model", "dashboard/ui/factory-model.ts"],
    ["an adapter", "dashboard/adapter.ts"],
    ["a route group", "dashboard/control-group.ts"],
    ["the server", "dashboard/server.ts"],
    ["the hosted function's handler", "dashboard/remote/handler.ts"],
  ])("asks nothing of a change to %s alone: its header describes it (#1275)", (_what, path) => {
    expect(existsSync(join(ROOT, path)), `${path} is gone: name where it is now`).toBe(true);
    expect(reminders([{ path, added: false }], [], docs({ "AGENTS.md": AGENTS }))).toEqual([]);
  });

  it("covers every database file of the hosted copy, a new one included (#1275)", () => {
    const listed = AREAS.find((area) => area.name === DASHBOARD)!.code;
    const sql = readdirSync(join(ROOT, "dashboard/remote"), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".sql"))
      .map((name) => `dashboard/remote/${name}`);
    expect(sql).toContain("dashboard/remote/schema.sql");
    expect(sql.filter((path) => !listed.some((entry) => covers(entry, path)))).toEqual([]);
  });

  it("asks for the demo and not the README when a page changed alone (#1275)", () => {
    const found = reminders([{ path: "dashboard/ui/usage.tsx", added: false }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual([expect.stringContaining(DEMO)]);
  });

  it("asks for the README and the demo when the route table changed alone (#1275)", () => {
    const found = reminders([{ path: "dashboard/route-table.ts", added: false }], [], docs({ "AGENTS.md": AGENTS }));
    expect(found).toEqual([`${DASHBOARD} changed (\`dashboard/route-table.ts\`) but ${DASHBOARD_DOCS} did not`, expect.stringContaining(DEMO)]);
  });

  it("names only what the README describes in a mixed change, and a README edit answers it (#1275)", () => {
    const mixed = ["dashboard/ui/usage.tsx", "dashboard/adapter.ts", "dashboard/config.ts", "vercel.json"].map((path) => ({ path, added: false }));
    const ask = (changes: typeof mixed) => reminders(changes, [], docs({ "AGENTS.md": AGENTS }));
    expect(ask(mixed)).toEqual([`${DASHBOARD} changed (\`dashboard/config.ts\`, \`vercel.json\`) but ${DASHBOARD_DOCS} did not`, expect.stringContaining(DEMO)]);
    expect(ask([...mixed, { path: "dashboard/README.md", added: false }])).toEqual([expect.stringContaining(DEMO)]);
  });

  it("covers what is under a folder entry, and only itself for an exact one", () => {
    expect(covers("roles/", "roles/roles.ts")).toBe(true);
    expect(covers("roles/", "roles/deep/er.ts")).toBe(true);
    expect(covers("roles/", "roles.ts")).toBe(false);
    expect(covers("roles/", "dashboard/roles/x.ts")).toBe(false);
    expect(covers("start.sh", "start.sh")).toBe(true);
    expect(covers("start.sh", "start.shx")).toBe(false);
    expect(covers("start.sh", "start.sh/x")).toBe(false);
    expect(covers("start.sh", "ops/start.sh")).toBe(false);
  });

  /** The entries that no file would raise their area's reminder through, as `<area>: <entry>`. */
  function deadEntries(areas: readonly Area[], files: readonly string[]): string[] {
    return areas.flatMap((area) =>
      area.code
        .filter((entry) => {
          // The entry alone, so another entry over the same file cannot answer for it.
          const alone = [{ ...area, code: [entry] }];
          const raises = (path: string) =>
            reminders([{ path, added: false }], [], docs({}), alone).some((r) => r.startsWith(`${area.name} changed (`));
          return !files.some((path) => covers(entry, path) && raises(path));
        })
        .map((entry) => `${area.name}: ${entry}`),
    );
  }

  it("has no entry that covers nothing in the checkout, so a move cannot silence one (#1249)", () => {
    const run = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect(run.status, run.stderr).toBe(0);
    // The working tree and not the index alone: a move that is not staged yet
    // leaves its old path in the index and its new one out of it.
    const files = run.stdout.split("\0").filter((path) => path !== "" && existsSync(join(ROOT, path)));
    expect(files).toContain("tools/docs-sync.ts");
    expect(deadEntries(AREAS, files)).toEqual([]);
  });

  it("reports an entry that covers no file, or only files that raise nothing", () => {
    const made: Area = { name: "made up", code: ["live/", "live.ts", "gone.ts", "gone/", "quiet/"], docs: ["made-up.md"] };
    const files = ["live/a.ts", "live.ts", "quiet/a.test.ts", "quiet/README.md"];
    expect(deadEntries([made], files)).toEqual(["made up: gone.ts", "made up: gone/", "made up: quiet/"]);
  });

  it("lists every role's own folder in the role area", () => {
    const listed = AREAS.find((area) => area.name === "a role")!.code;
    const missing = ROLES.flatMap((role) => {
      // Both, because they can differ: the triager's gate is in `triage/`. Not
      // the coder's gate, which is in `frontier/`: the supervisor's area covers it.
      const folders = new Set([`${role}/`]);
      if (role !== "coder") folders.add(`${dirname(roleDescriptor(role).intakeGate)}/`);
      return [...folders]
        .filter((folder) => existsSync(join(ROOT, folder)) && !listed.includes(folder))
        .map((folder) => `${role}: ${folder}`);
    });
    expect(missing).toEqual([]);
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
