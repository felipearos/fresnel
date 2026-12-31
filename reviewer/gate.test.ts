// @vitest-environment node
/**
 * The reviewer's intake gate (loggd#3618), over an in-memory `gh`: which pull
 * requests it skips, the settle window and the day's cap, one head to one
 * session, a session that ended without a draft, and the post itself —
 * observe mode writes nothing to GitHub or the tracker, comment mode posts
 * one body-only COMMENT review (no thread for a merge to wait on), files a
 * fresh P1, or a P2 two reviewers agree on, as one ticket (#1424), and never a
 * finding twice (#347). The gate CLI
 * suite runs the real gate once against a fake `gh` and reads its outcome
 * file (#317).
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ReviewerRules } from "../loop/project-config";
import { REVIEWER_RULE_DEFAULTS } from "../loop/reviewer-rules";
import { scratchDir } from "../test-support/test-scratch";
import { subprocessSuite } from "../test-support/test-timeouts";
import { createFakeTracker, type FakeTracker } from "../tracker/fake";
import { badgeOf, findingKey, markerFor } from "./findings";
import {
  answerOf,
  caseText,
  DISABLED_WHY,
  LIST_LIMIT,
  parseCase,
  poll,
  sightingOf,
  skipReason,
  type Gh,
  type ListedPull,
  type PollDeps,
} from "./gate";
import { readStore, recordDraft, recordHandover, recordSighting, withStore, type Draft, type Finding } from "./store";

subprocessSuite("runs reviewer/gate.ts through bun, git and a fake gh");

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const T0 = new Date("2026-12-08T12:00:00Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

const rules = (over: Partial<ReviewerRules> = {}): ReviewerRules => ({
  ...REVIEWER_RULE_DEFAULTS,
  skipAuthors: [...REVIEWER_RULE_DEFAULTS.skipAuthors],
  skipBranchPrefixes: [...REVIEWER_RULE_DEFAULTS.skipBranchPrefixes],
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

interface GhState {
  pulls: ListedPull[];
  comments?: object[];
  /** The bodies of the reviews on the pull request; a POST adds its own. */
  reviews: string[];
  failPost?: boolean;
  /** What `gh pr view` answers; unset, the gate must not ask. */
  view?: object | Error;
  /** Runs while a POST is in flight, for what another gate does meanwhile. */
  onPost?: () => Promise<void>;
}

/** A `gh` that answers from a table and records every call. It knows no `/files`: the gate must not need them. */
function fakeGh(state: GhState) {
  const calls: { args: string[]; input?: string }[] = [];
  const gh: Gh = async (args, input) => {
    calls.push({ args, input });
    if (args[0] === "pr" && args[1] === "list") return JSON.stringify(state.pulls);
    if (args[0] === "pr" && args[1] === "view" && state.view !== undefined) {
      if (state.view instanceof Error) throw state.view;
      return JSON.stringify(state.view);
    }
    if (args[0] === "api" && args.includes("-X")) {
      if (state.failPost) throw new Error("gh api failed: HTTP 422");
      await state.onPost?.();
      state.reviews.push((JSON.parse(input ?? "{}") as { body?: string }).body ?? "");
      return JSON.stringify({ id: 991 });
    }
    const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
    if (path.endsWith("/comments")) return (state.comments ?? []).map((comment) => JSON.stringify(comment)).join("\n");
    if (path.endsWith("/reviews")) return state.reviews.map((body) => JSON.stringify({ body })).join("\n");
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls };
}

