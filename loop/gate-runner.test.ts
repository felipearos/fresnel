import { describe, expect, it } from "vitest";
import {
  exitStatus,
  finishGate,
  outcomeFileText,
  outcomeLine,
  pollSeconds,
  runGate,
  type GateDefinition,
  type GateOutcome,
  type GateWorld,
  type PollAnswer,
  type PollContext,
} from "./gate-runner";

// In process: a fake clock that moves only when the runner naps, so an
// hours-long wait runs in microseconds and no test depends on the host's load.

const START = new Date("2026-12-08T12:00:00Z");
const NAME = "reviewer-gate";
const WORK = `reviewer pr #7 @ ${"a".repeat(40)} — Title`;
const IDLE = "no pull request head is waiting for a review (0 open)";

type Step = PollAnswer | Error;

interface Fake {
  world: GateWorld;
  out: string[];
  err: string[];
  naps: number[];
  polls: () => number;
  /** The context each poll was called with, in order. */
  contexts: PollContext[];
}

/**
 * A world and a gate around a scripted poll. A script that runs out answers
 * broken, which ends even a blocking run, so no test can loop forever.
 */
function fake(
  script: Step[],
  options: {
    env?: NodeJS.ProcessEnv;
    controlAfter?: number;
    goneAfter?: number;
  } = {},
): Fake & { gate: GateDefinition } {
  let clock = START.getTime();
  let slept = 0;
  let asked = 0;
  const out: string[] = [];
  const err: string[] = [];
  const naps: number[] = [];
  const contexts: PollContext[] = [];
  const world: GateWorld = {
    now: () => new Date(clock),
    nap: async (seconds) => {
      naps.push(seconds);
      clock += seconds * 1000;
      slept += seconds;
    },
    controlPending: () => options.controlAfter !== undefined && slept >= options.controlAfter,
    supervisorGone: () => options.goneAfter !== undefined && slept >= options.goneAfter,
    env: options.env ?? {},
    ppid: 1,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const gate: GateDefinition = {
    name: NAME,
    defaultPollSeconds: 300,
    poll: async (context) => {
      contexts.push(context);
      asked += 1;
      const step = script[asked - 1];
      if (step === undefined) {
        // Out of script: end the run with a broken answer so the test fails
        // on its expectations rather than looping forever.
        return { kind: "broken", reason: "script exhausted" };
      }
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return { world, gate, out, err, naps, polls: () => asked, contexts };
}

const idle = (reason = IDLE, waitSeconds?: number): PollAnswer =>
  waitSeconds === undefined ? { kind: "idle", reason } : { kind: "idle", reason, waitSeconds };
const work: PollAnswer = { kind: "work", case: WORK };

async function finish(f: ReturnType<typeof fake>, argv: string[]): Promise<number> {
  return finishGate(NAME, await runGate(f.gate, argv, f.world), f.world);
}

describe("blocking wait", () => {
  it("reports work found on the first poll", async () => {
    const f = fake([work]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([`reviewer-gate: work available — reviewer pr #7 @ ${"a".repeat(40)} — Title`]);
    expect(f.naps).toEqual([]);
  });

  it("waits out an idle poll, then reports work", async () => {
    const f = fake([idle(), work]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      "reviewer-gate: no pull request head is waiting for a review (0 open) at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)",
      `reviewer-gate: work available — ${WORK}`,
    ]);
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(300);
    expect(f.naps.every((n) => n <= 15)).toBe(true);
  });

  it("hands back early when a control command arrives during the sleep", async () => {
    const f = fake([idle()], { controlAfter: 30 });
    expect(await finish(f, [])).toBe(0);
    expect(f.out.at(-1)).toBe("reviewer-gate: control command waiting — handing back to the supervisor");
    // Stopped at the second 15s slice, not after the whole 300s interval.
    expect(f.naps).toEqual([15, 15]);
    expect(f.polls()).toBe(1);
  });

  it("uses the control slice from RALPH_CONTROL_POLL_SECONDS", async () => {
    const f = fake([idle()], { controlAfter: 1, env: { RALPH_CONTROL_POLL_SECONDS: "5" } });
    await finish(f, []);
    expect(f.naps).toEqual([5]);
  });

  it("stops when the supervisor dies during the sleep", async () => {
    const f = fake([idle()], { goneAfter: 45, env: { RALPH_SUPERVISOR_PID: "4242" } });
    expect(await finish(f, [])).toBe(0);
    expect(f.out.at(-1)).toBe("reviewer-gate: supervisor 4242 is gone — stopping.");
    expect(f.naps).toEqual([15, 15, 15]);
  });

  it("logs a poll that throws and waits on to the next poll", async () => {
    const f = fake([new Error("\nboom\nstack line"), work]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      "reviewer-gate: the poll failed: boom at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)",
      `reviewer-gate: work available — ${WORK}`,
    ]);
    expect(f.err).toEqual([]);
  });

  it("sleeps the wait a poll names for itself", async () => {
    const f = fake([idle("throttled", 42), work]);
    await finish(f, []);
    expect(f.out[0]).toBe("reviewer-gate: throttled at 2026-12-08T12:00:00Z — waiting 42s (poll 1, idle 0s)");
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(42);
  });

  it("shows the poll count and idle time growing across polls", async () => {
    const f = fake([idle(), idle(), work]);
    await finish(f, []);
    expect(f.out[1]).toBe(`reviewer-gate: ${IDLE} at 2026-12-08T12:05:00Z — waiting 300s (poll 2, idle 5m)`);
  });

  it("ends broken when a poll answers broken", async () => {
    const f = fake([idle(), { kind: "broken", reason: "config unreadable" }]);
    expect(await finish(f, [])).toBe(2);
    expect(f.err).toEqual(["config unreadable"]);
  });
});

describe("secret re-read", () => {
  const unread = { RALPH_SECRET_REREAD: "1", RALPH_ROLE_SECRETS_GATE: "TOK", RALPH_ROLE_SECRETS_UNREAD: "TOK" };

  it("hands back after poll 1 without sleeping", async () => {
    const f = fake([idle()], { env: unread });
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      `reviewer-gate: ${IDLE} at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)`,
      "reviewer-gate: secret re-read due — handing back to the supervisor — poll again in 300s — after poll 1",
    ]);
    expect(f.naps).toEqual([]);
  });

  it("resumes the count of a restarted wait: poll 3 sleeps, poll 4 hands back", async () => {
    const since = String(START.getTime() / 1000 - 600);
    const f = fake([idle(), idle()], {
      env: { ...unread, RALPH_GATE_POLLS: "2", RALPH_GATE_WAITING_SINCE: since },
    });
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      `reviewer-gate: ${IDLE} at 2026-12-08T12:00:00Z — waiting 300s (poll 3, idle 10m)`,
      `reviewer-gate: ${IDLE} at 2026-12-08T12:05:00Z — waiting 300s (poll 4, idle 15m)`,
      "reviewer-gate: secret re-read due — handing back to the supervisor — poll again in 300s — after poll 4",
    ]);
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(300);
  });

  it("never hands back without RALPH_SECRET_REREAD", async () => {
    const f = fake([idle(), idle(), work], {
      env: { RALPH_ROLE_SECRETS_GATE: "TOK", RALPH_ROLE_SECRETS_UNREAD: "TOK" },
    });
    await finish(f, []);
    expect(f.out.at(-1)).toBe(`reviewer-gate: work available — ${WORK}`);
    expect(f.out.some((line) => line.includes("secret re-read due"))).toBe(false);
  });

  it("never hands back for an unread secret the gate does not use", async () => {
    const f = fake([idle(), idle(), work], {
      env: { RALPH_SECRET_REREAD: "1", RALPH_ROLE_SECRETS_GATE: "TOK", RALPH_ROLE_SECRETS_UNREAD: "OTHER" },
    });
    await finish(f, []);
    expect(f.out.at(-1)).toBe(`reviewer-gate: work available — ${WORK}`);
    expect(f.out.some((line) => line.includes("secret re-read due"))).toBe(false);
  });
});

