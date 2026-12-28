// @vitest-environment node
/**
 * The claim's release, against a fake `gh`: what the medic iteration may say
 * and label on the operator's pull request, and what it is refused.
 *
 * GitHub is the whole of this tool's outside world, so the fake records every
 * call and answers `pr view` from a pull request the test shapes. The writes
 * are asserted as the exact `gh` calls, in order — the comment before the
 * label, because a run that stops between them must leave the claim held.
 *
 * felipearos/ralph#248
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { Build } from "../ci/bk-log";
import { buildkiteCancelProbe } from "../ci/ci-queue-probe";
import { RATE_LIMITED_EXIT } from "../frontier/github-rate-limit";
import { ghFailed, ghOk, ghUnknown } from "../test-support/gh-run";
import type { GhRun } from "../tracker/command";
import { adoptionMarker } from "./adoption";
import {
  caseProject,
  main,
  marker,
  parseArgs,
  reading,
  REFUSED_EXIT,
  run,
  statusLines,
  USAGE_EXIT,
  type CaseDeps,
  type CaseProject,
  type CaseView,
} from "./case";
import { assess, settledChecks, type Rules } from "./gate";
import { waitMarker } from "./waiting";

const LOOP = "medi";
const HEAD = "a".repeat(40);
const PROJECT: CaseProject = { repo: "felipearos/loggd", requiredChecks: ["buildkite/loggd"], maxPushes: 3, medics: [LOOP], loops: ["rafa", LOOP] };

const RED = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "FAILURE", targetUrl: null }];
const GREEN = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "SUCCESS", targetUrl: null }];
const PENDING = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "PENDING", targetUrl: null }];

const view = (over: Partial<CaseView> = {}): CaseView => ({
  number: 2197,
  state: "OPEN",
  isDraft: false,
  headRefName: "felipearosr/thing",
  headRefOid: HEAD,
  baseRefName: "main",
  mergeStateStatus: "CLEAN",
  labels: [{ name: `${LOOP}-wip` }],
  statusCheckRollup: GREEN,
  commits: [{ oid: HEAD, messageBody: "fix\n\nPr-Medic: medi" }],
  comments: [],
  ...over,
});

/** The parts of `CaseDeps` only `wait` uses, for the verbs that must not touch them. */
const unused: Pick<CaseDeps, "withLock" | "nowMs" | "remember"> = {
  withLock: () => Promise.reject(new Error("only wait takes the lock")),
  nowMs: () => 0,
  remember: () => Promise.reject(new Error("only wait remembers")),
};

const ok = (stdout = ""): GhRun => ghOk(stdout);

/** A fake gh answering `pr view` with `pr`, and recording every other call. */
function fake(pr: CaseView, answers: Partial<Record<"comment" | "edit", GhRun>> = {}) {
  const calls: string[][] = [];
  const released: number[] = [];
  const deps: CaseDeps = {
    gh: (args) => {
      calls.push(args);
      if (args[1] === "view") return ok(JSON.stringify(pr));
      if (args[1] === "comment") return answers.comment ?? ok();
      if (args[1] === "edit") return answers.edit ?? ok();
      return ghFailed(`unexpected gh ${args.join(" ")}`);
    },
    read: () => "",
    releaseLease: (issue) => {
      released.push(issue);
      return true;
    },
    ...unused,
  };
  const writes = () => calls.filter((call) => call[1] !== "view");
  return { deps, calls, writes, released };
}

describe("the reading", () => {
  it("says where the pull request stands, in the order a write cares about", () => {
    expect(reading(view(), PROJECT, LOOP).standing).toBe("green");
    expect(reading(view({ statusCheckRollup: RED }), PROJECT, LOOP).standing).toBe("red");
    expect(reading(view({ statusCheckRollup: PENDING }), PROJECT, LOOP).standing).toBe("pending");
    // A required check that never reported is pending, as the gate reads it.
    expect(reading(view({ statusCheckRollup: [] }), PROJECT, LOOP).standing).toBe("pending");
    expect(reading(view({ mergeStateStatus: "DIRTY", statusCheckRollup: RED }), PROJECT, LOOP).standing).toBe("conflicting");
    expect(reading(view({ isDraft: true, mergeStateStatus: "DIRTY" }), PROJECT, LOOP).standing).toBe("draft");
    expect(reading(view({ state: "MERGED", isDraft: true }), PROJECT, LOOP).standing).toBe("closed");
  });

  it("counts medic pushes the gate's way, and shows only this loop's labels", () => {
    const r = reading(
      view({
        labels: [{ name: `${LOOP}-wip` }, { name: "mede-blocked" }, { name: "bug" }],
        commits: [
          { oid: "o", messageBody: "operator work" },
          { oid: "m1", messageBody: "x\n\nPr-Medic: medi" },
          { oid: HEAD, messageBody: "y\n\nPr-Medic: medi" },
        ],
      }),
      PROJECT,
      LOOP,
    );
    expect(r.pushes).toBe(2);
    expect(r.claim).toEqual([`${LOOP}-wip`]);
    expect(statusLines(r)).toContain("  pushes:  2 of 3 medic pushes since the operator's last");
  });

  it("knows when this head's red was already handed to the doctor, and only this head's", () => {
    const said = [{ body: `it is the doctor's\n\n${marker("handoff", LOOP, HEAD)}` }];
    expect(reading(view({ comments: said }), PROJECT, LOOP).handed).toBe(true);
    expect(reading(view({ comments: said, headRefOid: "b".repeat(40) }), PROJECT, LOOP).handed).toBe(false);
  });
});

describe("status", () => {
  it("writes nothing", async () => {
    const gh = fake(view({ statusCheckRollup: RED }));
    const verdict = await run(gh.deps, PROJECT, { verb: "status", pr: 2197, loop: LOOP });
    expect(verdict.exit).toBe(0);
    expect(verdict.lines[0]).toBe("pr-medic/case: #2197 is red — felipearosr/thing onto main");
    expect(gh.writes()).toEqual([]);
    expect(JSON.parse((await run(gh.deps, PROJECT, { verb: "status", pr: 2197, loop: LOOP, json: true })).lines[0]!).standing).toBe("red");
  });
});

