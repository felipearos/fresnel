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
 * draws apart. `readStanding` is the one place a page departs from it.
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

/** Mergify's check for one of its queue rules, `Rule: <name> (queue)`. */
const QUEUE_RULE = /^Rule: .+ \(queue\)$/;
/** Mergify's check for the queue itself: running while the pull request is in it. */
const MERGE_QUEUE = "Mergify Merge Queue";

/** Whether a check is a merge queue's own. By words, not `MERGE_QUEUE`: another queue names its check its own way. */
export function isQueueCheck(name: string): boolean {
  return /merge queue/i.test(name);
}

export interface StandingCheck {
  name: string;
  reading: CheckReading;
}

/**
 * A pull request's checks as they count toward its standing: a failed Mergify
 * queue rule is `neutral` while the merge queue's own check runs. The rule's
 * check stays failed or cancelled after a dequeue, on the same head, even once
 * the pull request is queued again.
 *
 * Out of the queue the failed rule still counts: Mergify then leaves its queue
 * check neutral, so the rule is the one check that says the queue gave the pull
 * request back.
 */
export function discountLeftoverRules(checks: readonly StandingCheck[]): readonly StandingCheck[] {
  if (!checks.some((check) => check.name === MERGE_QUEUE && check.reading === "pending")) return checks;
  return checks.map((check) => (check.reading === "fail" && QUEUE_RULE.test(check.name) ? { ...check, reading: "neutral" } : check));
}

/**
 * A `statusCheckRollup` as it counts toward the standing. A list of the checks
 * uses `readCheck`, to show a leftover rule's own result.
 */
export function readStanding(rollup: readonly unknown[]): readonly StandingCheck[] {
  return discountLeftoverRules(
    rollup.flatMap((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
      const check = entry as Record<string, unknown>;
      return [{ name: String(check.name ?? check.context ?? ""), reading: readCheck(check) }];
    }),
  );
}
