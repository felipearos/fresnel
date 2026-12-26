// @vitest-environment node
/**
 * The adapter's claim sources, over a scripted runtime. Leases come from
 * `claim-lease status --json`, GitHub claims from one read-only `gh issue
 * list`; either one failing to run degrades to unavailable, and a drifted
 * shape from either throws. Nothing here spawns: every read is answered by
 * the world's script, so the suite tests the adapter, not the CLIs.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import {
  COMMAND_SURFACE,
  ISSUES_MAX_STALE_MS,
  ISSUES_TTL_MS,
  LEASE_LABEL_WAIT_MS,
  RalphContractError,
  narrowGithubClaims,
  narrowTicketFacts,
  narrowLeases,
} from "./adapter";
import { adapterWorld, fail, ok } from "./adapter-script";
import { cleanupFixtures, leaseRecord } from "./fixtures";

afterAll(cleanupFixtures);

const issue = (number: number, labels: string[], title = `Ticket ${number}`) => ({
  number,
  title,
  labels: labels.map((name) => ({ name, id: `L_${name}`, color: "000000", description: "" })),
});

/** The store as `claim-lease status --json` prints it. */
const store = (leases: Record<string, unknown>[]) => ok({ version: 1, path: "/state/claim-leases.json", leases });

describe("reading claims through the runtime", () => {
  it("reads leases from claim-lease status and claim labels from gh", async () => {
    const world = adapterWorld("claims")
      // In the order the CLI prints them; the adapter keeps it.
      .answer("claims", store([
        leaseRecord({ issue: 12, loop: "rafa", run: "run-rafa", owner: "rafa@test", branch: null }),
        leaseRecord({ issue: 919, loop: "ralph" }),
      ]))
      .answer("github", ok([
        issue(919, ["ready-for-agent", "ralph-wip"], "Scaffold"),
        issue(12, ["rafa-wip", "remo-blocked"]),
        issue(33, ["nova-wip"]),
        issue(40, ["ready-for-agent"]),
      ]));

    const snapshot = await world.adapter().read();
    expect(snapshot.claims?.leases).toEqual([
      expect.objectContaining({ issue: 12, loop: "rafa", run: "run-rafa", branch: null }),
      expect.objectContaining({ issue: 919, loop: "ralph", expiresAt: "2026-09-13T12:01:00.000Z" }),
    ]);
    // Only roster claim labels become claims; queue, stuck and foreign labels do not.
    expect(snapshot.claims?.github).toEqual([
      { issue: 919, title: "Scaffold", loop: "ralph" },
      { issue: 12, title: "Ticket 12", loop: "rafa" },
    ]);
  });

  it("asks gh for open issues only, once per root, with a read-only verb", async () => {
    const world = adapterWorld("claims-argv");
    await world.adapter().read();
    // Every read the snapshot made was one the script planned for.
    expect(world.rec.calls.filter((call) => call.answer?.status === 127)).toEqual([]);
    // The claim read is exactly the declared one, from the root checkout; the
    // PR-chip reads beside the frontier are the other `gh` calls, and no `gh`
    // call the adapter makes carries a writing verb. That the frontier census's
    // own `gh` calls are reads too is pinned against the real CLI in
    // adapter-runtime-reads.test.ts.
    const gh = world.rec.calls.map((call) => call.invocation).filter((invocation) => invocation.command === "gh");
    const claimReads = gh.filter((invocation) => invocation.args.join(" ") === COMMAND_SURFACE.github.args.join(" "));
    expect(claimReads).toHaveLength(1);
    expect(claimReads[0]).toMatchObject({ command: COMMAND_SURFACE.github.command, cwd: world.root });
    for (const invocation of gh) {
      const call = invocation.args.join(" ");
      expect(call).toMatch(/^((issue|pr) list|api graphql) /);
      expect(call).not.toMatch(/\b(edit|create|close|comment|mutation)\b|--add-label|--remove-label|--add-assignee/);
    }
    expect(COMMAND_SURFACE.github.command).toBe("gh");
    expect(COMMAND_SURFACE.github.args.slice(0, 2)).toEqual(["issue", "list"]);
    expect(COMMAND_SURFACE.github.args).toContain("open");
    expect(COMMAND_SURFACE.claims).toEqual({
      contract: "claim-lease",
      script: "claims/claim-lease.ts",
      args: ["status", "--json"],
    });
  });

  it("reports an empty lease store as no leases, not unavailable", async () => {
    const snapshot = await adapterWorld("claims-empty").adapter().read();
    expect(snapshot.claims).toEqual({ leases: [], github: [] });
  });

  it("degrades a failing gh to unavailable and keeps the leases", async () => {
    const world = adapterWorld("claims-gh-down")
      .answer("claims", store([leaseRecord()]))
      // What an unauthenticated `gh` does.
      .answer("github", fail(4, "gh: not logged in"));
    const snapshot = await world.adapter().read();
    expect(snapshot.claims?.github).toBeNull();
    expect(snapshot.claims?.leases).toHaveLength(1);
  });

  it("degrades a lease store the CLI refuses to unavailable", async () => {
    // `claim-lease status` refuses a store from another version by exiting
    // non-zero; that is a source that could not be read, not drift.
    const world = adapterWorld("claims-store-bad").answer("claims", fail(1, "unsupported store version"));
    const snapshot = await world.adapter().read();
    expect(snapshot.claims?.leases).toBeNull();
    expect(snapshot.claims?.github).toEqual([]);
  });

  it("fails loudly when gh emits a drifted shape", async () => {
    // Only the claim read drifts; the PR-chip reads keep their defaults, and
    // their drift would cost only the chips, never the snapshot.
    const world = adapterWorld("claims-gh-drift").answer("github", ok({ issues: [] }));
    await expect(world.adapter().read()).rejects.toBeInstanceOf(RalphContractError);
  });
});

