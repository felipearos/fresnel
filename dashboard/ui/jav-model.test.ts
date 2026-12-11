import { describe, expect, it } from "vitest";

import type { JavConfigView, JavView } from "../contracts";
import {
  addLabel,
  idleLoops,
  javFields,
  javChangedCount,
  labelHint,
  needsTriager,
  removeLabel,
  sameConfig,
  setEnabled,
  strandedLabels,
  SUGGESTED_LABELS,
  starterConfig,
  starterLabels,
  toggleRoute,
} from "./jav-model";

const off: JavConfigView = { enabled: false, labels: [], routes: {} };
const routed: JavConfigView = {
  enabled: true,
  labels: ["difficulty:easy", "difficulty:hard"],
  routes: { ralph: ["difficulty:hard"], remo: ["difficulty:easy"] },
};

describe("starterConfig", () => {
  it("adds easy, medium and hard, every coder taking all three through the default route", () => {
    const started = starterConfig(off);
    expect(started).toEqual({
      enabled: false,
      labels: ["difficulty:easy", "difficulty:medium", "difficulty:hard"],
      routes: { default: ["difficulty:easy", "difficulty:medium", "difficulty:hard"] },
    });
    expect(strandedLabels(started, ["coder-a", "coder-b"])).toEqual([]);
    expect(idleLoops(started, ["coder-a", "coder-b"])).toEqual([]);
  });

  it("skips a label the loop already uses or the config already lists, and keeps routes a loop already has", () => {
    const config: JavConfigView = { enabled: true, labels: ["difficulty:hard"], routes: { "coder-a": ["difficulty:hard"] } };
    const started = starterConfig(config, ["difficulty:easy"]);
    expect(started.labels).toEqual(["difficulty:hard", "difficulty:medium"]);
    expect(started.routes).toEqual({ "coder-a": ["difficulty:hard"], default: ["difficulty:medium"] });
  });
});

describe("jav edits", () => {
  it("offers the usual pair on a first switch-on, and keeps labels on switch-off", () => {
    expect(setEnabled(off, true).labels).toEqual(SUGGESTED_LABELS);
    // Switched on from nothing, every label has a taker: the page opens saveable.
    expect(strandedLabels(setEnabled(off, true), ["coder-a", "coder-b"])).toEqual([]);
    expect(setEnabled(routed, false)).toEqual({ ...routed, enabled: false });
  });

  it("adds a trimmed label once", () => {
    expect(addLabel(routed, "  difficulty:medium ").labels).toEqual([...routed.labels, "difficulty:medium"]);
    expect(addLabel(routed, "difficulty:easy")).toBe(routed);
    expect(addLabel(routed, "   ")).toBe(routed);
  });

  it("removes a label from every route along with the list", () => {
    const next = removeLabel({ ...routed, routes: { ralph: routed.labels } }, "difficulty:easy");
    expect(next.labels).toEqual(["difficulty:hard"]);
    expect(next.routes).toEqual({ ralph: ["difficulty:hard"] });
  });

  it("toggles a route, keeping label order and dropping an emptied loop", () => {
    const both = toggleRoute(routed, "ralph", "difficulty:easy");
    expect(both.routes.ralph).toEqual(["difficulty:easy", "difficulty:hard"]);
    const none = toggleRoute(routed, "remo", "difficulty:easy");
    expect(none.routes).toEqual({ ralph: ["difficulty:hard"] });
  });

  it("names stranded labels and idle loops", () => {
    const partial = { ...routed, routes: { ralph: ["difficulty:hard"] } };
    expect(strandedLabels(partial, ["ralph", "rafa"])).toEqual(["difficulty:easy"]);
    expect(idleLoops(partial, ["ralph", "rafa"])).toEqual(["rafa"]);
    // A `default` route covers every loop without one of its own.
    expect(idleLoops({ ...partial, routes: { ...partial.routes, default: ["difficulty:easy"] } }, ["ralph", "rafa"])).toEqual([]);
    expect(strandedLabels({ ...partial, routes: { ...partial.routes, default: ["difficulty:easy"] } }, ["ralph", "rafa"])).toEqual([]);
  });

  it("hints at reserved and duplicate labels", () => {
    expect(labelHint(routed, ["ready-for-agent"], "ready-for-agent")).toMatch(/already uses/);
    expect(labelHint(routed, [], "difficulty:hard")).toMatch(/already listed/);
    expect(labelHint(routed, [], "difficulty:medium")).toBeNull();
  });

  it("compares configs by value", () => {
    expect(sameConfig(routed, JSON.parse(JSON.stringify(routed)) as JavConfigView)).toBe(true);
    expect(sameConfig(routed, off)).toBe(false);
  });
});

/**
 * Routing on with nobody to label the backlog (#147). The queue Jav creates
 * drains through the triager, so routing without one is a queue with no drain
 * — and this page is the only place that is visible.
 */
