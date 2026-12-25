/**
 * The words and tones of the notification feed and the audit history, kept
 * out of the components so they can be tested without rendering.
 */
import type {
  DeliveryView,
  HistoryEntryView,
  HistoryView,
  Liveness,
  LoopRunView,
  NotificationFeed,
  NotificationsFacet,
  NotificationsPage,
  NotificationView,
  RecordProblem,
} from "../contracts";
import { alertFacet, filterAlerts, NO_ALERT_FILTER, type AlertFilter, type AlertPageQuery } from "../alert-filter";
import { paginate, type Page } from "./pager-model";
import type { Repositories } from "./repositories";
import { shortAge } from "./side-panel-model";

export type Tone = "good" | "warn" | "bad" | "info" | "neutral";

const DELIVERY_TONE: Record<DeliveryView["state"], Tone> = {
  delivered: "good",
  failed: "bad",
  skipped: "warn",
  unconfirmed: "warn",
};

/** An alert nobody asked for is the operator's own choice, not a warning. */
export const deliveryTone = ({ state, unasked }: Pick<DeliveryView, "state" | "unasked">): Tone => (unasked ? "neutral" : DELIVERY_TONE[state]);

export const DELIVERY_WORD: Record<DeliveryView["state"], string> = {
  delivered: "delivered",
  failed: "not delivered",
  skipped: "not sent",
  unconfirmed: "unconfirmed",
};

/** A delivery as one line: `board: not delivered — no run to send the alert to`. */
export function deliveryLine(delivery: DeliveryView): string {
  const name = delivery.channel === "github" ? "ticket comment" : delivery.name;
  const word = DELIVERY_WORD[delivery.state];
  return delivery.why === null ? `${name}: ${word}` : `${name}: ${word} — ${delivery.why}`;
}

/** What an alert with no deliveries and no reason says: the feed was its only channel. */
export const FEED_ONLY = "Feed only: no plugin or ticket comment was due.";

/** Whether a channel failed to take the alert. One that was not asked, or not confirmed, is no failure. */
export const notDelivered = ({ deliveries }: Pick<NotificationView, "deliveries">): boolean => deliveries.some(({ state }) => state === "failed");

/** What a screen reader hears for the marks a phone row only draws. */
export const alertMark = ({ priority, read }: Pick<NotificationView, "priority" | "read">): string =>
  `${priority === "high" ? "high priority, " : ""}${read ? "read" : "unread"}`;

const positive = (value: string | undefined): number | null => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/**
 * The pull request an alert is about: a body that is nothing but its link, else
 * the one its subject names. The web push plugin's `pullRequest` is the
 * same rule, written again because the dashboard may not import harness code:
 * change both, and the cases both suites run (`test-support/alert-pulls.ts`).
 */
