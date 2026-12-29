import { describe, expect, it } from "vitest";

import type { HeldVerdict } from "../claims/gate-verdict-store";
import { exitStatus, outcomeLine, runGate, type GateOutcome, type GateWorld, type PollAnswer } from "../loop/gate-runner";
import type { PullRequest } from "./pull-requests";
import {
  claimVerdict,
  coderGate,
  decide,
  type ClaimContext,
  type CoderPollDeps,
  type Probes,
  type TakeOnePick,
  type Verdict,
} from "./frontier-gate";
import type { PlanFences } from "./next-tasks";

// In process: a fake clock that moves only when the runner naps, and a
// scripted probe, claim and hold record — the coder's whole wait without a
// subprocess, a network or a real second.

const START = new Date("2026-12-08T12:00:00Z");
const AT = "2026-12-08T12:00:00Z";
const WORK: Verdict = { work: true, why: "frontier ticket #42 — Title", fields: { ticket: 42 } };
const OTHER: Verdict = { work: true, why: "frontier ticket #43 — Other", fields: { ticket: 43 } };
const EMPTY: Verdict = { work: false, why: "the frontier is empty" };
const UNDETERMINED: Verdict = { work: false, undetermined: true, why: "the pull request list could not be read" };
const THROTTLED: Verdict = {
  work: false,
  undetermined: true,
  rateLimited: true,
  retryAfterSeconds: null,
  why: "GitHub throttled the frontier read",
};

const context = (offered: number): ClaimContext => ({
  fences: {} as PlanFences,
  probes: {} as Probes,
  loop: "ralph",
  offered,
});

const heldOn = (ticket: number, overrides: Partial<HeldVerdict> = {}): HeldVerdict => ({
  kind: "frontier-ticket",
  ticket,
  first: "2026-12-08T11:00:00Z",
  notified: false,
  released: false,
  reholds: 0,
  ...overrides,
});

interface Probe {
  verdict: Verdict;
  claim?: ClaimContext | null;
}

interface Scenario {
  argv?: string[];
  probes: Probe[];
  claims?: Verdict[];
  held?: HeldVerdict | null;
  claiming?: boolean;
  env?: NodeJS.ProcessEnv;
  beforePoll?: () => Promise<void>;
  parkSweep?: () => void;
  /** A blocking run ends on a control hand-back once this many polls were made. */
  stopAfter?: number;
}

interface Run {
  outcome: GateOutcome;
  /** Every stdout line, the final one included. */
  out: string[];
  probed: number;
  claimed: ClaimContext[];
  heldReads: number;
}

async function run(scenario: Scenario): Promise<Run> {
  let clock = START.getTime();
  const out: string[] = [];
  const claimed: ClaimContext[] = [];
  let probed = 0;
  let heldReads = 0;
  const stopAfter = scenario.stopAfter ?? scenario.probes.length;
  const deps: CoderPollDeps = {
    claiming: scenario.claiming ?? true,
    probe: async () => {
      const step = scenario.probes[probed];
      probed += 1;
      if (step === undefined) throw new Error("probe script exhausted");
      return { verdict: step.verdict, claim: step.claim ?? null };
    },
    claim: async (claim) => {
      claimed.push(claim);
      const answer = scenario.claims?.[claimed.length - 1];
      if (answer === undefined) throw new Error("claim script exhausted");
      return answer;
    },
    readHeld: () => {
      heldReads += 1;
      return scenario.held ?? null;
    },
    parkSweep: scenario.parkSweep ?? (() => {}),
    beforePoll: scenario.beforePoll,
    holdBudgetHours: 48,
    throttleCapSeconds: 1800,
    now: () => new Date(clock),
    random: () => 0.5,
    log: (line) => out.push(line),
  };
  const world: GateWorld = {
    now: () => new Date(clock),
    nap: async (seconds) => {
      clock += seconds * 1000;
    },
    controlPending: () => probed >= stopAfter,
    supervisorGone: () => false,
    env: scenario.env ?? {},
    ppid: 1,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
  };
  const outcome = await runGate(coderGate(deps, 60), scenario.argv ?? ["60", "--claim"], world);
  out.push(outcomeLine("frontier-gate", outcome));
  return { outcome, out, probed, claimed, heldReads };
}

