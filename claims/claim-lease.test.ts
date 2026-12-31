// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEASE_SECONDS,
  heartbeatLogger,
  claimLease,
  currentLeaseOf,
  leaseStatus,
  reclaimVerdict,
  reconnectLease,
  releaseLease,
  releaseUnit,
  renewLease,
  unitLeasesOf,
  workingLeasesOf,
  withLeaseStoreLock,
  CLAIM_REFUSED_EXIT,
  type ClaimLease,
  type LeaseStore,
} from "./claim-lease";
import { subprocessSuite } from "../test-support/test-timeouts";

subprocessSuite("races real bun processes over one lease store");

/**
 * Run `heartbeat --watch` under a supervisor that lives until `seen` holds,
 * then end the supervisor and wait for the watcher to follow it.
 *
 * The supervisor's life follows what the watcher has done, not a clock: with
 * a fixed two seconds, a `bun` slow to start on a busy host met a supervisor
 * already gone (#774). The bound leaves room inside the suite's budget, so a
 * watcher that never gets there fails on the caller's assertion about what is
 * missing rather than on a timeout.
 */
async function watchUntil(root: string, env: NodeJS.ProcessEnv, seen: () => boolean): Promise<void> {
  const supervisor = spawn("sleep", ["60"], { stdio: "ignore" });
  let watcher: ChildProcess | undefined;
  // A watcher that ignores its supervisor's death fails the exit code below;
  // left to the suite's timeout, it would outlive the test.
  const reaper = setTimeout(() => watcher?.kill("SIGKILL"), 27_000);
  try {
    await new Promise((resolve) => supervisor.once("spawn", resolve));
    const watching = spawn(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat", "--watch"], {
      cwd: root,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_CEILING_DIRECTORIES: tmpdir(),
        RALPH_SUPERVISOR_PID: String(supervisor.pid),
        RALPH_LEASE_HEARTBEAT_SECONDS: "1",
        RALPH_RESUME_WORK: "",
        ...env,
      },
    });
    watcher = watching;
    const exited = new Promise((resolve) => watching.once("exit", resolve));
    const deadline = Date.now() + 20_000;
    while (!seen() && watching.exitCode === null && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    supervisor.kill();
    expect(await exited).toBe(0);
  } finally {
    clearTimeout(reaper);
    supervisor.kill("SIGKILL");
    watcher?.kill("SIGKILL");
  }
}

const input = (nowMs = 1_000) => ({
  issue: 701, run: "ralph-run-1", loop: "ralph", pid: 42, host: "desk",
  worktree: "/tmp/loggd", branch: "ralph/701-leases", nowMs, leaseMs: 1_000,
});

describe("releaseLease", () => {
  it("drops the holder's own lease so the next claimant need not wait out the TTL", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, input());
    const result = releaseLease(store, 701, { run: "ralph-run-1", loop: "ralph" });
    expect(result.released).toBe(true);
    expect(result.store.leases["701"]).toBeUndefined();
    // Pure: the input store is untouched, so a caller that fails to write it
    // has not already dropped the claim in memory.
    expect(store.leases["701"]).toBeDefined();
  });

  it("refuses to release another run's or another loop's lease", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, input());
    expect(releaseLease(store, 701, { run: "other-run", loop: "ralph" }).released).toBe(false);
    expect(releaseLease(store, 701, { run: "ralph-run-1", loop: "rafa" }).released).toBe(false);
    expect(store.leases["701"]).toBeDefined();
  });

  it("treats a lease that is not there as nothing to do", () => {
    const result = releaseLease({ version: 1, leases: {} }, 701, { run: "r", loop: "ralph" });
    expect(result.released).toBe(false);
  });
});

