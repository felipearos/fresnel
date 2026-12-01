/**
 * The page's toasts as a tiny store: a short line that says an action landed
 * (a project added, a project put to sleep) or did not, without a modal. Pure
 * apart from the timers it is handed, so a test drives it with fake ones.
 *
 * A toast lives `TOAST_MS` (an error twice as long, since it must be read),
 * at most `TOAST_LIMIT` show at once and the oldest gives way, and one with
 * the same `key` as a showing one replaces it rather than stacking: a double
 * click says it once.
 */
export type ToastTone = "success" | "info" | "error";

export interface ToastInput {
  tone: ToastTone;
  title: string;
  description?: string;
  /** Replaces a showing toast with the same key instead of adding another. */
  key?: string;
}

export interface Toast extends ToastInput {
  id: number;
}

export const TOAST_MS = 5_000;
export const TOAST_LIMIT = 3;

export interface ToastTimers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

export interface ToastStore {
  show(input: ToastInput): number;
  dismiss(id: number): void;
  list(): readonly Toast[];
  subscribe(listener: () => void): () => void;
}

export function createToastStore(timers: ToastTimers): ToastStore {
  let toasts: readonly Toast[] = [];
  let next = 1;
  const handles = new Map<number, unknown>();
  const listeners = new Set<() => void>();
  const emit = (): void => listeners.forEach((listener) => listener());

  const dismiss = (id: number): void => {
    if (!toasts.some((toast) => toast.id === id)) return;
    timers.clear(handles.get(id));
    handles.delete(id);
    toasts = toasts.filter((toast) => toast.id !== id);
    emit();
  };

  return {
    show(input) {
      const id = next++;
      const replaced = input.key === undefined ? [] : toasts.filter((toast) => toast.key === input.key);
      for (const old of replaced) {
        timers.clear(handles.get(old.id));
        handles.delete(old.id);
      }
      let kept = toasts.filter((toast) => !replaced.includes(toast));
      while (kept.length >= TOAST_LIMIT) {
        const oldest = kept[0]!;
        timers.clear(handles.get(oldest.id));
        handles.delete(oldest.id);
        kept = kept.slice(1);
      }
      toasts = [...kept, { ...input, id }];
      handles.set(id, timers.set(() => dismiss(id), input.tone === "error" ? TOAST_MS * 2 : TOAST_MS));
      emit();
      return id;
    },
    dismiss,
    list: () => toasts,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
