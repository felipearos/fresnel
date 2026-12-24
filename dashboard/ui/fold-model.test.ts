// @vitest-environment node
import { describe, expect, it } from "vitest";

import { firstFold, foldKey, readFold, settleFold, turnFold, writeFold, type FoldState } from "./fold-model";

const closed: FoldState = { open: false, touched: false, seen: ["a"] };

describe("firstFold", () => {
  it("starts as the page says when nothing is remembered", () => {
    expect(firstFold(null, {})).toEqual({ open: false, touched: false, seen: null });
    expect(firstFold(null, { startsOpen: true })).toEqual({ open: true, touched: false, seen: null });
    expect(firstFold(null, { needs: ["a"] })).toEqual({ open: false, touched: false, seen: ["a"] });
  });

  it("keeps the remembered side, whatever startsOpen says", () => {
    expect(firstFold({ open: false, touched: true, seen: ["a"] }, { startsOpen: true })).toEqual({ open: false, touched: true, seen: ["a"] });
    expect(firstFold({ open: true, touched: true, seen: ["a"] }, { startsOpen: false })).toEqual({ open: true, touched: true, seen: ["a"] });
  });

  it("opens a remembered-closed fold for a new need, and not for the same ones", () => {
    expect(firstFold({ open: false, touched: true, seen: ["a"] }, { needs: ["a", "b"] })).toEqual({ open: true, touched: true, seen: ["a", "b"] });
    expect(firstFold({ open: false, touched: true, seen: ["a", "b"] }, { needs: ["b", "a"] }).open).toBe(false);
  });

  it("opens a fold nobody turned for what arrived while the page was away", () => {
    expect(firstFold({ open: false, touched: false, seen: ["a"] }, { needs: ["a", "b"] }).open).toBe(true);
  });

  it("keeps a fold that opened by itself open on the way back", () => {
    const opened = settleFold(closed, { needs: ["a", "b"] });
    expect(firstFold(readFold(writeFold(opened)), { needs: ["a", "b"] })).toEqual({ open: true, touched: false, seen: ["a", "b"] });
  });

  it("takes the first list as the baseline when the memory has none", () => {
    expect(firstFold({ open: false, touched: true, seen: null }, { needs: ["a"] })).toEqual({ open: false, touched: true, seen: ["a"] });
  });
});

describe("settleFold", () => {
  it("opens nothing for the first list after an unread one, and opens for the next new need", () => {
    const first = settleFold(firstFold(null, {}), { needs: ["a"] });
    expect(first).toEqual(closed);
    expect(settleFold(first, { needs: ["a", "b"] })).toEqual({ open: true, touched: false, seen: ["a", "b"] });
  });

  it("counts an empty first list as read", () => {
    const first = settleFold(firstFold(null, {}), { needs: [] });
    expect(first.seen).toEqual([]);
    expect(settleFold(first, { needs: ["a"] }).open).toBe(true);
  });

  it("returns the same object when nothing changes", () => {
    const open: FoldState = { ...closed, open: true };
    const turned: FoldState = { ...closed, touched: true };
    const unread: FoldState = { ...closed, seen: null };
    for (const page of [{}, { needs: [] }, { needs: ["a"] }, { startsOpen: false }]) {
      expect(settleFold(closed, page)).toBe(closed);
      expect(settleFold(open, page)).toBe(open);
    }
    expect(settleFold(open, { startsOpen: true })).toBe(open);
    expect(settleFold(turned, { startsOpen: true, needs: ["a"] })).toBe(turned);
    expect(settleFold(unread, {})).toBe(unread);
  });

  it("does not reopen when a need goes away and comes back", () => {
    const shut = turnFold(closed, false, { needs: ["a", "b"] });
    const blip = settleFold(shut, { needs: [] });
    expect(settleFold(blip, { needs: ["a", "b"] })).toBe(shut);
  });

  it("does not reopen for a need that was away when the operator closed the fold", () => {
    const shut = turnFold({ ...closed, open: true }, false, { needs: [] });
    expect(settleFold(shut, { needs: ["a"] })).toBe(shut);
  });

  it("keeps the ids that went away when it learns new ones", () => {
    expect(settleFold(closed, { needs: ["b"] }).seen).toEqual(["a", "b"]);
  });

  it("learns new needs in a fold that is already open", () => {
    expect(settleFold({ ...closed, open: true }, { needs: ["b"] })).toEqual({ open: true, touched: false, seen: ["a", "b"] });
  });

  it("opens an untouched fold when the page comes to say so, with or without a first list", () => {
    expect(settleFold(closed, { startsOpen: true })).toEqual({ ...closed, open: true });
    expect(settleFold({ ...closed, seen: null }, { startsOpen: true, needs: ["a"] })).toEqual({ ...closed, open: true });
  });
});

describe("turnFold", () => {
  it("does what the operator did, and takes what is there as seen", () => {
    expect(turnFold(closed, true, { needs: ["b"] })).toEqual({ open: true, touched: true, seen: ["a", "b"] });
    expect(turnFold({ ...closed, open: true }, false, { startsOpen: true })).toEqual({ open: false, touched: true, seen: ["a"] });
    expect(turnFold({ ...closed, seen: null }, true, {}).seen).toBeNull();
  });
});

describe("the memory of a fold", () => {
  it("has a key of its own", () => {
    expect(foldKey("runs")).toBe("ralph.fold.runs");
  });

  it("reads back what it wrote", () => {
    for (const state of [{ open: true, touched: true, seen: ["a"] }, { open: false, touched: false, seen: null }]) {
      expect(readFold(writeFold(state))).toEqual(state);
    }
  });

  it("is null for anything malformed", () => {
    const bad = [null, "", "{", "null", "1", "[]", "{}", '{"open":"yes","touched":true,"seen":[]}', '{"open":true,"seen":[]}', '{"open":true,"touched":true}', '{"open":true,"touched":true,"seen":"a"}', '{"open":true,"touched":true,"seen":["a",1]}'];
    for (const text of bad) expect(readFold(text)).toBeNull();
  });
});
