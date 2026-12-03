/**
 * The demo world (#99), read the way the dashboard reads it: through
 * `aggregateDashboard` over its facts, never its internals. Pins that a ticket
 * ships through every phase, and that the world is the same for a seed and an
 * elapsed time however the clock was stepped (the browser steps irregularly).
 */
import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "../aggregate";
import type { Phase } from "../contracts";
import { DEMO_MAX_ADDED_PROJECTS, DEMO_PROJECT_IDS, DEMO_SEED, advance, createWorld, elapsedOf, factsOf, pendingAgentsOf, projectIdsOf, rosterEditable, type DemoEdit, type DemoWorld } from "./world";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");

/** What the dashboard would draw for the demo's only loop. */
function shown(world: DemoWorld) {
  const [facts] = factsOf(world, NOW, "tiny-cli");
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

describe("the demo world's operator edits (#104)", () => {
  /** One project's facts in the world, replayed alone. */
  const one = (world: DemoWorld, id: string) => factsOf(world, NOW, id)[0]!;

  it("seeds new-docs last, needing setup and running nothing", () => {
    const world = advance(createWorld(DEMO_SEED), 30 * MINUTE);
    expect(DEMO_PROJECT_IDS.at(-1)).toBe("new-docs");
    expect(projectIdsOf(world)).toEqual(DEMO_PROJECT_IDS);
    const facts = one(world, "new-docs");
    expect(facts.setup).toEqual({ project: "new-docs", status: "needs-setup", baseBranch: "main", pr: null });
    expect(facts.snapshot.roster).toEqual([]);
    expect(facts.snapshot.loops).toEqual([]);
    expect(facts.controls).toEqual({});
    expect(facts.notifications).toEqual({});
    expect(facts.ciStore).toBeNull();
    expect(facts.sentinel).toBeNull();
    expect(facts.project.addedAt).toBe(new Date(NOW - 30 * MINUTE).toISOString());
    const dashboard = aggregateDashboard(facts.snapshot, { nowMs: NOW });
    expect(dashboard.loops).toEqual([]);
    expect(rosterEditable(world, "new-docs")).toBe(false);
  });

  it("runs new-docs from its setup: ready, and its coder claims a ticket", () => {
    const edits: DemoEdit[] = [{ kind: "setup", at: 10 * MINUTE, project: "new-docs" }];
    const before = advance(createWorld(DEMO_SEED, [], edits), 5 * MINUTE);
    expect(one(before, "new-docs").setup.status).toBe("needs-setup");

    let world = before;
    let claimed: number | null = null;
    for (let minute = 5; minute < 120 && claimed === null; minute++) {
      world = advance(world, MINUTE);
      const facts = one(world, "new-docs");
      const ralph = aggregateDashboard(facts.snapshot, { nowMs: NOW }).loops.find((entry) => entry.loop === "ralph");
      claimed = ralph?.issue ?? null;
    }
    const facts = one(world, "new-docs");
    expect(facts.setup.status).toBe("ready");
    expect(facts.snapshot.roster.map((loop) => loop.name)).toContain("ralph");
    expect(claimed).not.toBeNull();
    // Added at the world's start, not at its setup.
    expect(facts.project.addedAt).toBe(new Date(NOW - elapsedOf(world)).toISOString());
    expect(rosterEditable(world, "new-docs")).toBe(true);
  });

  it("adds a project that needs setup until its own setup edit starts it", () => {
    const edits: DemoEdit[] = [
      { kind: "add-project", at: 2 * MINUTE, project: "acme-blog", path: "/home/demo/acme-blog", repo: "example-org/acme-blog" },
      { kind: "add-project", at: 3 * MINUTE, project: "tiny-cli", path: "/elsewhere", repo: null },
      { kind: "setup", at: 4 * MINUTE, project: "acme-blog" },
    ];
    const early = advance(createWorld(DEMO_SEED, [], edits), 1 * MINUTE);
    expect(projectIdsOf(early)).toEqual(DEMO_PROJECT_IDS);

    const added = advance(createWorld(DEMO_SEED, [], edits), 3 * MINUTE);
    expect(projectIdsOf(added)).toEqual([...DEMO_PROJECT_IDS, "acme-blog"]);
    expect(factsOf(added, NOW).map((facts) => facts.project.id)).toEqual([...DEMO_PROJECT_IDS, "acme-blog"]);
    const pending = one(added, "acme-blog");
    expect(pending.setup.status).toBe("needs-setup");
    expect(pending.snapshot.loops).toEqual([]);
    expect(pending.project).toEqual({ id: "acme-blog", path: "/home/demo/acme-blog", addedAt: new Date(NOW - 1 * MINUTE).toISOString(), source: "github" });
    expect(one(added, "tiny-cli").project.path).toBe("/home/demo/tiny-cli");

    const running = advance(added, 60 * MINUTE);
    const facts = one(running, "acme-blog");
    expect(facts.setup.status).toBe("ready");
    expect(facts.snapshot.roster.length).toBeGreaterThan(0);
    expect(facts.project.addedAt).toBe(new Date(NOW - (elapsedOf(running) - 2 * MINUTE)).toISOString());
    expect(facts.project.source).toBe("github");
  });

  it("ignores an add-project edit past the cap, so a hand-edited store cannot grow every poll's replay", () => {
    const edits: DemoEdit[] = Array.from({ length: DEMO_MAX_ADDED_PROJECTS + 2 }, (_, index) => ({
      kind: "add-project" as const,
      at: (index + 1) * MINUTE,
      project: `acme-${index}`,
      path: `/home/demo/acme-${index}`,
      repo: null,
    }));
    const world = advance(createWorld(DEMO_SEED, [], edits), 60 * MINUTE);
    const added = projectIdsOf(world).slice(DEMO_PROJECT_IDS.length);
    expect(added).toEqual(edits.slice(0, DEMO_MAX_ADDED_PROJECTS).map((edit) => edit.project));
  });

  it("changes a crew project's roster with add-agent, start-agent and remove-agent edits", () => {
    const edits: DemoEdit[] = [
      { kind: "add-agent", at: 1 * MINUTE, project: "pocket", name: "cy" },
      { kind: "remove-agent", at: 2 * MINUTE, project: "pocket", name: "bo" },
      { kind: "start-agent", at: 3 * MINUTE, project: "pocket", name: "cy" },
    ];
    const world = advance(createWorld(DEMO_SEED, [], edits), 10 * MINUTE);
    const names = one(world, "pocket").snapshot.roster.map((loop) => loop.name);
    expect(names).toContain("cy");
    expect(names).not.toContain("bo");
    expect(pendingAgentsOf(world, "pocket")).toEqual([]);
    expect(rosterEditable(world, "pocket")).toBe(true);
  });

  it("keeps an added agent pending, off the roster, until its start", () => {
    const edits: DemoEdit[] = [
      { kind: "add-agent", at: 1 * MINUTE, project: "pocket", name: "cy" },
      { kind: "add-agent", at: 2 * MINUTE, project: "pocket", name: "dee" },
      { kind: "start-agent", at: 2 * MINUTE, project: "pocket", name: "nobody" },
      { kind: "start-agent", at: 20 * MINUTE, project: "pocket", name: "cy" },
    ];
    const added = advance(createWorld(DEMO_SEED, [], edits), 10 * MINUTE);
    expect(pendingAgentsOf(added, "pocket")).toEqual(["cy", "dee"]);
    const names = one(added, "pocket").snapshot.roster.map((loop) => loop.name);
    expect(names).not.toContain("cy");
    expect(names).not.toContain("nobody");
    expect(one(added, "pocket").snapshot.loops.map((loop) => loop.identity)).not.toContain("cy");

    const started = advance(added, 15 * MINUTE);
    expect(pendingAgentsOf(started, "pocket")).toEqual(["dee"]);
    expect(one(started, "pocket").snapshot.roster.map((loop) => loop.name)).toContain("cy");
  });

  it("takes a pending agent out of pending on remove, with no roster change", () => {
    const edits: DemoEdit[] = [
      { kind: "add-agent", at: 1 * MINUTE, project: "pocket", name: "cy" },
      { kind: "remove-agent", at: 2 * MINUTE, project: "pocket", name: "cy" },
      { kind: "start-agent", at: 3 * MINUTE, project: "pocket", name: "cy" },
    ];
    const plain = advance(createWorld(DEMO_SEED), 10 * MINUTE);
    const edited = advance(createWorld(DEMO_SEED, [], edits), 10 * MINUTE);
    expect(pendingAgentsOf(edited, "pocket")).toEqual([]);
    expect(one(edited, "pocket").snapshot.roster).toEqual(one(plain, "pocket").snapshot.roster);
  });

  it("counts an onboarded project's agent edits from its setup on", () => {
    const edits: DemoEdit[] = [
      { kind: "add-agent", at: 1 * MINUTE, project: "new-docs", name: "early" },
      { kind: "setup", at: 2 * MINUTE, project: "new-docs" },
      { kind: "add-agent", at: 3 * MINUTE, project: "new-docs", name: "cy" },
      { kind: "start-agent", at: 4 * MINUTE, project: "new-docs", name: "early" },
    ];
    const world = advance(createWorld(DEMO_SEED, [], edits), 10 * MINUTE);
    expect(pendingAgentsOf(world, "new-docs")).toEqual(["cy"]);
    expect(one(world, "new-docs").snapshot.roster.map((loop) => loop.name)).not.toContain("early");
    expect(pendingAgentsOf(advance(createWorld(DEMO_SEED, [], edits.slice(0, 1)), 10 * MINUTE), "new-docs")).toEqual([]);
  });

  it("ignores roster edits on tiny-cli and legacy-portal", () => {
    const edits: DemoEdit[] = [
      { kind: "add-agent", at: 1 * MINUTE, project: "tiny-cli", name: "cy" },
      { kind: "remove-agent", at: 1 * MINUTE, project: "legacy-portal", name: "rex" },
      { kind: "setup", at: 1 * MINUTE, project: "nowhere" },
    ];
    const plain = advance(createWorld(DEMO_SEED), 10 * MINUTE);
    const edited = advance(createWorld(DEMO_SEED, [], edits), 10 * MINUTE);
    for (const id of ["tiny-cli", "legacy-portal"]) expect(one(edited, id)).toEqual(one(plain, id));
    expect(rosterEditable(edited, "tiny-cli")).toBe(false);
    expect(rosterEditable(edited, "legacy-portal")).toBe(false);
  });

  it("keeps the old callers: no edits unless given", () => {
    expect(createWorld(DEMO_SEED).edits).toEqual([]);
    expect(createWorld(DEMO_SEED, []).edits).toEqual([]);
    expect(advance(createWorld(DEMO_SEED, [], [{ kind: "setup", at: 0, project: "new-docs" }]), MINUTE).edits).toHaveLength(1);
  });
});
