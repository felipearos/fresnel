import { describe, expect, it } from "vitest";

import { rebaseLineupDraft } from "./lineup-form-model";

const R0 = { default: { orchestrator: { model: "a" } }, x: { executor: { model: "x0" } }, y: { executor: { model: "y0" } } };

describe("rebaseLineupDraft (#333)", () => {
  it("keeps the draft as it is when the file did not change", () => {
    const draft = { ...R0, x: { executor: { model: "mine" } } };
    expect(rebaseLineupDraft(draft, R0, structuredClone(R0))).toBe(draft);
  });

  it("takes another writer's change to a block the draft did not edit, and keeps the draft's edit", () => {
    const draft = { ...R0, x: { executor: { model: "mine" } } };
    const r1 = { ...R0, y: { executor: { model: "theirs" } } };
    expect(rebaseLineupDraft(draft, R0, r1)).toEqual({ ...R0, x: { executor: { model: "mine" } }, y: { executor: { model: "theirs" } } });
  });

  it("keeps a block the draft removed, and takes a block the newer read added", () => {
    const { x: _dropped, ...draft } = R0;
    const r1 = { ...R0, z: { executor: { model: "new" } } };
    expect(rebaseLineupDraft(draft, R0, r1)).toEqual({ default: R0.default, y: R0.y, z: { executor: { model: "new" } } });
  });

  it("is the newer read once it holds the draft's edits (a landed save)", () => {
    const draft = { ...R0, x: { executor: { model: "mine" } } };
    const saved = structuredClone(draft);
    expect(rebaseLineupDraft(draft, R0, saved)).toEqual(saved);
  });
});
