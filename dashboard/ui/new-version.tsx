/**
 * Registers the service worker, and says when a new version of the dashboard
 * is ready (#858). When to ask and what an answer means is
 * `new-version-model.ts`; this file holds the browser's side and the notice.
 */
import { RefreshCw } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { createNewVersionWatch, type NewVersionWatch } from "./new-version-model";

const meta = (name: string): string | null => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? null;

/** Null when the build is not installable (the demo, the intake deployment, the dev server) or the browser has no service workers. */
function browserWatch(): NewVersionWatch | null {
  const buildId = meta("ralph-build");
  if (meta("ralph-installable") !== "1" || !buildId) return null;
  // Typed as always there, but absent on plain http and in some private
  // windows, and in a sandboxed frame reading it throws. This runs as the page
  // loads, so a throw would leave it blank.
  let workers: ServiceWorkerContainer | undefined;
  try {
    workers = navigator.serviceWorker;
  } catch {
    return null;
  }
  if (!workers) return null;
  return createNewVersionWatch<ServiceWorker>({
    buildId,
    register: () => workers.register("/sw.js", { scope: "/", updateViaCache: "none" }),
    visibility: {
      hidden: () => document.visibilityState === "hidden",
      onChange: (listener) => {
        document.addEventListener("visibilitychange", listener);
        return () => document.removeEventListener("visibilitychange", listener);
      },
    },
    onControllerChange: (listener) => {
      workers.addEventListener("controllerchange", listener);
      return () => workers.removeEventListener("controllerchange", listener);
    },
    send: (worker, onAnswer) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (event) => onAnswer(event.data);
      worker.postMessage("build-id", [port2]);
      return () => port1.close();
    },
    timers: {
      set: (run, ms) => setTimeout(run, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  });
}

// One for the page, so a dismissal outlives StrictMode's second mount.
const watch = browserWatch();

/** The notice, as one more line of the Toaster's column. */
export function NewVersion() {
  return watch && <Notice watch={watch} />;
}

function Notice({ watch }: { watch: NewVersionWatch }) {
  useEffect(() => watch.start(), [watch]);
  const ready = useSyncExternalStore(watch.subscribe, watch.ready, watch.ready);
  if (!ready) return null;
  // 44px high where a finger presses it.
  const touch = "max-sm:h-11 max-sm:px-4 pointer-coarse:h-11 pointer-coarse:px-4";
  return (
    <li
      role="status"
      className="pointer-events-auto flex items-start gap-2.5 border bg-popover px-3 py-2.5 text-sm text-popover-foreground shadow-lg"
    >
      <RefreshCw aria-hidden className="mt-0.5 size-4 shrink-0 text-status-info" />
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">A new version is ready</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" className={touch} onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Button size="sm" variant="ghost" className={touch} onClick={watch.dismiss}>
            Dismiss
          </Button>
        </div>
      </div>
    </li>
  );
}
