// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { ProjectSettingsView, SettingsWorktreeView } from "../contracts";
import { cleanUpArrival, cleanUpCandidates, cleanUpConfirmLabel, cleanUpHref, cleanUpLink, cleanUpOutcome, cleanUpWhy, nextToLookIn } from "./worktree-cleanup-model";

function worktree(path: string, reconciliation: SettingsWorktreeView["reconciliation"], branch: string | null = null): SettingsWorktreeView {
  return { path, branch, main: false, loop: null, use: "idle", reconciliation };
}

function view(worktrees: SettingsWorktreeView[] | null): ProjectSettingsView {
  return {
    project: "loggd",
    checkout: { path: "/home/op/loggd", addedAt: null },
    worktreesDir: "/home/op/wt",
    worktreesDefault: true,
    defaultWorktreesDir: "/home/op/wt",
    config: { repo: "felipearos/loggd", owner: null, baseBranch: "main", displayName: "Loggd", gates: [], requiredChecks: [], refuseFiles: [], worktreeSetup: [] },
    problems: [],
    worktrees,
    worktreesProblem: null,
  };
}

describe("cleanUpCandidates", () => {
  it("offers only the prunable registrations, with their branch", () => {
    const candidates = cleanUpCandidates(
      view([
        worktree("/home/op/wt/gone", "prunable", "ralph/1-x"),
        worktree("/home/op/wt/locked", "orphaned", "ralph/2-y"),
        worktree("/home/op/wt/live", null, "main"),
        worktree("/home/op/wt/other", "unattributed"),
        worktree("/home/op/wt/detached-gone", "prunable"),
      ]),
    );
    expect(candidates).toEqual([
      { path: "/home/op/wt/gone", branch: "ralph/1-x" },
      { path: "/home/op/wt/detached-gone", branch: null },
    ]);
  });

  it("offers nothing while the view loads or when the worktrees were not read", () => {
    expect(cleanUpCandidates(null)).toEqual([]);
    expect(cleanUpCandidates(view(null))).toEqual([]);
  });
});

describe("cleanUpHref", () => {
  it("names the panel in the project's Settings, with the project encoded", () => {
    expect(cleanUpHref("loggd")).toBe("/p/loggd/settings/worktrees#clean-up");
    expect(cleanUpHref("acme/web #1")).toBe("/p/acme%2Fweb%20%231/settings/worktrees#clean-up");
  });
});

describe("cleanUpLink", () => {
  it("reads back the path a link names", () => {
    const { hash } = new URL(cleanUpHref("loggd", "/wt/a b#1/ñ%"), "http://localhost");
    expect(cleanUpLink(hash)).toEqual({ path: "/wt/a b#1/ñ%" });
  });

  it("asks for any entry without a path, or with one that cannot be read", () => {
    expect(cleanUpLink("#clean-up")).toEqual({ path: null });
    expect(cleanUpLink("#clean-up=%E0%A4%A")).toEqual({ path: null });
  });

  it("is null for any other address", () => {
    expect(cleanUpLink("")).toBeNull();
    expect(cleanUpLink("#clean-up-worktrees")).toBeNull();
  });
});

describe("cleanUpArrival", () => {
  const arrival = (fields: Partial<Parameters<typeof cleanUpArrival>[0]>) =>
    cleanUpArrival({ candidates: 0, readAt: null, arrivedAt: 1000, failed: false, ...fields });

  it("goes as soon as there is something to clean up, cached or not", () => {
    expect(arrival({ candidates: 1, readAt: 2000 })).toBe("go");
    expect(arrival({ candidates: 2, readAt: 500 })).toBe("go");
    expect(arrival({ candidates: 1, readAt: 500, failed: true })).toBe("go");
  });

  it("waits for the first read, and past an answer from before the arrival", () => {
    expect(arrival({ readAt: null })).toBe("wait");
    expect(arrival({ readAt: 999 })).toBe("wait");
  });

  it("stays once a read since the arrival has nothing to clean up", () => {
    expect(arrival({ readAt: 1000 })).toBe("stay");
    expect(arrival({ readAt: 2000 })).toBe("stay");
  });

  it("stays when the read failed", () => {
    expect(arrival({ failed: true })).toBe("stay");
    expect(arrival({ readAt: 500, failed: true })).toBe("stay");
  });
});

