// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ActorView, CheckoutReport, ClaimView, ControlView, DashboardLoop, LoopRetryView, PresenceView, RunnerFailureProjection } from "../contracts";
import { leftBehind, loopNotices, nowView, retryWords, shownStatus, type LoopNotice } from "./loop-notices-model";

const AT = "2026-12-20T10:00:00Z";
const LATER = "2026-12-20T11:00:00Z";

const presence = (over: Partial<PresenceView> = {}) =>
  ({
    status: "running",
    supervisor: "alive",
    failureReason: null,
    step: { stage: "executor", action: "running tests" },
    phase: { index: 2, total: 5, label: "implement" },
    warning: null,
    ...over,
  }) as PresenceView;

/** Only the fields the notices and the reading use; a live coder with nothing to say. */
const loop = (over: Partial<DashboardLoop> = {}) =>
  ({
    loop: "ralph",
    role: "coder",
    present: true,
    loopStatus: "running",
    supervisor: "alive",
    run: "run-1",
    issue: null,
    stopReason: null,
    stateProblem: null,
    presence: presence(),
    presenceProblem: null,
    heartbeat: AT,
    lastEvent: null,
    claims: [],
    actors: [],
    runnerFailure: { state: "none", reason: null, current: false },
    ...over,
  }) as DashboardLoop;

const view = (over: Partial<ControlView> = {}) =>
  ({
    channel: { state: "ok", why: null, since: null, retryAt: null },
    hold: null,
    stop: null,
    pendingApprovals: [],
    gates: [],
    deferrals: [],
    givenUp: [],
    ...over,
  }) as ControlView;

const hold = (over: Partial<NonNullable<ControlView["hold"]>> = {}): ControlView["hold"] => ({ kind: "pause", why: "lunch", since: AT, gate: null, ...over });
const stop = (over: Partial<NonNullable<ControlView["stop"]>> = {}): ControlView["stop"] => ({
  kind: "interrupted",
  why: "stopped by the operator",
  at: AT,
  confirmation: "confirmed",
  iteration: 11,
  issue: 4109,
  ...over,
});
const channel = (over: Partial<ControlView["channel"]>): ControlView["channel"] => ({ state: "ok", why: null, since: null, retryAt: null, ...over });
const claim = (issue: number, over: Partial<ClaimView> = {}) => ({ issue, status: "expired", run: "run-0", ...over }) as ClaimView;
const stopReason = (kind: "failed" | "interrupted" | "blocked" | "completed", why = `${kind} because`) => ({ kind, why, at: AT });
const retry = (over: Partial<LoopRetryView> = {}): LoopRetryView => ({ attempt: 2, of: 5, cause: "a runner error", nextAt: LATER, spent: false, ...over });
const runnerFailure = (current: boolean) =>
  ({ state: "failed", current, reason: { at: AT, kind: "timeout", stage: "executor", iteration: 3, visibility: "live", summary: "the runner timed out" } }) as RunnerFailureProjection;

const notices = (entry: DashboardLoop, status: ControlView | null = view(), staleLineup = false) => loopNotices({ entry, status, staleLineup });
const kinds = (list: LoopNotice[]) => list.map(({ kind }) => kind);

const RETRY_HINT = "Retry & start clears the failure and runs the loop again. Start without retry starts it over the recorded failure.";
const PICK_UP_HINT =
  "Picking up starts the loop again in this worktree, on the same branch and claim; it never resets to the base branch. Giving the ticket back frees it for any loop and keeps the branch and its commits.";

const givenUp = [{ key: "k1", command: "stop", at: AT, attempts: 4, remedy: "Send it again." }];
const deferrals = [{ key: "k2", command: "pause", since: AT, attempts: 3 }];

