// @vitest-environment node
/**
 * felipearos/ralph#246's acceptance criteria for `pr-medic/gate.ts`:
 *
 *  AC 1 — each exclusion, through a fake `gh`: draft, agent branch,
 *         non-matching branch, quiet period, `medi-blocked`, a held
 *         `medi-wip`, the push cap.
 *  AC 2 — a PR red only on a known flake gets at most one retry per head
 *         commit and no iteration.
 *  AC 3 — two gates racing for one PR: exactly one claims it.
 *  AC 4 — `--once` prints the verdict for the operator, like the doctor's.
 *
 * The ci-health store is REAL (a temp file and the real `withStore`), because
 * the GitHub ledger and the retry's once-per-head record are claims on that
 * file. `gh` is a fake hub that keeps the pull requests' labels, so a claim is
 * an assertion over the label it left behind rather than over a call list.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { Build, Fetcher } from "../ci/bk-log";
import { buildkiteCancelProbe } from "../ci/ci-queue-probe";
import { throttleWaitSeconds } from "../ci-doctor/wait-policy";
import type { Ran } from "../ci-doctor/gh";
import { retryHead, retryPath, type HeadRetryResult, type RetryDeps } from "../ci-doctor/retry";
import { GH_CALLS_PER_HOUR, readStore, withStore, type MedicWait } from "../ci-doctor/store";
import {
  claimLease,
  currentLeaseOf,
  leaseBlocksClaim,
  readLeaseStore,
  renewLease,
  writeLeaseStore,
  type LeaseStore,
} from "../claims/claim-lease";
import { withClaimLock } from "../frontier/next-tasks";
import { finishGate, outcomeFileText, runGate, type GateWorld } from "../loop/gate-runner";
import { parseProjectConfig } from "../loop/project-config";
import { subprocessSuite } from "../test-support/test-timeouts";
import { adoptionMarker, type Unattended } from "./adoption";
import type { KnownVerdict } from "./known-red";
import {
  CLAIM_CALLS,
  assess,
  caseText,
  idleWhy,
  medicPushes,
  noCache,
  poll,
  prMedicGate,
  reasonOf,
  rulesFrom,
  throttledWhy,
  verdictLine,
  type Cached,
  type Polled,
  type OperatorPr,
  type PollDeps,
  type Rules,
  type Verdict,
} from "./gate";
import { newestWait, waitMarker } from "./waiting";

const T0 = Date.parse("2026-10-07T12:00:00.000Z");
const HEAD = "a".repeat(40);
const OLD = new Date(T0 - 60 * 60_000).toISOString();

const RULES: Rules = {
  loop: "medi",
  loops: ["ralph", "rafa", "medi", "mede"],
  medics: ["medi", "mede"],
  branches: ["felipearosr/*"],
  quietMinutes: 15,
  maxPushes: 3,
  requiredChecks: ["buildkite/loggd"],
  rescues: true,
};

/** An unattended set naming `loops`, each failed an hour ago. */
const unattended = (...loops: string[]): Unattended =>
  new Map(loops.map((loop) => [loop, { loop, stopKind: "failed" as const, downSince: OLD }]));

const RED = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "FAILURE", targetUrl: null }];
const GREEN = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "SUCCESS", targetUrl: null }];
const PENDING = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "PENDING", targetUrl: null }];

const operator = { oid: "o".repeat(40), committedDate: OLD, messageBody: "operator work" };
const medic = (n: number) => ({ oid: `${n}`.repeat(40).slice(0, 40), committedDate: OLD, messageBody: `fix\n\nPr-Medic: medi` });

/** A red, ready, quiet operator PR — a case — unless `over` says otherwise. */
const pr = (over: Partial<OperatorPr> = {}): OperatorPr => ({
  number: 2197,
  isDraft: false,
  headRefName: "felipearosr/thing",
  headRefOid: HEAD,
  mergeStateStatus: "CLEAN",
  labels: [],
  statusCheckRollup: RED,
  commits: [{ ...operator, oid: HEAD }],
  ...over,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "medic-gate-"));
  dirs.push(dir);
  return dir;
};

const ok = (value: unknown): Ran => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });
const fail = (stderr: string): Ran => ({ ok: false, stdout: "", stderr });

/** The GraphQL answer that lists `prs`: the inverse of `parseOpenPrs`. */
const listAnswer = (prs: OperatorPr[]) => ({
  data: {
    repository: {
      pullRequests: {
        nodes: prs.map(({ labels = [], commits = [], statusCheckRollup: checks = [], ...rest }) => ({
          ...rest,
          labels: { nodes: labels },
          commits: { nodes: commits.map((commit) => ({ commit })) },
          head: { nodes: [{ commit: { statusCheckRollup: checks.length === 0 ? null : { contexts: { nodes: checks.map(apiCheck) } } } }] },
        })),
      },
    },
  },
});
const apiCheck = (check: unknown): unknown => {
  const { startedAt, ...rest } = check as Record<string, unknown>;
  if (rest.__typename === "StatusContext") return { ...rest, createdAt: startedAt };
  return { ...rest, startedAt, conclusion: rest.conclusion === "" ? null : rest.conclusion };
};

const isList = (args: string[]): boolean => args[0] === "api" && args[1] === "graphql";
/** The same, of a logged call. */
const listCall = (call: string): boolean => call.startsWith("api graphql ");

/**
 * GitHub, as far as the gate sees it: the open PRs, whose labels a claim
 * edits. Every call yields first, so two gates polled with `Promise.all`
 * genuinely interleave rather than running one after the other.
 */
function hub(prs: OperatorPr[], over: { fail?: (args: string[]) => Ran | null } = {}) {
  const calls: string[] = [];
  const byNumber = new Map(prs.map((one) => [one.number, structuredClone(one)]));
  const comments = new Map<number, { body: string }[]>();
  const closed = new Map<number, "MERGED" | "CLOSED">();
  const gh = async (args: string[]): Promise<Ran> => {
    await new Promise((done) => setImmediate(done));
    calls.push(args.join(" "));
    const forced = over.fail?.(args);
    if (forced) return forced;
    if (isList(args)) return ok(listAnswer([...byNumber.values()].filter((one) => !closed.has(one.number))));
    const one = byNumber.get(Number(args[2]));
    if (one === undefined) return fail("no such PR");
    if (args[1] === "view") {
      const live = { state: closed.get(one.number) ?? "OPEN", isDraft: one.isDraft, headRefOid: one.headRefOid, labels: one.labels };
      return ok({
        ...live,
        ...(args[4]?.includes("comments") ? { comments: comments.get(one.number) ?? [] } : {}),
        ...(args[4]?.includes("statusCheckRollup") ? { statusCheckRollup: one.statusCheckRollup } : {}),
      });
    }
    if (args[1] === "comment" && args[3] === "--body") {
      comments.set(one.number, [...(comments.get(one.number) ?? []), { body: args[4]! }]);
      return ok({});
    }
    if (args[1] === "edit") {
      let names = (one.labels ?? []).map((l) => l.name);
      for (let index = 3; index < args.length; index += 2) {
        const [flag, label] = [args[index], args[index + 1]!];
        names = names.filter((name) => name !== label);
        if (flag === "--add-label") names.push(label);
      }
      one.labels = names.map((name) => ({ name }));
      return ok({});
    }
    return fail(`unexpected ${args.join(" ")}`);
  };
  return {
    gh,
    calls,
    labels: (n: number) => (byNumber.get(n)?.labels ?? []).map((l) => l.name),
    comments: (n: number) => comments.get(n) ?? [],
    /** The PR as the next list will read it. */
    listed: (n: number) => structuredClone(byNumber.get(n)!),
    close: (n: number, state: "MERGED" | "CLOSED" = "MERGED") => closed.set(n, state),
    reopen: (n: number) => closed.delete(n),
    /** Change a PR behind the gate's back, as a push or a label by hand does. */
    change: (n: number, over: Partial<OperatorPr>) => Object.assign(byNumber.get(n)!, over),
    say: (n: number, body: string) => comments.set(n, [...(comments.get(n) ?? []), { body }]),
  };
}

const unknown = async (): Promise<KnownVerdict> => ({ kind: "unknown", why: "not a known flake" });

function wire(gh: PollDeps["gh"], over: Partial<PollDeps> & { store?: string } = {}): PollDeps {
  const dir = over.store ?? scratch();
  return {
    gh,
    now: () => T0,
    storePath: join(dir, "ci-health.json"),
    rules: RULES,
    known: unknown,
    withLock: (critical) => critical(),
    unattended: () => null,
    ...over,
  };
}


// The `--once` tests spawn the gate with bun, which may spawn bun again for
// the unattended read.
subprocessSuite("runs pr-medic/gate.ts through bun");

describe("assess — each exclusion", () => {
  const why = (one: OperatorPr, rules: Rules = RULES): string => {
    const result = assess(one, rules, T0);
    return result.kind === "skip" ? result.why : `case: ${result.reason}`;
  };

  it("takes a red, ready, quiet operator PR, and a conflicting one whatever its checks", () => {
    expect(why(pr())).toBe("case: red: buildkite/loggd");
    expect(why(pr({ mergeStateStatus: "DIRTY", statusCheckRollup: GREEN }))).toBe("case: conflicting");
    expect(why(pr({ mergeStateStatus: "DIRTY" }))).toBe("case: conflicting; red: buildkite/loggd");
  });

  it("skips a draft", () => {
    expect(why(pr({ isDraft: true }))).toBe("draft");
  });

  it("skips an agent's branch, even one a careless glob would match, while its loop is attended", () => {
    expect(why(pr({ headRefName: "rafa/2197-thing" }))).toBe("rafa/2197-thing is the rafa loop's branch");
    expect(why(pr({ headRefName: "medi/x" }), { ...RULES, branches: ["**"] })).toBe("medi/x is the medi loop's branch");
    // A known unattended set that does not name the owner changes nothing.
    const others = assess(pr({ headRefName: "rafa/2197-thing" }), RULES, T0, unattended("ralph"));
    expect(others).toMatchObject({ kind: "skip", why: "rafa/2197-thing is the rafa loop's branch", operator: false });
  });

  it("skips a branch no prMedic.branches glob matches", () => {
    expect(why(pr({ headRefName: "renovate/react-19" }))).toBe("renovate/react-19 matches no prMedic.branches glob");
    // `*` is one segment in the harness's dialect.
    expect(why(pr({ headRefName: "felipearosr/a/b" }))).toContain("matches no prMedic.branches glob");
  });

  it("skips a head commit younger than the quiet period", () => {
    const young = new Date(T0 - 5 * 60_000).toISOString();
    expect(why(pr({ commits: [{ ...operator, oid: HEAD, committedDate: young }] }))).toBe("pushed 5m ago (quiet for 15m)");
    expect(why(pr({ commits: [] }))).toBe("its head commit's time could not be read");
  });

  it("stops at 20 medic pushes when maxPushes is above that, the most the list can show (#1073)", async () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as object;
    const config = parseProjectConfig(JSON.stringify({ ...fixture, prMedic: { branches: ["felipearosr/*"], maxPushes: 50 } }));
    const rules: Rules = { ...RULES, maxPushes: rulesFrom(config, "medi").maxPushes };
    expect(rules.maxPushes).toBe(20);
    const pushed = (count: number) => pr({ commits: [operator, ...Array.from({ length: count }, () => ({ ...medic(1), oid: HEAD }))].slice(-20) });
    expect(why(pushed(19), rules)).toBe("case: red: buildkite/loggd");
    expect(why(pushed(25), rules)).toBe("20 medic pushes since the operator's last (cap 20)");
  });

  it("skips a PR any medic labelled blocked", () => {
    expect(why(pr({ labels: [{ name: "medi-blocked" }] }))).toBe("labelled medi-blocked");
    expect(why(pr({ labels: [{ name: "mede-blocked" }] }))).toBe("labelled mede-blocked");
  });

  it("skips a PR another medic holds, and resumes one this loop holds", () => {
    expect(why(pr({ labels: [{ name: "mede-wip" }] }))).toBe("held by mede-wip");
    const mine = assess(pr({ labels: [{ name: "medi-wip" }] }), RULES, T0);
    expect(mine).toMatchObject({ kind: "case", resumed: true });
    // Both: roster order decides, so exactly one of the two takes it.
    const both = pr({ labels: [{ name: "medi-wip" }, { name: "mede-wip" }] });
    expect(assess(both, RULES, T0)).toMatchObject({ kind: "case", resumed: true });
    expect(assess(both, { ...RULES, loop: "mede" }, T0)).toMatchObject({ kind: "skip", why: "held by medi-wip" });
  });

  it("skips a PR whose medic pushes since the operator's last reached the cap", () => {
    const capped = pr({ commits: [operator, medic(1), medic(2), { ...medic(3), oid: HEAD }] });
    expect(medicPushes(capped)).toBe(3);
    expect(why(capped)).toBe("3 medic pushes since the operator's last (cap 3)");
    // An operator push on top clears the count.
    const cleared = pr({ commits: [operator, medic(1), medic(2), medic(3), { ...operator, oid: HEAD }] });
    expect(medicPushes(cleared)).toBe(0);
    expect(why(cleared)).toBe("case: red: buildkite/loggd");
  });

  it("skips a green PR and one still running, and resumes its own claim only once CI has spoken", () => {
    expect(why(pr({ statusCheckRollup: GREEN }))).toBe("green");
    expect(why(pr({ statusCheckRollup: PENDING }))).toBe("buildkite/loggd still running");
    // A required check that has not reported at all is pending, not green.
    expect(why(pr({ statusCheckRollup: [] }))).toBe("buildkite/loggd still running");
    const held = { labels: [{ name: "medi-wip" }] };
    expect(why(pr({ ...held, statusCheckRollup: PENDING }))).toBe("this loop's claim; buildkite/loggd still running");
    expect(why(pr({ ...held, statusCheckRollup: GREEN }))).toBe("case: green");
  });

  it("skips an agent's draft as no operator PR at all", () => {
    const draft = assess(pr({ headRefName: "rafa/12-x", isDraft: true }), RULES, T0, unattended("rafa"));
    expect(draft).toMatchObject({ kind: "skip", why: "draft", operator: false });
    expect(idleWhy([draft], [])).toBe("no open operator pull request");
    expect(assess(pr({ isDraft: true }), RULES, T0)).toMatchObject({ kind: "skip", why: "draft", operator: true });
  });

  it("spells the reason the supervisor exports", () => {
    expect(reasonOf(["buildkite/loggd", "Vercel"], false)).toBe("red: buildkite/loggd, Vercel");
    expect(reasonOf([], true)).toBe("conflicting");
    expect(reasonOf([], false, ["build 1", "build 2"])).toBe("cancelled: build 1, build 2");
  });
});