describe("nextToLookIn", () => {
  const repos = [
    { key: "web", home: false },
    { key: "api", home: true },
    { key: "docs", home: false },
  ] as Parameters<typeof nextToLookIn>[0];

  it("goes through the other repositories once each, never the one Settings opens on", () => {
    expect(nextToLookIn(repos, new Set())).toBe("web");
    expect(nextToLookIn(repos, new Set(["web"]))).toBe("docs");
    expect(nextToLookIn(repos, new Set(["web", "docs"]))).toBeNull();
  });

  it("has nowhere to look in a project of one repository", () => {
    expect(nextToLookIn([], new Set())).toBeNull();
  });
});

describe("cleanUpConfirmLabel", () => {
  it("counts the registrations, singular for one", () => {
    expect(cleanUpConfirmLabel(1)).toBe("Prune 1 registration");
    expect(cleanUpConfirmLabel(3)).toBe("Prune 3 registrations");
  });
});

describe("cleanUpWhy", () => {
  it("prefers the command's reason, then says when there is nothing to clean", () => {
    expect(cleanUpWhy("Local only", 2)).toBe("Local only");
    expect(cleanUpWhy(null, 0)).toBe("No stale registrations to clean up");
    expect(cleanUpWhy(null, 2)).toBeNull();
  });
});

describe("cleanUpOutcome", () => {
  it("is good when everything sent was pruned", () => {
    const outcome = cleanUpOutcome({ project: "loggd", outcome: "done", pruned: [{ path: "/a", branch: "b" }], skipped: [], why: "pruned 1" }, ["/a"]);
    expect(outcome.notice).toEqual({ tone: "good", title: "Pruned 1 registration", detail: "pruned 1" });
    expect(outcome.pruned).toEqual([{ path: "/a", branch: "b" }]);
    expect(outcome.skipped).toEqual([]);
  });

  it("stays good when the only skips are registrations that were not sent", () => {
    const skipped = [{ path: "/live", branch: "rafa", reason: "its directory is missing but git does not offer to prune it", registered: true }];
    const outcome = cleanUpOutcome({ project: "loggd", outcome: "done", pruned: [{ path: "/a", branch: null }], skipped, why: "pruned 1" }, ["/a"]);
    expect(outcome.notice.tone).toBe("good");
    expect(outcome.skipped).toEqual(skipped);
  });

  it("warns and lists the skips with their reasons", () => {
    const skipped = [{ path: "/c", branch: null, reason: "a loop runs in it", registered: true }];
    const outcome = cleanUpOutcome({ project: "loggd", outcome: "done", pruned: [], skipped, why: "skipped 1" }, ["/c"]);
    expect(outcome.notice).toEqual({ tone: "warn", title: "Pruned 0 registrations, skipped 1", detail: "skipped 1" });
    expect(outcome.skipped).toEqual(skipped);
  });

  it("does not warn over a sent path that is already gone", () => {
    const skipped = [{ path: "/gone", branch: null, reason: "it is no longer registered", registered: false }];
    const outcome = cleanUpOutcome({ project: "loggd", outcome: "done", pruned: [], skipped, why: "nothing to prune; skipped 1" }, ["/gone"]);
    expect(outcome.notice.tone).toBe("good");
  });

  it("is bad when the server refused", () => {
    const outcome = cleanUpOutcome({ project: "loggd", outcome: "refused", pruned: [], skipped: [], why: "no checkout" }, ["/a"]);
    expect(outcome.notice).toEqual({ tone: "bad", title: "Clean-up refused, nothing was pruned", detail: "no checkout" });
  });
});
