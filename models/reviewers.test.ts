// @vitest-environment node
/**
 * The reviewer panel in `models.json` (loggd#3618): any number of reviewers,
 * each a runner and a model under the lineup's id rules, resolved like a
 * stage (loop, then `@reviewer`, then the project's default, then the
 * file's), and refused when it would bill the wrong plan — `opencode/…` is
 * Zen, billed apart from the Go plan, and no Anthropic model runs inside
 * opencode.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  BUILT_IN_REVIEWERS,
  MAX_REVIEWERS,
  ModelConfigError,
  collectProblems,
  resolveReviewers,
  reviewerProblems,
} from "./models";

const claude = { name: "claude", runner: "claude", model: "claude-opus-5-5", effort: "high", axes: ["correctness"] };
const go = { name: "opencode", runner: "opencode", model: "opencode-go/deepseek-v4.1-flash", axes: ["correctness"] };

describe("the shipped lineup", () => {
  it("has a valid default panel: Opus 5.5 at high effort, and DeepSeek V4.1 Flash on the Go plan with GLM 5.3 Flash behind it", () => {
    const config = JSON.parse(readFileSync(join(import.meta.dirname, "models.json"), "utf8"));
    expect(collectProblems(config)).toEqual([]);
    const { reviewers, source } = resolveReviewers({ config });
    expect(source).toBe("default");
    expect(reviewers.map((reviewer) => reviewer.runner).sort()).toEqual(["claude", "opencode"]);
    expect(reviewers.find((reviewer) => reviewer.runner === "claude")).toMatchObject({ model: "claude-opus-5-5", effort: "high", axes: ["correctness"] });
    expect(reviewers.find((reviewer) => reviewer.runner === "opencode")).toMatchObject({
      model: "opencode-go/deepseek-v4.1-flash",
      fallback: ["opencode-go/glm-5.3-flash"],
    });
    // The file and the built-in panel agree, so a host without the block runs the same panel.
    expect(reviewers).toEqual(BUILT_IN_REVIEWERS);
  });

  it("falls back to the built-in panel when no block names one, which is valid too", () => {
    expect(resolveReviewers({ config: {} })).toEqual({ reviewers: [...BUILT_IN_REVIEWERS], source: "built-in" });
    expect(reviewerProblems(BUILT_IN_REVIEWERS, "built-in")).toEqual([]);
  });
});

describe("resolution", () => {
  const config = {
    default: { reviewers: [claude] },
    "acme-app": {
      default: { reviewers: [go] },
      "@reviewer": { reviewers: [claude, go] },
      rev: { reviewers: [{ ...go, name: "kimi", model: "opencode-go/kimi-k3.1-pro" }] },
    },
  };

  it("takes the first block on the path that names reviewers", () => {
    expect(resolveReviewers({ config, project: "acme-app", loopName: "rev" })).toMatchObject({ source: "loop", reviewers: [{ name: "kimi" }] });
    expect(resolveReviewers({ config, project: "acme-app", loopName: "other" })).toMatchObject({ source: "role" });
    expect(resolveReviewers({ config, project: "other-app" })).toMatchObject({ source: "default", reviewers: [{ name: "claude" }] });
  });

  it("throws on a malformed panel rather than running a different one", () => {
    expect(() => resolveReviewers({ config: { default: { reviewers: [] } } })).toThrow(ModelConfigError);
  });

  it("is checked in every loop block by the validator", () => {
    const broken = { ...config, "acme-app": { ...config["acme-app"], rev: { reviewers: [{ ...go, model: "opencode/kimi-k3" }] } } };
    expect(collectProblems(broken).join("\n")).toMatch(/'acme-app\.rev'.*Zen/);
  });
});

describe("refusals", () => {
  const problems = (panel: unknown) => reviewerProblems(panel, "models.json 'default'");

  it("refuses an OpenCode Zen model, billed apart from the Go plan", () => {
    expect(problems([{ ...go, model: "opencode/kimi-k3" }]).join("\n")).toMatch(/OpenCode Go plan.*Zen/s);
  });

  it("refuses a Claude model inside opencode, even on the Go plan", () => {
    expect(problems([{ ...go, model: "opencode-go/claude-haiku-5-5" }]).join("\n")).toMatch(/Claude model inside opencode/);
  });

  it("refuses a provider/model id on the claude runner, under the lineup's id rule", () => {
    expect(problems([{ ...claude, model: "opencode-go/deepseek-v4.1-flash" }])).not.toEqual([]);
  });

  it("refuses repeated names, unknown runners and axes, stray keys, and an oversized panel", () => {
    expect(problems([claude, { ...go, name: "claude" }]).join("\n")).toMatch(/repeats 'claude'/);
    expect(problems([{ ...go, runner: "ocr" }]).join("\n")).toMatch(/not a harness this loop knows/);
    expect(problems([{ ...go, axes: ["spec"] }]).join("\n")).toMatch(/axes must be/);
    expect(problems([{ ...go, temperature: 0 }])).not.toEqual([]);
    const many = Array.from({ length: MAX_REVIEWERS + 1 }, (_, index) => ({ ...go, name: `r${index}` }));
    expect(problems(many).join("\n")).toMatch(new RegExp(`the most is ${MAX_REVIEWERS}`));
  });

  it("takes fallback models on the same runner, under the same plan rules as the first", () => {
    expect(problems([{ ...go, fallback: ["opencode-go/glm-5.3-flash", "opencode-go/kimi-k3.1-pro"] }])).toEqual([]);
    expect(resolveReviewers({ config: { default: { reviewers: [{ ...go, fallback: ["opencode-go/glm-5.3-flash"] }] } } }).reviewers[0]!.fallback)
      .toEqual(["opencode-go/glm-5.3-flash"]);
    expect(problems([{ ...go, fallback: ["opencode/glm-5.3"] }]).join("\n")).toMatch(/fallback\[0\].*Zen/);
    expect(problems([{ ...go, fallback: ["opencode-go/claude-haiku-5-5"] }]).join("\n")).toMatch(/fallback\[0\].*Claude model inside opencode/);
    for (const fallback of [[], [go.model], ["a/b", "a/b"], ["a/b", "c/d", "e/f"], "opencode-go/glm-5.3-flash"]) {
      expect(problems([{ ...go, fallback }]).join("\n")).toMatch(/fallback must be a list of 1 to 2 distinct model ids/);
    }
  });

  it("refuses an empty or missing panel", () => {
    expect(problems([])).toHaveLength(1);
    expect(problems("claude")).toHaveLength(1);
  });
});
