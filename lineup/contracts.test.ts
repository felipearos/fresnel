import { describe, expect, it } from "vitest";

import { lineupIssues } from "./contracts";

const STAGES = ["orchestrator", "executor", "mapper", "review.standards", "review.spec"];
const scope = { project: "acme", loop: "night", ownBlock: true };
const shared = { ...scope, ownBlock: false };

describe("lineupIssues", () => {
  it("ties a field problem on the loop's own block to its stage and drops the block prefix", () => {
    const problem = "models.json 'acme.night' 'executor.model' is 'sonnet', an Agent-tool alias, but the executor needs a full id.";
    expect(lineupIssues([problem], STAGES, scope)).toEqual([
      {
        stage: "executor",
        field: "model",
        message: "Model is 'sonnet', an Agent-tool alias, but the executor needs a full id.",
        problem,
      },
    ]);
  });

  it("reads a nested stage name and a field that shares a prefix with another", () => {
    const [issue] = lineupIssues(
      ["models.json 'acme.default' 'review.spec.fallbackEfforts' names 'x', which is not a configured Codex fallback."],
      STAGES,
      shared,
    );
    expect([issue!.stage, issue!.field]).toEqual(["review.spec", "fallbackEfforts"]);
    expect(issue!.message).toMatch(/^Fallback effort names 'x'/);
  });

  it("places a missing stage and a stage the role does not run", () => {
    const issues = lineupIssues(
      [
        "models.json 'acme.night' is missing 'mapper'. A block is a complete lineup — name all 5 stages.",
        "models.json 'acme.night' names 'review.spec', which a triager loop does not run. Its stages are: orchestrator.",
      ],
      STAGES,
      scope,
    );
    expect(issues.map((issue) => [issue.stage, issue.message])).toEqual([
      ["mapper", "This stage is not set in the lineup."],
      ["review.spec", "A triager loop does not run this stage."],
    ]);
  });

  it("pins a default block's problem only on a loop that reads the default", () => {
    const problem = "models.json 'default' 'mapper.model' must be a non-empty string.";
    expect(lineupIssues([problem], STAGES, shared)[0]!.stage).toBe("mapper");
    expect(lineupIssues([problem], STAGES, scope)[0]!.stage).toBeNull();
  });

  it("leaves another loop's block, an unknown stage and a whole-file problem unplaced, wording intact", () => {
    const problems = [
      "models.json 'acme.other' 'executor.model' must be a non-empty string.",
      "models.json 'acme.night' 'code-context.model' must be a non-empty string.",
      "models.json has no 'default' block. Every loop falls back to it.",
    ];
    expect(lineupIssues(problems, STAGES, scope)).toEqual(
      problems.map((problem) => ({ stage: null, field: null, message: problem, problem })),
    );
  });
});
