/**
 * A role's rule problems said for a person. The verdict is the harness's: its
 * rule leaves (`loop/verifier-rules.ts` and its two siblings) name each
 * problem by the config key it is about, and a sheet says it in plain words
 * under the field that holds that key.
 */

/** The field a problem is about: `'verifier.revert.minUsers' must …` is `minUsers`'s, and a list's item is the list's. */
export function problemField(problem: string): string | null {
  const path = /^'[a-z]+\.([^']+)'/.exec(problem)?.[1];
  return path?.split(".").pop()?.replace(/\[\d+\]$/, "") ?? null;
}

/** The plain words of each field that has a problem. */
export function plainProblems<Field extends string>(problems: readonly string[], words: Readonly<Record<Field, string>>): Partial<Record<Field, string>> {
  const named = new Set(problems.map(problemField));
  return Object.fromEntries(Object.entries(words).filter(([field]) => named.has(field))) as Partial<Record<Field, string>>;
}
