/**
 * The rules of a config's `verifier` block, kept as a rule leaf (see
 * `gate-rules.ts`): a module that imports nothing, not even a node builtin, a
 * type or another leaf, and only computes, so the harness's config check and
 * the dashboard can judge a value by the same rule without the dashboard
 * reaching into the harness (house rule 3). The small helpers are repeated in
 * each leaf for that reason. Only the rules are here: the production, deploy
 * source, Sentry project, language and merge command, and the roster check,
 * stay in `project-config.ts`, which has the last word on the whole block.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** A whole number at least `least`, as the problem with it or null. */
function wholeNumberProblem(value: unknown, where: string, least: number): string | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < least) {
    return `'${where}' must be a whole number of at least ${least}; got ${JSON.stringify(value)}`;
  }
  return null;
}

/**
 * What a verifier does with a verdict: `observe` records it, `report` also
 * comments it on the ticket, `act` also routes a fix or a revert.
 */
export const VERIFIER_MODES = ["observe", "report", "act"] as const;
export type VerifierMode = (typeof VERIFIER_MODES)[number];

/**
 * The `verifier` keys that are rules — how it judges, not where it looks. The
 * dashboard's form edits exactly these (`editRoleRules`); the production URL,
 * deploy source, Sentry project and language stay hand-edited. One list, so a
 * new rule is both validated and editable.
 */
export const VERIFIER_RULE_KEYS = ["enabled", "windowHours", "checkIns", "trafficFloor", "revert", "follow", "mode"] as const;

/**
 * What a verifier's window, check-ins and thresholds mean when the file leaves
 * them out, as felipearos/ralph#560 decided them: a merge is watched for a day
 * and looked at one, six and twenty-four hours after its deploy; a revert is
 * proposed only for an issue whose rate is five times its baseline and whose
 * impact reaches ten events or two distinct users (`verifier/verdict.ts` reads
 * the impact bar as either; `minEvents` has no default in the spec, so ten is
 * this file's choice).
 *
 * One constant beside the validator, the `CLERK_DEFAULTS` precedent, so the
 * gate and the apply cannot disagree about a window.
 */
export const VERIFIER_RULE_DEFAULTS = {
  // On unless the file says otherwise (#789): every verifier before the switch was on.
  enabled: true,
  windowHours: 24,
  checkIns: [1, 6, 24] as number[],
  // A quiet production says nothing about a change: without the floor, no
  // traffic would read as "no errors" and verify it.
  trafficFloor: true,
  revert: { rateFactor: 5, minEvents: 10, minUsers: 2 },
  follow: { loopPrs: true, humanPrs: true },
  // Observe only: reporting or acting is always a reviewed edit to the file.
  mode: "observe",
} as const;

/** Every problem with the rule keys present in a `verifier` block, in document order. A key left out means its default. */
export function verifierRuleProblems(block: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  const windowOk = !("windowHours" in block) || isPositive(block.windowHours);
  if (!windowOk) problems.push(`'verifier.windowHours' must be a positive number; got ${JSON.stringify(block.windowHours)}`);
  // A shorter window with the default check-ins would schedule a check-in
  // after the watch has ended, so a window below the last default asks for
  // check-ins of its own rather than having some silently dropped.
  const lastDefault = VERIFIER_RULE_DEFAULTS.checkIns[VERIFIER_RULE_DEFAULTS.checkIns.length - 1]!;
  if (!("checkIns" in block) && windowOk && "windowHours" in block && (block.windowHours as number) < lastDefault) {
    problems.push(
      `'verifier.checkIns' must be set when 'verifier.windowHours' is under ${lastDefault}: the default check-ins (${VERIFIER_RULE_DEFAULTS.checkIns.join(", ")} hours) pass a ${block.windowHours as number}-hour window`,
    );
  }
  if ("checkIns" in block) {
    const checkIns = block.checkIns;
    if (!Array.isArray(checkIns) || checkIns.length === 0) {
      problems.push(`'verifier.checkIns' must be a non-empty list of hours after the deploy; got ${JSON.stringify(checkIns)}`);
    } else {
      const window = windowOk ? ((block.windowHours as number | undefined) ?? VERIFIER_RULE_DEFAULTS.windowHours) : null;
      for (const [index, hours] of checkIns.entries()) {
        if (!isPositive(hours)) {
          problems.push(`'verifier.checkIns[${index}]' must be a positive number; got ${JSON.stringify(hours)}`);
          continue;
        }
        const previous = checkIns[index - 1];
        if (index > 0 && isPositive(previous) && hours <= previous) {
          problems.push(`'verifier.checkIns[${index}]' must come after ${previous}: check-ins are strictly ascending; got ${hours}`);
        }
        // A check-in past the window would look at a merge nobody follows any more.
        if (window !== null && hours > window) {
          problems.push(`'verifier.checkIns[${index}]' must be within the ${window}-hour window; got ${hours}`);
        }
      }
    }
  }

  if ("trafficFloor" in block && typeof block.trafficFloor !== "boolean") {
    problems.push(`'verifier.trafficFloor' must be true or false; got ${JSON.stringify(block.trafficFloor)}`);
  }

  if ("revert" in block) {
    const revert = block.revert;
    if (!isObject(revert)) {
      problems.push(`'verifier.revert' must be an object of 'rateFactor', 'minEvents' and 'minUsers'; got ${JSON.stringify(revert)}`);
    } else {
      for (const key of Object.keys(revert)) {
        if (!["rateFactor", "minEvents", "minUsers"].includes(key)) problems.push(`unknown key 'verifier.revert.${key}'`);
      }
      // A factor of 1 or less would read a flat or falling rate as a rise, and
      // `verifier/verdict.ts` skips the rate rule for one — so it is refused
      // here rather than accepted and silently ignored.
      if ("rateFactor" in revert && !(isPositive(revert.rateFactor) && revert.rateFactor > 1)) {
        problems.push(`'verifier.revert.rateFactor' must be a number greater than 1; got ${JSON.stringify(revert.rateFactor)}`);
      }
      for (const key of ["minEvents", "minUsers"] as const) {
        if (!(key in revert)) continue;
        const problem = wholeNumberProblem(revert[key], `verifier.revert.${key}`, 1);
        if (problem) problems.push(problem);
      }
    }
  }

  if ("follow" in block) {
    const follow = block.follow;
    if (!isObject(follow)) {
      problems.push(`'verifier.follow' must be an object of 'loopPrs' and 'humanPrs'; got ${JSON.stringify(follow)}`);
    } else {
      for (const key of Object.keys(follow)) {
        if (key !== "loopPrs" && key !== "humanPrs") problems.push(`unknown key 'verifier.follow.${key}'`);
      }
      for (const key of ["loopPrs", "humanPrs"] as const) {
        if (key in follow && typeof follow[key] !== "boolean") problems.push(`'verifier.follow.${key}' must be true or false; got ${JSON.stringify(follow[key])}`);
      }
      // Following nothing is a verifier that never verifies anything while reading as running.
      if (follow.loopPrs === false && follow.humanPrs === false) problems.push("'verifier.follow' must follow loop PRs, human PRs or both");
    }
  }

  if ("enabled" in block && typeof block.enabled !== "boolean") {
    problems.push(`'verifier.enabled' must be true or false; got ${JSON.stringify(block.enabled)}`);
  }
  if ("mode" in block && !(VERIFIER_MODES as readonly unknown[]).includes(block.mode)) {
    problems.push(`'verifier.mode' must be 'observe', 'report' or 'act'; got ${JSON.stringify(block.mode)}`);
  }
  return problems;
}
