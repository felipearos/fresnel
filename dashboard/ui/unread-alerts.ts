/**
 * How many alerts of the project are unread, for the bottom bar and the
 * sidebar of a phone, which draw the number on every page.
 *
 * It has a read of its own: the feeds behind the Notifications page are about
 * a megabyte, too much to download each minute for one number. A server older
 * than that read answers it 404. The project then goes back to the
 * Notifications page's read for the rest of the session, as the bar did before.
 *
 * React-free, as `loop-control.ts`, so the fallback is tested with the store
 * and a fake fetch.
 */
import { FIRST_ALERT_PAGE } from "./feed-model";
import type { ControlsFallback } from "./loop-control";
import type { ReadStore } from "./query-reads";
import { notificationsRead, unreadAlertsRead } from "./reads";

export interface UnreadBinding {
  subscribe: (listener: () => void) => () => void;
  /** Null while unknown. */
  getSnapshot: () => number | null;
}

/** For a page that draws no number: it reads nothing. */
export const NO_UNREAD: UnreadBinding = { subscribe: () => () => {}, getSnapshot: () => null };

/** `fallback` remembers the projects whose count was found missing this session. */
export function bindUnreadAlerts(store: () => ReadStore, project: string | null, fallback: ControlsFallback): UnreadBinding {
  const count = unreadAlertsRead(project);
  const feed = notificationsRead(project, FIRST_ALERT_PAGE);
  const target = () => (fallback.missing(count.url) ? feed : count);
  // The last number stands while no read has one: a dropped connection, or the change to the other read.
  let last: number | null = null;

  return {
    subscribe(listener) {
      let current = target();
      let unsubscribe: () => void = () => {};
      let active = true;
      const heard = (): void => {
        if (!active) return;
        const read = store().get(count.url);
        if (read.state === "error" && read.status === 404) fallback.mark(count.url);
        const next = target();
        if (next !== current) {
          current = next;
          unsubscribe();
          unsubscribe = store().subscribe(current.url, current.intervalMs, listener);
        }
        listener();
      };
      unsubscribe = store().subscribe(current.url, current.intervalMs, heard);
      return () => {
        active = false;
        unsubscribe();
      };
    },
    getSnapshot() {
      const read = store().get<{ unread: number }>(target().url);
      if (read.state !== "loading" && read.data !== null) last = read.data.unread;
      return last;
    },
  };
}
