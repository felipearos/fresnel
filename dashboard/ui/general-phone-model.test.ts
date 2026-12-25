import { describe, expect, it } from "vitest";

import type { ProjectRepoView, ProjectSettingsView, ProjectSetupView } from "../contracts";
import { aboutFields, capRow, missingTitle, repoRecord, repoRow, repoTitle, setupOf } from "./general-phone-model";
import { MERGE_LABEL, settingsModel } from "./settings-model";

const setup = (over: Partial<ProjectSetupView> = {}): ProjectSetupView => ({ project: "acme", status: "ready", baseBranch: "main", pr: null, ...over });
const repo = (over: Partial<ProjectRepoView> = {}): ProjectRepoView => ({
  key: "web", slug: "example-org/acme-web", label: "repo:web", path: "/srv/acme-web", home: false, setup: setup(), problem: null, ...over,
});

describe("capRow", () => {
  const count = (open: number, max = 6) => ({ max, open, pulls: open, claims: 0 });

  it("says there is no limit, whatever was counted", () => {
    expect(capRow(null, undefined)).toEqual({ value: "No limit", held: false });
    expect(capRow(null, count(6))).toEqual({ value: "No limit", held: false });
    expect(capRow(null, { unread: "gh pr list failed" })).toEqual({ value: "No limit", held: false });
  });

  it("says only the cap until there is a count against it", () => {
    expect(capRow(6, undefined)).toEqual({ value: "At most 6", held: false });
    expect(capRow(6, count(4, 4))).toEqual({ value: "At most 6", held: false });
  });

  it("says the count, and holds once it reaches the cap", () => {
    expect(capRow(6, count(5))).toEqual({ value: "5 of 6 open", held: false });
    expect(capRow(6, count(6))).toEqual({ value: "6 of 6 open", held: true });
  });

  it("holds when nobody could count", () => {
    expect(capRow(6, { unread: "gh pr list failed" })).toEqual({ value: "At most 6, not counted", held: true });
  });
});

describe("missingTitle", () => {
  const agent = (loop: string) => ({ loop, repos: ["web"] });

  it("counts the agents, and is null for none", () => {
    expect(missingTitle([])).toBeNull();
    expect(missingTitle([agent("ana")])).toBe("1 agent has no worktree in a repository");
    expect(missingTitle([agent("ana"), agent("bea"), agent("caro")])).toBe("3 agents have no worktree in a repository");
  });
});

describe("repoTitle", () => {
  it("is the slug, else the folder's name, else the path", () => {
    expect(repoTitle(repo())).toBe("example-org/acme-web");
    expect(repoTitle(repo({ slug: null }))).toBe("acme-web");
    expect(repoTitle(repo({ slug: null, path: "/srv/acme-web/" }))).toBe("acme-web");
    expect(repoTitle(repo({ slug: null, path: "/" }))).toBe("/");
  });
});

describe("repoRow", () => {
  it("says where the setup stands, with the mark's tone", () => {
    expect(repoRow(repo(), false)).toEqual({ title: "example-org/acme-web", status: { tone: "good", label: "Ready" }, facts: [] });
    expect(repoRow(repo({ setup: setup({ status: "setup-pending" }) }), false).status).toEqual({ tone: "info", label: "Setup PR open" });
    expect(repoRow(repo({ setup: setup({ status: "needs-setup" }) }), false).status).toEqual({ tone: "warn", label: "Not set up" });
    expect(repoRow(repo({ setup: null }), false).status).toEqual({ tone: "warn", label: "Unknown" });
  });

  it("tells several repositories apart by label, and names the first", () => {
    expect(repoRow(repo(), true).facts).toEqual(["repo:web"]);
    expect(repoRow(repo({ home: true }), true).facts).toEqual(["repo:web", "first repository"]);
    expect(repoRow(repo({ home: true, label: null }), true).facts).toEqual(["first repository"]);
  });

  it("has no facts for the only repository", () => {
    expect(repoRow(repo({ home: true }), false).facts).toEqual([]);
  });
});

describe("repoRecord", () => {
  it("is named by the key, or by the path without one", () => {
    expect(repoRecord(repo())).toBe("repo:web");
    expect(repoRecord(repo({ key: null }))).toBe("repo:/srv/acme-web");
  });
});

describe("setupOf", () => {
  const needed = setup({ status: "needs-setup" });

  it("is the setup still to be done or merged", () => {
    const pending = setup({ status: "setup-pending" });
    expect(setupOf(repo({ setup: needed }))).toBe(needed);
    expect(setupOf(repo({ setup: pending }))).toBe(pending);
  });

  it("is null when it is ready or could not be told", () => {
    expect(setupOf(repo())).toBeNull();
    expect(setupOf(repo({ setup: null }))).toBeNull();
  });

  it("is null for the first repository, and for one with no key", () => {
    expect(setupOf(repo({ home: true, setup: needed }))).toBeNull();
    expect(setupOf(repo({ key: null, setup: needed }))).toBeNull();
  });
});

describe("aboutFields", () => {
  const config: NonNullable<ProjectSettingsView["config"]> = {
    repo: "example-org/acme-web", owner: "example-org", baseBranch: "main", displayName: "Acme", gates: [], requiredChecks: [], refuseFiles: [], worktreeSetup: [],
    merge: { by: "human", method: null, handoff: false },
  };
  const labels = (over: Partial<ProjectSettingsView>) => {
    const view: ProjectSettingsView = {
      project: "acme", checkout: { path: "/srv/acme-web", addedAt: null }, worktreesDir: "/srv/wt", worktreesDefault: true, defaultWorktreesDir: "/srv/wt",
      config, problems: [], worktrees: [], worktreesProblem: null, ...over,
    };
    return aboutFields(settingsModel(view, (iso) => iso)).map(({ label }) => label);
  };

  it("lists the repository, its owner and who merges, then where it lives", () => {
    expect(labels({})).toEqual(["Repository", "Owner", MERGE_LABEL, "Main checkout", "Added"]);
  });

  it("leaves out a merge rule the config does not say", () => {
    expect(labels({ config: { ...config, merge: undefined } })).toEqual(["Repository", "Owner", "Main checkout", "Added"]);
  });

  it("lists only where it lives when the config is invalid", () => {
    expect(labels({ config: null, problems: ["repo is missing"] })).toEqual(["Main checkout", "Added"]);
  });
});