function harness(
  over: {
    rules?: Partial<ReviewerRules>;
    pulls?: ListedPull[];
    comments?: object[];
    failPost?: boolean;
    tracker?: FakeTracker | null;
    repoLabels?: string[];
  } = {},
) {
  const storePath = join(scratchDir("reviewer-gate-"), "ralph", "reviewer-pulls.json");
  const state: GhState = { pulls: over.pulls ?? [pull()], comments: over.comments, reviews: [], failPost: over.failPost };
  const { gh, calls } = fakeGh(state);
  const tracker = over.tracker === undefined ? createFakeTracker() : over.tracker;
  const lines: string[] = [];
  let now = T0;
  const deps = (): PollDeps => ({
    rules: rules(over.rules),
    repo: "example-org/acme-app",
    storePath,
    now: () => now,
    holder: { run: "rev-run-1", loop: "rev", pid: process.pid, host: "box" },
    gh,
    filing: tracker === null ? { tracker: null, why: "the tracker is not connected" } : { tracker, repoLabels: over.repoLabels },
    log: (line) => lines.push(line),
  });
  return {
    state, calls, lines, storePath, tracker,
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

/** Hand the same head's draft back again, as a session that reviewed it twice would. */
async function redrafted(h: ReturnType<typeof harness>, findings: Finding[], mode: "observe" | "comment" = "comment"): Promise<void> {
  await withStore(h.storePath, (store) => {
    store.pulls["7"]!.state = "reviewing";
    recordDraft(store, "7", draftOf(findings), mode, at(9));
  });
}

const posts = (h: ReturnType<typeof harness>) => h.calls.filter((call) => call.args.includes("-X"));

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

describe("the poll's answer (#317)", () => {
  const why = caseText({ number: 7, head: SHA, title: "Sync: retry" });

  it("describes work by its pull request and head as intake fields, with no watched pull request", () => {
    const answer = answerOf({ work: true, why, fields: { pr: 7, head: SHA } });
    expect(answer).toEqual({ kind: "work", case: why, fields: { intake: { pr: "7", head: SHA } } });
    expect(answer.kind === "work" && answer.fields).not.toHaveProperty("watchPr");
  });

  it("still hands over work that carries no fields, by its case line alone", () => {
    expect(answerOf({ work: true, why })).toEqual({ kind: "work", case: why });
  });

  it("waits on anything else", () => {
    expect(answerOf({ work: false, why: DISABLED_WHY })).toEqual({ kind: "idle", reason: DISABLED_WHY });
  });
});

/** A pull request that changes these paths. */
const changing = (...paths: string[]): ListedPull => pull({ files: paths.map((path) => ({ path })) });

describe("skips", () => {
  it.each([
    ["a draft", pull({ isDraft: true })],
    ["opened by renovate[bot]", pull({ author: { login: "renovate[bot]" } })],
    ["a renovate branch", pull({ headRefName: "renovate/vitest-4.x" })],
    ["an empty diff", pull({ files: [] })],
    ["a docs-only diff", pull({ files: [{ path: "docs/setup.md" }, { path: "README.md" }, { path: "journal/2026-12-08.md" }] })],
    ["a tests-only diff", changing("src/a.test.ts", "web/b.spec.tsx", "src/__tests__/helpers.ts", "e2e/login.ts")],
    ["a tests-only diff", changing("src/a.test.ts", "docs/testing.md")],
    ["a tests-only diff", changing("src/__snapshots__/a.test.ts.snap", "e2e/fixtures/user.json", "web/e2e/login.ts", "scripts/build.test.ts")],
  ])("skips %s", (why, listed) => {
    expect(skipReason(listed, rules())).toBe(why);
  });

  it("reviews a diff with any code in it, and a file list at the cap that may be cut short", () => {
    expect(skipReason(pull({ files: [{ path: "docs/setup.md" }, { path: "src/a.ts" }] }), rules())).toBeNull();
    const capped = Array.from({ length: 100 }, (_, index) => ({ path: `docs/${index}.md` }));
    expect(skipReason(pull({ files: capped }), rules())).toBeNull();
    const cappedTests = Array.from({ length: 100 }, (_, index) => `src/${index}.test.ts`);
    expect(skipReason(changing(...cappedTests), rules())).toBeNull();
    expect(skipReason(changing(...cappedTests.slice(1)), rules())).toBe("a tests-only diff");
  });

  it.each([
    ["a source file", "src/a.ts"],
    ["a workflow", ".github/workflows/ci.yml"],
    ["a script", "scripts/run-tests.sh"],
    ["the suite's configuration", "vitest.config.ts"],
    ["a name that ends like a test", "src/latest.ts"],
    ["a folder that ends like a test", "src/contest/a.ts"],
    ["a browser suite's configuration", "e2e/playwright.config.ts"],
    ["a browser suite's package", "web/e2e/package.json"],
    ["a script in a test folder", "e2e/seed.sh"],
    ["an action named after the tests", ".github/actions/e2e/index.js"],
    ["a compiler configuration for tests", "tsconfig.test.json"],
    ["an environment file for tests", ".env.test.local"],
    ["an API contract", "api/openapi.spec.yaml"],
  ])("reviews tests beside %s", (_label, path) => {
    expect(skipReason(changing("src/a.test.ts", path), rules())).toBeNull();
    expect(skipReason(changing(path), rules())).toBeNull();
  });

  it("goes by the project's own tests pattern", () => {
    const own = rules({ testsPattern: "^checks/" });
    expect(skipReason(changing("checks/a.ts"), own)).toBe("a tests-only diff");
    expect(skipReason(changing("src/a.test.ts"), own)).toBeNull();
  });

  it("never skips on a pattern that does not compile, and still goes by the other one", () => {
    const brokenTests = rules({ testsPattern: "(" });
    expect(skipReason(changing("src/a.test.ts"), brokenTests)).toBeNull();
    expect(skipReason(changing("docs/setup.md"), brokenTests)).toBe("a docs-only diff");
    const brokenDocs = rules({ docsPattern: "(" });
    expect(skipReason(changing("docs/setup.md"), brokenDocs)).toBeNull();
    expect(skipReason(changing("src/a.test.ts"), brokenDocs)).toBe("a tests-only diff");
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
    expect(await h.poll()).toEqual({
      work: true,
      why: caseText({ number: 7, head: SHA, title: pull().title }),
      fields: { pr: 7, head: SHA },
    });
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
    expect(verdict).toEqual({ work: false, why: "could not list open pull requests: gh: HTTP 502", unread: { source: "GitHub", detail: "gh: HTTP 502" } });
    expect(answerOf(verdict)).toMatchObject({ kind: "idle", unread: { source: "GitHub" } });
  });
});

describe("publishing", () => {
  const three = (): Finding[] => [
    finding({ severity: "P1", line: 12, title: "Charges the card twice", body: "A retried POST is a second payment." }),
    finding(),
    finding({ severity: "P3", path: "src/sync/log.ts", line: null, title: "Logs the token", reviewers: ["opencode"] }),
  ];

  it("observe mode reads the pull request, says what it would post and file, and writes nothing to GitHub or the tracker", async () => {
    const h = harness();
    await reviewed(h, three());
    await h.poll();
    expect(posts(h)).toEqual([]);
    expect(h.tracker!.issues.size).toBe(0);
    expect(h.tracker!.writes).toEqual([]);
    expect(h.calls.some((call) => call.args.some((arg) => arg.endsWith("/files")))).toBe(false);
    expect(h.record()).toMatchObject({ state: "observed", postedKeys: [] });
    expect(h.lines).toContain(`#7 @ ${SHA.slice(0, 7)}: observe mode — would post one review of 3 findings and file 2 tickets`);
  });

  it("observe mode never even searches the tracker", async () => {
    const h = harness();
    h.tracker!.failNext("findByBodyMarker", new Error("observe must not search"));
    h.tracker!.failNext("ensureLabels", new Error("observe must not label"));
    h.tracker!.failNext("create", new Error("observe must not file"));
    await reviewed(h, three());
    await h.poll();
    expect(h.record()!.state).toBe("observed");
  });

  it("comment mode posts one body-only COMMENT review listing every finding, and files the P1 and the agreed P2 as one needs-triage ticket each", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, three(), "comment");
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    const post = posts(h)[0]!;
    expect(post.args).toEqual(["api", "-X", "POST", "repos/example-org/acme-app/pulls/7/reviews", "--input", "-"]);
    const review = JSON.parse(post.input!);
    expect(review).toMatchObject({ commit_id: SHA, event: "COMMENT" });
    // No inline comment, so no review thread a merge rule could wait on.
    expect(review.comments ?? []).toEqual([]);
    expect(review.body).toContain("non-blocking");
    expect(review.body).toContain("`src/sync/queue.ts:12`");
    expect(review.body).toContain("`src/sync/queue.ts:41`");
    expect(review.body).toContain("`src/sync/log.ts`");
    expect(review.body).toContain(`${badgeOf("P2")} **Retry builds a new idempotency key**`);
    expect(review.body).toContain("reviewers agree");
    for (const entry of three()) expect(review.body).toContain(markerFor(findingKey(entry)));

    const tickets = [...h.tracker!.issues.values()];
    expect(tickets).toHaveLength(2);
    const [ticket, agreed] = tickets;
    expect(ticket!.labels).toEqual(["needs-triage"]);
    expect(ticket!.title).toBe("reviewer P1 on PR #7: Charges the card twice");
    expect(ticket!.body).toContain("https://github.com/example-org/acme-app/pull/7");
    expect(ticket!.body).toContain(SHA);
    expect(ticket!.body).toContain(`ralphreviewerexampleorgacmeapppr7k${findingKey(three()[0]!)}end`);
    expect(agreed!.labels).toEqual(["needs-triage"]);
    expect(agreed!.title).toBe("reviewer P2 on PR #7: Retry builds a new idempotency key");
    expect(review.body).toContain(`\`src/sync/queue.ts:12\` · follow-up ticket ${h.tracker!.ref(ticket!.number)}`);
    expect(review.body).toContain(`\`src/sync/queue.ts:41\` · follow-up ticket ${h.tracker!.ref(agreed!.number)}`);

    expect(h.record()).toMatchObject({ state: "posted", posted: { reviewId: 991, inline: 0, outside: 3 } });
    expect(h.record()!.postedKeys).toHaveLength(3);
    expect(h.lines.at(-1)).toMatch(/posted review 991 — 3 findings; tickets #\d+, #\d+ \(2 filed, 0 adopted\)$/);
  });

  it("files no second ticket and posts nothing new when the same head is drafted again", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, three(), "comment");
    await h.poll();
    // Forget the record's keys: only our summary review on the pull request says what was posted.
    await withStore(h.storePath, (store) => { store.pulls["7"]!.postedKeys = []; });
    await redrafted(h, three());
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(h.tracker!.issues.size).toBe(2);
    expect(h.lines.at(-1)).toMatch(/nothing new to post \(3 findings, 3 already posted\)/);
  });

  it("files no second ticket and posts nothing when a second draft of the head rewords a posted P1 near its old line", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding({ severity: "P1", path: "src/q.ts", line: 42, title: "Retry drops the idempotency key" })], "comment");
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(h.tracker!.issues.size).toBe(1);
    // Forget the record's keys: only the summary on the pull request remembers it.
    await withStore(h.storePath, (store) => { store.pulls["7"]!.postedKeys = []; });
    await redrafted(h, [finding({ severity: "P1", path: "src/q.ts", line: 43, title: "Idempotency key dropped on retry" })]);
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(h.tracker!.issues.size).toBe(1);
    expect(h.lines.at(-1)).toMatch(/nothing new to post \(1 finding, 1 already posted\)/);
  });

  it("files one ticket for two P1s of one key in one draft, and counts one", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [
      finding({ severity: "P1", line: 12, title: "Charges the card twice" }),
      finding({ severity: "P1", line: 300, title: "Charges the card twice" }),
    ], "comment");
    await h.poll();
    expect(h.tracker!.issues.size).toBe(1);
    expect(h.tracker!.writes.filter((write) => write.startsWith("create"))).toHaveLength(1);
    expect(h.record()!.state).toBe("posted");
    expect(h.lines.at(-1)).toMatch(/2 findings; tickets #\d+ \(1 filed, 0 adopted\)$/);
  });

  it.each([
    ["observe", "would post one review of 2 findings and file 1 ticket"],
    ["comment", "2 findings; 1 ticket not filed: the tracker is not connected"],
  ] as const)("counts tickets, not findings, when %s mode files none", async (mode, said) => {
    const h = harness({ rules: { mode }, tracker: null });
    await reviewed(h, [finding(), finding({ line: 300 })], mode);
    await h.poll();
    expect(h.lines.at(-1)!.endsWith(said)).toBe(true);
    if (mode === "comment") {
      expect(JSON.parse(posts(h)[0]!.input!).body).toContain("\n1 finding was not filed as a ticket: the tracker is not connected.\n");
    }
  });

  it("labels the ticket with the reviewed repository, in a project with several (#922)", async () => {
    const h = harness({ rules: { mode: "comment" }, repoLabels: ["repo:web"] });
    await reviewed(h, three(), "comment");
    await h.poll();
    expect([...h.tracker!.issues.values()].map((issue) => issue.labels)).toEqual([["needs-triage", "repo:web"], ["needs-triage", "repo:web"]]);
  });

  it("adopts the tickets a failed post already filed, rather than filing them twice", async () => {
    const h = harness({ rules: { mode: "comment" }, failPost: true });
    await reviewed(h, three(), "comment");
    await h.poll();
    expect(h.tracker!.issues.size).toBe(2);
    expect(h.record()!.state).toBe("drafted");
    h.state.failPost = false;
    await h.poll();
    expect(h.tracker!.issues.size).toBe(2);
    expect(h.record()!.state).toBe("posted");
    expect(h.lines.at(-1)).toMatch(/\(0 filed, 2 adopted\)/);
  });

  it.each<[string, Partial<Finding>]>([
    ["a P2 from one reviewer", { reviewers: ["claude"] }],
    ["a P3 from two reviewers", { severity: "P3" }],
    ["a P1 from opencode alone", { severity: "P1", reviewers: ["opencode"] }],
  ])("lists %s in the review, and files nothing", async (_, over) => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding(over)], "comment");
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    const { body } = JSON.parse(posts(h)[0]!.input!);
    expect(body).toContain(markerFor(findingKey(finding())));
    expect(body).not.toContain("ticket");
    expect(h.tracker!.writes).toEqual([]);
    expect(h.lines.at(-1)).toMatch(/posted review 991 — 1 finding$/);
  });

  it.each<[string, Partial<Finding>, string, string]>([
    ["a P2 from two reviewers", {}, "P2", "Found by claude (`claude-opus-5-5`) · opencode (`opencode-go/deepseek-v4.1-flash`)."],
    ["a P1 from claude alone", { severity: "P1", reviewers: ["claude"] }, "P1", "Found by claude (`claude-opus-5-5`)."],
    ["a P1 whose reviewer has no run in the draft", { severity: "P1", reviewers: ["gone"] }, "P1", "Found by gone."],
  ])("files %s as one needs-triage ticket that names its severity and reviewers", async (_, over, severity, foundBy) => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding(over)], "comment");
    await h.poll();
    const tickets = [...h.tracker!.issues.values()];
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.labels).toEqual(["needs-triage"]);
    expect(tickets[0]!.title).toBe(`reviewer ${severity} on PR #7: Retry builds a new idempotency key`);
    expect(tickets[0]!.body).toContain(`found a ${severity} on https://github.com/example-org/acme-app/pull/7`);
    expect(tickets[0]!.body).toContain(foundBy);
    expect(JSON.parse(posts(h)[0]!.input!).body).toContain(`follow-up ticket ${h.tracker!.ref(tickets[0]!.number)}`);
  });

  it("files no second ticket for an agreed P2 drafted again", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    await h.poll();
    expect(h.tracker!.issues.size).toBe(1);
    await redrafted(h, [finding()]);
    await h.poll();
    expect(h.tracker!.issues.size).toBe(1);
    expect(posts(h)).toHaveLength(1);
  });

  it.each<[string, Partial<Finding>, Partial<Finding>]>([
    ["a P1 from opencode alone that claude confirms", { severity: "P1", reviewers: ["opencode"] }, { severity: "P1" }],
    ["a P2 from one reviewer that both report, reworded", { reviewers: ["claude"] }, { line: 42, title: "Idempotency key is new on every retry" }],
  ])("files %s in a second review, once, though it was posted already", async (_, first, later) => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding(first)], "comment");
    await h.poll();
    expect(h.tracker!.issues.size).toBe(0);
    await redrafted(h, [finding(later)]);
    await h.poll();
    expect(h.tracker!.issues.size).toBe(1);
    expect(posts(h)).toHaveLength(2);
    expect(JSON.parse(posts(h)[1]!.input!).body).toContain("follow-up ticket");
    // The second review names the ticket, so a third repeats neither.
    await redrafted(h, [finding(first), finding(later)]);
    await h.poll();
    expect(h.tracker!.issues.size).toBe(1);
    expect(posts(h)).toHaveLength(2);
  });

  it("does not repeat a posted finding in a second review while there is no tracker to file it in", async () => {
    const h = harness({ rules: { mode: "comment" }, tracker: null });
    await reviewed(h, [finding()], "comment");
    await h.poll();
    await redrafted(h, [finding()]);
    await h.poll();
    expect(posts(h)).toHaveLength(1);
  });

  it("still posts the review with no tracker, and says how many findings were not filed and why", async () => {
    const h = harness({ rules: { mode: "comment" }, tracker: null });
    await reviewed(h, three(), "comment");
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(JSON.parse(posts(h)[0]!.input!).body).toContain("\n2 findings were not filed as tickets: the tracker is not connected.\n");
    expect(h.record()!.state).toBe("posted");
    expect(h.lines.at(-1)).toMatch(/; 2 tickets not filed: the tracker is not connected$/);
  });

  it("posts no review when the ticket cannot be filed, and keeps the draft for the next poll", async () => {
    const h = harness({ rules: { mode: "comment" } });
    h.tracker!.failNext("create", new Error("tracker: HTTP 502"));
    await reviewed(h, three(), "comment");
    expect((await h.poll()).work).toBe(false);
    expect(posts(h)).toEqual([]);
    expect(h.record()).toMatchObject({ state: "drafted", postFailures: 1 });
    expect(h.lines.at(-1)).toMatch(/could not publish the review of #7: tracker: HTTP 502/);
  });

  it("never posts a finding already on the pull request as a legacy inline comment", async () => {
    const legacy = `${badgeOf("P2")} **Retry builds a new idempotency key**\n\nbody\n${markerFor(findingKey(finding()))}`;
    const h = harness({
      rules: { mode: "comment" },
      comments: [{ path: "src/sync/queue.ts", line: 41, original_line: 41, body: legacy }],
    });
    await reviewed(h, [finding()], "comment");
    await h.poll();
    expect(posts(h)).toEqual([]);
    expect(h.record()!.state).toBe("posted");
    expect(h.lines.at(-1)).toMatch(/nothing new to post \(1 finding, 1 already posted\)/);
  });

  it("keeps a draft whose post failed for the next poll, and never lets it block a handover", async () => {
    const h = harness({ rules: { mode: "comment" }, failPost: true });
    await reviewed(h, [finding()], "comment");
    expect((await h.poll()).work).toBe(false);
    expect(h.record()).toMatchObject({ state: "drafted", postFailures: 1 });
    expect(h.lines.at(-1)).toMatch(/could not publish the review of #7: gh api failed: HTTP 422/);
  });
});

