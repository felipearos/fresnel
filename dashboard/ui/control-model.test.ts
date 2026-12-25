// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  CONTROL_COMMANDS,
  type CheckoutReport,
  type ClaimView,
  type ControlCommand,
  type ControlResult,
  type ControlView,
  type DashboardLoop,
} from "../contracts";
import {
  type Action,
  type Confirm,
  type ControlsEvent,
  type ControlsState,
  INITIAL_CONTROLS,
  chainContinues,
  controlsFor,
  controlsReducer,
  headlineOf,
  initialControls,
  reissueOf,
  requestFor,
  scoped,
  settledBy,
} from "./control-model";

/** Only the fields the controls read; the rest of a loop does not reach them. */
const loop = (over: Partial<DashboardLoop> = {}) =>
  ({ loop: "ralph", role: "coder", present: true, supervisor: "alive", run: "run-1", stopReason: null, claims: [], ...over }) as DashboardLoop;

/** Only the fields the controls read off the control view. */
const view = (over: Partial<ControlView> = {}) => ({ hold: null, stop: null, ...over }) as ControlView;

const claim = (over: Partial<ClaimView> = {}): ClaimView => ({
  issue: 7,
  title: null,
  loop: "ralph",
  status: "active",
  claimedAt: null,
  expiresAt: null,
  run: "run-1",
  labeled: true,
  leased: true,
  ...over,
});

const hold = (over: Partial<NonNullable<ControlView["hold"]>> = {}): ControlView["hold"] => ({
  kind: "pause",
  why: "paused",
  since: "2026-11-03T00:00:00Z",
  gate: null,
  ...over,
});

const interruptedStop = (issue: number | null): ControlView["stop"] =>
  ({ kind: "interrupted", why: "stopped now", at: "2026-11-03T00:00:00Z", iteration: 3, issue }) as ControlView["stop"];

