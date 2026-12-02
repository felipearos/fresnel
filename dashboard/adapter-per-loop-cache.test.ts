// @vitest-environment node
/**
 * The per-loop reads (usage, timeline, runner failures) are kept while the
 * files each CLI reads are unchanged, and read again the moment one moves.
 *
 * Over a scripted runtime: nothing here spawns a process, so the counts are
 * the recorded invocations. Every change below appends rather than rewrites,
 * so the size moves the stat stamp even when two writes share an mtime.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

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
