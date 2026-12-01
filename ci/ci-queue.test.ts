// @vitest-environment node
/**
 * What `ci/ci-queue.ts` promises `ci/pr-wait.ts`: `queued` only for an unfinished
 * build with no job an agent holds and a job waiting for one, the builds ahead
 * of it named, and null — never a throw — for anything it cannot answer, so
 * the wait falls back to `timeout`.
 */
import { describe, expect, it } from "vitest";

import { AHEAD_LIMIT, describeQueue, judgeQueue, type QueuedBuild } from "./ci-queue";
import { buildkiteQueueProbe } from "./ci-queue-probe";
import type { Fetcher } from "./bk-log";
import type { Check } from "./pr-wait";

const job = (state: string, type = "script") => ({ id: `${state}-${Math.random()}`, type, name: state, state });

const build = (number: number, states: string[], over: Partial<QueuedBuild> = {}): QueuedBuild => ({
  number,
  state: "running",
  branch: `acme/${number}`,
  web_url: `https://buildkite.com/acme-org/acme/builds/${number}`,
  created_at: `2026-10-22T21:${String(number % 60).padStart(2, "0")}:00Z`,
  pipeline: { slug: "acme" },
  jobs: states.map((state) => job(state)),
  ...over,
});

describe("judging a build", () => {
  it("is queued with every script job waiting for a slot or a concurrency group", () => {
    const mine = build(30, ["passed", "scheduled", "scheduled", "limited"]);
    const report = judgeQueue(mine, [
      build(25, ["running", "scheduled"]),
      build(26, ["passed", "assigned"]),
      build(28, ["scheduled"]),
      build(31, ["scheduled"]),
      build(5, ["scheduled"], { pipeline: { slug: "other" } }),
      mine,
    ]);
    expect(report).not.toBeNull();
    expect(report!.build).toBe(30);
    expect(report!.waiting).toEqual({ scheduled: 2, limited: 1 });
    // Running builds first, then the earlier waiting one; 31 is behind, 5 waits on
    // another pipeline's agents, and 30 is itself.
    expect(report!.ahead.map((b) => [b.number, b.holds])).toEqual([
      [25, "running"],
      [26, "running"],
      [28, "waiting"],
    ]);
  });

  it.each([
    ["a job is running", build(30, ["running", "scheduled"])],
    ["a job is assigned to an agent", build(30, ["assigned", "scheduled"])],
    ["the build finished", build(30, ["scheduled"], { state: "canceled" })],
    ["it is held on a block step, not an agent", build(30, ["passed", "blocked"])],
    ["it has no script job waiting", build(30, ["passed", "passed"])],
  ])("is not queued when %s", (_why, mine) => {
    expect(judgeQueue(mine, [build(25, ["running"])])).toBeNull();
  });

  it("ignores a waiting waiter or trigger job", () => {
    const mine: QueuedBuild = { ...build(30, []), jobs: [job("scheduled", "waiter"), job("passed")] };
    expect(judgeQueue(mine, [])).toBeNull();
  });

  it("says so when nothing else is running — a slot that never picks up is the agent, not the queue", () => {
    const report = judgeQueue(build(30, ["scheduled"]), []);
    expect(describeQueue(report!, 1500)).toContain("no other build is running");
  });

  it("names the builds ahead, and counts the ones past the limit", () => {
    const others = Array.from({ length: AHEAD_LIMIT + 2 }, (_, i) => build(i + 1, ["running"]));
    const line = describeQueue(judgeQueue(build(50, ["scheduled"]), others)!, 1500);
    expect(line).toContain("build 50 has no running job after 1500s");
    expect(line).toContain("1 (acme/1, running)");
    expect(line).toContain("and 2 more");
    expect(line).toContain("Nothing has failed");
  });
});

describe("the Buildkite probe", () => {
  const pendingCheck: Check = {
    name: "buildkite/acme",
    state: "pending",
    url: "https://buildkite.com/acme-org/acme/builds/30",
  };
  const answers = (routes: Record<string, unknown>): { fetcher: Fetcher; urls: string[] } => {
    const urls: string[] = [];
    const fetcher: Fetcher = async (url) => {
      urls.push(url);
      const key = Object.keys(routes).find((prefix) => url.includes(prefix));
      if (key === undefined) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      return new Response(JSON.stringify(routes[key]), { status: 200 });
    };
    return { fetcher, urls };
  };
  const env = { RALPH_BUILDKITE_READ_TOKEN: "bkua_test" };

  it("reads the build the pending check links to, then the organization's unfinished builds", async () => {
    const { fetcher, urls } = answers({
      "/pipelines/acme/builds/30": build(30, ["scheduled"]),
      "/organizations/acme-org/builds?": [build(25, ["running"]), build(30, ["scheduled"])],
    });
    const report = await buildkiteQueueProbe(env, fetcher)([pendingCheck]);
    expect(report?.ahead.map((b) => b.number)).toEqual([25]);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("state[]=running&state[]=scheduled");
  });

  it("stops after the first read when the build is running", async () => {
    const { fetcher, urls } = answers({ "/pipelines/acme/builds/30": build(30, ["running"]) });
    expect(await buildkiteQueueProbe(env, fetcher)([pendingCheck])).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it("answers null without a token, without a Buildkite link, or when Buildkite fails", async () => {
    const { fetcher, urls } = answers({});
    expect(await buildkiteQueueProbe({}, fetcher)([pendingCheck])).toBeNull();
    expect(await buildkiteQueueProbe(env, fetcher)([{ ...pendingCheck, url: "https://ci.example/x" }])).toBeNull();
    expect(urls).toHaveLength(0);
    expect(await buildkiteQueueProbe(env, fetcher)([pendingCheck])).toBeNull();
    const unreachable: Fetcher = async () => {
      throw new Error("offline");
    };
    expect(await buildkiteQueueProbe(env, unreachable)([pendingCheck])).toBeNull();
  });
});