describe("claim leases", () => {
  it("records ownership, timestamps, and provenance on the first claim", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const result = claimLease(store, input());
    expect(result.outcome).toBe("claimed");
    expect(result.lease).toMatchObject({
      issue: 701, run: "ralph-run-1", owner: "ralph@desk", loop: "ralph",
      worktree: "/tmp/loggd", branch: "ralph/701-leases", attempt: 1,
      claimedAt: "1970-01-01T00:00:01.000Z", heartbeatAt: "1970-01-01T00:00:01.000Z",
      expiresAt: "1970-01-01T00:00:02.000Z", history: [],
    });
  });

  it("keeps a live or dead-but-unexpired owner held", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const first = claimLease(store, { ...input(), leaseMs: 10_000 }).lease;
    expect(leaseStatus(first, { nowMs: 1_500, pidAlive: () => true })).toBe("active");
    expect(leaseStatus(first, { nowMs: 1_100, reconnectGraceMs: 90, pidAlive: () => true })).toBe("slow");
    expect(leaseStatus(first, { nowMs: 1_500, pidAlive: () => false })).toBe("reconnecting");
    expect(leaseStatus(first, { nowMs: 2_001, reconnectGraceMs: 90, pidAlive: () => false })).toBe("dead");
    expect(claimLease(store, { ...input(1_500), run: "rafa-run-2", loop: "rafa" }).outcome).toBe("held");
    expect(leaseStatus(first, { nowMs: 11_001, pidAlive: () => false })).toBe("expired");
  });

  it("renews only the owning run and tracks replacement attempts", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const first = claimLease(store, input()).lease;
    expect(renewLease(store, 701, { run: "other", loop: "ralph" }, 1_500)).toBeNull();
    expect(renewLease(store, 701, { run: first.run, loop: first.loop }, 1_500, {
      worktree: "/tmp/new-worktree", branch: "ralph/701-retry",
    })).toMatchObject({ heartbeatAt: "1970-01-01T00:00:01.500Z", expiresAt: "1970-01-01T00:00:02.500Z" });
    const replaced = claimLease(store, { ...input(3_001), run: "rafa-run-2", loop: "rafa" });
    expect(replaced.outcome).toBe("replaced");
    expect(replaced.lease.attempt).toBe(2);
    expect(replaced.lease.history).toHaveLength(1);
    expect(replaced.lease.history[0]).toMatchObject({ run: "ralph-run-1", branch: "ralph/701-retry" });
  });

  it("keeps repeated renewals at the configured lease duration", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const first = claimLease(store, input()).lease;
    renewLease(store, 701, { run: first.run, loop: first.loop }, 1_500);
    expect(renewLease(store, 701, { run: first.run, loop: first.loop }, 2_000)?.expiresAt)
      .toBe("1970-01-01T00:00:03.000Z");
  });

  it("lets a restarted owner reconnect in the same worktree without replacing the attempt", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const first = claimLease(store, { ...input(), leaseMs: 10_000 }).lease;
    const reconnected = reconnectLease(store, 701, {
      run: "ralph-run-2", loop: "ralph", pid: 43, host: "desk",
      worktree: "/tmp/loggd", branch: null,
    }, 1_500, { pidAlive: () => false });
    expect(reconnected).toMatchObject({ run: "ralph-run-2", pid: 43, attempt: 1, history: [] });
    expect(reconnected?.reconnects).toMatchObject([{ run: "ralph-run-1", branch: "ralph/701-leases" }]);
    expect(reconnected?.branch).toBe("ralph/701-leases");
    expect(reconnected?.claimedAt).toBe(first.claimedAt);
  });

  it("reconnects a lapsed lease only for Resume work, in the same loop and worktree", () => {
    // Stop now keeps the claim, and its lease lapses while the operator looks
    // at what the killed iteration left. Resuming over that work must pick the
    // claim back up; an ordinary restart past the expiry must not.
    const identity = { run: "ralph-run-2", loop: "ralph", pid: 43, host: "desk", worktree: "/tmp/loggd", branch: null };
    const lapsed = (): LeaseStore => {
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { ...input(), leaseMs: 1_000 });
      return store;
    };
    expect(reconnectLease(lapsed(), 701, identity, 60_000, { pidAlive: () => false })).toBeNull();
    expect(reconnectLease(lapsed(), 701, identity, 60_000, { pidAlive: () => false, resume: true }))
      .toMatchObject({ run: "ralph-run-2", pid: 43, attempt: 1 });
    // Never another loop's, nor one claimed from another worktree.
    // (The heartbeat passes `resume` only for the interrupted ticket; every
    // other lapsed lease in the store is reconnected as an ordinary restart would.)
    expect(reconnectLease(lapsed(), 701, { ...identity, loop: "rafa" }, 60_000, { resume: true })).toBeNull();
    expect(reconnectLease(lapsed(), 701, { ...identity, worktree: "/tmp/other" }, 60_000, { resume: true })).toBeNull();
  });

  it("follows a supervisor that reloaded: the same live process under a new run id", () => {
    const held = (): LeaseStore => {
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { ...input(), leaseMs: 10_000 });
      return store;
    };
    const { pid, host } = held().leases["701"]!;
    const identity = { run: "ralph-run-2", loop: "ralph", pid, host, worktree: "/tmp/loggd", branch: null };
    const alive = { pidAlive: () => true };
    expect(reconnectLease(held(), 701, identity, 1_500, alive)).toMatchObject({ run: "ralph-run-2", pid, attempt: 1, history: [] });
    // Past its expiry and still the same process: slow, and still its own.
    expect(reconnectLease(held(), 701, identity, 60_000, alive)).toMatchObject({ run: "ralph-run-2" });
    // Another live process of the same loop is not it, nor is this pid elsewhere.
    expect(reconnectLease(held(), 701, { ...identity, pid: 99 }, 1_500, alive)).toBeNull();
    expect(reconnectLease(held(), 701, { ...identity, host: "other" }, 1_500, alive)).toBeNull();
    // Under its own run id there is nothing to reconnect: `renewLease` renews it.
    expect(reconnectLease(held(), 701, { ...identity, run: "ralph-run-1" }, 1_500, alive)).toBeNull();
  });
});

/** One lease, held by another run, expiring two minutes after it was claimed. */
const lease = (over: Partial<ClaimLease> = {}): ClaimLease => ({
  version: 1,
  issue: 703,
  run: "ralph-run-0",
  owner: "ralph@fedora",
  loop: "ralph",
  pid: 1,
  host: "fedora",
  worktree: "/tmp/wt",
  branch: "ralph/703",
  claim: "ralph-wip",
  logs: ".ralph/logs",
  usageLedger: ".ralph/logs/usage-ledger.tsv",
  claimedAt: "2026-08-27T00:00:00.000Z",
  heartbeatAt: "2026-08-27T00:00:00.000Z",
  expiresAt: "2026-08-27T00:02:00.000Z",
  leaseMs: DEFAULT_LEASE_SECONDS * 1000,
  attempt: 1,
  history: [],
  ...over,
});

