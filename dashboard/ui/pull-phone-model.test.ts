// @vitest-environment node
/**
 * A pull request on a phone (#1016). `.tsx` has no tests, so what the sheet
 * says of one is pinned here: what is in its way and in which order, who acts
 * next, which checks stand first, and the line each folded part reads as.
 */
import { describe, expect, it } from "vitest";

import type { PullCheckResult, PullCheckView, PullCommentView, PullDetailView, PullReviewerView, PullRowView, PullStatusView, PullThreadView } from "../contracts";
import type { NextActor } from "./blocked-model";
import type { CheckTally } from "./pull-detail-model";
import {
  checksSummary,
  commentsFold,
  firstWords,
  inTheWay,
  type KnownPull,
  orderThreads,
  pullActor,
  pullAge,
  pullDetailsSummary,
  repliesWord,
  restWord,
  splitChecks,
  type WayRow,
} from "./pull-phone-model";
import type { TicketRow } from "./side-panel-model";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const HOUR_AGO = "2026-12-24T11:00:00.000Z";
const DAYS_AGO = "2026-12-22T12:00:00.000Z";
const LEFTOVER = "Rule: default (queue)";

const check = (result: PullCheckResult, name: string = result): PullCheckView => ({ name, workflow: null, result, url: null, startedAt: null, completedAt: null });

const reviewer = (login: string, verdict: PullReviewerView["verdict"]): PullReviewerView => ({ login, bot: false, verdict, requested: false, at: null });

const detail = (over: Partial<PullDetailView> = {}): PullDetailView => ({
  number: 20,
  title: "A change",
  body: "",
  url: null,
  status: "open",
  state: "green",
  draft: false,
  author: null,
  head: "example/7-change",
  base: "main",
  createdAt: null,
  updatedAt: null,
  mergedAt: null,
  closedAt: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  review: null,
  mergeable: "mergeable",
  mergeState: "clean",
  labels: [],
  assignees: [],
  reviewers: [],
  checks: [check("pass")],
  commits: [],
  files: [],
  comments: [],
  threads: [],
  timeline: [],
  closes: [7],
  problems: { timeline: null, threads: null },
  readAt: HOUR_AGO,
  ...over,
});

const row = (over: Partial<PullRowView> = {}): PullRowView => ({
  number: 20,
  title: "A change",
  state: "green",
  draft: false,
  head: "example/7-change",
  author: null,
  review: null,
  additions: 1,
  deletions: 1,
  closes: [7],
  updatedAt: null,
  ...over,
});

const status = (over: Partial<PullStatusView> = {}): PullStatusView => ({ issue: 7, pr: 20, state: "green", draft: false, mergedAt: null, ...over });

const known = (over: Partial<KnownPull> = {}): KnownPull => ({ detail: null, row: null, status: null, ...over });
const rows = (over: Partial<KnownPull>): WayRow[] => inTheWay({ ...known(over), nowMs: NOW });
const full = (over: Partial<PullDetailView> = {}): WayRow[] => rows({ detail: detail(over) });
const texts = (list: WayRow[]): string[] => list.map((entry) => entry.text);
const said = (list: WayRow[]): Omit<WayRow, "key">[] => list.map(({ text, tone, part }) => ({ text, tone, part }));

/** Every reason the full read can give, all true at once. */
const EVERYTHING: Partial<PullDetailView> = {
  mergeable: "conflicting",
  mergeState: "behind",
  draft: true,
  state: "failing",
  review: "changes-requested",
  reviewers: [reviewer("ana", "changes-requested")],
  checks: [check("pending"), check("fail"), check("pass")],
};

describe("inTheWay, an ended pull request", () => {
  it("says only that it merged, and when", () => {
    expect(said(full({ ...EVERYTHING, status: "merged", mergedAt: HOUR_AGO }))).toEqual([{ text: "Merged 1h ago", tone: "done", part: null }]);
    expect(texts(full({ status: "merged", mergedAt: new Date(NOW).toISOString() }))).toEqual(["Merged just now"]);
    expect(texts(full({ status: "merged" }))).toEqual(["Merged"]);
  });

  it("says only that it closed", () => {
    expect(said(full({ ...EVERYTHING, status: "closed" }))).toEqual([{ text: "Closed without merging", tone: "quiet", part: null }]);
  });
});

