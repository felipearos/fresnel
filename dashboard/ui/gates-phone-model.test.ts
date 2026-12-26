import { describe, expect, it } from "vitest";

import type { GateRunStepState, GateRunView } from "../contracts";
import { addGateDetail, commandText, gateMark, listValue } from "./gates-phone-model";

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
