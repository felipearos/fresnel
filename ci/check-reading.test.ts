// @vitest-environment node
/**
 * What `ci/check-reading.ts` promises everyone who asks what the checks of a
 * pull request or a commit say: one list of checks has one verdict, whichever
 * way GitHub was read. Each row of the table is rendered as `gh pr view --json`
 * answers, as the three REST calls for a pull request do and as the two for a
 * commit do, read back through a fake `gh`, and judged against the same
 * expectation. The cancelled builds go through the real
 * Buildkite probe, over a fetcher that holds the builds.
 */
import { describe, expect, it, vi } from "vitest";

import type { Build, Fetcher, Job } from "./bk-log";
import {
  judgeChecks,
  readCommitChecks,
  readPullRequest,
  requiredFromEnv,
  type CheckState,
  type ChecksReading,
  type CommitChecks,
  type Gh,
  type GhResult,
  type Verdict,
} from "./check-reading";
import type { CancelProbe, CancelledBuild } from "./ci-cancelled";
import { buildkiteCancelProbe } from "./ci-queue-probe";

const HEAD = "abc";
const RATE_LIMITED = "GraphQL: API rate limit already exceeded for user ID 1.";

/** One reported check, in neither adapter's spelling. A commit status has no "skip". */
type Entry =
  | { kind: "run"; name: string; state: CheckState; url: string }
  | { kind: "status"; name: string; state: Exclude<CheckState, "skip">; url: string };

const run = (name: string, state: CheckState, url = `https://ci.example/${name}`): Entry => ({
  kind: "run",
  name,
  state,
  url,
});
const status = (name: string, state: Exclude<CheckState, "skip">, url = `https://ci.example/${name}`): Entry => ({
  kind: "status",
  name,
  state,
  url,
});

const CONCLUSION: Record<CheckState, string | null> = { pass: "SUCCESS", fail: "FAILURE", skip: "SKIPPED", pending: null };
const runStatus = (state: CheckState): string => (state === "pending" ? "IN_PROGRESS" : "COMPLETED");
const CONTEXT_STATE = { pass: "SUCCESS", fail: "FAILURE", pending: "PENDING" } as const;

/** The entries as `gh pr view --json` prints them. */
const viewPayload = (entries: readonly Entry[]): string =>
  JSON.stringify({
    state: "OPEN",
    mergedAt: null,
    labels: [],
    headRefOid: HEAD,
    mergeable: "MERGEABLE",
    mergeStateStatus: "BLOCKED",
    statusCheckRollup: entries.map((entry) =>
      entry.kind === "run"
        ? {
            __typename: "CheckRun",
            name: entry.name,
            status: runStatus(entry.state),
            conclusion: CONCLUSION[entry.state],
            detailsUrl: entry.url,
          }
        : {
            __typename: "StatusContext",
            context: entry.name,
            state: CONTEXT_STATE[entry.state],
            targetUrl: entry.url,
          },
    ),
  });

interface RestPayloads {
  pull: string;
  runs: string;
  status: string;
}

/** The same entries as the three REST calls print them; `more` counts entries the page does not hold. */
const restPayloads = (entries: readonly Entry[], more = { runs: 0, statuses: 0 }): RestPayloads => {
  const checkRuns = entries.flatMap((entry) =>
    entry.kind === "run"
      ? [
          {
            name: entry.name,
            status: runStatus(entry.state).toLowerCase(),
            conclusion: CONCLUSION[entry.state]?.toLowerCase() ?? null,
            details_url: entry.url,
          },
        ]
      : [],
  );
  const statuses = entries.flatMap((entry) =>
    entry.kind === "status"
      ? [{ context: entry.name, state: CONTEXT_STATE[entry.state].toLowerCase(), target_url: entry.url }]
      : [],
  );
  return {
    pull: JSON.stringify({
      state: "open",
      merged_at: null,
      labels: [],
      head: { sha: HEAD },
      mergeable: true,
      mergeable_state: "blocked",
    }),
    runs: JSON.stringify({ total_count: checkRuns.length + more.runs, check_runs: checkRuns }),
    status: JSON.stringify({ state: "pending", total_count: statuses.length + more.statuses, statuses }),
  };
};

const ok = (stdout: string): GhResult => ({ status: 0, stdout, stderr: "" });
const failed = (stderr: string): GhResult => ({ status: 1, stdout: "", stderr });