describe("inTheWay, an open one read in full", () => {
  it.each<[string, Partial<PullDetailView>, Omit<WayRow, "key">]>([
    ["conflicts by mergeable", { mergeable: "conflicting", base: "next" }, { text: "Has conflicts with next", tone: "bad", part: null }],
    ["conflicts by merge state", { mergeState: "dirty" }, { text: "Has conflicts with main", tone: "bad", part: null }],
    ["one failed check", { checks: [check("fail")] }, { text: "1 check failed", tone: "bad", part: "checks" }],
    ["two failed checks", { checks: [check("fail", "a"), check("fail", "b")] }, { text: "2 checks failed", tone: "bad", part: "checks" }],
    ["changes requested by nobody known", { review: "changes-requested" }, { text: "Changes requested", tone: "bad", part: "comments" }],
    [
      "changes requested by some",
      { review: "changes-requested", reviewers: [reviewer("ana", "changes-requested"), reviewer("leo", "approved"), reviewer("qa[bot]", "changes-requested")] },
      { text: "Changes requested · ana, qa", tone: "bad", part: "comments" },
    ],
    ["a draft", { draft: true }, { text: "Draft", tone: "quiet", part: null }],
    ["a draft by merge state", { mergeState: "draft" }, { text: "Draft", tone: "quiet", part: null }],
    ["one running check", { checks: [check("pending")] }, { text: "1 check running", tone: "warn", part: "checks" }],
    ["two running checks", { checks: [check("pending", "a"), check("pending", "b")] }, { text: "2 checks running", tone: "warn", part: "checks" }],
    ["a review not given", { review: "review-required" }, { text: "Waits for a review", tone: "warn", part: "comments" }],
    ["a branch behind", { mergeState: "behind", base: "next" }, { text: "Behind next", tone: "warn", part: null }],
  ])("says %s alone", (_, over, expected) => {
    expect(said(full(over))).toEqual([expected]);
  });

  it("lists every reason in one order, each with its own key", () => {
    const all = full(EVERYTHING);
    expect(texts(all)).toEqual(["Has conflicts with main", "1 check failed", "Changes requested · ana", "Draft", "1 check running", "Behind main"]);
    expect(new Set(all.map((entry) => entry.key)).size).toBe(all.length);
    // A review is either refused or missing, never both.
    expect(texts(full({ ...EVERYTHING, review: "review-required" }))).toEqual([
      "Has conflicts with main",
      "1 check failed",
      "Draft",
      "1 check running",
      "Waits for a review",
      "Behind main",
    ]);
  });

  it.each<[string, Partial<PullDetailView>, Omit<WayRow, "key">]>([
    ["queued", { state: "queued", mergeState: "blocked" }, { text: "In the merge queue", tone: "good", part: null }],
    ["blocked", { mergeState: "blocked", checks: [] }, { text: "Blocked by branch rules", tone: "warn", part: null }],
    ["unstable", { mergeState: "unstable" }, { text: "Mergeable, checks not passing", tone: "warn", part: null }],
    ["not computed", { mergeState: null, checks: [] }, { text: "GitHub is still checking whether it can merge", tone: "quiet", part: null }],
    ["unknown", { mergeState: "unknown" }, { text: "GitHub is still checking whether it can merge", tone: "quiet", part: null }],
    ["a word it does not know", { mergeState: "brand_new" }, { text: "GitHub is still checking whether it can merge", tone: "quiet", part: null }],
    ["without checks", { checks: [] }, { text: "No checks reported", tone: "quiet", part: null }],
    ["clean", {}, { text: "Ready to merge", tone: "good", part: null }],
    ["clean with hooks", { mergeState: "has_hooks" }, { text: "Ready to merge", tone: "good", part: null }],
  ])("says where it stands when nothing is in the way: %s", (_, over, expected) => {
    expect(said(full(over))).toEqual([expected]);
  });

  it.each<Partial<PullDetailView>>([{ state: "queued" }, { mergeState: "blocked" }, { mergeState: "unstable" }, { mergeState: null }, {}])(
    "never says where it stands beside a reason: %o",
    (over) => {
      expect(texts(full({ ...over, review: "review-required" }))).toEqual(["Waits for a review"]);
    },
  );

  it("does not wait on the queue's own check, a leftover rule or a branch behind while queued", () => {
    const checks = [check("pending", "Mergify Merge Queue"), check("fail", LEFTOVER), check("pass")];
    expect(texts(full({ state: "queued", mergeState: "behind", checks }))).toEqual(["In the merge queue"]);
    expect(texts(full({ state: "queued", checks: [...checks, check("pending")] }))).toEqual(["1 check running"]);
  });

  it("knows the queue's own check by another queue's name too", () => {
    expect(texts(full({ state: "queued", checks: [check("pending", "Merge Queue")] }))).toEqual(["In the merge queue"]);
  });

  it("counts the queue's check when the pull request is not queued", () => {
    expect(texts(full({ state: "testing", checks: [check("pending", "Mergify Merge Queue")] }))).toEqual(["1 check running"]);
  });
});

