// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { DashboardOverview, EvalProposalsView, LabelsView, MainCiView } from "../contracts";
import type { MenuEntry } from "./agents-menu-model";
import {
  ciStatus,
  evalsStatus,
  labelsStatus,
  learningsStatus,
  leftoversStatus,
  ownershipStatus,
  projectGroups,
  type RowSaid,
  rulesStatus,
  saidOf,
  usageStatus,
} from "./project-page-model";
import type { Read } from "./query-reads";
import type { LimitRow, LimitWindow } from "./usage-limits-model";

const NOT_READ = { text: "Not read", tone: "warn", look: false };
const quiet = (text: string) => ({ text, tone: "quiet", look: false });

describe("a row's status from its read", () => {
  const words = (data: number): RowSaid => ({ text: `${data} open`, tone: "quiet", look: false });
  const failed = (data: number | null): Read<number> => ({ state: "error", message: "HTTP 500", status: 500, data });

  it("holds its place while the read is on its way, and says when it failed", () => {
    expect(saidOf({ state: "loading" }, words)).toBe("loading");
    expect(saidOf(failed(null), words)).toEqual(NOT_READ);
  });

  it("keeps the last answer through a failed poll", () => {
    expect(saidOf(failed(5), words)).toEqual(quiet("5 open"));
  });

  it("calls no read of a project without its setup a failure", () => {
    expect(saidOf(failed(null), words, true)).toEqual(quiet("Not set up"));
    expect(saidOf({ state: "loading" }, words, true)).toEqual(quiet("Not set up"));
  });
});

describe("CI", () => {
  const mains = (...states: MainCiView["state"][]): MainCiView[] => states.map((state, index) => ({ repo: index === 0 ? null : `repo-${index}`, state }));

  it("asks for a look only while a main is red", () => {
    expect(ciStatus(mains("unread", "red"))).toEqual({ text: "main is red in repo-1", tone: "bad", look: true });
    expect(ciStatus(mains("green", "green"))).toEqual(quiet("main is green"));
  });

  it("never says green for what nobody read or measured", () => {
    expect(ciStatus(undefined)).toEqual(NOT_READ);
    expect(ciStatus(mains("green", "unread"))).toEqual(NOT_READ);
    expect(ciStatus([])).toEqual(quiet("Not checked"));
    expect(ciStatus(mains("unknown"))).toEqual(quiet("Not checked"));
    expect(ciStatus(mains("green", "unknown"))).toEqual(quiet("main is green in 1 of 2"));
  });
});

describe("the rows the overview answers", () => {
  const ownership = (contested: number[], github: "ok" | "unavailable" = "ok") =>
    ({ ownership: { contested, issues: [], sources: { github, leases: "ok" } } }) as unknown as DashboardOverview;

  it("ownership: the conflicts, and no all clear while a source is down", () => {
    expect(ownershipStatus(ownership([5]))).toEqual({ text: "1 conflict", tone: "bad", look: true });
    expect(ownershipStatus(ownership([5, 6]))).toMatchObject({ text: "2 conflicts" });
    expect(ownershipStatus(ownership([]))).toEqual(quiet("No conflicts"));
    expect(ownershipStatus(ownership([], "unavailable"))).toEqual(NOT_READ);
  });

  it("reconciliation: what is left over, of every kind", () => {
    const data = { reconciliation: { orphaned: ["/a"], prunable: ["/b"] }, unattributed: [{ worktree: "/c", owner: null, stateProblem: null }] } as unknown as DashboardOverview;
    expect(leftoversStatus(data)).toEqual({ text: "3 left over", tone: "warn", look: true });
    expect(leftoversStatus({ reconciliation: { orphaned: [], prunable: [] }, unattributed: [] } as unknown as DashboardOverview)).toEqual(quiet("Nothing left over"));
  });

  it("learnings: a count, zero too, and nothing invented when none was read", () => {
    expect(learningsStatus(0)).toEqual(quiet("0 open"));
    expect(learningsStatus(null)).toEqual(NOT_READ);
    expect(learningsStatus(undefined)).toEqual(NOT_READ);
  });
});