describe("loopNotices", () => {
  it.each([
    ["with its control view", view()],
    ["with no control view", null],
  ])("says nothing of a loop with nothing to say, %s", (_name, status) => {
    expect(notices(loop(), status)).toEqual([]);
  });

  // No one loop can hold every kind (it has a checkout or not, one hold, one
  // stop reason), so these overlap until every kind stands beside its neighbours.
  it.each<[string, DashboardLoop, ControlView, string[]]>([
    [
      "waiting, over a stop that a runner failure stands beside",
      loop({
        stopReason: stopReason("interrupted"),
        runnerFailure: runnerFailure(true),
        stateProblem: "unreadable",
        presence: null,
        claims: [claim(4110)],
        retry: retry(),
      }),
      view({ hold: hold({ kind: "approval" }), channel: channel({ state: "unreachable" }), givenUp, deferrals, stop: stop({ kind: "blocked", confirmation: "pending" }) }),
      ["waiting", "interrupted", "control-unreadable", "given-up", "state-record", "agents-unknown", "stop-pending", "deferred", "old-lineup", "stuck", "retrying", "earlier-failure"],
    ],
    [
      "failed, on a record that also says interrupted",
      loop({ supervisor: "dead", stopReason: stopReason("failed"), runnerFailure: runnerFailure(true), retry: retry(), stateProblem: "unreadable" }),
      view({ stop: stop() }),
      ["failed", "interrupted", "state-record", "old-lineup"],
    ],
    [
      "paused, on a degraded channel",
      loop({ stopReason: stopReason("interrupted"), claims: [claim(4110)], retry: retry(), runnerFailure: runnerFailure(false) }),
      view({ hold: hold(), channel: channel({ state: "degraded" }), givenUp, deferrals }),
      ["interrupted", "paused", "channel-degraded", "given-up", "deferred", "old-lineup", "stuck", "retrying", "earlier-failure"],
    ],
    [
      "no checkout",
      loop({ present: false, presence: null, stopReason: stopReason("blocked"), stateProblem: "missing", retry: retry(), runnerFailure: runnerFailure(false) }),
      view({ hold: hold(), channel: channel({ state: "degraded" }), givenUp }),
      ["paused", "no-checkout", "given-up", "state-record", "old-lineup", "retrying", "earlier-failure", "ended"],
    ],
  ])("keeps the order: %s", (_name, entry, status, expected) => {
    expect(kinds(notices(entry, status, true))).toEqual(expected);
  });

  it.each<[string, DashboardLoop, ControlView | null, Partial<LoopNotice>]>([
    [
      "an approval, by its question",
      loop(),
      view({ hold: hold({ kind: "approval", phase: "finish", after: "verify", gate: "finish" }), pendingApprovals: [{ gate: "finish", question: "Merge it?", since: AT }] }),
      {
        id: "waiting",
        kind: "waiting",
        tone: "warn",
        title: "ralph is waiting for you",
        at: AT,
        reason: "Merge it?",
        facts: ["before finish", "finish gate"],
        hint: "Stop loop ends this run as blocked. Redo runs verify again in a fresh session, then goes on to finish.",
      },
    ],
    [
      "an approval with no question",
      loop(),
      view({ hold: hold({ kind: "approval", why: "asked before it goes on" }) }),
      { kind: "waiting", reason: "asked before it goes on", facts: [], hint: "Stop loop ends this run as blocked." },
    ],
    ["a pause", loop(), view({ hold: hold() }), { id: "paused", kind: "paused", tone: "warn", title: "Paused", at: AT, reason: "lunch", facts: [], hint: null }],
    [
      "a pause before a phase",
      loop(),
      view({ hold: hold({ phase: "review", after: "implement" }) }),
      { title: "Paused before review", facts: [], hint: "Redo runs implement again in a fresh session, then goes on to review." },
    ],
    [
      "a failure that can be retried",
      loop({ supervisor: "dead", issue: 4109, stopReason: stopReason("failed") }),
      view(),
      { id: "failed", kind: "failed", tone: "bad", title: "Failed", at: AT, reason: "failed because", facts: ["#4109"], hint: RETRY_HINT },
    ],
    ["a failure that cannot be retried", loop({ supervisor: "unknown", stopReason: stopReason("failed") }), view(), { title: "Failed", facts: [], hint: null }],
    [
      "a runner failure alone",
      loop({ runnerFailure: runnerFailure(true) }),
      view(),
      { id: "failed", kind: "failed", tone: "bad", title: "Runner failure", at: AT, reason: "the runner timed out", facts: ["timeout", "executor", "iteration 3"], hint: null },
    ],
    [
      "an interruption mid-ticket",
      loop({ supervisor: "dead" }),
      view({ stop: stop() }),
      {
        id: "interrupted",
        kind: "interrupted",
        tone: "warn",
        title: "ralph was stopped mid-ticket",
        at: AT,
        reason: "stopped by the operator",
        facts: ["iteration 11", "#4109 claimed"],
        hint: PICK_UP_HINT,
      },
    ],
    [
      "an interruption mid-iteration, from the loop's record alone",
      loop({ supervisor: "dead", stopReason: stopReason("interrupted") }),
      null,
      { title: "ralph was stopped mid-iteration", at: AT, reason: "interrupted because", facts: [], hint: PICK_UP_HINT },
    ],
    ["an interruption nothing can pick up yet", loop({ supervisor: "unknown", stopReason: stopReason("interrupted") }), view(), { kind: "interrupted", hint: null }],
    [
      "no checkout",
      loop({ present: false, presence: null }),
      view({ channel: channel({ state: "unreachable" }) }),
      {
        kind: "no-checkout",
        tone: "neutral",
        title: "No checkout is attributed to this loop",
        reason: "It is on the roster, but no registered worktree carries its record or name. Nothing about it is known.",
      },
    ],
    [
      "an unreadable control record",
      loop(),
      view({ channel: channel({ state: "unreachable" }) }),
      { kind: "control-unreadable", tone: "warn", title: "Control record unreadable", reason: "The loop's control record could not be read, so holds and stops are unknown." },
    ],
    ["an unreadable control record that says why", loop(), view({ channel: channel({ state: "unreachable", why: "bad JSON" }) }), { reason: "bad JSON" }],
    [
      "a degraded channel",
      loop(),
      view({ channel: channel({ state: "degraded", why: "the inbox is locked", since: AT, retryAt: LATER }) }),
      {
        kind: "channel-degraded",
        tone: "warn",
        title: "Control channel degraded",
        at: AT,
        reason: "the inbox is locked",
        facts: [],
        hint: "Commands sent now are deferred until the channel recovers.",
      },
    ],
    ["a command given up", loop(), view({ givenUp }), { id: "given-up-k1", kind: "given-up", tone: "bad", title: "stop given up after 4 attempts", at: AT, reason: "Send it again." }],
    [
      "a state record problem",
      loop({ stateProblem: "unreadable" }),
      view(),
      { kind: "state-record", tone: "warn", title: "State record unreadable", reason: "Status is derived from live presence only until the loop writes a readable record." },
    ],
    [
      "agents of an unattributed worktree",
      loop({ presence: null, presenceProblem: "unattributed" }),
      view(),
      {
        kind: "agents-unknown",
        tone: "warn",
        title: "Agents unknown",
        reason: "The observer read this worktree but did not attribute it to this loop, so its agents are not shown.",
      },
    ],
    [
      "agents of an unreadable worktree",
      loop({ presence: null, presenceProblem: "unavailable" }),
      view(),
      { kind: "agents-unknown", reason: "The observer could not read this worktree, so only the durable record is shown." },
    ],
    [
      "a pending stop",
      loop(),
      view({ stop: stop({ kind: "completed", confirmation: "pending" }) }),
      { kind: "stop-pending", tone: "info", title: "Stop pending", at: AT, reason: "stopped by the operator", facts: ["completed stop"], hint: "The loop stops at its next iteration boundary." },
    ],
    [
      "an unreachable stop",
      loop(),
      view({ stop: stop({ kind: "blocked", confirmation: "unreachable" }) }),
      { kind: "stop-pending", tone: "warn", title: "Stop unreachable", facts: ["blocked stop"], hint: "The supervisor could not be reached to confirm it." },
    ],
    [
      "a deferred command",
      loop(),
      view({ deferrals }),
      { id: "deferred-k2", kind: "deferred", tone: "info", title: "pause deferred", at: AT, reason: "Waiting for the loop to accept it.", facts: ["attempt 3"] },
    ],
    [
      "stuck tickets",
      loop({ claims: [claim(4110), claim(4112), claim(4113, { status: "active" })] }),
      view(),
      { kind: "stuck", tone: "neutral", title: "Tickets stuck on this loop", reason: "#4110, #4112", hint: "Giving a ticket back frees it for any loop. The branch and its commits are kept." },
    ],
    ["a retry", loop({ retry: retry() }), view(), { kind: "retrying", tone: "warn", title: "Retrying", reason: "for a runner error", facts: [], hint: null }],
    [
      "a spent retry",
      loop({ retry: retry({ attempt: 5, nextAt: null, spent: true }) }),
      view(),
      { kind: "retrying", title: "Retries spent", reason: "for a runner error" },
    ],
    [
      "a runner failure the loop got past",
      loop({ runnerFailure: runnerFailure(false) }),
      view(),
      { kind: "earlier-failure", tone: "neutral", title: "Earlier runner failure", at: AT, reason: "the runner timed out", hint: "The loop carried on past it." },
    ],
    ["a blocked end", loop({ supervisor: "dead", stopReason: stopReason("blocked") }), view(), { kind: "ended", tone: "warn", title: "Blocked", at: AT, reason: "blocked because" }],
    ["a completed end", loop({ supervisor: "dead", stopReason: stopReason("completed") }), view(), { kind: "ended", tone: "neutral", title: "Completed", reason: "completed because" }],
  ])("tells %s, and nothing else", (_name, entry, status, expected) => {
    const list = notices(entry, status);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject(expected);
  });

  it("tells a run on the previous lineup", () => {
    expect(notices(loop(), view(), true)).toEqual([
      {
        id: "old-lineup",
        kind: "old-lineup",
        tone: "info",
        title: "Running with the previous lineup",
        at: null,
        reason: "The saved lineup changed the orchestrator; this run started before that.",
        facts: [],
        hint: "The orchestrator reads the lineup only when the loop starts.",
      },
    ]);
  });

  it.each([
    ["with a stop reason", loop({ supervisor: "dead", stopReason: stopReason("failed"), retry: retry(), runnerFailure: runnerFailure(true) }), "Failed"],
    ["with a stop reason over an earlier runner failure", loop({ supervisor: "dead", stopReason: stopReason("failed"), retry: retry(), runnerFailure: runnerFailure(false) }), "Failed"],
    ["with the runner's record alone", loop({ retry: retry(), runnerFailure: runnerFailure(true) }), "Runner failure"],
  ])("tells one failure once, %s", (_name, entry, title) => {
    expect(notices(entry).map((item) => item.title)).toEqual([title]);
  });

  it.each(["dead", "unknown"] as const)("does not wait on a hold a %s supervisor left behind", (supervisor) => {
    expect(notices(loop({ supervisor }), view({ hold: hold() }))).toEqual([]);
    expect(notices(loop({ supervisor }), view({ hold: hold({ kind: "approval" }) }))).toEqual([]);
  });

  it("leaves an interrupted ticket out of the other stuck ones", () => {
    const entry = loop({ supervisor: "dead", claims: [claim(4109, { run: "run-1", status: "active" }), claim(4110)] });
    expect(notices(entry, view({ stop: stop() }))).toMatchObject([
      { kind: "interrupted" },
      { kind: "stuck", title: "Other tickets stuck on this loop", reason: "#4110" },
    ]);
  });

  it("gives each command its own id", () => {
    const two = [...deferrals, { ...deferrals[0]!, key: "k3" }];
    expect(notices(loop(), view({ deferrals: two })).map(({ id }) => id)).toEqual(["deferred-k2", "deferred-k3"]);
  });
});