describe("hold hand-backs (#771)", () => {
  const HELD = "frontier ticket #42 held since 2026-12-08T10:00:00Z (3h)";

  it("ends a blocking wait on a spent hold budget after idle polls, without sleeping after it", async () => {
    const f = fake([idle(), idle(), { kind: "hold-budget", held: HELD }]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      `reviewer-gate: ${IDLE} at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)`,
      `reviewer-gate: ${IDLE} at 2026-12-08T12:05:00Z — waiting 300s (poll 2, idle 5m)`,
      `reviewer-gate: hold budget spent — ${HELD} — after poll 3`,
    ]);
    // Two idle intervals slept, none after the answering poll.
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(600);
    expect(f.polls()).toBe(3);
  });

  it("words the budget line with the resumed poll count", async () => {
    const since = String(START.getTime() / 1000 - 600);
    const f = fake([{ kind: "hold-budget", held: HELD }], {
      env: { RALPH_GATE_POLLS: "5", RALPH_GATE_WAITING_SINCE: since },
    });
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([`reviewer-gate: hold budget spent — ${HELD} — after poll 6`]);
    expect(f.naps).toEqual([]);
  });

  it("ends a blocking wait on a released hold", async () => {
    const f = fake([idle(), { kind: "hold-released", reason: "ticket #42 was closed" }]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out.at(-1)).toBe("reviewer-gate: hold released — ticket #42 was closed");
    expect(f.out).toHaveLength(2);
  });

  it("ends a single ask on either hand-back, exit 0, poll 1", async () => {
    const budget = fake([{ kind: "hold-budget", held: HELD }]);
    expect(await runGate(budget.gate, ["--once"], budget.world)).toEqual({ kind: "hold-budget", held: HELD, poll: 1 });
    const released = fake([{ kind: "hold-released", reason: "gone" }]);
    expect(await finish(released, ["--once"])).toBe(0);
    expect(released.out).toEqual(["reviewer-gate: hold released — gone"]);
  });
});

