/**
 * The bad-day engine (#103): `legacy-portal` replayed from a seed, an elapsed
 * time and the operator's commands. Pins the starting world and what every
 * command answers and does. Pure maths, so it spawns nothing and needs no
 * `subprocessSuite`.
 */
import { describe, expect, it } from "vitest";
import { BAD_DAY_LOOPS, answerOf, replayBadDay, type DemoAction, type DemoCommand, type LoopState } from "./bad-day";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SEED = 1;

let counter = 0;
function command(at: number, loop: string, action: DemoAction, extra: Partial<DemoCommand> = {}): DemoCommand {
  counter += 1;
  return { at, loop, action, key: `k-${counter}`, issue: null, scope: null, phase: null, why: null, stopKind: null, ...extra };
}

const loopOf = (replay: ReturnType<typeof replayBadDay>, name: string): LoopState => replay.loops.find((loop) => loop.name === name)!;

describe("the bad-day engine", () => {
  it("starts on a bad day: rex at the finish gate, rosa failed holding #302, remy working beside a stale lease", () => {
    const replay = replayBadDay(SEED, 0, []);
    expect(replay.loops.map((loop) => loop.name)).toEqual([...BAD_DAY_LOOPS]);
    const rex = loopOf(replay, "rex");
    expect(rex.supervisor).toBe("alive");
    expect(rex.ticket).toMatchObject({ issue: 301, phase: "review", pr: null, run: "run-rex-01" });
    expect(rex.hold).toEqual({
      kind: "approval",
      gate: "finish",
      phase: "finish",
      after: "review",
      why: "decision gate finish: Open the PR for #301 while main is red?",
      since: -20 * MINUTE,
    });
    expect(rex.gates.map((gate) => gate.phase)).toEqual(["finish"]);

    const rosa = loopOf(replay, "rosa");
    expect(rosa.supervisor).toBe("dead");
    expect(rosa.stop).toMatchObject({ kind: "failed", at: -90 * MINUTE, confirmation: "confirmed", issue: 302 });
    expect(rosa.ticket).toMatchObject({ issue: 302, phase: "implement" });

    const remy = loopOf(replay, "remy");
    expect(remy.supervisor).toBe("alive");
    expect(remy.ticket).toMatchObject({ issue: 306, phase: "select" });
    expect(remy.staleLeases).toEqual([expect.objectContaining({ issue: 303, run: "run-remy-00", expiresAt: -HOUR })]);

    expect(replay.handoffs.map((handoff) => [handoff.issue, handoff.pr, handoff.label])).toEqual([
      [304, 404, "rosa-blocked"],
      [305, 405, "rex-blocked"],
    ]);
    expect(replay.ready[0]!.issue).toBe(307);
    expect(replay.ready.length).toBeGreaterThanOrEqual(3);
  });

  it("replays the same inputs to the same world, and keeps the backlog filed", () => {
    const commands = [command(10 * MINUTE, "remy", "pause", { scope: "phase" }), command(40 * MINUTE, "remy", "resume")];
    expect(replayBadDay(SEED, 3 * HOUR, commands)).toEqual(replayBadDay(SEED, 3 * HOUR, commands));
    const long = replayBadDay(SEED, 240 * HOUR, []);
    expect(long.merged.length).toBeGreaterThan(100);
    expect(long.ready.length).toBeGreaterThanOrEqual(3);
    // Only remy runs: rex waits at its gate, rosa is dead.
    expect(new Set(long.merged.map((ticket) => ticket.loop))).toEqual(new Set(["remy"]));
  });

  it("holds a paused loop still until it is resumed, then it carries on", () => {
    const pause = command(MINUTE, "remy", "pause", { scope: "phase" });
    const early = replayBadDay(SEED, MINUTE, [pause]);
    expect(answerOf(early, pause.key)).toMatchObject({ outcome: "applied", recorded: false, why: "will pause at the next phase boundary" });
    expect(loopOf(early, "remy").hold).toBeNull();

    const held = loopOf(replayBadDay(SEED, HOUR, [pause]), "remy");
    expect(held.hold).toMatchObject({ kind: "pause", phase: "implement", after: "select", gate: null });
    const since = held.hold!.since;
    const later = loopOf(replayBadDay(SEED, since + 2 * HOUR, [pause]), "remy");
    expect(later.ticket).toEqual(loopOf(replayBadDay(SEED, since + 1, [pause]), "remy").ticket);
    expect(later.iteration).toBe(held.iteration);

    const resume = command(since + 2 * HOUR, "remy", "resume");
    const resumed = replayBadDay(SEED, since + 3 * HOUR, [pause, resume]);
    expect(answerOf(resumed, resume.key)).toMatchObject({ outcome: "applied", recorded: true });
    expect(resumed.merged.some((ticket) => ticket.issue === 306 && ticket.loop === "remy")).toBe(true);
    expect(loopOf(resumed, "remy").applied.map((entry) => entry.command)).toEqual(["pause", "resume"]);
  });

  it("lets rex open the PR for #301 and merge it once approved", () => {
    const approve = command(MINUTE, "rex", "approve");
    const replay = replayBadDay(SEED, 2 * MINUTE, [approve]);
    expect(answerOf(replay, approve.key)).toMatchObject({ outcome: "applied", recorded: true });
    expect(loopOf(replay, "rex").ticket).toMatchObject({ issue: 301, phase: "finish", pr: 401 });
    const merged = replayBadDay(SEED, HOUR, [approve]);
    expect(merged.merged).toContainEqual(expect.objectContaining({ issue: 301, pr: 401, loop: "rex" }));
    // The gate stays armed, so rex's next ticket asks again.
    expect(loopOf(merged, "rex").hold).toMatchObject({ kind: "approval", gate: "finish" });
  });

  it("stops rex blocked, keeping #301, when the gate is denied", () => {
    const deny = command(MINUTE, "rex", "deny", { why: "wait for main" });
    const rex = loopOf(replayBadDay(SEED, HOUR, [deny]), "rex");
    expect(rex.supervisor).toBe("dead");
    expect(rex.hold).toBeNull();
    expect(rex.stop).toMatchObject({ kind: "blocked", why: "approval denied — wait for main", confirmation: "confirmed", issue: 301 });
    expect(rex.ticket?.issue).toBe(301);
  });

  it("lands an iteration stop after the merge and a phase stop at the next boundary, pending until then", () => {
    const stop = command(5 * MINUTE, "remy", "stop");
    const pending = loopOf(replayBadDay(SEED, 5 * MINUTE, [stop]), "remy");
    expect(pending.supervisor).toBe("alive");
    expect(pending.stop).toMatchObject({ kind: "blocked", confirmation: "pending" });
    const landed = replayBadDay(SEED, 2 * HOUR, [stop]);
    expect(loopOf(landed, "remy")).toMatchObject({ supervisor: "dead", ticket: null, stop: { confirmation: "confirmed", kind: "blocked" } });
    expect(landed.merged.map((ticket) => ticket.issue)).toEqual([306]);

    const phaseStop = command(MINUTE, "remy", "stop", { scope: "phase", stopKind: "completed" });
    const remy = loopOf(replayBadDay(SEED, 2 * HOUR, [phaseStop]), "remy");
    expect(remy.supervisor).toBe("dead");
    expect(remy.stop).toMatchObject({ kind: "completed", confirmation: "confirmed", issue: 306, phase: "select" });
    expect(remy.ticket).toMatchObject({ issue: 306, nextPhase: "implement" });
  });

  it("interrupts remy keeping its ticket, and Resume work carries it on", () => {
    const stopNow = command(5 * MINUTE, "remy", "stop-now");
    const stopped = replayBadDay(SEED, HOUR, [stopNow]);
    expect(answerOf(stopped, stopNow.key)).toMatchObject({ outcome: "interrupted", recorded: true });
    const remy = loopOf(stopped, "remy");
    expect(remy.supervisor).toBe("dead");
    expect(remy.stop).toMatchObject({ kind: "interrupted", issue: 306 });
    expect(remy.ticket?.issue).toBe(306);
    expect(remy.applied).toEqual([]);

    const start = command(HOUR, "remy", "start");
    const resume = command(HOUR, "remy", "resume-work");
    const resumed = replayBadDay(SEED, 2 * HOUR, [stopNow, start, resume]);
    expect(answerOf(resumed, start.key)?.outcome).toBe("refused");
    expect(answerOf(resumed, resume.key)?.outcome).toBe("started");
    expect(resumed.merged[0]).toMatchObject({ issue: 306, loop: "remy" });
  });

  it("keeps a pause across Stop now: Resume work brings remy back held, and Resume carries it on", () => {
    const pause = command(MINUTE, "remy", "pause", { scope: "phase" });
    const paused = replayBadDay(SEED, HOUR, [pause]);
    const heldAt = loopOf(paused, "remy").hold?.since;
    expect(heldAt).toBeDefined();
    const stopNow = command(HOUR, "remy", "stop-now");
    const back = command(HOUR, "remy", "resume-work");
    const after = replayBadDay(SEED, 2 * HOUR, [pause, stopNow, back]);
    const remy = loopOf(after, "remy");
    expect(remy.supervisor).toBe("alive");
    expect(remy.hold?.kind).toBe("pause");
    expect(remy.ticket?.issue).toBe(loopOf(paused, "remy").ticket?.issue);
    const resume = command(2 * HOUR, "remy", "resume");
    const going = replayBadDay(SEED, 4 * HOUR, [pause, stopNow, back, resume]);
    expect(going.merged.some((ticket) => ticket.loop === "remy")).toBe(true);
  });

  it("lets Resume clear a stopped loop's pause without moving its ticket on; Start carries it on (#126)", () => {
    const pause = command(MINUTE, "remy", "pause", { scope: "phase" });
    const heldAt = loopOf(replayBadDay(SEED, HOUR, [pause]), "remy").hold!.since;
    const stop = command(heldAt + MINUTE, "remy", "stop", { stopKind: "blocked" });
    const resume = command(heldAt + 2 * MINUTE, "remy", "resume");
    const stopped = loopOf(replayBadDay(SEED, heldAt + MINUTE, [pause, stop]), "remy");
    expect(stopped).toMatchObject({ supervisor: "dead", hold: { kind: "pause" } });

    const resumed = replayBadDay(SEED, heldAt + 2 * HOUR, [pause, stop, resume]);
    expect(answerOf(resumed, resume.key)).toMatchObject({ outcome: "applied" });
    const remy = loopOf(resumed, "remy");
    expect(remy).toMatchObject({ supervisor: "dead", hold: null });
    expect(remy.ticket).toEqual(stopped.ticket);
    expect(resumed.merged.some((ticket) => ticket.loop === "remy")).toBe(false);

    const start = command(heldAt + 2 * HOUR, "remy", "start");
    const going = replayBadDay(SEED, heldAt + 5 * HOUR, [pause, stop, resume, start]);
    expect(answerOf(going, start.key)?.outcome).toBe("started");
    expect(going.merged.some((ticket) => ticket.loop === "remy")).toBe(true);
  });

  it("refuses Redo on a loop Stop now left held at a phase boundary, changing nothing (#126)", () => {
    const pause = command(MINUTE, "remy", "pause", { scope: "phase" });
    const heldAt = loopOf(replayBadDay(SEED, HOUR, [pause]), "remy").hold!.since;
    const stopNow = command(heldAt + MINUTE, "remy", "stop-now");
    const redo = command(heldAt + 2 * MINUTE, "remy", "retry-phase");
    const before = loopOf(replayBadDay(SEED, heldAt + MINUTE, [pause, stopNow]), "remy");
    const after = replayBadDay(SEED, heldAt + 2 * MINUTE, [pause, stopNow, redo]);
    expect(answerOf(after, redo.key)).toMatchObject({ outcome: "refused", why: "the loop is not running" });
    expect(loopOf(after, "remy").hold).toEqual(before.hold);
    expect(loopOf(after, "remy").ticket).toEqual(before.ticket);
  });

  it("gives rosa's #302 back to the front of the queue, where a running loop claims it", () => {
    const release = command(MINUTE, "rosa", "release", { issue: 302 });
    const now = replayBadDay(SEED, MINUTE, [release]);
    expect(answerOf(now, release.key)).toMatchObject({ outcome: "applied", recorded: true });
    expect(now.ready[0]!.issue).toBe(302);
    expect(loopOf(now, "rosa").ticket).toBeNull();
    const later = replayBadDay(SEED, 3 * HOUR, [release]);
    expect(later.merged).toContainEqual(expect.objectContaining({ issue: 302, loop: "remy" }));
  });

  it("abandons the stale #303 lease back to the queue", () => {
    const abandon = command(0, "remy", "abandon", { issue: 303 });
    const replay = replayBadDay(SEED, 0, [abandon]);
    expect(answerOf(replay, abandon.key)?.outcome).toBe("applied");
    expect(loopOf(replay, "remy").staleLeases).toEqual([]);
    // Commands go before loops at equal times, so remy's first claim takes #303.
    expect(loopOf(replay, "remy").ticket?.issue).toBe(303);
  });

  it("retries rosa's failure once, then starts her on #302 from the start of implement", () => {
    const retry = command(MINUTE, "rosa", "retry");
    const again = command(MINUTE, "rosa", "retry");
    const start = command(2 * MINUTE, "rosa", "start");
    const replay = replayBadDay(SEED, 2 * MINUTE, [retry, again, start]);
    expect(answerOf(replay, retry.key)).toMatchObject({ outcome: "applied", recorded: true });
    expect(answerOf(replay, again.key)?.outcome).toBe("refused");
    expect(answerOf(replay, start.key)?.outcome).toBe("started");
    expect(loopOf(replay, "rosa")).toMatchObject({ supervisor: "alive", stop: null, ticket: { issue: 302, phase: "implement", phaseStartedAt: 2 * MINUTE } });
    const later = replayBadDay(SEED, 3 * HOUR, [retry, again, start]);
    expect(later.merged).toContainEqual(expect.objectContaining({ issue: 302, loop: "rosa" }));
  });

  it("refuses what does not fit, and answers every command once", () => {
    const commands = [
      command(MINUTE, "remy", "resume"),
      command(MINUTE, "remy", "release", { issue: 306 }),
      command(MINUTE, "rex", "start"),
      command(MINUTE, "rex", "arm-gate", { phase: "finish" }),
      command(MINUTE, "nobody", "pause"),
    ];
    const replay = replayBadDay(SEED, 2 * MINUTE, commands);
    expect(replay.answers.map((answer) => answer.outcome)).toEqual(["refused", "refused", "already-running", "refused", "not-for-this-loop"]);
    expect(replay.answers[1]!.why).toBe("the loop is running; stop it first");
    expect(loopOf(replay, "remy").applied.map((entry) => entry.outcome)).toEqual(["refused", "refused"]);
    expect(loopOf(replay, "rex").applied.map((entry) => entry.command)).toEqual(["arm-gate"]);
  });
});