describe("one review per pull request (#1423)", () => {
  const NONE_DUE = { work: false, why: "no pull request head is waiting for a review (1 open)" };
  const push = (h: ReturnType<typeof harness>): void => { h.state.pulls = [pull({ headRefOid: SHA2 })]; };

  it.each([["observe", "observed"], ["comment", "posted"]] as const)("never hands over a new head once a review is published, in %s mode", async (mode, state) => {
    const h = harness({ rules: { mode } });
    await reviewed(h, [finding()], mode);
    await h.poll();
    push(h);
    h.setNow(at(10));
    expect(await h.poll()).toEqual(NONE_DUE);
    h.setNow(at(600));
    expect(await h.poll()).toEqual(NONE_DUE);
    expect(h.record()).toMatchObject({ state, head: SHA, posted: { head: SHA } });
  });

  it("hands over the new head after a draft that was dropped unpublished", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    push(h);
    expect((await h.poll()).why).toMatch(/#7 is settling/);
    expect(posts(h)).toEqual([]);
    h.setNow(at(14));
    expect(await h.poll()).toMatchObject({ work: true, fields: { pr: 7, head: SHA2 } });
  });

  it("hands over the new head after one that failed", async () => {
    const h = harness();
    await h.poll();
    h.setNow(at(6));
    for (let session = 0; session < 3; session++) await h.poll();
    expect(h.record()!.state).toBe("failed");
    push(h);
    await h.poll();
    h.setNow(at(12));
    expect(await h.poll()).toMatchObject({ work: true, fields: { pr: 7, head: SHA2 } });
  });

  it("reads an older store's reset record as reviewed, and hands nothing over", async () => {
    const h = harness({ pulls: [pull({ headRefOid: SHA2 })] });
    const record = {
      number: 7, title: "Sync", author: "alice", base: "main", head: SHA2, headSeenAt: T0.toISOString(), state: "seen", skipped: null,
      attempts: 0, postFailures: 0, draft: null, mode: null, posted: null, postedKeys: ["k1"], updatedAt: T0.toISOString(),
    };
    await withStore(h.storePath, () => undefined);
    writeFileSync(h.storePath, JSON.stringify({ version: 1, pulls: { "7": record }, leases: {}, days: {} }));
    h.setNow(at(60));
    expect(await h.poll()).toEqual(NONE_DUE);
    expect(h.record()).toMatchObject({ state: "posted", postedKeys: ["k1"] });
  });

  it("does not hand over an older store's repeat review again when its session ends with nothing", async () => {
    const h = harness();
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(true);
    await withStore(h.storePath, (store) => { store.pulls["7"]!.postedKeys = ["k1"]; });
    expect(await h.poll()).toEqual(NONE_DUE);
    expect(h.record()!.state).toBe("posted");
  });

  it.each([["seen", false], ["skipped", true]] as const)("counts a review posted while another gate reset the record to a new head: %s", async (_, isDraft) => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    h.state.onPost = async () => {
      await withStore(h.storePath, (store) => { recordSighting(store, sightingOf(pull({ headRefOid: SHA2, title: "Renamed", isDraft }), rules()), at(8)); });
    };
    await h.poll();
    expect(h.record()).toMatchObject({ state: "posted", skipped: null, head: SHA, title: "Renamed", draft: { head: SHA }, posted: { head: SHA, reviewId: 991 } });
    push(h);
    h.setNow(at(60));
    expect(await h.poll()).toEqual(NONE_DUE);
    expect(posts(h)).toHaveLength(1);
  });

  it("leaves a new head another session already has when the post of the old one lands", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    h.state.onPost = async () => {
      await withStore(h.storePath, (store) => {
        recordSighting(store, sightingOf(pull({ headRefOid: SHA2 }), rules()), at(8));
        recordHandover(store, "7", at(8));
      });
    };
    await h.poll();
    expect(h.record()).toMatchObject({ state: "reviewing", head: SHA2, posted: null });
  });
});

