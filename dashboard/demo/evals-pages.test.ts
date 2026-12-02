/**
 * The demo's Evals tab fixtures (`evals-pages.ts`), read the way the page
 * reads them: through the tab's own model (`ui/evals-model.ts`) and the
 * `eval-patch` projection. Pins that the showcase project draws every state
 * the screens can, that the other projects differ and one of them is empty,
 * and that nothing depends on anything but the context: no clock of its own,
 * no stamp ahead of the request.
 *
 * Pure functions only: nothing is spawned, so no `subprocessSuite`.
 */
import { describe, expect, it } from "vitest";
import { EVAL_AXES } from "../contracts";
import type { EvalProposalKind, EvalProposalStatus, EvalRunView, EvalSetGrader, LoopRole } from "../contracts";
import { evalPatchOf } from "../route-table";
import { proposalOpensPr, qualityCostPlot, runHeadline, runProgress, runStatus, saturationNote, setupChecklist, suggestionLine } from "../ui/evals-model";
import { demoEvalInbox, demoEvalPatches, demoEvalProposals, demoEvalSet, demoEvalSetCase, demoEvalSuggestions, demoEvals, demoEvalsProfile } from "./evals-pages";
import { SHOWCASE_ID, type DemoPageContext } from "./page-context";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");

const ROSTER: { name: string; role: LoopRole }[] = [
  { name: "ralph", role: "coder" },
  { name: "rafa", role: "coder" },
  { name: "tria", role: "triager" },
  { name: "clara", role: "clerk" },
];

const contextOf = (id: string, overrides: Partial<DemoPageContext> = {}): DemoPageContext => ({
  id,
  path: `/home/demo/${id}`,
  repo: `example-org/${id}`,
  baseBranch: "main",
  tracker: { kind: "github", prefix: "#", link: `https://github.com/example-org/${id}/issues/{n}` },
  roster: ROSTER,
  nowMs: NOW,
  ...overrides,
});

/** The demo world's projects besides the showcase, as `world.ts` names them. */
const WORLD_IDS = ["tiny-cli", "acme-shop", "storefront", "pocket", "ledger-api", "legacy-portal", "new-docs"];

const showcase = contextOf(SHOWCASE_ID);

/** Every view of one project, as the tab reads them. */
const everything = (context: DemoPageContext) => ({
  evals: demoEvals(context),
  patches: demoEvalPatches(context),
  set: demoEvalSet(context),
  suggestions: demoEvalSuggestions(context),
  inbox: demoEvalInbox(context),
  proposals: demoEvalProposals(context),
});

const seen = <T>(values: Iterable<T>): Set<T> => new Set(values);

