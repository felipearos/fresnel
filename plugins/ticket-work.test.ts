// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { subprocessSuite } from "../test-support/test-timeouts";
import { workOfWorkspace, ticketWorkInOrca } from "./orca/ticket-work";
import { T3_MARK as MENU_MARK } from "../dashboard/ui/open-ticket-in-model";
import { PLUGIN_HOOKS } from "./plugins";
import { T3_MARK } from "./t3-code/plugin";
import { workOfThreads, type ThreadRow } from "./t3-code/ticket-work";
import { listTicketWork, namedIssues, originOf, repoAddress } from "./ticket-work";

subprocessSuite("runs plugins through bun");

const root = mkdtempSync(join(tmpdir(), "ralph-ticket-work-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const REPO = "https://github.com/acme/shop";
const origin = () => REPO;

describe("asking the plugins", () => {
  it("lists each app's work, leaves out a plugin without the command, and names one that failed", () => {
    const plugin = (name: string, body: string): void => {
      mkdirSync(join(root, "plugins", name), { recursive: true });
      writeFileSync(join(root, "plugins", name, "plugin.ts"), `console.log(JSON.stringify(${body}));\n`);
    };
    plugin("board", `{ ok: true, title: "Board", work: [{ name: "Fix", state: "working", issues: ["${REPO}/issues/7", "file:///x"] }, { name: "About nothing", issues: [] }] }`);
    plugin("broken", `{ ok: false, why: "no such table: threads" }`);
    plugin("pager", `{ ok: false, why: "unknown hook 'ticket-work'" }`);
    expect(listTicketWork(root, { ...process.env, RALPH_PLUGINS_DIR: join(root, "plugins") })).toEqual({
      work: [{ app: { id: "board", title: "Board", mark: null }, name: "Fix", state: "working", at: null, issues: [`${REPO}/issues/7`], pulls: [] }],
      problem: "broken: no such table: threads",
    });
  });
});

describe("the ticket a checkout is about", () => {
  it("reads a remote however it is written", () => {
    for (const remote of ["git@github.com:acme/shop.git", "https://github.com/acme/shop", "https://user:token@github.com/acme/shop.git", "ssh://git@github.com/acme/shop.git", "ssh://git@github.com:22/acme/shop"]) expect(repoAddress(remote), remote).toBe(REPO);
    expect(repoAddress("/srv/git/shop.git")).toBeNull();
  });

  it("finds the origin of a checkout and of a worktree of it", () => {
    const main = join(root, "main");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: main, stdio: "ignore" });
    mkdirSync(main);
    git("init", "-q");
    git("remote", "add", "origin", "git@github.com:acme/shop.git");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", join(root, "linked"));
    expect([originOf(main), originOf(join(root, "linked")), originOf(join(root, "none"))]).toEqual([REPO, REPO, null]);
  });

  it("reads a number only where one is written as a ticket's", () => {
    expect(namedIssues(REPO, "Fix the form (#12)", "someone/12-fix")).toEqual([`${REPO}/issues/12`]);
    expect(namedIssues(REPO, "Top 10 of 2026, acme/other#5", "release-2026-01")).toEqual([]);
    expect(namedIssues(REPO, "Fixes #12", "fix/issue-13")).toEqual([`${REPO}/issues/12`, `${REPO}/issues/13`]);
    expect(namedIssues(REPO, "", "fig/1234-10-items")).toEqual([`${REPO}/issues/1234`]);
    expect(namedIssues(REPO, "#12: the form", "773-the-form")).toEqual([`${REPO}/issues/12`, `${REPO}/issues/773`]);
    for (const branch of ["2026-12-cleanup", "2026-01-release", "2026-q1-cleanup", "feat/2-factor-login"]) expect(namedIssues(REPO, "Use #333 for borders", branch), branch).toEqual([]);
    expect(namedIssues(null, "#12", null)).toEqual([]);
  });
});