describe("controlsFor", () => {
  it("offers a live, unheld loop pause, stop and restart, and nothing else", () => {
    const c = controlsFor(loop(), view());
    expect(c).toMatchObject({
      live: true,
      gone: false,
      hold: null,
      stopped: null,
      phases: true,
      stopAsking: null,
      interrupted: false,
      ticket: null,
      canStart: false,
      canPause: true,
      canResume: false,
      canDecide: false,
      retryable: null,
      canStop: true,
      canRestart: true,
      canRetry: false,
      releasable: [],
      abandonable: [],
      recoverable: [],
      unavailable: false,
      nothingApplies: false,
    });
  });

  it("is unavailable, with no pause, while a live loop's control view is unread", () => {
    const c = controlsFor(loop(), null);
    expect(c.unavailable).toBe(true);
    expect(c.canPause).toBe(false);
    expect(c.canStop).toBe(true);
    expect(controlsFor(loop({ supervisor: "dead" }), null).unavailable).toBe(false);
  });

  it("offers resume on a pause hold and a decision on an approval hold", () => {
    const paused = controlsFor(loop(), view({ hold: hold() }));
    expect([paused.canResume, paused.canDecide, paused.canPause]).toEqual([true, false, false]);
    const gated = controlsFor(loop(), view({ hold: hold({ kind: "approval", gate: "merge" }) }));
    expect([gated.canResume, gated.canDecide, gated.canPause]).toEqual([false, true, false]);
  });

  it("retries the phase just finished when held at a phase boundary", () => {
    const held = view({ hold: hold({ phase: "review", after: "implement" }) });
    expect(controlsFor(loop(), held).retryable).toBe("implement");
    // Not held at a phase boundary: nothing to retry.
    expect(controlsFor(loop(), view({ hold: hold() })).retryable).toBeNull();
    expect(controlsFor(loop({ supervisor: "dead" }), held).retryable).toBeNull();
  });

  it("offers no phase retry for a phase-less role", () => {
    const held = view({ hold: hold({ phase: "review", after: "implement" }) });
    const c = controlsFor(loop({ role: "triager" }), held);
    expect(c.phases).toBe(false);
    expect(c.retryable).toBeNull();
  });

  it("offers to stop asking only at a decision held before a phase whose gate is still armed", () => {
    const gate = { phase: "review" as const, since: "2026-11-03T00:00:00Z", why: null };
    const atGate = hold({ kind: "approval", gate: "review", phase: "review", after: "implement" });
    expect(controlsFor(loop(), view({ hold: atGate, gates: [gate] })).stopAsking).toBe("review");
    // Disarmed since: nothing to stop.
    expect(controlsFor(loop(), view({ hold: atGate, gates: [] })).stopAsking).toBeNull();
    // A pause is not a decision.
    expect(controlsFor(loop(), view({ hold: hold({ phase: "review" }), gates: [gate] })).stopAsking).toBeNull();
    // A decision not at a phase boundary.
    expect(controlsFor(loop(), view({ hold: hold({ kind: "approval", gate: "merge" }), gates: [gate] })).stopAsking).toBeNull();
  });

  it("starts a present loop with no live supervisor", () => {
    expect(controlsFor(loop({ supervisor: "dead" }), view()).canStart).toBe(true);
    expect(controlsFor(loop({ supervisor: "unknown" }), null).canStart).toBe(true);
  });

  it("retries only a failed stop of a gone supervisor", () => {
    const failed = { kind: "failed", why: "boom" } as DashboardLoop["stopReason"];
    expect(controlsFor(loop({ supervisor: "dead", stopReason: failed }), view()).canRetry).toBe(true);
    expect(controlsFor(loop({ supervisor: "unknown", stopReason: failed }), view()).canRetry).toBe(false);
    const completed = { kind: "completed", why: "done" } as DashboardLoop["stopReason"];
    expect(controlsFor(loop({ supervisor: "dead", stopReason: completed }), view()).canRetry).toBe(false);
  });

  it("reads an interruption from the control view's stop, with its ticket", () => {
    const c = controlsFor(loop({ supervisor: "dead" }), view({ stop: interruptedStop(42) }));
    expect(c.interrupted).toBe(true);
    expect(c.ticket).toBe(42);
    expect(c.stopped).toMatchObject({ kind: "interrupted", issue: 42 });
    // Resume work and Release replace a plain Start.
    expect(c.canStart).toBe(false);
    expect(c.nothingApplies).toBe(false);
  });

  it("reads an interruption from the loop's stop reason, with no ticket", () => {
    const stopReason = { kind: "interrupted", why: "stopped now" } as DashboardLoop["stopReason"];
    const c = controlsFor(loop({ supervisor: "dead", stopReason }), view());
    expect(c.interrupted).toBe(true);
    expect(c.ticket).toBeNull();
    expect(c.stopped).toBeNull();
  });

  it("is not interrupted while the supervisor is live", () => {
    expect(controlsFor(loop(), view({ stop: interruptedStop(42) })).interrupted).toBe(false);
  });

  it("releases the run's own claims, live or lapsed, but not the interrupted ticket from recoverable", () => {
    const own = claim({ issue: 42, status: "active" });
    const lapsed = claim({ issue: 43, status: "expired" });
    const other = claim({ issue: 44, status: "active", run: "run-0" });
    const c = controlsFor(loop({ supervisor: "dead", claims: [own, lapsed, other] }), view({ stop: interruptedStop(42) }));
    expect(c.releasable).toEqual([own, lapsed]);
    // The run's own expired claim is released, never abandoned.
    expect(c.abandonable).toEqual([]);
    // The interrupted ticket is offered beside Resume work instead.
    expect(c.recoverable).toEqual([{ claim: lapsed, action: "release" }]);
  });

  it("releases nothing while the supervisor is not known to be gone, or the run is unknown", () => {
    const claims = [claim()];
    expect(controlsFor(loop({ claims }), view()).releasable).toEqual([]);
    expect(controlsFor(loop({ supervisor: "dead", run: null, claims }), view()).releasable).toEqual([]);
  });

  it("abandons another run's expired claim, but not a live one", () => {
    const expired = claim({ issue: 50, status: "expired", run: "run-0" });
    const active = claim({ issue: 51, status: "active", run: "run-0" });
    const c = controlsFor(loop({ claims: [expired, active] }), view());
    expect(c.abandonable).toEqual([expired]);
    expect(c.recoverable).toEqual([{ claim: expired, action: "abandon" }]);
  });

  it("abandons nothing while the supervisor is unknown", () => {
    const expired = claim({ issue: 50, status: "expired", run: "run-0" });
    const c = controlsFor(loop({ supervisor: "unknown", claims: [expired] }), null);
    expect(c.abandonable).toEqual([]);
    expect(c.recoverable).toEqual([]);
  });

  it("offers a loop with no checkout no start and nothing to release or abandon", () => {
    const claims = [claim({ status: "expired" }), claim({ issue: 8, status: "expired", run: "run-0" })];
    const c = controlsFor(loop({ present: false, supervisor: "dead", claims }), null);
    expect(c.canStart).toBe(false);
    expect(c.releasable).toEqual([]);
    expect(c.abandonable).toEqual([]);
    expect(c.interrupted).toBe(false);
    expect(c.nothingApplies).toBe(true);
  });

  it("says nothing applies only when no control and no recovery is offered", () => {
    // An unknown supervisor with no checkout: no start, no recovery, no live control.
    expect(controlsFor(loop({ present: false, supervisor: "unknown" }), null).nothingApplies).toBe(true);
    // A live loop can always be stopped.
    expect(controlsFor(loop(), null).nothingApplies).toBe(false);
    // A present loop with no supervisor can be started.
    expect(controlsFor(loop({ supervisor: "dead" }), view()).nothingApplies).toBe(false);
  });

  it("offers stop and restart together, and only on a live loop", () => {
    for (const supervisor of ["alive", "dead", "unknown"] as const) {
      const c = controlsFor(loop({ supervisor }), view());
      expect(c.canStop).toBe(supervisor === "alive");
      expect(c.canRestart).toBe(c.canStop);
    }
  });

  it("offers the gates only with the view read, a checkout and phases", () => {
    expect(controlsFor(loop(), view()).canGate).toBe(true);
    expect(controlsFor(loop({ supervisor: "dead" }), view()).canGate).toBe(true);
    expect(controlsFor(loop(), null).canGate).toBe(false);
    expect(controlsFor(loop({ present: false }), view()).canGate).toBe(false);
    expect(controlsFor(loop({ role: "triager" }), view()).canGate).toBe(false);
  });

  it("sends a loop with no checkout to create one, and re-issues only with a checkout", () => {
    const missing = controlsFor(loop({ present: false }), view());
    expect(missing.canCreateCheckout).toBe(true);
    expect(missing.canReissue).toBe(false);
    const present = controlsFor(loop(), view());
    expect(present.canCreateCheckout).toBe(false);
    expect(present.canReissue).toBe(true);
  });
});