/** A claim run that could not answer leaves this line, ahead of the dry run's verdict. */
const UNREAD_CLAIM = `frontier-gate: ${UNDETERMINED.why}; the session claims instead.`;
const CONTROL = "frontier-gate: control command waiting — handing back to the supervisor";

describe("the coder's poll on the gate runner", () => {
  it("waits on a held subject and never claims it, even when claiming", async () => {
    const r = await run({ probes: [{ verdict: WORK, claim: context(42) }], held: heldOn(42) });
    expect(r.claimed).toEqual([]);
    expect(r.out).toEqual([
      `frontier-gate: holding on an unchanged verdict (frontier ticket #42, held since 2026-12-08T11:00:00Z): ` +
        `frontier ticket #42 — Title at ${AT} — waiting 60s (poll 1, idle 0s)`,
      CONTROL,
    ]);
  });

  it("asks the frontier again, whatever the quota, after a poll that only waited for the turn (#1003)", async () => {
    const asked: boolean[] = [];
    const waits = ["this loop is working in repository web", null];
    const gate = coderGate({
      claiming: true, probe: async (askAnyway) => (asked.push(askAnyway), { verdict: WORK, claim: context(42) }),
      claim: async () => ({ work: false, why: "lost the race" }), readHeld: () => null,
      parkSweep: () => {}, holdBudgetHours: 48, throttleCapSeconds: 1800, now: () => START, log: () => {},
    }, 60);
    const poll = () => gate.poll({ once: false, poll: 1, intervalSeconds: 60, turn: () => waits.shift() ?? null });
    for (let n = 0; n < 3; n += 1) await poll();
    // The second poll had the turn and lost the claim, which is no reason to ask at once again.
    expect(asked).toEqual([false, true, false]);
  });

  it("may share a reading from the second poll on, and never while it holds a subject", async () => {
    const asked: boolean[] = [];
    let held: HeldVerdict | null = null;
    const gate = coderGate({
      claiming: true, probe: async (_askAnyway, waiting) => (asked.push(waiting), { verdict: EMPTY, claim: null }),
      claim: async () => WORK, readHeld: () => held,
      parkSweep: () => {}, holdBudgetHours: 48, throttleCapSeconds: 1800, now: () => START, log: () => {},
    }, 60);
    const poll = (n: number, once = false) => gate.poll({ once, poll: n, intervalSeconds: 60 });
    await poll(1);
    await poll(2);
    await poll(5, true);
    held = heldOn(42);
    await poll(3);
    held = heldOn(42, { released: true });
    await poll(4);
    expect(asked).toEqual([false, true, false, false, true]);
  });

  it("spreads the waits of loops that share a reading, by a tenth, and leaves every other wait alone", async () => {
    const waitAfter = async (probed: object, random: number): Promise<number | undefined> => {
      const gate = coderGate({
        claiming: true, probe: async () => ({ verdict: EMPTY, claim: null, ...probed }), claim: async () => WORK, readHeld: () => null,
        parkSweep: () => {}, holdBudgetHours: 48, throttleCapSeconds: 1800, now: () => START, random: () => random, log: () => {},
      }, 300);
      const answer = await gate.poll({ once: false, poll: 2, intervalSeconds: 300 });
      return answer.kind === "idle" ? answer.waitSeconds : undefined;
    };
    expect(await waitAfter({ sharing: true }, 0)).toBe(270);
    expect(await waitAfter({ sharing: true }, 0.5)).toBe(300);
    expect(await waitAfter({ sharing: true }, 0.999)).toBe(330);
    expect(await waitAfter({}, 0)).toBeUndefined();
  });

  it("asks for the loop's turn before the claim, with a new ticket's place, and claims nothing without it (#920)", async () => {
    const PLACED: Verdict = { ...WORK, place: [1, 1, 0, 42] };
    for (const once of [true, false]) {
      const steps: unknown[] = [];
      const poll = (verdict: Verdict, claim: ClaimContext | null, wait: string | null) => {
        steps.length = 0;
        return coderGate({
          claiming: true, probe: async () => ({ verdict, claim }), claim: async () => (steps.push("claim"), WORK), readHeld: () => null,
          parkSweep: () => {}, holdBudgetHours: 48, throttleCapSeconds: 1800, now: () => START, log: () => {},
        }, 60).poll({ once, poll: 1, intervalSeconds: 60, turn: (place) => (steps.push(place), wait) });
      };
      expect(await poll(PLACED, context(42), "this loop is working in repository web")).toEqual({ kind: "idle", reason: "this loop is working in repository web" });
      expect(steps).toEqual([[1, 1, 0, 42]]);
      expect(await poll(PLACED, context(42), null)).toMatchObject({ kind: "work" });
      expect(steps).toEqual([[1, 1, 0, 42], "claim"]);
      // Work already begun has no place.
      expect(await poll(WORK, null, null)).toMatchObject({ kind: "work" });
      expect(steps).toEqual([null]);
      expect(await poll(EMPTY, null, null)).toMatchObject({ kind: "idle" });
      expect(steps).toEqual([]);
    }
  });

  it("hands back once when the budget is spent, then holds silently once notified", async () => {
    const spent = heldOn(42, { first: "2026-12-06T12:00:00Z" });
    const first = await run({ probes: [{ verdict: WORK, claim: context(42) }], held: spent });
    expect(first.outcome.kind).toBe("hold-budget");
    expect(exitStatus(first.outcome)).toBe(0);
    expect(first.out).toEqual([
      "frontier-gate: hold budget spent — frontier ticket #42 held since 2026-12-06T12:00:00Z (2d) — after poll 1",
    ]);
    expect(first.claimed).toEqual([]);

    const again = await run({ probes: [{ verdict: WORK }], held: { ...spent, notified: true } });
    expect(again.out).toEqual([
      `frontier-gate: holding on an unchanged verdict (frontier ticket #42, held since 2026-12-06T12:00:00Z): ` +
        `frontier ticket #42 — Title at ${AT} — waiting 60s (poll 1, idle 0s)`,
      CONTROL,
    ]);
  });

  it("releases a hold on a definite no-work, and never on an undetermined or throttled poll", async () => {
    const released = await run({ probes: [{ verdict: EMPTY }], held: heldOn(42) });
    expect(released.out).toEqual(["frontier-gate: hold released — the frontier is empty"]);
    expect(exitStatus(released.outcome)).toBe(0);

    const waits = await run({ probes: [{ verdict: UNDETERMINED }, { verdict: THROTTLED }], held: heldOn(42) });
    expect(waits.outcome.kind).toBe("control");
    expect(waits.out).toEqual([
      `frontier-gate: the pull request list could not be read at ${AT} — waiting 60s (poll 1, idle 0s)`,
      `frontier-gate: GitHub throttled the frontier read at 2026-12-08T12:01:00Z — waiting 60s (poll 2, idle 1m)`,
      CONTROL,
    ]);
  });

  it("answers what the dry run could not read, and nothing for a claim run that failed", async () => {
    const unread = { source: "GitHub", detail: "HTTP 502" };
    const ask = async (probed: Verdict, claim: ClaimContext | null, claimed: Verdict): Promise<PollAnswer> =>
      coderGate({
        claiming: true, probe: async () => ({ verdict: probed, claim }), claim: async () => claimed, readHeld: () => null,
        parkSweep: () => {}, holdBudgetHours: 48, throttleCapSeconds: 1800, now: () => START, log: () => {},
      }, 60).poll({ once: false, poll: 1, intervalSeconds: 60 });
    expect(await ask({ ...UNDETERMINED, unread }, null, EMPTY)).toMatchObject({ kind: "idle", unread });
    expect(await ask({ ...THROTTLED, unread: { ...unread, throttled: { retryAfterSeconds: 9 } } }, null, EMPTY)).toMatchObject({ unread: { throttled: { retryAfterSeconds: 9 } } });
    // A stand-down (#1003): nothing asked, and nothing begun here.
    expect(await ask({ ...UNDETERMINED, unread: "not-asked", nothingBegun: true }, null, EMPTY)).toMatchObject({ unread: "not-asked", nothingBegun: true });
    expect(await ask(EMPTY, null, EMPTY)).not.toHaveProperty("unread");
    expect(await ask(WORK, context(42), THROTTLED)).not.toHaveProperty("unread");
  });

  it("grows the throttled wait and hands it to the secret re-read", async () => {
    const r = await run({
      probes: [{ verdict: THROTTLED }, { verdict: THROTTLED }],
      env: {
        RALPH_GATE_WAITING_SINCE: String(START.getTime() / 1000),
        RALPH_GATE_POLLS: "2",
        RALPH_SECRET_REREAD: "1",
        RALPH_ROLE_SECRETS_GATE: "X",
        RALPH_ROLE_SECRETS_UNREAD: "X",
      },
      stopAfter: 99,
    });
    expect(r.out).toEqual([
      `frontier-gate: GitHub throttled the frontier read at ${AT} — waiting 60s (poll 3, idle 0s)`,
      `frontier-gate: GitHub throttled the frontier read at 2026-12-08T12:01:00Z — waiting 120s (poll 4, idle 1m)`,
      "frontier-gate: secret re-read due — handing back to the supervisor — poll again in 120s — after poll 4",
    ]);
  });

  it("resets the throttled streak on an unthrottled no-work poll", async () => {
    const r = await run({ probes: [{ verdict: THROTTLED }, { verdict: EMPTY }, { verdict: THROTTLED }] });
    expect(r.out.map((line) => /waiting (\d+)s/.exec(line)?.[1])).toEqual(["60", "60", "60", undefined]);
  });

  it("logs a before-poll step that throws once and polls anyway", async () => {
    const r = await run({
      probes: [{ verdict: EMPTY }],
      beforePoll: async () => {
        throw new Error("hand-off broke");
      },
    });
    expect(r.probed).toBe(1);
    expect(r.out[0]).toBe("frontier-gate: before-poll step failed: hand-off broke");
    expect(r.out.filter((line) => line.includes("before-poll"))).toHaveLength(1);
    expect(r.out[1]).toContain("frontier-gate: the frontier is empty at");
  });

  it("logs a park sweep that throws once and polls anyway", async () => {
    const r = await run({
      probes: [{ verdict: EMPTY }],
      parkSweep: () => {
        throw new Error("sweep broke");
      },
    });
    expect(r.probed).toBe(1);
    expect(r.out.filter((line) => line.includes("park sweep"))).toEqual([
      "frontier-gate: park sweep failed: sweep broke",
    ]);
    expect(r.out[1]).toContain("frontier-gate: the frontier is empty at");
  });

  it("claims a reported ticket with the held one excluded", async () => {
    const won: Verdict = {
      work: true,
      why: "frontier ticket #43 — Other — claim held by this loop",
      fields: { ticket: 43, claimed: true },
    };
    const r = await run({ probes: [{ verdict: OTHER, claim: context(43) }], claims: [won], held: heldOn(42) });
    expect(r.claimed).toEqual([{ ...context(43), exclude: [42] }]);
    expect(r.out).toEqual([`frontier-gate: work available — ${won.why}`]);
    expect(r.outcome).toEqual({ kind: "work", case: won.why, fields: { ticket: 43, claimed: true } });
  });

  it("reports the dry run's verdict when the claim run cannot answer", async () => {
    const r = await run({ probes: [{ verdict: OTHER, claim: context(43) }], claims: [UNDETERMINED] });
    expect(r.claimed).toEqual([context(43)]);
    expect(r.out).toEqual([UNREAD_CLAIM, `frontier-gate: work available — ${OTHER.why}`]);
    // The dry run's why is reported, so its fields are: not claimed.
    expect(r.outcome).toEqual({ kind: "work", case: OTHER.why, fields: { ticket: 43 } });
  });

  it("waits after a lost claim race", async () => {
    const lost: Verdict = { work: false, why: "claim race lost for #43 — the frontier is empty" };
    const r = await run({ probes: [{ verdict: OTHER, claim: context(43) }], claims: [lost] });
    expect(r.out).toEqual([`frontier-gate: ${lost.why} at ${AT} — waiting 60s (poll 1, idle 0s)`, CONTROL]);
  });

  it("on a single ask falls back to the dry run when the claim cannot answer, without reading the hold", async () => {
    const r = await run({
      argv: ["--once", "--claim"],
      probes: [{ verdict: OTHER, claim: context(43) }],
      claims: [UNDETERMINED],
      held: heldOn(43),
      parkSweep: () => {
        throw new Error("must not sweep on a single ask");
      },
    });
    expect(r.heldReads).toBe(0);
    expect(r.claimed).toHaveLength(1);
    expect(r.out).toEqual([UNREAD_CLAIM, `frontier-gate: work available — ${OTHER.why}`]);
    expect(exitStatus(r.outcome)).toBe(0);
  });

  it("on a single ask without --claim never claims, and no work is exit 1", async () => {
    const work = await run({ argv: ["--once"], claiming: false, probes: [{ verdict: OTHER, claim: context(43) }] });
    expect(work.claimed).toEqual([]);
    expect(work.out).toEqual([`frontier-gate: work available — ${OTHER.why}`]);

    const none = await run({ argv: ["--once"], claiming: false, probes: [{ verdict: EMPTY }] });
    expect(none.out).toEqual(["frontier-gate: nothing to do — the frontier is empty"]);
    expect(exitStatus(none.outcome)).toBe(1);
  });
});

