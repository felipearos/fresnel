import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PullRequest } from "../frontier/pull-requests";
import { type BackoffState, STATE_RELATIVE_PATH } from "../loop/backoff";
import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { defaultDeps, MAX_PARKED_PRS, type ParkBlockedDeps, parkBlockedPr } from "./park-blocked-pr";
import type { IssueLive } from "./park-probe";
import { type ListedPark, listStore } from "./park-store";

subprocessSuite("runs the CLI under bun over a real git checkout, and a fake gh under bash");

const REPO = "acme/app";
const previousProject = process.env.RALPH_PROJECT;
beforeEach(() => { process.env.RALPH_PROJECT = join(__dirname, "..", "fixtures", "loggd"); });
afterEach(() => {
  if (previousProject === undefined) delete process.env.RALPH_PROJECT;
  else process.env.RALPH_PROJECT = previousProject;
});

const state = (clearedBy: string | null = "#4737", over: Partial<BackoffState> = {}): BackoffState => ({
  version: 1, reason: "external", pr: 4729, fingerprint: "x", strikes: 1, waitedSeconds: 0, since: "2026-12-13T17:16:59Z",
  blocker: { key: "ci:buildkite/app:migration-apply", summary: "the flaky host refuses connections", clearedBy, shared: true },
  ...over,
});
const pull = (over: Partial<PullRequest> & { labels?: { name: string }[] } = {}): PullRequest => ({
  number: 4729, isDraft: false, body: "🤖 ralph loop", labels: [], headRefName: "ralph/4573-import-limits", ...over,
});
const held = pull({ labels: [{ name: "hold" }] });
const parked = (ticket: number, loop = "ralph", pr: number | null = ticket + 1): ListedPark => ({
  ticket, loop, label: `${loop}-blocked`, pr, condition: { kind: "hold-lifted" }, summary: "s", since: "2026-12-13T00:00:00Z",
  lastChecked: null, budgetUntil: "2036-01-01T00:00:00Z", escalatedAt: null, expired: false,
});

/** Every write, in order, and what each read answers. */
const setup = (over: Partial<ParkBlockedDeps> = {}, live: IssueLive | null = { state: "open", labels: ["ralph-wip"], assignees: [] }) => {
  const did: string[] = [];
  const deps: ParkBlockedDeps = {
    loop: "ralph", repo: REPO, parks: () => [], prs: () => [pull()],
    reader: { issueLive: async () => live, prState: async () => null, issueState: async () => "open" },
    checkoutSafe: () => true,
    detach: () => void did.push("detach"),
    draft: (pr) => void did.push(`draft ${pr}`),
    ready: (pr) => void did.push(`ready ${pr}`),
    block: ({ ticket, pr, condition }) => void did.push(`block ${ticket} pr ${pr} on ${JSON.stringify(condition)}`),
    notify: (argv) => void did.push(`notify ${argv[argv.indexOf("--priority") + 1]} ${argv.at(-1)!.split("\n")[0]}`),
    log: () => {},
    ...over,
  };
  return { deps, did };
};

