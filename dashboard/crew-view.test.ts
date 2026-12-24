// @vitest-environment node
/** Which of an agent's supervisors its row reads, and several answers as one (#927). */
import { describe, expect, it } from "vitest";

import type { Liveness, LoopStatus, Stage } from "./contracts";
import { joinAnswers, reposFor, supervisorShown } from "./crew-view";

const REPOS = [{ key: "api", home: true }, { key: "web", home: false }];
const supervisor = (repo: string, over: { loopStatus?: LoopStatus; supervisor?: Liveness; stage?: Stage | null } = {}) => ({
  repo,
  loopStatus: over.loopStatus ?? ("running" as const),
  supervisor: over.supervisor ?? ("alive" as const),
  state: over.stage === null ? null : { stage: over.stage ?? ("gate" as const) },
});

describe("where a role runs", () => {
  it("is every repository for a role that builds or looks after pull requests, and home for one that reads the backlog", () => {
    expect(reposFor(REPOS, "coder")).toEqual(REPOS);
    expect(reposFor(REPOS, "ci-doctor")).toEqual(REPOS);
    for (const role of ["triager", "clerk", "sentinel"] as const) expect(reposFor(REPOS, role)).toEqual([REPOS[0]]);
  });
});

describe("the supervisor a row reads", () => {
  it.each([
    ["the first, when all of them wait", [supervisor("api"), supervisor("web")], "api"],
    ["the one past its gate", [supervisor("api"), supervisor("web", { stage: "iteration" })], "web"],
    ["one that stopped on an error, over one that waits", [supervisor("api"), supervisor("web", { supervisor: "dead", loopStatus: "failed", stage: "stopped" })], "web"],
    ["the one at work, over one that stopped on an error", [supervisor("api", { stage: "iteration" }), supervisor("web", { supervisor: "dead", loopStatus: "failed", stage: "stopped" })], "api"],
    ["one that runs, over one that ended", [supervisor("api", { supervisor: "dead", loopStatus: "completed", stage: "stopped" }), supervisor("web")], "web"],
    ["one with a record, over one that never ran", [supervisor("api", { supervisor: "unknown", loopStatus: "unknown", stage: null }), supervisor("web", { supervisor: "dead", loopStatus: "completed", stage: "stopped" })], "web"],
  ])("is %s", (_what, entries, repo) => {
    expect(supervisorShown(entries)?.repo).toBe(repo);
  });

  it("is the one that holds a ticket, though it crashed with it in hand", () => {
    const entries = [supervisor("api", { stage: "iteration" }), supervisor("web", { supervisor: "dead", loopStatus: "stale", stage: "iteration" })];
    expect(supervisorShown(entries, ({ repo }) => repo === "web")?.repo).toBe("web");
  });

  it("is none where there is none", () => {
    expect(supervisorShown([])).toBeNull();
  });
});

describe("several answers as one", () => {
  const answer = (repo: string, outcome: string, why: string) => ({ repo, ok: outcome === "applied", result: { outcome, why } });

  it("names every repository when all of them did it", () => {
    expect(joinAnswers([answer("api", "applied", "stopped"), answer("web", "applied", "stopped")])).toEqual({
      outcome: "applied",
      why: "api: stopped; web: stopped",
      repos: [{ repo: "api", ok: true, outcome: "applied", why: "stopped" }, { repo: "web", ok: true, outcome: "applied", why: "stopped" }],
    });
  });

  it("answers with the refusal, its repository, and where it was done", () => {
    expect(joinAnswers([answer("api", "applied", "stopped"), answer("web", "refused", "no run to stop")])).toMatchObject({
      outcome: "refused",
      why: "web: no run to stop. Done in api",
      repos: [{ repo: "api", ok: true }, { repo: "web", ok: false }],
    });
  });
});
