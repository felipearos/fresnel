// @vitest-environment node
/** What the action bar of a loop's page and its Controls sheet hold on a phone (#1010). */
import { describe, expect, it } from "vitest";

import type { ClaimView, ControlView, DashboardLoop, StopReason } from "../contracts";
import { type MenuItem, phoneMenu } from "./agent-actions-model";
import { type Answer, controlsFor } from "./control-model";
import { type LoopSheet, loopAnswer, loopBar, loopSheet } from "./loop-bar-model";

/** Only the fields the controls read; the rest of a loop does not reach them. */
const loop = (over: Partial<DashboardLoop> = {}) =>
  ({ loop: "ralph", role: "coder", present: true, supervisor: "alive", run: "run-1", stopReason: null, claims: [], ...over }) as DashboardLoop;
const view = (over: Partial<ControlView> = {}) => ({ hold: null, stop: null, gates: [], ...over }) as unknown as ControlView;

const AT = "2026-11-03T00:00:00Z";
const claim = (over: Partial<ClaimView>): ClaimView =>
  ({ issue: 7, title: null, loop: "ralph", status: "active", claimedAt: null, expiresAt: null, run: "run-1", labeled: true, leased: true, ...over });
const ended = (kind: StopReason["kind"]): StopReason => ({ kind, why: "it ended", at: AT });
const interruptedStop = { kind: "interrupted", why: "stopped now", at: AT, iteration: 3, issue: 7 } as ControlView["stop"];
const held = (kind: "pause" | "approval", { after = null, armed = false }: { after?: "implement" | null; armed?: boolean } = {}) =>
  view({
    hold: { kind, why: "held", since: AT, gate: null, phase: "review", after } as ControlView["hold"],
    gates: (armed ? [{ phase: "review", since: AT, why: null }] : []) as ControlView["gates"],
  });

const STATES = {
  running: [loop(), view()],
  "running, no phases": [loop({ role: "triager" }), view()],
  unread: [loop(), null],
  "waiting, gate armed": [loop(), held("approval", { after: "implement", armed: true })],
  "waiting, no gate": [loop(), held("approval")],
  "paused, with a redo": [loop(), held("pause", { after: "implement" })],
  paused: [loop(), held("pause")],
  failed: [loop({ supervisor: "dead", stopReason: ended("failed"), claims: [claim({ issue: 9 })] }), view()],
  interrupted: [
    loop({ supervisor: "dead", stopReason: ended("interrupted"), claims: [claim({ issue: 7 }), claim({ issue: 8, status: "expired", run: "run-0" })] }),
    view({ stop: interruptedStop }),
  ],
  stopped: [loop({ supervisor: "dead", stopReason: ended("completed") }), view()],
  "supervisor unknown": [loop({ supervisor: "unknown" }), view()],
  "no checkout": [loop({ present: false, supervisor: "dead" }), null],
  "no checkout, live": [loop({ present: false }), null],
} satisfies Record<string, [DashboardLoop, ControlView | null]>;
type State = keyof typeof STATES;
const NAMES = Object.keys(STATES) as State[];

const at = (state: State) => {
  const [entry, status] = STATES[state] as [DashboardLoop, ControlView | null];
  const controls = controlsFor(entry, status);
  return { menu: phoneMenu(controls), bar: loopBar(entry, controls), sheet: loopSheet(entry, controls) };
};

const rowsOf = ({ pause, hold, giveBack, restart, stop }: LoopSheet): MenuItem[] => [...pause, ...hold, ...giveBack, ...(restart === null ? [] : [restart]), ...stop];

describe("loopBar", () => {
  it.each<[State, string | null, boolean, string | null]>([
    ["running", "Pause", false, null],
    ["running, no phases", "Pause", false, null],
    ["unread", "Pause", true, null],
    ["waiting, gate armed", "Continue", false, "Stop loop…"],
    ["waiting, no gate", "Continue", false, "Stop loop…"],
    ["paused, with a redo", "Resume", false, null],
    ["paused", "Resume", false, null],
    ["failed", "Retry & start", false, null],
    ["interrupted", "Pick up where it left off", false, null],
    ["stopped", "Start", false, null],
    ["supervisor unknown", null, false, null],
    ["no checkout", null, false, null],
    ["no checkout, live", null, false, null],
  ])("%s: %s", (state, main, reading, deny) => {
    const { bar } = at(state);
    expect([bar.main?.label ?? null, bar.reading, bar.deny?.label ?? null]).toEqual([main, reading, deny]);
  });

  it("sends a pause with no scope, whatever the role", () => {
    for (const state of ["running", "running, no phases", "unread"] as const) {
      expect(at(state).bar.main?.run, state).toEqual({ kind: "send", action: "pause" });
    }
  });

  it("continues at once, and asks before it stops the loop", () => {
    const { main, deny } = at("waiting, gate armed").bar;
    expect(main).toMatchObject({ id: "approve", run: { kind: "send", action: "approve" } });
    expect(deny?.run).toEqual({ kind: "confirm", confirm: { kind: "deny" } });
  });
});