describe("what is parked", () => {
  it("parks on the open issue the blocker names: detach, draft, block, then say so", async () => {
    const { deps, did } = setup();
    expect(await parkBlockedPr(state(), null, deps)).toMatchObject({ parked: true });
    expect(did).toEqual([
      "detach",
      "draft 4729",
      'block 4573 pr 4729 on {"kind":"reference","ref":"acme/app#4737"}',
      "notify normal blocked: PR #4729 waits on acme/app#4737. The loop takes other work and resumes on its own when that clears.",
    ]);
  });

  it("tells its ticket and its PR from the same numbers in the project's other repository (#924)", async () => {
    const elsewhere = "acme/tickets";
    const wait = async (clearedBy: string): Promise<boolean> => (await parkBlockedPr(state(clearedBy), null, setup({ elsewhere }).deps)).parked;
    // The ticket is issue 4573 of acme/tickets, the PR number 4729 of this one.
    expect([await wait("acme/tickets#4573"), await wait("#4729")]).toEqual([false, false]);
    expect([await wait("#4573"), await wait("acme/tickets#4729")]).toEqual([true, true]);
    expect((await parkBlockedPr(state("#4573"), null, setup().deps)).parked).toBe(false);
  });

  it("parks on hold whatever else the PR waits on, and writes nothing to the label", async () => {
    for (const blocker of [state(), state(null), state("#4729"), state(null, { reason: "no-progress", blocker: null })]) {
      const { deps, did } = setup({ prs: () => [held] });
      expect(await parkBlockedPr(blocker, null, deps)).toMatchObject({ parked: true });
      expect(did[2]).toBe('block 4573 pr 4729 on {"kind":"hold-lifted"}');
    }
  });

  it("parks on its turn in the migration lane, never on a reference to a PR ahead", async () => {
    const reads = { issueLive: async () => ({ state: "open" as const, labels: ["ralph-wip"], assignees: [] }), prState: async () => "open" as const, issueState: async () => null };
    const reader = { ...reads, migrationAhead: async () => [5200, 5223] };
    // Nothing named, and either of the PRs ahead named as the prompt asks.
    for (const clearedBy of [null, "#5223", "Acme/App#5200"]) {
      const { deps, did } = setup({ reader });
      expect(await parkBlockedPr(state(clearedBy), null, deps)).toMatchObject({ parked: true, why: expect.stringContaining("PR #5223, whose migration goes first") });
      expect(did[2]).toBe('block 4573 pr 4729 on {"kind":"migration-lane"}');
    }
    // Another blocker is its own wait; the sweep asks the lane once that ends.
    const { deps, did } = setup({ reader });
    await parkBlockedPr(state("#4737"), null, deps);
    expect(did[2]).toContain('"ref":"acme/app#4737"');
  });

  it("does not park on a PR in the lane that is not ahead of it: a reference would outlast the order", async () => {
    const reads = { issueLive: async () => ({ state: "open" as const, labels: ["ralph-wip"], assignees: [] }), prState: async () => "open" as const, issueState: async () => null };
    const { deps, did } = setup({ reader: { ...reads, migrationAhead: async (pr) => (pr === null ? [4729, 5223] : []) } });
    expect(await parkBlockedPr(state("#5223"), null, deps)).toMatchObject({ parked: false, why: expect.stringContaining("not ahead of it") });
    expect(did).toEqual([]);
  });

  it("keeps what it did without a lane when nothing named is in it or it cannot be read", async () => {
    const reads = { issueLive: async () => ({ state: "open" as const, labels: ["ralph-wip"], assignees: [] }), prState: async () => "open" as const, issueState: async () => null };
    for (const migrationAhead of [async () => [], async () => { throw new Error("gh 502"); }]) {
      const quiet = setup({ reader: { ...reads, migrationAhead } });
      expect(await parkBlockedPr(state(null), null, quiet.deps)).toMatchObject({ parked: false });
      expect(quiet.did).toEqual([]);
      const named = setup({ reader: { ...reads, migrationAhead } });
      expect(await parkBlockedPr(state("#5223"), null, named.deps)).toMatchObject({ parked: true });
      expect(named.did[2]).toContain('"kind":"reference"');
    }
  });

  it("finds the PR by the iteration's ticket when the gate named none", async () => {
    const { deps, did } = setup({ prs: () => [pull({ number: 1, headRefName: "ralph/45-x" }), pull()] });
    expect(await parkBlockedPr(state("#4737", { pr: null }), 4573, deps)).toMatchObject({ parked: true });
    expect(did[1]).toBe("draft 4729");
  });

  it("takes the reference from a ref: key when clearedBy is absent", async () => {
    const { deps } = setup();
    const keyed = state(null, { blocker: { key: "ref:acme/infra#9", summary: "s", clearedBy: null, shared: true } });
    expect(await parkBlockedPr(keyed, null, deps)).toMatchObject({ parked: true, why: expect.stringContaining("acme/infra#9") });
  });

  it("stays parked when the push fails", async () => {
    const { deps } = setup({ notify: () => { throw new Error("push down"); } });
    expect(await parkBlockedPr(state(), null, deps)).toMatchObject({ parked: true });
  });
});