describe("T3 Code's threads", () => {
  const thread = (over: Partial<ThreadRow>): ThreadRow => ({ title: "Fix (#12)", issues: null, pulls: null, branch: null, folder: "/ws", working: 0, at: null, ...over });

  it("trusts a linked ticket, then a linked pull request, over the title's number", () => {
    const [linked, pulled, named] = workOfThreads([thread({ issues: JSON.stringify([{ url: `${REPO}/issues/7` }]), working: 1 }), thread({ issues: "not json", pulls: JSON.stringify([{ url: `${REPO}/pull/70` }, null]) }), thread({ issues: "not json" })], origin);
    expect(linked).toMatchObject({ state: "working", issues: [`${REPO}/issues/7`], pulls: [] });
    expect(pulled).toMatchObject({ issues: [], pulls: [`${REPO}/pull/70`] });
    expect(named).toMatchObject({ state: "waiting", issues: [`${REPO}/issues/12`], pulls: [] });
  });

  it("answers a loop's hooks with nothing to do, so enabling it degrades nothing", () => {
    const ask = (hook: string): unknown => JSON.parse(execFileSync("bun", [join(__dirname, "t3-code", "plugin.ts"), hook], { encoding: "utf8", input: "{}" }));
    expect(PLUGIN_HOOKS.map(ask)).toEqual(PLUGIN_HOOKS.map((hook) => (hook === "notify" ? { ok: true, unsent: "T3 Code takes no alerts" } : { ok: true })));
    expect(ask("open-ticket")).toMatchObject({ ok: false, why: "unknown hook 'open-ticket'" });
  });

  it("wears the mark the dashboard's Open in menu draws", () => {
    expect(T3_MARK).toEqual(MENU_MARK);
  });

  it("reads the open threads out of its database, and says so when the tables moved", () => {
    const home = join(root, "t3");
    mkdirSync(join(home, "userdata"), { recursive: true });
    const seed = `
      const { Database } = await import("bun:sqlite");
      const db = new Database(${JSON.stringify(join(home, "userdata", "statev2.sqlite"))}, { create: true });
      db.run("CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT)");
      db.run("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT)");
      db.run("CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, status TEXT, requested_at TEXT, completed_at TEXT)");
      const add = (id, payload, archived = null) => db.run("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p', ?, ?, NULL, ?)", [id, id, archived, JSON.stringify({ issues: [{ url: "${REPO}/issues/7" }], ...payload })]);
      add("open", {}); add("settled", { settledAt: "2026-01-01T00:00:00Z" }); add("snoozed", { snoozedUntil: "2999-01-01T00:00:00Z" });
      add("child", { lineage: { parentThreadId: "open" } }); add("archived", {}, "2026-01-01T00:00:00Z"); add("back", { snoozedUntil: "2020-01-01T00:00:00Z" });
      db.run("INSERT INTO orchestration_v2_projection_runs VALUES ('open', 'completed', '2026-01-01T00:00:00Z', '2026-01-01T00:05:00Z'), ('open', 'running', '2026-01-02T00:00:00Z', NULL)");`;
    execFileSync("bun", ["-e", seed]);
    const ask = (): Record<string, unknown> => JSON.parse(execFileSync("bun", [join(__dirname, "t3-code", "plugin.ts"), "ticket-work"], { encoding: "utf8", env: { ...process.env, T3CODE_HOME: home } })) as Record<string, unknown>;
    expect(ask().work).toEqual([
      { name: "open", state: "working", at: "2026-01-02T00:00:00Z", issues: [`${REPO}/issues/7`], pulls: [] },
      { name: "back", state: "waiting", at: null, issues: [`${REPO}/issues/7`], pulls: [] },
    ]);
    execFileSync("bun", ["-e", `const { Database } = await import("bun:sqlite"); new Database(${JSON.stringify(join(home, "userdata", "statev2.sqlite"))}).run("DROP TABLE orchestration_v2_projection_threads");`]);
    expect(ask()).toMatchObject({ ok: false, why: expect.stringContaining("no such table") });
  });
});

describe("Orca's workspaces", () => {
  const workspace = { path: "/ws", displayName: "shop fixes", branch: "refs/heads/someone/12-fix", agents: [{ state: "done" }], liveTerminalCount: 0, lastActivityAt: Date.parse("2026-01-01T00:00:00Z") };

  it("reads the linked ticket, else the branch's number", () => {
    expect(workOfWorkspace({ ...workspace, linkedIssue: 7, linkedPR: 70, agents: [{ state: "done" }, { state: "working" }] }, origin)).toEqual({
      name: "shop fixes",
      state: "working",
      at: "2026-01-01T00:00:00.000Z",
      issues: [`${REPO}/issues/7`],
      pulls: [`${REPO}/pull/70`],
    });
    expect(workOfWorkspace(workspace, origin)).toMatchObject({ state: "waiting", issues: [`${REPO}/issues/12`] });
  });

  it("reads a ticket on another tracker, and no number beside a linked pull request", () => {
    const linear = "https://linear.app/acme/issue/AND-184/fix-the-form";
    expect(workOfWorkspace({ ...workspace, linkedItems: [{ url: linear }] }, origin)).toMatchObject({ issues: [linear], pulls: [] });
    // As Orca keeps one linked by name alone.
    const named = { provider: "linear", type: "issue", number: 0, identifier: "AND-184" };
    expect(workOfWorkspace({ ...workspace, linkedItems: [{ ...named, linearOrganizationUrlKey: "acme" }] }, origin)).toMatchObject({ issues: ["https://linear.app/acme/issue/AND-184"] });
    expect(workOfWorkspace({ ...workspace, linkedItems: [named] }, origin)).toMatchObject({ issues: [], pulls: [] });
    // `worktree ps` answers with the pull request as an object, and its linked item has no address.
    const pull = { ...workspace, linkedItems: [{ provider: "github", type: "pr", number: 70 }] };
    for (const linkedPR of [{ number: 70, state: "open", url: `${REPO}/pull/70` }, { number: 70 }, 70]) expect(workOfWorkspace({ ...pull, linkedPR }, origin)).toMatchObject({ issues: [], pulls: [`${REPO}/pull/70`] });
  });

  it("leaves out a checkout nobody works in, and an archived one", () => {
    expect(workOfWorkspace({ ...workspace, agents: [] }, origin)).toBeNull();
    expect(workOfWorkspace({ ...workspace, isArchived: true }, origin)).toBeNull();
  });

  it("carries Orca's refusal", () => {
    expect(ticketWorkInOrca(() => ({ ok: false, result: null, why: "not running", kind: "refused", code: null }))).toEqual({ ok: false, why: "not running" });
  });
});
