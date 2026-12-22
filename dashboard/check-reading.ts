/**
 * The one reading of a pull request check, shared by every page that draws
 * one, so two pages cannot disagree about the same check.
 *
 * The rules are the harness's own (`parseCheck` in `ci/pr-wait.ts`), so a page
 * says what a loop waiting on that pull request sees. They are copied because
 * the dashboard may not import harness code; `check-reading.test.ts` is the
 * parity fence that fails when either side changes alone. The harness's single
 * `skip` is split into `neutral` and `skipped`, which the pull request page
 * draws apart.
 *
 * A cancelled Buildkite build arrives from GitHub as FAILURE, so it cannot be
 * told apart from a red one here.
 */
export type CheckReading = "pass" | "fail" | "neutral" | "skipped" | "pending";

const FAILED_CONCLUSIONS: ReadonlySet<unknown> = new Set([
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "STALE",
]);

/**
 * One `statusCheckRollup` entry: a CheckRun or a legacy StatusContext. A value
 * it does not know is `pending`, never a pass. A nameless entry is read too:
 * whether to show one is the caller's decision.
 */
export function readCheck(entry: Record<string, unknown>): CheckReading {
  if (entry.__typename === "StatusContext" || ("context" in entry && !("name" in entry))) {
    if (entry.state === "SUCCESS") return "pass";
    return entry.state === "FAILURE" || entry.state === "ERROR" ? "fail" : "pending";
  }
  // A run that has not completed can still carry the conclusion of an earlier attempt.
  if (entry.status !== "COMPLETED") return "pending";
  if (entry.conclusion === "SUCCESS") return "pass";
  if (entry.conclusion === "NEUTRAL") return "neutral";
  if (entry.conclusion === "SKIPPED") return "skipped";
  return FAILED_CONCLUSIONS.has(entry.conclusion) ? "fail" : "pending";
}
