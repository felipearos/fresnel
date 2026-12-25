// @vitest-environment node
/**
 * A ticket on a phone (#1015). `.tsx` has no tests, so what the sheet says of
 * a ticket is pinned here: which pull requests it names and how, how it ended,
 * which comment stands open, and the line its folded details read as.
 */
import { describe, expect, it } from "vitest";

import type { PullCommentView, PullRowView, PullStatusView, TicketCommentView } from "../contracts";
import type { Repositories } from "./repositories";
import { closedWord, detailsSummary, earlierWord, linkedPulls, pullFacts, splitComments, type TicketPull } from "./ticket-phone-model";

const HOME = "https://github.com/example-org/api";
const WEB = "https://github.com/example-org/web";
const REPOS: Repositories = [
  { key: "api", slug: "example-org/api", home: true, url: HOME },
  { key: "web", slug: "example-org/web", home: false, url: WEB },
];
const NOW = Date.parse("2026-12-24T12:00:00.000Z");

const row = (over: Partial<PullRowView> = {}): PullRowView => ({
  number: 20,
  title: "A change",
  state: "green",
  draft: false,
  head: "example/7-change",
  author: "example-bot",
  review: null,
  additions: 1,
  deletions: 1,
  closes: [7],
  updatedAt: null,
  ...over,
});

const status = (over: Partial<PullStatusView> = {}): PullStatusView => ({ issue: 7, pr: 21, state: "merged", draft: false, mergedAt: null, ...over });

const linked = (over: Partial<Parameters<typeof linkedPulls>[0]> = {}): TicketPull[] =>
  linkedPulls({ number: 7, pulls: null, status: null, urls: [], repoUrl: HOME, repos: [], ...over });

const pull = (over: Partial<TicketPull> = {}): TicketPull => ({ number: 20, row: null, state: null, draft: false, ...over });

describe("linkedPulls", () => {
  it("is empty when no read ties a pull request to the ticket", () => {
    expect(linked()).toEqual([]);
    expect(linked({ pulls: [row({ closes: [8] })] })).toEqual([]);
  });

  it("takes the open rows that close it, then the status, then the tracker's links", () => {
    const closing = row({ draft: true });
    const named = row({ number: 22, closes: [], draft: true });
    expect(linked({ pulls: [closing, named], status: status(), urls: [`${HOME}/pull/22`, `${HOME}/pull/23`] })).toEqual([
      { number: 20, row: closing, state: "green", draft: true },
      { number: 21, row: null, state: "merged", draft: false },
      { number: 22, row: named, state: null, draft: true },
      { number: 23, row: null, state: null, draft: false },
    ]);
  });

  it("names each pull request once, by the first read that knows it", () => {
    const closing = row();
    expect(linked({ pulls: [closing], status: status({ pr: 20, state: "testing" }), urls: [`${HOME}/pull/20`] })).toEqual([
      { number: 20, row: closing, state: "green", draft: false },
    ]);
  });

  it("takes the draft from the status when only that knows it", () => {
    expect(linked({ status: status({ state: "open", draft: true }) })).toEqual([{ number: 21, row: null, state: "open", draft: true }]);
  });

  it("keeps the same number of two repositories apart", () => {
    const away = row({ repo: "web", closes: [] });
    expect(linked({ pulls: [row(), away], urls: [`${WEB}/pull/20`], repos: REPOS })).toEqual([
      { number: 20, row: row(), state: "green", draft: false },
      { number: 20, repo: "web", row: away, state: null, draft: false },
    ]);
  });
});

