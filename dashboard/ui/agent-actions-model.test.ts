// @vitest-environment node
/** What an agent's row offers on a phone, and what it says while an answer waits (#997). */
import { describe, expect, it } from "vitest";

import type { ClaimView, ControlCommand, ControlView, DashboardLoop, StopReason } from "../contracts";
import { type MenuEntry, type MenuItem, type MenuRun, answerSettled, mainAction, menuOf, phoneMenu, stopOnItsWay, waitingLine } from "./agent-actions-model";
import { type Action, type Answer, controlsFor, initialControls } from "./control-model";

/** Only the fields the controls read; the rest of a loop does not reach them. */
const loop = (over: Partial<DashboardLoop> = {}) =>
  ({ loop: "ralph", role: "coder", present: true, supervisor: "alive", run: "run-1", stopReason: null, claims: [], ...over }) as DashboardLoop;
const view = (over: Partial<ControlView> = {}) => ({ hold: null, stop: null, gates: [], ...over }) as unknown as ControlView;

const AT = "2026-11-03T00:00:00Z";
const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ issue: 7, title: null, loop: "ralph", status: "active", claimedAt: null, expiresAt: null, run: "run-1", labeled: true, leased: true, ...over });
const ended = (kind: StopReason["kind"]): StopReason => ({ kind, why: "it ended", at: AT });
const interruptedStop = { kind: "interrupted", why: "stopped now", at: AT, iteration: 3, issue: 7 } as ControlView["stop"];
const held = (kind: "pause" | "approval") =>
  view({
    hold: { kind, why: "held", since: AT, gate: null, phase: "review", after: "implement" } as ControlView["hold"],
    gates: [{ phase: "review", since: AT, why: null }] as ControlView["gates"],
  });

const STATES: Record<string, [DashboardLoop, ControlView | null]> = {
  decision: [loop(), held("approval")],
  paused: [loop(), held("pause")],
  running: [loop(), view()],
  "running, no phases": [loop({ role: "triager" }), view()],
  "running, not read yet": [loop(), null],
  failed: [loop({ supervisor: "dead", stopReason: ended("failed"), claims: [claim({ issue: 9 })] }), view()],
  interrupted: [
    loop({ supervisor: "dead", stopReason: ended("interrupted"), claims: [claim({ issue: 7 }), claim({ issue: 8, status: "expired", run: "run-0" })] }),
    view({ stop: interruptedStop }),
  ],
  completed: [loop({ supervisor: "dead", stopReason: ended("completed") }), view()],
  "supervisor unknown": [loop({ supervisor: "unknown" }), view()],
  "no checkout": [loop({ present: false, supervisor: "dead" }), null],
};
const controls = (state: string) => controlsFor(...STATES[state]!);

/** An entry as one line: its label, `!` when red, and what is under it. */
const said = (entry: MenuEntry): unknown => {
  if (entry === "separator") return "---";
  if ("note" in entry) return `(${entry.note})`;
  const label = `${entry.label}${entry.red ? "!" : ""}`;
  return "items" in entry ? [label, entry.items.map(said)] : label;
};
const menu = (state: string) => menuOf(controls(state)).map(said);

const PAGE = ["---", "View details", "Models"];
const RESTART = ["---", "Right now…!", "---", "Restart with current lineup…"];
const STOP = ["Stop!", ["After this iteration…!", "After this phase…!", ...RESTART]];

describe("menuOf", () => {
  it("offers a held agent its decision, then the phase again, then the stops", () => {
    expect(menu("decision")).toEqual(["Continue", "Continue and stop asking before review", "Redo implement", "Stop loop!", STOP, ...PAGE]);
    expect(menu("paused")).toEqual(["Resume", "Redo implement", STOP, ...PAGE]);
  });

  it("offers a running agent a pause and a stop, by phase only when its role has phases", () => {
    expect(menu("running")).toEqual([["Pause", ["After this iteration", "After this phase"]], STOP, ...PAGE]);
    expect(menu("running, no phases")).toEqual(["Pause", ["Stop!", ["After this iteration…!", ...RESTART]], ...PAGE]);
  });

  it("says the controls are still to come while no view was read", () => {
    expect(menu("running, not read yet")).toEqual([STOP, "(Controls load with the next refresh)", ...PAGE]);
  });

  it("offers a stopped agent its way back, then its claims", () => {
    expect(menu("failed")).toEqual(["Retry & start", "Start without retry", "Give #9 back…", ...PAGE]);
    expect(menu("interrupted")).toEqual(["Pick up where it left off", "Give #7 back…", "Give #8 back…", ...PAGE]);
    expect(menu("completed")).toEqual(["Start", ...PAGE]);
    expect(menu("supervisor unknown")).toEqual(["Start", ...PAGE]);
  });

  it("leads to the page to create a missing checkout", () => {
    expect(menu("no checkout")).toEqual([...PAGE, "Create checkout on its page"]);
  });

  it("runs what each item says", () => {
    const runs = (state: string) => Object.fromEntries(leaves(menuOf(controls(state))).map((item) => [item.id, item.run]));
    expect(runs("decision")).toMatchObject({
      approve: { kind: "send", action: "approve" },
      "stop-asking": { kind: "stop-asking", phase: "review" },
      "retry-phase": { kind: "send", action: "retry-phase" },
      deny: { kind: "send", action: "deny" },
    });
    expect(runs("running")).toEqual({
      "pause-iteration": { kind: "send", action: "pause" },
      "pause-phase": { kind: "send", action: "pause", body: { scope: "phase" } },
      "stop-iteration": { kind: "confirm", confirm: { kind: "stop", scope: "iteration" } },
      "stop-phase": { kind: "confirm", confirm: { kind: "stop", scope: "phase" } },
      "stop-now": { kind: "confirm", confirm: { kind: "stop-now" } },
      restart: { kind: "confirm", confirm: { kind: "restart" } },
      page: { kind: "page" },
      models: { kind: "models" },
    });
    expect(runs("failed")).toMatchObject({ "retry-start": { kind: "retry-start" }, start: { kind: "send", action: "start" } });
    expect(runs("interrupted")).toMatchObject({
      "resume-work": { kind: "send", action: "resume-work" },
      "release-7": { kind: "confirm", confirm: { kind: "claim", action: "release", issue: 7 } },
      "abandon-8": { kind: "confirm", confirm: { kind: "claim", action: "abandon", issue: 8 } },
    });
  });
});

