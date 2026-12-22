// @vitest-environment node
/**
 * What `ci/ci-cancelled.ts` promises `ci/pr-wait.ts`: a build is cancelled only
 * when nothing in it failed, and everything it cannot answer is null, so the
 * check stays red. The builds are real ones from 2026-12-10 to 2026-12-21, cut
 * down to the fields read and with the names replaced: all of them reached
 * GitHub as a FAILURE status, the cancelled ones as "Build #N canceled by …".
 */
import { describe, expect, it, vi } from "vitest";

import type { Build, Fetcher, Job } from "./bk-log";
import { cancelledClean, judgeCancelled } from "./ci-cancelled";
import { buildkiteCancelProbe, buildkiteCancelReader } from "./ci-queue-probe";
import { wait, type Check, type Options, type PrSnapshot, type Read } from "./pr-wait";

const COMMIT = "ac5d4be86aacdc22297a9238ac1d36cbb1389d8d";

const jobs = (states: Record<string, string>, over: Record<string, Partial<Job>> = {}): Job[] =>
  Object.entries(states).map(([key, state]) => ({
    id: `job-${key}`,
    type: "script",
    name: key,
    step_key: key,
    state,
    exit_status: state === "passed" ? 0 : null,
    soft_failed: false,
    retried: false,
    ...over[key],
  }));

const build = (number: number, state: string, list: Job[], over: Partial<Build> = {}): Build => ({
  number,
  state,
  branch: "acme/1-x",
  commit: COMMIT,
  web_url: `https://buildkite.com/acme-org/acme/builds/${number}`,
  jobs: list,
  ...over,
});

/** The steps that never apply to a pull request: every PR build carries them as `broken`. */
const NOT_ON_A_PR = { "migration-apply": "broken", "nightly-smoke": "broken", "db-backup": "broken", renovate: "broken" };

/** Cancelled through the API with its quality job running (`exit -1`, `signal_reason: cancel`). */
const CANCELLED = build(
  5953,
  "canceled",
  jobs(
    { upload: "passed", sentinel: "passed", quality: "canceled", "production-migrations": "canceled", e2e: "canceled", ...NOT_ON_A_PR },
    { quality: { exit_status: -1 } },
  ),
);
/** E2E failed at 07:20:34; a newer push skipped the build at 07:21:39. GitHub says "canceled". */
const FAILED_THEN_CANCELLED = build(
  7189,
  "canceled",
  jobs(
    { upload: "passed", sentinel: "passed", quality: "canceled", "production-migrations": "canceled", e2e: "failed", ...NOT_ON_A_PR },
    { e2e: { exit_status: 1 } },
  ),
);
/** E2E failed and the build finished; five minutes later someone retried the job and it passed. */
const FAILED = build(
  6530,
  "failed",
  jobs(
    { upload: "passed", sentinel: "passed", quality: "passed", "production-migrations": "passed", e2e: "failed", ...NOT_ON_A_PR },
    { e2e: { exit_status: 1 } },
  ),
);
const RUNNING = build(5960, "running", jobs({ upload: "passed", quality: "running", e2e: "waiting" }));

describe("judging a cancelled build", () => {
  it("is cancelled when no job failed and nothing else is building the commit", () => {
    expect(judgeCancelled(CANCELLED, [CANCELLED])).toEqual({
      build: 5953,
      url: "https://buildkite.com/acme-org/acme/builds/5953",
      replacement: null,
    });
    const passedEarlier = build(5900, "passed", jobs({ e2e: "passed" }));
    expect(judgeCancelled(CANCELLED, [CANCELLED, passedEarlier])?.replacement).toBeNull();
  });

  it("names the unfinished build of the same commit that replaces it", () => {
    expect(judgeCancelled(CANCELLED, [RUNNING, CANCELLED])?.replacement).toEqual({
      build: 5960,
      url: "https://buildkite.com/acme-org/acme/builds/5960",
    });
  });

  it.each([
    ["the build failed", FAILED],
    ["a job failed before the build was cancelled", FAILED_THEN_CANCELLED],
    ["a job timed out before it", build(1, "canceled", jobs({ quality: "timed_out", e2e: "canceled" }))],
    ["a failed job was being retried", build(1, "canceled", [...jobs({ e2e: "failed" }, { e2e: { retried: true } }), ...jobs({ e2e: "canceled" })])],
    ["a job is in a state it does not know", build(1, "canceled", jobs({ quality: "exploded", e2e: "canceled" }))],
    ["it lists no jobs", build(1, "canceled", [])],
    ["its jobs are missing", { number: 1, state: "canceled", commit: COMMIT }],
    ["only a waiter is listed", build(1, "canceled", jobs({ wait: "canceled" }, { wait: { type: "waiter" } }))],
  ])("stays red when %s", (_why, mine) => {
    expect(cancelledClean(mine)).toBe(false);
    expect(judgeCancelled(mine, [mine])).toBeNull();
  });

  it("stays red when another finished build of the commit failed", () => {
    expect(judgeCancelled(CANCELLED, [CANCELLED, FAILED])).toBeNull();
    expect(judgeCancelled(CANCELLED, [CANCELLED, FAILED_THEN_CANCELLED])).toBeNull();
    // A build still finishing with a failure in it is no replacement.
    expect(judgeCancelled(CANCELLED, [CANCELLED, build(6000, "failing", jobs({ e2e: "failed" }))])).toBeNull();
  });
});