describe("scoped", () => {
  it("sends nothing for the iteration and the phase scope for a phase", () => {
    expect(scoped("iteration")).toEqual({});
    expect(scoped("phase")).toEqual({ scope: "phase" });
  });
});

describe("requestFor", () => {
  const withRun = loop({ run: "run-9" });
  const noRun = loop({ run: null });
  const body = { confirm: true };

  it("posts start with the loop alone", () => {
    expect(requestFor(withRun, "start", body)).toEqual(["/api/start", { loop: "ralph" }]);
    expect(requestFor(noRun, "start", body)).toEqual(["/api/start", { loop: "ralph" }]);
  });

  it("posts resume work with the loop alone", () => {
    expect(requestFor(withRun, "resume-work", body)).toEqual(["/api/resume-work", { loop: "ralph" }]);
    expect(requestFor(noRun, "resume-work", body)).toEqual(["/api/resume-work", { loop: "ralph" }]);
  });

  it("posts restart and stop now with the run, when known, and the body", () => {
    expect(requestFor(withRun, "restart", body)).toEqual(["/api/restart", { loop: "ralph", run: "run-9", confirm: true }]);
    expect(requestFor(noRun, "restart", body)).toEqual(["/api/restart", { loop: "ralph", confirm: true }]);
    expect(requestFor(withRun, "stop-now", body)).toEqual(["/api/stop-now", { loop: "ralph", run: "run-9", confirm: true }]);
    expect(requestFor(noRun, "stop-now", body)).toEqual(["/api/stop-now", { loop: "ralph", confirm: true }]);
  });

  it.each(CONTROL_COMMANDS.map((command) => [command]))("posts %s to the control channel, naming the run when known", (command) => {
    const action: Action = command;
    expect(requestFor(withRun, action, body)).toEqual(["/api/control", { loop: "ralph", action: command, run: "run-9", confirm: true }]);
    expect(requestFor(noRun, action, body)).toEqual(["/api/control", { loop: "ralph", action: command, confirm: true }]);
  });
});

