/** The Agents page's rows on a phone: their groups, their order and their words (#996). */
import { describe, expect, it } from "vitest";

import { LOOP_STATUSES } from "../contracts";
import type { CiCaseView, ControlView, DashboardLoop, LoopRetryView, LoopStatus, StopReason } from "../contracts";
import { agentRow, agentRows, firstWith, offSummary, shownFor } from "./agent-rows-model";

const BEAT = "2026-12-24T10:00:00Z";
const STOPPED = "2026-12-24T09:00:00Z";
const HELD = "2026-12-24T08:00:00Z";

/** Only the fields a row reads: a live coder between tickets. */
const agent = (over: Partial<DashboardLoop> = {}) =>
  ({
    loop: "rafa",
    role: "coder",
    present: true,
    loopStatus: "running",
    supervisor: "alive",
    stage: "gate",
    phase: null,
    issue: null,
    issueTitle: null,
    case: null,
    claims: [],
    stopReason: null,
    heartbeat: BEAT,
    lastEvent: null,
    ...over,
  }) as DashboardLoop;

const dead = (loopStatus: LoopStatus, over: Partial<DashboardLoop> = {}) => agent({ loopStatus, supervisor: "dead", stage: "stopped", ...over });
const stop = (over: Partial<StopReason> = {}): StopReason => ({ kind: "failed", why: "the gate exited 1", at: STOPPED, ...over });
const retry = (over: Partial<LoopRetryView> = {}): LoopRetryView => ({ attempt: 2, of: 5, cause: "gate", nextAt: "2026-12-24T11:00:00Z", spent: false, ...over });

const held = (kind: "pause" | "approval", pendingApprovals: ControlView["pendingApprovals"] = []) =>
  ({ hold: { kind, why: "the operator asked", since: HELD, gate: null }, pendingApprovals }) as unknown as ControlView;
const FREE = { hold: null, pendingApprovals: [] } as unknown as ControlView;

const row = (entry: DashboardLoop, control: ControlView | null = FREE, about: Parameters<typeof agentRow>[2] = {}) => agentRow(entry, control, about);
const rowsOf = (loops: DashboardLoop[], controls: Record<string, ControlView> = {}) => agentRows(loops, { controlOf: (loop) => controls[loop] ?? FREE });
const names = (rows: { entry: DashboardLoop }[]) => rows.map((each) => each.entry.loop);

describe("an agent's group", () => {
  const live: Record<LoopStatus, [string, string, string]> = {
    running: ["running", "Gate", "good"],
    idle: ["running", "Gate", "info"],
    completed: ["running", "Gate", "good"],
    blocked: ["needs", "Blocked", "warn"],
    stale: ["needs", "Stale", "warn"],
    orphaned: ["needs", "Orphaned", "bad"],
    failed: ["needs", "Failed", "bad"],
    interrupted: ["needs", "Interrupted", "warn"],
    unknown: ["needs", "Unknown", "neutral"],
  };
  const stopped = { ...live, running: ["off", "Running", "neutral"], idle: ["off", "Idle", "info"], completed: ["off", "Completed", "neutral"] };

  it.each(LOOP_STATUSES)("follows the status %s, live and not", (status) => {
    const said = (entry: DashboardLoop) => {
      const { group, state, tone } = row(entry);
      return [group, state, tone];
    };
    expect(said(agent({ loopStatus: status }))).toEqual(live[status]);
    expect(said(dead(status))).toEqual(stopped[status]);
  });

  it("is off with no checkout, whatever the status and the hold", () => {
    expect(row(agent({ present: false, loopStatus: "failed" }), held("approval"))).toMatchObject({
      group: "off", need: null, state: "No checkout", tone: "neutral", since: null, long: false,
    });
  });
});