describe("the coder's work answer as fields (#324)", () => {
  // Verdicts built by `decide` and `claimVerdict` themselves, so the fields
  // under test are the ones each producer sets, not ones scripted here.
  const pick = (over: Partial<TakeOnePick> = {}): TakeOnePick => ({
    ticket: null,
    title: null,
    claimed: false,
    obstructed: [],
    ...over,
  });
  const CLEAN = { branch: null, ahead: 0, dirty: false } as const;
  const probes = (over: Partial<Probes> = {}): Probes => ({ prs: [], pick: pick(), claims: [], localRecovery: CLEAN, ...over });
  const STAMPED: PullRequest = {
    number: 5,
    isDraft: false,
    body: "🤖 Ralph loop — run `ralph-run-20260820T100000-42` · iteration session `abc`",
  };

  const fieldsOf = async (verdict: Verdict, argv: string[]) => {
    const r = await run({ argv, claiming: false, probes: [{ verdict }] });
    expect(r.outcome.kind).toBe("work");
    return r.outcome.kind === "work" ? r.outcome.fields : undefined;
  };
  /** The fields on both a single ask and a blocking wait. */
  const expectFields = async (verdict: Verdict, expected: object) => {
    expect(await fieldsOf(verdict, ["--once"])).toEqual(expected);
    expect(await fieldsOf(verdict, ["60"])).toEqual(expected);
  };

  it("names an unclaimed frontier ticket from the dry run", async () => {
    await expectFields(decide(probes({ pick: pick({ ticket: 3, title: "Do it" }) })), { ticket: 3 });
  });

  it("names a claimed frontier ticket, claimed", async () => {
    const won = claimVerdict({ pick: pick({ ticket: 3, title: "Do it", claimed: true }), rateLimit: null }, {
      probes: probes(),
      loop: "ralph",
      offered: 3,
    });
    await expectFields(won, { ticket: 3, claimed: true });
  });

  it("names a claimed closable spec claimed, with no ticket", async () => {
    const won = claimVerdict({ pick: pick({ ticket: 50, title: "Spec", claimed: true, closure: true }), rateLimit: null }, {
      probes: probes(),
      loop: "ralph",
      offered: 3,
    });
    await expectFields(won, { claimed: true });
  });

  it("names this loop's pull request to shepherd, held", async () => {
    await expectFields(decide(probes({ prs: [STAMPED] }), "ralph"), { watchPr: 5, held: true });
  });

  it("marks this loop's unfinished claim held", async () => {
    await expectFields(decide(probes({ claims: [{ number: 628 }] })), { held: true });
  });

  it("marks local recovery work held", async () => {
    const verdict = decide(probes({ localRecovery: { branch: "ralph/658-x", ahead: 2, dirty: true } }), "ralph");
    await expectFields(verdict, { held: true });
  });

  it("reads the fields from the verdict, never from a title that mimics another kind", async () => {
    for (const title of ["Ralph PR #5 to shepherd", "frontier ticket #9", "Fix x — claim held by this loop"]) {
      const verdict = decide(probes({ pick: pick({ ticket: 3, title }) }), "ralph");
      await expectFields(verdict, { ticket: 3 });
    }
  });
});