/** Written apart from the model's own flattening, which it checks. */
function leaves(entries: MenuEntry[]): MenuItem[] {
  const found: MenuItem[] = [];
  for (const entry of entries) {
    if (entry === "separator" || "note" in entry) continue;
    if ("items" in entry) found.push(...leaves(entry.items));
    else found.push(entry);
  }
  return found;
}

describe("phoneMenu", () => {
  it.each(Object.keys(STATES))("holds every item of the menu once, in its order: %s", (state) => {
    const all = leaves(menuOf(controls(state), { asks: true }));
    const ends = (item: MenuItem) => item.run.kind === "confirm";
    const { items, last } = phoneMenu(controls(state));
    expect(items.map((item) => item.run)).toEqual(all.filter((item) => !ends(item)).map((item) => item.run));
    expect(last.map((item) => item.run)).toEqual(all.filter(ends).map((item) => item.run));
    expect(new Set([...items, ...last].map((item) => item.id)).size).toBe(all.length);
  });

  it("names in full what a submenu named in part", () => {
    const { items, last } = phoneMenu(controls("running"));
    expect(items.map((item) => item.label)).toEqual(["Pause after this iteration", "Pause after this phase", "View details", "Models"]);
    expect(last.map((item) => item.label)).toEqual([
      "Stop after this iteration…",
      "Stop after this phase…",
      "Stop right now…",
      "Restart with current lineup…",
    ]);
    expect(phoneMenu(controls("decision")).last[0]?.label).toBe("Stop loop…");
  });
});

describe("Stop loop", () => {
  it("is sent at once from a card, and asks first where a phone does", () => {
    const deny = (asks: boolean) => leaves(menuOf(controls("decision"), { asks })).find((item) => item.id === "deny");
    expect(deny(false)).toMatchObject({ label: "Stop loop", run: { kind: "send", action: "deny" } });
    expect(deny(true)).toMatchObject({ label: "Stop loop…", run: { kind: "confirm", confirm: { kind: "deny" } } });
  });
});

describe("mainAction", () => {
  it.each<[string, string | null, MenuRun | null]>([
    ["decision", "Continue", { kind: "send", action: "approve" }],
    ["paused", "Resume", { kind: "send", action: "resume" }],
    ["failed", "Retry & start", { kind: "retry-start" }],
    ["interrupted", "Pick up where it left off", { kind: "send", action: "resume-work" }],
    ["completed", "Start", { kind: "send", action: "start" }],
    ["running", null, null],
    ["running, not read yet", null, null],
    ["supervisor unknown", null, null],
    ["no checkout", null, null],
  ])("%s: %s", (state, label, run) => {
    const main = mainAction(STATES[state]![0], controls(state));
    expect([main?.label ?? null, main?.run ?? null]).toEqual([label, run]);
  });
});

/** An answer by the two fields these rules read. */
const answer = (action: ControlCommand | "start" | "restart-to-apply" | "stop-now" | "resume-work", outcome: string) => ({ action, outcome }) as unknown as Answer;
const failure: Answer = { failed: { kind: "Failed", message: "HTTP 500", status: 500 } };

