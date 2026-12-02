/**
 * The demo's loop controls (#103) driven as the operator page drives them:
 * JSON POSTed to the control routes of `legacy-portal`, the result read back
 * through the same GET views the page polls. The clock is injected and moved
 * by hand — never slept on — and the visitor's storage is an in-memory store,
 * so a second router over it is a reload.
 */
import { describe, expect, it } from "vitest";
import type {
  ControlResult,
  ControlView,
  ControlsView,
  Dashboard,
  DashboardLoop,
  FrontierRead,
  HistoryView,
  ProjectsHealthView,
  ProjectsView,
  RestartResult,
  ResumeWorkResult,
  StartResult,
  StopNowResult,
} from "../contracts";
import { CONTROLS_ELSEWHERE, createDemoRouter, DEMO_MAX_COMMANDS, DEMO_RESET_PATH, type DemoStore } from "./router";

const BASE = "http://demo.local";
const P = "/api/p/legacy-portal";
/** A fixed real instant the demo's clock starts from. */
const T0 = Date.UTC(2027, 0, 15, 8, 0, 0);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/** Real ms per simulated hour at the default speed (ten simulated ms per real ms). */
const SIM_HOUR = 6 * MINUTE;

type Router = (request: Request) => Promise<Response>;

/** The visitor's storage, in memory. */
function memoryStore(initial: string | null = null): DemoStore & { value: string | null } {
  const store = {
    value: initial,
    load: () => store.value,
    save: (value: string) => {
      store.value = value;
    },
    clear: () => {
      store.value = null;
    },
  };
  return store;
}

/** A clock the test moves. */
function clock(start = T0): { now: () => number; set: (ms: number) => void; step: (ms: number) => void } {
  let at = start;
  return { now: () => at, set: (ms) => (at = ms), step: (ms) => (at += ms) };
}

const get = async <T>(router: Router, path: string): Promise<T> => {
  const response = await router(new Request(`${BASE}${path}`));
  expect(response.status, `${path}: ${await response.clone().text()}`).toBe(200);
  return (await response.json()) as T;
};

