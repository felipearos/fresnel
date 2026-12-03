import { describe, expect, it } from "vitest";

import { healthPills, loopHealth } from "./project-header-model";

describe("loopHealth", () => {
  it("counts busy loops as healthy, beside the good ones", () => {
    expect(loopHealth(["good", "info", "warn", "bad", "bad", "neutral"])).toEqual({ healthy: 2, attention: 1, failing: 2 });
  });

  it("counts nothing for a project with no loops", () => {
    expect(loopHealth([])).toEqual({ healthy: 0, attention: 0, failing: 0 });
  });
});

describe("healthPills", () => {
  it("leaves out the zero counts, in healthy, attention, failing order", () => {
    expect(healthPills({ healthy: 8, attention: 0, failing: 1 })).toEqual([
      { tone: "good", label: "healthy", count: 8 },
      { tone: "bad", label: "failing", count: 1 },
    ]);
  });

  it("draws no pill when every count is zero", () => {
    expect(healthPills({ healthy: 0, attention: 0, failing: 0 })).toEqual([]);
  });
});