describe("what keeps today's backoff, with nothing written", () => {
  const boom = (): never => { throw new Error("gh 502"); };
  const issue = (over: Partial<IssueLive>): IssueLive => ({ state: "open", labels: ["ralph-wip"], assignees: [], ...over });
  const refState = (prState: "merged" | "closed" | "open" | null, issueState: "closed" | "open" | null) => ({
    reader: { issueLive: async () => issue({}), prState: async () => prState, issueState: async () => issueState },
  });
  const cases: [string, BackoffState | null, Partial<ParkBlockedDeps>, (IssueLive | null)?][] = [
    ["no backoff", null, {}],
    ["no PR and no ticket", state("#4737", { pr: null }), {}],
    ["no reference", state(null), {}],
    ["a blocker that names the PR itself", state("#4729"), {}],
    ["a blocker that names the ticket itself", state("acme/app#4573"), {}],
    ["a reference that closed already", state(), refState(null, "closed")],
    ["a reference that merged already", state(), refState("merged", null)],
    ["a reference nobody could read", state(), refState(null, null)],
    ["unreadable pull requests", state(), { prs: () => null }],
    ["a throwing read", state(), { prs: boom }],
    ["a PR that is not this loop's", state(), { prs: () => [pull({ body: "🤖 rafa loop" })] }],
    ["a PR another loop adopted", state(), { prs: () => [pull({ labels: [{ name: "rafa-wip" }] })] }],
    ["a branch that names no ticket", state(), { prs: () => [pull({ headRefName: "ralph/tidy" })] }],
    ["an unreadable ticket", state(), {}, null],
    ["a closed ticket", state(), {}, issue({ state: "closed" })],
    ["an assigned ticket", state(), {}, issue({ assignees: ["someone"] })],
    ["a ticket the session blocked itself", state(), {}, issue({ labels: ["ralph-blocked"] })],
    ["a ticket another loop holds", state(), {}, issue({ labels: ["rafa-wip"] })],
    ["work that is not pushed", state(), { checkoutSafe: () => false }],
    ["a checkout that cannot be moved", state(), { detach: boom }],
  ];
  it.each(cases)("%s", async (_name, backoff, over, live) => {
    const { deps, did } = live === undefined ? setup(over) : setup(over, live);
    expect(await parkBlockedPr(backoff, null, deps)).toMatchObject({ parked: false });
    expect(did).toEqual([]);
  });

  it("readies the PR again when the ticket could not be blocked", async () => {
    const { deps, did } = setup({ block: boom });
    expect(await parkBlockedPr(state(), null, deps)).toMatchObject({ parked: false });
    expect(did).toEqual(["detach", "draft 4729", "ready 4729"]);
  });

  it("readies the PR again when the draft failed, since it may have landed, and blocks nothing", async () => {
    const { deps, did } = setup({ draft: boom });
    expect(await parkBlockedPr(state(), null, deps)).toEqual({ parked: false, why: "PR #4729 could not be made a draft: gh 502" });
    expect(did).toEqual(["detach", "ready 4729"]);
  });

  it("says so when the way back from a failed draft fails too", async () => {
    const logged: string[] = [];
    const { deps, did } = setup({ draft: boom, ready: boom, log: (line) => void logged.push(line) });
    expect(await parkBlockedPr(state(), null, deps)).toMatchObject({ parked: false, why: expect.stringContaining("made a draft") });
    expect(did).toEqual(["detach"]);
    expect(logged).toEqual(["PR #4729 may still be a draft: gh 502"]);
  });

  it("carries at most MAX_PARKED_PRS of its own, counting neither other loops' nor a park with no PR", async () => {
    const full = Array.from({ length: MAX_PARKED_PRS }, (_, n) => parked(n + 1));
    const { deps, did } = setup({ parks: () => full });
    expect(await parkBlockedPr(state(), null, deps)).toMatchObject({ parked: false, why: expect.stringContaining("parked already") });
    expect(did).toEqual([]);
    const room = setup({ parks: () => [...full.slice(1), parked(50, "rafa"), parked(51, "ralph", null)] });
    expect(await parkBlockedPr(state(), null, room.deps)).toMatchObject({ parked: true });
  });
});

describe("the real draft and ready calls", () => {
  const roots: string[] = [];
  afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

  // `defaultDeps` asks which loop this is. With no name in the environment that
  // is read from the `.ralph/loop-name` of the worktree the suite runs in, which
  // may hold a loop the fixture's roster does not have (#1345).
  const previousLoop = process.env.RALPH_LOOP_NAME;
  beforeEach(() => { process.env.RALPH_LOOP_NAME = "ralph"; });
  afterEach(() => {
    if (previousLoop === undefined) delete process.env.RALPH_LOOP_NAME;
    else process.env.RALPH_LOOP_NAME = previousLoop;
  });

  // More than the runner has room for, so it ends the call as `unknown` at
  // once: the same outcome as a timeout, without waiting for one.
  const UNKNOWN = "exec head -c 70000000 /dev/zero";
  const FAILED = "echo 'HTTP 502' >&2; exit 1";

  /** The real deps over a `gh` whose nth call runs the nth script, and the calls it got. */
  const over = (...scripts: string[]) => {
    const root = mkdtempSync(join(tmpdir(), "park-ready-"));
    roots.push(root);
    const calls = join(root, "gh.log");
    writeFileSync(
      join(root, "gh"),
      [
        "#!/usr/bin/env bash",
        `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}`,
        `case "$(wc -l < ${JSON.stringify(calls)} | tr -d ' ')" in`,
        ...scripts.map((script, n) => `  ${n + 1}) ${script} ;;`),
        "esac",
      ].join("\n"),
    );
    chmodSync(join(root, "gh"), 0o755);
    const deps = defaultDeps({ ...process.env, PATH: `${root}:${process.env.PATH ?? ""}` }, root);
    return { deps, calls: () => readFileSync(calls, "utf8").trim().split("\n") };
  };

  it("repeats a call this side ended, once, since it sets a state", () => {
    const draft = over(UNKNOWN, "exit 0");
    draft.deps.draft(7);
    expect(draft.calls()).toEqual(["pr ready 7 --undo", "pr ready 7 --undo"]);
    const ready = over(UNKNOWN, "exit 0");
    ready.deps.ready(7);
    expect(ready.calls()).toEqual(["pr ready 7", "pr ready 7"]);
  });

  it("throws with the reason when the repeat is not ok either", () => {
    const ended = over(UNKNOWN, UNKNOWN, "exit 0");
    expect(() => ended.deps.draft(7)).toThrow("gh pr ready failed: printed more than 64 MB");
    expect(ended.calls()).toHaveLength(2);
    const failed = over(UNKNOWN, FAILED, "exit 0");
    expect(() => failed.deps.draft(7)).toThrow("HTTP 502");
    expect(failed.calls()).toHaveLength(2);
  });

  it("does not repeat a call that failed", () => {
    const { deps, calls } = over(FAILED, "exit 0");
    expect(() => deps.ready(7)).toThrow("gh pr ready 7 failed: HTTP 502");
    expect(calls()).toEqual(["pr ready 7"]);
  });
});

