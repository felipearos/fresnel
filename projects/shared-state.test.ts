// @vitest-environment node
/**
 * Where each store of a checkout lives, and that the repositories of a project
 * share the ones that say who has a ticket (#917).
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { storePathFromGit as ciHealthPath } from "../ci-doctor/store";
import { blockerStorePath } from "../claims/blocker-store";
import { CLAIM_REFUSED_EXIT, claimLease, leasePathFromGit, reclaimClaim, type LeaseStore } from "../claims/claim-lease";
import { storePathFromGit as hostLeasePath } from "../claims/host-lease";
import { parkStorePath } from "../claims/park-store";
import { clerkKpiStatePath } from "../clerk/kpi";
import { clerkMetricsPath } from "../clerk/metrics";
import { clerkStorePath } from "../clerk/store";
import { recoverLeaseIo } from "../frontier/next-tasks";
import { sleepPathFor } from "../loop/project-sleep";
import { speedPath } from "../loop/speed";
import { medicClaimLockPath } from "../pr-medic/adoption";
import { storePathFromGit as reviewerPath } from "../reviewer/store";
import { overridePath as claudeAccountsPath } from "../runners/claude-account";
import { leaseStorePath } from "../runners/runner-failure";
import { storePathFromGit as sentinelPath } from "../sentinel/store";
import { stripGitLocationEnv } from "../test-support/test-git-env";
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoRepos, type TwoRepos } from "../test-support/two-repos";
import { closedCensusPath } from "../tracker/closed-census";
import { overridePath as usageStopPath } from "../usage/usage-stop";
import { storePathFromGit as verifierPath } from "../verifier/watches";
import { MARKER_NAME } from "./project-file";

subprocessSuite("runs git and the claim CLIs through bun, in two clones");
stripGitLocationEnv();

const HOME = join(__dirname, "..");
const BUN = process.env.RALPH_TEST_BUN ?? "bun";
const parent = realpathSync(mkdtempSync(join(tmpdir(), "ralph-shared-state-")));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

/** Every store in git's common directory: its path under that directory, and who shares it. */
const STORES: [name: string, pathOf: (root: string) => string, under: string, shared: boolean][] = [
  ["claim leases", leasePathFromGit, "ralph-claim-leases.json", true],
  ["claim leases, as the failure record finds them", leaseStorePath, "ralph-claim-leases.json", true],
  ["sleep", sleepPathFor, "ralph-sleep.json", true],
  ["host lease", hostLeasePath, "ralph-host-lease.json", true],
  ["usage-stop override", usageStopPath, "ralph-usage-stop.json", true],
  ["Claude account override", claudeAccountsPath, "ralph-claude-accounts.json", true],
  ["speed ledger", (root) => speedPath("rafa", {}, root), "ralph/speed/rafa.jsonl", true],
  ["clerk store", (root) => clerkStorePath("clara", root), "ralph/clerk/clara.json", true],
  ["clerk metrics", (root) => clerkMetricsPath("clara", root), "ralph/clerk/clara.metrics.jsonl", true],
  ["clerk report", (root) => clerkKpiStatePath("clara", root), "ralph/clerk/clara.kpi.json", true],
  ["sentinel issues", sentinelPath, "ralph/sentinel-issues.json", true],
  ["parks", parkStorePath, "ralph-parks.json", false],
  ["blockers", blockerStorePath, "ralph-blockers.json", false],
  ["CI health", ciHealthPath, "ralph/ci-health.json", false],
  ["pr-medic claim lock", medicClaimLockPath, "ralph/pr-medic-claim.lock", false],
  ["reviewer pull requests", reviewerPath, "ralph/reviewer-pulls.json", false],
  ["verifier watches", verifierPath, "ralph/verifier-watches.json", false],
  ["closed issues", (root) => closedCensusPath(root), "ralph-closed-census.json", false],
];

let two: TwoRepos;
beforeAll(() => {
  two = twoRepos(parent);
});