/** POST a JSON body as the page does; the status and the parsed answer. */
const post = async <T>(router: Router, path: string, body: unknown): Promise<{ status: number; body: T }> => {
  const response = await router(
    new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return { status: response.status, body: (await response.json()) as T };
};

/** A POST the test expects to be answered 200. */
const send = async <T>(router: Router, path: string, body: unknown): Promise<T> => {
  const answer = await post<T>(router, path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
};

const control = (router: Router, body: Record<string, unknown>) => send<ControlResult>(router, `${P}/control`, body);
const view = (router: Router, loop: string) => get<ControlView>(router, `${P}/loops/${loop}/control`);
const loopOf = async (router: Router, loop: string): Promise<DashboardLoop> =>
  (await get<Dashboard>(router, `${P}/dashboard`)).loops.find((entry) => entry.loop === loop)!;
const history = (router: Router, loop: string) => get<HistoryView>(router, `${P}/loops/${loop}/history`);
const frontier = (router: Router) => get<FrontierRead>(router, `${P}/frontier`);
const readyNumbers = (read: FrontierRead): number[] => (read.view?.ready ?? []).flatMap((group) => group.tickets.map((ticket) => ticket.number));

/**
 * Moves the clock by `step` real ms until `seen` holds, at most `untilMs` past
 * where it stood; fails plainly when it never does. Bounded by the clock, never by a wait.
 */
async function until(time: { step: (ms: number) => void }, untilMs: number, seen: () => Promise<boolean>, step = 5 * SECOND): Promise<void> {
  for (let moved = 0; moved <= untilMs; moved += step) {
    if (await seen()) return;
    time.step(step);
  }
  throw new Error(`not seen within ${untilMs} real ms`);
}

/** A router over a fresh store, a minute of real time (ten simulated) into the bad day. */
function fresh() {
  const time = clock();
  const store = memoryStore();
  const router = createDemoRouter({ now: time.now, store });
  time.step(MINUTE);
  return { time, store, router };
}

/** The History entry with this id, or one of this action when no key is known. */
const entryOf = async (router: Router, loop: string, match: { id?: string; action?: string }) =>
  (await history(router, loop)).entries.find((entry) => (match.id === undefined || entry.id === match.id) && (match.action === undefined || entry.action === match.action));

describe("the demo's loop controls on legacy-portal", () => {
  it("lists legacy-portal last of the running projects and reads it as the bad day", async () => {
    const { router } = fresh();
    const projects = await get<ProjectsView>(router, "/api/projects");
    // After it come only the projects laid out beside the clock and `new-docs`, not set up yet (#104).
    expect(projects.projects.map((project) => project.id).slice(-5)).toEqual(["legacy-portal", "kitchen-sink", "night-batch", "status-page", "new-docs"]);

    const health = await get<ProjectsHealthView>(router, "/api/projects/health");
    const legacy = health.projects.find((project) => project.project === "legacy-portal")!;
    expect(legacy.needs).toContainEqual({ loop: "rex", reason: "approval" });

    const dashboard = await get<Dashboard>(router, `${P}/dashboard`);
    expect(dashboard.loops.find((entry) => entry.loop === "rex")).toMatchObject({ supervisor: "alive", stage: "paused" });
    expect(dashboard.loops.find((entry) => entry.loop === "rosa")).toMatchObject({ supervisor: "dead", stopReason: expect.objectContaining({ kind: "failed" }) });
    expect(dashboard.ciHealth?.view?.main.state).toBe("red");
  });

  it("pauses remy at its next phase boundary, holds it there, and resumes it", async () => {
    const { time, router } = fresh();
    const run = (await view(router, "remy")).run;
    const paused = await control(router, { loop: "remy", action: "pause", run, scope: "phase" });
    expect(paused).toMatchObject({ loop: "remy", action: "pause", run, outcome: "applied" });

    await until(time, SIM_HOUR, async () => (await view(router, "remy")).status === "held");
    const held = await loopOf(router, "remy");
    time.step(SIM_HOUR);
    expect((await view(router, "remy")).status).toBe("held");
    const later = await loopOf(router, "remy");
    expect([later.issue, later.phase]).toEqual([held.issue, held.phase]);

    const resumed = await control(router, { loop: "remy", action: "resume", run });
    expect(resumed.outcome).toBe("applied");
    expect((await view(router, "remy")).hold).toBeNull();
    expect(await entryOf(router, "remy", { id: paused.key })).toMatchObject({ action: "pause", outcome: "applied" });
    expect(await entryOf(router, "remy", { id: resumed.key })).toMatchObject({ action: "resume", outcome: "applied" });
  });

  it("stops remy: stop-pending first, stopped at the iteration boundary", async () => {
    const { time, router } = fresh();
    const run = (await view(router, "remy")).run;
    const stopped = await control(router, { loop: "remy", action: "stop", run, stopKind: "blocked", why: "main is red", confirm: true });
    expect(stopped).toMatchObject({ outcome: "applied", stop: { kind: "blocked", confirmation: "pending" } });
    expect((await get<ControlsView>(router, `${P}/controls`)).loops.remy?.status).toBe("stop-pending");

    await until(time, SIM_HOUR, async () => (await view(router, "remy")).status === "stopped");
    expect((await view(router, "remy")).stop).toMatchObject({ kind: "blocked", confirmation: "confirmed" });
    expect((await loopOf(router, "remy")).supervisor).toBe("dead");
    expect(await entryOf(router, "remy", { id: stopped.key })).toMatchObject({ action: "stop", outcome: "applied" });
  });

  it("refuses stop without confirmation, as the live parser does", async () => {
    const { router } = fresh();
    const answer = await post<{ error: string; message: string }>(router, `${P}/control`, { loop: "remy", action: "stop", stopKind: "blocked" });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toBe("ConfirmationRequired");
    expect((await view(router, "remy")).status).not.toBe("stop-pending");
  });

  it("refuses a control that does not fit, and records the refusal", async () => {
    const { router } = fresh();
    const refused = await control(router, { loop: "remy", action: "resume" });
    expect(refused).toMatchObject({ outcome: "refused", recorded: false });
    expect(await entryOf(router, "remy", { id: refused.key })).toMatchObject({ action: "resume", outcome: "refused" });
  });

  it("answers a loop not on the roster with a 404", async () => {
    const { router } = fresh();
    const answer = await post<{ error: string }>(router, `${P}/control`, { loop: "nobody", action: "pause" });
    expect(answer).toEqual({ status: 404, body: { error: "no loop 'nobody'" } });
  });

  it("interrupts remy with Stop now, and Resume work carries on with the same ticket", async () => {
    const { time, router } = fresh();
    const before = await loopOf(router, "remy");
    expect(before.issue).not.toBeNull();

    const interrupted = await send<StopNowResult>(router, `${P}/stop-now`, { loop: "remy", why: "watch it", confirm: true });
    expect(interrupted).toMatchObject({
      loop: "remy",
      action: "stop-now",
      outcome: "interrupted",
      signals: ["SIGTERM"],
      recorded: true,
      stop: { kind: "interrupted", confirmation: "confirmed", issue: before.issue },
    });
    expect(interrupted.checks.every((check) => check.ok)).toBe(true);
    expect((await loopOf(router, "remy")).supervisor).toBe("dead");
    expect((await view(router, "remy")).stop).toMatchObject({ kind: "interrupted", issue: before.issue });
    expect(await entryOf(router, "remy", { id: interrupted.key })).toMatchObject({ source: "signal", action: "stop-now", outcome: "interrupted" });

    time.step(MINUTE);
    const resumed = await send<ResumeWorkResult>(router, `${P}/resume-work`, { loop: "remy" });
    expect(resumed).toMatchObject({ action: "resume-work", outcome: "started", pid: 4242, checkout: { midTicket: true } });
    expect(await loopOf(router, "remy")).toMatchObject({ supervisor: "alive", issue: before.issue });
    expect(await entryOf(router, "remy", { action: "resume-work" })).toMatchObject({ outcome: "started" });
  });

  it("releases an interrupted remy's ticket back to ready, where a running loop claims it", async () => {
    const { time, router } = fresh();
    const issue = (await loopOf(router, "remy")).issue!;
    await send<StopNowResult>(router, `${P}/stop-now`, { loop: "remy", why: "give it back", confirm: true });
    const released = await control(router, { loop: "remy", action: "release", issue, confirm: true });
    expect(released).toMatchObject({ outcome: "applied", issue });
    expect(readyNumbers(await frontier(router))[0]).toBe(issue);
    expect(await entryOf(router, "remy", { id: released.key })).toMatchObject({ action: "release", outcome: "applied" });

    // Back to work with no ticket in hand: the released one is first in line.
    await send<ResumeWorkResult>(router, `${P}/resume-work`, { loop: "remy" });
    await until(time, SIM_HOUR, async () => (await frontier(router)).view?.inFlight.some((ticket) => ticket.number === issue && ticket.loop === "remy") ?? false);
    expect(readyNumbers(await frontier(router))).not.toContain(issue);
  });

  it("approves rex past its finish gate, and #301 merges later", async () => {
    const { time, router } = fresh();
    const run = (await view(router, "rex")).run;
    const approved = await control(router, { loop: "rex", action: "approve", run });
    expect(approved.outcome).toBe("applied");
    expect((await view(router, "rex")).hold).toBeNull();
    expect(await loopOf(router, "rex")).toMatchObject({ issue: 301, phase: "finish" });

    await until(time, SIM_HOUR, async () => (await frontier(router)).prs?.some((pull) => pull.issue === 301 && pull.state === "merged") ?? false);
    expect(await entryOf(router, "rex", { id: approved.key })).toMatchObject({ action: "approve", outcome: "applied" });
  });

  it("redoes rex's review from its finish gate, and the gate asks again once review ends", async () => {
    const { time, router } = fresh();
    const run = (await view(router, "rex")).run;
    expect((await view(router, "rex")).hold).toMatchObject({ kind: "approval", phase: "finish", after: "review" });
    const redone = await control(router, { loop: "rex", action: "retry-phase", run });
    expect(redone.outcome).toBe("applied");
    expect((await view(router, "rex")).hold).toBeNull();
    expect(await loopOf(router, "rex")).toMatchObject({ issue: 301, phase: "review" });

    await until(time, SIM_HOUR, async () => (await view(router, "rex")).hold?.kind === "approval");
    expect(await loopOf(router, "rex")).toMatchObject({ issue: 301 });
    expect(await entryOf(router, "rex", { id: redone.key })).toMatchObject({ action: "retry-phase", outcome: "applied" });
  });

  it("pauses remy at the end of its ticket when no scope is sent, as the page's Pause does", async () => {
    const { time, router } = fresh();
    const run = (await view(router, "remy")).run;
    const ticket = (await loopOf(router, "remy")).issue;
    expect(ticket).not.toBeNull();
    const paused = await control(router, { loop: "remy", action: "pause", run });
    expect(paused).toMatchObject({ outcome: "applied", recorded: false });

    await until(time, 2 * SIM_HOUR, async () => (await view(router, "remy")).status === "held");
    // The iteration ended first: the ticket merged and the loop holds nothing.
    expect((await loopOf(router, "remy")).issue).toBeNull();
    expect((await frontier(router)).prs?.some((pull) => pull.issue === ticket && pull.state === "merged")).toBe(true);
  });

  it("denies rex: it stops blocked", async () => {
    const { router } = fresh();
    const denied = await control(router, { loop: "rex", action: "deny", why: "wait for green" });
    expect(denied).toMatchObject({ outcome: "applied", stop: { kind: "blocked", confirmation: "confirmed" } });
    expect((await view(router, "rex")).stop).toMatchObject({ kind: "blocked" });
    expect((await loopOf(router, "rex")).supervisor).toBe("dead");
    expect(await entryOf(router, "rex", { id: denied.key })).toMatchObject({ action: "deny", outcome: "applied" });
  });

  it("retries rosa's failure, then starts it", async () => {
    const { router } = fresh();
    const retried = await control(router, { loop: "rosa", action: "retry" });
    expect(retried.outcome).toBe("applied");
    const started = await send<StartResult>(router, `${P}/start`, { loop: "rosa" });
    expect(started).toMatchObject({ loop: "rosa", action: "start", outcome: "started", pid: 4242 });
    expect(await loopOf(router, "rosa")).toMatchObject({ supervisor: "alive", loopStatus: "running" });
    expect(await entryOf(router, "rosa", { id: retried.key })).toMatchObject({ action: "retry", outcome: "applied" });
    expect(await entryOf(router, "rosa", { action: "start" })).toMatchObject({ outcome: "started" });
  });

  it("abandons the stale lease on #303 back to ready", async () => {
    const { router } = fresh();
    expect((await loopOf(router, "remy")).claims.some((claim) => claim.issue === 303)).toBe(true);
    const abandoned = await control(router, { loop: "remy", action: "abandon", issue: 303, confirm: true });
    expect(abandoned).toMatchObject({ outcome: "applied", issue: 303 });
    expect((await loopOf(router, "remy")).claims.some((claim) => claim.issue === 303)).toBe(false);
    expect(readyNumbers(await frontier(router))).toContain(303);
    expect(await entryOf(router, "remy", { id: abandoned.key })).toMatchObject({ action: "abandon", outcome: "applied" });
  });

  it("restarts remy: stop-pending until its ticket ends, then running again on the next", async () => {
    const { time, router } = fresh();
    const ticket = (await loopOf(router, "remy")).issue;
    const restarted = await send<RestartResult>(router, `${P}/restart`, { loop: "remy", stopKind: "blocked", why: "new lineup", confirm: true });
    // As live restartToApply: halted stop-pending, carrying the stop, until the stop lands.
    expect(restarted).toMatchObject({
      loop: "remy",
      action: "restart-to-apply",
      outcome: "halted",
      halt: "stop-pending",
      start: null,
      confirmation: "pending",
      stop: { action: "stop", key: restarted.key, outcome: "applied", stop: { kind: "blocked", confirmation: "pending" } },
    });
    expect((await view(router, "remy")).status).toBe("stop-pending");
    // A second restart while the first's stop is still on its way is halted.
    const halted = await send<RestartResult>(router, `${P}/restart`, { loop: "remy", stopKind: "blocked", why: "two", confirm: true });
    expect(halted).toMatchObject({ outcome: "halted", halt: "stop-refused", start: null });

    await until(time, 2 * SIM_HOUR, async () => (await view(router, "remy")).stop === null);
    expect((await loopOf(router, "remy")).supervisor).toBe("alive");
    expect((await frontier(router)).prs?.some((pull) => pull.issue === ticket && pull.state === "merged")).toBe(true);
    expect(await entryOf(router, "remy", { id: restarted.key })).toMatchObject({ action: "restart", outcome: "stop-pending" });

  });

  it("answers the checkout route as live does, the report under `checkout` (#126)", async () => {
    const { router } = fresh();
    const answer = await get<{ loop: string; checkout: { midTicket: boolean } }>(router, `${P}/loops/remy/checkout`);
    expect(answer).toMatchObject({ loop: "remy", checkout: { midTicket: expect.any(Boolean) } });
  });

  it("refuses a command naming a replaced run until it is reconfirmed, logging nothing (#126)", async () => {
    const { store, router } = fresh();
    const stale = await control(router, { loop: "remy", action: "pause", run: "run-replaced" });
    expect(stale).toMatchObject({ outcome: "needs-reconfirmation", recorded: false, run: "run-replaced" });
    const stopNow = await send<StopNowResult>(router, `${P}/stop-now`, { loop: "remy", run: "run-replaced", confirm: true });
    expect(stopNow).toMatchObject({ outcome: "needs-reconfirmation", signals: [] });
    const restart = await send<RestartResult>(router, `${P}/restart`, { loop: "remy", run: "run-replaced", stopKind: "blocked", confirm: true });
    expect(restart).toMatchObject({ outcome: "halted", halt: "stop-refused", start: null });
    expect(JSON.parse(store.value!).commands).toEqual([]);
    expect((await loopOf(router, "remy")).supervisor).toBe("alive");

    const reconfirmed = await control(router, { loop: "remy", action: "pause", run: "run-replaced", reconfirm: true });
    expect(reconfirmed.outcome).toBe("applied");
  });

  it("answers 400 to the fields live dispatch refuses, logging nothing (#126)", async () => {
    const { store, router } = fresh();
    for (const body of [
      { loop: "remy", action: "pause", issue: 306 },
      { loop: "remy", action: "pause", phase: "review" },
      { loop: "rosa", action: "release", confirm: true },
      { loop: "rex", action: "arm-gate" },
    ]) {
      const answer = await post<{ error: string }>(router, `${P}/control`, body);
      expect(answer, JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "ControlRequestError" } });
    }
    expect(JSON.parse(store.value!).commands).toEqual([]);
  });

  it("keeps both commands when another tab saves while this one reads its body (#126)", async () => {
    const { time, store, router: tabA } = fresh();
    const tabB = createDemoRouter({ now: time.now, store });
    let push: (text: string) => void = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
      },
    });
    const pending = tabA(
      new Request(`${BASE}${P}/control`, { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit),
    );
    await control(tabB, { loop: "rex", action: "approve" });
    push(JSON.stringify({ loop: "remy", action: "pause" }));
    expect((await pending).status).toBe(200);
    const kept = JSON.parse(store.value!) as { commands: { loop: string; key: string }[] };
    expect(kept.commands.map((command) => command.loop)).toEqual(["rex", "remy"]);
    expect(new Set(kept.commands.map((command) => command.key)).size).toBe(2);
  });

  it("answers a re-sent id as a replay, applying and logging it once", async () => {
    const { store, router } = fresh();
    const first = await control(router, { loop: "remy", action: "pause", id: "pause-once" });
    const again = await control(router, { loop: "remy", action: "pause", id: "pause-once" });
    expect(first).toMatchObject({ key: "pause-once", outcome: "applied" });
    expect(again).toMatchObject({ key: "pause-once", outcome: "replayed" });
    expect(JSON.parse(store.value!).commands).toHaveLength(1);
  });

  it("names no stop on a refused stop, even beside the loop's own older one", async () => {
    const { router } = fresh();
    const refused = await control(router, { loop: "rosa", action: "stop", stopKind: "blocked", why: "x", confirm: true });
    expect(refused).toMatchObject({ outcome: "refused", stop: null });
  });

  it("shares one world between two tabs: a command or a reset in one shows in the other", async () => {
    const { time, store, router: tabA } = fresh();
    const tabB = createDemoRouter({ now: time.now, store });
    await send<StopNowResult>(tabA, `${P}/stop-now`, { loop: "remy", why: "from A", confirm: true });
    await control(tabB, { loop: "rex", action: "approve" });
    expect(JSON.parse(store.value!).commands.map((command: { loop: string }) => command.loop)).toEqual(["remy", "rex"]);
    expect((await loopOf(tabB, "remy")).supervisor).toBe("dead");

    time.step(SECOND);
    expect((await post(tabB, DEMO_RESET_PATH, {})).status).toBe(200);
    await control(tabA, { loop: "remy", action: "pause" });
    const kept = JSON.parse(store.value!) as { origin: number; commands: { loop: string; action: string }[] };
    expect(kept.origin).toBe(time.now());
    expect(kept.commands.map((command) => command.action)).toEqual(["pause"]);
  });

  it("arms and disarms a gate on remy", async () => {
    const { router } = fresh();
    const armed = await control(router, { loop: "remy", action: "arm-gate", phase: "review", why: "main is red" });
    expect(armed.outcome).toBe("applied");
    expect((await view(router, "remy")).gates.map((gate) => gate.phase)).toEqual(["review"]);
    const disarmed = await control(router, { loop: "remy", action: "disarm-gate", phase: "review" });
    expect(disarmed.outcome).toBe("applied");
    expect((await view(router, "remy")).gates).toEqual([]);
    expect(await entryOf(router, "remy", { id: armed.key })).toMatchObject({ action: "arm-gate", outcome: "applied" });
    expect(await entryOf(router, "remy", { id: disarmed.key })).toMatchObject({ action: "disarm-gate", outcome: "applied" });
  });

  it("keeps the commands across a reload, and forgets them on reset", async () => {
    const { time, store, router } = fresh();
    await send<StopNowResult>(router, `${P}/stop-now`, { loop: "remy", why: "reload me", confirm: true });
    expect(JSON.parse(store.value!).commands).toHaveLength(1);

    const reloaded = createDemoRouter({ now: time.now, store });
    expect((await loopOf(reloaded, "remy")).supervisor).toBe("dead");
    expect((await view(reloaded, "remy")).stop?.kind).toBe("interrupted");

    expect((await post(reloaded, DEMO_RESET_PATH, {})).status).toBe(200);
    expect(JSON.parse(store.value!).commands).toEqual([]);
    expect((await loopOf(reloaded, "remy")).supervisor).toBe("alive");
    expect((await history(reloaded, "remy")).entries).toEqual([]);
  });

  it("loads only the well-formed stored commands, and starts fresh on a non-array", async () => {
    const time = clock(T0 + MINUTE);
    const good = { at: 0, loop: "remy", action: "stop-now", key: "k-good", issue: null, scope: null, phase: null, why: null, stopKind: null };
    const garbage = [null, 7, { ...good, key: 1 }, { ...good, at: -1 }, { ...good, at: "0" }, { ...good, issue: "303" }, { ...good, why: 5 }];
    const store = memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: [...garbage, good] }));
    const router = createDemoRouter({ now: time.now, store });
    expect((await loopOf(router, "remy")).supervisor).toBe("dead");
    expect((await history(router, "remy")).entries.map((entry) => entry.id)).toEqual(["k-good"]);

    const flat = createDemoRouter({ now: time.now, store: memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: "nope" })) });
    expect((await loopOf(flat, "remy")).supervisor).toBe("alive");
  });

  it("refuses a command once the world's log is full, rather than replaying a different day", async () => {
    const time = clock(T0 + MINUTE);
    const arm = (n: number) => ({ at: 0, loop: "remy", action: "arm-gate", key: `k-${n}`, issue: null, scope: null, phase: "verify", why: null, stopKind: null });
    const full = Array.from({ length: DEMO_MAX_COMMANDS }, (_, n) => arm(n));
    const store = memoryStore(JSON.stringify({ seed: 1, origin: T0, commands: full }));
    const router = createDemoRouter({ now: time.now, store });
    const before = store.value;
    const answer = await control(router, { loop: "remy", action: "pause" });
    expect(answer).toMatchObject({ outcome: "refused", recorded: false });
    expect(answer.why).toContain("Reset demo");
    expect(store.value).toBe(before);
    expect((await view(router, "remy")).hold).toBeNull();
  });

  it("refuses a control on another project and changes nothing", async () => {
    const { store, router } = fresh();
    const before = store.value;
    const tiny = await send<ControlResult>(router, "/api/p/tiny-cli/control", { loop: "ralph", action: "pause" });
    expect(tiny).toMatchObject({ loop: "ralph", action: "pause", outcome: "refused", why: CONTROLS_ELSEWHERE, recorded: false });
    expect(store.value).toBe(before);
    const controls = await get<ControlsView>(router, "/api/p/tiny-cli/controls");
    expect(controls.loops.ralph?.hold).toBeNull();
    expect((await history(router, "remy")).entries).toEqual([]);
  });
});
