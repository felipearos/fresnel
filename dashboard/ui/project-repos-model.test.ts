import { describe, expect, it } from "vitest";

import type { LoopSupervisorView, ProjectRepoView, ProjectSetupView } from "../contracts";
import { addBody, agentsWithout, EMPTY_ADD, offered, repoState, sentence } from "./project-repos-model";

const setup = (over: Partial<ProjectSetupView> = {}): ProjectSetupView => ({ project: "acme", status: "ready", baseBranch: "develop", pr: null, ...over });
const repo = (over: Partial<ProjectRepoView> = {}): ProjectRepoView => ({
  key: "web", slug: "example-org/acme-web", label: "repo:web", path: "/srv/acme-web", home: false, setup: setup(), problem: null, ...over,
});

describe("where a repository's setup stands", () => {
  it("says it is ready, on its own base branch", () => {
    expect(repoState(repo())).toEqual({ word: "Ready", tone: "good", detail: "Its config is on develop.", url: null });
  });

  it("says what its tickets wait for, and links the pull request", () => {
    expect(repoState(repo({ setup: setup({ status: "needs-setup" }) }))).toMatchObject({ word: "Not set up", detail: "Its tickets wait until it has a Ralph config." });
    const pr = { number: 7, url: "https://github.com/example-org/acme-web/pull/7", checks: null, recap: null };
    expect(repoState(repo({ setup: setup({ status: "setup-pending", pr }) }))).toEqual({
      word: "Setup PR #7 open", tone: "info", detail: "Its tickets wait until it is merged into develop.", url: pr.url,
    });
    expect(repoState(repo({ setup: setup({ status: "setup-pending" }) })).word).toBe("Setup PR open");
  });

  it("speaks of agents where there is one repository, whose tickets have nowhere else to be", () => {
    expect(repoState(repo({ key: null, label: null, home: true, setup: setup({ status: "needs-setup" }) })).detail).toMatch(/^No agent can start here/);
  });

  it("never reads as ready when it could not be told", () => {
    expect(repoState(repo({ setup: null, problem: "gh pr list failed" }))).toEqual({ word: "Unknown", tone: "warn", detail: "gh pr list failed", url: null });
  });
});

describe("adding a repository", () => {
  it("sends only what was typed, and leaves the rest to the harness", () => {
    expect(addBody("/srv/acme-web", EMPTY_ADD)).toEqual({ action: "add", path: "/srv/acme-web" });
    expect(addBody("/srv/acme-web", { ...EMPTY_ADD, key: " web ", homeLabel: "api" })).toEqual({ action: "add", path: "/srv/acme-web", key: "web", homeLabel: "api" });
  });

  it("offers what the plan would use", () => {
    const repos = [{ key: "acme-api", slug: "example-org/acme-api", label: "repo:acme-api" }, { key: "acme-web", slug: "example-org/acme-web", label: "repo:acme-web" }];
    expect(offered({ dryRun: true, steps: [], notes: [], repos })).toEqual({ key: "acme-web", label: "repo:acme-web", homeKey: "acme-api", homeLabel: "repo:acme-api" });
    expect(offered(null)).toEqual(EMPTY_ADD);
  });

  it("starts a step with a capital and leaves the rest as the harness said it", () => {
    expect(sentence("label 2 open tickets repo:api")).toBe("Label 2 open tickets repo:api");
    expect(sentence("example-org/acme-web is not set up yet")).toBe("example-org/acme-web is not set up yet");
    expect(sentence("")).toBe("");
  });
});

describe("the agents there were before a repository joined", () => {
  const at = (key: string, supervisor: LoopSupervisorView["supervisor"]): LoopSupervisorView => ({ repo: key, worktree: supervisor === "none" ? null : `/ws/${key}`, supervisor, loopStatus: "idle", run: null, stopReason: null });
  const loops = [
    { loop: "ralph", supervisors: [at("api", "alive"), at("web", "none")] },
    { loop: "rafa", supervisors: [at("api", "dead"), at("web", "dead")] },
    { loop: "tia", supervisors: [at("api", "alive")] },
  ];
  const home = repo({ key: "api", home: true });

  it("are listed with the repositories they have no worktree in", () => {
    expect(agentsWithout(loops, [home, repo()])).toEqual([{ loop: "ralph", repos: ["web"] }]);
  });

  it("are not while there is no config to make one from, nor in a project of one repository", () => {
    expect(agentsWithout(loops, [home, repo({ setup: setup({ status: "needs-setup" }) })])).toEqual([]);
    expect(agentsWithout(loops, [home, repo({ setup: null })])).toEqual([]);
    expect(agentsWithout([{ loop: "ralph" }], [repo({ key: null, home: true })])).toEqual([]);
  });
});