describe("assess — adopting an unattended loop's PR (#425)", () => {
  const RAFA = "rafa/12-x";
  const loopPr = (over: Partial<OperatorPr> = {}): OperatorPr => pr({ headRefName: RAFA, ...over });
  const held = { labels: [{ name: "medi-wip" }] };
  const why = (one: OperatorPr, set: Unattended | null, rules: Rules = RULES): string => {
    const result = assess(one, rules, T0, set);
    return result.kind === "skip" ? result.why : `case: ${result.reason}`;
  };

  it("adopts an unattended owner's red PR, and a conflicting one", () => {
    const red = assess(loopPr(), RULES, T0, unattended("rafa"));
    expect(red).toMatchObject({
      kind: "case",
      reason: "adopted from rafa; red: buildkite/loggd",
      owner: "rafa",
      adopted: { loop: "rafa", stopKind: "failed" },
      handback: false,
      resumed: false,
    });
    const dirty = loopPr({ mergeStateStatus: "DIRTY", statusCheckRollup: GREEN });
    expect(why(dirty, unattended("rafa"))).toBe("case: adopted from rafa; conflicting");
  });

  it("adopts past the prMedic.branches glob, which a loop's branch never consults", () => {
    expect(why(loopPr(), unattended("rafa"), { ...RULES, branches: ["nothing/*"] })).toBe(
      "case: adopted from rafa; red: buildkite/loggd",
    );
  });

  it("skips an unattended owner's PR the operator's exclusions would skip", () => {
    const set = unattended("rafa");
    expect(why(loopPr({ statusCheckRollup: GREEN }), set)).toBe("green");
    expect(why(loopPr({ statusCheckRollup: PENDING }), set)).toBe("buildkite/loggd still running");
    expect(why(loopPr({ isDraft: true }), set)).toBe("draft");
    expect(why(loopPr({ isDraft: true, ...held }), set)).toBe("draft");
    expect(why(loopPr({ labels: [{ name: "medi-blocked" }] }), set)).toBe("labelled medi-blocked");
    expect(why(loopPr({ labels: [{ name: "mede-wip" }] }), set)).toBe("held by mede-wip");
    const young = new Date(T0 - 5 * 60_000).toISOString();
    expect(why(loopPr({ commits: [{ ...operator, oid: HEAD, committedDate: young }] }), set)).toBe(
      "pushed 5m ago (quiet for 15m)",
    );
    const capped = loopPr({ commits: [operator, medic(1), medic(2), { ...medic(3), oid: HEAD }] });
    expect(why(capped, set)).toBe("3 medic pushes since the operator's last (cap 3)");
  });

  it("resumes an adopted PR whatever its colour while the owner stays away", () => {
    const set = unattended("rafa");
    const green = assess(loopPr({ ...held, statusCheckRollup: GREEN }), RULES, T0, set);
    expect(green).toMatchObject({ kind: "case", reason: "adopted from rafa; green", resumed: true, adopted: null, handback: false });
    expect(why(loopPr(held), set)).toBe("case: adopted from rafa; red: buildkite/loggd");
    expect(why(loopPr({ ...held, statusCheckRollup: PENDING }), set)).toBe("this loop's claim; buildkite/loggd still running");
  });

  it("hands an adopted PR back once its owner is no longer unattended, whatever CI says", () => {
    for (const rollup of [RED, GREEN, PENDING]) {
      const back = assess(loopPr({ ...held, statusCheckRollup: rollup }), RULES, T0, unattended());
      expect(back).toMatchObject({ kind: "case", reason: "handback: rafa is back", handback: true, resumed: true, owner: "rafa" });
    }
  });

  it("hands nothing back when the unattended set could not be read", () => {
    const unread = assess(loopPr(held), RULES, T0, null);
    expect(unread).toMatchObject({ kind: "case", reason: "adopted from rafa; red: buildkite/loggd", handback: false, resumed: true });
    // Nor adopts anything new.
    expect(why(loopPr(), null)).toBe(`${RAFA} is the rafa loop's branch`);
  });
});

describe("assess — a PR its loop handed to the merge queue (merge-rescue)", () => {
  const rescue = (over: Partial<OperatorPr> = {}, ...labels: string[]): OperatorPr =>
    pr({ headRefName: "rafa/12-x", labels: ["merge-handoff", "merge-rescue", ...labels].map((name) => ({ name })), ...over });
  const why = (one: OperatorPr, set: Unattended | null = unattended()): string => {
    const result = assess(one, RULES, T0, set);
    return result.kind === "skip" ? result.why : `case: ${result.reason}`;
  };

  it("adopts it whether its owner is up, down or unread", () => {
    for (const set of [unattended(), unattended("rafa"), null]) {
      expect(assess(rescue(), RULES, T0, set)).toMatchObject({ kind: "case", owner: "rafa", adopted: "rescue", handback: false });
      expect(why(rescue(), set)).toBe("case: adopted from rafa; red: buildkite/loggd");
      expect(why(rescue({ statusCheckRollup: GREEN, mergeStateStatus: "DIRTY" }), set)).toBe("case: adopted from rafa; conflicting");
      expect(why(rescue({ statusCheckRollup: GREEN }), set)).toBe("case: adopted from rafa; dequeued");
    }
  });

  it("waits for its checks, and touches no hand-off it was not asked about", () => {
    expect(why(rescue({ statusCheckRollup: PENDING }))).toBe("buildkite/loggd still running");
    expect(why(pr({ headRefName: "rafa/12-x", labels: [{ name: "merge-handoff" }] }))).toBe("rafa/12-x is the rafa loop's branch");
    expect(why(rescue({ isDraft: true }))).toBe("draft");
    expect(why(pr({ headRefName: "rafa/12-x", labels: [{ name: "merge-rescue" }] }))).toBe("rafa/12-x is the rafa loop's branch");
    expect(why(rescue({}, "medi-blocked"))).toBe("labelled medi-blocked");
  });

  it("resumes it without a hand-back, and calls it green only once the medic pushed", () => {
    expect(why(rescue({ statusCheckRollup: GREEN }, "medi-wip"))).toBe("case: adopted from rafa; dequeued");
    const pushed = [{ ...operator }, { ...medic(1), oid: HEAD }];
    expect(why(rescue({ statusCheckRollup: GREEN, commits: pushed }, "medi-wip"))).toBe("case: adopted from rafa; green");
    expect(why(rescue({}, "medi-wip"))).toBe("case: adopted from rafa; red: buildkite/loggd");
  });

  it("is its owner's alone once the project turned the hand-off off, and one already held is handed back", () => {
    const off = { ...RULES, rescues: false };
    expect(assess(rescue(), off, T0, new Map())).toMatchObject({ kind: "skip", why: "rafa/12-x is the rafa loop's branch" });
    expect(assess(rescue({}, "medi-wip"), off, T0, new Map())).toMatchObject({ kind: "case", handback: true });
  });

  it("takes a rescue only while the project hands off and this medic was started with it", () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as object;
    const config = parseProjectConfig(JSON.stringify({ ...fixture, mergeHandoff: {} }));
    // Loggd hands off itself: JSON.stringify drops the undefined block.
    const off = parseProjectConfig(JSON.stringify({ ...fixture, mergeHandoff: undefined }));
    expect(rulesFrom(config, "medi", { RALPH_MERGE_HANDOFF_MAX: "2" }).rescues).toBe(true);
    for (const env of [{ RALPH_MERGE_HANDOFF_MAX: "" }, {}]) expect(rulesFrom(config, "medi", env).rescues).toBe(false);
    expect(rulesFrom(off, "medi", { RALPH_MERGE_HANDOFF_MAX: "2" }).rescues).toBe(false);
  });
});

