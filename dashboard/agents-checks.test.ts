import { describe, expect, it } from "vitest";

import { rollUpChecks } from "./agents-adapter";

describe("rollUpChecks", () => {
  it("reads none for no checks, or for a rollup that is not a list", () => {
    expect(rollUpChecks([])).toBe("none");
    expect(rollUpChecks(null)).toBe("none");
  });

  it("passes when every check run and status succeeded or was skipped", () => {
    expect(
      rollUpChecks([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { status: "COMPLETED", conclusion: "SKIPPED" },
        { state: "SUCCESS" },
      ]),
    ).toBe("passing");
  });

  it("is pending while any check runs or a status waits", () => {
    expect(rollUpChecks([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "IN_PROGRESS" }])).toBe("pending");
    expect(rollUpChecks([{ state: "PENDING" }])).toBe("pending");
  });

  it("fails on any failed check, whatever else is still running", () => {
    expect(rollUpChecks([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }])).toBe("failing");
    expect(rollUpChecks([{ status: "QUEUED" }, { state: "ERROR" }])).toBe("failing");
  });
});
