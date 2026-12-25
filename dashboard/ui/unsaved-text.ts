/**
 * Whether a form on the page holds text the operator typed and has not saved
 * (#872), so that a tapped alert opens another window instead of moving this
 * one.
 *
 * Two things say so. A form on the shared draft session (`form-draft.ts`)
 * holds its unsent changes here, since they outlive their fields: a project's
 * Settings keeps them from one section to the next. The other forms keep their
 * text in state of their own, so it is read off the fields themselves, and a
 * form added later is covered without knowing about this. A field counts while it is on the page and differs from
 * what it held when it was first entered. So a field that was saved and is
 * still open counts too: that costs a second window, and the opposite mistake
 * would cost the text. A search box is not a form, and never counts.
 */
type TextField = HTMLInputElement | HTMLTextAreaElement;

/** One entry per form with unsent changes. */
const drafts = new Set<symbol>();

/** Counts a form's unsent changes as unsaved text until the function it answers is called. */
export function holdDraft(): () => void {
  const draft = Symbol("draft");
  drafts.add(draft);
  return () => void drafts.delete(draft);
}

/** Whether a form holds unsent changes that go with its page: leaving it loses them. */
export const draftHeld = (): boolean => drafts.size > 0;

/** The inputs that hold no text of the operator's. */
const NOT_TEXT = new Set(["search", "checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image", "hidden"]);

function isTextField(target: EventTarget | null): target is TextField {
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NOT_TEXT.has(target.type));
}

/** Starts watching `root`; answers whether it holds unsaved text now. */
export function watchUnsavedText(root: Document): () => boolean {
  const before = new Map<TextField, string>();
  root.addEventListener("focusin", ({ target }) => {
    for (const field of before.keys()) if (!field.isConnected) before.delete(field);
    if (isTextField(target) && !before.has(target)) before.set(target, target.value);
  });
  return () => drafts.size > 0 || [...before].some(([field, value]) => field.isConnected && field.value !== value);
}
