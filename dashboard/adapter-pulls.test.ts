// @vitest-environment node
/**
 * Each ticket's PR standing, narrowed from `gh pr list` (open with its check
 * rollup, then merged). Pure: no `gh` runs here.
 */
import { describe, expect, it } from "vitest";

import type { MedicWaitEntry } from "./ci-health";
import { COMMAND_SURFACE, RalphContractError, narrowPullRows, narrowPullStatuses, pullState } from "./adapter";

const run = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion });
const commit = (context: string, state: string) => ({ context, state });

describe("a PR's standing from its checks", () => {
  it("is green when every check ended well, neutral and skipped included", () => {
    expect(
      pullState([
        run("Summary", "COMPLETED", "SUCCESS"),
        run("Rule: queue (queue)", "COMPLETED", "NEUTRAL"),
        commit("buildkite/loggd", "SUCCESS"),
      ]),
    ).toBe("green");
  });

  it("is testing while a check runs, a pending commit status included", () => {
    expect(pullState([run("Summary", "COMPLETED", "SUCCESS"), commit("buildkite/loggd", "PENDING")])).toBe("testing");
    expect(pullState([run("Supabase Preview", "IN_PROGRESS")])).toBe("testing");
  });

  it("is queued while the merge queue's own check runs, and only that is pending", () => {
    expect(pullState([run("Mergify Merge Queue", "IN_PROGRESS"), commit("buildkite/loggd", "SUCCESS")])).toBe("queued");
  });

  it("stays queued beside neutral, skipped and passed checks", () => {
    expect(
      pullState([
        run("Rule: queue (queue)", "COMPLETED", "NEUTRAL"),
        run("e2e", "COMPLETED", "SKIPPED"),
        run("Summary", "COMPLETED", "SUCCESS"),
        run("Mergify Merge Queue", "IN_PROGRESS"),
        commit("buildkite/loggd", "SUCCESS"),
      ]),
    ).toBe("queued");
  });

  it("is failing on any red check, even in the queue; a cancelled one is red", () => {
    expect(pullState([run("Mergify Merge Queue", "IN_PROGRESS"), commit("buildkite/loggd", "FAILURE")])).toBe("failing");
    expect(pullState([run("Supabase Preview", "COMPLETED", "CANCELLED"), commit("Vercel", "SUCCESS")])).toBe("failing");
  });

  it("is open, not green, when no check has reported", () => {
    expect(pullState([])).toBe("open");
  });
});

describe("narrowing gh pr list to one status per ticket", () => {
  it("takes the newest PR per ticket, an open one before any merged one", () => {
    const open = [
      { number: 2399, isDraft: true, closingIssuesReferences: [{ number: 10 }], statusCheckRollup: [commit("ci", "PENDING")] },
      { number: 2390, isDraft: false, closingIssuesReferences: [{ number: 10 }], statusCheckRollup: [] },
    ];
    const merged = [
      { number: 2378, closingIssuesReferences: [{ number: 10 }, { number: 11 }], mergedAt: "2026-10-13T12:00:00Z" },
      { number: 2300, closingIssuesReferences: [{ number: 11 }] },
      { number: 2299, closingIssuesReferences: [] },
    ];
    expect(narrowPullStatuses(open, merged)).toEqual([
      { issue: 10, pr: 2399, state: "testing", draft: true, mergedAt: null },
      { issue: 11, pr: 2378, state: "merged", draft: false, mergedAt: "2026-10-13T12:00:00Z" },
    ]);
  });

  describe("whose move an open PR is", () => {
    const pr = (extra: Record<string, unknown> = {}) => ({
      number: 50,
      headRefName: "acme-loop/10-work",
      headRefOid: "h1",
      labels: [{ name: "waits-on-pr" }],
      closingIssuesReferences: [{ number: 10 }],
      ...extra,
    });
    const entry = (extra: Partial<MedicWaitEntry> = {}): MedicWaitEntry => ({ head: "h1", wait: { head: "h1", on: 40 }, closed: false, ...extra });
    const waitsOn = (known?: MedicWaitEntry, extra: Record<string, unknown> = {}, others: unknown[] = []) =>
      narrowPullStatuses([pr(extra), ...others], [], new Map(known === undefined ? [] : [[50, known]]))[0]!.waitsOn;

    it("carries the label names and the branch", () => {
      expect(narrowPullStatuses([pr({ labels: [{ name: "acme-loop-wip" }, { name: "hold" }] })], [])).toStrictEqual([
        { issue: 10, pr: 50, state: "open", draft: false, mergedAt: null, labels: ["acme-loop-wip", "hold"], branch: "acme-loop/10-work", waitsOn: null },
      ]);
    });

    it("waits for nothing without the label, whatever is remembered", () => {
      expect(waitsOn(entry(), { labels: [] })).toBeNull();
    });

    it("waits for an unknown PR while nothing was read at this head", () => {
      expect(waitsOn()).toEqual({ pr: null });
      expect(waitsOn(entry({ head: "h0" }))).toEqual({ pr: null });
      expect(waitsOn(entry(), { headRefOid: undefined })).toEqual({ pr: null });
      expect(waitsOn(entry({ head: "", wait: null }), { headRefOid: "" })).toEqual({ pr: null });
    });

    it("is over when no marker was found, or the head moved since the marker", () => {
      expect(waitsOn(entry({ wait: null }))).toBeNull();
      expect(waitsOn(entry({ wait: { head: "h0", on: 40 } }))).toBeNull();
    });

    it("waits for the PR while it is open, a remembered close notwithstanding", () => {
      const awaited = { number: 40, closingIssuesReferences: [] };
      expect(waitsOn(entry(), {}, [awaited])).toEqual({ pr: 40 });
      expect(waitsOn(entry({ closed: true }), {}, [awaited])).toEqual({ pr: 40 });
    });

    it("is over once an unlisted PR was read as closed, and only then", () => {
      expect(waitsOn(entry({ closed: true }))).toBeNull();
      expect(waitsOn(entry())).toEqual({ pr: 40 });
    });

    it("leaves out what it cannot read, and keeps the PR", () => {
      for (const labels of [undefined, null, "hold", [null], ["hold"], [{ name: "hold" }, { name: 3 }]]) {
        expect(narrowPullStatuses([pr({ labels, headRefName: null })], [], new Map([[50, entry()]]))).toStrictEqual([
          { issue: 10, pr: 50, state: "open", draft: false, mergedAt: null },
        ]);
      }
    });

    it("says none of it about a merged PR", () => {
      expect(narrowPullStatuses([], [pr()], new Map([[50, entry()]]))).toStrictEqual([
        { issue: 10, pr: 50, state: "merged", draft: false, mergedAt: null },
      ]);
    });
  });

  it("counts only a link to the repository the tickets are in, when the project says which (#924)", () => {
    const link = (name: string, number: number) => ({ number, repository: { name, owner: { login: "example-org" } } });
    const open = [{ number: 12, isDraft: false, closingIssuesReferences: [link("acme-web", 10), link("acme-api", 11)], statusCheckRollup: [] }];
    expect(narrowPullStatuses(open, []).map(({ issue }) => issue)).toEqual([10, 11]);
    expect(narrowPullStatuses(open, [], new Map(), "example-org/acme-api").map(({ issue }) => issue)).toEqual([11]);
  });

  it("throws on a drifted shape rather than drawing a guess", () => {
    expect(() => narrowPullStatuses([null], [])).toThrow(RalphContractError);
    expect(() => narrowPullStatuses({}, [])).toThrow(RalphContractError);
    expect(() => narrowPullStatuses([{ number: "x" }], [])).toThrow(RalphContractError);
  });

  it("reads PRs only, never writes", () => {
    for (const surface of [COMMAND_SURFACE.pullsOpen, COMMAND_SURFACE.pullsMerged]) {
      expect(surface.args.slice(0, 2)).toEqual(["pr", "list"]);
      for (const verb of ["merge", "edit", "close", "ready", "comment", "review"]) expect(surface.args).not.toContain(verb);
    }
  });
});

