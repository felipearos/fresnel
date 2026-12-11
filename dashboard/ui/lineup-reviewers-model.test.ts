import { describe, expect, it } from "vitest";

import type { JsonObject } from "../../lineup/contracts";
import {
  addReviewer,
  axesOf,
  changedPanels,
  isReviewersProblem,
  moveReviewer,
  parseFallback,
  removeReviewer,
  reviewersOf,
  updateReviewer,
  withReviewers,
  type ReviewerEntry,
} from "./lineup-reviewers-model";

const claude: ReviewerEntry = { name: "claude", runner: "claude", model: "claude-opus-5-5", effort: "high", axes: ["correctness"] };
const go: ReviewerEntry = {
  name: "opencode",
  runner: "opencode",
  model: "opencode-go/deepseek-v4.1-flash",
  axes: ["correctness", "standards"],
  fallback: ["opencode-go/glm-5.3-flash"],
};

const stages = (): JsonObject => ({
  orchestrator: { runner: "claude", model: "claude-opus-5", effort: "medium" },
  executor: { runner: "opencode", model: "opencode-go/kimi-k3" },
  review: { standards: { runner: "claude", model: "opus" }, spec: { runner: "claude", model: "opus" } },
});

const draft = (): JsonObject => ({
  default: { ...stages(), reviewers: [claude, go] },
  ralph: { ...stages(), executor: { runner: "codex", model: "gpt-6-luna" } },
});

describe("reading a block's panel", () => {
  it("is null when the block names no panel", () => {
    expect(reviewersOf(stages())).toBeNull();
  });

  it("reads the entries in the file's key order", () => {
    const block = { reviewers: [{ axes: ["standards"], model: "m", fallback: ["f"], name: "a", runner: "codex", effort: "low" }] };
    const entry = (reviewersOf(block) ?? [])[0] ?? {};
    expect(entry).toEqual({ name: "a", runner: "codex", model: "m", effort: "low", axes: ["standards"], fallback: ["f"] });
    expect(Object.keys(entry)).toEqual(["name", "runner", "model", "effort", "axes", "fallback"]);
  });

  it("keeps what it can of junk, since refusing is the validator's job", () => {
    expect(reviewersOf({ reviewers: "nope" })).toEqual([]);
    expect(reviewersOf({ reviewers: [7, { name: 3, runner: "claude", axes: ["correctness", 1] }] })).toEqual([
      { name: "", runner: "claude", model: "", axes: ["correctness"] },
    ]);
  });

  it("leaves an absent axes absent through every edit, reading it as the resolver does", () => {
    // `axes` is optional in models.json; writing [] over it would be refused.
    const bare = { name: "claude", runner: "claude", model: "claude-opus-5-5", effort: "high" };
    const block = { reviewers: [bare, { ...bare, name: "second" }] };
    const entries = reviewersOf(block)!;
    expect(entries[0]).toEqual(bare);
    expect(axesOf(entries[0]!)).toEqual(["correctness"]);
    const edited = updateReviewer(moveReviewer(entries, 1, -1), 0, { model: "claude-sonnet-5-5" });
    const written = withReviewers({ default: block }, "default", edited).default as JsonObject;
    expect(written.reviewers).toEqual([{ ...bare, name: "second", model: "claude-sonnet-5-5" }, bare]);
    expect(updateReviewer(entries, 0, { axes: ["correctness", "standards"] })[0]!.axes).toEqual(["correctness", "standards"]);
  });
});

describe("writing a block's panel into the draft", () => {
  it("sets one block's panel and leaves every other block deep-equal, keys in place", () => {
    const before = draft();
    const next = withReviewers(before, "default", [go]);

    expect(next).not.toBe(before);
    expect(before).toEqual(draft());
    expect((next.default as JsonObject).reviewers).toEqual([go]);
    expect(Object.keys(next.default as JsonObject)).toEqual(Object.keys(before.default as JsonObject));
    expect(next.ralph).toEqual(before.ralph);
    expect(Object.keys(next)).toEqual(["default", "ralph"]);
  });

  it("removes the key when the panel is null, every other key kept", () => {
    const next = withReviewers(draft(), "default", null);
    expect(next.default).not.toHaveProperty("reviewers");
    expect(next.default).toEqual(stages());
    expect(next.ralph).toEqual(draft().ralph);
  });

  it("appends the key to a block that had none", () => {
    const next = withReviewers(draft(), "ralph", [claude]);
    expect(Object.keys(next.ralph as JsonObject)).toEqual(["orchestrator", "executor", "review", "reviewers"]);
    expect(next.default).toEqual(draft().default);
  });

  it("creates a missing loop's block from default, complete, over the runtime's stages", () => {
    const next = withReviewers(draft(), "nova", [go], ["orchestrator", "executor", "review.spec"]);
    expect(next.nova).toEqual({
      orchestrator: stages().orchestrator,
      executor: stages().executor,
      review: { spec: { runner: "claude", model: "opus" } },
      reviewers: [go],
    });
    expect(Object.keys(next)).toEqual(["default", "ralph", "nova"]);
  });

  it("creates a missing loop's block from every stage of default when no stage list is given", () => {
    expect(withReviewers(draft(), "nova", [claude]).nova).toEqual({ ...stages(), reviewers: [claude] });
  });

  it("does not create a block only to remove a panel it never had", () => {
    const before = draft();
    expect(withReviewers(before, "nova", null)).toBe(before);
  });

  it("serialises entries in the file's key order, absent optional keys left out", () => {
    const loose = { axes: ["correctness"], model: "m", runner: "codex", name: "x" } as ReviewerEntry;
    const written = (withReviewers(draft(), "ralph", [loose]).ralph as JsonObject).reviewers as JsonObject[];
    expect(JSON.stringify(written[0])).toBe('{"name":"x","runner":"codex","model":"m","axes":["correctness"]}');
  });
});