describe("a pull request that left the open list (#642)", () => {
  const p1 = (): Finding => finding({ severity: "P1", line: 12, title: "Charges the card twice" });
  const views = (h: ReturnType<typeof harness>) => h.calls.filter((call) => call.args[0] === "pr" && call.args[1] === "view");
  /** Off the open list, and in this state when asked for by number. */
  const leaves = (h: ReturnType<typeof harness>, state: string, head = SHA): void => {
    h.state.pulls = [];
    h.state.view = { ...pull({ headRefOid: head }), state };
  };
  /** A list at the limit that does not carry #7. */
  const fullList = (): ListedPull[] => Array.from({ length: LIST_LIMIT }, (_, index) => pull({ number: 100 + index, isDraft: true }));

  it("publishes the review of the head that merged on the next poll, files its tickets once, then forgets it unread", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [p1(), finding()], "comment");
    leaves(h, "MERGED");
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(JSON.parse(posts(h)[0]!.input!)).toMatchObject({ commit_id: SHA, event: "COMMENT" });
    expect(h.tracker!.issues.size).toBe(2);
    expect(h.record()!.state).toBe("posted");
    const before = h.calls.length;
    await h.poll();
    expect(h.record()).toBeUndefined();
    // The list and nothing else.
    expect(h.calls.length).toBe(before + 1);
    expect(posts(h)).toHaveLength(1);
    expect(h.tracker!.issues.size).toBe(2);
  });

  it("publishes the automatic draft of a session that ended, on the first poll after it", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(true);
    await withStore(h.storePath, (store) => { recordDraft(store, "7", draftOf([finding()]), "comment", at(7), { final: false }); });
    leaves(h, "MERGED");
    expect((await h.poll()).work).toBe(false);
    expect(posts(h)).toHaveLength(1);
  });

  it("keeps the record while another reviewer's session still holds it, and publishes what that session drafts", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await h.poll();
    h.setNow(at(6));
    await h.poll();
    const live = { run: "other", loop: "rev2", pid: process.pid, host: hostname(), expiresAt: at(60).toISOString() };
    await withStore(h.storePath, (store) => { store.leases["7"] = live; });
    leaves(h, "MERGED");
    await h.poll();
    expect(h.record()!.state).toBe("reviewing");
    expect(views(h)).toEqual([]);
    await withStore(h.storePath, (store) => { recordDraft(store, "7", draftOf([finding()]), "comment", at(7)); });
    await h.poll();
    expect(posts(h)).toHaveLength(1);
  });

  it("observe mode records and logs what it would have posted, and writes nothing", async () => {
    const h = harness();
    await reviewed(h, [p1()]);
    leaves(h, "MERGED");
    await h.poll();
    expect(posts(h)).toEqual([]);
    expect(h.tracker!.writes).toEqual([]);
    expect(h.record()!.state).toBe("observed");
    expect(h.lines).toEqual([`#7 @ ${SHA.slice(0, 7)}: observe mode — would post one review of 1 finding and file 1 ticket`]);
  });

  it.each([
    ["closed unmerged", "CLOSED", SHA, "it was closed without merging"],
    ["merged at a newer head", "MERGED", SHA2, `it merged at another head, ${SHA2.slice(0, 7)}`],
  ])("drops the review of one %s, and says why", async (_, state, head, why) => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [p1()], "comment");
    leaves(h, state, head);
    await h.poll();
    expect(posts(h)).toEqual([]);
    expect(h.tracker!.writes).toEqual([]);
    expect(h.record()).toBeUndefined();
    expect(h.lines).toEqual([`#7 @ ${SHA.slice(0, 7)}: dropped its review of 1 finding — ${why}`]);
  });

  it("drops one with no finished review without reading it, and hands nothing over", async () => {
    const h = harness();
    await h.poll();
    h.setNow(at(6));
    expect((await h.poll()).work).toBe(true);
    h.state.pulls = [];
    const before = h.calls.length;
    expect((await h.poll()).work).toBe(false);
    expect(h.record()).toBeUndefined();
    expect(h.calls.length).toBe(before + 1);
  });

  it("keeps the review for the next poll when the state cannot be read, up to the limit on failed posts", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    h.state.pulls = [];
    h.state.view = new Error("gh: HTTP 502");
    await h.poll();
    expect(h.record()).toMatchObject({ state: "drafted", postFailures: 1 });
    expect(h.lines.at(-1)).toBe("could not publish the review of #7: gh: HTTP 502");
    h.state.view = { state: "MERGED" };
    await h.poll();
    expect(h.record()).toMatchObject({ state: "drafted", postFailures: 2 });
    await h.poll();
    expect(h.record()!.state).toBe("failed");
    expect(h.lines.at(-1)).toBe("could not publish the review of #7: gh pr view named no head — giving up on it");
    await h.poll();
    expect(h.record()).toBeUndefined();
    expect(posts(h)).toEqual([]);
  });

  it("keeps a record missing from a full list, but never hands it over", async () => {
    const h = harness();
    await h.poll();
    h.state.pulls = fullList();
    h.setNow(at(6));
    expect(await h.poll()).toEqual({ work: false, why: `no pull request head is waiting for a review (${LIST_LIMIT} open)` });
    expect(h.record()).toMatchObject({ state: "seen", head: SHA });
    expect(views(h)).toEqual([]);
  });

  it("publishes the review of one missing from a full list that is still open at the reviewed head", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    leaves(h, "OPEN");
    h.state.pulls = fullList();
    await h.poll();
    expect(posts(h)).toHaveLength(1);
    expect(h.record()!.state).toBe("posted");
  });

  it("starts over on the new head of one missing from a full list that is still open and moved", async () => {
    const h = harness({ rules: { mode: "comment" } });
    await reviewed(h, [finding()], "comment");
    leaves(h, "OPEN", SHA2);
    h.state.pulls = fullList();
    await h.poll();
    expect(posts(h)).toEqual([]);
    expect(h.record()).toMatchObject({ state: "seen", head: SHA2, draft: null });
    expect(h.lines.at(-1)).toContain(`it moved to ${SHA2.slice(0, 7)}`);
  });
});