describe("narrowing the open gh pr list to the side panel's rows", () => {
  const row = (extra: Record<string, unknown> = {}) => ({
    number: 801,
    title: "Draft work",
    isDraft: true,
    headRefName: "acme/801-draft",
    author: { login: "example-bot" },
    reviewDecision: "",
    additions: 0,
    deletions: 0,
    updatedAt: "2026-12-01T18:00:00Z",
    closingIssuesReferences: [],
    statusCheckRollup: [],
    ...extra,
  });

  it("keeps every open PR in gh's order, with its standing, review and size", () => {
    const open = [
      row({
        number: 812,
        title: "Retry the poster fetch",
        isDraft: false,
        headRefName: "acme-loop/142-poster-retry",
        reviewDecision: "CHANGES_REQUESTED",
        additions: 84,
        deletions: 12,
        updatedAt: "2026-12-01T19:00:00Z",
        closingIssuesReferences: [{ number: 142 }],
        statusCheckRollup: [run("typecheck", "COMPLETED", "FAILURE")],
      }),
      row({ author: null }),
    ];
    expect(narrowPullRows(open)).toEqual([
      {
        number: 812,
        title: "Retry the poster fetch",
        state: "failing",
        draft: false,
        head: "acme-loop/142-poster-retry",
        author: "example-bot",
        review: "changes-requested",
        additions: 84,
        deletions: 12,
        closes: [142],
        updatedAt: "2026-12-01T19:00:00Z",
      },
      {
        number: 801,
        title: "Draft work",
        state: "open",
        draft: true,
        head: "acme/801-draft",
        author: null,
        review: null,
        additions: 0,
        deletions: 0,
        closes: [],
        updatedAt: "2026-12-01T18:00:00Z",
      },
    ]);
  });

  it("reads an empty review decision as none, and an unknown one as drift", () => {
    expect(narrowPullRows([row({ reviewDecision: "" })])[0]?.review).toBeNull();
    const closingIssuesReferences = ["web", "api"].map((name, at) => ({ number: 10 + at, repository: { name, owner: { login: "example-org" } } }));
    expect(narrowPullRows([row({ closingIssuesReferences })], "example-org/api")[0]?.closes).toEqual([11]);
    expect(() => narrowPullRows([row({ reviewDecision: "SOMETHING_NEW" })])).toThrow(RalphContractError);
  });

  it("throws on a drifted shape rather than drawing a guess", () => {
    expect(() => narrowPullRows({})).toThrow(RalphContractError);
    for (const drift of [
      { number: "x" },
      { title: 7 },
      { headRefName: null },
      { isDraft: "no" },
      { author: { name: "x" } },
      { additions: -1 },
      { statusCheckRollup: null },
      { closingIssuesReferences: [{ number: "142" }] },
      { updatedAt: undefined },
    ]) {
      expect(() => narrowPullRows([row(drift)]), JSON.stringify(drift)).toThrow(RalphContractError);
    }
  });
});
