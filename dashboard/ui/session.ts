/**
 * The browser's side of `session-model.ts` (#860): the hosted page's one
 * session gate, the fetch every relayed read and command goes through, and the
 * hook that says the session has ended. On the local dashboard, and on the
 * open intake deployment, which has no login, there is no gate at all.
 */
import { useSyncExternalStore } from "react";

import { isIntakeSurface, isRemote } from "./api";
import type { ReadVisibility } from "./query-reads";
import { createPageSession, type PageFetch, type PageSession } from "./session-model";

/** The tab's visibility, for whatever stops while nobody looks. */
export const pageVisibility: ReadVisibility = {
  hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  onChange: (listener) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
};

// Not a bare `window.fetch`, which throws "Illegal invocation" when called off the window.
const browserFetch: PageFetch = (url, init) => window.fetch(url, init);

let session: PageSession | null | undefined;

/** Made on first use, never at import, so importing this never touches the document. */
export function pageSession(): PageSession | null {
  if (session === undefined) {
    session = isRemote() && !isIntakeSurface() ? createPageSession({ fetch: browserFetch, visibility: pageVisibility, checkUrl: "/api/projects" }) : null;
  }
  return session;
}

/**
 * The page's fetch: through the gate where there is one. A new request to a
 * route the hosted function serves goes out through it too: with a plain
 * `fetch`, an ended session would read as a network error.
 */
export const pageFetch: PageFetch = (url, init) => (pageSession()?.fetch ?? browserFetch)(url, init);

const subscribe = (listener: () => void): (() => void) => pageSession()?.onChange(listener) ?? (() => {});
const ended = (): boolean => pageSession()?.ended() ?? false;

export const useSessionEnded = (): boolean => useSyncExternalStore(subscribe, ended, () => false);

/** To the login and back: a full navigation to this same address, which the login returns to. */
export function signIn(): void {
  // Without the hash: with one, going to the same address would only scroll.
  window.location.assign(window.location.pathname + window.location.search);
}
