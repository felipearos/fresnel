// @vitest-environment node
/**
 * The reviewer's intake gate (loggd#3618), over an in-memory `gh`: which pull
 * requests it skips, the settle window and the day's cap, one head to one
 * session, a session that ended without a draft, and the post itself —
 * observe mode writes nothing to GitHub, comment mode posts one COMMENT
 * review and never a finding twice.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { REVIEWER_DEFAULTS, type ReviewerRules } from "../loop/project-config";
import { scratchDir } from "../test-support/test-scratch";
import { commentBody } from "./findings";
import {
  caseText,
  DISABLED_WHY,
  parseCase,
  poll,
  skipReason,
  type Gh,
  type ListedPull,
  type PollDeps,
} from "./gate";
import { readStore, recordDraft, withStore, type Draft, type Finding } from "./store";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const T0 = new Date("2026-12-08T12:00:00Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

const rules = (over: Partial<ReviewerRules> = {}): ReviewerRules => ({
  ...REVIEWER_DEFAULTS,
  skipAuthors: [...REVIEWER_DEFAULTS.skipAuthors],
  skipBranchPrefixes: [...REVIEWER_DEFAULTS.skipBranchPrefixes],
  ...over,
});

const pull = (over: Partial<ListedPull> = {}): ListedPull => ({
  number: 7,
  title: "Sync: retry with the same idempotency key",
  author: { login: "alice" },
  headRefOid: SHA,
  headRefName: "fix/sync-retry",
  baseRefName: "main",
  isDraft: false,
  files: [{ path: "src/sync/queue.ts" }],
  ...over,
});

const PATCH = "@@ -40,2 +40,3 @@\n a\n+b\n c";

/** A `gh` that answers from a table and records every call. */
function fakeGh(state: { pulls: ListedPull[]; comments?: object[]; failPost?: boolean }) {
  const calls: { args: string[]; input?: string }[] = [];
  const gh: Gh = async (args, input) => {
    calls.push({ args, input });
    if (args[0] === "pr" && args[1] === "list") return JSON.stringify(state.pulls);
    if (args[0] === "api" && args.includes("-X")) {
      if (state.failPost) throw new Error("gh api failed: HTTP 422");
      return JSON.stringify({ id: 991 });
    }
    const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
    if (path.endsWith("/files")) return `${JSON.stringify({ filename: "src/sync/queue.ts", patch: PATCH })}\n`;
    if (path.endsWith("/comments")) return (state.comments ?? []).map((comment) => JSON.stringify(comment)).join("\n");
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls };
}

function harness(over: { rules?: Partial<ReviewerRules>; pulls?: ListedPull[]; comments?: object[]; failPost?: boolean } = {}) {
  const storePath = join(scratchDir("reviewer-gate-"), "ralph", "reviewer-pulls.json");
  const state = { pulls: over.pulls ?? [pull()], comments: over.comments, failPost: over.failPost };
  const { gh, calls } = fakeGh(state);
  const lines: string[] = [];
  let now = T0;
  const deps = (): PollDeps => ({
    rules: rules(over.rules),
    repo: "example-org/acme-app",
    storePath,
    now: () => now,
    holder: { run: "rev-run-1", loop: "rev", pid: process.pid, host: "box" },
    gh,
    log: (line) => lines.push(line),
  });
  return {
    state, calls, lines, storePath,
    setNow: (date: Date) => { now = date; },
    poll: () => poll(deps()),
    record: (number = 7) => readStore(storePath).pulls[String(number)],
  };
}

const finding = (over: Partial<Finding> = {}): Finding => ({
  severity: "P2",
  path: "src/sync/queue.ts",
  line: 41,
  title: "Retry builds a new idempotency key",
  body: "The second attempt is a new payment.",
  reviewers: ["claude", "opencode"],
  ...over,
});

