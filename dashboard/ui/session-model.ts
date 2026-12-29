/**
 * Whether the hosted page is still signed in (#860).
 *
 * The hosted dashboard sits behind Vercel Authentication. Once its session
 * ends, every address answers a redirect to a login on another origin, which a
 * fetch that follows it reports as a network error: the machine looks gone.
 * So the page's requests go out through this gate, which does not follow
 * redirects. No route of the dashboard answers a read or a command with one,
 * so a redirect can only mean signed out.
 *
 * Once signed out nothing more goes out: a request is refused here, unsent,
 * but for one check each time the page becomes visible, since the operator may
 * have signed in from another tab.
 *
 * The service worker (`app-worker/worker.ts`) takes no part: it handles
 * navigations only, never a read or a command.
 *
 * Pure apart from what it is handed; `session.ts` holds the browser's.
 */
import type { ReadVisibility } from "./query-reads";

/** A request the login answered, or one refused here because the session had already ended: it reached no route. */
export class SessionEndedError extends Error {
  constructor() {
    super("your session has ended");
    this.name = "SessionEndedError";
  }
}

export type PageFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface PageSession {
  /** `fetch`, but a redirect, or a session already ended, rejects with `SessionEndedError`. */
  fetch: PageFetch;
  ended(): boolean;
  /** Called when the session ends and when it is back; returns unsubscribe. */
  onChange(listener: () => void): () => void;
}

export interface PageSessionDeps {
  fetch: PageFetch;
  visibility: ReadVisibility;
  /** A cheap read, asked to learn whether the session is back. */
  checkUrl: string;
}

export function createPageSession({ fetch, visibility, checkUrl }: PageSessionDeps): PageSession {
  let ended = false;
  /** Counts the sign-ins seen: a redirect to a request sent before the last one is old news. */
  let turn = 0;
  const listeners = new Set<() => void>();

  const set = (next: boolean): void => {
    if (ended === next) return;
    ended = next;
    if (!ended) turn += 1;
    for (const listener of listeners) listener();
  };

  const ask = async (url: string, init?: RequestInit): Promise<Response> => {
    const sentIn = turn;
    const response = await fetch(url, { ...init, redirect: "manual" });
    if (response.type !== "opaqueredirect") return response;
    if (sentIn === turn) set(true);
    throw new SessionEndedError();
  };

  const check = async (): Promise<void> => {
    try {
      await ask(checkUrl, { cache: "no-store", credentials: "same-origin" });
    } catch {
      // Still signed out, or no network to tell by: the next time the page shows asks again.
      return;
    }
    // Any answer will do, an error included: the login lets nothing through without a session.
    set(false);
  };

  // For the page's life, like the read layer's own.
  visibility.onChange(() => {
    if (ended && !visibility.hidden()) void check();
  });

  return {
    fetch: async (url, init) => {
      if (ended) throw new SessionEndedError();
      return await ask(url, init);
    },
    ended: () => ended,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