/** A `gh` whose GraphQL quota is spent, so the read goes over REST. */
const restGh = (answers: Record<keyof RestPayloads, GhResult>, calls: string[] = []): Gh => (args) => {
  if (args[0] === "pr") return failed(RATE_LIMITED);
  const path = args[1] ?? "";
  calls.push(path);
  if (path.includes("/pulls/")) return answers.pull;
  if (path.includes("/check-runs")) return answers.runs;
  if (path.includes("/status")) return answers.status;
  return failed(`unexpected gh ${args.join(" ")}`);
};

const restAnswers = (payloads: RestPayloads): Record<keyof RestPayloads, GhResult> => ({
  pull: ok(payloads.pull),
  runs: ok(payloads.runs),
  status: ok(payloads.status),
});

interface Adapter {
  adapter: string;
  via: "rest" | undefined;
  /** `head` is absent from a commit's read: the caller named the commit. */
  read: (
    entries: readonly Entry[],
    more: boolean,
  ) => { ok: true; snapshot: CommitChecks & { head?: string }; via?: "rest" } | { ok: false; error: string };
}

const ADAPTERS: Adapter[] = [
  {
    adapter: "gh pr view",
    via: undefined,
    read: (entries, more) => {
      const got = readPullRequest("7", null, () => ok(viewPayload(entries)));
      // `gh pr view` follows every page, so no payload of its own can be
      // partial. The mark is set by hand: the verdict on an incomplete list
      // must not depend on which adapter read it.
      return got.ok && more ? { ...got, snapshot: { ...got.snapshot, partial: true } } : got;
    },
  },
  {
    adapter: "REST",
    via: "rest",
    read: (entries, more) =>
      readPullRequest("7", null, restGh(restAnswers(restPayloads(entries, { runs: more ? 1 : 0, statuses: 0 })))),
  },
  {
    adapter: "a commit over REST",
    via: undefined,
    read: (entries, more) => {
      const payloads = restPayloads(entries, { runs: more ? 1 : 0, statuses: 0 });
      const got = readCommitChecks(HEAD, null, restGh(restAnswers(payloads)));
      return got.ok ? { ok: true, snapshot: got.read } : got;
    },
  },
];

const COMMIT = "ac5d4be86aacdc22297a9238ac1d36cbb1389d8d";
const buildUrl = (number: number): string => `https://buildkite.com/acme-org/acme/builds/${number}`;

const build = (number: number, state: string, jobs: Record<string, string>): Build => ({
  number,
  state,
  branch: "acme/1-x",
  commit: COMMIT,
  web_url: buildUrl(number),
  jobs: Object.entries(jobs).map(
    ([key, jobState]): Job => ({
      id: `job-${number}-${key}`,
      type: "script",
      name: key,
      step_key: key,
      state: jobState,
      exit_status: jobState === "passed" ? 0 : null,
      soft_failed: false,
      retried: false,
    }),
  ),
});

const CANCELLED = build(12, "canceled", { lint: "passed", test: "canceled" });
const FAILED_THEN_CANCELLED = build(12, "canceled", { lint: "failed", test: "canceled" });
const REPLACEMENT = build(13, "running", { lint: "passed", test: "running" });

/** The real probe, asking a Buildkite that holds these builds. */
const buildkite = (...builds: Build[]): CancelProbe => {
  const fetcher: Fetcher = async (url) => {
    const one = /\/builds\/(\d+)\?/.exec(url);
    if (one === null) return new Response(JSON.stringify(builds), { status: 200 });
    const found = builds.find((entry) => entry.number === Number(one[1]));
    return new Response(JSON.stringify(found ?? { message: "Not Found" }), { status: found ? 200 : 404 });
  };
  return buildkiteCancelProbe({ RALPH_BUILDKITE_READ_TOKEN: "bkua_test" }, fetcher);
};
const unreadable = buildkiteCancelProbe(
  { RALPH_BUILDKITE_READ_TOKEN: "bkua_test" },
  async () => new Response("not json", { status: 200 }),
);

interface Row {
  name: string;
  reported: Entry[];
  required: string[];
  probe?: CancelProbe;
  /** GitHub holds more checks than the read shows. */
  more?: true;
  expected: {
    verdict: Verdict;
    /** The judged checks; a third element pins the link as well. */
    checks: Array<[name: string, state: CheckState, url?: string]>;
    incomplete: boolean;
    cancelled: CancelledBuild[] | null;
  };
}

const whole = { incomplete: false, cancelled: null };
const BK = "buildkite/acme";
const cancelledStatus = status(BK, "fail", buildUrl(12));
const stillRed: Row["expected"] = { verdict: "red", checks: [[BK, "fail", buildUrl(12)]], ...whole };

