import { describe, expect, it } from "vitest";

import type { GateRunStepState, GateRunView } from "../contracts";
import { addGateDetail, commandText, gateIds, gateMark, listValue } from "./gates-phone-model";

const run = (over: Partial<GateRunView> = {}): GateRunView => ({
  gate: "test", command: "bun run test", state: "passed", startedAt: "2026-11-04T15:00:00.000Z", durationMs: 1_000, exitCode: 0,
  output: "", truncated: false, limitMs: 600_000, error: null, ...over,
});

describe("gateMark", () => {
  const same = { row: "same", run: null, gate: "test", problem: false } as const;

  it("says new and edited before the last run", () => {
    expect(gateMark({ ...same, row: "new", run: run() })).toEqual({ tone: "info", label: "New" });
    expect(gateMark({ ...same, row: "changed", run: run() })).toEqual({ tone: "warn", label: "Edited" });
  });

  it("says a saved gate's state in its own run, and nothing for another's", () => {
    expect(gateMark({ ...same, run: run() })).toEqual({ tone: "good", label: "Passed" });
    expect(gateMark({ ...same, run: run({ state: "failed" }) })).toEqual({ tone: "bad", label: "Failed" });
    expect(gateMark({ ...same, run: run({ gate: "lint" }) })).toBeNull();
    expect(gateMark(same)).toBeNull();
  });

  it("reads its own step of a Run all", () => {
    const step = (state: GateRunStepState) =>
      gateMark({
        ...same,
        gate: "build",
        run: run({ sequence: [{ gate: "build", command: "x", state, startedAt: null, durationMs: null, exitCode: null }] }),
      });
    expect(step("timeout")).toEqual({ tone: "warn", label: "Timed out" });
    expect(step("stopped")).toEqual({ tone: "warn", label: "Stopped" });
    expect(step("running")).toEqual({ tone: "info", label: "Running" });
    expect(step("queued")).toEqual({ tone: "quiet", label: "Waiting" });
    expect(step("skipped")).toEqual({ tone: "quiet", label: "Skipped" });
  });

  it("turns bad for a problem and keeps the label", () => {
    expect(gateMark({ ...same, row: "new", problem: true })).toEqual({ tone: "bad", label: "New" });
    expect(gateMark({ ...same, run: run(), problem: true })).toEqual({ tone: "bad", label: "Passed" });
    expect(gateMark({ ...same, problem: true })).toEqual({ tone: "bad", label: "Has a problem" });
  });
});

describe("gateIds", () => {
  const rows = (...names: string[]) => names.map((name) => ({ name, command: "x" }));
  /** The ids after each list in turn, as the page carries them from one render to the next. */
  const through = (...lists: string[][]): string[][] => {
    let last: Parameters<typeof gateIds>[0] = null;
    return lists.map((names) => {
      const gates = rows(...names);
      const ids = gateIds(last, gates);
      last = { gates, ids };
      return ids;
    });
  };

  it("starts from the names, made unique", () => {
    expect(through(["lint", "test", "", "lint", "lint"])).toEqual([["lint", "test", "row-2", "lint~2", "lint~3"]]);
    expect(through(["", "row-0"])).toEqual([["row-0", "row-0~2"]]);
  });

  it("keeps the id through a rename that passes another gate's name", () => {
    const earlier = through(["tes", "test"], ["test", "test"], ["tests", "test"], ["", "test"]);
    expect(earlier).toEqual(earlier.map(() => ["tes", "test"]));
    const later = through(["test", "tes"], ["test", "test"], ["test", "tests"], ["test", ""]);
    expect(later).toEqual(later.map(() => ["test", "tes"]));
  });

  it("keeps the others when a row goes, and does not give its id away", () => {
    expect(through(["a", "b", "c"], ["a", "c"], ["a", "c", ""])).toEqual([["a", "b", "c"], ["a", "c"], ["a", "c", "row-2"]]);
  });

  it("gives each blank row its own id", () => {
    expect(through(["a"], ["a", ""], ["a", "", ""]).at(-1)).toEqual(["a", "row-1", "row-2"]);
    // The renamed row still holds the id the new blank row would get.
    expect(through(["a", ""], ["a", "b"], ["b"], ["b", ""]).at(-1)).toEqual(["row-1", "row-1~2"]);
  });

  it("follows the names in a reorder", () => {
    expect(through(["a", "b", "c"], ["ax", "b", "c"], ["c", "ax", "b"]).at(-1)).toEqual(["c", "a", "b"]);
  });

  it("is back at the first ids after a reset", () => {
    const first = ["a", "b", "c"];
    expect(through(first, ["a", "bx", "c"], first).at(-1)).toEqual(first);
    expect(through(first, ["a", "c"], ["a", "c", ""], first).at(-1)).toEqual(first);
    expect(through(first, ["c", "a", "b"], first).at(-1)).toEqual(first);
  });

  it("finds the saved gates by the draft's ids, for a page locked over an unsaved draft", () => {
    const [, , ids] = through(["lint", "test"], ["lint", "tests"], ["lint", "tests", ""]);
    expect(ids).toEqual(["lint", "test", "row-2"]);
    const draft = { gates: rows("lint", "tests", "linty"), ids: ids! };
    expect(gateIds(draft, rows("lint", "test"))[0]).toBe("lint");
    // The draft's own ids are asked of the draft, so the lock changes none of them.
    expect(gateIds(draft, draft.gates)).toEqual(ids);
  });

  it("gives the same ids for the same input", () => {
    const last = { gates: rows("a", "b"), ids: ["a", "b"] };
    expect(gateIds(last, rows("b", "", "c"))).toEqual(gateIds(last, rows("b", "", "c")));
    expect(last.ids).toEqual(["a", "b"]);
  });
});

describe("listValue", () => {
  it("counts and names them", () => {
    expect(listValue([])).toBe("None");
    expect(listValue(["test"])).toBe("1: test");
    expect(listValue(["test", "lint"])).toBe("2: test, lint");
  });
});

describe("commandText", () => {
  it("ignores Enter", () => {
    expect(commandText("bun\n", "insertLineBreak")).toBeNull();
    expect(commandText("bun\n", "insertParagraph")).toBeNull();
  });

  it("leaves text on one line alone", () => {
    for (const text of ["", "  bun  run test ", "a \\ b\\"]) expect(commandText(text, "insertText")).toBe(text);
  });

  it("joins the lines of a paste with one space", () => {
    expect(commandText("bun run lint &&\r\n  bun run test", "insertFromPaste")).toBe("bun run lint && bun run test");
    expect(commandText("bun x vitest \\\n\t--run \\\r\n  a.test.ts")).toBe("bun x vitest --run a.test.ts");
    expect(commandText("a\rb\n\n c")).toBe("a b c");
  });

  it("drops a break at the start or the end", () => {
    expect(commandText("\n bun test \\\n")).toBe("bun test");
    expect(commandText("\r\n")).toBe("");
    expect(commandText("  a\nb  ")).toBe("  a b  ");
  });

  it("keeps an escaped backslash before a break", () => {
    expect(commandText("echo a\\\\\nb")).toBe("echo a\\\\ b");
  });
});

describe("addGateDetail", () => {
  it("counts the offers, and is null for none", () => {
    expect(addGateDetail(0)).toBeNull();
    expect(addGateDetail(6)).toBe("6 found in package.json");
  });
});