const draftOf = (findings: Finding[], head = SHA): Draft => ({
  head,
  at: T0.toISOString(),
  source: "session",
  findings,
  runs: [
    { name: "claude", runner: "claude", model: "claude-opus-5-5", axes: ["correctness"], ok: true, why: null, findings: findings.length },
    { name: "opencode", runner: "opencode", model: "opencode-go/deepseek-v4.1-flash", axes: ["correctness"], ok: true, why: null, findings: findings.length },
  ],
});

/** Take the gate through a handover and hand back a final draft, as a session does. */
async function reviewed(h: ReturnType<typeof harness>, findings: Finding[], mode: "observe" | "comment" = "observe"): Promise<void> {
  await h.poll();
  h.setNow(at(6));
  const verdict = await h.poll();
  expect(verdict.work).toBe(true);
  await withStore(h.storePath, (store) => {
    recordDraft(store, "7", draftOf(findings), mode, at(7));
    delete store.leases["7"];
  });
  h.setNow(at(8));
}

describe("the case line", () => {
  it("round-trips the pull request and the full head", () => {
    expect(parseCase(caseText({ number: 12, head: SHA, title: "A\nmulti-line   title" }))).toEqual({ number: 12, head: SHA });
    expect(parseCase("reviewer pr #12 @ abc — short sha")).toBeNull();
  });
});

describe("skips", () => {
  it.each([
    ["a draft", pull({ isDraft: true })],
    ["opened by renovate[bot]", pull({ author: { login: "renovate[bot]" } })],
    ["a renovate branch", pull({ headRefName: "renovate/vitest-4.x" })],
    ["an empty diff", pull({ files: [] })],
    ["a docs-only diff", pull({ files: [{ path: "docs/setup.md" }, { path: "README.md" }, { path: "journal/2026-12-08.md" }] })],
  ])("skips %s", (why, listed) => {
    expect(skipReason(listed, rules())).toBe(why);
  });

  it("reviews a diff with any code in it, and a file list at the cap that may be cut short", () => {
    expect(skipReason(pull({ files: [{ path: "docs/setup.md" }, { path: "src/a.ts" }] }), rules())).toBeNull();
    const capped = Array.from({ length: 100 }, (_, index) => ({ path: `docs/${index}.md` }));
    expect(skipReason(pull({ files: capped }), rules())).toBeNull();
  });
});