const ROWS: Row[] = [
  // With a required list.
  {
    name: "every required check passed, an unrequired one is pending",
    reported: [run("lint", "pass"), run("acme-queue", "pending"), status(BK, "pass")],
    required: [BK, "lint"],
    expected: { verdict: "green", checks: [[BK, "pass"], ["lint", "pass"]], ...whole },
  },
  {
    name: "a required check failed",
    reported: [run("lint", "pass"), status(BK, "fail")],
    required: [BK, "lint"],
    expected: { verdict: "red", checks: [[BK, "fail"], ["lint", "pass"]], ...whole },
  },
  {
    name: "a required check has not reported",
    reported: [run("lint", "pass")],
    required: [BK, "lint"],
    expected: { verdict: "running", checks: [[BK, "pending"], ["lint", "pass"]], ...whole },
  },
  {
    name: "nothing reported, with a required list",
    reported: [],
    required: [BK],
    expected: { verdict: "running", checks: [[BK, "pending"]], ...whole },
  },
  // Without one, every check counts.
  {
    name: "no required list: all passed or skipped",
    reported: [run("lint", "pass"), run("docs", "skip"), status(BK, "pass")],
    required: [],
    expected: { verdict: "green", checks: [["lint", "pass"], ["docs", "skip"], [BK, "pass"]], ...whole },
  },
  {
    name: "no required list: one is pending",
    reported: [run("lint", "pass"), status(BK, "pending")],
    required: [],
    expected: { verdict: "running", checks: [["lint", "pass"], [BK, "pending"]], ...whole },
  },
  {
    name: "no required list: one failed",
    reported: [run("lint", "fail"), status(BK, "pass")],
    required: [],
    expected: { verdict: "red", checks: [["lint", "fail"], [BK, "pass"]], ...whole },
  },
  {
    name: "no required list: nothing reported",
    reported: [],
    required: [],
    expected: { verdict: "none", checks: [], ...whole },
  },
  // One name reported twice takes its worst state, in either order.
  ...(
    [
      ["pass", "fail", "fail", "red"],
      ["fail", "pass", "fail", "red"],
      ["pass", "pending", "pending", "running"],
      ["pending", "pass", "pending", "running"],
      ["fail", "pending", "fail", "red"],
      ["pending", "fail", "fail", "red"],
    ] as const
  ).map(
    ([first, second, worst, verdict]): Row => ({
      name: `one name reported ${first}, then ${second}`,
      reported: [run("lint", first, "https://ci.example/1"), run("lint", second, "https://ci.example/2")],
      required: ["lint"],
      expected: {
        verdict,
        checks: [["lint", worst, worst === first ? "https://ci.example/1" : "https://ci.example/2"]],
        ...whole,
      },
    }),
  ),
  // Cancelled builds, which GitHub shows as failed.
  {
    name: "a cancelled build with a running replacement",
    reported: [cancelledStatus],
    required: [BK],
    probe: buildkite(CANCELLED, REPLACEMENT),
    expected: {
      verdict: "running",
      checks: [[BK, "pending", buildUrl(13)]],
      incomplete: false,
      cancelled: [{ build: 12, url: buildUrl(12), replacement: { build: 13, url: buildUrl(13) } }],
    },
  },
  {
    name: "a cancelled build with no replacement",
    reported: [cancelledStatus],
    required: [BK],
    probe: buildkite(CANCELLED),
    expected: { ...stillRed, cancelled: [{ build: 12, url: buildUrl(12), replacement: null }] },
  },
  {
    name: "a cancelled build in which a job had failed",
    reported: [cancelledStatus],
    required: [BK],
    probe: buildkite(FAILED_THEN_CANCELLED, REPLACEMENT),
    expected: stillRed,
  },
  {
    name: "an unreadable Buildkite answer",
    reported: [cancelledStatus],
    required: [BK],
    probe: unreadable,
    expected: stillRed,
  },
  {
    name: "a probe that throws",
    reported: [cancelledStatus],
    required: [BK],
    probe: async () => {
      throw new Error("boom");
    },
    expected: stillRed,
  },
  { name: "a failed build and no probe", reported: [cancelledStatus], required: [BK], expected: stillRed },
  // Both orders: only one of the two stands for the name in the judged checks,
  // and the probe has to hear about the other one too.
  {
    name: "one name failed twice, cancelled first and real second",
    reported: [run(BK, "fail", buildUrl(12)), run(BK, "fail", "https://ci.example/real")],
    required: [BK],
    probe: buildkite(CANCELLED, REPLACEMENT),
    expected: stillRed,
  },
  {
    name: "one name failed twice, real first and cancelled second",
    reported: [run(BK, "fail", "https://ci.example/real"), run(BK, "fail", buildUrl(12))],
    required: [BK],
    probe: buildkite(CANCELLED, REPLACEMENT),
    expected: { ...stillRed, checks: [[BK, "fail", "https://ci.example/real"]] },
  },
  // Incomplete pages prove a failure and nothing else.
  {
    name: "an incomplete page showing a failure",
    reported: [run("lint", "fail"), run("docs", "pass")],
    required: ["lint"],
    more: true,
    expected: { verdict: "red", checks: [["lint", "fail"]], incomplete: true, cancelled: null },
  },
  {
    name: "an incomplete page with only passes",
    reported: [run("lint", "pass"), run("docs", "pass")],
    required: ["lint"],
    more: true,
    expected: { verdict: "running", checks: [["lint", "pass"]], incomplete: true, cancelled: null },
  },
  {
    name: "an incomplete page listing nothing, with no required list",
    reported: [],
    required: [],
    more: true,
    expected: { verdict: "running", checks: [], incomplete: true, cancelled: null },
  },
];