const redCheck = (number: number): Check => ({
  name: "buildkite/acme",
  state: "fail",
  url: `https://buildkite.com/acme-org/acme/builds/${number}`,
});
const env = { RALPH_BUILDKITE_READ_TOKEN: "bkua_test" };

/** A Buildkite holding these builds; `body` answers instead, for a malformed one. */
const buildkite = (builds: Build[], body?: string): { fetcher: Fetcher; urls: string[] } => {
  const urls: string[] = [];
  const fetcher: Fetcher = async (url) => {
    urls.push(url);
    if (body !== undefined) return new Response(body, { status: 200 });
    const one = /\/builds\/(\d+)\?/.exec(url);
    if (one === null) return new Response(JSON.stringify(builds), { status: 200 });
    const found = builds.find((entry) => entry.number === Number(one[1]));
    return new Response(JSON.stringify(found ?? { message: "Not Found" }), { status: found ? 200 : 404 });
  };
  return { fetcher, urls };
};

describe("the Buildkite probe", () => {
  it("reads the build with its retried jobs, then the commit's builds", async () => {
    const { fetcher, urls } = buildkite([CANCELLED]);
    expect(await buildkiteCancelProbe(env, fetcher)(redCheck(5953))).toMatchObject({ build: 5953, replacement: null });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/organizations/acme-org/pipelines/acme/builds/5953?include_retried_jobs=true");
    expect(urls[1]).toContain(`builds?commit=${COMMIT}&include_retried_jobs=true`);
  });

  it("stops after one read when the build really failed", async () => {
    const { fetcher, urls } = buildkite([FAILED]);
    expect(await buildkiteCancelProbe(env, fetcher)(redCheck(6530))).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it("answers null without a token or a Buildkite link, and on an unreadable or malformed answer", async () => {
    const { fetcher, urls } = buildkite([CANCELLED]);
    expect(await buildkiteCancelProbe({}, fetcher)(redCheck(5953))).toBeNull();
    expect(await buildkiteCancelProbe(env, fetcher)({ ...redCheck(5953), url: null })).toBeNull();
    expect(await buildkiteCancelProbe(env, fetcher)({ ...redCheck(5953), url: "https://ci.example/x" })).toBeNull();
    expect(urls).toHaveLength(0);
    expect(await buildkiteCancelProbe(env, fetcher)(redCheck(1))).toBeNull();
    for (const body of ["not json", "null", "[]", '{"state":"canceled"}', '{"state":"canceled","commit":"abc","jobs":[null]}']) {
      expect(await buildkiteCancelProbe(env, buildkite([], body).fetcher)(redCheck(5953)), body).toBeNull();
    }
    const offline: Fetcher = async () => {
      throw new Error("offline");
    };
    expect(await buildkiteCancelProbe(env, offline)(redCheck(5953))).toBeNull();
  });
});

describe("the Buildkite reader", () => {
  const answering = (status: number, body = "{}"): Fetcher => async () => new Response(body, { status });

  it("says unread for what another try may answer, and null for what it will not", async () => {
    const offline: Fetcher = async () => {
      throw new Error("offline");
    };
    for (const fetcher of [offline, answering(503), answering(429), answering(200, "cut off")]) {
      expect(await buildkiteCancelReader(env, fetcher)(redCheck(5953))).toBe("unread");
    }
    for (const fetcher of [answering(401), answering(404), buildkite([FAILED]).fetcher]) {
      expect(await buildkiteCancelReader(env, fetcher)(redCheck(6530))).toBeNull();
    }
  });

  it("tells a token not read yet from one nobody stored", async () => {
    const unread = { RALPH_ROLE_SECRETS_UNREAD: "RALPH_OTHER_TOKEN RALPH_BUILDKITE_READ_TOKEN" };
    expect(await buildkiteCancelReader(unread)(redCheck(5953))).toBe("unread");
    expect(await buildkiteCancelReader({})(redCheck(5953))).toBeNull();
    expect(await buildkiteCancelReader(unread)({ ...redCheck(5953), url: "https://ci.example/x" })).toBeNull();
  });
});

describe("a CI wait on a red Buildkite check", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const options: Options = {
    pr: "7",
    mode: "ci",
    repo: null,
    head: COMMIT,
    required: ["buildkite/acme"],
    ciTimeoutSeconds: 60,
    queueTimeoutSeconds: 60,
    intervalSeconds: 0,
    gracePolls: 2,
    labels: { queued: "queued", dequeued: "dequeued" },
  };
  const read = (...polls: Check[][]) => {
    let poll = 0;
    return (): Read => {
      const checks = polls[Math.min(poll++, polls.length - 1)]!;
      const snapshot: PrSnapshot = { state: "OPEN", mergedAt: null, labels: [], head: COMMIT, checks };
      return { ok: true, snapshot };
    };
  };
  const probe = (...builds: Build[]) => buildkiteCancelProbe(env, buildkite(builds).fetcher);

  it("stays red for a real failure, a failure cancelled afterwards, and a probe that cannot answer", async () => {
    expect((await wait(options, read([redCheck(6530)]), undefined, probe(FAILED))).outcome).toBe("red");
    expect((await wait(options, read([redCheck(7189)]), undefined, probe(FAILED_THEN_CANCELLED))).outcome).toBe("red");
    expect((await wait(options, read([redCheck(5953)]), undefined, probe())).outcome).toBe("red");
    const throws = async () => {
      throw new Error("boom");
    };
    expect((await wait(options, read([redCheck(5953)]), undefined, throws)).outcome).toBe("red");
    // No probe given: the outcomes from before `cancelled`.
    expect((await wait(options, read([redCheck(5953)]))).outcome).toBe("red");
  });

  it("stays red when another required check failed beside the cancelled build", async () => {
    const lint: Check = { name: "lint", state: "fail", url: "https://ci.example/lint" };
    const both = { ...options, required: ["buildkite/acme", "lint"] };
    const result = await wait(both, read([redCheck(5953), lint]), undefined, probe(CANCELLED));
    expect(result.outcome).toBe("red");
    expect(result.detail).toContain("lint");
  });

  it("ends as cancelled on the first poll when nothing replaces the build", async () => {
    const result = await wait(options, read([redCheck(5953)]), undefined, probe(CANCELLED));
    expect(result).toMatchObject({ outcome: "cancelled", mode: "ci", polls: 1 });
    expect(result.detail).toContain("build 5953 cancelled before any job failed");
  });

  it("waits for the replacement's own result", async () => {
    const pass: Check = { ...redCheck(5960), state: "pass" };
    const replaced = probe(CANCELLED, RUNNING);
    expect(await wait(options, read([redCheck(5953)], [redCheck(5953)], [pass]), undefined, replaced)).toMatchObject({
      outcome: "green",
      polls: 3,
    });
    expect((await wait(options, read([redCheck(5953)], [redCheck(5960)]), undefined, probe(CANCELLED, { ...FAILED, number: 5960 }))).outcome).toBe("red");
  });

  it("is still bounded by the deadline, and asks the queue about the replacement", async () => {
    const asked: Array<string | null> = [];
    const queue = async (checks: readonly Check[]) => {
      asked.push(...checks.map((check) => check.url));
      return null;
    };
    const result = await wait({ ...options, ciTimeoutSeconds: 0 }, read([redCheck(5953)]), queue, probe(CANCELLED, RUNNING));
    expect(result.outcome).toBe("timeout");
    expect(asked).toEqual(["https://buildkite.com/acme-org/acme/builds/5960"]);
  });
});