describe("the showcase project's runs", () => {
  const view = demoEvals(showcase);
  const cases = view.runs.flatMap((run) => run.cases);
  const cells = cases.flatMap((entry) => entry.arms);

  it("shows every run status, kind and source", () => {
    expect(seen(view.runs.map((run) => runStatus(run).label))).toEqual(seen(["Starting", "Running", "Stopped", "Stopped, resumable", "Hit the batch cap", "Finished"]));
    expect(seen(view.runs.map((run) => run.kind))).toEqual(seen<EvalRunView["kind"]>(["eval", "backtest", "nightly"]));
    expect(seen(view.runs.map((run) => run.source.kind))).toEqual(seen<EvalRunView["source"]["kind"]>(["pr", "clerk", "set"]));
    expect(view.runs.some((run) => run.source.kind === "pr" && run.source.ticket === null)).toBe(true);
    expect(view.runs.some((run) => run.source.kind === "pr" && run.source.ticket !== null)).toBe(true);
    expect(view.runs.some((run) => run.source.kind === "set" && run.source.unrunnable.length > 0)).toBe(true);
    expect(view.runs.some((run) => run.source.kind === "set" && run.source.version === null)).toBe(true);
    expect(view.runs.some((run) => run.resolved === null)).toBe(true);
    expect(view.runs.some((run) => run.panel.length === 0)).toBe(true);
    expect(view.runs.some((run) => !run.running && run.problem === null && run.cases.length === 0)).toBe(true);
    // A running run with a known plan counts its cases against it.
    expect(view.runs.some((run) => { const progress = runProgress(run); return progress !== null && progress.total !== null && progress.done > 0 && progress.done < progress.total; })).toBe(true);
    expect(view.problem).toBeNull();
  });

  it("is newest first, with ids no two runs share", () => {
    const started = view.runs.map((run) => Date.parse(run.startedAt));
    expect(started).toEqual([...started].sort((x, y) => y - x));
    expect(seen(view.runs.map((run) => run.id)).size).toBe(view.runs.length);
    for (const run of view.runs) {
      if (run.finishedAt !== null) expect(Date.parse(run.finishedAt)).toBeGreaterThanOrEqual(Date.parse(run.startedAt));
      if (run.running) expect(run.finishedAt).toBeNull();
    }
  });

  it("shows every outcome, reference, grader and objective result a case can carry", () => {
    expect(seen(cells.map((cell) => cell.outcome))).toEqual(seen([null, "green-pr", "failed", "timed-out", "not-run"]));
    expect(seen(cells.map((cell) => cell.objective))).toEqual(seen([null, "pass", "fail", "pending"]));
    expect(seen(cases.map((entry) => entry.reference))).toEqual(seen([null, "person", "loop", "mixed"]));
    expect(seen(cases.map((entry) => entry.grade?.grader ?? null))).toEqual(seen([null, "tests", "check", "judge-only"]));
    expect(seen(cases.flatMap((entry) => (entry.grade === null ? [] : [entry.grade.noEvidence])))).toEqual(seen([true, false]));
    expect(seen(cases.flatMap((entry) => entry.judges.map((judge) => judge.status)))).toEqual(seen(["ok", "unavailable"]));
    expect(cases.some((entry) => entry.ranking === null)).toBe(true);
    expect(cases.some((entry) => entry.ranking !== null && entry.ranking.some((tier) => tier.length > 1))).toBe(true);
    expect(seen(cases.map((entry) => entry.contestedRule)).size).toBeGreaterThanOrEqual(3);
    for (const blank of ["gates", "heldOut", "findings", "rounds", "wallSeconds", "tokens", "costUsd", "judge"] as const) {
      expect(cells.some((cell) => cell[blank] === null), blank).toBe(true);
      expect(cells.some((cell) => cell[blank] !== null), blank).toBe(true);
    }
  });

  it("scores and contests every axis", () => {
    for (const axis of EVAL_AXES) {
      expect(cases.some((entry) => entry.contested.some((contested) => contested.axis === axis)), axis).toBe(true);
      expect(cells.some((cell) => cell.axes.some((judge) => judge.scores[axis] !== null)), axis).toBe(true);
      expect(view.runs.some((run) => run.repeated.some((entry) => entry.axes[axis] !== null)), axis).toBe(true);
    }
    // The review axis has no answer for work with one head.
    expect(cells.some((cell) => cell.axes.some((judge) => judge.scores.review === null))).toBe(true);
    expect(view.runs.some((run) => run.repeated.some((entry) => entry.first.rank === null))).toBe(true);
    expect(view.runs.some((run) => run.repeated.some((entry) => entry.first.rank?.tied === true))).toBe(true);
    for (const cell of cells) {
      for (const judge of cell.axes) {
        for (const score of Object.values(judge.scores)) if (score !== null) expect(score >= 1 && score <= 5).toBe(true);
      }
    }
  });

  it("keeps each run's totals in step with its cases", () => {
    for (const run of view.runs) {
      for (const total of run.totals) {
        const mine = run.cases.flatMap((entry) => entry.arms.filter((cell) => cell.arm === total.arm));
        expect(total.ran).toBe(mine.filter((cell) => cell.outcome !== "not-run").length);
        expect(total.green).toBe(mine.filter((cell) => cell.outcome === "green-pr").length);
        expect(total.wins).toBeLessThanOrEqual(total.judged);
      }
      // The reference ran no trial, so it has no total.
      expect(run.totals.some((total) => total.arm === "a")).toBe(false);
      expect(run.arms.map((arm) => arm.name)).toEqual(run.cases.length === 0 ? run.arms.map((arm) => arm.name) : run.totals.map((total) => total.arm));
    }
  });

  it("gives the plot dollars, tokens, an unknown cost and a partial one, and enough arms to read", () => {
    const plots = view.runs.flatMap((run) => { const plot = qualityCostPlot(run); return plot === null ? [] : [plot]; });
    expect(seen(plots.map((plot) => plot.unit))).toEqual(seen(["usd", "tokens"]));
    expect(plots.some((plot) => plot.anyUnknownCost)).toBe(true);
    expect(plots.some((plot) => plot.points.some((point) => point.costPartial))).toBe(true);
    expect(plots.some((plot) => plot.points.some((point) => point.quality === null && point.heldOut !== null))).toBe(true);
    expect(Math.max(...plots.map((plot) => plot.points.length))).toBeGreaterThanOrEqual(6);
    expect(seen(view.runs.flatMap((run) => { const headline = runHeadline(run); return headline === null ? [] : [headline.tone]; })).size).toBeGreaterThanOrEqual(2);
  });

  it("shows every analysis, noise, guardrail and judge-accuracy state", () => {
    const analyses = view.runs.map((run) => (run.analysis === null ? "none" : run.analysis.status === "unavailable" ? "unavailable" : run.analysis.improvements.length === 0 ? "no ideas" : "ideas"));
    expect(seen(analyses)).toEqual(seen(["none", "unavailable", "no ideas", "ideas"]));
    expect(seen(view.runs.map((run) => run.noise?.state ?? null))).toEqual(seen([null, "fresh", "stale", "missing"]));
    const verdicts = view.runs.flatMap((run) => run.noise?.gaps ?? []).flatMap((gap) => [gap.objective.verdict, gap.judge.verdict]);
    expect(seen(verdicts)).toEqual(seen([null, "within", "beyond", "stale", "no-floor"]));
    const floors = view.runs.flatMap((run) => (run.noiseFloor === null ? [] : [`${run.noiseFloor.stored ? "stored" : "not stored"}${run.running ? ", running" : ""}`]));
    expect(seen(floors)).toEqual(seen(["stored", "not stored", "not stored, running"]));
    const goals = view.runs.flatMap((run) => run.guardrails?.goals ?? []);
    expect(seen(goals.map((goal) => `${goal.goal} ${goal.pass}`))).toEqual(seen(["quality true", "quality false", "cost true", "cost false"]));
    expect(view.runs.some((run) => run.guardrails !== null && run.guardrails.goals.length === 0)).toBe(true);
    for (const goal of goals) expect(goal.pass).toBe(goal.conditions.every((condition) => condition.pass));
    const accuracy = view.runs.flatMap((run) => (run.judgeAccuracy === null ? [] : [run.judgeAccuracy]));
    expect(accuracy.some((entry) => entry.overall.total > 0 && entry.contested > 0)).toBe(true);
    expect(accuracy.some((entry) => entry.overall.total === 0 && entry.contested > 0)).toBe(true);
    expect(accuracy.some((entry) => entry.overall.total === 0 && entry.contested === 0)).toBe(true);
  });

  it("names only loops of the project's roster", () => {
    const loops = ROSTER.map((loop) => loop.name);
    expect(view.clerks).toEqual(["clara"]);
    for (const run of view.runs) if (run.source.kind === "clerk") expect(loops).toContain(run.source.clerk);
    for (const entry of demoEvalInbox(showcase).entries) {
      if (entry.recommendedBy.kind === "agent") expect([...loops, "improver"]).toContain(entry.recommendedBy.name);
      const clerk = /^clerk (\S+),/.exec(entry.source);
      if (clerk !== null) expect(loops).toContain(clerk[1]);
    }
    // A project with no clerk offers no clerk source, and one with no loop still has an inbox.
    const bare = contextOf(SHOWCASE_ID, { roster: [] });
    expect(demoEvals(bare).clerks).toEqual([]);
    expect(demoEvalInbox(bare).entries.every((entry) => !entry.source.startsWith("clerk "))).toBe(true);
  });
});

