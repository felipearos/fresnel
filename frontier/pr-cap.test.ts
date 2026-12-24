// @vitest-environment node
/** The cap on a project's open pull requests: what counts, and what it holds (#921). */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ClaimLease } from "../claims/claim-lease";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import type { ProjectFile } from "../projects/project-file";
import { decide, frontierOutcome } from "./frontier-gate";
import { capText, claimedTickets, countOpen, isCapUnread, isFull, parseCap, type CapPull } from "./pr-cap";

subprocessSuite("runs the frontier through bun, in two clones");
stripGitLocationEnv();

const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-pr-cap-")));
afterAll(() => rmSync(parent, { recursive: true, force: true }));
const BUN = process.env.RALPH_TEST_BUN ?? "bun";

const STAMP = /🤖 (ralph|rafa) loop/i;
const pull = (over: Partial<CapPull> = {}): CapPull => ({ isDraft: false, body: "🤖 ralph loop", tickets: [], ...over });

describe("what counts", () => {
  it("is what the loops have open, and their claims with nothing open yet", () => {
    const pulls = [
      pull({ tickets: [1] }),
      pull({ body: "🤖 Rafa loop", tickets: [2] }),
      pull({ isDraft: true, tickets: [3] }),
      pull({ body: "by hand" }),
      pull({ body: null }),
    ];
    expect(countOpen(4, pulls, [1, 3, 4], STAMP)).toEqual({ max: 4, open: 4, pulls: 2, claims: 2 });
    expect(countOpen(4, pulls, [1], STAMP)).toEqual({ max: 4, open: 2, pulls: 2, claims: 0 });
  });

  it("reads a claim off its label, or off a lease taken since the census", () => {
    const nowMs = Date.parse("2026-12-23T12:00:00Z");
    const lease = (issue: number, over: Partial<ClaimLease> = {}): ClaimLease => ({
      version: 1, issue, run: "r", owner: "o", loop: "ralph", pid: null, host: "h", worktree: "/w", branch: null, claim: "ralph-wip", logs: "", usageLedger: "",
      claimedAt: new Date(nowMs - 60_000).toISOString(), heartbeatAt: new Date(nowMs).toISOString(), expiresAt: new Date(nowMs + 60_000).toISOString(), attempt: 1, history: [], ...over,
    });
    const held = (labels: Record<number, string[]>, leases: ClaimLease[], specs: number[] = []) =>
      claimedTickets({
        tickets: new Map(Object.entries(labels).map(([n, names]) => [Number(n), { labels: new Set(names), spec: specs.includes(Number(n)) }])),
        leases: Object.fromEntries(leases.map((entry) => [String(entry.issue), entry])),
        labels: ["ralph-wip", "rafa-wip"],
        censusMs: nowMs - 1_000,
        clock: { nowMs, pidAlive: () => false },
      });
    const expired = { expiresAt: new Date(nowMs - 1).toISOString() };
    const fresh = { claimedAt: new Date(nowMs).toISOString() };
    expect(held({ 1: ["ralph-wip"], 2: ["rafa-wip"], 3: ["tria-wip"], 4: [] }, [lease(1)])).toEqual([1, 2]);
    // A dead loop's: anyone may take the ticket over, so it holds no place.
    expect(held({ 1: ["ralph-wip"] }, [lease(1, expired)])).toEqual([]);
    // Taken after the census was read, so its label is not in it; an old lease with no label is over.
    expect(held({ 1: [], 2: [] }, [lease(1, fresh), lease(2)])).toEqual([1]);
    expect(held({ 1: [] }, [lease(1, { ...fresh, claim: "tria-wip" })])).toEqual([]);
    // Closing a spec opens no pull request.
    expect(held({ 1: ["ralph-wip"], 2: [] }, [lease(2, fresh)], [1, 2])).toEqual([]);
  });

  it("is said in few words, and read back only when it is one", () => {
    const cap = { max: 6, open: 6, pulls: 5, claims: 1 };
    expect(capText(cap)).toBe("6 of 6 open (5 pull requests, 1 claim without one)");
    expect(capText({ max: 6, open: 1, pulls: 1, claims: 0 })).toBe("1 of 6 open (1 pull request)");
    expect([isFull(cap), isFull({ ...cap, open: 5 }), isFull({ ...cap, open: 7 })]).toEqual([true, false, true]);
    expect(parseCap(JSON.parse(JSON.stringify(cap)))).toEqual(cap);
    for (const field of [undefined, null, 6, {}, { ...cap, open: "6" }]) expect(parseCap(field)).toBeNull();
  });
});