describe("the poll's context", () => {
  it("counts blocking polls from the resumed first poll, with the argv interval", async () => {
    const since = String(START.getTime() / 1000 - 600);
    const f = fake([idle(), idle(), work], { env: { RALPH_GATE_POLLS: "2", RALPH_GATE_WAITING_SINCE: since } });
    await finish(f, ["60"]);
    expect(f.contexts).toEqual([
      { once: false, poll: 3, intervalSeconds: 60 },
      { once: false, poll: 4, intervalSeconds: 60 },
      { once: false, poll: 5, intervalSeconds: 60 },
    ]);
  });

  it("counts a fresh wait from 1 with the default interval", async () => {
    const f = fake([idle(), work]);
    await finish(f, []);
    expect(f.contexts).toEqual([
      { once: false, poll: 1, intervalSeconds: 300 },
      { once: false, poll: 2, intervalSeconds: 300 },
    ]);
  });

  it("tells a single ask it is one, at poll 1, whatever the resumed count", async () => {
    const env = { RALPH_GATE_POLLS: "5", RALPH_GATE_WAITING_SINCE: String(START.getTime() / 1000) };
    const withArgv = fake([work], { env });
    await finish(withArgv, ["--once", "90"]);
    expect(withArgv.contexts).toEqual([{ once: true, poll: 1, intervalSeconds: 90 }]);
    const byDefault = fake([work]);
    await finish(byDefault, ["--once"]);
    expect(byDefault.contexts).toEqual([{ once: true, poll: 1, intervalSeconds: 300 }]);
  });
});

