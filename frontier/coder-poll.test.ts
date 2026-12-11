import { describe, expect, it } from "vitest";

import type { HeldVerdict } from "../claims/gate-verdict-store";
import { exitStatus, outcomeLine, runGate, type GateOutcome, type GateWorld } from "../loop/gate-runner";
import { coderGate, type ClaimContext, type CoderPollDeps, type Probes, type Verdict } from "./frontier-gate";
import type { PlanFences } from "./next-tasks";

// In process: a fake clock that moves only when the runner naps, and a
// scripted probe, claim and hold record — the coder's whole wait without a
// subprocess, a network or a real second.

const START = new Date("2026-12-08T12:00:00Z");
const AT = "2026-12-08T12:00:00Z";
const WORK: Verdict = { work: true, why: "frontier ticket #42 — Title" };
const OTHER: Verdict = { work: true, why: "frontier ticket #43 — Other" };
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
    const won: Verdict = { work: true, why: "frontier ticket #43 — Other — claim held by this loop" };
    const r = await run({ probes: [{ verdict: OTHER, claim: context(43) }], claims: [won], held: heldOn(42) });
    expect(r.claimed).toEqual([{ ...context(43), exclude: [42] }]);
    expect(r.out).toEqual([`frontier-gate: work available — ${won.why}`]);
    expect(r.outcome).toEqual({ kind: "work", case: won.why });
  });

  it("reports the dry run's verdict when the claim run cannot answer", async () => {
    const r = await run({ probes: [{ verdict: OTHER, claim: context(43) }], claims: [UNDETERMINED] });
    expect(r.claimed).toEqual([context(43)]);
    expect(r.out).toEqual([`frontier-gate: work available — ${OTHER.why}`]);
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
    expect(r.out).toEqual([`frontier-gate: work available — ${OTHER.why}`]);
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