describe("a cancelled build (#605)", () => {
  const url = (build: number): string => `https://buildkite.com/acme-org/acme/builds/${build}`;
  const rollup = [{ __typename: "StatusContext", context: "buildkite/loggd", state: "FAILURE", targetUrl: url(5953) }];
  const build = (number: number, state: string, jobs: string[]): Build => ({
    number,
    state,
    commit: "c1",
    web_url: url(number),
    jobs: jobs.map((job, index) => ({ id: `${number}-${index}`, type: "script", name: `job ${index}`, state: job })),
  });
  const CANCELLED = build(5953, "canceled", ["passed", "canceled"]);
  const REPLACEMENT = build(5954, "running", ["running"]);

  /** The real probe over a Buildkite holding `builds`, counting its reads. */
  function buildkite(...builds: Build[]) {
    const reads: string[] = [];
    const cancelled = buildkiteCancelProbe({ RALPH_BUILDKITE_READ_TOKEN: "bkua_test" }, async (asked) => {
      reads.push(asked);
      const one = /\/builds\/(\d+)\?/.exec(asked);
      const body = one === null ? builds : builds.find((entry) => entry.number === Number(one[1]));
      return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
    });
    return { cancelled, reads };
  }

  const RULES: Rules = {
    loop: LOOP,
    loops: PROJECT.loops,
    medics: PROJECT.medics,
    branches: ["felipearosr/*"],
    quietMinutes: 15,
    maxPushes: PROJECT.maxPushes,
    requiredChecks: PROJECT.requiredChecks,
    rescues: true,
  };
  const away = new Map([["rafa", { loop: "rafa", stopKind: "failed" as const, downSince: "2026-10-07T11:00:00.000Z" }]]);

  const STATES: [name: string, over: Partial<CaseView>, builds: Build[], standing: string, gate: string][] = [
    ["green", { statusCheckRollup: GREEN }, [], "green", "green"],
    ["pending", { statusCheckRollup: PENDING }, [], "pending", "this loop's claim; buildkite/loggd still running"],
    ["cancelled, replaced", { statusCheckRollup: rollup }, [CANCELLED, REPLACEMENT], "pending", "this loop's claim; buildkite/loggd still running"],
    ["cancelled, not replaced", { statusCheckRollup: rollup }, [CANCELLED], "cancelled", "cancelled: build 5953"],
    ["failed, then cancelled", { statusCheckRollup: rollup }, [build(5953, "canceled", ["failed", "canceled"])], "red", "red: buildkite/loggd"],
    ["unreadable", { statusCheckRollup: rollup }, [], "red", "red: buildkite/loggd"],
    ["conflicting", { statusCheckRollup: rollup, mergeStateStatus: "DIRTY" }, [CANCELLED], "conflicting", "conflicting; red: buildkite/loggd"],
  ];
  const BRANCHES = ["felipearosr/thing", "rafa/12-x"];

  it.each(STATES.flatMap((state) => BRANCHES.map((branch) => [state[0], branch, state] as const)))(
    "%s on %s: the gate and status agree",
    async (_, headRefName, [, over, builds, standing, gate]) => {
      const pr = view({ ...over, headRefName });
      const { cancelled } = buildkite(...builds);
      const status = await run({ ...fake(pr).deps, cancelled }, PROJECT, { verb: "status", pr: 2197, loop: LOOP, json: true });
      expect(JSON.parse(status.lines[0]!).standing).toBe(standing);

      const judged = assess(pr, RULES, Date.now(), away, await settledChecks(pr, RULES.requiredChecks, cancelled));
      const adopted = judged.kind === "case" && headRefName.startsWith("rafa/") ? "adopted from rafa; " : "";
      expect(judged.kind === "case" ? judged.reason : judged.why).toBe(`${adopted}${gate}`);
    },
  );

  it("prints a cancelled line only when there is one", async () => {
    const lines = async (statusCheckRollup: unknown[]): Promise<string[]> => {
      const deps = { ...fake(view({ statusCheckRollup })).deps, cancelled: buildkite(CANCELLED).cancelled };
      return (await run(deps, PROJECT, { verb: "status", pr: 2197, loop: LOOP })).lines;
    };
    expect(await lines(rollup)).toContain("  cancelled: build 5953");
    expect((await lines(GREEN)).join("\n")).not.toContain("cancelled");
  });

  it("refuses done, naming the build, and writes nothing", async () => {
    const gh = fake(view({ statusCheckRollup: rollup }));
    const deps = { ...gh.deps, cancelled: buildkite(CANCELLED).cancelled };
    const verdict = await run(deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment: "green" });
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(verdict.lines.join("\n")).toContain("build 5953");
    expect(gh.writes()).toEqual([]);
  });

  it("asks Buildkite nothing for a verb that does not read the checks", async () => {
    const { cancelled, reads } = buildkite(CANCELLED);
    for (const verb of ["blocked", "handoff", "drop"] as const) {
      const deps = { ...fake(view({ statusCheckRollup: rollup })).deps, cancelled };
      expect((await run(deps, PROJECT, { verb, pr: 2197, loop: LOOP, comment: "blocked: x" })).exit).toBe(0);
    }
    expect(reads).toEqual([]);
  });
});

