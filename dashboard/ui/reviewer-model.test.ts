/**
 * The Reviewer panel's decisions (#293).
 *
 * Rows are full literals rather than casts, as in `sentinel-model.test.ts`:
 * a cast would let a field added to the contract later reach this panel as
 * `undefined` with the suite still green.
 */
import { describe, expect, it } from "vitest";

import { REVIEWER_PULL_STATES, type ReviewerPanelView, type ReviewerPullRow, type ReviewerRules } from "../contracts";
import { REVIEWER_RULE_DEFAULTS } from "../../loop/reviewer-rules";
import { OFF_CARD } from "./rules-save-model";
import { COMMENT_HEADLINE, OBSERVE_HEADLINE, REVIEWER_STATE_LABELS, reviewerLine, reviewerPanel, shortSha, stateLabel } from "./reviewer-model";

const NOW = new Date("2026-11-04T12:00:00.000Z");
const REPO = "https://github.com/acme/app";

const RULES: ReviewerRules = { ...REVIEWER_RULE_DEFAULTS, enabled: true, mode: "observe", settleMinutes: 5, maxPerDay: 40 };

const pull = (number: number, extra: Partial<ReviewerPullRow> = {}): ReviewerPullRow => ({
  number,
  title: `Fix the thing ${number}`,
  author: "acme-dev",
  head: "0123456789abcdef0123456789abcdef01234567",
  state: "seen",
  skipped: null,
  attempts: 0,
  updatedAt: "2026-11-04T09:00:00.000Z",
  mode: "observe",
  posted: null,
  runs: null,
  ...extra,
});

const view = (pulls: ReviewerPullRow[], extra: Partial<ReviewerPanelView> = {}): ReviewerPanelView => ({
  rostered: true,
  rules: RULES,
  pulls: { version: 1, pulls, today: { day: "2026-11-04", reviews: 3 } },
  problem: null,
  ...extra,
});

describe("reviewerPanel", () => {
  it("draws nothing for a project with no reviewer loop", () => {
    expect(reviewerPanel({ rostered: false, rules: null, pulls: null, problem: null }, NOW, REPO)).toBeNull();
  });

  it("warns, rather than vanishing, when the config could not say whether there is a reviewer", () => {
    const panel = reviewerPanel({ rostered: false, rules: null, pulls: null, problem: "cannot read the project config: exit 1" }, NOW, REPO);
    expect(panel?.problem).toBe("The dashboard cannot tell whether this project has a reviewer: cannot read the project config: exit 1");
    expect(panel?.today).toBeNull();
    expect(panel?.headline).toBeNull();
  });

  it("warns when the store could not be read, and still draws the rules", () => {
    const panel = reviewerPanel(view([], { pulls: null, problem: "exit 2" }), NOW, REPO);
    expect(panel?.problem).toBe("The reviewer's pull store could not be read: exit 2");
    // Unknown is not zero: no count beside the warning.
    expect(panel?.today).toBeNull();
    expect(panel?.headline).toBe(OBSERVE_HEADLINE);
  });

  it("says an empty store is empty, not an error", () => {
    const panel = reviewerPanel(view([]), NOW, REPO);
    expect(panel?.problem).toBeNull();
    expect(panel?.empty).toBe("No pull request reviewed yet");
    expect(panel?.rows).toEqual([]);
  });

  it("counts today's reviews against the cap", () => {
    expect(reviewerPanel(view([pull(1)]), NOW, REPO)?.today).toBe("3 of 40 reviews today (UTC)");
  });

  it("names the mode, and says observed rows are what comment mode would have posted", () => {
    expect(reviewerPanel(view([]), NOW, REPO)?.headline).toBe(OBSERVE_HEADLINE);
    expect(OBSERVE_HEADLINE).toContain("comment mode would have posted");
    expect(reviewerPanel(view([], { rules: { ...RULES, mode: "comment" } }), NOW, REPO)?.headline).toBe(COMMENT_HEADLINE);
    expect(reviewerPanel(view([], { rules: { ...RULES, enabled: false } }), NOW, REPO)?.headline).toBe(OFF_CARD);
  });

  it("keeps the CLI's order and draws a row's number, link, short head and age", () => {
    const panel = reviewerPanel(view([pull(12), pull(7)]), NOW, REPO);
    expect(panel?.rows.map((row) => row.ref)).toEqual(["#12", "#7"]);
    const [row] = panel?.rows ?? [];
    expect(row).toMatchObject({
      ref: "#12",
      title: "Fix the thing 12",
      href: "https://github.com/acme/app/pull/12",
      head: "0123456",
      stateLabel: "seen",
      skipped: null,
      attempts: null,
      posted: null,
      runs: null,
      updated: "updated 3h ago",
    });
  });

  it("links nowhere when the repo's URL is not known", () => {
    expect(reviewerPanel(view([pull(12)]), NOW, null)?.rows[0]?.href).toBeNull();
  });

  it("shows a null state as unknown, and a skip's reason and the attempts", () => {
    const panel = reviewerPanel(
      view([pull(1, { state: null }), pull(2, { state: "skipped", skipped: "draft pull request", attempts: 2 }), pull(3, { attempts: 1 })]),
      NOW,
      REPO,
    );
    expect(panel?.rows.map((row) => [row.stateLabel, row.skipped, row.attempts])).toEqual([
      ["unknown", null, null],
      ["skipped", "draft pull request", "2 attempts"],
      ["seen", null, "1 attempt"],
    ]);
  });

  it("counts a posted review's findings, and names its id only when GitHub gave one", () => {
    const posted = { at: "2026-11-04T10:00:00.000Z", head: "0123456789", inline: 3, outside: 1 };
    const panel = reviewerPanel(
      view([
        pull(1, { state: "posted", posted: { ...posted, reviewId: 4711 } }),
        pull(2, { state: "observed", posted: { ...posted, reviewId: null } }),
        pull(3, { state: "posted", posted: null }),
        pull(4, { state: "failed", posted: { ...posted, reviewId: 9 } }),
      ]),
      NOW,
      REPO,
    );
    expect(panel?.rows.map((row) => row.posted)).toEqual([
      "3 inline · 1 outside the diff · review 4711",
      "3 inline · 1 outside the diff",
      null,
      null,
    ]);
  });

  it("lists each reviewer's run, answered or not with its reason", () => {
    const panel = reviewerPanel(
      view([
        pull(1, {
          state: "drafted",
          runs: [
            { name: "alpha", runner: "claude", model: "opus", ok: true, why: null, findings: 2 },
            { name: "beta", runner: "codex", model: "gpt", ok: true, why: null, findings: 0 },
            { name: "gamma", runner: "opencode", model: "kimi", ok: false, why: "timed out", findings: 0 },
            { name: "delta", runner: "opencode", model: "glm", ok: false, why: null, findings: 0 },
          ],
        }),
      ]),
      NOW,
      REPO,
    );
    expect(panel?.rows[0]?.runs?.map((run) => [run.name, run.via, run.ok, run.outcome])).toEqual([
      ["alpha", "claude/opus", true, "answered: 2 findings"],
      ["beta", "codex/gpt", true, "answered"],
      ["gamma", "opencode/kimi", false, "no answer: timed out"],
      ["delta", "opencode/glm", false, "no answer: no reason was reported"],
    ]);
  });
});