describe("handover", () => {
  it("does nothing at all when disabled", async () => {
    const h = harness({ rules: { enabled: false } });
    expect(await h.poll()).toEqual({ work: false, why: DISABLED_WHY });
    expect(h.calls).toEqual([]);
  });

  it("waits for a new head to settle, then hands it over once, with its case line", async () => {
    const h = harness();
    const first = await h.poll();
    expect(first.work).toBe(false);
    expect(first.why).toMatch(/#7 is settling/);
    h.setNow(at(6));
    expect(await h.poll()).toEqual({ work: true, why: caseText({ number: 7, head: SHA, title: pull().title }) });
    expect(h.record()).toMatchObject({ state: "reviewing", attempts: 1 });
  });

  it("starts the settle window again on a push", async () => {
    const h = harness();
    await h.poll();
    h.setNow(at(4));
    h.state.pulls = [pull({ headRefOid: SHA2 })];
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(false);
    h.setNow(at(9));
    expect((await h.poll()).why).toContain(SHA2);
  });

  it("never hands over a skipped pull request", async () => {
    const h = harness({ pulls: [pull({ isDraft: true })] });
    await h.poll();
    h.setNow(at(60));
    expect((await h.poll()).work).toBe(false);
    expect(h.record()).toMatchObject({ state: "skipped", skipped: "a draft" });
  });

  it("stops at the day's cap", async () => {
    const h = harness({ rules: { maxPerDay: 1 }, pulls: [pull(), pull({ number: 8, headRefOid: SHA2 })] });
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(true);
    expect((await h.poll()).why).toMatch(/day's cap of 1/);
  });

  it("takes a head back from a session that ended without a draft, and gives up after the attempts", async () => {
    const h = harness();
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(true);
    // The session ended; the gate runs again with the same run's lease.
    expect((await h.poll()).work).toBe(true);
    expect(h.record()).toMatchObject({ state: "reviewing", attempts: 2 });
    expect((await h.poll()).work).toBe(false);
    expect(h.record()!.state).toBe("failed");
  });

  it("forgets a pull request once it is closed", async () => {
    const h = harness();
    await h.poll();
    h.state.pulls = [];
    await h.poll();
    expect(h.record()).toBeUndefined();
  });

  it("answers 'nothing to do' when GitHub cannot be listed, rather than throwing", async () => {
    const h = harness();
    const verdict = await poll({
      rules: rules(), repo: "example-org/acme-app", storePath: h.storePath, now: () => T0,
      holder: { run: "r", loop: "l" }, gh: async () => { throw new Error("gh: HTTP 502"); },
    });
    expect(verdict).toEqual({ work: false, why: "could not list open pull requests: gh: HTTP 502" });
  });
});

describe("publishing", () => {
  it("observe mode reads the pull request, says what it would post, and writes nothing to GitHub", async () => {
    const h = harness();
    await reviewed(h, [finding(), finding({ line: 200, title: "Logs the token" })]);
    await h.poll();
    expect(h.calls.some((call) => call.args.includes("-X"))).toBe(false);
    expect(h.record()).toMatchObject({ state: "observed", postedKeys: [] });
    expect(h.lines).toContain(`#7 @ ${SHA.slice(0, 7)}: observe mode — would post 1 inline, 1 outside the diff`);
  });

  it("comment mode posts one COMMENT review on the head, inline where the diff allows, signed by the reviewers", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding(), finding({ line: 200, title: "Logs the token" })], "comment");
    await h.poll();
    const post = h.calls.find((call) => call.args.includes("-X"))!;
    expect(post.args).toEqual(["api", "-X", "POST", "repos/example-org/acme-app/pulls/7/reviews", "--input", "-"]);
    const review = JSON.parse(post.input!);
    expect(review).toMatchObject({ commit_id: SHA, event: "COMMENT" });
    expect(review.comments).toHaveLength(1);
    expect(review.comments[0]).toMatchObject({ path: "src/sync/queue.ts", line: 41, side: "RIGHT" });
    expect(review.comments[0].body).toContain("![P2 Badge](https://img.shields.io/badge/P2-orange?style=flat) **Retry builds a new idempotency key**");
    expect(review.comments[0].body).toContain("reviewers agree");
    expect(review.body).toContain("Logs the token");
    expect(h.record()).toMatchObject({ state: "posted", posted: { reviewId: 991, inline: 1, outside: 1 } });
    expect(h.record()!.postedKeys).toHaveLength(2);
  });

  it("never posts a finding already on the pull request", async () => {
    const panel = [{ name: "claude", model: "claude-opus-5-5" }];
    const h = harness({
      rules: { mode: "comment" },
      comments: [{ path: "src/sync/queue.ts", line: 41, original_line: 41, body: commentBody(finding(), panel) }],
    });
    await reviewed(h, [finding()], "comment");
    await h.poll();
    expect(h.calls.some((call) => call.args.includes("-X"))).toBe(false);
    expect(h.record()!.state).toBe("posted");
    // The comment on the pull request is the record; nothing new was posted.
    expect(h.lines.at(-1)).toMatch(/nothing new to post \(1 finding, 0 inline, 0 outside the diff, 1 already posted\)/);
  });

  it("keeps a draft whose post failed for the next poll, and never lets it block a handover", async () => {
    const h = harness({ rules: { mode: "comment" }, failPost: true });
    await reviewed(h, [finding()], "comment");
    expect((await h.poll()).work).toBe(false);
    expect(h.record()).toMatchObject({ state: "drafted", postFailures: 1 });
    expect(h.lines.at(-1)).toMatch(/could not publish the review of #7: gh api failed: HTTP 422/);
  });
});