describe("shownStatus", () => {
  it.each([
    ["running", "pause", "paused"],
    ["idle", "pause", "paused"],
    ["running", "approval", "waiting"],
    ["idle", "approval", "waiting"],
    ["blocked", "pause", "blocked"],
    ["running", null, "running"],
  ] as const)("%s, held by %s: %s", (loopStatus, kind, expected) => {
    expect(shownStatus(loop({ loopStatus }), view({ hold: kind === null ? null : hold({ kind }) }))).toBe(expected);
  });

  it("is the observer's word before the control view is read", () => {
    expect(shownStatus(loop({ loopStatus: "running" }), null)).toBe("running");
  });
});

describe("retryWords", () => {
  it.each([
    [retry(), "Retrying, attempt 2 of 5, next at 14:20"],
    [retry({ attempt: 5, nextAt: null, spent: true }), "Retries spent after attempt 5 of 5. Press Start once the cause is fixed."],
    [retry({ nextAt: null }), "Retries spent after attempt 2 of 5. Press Start once the cause is fixed."],
  ])("%j", (value, expected) => {
    expect(retryWords(value, (iso) => (iso === LATER ? "14:20" : iso))).toBe(expected);
  });
});

describe("leftBehind", () => {
  const report = (changes: number, unpushed: number | null, readable = true) =>
    ({
      readable,
      dirty: changes > 0,
      changes: Array.from({ length: changes }, (_, n) => ` M file-${n}`),
      unpushed: unpushed === null ? null : Array.from({ length: unpushed }, (_, n) => `abc${n} work`),
    }) as CheckoutReport;

  it.each([
    [null, "Reading the worktree…"],
    [{ failed: "no such folder" }, "The worktree could not be read: no such folder"],
    [report(4, 2), "4 uncommitted changes, 2 unpushed commits"],
    [report(1, 1), "1 uncommitted change, 1 unpushed commit"],
    [report(3, 0), "3 uncommitted changes"],
    [report(0, 2), "2 unpushed commits"],
    [report(0, 0), "Nothing uncommitted or unpushed"],
    [report(0, 2, false), "Uncommitted changes unknown, 2 unpushed commits"],
    [report(0, 0, false), "Uncommitted changes unknown"],
    [report(1, null), "1 uncommitted change, unpushed commits unknown"],
    [report(0, null), "Unpushed commits unknown"],
    [report(0, null, false), "Uncommitted changes unknown, unpushed commits unknown"],
  ])("%j", (recovery, expected) => {
    expect(leftBehind(recovery)).toBe(expected);
  });
});