describe("the coder's gate at the cap", () => {
  const cap = { max: 2, open: 2, pulls: 2, claims: 0 };
  const empty = { ticket: null, title: null, claimed: false, obstructed: [], cap };

  it("waits, saying so, and still sends a loop to the work it has", () => {
    expect(decide({ prs: [], pick: empty, claims: [] })).toEqual({ work: false, why: "no new ticket: 2 of 2 open (2 pull requests)" });
    const mine = { number: 9, isDraft: false, body: "🤖 ralph loop" };
    expect(decide({ prs: [mine], pick: empty, claims: [] })).toMatchObject({ work: true, fields: { watchPr: 9 } });
    expect(decide({ prs: [], pick: empty, claims: [{ number: 5 }] })).toMatchObject({ work: true, fields: { held: true } });
    expect(decide({ prs: [], pick: empty, claims: [], closableParent: 7 })).toMatchObject({ work: true, why: expect.stringContaining("closing it is the task") });
  });

  it("names the repository it could not read", () => {
    const error = "the open pull requests of example-org/acme-web could not be read: HTTP 502";
    const { pick, reason } = frontierOutcome(false, JSON.stringify({ ticket: null, claimed: false, obstructed: [], error }), "exit 1");
    expect(pick).toBeNull();
    expect(isCapUnread(reason!)).toBe(true);
    expect(isCapUnread("the tracker is down")).toBe(false);
    expect(decide({ prs: [], pick, claims: [], reasons: { frontier: reason! } })).toMatchObject({ undetermined: true, why: expect.stringContaining("example-org/acme-web") });
  });
});

interface Pull { number: number; isDraft?: boolean; headRefName?: string; body?: string; closes?: number[] }

