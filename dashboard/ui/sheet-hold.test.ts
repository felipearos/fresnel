import { describe, expect, it, vi } from "vitest";

import { keptSheetState, sheetState, type SheetEntry } from "./detail-sheet-model";
import { sheetHold } from "./sheet-hold";

const first: SheetEntry = { sheet: "runs", record: "a", view: null, opening: 7 };
const second: SheetEntry = { ...first, view: "log" };

/** A history whose `go` lands only when the test says so, as a browser's does. */
function standIn(...entries: SheetEntry[]) {
  const states: unknown[] = [{}, ...entries.map(sheetState)];
  let index = states.length - 1;
  const asked: number[] = [];
  let landed = 0;
  return {
    asked,
    state: () => states[index],
    go: (delta: number) => void asked.push(delta),
    push: (state: unknown) => {
      states.splice(index + 1, states.length, state);
      index += 1;
    },
    land: () => {
      for (; landed < asked.length; landed += 1) index += asked[landed]!;
    },
    /** The phone's own Back, or its Forward. */
    press: (delta: number) => {
      index += delta;
    },
  };
}

/** The sheet on the screen, over the entries given. */
function opened(...entries: SheetEntry[]) {
  const history = standIn(...entries);
  const hold = sheetHold("runs", history);
  hold.mounted(true);
  if (entries.length > 0) hold.drew();
  hold.landed();
  const land = () => {
    history.land();
    hold.landed();
  };
  return { history, hold, land };
}

describe("what is on show now", () => {
  it("is the record of the entry, in its first view", () => {
    const { hold } = opened(first);
    expect(hold.isOn("a")).toBe(true);
    expect(hold.isOn("a", null)).toBe(true);
    expect(hold.isOn("a", "log")).toBe(false);
  });

  it("is not another record, nor nothing", () => {
    const { hold } = opened(first);
    expect(hold.isOn("b")).toBe(false);
    expect(hold.isOn(null)).toBe(false);
  });

  it("is the second view while it is in front", () => {
    const { hold } = opened(first, second);
    expect(hold.isOn("a")).toBe(true);
    expect(hold.isOn("a", "log")).toBe(true);
    expect(hold.isOn("a", "diff")).toBe(false);
    expect(hold.isOn("a", null)).toBe(false);
  });

  it("is a swapped record at once, before the entry names it", () => {
    const { hold } = opened(first);
    hold.swapped("b");
    expect(hold.isOn("b")).toBe(true);
    expect(hold.isOn("a")).toBe(false);
  });

  it("is still the swapped record on the entry beneath a second view, which names the old one", () => {
    const { hold, land } = opened(first, second);
    hold.swapped("b");
    expect(hold.isOn("b", "log")).toBe(true);
    hold.back();
    land();
    expect(hold.entry()?.record).toBe("a");
    expect(hold.isOn("b", null)).toBe(true);
    expect(hold.isOn("a")).toBe(false);
  });

  it("goes by the entry in another opening, and in the swapped one once it was left", () => {
    const { hold, history } = opened(first);
    hold.swapped("b");
    history.push(sheetState({ ...first, record: "c", opening: 8 }));
    expect(hold.isOn("c")).toBe(true);
    hold.landed();
    history.press(-1);
    hold.landed();
    expect(hold.isOn("a")).toBe(true);
  });

  it("is nothing for a closed sheet", () => {
    const { hold } = opened();
    expect(hold.isOn(null)).toBe(true);
    expect(hold.isOn("a")).toBe(false);
  });

  it("is told apart for two sheets of one page", () => {
    const { hold, history } = opened(first);
    const other = sheetHold("cases", history);
    expect(other.isOn("a")).toBe(false);
    expect(other.isOn(null)).toBe(true);
    expect(other.leave()).toBe(false);
    other.back();
    expect(history.asked).toEqual([]);
    expect(hold.isOn("a")).toBe(true);
  });
});