/** A command's recorded answer; only the fields the reducer reads matter. */
const result = (action: ControlCommand, issue: number | null = null): ControlResult => ({
  loop: "ralph",
  action,
  key: "key-1",
  run: "run-1",
  issue,
  outcome: "applied",
  recorded: true,
  why: "done",
  at: "2026-11-03T00:00:00Z",
  stop: null,
}) as ControlResult;

/** Only the shape matters to the reducer: it stores the report as read. */
const report = { dirty: false } as unknown as CheckoutReport;

const run = (state: ControlsState, ...events: ControlsEvent[]) => events.reduce(controlsReducer, state);

describe("controlsReducer", () => {
  const stop: Confirm = { kind: "stop", scope: "phase" };

  it("opens a confirmation with no reason and the worktree to be read again", () => {
    const next = run(initialControls({ why: "old", checkout: report }), { type: "open-confirm", confirm: stop });
    expect(next).toMatchObject({ confirm: stop, why: "", checkout: null });
  });

  it("opening another confirmation replaces the first", () => {
    const next = run(INITIAL_CONTROLS, { type: "open-confirm", confirm: stop }, { type: "open-confirm", confirm: { kind: "stop-now" } });
    expect(next.confirm).toEqual({ kind: "stop-now" });
  });

  it("closes the confirmation", () => {
    expect(run(initialControls({ confirm: stop }), { type: "close-confirm" }).confirm).toBeNull();
  });

  it("keeps the reason as typed", () => {
    expect(run(INITIAL_CONTROLS, { type: "edit-why", text: "runaway" }).why).toBe("runaway");
  });

  it("closes the confirmation and clears the reason when a command is sent", () => {
    const next = run(initialControls({ confirm: stop, why: "runaway" }), { type: "send", action: "stop", body: { scope: "phase" } });
    expect(next).toMatchObject({ pending: { action: "stop", body: { scope: "phase" } }, confirm: null, why: "" });
  });

  it("ends a send on its answer, a failure, and marks it queued in between, keeping the body it was sent with", () => {
    const sending = run(INITIAL_CONTROLS, { type: "send", action: "pause", body: { scope: "phase" } }, { type: "queued" });
    expect(sending).toMatchObject({ pending: { action: "pause" }, queued: true });
    const answer = result("pause");
    expect(run(sending, { type: "answer", answer })).toMatchObject({ last: answer, lastBody: { scope: "phase" }, pending: null, queued: false });
    const error = { kind: "Failed", message: "HTTP 500", status: 500 } as const;
    expect(run(sending, { type: "failed", error })).toMatchObject({ last: { failed: error }, pending: null, queued: false });
  });

  it("ends a cancelled send with nothing shown, keeping the answer before it (#336)", () => {
    const before = result("resume");
    const sending = run(initialControls({ last: before, lastBody: { scope: "iteration" } }), { type: "send", action: "pause", body: { scope: "phase" } }, { type: "queued" });
    expect(run(sending, { type: "cancelled" })).toMatchObject({ last: before, lastBody: { scope: "iteration" }, pending: null, queued: false });
  });

  it("has an answer or a failure unseen until the operator sees it", () => {
    const sending = run(INITIAL_CONTROLS, { type: "seen" }, { type: "send", action: "pause", body: {} });
    const answered = run(sending, { type: "answer", answer: result("pause") });
    const failed = run(sending, { type: "failed", error: { kind: "Failed", message: "HTTP 500", status: 500 } });
    expect([sending.seen, answered.seen, failed.seen]).toEqual([true, false, false]);
    const seen = run(answered, { type: "seen" });
    expect(seen).toEqual({ ...answered, seen: true });
    expect(run(seen, { type: "seen" })).toBe(seen);
  });

  it("confirms Stop loop like the others, and sends a re-issued one at once", () => {
    expect(run(initialControls({ why: "old" }), { type: "open-confirm", confirm: { kind: "deny" } })).toMatchObject({ confirm: { kind: "deny" }, why: "" });
    expect(reissueOf(result("deny"), {})).toEqual({ kind: "send", action: "deny", body: {} });
  });

  it("dismisses the last answer", () => {
    expect(run(initialControls({ last: result("pause") }), { type: "dismiss" }).last).toBeNull();
  });

  it("reads the confirmation's checkout and the recovery report", () => {
    expect(run(INITIAL_CONTROLS, { type: "checkout-read", report }).checkout).toBe(report);
    expect(run(INITIAL_CONTROLS, { type: "checkout-failed", message: "gone" }).checkout).toEqual({ failed: "gone" });
    expect(run(INITIAL_CONTROLS, { type: "recovery-read", report }).recovery).toBe(report);
    expect(run(INITIAL_CONTROLS, { type: "recovery-failed", message: "gone" }).recovery).toEqual({ failed: "gone" });
    expect(run(initialControls({ recovery: report }), { type: "recovery-reading" }).recovery).toBeNull();
  });

  it("reopens a re-issued stop's confirmation at the scope it was sent with, without sending", () => {
    const next = run(initialControls({ last: result("stop"), lastBody: { scope: "phase", confirm: true } }), { type: "reissue" });
    expect(next).toMatchObject({ last: null, confirm: { kind: "stop", scope: "phase" }, pending: null });
    expect(reissueOf(result("stop"), null)).toEqual({ kind: "confirm", confirm: { kind: "stop", scope: "iteration" } });
  });

  it("reopens a re-issued give-back for its ticket, as the action it was sent as", () => {
    for (const action of ["abandon", "release"] as const) {
      const next = run(initialControls({ last: result(action, 9) }), { type: "reissue" });
      expect(next).toMatchObject({ last: null, confirm: { kind: "claim", action, issue: 9 }, pending: null });
    }
  });

  it("leaves a plain command, or a claim with no ticket, for the renderer to send again with its body", () => {
    expect(reissueOf(result("pause"), { scope: "phase", run: "run-0", reconfirm: true })).toEqual({ kind: "send", action: "pause", body: { scope: "phase" } });
    expect(reissueOf(result("arm-gate"), { phase: "review" })).toEqual({ kind: "send", action: "arm-gate", body: { phase: "review" } });
    expect(reissueOf(result("release", null))).toEqual({ kind: "send", action: "release", body: {} });
    const next = run(initialControls({ last: result("pause") }), { type: "reissue" });
    expect(next).toEqual(INITIAL_CONTROLS);
  });

  it("has nothing to re-issue for a failure or an answer that shows no re-issue", () => {
    expect(reissueOf(null)).toBeNull();
    expect(reissueOf({ failed: { kind: "Failed", message: "HTTP 500", status: 500 } })).toBeNull();
    expect(reissueOf({ action: "start" } as never)).toBeNull();
    expect(reissueOf({ action: "stop-now" } as never)).toBeNull();
  });

  it("seeds over the defaults", () => {
    expect(initialControls()).toEqual(INITIAL_CONTROLS);
    expect(INITIAL_CONTROLS).toMatchObject({ confirm: null, why: "", pending: null, last: null, lastBody: null, queued: false });
    expect(initialControls({ confirm: stop })).toEqual({ ...INITIAL_CONTROLS, confirm: stop });
  });
});