describe("state labels", () => {
  it("labels every state the contract names", () => {
    for (const state of REVIEWER_PULL_STATES) expect(stateLabel(state)).toBe(REVIEWER_STATE_LABELS[state]);
    expect(Object.keys(REVIEWER_STATE_LABELS).sort()).toEqual([...REVIEWER_PULL_STATES].sort());
    expect(stateLabel(null)).toBe("unknown");
  });

  it("shortens a head to seven characters", () => {
    expect(shortSha("abcdef0123456789")).toBe("abcdef0");
    expect(shortSha("abc")).toBe("abc");
  });
});

describe("reviewerLine", () => {
  const line = (read: ReviewerPanelView) => reviewerLine(read, reviewerPanel(read, NOW, REPO)!);
  const store = (pulls: ReviewerPullRow[], reviews: number): Partial<ReviewerPanelView> => ({
    pulls: { version: 1, pulls, today: { day: "2026-11-04", reviews } },
  });
  const failure = pull(2, { state: "failed" });

  it("counts today's reviews against the cap, over an empty store too", () => {
    expect(line(view([pull(1)]))).toEqual({ summary: "3 of 40 reviews today", failed: false });
    expect(line(view([], store([], 0)))).toEqual({ summary: "0 of 40 reviews today", failed: false });
  });

  it("warns of a full cap, of failed pull requests, and of both", () => {
    expect(line(view([], store([pull(1)], 40)))).toEqual({ summary: "40 of 40 reviews today, cap reached", tone: "warn", failed: false });
    expect(line(view([pull(1), failure]))).toEqual({ summary: "3 of 40 reviews today, 1 failed", tone: "warn", failed: false });
    expect(line(view([], store([failure], 41)))).toEqual({
      summary: "41 of 40 reviews today, cap reached, 1 failed",
      tone: "warn",
      failed: false,
    });
  });

  it("says a switched-off reviewer is off, without its old troubles", () => {
    expect(line(view([], { ...store([failure], 40), rules: { ...RULES, enabled: false } }))).toEqual({ summary: OFF_CARD, failed: false });
  });

  it("counts the pull requests with no rules to name a cap", () => {
    expect(line(view([], { rules: null }))).toEqual({ summary: "No pull request reviewed yet", failed: false });
    expect(line(view([pull(1)], { rules: null }))).toEqual({ summary: "1 pull request", failed: false });
    expect(line(view([pull(1), failure], { rules: null }))).toEqual({ summary: "2 pull requests, 1 failed", tone: "warn", failed: false });
  });

  it("fails when the store could not be read, even with the reviewer off", () => {
    const failed = { summary: "Could not be read", tone: "warn", failed: true };
    expect(line(view([], { pulls: null, problem: "exit 2" }))).toEqual(failed);
    expect(line(view([], { pulls: null, problem: "exit 2", rules: { ...RULES, enabled: false } }))).toEqual(failed);
  });
});
