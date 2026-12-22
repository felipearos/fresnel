import { describe, expect, it } from "vitest";

import { rollUpChecks } from "./agents-adapter";

const run = (status: string, conclusion = "") => ({ __typename: "CheckRun", name: "test", status, conclusion });
const commit = (state: string) => ({ __typename: "StatusContext", context: "buildkite/acme", state });

describe("rollUpChecks", () => {
  it("reads none for no checks, or for a rollup that is not a list", () => {
    expect(rollUpChecks([])).toBe("none");
    expect(rollUpChecks(null)).toBe("none");
  });

  it("passes when every check run and status succeeded or was skipped", () => {
    expect(
      rollUpChecks([
        run("COMPLETED", "SUCCESS"),
        run("COMPLETED", "SKIPPED"),
        commit("SUCCESS"),
      ]),
    ).toBe("passing");
  });

  it("is pending while any check runs or a status waits", () => {
    expect(rollUpChecks([run("COMPLETED", "SUCCESS"), run("IN_PROGRESS")])).toBe("pending");
    expect(rollUpChecks([commit("PENDING")])).toBe("pending");
  });

  it("fails on any failed check, whatever else is still running", () => {
    expect(rollUpChecks([run("IN_PROGRESS"), run("COMPLETED", "FAILURE")])).toBe("failing");
    expect(rollUpChecks([run("QUEUED"), commit("ERROR")])).toBe("failing");
  });
});
