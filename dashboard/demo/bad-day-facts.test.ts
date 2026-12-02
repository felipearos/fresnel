/**
 * The demo's bad-day project (#103), `legacy-portal`, read the way the
 * dashboard reads it: `aggregateDashboard` over its snapshot,
 * `projectControlView` over its control reads, `foldCiHealth` over its
 * ci-doctor store and `historyView` over a loop's raw history — never the
 * replay's internals. Pins the bad day as the operator finds it, and what a
 * pause then a Stop now on remy leave behind.
 */
import { describe, expect, it } from "vitest";
import { aggregateDashboard } from "../aggregate";
import { foldCiHealth } from "../ci-health-fold";
import { projectControlView } from "../control-view";
import { historyView } from "../records";
import { MAIN_RED_SINCE, type DemoCommand } from "./bad-day";
import { badDayFacts } from "./bad-day-facts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const SEED = 1;

function shown(elapsed: number, commands: readonly DemoCommand[] = []) {
  const result = badDayFacts(SEED, elapsed, commands, NOW);
  const { snapshot, controls } = result.facts;
  const dashboard = aggregateDashboard(snapshot, { nowMs: NOW });
  const loop = (name: string) => dashboard.loops.find((entry) => entry.loop === name)!;
  const control = (name: string) =>
    projectControlView(name, snapshot.loops.find((entry) => entry.identity === name) ?? null, controls[name]!, { nowMs: NOW });
  return { ...result, dashboard, loop, control };
}

const command = (at: number, action: DemoCommand["action"], key: string): DemoCommand => ({
  at,
  loop: "remy",
  action,
  key,
  issue: null,
  scope: null,
  phase: null,
  why: null,
  stopKind: null,
});

describe("legacy-portal's raw facts", () => {
  it("reads as the bad day at elapsed 0: rex held, rosa down on an expired claim, remy working beside a stale lease", () => {
    const { facts, dashboard, loop } = shown(0);
    expect(facts.project.id).toBe("legacy-portal");
    expect(dashboard.loops.map((entry) => [entry.loop, entry.role])).toEqual([
      ["rex", "coder"],
      ["rosa", "coder"],
      ["remy", "coder"],
    ]);

    expect(loop("rex")).toMatchObject({ supervisor: "alive", stage: "paused" });

    const rosa = loop("rosa");
    expect(rosa.supervisor).toBe("dead");
    expect(rosa.stopReason?.kind).toBe("failed");
    const rosaRun = facts.snapshot.loops.find((entry) => entry.identity === "rosa")!.state!.run;
    expect(rosa.claims).toEqual([expect.objectContaining({ issue: 302, status: "expired", run: rosaRun })]);

    const remy = loop("remy");
    expect(remy).toMatchObject({ supervisor: "alive", loopStatus: "running" });
    expect(remy.claims).toContainEqual(expect.objectContaining({ issue: 303, status: "expired", run: "run-remy-00", labeled: true }));
  });

  it("gives rex a held control view with the gate's question, and rosa a stopped one", () => {
    const { control } = shown(0);
    const rex = control("rex");
    expect(rex.status).toBe("held");
    expect(rex.hold).toMatchObject({ kind: "approval", gate: "finish" });
    expect(rex.pendingApprovals).toEqual([expect.objectContaining({ gate: "finish", question: expect.stringContaining("#301") })]);
    expect(control("rosa").status).toBe("stopped");
  });

  it("folds the ci-doctor's store as main red since the regression", () => {
    const { facts } = shown(30 * MINUTE);
    const ci = foldCiHealth(facts.ciStore, 3, NOW);
    expect(ci.main.state).toBe("red");
    expect(Date.parse(ci.main.since!)).toBe(NOW - 30 * MINUTE + MAIN_RED_SINCE);
  });

  it("records a pause and a Stop now on remy, each with its outcome, and leaves remy interrupted", () => {
    const commands = [command(1 * MINUTE, "pause", "k-pause"), command(2 * MINUTE, "stop-now", "k-stop")];
    const { history, loop, control } = shown(3 * MINUTE, commands);

    const view = historyView("remy", history.remy!, new Date(NOW).toISOString());
    expect(view.problems).toEqual([]);
    expect(view.entries).toHaveLength(2);
    expect(view.entries).toContainEqual(expect.objectContaining({ source: "command", id: "k-pause", action: "pause", outcome: "applied" }));
    expect(view.entries).toContainEqual(
      expect.objectContaining({ source: "signal", id: "k-stop", action: "stop-now", outcome: "interrupted", signals: ["SIGTERM"] }),
    );

    const remy = loop("remy");
    expect(remy.supervisor).toBe("dead");
    expect(remy.stopReason?.kind).toBe("interrupted");
    const stop = control("remy").stop;
    expect(stop?.kind).toBe("interrupted");
    expect(stop?.issue).toBeGreaterThan(0);
  });
});
