/**
 * The one reading of a pull request check, shared by every page that draws
 * one, so two pages cannot disagree about the same check.
 *
 * The rules are the harness's own (`parseCheck` in `ci/pr-wait.ts`), so a page
 * reads a check as a loop does. A loop then judges only the required checks;
 * the pages summarise all of them. The rules are copied because the dashboard
 * may not import harness code; `check-reading.test.ts` runs both over every
 * value GitHub documents, and fails when one side reads one differently (a new
 * GitHub value needs a row there). The harness's single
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

/** Mergify's check for one of its queue rules, `Rule: <name> (queue)`; not its `Mergify Merge Queue`. */
const QUEUE_RULE = /^Rule: .+ \(queue\)$/;

/**
 * One entry as it counts toward its pull request's standing: `readCheck`, but
 * a failed Mergify queue rule is `neutral`. After a dequeue that check stays
 * failed on the same head, even once the pull request is queued again, so it
 * says nothing about the code. A failed `Mergify Merge Queue` still counts. A
 * list of the checks reads each with `readCheck`, so the rule's own result shows.
 */
export function readStandingCheck(entry: Record<string, unknown>): CheckReading {
  const reading = readCheck(entry);
  return reading === "fail" && typeof entry.name === "string" && QUEUE_RULE.test(entry.name) ? "neutral" : reading;
}
