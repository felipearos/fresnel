/**
 * The rules of a config's `reviewer` block, kept as a rule leaf (see
 * `gate-rules.ts`): a module that imports nothing, not even a node builtin, a
 * type or another leaf, and only computes, so the harness's config check and
 * the dashboard can judge a value by the same rule without the dashboard
 * reaching into the harness (house rule 3). The small helpers are repeated in
 * each leaf for that reason. Every key of the block is a rule; the roster
 * check and the refusal of an unknown key stay in `project-config.ts`, which
 * has the last word on the whole block.
 */

/** A whole number at least `least`, as the problem with it or null. */
function wholeNumberProblem(value: unknown, where: string, least: number): string | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < least) {
    return `'${where}' must be a whole number of at least ${least}; got ${JSON.stringify(value)}`;
  }
  return null;
}

/** A regular expression over a changed path, as the problem with it or null. */
function pathPatternProblem(value: unknown, where: string): string | null {
  if (typeof value === "string" && value !== "") {
    try {
      new RegExp(value);
      return null;
    } catch {
      // Falls through to the one message: a pattern that does not compile is as unusable as none.
    }
  }
  return `'${where}' must be a regular expression over a changed path; got ${JSON.stringify(value)}`;
}

/**
 * What a reviewer does with its findings: `observe` records the review it
 * would post, `comment` posts it as inline pull request comments.
 */
export const REVIEWER_MODES = ["observe", "comment"] as const;
export type ReviewerMode = (typeof REVIEWER_MODES)[number];

/**
 * The reviewer's rules the dashboard edits (`editRoleRules`): whether it runs,
 * its mode, how hard it may spend the panel's usage windows, and which pull
 * requests it skips (the authors, the branch prefixes, and the docs and tests
 * patterns). That is every key of the block.
 */
export const REVIEWER_RULE_KEYS = [
  "enabled",
  "mode",
  "settleMinutes",
  "maxPerDay",
  "skipAuthors",
  "skipBranchPrefixes",
  "docsPattern",
  "testsPattern",
] as const;

/**
 * What a reviewer runs on when the file says nothing (loggd#3618): observe
 * only, a head that has sat still for five minutes, at most eighty reviews a
 * UTC day (the busiest day so far opened 132 pull requests, and a replay of
 * real arrivals with one review each covers 85% of them at eighty, against
 * 61% at forty), and none of the pull requests whose review would only spend
 * the shared usage windows — Renovate and Dependabot bumps, and a diff of
 * nothing but docs, notes and tests. CI, scripts and configuration are not
 * tests: a mistake there ships.
 */
export const REVIEWER_RULE_DEFAULTS = {
  enabled: true,
  mode: "observe",
  settleMinutes: 5,
  maxPerDay: 80,
  skipAuthors: ["renovate[bot]", "app/renovate", "renovate", "dependabot[bot]", "app/dependabot"] as string[],
  skipBranchPrefixes: ["renovate/", "dependabot/"] as string[],
  docsPattern: "^(docs/|journal/|learnings/)|\\.(md|mdx|markdown|txt|rst)$",
  // What the lookahead leaves out would otherwise match by folder or name: `e2e/playwright.config.ts`, `openapi.spec.yaml`.
  testsPattern:
    "^(?!\\.github/|.*\\.(ya?ml|toml|sh|config\\.[^/]+)$|(.*/)?((package|tsconfig[^/]*)\\.json$|\\.env))(.*/)?((__tests__|e2e)/|[^/]*\\.(test|spec)\\.[^/]+$)",
} as const;

/** Every problem with the rule keys present in a `reviewer` block, in document order. A key left out means its default. */
export function reviewerRuleProblems(block: Readonly<Record<string, unknown>>): string[] {
  const problems: string[] = [];
  if ("enabled" in block && typeof block.enabled !== "boolean") {
    problems.push(`'reviewer.enabled' must be true or false; got ${JSON.stringify(block.enabled)}`);
  }
  if ("mode" in block && !(REVIEWER_MODES as readonly unknown[]).includes(block.mode)) {
    problems.push(`'reviewer.mode' must be 'observe' or 'comment'; got ${JSON.stringify(block.mode)}`);
  }
  if ("settleMinutes" in block) {
    const problem = wholeNumberProblem(block.settleMinutes, "reviewer.settleMinutes", 0);
    if (problem !== null) problems.push(problem);
  }
  if ("maxPerDay" in block) {
    const problem = wholeNumberProblem(block.maxPerDay, "reviewer.maxPerDay", 1);
    if (problem !== null) problems.push(problem);
  }
  for (const key of ["skipAuthors", "skipBranchPrefixes"]) {
    if (!(key in block)) continue;
    const list = block[key];
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string" || item.trim() === "")) {
      problems.push(`'reviewer.${key}' must be a list of non-empty strings; got ${JSON.stringify(list)}`);
    }
  }
  for (const key of ["docsPattern", "testsPattern"]) {
    if (!(key in block)) continue;
    const problem = pathPatternProblem(block[key], `reviewer.${key}`);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}