describe("warning that routing has no triager", () => {
  const intake = (untriaged: number | null, triagers: string[] = []) => ({ untriaged, triagers });

  it("warns when routing is on, tickets are unlabelled, and no triager is staffed", () => {
    expect(needsTriager(routed, intake(3))).toBe(true);
  });

  it("stays quiet while routing is off", () => {
    // Without routing every coder takes an unlabelled ticket, so there is no
    // queue and nothing for a triager to drain.
    expect(needsTriager({ ...routed, enabled: false }, intake(3))).toBe(false);
  });

  it("stays quiet once a triager is on the roster", () => {
    expect(needsTriager(routed, intake(3, ["tria"]))).toBe(false);
  });

  it("stays quiet with nothing unlabelled", () => {
    expect(needsTriager(routed, intake(0))).toBe(false);
  });

  it("stays quiet when the backlog could not be read", () => {
    // Unknown is not evidence: warning on a failed frontier read would cry
    // wolf every time the tracker was slow.
    expect(needsTriager(routed, intake(null))).toBe(false);
  });
});

describe("javChangedCount", () => {
  it("counts the switch, each label and each differing tick, not a removed label's ticks twice", () => {
    expect(javChangedCount(routed, routed)).toBe(0);
    expect(javChangedCount(setEnabled(routed, false), routed)).toBe(1);
    expect(javChangedCount(addLabel(routed, "difficulty:medium"), routed)).toBe(1);
    expect(javChangedCount(removeLabel(routed, routed.labels[0]!), routed)).toBe(1);
    expect(javChangedCount(toggleRoute(routed, "rafa", routed.labels[0]!), routed)).toBe(1);
  });
});

describe("setEnabled with reserved labels", () => {
  it("never starts from a label the loop already uses", () => {
    expect(setEnabled(off, true, ["difficulty:easy"]).labels).toEqual(["difficulty:medium", "difficulty:hard"]);
    expect(starterLabels(off, ["difficulty:easy"])).toEqual(["difficulty:medium", "difficulty:hard"]);
  });
});

describe("javFields", () => {
  const view: JavView = { path: "/x/jav.json", exists: true, project: "acme-app", own: true, config: routed, problems: [], loops: ["ralph", "remo"], reserved: [] };

  it("builds the form from the view's config", () => {
    expect(javFields.fromView(view)).toEqual(routed);
  });

  it("counts 0 for equal configs, the label and tick edits otherwise, and at least 1 for a reorder", () => {
    expect(javFields.changedCount(routed, { ...routed })).toBe(0);
    expect(javFields.changedCount(addLabel(routed, "difficulty:medium"), routed)).toBe(1);
    expect(javFields.changedCount(toggleRoute(toggleRoute(routed, "ralph", "difficulty:easy"), "remo", "difficulty:hard"), routed)).toBe(2);
    const reordered = { ...routed, labels: [...routed.labels].reverse() };
    expect(javChangedCount(reordered, routed)).toBe(0);
    expect(javFields.changedCount(reordered, routed)).toBe(1);
  });

  it("finds no problems: the routing is judged on save", () => {
    expect(javFields.problems(routed)).toEqual([]);
    expect(javFields.problems(off)).toEqual([]);
  });

  it("sends the form as the config", () => {
    expect(javFields.body(routed)).toEqual({ config: routed });
  });

  it("has a bad-tone not-saved notice", () => {
    expect(javFields.notSaved(routed)).toEqual({ tone: "bad", text: "Not saved" });
  });

  it("reads an answer only when `valid` is a boolean", () => {
    expect(javFields.answer({ valid: true, problems: [] })).toEqual({ valid: true, problems: [] });
    expect(javFields.answer({ valid: false, problems: ["bad label", 3, null] })).toEqual({ valid: false, problems: ["bad label"] });
    expect(javFields.answer({ valid: false, problems: "bad label" })).toBeNull();
    expect(javFields.answer({ valid: false })).toBeNull();
    expect(javFields.answer({ valid: false, problems: [3] })).toBeNull();
    expect(javFields.answer({ valid: true })).toEqual({ valid: true, problems: [] });
    expect(javFields.answer({ problems: [] })).toBeNull();
    expect(javFields.answer({ valid: "true", problems: [] })).toBeNull();
    expect(javFields.answer(null)).toBeNull();
    expect(javFields.answer(undefined)).toBeNull();
    expect(javFields.answer("saved")).toBeNull();
    expect(javFields.answer(1)).toBeNull();
  });

  it("settles a valid answer as landed and an invalid one as a failed save listing its problems", () => {
    expect(javFields.settle({ valid: true, problems: [] })).toEqual({
      landed: true,
      notice: { tone: "good", text: "Saved. Loops use it from their next ticket." },
    });
    expect(javFields.settle({ valid: false, problems: ["a", "b"] })).toEqual({
      landed: false,
      notice: { tone: "bad", text: "Not saved", items: ["a", "b"] },
    });
  });

  it("has no always-follow field", () => {
    expect(javFields.follows).toBeUndefined();
  });
});