describe("poll — the exclusions through a fake gh", () => {
  const cases: [string, Partial<OperatorPr>, string][] = [
    ["draft", { isDraft: true }, "draft"],
    ["agent branch", { headRefName: "ralph/2197-x" }, "no open operator pull request"],
    ["non-matching branch", { headRefName: "dependabot/npm/x" }, "no open operator pull request"],
    ["quiet period", { commits: [{ ...operator, oid: HEAD, committedDate: new Date(T0 - 60_000).toISOString() }] }, "pushed 1m ago"],
    ["medi-blocked", { labels: [{ name: "medi-blocked" }] }, "labelled medi-blocked"],
    ["held medi-wip", { labels: [{ name: "mede-wip" }] }, "held by mede-wip"],
    ["cap reached", { commits: [medic(1), medic(2), { ...medic(3), oid: HEAD }] }, "3 medic pushes"],
  ];

  for (const [name, over, said] of cases) {
    it(`spawns nothing and claims nothing for a ${name}`, async () => {
      const github = hub([pr(over)]);
      const { verdict } = await poll(wire(github.gh), noCache());
      expect(verdict.work).toBe(false);
      expect(verdict.why).toContain(said);
      expect(github.calls.filter((call) => call.startsWith("pr edit"))).toEqual([]);
      expect(github.labels(2197)).toEqual((over.labels ?? []).map((l) => l.name));
    });
  }

  it("claims the oldest case, and hands over its number and reason", async () => {
    const github = hub([pr({ number: 2200 }), pr({ number: 2198, mergeStateStatus: "DIRTY" }), pr({ number: 2199 })]);
    const { verdict } = await poll(wire(github.gh), noCache());
    expect(verdict).toMatchObject({ work: true, pr: 2198, reason: "conflicting; red: buildkite/loggd" });
    expect(verdict.why).toBe("operator PR #2198 on felipearosr/thing — conflicting; red: buildkite/loggd");
    expect(github.labels(2198)).toEqual(["medi-wip"]);
    expect(github.labels(2199)).toEqual([]);
    // List, re-read, write, read back: nothing else.
    expect(github.calls).toEqual([
      expect.stringMatching(/^api graphql /),
      "pr view 2198 --json state,isDraft,headRefOid,labels",
      "pr edit 2198 --add-label medi-wip",
      "pr view 2198 --json labels",
    ]);
  });

  it("resumes a PR this loop already holds without claiming it again", async () => {
    const github = hub([pr({ number: 2190, labels: [{ name: "medi-wip" }] }), pr({ number: 2180 })]);
    const { verdict } = await poll(wire(github.gh), noCache());
    expect(verdict).toMatchObject({ work: true, pr: 2190, resumed: true });
    expect(github.calls.filter((call) => !listCall(call))).toEqual([]);
  });

  it("walks on when the live re-read shows the list was stale", async () => {
    const github = hub([pr({ number: 2197 }), pr({ number: 2198 })]);
    const stale: Cached = { prs: [pr({ number: 2197 }), pr({ number: 2198 })], known: {} };
    // Another medic took #2197 after this gate's list was read.
    await github.gh(["pr", "edit", "2197", "--add-label", "mede-wip"]);
    github.calls.length = 0;
    const { verdict } = await poll(wire(github.gh), stale);
    expect(verdict).toMatchObject({ work: true, pr: 2198 });
    expect(github.labels(2197)).toEqual(["mede-wip"]);
  });

  it("starts no iteration when GitHub throttles, and none when the list cannot be read", async () => {
    const throttled = hub([pr()], { fail: () => fail("HTTP 403: API rate limit exceeded for user") });
    const first = await poll(wire(throttled.gh), noCache());
    expect(first.verdict).toMatchObject({ work: false, rateLimited: true });

    const broken = hub([pr()], { fail: (args) => (isList(args) ? fail("HTTP 502") : null) });
    const second = await poll(wire(broken.gh), noCache());
    expect(second.verdict).toMatchObject({ work: false, why: "the open pull requests could not be read" });
  });

  it("says GitHub is unread while its cached list goes on answering, until a list succeeds", async () => {
    const dir = scratch();
    let down = false;
    const github = hub([pr({ statusCheckRollup: GREEN })], { fail: () => (down ? fail("HTTP 401: Bad credentials") : null) });
    let now = T0;
    let cached = noCache();
    const next = async () => {
      const polled = await poll(wire(github.gh, { store: dir, now: () => now }), cached);
      cached = polled.cached;
      now += 600_000;
      return polled;
    };
    expect((await next()).verdict).not.toHaveProperty("unread");
    down = true;
    const blind = await next();
    expect(blind.verdict.why).toContain("#2197");
    expect(blind.verdict.unread).toEqual({ source: "GitHub", detail: "HTTP 401: Bad credentials" });
    down = false;
    expect((await next()).verdict).not.toHaveProperty("unread");
    expect(cached).not.toHaveProperty("failed");
  });

  it("says a throttled list is throttled, and says nothing once its allowance is spent", async () => {
    const dir = scratch();
    const github = hub([pr()], { fail: () => fail("HTTP 403: API rate limit exceeded for user") });
    let cached = noCache();
    const seen: unknown[] = [];
    for (let tick = 0; tick < GH_CALLS_PER_HOUR + 1; tick++) {
      const polled = await poll(wire(github.gh, { store: dir }), cached);
      cached = polled.cached;
      seen.push(polled.verdict.unread);
    }
    expect(seen[0]).toMatchObject({ source: "GitHub", throttled: { retryAfterSeconds: null } });
    expect(seen.at(-1)).toBe("not-asked");
  });

  it("never spawns on an unreadable claim, and resumes the claim it may have made", async () => {
    const dir = scratch();
    const github = hub([pr()], { fail: (args) => (args.join(" ") === "pr view 2197 --json labels" ? fail("HTTP 502") : null) });
    const first = await poll(wire(github.gh, { store: dir }), noCache());
    expect(first.verdict.work).toBe(false);
    expect(first.verdict.why).toContain("reading the claim back failed");
    // The label did land; the next poll reads it as this loop's own claim.
    const healed = hub([pr({ labels: [{ name: "medi-wip" }] })]);
    const second = await poll(wire(healed.gh, { store: dir }), noCache());
    expect(second.verdict).toMatchObject({ work: true, resumed: true });
  });

  it("charges every call to the loop's ledger, and stays inside twelve an hour", async () => {
    const dir = scratch();
    const github = hub([pr({ statusCheckRollup: GREEN })]);
    let now = T0;
    let cached = noCache();
    for (let tick = 0; tick < 12; tick++) {
      cached = (await poll(wire(github.gh, { store: dir, now: () => now }), cached)).cached;
      now += 300_000;
    }
    // One list every ten minutes: half the polls, half the allowance — the
    // other half is what a claim and a retry are paid from.
    expect(github.calls).toHaveLength(6);
    expect(readStore(join(dir, "ci-health.json")).gh?.medi?.count).toBe(6);
    expect(6 + CLAIM_CALLS).toBeLessThanOrEqual(GH_CALLS_PER_HOUR);
  });

  it("dry-run names the case without claiming it", async () => {
    const github = hub([pr()]);
    const { verdict } = await poll(wire(github.gh, { dryRun: true }), noCache());
    expect(verdict).toMatchObject({ work: true, pr: 2197 });
    expect(github.labels(2197)).toEqual([]);
  });
});

