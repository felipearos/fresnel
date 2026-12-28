/**
 * The rules of a config's `sentinel` block, kept as a rule leaf (see
 * `gate-rules.ts`): a module that imports nothing, not even a node builtin, a
 * type or another leaf, and only computes, so the harness's config check and
 * the dashboard can judge a value by the same rule without the dashboard
 * reaching into the harness (house rule 3). The small helpers are repeated in
 * each leaf for that reason. Only the rules are here: the reporter, the
 * language and the roster check stay in `project-config.ts`, which has the
 * last word on the whole block.
 */

const isPositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** A whole number at least `least`, as the problem with it or null. */
function wholeNumberProblem(value: unknown, where: string, least: number): string | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < least) {
    return `'${where}' must be a whole number of at least ${least}; got ${JSON.stringify(value)}`;
  }
  return null;
}

/**
 * What a sentinel does with an issue that clears its bar: `observe` records
 * the ticket it would file, `file` files it.
 */
export const SENTINEL_MODES = ["observe", "file"] as const;
export type SentinelMode = (typeof SENTINEL_MODES)[number];

/**
 * The `sentinel` keys that are rules — how high its bar is and what it does
 * past it, not which reporter it reads. The dashboard's form edits exactly
 * these (`editRoleRules`); the reporter and language stay hand-edited, the
 * `VERIFIER_RULE_KEYS` precedent.
 */
export const SENTINEL_RULE_KEYS = ["enabled", "lookbackHours", "minEvents", "minUsers", "maxPerDay", "mode"] as const;

/**
 * What a sentinel's lookback, bar and daily cap mean when the file leaves them
 * out: a day of errors, an issue worth a ticket at ten events or two distinct
 * users (the verifier's revert bar, so the two roles agree on what matters),
 * and at most five tickets a day, so a noisy production cannot flood the
 * backlog overnight.
 *
 * One constant beside the validator, the `VERIFIER_RULE_DEFAULTS` precedent.
 */
export const SENTINEL_RULE_DEFAULTS = {
  // On unless the file says otherwise (#789), as the verifier's.
  enabled: true,
  lookbackHours: 24,
  minEvents: 10,
  minUsers: 2,
  maxPerDay: 5,
  // Observe only: filing tickets is always a reviewed edit to the file.
  mode: "observe",
} as const;

/** Every problem with the rule keys present in a `sentinel` block, in document order. A key left out means its default. */
export function sentinelRuleProblems(block: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  if ("enabled" in block && typeof block.enabled !== "boolean") {
    problems.push(`'sentinel.enabled' must be true or false; got ${JSON.stringify(block.enabled)}`);
  }
  if ("lookbackHours" in block && !isPositive(block.lookbackHours)) {
    problems.push(`'sentinel.lookbackHours' must be a positive number; got ${JSON.stringify(block.lookbackHours)}`);
  }
  for (const key of ["minEvents", "minUsers", "maxPerDay"]) {
    if (!(key in block)) continue;
    const problem = wholeNumberProblem(block[key], `sentinel.${key}`, 1);
    if (problem !== null) problems.push(problem);
  }
  if ("mode" in block && !(SENTINEL_MODES as readonly unknown[]).includes(block.mode)) {
    problems.push(`'sentinel.mode' must be 'observe' or 'file'; got ${JSON.stringify(block.mode)}`);
  }
  return problems;
}