describe("caching the open-issue list behind the claims", () => {
  const TTL = 20_000;
  const before = ok([issue(5, ["ralph-wip"], "Before")]);
  const after = ok([issue(6, ["rafa-wip"], "After")]);
  const beforeClaims = [{ issue: 5, title: "Before", loop: "ralph" }];
  const afterClaims = [{ issue: 6, title: "After", loop: "rafa" }];

  it("defaults to a short TTL and a few minutes of staleness", () => {
    expect(ISSUES_TTL_MS).toBe(20_000);
    expect(ISSUES_MAX_STALE_MS).toBe(5 * 60_000);
  });

  it("reads the list once for two reads within the TTL", async () => {
    const world = adapterWorld("claims-cache-ttl").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    world.answer("github", after);
    world.clock.t += TTL - 1;
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("github")).toHaveLength(1);
  });

  it("past the TTL serves the cached claims at once and refreshes them in one background read", async () => {
    const world = adapterWorld("claims-cache-swr").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    world.clock.t += TTL;
    world.answer("github", after);
    // The refresh is held: a read that waited on it would never return.
    const held = world.gate("github");
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    await held.until(1);
    // A later read while the refresh is on the wire joins it, not a second list read.
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    expect(held.arrived).toHaveLength(1);
    held.release();
    await vi.waitFor(async () => expect((await adapter.read()).claims?.github).toEqual(afterClaims));
    expect(world.callsTo("github")).toHaveLength(2);
  });

  it("overlapping first reads share one list read", async () => {
    const world = adapterWorld("claims-cache-overlap").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    const held = world.gate("github");
    const reads = [adapter.read(), adapter.read()];
    await held.until(1);
    held.release();
    for (const snapshot of await Promise.all(reads)) expect(snapshot.claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("github")).toHaveLength(1);
  });

  it("keeps the previous claims through a failed refresh, and waits a TTL before asking again", async () => {
    const world = adapterWorld("claims-cache-outage").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    world.clock.t += TTL;
    world.answer("github", fail(4, "gh: not logged in"));
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    await vi.waitFor(() => expect(world.callsTo("github")).toHaveLength(2));
    // The failed refresh counts as an attempt: no respawn on the next poll.
    world.clock.t += 1;
    await vi.waitFor(async () => expect((await adapter.read()).claims?.github).toEqual(beforeClaims));
    expect(world.callsTo("github")).toHaveLength(2);
  });

  it("reports a failed refresh on the same read that keeps the previous claims", async () => {
    const world = adapterWorld("claims-cache-outage-reported").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    expect((await adapter.read()).claims?.githubFailing).toBeUndefined();
    world.clock.t += TTL;
    world.answer("github", fail(4, "gh: not logged in"));
    await adapter.read();
    await vi.waitFor(() => expect(world.callsTo("github")).toHaveLength(2));
    await vi.waitFor(async () => {
      const claims = (await adapter.read()).claims;
      expect(claims?.github).toEqual(beforeClaims);
      expect(claims?.githubFailing).toBe(true);
    });
    // A refresh that works again clears it.
    world.clock.t += TTL;
    world.answer("github", after);
    await vi.waitFor(async () => {
      const claims = (await adapter.read()).claims;
      expect(claims?.github).toEqual(afterClaims);
      expect(claims?.githubFailing).toBeUndefined();
    });
  });

  it("rejects a malformed list before the cache keeps it, and asks again on the next read", async () => {
    const world = adapterWorld("claims-cache-malformed").answer("github", ok([{ number: "five", labels: [] }]));
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await expect(adapter.read()).rejects.toBeInstanceOf(RalphContractError);
    world.answer("github", before);
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("github")).toHaveLength(2);
  });

  it("a malformed refresh drops nothing good into the cache and is retried", async () => {
    const world = adapterWorld("claims-cache-malformed-refresh").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    world.clock.t += TTL;
    world.answer("github", ok([{ number: 5, title: "Before", labels: "ralph-wip" }]));
    // Served stale while the background refresh fails on its shape.
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    await vi.waitFor(() => expect(world.callsTo("github")).toHaveLength(2));
    world.answer("github", after);
    await vi.waitFor(async () => expect((await adapter.read()).claims?.github).toEqual(afterClaims));
  });

  it("reads the labels afresh within the TTL when a loop takes a lease on its own", async () => {
    const world = adapterWorld("claims-cache-lease-moved")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    // Unchanged leases: served from the cache.
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(1);
    // rafa claims #6 with no operator write: lease and label together.
    world
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]))
      .answer("github", after);
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    expect(world.callsTo("github")).toHaveLength(2);
  });

  it("keeps reading afresh until a new lease's label lands, written after the lease", async () => {
    const world = adapterWorld("claims-cache-lease-before-label")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    // rafa's lease is stored; its label is not written yet.
    world.answer(
      "claims",
      store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
    );
    world.clock.t += 1;
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("github")).toHaveLength(2);
    // The label lands: the next poll, well within the TTL, reads it.
    world.answer("github", after);
    world.clock.t += 1;
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    expect(world.callsTo("github")).toHaveLength(3);
    // Settled: back to the cache.
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(3);
  });

  it("stops reading afresh for a label that never lands after LEASE_LABEL_WAIT_MS", async () => {
    const world = adapterWorld("claims-cache-lease-label-never")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    world.answer(
      "claims",
      store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
    );
    await adapter.read();
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(3);
    world.clock.t += LEASE_LABEL_WAIT_MS;
    await adapter.read();
    const settled = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("a lease's wait ends LEASE_LABEL_WAIT_MS after that lease was first seen, whatever leases appear later", async () => {
    const world = adapterWorld("claims-cache-lease-own-deadline")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    // A TTL far past the test: every fresh read below is the label wait's doing.
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    const leaseA = leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" });
    const leaseB = leaseRecord({ issue: 7, loop: "remo", run: "run-remo" });
    // rafa's lease A appears with no label: its own wait starts now.
    world.answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" }), leaseA]));
    await adapter.read();
    // 40 s on, remo's lease B appears, unlabelled too: its wait starts here.
    world.clock.t += 40_000;
    world.answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" }), leaseA, leaseB]));
    await adapter.read();
    // Past A's own deadline, within B's: the poll still reads afresh, for B alone.
    world.clock.t += LEASE_LABEL_WAIT_MS - 40_000 + 1;
    let reads = world.callsTo("github").length;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(reads + 1);
    // B's label lands, A's never does: the next poll reads it, and with A's
    // wait over nothing is left. A deadline shared by both and reset by B's
    // arrival would still hold A here, forcing a read on every poll for 40 s more.
    world.answer("github", ok([issue(5, ["ralph-wip"], "Before"), issue(7, ["remo-wip"], "Seven")]));
    world.clock.t += 1;
    reads = world.callsTo("github").length;
    expect((await adapter.read()).claims?.github).toEqual([...beforeClaims, { issue: 7, title: "Seven", loop: "remo" }]);
    expect(world.callsTo("github")).toHaveLength(reads + 1);
    const settled = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("with claims arriving every 30 s, no lease forces uncached reads past its own 60 s", async () => {
    const base = leaseRecord({ issue: 5, loop: "ralph" });
    const world = adapterWorld("claims-cache-lease-steady-claims")
      .answer("claims", store([base]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    // Four new unlabelled leases, one every 30 s (at 0, 30, 60 and 90 s), with
    // a poll every 15 s: some lease is always within its own wait, so every
    // poll reads afresh.
    const arrivals = [
      leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" }),
      leaseRecord({ issue: 7, loop: "remo", run: "run-remo" }),
      leaseRecord({ issue: 8, loop: "rulo", run: "run-rulo" }),
      leaseRecord({ issue: 9, loop: "ralph", run: "run-ralph-9" }),
    ];
    const start = world.clock.t;
    const leases = [base];
    for (let poll = 0; poll <= 7; poll++) {
      world.clock.t = start + poll * 15_000;
      const arriving = poll % 2 === 0 ? arrivals[poll / 2] : undefined;
      if (arriving !== undefined) {
        leases.push(arriving);
        world.answer("claims", store([...leases]));
      }
      const reads = world.callsTo("github").length;
      await adapter.read();
      expect(world.callsTo("github").length).toBeGreaterThan(reads);
    }
    // No more arrivals. At 121 s the first three leases are each past their
    // own 60 s (the last of them arrived at 60 s), and the newest one's label
    // lands: nothing is left to wait for. A shared deadline, reset by the
    // arrival at 90 s, would keep the three older leases forcing reads until 150 s.
    world.answer("github", ok([issue(5, ["ralph-wip"], "Before"), issue(9, ["ralph-wip"], "Nine")]));
    world.clock.t = start + 121_000;
    await adapter.read();
    const settled = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("stops reading afresh once a lease is gone before its label lands", async () => {
    const world = adapterWorld("claims-cache-lease-gone-before-label")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    // A TTL far past the test: every fresh read below is the label wait's doing.
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    // rafa's lease is stored with no label yet: the moved lease set reads afresh.
    world.answer(
      "claims",
      store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
    );
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(2);
    // Still waiting on the label: the next poll keeps forcing a read.
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(3);
    // rafa lets the lease go before its label ever lands: the lease set moved again.
    world.answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]));
    world.clock.t += 1;
    await adapter.read();
    const settled = world.callsTo("github").length;
    // Nothing is left to wait for: back to the cache, well before LEASE_LABEL_WAIT_MS.
    world.clock.t += 1;
    await adapter.read();
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("keeps waiting on the lease still unlabeled when another waiting lease is gone", async () => {
    const world = adapterWorld("claims-cache-lease-partly-gone")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    // Two new leases, neither labelled yet.
    world.answer(
      "claims",
      store([
        leaseRecord({ issue: 5, loop: "ralph" }),
        leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" }),
        leaseRecord({ issue: 7, loop: "remi", run: "run-remi" }),
      ]),
    );
    await adapter.read();
    // remi lets #7 go before its label lands; rafa's #6 is still waiting.
    world.answer(
      "claims",
      store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
    );
    world.clock.t += 1;
    await adapter.read();
    // The remaining wait still forces a read on the next poll.
    const beforePoll = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(beforePoll + 1);
    // rafa's label lands: with remi's gone lease pruned, nothing is left to wait for.
    world.answer("github", after);
    world.clock.t += 1;
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    const settled = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("waits out the failed refresh's backoff while a lease waits on its label", async () => {
    const world = adapterWorld("claims-cache-lease-label-outage")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    // A TTL far past the test: no read below is the TTL's doing.
    const adapter = world.adapter({ issuesTtlMs: 10 * LEASE_LABEL_WAIT_MS });
    await adapter.read();
    // rafa's lease is stored with no label yet, and gh is down: the moved
    // lease set reads afresh, fails, and the last good list is kept.
    world
      .answer(
        "claims",
        store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
      )
      .answer("github", fail(4, "gh: not logged in"));
    const kept = (await adapter.read()).claims;
    expect(kept?.github).toEqual(beforeClaims);
    expect(kept?.githubFailing).toBe(true);
    const reads = world.callsTo("github").length;
    // The label wait is still live, but the outage's backoff decides when to
    // retry: no poll respawns gh, and each still serves the kept list (#154).
    for (let poll = 0; poll < 3; poll++) {
      world.clock.t += 1;
      const claims = (await adapter.read()).claims;
      expect(claims?.github).toEqual(beforeClaims);
      expect(claims?.githubFailing).toBe(true);
    }
    expect(world.callsTo("github")).toHaveLength(reads);
  });

  it("forces reads again for a lease waiting on its label once a refresh works", async () => {
    const ttl = 10_000;
    // The whole test runs inside the label wait.
    expect(ttl).toBeLessThan(LEASE_LABEL_WAIT_MS / 4);
    const world = adapterWorld("claims-cache-lease-label-outage-over")
      .answer("claims", store([leaseRecord({ issue: 5, loop: "ralph" })]))
      .answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: ttl });
    await adapter.read();
    // A new lease with no label, read during an outage: the last good list is kept.
    world
      .answer(
        "claims",
        store([leaseRecord({ issue: 5, loop: "ralph" }), leaseRecord({ issue: 6, loop: "rafa", run: "run-rafa" })]),
      )
      .answer("github", fail(4, "gh: not logged in"));
    expect((await adapter.read()).claims?.githubFailing).toBe(true);
    // gh is back, label still absent: past the backoff, the background
    // refresh runs and works, which clears the failure.
    world.answer("github", before);
    world.clock.t += ttl;
    await vi.waitFor(async () => {
      const claims = (await adapter.read()).claims;
      expect(claims?.github).toEqual(beforeClaims);
      expect(claims?.githubFailing).toBeUndefined();
    });
    // The wait forces a read on every poll again, as before the outage.
    const recovered = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(recovered + 1);
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(recovered + 2);
    // The label lands: read on the next poll, then settled back to the cache.
    world.answer("github", after);
    world.clock.t += 1;
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    const settled = world.callsTo("github").length;
    world.clock.t += 1;
    await adapter.read();
    expect(world.callsTo("github")).toHaveLength(settled);
  });

  it("reads the list afresh after invalidate", async () => {
    const world = adapterWorld("claims-cache-invalidate").answer("github", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    await adapter.read();
    world.answer("github", after);
    adapter.invalidate();
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    expect(world.callsTo("github")).toHaveLength(2);
  });

  it("asks the harness, not gh in this checkout, when the tickets are the GitHub issues of a project of several (#924)", async () => {
    const world = adapterWorld("claims-issue-repo", { config: { tracker: { kind: "github", repo: "example-org/acme-api" } } })
      .answer("trackerIssues", before);
    expect((await world.adapter().read()).claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("github")).toEqual([]);
  });

  it("caches a Linear project's tracker list the same way, apart from gh", async () => {
    const world = adapterWorld("claims-cache-linear", { config: { tracker: { kind: "linear" } } })
      .answer("trackerIssues", before);
    const adapter = world.adapter({ issuesTtlMs: TTL });
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    world.answer("trackerIssues", after);
    world.clock.t += TTL - 1;
    expect((await adapter.read()).claims?.github).toEqual(beforeClaims);
    expect(world.callsTo("trackerIssues")).toHaveLength(1);
    expect(world.callsTo("github")).toEqual([]);
    adapter.invalidate();
    expect((await adapter.read()).claims?.github).toEqual(afterClaims);
    expect(world.callsTo("trackerIssues")).toHaveLength(2);
  });
});

describe("the claim contract guards", () => {
  const store = { version: 1, path: "/x", leases: [leaseRecord()] };

  it("narrows the lease projection the CLI emits", () => {
    expect(narrowLeases(store)).toEqual([
      {
        issue: 919,
        run: "run-ralph",
        loop: "ralph",
        owner: "ralph@test",
        host: "test",
        worktree: "/checkout/ralph",
        branch: "ralph/919-scaffold",
        claimedAt: "2026-09-13T11:00:00.000Z",
        heartbeatAt: "2026-09-13T11:59:00.000Z",
        expiresAt: "2026-09-13T12:01:00.000Z",
      },
    ]);
  });

  it("rejects a lease projection from another version or with a missing expiry", () => {
    expect(() => narrowLeases({ ...store, version: 2 })).toThrow(/version/);
    const { expiresAt: _dropped, ...noExpiry } = leaseRecord();
    expect(() => narrowLeases({ ...store, leases: [noExpiry] })).toThrow(/expiresAt/);
    expect(() => narrowLeases({ ...store, leases: [leaseRecord({ issue: "919" })] })).toThrow(RalphContractError);
    expect(() => narrowLeases({ version: 1, leases: {} })).toThrow(/leases/);
  });

  it("rejects a gh issue list that is not an array of issues", () => {
    const roster = ["ralph", "rafa", "remo", "rulo"];
    expect(narrowGithubClaims([issue(1, ["remo-wip"])], roster)).toEqual([{ issue: 1, title: "Ticket 1", loop: "remo" }]);
    expect(() => narrowGithubClaims({}, roster)).toThrow(RalphContractError);
    expect(() => narrowGithubClaims([{ number: 1, title: "x" }], roster)).toThrow(/labels/);
    expect(() => narrowGithubClaims([{ number: 1, title: "x", labels: [{}] }], roster)).toThrow(/name/);
  });

  it("reads each ticket's labels and whether it is the operator's off the same list", () => {
    const listed = [
      { ...issue(1, ["bug", "remo-wip"]), assignees: [{ login: "OctoCat" }] },
      { ...issue(2, []), assignees: [{ login: "sam" }] },
      // A harness from before the field, and one this dashboard does not know.
      issue(3, ["enhancement"]),
      { ...issue(4, []), assignees: "octocat" },
    ];
    expect(narrowTicketFacts(listed, "octocat")).toEqual([
      { number: 1, labels: ["bug", "remo-wip"], mine: true },
      { number: 2, labels: [], mine: false },
      { number: 3, labels: ["enhancement"], mine: false },
      { number: 4, labels: [], mine: false },
    ]);
    expect(narrowTicketFacts(listed, null).some((ticket) => ticket.mine)).toBe(false);
  });
});