describe("editing the list", () => {
  it("adds a Claude reviewer with a name no entry holds", () => {
    const next = addReviewer([claude, { ...go, name: "reviewer-3" }]);
    expect(next).toHaveLength(3);
    expect(next[2]).toEqual({ name: "reviewer-4", runner: "claude", model: "claude-opus-5-5", effort: "high", axes: ["correctness"] });
    expect(addReviewer([])[0]?.name).toBe("reviewer-1");
    expect(addReviewer([claude])[1]?.name).toBe("reviewer-2");
  });

  it("removes an entry without touching the list it was given", () => {
    const list = [claude, go];
    expect(removeReviewer(list, 0)).toEqual([go]);
    expect(list).toEqual([claude, go]);
  });

  it("moves an entry up or down, clamped to the ends", () => {
    const third = { ...claude, name: "third" };
    expect(moveReviewer([claude, go, third], 2, -1).map((e) => e.name)).toEqual(["claude", "third", "opencode"]);
    expect(moveReviewer([claude, go, third], 0, 1).map((e) => e.name)).toEqual(["opencode", "claude", "third"]);
    expect(moveReviewer([claude, go], 0, -1).map((e) => e.name)).toEqual(["claude", "opencode"]);
    expect(moveReviewer([claude, go], 1, 5).map((e) => e.name)).toEqual(["claude", "opencode"]);
  });

  it("patches one entry's fields and leaves the others", () => {
    const list = [claude, go];
    const next = updateReviewer(list, 1, { name: "go", model: "opencode-go/glm-5.3-flash", axes: ["standards"], effort: "low" });
    expect(next[0]).toEqual(claude);
    expect(next[1]).toEqual({
      name: "go",
      runner: "opencode",
      model: "opencode-go/glm-5.3-flash",
      effort: "low",
      axes: ["standards"],
      fallback: ["opencode-go/glm-5.3-flash"],
    });
    expect(list[1]).toEqual(go);
  });

  it("removes effort on null and fallback on null or an empty list", () => {
    expect(updateReviewer([claude], 0, { effort: null })[0]).not.toHaveProperty("effort");
    expect(updateReviewer([go], 0, { fallback: null })[0]).not.toHaveProperty("fallback");
    expect(updateReviewer([go], 0, { fallback: [] })[0]).not.toHaveProperty("fallback");
    expect(updateReviewer([claude], 0, { runner: "codex", fallback: ["a", "b"] })[0]).toEqual({
      ...claude,
      runner: "codex",
      fallback: ["a", "b"],
    });
  });
});

describe("isReviewersProblem", () => {
  it("tells a panel's problems from a stage's", () => {
    expect(isReviewersProblem("models.json 'acme.night' 'reviewers'[1].name repeats 'claude'; each reviewer signs its comments with its own name.")).toBe(true);
    expect(isReviewersProblem("models.json 'default' 'reviewers' must be a non-empty array of { name, runner, model } entries.")).toBe(true);
    expect(isReviewersProblem("models.json 'acme.night' 'executor'.model must be a non-empty string.")).toBe(false);
  });
});

describe("changedPanels", () => {
  it("counts one change per block whose panel differs, and none for a stage edit", () => {
    const base = draft();
    expect(changedPanels(draft(), base)).toBe(0);
    const stageOnly = { ...draft(), default: { ...stages(), executor: { runner: "claude", model: "opus" }, reviewers: [claude, go] } };
    expect(changedPanels(stageOnly, base)).toBe(0);
    expect(changedPanels(withReviewers(draft(), "default", [claude]), base)).toBe(1);
    expect(changedPanels(withReviewers(draft(), "default", null), base)).toBe(1);
    const both = withReviewers(withReviewers(draft(), "default", [go]), "night", [claude], ["orchestrator"]);
    expect(changedPanels(both, base)).toBe(2);
  });

  it("does not count a loop block that copies the default with no panel of its own", () => {
    const base = draft();
    expect(changedPanels({ ...draft(), night: stages() }, base)).toBe(0);
  });
});

describe("parseFallback", () => {
  it("reads comma- or line-separated ids, trimmed, empties dropped, none cut", () => {
    expect(parseFallback(" a, b\nc ,, ")).toEqual(["a", "b", "c"]);
    expect(parseFallback("")).toEqual([]);
  });
});