export function alertPull({ subject, body }: Pick<NotificationView, "subject" | "body">): number | null {
  return positive(/^https:\/\/\S+\/pull\/(\d+)$/.exec(body.trim())?.[1]) ?? positive(/\bPR #(\d+)\b/.exec(subject)?.[1]);
}

/**
 * Where that pull request is. A project of several repositories can have the
 * same number in each: the link says which, else it is the one the loop works
 * in, whose page is `loopPage`. Null when there is none, or no page to open.
 */
export function alertPullPage(
  alert: Pick<NotificationView, "subject" | "body">,
  loopPage: string | null,
  repos: Repositories,
): { pull: number; href: string; repo: string | undefined } | null {
  const pull = alertPull(alert);
  if (pull === null) return null;
  const at = (page: string): string => `${page}/pull/${pull}`;
  const repo = repos.find(({ url }) => url !== null && at(url) === alert.body.trim()) ?? repos.find(({ url }) => url !== null && url === loopPage);
  const page = repo?.url ?? loopPage;
  return page === null ? null : { pull, href: at(page), repo: repo?.key };
}

/** Names one alert among every loop's: its id is unique only within its loop. */
export const alertKey = ({ loop, id }: Pick<NotificationView, "loop" | "id">): string => `${loop}:${id}`;

/**
 * The alert `key` names. The feeds come first: they hold every loop's alerts,
 * while a filter or a new alert can push one off the shown page. The page is
 * for one the feeds do not hold.
 */
export function findAlert(key: string, feeds: readonly NotificationFeed[], shown: readonly NotificationView[]): NotificationView | null {
  const named = (alert: NotificationView): boolean => alertKey(alert) === key;
  return feeds.flatMap((feed) => feed.notifications).find(named) ?? shown.find(named) ?? null;
}

/** The newest alert's time: what "mark read" marks through, so an alert arriving meanwhile stays unread. */
export function newestAt(alerts: NotificationView[]): string | null {
  let newest: string | null = null;
  for (const alert of alerts) {
    if (newest === null || Date.parse(alert.at) > Date.parse(newest)) newest = alert.at;
  }
  return newest;
}

/** The loops with unread alerts, each with the time to mark it read through. */
export function unreadMarks(feeds: NotificationFeed[]): { loop: string; through: string }[] {
  return feeds.flatMap((feed) => {
    const through = newestAt(feed.notifications.filter((alert) => !alert.read));
    return feed.unread > 0 && through !== null ? [{ loop: feed.loop, through }] : [];
  });
}

/**
 * How many alerts "mark all read" would mark, and how many of them are high
 * priority. Over the loops' whole feeds, as `unreadMarks` is: `recent` is one
 * filtered page, and the marks reach past it. The server sends each loop's
 * newest 100 alerts only (`FEED_LIMIT`, `dashboard/records.ts`), so a loop with
 * more unread is counted as 100, as the unread badge does.
 */
export function unreadCounts(feeds: NotificationFeed[]): { total: number; high: number } {
  const unread = feeds.flatMap((feed) => feed.notifications.filter((alert) => !alert.read));
  return { total: unread.length, high: unread.filter((alert) => alert.priority === "high").length };
}

/** The button that asks first: `Mark all 45 read`. */
export const markAllLabel = (total: number): string => (total === 1 ? "Mark 1 read" : `Mark all ${total} read`);

/** What the confirmation says before every loop's alerts are marked read. */
export function markAllQuestion({ total, high }: { total: number; high: number }): { title: string; description: string } {
  if (total === 1) {
    return {
      title: "Mark 1 alert read?",
      description: `${high === 1 ? "It is high priority. " : ""}It stays in the list, but this cannot be undone.`,
    };
  }
  const highLine = high === 0 ? "" : `${high} ${high === 1 ? "is" : "are"} high priority. `;
  return { title: `Mark all ${total} alerts read?`, description: `${highLine}They stay in the list, but this cannot be undone.` };
}

/** An alert's time as the server reads it to decide "read" (`timeOf`, `dashboard/records.ts`): one that cannot be read is 0, so any mark covers it. */
const markTime = (at: string): number => {
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * What marking `alert` read marks besides it: a loop has one read mark, a time,
 * so its other unread alerts up to that time go with it. The button says so
 * before it is pressed, because it cannot be undone. Like `unreadCounts`, it
 * counts what the server sends, a loop's newest 100: the mark reaches past them.
 */
export function markCover(alert: NotificationView, alerts: readonly NotificationView[]): { older: number; high: number } {
  const key = alertKey(alert);
  const through = markTime(alert.at);
  const covered = alerts.filter((other) => other.loop === alert.loop && !other.read && alertKey(other) !== key && markTime(other.at) <= through);
  return { older: covered.length, high: covered.filter(({ priority }) => priority === "high").length };
}

/** The button on one alert: `Mark read with 4 older from jax`. `loop` is null on a loop's own page, which does not name it. */
export function markLabel(older: number, loop: string | null): string {
  if (older === 0) return "Mark read";
  return `Mark read with ${older} older${loop === null ? "" : ` from ${loop}`}`;
}

/** What to warn of beside that button: high priority alerts that would be marked read unseen. Null when there are none. */
export function markWarning({ older, high }: { older: number; high: number }): string | null {
  if (high === 0) return null;
  if (older === 1) return "The older one is high priority.";
  return `${high} of them ${high === 1 ? "is" : "are"} high priority.`;
}

/** Why a feed is empty, in the operator's words. */
export function emptyFeed(problem: RecordProblem | null): { text: string; tone: Tone } {
  if (problem === null) return { text: "No alerts in the feed.", tone: "neutral" };
  if (problem.kind === "missing") return { text: "This loop has raised no alerts yet.", tone: "neutral" };
  if (problem.kind === "no-checkout") return { text: "No checkout is attributed to this loop, so it keeps no feed.", tone: "neutral" };
  return { text: `The feed could not be read: ${problem.detail}`, tone: "warn" };
}

export const HISTORY_OUTCOME_TONE: Record<string, Tone> = {
  applied: "good",
  interrupted: "good",
  repaired: "good",
  healthy: "good",
  replayed: "neutral",
  pending: "info",
  refused: "bad",
  failed: "bad",
  survived: "bad",
  "not-repairable": "bad",
  "not-for-this-loop": "bad",
  "needs-reconfirmation": "warn",
  stopped: "warn",
};

export const outcomeTone = (outcome: string): Tone => HISTORY_OUTCOME_TONE[outcome] ?? "neutral";

export const SOURCE_WORD: Record<HistoryEntryView["source"], string> = {
  command: "command",
  signal: "signal",
  repair: "repair",
};

/** Why an outcome came out the way it did, when that is the part that matters. */
export function refusalLine(entry: HistoryEntryView): string | null {
  if (entry.failedCheck !== null) return `failed the ${entry.failedCheck} check`;
  return null;
}

/**
 * What the history says when it has nothing to list, and what it adds below a
 * list: only records that exist and could not be read. A record that was
 * never written is the ordinary state of a loop nobody has touched.
 */
export function historyNotes(view: HistoryView): { empty: string; warnings: string[] } {
  const warnings = view.problems
    .filter((entry) => entry.problem.kind === "unreadable")
    .map((entry) => `${SOURCE_WORD[entry.source]}s: ${entry.problem.detail}`);
  const noCheckout = view.problems.some((entry) => entry.problem.kind === "no-checkout");
  const empty = noCheckout
    ? "No checkout is attributed to this loop, so it keeps no history."
    : "No commands, signals or repairs have been recorded for this loop.";
  return { empty, warnings };
}

/* -------------------------------------------------------------- the runs */

/** How a run ended, in a word, with its tone. `supervisor` is the loop's own, which only the newest run can be. */
export function runOutcome(run: LoopRunView, supervisor: Liveness): { word: string; tone: Tone } {
  switch (run.outcome) {
    case "open":
      if (supervisor === "alive") return { word: "running", tone: "info" };
      return supervisor === "dead" ? { word: "died", tone: "bad" } : { word: "no ending yet", tone: "neutral" };
    case "completed":
      return { word: "completed", tone: "good" };
    case "interrupted":
      return { word: "interrupted", tone: "neutral" };
    case "blocked":
      return { word: "blocked", tone: "warn" };
    default:
      return { word: run.outcome, tone: "bad" };
  }
}

/**
 * What the update at a run's start came to, when there is something to say: a
 * run that was already on the newest version needs no words.
 */
export function updateLineOf(run: LoopRunView): { text: string; tone: Tone } | null {
  const update = run.harness?.update;
  if (update === undefined || update === "current") return null;
  // `<state>: <detail>`, as the run log keeps it.
  const cut = update.indexOf(": ");
  const state = cut === -1 ? update : update.slice(0, cut);
  const detail = cut === -1 ? "" : `: ${update.slice(cut + 2)}`;
  if (state === "updated") return { text: `Updated ${update.slice(cut + 2)}`, tone: update.includes("; ") ? "warn" : "neutral" };
  if (state === "held") return { text: `Not updated${detail}`, tone: "warn" };
  if (state === "off") return { text: "Not updated: updates were off for this run", tone: "neutral" };
  if (state === "unknown") return { text: `Could not check for updates${detail}`, tone: "warn" };
  // Current, with a trouble to name.
  return { text: update.slice(cut + 2), tone: "warn" };
}

/* ------------------------------------------------------------ the filter */

export { alertFacet, filterAlerts, NO_ALERT_FILTER, type AlertFilter } from "../alert-filter";

/** Alerts a page of the feed draws. */
export const ALERTS_PER_PAGE = 15;

/** The overview's first page, unfiltered: the URL the live stream refreshes. */
export const FIRST_ALERT_PAGE: AlertPageQuery = { filter: NO_ALERT_FILTER, offset: 0, limit: ALERTS_PER_PAGE };

/** The page query for page `at` of `filter`. */
export const alertPageQuery = (filter: AlertFilter, at: number): AlertPageQuery => ({
  filter,
  offset: Math.max(0, at) * ALERTS_PER_PAGE,
  limit: ALERTS_PER_PAGE,
});

/** What the filter bar and the list draw: one page, and the counts beside the controls. */
export interface AlertListView {
  page: Page<NotificationView>;
  /** Every alert there is, filtered or not, and the unread among them. */
  all: number;
  unread: number;
  loops: NotificationsFacet[];
  kinds: NotificationsFacet[];
  /** The filter hides some alerts. */
  narrowed: boolean;
}

/**
 * The list's view. Given the server's page, `alerts` already is that page of
 * the filtered feed and the counts are the server's, over every alert it
 * holds; without one (a server that does not page), it filters and pages
 * `alerts` here.
 */
export function alertListView(
  alerts: readonly NotificationView[],
  filter: AlertFilter,
  at: number,
  server: NotificationsPage | null = null,
): AlertListView {
  if (server !== null) {
    const limit = Math.max(1, server.limit);
    const pages = Math.max(1, Math.ceil(server.total / limit));
    const from = alerts.length === 0 ? 0 : server.offset + 1;
    return {
      page: { rows: [...alerts], page: Math.floor(server.offset / limit), pages, from, to: server.offset + alerts.length, total: server.total },
      all: server.all,
      unread: server.unread,
      loops: server.loops,
      kinds: server.kinds,
      narrowed: server.total !== server.all,
    };
  }
  const matching = filterAlerts(alerts, filter);
  return {
    page: paginate(matching, at, ALERTS_PER_PAGE),
    all: alerts.length,
    unread: alerts.filter((alert) => !alert.read).length,
    loops: alertFacet(alerts, "loop"),
    kinds: alertFacet(alerts, "kind"),
    narrowed: matching.length !== alerts.length,
  };
}

/** Whether any filter or search is on, even one that hides nothing: the reader set it, so the page must show it. */
export const filterOn = ({ unreadOnly, loop, kind, query }: AlertFilter): boolean =>
  unreadOnly || loop !== null || kind !== null || query.trim() !== "";

/* --------------------------------------------------- the phone's sections */

/** Every loop's alerts as one list, newest first. One whose time cannot be read goes last, where it cannot pass for new. */
export function everyAlert(feeds: readonly NotificationFeed[]): NotificationView[] {
  const time = ({ at }: NotificationView): number => {
    const parsed = Date.parse(at);
    // A finite number: two infinities subtract to NaN, which is no order.
    return Number.isNaN(parsed) ? Number.MIN_SAFE_INTEGER : parsed;
  };
  return feeds.flatMap((feed) => feed.notifications).sort((a, b) => time(b) - time(a));
}

/** One section of the phone's Notifications page. */
export interface AlertSection {
  id: "high" | "other" | "read";
  title: string;
  alerts: NotificationView[];
  startsOpen: boolean;
  /** The newest alert in a line, for when the section is closed. High priority has none. */
  summary?: string;
}

/** The sections `alerts` (newest first) fall into, most pressing first. Only the first starts open, so the page never opens on closed sections alone. */
export function alertSections(alerts: readonly NotificationView[], nowMs: number): AlertSection[] {
  const summaryOf = ({ at, subject }: NotificationView): string => {
    const age = shortAge(at, nowMs);
    return age === null ? subject : `${age}: ${subject}`;
  };
  const sections: Pick<AlertSection, "id" | "title" | "alerts">[] = [
    { id: "high", title: "High priority", alerts: alerts.filter((alert) => !alert.read && alert.priority === "high") },
    { id: "other", title: "Other alerts", alerts: alerts.filter((alert) => !alert.read && alert.priority !== "high") },
    { id: "read", title: "Read", alerts: alerts.filter((alert) => alert.read) },
  ];
  return sections
    .filter((section) => section.alerts.length > 0)
    .map((section, index) => ({
      ...section,
      startsOpen: index === 0,
      ...(section.id === "high" ? {} : { summary: summaryOf(section.alerts[0]!) }),
    }));
}

/**
 * The keys "Next" goes through from the alert `key`: the list the reader is
 * in. `opened` is that list as it was when the row was tapped, and comes first
 * because marking an alert read moves it to another section. Without it (the
 * page was reloaded under the sheet), it is the filtered list, else the alert's section.
 */
export function alertRun(
  key: string,
  opened: readonly string[] | null,
  alerts: readonly NotificationView[],
  filter: AlertFilter,
): readonly string[] {
  if (opened?.includes(key)) return opened;
  if (filterOn(filter)) return filterAlerts(alerts, filter).map(alertKey);
  // The time only words the sections' summaries, which are not read here.
  const sections = alertSections(alerts, 0).map((section) => section.alerts.map(alertKey));
  return sections.find((keys) => keys.includes(key)) ?? [];
}

/** The first alert after `key` in `run` that `wanted` takes. One that has left the feed is passed over: there is nothing to show of it. */
function nextWhere(
  key: string,
  run: readonly string[],
  alerts: readonly NotificationView[],
  wanted: (alert: NotificationView) => boolean,
): NotificationView | null {
  const at = run.indexOf(key);
  if (at === -1) return null;
  const byKey = new Map(alerts.map((alert) => [alertKey(alert), alert]));
  for (const later of run.slice(at + 1)) {
    const alert = byKey.get(later);
    if (alert !== undefined && wanted(alert)) return alert;
  }
  return null;
}

/** The alert "Next" opens; null after the last, or when `key` is not in the run. */
export const nextAlert = (key: string, run: readonly string[], alerts: readonly NotificationView[]): NotificationView | null =>
  nextWhere(key, run, alerts, () => true);

/**
 * The alert to move to once `key` is marked read. `marks` are the marks just
 * made: the feed's refresh can land after the move, so an alert they cover
 * still says unread. Only forward: wrapping would bring back alerts the reader
 * chose to pass.
 */
export const nextUnread = (
  key: string,
  run: readonly string[],
  alerts: readonly NotificationView[],
  marks: readonly { loop: string; through: string }[],
): NotificationView | null =>
  nextWhere(
    key,
    run,
    alerts,
    (alert) => !alert.read && !marks.some(({ loop, through }) => loop === alert.loop && markTime(alert.at) <= markTime(through)),
  );

/** Alerts a section draws before its "show more" button. */
export const SECTION_FIRST = 8;

/** Alerts the list without sections draws before its "show more" button. */
export const FLAT_FIRST = 15;

/** Alerts one press adds: a phone should not draw hundreds of rows at once. */
const MORE_STEP = 50;

/** The "show more" button below `shown` of `total` alerts, and how many it shows next; null when all are shown. */
export function moreOf(total: number, shown: number): { label: string; next: number } | null {
  const left = total - shown;
  if (left <= 0) return null;
  return left <= MORE_STEP ? { label: `Show all ${total}`, next: total } : { label: `Show ${MORE_STEP} more of ${total}`, next: shown + MORE_STEP };
}
