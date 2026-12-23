/**
 * The page's side of a tapped alert (#872): the service worker
 * (`app-worker/worker.ts`) asks each open window whether it can be moved, and
 * sends the address to one that can. The page goes there by its own router, so
 * nothing is loaded again.
 */
import { isIntakeSurface } from "./api";
import { shellPage } from "./project-model";
import { watchUnsavedText } from "./unsaved-text";

export interface OpenAddressDeps {
  origin: string;
  /** Whether the window may be taken elsewhere. */
  movable: () => boolean;
  /** Goes to a path of this dashboard, with its query. */
  go: (address: string) => void;
}

/** What the page does with one message of the worker's; anything else is ignored. */
export function answerWorker(event: Pick<MessageEvent, "data" | "ports">, { origin, movable, go }: OpenAddressDeps): void {
  const message = event.data as { type?: unknown; href?: unknown } | null;
  if (message?.type === "can-move") {
    event.ports[0]?.postMessage(movable());
  } else if (message?.type === "open" && typeof message.href === "string" && URL.canParse(message.href)) {
    const url = new URL(message.href);
    if (url.origin === origin) go(`${url.pathname}${url.search}${url.hash}`);
  }
}

export function listenForOpenAddress(go: (address: string) => void): void {
  const hasUnsavedText = watchUnsavedText(document);
  // The intake page has a theme of its own, set as it loads, that the dashboard would be drawn in.
  const movable = (): boolean => !hasUnsavedText() && shellPage(window.location.pathname, isIntakeSurface()).kind === "dashboard";
  try {
    // Typed as always there, but absent on plain http, and reading it throws in a sandboxed frame.
    const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    workers?.addEventListener("message", (event) => answerWorker(event, { origin: window.location.origin, movable, go }));
  } catch {
    // No worker, so no alert is tapped either.
  }
}