describe("a held agent", () => {
  it("asks its question, or says why it is held, on up to two lines", () => {
    const asked = held("approval", [{ gate: "merge", question: "Merge #12?", since: HELD }]);
    expect(row(agent({ issue: 12 }), asked)).toMatchObject({
      group: "needs", need: "decision", state: "Decision", tone: "warn", since: HELD, line: "Merge #12?", long: true,
    });
    expect(row(agent(), held("approval")).line).toBe("the operator asked");
  });

  it("is paused though its status reads blocked, running or idle", () => {
    for (const loopStatus of ["blocked", "running", "idle"] as const) {
      expect(row(agent({ loopStatus, issue: 7 }), held("pause")), loopStatus).toMatchObject({
        need: "paused", state: "Paused", tone: "warn", since: HELD, line: "#7", long: false,
      });
    }
  });

  it("is paused by its stage only while no control view was read", () => {
    const paused = agent({ loopStatus: "blocked", stage: "paused" });
    expect(row(paused, null)).toMatchObject({ need: "paused", since: BEAT });
    expect(row(paused, FREE).need).toBe("blocked");
  });

  it("is neither once its supervisor is dead: the hold is a leftover", () => {
    expect(row(dead("failed"), held("approval"))).toMatchObject({ need: "failed", since: BEAT, long: false });
    expect(row(dead("blocked", { stage: "paused" }), null).need).toBe("blocked");
    expect(row(dead("completed"), held("pause")).group).toBe("off");
  });

  it("runs by its heartbeat when nobody can see its supervisor", () => {
    expect(row(agent({ supervisor: "unknown" })).group).toBe("running");
    expect(row(agent({ supervisor: "unknown", loopStatus: "completed" })).group).toBe("off");
  });
});

describe("what a row says", () => {
  it("names the phase of an iteration, for a role that has phases", () => {
    const at = { stage: "iteration", phase: "implement" } as const;
    expect(row(agent(at)).state).toBe("Implement 2/5");
    expect(row(agent({ ...at, role: "triager" })).state).toBe("Iteration");
    expect(row(agent({ ...at, phase: null })).state).toBe("Iteration");
    expect(row(agent({ ...at, stage: "gate" })).state).toBe("Gate");
    expect(row(agent({ stage: null })).state).toBe("Running");
  });

  it("says a failed agent is retrying only while a retry is planned", () => {
    const failed = (over: Partial<DashboardLoop>) => row(dead("failed", { stopReason: stop(), issue: 7, ...over })).line;
    expect(failed({ retry: retry() })).toBe("retrying, attempt 2 of 5");
    expect(failed({ retry: retry({ spent: true }) })).toBe("the gate exited 1");
    expect(failed({})).toBe("the gate exited 1");
    expect(failed({ stopReason: null })).toBe("#7");
  });

  it("gives a blocked agent's reason, and an interrupted one's ticket before its reason", () => {
    expect(row(dead("blocked", { issue: 7, stopReason: stop({ kind: "blocked", why: "waits on #3" }) })).line).toBe("waits on #3");
    const cut = { stopReason: stop({ kind: "interrupted", why: "Stop now" }) };
    expect(row(dead("interrupted", { ...cut, issue: 7, issueTitle: "Phone rows" })).line).toBe("#7 Phone rows");
    expect(row(dead("interrupted", cut)).line).toBe("Stop now");
  });

  it("leads with a doctor's case", () => {
    const kase = { state: "confirmed", kind: "flake", subject: "a.test.ts > flaps" } as CiCaseView;
    expect(row(agent({ role: "ci-doctor", case: kase, issue: 7 })).line).toContain("flake · a.test.ts > flaps");
  });

  it("says why there is no ticket: the role is off, the cap holds, or there is just none", () => {
    const cap = { max: 6, open: 6, pulls: 6, claims: 0 };
    expect(row(agent()).line).toBe("coder · no ticket");
    expect(row(agent(), FREE, { cap }).line).toBe("coder · takes no new ticket");
    expect(row(agent({ role: "triager" }), FREE, { cap }).line).toBe("triager · no ticket");
    expect(row(agent(), FREE, { cap, off: "coder is switched off" }).line).toBe("coder is switched off");
    expect(row(agent({ issue: 7 }), FREE, { cap, off: "coder is switched off" }).line).toBe("#7");
  });

  it("dates a need from its stop, else the heartbeat, else the last event", () => {
    expect(row(dead("failed", { stopReason: stop() })).since).toBe(STOPPED);
    expect(row(dead("orphaned", { stopReason: stop() })).since).toBe(BEAT);
    const lastEvent = { name: "gate", at: HELD };
    expect(row(dead("failed", { heartbeat: null, lastEvent })).since).toBe(HELD);
    expect(row(dead("stale", { heartbeat: null })).since).toBeNull();
    expect(row(agent()).since).toBeNull();
  });
});

