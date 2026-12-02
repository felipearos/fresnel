// @vitest-environment node
/**
 * The per-loop reads (usage, timeline, runner failures, the observer's
 * presence) are kept while the files each CLI reads are unchanged, and read
 * again the moment one moves. The observer's presence is also read again when
 * the loop-state report beside it changes, when its time bound passes, and
 * always for a loop whose supervisor is unknown.
 *
 * Over a scripted runtime: nothing here spawns a process, so the counts are
 * the recorded invocations. Every change below appends rather than rewrites,
 * so the size moves the stat stamp even when two writes share an mtime.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { commonGitDir, PRESENCE_CACHE_TTL_MS } from "./adapter";
import { adapterWorld, fail, loopReport, loopStateAnswer, type AdapterWorld } from "./adapter-script";
import { assistantTurn, cleanupFixtures, writeRunnerFailure, writeTranscript } from "./fixtures";

afterAll(cleanupFixtures);

const SURFACES = ["usage", "timeline", "runnerFailure"] as const;

/** One `ralph` loop on `run`, with a session, its logs and a transcript under a scratch HOME. */
function oneLoop(label: string) {
  const world = adapterWorld(label);
  const ralph = world.worktree("wt-ralph");
  const logs = join(ralph, ".ralph", "logs");
  mkdirSync(logs, { recursive: true });
  const home = join(world.root, "home");
  mkdirSync(home, { recursive: true });
  writeTranscript(home, ralph, "sess-1", [assistantTurn("m1", "claude-opus-5", { input_tokens: 1 })]);
  writeFileSync(join(logs, "usage-ledger.tsv"), "row\n");
  writeFileSync(join(logs, "iter-run-ralph-1.events.jsonl"), "{}\n");
  writeRunnerFailure(ralph);
  const onRun = (run: string): void => {
    world.answer("loopState", loopStateAnswer([loopReport(ralph, { loop: "ralph", run, session: "sess-1" })]));
  };
  onRun("run-ralph");
  const adapter = world.adapter({ env: { HOME: home } });
  return { world, ralph, logs, home, adapter, onRun };
}

const counts = (world: AdapterWorld): number[] => SURFACES.map((surface) => world.callsTo(surface).length);

it("reads each per-loop surface once across snapshots whose inputs did not move", async () => {
  const { world, adapter } = oneLoop("per-loop-steady");
  await adapter.read();
  await adapter.read();
  expect(counts(world)).toEqual([1, 1, 1]);
});

it("rereads only the surface whose input file moved", async () => {
  const { world, ralph, logs, home, adapter } = oneLoop("per-loop-moved");
  await adapter.read();
  expect(counts(world)).toEqual([1, 1, 1]);

  appendFileSync(join(logs, "iter-run-ralph-1.events.jsonl"), "{}\n");
  await adapter.read();
  expect(counts(world)).toEqual([1, 2, 1]);

  writeRunnerFailure(ralph, { issue: 920 });
  await adapter.read();
  expect(counts(world)).toEqual([1, 2, 2]);

  writeTranscript(home, ralph, "sess-1", [
    assistantTurn("m1", "claude-opus-5", { input_tokens: 1 }),
    assistantTurn("m2", "claude-opus-5", { input_tokens: 2 }),
  ]);
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 2]);

  appendFileSync(join(logs, "usage-ledger.tsv"), "row\n");
  await adapter.read();
  expect(counts(world)).toEqual([3, 2, 2]);

  // A legacy ledger or state file that usage.py would adopt is an input too.
  writeFileSync(join(logs, "cost-ledger.tsv"), "row\n");
  await adapter.read();
  expect(counts(world)).toEqual([4, 2, 2]);

  writeFileSync(join(logs, "cost-state-sess-1.json"), "{}\n");
  await adapter.read();
  expect(counts(world)).toEqual([5, 2, 2]);

  // A new iteration file is a new input too, not only a grown one.
  writeFileSync(join(logs, "iter-run-ralph-2.events.jsonl"), "{}\n");
  await adapter.read();
  expect(counts(world)).toEqual([5, 3, 2]);
});

it("rereads all three when the loop moves to a new run", async () => {
  const { world, adapter, onRun } = oneLoop("per-loop-new-run");
  await adapter.read();
  onRun("run-next");
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 2]);
});

it("returns what an uncached read returns", async () => {
  const { world, adapter } = oneLoop("per-loop-equal");
  const first = (await adapter.read()).loops[0];
  const kept = (await adapter.read()).loops[0];
  const fresh = (await world.adapter({ env: { HOME: join(world.root, "home") } }).read()).loops[0];
  expect(counts(world)).toEqual([2, 2, 2]);
  expect(first?.usage).not.toBeNull();
  expect(first?.timeline).not.toBeNull();
  expect(first?.runnerFailures).not.toBeNull();
  for (const loop of [kept, fresh]) {
    expect(loop?.usage).toEqual(first?.usage);
    expect(loop?.timeline).toEqual(first?.timeline);
    expect(loop?.runnerFailures).toEqual(first?.runnerFailures);
  }
});