describe("where a store lives", () => {
  it("is the checkout's own git directory in a project of one repository", () => {
    const alone = join(parent, "acme-alone");
    mkdirSync(alone);
    two.git(alone, "init", "-q");
    for (const [name, pathOf, under] of STORES) expect(pathOf(alone), name).toBe(join(alone, ".git", under));
  });

  it("does not move for the home repository when a second one joins", () => {
    for (const [name, pathOf, under] of STORES) expect(pathOf(two.api), name).toBe(join(two.api, ".git", under));
  });

  it("is home's for what the project shares, from another repository and its worktrees", () => {
    const loop = join(parent, "rafa-loop");
    two.git(two.web, "worktree", "add", "-q", "--detach", loop);
    for (const [name, pathOf, under, shared] of STORES) {
      const expected = join(shared ? two.api : two.web, ".git", under);
      expect(pathOf(two.web), name).toBe(expected);
      expect(pathOf(loop), name).toBe(expected);
    }
  });

  it("is told to a script by the CLI", () => {
    const stateDir = (cwd: string) => spawnSync(BUN, [join(HOME, "projects/projects.ts"), "state-dir"], { cwd, encoding: "utf8", env: two.env });
    expect(stateDir(two.web).stdout.trim()).toBe(join(two.api, ".git"));
  });

  it("is where the supervisor looks for the sleep marker between iterations", () => {
    // The statements themselves: a supervisor started for one line would need a whole scratch harness.
    const lines = /^RALPH_SLEEP_MARKER="\$\(git [\s\S]*?\/\.ralph-sleep\.json}"$/m.exec(readFileSync(join(HOME, "ralph.sh"), "utf8"))![0];
    const marker = (cwd: string, home = HOME) =>
      spawnSync("bash", ["-euo", "pipefail", "-c", `${lines}\nprintf %s "$RALPH_SLEEP_MARKER"`], { cwd, encoding: "utf8", env: { ...two.env, RALPH_HOME: home } }).stdout;
    expect(marker(two.web)).toBe(sleepPathFor(two.web));
    expect(marker(two.api)).toBe(join(two.api, ".git", "ralph-sleep.json"));
    // A CLI that cannot answer leaves the checkout's own, never an empty path.
    expect(marker(two.web, join(parent, "no-harness"))).toBe(join(two.web, ".git", "ralph-sleep.json"));
    expect(marker(parent)).toBe(join(parent, ".ralph-sleep.json"));
  });

  it("still finds the shared leases while the project file cannot be read, and its own when the marker cannot", () => {
    const orphan = twoRepos(join(parent, "orphan"));
    rmSync(orphan.filePath);
    expect(leasePathFromGit(orphan.web)).toBe(join(orphan.api, ".git", "ralph-claim-leases.json"));
    writeFileSync(join(orphan.web, ".git", MARKER_NAME), "{ half");
    expect(leasePathFromGit(orphan.web)).toBe(join(orphan.web, ".git", "ralph-claim-leases.json"));
  });
});

