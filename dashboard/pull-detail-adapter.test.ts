import { describe, expect, it, vi } from "vitest";

import type { ExecResult, Invocation } from "./executor";
import { checkOf, createPullDetailAdapter, PULL_DETAIL_SURFACE, reviewersOf, threadsOf, timelineOf } from "./pull-detail-adapter";

const VIEW = {
  number: 7,
  title: "A change",
  body: "Does a thing",
  url: "https://github.com/o/r/pull/7",
  state: "OPEN",
  isDraft: false,
  author: { login: "app/mergify", is_bot: true },
  headRefName: "ralph/7-thing",
  baseRefName: "main",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T11:00:00Z",
  mergedAt: null,
  closedAt: null,
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  reviewDecision: "CHANGES_REQUESTED",
  mergeable: "MERGEABLE",
  mergeStateStatus: "BLOCKED",
  labels: [{ name: "bug", color: "d73a4a", description: "" }],
  assignees: [{ login: "felipe" }],
  reviewRequests: [{ login: "rosa" }],
  latestReviews: [{ author: { login: "rene" }, state: "CHANGES_REQUESTED", submittedAt: "2026-12-01T10:30:00Z" }],
  reviews: [
    { id: "r1", author: { login: "rene" }, state: "CHANGES_REQUESTED", body: "Please fix", submittedAt: "2026-12-01T10:30:00Z" },
    { id: "r2", author: { login: "rene" }, state: "COMMENTED", body: "", submittedAt: "2026-12-01T10:31:00Z" },
  ],
  comments: [{ id: "c1", author: { login: "felipe" }, body: "Looks good", createdAt: "2026-12-01T10:10:00Z", url: "https://x/c1" }],
  commits: [{ oid: "abcdef1234", messageHeadline: "do it", messageBody: "", authors: [{ login: "felipe" }], committedDate: "2026-12-01T09:00:00Z" }],
  files: [{ path: "a.ts", additions: 10, deletions: 2 }],
  statusCheckRollup: [
    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/1", startedAt: "2026-12-01T10:00:00Z", completedAt: "2026-12-01T10:02:00Z", workflowName: "CI" },
    { __typename: "StatusContext", context: "buildkite/x", state: "FAILURE", targetUrl: "https://bk/1", startedAt: "0001-01-01T00:00:00Z" },
  ],
  closingIssuesReferences: [{ number: 7 }],
};

const TIMELINE = [
  [
    { event: "committed", sha: "abcdef1234", message: "do it\n\nbody", author: { name: "Felipe", date: "2026-12-01T09:00:00Z" }, committer: { date: "2026-12-01T09:00:00Z" }, html_url: "https://x/commit" },
    { event: "labeled", actor: { login: "mergify[bot]", type: "Bot" }, label: { name: "queued", color: "cbaa88" }, created_at: "2026-12-01T10:40:00Z" },
    { event: "subscribed", actor: { login: "felipe" }, created_at: "2026-12-01T10:41:00Z" },
    { event: "review_dismissed", actor: { login: "felipe" }, created_at: "2026-12-01T10:42:00Z" },
  ],
  [{ event: "reviewed", user: { login: "rene" }, state: "changes_requested", body: "Please fix", submitted_at: "2026-12-01T10:30:00Z", html_url: "https://x/r" }],
];

const COMMENTS = [
  [
    { id: 1, path: "a.ts", line: 4, position: 3, diff_hunk: "@@ -1 +1 @@\n+x", user: { login: "rene" }, body: "here", created_at: "2026-12-01T10:30:00Z" },
    { id: 2, in_reply_to_id: 1, path: "a.ts", line: 4, user: { login: "felipe" }, body: "done", created_at: "2026-12-01T10:35:00Z" },
    { id: 3, path: "b.ts", line: null, original_line: 9, position: null, side: "LEFT", user: { login: "rene" }, body: "old", created_at: "2026-12-01T09:30:00Z" },
  ],
];