describe("the showcase project's patches", () => {
  const view = demoEvalPatches(showcase);
  const runs = demoEvals(showcase).runs;

  it("holds a patch the eval-patch projection finds for the newest runs' trials", () => {
    expect(view.enabled).toBe(true);
    expect(view.omitted).toBeGreaterThan(0);
    expect(seen(view.patches.map((patch) => patch.truncated))).toEqual(seen([true, false]));
    const trials = runs.slice(0, 4).flatMap((run) => run.cases.flatMap((entry) => entry.arms.filter((cell) => cell.arm !== "a" && cell.outcome !== "not-run").map((cell) => ({ run: run.dir, case: entry.key, arm: cell.arm }))));
    expect(trials.length).toBeGreaterThan(10);
    for (const trial of trials) {
      const found = evalPatchOf(view, new URLSearchParams(trial));
      expect(found.found, `${trial.run}/${trial.case}/${trial.arm}`).toBe(true);
      if (found.found) expect(String(found.body)).toContain("diff --git");
    }
    expect(evalPatchOf(view, new URLSearchParams({ run: "eval-0", case: "nope", arm: "x" })).found).toBe(false);
  });

  it("names a run, case and arm the Runs screen lists, once each", () => {
    for (const patch of view.patches) {
      const run = runs.find((entry) => entry.dir === patch.run);
      expect(run?.cases.find((entry) => entry.key === patch.case)?.arms.some((cell) => cell.arm === patch.arm && cell.arm !== "a")).toBe(true);
    }
    expect(seen(view.patches.map((patch) => `${patch.run}/${patch.case}/${patch.arm}`)).size).toBe(view.patches.length);
  });
});