describe("chainContinues", () => {
  it("goes on only after an applied or replayed command", () => {
    expect(chainContinues(result("retry"))).toBe(true);
    expect(chainContinues({ ...result("retry"), outcome: "replayed" })).toBe(true);
    for (const outcome of ["deferred", "refused", "needs-reconfirmation", "not-for-this-loop"] as const) {
      expect(chainContinues({ ...result("retry"), outcome }), outcome).toBe(false);
    }
  });

  it("waits for the loop's own record when asked to", () => {
    const queued = { ...result("retry"), recorded: false };
    expect(chainContinues(queued)).toBe(true);
    expect(chainContinues(queued, { recorded: true })).toBe(false);
    expect(chainContinues(result("retry"), { recorded: true })).toBe(true);
    expect(chainContinues({ ...queued, outcome: "replayed" }, { recorded: true })).toBe(true);
    expect(headlineOf(queued, {}).hint).toBe("Start was not sent: start the loop once the retry is recorded.");
  });

  it("stops after a failure to send", () => {
    expect(chainContinues({ failed: { kind: "Failed", message: "HTTP 500", status: 500 } })).toBe(false);
  });
});

describe("headlineOf", () => {
  it("says what is happening while the loop has not read it back, and what will happen once it has", () => {
    const sent = { ...result("pause"), recorded: false };
    expect(headlineOf(sent, { scope: "phase" })).toEqual({ title: "Pausing after this phase…", hint: "The loop picks it up at its next check." });
    expect(headlineOf(result("pause"), {})).toEqual({ title: "Will pause after this iteration", hint: null });
    expect(headlineOf(result("stop"), { scope: "phase" }).title).toBe("Will stop after this phase");
  });

  it("names the phase of a gate and the ticket given back", () => {
    expect(headlineOf(result("arm-gate"), { phase: "review" }).title).toBe("Asks before review");
    expect(headlineOf(result("disarm-gate"), { phase: "verify" }).title).toBe("No longer asks before verify");
    expect(headlineOf(result("release", 12), { issue: 12 }).title).toBe("Gave #12 back");
    expect(headlineOf(result("abandon", 13), null).title).toBe("Gave #13 back");
  });

  it("says a retry runs at the next start", () => {
    expect(headlineOf(result("retry"), {}).hint).toBe("It runs the next time the loop starts.");
  });

  it("explains a command aimed at a replaced run without naming runs", () => {
    const stale = { ...result("pause"), outcome: "needs-reconfirmation" as const };
    expect(headlineOf(stale, {})).toEqual({
      title: "The loop restarted since this page loaded",
      hint: "Pause was not sent: a new run holds the loop now.",
    });
  });

  it("calls a refused or misdirected command by its button's name", () => {
    expect(headlineOf({ ...result("approve"), outcome: "refused" }, null).title).toBe("Continue refused");
    expect(headlineOf({ ...result("deny"), outcome: "not-for-this-loop" }, null).title).toBe("Stop loop went to the wrong loop");
    expect(headlineOf({ ...result("resume"), outcome: "deferred" }, null).title).toBe("Resume: waiting for the loop to accept it");
    expect(headlineOf({ ...result("retry-phase"), outcome: "replayed" }, null).title).toBe("Redo: already done");
  });
});

