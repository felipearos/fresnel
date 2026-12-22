// @vitest-environment node
/**
 * What the doctor's gate hands over, and what it refuses to.
 *
 * One fixture per selection priority, because the order is the whole contract:
 * a doctor that worked the cheapest confirmed flake while main was red on a
 * regression would be doing the least valuable thing available, every hour.
 * Then the three refusals that keep a model turn from being spent for nothing
 * — an infra case, a single-occurrence candidate, and a case another doctor
 * already holds.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_POLL_SECONDS,
  actionable,
  checkReadings,
  ciDoctorGate,
  configuredPollSeconds,
  decide,
  incidents,
  parkedFrom,
  recovered,
  recurred,
  subjectOf,
  noCache,
  testIdOf,
  weigh,
  type Cached,
  type ParkedTicket,
  type Polled,
  type Probes,
  type PullRequestWithChecks,
  type RegistryIssue,
  type Verdict,
} from "./gate";
import { jittered, throttleWaitSeconds } from "./wait-policy";
import { finishGate, outcomeFileText, outcomeLine, runGate, runnerWaitingLine, type GateWorld } from "../loop/gate-runner";
import type { RetryResult } from "./retry";
import { supervisorGone, supervisorPidFrom } from "../loop/gate-runner";
import { emptyStore, failureSignature, type BuildRecord, type Case, type CiHealthStore, type Evidence } from "./store";
import { checkIncidents, classify, mergeCases } from "./classify";

// The provenance regex and the `<loop>-wip` labels come from the project's roster.
process.env.RALPH_PROJECT = join(__dirname, "..", "fixtures", "loggd");

const NOW = Date.parse("2026-09-30T10:00:00.000Z");
const FLAKE = "src/a.test.ts > flaps";
const OTHER = "src/b.test.ts > also flaps";

const seen = (build: number, over: Partial<Evidence> = {}): Evidence => ({
  build,
  branch: "main",
  commit: "abc1234",
  kind: "timeout",
  line: "FAIL src/a.test.ts > flaps — Error: Test timed out in 5000ms",
  ...over,
});

const caseOf = (over: Partial<Case> = {}): Case => ({
  kind: "flake",
  state: "confirmed",
  evidence: [seen(2600)],
  cost72h: { redBuilds: 1, mainReds: 0, dequeues: 0 },
  issue: null,
  pr: null,
  fixAttempts: 0,
  unparks: {},
  ...over,
});

const storeWith = (cases: Record<string, Case>): CiHealthStore => ({ ...emptyStore(), cases });

const probes = (over: Partial<Probes> = {}): Probes => ({
  loop: "ralph",
  store: emptyStore(),
  prs: [],
  registry: [],
  parked: [],
  held: [],
  ...over,
});

const registry = (over: Partial<RegistryIssue> = {}): RegistryIssue => ({
  number: 900,
  state: "OPEN",
  labels: ["ci-health"],
  ...over,
});

const parked = (over: Partial<ParkedTicket> = {}): ParkedTicket => ({
  number: 1557,
  loop: "rafa",
  testId: FLAKE,
  ...over,
});

describe("the six priorities, in order", () => {
  it("1. shepherds this doctor's own non-draft pull request first", () => {
    const verdict = decide(
      probes({
        prs: [{ number: 12, isDraft: false, body: "🤖 Ralph loop — run `r` · iteration session `s`" }],
        // Everything below it is also true, and must not win.
        registry: [registry({ labels: ["ci-health", "ralph-wip"] })],
        store: storeWith({ [`regression:${FLAKE}`]: caseOf({ kind: "regression", state: "candidate" }) }),
      }),
    );
    expect(verdict).toEqual({
      work: true,
      why: "Ralph PR #12 to shepherd",
      key: null,
      // The supervisor's backoff watches the PR, and the loop already holds it.
      fields: { watchPr: 12, held: true },
    });
  });

  it("leaves the other loop's pull request and a stamped draft alone", () => {
    const prs = [
      { number: 13, isDraft: false, body: "🤖 Rafa loop — run `r`" },
      { number: 14, isDraft: true, body: "🤖 Ralph loop — run `r`" },
      { number: 15, isDraft: false, body: "no provenance line at all" },
    ];
    expect(decide(probes({ prs })).work).toBe(false);
  });

  it("2. resumes its own unfinished claim before any store case", () => {
    const verdict = decide(
      probes({
        registry: [registry({ number: 901, labels: ["ci-health", "ralph-wip"] })],
        store: storeWith({ [`regression:${FLAKE}`]: caseOf({ kind: "regression", state: "candidate" }) }),
      }),
    );
    expect(verdict.work).toBe(true);
    expect(verdict.why).toContain("issue #901 carries this loop's unfinished claim");
    // A claim is held by its label; leasing it too would be a second claim.
    expect(verdict.key).toBeNull();
    expect(verdict.fields).toEqual({ held: true });
  });

  it("does not read another loop's claim as its own", () => {
    const verdict = decide(probes({ registry: [registry({ labels: ["ci-health", "rafa-wip"] })] }));
    expect(verdict.work).toBe(false);
  });

  it("3. takes a regression on main with no open ci-health issue", () => {
    const key = `regression:${FLAKE}`;
    const verdict = decide(
      probes({
        store: storeWith({
          [key]: caseOf({ kind: "regression", state: "candidate" }),
          // Outranks the flake below it even though the flake is confirmed.
          [`flake:${OTHER}`]: caseOf({ cost72h: { redBuilds: 9, mainReds: 9, dequeues: 9 } }),
        }),
      }),
    );
    expect(verdict).toEqual({
      work: true,
      why: `regression on main — ${FLAKE} has no open ci-health issue`,
      key,
    });
    // A store case carries neither mark: no PR to watch, nothing held yet.
    expect(verdict).not.toHaveProperty("fields");
  });

  it("leaves a regression that already has an open issue", () => {
    const store = storeWith({ [`regression:${FLAKE}`]: caseOf({ kind: "regression", state: "filed", issue: 902 }) });
    expect(decide(probes({ store, registry: [registry({ number: 902 })] })).work).toBe(false);
    // Closed again, and the regression is still there: that is work once more.
    expect(decide(probes({ store, registry: [registry({ number: 902, state: "CLOSED" })] })).work).toBe(true);
  });

  it("4. unparks a coder ticket before working the flake itself", () => {
    const verdict = decide(
      probes({
        parked: [parked()],
        store: storeWith({
          [`flake:${FLAKE}`]: caseOf({ state: "fixed" }),
          [`flake:${OTHER}`]: caseOf({ cost72h: { redBuilds: 9, mainReds: 9, dequeues: 9 } }),
        }),
      }),
    );
    expect(verdict.work).toBe(true);
    expect(verdict.key).toBe("parked:1557");
    expect(verdict.why).toContain("parked ticket #1557");
  });

  it("5. takes the confirmed flake with the highest 72h cost", () => {
    const verdict = decide(
      probes({
        store: storeWith({
          [`flake:${FLAKE}`]: caseOf({ cost72h: { redBuilds: 8, mainReds: 0, dequeues: 0 } }),
          [`flake:${OTHER}`]: caseOf({ cost72h: { redBuilds: 1, mainReds: 2, dequeues: 2 } }),
        }),
      }),
    );
    // 1 + 2×3 + 2×2 = 11 beats 8: a red on main is worth three ordinary reds.
    expect(verdict.key).toBe(`flake:${OTHER}`);
    expect(verdict.why).toBe(`confirmed flake ${OTHER} — 72h cost 11`);
  });

  it("6. reopens a fixed flake that came back after its fix", () => {
    const key = `flake:${FLAKE}`;
    const back = caseOf({ state: "fixed", fixedAt: { build: 2600, at: "2026-09-29T00:00:00Z" }, evidence: [seen(2700)] });
    const verdict = decide(probes({ store: storeWith({ [key]: back }) }));
    expect(verdict).toEqual({ work: true, why: `fixed flake ${FLAKE} recurred after its fix — reopening`, key });
  });
});

describe("what starts no iteration", () => {
  const rejectedAt = { build: 2600, at: "2026-09-30T08:00:00.000Z", reason: "a ratchet, not a flake" };

  it("a case this doctor rejected, however it is costed", () => {
    // Pins EXISTING behaviour rather than new: priority 5 filters on
    // `confirmed` and priority 6 on `fixed`, so a `retired` case was already
    // skipped here before #240. What #240 changed is that `mergeCases` no
    // longer puts the case back to `confirmed` before the gate ever looks —
    // `classify.test.ts` is where that is proved. This test exists so a future
    // widening of priority 5 cannot silently re-offer a rejected case.
    const store = storeWith({
      [`flake:${FLAKE}`]: caseOf({ state: "retired", rejectedAt, cost72h: { redBuilds: 9, mainReds: 4, dequeues: 2 } }),
    });
    const verdict = decide(probes({ store }));
    expect(verdict.work).toBe(false);
    expect(verdict.key).toBeNull();
  });

  it("a rejected infra case is not named as an incident the doctor is sitting out", () => {
    const rejectedInfra = { ...caseOf({ kind: "infra", state: "retired", rejectedAt }) };
    const verdict = decide(probes({ store: storeWith({ "infra:agent-lost": rejectedInfra }) }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).not.toContain("infra:agent-lost");
    expect(verdict.why).toContain("CI is healthy");
  });

  it("but an infra case nobody rejected is still named", () => {
    // The falsifier for the test above: the filter must bite on the rejection,
    // not on the state.
    const verdict = decide(probes({ store: storeWith({ "infra:agent-lost": caseOf({ kind: "infra" }) }) }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("infra:agent-lost");
  });

  it("a rejected infra case is named again once a newer build is red", () => {
    // The gate reads the boundary the same way `mergeCases` does (AC 2), and
    // the infra branch is the one place the gate reads it at all — so this is
    // where the comparison is testable. Same case, same rejection, one build
    // past the boundary: it comes back.
    const held = { ...caseOf({ kind: "infra", state: "retired", rejectedAt }) };
    expect(decide(probes({ store: storeWith({ "infra:agent-lost": held }) })).why).not.toContain("infra:agent-lost");
    const overtaken = { ...held, evidence: [seen(2600), seen(2731)] };
    expect(decide(probes({ store: storeWith({ "infra:agent-lost": overtaken }) })).why).toContain("infra:agent-lost");
  });

  it("does not page an operator about an incident its own doctor rejected", () => {
    // The verdict and the notification must not disagree inside one poll.
    const held = caseOf({ kind: "infra", state: "retired", rejectedAt });
    expect(incidents(storeWith({ "infra:agent-lost": held }))).toEqual([]);
    expect(incidents(storeWith({ "infra:agent-lost": caseOf({ kind: "infra" }) })).map((one) => one.key)).toEqual([
      "infra:agent-lost",
    ]);
  });

  it("a single-occurrence candidate", () => {
    const verdict = decide(probes({ store: storeWith({ [`flake:${FLAKE}`]: caseOf({ state: "candidate" }) }) }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("1 candidate(s) still short of evidence");
  });

  it("an infrastructure case — named, so an idle log says which", () => {
    const verdict = decide(
      probes({ store: storeWith({ "infra:check:Vercel:Account is blocked.": caseOf({ kind: "infra", state: "candidate" }) }) }),
    );
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("infra:check:Vercel:Account is blocked.");
    expect(verdict.why).toContain("cannot fix");
  });

  it("an infrastructure case main has been green since — recovered, not red", () => {
    // loggd, 2026-12-16: the docker and hook incidents of the 14th were still
    // reported as "CI is red" two days later, because a case lives as long as
    // its evidence sits in the 72-hour window.
    const store = {
      ...storeWith({ "infra:bootstrap:docker": caseOf({ kind: "infra", evidence: [seen(2600)] }) }),
      main: { state: "green" as const, since: "2026-12-15T21:52:35.838Z", build: 2700 },
    };
    const verdict = decide(probes({ store }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).not.toContain("red on infrastructure");
    expect(verdict.why).toContain("main is green");
    expect(verdict.why).toContain("recovered: infra:bootstrap:docker");
  });

  it("an infrastructure case with a red build since main went green — still red, recovered ones listed after", () => {
    const store = {
      ...storeWith({
        "infra:bootstrap:checkout": caseOf({ kind: "infra", evidence: [seen(2600), seen(2800)] }),
        "infra:bootstrap:docker": caseOf({ kind: "infra", evidence: [seen(2600)] }),
      }),
      main: { state: "green" as const, since: "2026-12-15T21:52:35.838Z", build: 2700 },
    };
    const verdict = decide(probes({ store }));
    expect(verdict.why).toContain("CI is red on infrastructure this loop cannot fix — infra:bootstrap:checkout; recovered: infra:bootstrap:docker");
  });

  it("an infrastructure case while main is red, or a check case with no builds — never read as recovered", () => {
    const red = { state: "red" as const, since: "", build: 2700 };
    const green = { state: "green" as const, since: "", build: 2700 };
    expect(recovered(caseOf({ kind: "infra", evidence: [seen(2600)] }), red)).toBe(false);
    expect(recovered(caseOf({ kind: "infra", evidence: [{ ...seen(2600), build: 0 }] }), green)).toBe(false);
    expect(recovered(caseOf({ kind: "infra", evidence: [] }), green)).toBe(false);
    expect(recovered(caseOf({ kind: "infra", evidence: [seen(2600)] }), green)).toBe(true);
  });

  it("a case another doctor holds — and it says so rather than 'healthy'", () => {
    const key = `flake:${FLAKE}`;
    const store = storeWith({ [key]: caseOf() });
    expect(decide(probes({ store })).work).toBe(true);
    const verdict = decide(probes({ store, held: [key] }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).toBe(`every case is held by another doctor (${key})`);
  });

  it("a fixed flake with no recurrence boundary to judge against", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf({ state: "fixed", evidence: [seen(2700)] }) });
    expect(decide(probes({ store })).work).toBe(false);
  });

  it("an unreadable registry, whatever the store says", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf() });
    const verdict = decide(probes({ registry: null, store }));
    expect(verdict).toEqual({ work: false, why: "the ci-health registry could not be read", key: null });
  });

  it("a throttled read — before any priority, not after them", () => {
    // Unqualified in the spec, and right: the model would be handed a store
    // whose GitHub half this gate could not refresh.
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf() });
    const verdict = decide(probes({ rateLimited: true, retryAfterSeconds: 45, store }));
    expect(verdict.work).toBe(false);
    expect(verdict.rateLimited).toBe(true);
    expect(verdict.retryAfterSeconds).toBe(45);
    expect(verdict.why).toContain("GitHub asked for 45s");
  });

  it("a throttle even when the doctor's own PR was readable", () => {
    const verdict = decide(
      probes({
        rateLimited: true,
        prs: [{ number: 12, isDraft: false, body: "🤖 Ralph loop — run `r`" }],
      }),
    );
    expect(verdict.work).toBe(false);
  });
});

describe("a probe that could not be read but does not veto", () => {
  it("the pull-request list: a lower priority still wins, with the caveat named", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf() });
    expect(decide(probes({ prs: null, store })).work).toBe(true);
    expect(decide(probes({ prs: null })).why).toContain("open PRs unreadable");
  });

  it("the parked search", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf() });
    expect(decide(probes({ parked: null, store })).work).toBe(true);
    expect(decide(probes({ parked: null })).why).toContain("the parked-ticket search was not run");
  });
});

describe("actionable", () => {
  it("is a fixed flake, or a confirmed one this ticket was not unparked for yet", () => {
    const fixed = storeWith({ [`flake:${FLAKE}`]: caseOf({ state: "fixed" }) });
    expect(actionable(parked(), fixed)?.state).toBe("fixed");

    const confirmed = storeWith({ [`flake:${FLAKE}`]: caseOf({ state: "confirmed" }) });
    expect(actionable(parked(), confirmed)?.state).toBe("confirmed");

    const already = storeWith({
      [`flake:${FLAKE}`]: caseOf({ state: "confirmed" }),
      "parked:1557": caseOf({ kind: "parked", state: "handed-off", unparks: { [`flake:${FLAKE}`]: ["already"] } }),
    });
    expect(actionable(parked(), already)).toBeNull();
  });

  it("does not hand a fixed flake's ticket over again once an unpark or refusal is recorded for it (#640)", () => {
    const withUnparks = (unparks: Case["unparks"]) =>
      storeWith({
        [`flake:${FLAKE}`]: caseOf({ state: "fixed" }),
        "parked:1557": caseOf({ kind: "parked", state: "candidate", rule: FLAKE, unparks }),
      });
    expect(actionable(parked(), withUnparks({ [`flake:${FLAKE}`]: ["2026-09-30T00:00:00.000Z"] }))).toBeNull();
    // Unparked for another flake only: this one is still an opening.
    expect(actionable(parked(), withUnparks({ [`flake:${OTHER}`]: ["2026-09-30T00:00:00.000Z"] }))?.state).toBe("fixed");
    expect(actionable(parked(), withUnparks({}))?.state).toBe("fixed");
  });

  it("is nothing when the block record names no test, or no case matches it", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf() });
    expect(actionable(parked({ testId: null }), store)).toBeNull();
    expect(actionable(parked({ testId: "src/never-seen.test.ts" }), store)).toBeNull();
  });

  it("is nothing for a candidate — the diagnosis is not evidence yet", () => {
    const store = storeWith({ [`flake:${FLAKE}`]: caseOf({ state: "candidate" }) });
    expect(actionable(parked(), store)).toBeNull();
  });
});

describe("incidents", () => {
  it("are one push per signature, keyed by the first build, and only once", () => {
    const store = storeWith({
      "infra:agent-lost": caseOf({ kind: "infra", state: "candidate", evidence: [seen(2700), seen(2650)] }),
      "infra:already-paged": caseOf({ kind: "infra", state: "candidate", notified: "ci-incident:already-paged:1" }),
      [`flake:${FLAKE}`]: caseOf(),
    });
    const raised = incidents(store);
    expect(raised).toHaveLength(1);
    expect(raised[0]!.key).toBe("infra:agent-lost");
    expect(raised[0]!.occurrence).toBe("ci-incident:agent-lost:2650");
    expect(raised[0]!.subject).toContain("agent-lost");
  });
});

describe("checkReadings", () => {
  it("reads the non-Buildkite checks off the pull-request list the gate already has", () => {
    const prs: PullRequestWithChecks[] = [
      {
        number: 1,
        isDraft: false,
        body: null,
        statusCheckRollup: [
          { name: "buildkite/loggd", state: "FAILURE" },
          { name: "Vercel", state: "FAILURE", description: "Account is blocked." },
          { context: "netlify", state: "SUCCESS" },
        ],
      },
    ];
    // Every named check, normalised. Dropping Buildkite is `checkIncidents`'s
    // rule (`classify.ts`), and a second copy of it here is how the two would
    // stop agreeing — so this reads, and that one filters.
    expect(checkReadings(prs)).toEqual([
      { pr: 1, name: "buildkite/loggd", state: "failure", description: "" },
      { pr: 1, name: "Vercel", state: "failure", description: "Account is blocked." },
      { pr: 1, name: "netlify", state: "success", description: "" },
    ]);
    expect(Object.keys(checkIncidents(checkReadings(prs), 1))).toEqual(["infra:check:Vercel:Account is blocked."]);
  });
});

describe("testIdOf", () => {
  it("reads the test a coder's block record quotes, from below its first line", () => {
    // §6's shape: the `blocked:` line, then the quoted failure underneath it.
    expect(testIdOf("blocked: PR #1681 red twice in CI\nunit: FAIL src/a.test.ts > flaps — Error: Test timed out")).toBe(
      "src/a.test.ts > flaps",
    );
  });

  it("falls back to the file when no test title is quoted, and gives up otherwise", () => {
    expect(testIdOf("blocked: src/a.test.ts keeps timing out")).toBe("src/a.test.ts");
    expect(testIdOf("blocked: the host was out of disk")).toBeNull();
  });

  it("is what parkedFrom puts on the ticket", () => {
    const read = parkedFrom(1557, "rafa", [
      { body: "ralph loop starting on this." },
      { body: "blocked: PR #1681 red twice in CI\nunit: FAIL src/a.test.ts > flaps — Error: timeout" },
    ]);
    expect(read.block).toEqual(expect.objectContaining({ kind: "other", pr: 1681 }));
    expect(read.ticket).toEqual({ number: 1557, loop: "rafa", testId: "src/a.test.ts > flaps", parkedOn: "flake" });
  });

  it("reads the reason and the test id off ONE record, not off two comments", () => {
    const read = parkedFrom(1557, "rafa", [
      { body: "blocked: an older block\nunit: FAIL src/old.test.ts > gone — Error: timeout" },
      { body: "needs-migration: draft PR #1242 ready; apply migrations/0062.sql" },
    ]);
    expect(read.block.kind).toBe("migration");
    // The newest record names no test, so the older record's must not leak in —
    // and a ticket waiting on a person is not parked on a flake in any case.
    expect(read.ticket.testId).toBeNull();
  });
});

describe("the lines the supervisor reads", () => {
  // `ralph.sh:1808` and `:1844`, verbatim. A prefix outside that character
  // class, or an em dash written as a hyphen, and the supervisor reads a case
  // of "" — which it then treats as an iteration with no work to do.
  const CASE_LINE = /^[A-Za-z0-9_.-]+: work available — (.*)$/;
  const CONTROL_LINE = /^[A-Za-z0-9_.-]+: control command waiting/;

  it("carry a case the supervisor can read off them", () => {
    const line = outcomeLine("ci-doctor-gate", { kind: "work", case: "Ralph PR #12 to shepherd", fields: { watchPr: 12, held: true } });
    expect(CASE_LINE.exec(line)?.[1]).toBe("Ralph PR #12 to shepherd");
    // And `SHEPHERD_PR`'s own pattern, off the same line.
    expect(/PR #(\d+) to shepherd/.exec(line)?.[1]).toBe("12");
  });

  it("never read as a case when there is none", () => {
    const line = outcomeLine("ci-doctor-gate", { kind: "nothing", reason: "CI is healthy" });
    expect(line).toBe("ci-doctor-gate: nothing to do — CI is healthy");
    expect(CASE_LINE.test(line)).toBe(false);
  });

  it("hand back to the control checkpoint in the shape ralph.sh matches", () => {
    const line = outcomeLine("ci-doctor-gate", { kind: "control" });
    expect(line).toBe("ci-doctor-gate: control command waiting — handing back to the supervisor");
    expect(CONTROL_LINE.test(line)).toBe(true);
    expect(CASE_LINE.test(line)).toBe(false);
  });

  it("prove an idle doctor is alive rather than dead", () => {
    const line = runnerWaitingLine("ci-doctor-gate", "CI is healthy", {
      poll: 7,
      waitingSince: new Date(NOW - 4500_000),
      now: new Date(NOW),
      waitSeconds: 312,
    });
    expect(line).toBe("ci-doctor-gate: CI is healthy at 2026-09-30T10:00:00Z — waiting 312s (poll 7, idle 1h15m)");
    expect(CASE_LINE.test(line)).toBe(false);
  });
});

describe("the poll interval", () => {
  it("prefers what the project configured, then the supervisor's, then 300s", async () => {
    // Read off the first waiting line, with the jitter pinned to none.
    const waited = async (config: unknown, argv: string[]): Promise<string | undefined> => {
      const f = fakeWorld();
      const gate = ciDoctorGate({ poll: scripted([idlePoll(), workPoll(OWN_PR)]).poll, configured: configuredPollSeconds(config), random: () => 0.5 });
      await runGate(gate, argv, f.world);
      return /waiting (\d+)s/.exec(f.out[0] ?? "")?.[1];
    };
    expect(await waited({ ciDoctor: { pollSeconds: 120 } }, ["600"])).toBe("120");
    expect(await waited({}, ["600"])).toBe("600");
    expect(await waited(null, [])).toBe(String(DEFAULT_POLL_SECONDS));
    // Nonsense in either place falls through rather than throwing: a gate that
    // threw every cycle would poll GitHub in a tight loop.
    expect(await waited({ ciDoctor: { pollSeconds: "soon" } }, ["0"])).toBe(String(DEFAULT_POLL_SECONDS));
    expect(configuredPollSeconds({ ciDoctor: { pollSeconds: 120.7 } })).toBe(120);
    expect(configuredPollSeconds({ ciDoctor: { pollSeconds: 0 } })).toBeNull();
    expect(configuredPollSeconds({ ciDoctor: { pollSeconds: Infinity } })).toBeNull();
    expect(configuredPollSeconds(null)).toBeNull();
    // The definition's own interval, used when argv names none.
    expect(ciDoctorGate({ poll: scripted([]).poll, configured: 120 }).defaultPollSeconds).toBe(120);
    expect(ciDoctorGate({ poll: scripted([]).poll, configured: null }).defaultPollSeconds).toBe(DEFAULT_POLL_SECONDS);
  });

  it("jitters ±20% so the doctor drifts off its own coders' beat", () => {
    expect(jittered(300, () => 0)).toBe(240);
    expect(jittered(300, () => 1)).toBe(360);
    expect(jittered(300, () => 0.5)).toBe(300);
    expect(jittered(1, () => 0)).toBe(1);
  });

  it("waits out a throttle by what GitHub asked for, or five minutes", () => {
    expect(throttleWaitSeconds(90)).toBe(90);
    expect(throttleWaitSeconds(null)).toBe(300);
  });
});

describe("small pieces", () => {
  it("weighs a red on main at three ordinary reds and a dequeue at two", () => {
    expect(weigh({ redBuilds: 1, mainReds: 1, dequeues: 1 })).toBe(6);
  });

  it("reads a case key's subject past the first colon only", () => {
    expect(subjectOf("infra:check:Vercel:Account is blocked.")).toBe("check:Vercel:Account is blocked.");
  });

  it("calls nothing but a fixed flake past its boundary a recurrence", () => {
    expect(recurred(caseOf({ state: "fixed", fixedAt: { build: 2600, at: "" }, evidence: [seen(2600)] }))).toBe(false);
    expect(recurred(caseOf({ state: "confirmed", fixedAt: { build: 1, at: "" } }))).toBe(false);
  });

  // The doctor's gate is started by the same `run_intake_gate` pipeline as the
  // coder's, so its parent is an intermediate bash that outlives a killed
  // supervisor. Imported from the gate runner so every gate keeps
  // one definition of liveness (#326).
  it("asks the supervisor's pid, not its own parent, whether the supervisor is gone", async () => {
    expect(supervisorPidFrom({ RALPH_SUPERVISOR_PID: "4321" }, 99)).toBe(4321);
    expect(supervisorGone(process.pid)).toBe(false);
    // Driven through the runner (#320), because the helpers alone would stay
    // green with this gate reverted to `process.ppid` — and a reverted
    // doctor's gate is the whole bug back.
    const f = fakeWorld({ RALPH_SUPERVISOR_PID: "4321" });
    const asked: number[] = [];
    const world: GateWorld = {
      ...f.world,
      ppid: 99,
      supervisorGone: (pid) => {
        asked.push(pid);
        return true;
      },
    };
    const outcome = await runGate(ciDoctorGate({ poll: scripted([idlePoll()]).poll, configured: null }), ["60"], world);
    expect(outcome).toEqual({ kind: "orphaned", pid: 4321 });
    expect(asked).toEqual([4321]);
    // And `main` runs that runner, not a wait of its own.
    const source = readFileSync(join(__dirname, "gate.ts"), "utf8");
    expect(source).toContain("await gateMain(");
    expect(source).not.toContain("process.ppid");
  });

});

describe("a red run and a rejection keyed on the failure signature (#57)", () => {
  const STEP = "production-migrations";
  const RUN_RULE = `red on every build of ${STEP} since #41 (20 builds)`;
  const outage = (build: number): Evidence =>
    seen(build, { kind: "assertion", step: STEP, line: `error: XX000 database unreachable at 2026-09-${10 + (build % 20)}T01:00:00Z` });
  const signatures = [failureSignature("assertion", outage(2600).line)];
  const rejectedAt = { build: 2600, at: "2026-09-30T08:00:00.000Z", reason: "the database is down", signatures };
  const record = (number: number, steps: Record<string, string>, over: Partial<BuildRecord> = {}): BuildRecord => ({
    number,
    branch: "main",
    commit: `c${number}`,
    state: Object.values(steps).every((state) => state === "passed") ? "passed" : "failed",
    source: "webhook",
    createdAt: "2026-09-30T09:00:00.000Z",
    startedAt: "2026-09-30T09:00:00.000Z",
    finishedAt: "2026-09-30T09:10:00.000Z",
    pr: null,
    prs: [],
    steps,
    tree: null,
    parent: null,
    sincePrevious: null,
    changedFiles: null,
    branchPaths: null,
    ...over,
  });
  /** A rejected flake case folded against a proposal carrying `evidence`, as a scan would. */
  const folded = (evidence: Evidence[]): CiHealthStore => {
    const key = `flake:${FLAKE}`;
    const store = storeWith({ [key]: caseOf({ state: "retired", evidence: [outage(2600)], rejectedAt }) });
    store.builds = evidence.map((one) => record(one.build, { [STEP]: "failed" }));
    mergeCases(store, { cases: { [key]: caseOf({ evidence }) }, main: emptyStore().main });
    return store;
  };

  it("names a red run's step and length when it is the only thing red", () => {
    const run = caseOf({ kind: "infra", rule: RUN_RULE, redRun: { step: STEP, since: 41, builds: 20 } });
    const verdict = decide(probes({ store: storeWith({ [`infra:red-run:${STEP}`]: run }) }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain(`infra:red-run:${STEP} (${RUN_RULE})`);
  });

  it("pages a red run with its rule, under the same occurrence key", () => {
    const run = caseOf({ kind: "infra", evidence: [outage(42)], rule: RUN_RULE, redRun: { step: STEP, since: 41, builds: 20 } });
    const [raised] = incidents(storeWith({ [`infra:red-run:${STEP}`]: run }));
    expect(raised!.occurrence).toBe(`ci-incident:red-run:${STEP}:42`);
    expect(raised!.body).toContain(`\n${RUN_RULE}\n`);
  });

  it("does not offer a rejected flake whose newer reds carry the same signature", () => {
    const store = folded([outage(2600), outage(2601), outage(2602)]);
    expect(store.cases[`flake:${FLAKE}`]).toMatchObject({ state: "retired", rejectedAt: { build: 2600 } });
    const verdict = decide(probes({ store }));
    expect(verdict.work).toBe(false);
    expect(verdict.why).not.toContain("confirmed flake");
  });

  it("offers it again once a newer red carries a new signature", () => {
    const store = folded([outage(2600), { ...outage(2601), line: "error: 08006 connection reset" }]);
    expect(store.cases[`flake:${FLAKE}`]?.rejectedAt).toBeNull();
    expect(decide(probes({ store })).why).toBe(`confirmed flake ${FLAKE} — 72h cost 1`);
  });

  it("names a rejected infra case again once its step passed on a tested build since the boundary", () => {
    const held = caseOf({ kind: "infra", state: "retired", evidence: [outage(2600), outage(2610)], rejectedAt });
    const store = storeWith({ "infra:agent-lost": held });
    store.builds = [record(2605, { [STEP]: "failed" })];
    expect(decide(probes({ store })).why).not.toContain("infra:agent-lost");
    // A scheduled run is not a tested build: it lifts nothing.
    store.builds = [record(2605, { [STEP]: "passed" }, { source: "schedule" })];
    expect(decide(probes({ store })).why).not.toContain("infra:agent-lost");
    store.builds = [record(2605, { [STEP]: "passed" })];
    expect(decide(probes({ store })).why).toContain("infra:agent-lost");
  });

  it("still offers an alternating flake confirmed as today", () => {
    // Green, red, green, red on one tree: both colours, and no red run.
    const store = emptyStore();
    store.builds = [2600, 2601, 2602, 2603].map((number) =>
      record(number, { [STEP]: number % 2 === 0 ? "passed" : "failed" }, { tree: "T" }),
    );
    store.failures = [2601, 2603].map((number) => ({
      testId: FLAKE,
      file: "src/a.test.ts",
      build: number,
      branch: "main",
      commit: `c${number}`,
      job: `j${number}`,
      step: STEP,
      kind: "timeout",
      line: "FAIL src/a.test.ts > flaps — Error: Test timed out in 5000ms",
      finishedAt: "2026-09-30T09:10:00.000Z",
      retried: false,
    }));
    mergeCases(store, classify(store, NOW));
    expect(store.cases[`flake:${FLAKE}`]).toMatchObject({ state: "confirmed" });
    expect(store.cases[`flake:${FLAKE}`]?.rule).toContain("same tree, both colours");
    expect(decide(probes({ store })).why.startsWith(`confirmed flake ${FLAKE} — `)).toBe(true);
  });
});

