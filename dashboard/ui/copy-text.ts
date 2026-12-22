/**
 * The one door to the clipboard (#620), pinned by `copy-text.test.ts`.
 * Resolves true when `text` was written and false when it was not; it never
 * rejects, so a copy button only has to say which.
 *
 * WHY the catch covers the lookup too: a page served over plain http on a
 * non-loopback name has no `navigator.clipboard` at all, so reading it there
 * throws before any promise exists for a caller to handle.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