describe("poll — adopting an unattended loop's PR (#425)", () => {
  const SUPERVISOR = 424_242;
  const IDENTITY = { run: "run-medi", loop: "medi", pid: SUPERVISOR };
  const MARK = adoptionMarker("adopt", "medi", HEAD);
  const loopPr = (over: Partial<OperatorPr> = {}): OperatorPr => pr({ number: 3001, headRefName: "rafa/12-x", ...over });

  /** A poll with an adoption identity and a scratch lease store; `pidAlive` says every pid is gone unless told. */
  function adopting(gh: PollDeps["gh"], over: Partial<PollDeps> & { store?: string; leases?: string } = {}) {
    const leases = over.leases ?? scratch();
    const leasePath = join(leases, "ralph-claim-leases.json");
    const deps = wire(gh, {
      unattended: () => unattended("rafa", "ralph"),
      adoption: { leasePath, identity: IDENTITY, worktree: leases, pidAlive: () => false },
      ...over,
    });
    return { deps, leasePath, leases: (): LeaseStore => readLeaseStore(leasePath) };
  }

  /** The owner's lease on #12, written as its supervisor left it. */
  function ownerLease(path: string, expiresInMs: number): void {
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: "run-rafa", loop: "rafa", pid: 7, host: "elsewhere", worktree: "/tmp/rafa", branch: "rafa/12-x", nowMs: T0 - 600_000 });
    store.leases["12"]!.expiresAt = new Date(T0 + expiresInMs).toISOString();
    writeLeaseStore(path, store);
  }

  it("adopts an unattended owner's red PR: the lease under the supervisor's pid, one marked comment", async () => {
    const github = hub([loopPr()]);
    const { deps, leases } = adopting(github.gh);
    const { verdict } = await poll(deps, noCache());
    expect(verdict).toMatchObject({ work: true, pr: 3001, reason: "adopted from rafa; red: buildkite/loggd" });
    expect(verdict.why).toBe("operator PR #3001 on rafa/12-x — adopted from rafa; red: buildkite/loggd");
    expect(github.labels(3001)).toEqual(["medi-wip"]);
    const lease = leases().leases["12"];
    expect(lease).toMatchObject({ run: "run-medi", loop: "medi", pid: SUPERVISOR, branch: "rafa/12-x" });
    expect(lease?.pid).not.toBe(process.pid);
    expect(github.comments(3001)).toHaveLength(1);
    expect(github.comments(3001)[0]!.body).toContain(MARK);
    expect(github.calls).toContain("pr view 3001 --json state,isDraft,headRefOid,labels,comments");
    expect(readStore(deps.storePath).medicAdoptions?.medi).toEqual({ pr: 3001, head: HEAD, issue: 12 });
  });

  it("adopts a rescue with the owner up: lease, claim, and a comment that does not call the owner down", async () => {
    const labels = [{ name: "merge-handoff" }, { name: "merge-rescue" }];
    const github = hub([loopPr({ labels, statusCheckRollup: GREEN })]);
    const { deps, leases } = adopting(github.gh, { unattended: () => unattended() });
    const { verdict } = await poll(deps, noCache());
    expect(verdict).toMatchObject({ work: true, pr: 3001, reason: "adopted from rafa; dequeued" });
    expect(github.labels(3001)).toContain("medi-wip");
    expect(leases().leases["12"]).toMatchObject({ loop: "medi" });
    expect(github.comments(3001)[0]!.body).toContain("handed it to the merge queue");
    expect(github.comments(3001)[0]!.body).toContain(MARK);
  });

  it("does not claim a rescue the sweep gave back to its owner since the list was read", async () => {
    const github = hub([loopPr({ labels: [{ name: "merge-handoff" }, { name: "merge-rescue" }] })]);
    const { deps, leases } = adopting(github.gh, {
      unattended: () => unattended(),
      withLock: async (critical) => {
        await github.gh(["pr", "edit", "3001", "--remove-label", "merge-rescue"]);
        return critical();
      },
    });
    const { verdict } = await poll(deps, noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("merge-rescue came off it");
    expect(github.labels(3001)).not.toContain("medi-wip");
    expect(leases().leases).toEqual({});
  });

  it("adopts nothing, and does not throw, when the unattended read is null or throws", async () => {
    for (const read of [() => null, () => { throw new Error("bun is gone"); }]) {
      const github = hub([loopPr()]);
      const { deps, leases } = adopting(github.gh, { unattended: read });
      const { verdict } = await poll(deps, noCache());
      expect(verdict.work).toBe(false);
      expect(github.labels(3001)).toEqual([]);
      expect(leases().leases).toEqual({});
    }
  });

  it("takes an expired or absent owner lease, and a live one refuses with no label written", async () => {
    const expired = hub([loopPr()]);
    const first = adopting(expired.gh);
    ownerLease(first.leasePath, -60_000);
    expect((await poll(first.deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001 });
    expect(first.leases().leases["12"]).toMatchObject({ loop: "medi", pid: SUPERVISOR });

    const live = hub([loopPr()]);
    const second = adopting(live.gh);
    ownerLease(second.leasePath, 60_000);
    second.deps.adoption = { ...second.deps.adoption!, pidAlive: () => true };
    const { verdict } = await poll(second.deps, noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("rafa's lease on #12 is still");
    expect(live.labels(3001)).toEqual([]);
    expect(live.calls.filter((call) => call.startsWith("pr edit") || call.startsWith("pr comment"))).toEqual([]);
    expect(second.leases().leases["12"]).toMatchObject({ loop: "rafa" });
    expect(readStore(second.deps.storePath).medicAdoptions).toBeUndefined();
  });

  it("leaves a lease the supervisor's watcher renews, and a dead lease still blocks every other claim", async () => {
    const github = hub([loopPr()]);
    const { deps, leases } = adopting(github.gh);
    await poll(deps, noCache());
    const store = leases();
    const renewed = renewLease(store, 12, IDENTITY, T0 + 30_000);
    expect(renewed).toMatchObject({ loop: "medi", heartbeatAt: new Date(T0 + 30_000).toISOString() });
    expect(currentLeaseOf(store, IDENTITY)?.issue).toBe(12);
    // Dead: the pid is gone and the heartbeat is past the reconnect grace, yet not expired.
    const dead = { ...renewed!, heartbeatAt: new Date(T0 - 10 * 60_000).toISOString() };
    expect(leaseBlocksClaim(dead, { nowMs: T0 + 60_000, pidAlive: () => false })).toBe(true);
  });

  it("adopts no PR whose branch names no issue", async () => {
    const github = hub([loopPr({ headRefName: "rafa/cleanup" })]);
    const { deps, leases } = adopting(github.gh);
    const { verdict } = await poll(deps, noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("rafa/cleanup names no issue");
    expect(github.labels(3001)).toEqual([]);
    expect(leases().leases).toEqual({});
  });

  it("adopts one orphan per poll, the migration-applied one first, and only from an unattended owner", async () => {
    const applied = [{ name: "migration-applied" }];
    const github = hub([loopPr(), loopPr({ number: 3005, headRefName: "ralph/14-y", labels: applied })]);
    const { deps } = adopting(github.gh);
    expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3005 });
    expect(github.labels(3001)).toEqual([]);

    // rafa (#3001's owner) is attended: its labelled PR is not adopted at all.
    const second = hub([loopPr({ number: 3002, headRefName: "ralph/15-z" }), loopPr({ number: 3009, labels: applied })]);
    const { deps: only } = adopting(second.gh, { unattended: () => unattended("ralph") });
    expect((await poll(only, noCache())).verdict).toMatchObject({ work: true, pr: 3002 });
    expect(second.labels(3009)).toEqual(["migration-applied"]);
  });

  it("leaves out an orphan whose owner's lease still blocks, so it cannot starve the next one", async () => {
    // #3005 would be picked first (migration-applied), but rafa's lease on #12
    // is live: it is skipped before the pick and ralph's #3002 is adopted.
    const github = hub([
      loopPr({ number: 3005, labels: [{ name: "migration-applied" }] }),
      loopPr({ number: 3002, headRefName: "ralph/14-y" }),
    ]);
    const { deps } = adopting(github.gh);
    ownerLease(deps.adoption!.leasePath, 60_000);
    deps.adoption = { ...deps.adoption!, pidAlive: (pid) => pid === 7 };
    const { verdict } = await poll(deps, noCache());
    expect(verdict).toMatchObject({ work: true, pr: 3002 });
    expect(verdict.why).not.toContain("3005");
    expect(github.labels(3005)).toEqual(["migration-applied"]);
  });

  it("releases an adoption the operator turned into a draft, label and lease, and adopts again after", async () => {
    const github = hub([loopPr({ number: 3001, isDraft: true, labels: [{ name: "medi-wip" }] })]);
    const { deps, leasePath, leases } = adopting(github.gh);
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "rafa/12-x", nowMs: T0 - 60_000 });
    writeLeaseStore(leasePath, store);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    const { verdict } = await poll(deps, noCache());
    expect(verdict.why).toContain("#3001 is a draft — adoption released");
    expect(github.labels(3001)).toEqual([]);
    expect(leases().leases["12"]).toBeUndefined();
    expect(readStore(deps.storePath).medicAdoptions).toEqual({});
  });

  it("lets go of an adoption whose owner left the roster, so the medic can adopt again", async () => {
    // `gone` is no roster loop: the operator removed the owner of #3001. The
    // first list hides ralph's #3002, so the release's note is the idle why;
    // the second poll shows it and must be free to adopt it.
    let firstList = true;
    const github = hub(
      [loopPr({ number: 3001, headRefName: "gone/12-x", labels: [{ name: "medi-wip" }] }), loopPr({ number: 3002, headRefName: "ralph/14-y" })],
      {
        fail: (args) => {
          if (!isList(args) || !firstList) return null;
          firstList = false;
          return ok(listAnswer([github.listed(3001)]));
        },
      },
    );
    const { deps, leasePath, leases } = adopting(github.gh);
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "gone/12-x", nowMs: T0 - 60_000 });
    writeLeaseStore(leasePath, store);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    const first = await poll(deps, noCache());
    expect(first.verdict.why).toContain("#3001 gone/12-x's owner left the roster — adoption released");
    expect(github.labels(3001)).toEqual([]);
    expect(leases().leases["12"]).toBeUndefined();
    expect(readStore(deps.storePath).medicAdoptions).toEqual({});
    const second = await poll(deps, noCache());
    expect(second.verdict).toMatchObject({ work: true, pr: 3002 });
    expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3002);
  });

  it("keeps an adoption whose removed owner's branches a prMedic.branches glob now names", async () => {
    // The operator handed `gone/*` to the medic: the branch is an operator
    // branch now, `assess` resumes it as this loop's claim, and the claim
    // must keep its -wip and lease for the iteration it starts.
    const github = hub([loopPr({ number: 3001, headRefName: "gone/12-x", labels: [{ name: "medi-wip" }] })]);
    const { deps, leasePath, leases } = adopting(github.gh, { rules: { ...RULES, branches: [...RULES.branches, "gone/*"] } });
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "gone/12-x", nowMs: T0 - 60_000 });
    writeLeaseStore(leasePath, store);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    const { verdict } = await poll(deps, noCache());
    expect(verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
    expect(github.labels(3001)).toEqual(["medi-wip"]);
    expect(leases().leases["12"]).toBeDefined();
    expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3001);
  });

  it("adopts no second PR while the store records an adoption", async () => {
    const github = hub([loopPr({ number: 3001, labels: [{ name: "medi-wip" }], statusCheckRollup: PENDING }), loopPr({ number: 3002, headRefName: "ralph/14-y" })]);
    const { deps, leases } = adopting(github.gh);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    const { verdict } = await poll(deps, noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("already adopting #3001");
    expect(github.labels(3002)).toEqual([]);
    expect(leases().leases).toEqual({});
    expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3001);
  });

  it("clears the record once the PR it names no longer carries this loop's -wip", async () => {
    const github = hub([loopPr({ number: 3001, statusCheckRollup: GREEN })]);
    const { deps } = adopting(github.gh);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 }, mede: { pr: 1, head: HEAD, issue: 1 } };
    });
    await poll(deps, noCache());
    expect(readStore(deps.storePath).medicAdoptions).toEqual({ mede: { pr: 1, head: HEAD, issue: 1 } });
  });

  describe("an adopted PR the list no longer shows", () => {
    /** #3001 is gone from the list; its re-read answers `view`, and every edit is logged. */
    async function gone(view: Ran, over: Partial<PollDeps> = {}) {
      const edits: string[] = [];
      const github = hub([], {
        fail: (args) => {
          if (args[0] === "pr" && args[1] === "view" && args[2] === "3001") return view;
          if (args[0] === "pr" && args[1] === "edit" && args[2] === "3001") {
            edits.push(args.join(" "));
            return ok({});
          }
          return null;
        },
      });
      const setup = adopting(github.gh, over);
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "rafa/12-x", nowMs: T0 - 60_000 });
      writeLeaseStore(setup.leasePath, store);
      await withStore(setup.deps.storePath, (open) => {
        open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
      });
      const { verdict } = await poll(setup.deps, noCache());
      return { ...setup, github, edits, verdict };
    }

    it("releases the lease, the label and the record once a re-read says it is closed or merged", async () => {
      for (const state of ["CLOSED", "MERGED"]) {
        const { deps, leases, github, edits, verdict } = await gone(ok({ state }));
        expect(github.calls).toContain("pr view 3001 --json state");
        expect(leases().leases["12"]).toBeUndefined();
        expect(edits).toEqual(["pr edit 3001 --remove-label medi-wip"]);
        expect(readStore(deps.storePath).medicAdoptions).toEqual({});
        expect(verdict.why).toContain("#3001 closed — adoption released");
      }
    });

    it("changes nothing when the re-read fails, is unparseable, or says OPEN (the list was cut off)", async () => {
      const answers: Ran[] = [fail("HTTP 502"), { ok: true, stdout: "not json", stderr: "" }, ok({ state: "OPEN" }), ok({})];
      for (const view of answers) {
        const { deps, leases, edits } = await gone(view);
        expect(leases().leases["12"]).toMatchObject({ loop: "medi" });
        expect(edits).toEqual([]);
        expect(readStore(deps.storePath).medicAdoptions?.medi).toEqual({ pr: 3001, head: HEAD, issue: 12 });
      }
    });

    it("follows the throttled path when the re-read is rate-limited", async () => {
      const { deps, leases, edits, verdict } = await gone(fail("API rate limit exceeded for user"));
      expect(verdict).toMatchObject({ work: false, rateLimited: true });
      expect(leases().leases["12"]).toMatchObject({ loop: "medi" });
      expect(edits).toEqual([]);
      expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3001);
    });

    it("dry-run reads it closed but releases nothing", async () => {
      const { deps, leases, edits, github } = await gone(ok({ state: "CLOSED" }), { dryRun: true });
      expect(github.calls).toContain("pr view 3001 --json state");
      expect(leases().leases["12"]).toMatchObject({ loop: "medi" });
      expect(edits).toEqual([]);
      expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3001);
    });
  });

  it("releases the lease too when the listed PR it names lost this loop's -wip", async () => {
    const github = hub([loopPr({ number: 3001, statusCheckRollup: GREEN })]);
    const { deps, leasePath, leases } = adopting(github.gh);
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "rafa/12-x", nowMs: T0 - 60_000 });
    writeLeaseStore(leasePath, store);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    await poll(deps, noCache());
    expect(leases().leases["12"]).toBeUndefined();
    expect(readStore(deps.storePath).medicAdoptions).toEqual({});
  });

  it("keeps the record while the lease store's lock refuses the release, and releases on a later poll", async () => {
    const github = hub([loopPr({ number: 3001, statusCheckRollup: GREEN })]);
    const { deps, leasePath, leases } = adopting(github.gh);
    const store: LeaseStore = { version: 1, leases: {} };
    claimLease(store, { issue: 12, run: IDENTITY.run, loop: IDENTITY.loop, pid: SUPERVISOR, worktree: "/tmp/medi", branch: "rafa/12-x", nowMs: T0 - 60_000 });
    writeLeaseStore(leasePath, store);
    await withStore(deps.storePath, (open) => {
      open.medicAdoptions = { medi: { pr: 3001, head: HEAD, issue: 12 } };
    });
    // The busy lock is the same file `withLeaseStoreLock` takes.
    const lock = join(dirname(leasePath), "next-tasks-claim.lock");
    writeFileSync(lock, "");
    await poll(deps, noCache());
    expect(leases().leases["12"]).toMatchObject({ loop: "medi" });
    expect(readStore(deps.storePath).medicAdoptions?.medi?.pr).toBe(3001);
    rmSync(lock);
    await poll(deps, noCache());
    expect(leases().leases["12"]).toBeUndefined();
    expect(readStore(deps.storePath).medicAdoptions).toEqual({});
  });

  it("records a resumed adoption that has no record, and not under dry-run", async () => {
    const held = (): OperatorPr => loopPr({ labels: [{ name: "medi-wip" }] });
    const github = hub([held()]);
    const { deps } = adopting(github.gh);
    expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
    expect(readStore(deps.storePath).medicAdoptions?.medi).toEqual({ pr: 3001, head: HEAD, issue: 12 });

    const dry = hub([held()]);
    const { deps: dryDeps } = adopting(dry.gh, { dryRun: true });
    expect((await poll(dryDeps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
    expect(readStore(dryDeps.storePath).medicAdoptions).toBeUndefined();
  });

  describe("a restarted medic resuming its adoption (#289)", () => {
    const held = (): OperatorPr => loopPr({ labels: [{ name: "medi-wip" }] });

    /** The lease on #12 as `loop`'s run `run` left it, expiring `expiresInMs` from T0. */
    function leaseOn12(path: string, run: string, loop: string, expiresInMs: number): void {
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { issue: 12, run, loop, pid: 7, host: "elsewhere", worktree: `/tmp/${loop}`, branch: "rafa/12-x", nowMs: T0 - 600_000 });
      store.leases["12"]!.expiresAt = new Date(T0 + expiresInMs).toISOString();
      writeLeaseStore(path, store);
    }

    it("holds the adopted ticket's lease again when a restarted medic resumes its adoption", async () => {
      const github = hub([held()]);
      const { deps, leasePath, leases } = adopting(github.gh);
      leaseOn12(leasePath, "run-medi-before", "medi", -60_000);
      expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
      expect(leases().leases["12"]).toMatchObject({ run: "run-medi", loop: "medi", pid: SUPERVISOR, branch: "rafa/12-x" });
      expect(github.labels(3001)).toEqual(["medi-wip"]);
    });

    it("takes over its previous run's lease that has not lapsed yet, as a restart within the lease term leaves it", async () => {
      const github = hub([held()]);
      const { deps, leasePath, leases } = adopting(github.gh);
      deps.adoption = { ...deps.adoption!, pidAlive: () => false };
      leaseOn12(leasePath, "run-medi-before", "medi", 60_000);
      expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
      expect(leases().leases["12"]).toMatchObject({ run: "run-medi", loop: "medi", pid: SUPERVISOR });
    });

    it("does not resume while another loop's live lease holds the ticket, and leaves that lease alone", async () => {
      const github = hub([held()]);
      const { deps, leasePath, leases } = adopting(github.gh);
      deps.adoption = { ...deps.adoption!, pidAlive: () => true };
      leaseOn12(leasePath, "run-rafa", "rafa", 60_000);
      const before = leases().leases["12"];
      const { verdict } = await poll(deps, noCache());
      expect(verdict.work).toBe(false);
      expect(verdict.why).toContain("#12 is held by rafa");
      expect(verdict.why).toContain("not resumed");
      expect(leases().leases["12"]).toEqual(before);
    });

    it("resumes as before when the lease store's lock is busy", async () => {
      const github = hub([held()]);
      const { deps, leasePath, leases } = adopting(github.gh);
      leaseOn12(leasePath, "run-medi-before", "medi", -60_000);
      const lock = join(dirname(leasePath), "next-tasks-claim.lock");
      writeFileSync(lock, "");
      expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
      expect(leases().leases["12"]).toMatchObject({ run: "run-medi-before" });
      rmSync(lock);
    });

    it("dry-run resumes and takes no lease", async () => {
      const github = hub([held()]);
      const { deps, leasePath, leases } = adopting(github.gh, { dryRun: true });
      leaseOn12(leasePath, "run-medi-before", "medi", -60_000);
      expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
      expect(leases().leases["12"]).toMatchObject({ run: "run-medi-before" });
    });
  });

  it("resumes the adopted PR on the next poll at the same head, with no second comment", async () => {
    const leases = scratch();
    const store = scratch();
    const github = hub([loopPr()]);
    await poll(adopting(github.gh, { leases, store }).deps, noCache());
    const again = hub([github.listed(3001)]);
    const { verdict } = await poll(adopting(again.gh, { leases, store }).deps, noCache());
    expect(verdict).toMatchObject({ work: true, pr: 3001, resumed: true });
    expect(again.calls.filter((call) => !listCall(call))).toEqual([]);
    expect(github.comments(3001)).toHaveLength(1);
  });

  it("dry-run takes no lease, posts no comment and writes no record", async () => {
    const github = hub([loopPr()]);
    const { deps, leases } = adopting(github.gh, { dryRun: true });
    expect((await poll(deps, noCache())).verdict).toMatchObject({ work: true, pr: 3001 });
    expect(leases().leases).toEqual({});
    expect(github.comments(3001)).toEqual([]);
    expect(readStore(deps.storePath).medicAdoptions).toBeUndefined();
  });
});