describe("a single ask (--once)", () => {
  it("reports work, exit 0", async () => {
    const f = fake([work]);
    expect(await finish(f, ["--once"])).toBe(0);
    expect(f.out).toEqual([`reviewer-gate: work available — ${WORK}`]);
  });

  it("reports nothing to do, exit 1, with no waiting line or sleep", async () => {
    const unread = { RALPH_SECRET_REREAD: "1", RALPH_ROLE_SECRETS_GATE: "TOK", RALPH_ROLE_SECRETS_UNREAD: "TOK" };
    const f = fake([idle("disabled in config — not reviewing pull requests")], { env: unread });
    expect(await finish(f, ["--once"])).toBe(1);
    expect(f.out).toEqual(["reviewer-gate: nothing to do — disabled in config — not reviewing pull requests"]);
    expect(f.naps).toEqual([]);
  });

  it("reports broken on stderr, exit 2", async () => {
    const f = fake([{ kind: "broken", reason: "no repo configured" }]);
    expect(await finish(f, ["--once"])).toBe(2);
    expect(f.err).toEqual(["no repo configured"]);
    expect(f.out).toEqual([]);
  });

  it("reports a throwing poll as broken, exit 2", async () => {
    const f = fake([new Error("gh pr list failed: HTTP 502")]);
    expect(await finish(f, ["--once"])).toBe(2);
    expect(f.err).toEqual(["gh pr list failed: HTTP 502"]);
  });
});

describe("a poll's extra lines (#320)", () => {
  const LINE = "reviewer-gate: retry busy — another doctor holds the retry";
  const NOTE = "reviewer-gate: a second note";

  it("prints them, in order, before the waiting line", async () => {
    const f = fake([{ kind: "idle", reason: IDLE, lines: [LINE, NOTE] }, work]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      LINE,
      NOTE,
      "reviewer-gate: no pull request head is waiting for a review (0 open) at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)",
      `reviewer-gate: work available — ${WORK}`,
    ]);
  });

  it("prints them before the work line in a wait", async () => {
    const f = fake([{ kind: "work", case: WORK, lines: [LINE] }]);
    const outcome = await runGate(f.gate, [], f.world);
    // Printed, not carried: the outcome is the work alone.
    expect(outcome).toEqual({ kind: "work", case: WORK });
    expect(finishGate(NAME, outcome, f.world)).toBe(0);
    expect(f.out).toEqual([LINE, `reviewer-gate: work available — ${WORK}`]);
  });

  it("prints them before the work line on a single ask", async () => {
    const f = fake([{ kind: "work", case: WORK, fields: { held: true }, lines: [LINE] }]);
    const outcome = await runGate(f.gate, ["--once"], f.world);
    expect(outcome).toEqual({ kind: "work", case: WORK, fields: { held: true } });
    expect(finishGate(NAME, outcome, f.world)).toBe(0);
    expect(f.out).toEqual([LINE, `reviewer-gate: work available — ${WORK}`]);
  });

  it("prints them before nothing to do on a single ask", async () => {
    const f = fake([{ kind: "idle", reason: "CI is healthy", lines: [LINE] }]);
    expect(await finish(f, ["--once"])).toBe(1);
    expect(f.out).toEqual([LINE, "reviewer-gate: nothing to do — CI is healthy"]);
  });
});