/** Two clones over one fake `gh`: its issues and pull requests are a file, and it logs what it was asked. */
function project(name: string, issues: Record<number, string[]>, over: Partial<ProjectFile>) {
  const dir = join(parent, name);
  const repos: TwoRepos = twoRepos(dir, over);
  const bin = join(dir, "bin");
  const state = join(dir, "github.json");
  const log = join(dir, "gh.log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(join(bin, "gh"), `#!${realBun()}
const { readFileSync, writeFileSync, appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const read = () => JSON.parse(readFileSync(${JSON.stringify(state)}, "utf8"));
const { issues, pulls, broken } = read();
const names = (n) => (issues[n] ?? []).map((name) => ({ name }));
const after = (flag) => args[args.indexOf(flag) + 1];
appendFileSync(${JSON.stringify(log)}, args.slice(0, 2).join(" ") + (args.includes("--repo") ? " " + after("--repo") : "") + (args.includes("--add-label") ? " +" + after("--add-label") : "") + "\\n");
if (args[0] === "pr" && args[1] === "list") {
  const repo = args.includes("--repo") ? after("--repo") : null;
  if (repo !== null && broken === repo) { console.error("HTTP 502: Bad Gateway"); process.exit(1); }
  console.log(JSON.stringify((pulls[repo] ?? []).map((pr) => ({ isDraft: false, headRefName: "x", body: "", ...pr, closingIssuesReferences: (pr.closes ?? []).map((number) => ({ number })) }))));
} else if (args[0] === "api" && args[1] === "graphql") {
  const nodes = Object.keys(issues).map((n) => ({ number: Number(n), title: "ticket " + n, body: "", author: { login: "someone" }, labels: { nodes: names(n) }, assignees: { nodes: [] }, comments: { nodes: [] }, blockedBy: { totalCount: 0, nodes: [] } }));
  console.log("HTTP/2.0 200 OK\\nX-Ratelimit-Remaining: 4999\\n\\n" + JSON.stringify({ data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } }));
} else if (args[0] === "issue" && args[1] === "view") {
  console.log(JSON.stringify({ labels: names(args[2]), assignees: [], closedByPullRequestsReferences: [], state: "OPEN" }));
} else if (args[0] === "issue" && args[1] === "edit") {
  const now = read();
  if (args.includes("--add-label")) now.issues[args[2]].push(after("--add-label"));
  if (args.includes("--remove-label")) now.issues[args[2]] = now.issues[args[2]].filter((name) => name !== after("--remove-label"));
  writeFileSync(${JSON.stringify(state)}, JSON.stringify(now));
} else console.log("[]");
`);
  chmodSync(join(bin, "gh"), 0o755);
  const world: { issues: Record<number, string[]>; pulls: Record<string, Pull[]>; broken?: string } = { issues, pulls: {} };
  const save = () => writeFileSync(state, JSON.stringify(world));
  save();
  return {
    repos,
    /** Change the pull requests, or which repository's cannot be read. */
    set: (pulls: Record<string, Pull[]>, broken?: string) => {
      world.issues = (JSON.parse(readFileSync(state, "utf8")) as typeof world).issues;
      world.pulls = pulls;
      if (broken === undefined) delete world.broken;
      else world.broken = broken;
      save();
    },
    labels: () => (JSON.parse(readFileSync(state, "utf8")) as typeof world).issues,
    calls: () => readFileSync(log, "utf8").split("\n").filter((line) => line !== ""),
    run: (root: string, loop: string, args: string[]) =>
      new Promise<{ code: number | null; out: string; err: string }>((done) => {
        let out = "";
        let err = "";
        const child = spawn(BUN, [join(__dirname, "next-tasks.ts"), ...args], {
          cwd: root,
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...repos.env, PATH: `${bin}:${process.env.PATH ?? ""}`, RALPH_PROJECT: root, RALPH_LOOP_NAME: loop, RALPH_RUN_ID: `${loop}-run-1`, RALPH_SUPERVISOR_PID: String(process.pid), RALPH_JAV: join(dir, "jav.json") },
        });
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
        child.on("close", (code) => done({ code, out, err }));
      }),
  };
}
const realBun = (): string => (BUN.includes("/") ? BUN : "/usr/bin/env bun");
const READY = "ready-for-agent";
const mine = (number: number, over: Partial<Pull> = {}): Pull => ({ number, body: "🤖 ralph loop", ...over });

describe("a claim in a project with a cap", () => {
  it("is held at the cap, whichever repository the pull requests are in, and let through once when one closes", async () => {
    const p = project("held", { 1: [READY, "repo:api"], 2: [READY, "repo:web"] }, { maxOpenPullRequests: 2 });
    p.set({ "example-org/acme-api": [mine(10)], "example-org/acme-web": [mine(11, { body: "🤖 rafa loop" }), mine(12, { isDraft: true }), mine(13, { body: "by hand" })] });
    const held = await p.run(p.repos.api, "ralph", ["--take-one"]);
    expect(JSON.parse(held.out), held.err).toMatchObject({ ticket: null, claimed: false, obstructed: [], error: null, cap: { max: 2, open: 2, pulls: 2, claims: 0 } });
    expect(p.calls().filter((call) => call.includes("+"))).toEqual([]);

    p.set({ "example-org/acme-web": [mine(11)] });
    const first = await p.run(p.repos.api, "ralph", ["--take-one"]);
    expect(JSON.parse(first.out), first.err).toMatchObject({ ticket: 1, claimed: true });
    // The claim has no pull request yet, and takes the place.
    const second = await p.run(p.repos.web, "rafa", ["--take-one"]);
    expect(JSON.parse(second.out), second.err).toMatchObject({ ticket: null, cap: { open: 2, pulls: 1, claims: 1 } });
    // Its pull request takes the claim's place, not another one.
    p.set({ "example-org/acme-api": [mine(14, { headRefName: "ralph/1-search" })], "example-org/acme-web": [mine(11)] });
    const report = await p.run(p.repos.web, "rafa", ["--dry-run", "--json"]);
    expect(JSON.parse(report.out).cap, report.err).toEqual({ max: 2, open: 2, pulls: 2, claims: 0 });
    expect((await p.run(p.repos.web, "rafa", ["--dry-run"])).out).toContain("2 of 2 open (2 pull requests)");
    // The dashboard draws the report's count, so it is the gate's own, from either repository (#928).
    const [picked, drawn] = await Promise.all([p.run(p.repos.web, "rafa", ["--take-one", "--dry-run"]), p.run(p.repos.api, "ralph", ["--dry-run", "--json"])]);
    expect(JSON.parse(picked.out).cap, picked.err).toEqual(JSON.parse(report.out).cap);
    expect(JSON.parse(drawn.out).cap, drawn.err).toEqual(JSON.parse(report.out).cap);
  });

  it("goes to one of two loops that race for the last place", async () => {
    const p = project("race", { 1: [READY, "repo:api"], 2: [READY, "repo:web"] }, { maxOpenPullRequests: 1 });
    const [api, web] = await Promise.all([p.run(p.repos.api, "ralph", ["--take-one"]), p.run(p.repos.web, "rafa", ["--take-one"])]);
    const picks = [api, web].map(({ out, err }) => JSON.parse(out || err) as { claimed: boolean; cap?: unknown });
    expect(picks.map((pick) => pick.claimed).sort(), api.err + web.err).toEqual([false, true]);
    expect(picks.find((pick) => !pick.claimed)!.cap).toEqual({ max: 1, open: 1, pulls: 0, claims: 1 });
    expect(Object.values(p.labels()).flat().filter((label) => label.endsWith("-wip"))).toHaveLength(1);
  });

  it("is held while a repository cannot be read, which it names, and goes on once it can", async () => {
    const p = project("unread", { 1: [READY, "repo:api"] }, { maxOpenPullRequests: 5 });
    p.set({}, "example-org/acme-web");
    const held = await p.run(p.repos.api, "ralph", ["--take-one"]);
    expect(held.code).toBe(1);
    expect(JSON.parse(held.out)).toMatchObject({ ticket: null, claimed: false, error: expect.stringMatching(/^the open pull requests of example-org\/acme-web could not be read: .*502/s) });
    const report = await p.run(p.repos.api, "ralph", ["--dry-run", "--json"]);
    expect(JSON.parse(report.out).cap, report.err).toEqual({ unread: expect.stringContaining("example-org/acme-web") });
    p.set({});
    expect(JSON.parse((await p.run(p.repos.api, "ralph", ["--take-one"])).out)).toMatchObject({ ticket: 1, claimed: true });
  });

  it("works for a project file with one repository, and asks GitHub nothing more without a cap", async () => {
    const one = project("one", { 1: [READY] }, { maxOpenPullRequests: 1 });
    writeFileSync(one.repos.filePath, JSON.stringify({ ...one.repos.file, repos: one.repos.file.repos.slice(0, 1) }));
    one.set({ "example-org/acme-api": [mine(10)] });
    expect(JSON.parse((await one.run(one.repos.api, "ralph", ["--take-one", "--dry-run"])).out)).toMatchObject({ ticket: null, cap: { open: 1 } });

    const none = project("none", { 1: [READY, "repo:api"] }, {});
    none.set({ "example-org/acme-api": [mine(10), mine(11)] });
    expect(JSON.parse((await none.run(none.repos.api, "ralph", ["--take-one", "--dry-run"])).out)).toMatchObject({ ticket: 1 });
    // The second is the claim's own look at the other repository (#918), once: the cap would ask each of them.
    expect(none.calls().filter((call) => call.startsWith("pr list"))).toEqual(["pr list", "pr list example-org/acme-web"]);
    const report = await none.run(none.repos.api, "ralph", ["--dry-run", "--json"]);
    expect(JSON.parse(report.out), report.err).not.toHaveProperty("cap");
  });
});
