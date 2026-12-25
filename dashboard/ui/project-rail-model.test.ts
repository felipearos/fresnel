import { describe, expect, it } from "vitest";

import type { DashboardLoop, HealthAgentView, ProjectHealthView, ProjectView } from "../contracts";
import { projectHue, projectMarks, RAIL_AGENTS, RAIL_AGENTS_PER_ROW, railView } from "./project-rail-model";

// The page's formatter, stubbed so a test does not depend on the host's zone.
const formatInstant = () => "14:02";

const project = (id: string): ProjectView => ({ id, path: `/home/me/${id}`, addedAt: "2026-10-01T00:00:00Z", source: "local" });

const agent = (loop: string, over: Partial<HealthAgentView> = {}): HealthAgentView => ({
  loop,
  loopStatus: "idle",
  supervisor: "alive",
  stage: "gate",
  lastEvent: "frontier-wait",
  ...over,
});
const dead = { supervisor: "dead", loopStatus: "interrupted", stage: "stopped", lastEvent: "interrupted" } as const;

const health = (id: string, agents: HealthAgentView[], over: Partial<ProjectHealthView> = {}): ProjectHealthView => ({
  project: id,
  readAt: "2026-10-28T12:00:00Z",
  health: "idle",
  needsYou: 0,
  needs: [],
  loops: agents.length,
  running: 0,
  agents,
  problem: null,
  ...over,
});

/** Only the fields the rail reads; the rest of a loop does not reach it. */
const loop = (over: Partial<DashboardLoop>) =>
  ({ supervisor: "alive", stage: "iteration", loopStatus: "running", lastEvent: null, ...over }) as DashboardLoop;

describe("a project's letters", () => {
  it("are two letters, three where two collide, never the same twice", () => {
    const marks = projectMarks([
      "loggd",
      "software-factory",
      "acme-agentes",
      "acme-pwa",
      "acme-intake-pruebas",
      "demo-hackathon-2026",
      "acme-backoffice",
      "acme-backoffice-oai",
    ]);
    expect(Object.fromEntries(marks)).toEqual({
      loggd: "LG",
      "software-factory": "SF",
      "acme-agentes": "AA",
      "acme-pwa": "APW",
      "acme-intake-pruebas": "APR",
      "demo-hackathon-2026": "DH",
      "acme-backoffice": "AB",
      "acme-backoffice-oai": "AO",
    });
    expect(new Set(marks.values()).size).toBe(marks.size);
    // Even names that agree on every letter the rule reads stay apart.
    expect([...projectMarks(["a-bc", "a-bd", "a-bcx"]).values()]).toEqual(["ABC", "ABD", "AB2"]);
  });

  it("have a hue that is the name's alone, the same on every read", () => {
    expect(projectHue("loggd")).toBe(projectHue("loggd"));
    expect(projectHue("loggd")).not.toBe(projectHue("software-factory"));
    expect(projectHue("loggd")).toBeGreaterThanOrEqual(0);
    expect(projectHue("loggd")).toBeLessThan(360);
  });
});