describe("settledBy", () => {
  const gate = (phase: "review" | "verify") => ({ phase, since: "2026-11-03T00:00:00Z", why: null });
  const gates = (status: ControlView) => ({ ...status, gates: status.gates ?? [] }) as ControlView;

  it("settles a pause once the loop is paused, and a resume or decision once the hold is gone", () => {
    expect(settledBy(result("pause"), {}, gates(view({ hold: hold() })))).toBe(true);
    expect(settledBy(result("pause"), {}, gates(view()))).toBe(false);
    for (const action of ["resume", "approve", "deny", "retry-phase"] as const) {
      expect(settledBy(result(action), {}, gates(view())), action).toBe(true);
      expect(settledBy(result(action), {}, gates(view({ hold: hold() }))), action).toBe(false);
    }
  });

  it("settles a gate once its pill shows it", () => {
    expect(settledBy(result("arm-gate"), { phase: "review" }, view({ gates: [gate("review")] }))).toBe(true);
    expect(settledBy(result("arm-gate"), { phase: "review" }, view({ gates: [gate("verify")] }))).toBe(false);
    expect(settledBy(result("disarm-gate"), { phase: "review" }, view({ gates: [gate("verify")] }))).toBe(true);
  });

  it("never settles an answer from a run the control view no longer shows", () => {
    const replaced = (over: Partial<ControlView>) => ({ ...gates(view(over)), run: "run-2" }) as ControlView;
    expect(settledBy(result("pause"), {}, replaced({ hold: hold() }))).toBe(false);
    expect(settledBy(result("pause"), {}, { ...gates(view({ hold: hold() })), run: "run-1" } as ControlView)).toBe(true);
  });

  it("never settles anything but an applied channel command", () => {
    expect(settledBy({ ...result("pause"), outcome: "refused" }, {}, gates(view({ hold: hold() })))).toBe(false);
    expect(settledBy(result("stop"), {}, gates(view()))).toBe(false);
    // A stop gives way to the control view's own pending-stop notice.
    expect(settledBy(result("stop"), {}, gates(view({ stop: interruptedStop(null) })))).toBe(true);
    expect(settledBy(result("pause"), {}, null)).toBe(false);
    expect(settledBy(null, null, gates(view()))).toBe(false);
    expect(settledBy({ action: "start", outcome: "started" } as never, null, gates(view()))).toBe(false);
  });
});