describe("pullFacts", () => {
  it("says nothing of a pull request known by its link alone", () => {
    expect(pullFacts(pull())).toEqual({ state: null, checks: null });
  });

  it("says merged without its checks", () => {
    expect(pullFacts(pull({ state: "merged" }))).toEqual({ state: "Merged", checks: null });
  });

  it("says draft or open with where the checks stand", () => {
    expect(pullFacts(pull({ state: "testing", draft: true }))).toEqual({ state: "Draft", checks: "testing" });
    expect(pullFacts(pull({ state: "failing" }))).toEqual({ state: "Open", checks: "failing" });
  });

  it("reads the row when the link brought no state", () => {
    expect(pullFacts(pull({ row: row() }))).toEqual({ state: "Open", checks: "green" });
  });
});

describe("closedWord", () => {
  const hourAgo = "2026-12-24T11:00:00.000Z";

  it("says how it ended and how long ago", () => {
    expect(closedWord({ closedAs: "completed", closedAt: hourAgo }, NOW)).toBe("Done 1h ago");
    expect(closedWord({ closedAs: null, closedAt: hourAgo }, NOW)).toBe("Done 1h ago");
    expect(closedWord({ closedAs: "canceled", closedAt: hourAgo }, NOW)).toBe("Cancelled 1h ago");
  });

  it("never says 'now ago'", () => {
    expect(closedWord({ closedAs: "completed", closedAt: "2026-12-24T11:59:30.000Z" }, NOW)).toBe("Done just now");
  });

  it("leaves the age out without a date it can read", () => {
    expect(closedWord(null, NOW)).toBe("Done");
    expect(closedWord({ closedAs: "completed", closedAt: null }, NOW)).toBe("Done");
    expect(closedWord({ closedAs: "canceled", closedAt: "not a date" }, NOW)).toBe("Cancelled");
  });
});

describe("splitComments", () => {
  const comment = (body: string): TicketCommentView => ({ author: "example-bot", body, at: null });

  it("has no latest without a comment to read", () => {
    expect(splitComments([])).toEqual({ latest: null, earlier: [], markers: 0 });
    expect(splitComments([comment("<!-- ralph:x -->")])).toEqual({ latest: null, earlier: [], markers: 1 });
  });

  it("puts the newest first and only counts the markers, leaving its input alone", () => {
    const comments = [comment("one"), comment("two"), comment("three"), comment("<!-- ralph:x -->")];
    expect(splitComments(comments)).toEqual({ latest: comment("three"), earlier: [comment("two"), comment("one")], markers: 1 });
    expect(comments[0]!.body).toBe("one");
  });

  it("shows a review without words when its verdict says something, and keeps its type", () => {
    const review = (verdict: PullCommentView["verdict"], body = ""): PullCommentView => ({ id: `${verdict}`, author: null, body, at: null, url: null, verdict });
    const { latest, earlier, markers } = splitComments([review("changes-requested"), review("commented", "words"), review("commented"), review(null), review("approved", "<!-- ralph:x -->")]);
    expect(latest?.verdict).toBe("approved");
    expect(earlier.map((comment) => comment.verdict)).toEqual(["commented", "changes-requested"]);
    expect(markers).toBe(2);
  });
});

describe("earlierWord", () => {
  it("counts what it would show, and offers to hide it when open", () => {
    expect(earlierWord(1, false)).toBe("Show 1 earlier comment");
    expect(earlierWord(2, false)).toBe("Show 2 earlier comments");
    expect(earlierWord(2, true)).toBe("Hide earlier comments");
  });
});

describe("detailsSummary", () => {
  it("counts the labels and names who has it", () => {
    expect(detailsSummary({ labels: ["a", "b", "c", "d"], assignees: ["example-bot[bot]"] }, null)).toBe("4 labels · example-bot");
    expect(detailsSummary({ labels: ["a"], assignees: ["example-bot", "example-sam"] }, "remo")).toBe("1 label · example-bot, example-sam");
    expect(detailsSummary({ labels: [], assignees: [] }, "remo")).toBe("No labels · unassigned");
  });

  it("falls back to the loop without the full read", () => {
    expect(detailsSummary(null, "remo")).toBe("remo");
    expect(detailsSummary(null, null)).toBe("Unclaimed");
  });
});