describe("loopSheet", () => {
  const NOTHING = { pause: [], hold: [], giveBack: [], restart: null, stop: [] };
  const LIVE = {
    ...NOTHING,
    restart: "Restart with current lineup…",
    stop: ["After this iteration…", "After this phase…", "Right now (cut it short)…"],
  };

  it.each<[State, Record<keyof LoopSheet, string[] | string | null>]>([
    ["running", { ...LIVE, pause: ["Pause after this iteration", "Pause after this phase"] }],
    ["running, no phases", { ...LIVE, pause: ["Pause"], stop: ["After this iteration…", "Right now (cut it short)…"] }],
    ["unread", LIVE],
    ["waiting, gate armed", { ...LIVE, hold: ["Redo implement", "Continue and stop asking before review"] }],
    ["waiting, no gate", LIVE],
    ["paused, with a redo", { ...LIVE, hold: ["Redo implement"] }],
    ["paused", LIVE],
    ["failed", { ...NOTHING, hold: ["Start without retry"], giveBack: ["Give #9 back…"] }],
    ["interrupted", { ...NOTHING, giveBack: ["Give #7 back…", "Give #8 back…"] }],
    ["stopped", NOTHING],
    ["supervisor unknown", { ...NOTHING, hold: ["Start"] }],
    ["no checkout", NOTHING],
  ])("%s", (state, rows) => {
    const { pause, hold, giveBack, restart, stop } = at(state).sheet;
    const labels = (items: MenuItem[]) => items.map((item) => item.label);
    expect({ pause: labels(pause), hold: labels(hold), giveBack: labels(giveBack), restart: restart?.label ?? null, stop: labels(stop) }).toEqual(rows);
  });

  it.each(NAMES)("loses nothing of the menu, and has no row twice: %s", (state) => {
    const { menu, bar, sheet } = at(state);
    const offered = [...menu.items, ...menu.last].filter(({ run }) => run.kind !== "page" && run.kind !== "models").map((item) => item.id);
    // The bar's Pause is the menu's pause after this iteration, where the role has phases.
    const inMenu = (id: string) => (id === "pause" && offered.includes("pause-iteration") ? "pause-iteration" : id);
    // Drawn off, the main action offers nothing yet, and the menu does not have it either.
    const inBar = [bar.reading ? null : bar.main, bar.deny].flatMap((item) => (item === null ? [] : [inMenu(item.id)]));
    const rows = rowsOf(sheet).map((item) => item.id);
    expect(new Set([...inBar, ...rows])).toEqual(new Set(offered));
    expect(new Set(rows).size).toBe(rows.length);
  });

  it("leaves the bar's buttons out, but for the pause", () => {
    for (const state of NAMES) {
      const { bar, sheet } = at(state);
      const rows = rowsOf(sheet).map((item) => item.id);
      for (const item of [bar.main, bar.deny]) {
        if (item !== null && item.id !== "pause") expect(rows, state).not.toContain(item.id);
      }
    }
  });
});

describe("loopAnswer", () => {
  const answer = (action: string, outcome: string, recorded = false) => ({ action, outcome, recorded, issue: null }) as unknown as Answer;

  it.each<[string, boolean, string, string]>([
    ["applied", true, "good", "Will pause after this phase"],
    ["applied", false, "info", "Pausing after this phase…"],
    ["replayed", false, "neutral", "Pause: already done"],
    ["deferred", false, "info", "Pause: waiting for the loop to accept it"],
    ["needs-reconfirmation", false, "warn", "The loop restarted since this page loaded"],
    ["refused", false, "bad", "Pause refused"],
    ["not-for-this-loop", false, "bad", "Pause went to the wrong loop"],
  ])("%s, recorded %s: %s", (outcome, recorded, tone, title) => {
    expect(loopAnswer(answer("pause", outcome, recorded), { scope: "phase" })).toEqual({ tone, title });
  });

  it.each<[string, string]>([["confirmed", "good"], ["pending", "info"], ["unreachable", "warn"]])("has the tone of a stop's confirmation, %s", (confirmation, tone) => {
    const stop = { ...(answer("stop", "applied", true) as object), stop: { confirmation } } as unknown as Answer;
    expect(loopAnswer(stop, null)?.tone).toBe(tone);
  });

  it("warns that a loop was not started when its retry is not on record yet", () => {
    const waits = { tone: "warn", title: "Not started: the retry is not recorded yet" };
    expect(loopAnswer(answer("retry", "applied"), null)).toEqual(waits);
    expect(loopAnswer(answer("retry", "deferred"), null)).toEqual(waits);
    expect(loopAnswer(answer("retry", "applied", true), null)).toEqual({ tone: "good", title: "Retry recorded" });
  });

  it("says a command did not get there", () => {
    expect(loopAnswer({ failed: { kind: "Failed", message: "HTTP 500", status: 500 } }, null)).toEqual({ tone: "bad", title: "The command could not be sent" });
  });

  it("leaves the four with words of their own to the page, and no answer alone", () => {
    for (const [action, outcome] of [["start", "started"], ["restart-to-apply", "halted"], ["stop-now", "interrupted"], ["resume-work", "failed"]] as const) {
      expect(loopAnswer(answer(action, outcome), null), action).toBeNull();
    }
    expect(loopAnswer(null, null)).toBeNull();
  });
});