describe("a pull request its loop handed to the merge queue (merge-rescue)", () => {
  const rescue = (over: Partial<CaseView> = {}) =>
    fake(view({ headRefName: "rafa/12-x", labels: [`${LOOP}-wip`, "merge-handoff", "merge-rescue"].map((name) => ({ name })), ...over }));
  const end = (gh: ReturnType<typeof fake>, verb: "done" | "blocked" | "drop" | "handoff") =>
    run(gh.deps, PROJECT, { verb, pr: 2197, loop: LOOP, ...(verb === "drop" ? {} : { comment: "blocked: x" }) });
  const enqueued = (head: string) => [{ body: `handed over\n\n<!-- merge-handoff:enqueued ${head} -->` }];

  it("goes back to the hand-off sweep in the same write that ends the claim", async () => {
    for (const verb of ["done", "blocked", "drop"] as const) {
      const gh = rescue({ comments: enqueued("b".repeat(40)) });
      expect((await end(gh, verb)).exit).toBe(0);
      const edit = gh.writes().find((call) => call[1] === "edit")!;
      expect(edit.join(" ")).toContain(`--remove-label ${LOOP}-wip --remove-label merge-rescue`);
      expect(edit).not.toContain("merge-handoff");
      expect(gh.released).toEqual([12]);
    }
  });

  it("keeps the label for the doctor's red, so what the doctor does not clear goes back to its loop", async () => {
    const gh = rescue({ statusCheckRollup: RED });
    expect((await end(gh, "handoff")).exit).toBe(0);
    expect(gh.writes().flat()).not.toContain("merge-rescue");
  });

  it("refuses done on the head the queue gave back, unless the queue has it again", async () => {
    const gh = rescue({ comments: enqueued(HEAD) });
    const refused = await end(gh, "done");
    expect(refused.exit).toBe(REFUSED_EXIT);
    expect(refused.lines.join()).toContain("the merge queue already gave");
    expect(gh.writes()).toEqual([]);
    const back = rescue({ comments: enqueued(HEAD), labels: [`${LOOP}-wip`, "merge-handoff", "merge-rescue", "queued"].map((name) => ({ name })) });
    expect((await end(back, "done")).exit).toBe(0);
  });
});

describe("done — the green handover", () => {
  const comment = "green, ready for you to merge — buildkite/loggd passed.";

  it("comments, then swaps -wip for -done", async () => {
    const gh = fake(view());
    const verdict = await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment });
    expect(verdict.exit).toBe(0);
    expect(gh.writes()).toEqual([
      ["pr", "comment", "2197", "--repo", "felipearos/loggd", "--body", `${comment}\n\n${marker("done", LOOP, HEAD)}\n`],
      ["pr", "edit", "2197", "--repo", "felipearos/loggd", "--add-label", `${LOOP}-done`, "--remove-label", `${LOOP}-wip`],
    ]);
  });

  it.each([
    ["a red required check", { statusCheckRollup: RED }, "required checks are red"],
    ["a check still running", { statusCheckRollup: PENDING }, "still running"],
    ["a conflicting branch", { mergeStateStatus: "DIRTY" }, "conflicting"],
    ["a draft", { isDraft: true }, "draft"],
    ["a closed pull request", { state: "CLOSED" }, "closed"],
    ["no claim of this loop's", { labels: [{ name: "mede-wip" }] }, `no ${LOOP}-wip`],
  ] as const)("refuses %s, and writes nothing", async (_, over, why) => {
    const gh = fake(view(over as Partial<CaseView>));
    const verdict = await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment });
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(verdict.lines.join("\n")).toContain(why);
    expect(gh.writes()).toEqual([]);
  });

  it("is safe to run twice: no second comment, no second label write", async () => {
    const after = view({
      labels: [{ name: `${LOOP}-done` }],
      comments: [{ body: `${comment}\n\n${marker("done", LOOP, HEAD)}` }],
    });
    const gh = fake(after);
    expect((await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment })).exit).toBe(0);
    expect(gh.writes()).toEqual([]);
  });

  it("finishes a swap an earlier run left half done, without saying it twice", async () => {
    const half = view({ comments: [{ body: `${comment}\n\n${marker("done", LOOP, HEAD)}` }] });
    const gh = fake(half);
    expect((await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment })).exit).toBe(0);
    expect(gh.writes().map((call) => call[1])).toEqual(["edit"]);
  });
});

describe("blocked — the stuck path", () => {
  it("needs a first line the dashboard can read", async () => {
    const gh = fake(view({ statusCheckRollup: RED }));
    const refused = await run(gh.deps, PROJECT, { verb: "blocked", pr: 2197, loop: LOOP, comment: "stuck on it" });
    expect(refused.exit).toBe(REFUSED_EXIT);
    expect(refused.lines.join("\n")).toContain("`blocked:`");
    expect(gh.writes()).toEqual([]);
  });

  it("comments the diagnosis, then swaps -wip for -blocked", async () => {
    const gh = fake(view({ statusCheckRollup: RED }));
    const comment = "blocked: 3 medic pushes and buildkite/loggd still red";
    expect((await run(gh.deps, PROJECT, { verb: "blocked", pr: 2197, loop: LOOP, comment })).exit).toBe(0);
    expect(gh.writes()).toEqual([
      ["pr", "comment", "2197", "--repo", "felipearos/loggd", "--body", `${comment}\n\n${marker("blocked", LOOP, HEAD)}\n`],
      ["pr", "edit", "2197", "--repo", "felipearos/loggd", "--add-label", `${LOOP}-blocked`, "--remove-label", `${LOOP}-wip`],
    ]);
  });

  it("says nothing on a draft", async () => {
    const gh = fake(view({ isDraft: true, statusCheckRollup: RED }));
    expect((await run(gh.deps, PROJECT, { verb: "blocked", pr: 2197, loop: LOOP, comment: "blocked: x" })).exit).toBe(REFUSED_EXIT);
    expect(gh.writes()).toEqual([]);
  });
});

describe("blocked — finishing a swap that lost the claim (#940)", () => {
  const said = [{ body: `blocked: waited 6h\n\n${marker("blocked", LOOP, HEAD)}`, viewerDidAuthor: true }];
  const blocked = (pr: CaseView, over: Partial<CaseDeps> = {}) => {
    const gh = fake(pr);
    return run({ ...gh.deps, ...over }, PROJECT, { verb: "blocked", pr: 2197, loop: LOOP, comment: "blocked: waited 6h" }).then((verdict) => ({ verdict, gh }));
  };

  it("adds the label an earlier run lost, without a second comment", async () => {
    const { verdict, gh } = await blocked(view({ labels: [], comments: said }));
    expect(verdict.exit).toBe(0);
    expect(gh.writes()).toEqual([["pr", "edit", "2197", "--repo", PROJECT.repo, "--add-label", `${LOOP}-blocked`]]);
  });

  it.each([
    ["no marker", { labels: [], comments: [] }],
    ["another head's marker", { labels: [], comments: said, headRefOid: "b".repeat(40) }],
    ["a marker another login pasted", { labels: [], comments: [{ ...said[0]!, viewerDidAuthor: false }] }],
    ["a medic on it since", { labels: [{ name: `${LOOP}-done` }], comments: said }],
    ["a wait written since", { labels: [{ name: "waits-on-pr" }], comments: said }],
  ] as [string, Partial<CaseView>][])("is refused with %s", async (_why, over) => {
    const { verdict, gh } = await blocked(view(over));
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(gh.writes()).toEqual([]);
  });

  it("says it is accepted before the first write, and never when refused", async () => {
    let before: number | null = null;
    const gh = fake(view());
    await run({ ...gh.deps, accepted: () => void (before = gh.writes().length) }, PROJECT, { verb: "blocked", pr: 2197, loop: LOOP, comment: "blocked: x" });
    expect(before).toBe(0);
    let asked = false;
    await blocked(view({ isDraft: true }), { accepted: () => void (asked = true) });
    expect(asked).toBe(false);
  });
});