/** The part of a reading a row speaks about, its links only where the row names one. */
const summary = (reading: ChecksReading, expected: Row["expected"]): Row["expected"] => ({
  verdict: reading.verdict,
  checks: reading.checks.map((check, i) =>
    expected.checks[i]?.[2] === undefined ? [check.name, check.state] : [check.name, check.state, check.url ?? ""],
  ),
  incomplete: reading.incomplete,
  cancelled: reading.cancelled,
});

describe.each(ADAPTERS)("the verdict on checks read through $adapter", ({ read, via }) => {
  it.each(ROWS)("$name → $expected.verdict", async ({ reported, required, probe, more, expected }) => {
    const got = read(reported, more === true);
    if (!got.ok) throw new Error(`the read failed: ${got.error}`);
    expect(got.via).toBe(via);
    if (got.snapshot.head !== undefined) expect(got.snapshot.head).toBe(HEAD);
    expect(summary(await judgeChecks(got.snapshot, required, probe), expected)).toEqual(expected);
  });

  it("asks the probe nothing unless the verdict is red", async () => {
    const probe = vi.fn<CancelProbe>(async () => null);
    const lists: Array<[Entry[], string[]]> = [
      [[], []],
      [[run("lint", "pass")], ["lint"]],
      [[run("lint", "fail"), status(BK, "pending")], []],
      [[run("lint", "fail")], ["lint", BK]],
      [[run("lint", "pass"), run("docs", "fail")], ["lint"]],
    ];
    for (const [entries, required] of lists) {
      const got = read(entries, false);
      if (!got.ok) throw new Error(`the read failed: ${got.error}`);
      expect((await judgeChecks(got.snapshot, required, probe)).verdict).not.toBe("red");
    }
    expect(probe).not.toHaveBeenCalled();
  });

  it("asks the probe only about failed checks the verdict was judged on", async () => {
    const asked: string[] = [];
    const probe: CancelProbe = async (check) => {
      asked.push(`${check.name} ${check.state}`);
      return { build: 12, url: null, replacement: null };
    };
    const got = read([run("lint", "pass"), run("docs", "fail"), status(BK, "fail")], false);
    if (!got.ok) throw new Error(`the read failed: ${got.error}`);
    await judgeChecks(got.snapshot, [BK, "lint"], probe);
    expect(asked).toEqual([`${BK} fail`]);
  });
});

describe("the REST read", () => {
  it("asks for full pages of check runs and statuses", () => {
    const calls: string[] = [];
    const got = readPullRequest("7", null, restGh(restAnswers(restPayloads([run("lint", "pass")])), calls));
    expect(got.ok).toBe(true);
    expect(calls).toEqual([
      "repos/{owner}/{repo}/pulls/7",
      `repos/{owner}/{repo}/commits/${HEAD}/check-runs?per_page=100`,
      `repos/{owner}/{repo}/commits/${HEAD}/status?per_page=100`,
    ]);
  });

  it.each([
    ["check runs", { runs: 1, statuses: 0 }],
    ["statuses", { runs: 0, statuses: 1 }],
  ])("is partial when only the %s go past the page", (_what, more) => {
    const entries = [run("lint", "pass"), status(BK, "pass")];
    const got = readPullRequest("7", null, restGh(restAnswers(restPayloads(entries, more))));
    expect(got).toMatchObject({ ok: true, snapshot: { partial: true } });
  });
});