describe("the page's order", () => {
  it("puts the needs by kind, a failure nobody retries before one that is retried", () => {
    const loops = [
      agent({ loop: "paused" }),
      ...(["unknown", "stale", "blocked", "interrupted", "orphaned"] as const).map((status) => dead(status, { loop: status })),
      dead("failed", { loop: "retrying", retry: retry() }),
      dead("failed", { loop: "spent", retry: retry({ spent: true }) }),
      dead("failed", { loop: "failed" }),
      agent({ loop: "decision" }),
    ];
    const { needs } = rowsOf(loops, { paused: held("pause"), decision: held("approval") });
    expect(names(needs)).toEqual(["decision", "spent", "failed", "retrying", "orphaned", "interrupted", "blocked", "stale", "unknown", "paused"]);
  });

  it("puts the oldest first within a kind, one with no time last, then the roster's order", () => {
    const at = (loop: string, heartbeat: string | null) => dead("stale", { loop, heartbeat });
    const loops = [at("none", null), at("new", BEAT), at("old", HELD), at("new-too", BEAT), at("none-too", null)];
    expect(names(rowsOf(loops).needs)).toEqual(["old", "new", "new-too", "none", "none-too"]);
  });

  it("puts running coders before the other roles, and keeps the roster's order for the rest", () => {
    const loops = [
      agent({ loop: "tria", role: "triager" }),
      agent({ loop: "rafa" }),
      dead("idle", { loop: "medi", role: "pr-medic" }),
      agent({ loop: "doc", role: "ci-doctor" }),
      agent({ loop: "remo" }),
      dead("completed", { loop: "rosa" }),
    ];
    const rows = rowsOf(loops);
    expect([names(rows.running), names(rows.off)]).toEqual([["rafa", "remo", "tria", "doc"], ["medi", "rosa"]]);
  });

  it("tells each role whether it is switched off", () => {
    const rows = agentRows([agent(), agent({ loop: "tria", role: "triager" })], {
      controlOf: () => null,
      offOf: (role) => (role === "triager" ? "triage is off" : null),
    });
    expect(rows.running.map((each) => each.line)).toEqual(["coder · no ticket", "triage is off"]);
  });
});

describe("a row whose command waits to be read", () => {
  const asked = held("approval", [{ gate: "merge", question: "Merge #12?", since: HELD }]);

  it("says so on line two, and changes nothing else", () => {
    expect(row(agent(), FREE, { waits: "Pause sent" })).toEqual({ ...row(agent()), line: "Pause sent" });
  });

  it("keeps the question of an agent that waits for a decision", () => {
    const plain = row(agent(), asked);
    expect(row(agent(), asked, { waits: "Restart sent" })).toEqual({ ...plain, line: "Restart sent · Merge #12?" });
    expect(row(agent(), asked, { waits: null })).toEqual(plain);
  });

  it("is asked for each agent by name, and keeps its place", () => {
    const loops = [agent({ loop: "rafa" }), agent({ loop: "remo" })];
    const { running } = agentRows(loops, { controlOf: () => FREE, waitsOf: (loop) => (loop === "remo" ? "Pause sent" : null) });
    expect(running.map((each) => [each.entry.loop, each.line])).toEqual([["rafa", "coder · no ticket"], ["remo", "Pause sent"]]);
  });
});

describe("the lists", () => {
  it("sums up the agents that are off", () => {
    const { off } = rowsOf([dead("completed"), dead("idle"), dead("completed"), agent({ present: false })]);
    expect(offSummary(off)).toBe("2 completed, 1 idle, 1 with no checkout");
    expect(offSummary([])).toBe("");
  });

  it("finds the first agent behind each of the summary's counts, by status and in page order", () => {
    const loops = [
      agent({ loop: "gone", present: false, loopStatus: "unknown" }),
      agent({ loop: "paused", loopStatus: "blocked" }),
      dead("orphaned", { loop: "orphan" }),
      dead("failed", { loop: "failed" }),
    ];
    const rows = rowsOf(loops, { paused: held("pause") });
    expect([firstWith(rows, "failing"), firstWith(rows, "attention"), firstWith(rows, "unknown")]).toEqual(["failed", "paused", "gone"]);
    expect(firstWith(rowsOf([agent()]), "failing")).toBeNull();
  });

  it("knows whether a cut list shows an agent", () => {
    const { running } = rowsOf(["a", "b", "c"].map((loop) => agent({ loop })));
    expect([shownFor(running, "b", 2), shownFor(running, "c", 2), shownFor(running, "gone", 9)]).toEqual([true, false, false]);
  });
});