describe("handoff — the doctor's red", () => {
  it("comments which case it is and drops -wip, labelling nothing", async () => {
    const gh = fake(view({ statusCheckRollup: RED }));
    const comment = "flake:e2e/onboarding.spec.ts is the ci-doctor's — not this branch's diff";
    expect((await run(gh.deps, PROJECT, { verb: "handoff", pr: 2197, loop: LOOP, comment })).exit).toBe(0);
    expect(gh.writes()).toEqual([
      ["pr", "comment", "2197", "--repo", "felipearos/loggd", "--body", `${comment}\n\n${marker("handoff", LOOP, HEAD)}\n`],
      ["pr", "edit", "2197", "--repo", "felipearos/loggd", "--remove-label", `${LOOP}-wip`],
    ]);
  });

  it("does not say it twice for one head, even with the claim already gone", async () => {
    const gh = fake(view({ labels: [], statusCheckRollup: RED, comments: [{ body: marker("handoff", LOOP, HEAD) }] }));
    expect((await run(gh.deps, PROJECT, { verb: "handoff", pr: 2197, loop: LOOP, comment: "again" })).exit).toBe(0);
    expect(gh.writes()).toEqual([]);
  });
});

describe("drop — the operator has it", () => {
  it("removes this loop's -wip and nothing else, whatever the pull request's state", async () => {
    for (const over of [{ state: "MERGED" }, { isDraft: true }, {}]) {
      const gh = fake(view({ ...over, labels: [{ name: `${LOOP}-wip` }, { name: "mede-blocked" }] }));
      expect((await run(gh.deps, PROJECT, { verb: "drop", pr: 2197, loop: LOOP })).exit).toBe(0);
      expect(gh.writes()).toEqual([["pr", "edit", "2197", "--repo", "felipearos/loggd", "--remove-label", `${LOOP}-wip`]]);
    }
  });

  it("writes nothing when there is no claim to drop", async () => {
    const gh = fake(view({ labels: [] }));
    expect((await run(gh.deps, PROJECT, { verb: "drop", pr: 2197, loop: LOOP })).exit).toBe(0);
    expect(gh.writes()).toEqual([]);
  });
});

describe("an adopted pull request — every ending releases the ticket's lease", () => {
  const ADOPTED = "rafa/12-x";

  it.each([
    ["done", view({ headRefName: ADOPTED }), "green, ready for you to merge"],
    ["blocked", view({ headRefName: ADOPTED, statusCheckRollup: RED }), "blocked: still red"],
    ["handoff", view({ headRefName: ADOPTED, statusCheckRollup: RED }), "flake:x is the ci-doctor's"],
    ["drop", view({ headRefName: ADOPTED, state: "CLOSED" }), undefined],
  ] as const)("%s releases #12 after its label write, and an operator's branch releases nothing", async (verb, pr, comment) => {
    const adopted = fake(pr);
    const verdict = await run(adopted.deps, PROJECT, { verb, pr: 2197, loop: LOOP, comment });
    expect(verdict.exit).toBe(0);
    expect(adopted.released).toEqual([12]);
    expect(verdict.lines.join("\n")).toContain("lease on #12 released");

    const operator = fake({ ...pr, headRefName: "felipearosr/thing" });
    expect((await run(operator.deps, PROJECT, { verb, pr: 2197, loop: LOOP, comment })).exit).toBe(0);
    expect(operator.released).toEqual([]);
  });

  it("drop with nothing to drop still releases the lease", async () => {
    const gh = fake(view({ headRefName: ADOPTED, labels: [] }));
    expect((await run(gh.deps, PROJECT, { verb: "drop", pr: 2197, loop: LOOP })).exit).toBe(0);
    expect(gh.writes()).toEqual([]);
    expect(gh.released).toEqual([12]);
  });

  it("does not release when the label write fails", async () => {
    const gh = fake(view({ headRefName: ADOPTED }), { edit: ghFailed("HTTP 403: API rate limit exceeded") });
    expect((await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment: "green" })).exit).toBe(RATE_LIMITED_EXIT);
    expect(gh.released).toEqual([]);
  });

  it("names the adoption markers the way adoption.ts does", () => {
    expect(marker("adopt", LOOP, HEAD)).toBe(adoptionMarker("adopt", LOOP, HEAD));
    expect(marker("handback", LOOP, HEAD)).toBe(adoptionMarker("handback", LOOP, HEAD));
  });
});