describe("the read of a commit", () => {
  const answers = restAnswers(restPayloads([run("lint", "pass"), status(BK, "fail")]));

  it("makes two calls, one for check runs and one for statuses", () => {
    const calls: string[][] = [];
    const gh = restGh(answers);
    const got = readCommitChecks(HEAD, "acme-org/acme", (args) => {
      calls.push(args);
      return gh(args);
    });
    expect(got).toEqual({
      ok: true,
      read: {
        checks: [
          { name: "lint", state: "pass", url: "https://ci.example/lint" },
          { name: BK, state: "fail", url: `https://ci.example/${BK}` },
        ],
      },
    });
    expect(calls).toEqual([
      ["api", `repos/acme-org/acme/commits/${HEAD}/check-runs?per_page=100`],
      ["api", `repos/acme-org/acme/commits/${HEAD}/status?per_page=100`],
    ]);
  });

  it("encodes a ref with a slash, in the checkout's own repo when none is named", () => {
    const calls: string[] = [];
    expect(readCommitChecks("acme/1-x", null, restGh(answers, calls)).ok).toBe(true);
    expect(calls).toEqual([
      "repos/{owner}/{repo}/commits/acme%2F1-x/check-runs?per_page=100",
      "repos/{owner}/{repo}/commits/acme%2F1-x/status?per_page=100",
    ]);
  });

  it("does not ask for statuses when the check runs call fails", () => {
    const calls: string[] = [];
    const got = readCommitChecks(HEAD, null, restGh({ ...answers, runs: failed("HTTP 502") }, calls));
    expect(got).toEqual({ ok: false, error: "HTTP 502" });
    expect(calls).toHaveLength(1);
  });

  it("answers ok: false on a ref that cannot be encoded", () => {
    const gh = vi.fn<Gh>(() => ok("{}"));
    expect(readCommitChecks("\ud800", null, gh)).toEqual({ ok: false, error: expect.any(String) });
    expect(gh).not.toHaveBeenCalled();
  });

  it.each([
    ["check runs", { runs: 1, statuses: 0 }],
    ["statuses", { runs: 0, statuses: 1 }],
  ])("is partial when only the %s go past the page", (_what, more) => {
    const payloads = restPayloads([run("lint", "pass"), status(BK, "pass")], more);
    expect(readCommitChecks(HEAD, null, restGh(restAnswers(payloads)))).toMatchObject({ ok: true, read: { partial: true } });
  });
});

describe("a read that fails", () => {
  const BAD: Array<[string, GhResult]> = [
    ["not JSON", ok("not json")],
    ["null", ok("null")],
    ["a list", ok("[]")],
    ["an empty object", ok("{}")],
    ["a gh failure", failed("HTTP 502")],
    ["a gh that did not run", { status: null, stdout: "", stderr: "", error: new Error("spawn gh ENOENT") }],
  ];

  it.each(BAD)("answers ok: false for a commit on %s, whichever call it came from", (_what, answer) => {
    const good = restAnswers(restPayloads([run("lint", "pass")]));
    for (const call of ["runs", "status"] as const) {
      const got = readCommitChecks(HEAD, null, restGh({ ...good, [call]: answer }));
      expect(got, call).toEqual({ ok: false, error: expect.any(String) });
    }
  });

  it.each(BAD)("answers ok: false through gh pr view on %s", (_what, answer) => {
    const got = readPullRequest("7", null, () => answer);
    expect(got).toEqual({ ok: false, error: expect.any(String) });
  });

  it.each(BAD)("answers ok: false over REST on %s, whichever call it came from", (_what, answer) => {
    const good = restAnswers(restPayloads([run("lint", "pass")]));
    for (const call of ["pull", "runs", "status"] as const) {
      const got = readPullRequest("7", null, restGh({ ...good, [call]: answer }));
      expect(got, call).toEqual({ ok: false, error: expect.any(String), via: "rest" });
    }
  });
});

describe("requiredFromEnv", () => {
  it("trims every name and drops blanks, because a check name is matched exactly", () => {
    // An untrimmed name matches no check, so nothing is ever pending and a busy
    // host reads as idle to the host lease.
    expect(requiredFromEnv({ RALPH_REQUIRED_CHECKS: " buildkite/acme-app \n\n  test  \n" })).toEqual(["buildkite/acme-app", "test"]);
    expect(requiredFromEnv({})).toEqual([]);
    expect(requiredFromEnv({ RALPH_REQUIRED_CHECKS: "   " })).toEqual([]);
  });
});