describe("inTheWay, from the backlog alone", () => {
  it.each<[PullRowView["state"], Omit<WayRow, "key">]>([
    ["failing", { text: "A check failed", tone: "bad", part: null }],
    ["testing", { text: "Checks running", tone: "warn", part: null }],
    ["queued", { text: "In the merge queue", tone: "good", part: null }],
    ["open", { text: "No checks reported", tone: "quiet", part: null }],
    ["green", { text: "Checks passed", tone: "good", part: null }],
  ])("says the same of %s from the row and from the status", (state, expected) => {
    expect(said(rows({ row: row({ state }) }))).toEqual([expected]);
    expect(said(rows({ status: status({ state }) }))).toEqual([expected]);
  });

  it("keeps the order, and sends no row to a part that is not read", () => {
    expect(said(rows({ row: row({ state: "failing", draft: true, review: "changes-requested" }) }))).toEqual([
      { text: "A check failed", tone: "bad", part: null },
      { text: "Changes requested", tone: "bad", part: null },
      { text: "Draft", tone: "quiet", part: null },
    ]);
    expect(said(rows({ row: row({ state: "testing", draft: true, review: "review-required" }) }))).toEqual([
      { text: "Draft", tone: "quiet", part: null },
      { text: "Checks running", tone: "warn", part: null },
      { text: "Waits for a review", tone: "warn", part: null },
    ]);
  });

  it("says a draft from the status, without where it stands", () => {
    expect(texts(rows({ status: status({ draft: true }) }))).toEqual(["Draft"]);
  });

  it("says merged from the status", () => {
    expect(said(rows({ status: status({ state: "merged", mergedAt: HOUR_AGO }) }))).toEqual([{ text: "Merged 1h ago", tone: "done", part: null }]);
  });

  it("takes the full read over the row, and the row over the status", () => {
    const failing = row({ state: "failing" });
    expect(texts(rows({ detail: detail(), row: failing, status: status({ state: "testing" }) }))).toEqual(["Ready to merge"]);
    expect(texts(rows({ row: failing, status: status({ state: "testing" }) }))).toEqual(["A check failed"]);
  });

  it("is empty when nothing is known", () => {
    expect(rows({})).toEqual([]);
  });
});

describe("pullAge", () => {
  it("counts from the end of an ended one, and from the last change of an open one", () => {
    const times = { updatedAt: new Date(NOW).toISOString(), closedAt: DAYS_AGO, mergedAt: HOUR_AGO };
    expect(pullAge(known({ detail: detail({ ...times, status: "merged" }) }), NOW)).toBe("1h");
    expect(pullAge(known({ detail: detail({ ...times, status: "closed" }) }), NOW)).toBe("2d");
    expect(pullAge(known({ detail: detail(times) }), NOW)).toBe("now");
  });

  it("falls back to the row, then the status", () => {
    const merged = status({ state: "merged", mergedAt: DAYS_AGO });
    expect(pullAge(known({ row: row({ updatedAt: HOUR_AGO }), status: merged }), NOW)).toBe("1h");
    expect(pullAge(known({ status: merged }), NOW)).toBe("2d");
    expect(pullAge(known({ status: status() }), NOW)).toBeNull();
    expect(pullAge(known(), NOW)).toBeNull();
  });
});

