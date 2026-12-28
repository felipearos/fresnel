/**
 * The verifier's revert mechanics (#568) against real git in a temp dir — a
 * bare origin and a clone — and a fake `gh`. Nothing here writes into this
 * checkout or the user's git config.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { CancelProbe } from "../ci/ci-cancelled";
import { classifyRateLimit } from "../frontier/github-rate-limit";
import { ghFailed, ghOk, ghUnknown } from "../test-support/gh-run";
import { subprocessSuite } from "../test-support/test-timeouts";
import type { GhRun } from "../tracker/command";
import type { Gh } from "./deploys";
import { VERIFIER_REVERT_MARKER } from "./merged";
import {
  existingRevertPr,
  isRevert,
  openRevertPr,
  pushRevert,
  readPr,
  realGit,
  revertBranch,
  revertMarker,
  revertPrStatus,
} from "./revert";

subprocessSuite("git for the bare origin, the clone and the scratch revert worktree");

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } }).trim();

/** A bare origin and a clone of it with a few commits on main; `tmpRoot` is where scratch worktrees go. */
const fixture = (): { root: string; origin: string; clone: string; tmpRoot: string; commit: (file: string, text: string, message: string) => string } => {
  const root = mkdtempSync(join(tmpdir(), "verifier-revert-test-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const clone = join(root, "clone");
  const tmpRoot = join(root, "tmp");
  mkdirSync(tmpRoot);
  git(root, "init", "--bare", "--initial-branch=main", origin);
  git(root, "clone", origin, clone);
  git(clone, "config", "user.name", "Verifier Test");
  git(clone, "config", "user.email", "verifier@example.invalid");
  git(clone, "config", "commit.gpgsign", "false");
  git(clone, "checkout", "-b", "main");
  const commit = (file: string, text: string, message: string): string => {
    writeFileSync(join(clone, file), text);
    git(clone, "add", file);
    git(clone, "commit", "-m", message);
    return git(clone, "rev-parse", "HEAD");
  };
  commit("app.txt", "one\ntwo\nthree\n", "first");
  commit("other.txt", "other\n", "second");
  git(clone, "push", "origin", "main");
  return { root, origin, clone, tmpRoot, commit };
};

/** The scratch worktree is gone and the clone lists only itself. */
const expectClean = (clone: string, tmpRoot: string): void => {
  expect(git(clone, "worktree", "list").split("\n")).toHaveLength(1);
  expect(readdirSync(tmpRoot)).toEqual([]);
};

describe("pushRevert", () => {
  it("reverts a squash-style commit and pushes it to the verifier's branch", async () => {
    const { origin, clone, tmpRoot, commit } = fixture();
    const change = commit("app.txt", "one\nTWO\nthree\n", "feat: shout two (#11)");
    git(clone, "push", "origin", "main");
    const result = await pushRevert({ git: realGit, repoRoot: clone, baseBranch: "main", tmpRoot }, { pr: 11, mergeCommit: change, message: "Revert #11: broke prod" });
    expect(result).toEqual({ kind: "pushed", branch: "verifier/revert-11", sha: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(git(origin, "rev-parse", "refs/heads/verifier/revert-11")).toBe(result.kind === "pushed" ? result.sha : "");
    expect(git(origin, "show", "refs/heads/verifier/revert-11:app.txt")).toBe("one\ntwo\nthree");
    expect(git(origin, "log", "-1", "--format=%B", "refs/heads/verifier/revert-11")).toBe("Revert #11: broke prod");
    expectClean(clone, tmpRoot);
  });

  it("reverts a true merge commit on its first-parent side", async () => {
    const { origin, clone, tmpRoot, commit } = fixture();
    git(clone, "checkout", "-b", "feature");
    commit("feature.txt", "new feature\n", "feat: add feature");
    git(clone, "checkout", "main");
    commit("other.txt", "other moved on\n", "chore: unrelated");
    git(clone, "merge", "--no-ff", "-m", "Merge pull request #12", "feature");
    const merge = git(clone, "rev-parse", "HEAD");
    git(clone, "push", "origin", "main");
    const result = await pushRevert({ git: realGit, repoRoot: clone, baseBranch: "main", tmpRoot }, { pr: 12, mergeCommit: merge, message: "Revert #12" });
    expect(result.kind).toBe("pushed");
    const tree = git(origin, "ls-tree", "--name-only", "refs/heads/verifier/revert-12").split("\n");
    expect(tree).not.toContain("feature.txt");
    expect(git(origin, "show", "refs/heads/verifier/revert-12:other.txt")).toBe("other moved on");
    expectClean(clone, tmpRoot);
  });

  it("reports a conflict with the files and the commits in the way, and pushes nothing", async () => {
    const { origin, clone, tmpRoot, commit } = fixture();
    const change = commit("app.txt", "one\nTWO\nthree\n", "feat: shout two (#13)");
    const later = commit("app.txt", "one\nTwo!\nthree\n", "fix: tone two down");
    git(clone, "push", "origin", "main");
    const result = await pushRevert({ git: realGit, repoRoot: clone, baseBranch: "main", tmpRoot }, { pr: 13, mergeCommit: change, message: "Revert #13" });
    expect(result).toEqual({ kind: "conflict", files: ["app.txt"], commits: [{ sha: later, subject: "fix: tone two down" }] });
    expect(git(origin, "branch", "--list", "verifier/revert-13")).toBe("");
    expectClean(clone, tmpRoot);
  });

  it("answers empty for a change a later commit already undid, and pushes nothing", async () => {
    const { origin, clone, tmpRoot, commit } = fixture();
    const change = commit("app.txt", "one\nTWO\nthree\n", "feat: shout two (#15)");
    commit("app.txt", "one\ntwo\nthree\n", "fix: quiet two again");
    git(clone, "push", "origin", "main");
    const result = await pushRevert({ git: realGit, repoRoot: clone, baseBranch: "main", tmpRoot }, { pr: 15, mergeCommit: change, message: "Revert #15" });
    expect(result).toEqual({ kind: "empty" });
    expect(git(origin, "branch", "--list", "verifier/revert-15")).toBe("");
    expectClean(clone, tmpRoot);
  });

  it("throws on a merge commit that does not exist, and still cleans up", async () => {
    const { clone, tmpRoot } = fixture();
    await expect(
      pushRevert({ git: realGit, repoRoot: clone, baseBranch: "main", tmpRoot }, { pr: 14, mergeCommit: "0123456789abcdef0123456789abcdef01234567", message: "Revert #14" }),
    ).rejects.toThrow(/rev-list/);
    expectClean(clone, tmpRoot);
  });
});

/** A fake `gh`: answers by the first two args, logging every call. */
const fakeGh = (answers: Record<string, GhRun>, onCall?: (args: string[]) => void): { gh: Gh; calls: string[][] } => {
  const calls: string[][] = [];
  const gh: Gh = async (args) => {
    calls.push(args);
    onCall?.(args);
    return answers[`${args[0]} ${args[1]}`] ?? ghFailed(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls };
};

describe("naming", () => {
  it("names the branch and a marker merged.ts skips", () => {
    expect(revertBranch(42)).toBe("verifier/revert-42");
    expect(revertMarker(42).startsWith(VERIFIER_REVERT_MARKER)).toBe(true);
    expect(revertMarker(42)).toContain("pr=42");
  });
});

describe("isRevert", () => {
  it.each([
    [{ title: "feat: thing", body: "Closes #1" }, false],
    [{ title: "Revert #11", body: `${revertMarker(11)}\nbroke prod` }, true],
    [{ title: 'Revert "feat: thing (#11)"', body: "" }, true],
    [{ title: "Undo it", body: "Reverts felipearos/loggd#11\n\nwhy" }, true],
    [{ title: "Reverting the tone of #11", body: "mentions Reverts in prose" }, false],
  ])("%j → %s", (pr, expected) => {
    expect(isRevert(pr)).toBe(expected);
  });
});

describe("gh reads and writes", () => {
  it("reads a PR's title and body, throwing with gh's stderr", async () => {
    expect(await readPr(fakeGh({ "pr view": ghOk(JSON.stringify({ title: "feat: x", body: "Closes #2" })) }).gh, 7)).toEqual({ title: "feat: x", body: "Closes #2" });
    await expect(readPr(fakeGh({ "pr view": ghFailed("no PR 7") }).gh, 7)).rejects.toThrow(/no PR 7/);
  });

  it("finds the revert PR already opened from the verifier's branch, or none", async () => {
    const none = fakeGh({ "pr list": ghOk("[]") });
    expect(await existingRevertPr(none.gh, 11)).toBeNull();
    expect(none.calls[0]).toEqual(["pr", "list", "--head", "verifier/revert-11", "--state", "all", "--json", "number,state,url"]);
    const found = fakeGh({ "pr list": ghOk(JSON.stringify([{ number: 30, state: "CLOSED", url: "https://github.com/o/r/pull/30" }])) });
    expect(await existingRevertPr(found.gh, 11)).toEqual({ number: 30, state: "CLOSED", url: "https://github.com/o/r/pull/30" });
    await expect(existingRevertPr(fakeGh({ "pr list": ghFailed("HTTP 502") }).gh, 11)).rejects.toThrow(/HTTP 502/);
  });

  it("opens the revert PR from a body file and parses its number", async () => {
    let bodySeen: string | null = null;
    let bodyFile = "";
    const { gh } = fakeGh({ "pr create": ghOk("Creating pull request...\nhttps://github.com/o/r/pull/77\n") }, (args) => {
      bodyFile = args[args.indexOf("--body-file") + 1]!;
      bodySeen = readFileSync(bodyFile, "utf8");
    });
    const opened = await openRevertPr(gh, { base: "main", branch: "verifier/revert-11", title: "Revert #11", body: `${revertMarker(11)}\nwhy` });
    expect(opened).toEqual({ number: 77, url: "https://github.com/o/r/pull/77" });
    expect(bodySeen).toBe(`${revertMarker(11)}\nwhy`);
    expect(existsSync(bodyFile)).toBe(false);
    await expect(openRevertPr(fakeGh({ "pr create": ghFailed("already exists") }).gh, { base: "main", branch: "b", title: "t", body: "" })).rejects.toThrow(/already exists/);
  });
});

describe("openRevertPr when its create was cut off", () => {
  const CUT_OFF = "gh pr create failed: timed out after 60s; if it was a write, it may have landed";
  const PR = { base: "main", branch: "verifier/revert-11", title: "Revert #11", body: "why" };
  const open = (look: GhRun) => {
    const { gh, calls } = fakeGh({ "pr create": ghUnknown(CUT_OFF), "pr list": look });
    return { opened: openRevertPr(gh, PR), calls };
  };
  const row = (number: number, createdAt: number) => ({ number, url: `https://github.com/o/r/pull/${number}`, createdAt: new Date(createdAt).toISOString() });
  const HOUR_MS = 3_600_000;

  /** One create and one look, whatever the look says. */
  const expectOneOfEach = (calls: string[][]): void => {
    expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual(["pr create", "pr list"]);
    expect(calls[1]).toEqual(["pr", "list", "--head", "verifier/revert-11", "--state", "all", "--json", "number,url,createdAt"]);
  };

  it("returns the pull request that was opened after all", async () => {
    const { opened, calls } = open(ghOk(JSON.stringify([row(77, Date.now()), row(30, Date.now() - HOUR_MS)])));
    expect(await opened).toEqual({ number: 77, url: "https://github.com/o/r/pull/77" });
    expectOneOfEach(calls);
  });

  it("throws, and does not send it again, when the branch has only an older one", async () => {
    const { opened, calls } = open(ghOk(JSON.stringify([row(30, Date.now() - HOUR_MS)])));
    await expect(opened).rejects.toThrow(new Error(`${CUT_OFF}; looked again and did not find it`));
    expectOneOfEach(calls);
  });

  it.each([
    ["was throttled", ghFailed("API rate limit exceeded for user ID 1")],
    ["was cut off too", ghUnknown("gh pr list failed: timed out after 60s")],
    ["did not answer JSON", ghOk("rate limit exceeded")],
  ])("throws without quoting the look when it %s", async (_, look) => {
    const { opened, calls } = open(look);
    const error = await opened.then(() => null, (thrown: Error) => thrown);
    expect(error?.message).toBe(`${CUT_OFF}; it could not be read back`);
    // A doubt that read as a throttle would be retried, and the create sent twice.
    expect(classifyRateLimit(error!.message)).toBeNull();
    expectOneOfEach(calls);
  });

  it("does not look after a create that plainly failed", async () => {
    const { gh, calls } = fakeGh({ "pr create": ghFailed("No commits between main and verifier/revert-11") });
    await expect(openRevertPr(gh, PR)).rejects.toThrow(new Error("gh pr create --head verifier/revert-11 failed: No commits between main and verifier/revert-11"));
    expect(calls).toHaveLength(1);
  });
});

describe("revertPrStatus", () => {
  const view = (rollup: unknown[], mergeable = "MERGEABLE", mergeStateStatus = "CLEAN"): Gh =>
    fakeGh({
      "pr view": ghOk(JSON.stringify({ state: "OPEN", mergedAt: null, labels: [], headRefOid: "abc", statusCheckRollup: rollup, mergeable, mergeStateStatus })),
    }).gh;
  const run = (name: string, conclusion: string | null): unknown => ({ __typename: "CheckRun", name, status: conclusion === null ? "IN_PROGRESS" : "COMPLETED", conclusion });

  it("is green when the required checks passed, whatever else failed", async () => {
    expect(await revertPrStatus(view([run("ci", "SUCCESS"), run("lint", "FAILURE")]), 78, ["ci"])).toEqual({ state: "OPEN", checks: "green", mergeable: true, cancelled: null });
  });

  it("is red when a required check failed", async () => {
    expect((await revertPrStatus(view([run("ci", "FAILURE")]), 78, ["ci"])).checks).toBe("red");
  });

  it.each([
    ["with nothing replacing it", null],
    ["with a replacement running", { build: 42, url: null }],
  ])("is pending on a cancelled build %s, and names it", async (_, replacement) => {
    const build = { build: 41, url: "https://buildkite.com/acme/app/builds/41", replacement };
    expect(await revertPrStatus(view([run("ci", "FAILURE")]), 78, ["ci"], async () => build)).toEqual({
      state: "OPEN",
      checks: "pending",
      mergeable: true,
      cancelled: [build],
    });
  });

  it("stays red when the probe cannot say the build was only cancelled", async () => {
    expect(await revertPrStatus(view([run("ci", "FAILURE")]), 78, ["ci"], async () => null)).toMatchObject({ checks: "red", cancelled: null });
  });

  it("is neither red nor pending while the probe could not be read", async () => {
    expect(await revertPrStatus(view([run("ci", "FAILURE")]), 78, ["ci"], async () => "unread")).toMatchObject({ checks: "unread", cancelled: null });
  });

  it("does not ask the probe about green checks", async () => {
    const asked: string[] = [];
    const probe: CancelProbe = async (check) => {
      asked.push(check.name);
      return null;
    };
    expect((await revertPrStatus(view([run("ci", "SUCCESS")]), 78, ["ci"], probe)).checks).toBe("green");
    expect(asked).toEqual([]);
  });

  it("is pending while a required check is missing or running, and with no checks at all", async () => {
    expect((await revertPrStatus(view([run("lint", "SUCCESS")]), 78, ["ci"])).checks).toBe("pending");
    expect((await revertPrStatus(view([run("ci", null)]), 78, ["ci"])).checks).toBe("pending");
    expect((await revertPrStatus(view([]), 78, [])).checks).toBe("pending");
  });

  it("is not mergeable when conflicting or dirty", async () => {
    expect((await revertPrStatus(view([], "CONFLICTING", "DIRTY"), 78, [])).mergeable).toBe(false);
    expect((await revertPrStatus(view([], "MERGEABLE", "DIRTY"), 78, [])).mergeable).toBe(false);
  });

  it("is mergeable only when clean, hooked or unstable; blocked waits for its review", async () => {
    for (const state of ["CLEAN", "HAS_HOOKS", "UNSTABLE"]) expect((await revertPrStatus(view([], "MERGEABLE", state), 78, [])).mergeable).toBe(true);
    for (const state of ["BLOCKED", "BEHIND", "UNKNOWN"]) expect((await revertPrStatus(view([], "MERGEABLE", state), 78, [])).mergeable).toBe(false);
  });

  it("throws on a gh failure or unparseable output", async () => {
    await expect(revertPrStatus(fakeGh({ "pr view": ghFailed("boom") }).gh, 78, [])).rejects.toThrow(/boom/);
    await expect(revertPrStatus(fakeGh({ "pr view": ghOk("not json") }).gh, 78, [])).rejects.toThrow(/unparseable/);
  });
});