describe("waitingLine", () => {
  const pending = (action: Action) => waitingLine(initialControls({ pending: { action, body: {} } }));
  const last = (given: Answer) => waitingLine(initialControls({ last: given }));

  it("says nothing with nothing sent, or once the answer was seen", () => {
    expect(waitingLine(initialControls())).toBeNull();
    expect(waitingLine(initialControls({ last: answer("stop", "refused"), seen: true }))).toBeNull();
    expect(waitingLine(initialControls({ last: failure, seen: true }))).toBeNull();
  });

  it("names the command on its way, whatever was answered before it", () => {
    expect((["stop", "deny", "start", "restart", "stop-now", "resume-work"] as const).map(pending)).toEqual([
      "Stop sent", "Stop loop sent", "Start sent", "Restart sent", "Stop now sent", "Pick up sent",
    ]);
    expect(waitingLine(initialControls({ pending: { action: "pause", body: {} }, last: failure, seen: true }))).toBe("Pause sent");
  });

  it("asks for a tap on an answer that did what was asked", () => {
    for (const outcome of ["applied", "replayed", "deferred"]) expect(last(answer("stop", outcome)), outcome).toBe("Stop sent, tap for the answer");
    expect(last(answer("restart-to-apply", "started"))).toBe("Restart sent, tap for the answer");
    for (const outcome of ["started", "already-running"]) {
      expect(last(answer("start", outcome)), outcome).toBe("Start sent, tap for the answer");
      expect(last(answer("resume-work", outcome)), outcome).toBe("Pick up sent, tap for the answer");
    }
    expect(last(answer("stop-now", "interrupted"))).toBe("Stop now sent, tap for the answer");
  });

  it("says a command was not done, or did not get there", () => {
    for (const outcome of ["refused", "needs-reconfirmation", "not-for-this-loop"]) expect(last(answer("stop", outcome)), outcome).toBe("Stop not done, tap to see why");
    expect(last(answer("start", "failed"))).toBe("Start not done, tap to see why");
    expect(last(answer("restart-to-apply", "already-running"))).toBe("Restart not done, tap to see why");
    // Its start was never sent.
    for (const [outcome, recorded] of [["applied", false], ["deferred", false]] as const) {
      expect(last({ ...answer("retry", outcome), recorded } as Answer), outcome).toBe("Retry not done, tap to see why");
    }
    expect(last(answer("restart-to-apply", "halted"))).toBe("Restart not done, tap to see why");
    expect(last(answer("stop-now", "survived"))).toBe("Stop now not done, tap to see why");
    expect(last(failure)).toBe("Command failed, tap to see why");
  });
});

describe("answerSettled", () => {
  const alive = loop();
  const dead = loop({ supervisor: "dead" });
  const unknown = loop({ supervisor: "unknown" });
  const settles = (given: Answer | null, entry: DashboardLoop, status: ControlView | null = view()) => answerSettled(given, {}, entry, status);

  it("settles a start and a pick up once the agent is up", () => {
    for (const action of ["start", "resume-work"] as const) {
      for (const outcome of ["started", "already-running"]) {
        expect([alive, dead, unknown].map((entry) => settles(answer(action, outcome), entry)), `${action} ${outcome}`).toEqual([true, false, false]);
      }
      expect(settles(answer(action, "failed"), alive), action).toBe(false);
    }
  });

  it("settles a restart only once another run is up", () => {
    const restarted = { ...answer("restart-to-apply", "started"), stop: { run: "run-1" } } as unknown as Answer;
    expect([alive, loop({ run: "run-2" }), loop({ run: null })].map((entry) => settles(restarted, entry))).toEqual([false, true, false]);
    expect(settles({ ...restarted, outcome: "already-running" } as Answer, loop({ run: "run-2" }))).toBe(false);
  });

  it("settles a Stop now once the agent is gone and its record says so", () => {
    const stopped = (recorded: boolean) => ({ ...answer("stop-now", "interrupted"), recorded }) as Answer;
    expect([alive, dead, unknown].map((entry) => settles(stopped(true), entry))).toEqual([false, true, false]);
    expect(settles(stopped(false), dead)).toBe(false);
    expect(settles(answer("stop-now", "survived"), dead)).toBe(false);
  });

  it("settles a give back once the claim is gone", () => {
    const given = { ...answer("release", "applied"), issue: 7 } as Answer;
    expect([loop(), loop({ claims: [claim({ issue: 7 })] })].map((entry) => settles(given, entry))).toEqual([true, false]);
  });

  it("settles a deferred command once the view shows it was accepted", () => {
    expect([held("pause"), view(), null].map((status) => settles(answer("pause", "deferred"), alive, status))).toEqual([true, false, false]);
  });

  it("leaves an applied command to settledBy, and a failure and no answer alone", () => {
    for (const given of [answer("pause", "applied"), failure, null]) expect(settles(given, alive, held("pause"))).toBe(false);
  });
});

describe("stopOnItsWay", () => {
  it("is true from the stop's answer until the loop confirms it", () => {
    const at = (confirmation: string) => view({ stop: { kind: "blocked", confirmation } as ControlView["stop"] });
    expect([at("pending"), at("unreachable"), at("confirmed"), view(), null].map((status) => stopOnItsWay(answer("stop", "applied"), status))).toEqual([true, true, false, false, false]);
    expect(stopOnItsWay(answer("pause", "applied"), at("pending"))).toBe(false);
  });
});
