/**
 * The notification feed and the audit history as registry decisions (#355).
 *
 *   GET  /api/notifications              every loop's feed, and the newest alerts across them;
 *                                        `?offset=&limit=` (with `unread=1`, `loop`, `kind`,
 *                                        `q`) asks for one filtered page of them instead.
 *   GET  /api/notifications/unread       how many alerts are unread, and nothing else.
 *   GET  /api/loops/:name/notifications  one loop's feed.
 *   GET  /api/loops/:name/history        one loop's audit history.
 *   POST /api/notifications/read         `{ "loop", "through" }`: mark that loop's
 *                                        alerts up to `through` read.
 *
 * The reads resolve each loop to its checkout from the same runtime read the
 * panels use, and answer whatever the records hold: a loop with no checkout,
 * or a record that cannot be read, is a `problem` on its view, never an error.
 * The one write is the read mark, which records only what the operator has
 * seen. No projection logic lives here and no process is run. The dispatcher
 * owns the paths, the methods and the 405; without the records configured
 * every row is not served.
 */
import { parseAlertQuery } from "./alert-filter";
import { ControlRouteError, parseMarkRead, readBody } from "./command-requests";
import type { Dashboard, HistoryView, MarkReadResult, NotificationFeed, NotificationsView, UnreadAlertsView } from "./contracts";
import { targetFor } from "./control-group";
import type { LocalContext } from "./local-world";
import type { RecordsAdapter } from "./records-adapter";
import { historyView, mergeFeeds, notificationFeed, RECENT_LIMIT, unreadIn } from "./records";
import { NOT_SERVED, type RouteWorld } from "./route-table";

/** The records of one loop's checkout. */
export type RecordsFactory = (worktree: string) => RecordsAdapter;

export interface RecordsGroupDeps {
  records: RecordsFactory;
  /** The same runtime read the observation routes serve. */
  dashboard: () => Promise<Dashboard>;
  /** The same loops without their retry lines, which cost a pass over every feed. */
  panels: () => Promise<Dashboard["loops"]>;
  now: () => Date;
}

const NO_CHECKOUT = { kind: "no-checkout", detail: "no checkout is attributed to this loop, so it keeps no records" } as const;

function feedFor(records: RecordsFactory, loop: string, worktree: string | null): NotificationFeed {
  if (worktree === null) return { loop, notifications: [], unread: 0, readThrough: null, problem: NO_CHECKOUT };
  return notificationFeed(loop, records(worktree).readFeed());
}

type RecordsRows = Pick<
  RouteWorld<LocalContext>,
  | "POST /api/notifications/read"
  | "GET /api/loops/<loop>/history"
  | "GET /api/loops/<loop>/notifications"
  | "GET /api/notifications"
  | "GET /api/notifications/unread"
>;

export function recordsGroup(deps: RecordsGroupDeps | undefined): RecordsRows {
  if (deps === undefined) {
    return {
      "POST /api/notifications/read": NOT_SERVED,
      "GET /api/loops/<loop>/history": NOT_SERVED,
      "GET /api/loops/<loop>/notifications": NOT_SERVED,
      "GET /api/notifications": NOT_SERVED,
      "GET /api/notifications/unread": NOT_SERVED,
    };
  }
  const { records, dashboard, panels, now } = deps;
  const panelOf = async (name: string) => (await dashboard()).loops.find((entry) => entry.loop === name);
  return {
    // Client errors are refusals; anything else propagates to the server's own error mapping.
    "POST /api/notifications/read": async ({ context }) => {
      try {
        const { loop, through } = parseMarkRead(await readBody(context.request));
        const target = await targetFor(dashboard, loop);
        const marked = records(target.worktree).markRead(through);
        return {
          body: {
            loop: target.loop,
            readThrough: marked.readThrough,
            recorded: marked.why === null,
            why: marked.why,
          } satisfies MarkReadResult,
        };
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
    },
    "GET /api/loops/<loop>/history": async ({ loop: name }) => {
      const panel = await panelOf(name);
      const generatedAt = now().toISOString();
      if (panel === undefined) return { status: 404, error: `no loop '${name}'` };
      const worktree = panel.present ? panel.worktree : null;
      return {
        body: (worktree === null
          ? { loop: panel.loop, generatedAt, entries: [], runs: { runs: [], problem: NO_CHECKOUT }, problems: [{ source: "command", problem: NO_CHECKOUT }] }
          : historyView(panel.loop, records(worktree).readHistory(), generatedAt)) satisfies HistoryView,
      };
    },
    "GET /api/loops/<loop>/notifications": async ({ loop: name }) => {
      const panel = await panelOf(name);
      if (panel === undefined) return { status: 404, error: `no loop '${name}'` };
      return { body: feedFor(records, panel.loop, panel.present ? panel.worktree : null) satisfies NotificationFeed };
    },
    "GET /api/notifications": async ({ search }) => {
      const loops = (await dashboard()).loops;
      const generatedAt = now().toISOString();
      const feeds = loops.map((panel) => feedFor(records, panel.loop, panel.present ? panel.worktree : null));
      return { body: mergeFeeds(feeds, generatedAt, parseAlertQuery(search, RECENT_LIMIT)) satisfies NotificationsView };
    },
    "GET /api/notifications/unread": async () => {
      let unread = 0;
      // As `feedFor`: a loop with no checkout keeps no records.
      for (const { present, worktree } of await panels()) if (present && worktree !== null) unread += unreadIn(records(worktree).readFeed());
      return { body: { unread } satisfies UnreadAlertsView };
    },
  };
}