it("does not keep a read that came back unknown", async () => {
  const { world, adapter } = oneLoop("per-loop-null");
  world.answer("usage", fail(1, "usage.py: boom"));
  world.answer("timeline", fail(1, "timeline: boom"));
  world.answer("runnerFailure", fail(1, "runner-failure: boom"));
  const failed = (await adapter.read()).loops[0];
  expect([failed?.usage, failed?.timeline, failed?.runnerFailures]).toEqual([null, null, null]);
  await adapter.read();
  expect(counts(world)).toEqual([2, 2, 2]);
});

/**
 * One `ralph` loop whose loop-state report the test edits between reads; the
 * count is the observer spawns only (`isSurface("observe")`).
 */
function observedLoop(label: string, options: { git?: boolean } = {}) {
  const world = adapterWorld(label);
  const ralph = world.worktree("wt-ralph");
  if (options.git === true) mkdirSync(join(ralph, ".git"), { recursive: true });
  const logs = join(ralph, ".ralph", "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, "state.json"), "{}\n");
  const report = (over: Record<string, unknown> = {}, run = "run-ralph"): void => {
    world.answer("loopState", loopStateAnswer([{ ...loopReport(ralph, { loop: "ralph", run }), ...over }]));
  };
  report();
  const adapter = world.adapter();
  const observes = (): number => world.callsTo("observe").length;
  return { world, ralph, logs, adapter, report, observes };
}

it("spawns the observer once across reads whose inputs did not move", async () => {
  const { adapter, observes } = observedLoop("presence-steady");
  const first = (await adapter.read()).loops[0];
  const kept = (await adapter.read()).loops[0];
  expect(observes()).toBe(1);
  expect(first?.presence).not.toBeNull();
  expect(kept?.presence).toEqual(first?.presence);
});

it("reads presence again when the supervisor's liveness changes", async () => {
  const { adapter, report, observes } = observedLoop("presence-supervisor");
  await adapter.read();
  report({ supervisor: "dead" });
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when the loop status changes", async () => {
  const { adapter, report, observes } = observedLoop("presence-status");
  await adapter.read();
  report({ loopStatus: "blocked" });
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when the branch changes", async () => {
  const { adapter, report, observes } = observedLoop("presence-branch");
  await adapter.read();
  report({ branch: "ralph/920-next" });
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when the loop moves to a new run", async () => {
  const { adapter, report, observes } = observedLoop("presence-run");
  await adapter.read();
  report({}, "run-next");
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when state.json moves", async () => {
  const { adapter, logs, observes } = observedLoop("presence-state-file");
  await adapter.read();
  appendFileSync(join(logs, "state.json"), "\n");
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when runner-failures.jsonl or an iteration events file moves", async () => {
  const { adapter, logs, observes } = observedLoop("presence-log-files");
  await adapter.read();
  appendFileSync(join(logs, "runner-failures.jsonl"), "{}\n");
  await adapter.read();
  expect(observes()).toBe(2);
  writeFileSync(join(logs, "iter-run-ralph-1.events.jsonl"), "{}\n");
  await adapter.read();
  expect(observes()).toBe(3);
});

it("reads presence again when the claim lease file beside a worktree without git moves", async () => {
  const { adapter, ralph, observes } = observedLoop("presence-lease-plain");
  expect(commonGitDir(ralph)).toBeNull();
  await adapter.read();
  writeFileSync(join(ralph, ".ralph-claim-leases.json"), "{}\n");
  await adapter.read();
  expect(observes()).toBe(2);
});

it("reads presence again when the claim lease file in the common git dir moves", async () => {
  const { adapter, ralph, observes } = observedLoop("presence-lease-git", { git: true });
  const gitDir = commonGitDir(ralph);
  expect(gitDir).not.toBeNull();
  await adapter.read();
  writeFileSync(join(gitDir ?? "", "ralph-claim-leases.json"), "{}\n");
  await adapter.read();
  expect(observes()).toBe(2);
});

it("keeps presence within its time bound and reads again past it", async () => {
  const { world, adapter, observes } = observedLoop("presence-ttl");
  const start = world.clock.t;
  await adapter.read();
  world.clock.t = start + PRESENCE_CACHE_TTL_MS - 1;
  await adapter.read();
  expect(observes()).toBe(1);
  world.clock.t = start + PRESENCE_CACHE_TTL_MS + 1;
  await adapter.read();
  expect(observes()).toBe(2);
});

it("never keeps presence for a loop whose supervisor is unknown", async () => {
  const { adapter, report, observes } = observedLoop("presence-unknown");
  report({ supervisor: "unknown" });
  await adapter.read();
  await adapter.read();
  await adapter.read();
  expect(observes()).toBe(3);
});

it("does not keep a presence that could not be read", async () => {
  const { world, adapter, observes } = observedLoop("presence-null");
  world.answer("observe", fail(1, "observe: boom"));
  const failed = (await adapter.read()).loops[0];
  expect(failed?.presence).toBeNull();
  await adapter.read();
  expect(observes()).toBe(2);
});

it("drops a kept presence once the supervisor turns unknown, even if the report flips back", async () => {
  const { adapter, report, observes } = observedLoop("presence-unknown-flip");
  await adapter.read();
  report({ supervisor: "unknown" });
  await adapter.read();
  report();
  await adapter.read();
  expect(observes()).toBe(3);
});