describe("usage", () => {
  const win = (label: string, percent: number | null, tone: LimitWindow["tone"] = "good"): LimitWindow => ({
    label,
    percent,
    tone,
    reset: null,
    resetsAt: null,
    expectedPercent: null,
    pace: null,
    paceTone: "neutral",
    runsOutAt: null,
  });
  const row = (tone: LimitRow["state"]["tone"], windows: LimitWindow[], over: Partial<LimitRow> = {}): LimitRow => ({
    provider: "claude",
    plan: null,
    state: { tone, text: "Within limits" },
    windows,
    note: null,
    readFailed: false,
    refusedBy: null,
    source: { kind: "none", text: "" },
    ...over,
  });

  it("says how much of which time is used", () => {
    expect(usageStatus([row("good", [win("Weekly", 41), win("Session (5h)", 3)])])).toEqual(quiet("41% of week"));
    expect(usageStatus([row("good", [win("5-hour", 12)])])).toEqual(quiet("12% of 5 hours"));
    expect(usageStatus([row("good", [win("7-day", 12)])])).toEqual(quiet("12% of week"));
    expect(usageStatus([row("good", [win("Premium", 12)])])).toEqual(quiet("12% used"));
  });

  it("asks for a look near a limit and at it", () => {
    expect(usageStatus([row("good", [win("Weekly", 10)]), row("warn", [win("Weekly", 80, "warn")])])).toEqual({ text: "80% of week", tone: "warn", look: true });
    expect(usageStatus([row("bad", [win("Weekly", 100, "bad")])])).toEqual({ text: "Limit reached", tone: "bad", look: true });
    const refused = win("5-hour", 60);
    expect(usageStatus([row("bad", [refused], { refusedBy: refused })])).toMatchObject({ text: "Limit reached", look: true });
  });

  it("gives no figure that says nothing of now", () => {
    expect(usageStatus([row("good", [win("Weekly", 41)], { readFailed: true })])).toEqual(NOT_READ);
    expect(usageStatus([row("neutral", [win("Weekly", 97, "neutral")])])).toEqual(quiet("No reading"));
    expect(usageStatus([])).toEqual(quiet("No limits known"));
  });
});

describe("evals and labels", () => {
  it("counts the proposals that wait for somebody", () => {
    const view = (problem: string | null): EvalProposalsView => ({ details: false, proposals: [], problems: [], problem });
    expect(evalsStatus(view(null))).toEqual(quiet("No proposals"));
    expect(evalsStatus(view("the store is locked"))).toEqual(NOT_READ);
  });

  it("asks for a look at a missing label, and gives no all clear for one nobody checked", () => {
    const view = (onRepo: boolean | null, problems: string[] = []): LabelsView =>
      ({ project: "acme", repo: "acme/widgets", problems, labels: [{ name: "ready", color: null, description: null, onRepo, usedBy: [{ loop: "ralph", role: "coder" }] }] }) as LabelsView;
    expect(labelsStatus(view(false))).toEqual({ text: "1 missing", tone: "warn", look: true });
    expect(labelsStatus(view(true))).toEqual(quiet("None missing"));
    expect(labelsStatus(view(null))).toEqual(NOT_READ);
    expect(labelsStatus(view(true, ["the config could not be read"]))).toEqual(NOT_READ);
  });
});

describe("agent rules", () => {
  const entry = (state: string, tone: MenuEntry["tone"]): MenuEntry => ({ sheet: "verifier", label: "Verifier", state, tone, available: true });

  it("asks for a look at a setup that is missing, not at a read that failed", () => {
    expect(rulesStatus([entry("not set up", "warn")])).toEqual({ text: "1 needs setup", tone: "warn", look: true });
    expect(rulesStatus([entry("unreadable", "bad")])).toEqual(NOT_READ);
    expect(rulesStatus([entry("…", "idle")])).toBe("loading");
  });
});

describe("the groups", () => {
  const calm = { ci: null, usage: null, ownership: null, reconciliation: null, rules: null, learnings: null, evals: null, labels: null };
  const ids = (...args: Parameters<typeof projectGroups>) => projectGroups(...args).map(({ title, rows }) => [title, rows.map((row) => row.id)]);
  const look: RowSaid = { text: "main is red", tone: "bad", look: true };

  it("have every page and no Needs a look while nothing does", () => {
    expect(ids(calm, { shown: true, said: null })).toEqual([
      ["Running", ["ci", "usage", "ownership", "reconciliation"]],
      ["Improving the agents", ["rules", "learnings", "evals"]],
      ["Setup", ["labels", "settings", "sleep"]],
    ]);
  });

  it("move a row that needs a look to the top, and only that one", () => {
    expect(ids({ ...calm, ci: look, labels: { ...look, tone: "warn" }, usage: { ...look, look: false }, evals: "loading" }, { shown: false, said: null })).toEqual([
      ["Needs a look", ["ci", "labels"]],
      ["Running", ["usage", "ownership", "reconciliation"]],
      ["Improving the agents", ["rules", "learnings", "evals"]],
      ["Setup", ["settings"]],
    ]);
  });
});