function fakeGh(answers: Partial<Record<"view" | "timeline" | "comments" | "diff", ExecResult>>) {
  const calls: Invocation[] = [];
  const ok = (value: unknown): ExecResult => ({ status: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
  const exec = async (invocation: Invocation): Promise<ExecResult> => {
    calls.push(invocation);
    const [verb, sub] = invocation.args;
    if (verb === "pr" && sub === "view") return answers.view ?? ok(VIEW);
    if (verb === "pr" && sub === "diff") return answers.diff ?? ok("diff --git a/a b/a\n");
    if (invocation.args.at(-1)!.includes("/timeline")) return answers.timeline ?? ok(TIMELINE);
    return answers.comments ?? ok(COMMENTS);
  };
  return { calls, exec };
}

describe("the PR tab's adapter", () => {
  it("runs only the declared argv, the PR number or its REST path appended, in the project's checkout", async () => {
    const gh = fakeGh({});
    const adapter = createPullDetailAdapter({ root: "/repo", exec: gh.exec, env: {} });
    await adapter.view(7);
    await adapter.diff(7);
    expect(gh.calls.map((call) => [call.command, call.args, call.cwd])).toEqual([
      ["gh", [...PULL_DETAIL_SURFACE.view.args, "7"], "/repo"],
      ["gh", [...PULL_DETAIL_SURFACE.timeline.args, "repos/{owner}/{repo}/issues/7/timeline?per_page=100"], "/repo"],
      ["gh", [...PULL_DETAIL_SURFACE.reviewComments.args, "repos/{owner}/{repo}/pulls/7/comments?per_page=100"], "/repo"],
      ["gh", [...PULL_DETAIL_SURFACE.diff.args, "7"], "/repo"],
    ]);
  });

  it("narrows the PR: state, people, labels, checks failing first, comments with review summaries", async () => {
    const adapter = createPullDetailAdapter({ root: "/repo", exec: fakeGh({}).exec, env: {}, now: () => Date.parse("2026-12-01T12:00:00Z") });
    const view = await adapter.view(7);
    if (!("number" in view)) throw new Error(view.problem);
    expect(view).toMatchObject({
      status: "open",
      state: "failing",
      author: { login: "mergify", bot: true },
      review: "changes-requested",
      mergeable: "mergeable",
      mergeState: "blocked",
      labels: [{ name: "bug", color: "d73a4a", description: null }],
      assignees: [{ login: "felipe", bot: false }],
      closes: [7],
      problems: { timeline: null, threads: null },
      readAt: "2026-12-01T12:00:00.000Z",
    });
    expect(view.reviewers).toEqual([
      { login: "rene", bot: false, verdict: "changes-requested", requested: false, at: "2026-12-01T10:30:00Z" },
      { login: "rosa", bot: false, verdict: null, requested: true, at: null },
    ]);
    expect(view.checks.map((check) => [check.name, check.result, check.startedAt])).toEqual([
      ["buildkite/x", "fail", null],
      ["test", "pass", "2026-12-01T10:00:00Z"],
    ]);
    // The empty review summary is left out; the rest come oldest first.
    expect(view.comments.map((comment) => [comment.id, comment.verdict])).toEqual([
      ["c1", null],
      ["r1", "changes-requested"],
    ]);
    expect(view.commits).toEqual([{ oid: "abcdef1234", headline: "do it", body: "", authors: ["felipe"], at: "2026-12-01T09:00:00Z" }]);
  });

  describe("the parts read by their own call", () => {
    const failed: ExecResult = { status: 1, stdout: "", stderr: "HTTP 403: rate limit\nmore" };
    const answered = (stdout: string): ExecResult => ({ status: 0, stdout, stderr: "" });
    const read = async (answers: Parameters<typeof fakeGh>[0]) => {
      const view = await createPullDetailAdapter({ root: "/repo", exec: fakeGh(answers).exec, env: {} }).view(7);
      if (!("number" in view)) throw new Error(view.problem);
      return view;
    };

    it("leaves only the timeline unread when only its call fails", async () => {
      const view = await read({ timeline: failed });
      expect(view.timeline).toBeNull();
      expect(view.threads).toHaveLength(2);
      expect(view.problems).toEqual({ timeline: "HTTP 403: rate limit", threads: null });
    });

    it("leaves only the threads unread when only the review comments fail", async () => {
      const view = await read({ comments: failed });
      expect(view.timeline).toHaveLength(4);
      expect(view.threads).toBeNull();
      expect(view.problems).toEqual({ timeline: null, threads: "HTTP 403: rate limit" });
    });

    it("keeps the tab when both fail, each with its own reason", async () => {
      const view = await read({ timeline: failed, comments: { status: 4, stdout: "", stderr: "" } });
      expect(view).toMatchObject({ title: "A change", timeline: null, threads: null });
      expect(view.problems).toEqual({ timeline: "HTTP 403: rate limit", threads: "gh api comments exited 4" });
    });

    it("reads an answer that is not a JSON array as unread, though gh exited 0", async () => {
      const view = await read({ timeline: answered("<html>"), comments: answered('{"message":"Not Found"}') });
      expect(view).toMatchObject({ timeline: null, threads: null });
      expect(view.problems).toEqual({
        timeline: "gh api timeline answered something other than a JSON array",
        threads: "gh api comments answered something other than a JSON array",
      });
    });

    it("answers a truly empty part as an empty list with no reason", async () => {
      const view = await read({ timeline: answered("[]"), comments: answered("[[]]") });
      expect(view).toMatchObject({ timeline: [], threads: [], problems: { timeline: null, threads: null } });
    });
  });

  it("answers a problem when gh pr view fails, and asks again next time", async () => {
    const gh = fakeGh({ view: { status: 1, stdout: "", stderr: "no pull requests found" } });
    const adapter = createPullDetailAdapter({ root: "/repo", exec: gh.exec, env: {} });
    expect(await adapter.view(9)).toEqual({ problem: "no pull requests found" });
    await adapter.view(9);
    expect(gh.calls.filter((call) => call.args[1] === "view")).toHaveLength(2);
  });

  it("reads one number once within its ttl, however many ask", async () => {
    const gh = fakeGh({});
    let now = 0;
    const adapter = createPullDetailAdapter({ root: "/repo", exec: gh.exec, env: {}, now: () => now, ttlMs: 1000 });
    await Promise.all([adapter.view(7), adapter.view(7)]);
    now = 500;
    await adapter.view(7);
    expect(gh.calls.filter((call) => call.args[1] === "view")).toHaveLength(1);
    now = 1500;
    await adapter.view(7);
    expect(gh.calls.filter((call) => call.args[1] === "view")).toHaveLength(2);
  });

  it("cuts a huge patch at the last file that fits whole, and says so", async () => {
    const first = "diff --git a/a b/a\n+" + "x".repeat(1000) + "\n";
    const big = first + "diff --git a/b b/b\n+" + "y".repeat(4 * 1024 * 1024) + "\n";
    const adapter = createPullDetailAdapter({ root: "/repo", exec: fakeGh({ diff: { status: 0, stdout: big, stderr: "" } }).exec, env: {} });
    const diff = await adapter.diff(7);
    expect(diff).toEqual({ number: 7, diff: first, truncated: true });
  });

  it("answers a patch too big for the executor, or with no whole file under the cut, as truncated and empty", async () => {
    const overflow = createPullDetailAdapter({ root: "/repo", exec: fakeGh({ diff: { status: null, stdout: "", stderr: "stdout maxBuffer length exceeded" } }).exec, env: {} });
    expect(await overflow.diff(7)).toEqual({ number: 7, diff: "", truncated: true });
    const one = "diff --git a/a b/a\n+" + "x".repeat(4 * 1024 * 1024) + "\n";
    const single = createPullDetailAdapter({ root: "/repo", exec: fakeGh({ diff: { status: 0, stdout: one, stderr: "" } }).exec, env: {} });
    expect(await single.diff(7)).toEqual({ number: 7, diff: "", truncated: true });
  });

  it("shares a read in flight, stamps it when it lands, and keeps no failed diff", async () => {
    let release: (() => void) | null = null;
    let diffs = 0;
    const exec = async (invocation: Invocation): Promise<ExecResult> => {
      if (invocation.args[1] !== "diff") return { status: 0, stdout: JSON.stringify(VIEW), stderr: "" };
      diffs++;
      await new Promise<void>((resolve) => (release = resolve));
      return { status: 1, stdout: "", stderr: "boom" };
    };
    const adapter = createPullDetailAdapter({ root: "/repo", exec, env: {} });
    const both = Promise.all([adapter.diff(7), adapter.diff(7)]);
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    expect(await both).toEqual([{ problem: "boom" }, { problem: "boom" }]);
    expect(diffs).toBe(1);
    release = null;
    const again = adapter.diff(7);
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    await again;
    expect(diffs).toBe(2);
  });
});

describe("the narrowers", () => {
  it("drops the timeline's noise and words each kept event", () => {
    const events = timelineOf(TIMELINE);
    expect(events.map((event) => [event.kind, event.actor?.login ?? null, event.text, event.ref, event.verdict, event.label?.name ?? null])).toEqual([
      ["committed", "Felipe", "do it", "abcdef1", null, null],
      ["reviewed", "rene", "Please fix", null, "changes-requested", null],
      ["labeled", "mergify[bot]", null, null, null, "queued"],
      ["review-dismissed", "felipe", null, null, null, null],
    ]);
  });

  it("groups review comments into threads and marks the outdated", () => {
    const threads = threadsOf(COMMENTS);
    expect(threads.map((thread) => [thread.id, thread.path, thread.line, thread.side, thread.outdated, thread.comments.map((comment) => comment.body)])).toEqual([
      ["3", "b.ts", 9, "left", true, ["old"]],
      ["1", "a.ts", 4, "right", false, ["here", "done"]],
    ]);
  });

  it("reads both check shapes and ignores what is not one", () => {
    expect(checkOf({ __typename: "CheckRun", name: "x", status: "IN_PROGRESS", conclusion: "" })?.result).toBe("pending");
    expect(checkOf({ __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "SKIPPED" })?.result).toBe("skipped");
    expect(checkOf({ __typename: "StatusContext", context: "y", state: "PENDING" })?.result).toBe("pending");
    expect(checkOf({ __typename: "StatusContext", context: "y", state: "SUCCESS" })?.result).toBe("pass");
    expect(checkOf({})).toBeNull();
    expect(checkOf("nope")).toBeNull();
  });

  it("names a team request by its slug", () => {
    expect(reviewersOf([], [{ slug: "core", name: "Core" }])).toEqual([{ login: "core", bot: false, verdict: null, requested: true, at: null }]);
  });
});
