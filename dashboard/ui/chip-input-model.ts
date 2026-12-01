/**
 * What a chip field holds once typed text is committed (Enter, or leaving the
 * field). The text is one entry whole: a comma is part of a check name
 * ("test (linux, node20)") or a path as often as it is a separator, so a
 * pasted list is not split. Blank text and an entry already listed add nothing.
 */
export function chipsAfterCommit(values: readonly string[], typed: string): string[] {
  const entry = typed.trim();
  if (entry === "" || values.includes(entry)) return [...values];
  return [...values, entry];
}