describe("nowView", () => {
  const actor = (over: Partial<ActorView>) => ({ stage: "executor", state: "running", startedAt: AT, activityAt: null, lastAction: null, ...over }) as ActorView;

  it("names the last event of a loop that stopped with nothing else seen", () => {
    const stopped = { presence: presence({ status: "blocked", step: null }), lastEvent: { name: "loop.stopped", at: LATER } };
    expect(nowView(loop(stopped), true)).toMatchObject({ label: "Last seen", at: LATER, action: "loop.stopped" });
    for (const status of ["running", "idle"] as const) {
      expect(nowView(loop({ ...stopped, presence: presence({ status, step: null }) }), true)?.action).toBe("Waiting for activity");
    }
  });

  it("is nothing without presence", () => {
    expect(nowView(loop({ presence: null }), true)).toBeNull();
  });

  it("reads a live loop", () => {
    expect(nowView(loop({ presence: presence({ warning: "rate limited, retrying" }), lastEvent: { name: "claimed", at: LATER } }), true)).toEqual({
      label: "Now",
      at: AT,
      title: "Implement, phase 2 of 5",
      phase: { index: 2, total: 5 },
      action: "executor: running tests",
      warning: "rate limited, retrying",
    });
  });

  it.each([
    ["a completed loop, at its last event", presence({ status: "completed" }), { name: "stopped", at: LATER }, LATER],
    ["a dead supervisor, at its last event", presence({ supervisor: "dead" }), { name: "stopped", at: LATER }, LATER],
    ["a loop with no event, at its heartbeat", presence({ supervisor: "dead" }), null, AT],
  ])("last saw %s", (_name, seen, lastEvent, at) => {
    expect(nowView(loop({ presence: seen, lastEvent }), true)).toMatchObject({ label: "Last seen", at });
  });

  it.each([
    ["before the first phase", true, 0, "Implement"],
    ["for a role with no phases", false, 1, null],
  ])("draws no phase %s", (_name, showPhase, index, title) => {
    const entry = loop({ presence: presence({ phase: { index, total: 5, label: "implement" } }) });
    expect(nowView(entry, showPhase)).toMatchObject({ title, phase: null });
  });

  it.each<[string, Partial<PresenceView>, ActorView[], string]>([
    [
      "the actor's action when the step repeats the phase",
      { step: { stage: "executor", action: "Implement" } },
      [actor({ lastAction: "editing app.ts" }), actor({ stage: "orchestrator", lastAction: "waiting", activityAt: LATER })],
      "executor: editing app.ts",
    ],
    ["the step when its actor has said nothing", { step: { stage: "executor", action: "implement" } }, [actor({})], "executor: implement"],
    ["the step over an actor when it says more", {}, [actor({ lastAction: "editing app.ts" })], "executor: running tests"],
    [
      "the newest actor with an action when there is no step",
      { step: null },
      [
        actor({ stage: "mapper", lastAction: "mapping", startedAt: LATER }),
        actor({ lastAction: "editing app.ts", activityAt: "2026-12-20T10:30:00Z" }),
        actor({ stage: "orchestrator", activityAt: "2026-12-20T12:00:00Z" }),
      ],
      "mapper: mapping",
    ],
    ["that it waits when nothing was said", { step: null }, [actor({})], "Waiting for activity"],
    ["never the failure", { step: null, failureReason: "it broke" }, [], "Waiting for activity"],
  ])("says %s", (_name, over, actors, action) => {
    expect(nowView(loop({ presence: presence(over), actors }), true)?.action).toBe(action);
  });
});