const run = (cwd: string, script: string, args: string[], env: Record<string, string>): Promise<{ code: number; out: string; err: string }> =>
  new Promise((done) => {
    let out = "";
    let err = "";
    const child = spawn(BUN, [join(HOME, script), ...args], { cwd, env: { ...two.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("close", (code) => done({ code: code ?? -1, out, err }));
  });
const as = (loop: string): Record<string, string> => ({
  RALPH_LOOP_NAME: loop,
  RALPH_RUN_ID: `${loop}-run-1`,
  RALPH_SUPERVISOR_PID: String(process.pid),
  RALPH_RESUME_WORK: "",
});
const leasesIn = (root: string): LeaseStore["leases"] =>
  (JSON.parse(readFileSync(join(root, ".git", "ralph-claim-leases.json"), "utf8")) as LeaseStore).leases;

describe("claims from two clones of one project", () => {
  /**
   * The race of `claims/claim-lease.test.ts`, with each loop in a repository of
   * its own: the fake `gh` remembers the labels it was given, and its read is
   * slow enough for both processes to be inside at once. Each reads its own
   * repository's label on the ticket (#918), as if somebody moved it between
   * the two reads: the one lock and the claim decide, not the label.
   */
  it("hands one ticket to exactly one of two loops, and records where", async () => {
    const bin = join(parent, "bin");
    const labels = join(parent, "labels");
    mkdirSync(bin);
    writeFileSync(labels, "");
    writeFileSync(join(bin, "gh"), [
      "#!/bin/sh",
      "case \"$*\" in",
      "  *'issue view'*)",
      "    sleep 0.4",
      '    repo="repo:${RALPH_PROJECT##*/acme-}"',
      `    names=$({ echo "$repo"; cat '${labels}'; } | sed 's/.*/{"name":"&"}/' | paste -sd, -)`,
      '    printf \'{"assignees":[],"labels":[%s],"closedByPullRequestsReferences":[],"state":"OPEN"}\\n\' "$names" ;;',
      "  *'pr list'*) echo '[]' ;;",
      "  *'--add-label'*)",
      `    printf '%s\\n' "$*" | sed -E 's/.*--add-label ([^ ]+).*/\\1/' >> '${labels}' ;;`,
      "esac",
      "",
    ].join("\n"));
    chmodSync(join(bin, "gh"), 0o755);

    const claim = (root: string, loop: string) =>
      run(root, "claims/claim-lease.ts", ["claim", "41", "--label", `${loop}-wip`], { ...as(loop), PATH: `${bin}:${process.env.PATH ?? ""}`, RALPH_PROJECT: root });
    const [inApi, inWeb] = await Promise.all([claim(two.api, "ralph"), claim(two.web, "rafa")]);

    expect([inApi.code, inWeb.code].sort(), inApi.err + inWeb.err).toEqual([0, CLAIM_REFUSED_EXIT]);
    // By the label and not the lease: the loser waited on the one lock, then
    // read the ticket after the winner had written to it.
    expect(inApi.err + inWeb.err).toMatch(/refused — labeled (ralph|rafa)-wip/);
    const won = inApi.code === 0 ? { loop: "ralph", repo: "api", worktree: two.api } : { loop: "rafa", repo: "web", worktree: two.web };
    expect(readFileSync(labels, "utf8")).toBe(`${won.loop}-wip\n`);
    expect(leasesIn(two.api)).toEqual({ "41": expect.objectContaining(won) });
    expect(existsSync(join(two.web, ".git", "ralph-claim-leases.json"))).toBe(false);
  });

  it("renews and releases, from the second clone, a lease written before leases named a repository", async () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const { lease } = claimLease(store, { issue: 42, run: "rafa-run-1", loop: "rafa", pid: process.pid, worktree: two.web, branch: "main", nowMs: Date.now() - 1000 });
    expect(lease).not.toHaveProperty("repo");
    writeFileSync(leasePathFromGit(two.api), JSON.stringify(store));

    const beat = await run(two.web, "claims/claim-lease.ts", ["heartbeat"], as("rafa"));
    expect(beat.code, beat.err).toBe(0);
    expect(Date.parse(leasesIn(two.api)["42"]!.heartbeatAt)).toBeGreaterThan(Date.parse(lease.heartbeatAt));

    const given = await run(two.web, "claims/claim-lease.ts", ["release", "42"], as("rafa"));
    expect(given.out, given.err).toContain("released #42");
    expect(leasesIn(two.api)).toEqual({});
  });

  it("keeps a restarted supervisor's recovered claim in its own repository", () => {
    writeFileSync(leasePathFromGit(two.api), JSON.stringify({ version: 1, leases: {} }));
    const cwd = process.cwd();
    const config = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = two.env.XDG_CONFIG_HOME;
    process.chdir(two.web);
    try {
      recoverLeaseIo({ path: leasePathFromGit(), identity: { run: "rafa-run-2", loop: "rafa" } }).takeLease(44, "rafa-wip");
    } finally {
      process.chdir(cwd);
      process.env.XDG_CONFIG_HOME = config;
    }
    expect(leasesIn(two.api)["44"]).toMatchObject({ loop: "rafa", repo: "web", worktree: two.web });
  });

  it("recovers, from the second clone, a lapsed claim made in the first", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const claimedMs = Date.now() - 3_600_000;
    claimLease(store, { issue: 43, run: "gone", loop: "ralph", pid: null, worktree: two.api, branch: null, repo: "api", nowMs: claimedMs });
    writeFileSync(leasePathFromGit(two.api), JSON.stringify(store));
    expect(reclaimClaim(leasePathFromGit(two.web), 43, "abandon", Date.now())).toMatchObject({ outcome: "reclaimed", lease: { repo: "api" } });
    expect(leasesIn(two.api)).toEqual({});
  });

  it("sleeps and wakes the whole project from either clone", async () => {
    const env = (root: string) => ({ RALPH_STATE_ROOT: root });
    const asleep = async (root: string): Promise<boolean> =>
      (JSON.parse((await run(root, "loop/project-sleep.ts", ["status", "--json"], env(root))).out) as { asleep: boolean }).asleep;

    expect((await run(two.web, "loop/project-sleep.ts", ["sleep", "--why", "overnight"], env(two.web))).code).toBe(0);
    expect(await Promise.all([asleep(two.api), asleep(two.web)])).toEqual([true, true]);
    expect((await run(two.api, "loop/project-sleep.ts", ["wake"], env(two.api))).code).toBe(0);
    expect(await Promise.all([asleep(two.api), asleep(two.web)])).toEqual([false, false]);
  });
});