describe("a poll's own control hand-back and broken lines (#322)", () => {
  const LINE = "reviewer-gate: a command is waiting in the clerk's inbox";
  const NOTE = "reviewer-gate: a second note";
  const HAND_BACK = "reviewer-gate: control command waiting — handing back to the supervisor";

  it("ends a blocking wait on a control answer: its lines, then the hand-back, no waiting line or sleep", async () => {
    const f = fake([{ kind: "control", lines: [LINE, NOTE] }]);
    const outcome = await runGate(f.gate, [], f.world);
    // Printed, not carried: the outcome is the hand-back alone.
    expect(outcome).toEqual({ kind: "control" });
    expect(finishGate(NAME, outcome, f.world)).toBe(0);
    expect(f.out).toEqual([LINE, NOTE, HAND_BACK]);
    expect(f.err).toEqual([]);
    expect(f.naps).toEqual([]);
    expect(f.polls()).toBe(1);
  });

  it("ends a blocking wait on a control answer after idle polls", async () => {
    const f = fake([idle(), { kind: "control" }]);
    expect(await finish(f, [])).toBe(0);
    expect(f.out).toEqual([
      `reviewer-gate: ${IDLE} at 2026-12-08T12:00:00Z — waiting 300s (poll 1, idle 0s)`,
      HAND_BACK,
    ]);
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(300);
  });

  it("ends a single ask on a control answer with the hand-back, exit 0", async () => {
    const f = fake([{ kind: "control", lines: [LINE] }]);
    const outcome = await runGate(f.gate, ["--once"], f.world);
    expect(outcome).toEqual({ kind: "control" });
    expect(finishGate(NAME, outcome, f.world)).toBe(0);
    expect(f.out).toEqual([LINE, HAND_BACK]);
  });

  it("writes outcome=control for a poll's control answer", async () => {
    const written: string[] = [];
    const f = fake([{ kind: "control" }], { env: { RALPH_GATE_OUTCOME_FILE: "/run/acme/gate-outcome" } });
    f.world.writeOutcome = (_path, text) => written.push(text);
    expect(await finish(f, [])).toBe(0);
    expect(written).toEqual(["version=1\ngate=reviewer-gate\noutcome=control\nend\n"]);
  });

  it("ends a blocking wait on a broken answer: its lines on out, the reason on err, no hand-back", async () => {
    const f = fake([{ kind: "broken", reason: "config unreadable", lines: [LINE, NOTE] }]);
    const outcome = await runGate(f.gate, [], f.world);
    expect(outcome).toEqual({ kind: "broken", reason: "config unreadable" });
    expect(finishGate(NAME, outcome, f.world)).toBe(2);
    expect(f.out).toEqual([LINE, NOTE]);
    expect(f.err).toEqual(["config unreadable"]);
    expect([...f.out, ...f.err].some((line) => line.includes("handing back"))).toBe(false);
    expect(f.naps).toEqual([]);
  });

  it("ends a single ask on a broken answer with its lines, exit 2, no hand-back", async () => {
    const f = fake([{ kind: "broken", reason: "no repo configured", lines: [LINE] }]);
    const outcome = await runGate(f.gate, ["--once"], f.world);
    expect(outcome).toEqual({ kind: "broken", reason: "no repo configured" });
    expect(finishGate(NAME, outcome, f.world)).toBe(2);
    expect(f.out).toEqual([LINE]);
    expect(f.err).toEqual(["no repo configured"]);
    expect([...f.out, ...f.err].some((line) => line.includes("handing back"))).toBe(false);
  });

  it("writes no outcome file for a broken answer with lines", async () => {
    const written: string[] = [];
    const f = fake([{ kind: "broken", reason: "config unreadable", lines: [LINE] }], {
      env: { RALPH_GATE_OUTCOME_FILE: "/run/acme/gate-outcome" },
    });
    f.world.writeOutcome = (_path, text) => written.push(text);
    expect(await finish(f, ["--once"])).toBe(2);
    expect(written).toEqual([]);
  });
});

describe("interval", () => {
  it("reads the interval from argv", async () => {
    const f = fake([idle(), work]);
    await finish(f, ["--verbose", "60"]);
    expect(f.out[0]).toContain("— waiting 60s (poll 1");
    expect(f.naps.reduce((a, b) => a + b, 0)).toBe(60);
  });

  it("falls back to the default on a malformed or absent value", () => {
    expect(pollSeconds("120", 300)).toBe(120);
    expect(pollSeconds(undefined, 300)).toBe(300);
    expect(pollSeconds("0", 300)).toBe(300);
    expect(pollSeconds("5m", 300)).toBe(300);
    expect(pollSeconds("-1", 300)).toBe(300);
  });

  it("uses the default for a malformed argv value", async () => {
    const f = fake([idle(), work]);
    await finish(f, ["soon"]);
    expect(f.out[0]).toContain("— waiting 300s (poll 1");
  });
});

