import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LiveIssue } from "../frontier/next-tasks";
import { type BackoffState, type BlockerRef, STATE_RELATIVE_PATH } from "../loop/backoff";
import { FIXTURE_GIT_IDENTITY, fixtureGitEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { latestBlockReason, rescuableBlock } from "./block-reason";
import { type BlockSpentDeps, blockSpentTicket, defaultDeps } from "./block-spent-ticket";

subprocessSuite("runs the CLI under bun over a git checkout with a fake gh, and a tracker that never answers");

const LOGGD = join(__dirname, "..", "fixtures", "loggd");
const previousProject = process.env.RALPH_PROJECT;
beforeEach(() => { process.env.RALPH_PROJECT = LOGGD; });
afterEach(() => {
  if (previousProject === undefined) delete process.env.RALPH_PROJECT;
  else process.env.RALPH_PROJECT = previousProject;
});

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const scratch = (): string => {
  const root = mkdtempSync(join(tmpdir(), "block-spent-"));
  roots.push(root);
  return root;
};

const blockedOn = (key: string, summary = "waits on something"): BlockerRef => ({ key, summary, clearedBy: null, shared: /^(ci|ref):/.test(key) });
const state = (over: Partial<BackoffState> = {}): BackoffState => ({
  version: 1, reason: "external", pr: null, fingerprint: null, strikes: 4, waitedSeconds: 21600, since: "2026-12-30T00:00:00Z",
  blocker: null, ticket: 7, ...over,
});
const issue = (over: Partial<LiveIssue> = {}): LiveIssue => ({ assignees: [], labels: [{ name: "ralph-wip" }], state: "open", ...over });
const fails = (why: string) => async (): Promise<never> => { throw new Error(why); };

/** Every network read and every write, in order. */
const setup = (over: Partial<BlockSpentDeps> = {}) => {
  const reads: string[] = [];
  const writes: string[] = [];
  const comments: string[] = [];
  const deps: BlockSpentDeps = {
    loop: "ralph", role: "coder",
    state: () => state(),
    lease: () => ({ ticket: 7 }),
    live: async (ticket) => { reads.push(`live ${ticket}`); return issue(); },
    openPrs: async (ticket) => { reads.push(`prs ${ticket}`); return []; },
    // The stop's alert, as it is mirrored on the ticket.
    comments: async () => [{ body: "### Ticket #7 blocked\n\nbacked off for 21600s", createdAt: "2026-12-30T06:00:00Z" }],
    comment: async (ticket, body) => { writes.push(`comment ${ticket}`); comments.push(body); },
    block: async (ticket) => void writes.push(`block ${ticket}`),
    ...over,
  };
  return { deps, reads, writes, comments };
};

describe("the label is left", () => {
  const local: [string, Partial<BlockSpentDeps>, string][] = [
    ["a role other than coder", { role: "triager" }, "role is triager"],
    ["no role", { role: undefined }, "role is not set"],
    ["no state", { state: () => null }, "no backoff state"],
    ["a wait on a pull request", { state: () => state({ pr: 12 }) }, "PR #12"],
    ["a state with no ticket", { state: () => state({ ticket: null }) }, "names no ticket"],
    ["a ci: blocker", { state: () => state({ blocker: blockedOn("ci:test:lint") }) }, "ci:test:lint"],
    ["a lease on another ticket", { lease: () => ({ ticket: 8 }) }, "a lease on #8"],
    ["no lease", { lease: () => ({ ticket: null }) }, "no lease"],
    ["an unreadable lease", { lease: () => "unread" }, "lease could not be read"],
  ];
  it.each(local)("for %s, with no network read", async (_name, over, why) => {
    const { deps, reads, writes } = setup(over);
    expect(await blockSpentTicket("backoff-exhausted-shared", deps)).toEqual({ blocked: false, why: expect.stringContaining(why) });
    expect([reads, writes]).toEqual([[], []]);
  });

  const remote: [string, Partial<BlockSpentDeps>, string][] = [
    ["a closed ticket", { live: async () => issue({ state: "closed" }) }, "#7 is closed"],
    ["an unknown issue state", { live: async () => issue({ state: undefined }) }, "unknown state"],
    ["a ticket without this loop's claim", { live: async () => issue({ labels: [{ name: "rafa-wip" }] }) }, "does not carry ralph-wip"],
    ["an open pull request here", { openPrs: async () => [31] }, "open PR #31"],
    ["an open pull request in a sibling repository", { live: async () => issue({ siblingPullRequests: ["acme/api#5"] }) }, "open PR acme/api#5"],
    ["an unreadable issue", { live: fails("HTTP 502") }, "ticket #7 could not be read: HTTP 502"],
    ["an unreadable pull request list", { openPrs: fails("HTTP 503") }, "open pull requests could not be read: HTTP 503"],
  ];
  it.each(remote)("for %s", async (_name, over, why) => {
    const { deps, writes } = setup(over);
    expect(await blockSpentTicket("backoff-exhausted-shared", deps)).toEqual({ blocked: false, why: expect.stringContaining(why) });
    expect(writes).toEqual([]);
  });

  it("when the comment fails", async () => {
    const { deps, writes } = setup({ comment: fails("timed out") });
    expect(await blockSpentTicket("backoff-exhausted-shared", deps)).toEqual({
      blocked: false, why: "label left: the reason could not be written on ticket #7: timed out",
    });
    expect(writes).toEqual([]);
  });

  it("when the label write fails", async () => {
    const { deps } = setup({ block: fails("HTTP 500") });
    expect(await blockSpentTicket("backoff-exhausted", deps)).toEqual({ blocked: false, why: "ticket #7 may still be ralph-wip, blocking it failed: HTTP 500" });
  });
});

describe("the ticket is blocked", () => {
  it.each([
    ["no blocker", null],
    ["a ref: blocker", blockedOn("ref:acme/app#9")],
    ["another key", blockedOn("db:unreachable")],
  ])("for %s, without a comment when the event's own alert says why", async (_name, blocker) => {
    const { deps, writes } = setup({ state: () => state({ blocker }) });
    const result = await blockSpentTicket("backoff-exhausted", deps);
    expect(result.blocked).toBe(true);
    for (const said of ["#7", "remove `ralph-blocked`", "Rescue", "restarting the loop is not enough"]) expect(result.why).toContain(said);
    expect(writes).toEqual(["block 7"]);
  });

  it.each<[string, Partial<BlockSpentDeps>]>([
    ["has no comment", { comments: async () => [] }],
    ["has only a block from before this wait", { comments: async () => [{ body: "blocked: an older reason", createdAt: "2026-12-01T00:00:00Z" }] }],
    ["cannot be read for comments", { comments: fails("HTTP 502") }],
  ])("says why itself when the alert did not land and the ticket %s", async (_name, over) => {
    const { deps, writes, comments } = setup(over);
    expect((await blockSpentTicket("backoff-exhausted", deps)).blocked).toBe(true);
    expect(writes).toEqual(["comment 7", "block 7"]);
    expect(rescuableBlock(latestBlockReason([{ body: comments[0]! }]))).toBe(true);
  });

  it("says why on the ticket first when the event raises no alert, in words the Rescue accepts", async () => {
    const summary = "flaky test needs a migration";
    const { deps, writes, comments } = setup({ state: () => state({ blocker: blockedOn("ref:acme/app#9", summary) }) });
    expect((await blockSpentTicket("backoff-exhausted-shared", deps)).blocked).toBe(true);
    expect(writes).toEqual(["comment 7", "block 7"]);
    const [first, ...later] = comments[0]!.split("\n");
    expect(first).toMatch(/^blocked: loop ralph stopped .*no pull request/);
    expect(later.join("\n")).toContain(summary);
    expect(rescuableBlock(latestBlockReason([{ body: comments[0]! }]))).toBe(true);
  });
});

it("comes back with a reason from a tracker that never answers", async () => {
  const root = scratch();
  const trackerCli = join(root, "silent.ts");
  writeFileSync(trackerCli, "setInterval(() => {}, 1000);\n");
  const real = defaultDeps({ ...process.env, RALPH_LOOP_NAME: "ralph" }, root, { timeoutMs: 300, graceMs: 100, trackerCli });
  const { deps } = setup({ block: real.block });
  const started = performance.now();
  const result = await blockSpentTicket("backoff-exhausted", deps);
  expect(result).toEqual({ blocked: false, why: "ticket #7 may still be ralph-wip, blocking it failed: tracker.ts blocked timed out after 300ms; it may have landed" });
  // A timer may fire a hair early against another clock.
  expect(performance.now() - started).toBeGreaterThanOrEqual(290);
});

describe("the CLI", () => {
  /** A checkout whose run holds #7, and a `gh` that lists `prs` as the open pull requests. */
  const checkout = (prs: object[]) => {
    const root = scratch();
    const work = join(root, "work");
    const bin = join(root, "bin");
    mkdirSync(join(work, ".ralph/logs"), { recursive: true });
    mkdirSync(bin);
    const env = { ...process.env, ...fixtureGitEnv(FIXTURE_GIT_IDENTITY) } as NodeJS.ProcessEnv;
    execFileSync("git", ["init", "-q", "-b", "main", work], { env });
    const config = JSON.parse(readFileSync(join(LOGGD, ".ralph/config.json"), "utf8")) as object;
    writeFileSync(join(work, ".ralph/config.json"), JSON.stringify({ ...config, repo: "acme/app" }));
    writeFileSync(join(work, STATE_RELATIVE_PATH), JSON.stringify(state()));
    const leases = join(root, "leases.json");
    const at = new Date().toISOString();
    writeFileSync(leases, JSON.stringify({
      version: 1,
      leases: { 7: { issue: 7, loop: "ralph", run: "run-1", claim: "c", pid: process.pid, claimedAt: at, heartbeatAt: at, expiresAt: "2099-01-01T00:00:00.000Z" } },
    }));
    const calls = join(root, "gh.log");
    writeFileSync(join(root, "prs.json"), JSON.stringify(prs));
    writeFileSync(join(bin, "gh"), [
      "#!/usr/bin/env bash",
      `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}`,
      'case "$*" in',
      `  "pr list"*) cat ${JSON.stringify(join(root, "prs.json"))} ;;`,
      `  "issue view"*) echo '{"number":7,"state":"OPEN","labels":[{"name":"ralph-wip"}],"assignees":[],"title":"t","closedAt":null,"closedByPullRequestsReferences":[]}' ;;`,
      "esac",
      "exit 0",
    ].join("\n"));
    chmodSync(join(bin, "gh"), 0o755);
    const run = (...args: string[]) =>
      spawnSync("bun", [fileURLToPath(new URL("./block-spent-ticket.ts", import.meta.url)), ...args], {
        cwd: work, encoding: "utf8", timeout: 60_000,
        env: {
          ...env, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`, RALPH_PROJECT: work, RALPH_LOOP_NAME: "ralph",
          RALPH_LOOP_ROLE: "coder", RALPH_RUN_ID: "run-1", RALPH_CLAIM_LEASE_PATH: leases, RALPH_PARK_STORE: join(root, "parks.json"),
        },
      });
    return { run, gh: () => readFileSync(calls, "utf8") };
  };

  it("swaps the claim for the block, and prints one line", () => {
    // Another ticket's pull request is no reason to leave this one.
    const c = checkout([{ number: 30, headRefName: "ralph/70-other", body: "Closes #70", closingIssuesReferences: [] }]);
    const out = c.run("--event", "backoff-exhausted");
    expect(out.status, out.stdout + out.stderr).toBe(0);
    expect(out.stdout).toMatch(/^block-spent-ticket: ticket #7 is now ralph-blocked\..*\n$/);
    expect(c.gh()).toContain("ralph-blocked");
    expect(c.gh()).toContain("--limit 1000");
    // No alert was mirrored here, so the script says why itself.
    expect(c.gh()).toContain("issue comment 7");
  });

  it.each([
    ["its branch", { headRefName: "ralph/7-slice", body: "" }],
    ["its body", { headRefName: "someone/slice", body: "Part of #7" }],
  ])("leaves the label for a pull request linked by %s", (_name, pr) => {
    const c = checkout([{ number: 31, closingIssuesReferences: [], ...pr }]);
    const out = c.run("--event", "backoff-exhausted-shared");
    expect(out.status, out.stdout + out.stderr).toBe(1);
    expect(out.stdout).toBe("block-spent-ticket: label left: ticket #7 has open PR #31\n");
    expect(c.gh()).not.toContain("ralph-blocked");
  });

  it("refuses an event it does not know", () => {
    const c = checkout([]);
    expect(c.run("--event", "no-progress").status).toBe(64);
    expect(c.run().status).toBe(64);
  });
});