describe("handback — the owner is back", () => {
  it("says so once, drops -wip, labels nothing and releases the ticket", async () => {
    const gh = fake(view({ headRefName: "rafa/12-x", statusCheckRollup: RED }));
    const verdict = await run(gh.deps, PROJECT, { verb: "handback", pr: 2197, loop: LOOP });
    expect(verdict.exit).toBe(0);
    const writes = gh.writes();
    expect(writes).toHaveLength(2);
    expect(writes[0]?.slice(0, 6)).toEqual(["pr", "comment", "2197", "--repo", "felipearos/loggd", "--body"]);
    expect(writes[0]?.[6]).toContain(marker("handback", LOOP, HEAD));
    expect(writes[1]).toEqual(["pr", "edit", "2197", "--repo", "felipearos/loggd", "--remove-label", `${LOOP}-wip`]);
    expect(writes.flat()).not.toContain("--add-label");
    expect(gh.released).toEqual([12]);
  });

  it("posts no second comment at the same head", async () => {
    const gh = fake(view({ headRefName: "rafa/12-x", labels: [], comments: [{ body: marker("handback", LOOP, HEAD) }] }));
    expect((await run(gh.deps, PROJECT, { verb: "handback", pr: 2197, loop: LOOP })).exit).toBe(0);
    expect(gh.writes()).toEqual([]);
  });

  it.each([
    ["an operator's branch", { headRefName: "felipearosr/thing" }, "no roster loop's branch"],
    ["a pull request without -wip", { headRefName: "rafa/12-x", labels: [] }, `no ${LOOP}-wip`],
    ["a draft", { headRefName: "rafa/12-x", isDraft: true }, "draft"],
    ["a closed pull request", { headRefName: "rafa/12-x", state: "CLOSED" }, "drop the claim instead"],
  ] as const)("refuses %s, and writes and releases nothing", async (_, over, why) => {
    const gh = fake(view(over as Partial<CaseView>));
    const verdict = await run(gh.deps, PROJECT, { verb: "handback", pr: 2197, loop: LOOP });
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(verdict.lines.join("\n")).toContain(why);
    expect(gh.writes()).toEqual([]);
    expect(gh.released).toEqual([]);
  });
});