describe("what operator recovery may reclaim", () => {
  const now = Date.parse("2026-08-27T00:01:00.000Z");

  it("refuses to abandon an unexpired lease, and says when it expires", () => {
    const verdict = reclaimVerdict(lease(), now, "abandon");
    expect(verdict).toMatchObject({ ok: false, outcome: "held" });
    expect(verdict.ok === false && verdict.why).toContain("2026-08-27T00:02:00.000Z");
  });

  it("refuses a dead owner's unexpired lease too", () => {
    // The pid check runs on THIS machine, and a lease written on another host
    // has a pid that means nothing here. Waiting for expiry is right on both.
    expect(reclaimVerdict(lease({ pid: 2 ** 22 }), now, "abandon")).toMatchObject({
      ok: false,
      outcome: "held",
    });
  });

  it("abandons an expired lease", () => {
    expect(reclaimVerdict(lease(), Date.parse("2026-08-27T00:03:00.000Z"), "abandon").ok).toBe(true);
  });

  it("lets a run release its own claim without waiting for expiry", () => {
    expect(reclaimVerdict(lease({ run: "ralph-run-1" }), now, "release", { run: "ralph-run-1" }).ok).toBe(
      true,
    );
  });

  it("does not let a run release somebody else's live claim", () => {
    expect(reclaimVerdict(lease(), now, "release", { run: "ralph-run-1" })).toMatchObject({
      ok: false,
      outcome: "held",
    });
  });

  it("does not let a run release another run's claim once it has expired either", () => {
    // Taking a lapsed claim that is not yours is recovery: `abandon`.
    const verdict = reclaimVerdict(lease(), Date.parse("2026-08-27T00:03:00.000Z"), "release", { run: "ralph-run-1" });
    expect(verdict).toMatchObject({ ok: false, outcome: "held" });
    expect(verdict.ok === false && verdict.why).toContain("abandon");
  });

  it("reports a claim that was never there as already free", () => {
    expect(reclaimVerdict(undefined, now, "abandon")).toMatchObject({ ok: false, outcome: "already" });
  });
});

