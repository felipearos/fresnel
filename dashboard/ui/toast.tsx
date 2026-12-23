/**
 * The page's toasts: `toast(...)` from anywhere, drawn by the one `<Toaster>`
 * mounted at the root. The store is `toast-model.ts`; this file only holds the
 * page's instance and draws it, bottom right, above everything.
 */
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { createToastStore, type ToastInput, type ToastTone } from "./toast-model";

const store = createToastStore({
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** Show a toast; answers its id, for a caller that wants to dismiss it early. */
export const toast = (input: ToastInput): number => store.show(input);

const ICON: Record<ToastTone, { icon: typeof Info; className: string }> = {
  success: { icon: CircleCheck, className: "text-status-good" },
  info: { icon: Info, className: "text-status-info" },
  error: { icon: CircleAlert, className: "text-status-bad" },
};

/** `children` are `<li>`s drawn after the toasts, in the same column so that nothing overlaps. */
export function Toaster({ children }: { children?: ReactNode }) {
  const toasts = useSyncExternalStore(store.subscribe, store.list, store.list);
  // Always mounted, empty or not: a live region inserted with its text already
  // in it is often not announced.
  return (
    <ol
      aria-label="Notifications"
      aria-live="polite"
      data-corner-note
      className="pointer-events-none fixed right-4 bottom-4 z-[100] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map(({ id, tone, title, description }) => {
        const { icon: Icon, className } = ICON[tone];
        return (
          <li
            key={id}
            role={tone === "error" ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 border bg-popover px-3 py-2.5 text-sm text-popover-foreground shadow-lg",
              tone === "error" && "border-l-2 border-l-status-bad",
            )}
          >
            <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", className)} />
            <div className="min-w-0 flex-1">
              <p className="font-medium break-words">{title}</p>
              {description !== undefined && <p className="mt-0.5 text-xs break-words text-muted-foreground">{description}</p>}
            </div>
            <button
              type="button"
              aria-label="Dismiss"
              data-slot="toast-dismiss"
              className="shrink-0 text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
              onClick={() => store.dismiss(id)}
            >
              <X className="size-3.5" />
            </button>
          </li>
        );
      })}
      {children}
    </ol>
  );
}