describe("wait — another open pull request has to close first", () => {
  const PR = 2197;
  const ON = 12;
  const NOW = 1_000;
  const COMMENT = "waits for #12, which adds the column this one reads";
  const MARK = waitMarker(LOOP, HEAD, ON, NOW);
  const THROTTLED: GhRun = ghFailed("HTTP 403: API rate limit exceeded for user");
  const names = (...labels: string[]) => labels.map((name) => ({ name }));

  /** A pull request put down to wait on `on`, at its own current head. */
  const waiting = (number: number, on: number, over: Partial<CaseView> = {}): CaseView =>
    view({ number, labels: names("waits-on-pr"), comments: [{ body: waitMarker("mede", HEAD, on, 1) }], ...over });

  type Step = "label" | "comment" | "edit" | "remember" | "lease";

  /**
   * A GitHub that keeps what is written to it, so a second run reads what the
   * first one left. `fail` breaks one step once. Every touch is logged in
   * order, between the lock's two ends.
   */
  function world(prs: CaseView[], options: { fail?: Step; answers?: Record<number, GhRun> } = {}) {
    const github = new Map(prs.map((pr) => [pr.number, structuredClone(pr)]));
    const calls: string[][] = [];
    const log: string[] = [];
    const released: number[] = [];
    const remembered: unknown[] = [];
    let { fail } = options;
    const breaks = (step: Step): boolean => {
      log.push(step);
      if (fail !== step) return false;
      fail = undefined;
      return true;
    };
    const deps: CaseDeps = {
      gh: (args) => {
        calls.push(args);
        if (args[0] === "label") return breaks("label") ? ghFailed("already exists") : ok();
        const number = Number(args[2]);
        const pr = github.get(number);
        if (args[1] === "view") {
          log.push(`view ${number}`);
          if (options.answers?.[number] !== undefined) return options.answers[number];
          if (pr === undefined) return ghFailed(`GraphQL: Could not resolve to a PullRequest with the number of ${number}.`);
          return ok(JSON.stringify(pr));
        }
        if (breaks(args[1] as Step)) return ghFailed("HTTP 502");
        if (args[1] === "comment") pr!.comments!.push({ body: args[args.indexOf("--body") + 1] });
        if (args[1] === "edit") {
          const named = (flag: string) => args.filter((_, index) => args[index - 1] === flag);
          const kept = (pr!.labels as { name: string }[]).filter(({ name }) => !named("--remove-label").includes(name));
          pr!.labels = [...kept, ...names(...named("--add-label"))];
        }
        return ok();
      },
      read: () => COMMENT,
      releaseLease: (issue) => {
        if (breaks("lease")) throw new Error("killed before the lease went");
        released.push(issue);
        return true;
      },
      withLock: async (critical) => {
        log.push("lock");
        try {
          return await critical();
        } finally {
          log.push("unlock");
        }
      },
      nowMs: () => NOW,
      remember: async (pr, waits) => {
        if (breaks("remember")) throw new Error("the store is locked");
        remembered.push([pr, waits]);
      },
    };
    const wait = (on = ON) => run(deps, PROJECT, { verb: "wait", pr: PR, loop: LOOP, comment: COMMENT, on });
    const writes = () => calls.filter((call) => call[1] !== "view");
    const labels = () => (github.get(PR)!.labels as { name: string }[]).map(({ name }) => name);
    return { deps, github, calls, log, released, remembered, wait, writes, labels };
  }

  const held = (over: Partial<CaseView> = {}) => view({ headRefName: "rafa/7-x", labels: names(`${LOOP}-wip`, "merge-handoff", "merge-rescue"), ...over });
  const blocker = (over: Partial<CaseView> = {}) => view({ number: ON, labels: [], ...over });

  it("comments, swaps the labels in one edit, remembers and releases, all inside the lock", async () => {
    const gh = world([held(), blocker()]);
    const verdict = await gh.wait();
    expect(verdict.exit).toBe(0);
    expect(verdict.lines.join()).toContain("lease on #7 released");
    expect(gh.writes()).toEqual([
      ["label", "create", "waits-on-pr", "--repo", "felipearos/loggd", "--color", expect.any(String), "--description", expect.any(String)],
      ["pr", "comment", "2197", "--repo", "felipearos/loggd", "--body", `${COMMENT}\n\n${MARK}\n`],
      ["pr", "edit", "2197", "--repo", "felipearos/loggd", "--add-label", "waits-on-pr", "--remove-label", `${LOOP}-wip`],
    ]);
    expect(gh.log).toEqual(["lock", "view 2197", "view 12", "label", "comment", "edit", "remember", "lease", "unlock"]);
    expect(gh.labels()).toEqual(["merge-handoff", "merge-rescue", "waits-on-pr"]);
    expect(gh.released).toEqual([7]);
    expect(gh.remembered).toEqual([[PR, { head: HEAD, wait: { mark: MARK, loop: LOOP, head: HEAD, on: ON, atMs: NOW } }]]);
  });

  it.each([
    ["label", 0],
    ["comment", "throws"],
    ["edit", "throws"],
    ["remember", 0],
    ["lease", "throws"],
  ] as const)("a run whose %s step failed is finished by a second one, with one comment in total", async (fail, first) => {
    const gh = world([held(), blocker()], { fail });
    if (first === "throws") {
      await expect(gh.wait()).rejects.toThrow();
      expect(gh.released).toEqual([]);
      expect(gh.labels().includes(`${LOOP}-wip`)).toBe(fail !== "lease");
    } else {
      expect((await gh.wait()).exit).toBe(first);
    }
    expect((await gh.wait()).exit).toBe(0);
    expect(gh.github.get(PR)!.comments).toHaveLength(1);
    expect(gh.labels()).toEqual(["merge-handoff", "merge-rescue", "waits-on-pr"]);
    expect(gh.released.at(-1)).toBe(7);
  });

  it("finishes a wait whose edit dropped the claim and nothing else, but not one a medic has taken since", async () => {
    const lost = (...labels: string[]) => world([held({ labels: names("merge-rescue", ...labels), comments: [{ body: MARK }] }), blocker()]);
    const gh = lost();
    expect((await gh.wait()).exit).toBe(0);
    expect(gh.labels()).toEqual(["merge-rescue", "waits-on-pr"]);
    expect(gh.github.get(PR)!.comments).toHaveLength(1);
    expect(gh.released).toEqual([7]);
    for (const label of [`${LOOP}-blocked`, `${LOOP}-done`]) expect((await lost(label).wait()).exit).toBe(REFUSED_EXIT);
  });

  it("keeps the claim and the lease when a write is throttled", async () => {
    const gh = world([held(), blocker()]);
    const throttled: CaseDeps = { ...gh.deps, gh: (args) => (args[1] === "edit" ? THROTTLED : gh.deps.gh(args)) };
    expect((await run(throttled, PROJECT, { verb: "wait", pr: PR, loop: LOOP, comment: COMMENT, on: ON })).exit).toBe(RATE_LIMITED_EXIT);
    expect(gh.labels()).toContain(`${LOOP}-wip`);
    expect(gh.released).toEqual([]);
    expect(gh.remembered).toEqual([]);
  });

  it("only releases the lease once the labels are swapped, whatever became of the other pull request", async () => {
    const down = held({ labels: names("merge-rescue", "waits-on-pr"), comments: [{ body: MARK }] });
    for (const on of [ON, 99, PR]) {
      const gh = world([down, blocker({ state: "MERGED" })]);
      expect((await gh.wait(on)).exit).toBe(0);
      expect(gh.log).toEqual(["lock", "view 2197", "lease", "unlock"]);
      expect(gh.released).toEqual([7]);
    }
  });

  it("does not take another medic's wait, or one on an older head, for its own", async () => {
    for (const mark of [waitMarker("mede", HEAD, ON, 1), waitMarker(LOOP, "b".repeat(40), ON, 1)]) {
      const down = world([held({ labels: names("waits-on-pr"), comments: [{ body: mark }] }), blocker()]);
      expect((await down.wait()).exit).toBe(REFUSED_EXIT);
      expect(down.released).toEqual([]);
      const claimed = world([held({ comments: [{ body: mark }] }), blocker()]);
      expect((await claimed.wait()).exit).toBe(0);
      expect(claimed.github.get(PR)!.comments).toHaveLength(2);
    }
  });

  it("says it again when it now waits on another pull request", async () => {
    const gh = world([held({ labels: names(`${LOOP}-wip`, "waits-on-pr"), comments: [{ body: waitMarker(LOOP, HEAD, 13, 1) }] }), blocker()]);
    expect((await gh.wait()).exit).toBe(0);
    expect(gh.github.get(PR)!.comments!.at(-1)!.body).toContain(MARK);
  });

  it("ignores a marker another login wrote", async () => {
    const forged = [{ body: MARK, viewerDidAuthor: false }];
    const own = world([held({ comments: forged }), blocker()]);
    expect((await own.wait()).exit).toBe(0);
    expect(own.github.get(PR)!.comments).toHaveLength(2);
    const circle = world([held(), waiting(ON, PR, { comments: [{ body: waitMarker("mede", HEAD, PR, 1), viewerDidAuthor: false }] })]);
    expect((await circle.wait()).exit).toBe(0);
  });

  // #12 → #21 → #22 → … : each waits on the next, the last on nothing.
  const chain = (waits: number): CaseView[] => {
    const numbers = [ON, ...Array.from({ length: waits }, (_, index) => 21 + index)];
    return numbers.map((number, index) => (index < waits ? waiting(number, numbers[index + 1]!) : view({ number, labels: [] })));
  };

  const REFUSALS: [name: string, prs: CaseView[], on: number, why: string, answers?: Record<number, GhRun>][] = [
    ["a closed pull request", [held({ state: "CLOSED" }), blocker()], ON, "it is closed"],
    ["a draft", [held({ isDraft: true }), blocker()], ON, "draft"],
    ["no claim of this loop's", [held({ labels: names("mede-wip") }), blocker()], ON, `no ${LOOP}-wip`],
    ["itself", [held()], PR, "wait on itself"],
    ["a number that is no pull request", [held()], ON, "#12 is not a pull request"],
    ["a merged pull request", [held(), blocker({ state: "MERGED" })], ON, "#12 is merged"],
    ["a direct circle", [held(), waiting(ON, PR)], ON, "#12 already waits on #2197"],
    ["a circle through others", [held(), waiting(ON, 21), waiting(21, 22), waiting(22, PR)], ON, "#22 already waits on #2197"],
    ["a chain with an unreadable link", [held(), waiting(ON, 21)], ON, "#21, which could not be read", { 21: ghFailed("HTTP 502") }],
    ["a chain whose link answers nonsense", [held(), waiting(ON, 21)], ON, "#21, which could not be read", { 21: ok("<html>") }],
    ["a chain of six waits", [held(), ...chain(6)], ON, "more than 5 waits"],
    ["a circle among the others", [held(), waiting(ON, 21), waiting(21, ON)], ON, "more than 5 waits"],
  ];
  it.each(REFUSALS)("refuses %s, and writes nothing", async (_, prs, on, why, answers) => {
    const gh = world(prs, { answers });
    const verdict = await gh.wait(on);
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(verdict.lines.join("\n")).toContain(why);
    expect(gh.writes()).toEqual([]);
    expect(gh.released).toEqual([]);
    expect(gh.remembered).toEqual([]);
  });

  it.each([
    ["a chain of five waits that ends elsewhere", chain(5)],
    ["a wait back here that ended with a push", [waiting(ON, PR, { headRefOid: "b".repeat(40) })]],
    ["a label with no marker", [waiting(ON, PR, { comments: [] })]],
    ["a marker with no label", [waiting(ON, PR, { labels: [] })]],
    ["a wait whose pull request closed", [waiting(ON, 21), waiting(21, PR, { state: "MERGED" })]],
    ["five standing waits and a sixth that ended", [...chain(6).slice(0, -1), view({ number: 26, state: "CLOSED" })]],
  ] as [string, CaseView[]][])("accepts %s", async (_, others) => {
    const gh = world([held(), ...others]);
    expect((await gh.wait()).exit).toBe(0);
    expect(gh.labels()).toContain("waits-on-pr");
  });

  it("is 75 on any throttled read, and fails when the other pull request cannot be read", async () => {
    for (const number of [PR, ON, 21]) {
      const gh = world([held(), waiting(ON, 21)], { answers: { [number]: THROTTLED } });
      expect((await gh.wait()).exit).toBe(RATE_LIMITED_EXIT);
      expect(gh.writes()).toEqual([]);
    }
    const gh = world([held()], { answers: { [ON]: ghFailed("HTTP 502") } });
    await expect(gh.wait()).rejects.toThrow(/reading #12 failed/);
    expect(gh.writes()).toEqual([]);
    expect(gh.log.at(-1)).toBe("unlock");
  });

  it("is over once any other verb ends the case, in the edit that drops -wip", async () => {
    for (const verb of ["done", "blocked", "handoff", "drop", "handback"] as const) {
      const gh = fake(view({ headRefName: "rafa/7-x", labels: names(`${LOOP}-wip`, "waits-on-pr") }));
      expect((await run(gh.deps, PROJECT, { verb, pr: PR, loop: LOOP, comment: "blocked: x" })).exit).toBe(0);
      const edits = gh.writes().filter((call) => call[1] === "edit");
      expect(edits).toHaveLength(1);
      expect(edits[0]!.join(" ")).toContain(`--remove-label ${LOOP}-wip --remove-label waits-on-pr`);
    }
  });

  it("shows in status for the head it was made on, with or without the label", () => {
    const comments = [{ body: MARK }];
    for (const labels of [[], names("waits-on-pr")]) {
      const r = reading(view({ comments, labels }), PROJECT, LOOP);
      expect(r.waited).toBe(ON);
      expect(statusLines(r)).toContain("  waited:  #12 — this head was put down until it closed");
    }
    const moved = reading(view({ comments, headRefOid: "b".repeat(40) }), PROJECT, LOOP);
    expect(moved.waited).toBeNull();
    expect(statusLines(moved).join("\n")).not.toContain("waited");
  });

  it("takes --on, and only for this verb", () => {
    expect(parseArgs(["wait", "7", "--on", "12", "--comment-file", "c"])).toEqual({ verb: "wait", pr: 7, commentFile: "c", json: false, on: 12 });
    expect(parseArgs(["wait", "--on", "12", "--comment-file", "c", "7"])).toMatchObject({ pr: 7, on: 12 });
    for (const bad of [["--comment-file", "c"], ["--on", "12"], ["--on", "0", "--comment-file", "c"], ["--on", "x", "--comment-file", "c"], ["--on", "--comment-file", "c"]]) {
      expect(parseArgs(["wait", "7", ...bad])).toBeNull();
    }
    for (const verb of ["done", "blocked", "handoff"]) expect(parseArgs([verb, "7", "--comment-file", "c", "--on", "12"])).toBeNull();
    for (const verb of ["status", "drop", "handback"]) expect(parseArgs([verb, "7", "--on", "12"])).toBeNull();
  });
});

describe("the edges", () => {
  it("refuses a loop that is not a medic before asking GitHub anything", async () => {
    const gh = fake(view());
    const verdict = await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: "ralph", comment: "x" });
    expect(verdict.exit).toBe(REFUSED_EXIT);
    expect(gh.calls).toEqual([]);
  });

  it("reports a throttled GitHub as 75, and a write it throttled too", async () => {
    const throttled: GhRun = ghFailed("HTTP 403: API rate limit exceeded for user");
    const readOnly: CaseDeps = { gh: () => throttled, read: () => "", releaseLease: () => false, ...unused };
    expect((await run(readOnly, PROJECT, { verb: "status", pr: 2197, loop: LOOP })).exit).toBe(RATE_LIMITED_EXIT);
    const gh = fake(view(), { edit: throttled });
    expect((await run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment: "green" })).exit).toBe(RATE_LIMITED_EXIT);
  });

  /** A `gh` whose first comment is ended by this side; `landed` says whether GitHub took it, and `look` answers the read after it. */
  function ended(landed: boolean, look?: GhRun) {
    const comments: { body: string; createdAt: string }[] = [];
    // Its own ticket's branch and no comment yet, so every verb below is allowed.
    const gh = fake(view({ headRefName: "rafa/12-x" }));
    const deps: CaseDeps = {
      ...gh.deps,
      withLock: (critical) => critical(),
      remember: () => Promise.resolve(),
      gh: (args) => {
        if (args.at(-1) === "comments") {
          gh.calls.push(args);
          return look ?? ok(JSON.stringify({ comments }));
        }
        const answer = gh.deps.gh(args);
        if (args[2] === "12") return ok(JSON.stringify(view({ number: 12 })));
        if (args[1] !== "comment") return args[0] === "label" ? ok() : answer;
        // GitHub hands a body back without its last line end.
        if (landed) comments.push({ body: args[args.indexOf("--body") + 1]!.trim(), createdAt: new Date(0).toISOString() });
        return ghUnknown("gh pr comment failed: timed out");
      },
    };
    const wrote = (what: string) => gh.calls.filter((call) => call[0] === "pr" && call[1] === what).length;
    return { deps, wrote, released: gh.released };
  }
  const SAYING = ["done", "blocked", "handoff", "handback", "wait"] as const;

  it.each(SAYING)("%s goes on when the comment that timed out is there, and says it once", async (verb) => {
    const gh = ended(true);
    expect((await run(gh.deps, PROJECT, { verb, pr: 2197, loop: LOOP, comment: "blocked: x", on: 12 })).exit).toBe(0);
    expect([gh.wrote("comment"), gh.wrote("edit")]).toEqual([1, 1]);
    expect(gh.released).toEqual([12]);
  });

  it.each(SAYING)("%s fails with the doubt when it is not there, never as a throttle, and keeps the claim", async (verb) => {
    const looks: [GhRun | undefined, RegExp][] = [
      [undefined, /timed out; looked again and did not find it/],
      [ghFailed("HTTP 403: API rate limit exceeded for user"), /timed out; it could not be read back/],
      [ok("{}"), /timed out; it could not be read back/],
    ];
    for (const [look, why] of looks) {
      const gh = ended(false, look);
      await expect(run(gh.deps, PROJECT, { verb, pr: 2197, loop: LOOP, comment: "blocked: x", on: 12 })).rejects.toThrow(why);
      expect([gh.wrote("comment"), gh.wrote("edit")]).toEqual([1, 0]);
      expect(gh.released).toEqual([]);
    }
  });

  it("fails on a label write that timed out, once, and holds the lease", async () => {
    const gh = fake(view({ headRefName: "rafa/12-x" }), { edit: ghUnknown("gh pr edit failed: timed out") });
    await expect(run(gh.deps, PROJECT, { verb: "done", pr: 2197, loop: LOOP, comment: "green" })).rejects.toThrow(/labelling #2197 medi-done failed: gh pr edit failed: timed out/);
    expect(gh.writes().filter((call) => call[1] === "edit")).toHaveLength(1);
    expect(gh.released).toEqual([]);
  });

  it("throws on a gh it could not ask at all", async () => {
    const broken: CaseDeps = {
      gh: () => ghFailed("no such pull request"),
      read: () => "",
      releaseLease: () => false,
      ...unused,
    };
    await expect(run(broken, PROJECT, { verb: "status", pr: 2197, loop: LOOP })).rejects.toThrow(/no such pull request/);
  });

  it("parses only the four shapes it documents", () => {
    expect(parseArgs(["status", "7"])).toEqual({ verb: "status", pr: 7, commentFile: null, json: false });
    expect(parseArgs(["status", "7", "--json"])?.json).toBe(true);
    expect(parseArgs(["done", "7", "--comment-file", "c.md"])?.commentFile).toBe("c.md");
    expect(parseArgs(["done", "7"])).toBeNull();
    expect(parseArgs(["drop", "7", "--comment-file", "c.md"])).toBeNull();
    expect(parseArgs(["merge", "7"])).toBeNull();
    expect(parseArgs(["status"])).toBeNull();
    expect(parseArgs(["done", "--json", "7", "--comment-file", "c"])).toBeNull();
    expect(parseArgs(["handback", "12"])).toEqual({ verb: "handback", pr: 12, commentFile: null, json: false });
    expect(parseArgs(["handback", "12", "--comment-file", "f"])).toBeNull();
  });
});

