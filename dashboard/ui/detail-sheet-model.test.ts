import { describe, expect, it } from "vitest";

import { keptSheetState, keyboardOver, openStep, rowMark, sheetEntry, sheetState, viewStep, type SheetEntry } from "./detail-sheet-model";

const first: SheetEntry = { sheet: "runs", record: "a", view: null, depth: 1 };
const second: SheetEntry = { ...first, view: "log", depth: 2 };

describe("the sheet a history entry holds", () => {
  it("reads back what was written", () => {
    expect(sheetEntry({ key: "x", ...sheetState(first) })).toEqual(first);
    expect(sheetEntry(sheetState(second))).toEqual(second);
  });

  it("is none for any other state", () => {
    for (const state of [undefined, null, "a", {}, { detailSheet: null }, { detailSheet: "a" }, { detailSheet: { ...first, record: 5 } }]) {
      expect(sheetEntry(state)).toBeNull();
    }
  });

  it("is none when the depth is not the view's: Close would leave the page", () => {
    expect(sheetEntry({ detailSheet: { ...first, depth: 7 } })).toBeNull();
    expect(sheetEntry({ detailSheet: { ...second, depth: 1 } })).toBeNull();
  });

  it("is all that is kept for what opens over it", () => {
    expect(keptSheetState({ ...sheetState(first), key: "x", panelOverPage: true })).toEqual(sheetState(first));
    expect(keptSheetState({ key: "x" })).toEqual({});
  });
});

describe("the steps", () => {
  it("add one entry to open, and one for the second view", () => {
    expect(openStep(null, "runs", "a")).toEqual({ entry: first, replace: false });
    expect(viewStep(first, "log")).toEqual({ entry: second, replace: false });
  });

  it("add none to swap the record or the second view", () => {
    expect(openStep(first, "runs", "b")).toEqual({ entry: { ...first, record: "b" }, replace: true });
    expect(openStep(second, "runs", "b")).toEqual({ entry: { ...second, record: "b" }, replace: true });
    expect(viewStep(second, "diff")).toEqual({ entry: { ...second, view: "diff" }, replace: true });
  });

  it("open another sheet of the page as a new one", () => {
    expect(openStep(first, "cases", "a")).toEqual({ entry: { ...first, sheet: "cases" }, replace: false });
  });
});

it("a row's mark tells apart the same record in two sheets", () => {
  expect(rowMark("runs", "a")).not.toBe(rowMark("cases", "a"));
});

describe("the keyboard", () => {
  it("is what the phone hides of the page's height", () => {
    expect(keyboardOver(844, { height: 508, offsetTop: 0, scale: 1 })).toEqual({ bottom: 336, room: 508 });
  });

  it("covers less of the frame when the phone has moved the page up", () => {
    expect(keyboardOver(844, { height: 508, offsetTop: 100, scale: 1 })).toEqual({ bottom: 236, room: 508 });
    expect(keyboardOver(844, { height: 508, offsetTop: 336, scale: 1 })).toEqual({ bottom: 0, room: 508 });
  });

  it("is not a browser bar, nor a zoomed page", () => {
    expect(keyboardOver(844, { height: 844, offsetTop: 0, scale: 1 })).toBeNull();
    expect(keyboardOver(844, { height: 784, offsetTop: 0, scale: 1 })).toBeNull();
    expect(keyboardOver(844, { height: 422, offsetTop: 0, scale: 2 })).toBeNull();
  });
});
