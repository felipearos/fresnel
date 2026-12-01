/**
 * Whether a page-wide shortcut should leave a key press alone: it belongs to
 * something being typed into, carries a modifier or is a repeat, or a dialog
 * or menu is open and owns the keyboard. Shared by every global shortcut (the
 * rail's Add project, the side panel's `]`, `/` and Escape) so none of them
 * fires inside a field or behind a dialog.
 */
export function typingOrBusy(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat) return true;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return true;
  return document.querySelector('[role="dialog"], [role="menu"], [role="alertdialog"], [role="listbox"]') !== null;
}