describe("leaving", () => {
  it("steps out of both views, and runs what waits once the sheet is gone", () => {
    const { hold, history, land } = opened(first, second);
    const then = vi.fn();
    expect(hold.leave(then)).toBe(true);
    expect(history.asked).toEqual([-2]);
    expect(hold.isOn("a")).toBe(false);
    expect(hold.isOn(null)).toBe(true);
    land();
    expect(then).not.toHaveBeenCalled();
    hold.gone();
    hold.gone();
    expect(then).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a closed sheet", () => {
    const { hold, history } = opened();
    const then = vi.fn();
    expect(hold.leave(then)).toBe(false);
    hold.gone();
    expect(then).not.toHaveBeenCalled();
    expect(history.asked).toEqual([]);
  });

  it("does nothing on a page that is gone, which shows nothing and not even that", () => {
    const { hold, history } = opened(first);
    hold.mounted(false);
    expect(hold.isOn("a")).toBe(false);
    expect(hold.isOn(null)).toBe(false);
    expect(hold.leave()).toBe(false);
    hold.back();
    expect(history.asked).toEqual([]);
  });

  it("runs nothing when the page goes before the sheet is gone", () => {
    const { hold, land } = opened(first);
    const then = vi.fn();
    hold.leave(then);
    land();
    hold.mounted(false);
    hold.gone();
    expect(then).not.toHaveBeenCalled();
  });

  it("does nothing under a ticket, and what it was given never runs", () => {
    const { hold, history, land } = opened(first);
    const then = vi.fn();
    history.push(keptSheetState(history.state(), true));
    hold.landed();
    expect(hold.isOn("a")).toBe(true);
    expect(hold.leave(then)).toBe(false);
    hold.back();
    expect(history.asked).toEqual([]);
    history.press(-1);
    hold.landed();
    expect(hold.leave()).toBe(true);
    land();
    hold.gone();
    expect(then).not.toHaveBeenCalled();
  });

  it("asks for one step only while it closes, and the last thing to wait takes the place of the one before", () => {
    const { hold, history, land } = opened(first);
    const early = vi.fn();
    const late = vi.fn();
    hold.leave(early);
    expect(hold.leave(late)).toBe(true);
    expect(hold.leave()).toBe(true);
    hold.back();
    expect(history.asked).toEqual([-1]);
    land();
    hold.gone();
    expect(early).not.toHaveBeenCalled();
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("still waits with a sheet that slides out after the phone's own Back", () => {
    const { hold, history } = opened(first);
    const then = vi.fn();
    history.press(-1);
    hold.landed();
    expect(hold.leave(then)).toBe(true);
    expect(history.asked).toEqual([]);
    hold.gone();
    expect(then).toHaveBeenCalledTimes(1);
    expect(hold.leave(then)).toBe(false);
  });

  it("does nothing on the way from the second view to the first, which counts as the first", () => {
    const { hold, history, land } = opened(first, second);
    const then = vi.fn();
    hold.back();
    expect(hold.moving()).toBe(true);
    expect(hold.isOn("a", null)).toBe(true);
    expect(hold.isOn("a", "log")).toBe(false);
    expect(hold.leave(then)).toBe(false);
    expect(history.asked).toEqual([-1]);
    land();
    expect(hold.moving()).toBe(false);
    hold.back();
    expect(hold.isOn(null)).toBe(true);
    land();
    hold.gone();
    expect(then).not.toHaveBeenCalled();
  });

  it("drops what waits when the sheet opens again before it was gone", () => {
    const { hold, history, land } = opened(first);
    const then = vi.fn();
    hold.leave(then);
    land();
    history.push(sheetState({ ...first, record: "b", opening: 8 }));
    hold.drew();
    hold.landed();
    expect(hold.isOn("b")).toBe(true);
    history.press(-1);
    hold.landed();
    hold.gone();
    expect(then).not.toHaveBeenCalled();
  });

  it("keeps what waits when the sheet is told to close before it was drawn", () => {
    const { hold, history, land } = opened();
    const then = vi.fn();
    history.push(sheetState(first));
    expect(hold.leave(then)).toBe(true);
    hold.drew();
    hold.landed();
    land();
    hold.gone();
    expect(then).toHaveBeenCalledTimes(1);
  });
});