describe("the CLI over a real checkout", () => {
  const roots: string[] = [];
  afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

  /** A clone on the PR's pushed branch, a `gh` that answers from files, and the backoff a settle left. */
  const checkout = () => {
    const root = mkdtempSync(join(tmpdir(), "park-blocked-"));
    roots.push(root);
    const work = join(root, "work");
    const bin = join(root, "bin");
    const env = { ...process.env, ...fixtureGitEnv(FIXTURE_GIT_IDENTITY) } as NodeJS.ProcessEnv;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")], { env });
    execFileSync("git", ["clone", "-q", join(root, "origin.git"), work], { env, stdio: "ignore" });
    git("checkout", "-q", "-B", "main");
    git("commit", "-q", "--allow-empty", "-m", "base");
    git("push", "-q", "origin", "main");
    git("switch", "-q", "-c", "ralph/4573-import-limits");
    git("commit", "-q", "--allow-empty", "-m", "work");
    git("push", "-q", "origin", "HEAD");
    mkdirSync(join(work, ".ralph/logs"), { recursive: true });
    writeFileSync(join(work, ".ralph/config.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(__dirname, "../fixtures/loggd/.ralph/config.json"), "utf8")), repo: REPO }));
    writeFileSync(join(work, STATE_RELATIVE_PATH), JSON.stringify(state()));
    mkdirSync(bin);
    const calls = join(root, "gh.log");
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/usr/bin/env bash",
        `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}`,
        'case "$*" in',
        `  "pr list"*) echo ${JSON.stringify(JSON.stringify([pull()])).replaceAll("$", "\\$")} ;;`,
        '  "api"*"pulls/4737"*) exit 1 ;;',
        `  "api"*"issues/4737"*) echo '{"state":"open"}' ;;`,
        `  "issue view"*) echo '{"number":4573,"state":"OPEN","labels":[{"name":"ralph-wip"}],"assignees":[],"title":"t","closedAt":null}' ;;`,
        "esac",
        "exit 0",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const store = join(root, "parks.json");
    const push = join(root, "push.ts");
    writeFileSync(push, "");
    const run = () =>
      spawnSync("bun", [fileURLToPath(new URL("./park-blocked-pr.ts", import.meta.url))], {
        cwd: work, encoding: "utf8", timeout: 60_000,
        env: { ...env, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`, RALPH_PROJECT: work, RALPH_LOOP_NAME: "ralph", RALPH_PARK_STORE: store, RALPH_PUSH_CLI: push },
      });
    return { work, git, run, store, gh: () => readFileSync(calls, "utf8") };
  };

  it("parks the ticket, drafts the PR and leaves the branch", () => {
    const c = checkout();
    const out = c.run();
    expect(out.status, out.stdout + out.stderr).toBe(0);
    expect(c.gh()).toContain("pr ready 4729 --undo -R acme/app");
    expect(c.gh()).toContain("ralph-blocked");
    expect(listStore(c.store)).toEqual([expect.objectContaining({ ticket: 4573, pr: 4729, loop: "ralph", condition: { kind: "reference", ref: "acme/app#4737" } })]);
    expect(c.git("branch", "--show-current")).toBe("");
    expect(c.git("rev-list", "--count", "origin/main..HEAD")).toBe("0");
    expect(existsSync(join(c.work, ".ralph/logs/block-park.json"))).toBe(false);
  });

  it("leaves a checkout with an unpushed commit exactly where it is", () => {
    const c = checkout();
    c.git("commit", "-q", "--allow-empty", "-m", "not pushed");
    const out = c.run();
    expect(out.status, out.stdout + out.stderr).toBe(1);
    expect(out.stdout).toContain("not pushed");
    expect(c.git("branch", "--show-current")).toBe("ralph/4573-import-limits");
    expect(c.gh()).not.toContain("pr ready");
    expect(listStore(c.store)).toEqual([]);
  });
});