describe("the gate CLI (#317)", () => {
  const HOME = join(__dirname, "..");
  const GATE = join(HOME, "reviewer", "gate.ts");
  const BUN = spawnSync("bash", ["-c", "command -v bun"], { encoding: "utf8" }).stdout.trim() || process.execPath;
  const FIXTURE = join(HOME, "fixtures", "loggd", ".ralph");
  const HEAD = "d".repeat(40);
  const TITLE = "Sync: retry with the same idempotency key";

  const dirs: string[] = [];
  afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  const gitIn = (cwd: string, ...args: string[]): void => {
    const out = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
    if (out.status !== 0) throw new Error(`git ${args.join(" ")}: ${out.stderr}`);
  };

  /**
   * A temp git worktree carrying loggd's `.ralph/`, never this checkout's, with
   * a reviewer rostered and no settle window, so the first poll hands over.
   * Its config is pushed to a bare origin, since the gate reads its rules there.
   */
  function project(): string {
    const root = mkdtempSync(join(tmpdir(), "ralph-reviewer-gate-"));
    dirs.push(root, `${root}-origin.git`);
    gitIn(tmpdir(), "init", "-q", "--bare", "-b", "main", `${root}-origin.git`);
    gitIn(tmpdir(), "init", "-q", "-b", "main", root);
    gitIn(root, "remote", "add", "origin", `${root}-origin.git`);
    cpSync(FIXTURE, join(root, ".ralph"), { recursive: true });
    const base = JSON.parse(readFileSync(join(FIXTURE, "config.json"), "utf8")) as Record<string, unknown>;
    const loops = (base.loops as { role?: string }[]).filter((loop) => loop.role !== "reviewer");
    const config = { ...base, loops: [...loops, { name: "revi", role: "reviewer" }], reviewer: { settleMinutes: 0 } };
    writeFileSync(join(root, ".ralph", "config.json"), JSON.stringify(config));
    gitIn(root, "add", "-A", ".ralph", ":!.ralph/logs");
    gitIn(root, "commit", "-q", "--allow-empty", "-m", "rules");
    gitIn(root, "push", "-q", "origin", "HEAD:main");
    return root;
  }

  /** A fake `gh` that lists one open pull request and answers `[]` to anything else. */
  function fakeGhBin(): string {
    const dir = mkdtempSync(join(tmpdir(), "ralph-reviewer-gh-"));
    dirs.push(dir);
    const listed = JSON.stringify([pull({ number: 7, title: TITLE, headRefOid: HEAD })]);
    writeFileSync(join(dir, "listed.json"), listed);
    const gh = join(dir, "gh");
    writeFileSync(gh, ["#!/bin/sh", `if [ "$1 $2" = "pr list" ]; then cat "${join(dir, "listed.json")}"; exit 0; fi`, "printf '%s\\n' '[]'", ""].join("\n"));
    chmodSync(gh, 0o755);
    return dir;
  }

  async function once(root: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string; err: string }> {
    const child = spawn(BUN, [GATE, "--once"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    return { code, out, err };
  }

  it("writes the pull request and head as intake fields to the outcome file, with no watched pull request", async () => {
    const root = project();
    const outcome = join(root, "gate-outcome");
    // Built from nothing rather than from `process.env`, so no host `RALPH_*` reaches the gate.
    const run = await once(root, {
      PATH: `${fakeGhBin()}:${process.env.PATH ?? ""}`,
      HOME: process.env.HOME ?? root,
      // The suite's scratch config home, so the gate never reads the operator's ~/.config/ralph.
      ...(process.env.XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }),
      RALPH_PROJECT: root,
      RALPH_LOOP_NAME: "revi",
      RALPH_RUN_ID: "run-cli",
      RALPH_GATE_OUTCOME_FILE: outcome,
    });
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    // The line the supervisor matches is the case text, as it was.
    expect(run.out.trim().split("\n").at(-1)).toBe(`reviewer-gate: work available — ${caseText({ number: 7, head: HEAD, title: TITLE })}`);
    const text = readFileSync(outcome, "utf8");
    expect(text).toContain("outcome=work\n");
    expect(text).toContain("fields=yes\n");
    expect(text).toContain("intake.pr=7\n");
    expect(text).toContain(`intake.head=${HEAD}\n`);
    expect(text).not.toContain("watch_pr=");
    expect(text).not.toContain("ticket=");
    expect(text).not.toContain("claimed=");
  });
});