describe("the command", () => {
  const roots: string[] = [];
  afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

  const project = (maxPushes = 2): string => {
    const root = mkdtempSync(join(tmpdir(), "pr-medic-case-"));
    roots.push(root);
    mkdirSync(join(root, ".ralph"));
    writeFileSync(
      join(root, ".ralph", "config.json"),
      JSON.stringify({
        repo: "felipearos/loggd",
        owner: "felipearosr",
        baseBranch: "main",
        displayName: "Loggd",
        secrets: { runner: "none", withhold: [] },
        refuseFiles: [],
        envCheck: [],
        requiredChecks: ["buildkite/loggd"],
        gates: { test: "bun run test" },
        promptFragment: ".ralph/prompt.md",
        coderFragment: ".ralph/coder.md",
        plan: ".ralph/plan.md",
        journal: { dir: "journal/loggd" },
        loops: ["ralph", { name: LOOP, role: "pr-medic" }],
        prMedic: { branches: ["felipearosr/*"], maxPushes },
      }),
    );
    return root;
  };

  it("reads the project's config and the loop from the environment", async () => {
    const root = project();
    const gh = fake(view());
    const deps: CaseDeps = { ...gh.deps, read: () => "green, ready for you to merge" };
    const env = { RALPH_PROJECT: root, RALPH_LOOP_NAME: LOOP };
    expect(await main(["done", "2197", "--comment-file", "c.md"], env, root, deps)).toBe(0);
    expect(gh.calls[0]).toEqual(["pr", "view", "2197", "--repo", "felipearos/loggd", "--json", expect.any(String)]);
    expect(gh.writes()).toHaveLength(2);
  });

  it("reports a cap above 20 as 20, the most the gate can count (#1073)", () => {
    expect(reading(view(), caseProject(project(50)), LOOP).maxPushes).toBe(20);
    expect(reading(view(), caseProject(project()), LOOP).maxPushes).toBe(2);
  });

  it("passes --on to wait", async () => {
    const root = project();
    const gh = fake(view());
    const deps: CaseDeps = { ...gh.deps, read: () => "waits", withLock: (critical) => critical() };
    expect(await main(["wait", "2197", "--on", "2197", "--comment-file", "c.md"], { RALPH_PROJECT: root, RALPH_LOOP_NAME: LOOP }, root, deps)).toBe(REFUSED_EXIT);
    expect(gh.writes()).toEqual([]);
  });

  it("refuses an empty comment file and bad usage as 64", async () => {
    const root = project();
    const gh = fake(view());
    const env = { RALPH_PROJECT: root, RALPH_LOOP_NAME: LOOP };
    expect(await main(["done", "2197", "--comment-file", "c.md"], env, root, gh.deps)).toBe(USAGE_EXIT);
    expect(await main(["done", "2197"], env, root, gh.deps)).toBe(USAGE_EXIT);
    expect(gh.writes()).toEqual([]);
  });
});