describe("pullActor", () => {
  const actor = (over: Partial<NextActor> = {}): NextActor => ({ who: "loop", name: "ada", running: true, line: "works on it", because: "claim", ...over });
  const YOU = actor({ who: "you", name: "You", running: null });
  const ticket = (over: Partial<TicketRow> = {}): TicketRow => ({
    number: 7,
    title: "A ticket",
    group: "in-flight",
    state: "in-flight",
    loop: null,
    detail: null,
    human: null,
    stuck: null,
    blockers: [],
    spec: null,
    pull: status(),
    act: actor(),
    ...over,
  });

  it("takes you first, whatever the order", () => {
    expect(pullActor({ number: 20, ended: false }, [7, 8], [ticket(), ticket({ number: 8, act: YOU })])).toBe(YOU);
  });

  it("takes the first in the order it closes them otherwise, past one with no actor", () => {
    const eight = actor({ name: "eve" });
    const tickets = [ticket(), ticket({ number: 8, act: eight }), ticket({ number: 9, act: null })];
    expect(pullActor({ number: 20, ended: false }, [9, 8, 7], tickets)).toBe(eight);
  });

  it("ignores a ticket it does not close, or whose own pull request is another", () => {
    expect(pullActor({ number: 20, ended: false }, [8], [ticket()])).toBeNull();
    expect(pullActor({ number: 20, ended: false }, [7], [ticket({ pull: status({ pr: 21 }) })])).toBeNull();
    expect(pullActor({ number: 20, ended: false }, [7], [ticket({ pull: null })])).toBeNull();
  });

  it("ignores the same number in another repository", () => {
    const away = [ticket({ pull: status({ repo: "web" }) })];
    expect(pullActor({ number: 20, ended: false }, [7], away)).toBeNull();
    expect(pullActor({ number: 20, repo: "web", ended: false }, [7], away)).toEqual(actor());
  });

  it("leaves nobody to act on an ended one, even while its ticket is still tied to it", () => {
    expect(pullActor({ number: 20, ended: true }, [7], [ticket({ act: YOU })])).toBeNull();
  });

  it("knows nobody while the tickets are not read", () => {
    expect(pullActor({ number: 20, ended: false }, [7], null)).toBeNull();
  });
});

describe("splitChecks", () => {
  it("puts the failed, then the running ones first, each in the order given", () => {
    const [p1, f1, s, ok, f2, n, p2] = [
      check("pending", "p1"),
      check("fail", "f1"),
      check("skipped", "s"),
      check("pass", "ok"),
      check("fail", "f2"),
      check("neutral", "n"),
      check("pending", "p2"),
    ] as const;
    expect(splitChecks([p1, f1, s, ok, f2, n, p2])).toEqual({ first: [f1, f2, p1, p2], rest: [s, ok, n] });
  });

  it("puts a merge queue's leftover rule with the rest, still as it was read", () => {
    const queue = check("pending", "Mergify Merge Queue");
    const rule = check("fail", LEFTOVER);
    const { first, rest } = splitChecks([rule, queue]);
    expect(first).toEqual([queue]);
    expect(rest[0]).toBe(rule);
  });
});