describe("the heartbeat of a resumed run", () => {
  it("picks back up the interrupted ticket's lapsed lease, and no other lease this worktree ever held", () => {
    // Leases are never deleted, so a loop's worktree accumulates lapsed ones
    // for tickets long merged. Only the ticket Resume work names may revive.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-lease-resume-")));
    try {
      const store: LeaseStore = { version: 1, leases: {} };
      // Two earlier runs: a run's own next claim would end its previous lease.
      for (const [issue, run] of [[650, "ralph-run-0"], [701, "ralph-run-1"]] as const) {
        claimLease(store, { ...input(), issue, run, worktree: root, pid: 2 ** 22, leaseMs: 1_000 });
      }
      const path = join(root, ".ralph-claim-leases.json");
      writeFileSync(path, JSON.stringify(store));
      const beat = spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat"], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: tmpdir(),
          RALPH_RUN_ID: "ralph-run-2",
          RALPH_LOOP_NAME: "ralph",
          RALPH_SUPERVISOR_PID: String(process.pid),
          RALPH_RESUME_WORK: "1",
          RALPH_RESUME_ISSUE: "701",
        },
      });
      expect(beat.status, beat.stderr).toBe(0);
      const leases = (JSON.parse(readFileSync(path, "utf8")) as LeaseStore).leases;
      expect(leases["701"]).toMatchObject({ run: "ralph-run-2", pid: process.pid });
      expect(Date.parse(leases["701"]!.expiresAt)).toBeGreaterThan(Date.now());
      expect(leases["650"]).toMatchObject({ run: "ralph-run-0", expiresAt: "1970-01-01T00:00:02.000Z" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("one ticket per run", () => {
  it("ends the run's other leases when it claims the next ticket outside their unit", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { ...input(1_000), issue: 700 });
    claimLease(store, { ...input(1_000), issue: 800, run: "rafa-run-1", loop: "rafa" });
    claimLease(store, { ...input(1_500), issue: 701 });
    expect(Object.keys(store.leases).sort()).toEqual(["701", "800"]);
    // Each its own unit is still one ticket at a time.
    claimLease(store, { ...input(2_000), issue: 702, unit: 702 });
    expect(Object.keys(store.leases).sort()).toEqual(["702", "800"]);
    expect(store.leases["800"]).not.toHaveProperty("unit");
  });

  it("keeps a lease behind every label it wrote", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { ...input(1_000), issue: 650, run: "ralph-run-2" });
    for (const issue of [701, 702, 703]) claimLease(store, { ...input(1_000 + issue), issue, unit: 701 });
    expect(Object.keys(store.leases).sort()).toEqual(["650", "701", "702", "703"]);
    expect(store.leases["702"]!.unit).toBe(701);
    claimLease(store, { ...input(2_000), issue: 800 });
    expect(Object.keys(store.leases).sort()).toEqual(["650", "800"]);
    for (const issue of [701, 702, 703]) claimLease(store, { ...input(3_000 + issue), issue, unit: 701 });
    claimLease(store, { ...input(4_000), issue: 800, unit: 800 });
    expect(Object.keys(store.leases).sort()).toEqual(["650", "800"]);
  });

  it("works the whole unit of the current lease, and only the current lease outside one", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const me = { run: "ralph-run-1", loop: "ralph" };
    claimLease(store, { ...input(1_000), issue: 700 });
    expect(workingLeasesOf(store, me).map((lease) => lease.issue)).toEqual([700]);
    for (const issue of [701, 702, 703]) claimLease(store, { ...input(1_000 + issue), issue, unit: 701 });
    claimLease(store, { ...input(1_000), issue: 704, unit: 701, run: "ralph-run-2" });
    expect(workingLeasesOf(store, me).map((lease) => lease.issue).sort()).toEqual([701, 702, 703]);
    expect(unitLeasesOf(store, 701, { run: "ralph-run-2", loop: "ralph" }).map((lease) => lease.issue)).toEqual([704]);
    expect(workingLeasesOf(store, { run: "ralph-run-9", loop: "ralph" })).toEqual([]);
  });

  it("releases a unit's leases of its own run and loop only", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    for (const issue of [701, 702]) claimLease(store, { ...input(1_000 + issue), issue, unit: 701 });
    claimLease(store, { ...input(1_000), issue: 703, unit: 701, run: "ralph-run-2" });
    claimLease(store, { ...input(1_000), issue: 704, unit: 701, loop: "rafa" });
    claimLease(store, { ...input(1_000), issue: 900, unit: 900, run: "ralph-run-3" });
    const result = releaseUnit(store, 701, { run: "ralph-run-1", loop: "ralph" });
    expect(result.released).toEqual([701, 702]);
    expect(Object.keys(result.store.leases).sort()).toEqual(["703", "704", "900"]);
    // Pure, like releaseLease.
    expect(store.leases["701"]).toBeDefined();
    const none = releaseUnit(store, 800, { run: "ralph-run-1", loop: "ralph" });
    expect(none).toEqual({ store, released: [] });
  });

  it("releases a whole unit from the command line", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-lease-unit-")));
    try {
      const store: LeaseStore = { version: 1, leases: {} };
      for (const issue of [701, 702]) claimLease(store, { ...input(1_000 + issue), issue, unit: 701, worktree: root });
      claimLease(store, { ...input(1_000), issue: 703, unit: 701, run: "ralph-run-2", worktree: root });
      const path = join(root, ".ralph-claim-leases.json");
      writeFileSync(path, JSON.stringify(store));
      const release = (issue: number) => spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "release", String(issue), "--unit"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir(), RALPH_RUN_ID: "ralph-run-1", RALPH_LOOP_NAME: "ralph" },
      });
      const first = release(701);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout.trim().split("\n")).toEqual(["claim-lease: released #701", "claim-lease: released #702"]);
      expect(Object.keys((JSON.parse(readFileSync(path, "utf8")) as LeaseStore).leases)).toEqual(["703"]);
      const again = release(701);
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout.trim()).toBe("claim-lease: no lease to release for #701");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a run claim again a ticket it still holds a live lease on", () => {
    // A run merges a partial PR for a ticket that stays open. Its heartbeat
    // keeps that lease alive, so refusing the holder fenced the ticket from
    // everyone until the supervisor stopped.
    const store: LeaseStore = { version: 1, leases: {} };
    const first = claimLease(store, { ...input(1_000), leaseMs: 10_000 }).lease;
    const again = claimLease(store, { ...input(5_000), leaseMs: 10_000, branch: "ralph/701-second-half" });
    expect(again.outcome).toBe("claimed");
    expect(again).not.toHaveProperty("previous");
    expect(again.lease).toMatchObject({
      attempt: first.attempt, history: [], branch: "ralph/701-second-half",
      claimedAt: "1970-01-01T00:00:05.000Z", expiresAt: "1970-01-01T00:00:15.000Z",
    });
    expect(claimLease(store, { ...input(6_000), run: "ralph-run-2" }).outcome).toBe("held");
    expect(claimLease(store, { ...input(6_000), loop: "rafa" }).outcome).toBe("held");
  });

  it("names the most recently claimed lease as the one the run is working on", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { ...input(1_000), issue: 700, run: "ralph-run-0" });
    claimLease(store, { ...input(2_000), issue: 701 });
    // A store written before a claim ended siblings can still hold several.
    store.leases["699"] = { ...store.leases["701"]!, issue: 699, claimedAt: new Date(500).toISOString() };
    expect(currentLeaseOf(store, { run: "ralph-run-1", loop: "ralph" })?.issue).toBe(701);
    expect(currentLeaseOf(store, { run: "ralph-run-9", loop: "ralph" })).toBeNull();
  });

  it("heartbeats only the ticket the run is working on", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-lease-current-")));
    try {
      const now = Date.now();
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { ...input(now), issue: 701, worktree: root, pid: process.pid, leaseMs: 60_000 });
      // A lease the run moved past, left by code that did not end it on claim.
      store.leases["650"] = { ...store.leases["701"]!, issue: 650, claimedAt: new Date(now - 60_000).toISOString() };
      const path = join(root, ".ralph-claim-leases.json");
      writeFileSync(path, JSON.stringify(store));
      const before = store.leases["650"]!.expiresAt;
      const beat = spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat"], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: tmpdir(),
          RALPH_RUN_ID: "ralph-run-1",
          RALPH_LOOP_NAME: "ralph",
          RALPH_SUPERVISOR_PID: String(process.pid),
          RALPH_RESUME_WORK: "",
        },
      });
      expect(beat.status, beat.stderr).toBe(0);
      const leases = (JSON.parse(readFileSync(path, "utf8")) as LeaseStore).leases;
      expect(Date.parse(leases["701"]!.heartbeatAt)).toBeGreaterThanOrEqual(now);
      expect(leases["650"]!.expiresAt).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the heartbeat watcher's log (#119)", () => {
  it("rotates past its size limit, so it never grows without bound, and redacts every line", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-heartbeat-log-")));
    try {
      const path = join(root, "logs", "heartbeat-run.log");
      const log = heartbeatLogger(path, {
        maxBytes: 200,
        redact: (line) => line.replace(/hunter2/g, "[redacted]"),
        now: () => new Date(0),
      });
      for (let i = 0; i < 10; i++) log(`pulse skipped ${i} token=hunter2\n  second line`);
      const current = readFileSync(path, "utf8");
      const rotated = readFileSync(`${path}.1`, "utf8");
      expect(Buffer.byteLength(current)).toBeLessThanOrEqual(200);
      expect(Buffer.byteLength(rotated)).toBeLessThanOrEqual(200);
      expect(current + rotated).not.toContain("hunter2");
      expect(current).toContain("1970-01-01T00:00:00.000Z pulse skipped 9 token=[redacted] second line\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** The watcher's log, once it has said `line` at least `times` over and its supervisor has gone. */
  const watcherLog = async (root: string, line: RegExp, times = 1): Promise<string> => {
    const logPath = join(root, ".ralph", "logs", "heartbeat-rulo-run-1.log");
    const read = (): string => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
    await watchUntil(
      root,
      { RALPH_RUN_ID: "rulo-run-1", RALPH_LOOP_NAME: "rulo", RALPH_LEASE_HEARTBEAT_LOG: logPath },
      () => (read().match(new RegExp(line, "g"))?.length ?? 0) >= times,
    );
    return read();
  };

  it("says when a pulse is skipped on a busy lock, and why it stopped", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-heartbeat-busy-")));
    try {
      writeFileSync(join(root, "next-tasks-claim.lock"), "");
      const log = await watcherLog(root, /pulse skipped/);
      expect(log).toContain("watching for run rulo-run-1");
      expect(log).toContain("pulse skipped: the lease store lock is busy");
      expect(log).toMatch(/stopping: supervisor pid \d+ is not running/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps watching after a pulse throws, and logs the error", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-heartbeat-throws-")));
    try {
      writeFileSync(join(root, ".ralph-claim-leases.json"), "{ not json");
      const failure = /heartbeat pulse failed: (Error: )?invalid lease store/g;
      const log = await watcherLog(root, failure, 2);
      expect(log.match(failure)?.length).toBeGreaterThan(1);
      expect(log).toMatch(/stopping: supervisor pid \d+ is not running/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a lease-store lock whose owner is dead (#283)", () => {
  /** A pid that was alive a moment ago and is not now: a process that ran and was reaped. */
  const deadPid = (): number => {
    const gone = spawnSync("true");
    expect(gone.pid).toBeGreaterThan(0);
    return gone.pid;
  };
  const tempRoot = (): string => realpathSync(mkdtempSync(join(tmpdir(), "ralph-lease-lock-")));
  const twoHoursAgo = (): Date => new Date(Date.now() - 2 * 60 * 60 * 1000);

  it("writes its own token into the lock and removes only that", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      const seen = withLeaseStoreLock(join(root, "store.json"), () => readFileSync(lock, "utf8"));
      expect(seen).toMatch(new RegExp(`^${process.pid}:[0-9a-f-]{36}$`));
      expect(existsSync(lock)).toBe(false);
      // A lock replaced under the holder is somebody else's, and stays.
      withLeaseStoreLock(join(root, "store.json"), () => { writeFileSync(lock, "1:someone-else"); });
      expect(readFileSync(lock, "utf8")).toBe("1:someone-else");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("breaks a dead holder's lock only when asked to", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      const held = `${deadPid()}:dead-walk`;
      writeFileSync(lock, held);
      expect(withLeaseStoreLock(join(root, "store.json"), () => true)).toBeUndefined();
      expect(readFileSync(lock, "utf8")).toBe(held);
      const reasons: string[] = [];
      expect(withLeaseStoreLock(join(root, "store.json"), () => true, { breakAbandoned: true, onBreak: (r) => reasons.push(r) })).toBe(true);
      expect(reasons).toEqual([expect.stringMatching(/holder pid \d+ is not running/)]);
      expect(existsSync(lock)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never breaks a live holder's lock, however old", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      writeFileSync(lock, `${process.pid}:x`);
      utimesSync(lock, twoHoursAgo(), twoHoursAgo());
      expect(withLeaseStoreLock(join(root, "store.json"), () => true, { breakAbandoned: true })).toBeUndefined();
      expect(readFileSync(lock, "utf8")).toBe(`${process.pid}:x`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("breaks an empty lock only once it is older than the bound", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      writeFileSync(lock, "");
      expect(withLeaseStoreLock(join(root, "store.json"), () => true, { breakAbandoned: true })).toBeUndefined();
      expect(existsSync(lock)).toBe(true);
      utimesSync(lock, twoHoursAgo(), twoHoursAgo());
      const reasons: string[] = [];
      expect(withLeaseStoreLock(join(root, "store.json"), () => true, { breakAbandoned: true, onBreak: (r) => reasons.push(r) })).toBe(true);
      expect(reasons).toEqual([expect.stringMatching(/empty and older than 120s/)]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** One `heartbeat` pulse over a store holding a lease it should renew; the lease and stderr after. */
  const pulseOver = (root: string): { heartbeatAt: number; stderr: string; started: number } => {
    const started = Date.now();
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { ...input(started - 30_000), issue: 701, worktree: root, pid: process.pid, leaseMs: 600_000 });
    const path = join(root, ".ralph-claim-leases.json");
    writeFileSync(path, JSON.stringify(store));
    const beat = spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CEILING_DIRECTORIES: tmpdir(),
        RALPH_RUN_ID: "ralph-run-1",
        RALPH_LOOP_NAME: "ralph",
        RALPH_SUPERVISOR_PID: String(process.pid),
        RALPH_RESUME_WORK: "",
        RALPH_LOOP_ROLE: "",
      },
    });
    expect(beat.status, beat.stderr).toBe(0);
    const lease = (JSON.parse(readFileSync(path, "utf8")) as LeaseStore).leases["701"]!;
    return { heartbeatAt: Date.parse(lease.heartbeatAt), stderr: beat.stderr, started };
  };

  it("lets a pulse through a lock left by a claim walk whose process is gone", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      writeFileSync(lock, `${deadPid()}:${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`);
      const { heartbeatAt, stderr, started } = pulseOver(root);
      expect(heartbeatAt).toBeGreaterThanOrEqual(started);
      expect(stderr).toMatch(/broke the lease store lock .*next-tasks-claim\.lock: its holder pid \d+ is not running/);
      expect(stderr).not.toContain("pulse skipped");
      expect(existsSync(lock)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a pulse through the empty lock a killed pulse left long ago", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      writeFileSync(lock, "");
      utimesSync(lock, twoHoursAgo(), twoHoursAgo());
      const { heartbeatAt, stderr, started } = pulseOver(root);
      expect(heartbeatAt).toBeGreaterThanOrEqual(started);
      expect(stderr).toMatch(/broke the lease store lock .*: it is empty and older than 120s/);
      expect(existsSync(lock)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips the pulse on a lock a live process holds, however old", () => {
    const root = tempRoot();
    try {
      const lock = join(root, "next-tasks-claim.lock");
      writeFileSync(lock, `${process.pid}:x`);
      utimesSync(lock, twoHoursAgo(), twoHoursAgo());
      const { heartbeatAt, stderr, started } = pulseOver(root);
      expect(heartbeatAt).toBeLessThan(started);
      expect(stderr).not.toContain("broke the lease store lock");
      expect(readFileSync(lock, "utf8")).toBe(`${process.pid}:x`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a claim whose supervisor is still running (#119)", () => {
  // loggd #1482, 2026-09-27: rulo's take-one claimed the ticket inside an
  // iteration, its heartbeat stopped renewing while the supervisor worked on,
  // and remo's frontier reaped the claim as expired eleven minutes later —
  // then rulo reaped remo's the same way. Expiry alone must not free a claim
  // whose supervisor is alive on this host.
  const takeOneClaim = (pid: number, nowMs: number) => ({
    // What `frontier/next.ts --take-one` records from the agent's shell:
    // the supervisor's pid from RALPH_SUPERVISOR_PID, and this host.
    issue: 1482, run: "rulo-run-1", loop: "rulo", pid, host: hostname(),
    worktree: "/tmp/rulo-loop", branch: null, claim: "rulo-wip", nowMs,
  });
  const other = (nowMs: number) => ({ ...takeOneClaim(0, nowMs), run: "remo-run-1", loop: "remo", claim: "remo-wip" });

  it("survives past DEFAULT_LEASE_SECONDS unrenewed while the supervisor lives, and is released once it dies", async () => {
    const supervisor = spawn("sleep", ["300"], { stdio: "ignore" });
    try {
      await new Promise((resolve) => supervisor.once("spawn", resolve));
      const pid = supervisor.pid!;
      const claimedAt = Date.now() + 1_000;
      const store: LeaseStore = { version: 1, leases: {} };
      expect(claimLease(store, takeOneClaim(pid, claimedAt)).outcome).toBe("claimed");

      // Not one renewal since the claim, and well past its expiry.
      const later = claimedAt + DEFAULT_LEASE_SECONDS * 1000 + 60_000;
      expect(leaseStatus(store.leases["1482"]!, { nowMs: later })).not.toBe("expired");
      expect(claimLease(store, other(later))).toMatchObject({ outcome: "held" });
      expect(reclaimVerdict(store.leases["1482"], later, "abandon")).toMatchObject({ ok: false, outcome: "held" });
      // And the owner's heartbeat picks it back up rather than refusing it.
      expect(renewLease(store, 1482, { run: "rulo-run-1", loop: "rulo", pid }, later)).toMatchObject({
        expiresAt: new Date(later + DEFAULT_LEASE_SECONDS * 1000).toISOString(),
      });

      supervisor.kill("SIGKILL");
      await new Promise((resolve) => supervisor.once("exit", resolve));
      const afterDeath = later + DEFAULT_LEASE_SECONDS * 1000 + 1;
      expect(leaseStatus(store.leases["1482"]!, { nowMs: afterDeath })).toBe("expired");
      expect(claimLease(store, other(afterDeath))).toMatchObject({ outcome: "replaced" });
    } finally {
      supervisor.kill("SIGKILL");
    }
  });

  it("uses the injected liveness when a clock supplies one", () => {
    const store: LeaseStore = { version: 1, leases: {} };
    const held = claimLease(store, { ...takeOneClaim(42, 1_000), leaseMs: 1_000 }).lease;
    expect(leaseStatus(held, { nowMs: 1_000 + DEFAULT_LEASE_SECONDS * 1000, pidAlive: () => true })).toBe("slow");
    expect(leaseStatus(held, { nowMs: 1_000 + DEFAULT_LEASE_SECONDS * 1000, pidAlive: () => false })).toBe("expired");
  });

  it("does not trust a pid from another host, nor a process that started after the last heartbeat", () => {
    const now = Date.now();
    const lapsed = (over: Partial<ClaimLease>): ClaimLease =>
      lease({
        pid: process.pid, host: hostname(), heartbeatAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 1).toISOString(), ...over,
      });
    const past = now + DEFAULT_LEASE_SECONDS * 1000;
    expect(leaseStatus(lapsed({}), { nowMs: past })).toBe("slow");
    expect(leaseStatus(lapsed({ host: `${hostname()}-elsewhere` }), { nowMs: past })).toBe("expired");
    // This process is alive, but it is not the one that heartbeat in 2020:
    // that supervisor died and its pid was handed out again.
    const reused = lapsed({ heartbeatAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-01-01T00:02:00.000Z" });
    if (existsSync(`/proc/${process.pid}/stat`)) expect(leaseStatus(reused, { nowMs: past })).toBe("expired");
  });

  it("lets the heartbeat renew its own claim after the lease lapsed while the supervisor ran", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-lease-lapsed-")));
    try {
      const store: LeaseStore = { version: 1, leases: {} };
      // Claimed a moment ago with a lease already lapsed, as if every pulse
      // since had been lost.
      const claimed = claimLease(store, { ...takeOneClaim(process.pid, Date.now() - 1), worktree: root, leaseMs: 1 });
      const path = join(root, ".ralph-claim-leases.json");
      writeFileSync(path, JSON.stringify(store));
      const beat = spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat"], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: tmpdir(),
          RALPH_RUN_ID: "rulo-run-1",
          RALPH_LOOP_NAME: "rulo",
          RALPH_SUPERVISOR_PID: String(process.pid),
          RALPH_RESUME_WORK: "",
        },
      });
      expect(beat.status, beat.stderr).toBe(0);
      const renewed = (JSON.parse(readFileSync(path, "utf8")) as LeaseStore).leases["1482"]!;
      expect(renewed).toMatchObject({ run: "rulo-run-1", pid: process.pid });
      expect(Date.parse(renewed.heartbeatAt)).toBeGreaterThan(Date.parse(claimed.lease.heartbeatAt));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("claim by number, under the claim lock", () => {
  /**
   * Two loops of one role, both told by their own scanner to claim the same
   * issue, racing for it as two real processes.
   *
   * This is the case the frontier cannot arbitrate, because neither process
   * asked the frontier: a ci-doctor finds its case in Buildkite. So the lock
   * and the live re-read are the whole fence, and the failure they exist to
   * stop — `gh issue edit --add-label` succeeding for BOTH, because adding a
   * label that is already there succeeds — is what the assertions below pin.
   *
   * The fake `gh` remembers the labels it was told to add and hands them back
   * to the next `issue view`, so the second process reads what the first
   * actually wrote rather than a fixture that cannot change. Its `issue view`
   * also sleeps, so the two processes really are inside the critical section
   * together; without the lock they would both read the issue free.
   */
  it("hands the issue to exactly one of two concurrent claims, and refuses the other", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-claim-number-")));
    const bin = join(root, "bin");
    try {
      // A real repository, so the lock and the lease store share this scratch
      // directory instead of falling back to the machine's temp directory.
      spawnSync("git", ["init", "--quiet"], { cwd: root });
      spawnSync("mkdir", ["-p", bin]);
      const labels = join(root, "labels");
      const argv = join(root, "gh-argv");
      writeFileSync(labels, "");
      writeFileSync(
        join(bin, "gh"),
        [
          "#!/bin/sh",
          `printf '%s\\n' "gh $*" >> ${JSON.stringify(argv)}`,
          "case \"$*\" in",
          "  *'issue view'*)",
          "    sleep 0.4",
          `    names=$(sed 's/.*/{"name":"&"}/' ${JSON.stringify(labels)} | paste -sd, -)`,
          '    printf \'{"assignees":[],"labels":[%s],"closedByPullRequestsReferences":[],"state":"OPEN"}\\n\' "$names"',
          "    ;;",
          "  *'--add-label'*)",
          `    printf '%s\\n' "$(printf '%s\\n' "$*" | sed -E 's/.*--add-label ([^ ]+).*/\\1/')" >> ${JSON.stringify(labels)}`,
          "    ;;",
          "esac",
          "exit 0",
          "",
        ].join("\n"),
      );
      spawnSync("chmod", ["755", join(bin, "gh")]);

      const claim = (loop: string): Promise<{ code: number; stderr: string }> =>
        new Promise((done) => {
          let stderr = "";
          const child = spawn(
            process.env.RALPH_TEST_BUN ?? "bun",
            [join(dirname(__dirname), "claims/claim-lease.ts"), "claim", "1397", "--label", `${loop}-wip`],
            {
              cwd: root,
              env: {
                ...process.env,
                PATH: `${bin}:${process.env.PATH ?? ""}`,
                RALPH_PROJECT: join(dirname(__dirname), "fixtures", "loggd"),
                RALPH_LOOP_NAME: loop,
                RALPH_RUN_ID: `${loop}-run-1`,
                RALPH_SUPERVISOR_PID: String(process.pid),
              },
              stdio: ["ignore", "ignore", "pipe"],
            },
          );
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          child.on("close", (code) => done({ code: code ?? -1, stderr }));
        });

      const runs = await Promise.all([claim("ralph"), claim("rulo")]);
      expect(runs.map((r) => r.code).sort()).toEqual([0, CLAIM_REFUSED_EXIT]);
      // WHICH fence refused the loser is the point, and it is why this test can
      // fail if the lock goes. The lease store is a second fence over the same
      // race — it is a read-modify-write, so an unserialised loser would usually
      // be refused by `lease held …` instead — and a test that accepted either
      // message would pass on the lease alone and pin nothing about the lock.
      // Serialised, the loser re-reads the issue AFTER the winner's label landed
      // and is refused by the label.
      const loser = runs.find((r) => r.code === 3)!;
      expect(loser.stderr).toMatch(/refused — labeled (ralph|rulo)-wip/);
      expect(loser.stderr).not.toMatch(/lease /);
      // The label was written once, by whichever process won.
      const written = readFileSync(labels, "utf8").trim().split("\n").filter(Boolean);
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(/^(ralph|rulo)-wip$/);
      expect(readFileSync(argv, "utf8").match(/--add-label/g)).toHaveLength(1);
      // And the store records one holder for the issue, the one that won.
      const leases = (JSON.parse(readFileSync(join(root, ".git", "ralph-claim-leases.json"), "utf8")) as LeaseStore)
        .leases;
      expect(Object.keys(leases)).toEqual(["1397"]);
      expect(leases["1397"]!.claim).toBe(written[0]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the heartbeat renews the leases the loop's role owns (#138)", () => {
  /** A ci-health store in `root`, holding this run's case lease and a dead holder's. */
  const ciHealth = (root: string, expiresAt: string): string => {
    const path = join(root, ".ralph-ci-health.json");
    writeFileSync(path, JSON.stringify({
      version: 1,
      cursor: "", jobsSeen: {}, failures: [], builds: [], cases: {},
      main: { state: "unknown", since: "", build: 0 },
      leases: {
        "flake:mine": { run: "ralph-run-1", loop: "ralph", pid: process.pid, host: process.env.HOSTNAME ?? hostname(), expiresAt },
        "flake:gone": { run: "dead-run", loop: "rafa", pid: 999_999, host: process.env.HOSTNAME ?? hostname(), expiresAt },
      },
      retries: { day: "", count: 0, byCase: {} }, reverts: {}, metrics: {}, backfill: null,
    }));
    return path;
  };

  const beat = (root: string, role: string) => spawnSync(process.env.RALPH_TEST_BUN ?? "bun", [join(dirname(__dirname), "claims/claim-lease.ts"), "heartbeat"], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CEILING_DIRECTORIES: tmpdir(),
      RALPH_RUN_ID: "ralph-run-1",
      RALPH_LOOP_NAME: "ralph",
      RALPH_LOOP_ROLE: role,
      RALPH_SUPERVISOR_PID: String(process.pid),
      RALPH_RESUME_WORK: "",
    },
  });

  it("renews the ci-doctor's case lease and prunes a dead holder's", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-role-lease-beat-")));
    try {
      const stale = new Date(Date.now() - 60_000).toISOString();
      const path = ciHealth(root, stale);

      const run = beat(root, "ci-doctor");

      expect(run.status, run.stderr).toBe(0);
      const leases = (JSON.parse(readFileSync(path, "utf8")) as { leases: Record<string, { expiresAt: string }> }).leases;
      expect(Object.keys(leases)).toEqual(["flake:mine"]);
      expect(Date.parse(leases["flake:mine"]!.expiresAt)).toBeGreaterThan(Date.now());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the store alone for a role that owns none", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-role-lease-coder-")));
    try {
      const stale = new Date(Date.now() - 60_000).toISOString();
      const path = ciHealth(root, stale);
      const before = readFileSync(path, "utf8");

      const run = beat(root, "coder");

      expect(run.status, run.stderr).toBe(0);
      expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports a role nobody declared instead of renewing nothing", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-role-lease-typo-")));
    try {
      ciHealth(root, new Date(Date.now() - 60_000).toISOString());

      const run = beat(root, "ci_doctor");

      // The claim pulse still happened; only the role store could not be read.
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/role lease renewal failed: .*unknown role 'ci_doctor'/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops renewing the role store when the supervisor goes", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ralph-role-lease-watch-")));
    try {
      const path = ciHealth(root, new Date(Date.now() - 60_000).toISOString());
      const read = (): string => (JSON.parse(readFileSync(path, "utf8")) as { leases: Record<string, { expiresAt: string }> }).leases["flake:mine"]!.expiresAt;
      const renewals = new Set([read()]);
      // The watcher follows its supervisor out, or this fails: the beat cannot
      // hold a case open past the run.
      await watchUntil(
        root,
        { RALPH_RUN_ID: "ralph-run-1", RALPH_LOOP_NAME: "ralph", RALPH_LOOP_ROLE: "ci-doctor" },
        () => renewals.add(read()).size > 2,
      );
      // It renewed while the supervisor lived — more than once, which is what
      // separates a beat from a single renewal at startup.
      expect(renewals.size).toBeGreaterThan(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
