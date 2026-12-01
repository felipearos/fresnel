/**
 * The demo world (#99), read the way the dashboard reads it: through
 * `aggregateDashboard` over its facts, never its internals. Pins that a ticket
 * ships through every phase, and that the world is the same for a seed and an
 * elapsed time however the clock was stepped (the browser steps irregularly).
 */
import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "../aggregate";
import type { Phase } from "../contracts";
import { DEMO_SEED, advance, createWorld, elapsedOf, factsOf, type DemoWorld } from "./world";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");

/** What the dashboard would draw for the demo's only loop. */
function shown(world: DemoWorld) {
  const [facts] = factsOf(world, NOW);
  const dashboard = aggregateDashboard(facts!.snapshot, { nowMs: NOW });
  return { facts: facts!, dashboard, loop: dashboard.loops.find((entry) => entry.loop === "ralph")! };
}

describe("the demo world", () => {
  it("has the coder present, running and holding a claimed ticket after three simulated minutes", () => {
    const { facts, loop } = shown(advance(createWorld(DEMO_SEED), 3 * MINUTE));
    expect(facts.project.id).toBe("tiny-cli");
    expect(loop.present).toBe(true);
    expect(loop.loopStatus).toBe("running");
    expect(loop.supervisor).toBe("alive");
    expect(loop.issue).toBeGreaterThanOrEqual(101);
    expect(loop.phase).not.toBeNull();
    expect(loop.issueTitle).toBeTruthy();
    expect(loop.claims).toHaveLength(1);
    expect(loop.claims[0]).toMatchObject({ issue: loop.issue, status: "active", labeled: true, leased: true });
    expect(facts.controls.ralph?.kind).toBe("record");
  });

  it("merges a ticket within an hour, moves on to another, and passes through every phase", () => {
    let world = createWorld(DEMO_SEED);
    const phases = new Set<Phase>();
    const issues = new Set<number>();
    for (let minute = 0; minute < 60; minute++) {
      world = advance(world, MINUTE);
      const { loop } = shown(world);
      if (loop.phase !== null) phases.add(loop.phase);
      if (loop.issue !== null) issues.add(loop.issue);
    }
    expect([...phases].sort()).toEqual(["finish", "implement", "review", "select", "verify"]);

    const { loop } = shown(world);
    const merged = (loop.journal ?? []).filter((entry) => entry.outcome === "merged");
    expect(merged.length).toBeGreaterThanOrEqual(1);
    const first = merged.at(-1)!;
    // The PR that landed it, as the presence's history records it.
    const outcome = loop.presence?.issues.find((entry) => entry.issue === first.issue);
    expect(outcome).toMatchObject({ state: "merged" });
    expect(outcome?.pr).toBeGreaterThan(0);
    // The coder has since claimed a different ticket.
    expect(issues.size).toBeGreaterThanOrEqual(2);
    expect([...issues].some((issue) => issue > (first.issue ?? Number.POSITIVE_INFINITY))).toBe(true);
  });

  it("reads each ticket's PR beside the frontier: testing while it waits on CI, merged once it lands", () => {
    let world = createWorld(DEMO_SEED);
    let waiting: { issue: number; pr: number } | null = null;
    for (let minute = 0; minute < 60 && waiting === null; minute++) {
      world = advance(world, MINUTE);
      const { facts, loop } = shown(world);
      if (loop.phase !== "finish") continue;
      const pull = facts.snapshot.frontier?.prs?.find((entry) => entry.issue === loop.issue);
      expect(pull).toMatchObject({ state: "testing", mergedAt: null });
      waiting = { issue: loop.issue!, pr: pull!.pr };
    }
    expect(waiting).not.toBeNull();
    const shipped = waiting!;
    for (let minute = 0; minute < 60; minute++) {
      world = advance(world, MINUTE);
      const pull = shown(world).facts.snapshot.frontier?.prs?.find((entry) => entry.issue === shipped.issue);
      if (pull?.state !== "merged") continue;
      expect(pull).toMatchObject({ pr: shipped.pr, draft: false });
      expect(pull.mergedAt).not.toBeNull();
      return;
    }
    throw new Error(`PR #${shipped.pr} never read as merged`);
  });

  it("reads the same world however the clock was stepped", () => {
    const total = 47 * MINUTE + 1234;
    const once = advance(createWorld(DEMO_SEED), total);
    let stepped = createWorld(DEMO_SEED);
    const steps = [1, 999, 17_000, 59_001, 3 * MINUTE, 250];
    let spent = 0;
    for (let index = 0; spent < total; index++) {
      const step = Math.min(steps[index % steps.length]!, total - spent);
      stepped = advance(stepped, step);
      spent += step;
    }
    expect(elapsedOf(stepped)).toBe(total);
    expect(factsOf(stepped, NOW)).toEqual(factsOf(once, NOW));
  });

  it("is deterministic per seed, and a different seed tells a different story", () => {
    const at = (seed: number) => factsOf(advance(createWorld(seed), 90 * MINUTE), NOW);
    expect(at(DEMO_SEED)).toEqual(at(DEMO_SEED));
    expect(at(DEMO_SEED + 1)).not.toEqual(at(DEMO_SEED));
  });

  it("keeps the heartbeat fresh so the supervisor reads alive", () => {
    const { loop } = shown(advance(createWorld(DEMO_SEED), 33 * MINUTE));
    expect(loop.heartbeat).toBe(new Date(NOW).toISOString());
  });

  it("never mutates the world it advances", () => {
    const world = advance(createWorld(DEMO_SEED), 5 * MINUTE);
    const before = structuredClone(world);
    const next = advance(world, 10 * MINUTE);
    expect(world).toEqual(before);
    expect(next).not.toBe(world);
    expect(elapsedOf(next)).toBe(15 * MINUTE);
  });
});