describe("the checks in words", () => {
  const tally = (over: Partial<CheckTally> = {}): CheckTally => ({ pass: 0, fail: 0, pending: 0, other: 0, ...over });

  it("sums them up", () => {
    expect(checksSummary(tally({ pass: 11, fail: 1, pending: 2 }))).toBe("1 failing, 2 running, 11 passed");
    expect(checksSummary(tally())).toBe("No checks reported");
    expect(checksSummary(tally({ pass: 14 }))).toBe("All 14 passed");
    expect(checksSummary(tally({ pass: 1 }))).toBe("1 passed");
    expect(checksSummary(tally({ pass: 13, other: 1 }))).toBe("13 passed, 1 skipped");
  });

  it("names what the button shows or hides", () => {
    expect(restWord(tally({ pass: 9, other: 2, fail: 1 }), false)).toBe("Show 11 passed and skipped");
    expect(restWord(tally({ pass: 11 }), false)).toBe("Show 11 passed");
    expect(restWord(tally({ other: 2 }), false)).toBe("Show 2 skipped");
    expect(restWord(tally({ pass: 9, other: 2 }), true)).toBe("Hide 11 passed and skipped");
  });
});

const comment = (over: Partial<PullCommentView> = {}): PullCommentView => ({
  id: "c1",
  author: { login: "example-bot[bot]", bot: true },
  body: "words",
  at: null,
  url: null,
  verdict: null,
  ...over,
});

const thread = (over: Partial<PullThreadView> = {}): PullThreadView => ({
  id: "t1",
  path: "src/a.ts",
  line: 1,
  side: "right",
  hunk: null,
  outdated: false,
  comments: [comment()],
  ...over,
});

describe("orderThreads", () => {
  it("puts the outdated last, otherwise in the order given", () => {
    const threads = [thread({ id: "a", outdated: true }), thread({ id: "b" }), thread({ id: "c", outdated: true }), thread({ id: "d" })];
    expect(orderThreads(threads).map(({ id }) => id)).toEqual(["b", "d", "a", "c"]);
    expect(threads[0]!.id).toBe("a");
  });
});

describe("repliesWord", () => {
  it("counts what follows the first comment", () => {
    expect(repliesWord(thread({ comments: [] }))).toBe("No replies");
    expect(repliesWord(thread())).toBe("No replies");
    expect(repliesWord(thread({ comments: [comment(), comment()] }))).toBe("1 reply");
    expect(repliesWord(thread({ comments: [comment(), comment(), comment()] }))).toBe("2 replies");
  });
});

describe("firstWords", () => {
  it.each<[string, string, string]>([
    ["hidden markers", "<!-- ralph:x -->\nHello", "Hello"],
    ["a marker longer than the cut", `<!-- ${"x".repeat(2000)} -->Hello`, "Hello"],
    ["a code span", "Use `foo_bar_` and `**kwargs`", "Use foo_bar_ and **kwargs"],
    ["a code span with ticks in it", "Use `` a`b ``", "Use a`b"],
    ["a suggestion", "Try:\n```suggestion\nconst a = **b**;\n# not a heading\n```\nthen *go*", "Try: const a = **b**; # not a heading then go"],
    ["a quoted fence", "> ~~~ts\n> a_b_\n> ~~~\n> **after**", "a_b_ after"],
    ["a fence never closed", "```\n*a*", "*a*"],
    ["bold, italic and strike", "**a** *b* __c__ _d_ ~~e~~ ***f***", "a b c d e f"],
    ["nested emphasis", "**a *b* _c_** and **2 * 3** and **`x`**, *a **b***", "a b c and 2 * 3 and x, a b"],
    ["headings", "## Title ##\nText\n\nOther\n===", "Title Text Other"],
    ["quotes and lists", "> quoted\n> > deeper\n- one\n* two\n  + three\n1. four\n- [x] five\n\n---", "quoted deeper one two three four five"],
    ["links and images", "See [the **docs**](https://example.com/a_(b) \"title\") ![a shot](x.png) [![badge](b.svg)](https://example.com) <https://example.com/_x_>", "See the docs a shot badge https://example.com/_x_"],
    ["escaped marks", "\\*not italic\\*", "*not italic*"],
    ["whitespace", "a\r\n\r\n  b\t c", "a b c"],
  ])("reads %s as plain text", (_, body, expected) => {
    expect(firstWords(body)).toBe(expected);
  });

  it.each(["snake_case_name", "2 * 3 * 4", "2*3*4", "a < b", "array[0]", "m[0][1]", "f(*args, **kwargs)", "src/**/*.ts and test/**/*.ts", "#1017 is next", "~5 or ~6"])(
    "leaves ordinary text alone: %s",
    (body) => {
      expect(firstWords(body)).toBe(body);
    },
  );

  it("is empty when nothing visible is left", () => {
    expect(firstWords("")).toBe("");
    expect(firstWords("<!-- ralph:x -->")).toBe("");
    expect(firstWords("```\n```")).toBe("");
  });

  it("works on the start of a huge comment only", () => {
    expect(firstWords("a".repeat(100_000))).toBe("a".repeat(1000));
  });
});

