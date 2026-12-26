import { describe, expect, it } from "vitest";

import type { SetupForm } from "./settings-form-model";
import { addStepDetail, cleanUpRow, movedStep, setupTimeLine, stepLimit, stepMark } from "./worktrees-phone-model";

const step = (name: string, timeoutSeconds = ""): SetupForm["steps"][number] => ({ name, command: "x", timeoutSeconds, installsDependencies: false });

describe("stepMark", () => {
  it("says new and edited, and nothing for a saved step", () => {
    expect(stepMark({ row: "new", problem: false, warning: false })).toEqual({ tone: "info", label: "New" });
    expect(stepMark({ row: "changed", problem: false, warning: false })).toEqual({ tone: "warn", label: "Edited" });
    expect(stepMark({ row: "same", problem: false, warning: false })).toBeNull();
  });

  it("turns bad for a problem and keeps the label", () => {
    expect(stepMark({ row: "new", problem: true, warning: true })).toEqual({ tone: "bad", label: "New" });
    expect(stepMark({ row: "changed", problem: true, warning: true })).toEqual({ tone: "bad", label: "Edited" });
    expect(stepMark({ row: "same", problem: true, warning: true })).toEqual({ tone: "bad", label: "Has a problem" });
  });

  it("turns amber for a warning alone", () => {
    expect(stepMark({ row: "same", problem: false, warning: true })).toEqual({ tone: "warn", label: "Has a warning" });
    expect(stepMark({ row: "new", problem: false, warning: true })).toEqual({ tone: "warn", label: "New" });
  });
});

describe("setupTimeLine", () => {
  const line = (...limits: string[]) => setupTimeLine({ steps: limits.map((limit, index) => step(`s${index}`, limit)) });

  it("says what is left, a blank limit counted as the default", () => {
    expect(line()).toEqual({ text: "150 s left of 150 s", over: false });
    expect(line("")).toEqual({ text: "30 s left of 150 s", over: false });
    expect(line("", "30")).toEqual({ text: "0 s left of 150 s", over: false });
  });

  it("says how far over the limit the steps are", () => {
    expect(line("", "50")).toEqual({ text: "20 s over the 150 s limit", over: true });
  });
});

describe("movedStep", () => {
  const steps = [step("a"), step("b"), step("c")];

  it("moves a step one place and keeps the objects", () => {
    const down = movedStep(steps, 0, 1);
    expect(down.map(({ name }) => name)).toEqual(["b", "a", "c"]);
    expect(down[0]).toBe(steps[1]);
    expect(down[1]).toBe(steps[0]);
    expect(movedStep(steps, 2, -1).map(({ name }) => name)).toEqual(["a", "c", "b"]);
    expect(steps.map(({ name }) => name)).toEqual(["a", "b", "c"]);
  });

  it("gives the same list back when there is nowhere to go", () => {
    expect(movedStep(steps, 0, -1)).toBe(steps);
    expect(movedStep(steps, 2, 1)).toBe(steps);
    expect(movedStep(steps, -1, 1)).toBe(steps);
    expect(movedStep(steps, 3, -1)).toBe(steps);
  });
});

describe("stepLimit", () => {
  it("shows the limit, and the default for a blank one", () => {
    expect(stepLimit(step("a", "45"))).toBe("45 s");
    expect(stepLimit(step("a"))).toBe("120 s");
    expect(stepLimit(step("a", "  "))).toBe("120 s");
  });
});

describe("cleanUpRow", () => {
  it("counts one and several", () => {
    expect(cleanUpRow(1)).toEqual({ title: "1 worktree folder is gone", detail: "Git still has it registered" });
    expect(cleanUpRow(3)).toEqual({ title: "3 worktree folders are gone", detail: "Git still has them registered" });
  });
});

describe("addStepDetail", () => {
  it("counts the suggestions, and is null for none", () => {
    expect(addStepDetail(0)).toBeNull();
    expect(addStepDetail(1)).toBe("1 suggested");
    expect(addStepDetail(2)).toBe("2 suggested");
  });
});
