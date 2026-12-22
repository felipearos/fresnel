// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type CheckState, parseCheck } from "../ci/pr-wait";
import { type CheckReading, readCheck } from "./check-reading";

/** The harness's word for each reading: it does not tell neutral from skipped. */
const HARNESS_WORD: Record<CheckReading, CheckState> = {
  pass: "pass",
  fail: "fail",
  neutral: "skip",
  skipped: "skip",
  pending: "pending",
};

type Row = [label: string, entry: Record<string, unknown>, expected: CheckReading];

const run = (fields: Record<string, unknown>) => ({ __typename: "CheckRun", name: "ci", ...fields });

const COMPLETED: [conclusion: unknown, expected: CheckReading][] = [
  ["ACTION_REQUIRED", "fail"],
  ["CANCELLED", "fail"],
  ["FAILURE", "fail"],
  ["NEUTRAL", "neutral"],
  ["SKIPPED", "skipped"],
  ["STALE", "fail"],
  ["STARTUP_FAILURE", "fail"],
  ["SUCCESS", "pass"],
  ["TIMED_OUT", "fail"],
  [null, "pending"],
  ["", "pending"],
  ["SOMETHING_NEW", "pending"],
  ["success", "pending"],
  ["failure", "pending"],
];

const UNFINISHED = ["QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "PENDING"];

const COMMIT_STATES: [fields: Record<string, unknown>, expected: CheckReading][] = [
  [{ state: "EXPECTED" }, "pending"],
  [{ state: "ERROR" }, "fail"],
  [{ state: "FAILURE" }, "fail"],
  [{ state: "PENDING" }, "pending"],
  [{ state: "SUCCESS" }, "pass"],
  [{ state: "SOMETHING_NEW" }, "pending"],
  [{ state: "success" }, "pending"],
  [{}, "pending"],
];

const ROWS: Row[] = [
  ...COMPLETED.map(([conclusion, expected]): Row => [
    `run COMPLETED, conclusion ${JSON.stringify(conclusion)}`,
    run({ status: "COMPLETED", conclusion }),
    expected,
  ]),
  ["run COMPLETED, conclusion missing", run({ status: "COMPLETED" }), "pending"],
  ...UNFINISHED.flatMap((status) =>
    [null, ""].map((conclusion): Row => [
      `run ${status}, conclusion ${JSON.stringify(conclusion)}`,
      run({ status, conclusion }),
      "pending",
    ]),
  ),
  ["run IN_PROGRESS that carries SUCCESS", run({ status: "IN_PROGRESS", conclusion: "SUCCESS" }), "pending"],
  ["run QUEUED that carries FAILURE", run({ status: "QUEUED", conclusion: "FAILURE" }), "pending"],
  ["run with a lowercase status", run({ status: "completed", conclusion: "SUCCESS" }), "pending"],
  ["run with no status", run({ conclusion: "SUCCESS" }), "pending"],
  ["run without __typename", { name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }, "pass"],
  [
    "run without __typename that has a context too",
    { name: "ci", context: "ci", state: "FAILURE", status: "COMPLETED", conclusion: "SUCCESS" },
    "pass",
  ],
  [
    "commit status with __typename that has a name too",
    { __typename: "StatusContext", name: "ci", context: "ci", state: "FAILURE", status: "COMPLETED", conclusion: "SUCCESS" },
    "fail",
  ],
  ...COMMIT_STATES.flatMap(([fields, expected]): Row[] => [
    [`commit status ${JSON.stringify(fields)}`, { __typename: "StatusContext", context: "ci", ...fields }, expected],
    [`commit status ${JSON.stringify(fields)} without __typename`, { context: "ci", ...fields }, expected],
  ]),
];

describe("readCheck", () => {
  it.each(ROWS)("%s", (_label, entry, expected) => {
    expect(readCheck(entry)).toBe(expected);
    // Parity with the harness: this half fails when `parseCheck` changes alone.
    expect(parseCheck(entry)?.state).toBe(HARNESS_WORD[expected]);
  });

  it("reads an entry with no name, which the harness drops", () => {
    expect(readCheck({ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" })).toBe("fail");
    expect(readCheck({ __typename: "StatusContext", state: "SUCCESS" })).toBe("pass");
  });
});