describe("commentsFold", () => {
  const fold = (over: Partial<PullDetailView> = {}) => commentsFold(detail(over), NOW);
  const by = (login: string, at: string | null): PullCommentView => comment({ author: { login, bot: false }, at });

  it("warns and starts open when the threads could not be read, whatever else there is", () => {
    const unread = { count: undefined, summary: "Review comments could not be read", startsOpen: true, tone: "warn" };
    expect(fold({ threads: null })).toEqual(unread);
    expect(fold({ threads: null, comments: [comment()], review: "approved" })).toEqual(unread);
  });

  it("counts the shown comments and the threads, not the markers or the replies", () => {
    const comments = [comment(), comment({ body: "<!-- ralph:x -->" }), comment({ body: "", verdict: "approved" })];
    expect(fold({ comments, threads: [thread({ comments: [comment(), comment()] })] }).count).toBe(3);
  });

  it("starts open only when changes are requested", () => {
    expect(fold({ comments: [comment()], review: "changes-requested" })).toMatchObject({ startsOpen: true, tone: undefined });
    expect(fold({ comments: [comment()], review: "review-required" })).toMatchObject({ startsOpen: false, tone: undefined });
  });

  it("names the newest of all, a reply in a thread too", () => {
    const minutesAgo = new Date(NOW - 8 * 60_000).toISOString();
    expect(fold({ comments: [by("example-bot[bot]", minutesAgo)], threads: [thread({ comments: [by("ana", HOUR_AGO)] })] }).summary).toBe("example-bot · 8m");
    expect(fold({ comments: [by("ana", DAYS_AGO)], threads: [thread({ comments: [by("ana", DAYS_AGO), by("leo", HOUR_AGO)] }), thread()] }).summary).toBe("leo · 1h");
  });

  it("does not name who left only a marker", () => {
    expect(fold({ comments: [by("ana", DAYS_AGO), { ...by("leo", HOUR_AGO), body: "<!-- ralph:x -->" }] }).summary).toBe("ana · 2d");
  });

  it("lets a comment without a time lose to any with one", () => {
    expect(fold({ comments: [by("ana", DAYS_AGO), by("leo", null), by("eve", "not a date")] }).summary).toBe("ana · 2d");
  });

  it("says the name alone without an age, and someone without an author", () => {
    expect(fold({ comments: [by("ana", null)] }).summary).toBe("ana");
    expect(fold({ comments: [comment({ author: null, at: HOUR_AGO })] }).summary).toBe("someone · 1h");
  });

  it("says when there is nothing to show", () => {
    expect(fold()).toEqual({ count: 0, summary: "No comments yet", startsOpen: false, tone: undefined });
    expect(fold({ comments: [comment({ body: "<!-- ralph:x -->" })] })).toMatchObject({ count: 0, summary: "Only hidden markers" });
  });
});

describe("pullDetailsSummary", () => {
  const label = (name: string) => ({ name, color: null, description: null });

  it("counts the labels and the reviewers", () => {
    expect(pullDetailsSummary({ labels: [label("a"), label("b"), label("c")], reviewers: [reviewer("ana", null), reviewer("leo", null)] })).toBe("3 labels · 2 reviewers");
    expect(pullDetailsSummary({ labels: [label("a")], reviewers: [reviewer("ana", null)] })).toBe("1 label · 1 reviewer");
    expect(pullDetailsSummary({ labels: [], reviewers: [] })).toBe("No labels · no reviewers");
  });
});