/* --------------------------------------------------------------------------
 * The gate on the runner (#320), in process: a fake clock that moves only when
 * the runner naps, and a scripted poll in place of GitHub.
 * ----------------------------------------------------------------------- */

const START = new Date("2026-12-08T12:00:00Z");

function fakeWorld(env: NodeJS.ProcessEnv = {}): { world: GateWorld; out: string[]; err: string[]; naps: number[] } {
  let clock = START.getTime();
  const out: string[] = [];
  const err: string[] = [];
  const naps: number[] = [];
  const world: GateWorld = {
    now: () => new Date(clock),
    nap: async (seconds) => {
      naps.push(seconds);
      clock += seconds * 1000;
    },
    controlPending: () => false,
    supervisorGone: () => false,
    env,
    ppid: 1,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  return { world, out, err, naps };
}

const retried = (outcome: RetryResult["outcome"], why: string): RetryResult => ({ outcome, why, retried: null, ghCalls: 0 });

function idlePoll(over: Partial<Verdict> = {}, retry: RetryResult | null = null): Omit<Polled, "cached"> {
  return { verdict: { work: false, why: "CI is healthy", key: null, ...over }, calls: 0, retried: retry };
}

function workPoll(verdict: Verdict, retry: RetryResult | null = null): Omit<Polled, "cached"> {
  return { verdict, calls: 0, retried: retry };
}

/**
 * A poll that answers from a script, stamping each answer with a cache of its
 * own so a test can see which cache the next poll was handed. A script that
 * runs out throws, which a blocking run logs and a single ask reports broken;
 * every test below ends on work or `--once` before that.
 */
function scripted(script: Omit<Polled, "cached">[]): { poll: (cached: Cached) => Promise<Polled>; received: Cached[] } {
  const received: Cached[] = [];
  return {
    received,
    poll: async (cached) => {
      received.push(cached);
      const step = script[received.length - 1];
      if (step === undefined) throw new Error("script exhausted");
      return { ...step, cached: { prs: null, registry: null, open: [{ number: received.length, loop: "ralph" }] } };
    },
  };
}

const OWN_PR: Verdict = { work: true, why: "Ralph PR #12 to shepherd", key: null, fields: { watchPr: 12, held: true } };

describe("the gate on the runner (#320)", () => {
  it("hands each poll the read cache the previous poll returned", async () => {
    const f = fakeWorld();
    const s = scripted([idlePoll(), idlePoll(), workPoll(OWN_PR)]);
    await runGate(ciDoctorGate({ poll: s.poll, configured: null, random: () => 0.5 }), ["60"], f.world);
    expect(s.received).toEqual([
      noCache(),
      { prs: null, registry: null, open: [{ number: 1, loop: "ralph" }] },
      { prs: null, registry: null, open: [{ number: 2, loop: "ralph" }] },
    ]);
  });

  it("prints a retry line when it changes, not when it repeats", async () => {
    const f = fakeWorld();
    const busy = retried("busy", "another doctor holds the retry");
    const s = scripted([idlePoll({}, busy), idlePoll({}, busy), idlePoll(), idlePoll({}, busy), workPoll(OWN_PR)]);
    const outcome = await runGate(ciDoctorGate({ poll: s.poll, configured: null, random: () => 0.5 }), ["60"], f.world);
    finishGate("ci-doctor-gate", outcome, f.world);
    const BUSY = "ci-doctor-gate: retry busy — another doctor holds the retry";
    expect(f.out.map((line) => (line.startsWith("ci-doctor-gate: CI is healthy") ? "waiting" : line))).toEqual([
      BUSY,
      "waiting",
      // Repeated: not printed.
      "waiting",
      // No retry ran: nothing printed, and the memory resets.
      "waiting",
      // So the same answer again is news.
      BUSY,
      "waiting",
      "ci-doctor-gate: work available — Ralph PR #12 to shepherd",
    ]);
  });

  it("prints the retry line on a single ask, before the verdict", async () => {
    const f = fakeWorld();
    const s = scripted([idlePoll({}, retried("none", "nothing to retry"))]);
    const status = finishGate("ci-doctor-gate", await runGate(ciDoctorGate({ poll: s.poll, configured: null }), ["--once"], f.world), f.world);
    expect(status).toBe(1);
    expect(f.out).toEqual(["ci-doctor-gate: retry none — nothing to retry", "ci-doctor-gate: nothing to do — CI is healthy"]);
    expect(f.naps).toEqual([]);
  });

  it("reports a throwing poll on a single ask as broken, exit 2", async () => {
    const f = fakeWorld();
    const status = finishGate("ci-doctor-gate", await runGate(ciDoctorGate({ poll: scripted([]).poll, configured: null }), ["--once"], f.world), f.world);
    expect(status).toBe(2);
    expect(f.err).toEqual(["script exhausted"]);
    expect(f.out).toEqual([]);
  });

  const UNREAD = { RALPH_SECRET_REREAD: "1", RALPH_ROLE_SECRETS_GATE: "GH_TOKEN", RALPH_ROLE_SECRETS_UNREAD: "GH_TOKEN" };

  it("waits out a throwing poll on the configured, jittered interval, not argv's", async () => {
    const f = fakeWorld(UNREAD);
    const outcome = await runGate(ciDoctorGate({ poll: scripted([]).poll, configured: 60, random: () => 0 }), ["300"], f.world);
    finishGate("ci-doctor-gate", outcome, f.world);
    expect(f.out).toEqual([
      "ci-doctor-gate: the poll failed: script exhausted at 2026-12-08T12:00:00Z — waiting 48s (poll 1, idle 0s)",
      "ci-doctor-gate: secret re-read due — handing back to the supervisor — poll again in 48s — after poll 1",
    ]);
  });

  it("waits out a throttled poll by what GitHub asked for, in the waiting line and the hand-back", async () => {
    const f = fakeWorld(UNREAD);
    const s = scripted([idlePoll({ why: "GitHub rate-limited the doctor's read (GitHub asked for 90s)", rateLimited: true, retryAfterSeconds: 90 })]);
    const outcome = await runGate(ciDoctorGate({ poll: s.poll, configured: null, random: () => 0 }), ["300"], f.world);
    expect(finishGate("ci-doctor-gate", outcome, f.world)).toBe(0);
    expect(f.out).toEqual([
      "ci-doctor-gate: GitHub rate-limited the doctor's read (GitHub asked for 90s) at 2026-12-08T12:00:00Z — waiting 90s (poll 1, idle 0s)",
      "ci-doctor-gate: secret re-read due — handing back to the supervisor — poll again in 90s — after poll 1",
    ]);
  });

  it("jitters a normal poll's wait, in the waiting line and the hand-back", async () => {
    const f = fakeWorld(UNREAD);
    const outcome = await runGate(ciDoctorGate({ poll: scripted([idlePoll()]).poll, configured: null, random: () => 0 }), ["300"], f.world);
    finishGate("ci-doctor-gate", outcome, f.world);
    expect(f.out).toEqual([
      "ci-doctor-gate: CI is healthy at 2026-12-08T12:00:00Z — waiting 240s (poll 1, idle 0s)",
      "ci-doctor-gate: secret re-read due — handing back to the supervisor — poll again in 240s — after poll 1",
    ]);
  });

  it("describes every case by fields, marking only its own PR and its own claim", async () => {
    const outcomeOf = async (verdict: Verdict) => {
      const f = fakeWorld();
      return runGate(ciDoctorGate({ poll: scripted([workPoll(verdict)]).poll, configured: null }), [], f.world);
    };
    expect(await outcomeOf(OWN_PR)).toEqual({ kind: "work", case: "Ralph PR #12 to shepherd", fields: { watchPr: 12, held: true } });
    const claim: Verdict = { work: true, why: "issue #901 carries this loop's unfinished claim", key: null, fields: { held: true } };
    expect(await outcomeOf(claim)).toEqual({ kind: "work", case: claim.why, fields: { held: true } });
    const regression: Verdict = { work: true, why: `regression on main — ${FLAKE} has no open ci-health issue`, key: `regression:${FLAKE}` };
    const outcome = await outcomeOf(regression);
    expect(outcome).toEqual({ kind: "work", case: regression.why, fields: {} });
    const text = outcomeFileText("ci-doctor-gate", outcome) ?? "";
    expect(text.split("\n")).toContain("fields=yes");
    expect(text).not.toMatch(/^watch_pr=/m);
    expect(text).not.toMatch(/^held=/m);
  });
});