describe("outcome lines and statuses", () => {
  it("words every ending exactly", () => {
    expect(outcomeLine(NAME, { kind: "control" })).toBe("reviewer-gate: control command waiting — handing back to the supervisor");
    expect(outcomeLine(NAME, { kind: "orphaned", pid: 4242 })).toBe("reviewer-gate: supervisor 4242 is gone — stopping.");
    expect(outcomeLine(NAME, { kind: "secret-reread", waitSeconds: 300, poll: 1 })).toBe(
      "reviewer-gate: secret re-read due — handing back to the supervisor — poll again in 300s — after poll 1",
    );
    expect(exitStatus({ kind: "control" })).toBe(0);
    expect(exitStatus({ kind: "orphaned", pid: 1 })).toBe(0);
    expect(exitStatus({ kind: "secret-reread", waitSeconds: 1, poll: 1 })).toBe(0);
    expect(outcomeLine(NAME, { kind: "hold-budget", held: "frontier ticket #42 held since 2026-12-08T10:00:00Z (3h)", poll: 7 })).toBe(
      "reviewer-gate: hold budget spent — frontier ticket #42 held since 2026-12-08T10:00:00Z (3h) — after poll 7",
    );
    expect(outcomeLine(NAME, { kind: "hold-released", reason: "ticket #42 was closed", poll: 2 })).toBe(
      "reviewer-gate: hold released — ticket #42 was closed",
    );
    expect(exitStatus({ kind: "hold-budget", held: "h", poll: 1 })).toBe(0);
    expect(exitStatus({ kind: "hold-released", reason: "r", poll: 1 })).toBe(0);
  });
});