describe("a PR that waits on another one (waits-on-pr)", () => {
  const WAITS = "waits-on-pr";
  const NEXT = "b".repeat(40);
  const TEN = 600_000;
  const CAPPED = [operator, medic(1), medic(2), { ...medic(3), oid: HEAD }];
  const mark = (on: number, at = 1, head = HEAD): string => waitMarker("medi", head, on, at);
  /** What `case.ts wait` keeps in the store. */
  const entry = (on: number, at = 1, over: Partial<MedicWait> = {}): MedicWait => ({ head: HEAD, wait: newestWait([{ body: mark(on, at) }]), ...over });
  const waiting = (number: number, over: Partial<OperatorPr> = {}): OperatorPr => pr({ number, labels: [{ name: WAITS }], ...over });
  const green = (number: number): OperatorPr => pr({ number, statusCheckRollup: GREEN });
  const remember = (store: string, entries: Record<string, MedicWait>) =>
    withStore(join(store, "ci-health.json"), (open) => {
      open.medicWaits = { ...open.medicWaits, ...entries };
    });
  const kept = (store: string) => readStore(join(store, "ci-health.json")).medicWaits;
  /** The reads a wait costs: every view but a claim's. */
  const reads = (calls: string[]): string[] => calls.filter((call) => /^pr view \d+ --json (headRefOid,comments|state)$/.test(call));
  const edits = (calls: string[]): string[] => calls.filter((call) => call.startsWith("pr edit"));
  /** Leaves `count` calls spent in the hour that began `agoMs` before T0, with no list read yet. */
  const spent = (store: string, count: number, agoMs = 0) =>
    withStore(join(store, "ci-health.json"), (open) => {
      open.gh = { medi: { hourStart: new Date(T0 - agoMs).toISOString(), count, at: {} } };
    });

  /** #10 waits on #20 with its marker on GitHub, and #20 is open and green. */
  function onTwenty(over: Partial<OperatorPr> = {}, ...others: OperatorPr[]) {
    const github = hub([waiting(10, over), green(20), ...others]);
    github.say(10, mark(20));
    return github;
  }

  it.each([["another one", 30], ["the one waited for", 20]])("leaves it and takes %s", async (_, other) => {
    const store = scratch();
    const github = hub([waiting(10), pr({ number: other }), ...(other === 20 ? [] : [green(20)])]);
    github.say(10, mark(20));
    await remember(store, { 10: entry(20) });
    const { verdict } = await poll(wire(github.gh, { store }), noCache());
    expect(verdict).toMatchObject({ work: true, pr: other });
    expect(github.labels(10)).toEqual([WAITS]);
    expect(reads(github.calls)).toEqual([]);
  });

  it("offers it to no medic while it stands, with or without the memory", async () => {
    for (const loop of ["medi", "mede"]) {
      for (const known of [true, false]) {
        const store = scratch();
        const github = onTwenty({ commits: CAPPED });
        if (known) await remember(store, { 10: entry(20) });
        const { verdict } = await poll(wire(github.gh, { store, rules: { ...RULES, loop } }), noCache());
        expect(verdict.work).toBe(false);
        expect(verdict.why).toContain("#10 waits on #20");
        expect(edits(github.calls)).toEqual([]);
        expect(reads(github.calls)).toEqual(known ? [] : ["pr view 10 --json headRefOid,comments"]);
      }
    }
  });

  it("resumes its own claim whatever the label says, and reads nothing for it", async () => {
    const github = onTwenty({ labels: [{ name: WAITS }, { name: "medi-wip" }] });
    expect((await poll(wire(github.gh), noCache())).verdict).toMatchObject({ work: true, pr: 10, resumed: true });
    expect(github.calls).toHaveLength(1);
  });

  describe.each([["below the push cap", {}], ["at the push cap", { commits: CAPPED }]])("offers it again %s", (_, over) => {
    async function offered(github: ReturnType<typeof hub>, store: string, dryRun = false) {
      const { verdict } = await poll(wire(github.gh, { store, dryRun }), noCache());
      expect(verdict).toMatchObject({ work: true, pr: 10 });
      if (dryRun) return expect(edits(github.calls)).toEqual([]);
      expect(edits(github.calls)).toEqual(["pr edit 10 --add-label medi-wip --remove-label waits-on-pr"]);
      expect(github.labels(10)).toEqual(["medi-wip"]);
      expect(kept(store) ?? {}).toEqual({});
    }

    it.each(["MERGED", "CLOSED"] as const)("once the other one is %s", async (state) => {
      for (const dryRun of [true, false]) {
        const store = scratch();
        const github = onTwenty(over);
        github.close(20, state);
        await remember(store, { 10: entry(20) });
        await offered(github, store, dryRun);
        expect(reads(github.calls)).toEqual(["pr view 20 --json state"]);
      }
    });

    it("after a push", async () => {
      const store = scratch();
      const commits = (over as Partial<OperatorPr>).commits ?? [operator];
      const github = onTwenty({ headRefOid: NEXT, commits: [...commits.slice(0, -1), { ...commits.at(-1)!, oid: NEXT }] });
      await remember(store, { 10: entry(20) });
      await offered(github, store);
      expect(reads(github.calls)).toEqual(["pr view 10 --json headRefOid,comments"]);
    });

    it("with no readable marker", async () => {
      const store = scratch();
      const github = hub([waiting(10, over), green(20)]);
      github.say(10, "waits for the schema");
      await offered(github, store);
    });
  });

  it("still offers it at the cap when its red is judged again as a cancelled build", async () => {
    const store = scratch();
    const github = onTwenty({ commits: CAPPED });
    github.close(20);
    await remember(store, { 10: entry(20, 1, { closed: true }) });
    const cancelled = async () => ({ build: 5953, url: null, replacement: null });
    const { verdict } = await poll(wire(github.gh, { store, cancelled }), noCache());
    expect(verdict).toMatchObject({ work: true, pr: 10, reason: "cancelled: build 5953" });
  });

  it("still keeps the quiet period and pending checks once the wait is over", () => {
    const over = { kind: "ended" as const, mark: null };
    const young = new Date(T0 - 60_000).toISOString();
    const judged = (one: OperatorPr) => assess(one, RULES, T0, null, undefined, over);
    expect(judged(waiting(10, { statusCheckRollup: PENDING }))).toMatchObject({ kind: "skip", why: "buildkite/loggd still running" });
    expect(judged(waiting(10, { commits: [{ ...operator, oid: HEAD, committedDate: young }] }))).toMatchObject({ kind: "skip" });
    expect(judged(waiting(10, { headRefName: "rafa/12-x" }))).toMatchObject({ kind: "skip", why: "rafa/12-x is the rafa loop's branch" });
    expect(judged(waiting(10, { commits: CAPPED }))).toMatchObject({ kind: "case" });
  });

  it("goes on waiting when the other one is only missing from the list, or a read fails", async () => {
    const missing = (args: string[]) => (isList(args) ? ok(listAnswer([waiting(10)])) : null);
    const answers: [Parameters<typeof hub>[1], string][] = [
      [{ fail: missing }, "#10 waits on #20"],
      [{ fail: (args) => missing(args) ?? (args[2] === "20" ? fail("HTTP 502") : null) }, "#10 waits on #20"],
      [{ fail: (args) => missing(args) ?? (args[2] === "20" ? { ok: true, stdout: "null", stderr: "" } : null) }, "#10 waits on #20"],
    ];
    for (const [over, why] of answers) {
      const store = scratch();
      const github = hub([waiting(10), green(20)], over);
      await remember(store, { 10: entry(20) });
      const { verdict } = await poll(wire(github.gh, { store }), noCache());
      expect(verdict.work).toBe(false);
      expect(verdict.why).toContain(why);
      expect(kept(store)?.["10"]).toEqual(entry(20, 1, { asked: T0 }));
    }
    for (const answer of [fail("HTTP 502"), ok({}), ok({ headRefOid: HEAD, comments: null })]) {
      const store = scratch();
      const github = hub([waiting(10)], { fail: (args) => (args[1] === "view" ? answer : null) });
      const { verdict } = await poll(wire(github.gh, { store }), noCache());
      expect(verdict.why).toContain("#10 waits on another pull request, which could not be read yet");
      expect(kept(store)?.["10"]).toEqual({ head: "", wait: null, asked: T0 });
    }
  });

  it("decides nothing from a marker read at another head than the listed one", async () => {
    const store = scratch();
    const github = hub([waiting(10)], { fail: (args) => (args[1] === "view" ? ok({ headRefOid: NEXT, comments: [] }) : null) });
    const { verdict } = await poll(wire(github.gh, { store }), noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("could not be read yet");
  });

  it("ends the poll on a throttled read, and keeps what it learnt", async () => {
    const store = scratch();
    // The hour is nearly over, so both reads are paid for.
    await spent(store, 0, 3_599_000);
    const github = hub([waiting(10), pr({ number: 30 })], { fail: (args) => (args[2] === "20" ? fail("API rate limit exceeded for user") : null) });
    github.say(10, mark(20));
    const { verdict } = await poll(wire(github.gh, { store }), noCache());
    expect(verdict).toMatchObject({ work: false, rateLimited: true });
    expect(kept(store)?.["10"]).toMatchObject({ head: HEAD, wait: { on: 20 }, asked: T0 });
    expect(edits(github.calls)).toEqual([]);
  });

  it("reads nothing on a poll that answers from its cached list, or whose list read failed", async () => {
    const store = scratch();
    await spent(store, 9);
    const github = onTwenty();
    const first = await poll(wire(github.gh, { store }), noCache());
    expect(reads(github.calls)).toEqual([]);
    await spent(store, 0);
    await withStore(join(store, "ci-health.json"), (open) => {
      open.gh!.medi!.at = { "operator-prs": new Date(T0).toISOString() };
    });
    github.calls.length = 0;
    expect((await poll(wire(github.gh, { store }), first.cached)).verdict.why).toContain("could not be read yet");
    expect(github.calls).toEqual([]);

    const broken = hub([waiting(10)], { fail: (args) => (isList(args) ? fail("HTTP 502") : null) });
    await poll(wire(broken.gh, { now: () => T0 + TEN }), first.cached);
    expect(reads(broken.calls)).toEqual([]);
  });

  // The list read is one more than `count`; the read itself and one adoption
  // are six, and the lists still due in the hour are the rest.
  it.each([
    ["a new hour, five lists to come", 0, 0, true],
    ["a new hour, one call short", 1, 0, false],
    ["a list due exactly as the hour ends is the next hour's", 5, 3_000_000, true],
    ["ten minutes left, one call short", 6, 3_000_000, false],
    ["a second more, and that list is this hour's", 5, 2_999_000, false],
    ["a second more, with a call for it", 4, 2_999_000, true],
  ])("pays for a read only beside one adoption and the hour's lists: %s", async (_, count, agoMs, read) => {
    const store = scratch();
    await spent(store, count, agoMs);
    const github = onTwenty();
    await poll(wire(github.gh, { store }), noCache());
    expect(reads(github.calls)).toHaveLength(read ? 1 : 0);
  });

  it("remembers across a restart what it read, an ended wait included", async () => {
    const store = scratch();
    // Pending: nothing claims it, so what was learnt has to last.
    const github = onTwenty({ statusCheckRollup: PENDING });
    await poll(wire(github.gh, { store }), noCache());
    expect(reads(github.calls)).toHaveLength(1);
    await spent(store, 0);
    await poll(wire(github.gh, { store }), noCache());
    expect(reads(github.calls)).toHaveLength(1);

    github.close(20);
    for (let restart = 0; restart < 2; restart++) {
      await spent(store, 0);
      await poll(wire(github.gh, { store }), noCache());
      expect(reads(github.calls)).toHaveLength(2);
    }
    expect(kept(store)?.["10"]).toMatchObject({ closed: true });

    // Reopened: it stands again, and is not taken for closed once the list is too long to show it.
    github.reopen(20);
    expect((await poll(wire(github.gh, { store }), noCache())).verdict.why).toContain("#10 waits on #20");
    expect(kept(store)?.["10"]).not.toHaveProperty("closed");
  });

  it("forgets a wait once a fresh list shows the pull request without the label, or not at all", async () => {
    const store = scratch();
    await remember(store, { 10: entry(20), 11: entry(20), 12: entry(20) });
    const github = hub([waiting(10), green(11), green(20)]);
    await poll(wire(github.gh, { store }), noCache());
    expect(kept(store)).toEqual({ 10: entry(20) });
  });

  it("keeps a wait somebody else stored while it polled", async () => {
    const store = scratch();
    await remember(store, { 10: entry(20) });
    const github = hub([green(10), green(11), green(20)], {
      fail: (args) => {
        if (!isList(args)) return null;
        const path = join(store, "ci-health.json");
        const open = readStore(path);
        writeFileSync(path, JSON.stringify({ ...open, medicWaits: { 10: entry(30, 2), 11: entry(20) } }));
        return null;
      },
    });
    await poll(wire(github.gh, { store }), noCache());
    expect(kept(store)).toEqual({ 10: entry(30, 2), 11: entry(20) });
  });

  it("does not throw on a store entry it cannot use, and reads the marker again", async () => {
    const store = scratch();
    await remember(store, { 10: { head: HEAD } as unknown as MedicWait, 11: null as unknown as MedicWait });
    const github = onTwenty();
    expect((await poll(wire(github.gh, { store }), noCache())).verdict.why).toContain("#10 waits on #20");
    expect(reads(github.calls)).toHaveLength(1);
    expect(Object.keys(kept(store)!)).toEqual(["10"]);
  });

  it("gives up on a list older than the wait, and keeps the wait it ran into", async () => {
    const store = scratch();
    const github = onTwenty();
    await remember(store, { 10: entry(20) });
    await withStore(join(store, "ci-health.json"), (open) => {
      open.gh = { medi: { hourStart: new Date(T0).toISOString(), count: 1, at: { "operator-prs": new Date(T0).toISOString() } } };
    });
    const { verdict } = await poll(wire(github.gh, { store }), { prs: [pr({ number: 10 }), green(20)], known: {} });
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("#10 it was put down to wait since the list was read");
    expect(github.calls).toEqual(["pr view 10 --json state,isDraft,headRefOid,labels"]);
    expect(kept(store)).toEqual({ 10: entry(20) });
  });

  it("holds a second wait at the same head like the first, and a claim that found the first ended gives up", async () => {
    const store = scratch();
    const github = onTwenty({}, green(21));
    github.close(20);
    github.say(10, mark(21, 2));
    await remember(store, { 10: entry(20, 1, { closed: true }) });
    const { verdict } = await poll(wire(github.gh, { store }), noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("it was put down to wait since the list was read");
    expect(github.calls).toContain("pr view 10 --json state,isDraft,headRefOid,labels,comments");
    expect(edits(github.calls)).toEqual([]);
    expect(kept(store)).toEqual({});

    await spent(store, 0);
    expect((await poll(wire(github.gh, { store }), noCache())).verdict.why).toContain("#10 waits on #21");
    github.close(21);
    await spent(store, 0);
    expect((await poll(wire(github.gh, { store }), noCache())).verdict).toMatchObject({ work: true, pr: 10 });
  });

  it("puts the label back when it lost the claim to another host's medic", async () => {
    const store = scratch();
    const github = hub([waiting(10)], {
      fail: (args) => {
        if (args.join(" ") === "pr view 10 --json labels") github.change(10, { labels: [{ name: "mede-wip" }, { name: "medi-wip" }] });
        return null;
      },
    });
    expect((await poll(wire(github.gh, { store }), noCache())).verdict.why).toContain("raced mede for it");
    expect(github.labels(10)).toEqual(["mede-wip", WAITS]);
  });

  it("puts the label back when the claim's own write failed half way", async () => {
    const store = scratch();
    const github = hub([waiting(10, { commits: CAPPED })], {
      fail: (args) => {
        if (!args.includes("medi-wip")) return null;
        github.change(10, { labels: [] });
        return fail("HTTP 502");
      },
    });
    expect((await poll(wire(github.gh, { store }), noCache())).verdict.work).toBe(false);
    expect(github.labels(10)).toEqual([WAITS]);
  });

  it("reads the one asked longest ago first, so one that always fails starves none", async () => {
    const store = scratch();
    const github = hub([waiting(10), waiting(11), waiting(12), green(20)], { fail: (args) => (args[2] === "10" ? fail("HTTP 502") : null) });
    github.say(11, mark(20));
    github.say(12, mark(20));
    let now = T0;
    for (let hour = 0; hour < 4; hour++) {
      await poll(wire(github.gh, { store, now: () => now }), noCache());
      now += 3_600_000;
    }
    expect(reads(github.calls).map((call) => call.split(" ")[2])).toEqual(["10", "11", "12", "10"]);
  });

  it("reads one that two of them wait on once", async () => {
    const store = scratch();
    await remember(store, { 10: entry(20), 11: entry(20) });
    const github = hub([waiting(10, { statusCheckRollup: PENDING }), waiting(11, { statusCheckRollup: PENDING }), green(20)]);
    github.close(20);
    await poll(wire(github.gh, { store }), noCache());
    expect(reads(github.calls)).toEqual(["pr view 20 --json state"]);
    expect(kept(store)).toEqual({ 10: entry(20, 1, { closed: true, asked: T0 }), 11: entry(20, 1, { closed: true, asked: T0 }) });
  });

  it("is not the poll's one orphan while it waits, and is adopted once it may go on", async () => {
    const store = scratch();
    const rescue = [{ name: "merge-handoff" }, { name: "merge-rescue" }];
    const github = hub([
      pr({ number: 10, headRefName: "rafa/12-x", labels: [...rescue, { name: WAITS }] }),
      pr({ number: 11, headRefName: "rafa/13-y", labels: rescue }),
      green(20),
    ]);
    github.say(10, mark(20));
    await remember(store, { 10: entry(20) });
    const adoption = () => {
      const dir = scratch();
      return { leasePath: join(dir, "ralph-claim-leases.json"), identity: { run: "run-medi", loop: "medi", pid: 424_242 }, worktree: dir, pidAlive: () => false };
    };
    expect((await poll(wire(github.gh, { store, adoption: adoption() }), noCache())).verdict).toMatchObject({ work: true, pr: 11 });
    expect(github.labels(10)).toContain(WAITS);

    github.close(20);
    github.close(11);
    await spent(store, 0);
    await withStore(join(store, "ci-health.json"), (open) => {
      open.medicAdoptions = {};
    });
    expect((await poll(wire(github.gh, { store, adoption: adoption() }), noCache())).verdict).toMatchObject({ work: true, pr: 10 });
    expect(github.labels(10)).toEqual(["merge-handoff", "merge-rescue", "medi-wip"]);
  });
});

describe("a PR red only on a known flake (AC 2)", () => {
  const BUILD = 4821;
  const retryDeps = (storePath: string, puts: string[], now: () => number): Omit<RetryDeps, "afford"> => ({
    storePath,
    org: async () => "loggd",
    pipeline: "loggd",
    baseBranch: "main",
    config: null,
    now,
    put: async (path) => {
      puts.push(path);
    },
    readCi: () => ({ busy: false, detail: "idle" }),
    ciReadCalls: 3,
    hostLeaseBusy: () => ({ busy: false, detail: "no holder" }),
    branchHead: () => null,
  });
  const known = async (head: { pr: number; sha: string; branch: string }): Promise<KnownVerdict> => ({
    kind: "known",
    target: { ...head, build: BUILD, jobs: ["job-1"] },
    why: "red only on 1 confirmed flake (build #4821)",
  });

  it("retries at most once per head commit, and never starts an iteration", async () => {
    const dir = scratch();
    const storePath = join(dir, "ci-health.json");
    const puts: string[] = [];
    let now = T0;
    const deps = (gh: PollDeps["gh"]): PollDeps =>
      wire(gh, {
        store: dir,
        now: () => now,
        known,
        retry: (target, { afford }) => retryHead({ ...retryDeps(storePath, puts, () => now), afford }, target),
      });

    let github = hub([pr()]);
    let cached = noCache();
    for (let tick = 0; tick < 4; tick++) {
      const polled = await poll(deps(github.gh), cached);
      cached = polled.cached;
      expect(polled.verdict.work).toBe(false);
      now += 3_600_000;
    }
    expect(puts).toEqual([retryPath("loggd", "loggd", BUILD, "job-1")]);
    expect(github.calls.filter((call) => call.startsWith("pr edit"))).toEqual([]);

    // The operator pushes: a new head, and one more retry for it.
    const next = "b".repeat(40);
    github = hub([pr({ headRefOid: next, commits: [{ ...operator, oid: next }] })]);
    await poll(deps(github.gh), noCache());
    await poll(deps(github.gh), noCache());
    expect(puts).toHaveLength(2);
    expect(github.calls.filter((call) => call.startsWith("pr edit"))).toEqual([]);
  });

  it("leaves it to the doctor without a retry token, and still spawns nothing", async () => {
    const github = hub([pr()]);
    const { verdict } = await poll(wire(github.gh, { known }), noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("no retry token");
  });

  it("is the medic's after all when the branch also conflicts", async () => {
    const github = hub([pr({ mergeStateStatus: "DIRTY" })]);
    const { verdict } = await poll(wire(github.gh, { known }), noCache());
    expect(verdict).toMatchObject({ work: true, reason: "conflicting; red: buildkite/loggd" });
  });

  it("waits, rather than spawning, when Buildkite cannot say", async () => {
    const github = hub([pr()]);
    const { verdict } = await poll(
      wire(github.gh, { known: async () => ({ kind: "wait", why: "Buildkite could not be read (502)" }) }),
      noCache(),
    );
    expect(verdict).toMatchObject({ work: false });
    expect(verdict.why).toContain("Buildkite could not be read");
    expect(github.labels(2197)).toEqual([]);
  });
});

describe("a cancelled build is not a red one (#605)", () => {
  const url = (build: number): string => `https://buildkite.com/acme-org/acme/builds/${build}`;
  const status = (context: string, state: string, build: number) => ({ __typename: "StatusContext", context, state, targetUrl: url(build) });
  const failure = (build: number) => [status("buildkite/loggd", "FAILURE", build)];

  /** One build of commit `commit`, with one job a state. */
  const build = (number: number, state: string, jobs: string[], commit = "c1"): Build => ({
    number,
    state,
    commit,
    web_url: url(number),
    jobs: jobs.map((job, index) => ({ id: `${number}-${index}`, type: "script", name: `job ${index}`, state: job })),
  });
  const CANCELLED = build(5953, "canceled", ["passed", "canceled"]);
  const REPLACEMENT = build(5954, "running", ["running"]);
  const FAILED_FIRST = build(5953, "canceled", ["failed", "canceled"]);

  /** The real probe over a Buildkite holding `builds`, logging the build each read asks for. */
  function buildkite(builds: Build[], env: NodeJS.ProcessEnv = { RALPH_BUILDKITE_READ_TOKEN: "bkua_test" }) {
    const reads: string[] = [];
    const fetcher: Fetcher = async (asked) => {
      const one = /\/builds\/(\d+)\?/.exec(asked)?.[1];
      const commit = new URL(asked).searchParams.get("commit");
      reads.push(one ?? `commit ${commit}`);
      const body = one === undefined ? builds.filter((entry) => entry.commit === commit) : builds.find((entry) => entry.number === Number(one));
      return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: body === undefined ? 404 : 200 });
    };
    return { reads, cancelled: buildkiteCancelProbe(env, fetcher) };
  }

  /** `known` that must not be reached: a cancelled build is no flake to look up. */
  const neverKnown = async (): Promise<KnownVerdict> => {
    throw new Error("known-red was asked");
  };
  const edits = (github: ReturnType<typeof hub>): string[] => github.calls.filter((call) => call.startsWith("pr edit"));

  it("waits while another build replaces the cancelled one, and claims nothing", async () => {
    const github = hub([pr({ statusCheckRollup: failure(5953) })]);
    const { cancelled, reads } = buildkite([CANCELLED, REPLACEMENT]);
    const { verdict } = await poll(wire(github.gh, { cancelled, known: neverKnown }), noCache());
    expect(verdict.work).toBe(false);
    expect(verdict.why).toContain("#2197 buildkite/loggd still running");
    expect(edits(github)).toEqual([]);
    expect(reads).toEqual(["5953", "commit c1"]);
  });

  it("walks on to the next case past a build still running", async () => {
    const github = hub([pr({ statusCheckRollup: failure(5953) }), pr({ number: 2198 })]);
    const { cancelled } = buildkite([CANCELLED, REPLACEMENT]);
    expect((await poll(wire(github.gh, { cancelled }), noCache())).verdict).toMatchObject({ work: true, pr: 2198, reason: "red: buildkite/loggd" });
    expect(github.labels(2197)).toEqual([]);
  });

  it("claims a cancelled build nothing replaces, by its number and without a known-red lookup", async () => {
    const github = hub([pr({ statusCheckRollup: failure(5953) })]);
    const { cancelled } = buildkite([CANCELLED]);
    const { verdict } = await poll(wire(github.gh, { cancelled, known: neverKnown }), noCache());
    expect(verdict).toMatchObject({ work: true, pr: 2197, reason: "cancelled: build 5953" });
    expect(verdict.why).toBe("operator PR #2197 on felipearosr/thing — cancelled: build 5953");
    expect(github.labels(2197)).toEqual(["medi-wip"]);
  });

  it("does not claim a green PR on a list older than the replacement's end", async () => {
    const store = scratch();
    const listed = hub([pr({ statusCheckRollup: failure(5953) })]);
    const first = await poll(wire(listed.gh, { store, cancelled: buildkite([CANCELLED, REPLACEMENT]).cancelled }), noCache());
    expect(first.verdict.work).toBe(false);

    // Five minutes on, the replacement has passed and the list is not due again.
    const github = hub([pr({ statusCheckRollup: [status("buildkite/loggd", "SUCCESS", 5954)] })]);
    const { cancelled } = buildkite([CANCELLED, build(5954, "passed", ["passed"])]);
    const second = await poll(wire(github.gh, { store, cancelled, now: () => T0 + 300_000 }), first.cached);
    expect(github.calls.some(listCall)).toBe(false);
    expect(second.verdict.work).toBe(false);
    expect(second.verdict.why).toContain("#2197 its checks moved since the list was read");
    expect(edits(github)).toEqual([]);
  });

  it("names each cancelled build once, however many checks it carries", async () => {
    const rollup = [status("a", "FAILURE", 1), status("b", "FAILURE", 1), status("c", "FAILURE", 2)];
    const github = hub([pr({ statusCheckRollup: rollup })]);
    const { cancelled } = buildkite([build(1, "canceled", ["canceled"]), build(2, "canceled", ["canceled"])]);
    const { verdict } = await poll(wire(github.gh, { cancelled, rules: { ...RULES, requiredChecks: [] } }), noCache());
    expect(verdict.reason).toBe("cancelled: build 1, build 2");
  });

  it.each([
    ["a job that failed before the cancel", () => buildkite([FAILED_FIRST, REPLACEMENT]).cancelled],
    ["no token", () => buildkite([CANCELLED], {}).cancelled],
    ["an unreadable answer", () => buildkite([]).cancelled],
    ["no probe at all", () => undefined],
  ])("stays red on %s", async (_, probe) => {
    const github = hub([pr({ statusCheckRollup: failure(5953) })]);
    const { verdict } = await poll(wire(github.gh, { cancelled: probe() }), noCache());
    expect(verdict).toMatchObject({ work: true, reason: "red: buildkite/loggd" });
  });

  it("stays red on a check with no link", async () => {
    const { cancelled, reads } = buildkite([CANCELLED]);
    expect((await poll(wire(hub([pr()]).gh, { cancelled }), noCache())).verdict.reason).toBe("red: buildkite/loggd");
    expect(reads).toEqual([]);
  });

  it("tells it apart beside another required check that is still pending", async () => {
    const rules = { ...RULES, requiredChecks: ["buildkite/loggd", "Vercel"] };
    const one = pr({ statusCheckRollup: [...failure(5953), { __typename: "StatusContext", context: "Vercel", state: "PENDING", targetUrl: null }] });
    const replaced = await poll(wire(hub([one]).gh, { rules, cancelled: buildkite([CANCELLED, REPLACEMENT]).cancelled }), noCache());
    expect(replaced.verdict.work).toBe(false);
    expect(replaced.verdict.why).toContain("#2197 buildkite/loggd, Vercel still running");
    const alone = await poll(wire(hub([one]).gh, { rules, cancelled: buildkite([CANCELLED]).cancelled }), noCache());
    expect(alone.verdict).toMatchObject({ work: true, reason: "cancelled: build 5953" });
  });

  it("asks Buildkite nothing about a PR it would not hand over as red", async () => {
    const rollup = { statusCheckRollup: failure(5953) };
    const young = new Date(T0 - 60_000).toISOString();
    const { cancelled, reads } = buildkite([CANCELLED]);
    const skipped = [
      pr({ number: 1, statusCheckRollup: GREEN }),
      pr({ number: 2, statusCheckRollup: PENDING }),
      pr({ number: 3, ...rollup, isDraft: true }),
      pr({ number: 4, ...rollup, commits: [{ ...operator, oid: HEAD, committedDate: young }] }),
      pr({ number: 5, ...rollup, labels: [{ name: "medi-blocked" }] }),
      pr({ number: 6, ...rollup, headRefName: "rafa/12-x" }),
    ];
    expect((await poll(wire(hub(skipped).gh, { cancelled }), noCache())).verdict.work).toBe(false);
    const dirty = pr({ number: 7, ...rollup, mergeStateStatus: "DIRTY" });
    expect((await poll(wire(hub([...skipped, dirty]).gh, { cancelled }), noCache())).verdict).toMatchObject({
      pr: 7,
      reason: "conflicting; red: buildkite/loggd",
    });
    // A hand-back happens whatever CI says.
    const back = pr({ number: 8, ...rollup, headRefName: "rafa/12-x", labels: [{ name: "medi-wip" }] });
    expect((await poll(wire(hub([back]).gh, { cancelled, unattended: () => unattended() }), noCache())).verdict.reason).toBe("handback: rafa is back");
    // A head already known red on a flake is the doctor's.
    const settled: Cached = {
      prs: null,
      known: { [`2197@${HEAD}`]: { kind: "known", target: { pr: 2197, sha: HEAD, branch: "felipearosr/thing", build: 5953, jobs: ["j"] }, why: "a flake" } },
    };
    expect((await poll(wire(hub([pr(rollup)]).gh, { cancelled }), settled)).verdict.work).toBe(false);
    expect(reads).toEqual([]);
  });

  it("asks nothing about the cases behind the one it hands over", async () => {
    const { cancelled, reads } = buildkite([CANCELLED, build(6000, "canceled", ["canceled"], "c2")]);
    const github = hub([pr({ statusCheckRollup: failure(5953) }), pr({ number: 2198, statusCheckRollup: failure(6000) })]);
    expect((await poll(wire(github.gh, { cancelled }), noCache())).verdict.pr).toBe(2197);
    expect(reads).toEqual(["5953", "commit c1"]);
  });

  it.each([
    ["replaced", [CANCELLED, REPLACEMENT], null],
    ["not replaced", [CANCELLED], "adopted from rafa; cancelled: build 5953"],
    ["failed first", [FAILED_FIRST], "adopted from rafa; red: buildkite/loggd"],
  ] as const)("reads an adopted PR it already holds the same way: %s", async (_, builds, reason) => {
    const github = hub([pr({ headRefName: "rafa/12-x", labels: [{ name: "medi-wip" }], statusCheckRollup: failure(5953) })]);
    const { cancelled } = buildkite([...builds]);
    const { verdict } = await poll(wire(github.gh, { cancelled, unattended: () => unattended("rafa") }), noCache());
    if (reason === null) {
      expect(verdict.work).toBe(false);
      expect(verdict.why).toContain("#2197 this loop's claim; buildkite/loggd still running");
    } else {
      expect(verdict).toMatchObject({ work: true, resumed: true, reason });
    }
    expect(edits(github)).toEqual([]);
  });

  describe("orphans", () => {
    const orphans = (): OperatorPr[] => [
      pr({ number: 3001, headRefName: "rafa/12-x", statusCheckRollup: failure(5953) }),
      pr({ number: 3002, headRefName: "ralph/14-y", statusCheckRollup: failure(6000) }),
    ];
    const adoption = (identity: { run: string; loop: string; pid: number } | null) => {
      const dir = scratch();
      return { leasePath: join(dir, "ralph-claim-leases.json"), identity, worktree: dir, pidAlive: () => false };
    };
    const IDENTITY = { run: "run-medi", loop: "medi", pid: 424_242 };
    const BUILDS = [CANCELLED, REPLACEMENT, build(6000, "canceled", ["canceled"], "c2")];

    it("adopts the next one past an orphan that is still running", async () => {
      const github = hub(orphans());
      const { cancelled, reads } = buildkite(BUILDS);
      const deps = wire(github.gh, { cancelled, unattended: () => unattended("rafa", "ralph"), adoption: adoption(IDENTITY) });
      const { verdict } = await poll(deps, noCache());
      expect(verdict).toMatchObject({ work: true, pr: 3002, reason: "adopted from ralph; cancelled: build 6000" });
      expect(github.labels(3001)).toEqual([]);
      expect(Object.keys(readLeaseStore(deps.adoption!.leasePath).leases)).toEqual(["14"]);
      expect(reads).toEqual(["5953", "commit c1", "6000", "commit c2"]);
    });

    it("tells the owner of a rescue the settled reason", async () => {
      const labels = [{ name: "merge-handoff" }, { name: "merge-rescue" }];
      const github = hub([{ ...orphans()[0]!, labels }]);
      const { cancelled } = buildkite([CANCELLED]);
      await poll(wire(github.gh, { cancelled, adoption: adoption(IDENTITY) }), noCache());
      expect(github.comments(3001)[0]!.body).toContain("cancelled: build 5953");
    });

    it("asks nothing about an orphan it could not adopt", async () => {
      const { cancelled, reads } = buildkite(BUILDS);
      const base = { cancelled, unattended: () => unattended("rafa", "ralph") };
      await poll(wire(hub(orphans()).gh, { ...base, adoption: adoption(null) }), noCache());

      const holding = wire(hub([...orphans(), pr({ number: 3000, headRefName: "rafa/9-z", labels: [{ name: "medi-wip" }], statusCheckRollup: PENDING })]).gh, {
        ...base,
        adoption: adoption(IDENTITY),
      });
      await withStore(holding.storePath, (open) => {
        open.medicAdoptions = { medi: { pr: 3000, head: HEAD, issue: 9 } };
      });
      await poll(holding, noCache());

      const leased = adoption(IDENTITY);
      const store: LeaseStore = { version: 1, leases: {} };
      claimLease(store, { issue: 12, run: "run-rafa", loop: "rafa", pid: 7, host: "elsewhere", worktree: "/tmp/rafa", branch: "rafa/12-x", nowMs: T0 });
      writeLeaseStore(leased.leasePath, store);
      const blocked = await poll(wire(hub([orphans()[0]!]).gh, { ...base, adoption: leased }), noCache());
      expect(blocked.verdict.why).toContain("rafa's lease on #12 is still");
      expect(reads).toEqual([]);
    });
  });
});

describe("two gates racing for one PR (AC 3)", () => {
  it("exactly one claims it under the machine's claim lock", async () => {
    const dir = scratch();
    const lock = join(dir, "pr-medic-claim.lock");
    const github = hub([pr()]);
    const gate = (loop: string): PollDeps =>
      wire(github.gh, {
        store: dir,
        rules: { ...RULES, loop },
        withLock: (critical) => withClaimLock(lock, critical),
      });

    const [a, b] = await Promise.all([poll(gate("medi"), noCache()), poll(gate("mede"), noCache())]);
    expect([a.verdict.work, b.verdict.work].filter(Boolean)).toHaveLength(1);
    const labels = github.labels(2197).filter((name) => name.endsWith("-wip"));
    expect(labels).toHaveLength(1);
    const winner = a.verdict.work ? "medi" : "mede";
    expect(labels).toEqual([`${winner}-wip`]);
    const loser = a.verdict.work ? b : a;
    expect(loser.verdict.why).toMatch(/claimed by|held by/);
  });

  it("never both claim it when no lock serialises them — the read-back is the fence", async () => {
    // Two hosts: nothing shared but GitHub. Both read the PR free, both write,
    // both read back and see the other — and both take their label back.
    const github = hub([pr()]);
    const gate = (loop: string): PollDeps => wire(github.gh, { rules: { ...RULES, loop } });
    const [a, b] = await Promise.all([poll(gate("medi"), noCache()), poll(gate("mede"), noCache())]);
    expect([a.verdict.work, b.verdict.work].filter(Boolean).length).toBeLessThanOrEqual(1);
    expect(github.labels(2197).filter((name) => name.endsWith("-wip")).length).toBeLessThanOrEqual(1);
  });
});

describe("--once (AC 4)", () => {
  const GATE = join(__dirname, "gate.ts");
  const fixture = JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "loggd", ".ralph", "config.json"), "utf8")) as {
    loops: unknown[];
  };

  /** A project with a medic on its roster, and a `gh` that answers the PR list from a file. */
  function project(prs: OperatorPr[]): { root: string; env: NodeJS.ProcessEnv; calls: () => string[] } {
    const root = scratch();
    mkdirSync(join(root, ".ralph"), { recursive: true });
    writeFileSync(
      join(root, ".ralph", "config.json"),
      // loggd's own roster carries `medi` since loggd#2210 (#249); add it only
      // when the fixture lacks it, or the roster names the loop twice.
      JSON.stringify({
        ...fixture,
        loops: fixture.loops.some((loop) => typeof loop === "object" && (loop as { name?: string }).name === "medi")
          ? fixture.loops
          : [...fixture.loops, { name: "medi", role: "pr-medic" }],
        prMedic: { branches: ["felipearosr/*"] },
      }),
    );
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "gh.log");
    writeFileSync(join(root, "prs.json"), JSON.stringify(listAnswer(prs)));
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
        `if [ "$1 $2" = "api graphql" ]; then cat ${JSON.stringify(join(root, "prs.json"))}; exit 0; fi`,
        "exit 1",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      RALPH_PROJECT: root,
      RALPH_LOOP_NAME: "medi",
      RALPH_BUILDKITE_READ_TOKEN: "",
      RALPH_BUILDKITE_RETRY_TOKEN: "",
    };
    return { root, env, calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
  }

  const fresh = (): OperatorPr => pr({ commits: [{ ...operator, oid: HEAD, committedDate: new Date(Date.now() - 3_600_000).toISOString() }] });

  it("prints the case and exits 0 when there is one, claiming nothing under --dry-run", () => {
    const { root, env, calls } = project([{ ...fresh(), mergeStateStatus: "DIRTY" }]);
    const run = spawnSync("bun", [GATE, "--once", "--dry-run"], { cwd: root, env, encoding: "utf8", timeout: 30_000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split("\n").at(-1)).toBe(
      `pr-medic-gate: work available — ${caseText(fresh(), "conflicting; red: buildkite/loggd")}`,
    );
    expect(calls().filter((call) => !listCall(call))).toEqual([]);
  });

  it("sweeps the merge hand-offs before a waiting poll, and never for a single ask", () => {
    const { root, env } = project([{ ...fresh(), isDraft: true }]);
    const swept = join(root, "swept.log");
    const real = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim();
    // The sweep is the one `bun` the gate finds on PATH. It ends the waiting
    // gate that started it, which would otherwise poll for ever.
    writeFileSync(join(root, "bin", "bun"), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(swept)}\nkill $PPID\n`);
    chmodSync(join(root, "bin", "bun"), 0o755);
    const on = { ...env, RALPH_MERGE_HANDOFF_MAX: "2" };
    const once = spawnSync(real, [GATE, "--once"], { cwd: root, env: on, encoding: "utf8", timeout: 30_000 });
    expect(once.status).toBe(1);
    expect(existsSync(swept)).toBe(false);
    spawnSync(real, [GATE, "1"], { cwd: root, env: on, encoding: "utf8", timeout: 30_000 });
    expect(readFileSync(swept, "utf8")).toMatch(/claims\/merge-handoff\.ts sweep\n$/);
  });

  it("prints why there is nothing and exits 1", () => {
    const { root, env } = project([{ ...fresh(), isDraft: true }]);
    const run = spawnSync("bun", [GATE, "--once"], { cwd: root, env, encoding: "utf8", timeout: 30_000 });
    expect(run.status).toBe(1);
    expect(run.stdout.trim()).toBe(verdictLine({ work: false, why: "no red operator PR to take — #2197 draft", pr: null, reason: null }));
  });
});

describe("the open pull request list", () => {
  it("is one GraphQL query that names no commit authors, and no `gh pr list`", async () => {
    const github = hub([pr({ statusCheckRollup: GREEN })]);
    await poll(wire(github.gh), noCache());
    expect(github.calls).toHaveLength(1);
    expect(github.calls[0]).toMatch(/^api graphql /);
    // `gh pr list` reads a hundred authors a commit, about twenty times the cost.
    expect(github.calls[0]).not.toContain("authors");
    expect(github.calls[0]).not.toContain("pr list");
  });

  /** One good read, then, ten minutes on, `answer`; the fresh list would show no case. */
  async function afterGood(answer: Ran, first: OperatorPr) {
    const store = scratch();
    const good = await poll(wire(hub([first]).gh, { store, dryRun: true }), noCache());
    const github = hub([], { fail: (args) => (isList(args) ? answer : null) });
    const second = await poll(wire(github.gh, { store, now: () => T0 + 600_000 }), good.cached);
    return { good, second, calls: github.calls };
  }
  const errors = (message: string) => ({ data: null, errors: [{ message }, { message: "try later" }] });

  it.each<[string, Ran, string]>([
    ["refused", fail("HTTP 502"), "HTTP 502"],
    ["malformed", ok({ data: { repository: { pullRequests: { nodes: [{ number: 1 }] } } } }), "the answer was not a list"],
    ["errors-only", ok(errors("Something went wrong")), "Something went wrong; try later"],
  ])("goes on with its cached list after a %s answer, and says GitHub is unread", async (_, answer, detail) => {
    const { good, second } = await afterGood(answer, pr({ statusCheckRollup: GREEN }));
    expect(second.cached.prs).toEqual(good.cached.prs);
    expect(second.verdict.why).toContain("#2197");
    expect(second.verdict.unread).toEqual({ source: "GitHub", detail });
  });

  it.each<[string, Ran]>([
    ["refused", fail("HTTP 403: API rate limit exceeded for user")],
    ["answered with errors", ok(errors("API rate limit already exceeded for user"))],
    ["answered with a list and errors", ok({ ...listAnswer([pr()]), errors: [{ message: "API rate limit exceeded" }] })],
  ])("starts no iteration on a throttled read, %s, though the cached list holds a case", async (_, answer) => {
    const { good, second, calls } = await afterGood(answer, pr());
    expect(good.verdict).toMatchObject({ work: true, pr: 2197 });
    expect(second.verdict).toMatchObject({ work: false, rateLimited: true, unread: { source: "GitHub", throttled: { retryAfterSeconds: null } } });
    expect(second.cached.prs).toEqual(good.cached.prs);
    expect(calls).toHaveLength(1);
  });
});

/* --------------------------------------------------------------------------
 * The gate on the runner (#321), in process: a fake clock that moves only when
 * the runner naps, and a scripted poll in place of GitHub.
 * ----------------------------------------------------------------------- */

describe("the gate on the runner (#321)", () => {
  const START = new Date("2026-12-08T12:00:00Z");
  const UNREAD = { RALPH_SECRET_REREAD: "1", RALPH_ROLE_SECRETS_GATE: "GH_TOKEN", RALPH_ROLE_SECRETS_UNREAD: "GH_TOKEN" };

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

  const retried = (outcome: HeadRetryResult["outcome"], why: string): HeadRetryResult => ({ outcome, why, retried: null, ghCalls: 0 });

  const IDLE_WHY = "no red operator PR to take — #2197 green";

  function idlePoll(over: Partial<Verdict> = {}, retries: HeadRetryResult[] = []): Omit<Polled, "cached"> {
    return { verdict: { work: false, why: IDLE_WHY, pr: null, reason: null, ...over }, calls: 0, retried: retries };
  }

  const REASON = "conflicting; red: buildkite/loggd, CI — e2e: unit";
  const WORK: Verdict = { work: true, why: caseText(pr(), REASON), pr: 2197, reason: REASON };
  const workPoll = (verdict: Verdict = WORK, retries: HeadRetryResult[] = []): Omit<Polled, "cached"> => ({ verdict, calls: 0, retried: retries });

  /**
   * A poll that answers from a script, stamping each answer with a cache of
   * its own so a test can see which cache the next poll was handed. A script
   * that runs out throws.
   */
  function scripted(script: Omit<Polled, "cached">[]): { poll: (cached: Cached) => Promise<Polled>; received: Cached[] } {
    const received: Cached[] = [];
    return {
      received,
      poll: async (cached) => {
        received.push(cached);
        const step = script[received.length - 1];
        if (step === undefined) throw new Error("script exhausted");
        return { ...step, cached: { prs: null, known: { [`${received.length}@abc`]: { kind: "unknown", why: "branch" } } } };
      },
    };
  }

  const gate = (s: { poll: (cached: Cached) => Promise<Polled> }, random: () => number = () => 0.5) =>
    prMedicGate({ poll: s.poll, loop: "medi", random });

  it("hands each poll the read cache the previous poll returned", async () => {
    const f = fakeWorld();
    const s = scripted([idlePoll(), idlePoll(), workPoll()]);
    await runGate(gate(s), ["60"], f.world);
    expect(s.received).toEqual([
      noCache(),
      { prs: null, known: { "1@abc": { kind: "unknown", why: "branch" } } },
      { prs: null, known: { "2@abc": { kind: "unknown", why: "branch" } } },
    ]);
  });

  it("prints retry lines in a wait only when they change", async () => {
    const f = fakeWorld();
    const busy = [retried("busy", "another doctor holds the retry")];
    const capped = [retried("capped", "no retries left today")];
    const s = scripted([idlePoll({}, busy), idlePoll({}, busy), idlePoll(), idlePoll({}, busy), idlePoll({}, capped), workPoll()]);
    finishGate("pr-medic-gate", await runGate(gate(s), ["60"], f.world), f.world);
    expect(f.out.map((line) => (line.startsWith(`pr-medic-gate: ${IDLE_WHY} at `) ? "waiting" : line))).toEqual([
      "pr-medic-gate: retry busy — another doctor holds the retry",
      "waiting",
      // Repeated: not printed.
      "waiting",
      // No retry ran: nothing printed, and the memory is kept.
      "waiting",
      // The same set as the last one printed: still not news.
      "waiting",
      "pr-medic-gate: retry capped — no retries left today",
      "waiting",
      `pr-medic-gate: work available — ${WORK.why}`,
    ]);
  });

  it("prints every retry line on a single ask, before the verdict", async () => {
    const f = fakeWorld();
    const busy = retried("busy", "another doctor holds the retry");
    const s = scripted([idlePoll({}, [busy, busy])]);
    expect(finishGate("pr-medic-gate", await runGate(gate(s), ["--once"], f.world), f.world)).toBe(1);
    expect(f.out).toEqual([
      "pr-medic-gate: retry busy — another doctor holds the retry",
      "pr-medic-gate: retry busy — another doctor holds the retry",
      `pr-medic-gate: nothing to do — ${IDLE_WHY}`,
    ]);
    expect(f.naps).toEqual([]);
  });

  it("prints the resumed line after the retry lines and before the work line, which is last", async () => {
    for (const argv of [["--once"], ["60"]]) {
      const f = fakeWorld();
      const s = scripted([workPoll({ ...WORK, resumed: true }, [retried("none", "nothing to retry")])]);
      expect(finishGate("pr-medic-gate", await runGate(gate(s), argv, f.world), f.world)).toBe(0);
      expect(f.out).toEqual([
        "pr-medic-gate: retry none — nothing to retry",
        "pr-medic-gate: PR #2197 already carries medi-wip — resuming this loop's claim",
        `pr-medic-gate: work available — ${WORK.why}`,
      ]);
    }
  });

  it("hands the work over as fields: the watched PR and the intake, whole", async () => {
    const outcome = await runGate(gate(scripted([workPoll()])), [], fakeWorld().world);
    expect(outcome).toEqual({
      kind: "work",
      case: WORK.why,
      fields: { watchPr: 2197, intake: { pr: "2197", reason: REASON } },
    });
    const text = outcomeFileText("pr-medic-gate", outcome) ?? "";
    const lines = text.split("\n");
    expect(lines).toContain("fields=yes");
    expect(lines).toContain("watch_pr=2197");
    expect(lines).toContain("intake.pr=2197");
    expect(lines).toContain(`intake.reason=${REASON}`);
    expect(text).not.toContain("held");
    expect(text).not.toContain("claimed");
  });

  it("answers a work verdict missing its PR without fields, so the case text stands", async () => {
    const outcome = await runGate(gate(scripted([workPoll({ ...WORK, pr: null })])), [], fakeWorld().world);
    expect(outcome).toEqual({ kind: "work", case: WORK.why });
    expect(outcomeFileText("pr-medic-gate", outcome)).toContain("fields=no");
  });

  it("waits out a throttled poll by what GitHub asked for", async () => {
    const f = fakeWorld(UNREAD);
    const s = scripted([idlePoll({ why: throttledWhy(90), rateLimited: true, retryAfterSeconds: 90 })]);
    expect(finishGate("pr-medic-gate", await runGate(gate(s, () => 0), ["300"], f.world), f.world)).toBe(0);
    expect(f.out).toEqual([
      `pr-medic-gate: ${throttledWhy(90)} at 2026-12-08T12:00:00Z — waiting ${throttleWaitSeconds(90)}s (poll 1, idle 0s)`,
      `pr-medic-gate: secret re-read due — handing back to the supervisor — poll again in ${throttleWaitSeconds(90)}s — after poll 1`,
    ]);
  });

  it("jitters an idle poll's wait", async () => {
    const f = fakeWorld(UNREAD);
    finishGate("pr-medic-gate", await runGate(gate(scripted([idlePoll()]), () => 0), ["300"], f.world), f.world);
    expect(f.out).toEqual([
      `pr-medic-gate: ${IDLE_WHY} at 2026-12-08T12:00:00Z — waiting 240s (poll 1, idle 0s)`,
      "pr-medic-gate: secret re-read due — handing back to the supervisor — poll again in 240s — after poll 1",
    ]);
  });

  it("waits out a throwing poll on a jittered interval, and reports it broken on a single ask", async () => {
    const f = fakeWorld(UNREAD);
    finishGate("pr-medic-gate", await runGate(gate(scripted([]), () => 1), ["100"], f.world), f.world);
    expect(f.out).toEqual([
      "pr-medic-gate: the poll failed: script exhausted at 2026-12-08T12:00:00Z — waiting 120s (poll 1, idle 0s)",
      "pr-medic-gate: secret re-read due — handing back to the supervisor — poll again in 120s — after poll 1",
    ]);
    const once = fakeWorld();
    expect(finishGate("pr-medic-gate", await runGate(gate(scripted([])), ["--once"], once.world), once.world)).toBe(2);
    expect(once.err).toEqual(["script exhausted"]);
    expect(once.out).toEqual([]);
  });
});