describe("the showcase project's test set", () => {
  const view = demoEvalSet(showcase);

  it("shows every status, grader and saturation state, in quantity", () => {
    expect(view.cases.length).toBeGreaterThanOrEqual(30);
    expect(seen(view.cases.map((row) => row.status))).toEqual(seen(["active", "saturated", "retired"]));
    expect(seen(view.cases.flatMap((row) => row.graders))).toEqual(seen<EvalSetGrader>(["held-out tests", "check", "gates"]));
    expect(view.cases.some((row) => row.graders.length === 1 && row.graders[0] === "gates")).toBe(true);
    expect(view.cases.some((row) => saturationNote(row) !== null)).toBe(true);
    expect(view.cases.some((row) => row.status !== "retired" && row.saturation === null)).toBe(true);
    expect(view.cases.some((row) => row.saturation?.saturated === false)).toBe(true);
    expect(view.cases.some((row) => row.lastRun === null)).toBe(true);
    expect(view.cases.some((row) => row.tags.length === 0)).toBe(true);
    expect(view.cases.some((row) => row.prs.length > 1)).toBe(true);
    expect(seen(view.cases.map((row) => row.repo)).size).toBeGreaterThan(1);
    expect(seen(view.cases.map((row) => row.id)).size).toBe(view.cases.length);
    for (const row of view.cases) expect(row.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(view.problem).toBeNull();
  });

  it("carries the curation a relaying project shares, long and empty alike", () => {
    expect(view.details).toBe(true);
    expect(view.cases.every((row) => typeof row.reason === "string" && typeof row.notes === "string")).toBe(true);
    expect(view.cases.some((row) => row.notes === "")).toBe(true);
    expect(view.cases.some((row) => (row.reason ?? "").length > 300)).toBe(true);
    for (const row of view.cases) expect(row.calibrations).toBe(row.calibration?.length);
    const verdicts = view.cases.flatMap((row) => row.calibration ?? []);
    for (const axis of EVAL_AXES) expect(verdicts.some((verdict) => verdict.axis === axis), axis).toBe(true);
    for (const verdict of verdicts) expect(verdict.arms).toContain(verdict.preferred);
  });

  it("points each last run and calibration suggestion at a run the Runs screen lists", () => {
    const runs = demoEvals(showcase).runs;
    for (const row of view.cases) {
      if (row.lastRun === null) continue;
      const run = runs.find((entry) => entry.id === row.lastRun?.run);
      expect(run?.source.kind).toBe("set");
      expect(run?.startedAt).toBe(row.lastRun.startedAt);
    }
    expect(view.calibrationSuggestions.length).toBeGreaterThan(0);
    for (const suggestion of view.calibrationSuggestions) {
      const entry = runs.find((run) => run.id === suggestion.run)?.cases.find((candidate) => candidate.key === suggestion.id);
      expect(entry?.contested).toEqual(suggestion.contested);
    }
    const counts = view.calibrationSuggestions.map((suggestion) => suggestion.calibrations);
    expect(counts).toEqual([...counts].sort((x, y) => x - y));
  });

  it("has a stale noise floor, so the setup checklist still shows", () => {
    expect(view.noiseFloor.state).toBe("stale");
    expect(view.noiseFloor.drift?.share).toBeGreaterThan(view.noiseFloor.staleShare);
    expect(setupChecklist(view, demoEvals(showcase).runs)?.map((step) => step.state)).toEqual(["done", "partial", "todo", "done"]);
  });

  it("answers a case's edit form, and null for an id the set does not hold", () => {
    const row = view.cases[0]!;
    expect(demoEvalSetCase(showcase, row.id)).toEqual({ id: row.id, tags: row.tags, reason: row.reason, notes: row.notes });
    expect(demoEvalSetCase(showcase, "no-such-case")).toBeNull();
    expect(demoEvalSetCase(showcase, "")).toBeNull();
  });
});

describe("the showcase project's suggestions, inbox and proposals", () => {
  it("ranks suggestions on every signal the ranker has", () => {
    const view = demoEvalSuggestions(showcase);
    expect(view.suggestions.length).toBeGreaterThanOrEqual(20);
    // A row's link opens the pull request in the repository the row names, a second repository's included.
    for (const row of view.suggestions) expect(row.url).toBe(`https://github.com/${row.repo}/pull/${row.pr}`);
    expect(new Set(view.suggestions.map((row) => row.repo)).size).toBeGreaterThan(1);
    expect(seen(view.suggestions.flatMap((row) => row.reasons.map((reason) => reason.signal)))).toEqual(seen(["blocked", "parked", "reverted", "reviewRounds", "doctor", "slow", "finishedByPerson"]));
    const scores = view.suggestions.map((row) => row.score);
    expect(scores).toEqual([...scores].sort((x, y) => y - x));
    expect(view.suggestions.some((row) => row.tickets.length === 0)).toBe(true);
    expect(view.suggestions.some((row) => row.tickets.length > 1)).toBe(true);
    expect(view.suggestions.some((row) => row.reasons.length === 0)).toBe(true);
    expect(view.suggestions.some((row) => row.title.length > 120)).toBe(true);
    expect(seen(view.suggestions.map((row) => `${row.repo}#${row.pr}`)).size).toBe(view.suggestions.length);
    expect(view.missing.length).toBeGreaterThan(0);
    expect(view.version).toBe(demoEvalSet(showcase).version);
    expect(view.pending).toBeUndefined();
  });

  it("fills the inbox with every kind of recommendation, oldest first", () => {
    const view = demoEvalInbox(showcase);
    expect(view.entries.length).toBeGreaterThanOrEqual(12);
    expect(seen(view.entries.map((entry) => entry.recommendedBy.kind))).toEqual(seen(["agent", "person"]));
    expect(seen(view.entries.map((entry) => entry.source.split(/[ (#,]/)[0]))).toEqual(seen(["PR", "test", "clerk"]));
    expect(view.entries.some((entry) => entry.trials === null)).toBe(true);
    expect(view.entries.some((entry) => entry.trials !== null && entry.trials > 100)).toBe(true);
    expect(view.entries.some((entry) => entry.reason === "")).toBe(true);
    expect(view.entries.some((entry) => entry.reason.length > 300)).toBe(true);
    for (const entry of view.entries) if (entry.trials !== null) expect(entry.trials % (entry.arms.length * (1 + entry.repeats))).toBe(0);
    const added = view.entries.map((entry) => Date.parse(entry.addedAt));
    expect(added).toEqual([...added].sort((x, y) => x - y));
    expect(seen(view.entries.map((entry) => entry.id)).size).toBe(view.entries.length);
  });

  it("shows every proposal kind at every status it can reach", () => {
    const view = demoEvalProposals(showcase);
    const kinds: EvalProposalKind[] = ["prompt-overlay", "lineup", "judge-prompt", "analyst-prompt", "case", "check", "retire-suggestion"];
    const statuses: EvalProposalStatus[] = ["proposed", "subset-run", "full-run", "passed", "failed", "suggested", "confirmed"];
    expect(view.proposals.length).toBeGreaterThanOrEqual(20);
    expect(seen(view.proposals.map((row) => row.kind))).toEqual(seen(kinds));
    expect(seen(view.proposals.map((row) => row.status))).toEqual(seen(statuses));
    expect(seen(view.proposals.map((row) => row.goal))).toEqual(seen(["quality", "cost"]));
    for (const row of view.proposals) {
      const onSet = row.kind === "case" || row.kind === "check" || row.kind === "retire-suggestion";
      // A test-set proposal is confirmed by an operator; every other kind is settled by its runs.
      expect(onSet).toBe(row.status === "suggested" || row.status === "confirmed");
      expect(row.verdict !== null).toBe(row.status === "passed" || row.status === "failed");
      if (row.verdict !== null) expect(row.verdict.pass).toBe(row.status === "passed");
      if (row.verdict !== null) expect(row.verdict.pass).toBe(row.verdict.conditions.every((condition) => condition.pass));
      if (row.runs.full !== null && row.kind !== "judge-prompt" && row.kind !== "analyst-prompt") expect(row.runs.subset).not.toBeNull();
      expect(suggestionLine(row)).not.toBe("");
    }
    expect(view.proposals.some((row) => proposalOpensPr(row))).toBe(true);
    expect(seen(view.proposals.flatMap((row) => (row.suggestion === undefined ? [] : [row.suggestion.kind])))).toEqual(seen(["case", "check", "retire-suggestion"]));
    expect(view.proposals.some((row) => row.target !== undefined && row.suggestion === undefined)).toBe(true);
    expect(view.proposals.some((row) => row.answers !== undefined && row.answers.length === 0)).toBe(true);
    expect(view.proposals.some((row) => row.rationale === "")).toBe(true);
    expect(view.proposals.some((row) => row.reason !== null)).toBe(true);
    expect(view.problems.length).toBeGreaterThan(0);
    expect(view.details).toBe(true);
    const created = view.proposals.map((row) => Date.parse(row.createdAt));
    expect(created).toEqual([...created].sort((x, y) => y - x));
    expect(seen(view.proposals.map((row) => row.id)).size).toBe(view.proposals.length);
  });

  it("names runs and cases the other screens list", () => {
    const runs = seen(demoEvals(showcase).runs.map((run) => run.id));
    const cases = seen(demoEvalSet(showcase).cases.map((row) => row.id));
    for (const row of demoEvalProposals(showcase).proposals) {
      for (const run of [row.run, row.runs.subset, row.runs.full]) if (run !== null) expect(runs.has(run), run).toBe(true);
      if (row.suggestion !== undefined && row.suggestion.kind !== "case") expect(cases.has(row.suggestion.case), row.suggestion.case).toBe(true);
    }
  });
});

describe("the other projects", () => {
  it("spread over all four profiles, and the one not set up has no set", () => {
    const profiles = WORLD_IDS.map((id) => demoEvalsProfile(contextOf(id)));
    expect(seen(profiles)).toEqual(seen(["empty", "starting", "steady", "drifting"]));
    expect(demoEvalsProfile(contextOf("new-docs"))).toBe("empty");
    expect(profiles.filter((profile) => profile === "empty")).toHaveLength(1);
    expect(demoEvalsProfile(showcase)).toBe("showcase");
  });

  it("draw the empty screens on the empty profile", () => {
    const empty = everything(contextOf("new-docs"));
    expect(empty.evals).toMatchObject({ runs: [], history: { trialSeconds: null, trialTokens: null, trials: 0 }, relayPatches: false, problem: null });
    expect(empty.patches).toEqual({ enabled: false, patches: [], omitted: 0, problem: null });
    expect(empty.set).toMatchObject({ version: null, cases: [], noiseFloor: { state: "missing", floor: null, drift: null }, calibrationSuggestions: [], problem: null });
    expect(empty.inbox).toEqual({ entries: [], problem: null });
    expect(empty.proposals).toEqual({ details: false, proposals: [], problems: [], problem: null });
    // Suggestions are where a set starts, so they are the one screen with rows.
    expect(empty.suggestions.suggestions.length).toBeGreaterThan(0);
    expect(empty.suggestions.version).toBeNull();
    expect(demoEvalSetCase(contextOf("new-docs"), "retry-webhook-backoff")).toBeNull();
  });

  it("between them show the states the showcase cannot: a first read, an unreadable inbox, summary-only rows", () => {
    const by = (profile: string) => everything(contextOf(WORLD_IDS.find((id) => demoEvalsProfile(contextOf(id)) === profile)!));
    const starting = by("starting");
    expect(starting.suggestions).toMatchObject({ pending: true, suggestions: [] });
    expect(setupChecklist(starting.set, starting.evals.runs)?.map((step) => step.state)).toEqual(["partial", "partial", "todo", "todo"]);
    expect(starting.evals.runs.map((run) => runStatus(run).label)).toEqual(["Starting", "Finished"]);

    const steady = by("steady");
    expect(steady.set.noiseFloor.state).toBe("fresh");
    // Past its setup: no checklist left to draw.
    expect(setupChecklist(steady.set, steady.evals.runs)).toBeNull();
    expect(steady.evals.runs.every((run) => runStatus(run).label === "Finished")).toBe(true);
    expect(steady.patches.enabled).toBe(true);

    const drifting = by("drifting");
    expect(drifting.inbox.entries).toEqual([]);
    expect(drifting.inbox.problem).not.toBeNull();
    expect(drifting.set.details).toBe(false);
    expect(drifting.set.cases.every((row) => !("reason" in row) && !("notes" in row) && !("calibration" in row))).toBe(true);
    expect(drifting.proposals.details).toBe(false);
    expect(drifting.proposals.proposals.every((row) => !("rationale" in row) && !("answers" in row) && !("target" in row) && !("suggestion" in row))).toBe(true);
    expect(drifting.patches.enabled).toBe(false);
    expect(drifting.evals.relayPatches).toBe(false);
    expect(drifting.suggestions.missing.length).toBeGreaterThan(0);
    expect(drifting.set.noiseFloor.state).toBe("stale");
    // The edit form reads the host, so it answers whether or not the project relays details.
    expect(demoEvalSetCase(contextOf(WORLD_IDS.find((id) => demoEvalsProfile(contextOf(id)) === "drifting")!), drifting.set.cases[0]!.id)?.reason).not.toBe("");
  });

  it("are smaller than the showcase and differ from each other", () => {
    const big = everything(showcase);
    const answers = WORLD_IDS.map((id) => JSON.stringify(everything(contextOf(id))));
    expect(seen(answers).size).toBe(WORLD_IDS.length);
    for (const id of WORLD_IDS) {
      const small = everything(contextOf(id));
      expect(small.evals.runs.length).toBeLessThan(big.evals.runs.length);
      expect(small.set.cases.length).toBeLessThan(big.set.cases.length);
      // Each project's rows are about its own repository.
      for (const row of small.set.cases) expect(row.repo).toBe(`example-org/${id}`);
      for (const patch of small.patches.patches) expect(small.evals.runs.some((run) => run.dir === patch.run)).toBe(true);
    }
  });
});

describe("every project's answer", () => {
  const ids = [SHOWCASE_ID, ...WORLD_IDS, "a-project-added-later"];

  it("is the same for the same context", () => {
    for (const id of ids) expect(JSON.stringify(everything(contextOf(id)))).toBe(JSON.stringify(everything(contextOf(id))));
  });

  it("moves with the clock and nothing else", () => {
    const later = contextOf(SHOWCASE_ID, { nowMs: NOW + 36 * 3_600_000 });
    const shift = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (stamp) => new Date(Date.parse(stamp) + 36 * 3_600_000).toISOString());
    expect(JSON.stringify(everything(later))).toBe(shift(JSON.stringify(everything(showcase))));
  });

  it("carries no stamp ahead of the request", () => {
    for (const id of ids) {
      const stamps = JSON.stringify(everything(contextOf(id))).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g) ?? [];
      if (id === SHOWCASE_ID) expect(stamps.length).toBeGreaterThan(100);
      for (const stamp of stamps) expect(Date.parse(stamp)).toBeLessThanOrEqual(NOW);
    }
  });

  it("holds no emoji and no name but the placeholder organisation's", () => {
    for (const id of ids) {
      const text = JSON.stringify(everything(contextOf(id)));
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      for (const repo of text.match(/[\w.-]+\/[\w.-]+(?=#|\/pull\/)/g) ?? []) expect(repo.startsWith("example-org/") || repo.startsWith("github.com/")).toBe(true);
    }
  });
});