describe("the project rail", () => {
  const projects = ["acme", "loggd", "dormant", "fresh"].map(project);

  it("marks each project's agents, busiest first, and folds the ones with every agent down", () => {
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/usage",
      health: [
        health("acme", [agent("tria"), agent("ralph", { loopStatus: "running", stage: "iteration", lastEvent: "pr-wait" }), agent("rafa", { loopStatus: "running", stage: "iteration", lastEvent: "phase" })], {
          health: "running",
          running: 2,
        }),
        health("dormant", [agent("ralph", dead), agent("rafa", dead)]),
      ],
      selectedLoops: [loop({ loopStatus: "failed" }), loop({})],
      onFloor: false,
      formatInstant,
    });
    expect(rail.live.map((tile) => [tile.id, tile.agents, tile.tone, tile.active, tile.href])).toEqual([
      ["acme", ["working", "waiting", "idle"], "good", false, "/p/acme/usage"],
      ["loggd", ["blocked", "working"], "bad", true, "/p/loggd/usage"],
      // Not read yet: no marks and no tone, and not folded away on a guess.
      ["fresh", [], null, false, "/p/fresh/usage"],
    ]);
    expect(rail.live[0]!.lines).toEqual(["acme", "1 working · 1 waiting · 1 idle", "2 of 3 loops running"]);
    expect(rail.dormant.map((tile) => tile.id)).toEqual(["dormant"]);
  });

  const withAgents = (count: number) => {
    const many = Array.from({ length: count }, (_, index) => agent(`a${index}`));
    return railView({ projects, selected: "loggd", rest: "/", health: [health("acme", many)], selectedLoops: null, onFloor: false, formatInstant }).live[0]!;
  };

  it("draws every agent up to two full rows of dots, filling the first row first", () => {
    const shape = (count: number) => {
      const tile = withAgents(count);
      return [tile.agents.length, tile.more, tile.columns];
    };
    expect(shape(3)).toEqual([3, 0, 3]);
    expect(shape(RAIL_AGENTS_PER_ROW)).toEqual([6, 0, 6]);
    expect(shape(7)).toEqual([7, 0, 6]);
    expect(shape(RAIL_AGENTS)).toEqual([12, 0, 6]);
  });

  it("past two rows, gives the last dot slot to the plus and counts the rest", () => {
    // Thirteen agents: eleven dots, the "+" in the twelfth slot standing for two.
    expect(withAgents(RAIL_AGENTS + 1)).toMatchObject({ more: 2, columns: RAIL_AGENTS_PER_ROW });
    expect(withAgents(RAIL_AGENTS + 1).agents).toHaveLength(RAIL_AGENTS - 1);
    expect(withAgents(20)).toMatchObject({ more: 9 });
  });

  it("counts every stopped agent, the ones past the dots too, and none before they are read", () => {
    const blocked = Array.from({ length: RAIL_AGENTS + 2 }, (_, index) => agent(`b${index}`, { loopStatus: "failed" }));
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/",
      health: [health("acme", [...blocked, agent("rafa")]), health("dormant", [agent("ralph", dead)])],
      selectedLoops: [loop({ loopStatus: "failed" }), loop({})],
      onFloor: true,
      formatInstant,
    });
    const stopped = Object.fromEntries([...rail.live, ...rail.dormant].map((tile) => [tile.id, tile.stopped]));
    expect(stopped).toEqual({ acme: RAIL_AGENTS + 2, loggd: 1, dormant: 0, fresh: null });
  });

  it("wears a moon on an asleep project, says since when and why, and calls a working agent still finishing", () => {
    const since = "2026-10-28T14:02:00Z";
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/",
      health: [
        health("acme", [agent("ralph", { loopStatus: "running", stage: "iteration", lastEvent: "phase" }), agent("rafa")], {
          sleep: { since, why: "deploy freeze", until: null },
        }),
        health("dormant", [agent("ralph", dead)], { sleep: null }),
      ],
      selectedLoops: [loop({})],
      selectedSleep: { since, why: null },
      onFloor: false,
      formatInstant,
    });
    const tile = (id: string) => [...rail.live, ...rail.dormant].find((entry) => entry.id === id)!;
    expect(tile("acme")).toMatchObject({
      asleep: { since, why: "deploy freeze", until: null },
      lines: ["acme", "Asleep since 14:02 — deploy freeze", "1 still finishing · 1 idle", expect.any(String)],
    });
    expect(tile("loggd")).toMatchObject({ asleep: { since, why: null }, lines: ["loggd", "Asleep since 14:02", "1 still finishing"] });
    expect(tile("dormant").asleep).toBeNull();
    expect(tile("fresh").asleep).toBeNull();
  });

  it("says in a sleeping tile's tooltip when it wakes, in the page's zone", () => {
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/",
      health: [health("acme", [agent("rafa")], { sleep: { since: "2026-12-03T06:00:00Z", why: null, until: "2026-12-03T11:00:00.000Z" } })],
      selectedLoops: null,
      onFloor: false,
      formatInstant: () => "03:00",
      timeZone: "America/Santiago",
      now: new Date("2026-12-03T07:40:00.000Z"),
    });
    expect(rail.live.find((tile) => tile.id === "acme")!.lines).toContain("Asleep since 03:00 — wakes Thu 3 Dec, 08:00 · in 3 h 20 m");
  });

  it("drops the moon once the wake time has passed, before the next read says so", () => {
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/",
      health: [health("acme", [agent("rafa")], { sleep: { since: "2026-12-03T06:00:00Z", why: null, until: "2026-12-03T11:00:00.000Z" } })],
      selectedLoops: null,
      onFloor: false,
      formatInstant,
      timeZone: "America/Santiago",
      now: new Date("2026-12-03T11:00:00.000Z"),
    });
    const acme = rail.live.find((tile) => tile.id === "acme")!;
    expect(acme.asleep).toBeNull();
    expect(acme.lines.some((line) => line.startsWith("Asleep"))).toBe(false);
  });

  it("lights no project on the floor, and opens a project's agents from it", () => {
    const rail = railView({ projects, selected: "loggd", rest: "/factory", health: [], selectedLoops: [], onFloor: true, formatInstant });
    expect([...rail.live, ...rail.dormant].find((tile) => tile.id === "loggd")).toMatchObject({ active: false, href: "/p/loggd/" });
    // With nothing running it folds below the rule like any dormant project.
    expect(rail.dormant.map((tile) => tile.id)).toContain("loggd");
  });

  it("folds a folder that is not a Ralph project yet below the rule, and says so plainly", () => {
    const unread = {
      health: "unknown",
      loops: 0,
      problem: "roster contract drift: cannot read the project config at /home/me/fresh: …",
      problemKind: "not-set-up",
    } as const;
    const { agents: _agents, ...notSetUp } = health("fresh", [], unread);
    const rail = railView({ projects, selected: "loggd", rest: "/", health: [notSetUp], selectedLoops: [loop({})], onFloor: false, formatInstant });
    const tile = rail.dormant.find((entry) => entry.id === "fresh");
    expect(tile).toMatchObject({ tone: "neutral", lines: ["fresh", "Not a Ralph project yet: it has no .ralph/config.json"] });
  });

  it("says of a failed read why it counts no agents, and nothing of one still to come", () => {
    const failed = (project: string, problemKind: "not-set-up" | "missing") => {
      const { agents: _agents, ...view } = health(project, [], { health: "unknown", loops: 0, problem: "gone", problemKind });
      return view;
    };
    const rail = railView({
      projects,
      selected: "loggd",
      rest: "/",
      health: [failed("acme", "missing"), failed("fresh", "not-set-up")],
      selectedLoops: [loop({})],
      onFloor: true,
      formatInstant,
    });
    const unread = Object.fromEntries([...rail.live, ...rail.dormant].map((tile) => [tile.id, tile.unread]));
    expect(unread).toEqual({ acme: "Not read", fresh: "Not set up", loggd: null, dormant: null });
  });
});