describe("the outcome file (#316)", () => {
  const PATH = "/run/acme/gate-outcome";

  it("writes undescribed work as fields=no", () => {
    expect(outcomeFileText(NAME, { kind: "work", case: WORK })).toBe(
      `version=1\ngate=reviewer-gate\noutcome=work\ncase=${WORK}\nfields=no\nend\n`,
    );
  });

  it("writes every field of described work, in order, skipping intake names the reader cannot take", () => {
    const outcome: GateOutcome = {
      kind: "work",
      case: "ticket #12 — Title",
      fields: {
        intake: { pr_head: "abc", "Bad-Name": "x", case: "shadow", base_ref: "main\nnext" },
        held: true,
        watchPr: 34,
        claimed: true,
        ticket: 12,
      },
    };
    expect(outcomeFileText(NAME, outcome)).toBe(
      [
        "version=1",
        "gate=reviewer-gate",
        "outcome=work",
        "case=ticket #12 — Title",
        "fields=yes",
        "ticket=12",
        "claimed=yes",
        "watch_pr=34",
        "held=yes",
        "intake.pr_head=abc",
        "intake.base_ref=main next",
        "end",
        "",
      ].join("\n"),
    );
  });

  it("writes fields=yes and nothing else for empty fields, and omits false flags", () => {
    expect(outcomeFileText(NAME, { kind: "work", case: "c", fields: {} })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=work\ncase=c\nfields=yes\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "work", case: "c", fields: { claimed: false, held: false } })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=work\ncase=c\nfields=yes\nend\n",
    );
  });

  it("writes every other ending exactly, and no file for broken", () => {
    expect(outcomeFileText(NAME, { kind: "nothing", reason: "disabled in config" })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=nothing\nreason=disabled in config\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "control" })).toBe("version=1\ngate=reviewer-gate\noutcome=control\nend\n");
    expect(outcomeFileText(NAME, { kind: "orphaned", pid: 4242 })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=supervisor-gone\npid=4242\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "secret-reread", waitSeconds: 299.6, poll: 4 })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=secret-reread\nwait=300\npoll=4\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "secret-reread", waitSeconds: -3, poll: 1 })).toContain("\nwait=0\n");
    expect(outcomeFileText(NAME, { kind: "broken", reason: "config unreadable" })).toBeNull();
  });

  it("writes both hold hand-backs exactly, flattening a multi-line reason", () => {
    expect(outcomeFileText(NAME, { kind: "hold-budget", held: "frontier ticket #42 held since 2026-12-08T10:00:00Z (3h)", poll: 6 })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=hold-budget\nreason=frontier ticket #42 held since 2026-12-08T10:00:00Z (3h)\npoll=6\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "hold-released", reason: "ticket #42 was closed", poll: 2 })).toBe(
      "version=1\ngate=reviewer-gate\noutcome=hold-released\nreason=ticket #42 was closed\npoll=2\nend\n",
    );
    expect(outcomeFileText(NAME, { kind: "hold-budget", held: "a\nb", poll: 1 })).toContain("\nreason=a b\npoll=1\n");
    expect(outcomeFileText(NAME, { kind: "hold-released", reason: "a\r\n\nb", poll: 1 })).toContain("\nreason=a b\npoll=1\n");
  });

  it("flattens a multi-line case or reason to one line", () => {
    expect(outcomeFileText(NAME, { kind: "work", case: "first\r\n\nsecond\rthird" })).toContain("\ncase=first second third\n");
    expect(outcomeFileText(NAME, { kind: "nothing", reason: "a\n\nb" })).toContain("\nreason=a b\n");
  });

  /** A world whose writer and printers log into one sequence, so order is visible. */
  function recording(env: NodeJS.ProcessEnv, fail?: Error) {
    const events: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const world: GateWorld = {
      now: () => START,
      nap: async () => {},
      controlPending: () => false,
      supervisorGone: () => false,
      env,
      ppid: 1,
      out: (line) => {
        events.push(`out:${line}`);
        out.push(line);
      },
      err: (line) => {
        events.push(`err:${line}`);
        err.push(line);
      },
      writeOutcome: (path, text) => {
        events.push(`write:${path}`);
        if (fail !== undefined) throw fail;
        events.push(`text:${text}`);
      },
    };
    return { world, events, out, err };
  }

  it("writes the file before it prints the last line", () => {
    const r = recording({ RALPH_GATE_OUTCOME_FILE: PATH });
    expect(finishGate(NAME, { kind: "work", case: WORK }, r.world)).toBe(0);
    expect(r.events).toEqual([
      `write:${PATH}`,
      `text:${outcomeFileText(NAME, { kind: "work", case: WORK })}`,
      `out:reviewer-gate: work available — ${WORK}`,
    ]);
  });

  it("writes nothing without the variable, or with it empty, or for broken", () => {
    for (const env of [{}, { RALPH_GATE_OUTCOME_FILE: "" }]) {
      const r = recording(env);
      expect(finishGate(NAME, { kind: "nothing", reason: "idle" }, r.world)).toBe(1);
      expect(r.events).toEqual(["out:reviewer-gate: nothing to do — idle"]);
    }
    const r = recording({ RALPH_GATE_OUTCOME_FILE: PATH });
    expect(finishGate(NAME, { kind: "broken", reason: "config unreadable" }, r.world)).toBe(2);
    expect(r.events).toEqual(["err:config unreadable"]);
  });

  it("reports a failed write on one line before the last and still ends on the same line and status", () => {
    const r = recording({ RALPH_GATE_OUTCOME_FILE: PATH }, new Error("EACCES: permission denied\nstack"));
    expect(finishGate(NAME, { kind: "control" }, r.world)).toBe(0);
    expect(r.err).toEqual([]);
    expect(r.out).toEqual([
      `reviewer-gate: could not write the outcome file ${PATH}: EACCES: permission denied`,
      "reviewer-gate: control command waiting — handing back to the supervisor",
    ]);
  });

  it("passes the work's fields through on a single ask and on a blocking wait", async () => {
    const fields = { ticket: 9, claimed: true, intake: { kind: "pr" } };
    const described: PollAnswer = { kind: "work", case: WORK, fields };
    expect(await runGate(fake([described]).gate, ["--once"], fake([]).world)).toEqual({ kind: "work", case: WORK, fields });
    const f = fake([idle(), described]);
    expect(await runGate(f.gate, [], f.world)).toEqual({ kind: "work", case: WORK, fields });
  });
});
