/**
 * The page's JSON reads, shared and polled outside React, with TanStack Query
 * as the cache (#603, spec #722, #727).
 *
 * `usePolled` gave every component its own timer and its own fetch, so two
 * panels reading one URL doubled the adapter's subprocesses. This layer keeps
 * one entry per URL however many components read it, in one `QueryClient` per
 * page. A read reschedules only after it settles (a slow adapter read must not
 * stack a second one on top), an error keeps the last data, and a refresh
 * keeps the data on screen instead of flashing to a skeleton. A URL nobody
 * reads stays cached for KEEP_ALIVE_MS, so going back to a page shows its data
 * at once, and `prefetch` reads one ahead of its reader (a hover before a click).
 * A polling reader arriving on data younger than its interval (a route's
 * prefetch, or a panel remounted by a redirect) waits out the rest of the
 * interval instead of reading again: a cold load must not read a URL twice
 * within milliseconds (#68). A refresh nobody heard marks the data stale, so
 * the next reader reads at once.
 *
 * A hidden page does not poll (#725): a forgotten background tab must not
 * spawn adapter subprocesses all night. While hidden no poll timer is armed;
 * the first read, an explicit refresh and a queued read still go. When the
 * page shows again every polling read re-reads at once, keeping its data on
 * screen, so what it shows is never stale.
 *
 * Nor does a page whose session has ended (#860): every polling read is marked
 * failed, keeping its data, and nothing is polled until the session is back.
 * Then those reads, and any other the ended session refused, go again.
 *
 * Query is only the cache and the request dedupe. Nothing in it polls or
 * fetches on its own: every read is started here, under the rules above (one
 * read in flight per URL, the next poll armed after a settle), so the adapter
 * sees exactly one read per URL per poll however many panels read it.
 *
 * Framework-free and clock-injected: a binding hands it to
 * `useSyncExternalStore`, and the tests drive it with a fake fetch and clock.
 */
import { QueryClient, QueryObserver, type Query, type QueryCacheNotifyEvent } from "@tanstack/query-core";

import { NO_TAG, READ_TIMES_HEADER, withReadTimes } from "../read-times";
import { snapshotAtOf, snapshotProblemOf, STALE_AFTER_MS } from "./remote-model";
import { SessionEndedError, type PageSession } from "./session-model";

/** How long a URL nobody reads keeps its data: as long as the page would still call it fresh. */
export const KEEP_ALIVE_MS = STALE_AFTER_MS;

/**
 * How long an answer the server says is unchanged stays on screen as the same
 * object, so nothing is drawn again for it. Then it is handed out anew with its
 * latest times: the pages count ages from them ("3 min ago"), and an idle
 * page's ages must keep moving. A minute, the finest age the pages promise, and
 * what a read already waits while the change stream is healthy.
 */
export const RESHOW_MS = 60_000;

export type Read<T> =
  | { state: "loading" }
  | { state: "ready"; data: T; at: Date; snapshotAt: Date | null }
  // `answered`: the read had a successful answer before this failure. A
  // successful answer may itself be null (a project with no frontier), so
  // `data: null` alone cannot tell a first-read failure from a failed poll.
  // `at`: when that last good answer was read, so a panel still drawing its
  // data can say how old it is. Absent when nothing was ever read, and
  // optional because derived errors are built without it.
  // An answer whose snapshot the machine can no longer read (#622) is an
  // error too, `status: null`, though the request itself went well: its data
  // is the last body the machine pushed. That data was already old when the
  // page read it, so `at` is then the push time (absent when the answer
  // carried none) and `pushed` says so; both stay if a later poll truly fails.
  | { state: "error"; message: string; status: number | null; data: T | null; answered?: boolean; at?: Date; pushed?: true };

export interface ReadClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Whether the page is hidden, and when that changes; the browser's is `document.visibilityState`. */
export interface ReadVisibility {
  hidden(): boolean;
  /** Called on every change; returns unsubscribe. */
  onChange(listener: () => void): () => void;
}

export interface ReadStoreDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  clock: ReadClock;
  /** Absent = always visible. While hidden nothing polls; shown again, every polling read catches up at once. */
  visibility?: ReadVisibility;
  /** The session `fetch` goes through, which refuses every read once ended. Absent = one that never ends. */
  session?: Pick<PageSession, "ended" | "onChange">;
  /** Whether the server answers a held tag with a 304 (`../not-modified.ts`): the local one does. Absent = every read is asked in full. */
  tags?: boolean;
}

export interface ReadStore {
  /** Current snapshot for a URL; `{state:"loading"}` for one never read. Same object identity until it changes (useSyncExternalStore needs that). */
  get<T>(url: string): Read<T>;
  /**
   * Subscribe; `intervalMs` null = one-shot (fetch once on first subscribe, again only on refresh). Returns unsubscribe.
   * The first subscribe reads even while the page is hidden; the polls after it wait until the page is visible.
   * A polling first subscribe on ready data younger than its interval does not read: it arms the poll for
   * the rest of the interval, so a prefetch or a remount on a cold load does not read the URL twice (#68).
   */
  subscribe(url: string, intervalMs: number | null, listener: () => void): () => void;
  /**
   * Re-read now; if a read is in flight, queue exactly one more after it. Keeps current data (no flash to loading).
   * A URL with no subscribers is not read, only marked stale: its next first subscriber reads at once.
   *
   * `refresh` and `livePoll` together are the seam the server's change stream
   * drives (#724, `live-stream.ts`): an event refreshes the read it names, and
   * a healthy stream slows that read's poll to a fallback.
   *
   * An asked-for refresh always hands out a new read, unchanged answer or not:
   * a form waits for the read after its save. The stream asks for no one, so
   * its event draws nothing when the answer turns out the same.
   */
  refresh(url: string, by?: "page" | "stream"): void;
  /**
   * While `intervalMs` is non-null, the URL polls at that interval whatever
   * its subscribers ask: the change stream is healthy, so the poll is only a
   * fallback. Null restores the shortest subscriber interval. A pending timer
   * is re-armed from now; restoring reads at once only when the normal
   * interval has already passed since the last settled read. Kept across a
   * time with no subscribers; a URL whose subscribers are all one-shot stays
   * one-shot. See `refresh` for the seam both belong to.
   */
  livePoll(url: string, intervalMs: number | null): void;
  /** Whether a read for the URL is on the wire now; false for a URL nobody reads. Listeners hear when it turns true and when it settles. */
  inFlight(url: string): boolean;
  /**
   * When the URL's data was last read, or confirmed unchanged, by the layer's
   * clock; null before its first answer. Listeners hear it move. It is newer
   * than a kept read's `at` (`RESHOW_MS`), so what says "Updated" asks this.
   */
  checkedAt(url: string): number | null;
}

/** One shared constant so every unread URL, and the binding's null target, returns the same object. */
export const LOADING: Read<never> = { state: "loading" };

/**
 * The server's own words when its body says them, so the page shows why rather than a bare code.
 * Exported so every caller that decodes a failed GET does it the same way: one decoder for every read.
 */
export async function readFailureMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null) {
      const { message, error } = body as { message?: unknown; error?: unknown };
      if (typeof message === "string") return message;
      if (typeof error === "string") return error;
    }
  } catch {
    // Not JSON: fall back to the status.
  }
  return `HTTP ${response.status}`;
}

export interface QueryReads extends ReadStore {
  /** Fetch the URL ahead of a reader: no read when its data is fresher than KEEP_ALIVE_MS or a read is in flight. */
  prefetch(url: string): void;
  /** The page's one QueryClient (spec #722: one client per page). */
  readonly client: QueryClient;
}

/** What the cache holds for a URL: the body, its pushed-at stamp, and when it landed by the layer's clock. */
interface Snapshot {
  data: unknown;
  snapshotAt: Date | null;
  /** Why the machine can no longer read what `data` came from (#622); null when `data` is its current answer. */
  problem: string | null;
  at: number;
  /** The server's tag for `data`; null when it gave none. Kept with the whole body it names, so a half-read answer leaves none. */
  tag: string | null;
  /** The server said that the page held this answer already. */
  unchanged: boolean;
}

/** A failed read, as the query function throws it: the state carries it to the `error` snapshot. */
class ReadError extends Error {
  readonly status: number | null;
  /** The session had ended: the read reached no route. */
  readonly signedOut: boolean;

  constructor(message: string, status: number | null, signedOut = false) {
    super(message);
    this.status = status;
    this.signedOut = signedOut;
  }
}

/** When the data an `error` keeps is from: the page's read, unless the machine already could not refresh it by then. */
function keptSince(snapshot: Snapshot): { at?: Date; pushed?: true } {
  if (snapshot.problem === null) return { at: new Date(snapshot.at) };
  return snapshot.snapshotAt === null ? {} : { at: snapshot.snapshotAt, pushed: true };
}

interface Subscriber {
  intervalMs: number | null;
  listener: () => void;
}

interface Entry {
  read: Read<unknown>;
  subscribers: Set<Subscriber>;
  /** The pending poll timer's handle; meaningful only while `hasTimer` (a handle may be any value, even 0). */
  timer: unknown;
  hasTimer: boolean;
  /**
   * The pending timer re-checks data a first subscribe chose not to re-read
   * (#68). Nothing vouches for that data since its settle (no stream may have
   * been open), so the change stream slowing the poll must not push it back.
   */
  verifying: boolean;
  /** A read is on the wire (or announced and about to be), whoever started it. */
  inFlight: boolean;
  /** A refresh arrived while a read was in flight: read once more after it. */
  queued: boolean;
  /** `livePoll`'s override of the poll interval; null = the subscribers' own. */
  liveIntervalMs: number | null;
  /** When the last read settled, by the layer's clock; null before the first. */
  settledAt: number | null;
  /** When `read` was handed out; earlier than its latest check while the answer stays the same. */
  shownAt: number | null;
  /** The page asked for the next answer itself, so it is handed out even if unchanged. */
  asked: boolean;
  /** The last read failed because the session had ended. */
  signedOut: boolean;
  /** Drops the observer that holds the query in the cache while anyone reads it; null with no subscriber. */
  release: (() => void) | null;
}

// The error type is the plain Error Query defaults to; `instanceof ReadError` recovers the status.
type ReadQuery = Query<Snapshot, Error, Snapshot, [string]>;

export function createQueryReads(deps: ReadStoreDeps): QueryReads {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: KEEP_ALIVE_MS,
        // The layer drives every read; Query must never start one on its own.
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        refetchOnMount: false,
        staleTime: 0,
        // "online" pauses a read while the browser thinks it is offline, and
        // a paused read never settles: the poll chain would stop for good.
        networkMode: "always",
        // Every answer is a new snapshot with its own `at`; sharing would only cost a deep compare.
        structuralSharing: false,
      },
    },
  });
  const entries = new Map<string, Entry>();
  /** The last visibility a change event reported, so a repeated event is a no-op. */
  let hidden = deps.visibility?.hidden() ?? false;

  /**
   * Whether the page is hidden NOW, asked of the source rather than of
   * `hidden`: the change stream's close on hide may call `livePoll` before
   * this layer hears the same event (listeners on one visibility event run in
   * registration order), and a cached flag would then still say visible and
   * read an overdue poll at once.
   */
  function isHidden(): boolean {
    return deps.visibility?.hidden() ?? false;
  }

  const sessionEnded = (): boolean => deps.session?.ended() ?? false;

  function entryOf(url: string): Entry {
    let entry = entries.get(url);
    if (entry === undefined) {
      entry = { read: LOADING, subscribers: new Set(), timer: undefined, hasTimer: false, verifying: false, inFlight: false, queued: false, liveIntervalMs: null, settledAt: null, shownAt: null, asked: false, signedOut: false, release: null };
      entries.set(url, entry);
    }
    return entry;
  }

  function cancelTimer(entry: Entry): void {
    if (!entry.hasTimer) return;
    deps.clock.clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.hasTimer = false;
    entry.verifying = false;
  }

  /** The shortest live interval, read at scheduling time; null when every subscriber is one-shot. */
  function subscribedInterval(entry: Entry): number | null {
    let shortest: number | null = null;
    for (const subscriber of entry.subscribers) {
      if (subscriber.intervalMs === null) continue;
      if (shortest === null || subscriber.intervalMs < shortest) shortest = subscriber.intervalMs;
    }
    return shortest;
  }

  /** The interval the next poll waits: `livePoll`'s override when set and the URL polls at all. */
  function intervalOf(entry: Entry): number | null {
    const subscribed = subscribedInterval(entry);
    return subscribed === null || entry.liveIntervalMs === null ? subscribed : entry.liveIntervalMs;
  }

  function schedule(url: string, entry: Entry): void {
    // A listener that refreshed or subscribed during publish may already have
    // started a read or armed a timer; a second chain would overlap reads.
    if (entry.hasTimer || entry.inFlight) return;
    const interval = intervalOf(entry);
    if (interval === null) return;
    arm(url, entry, untilReshow(entry, interval));
  }

  /** `interval`, cut short for a read kept on screen since an earlier answer, so its ages never stand still for longer than RESHOW_MS. */
  function untilReshow(entry: Entry, interval: number): number {
    if (entry.shownAt === null || entry.shownAt === entry.settledAt) return interval;
    const left = entry.shownAt + RESHOW_MS - deps.clock.now();
    return left > 0 ? Math.min(interval, left) : interval;
  }

  function arm(url: string, entry: Entry, interval: number): void {
    // Hidden: no poll at all; showing the page again catches every poll up.
    // Signed out: none either, until the session is back.
    if (isHidden() || sessionEnded()) return;
    entry.hasTimer = true;
    entry.timer = deps.clock.setTimeout(() => {
      entry.timer = undefined;
      entry.hasTimer = false;
      entry.verifying = false;
      // A timer that fires anyway while hidden drops; the catch-up covers it.
      if (isHidden()) return;
      start(url, entry);
    }, interval);
  }

  function notify(entry: Entry): void {
    // A Set tolerates a listener unsubscribing mid-iteration: the leaver is skipped.
    for (const subscriber of entry.subscribers) {
      try {
        subscriber.listener();
      } catch {
        // One broken panel must not stop the others hearing about the read.
      }
    }
  }

  function queryOptions(url: string) {
    return { queryKey: [url] as [string], queryFn: () => read(url) };
  }

  /**
   * Start a read the layer drives (first subscribe, poll, refresh, catch-up).
   * `announce` is false for the first subscribe's read: calling a listener
   * before `subscribe` returns would call back into React mid-subscribe, and
   * React re-reads every snapshot right after subscribing anyway. The
   * announce runs before the request goes, so a listener that leaves on
   * hearing it leaves before anything is fetched.
   */
  function start(url: string, entry: Entry, announce = true): void {
    entry.inFlight = true;
    if (announce) {
      notify(entry);
      if (entry.subscribers.size === 0) {
        entry.inFlight = false;
        return;
      }
    }
    // `query.fetch`, not `fetchQuery`: the latter skips the request when the
    // data looks fresh by Query's own `Date.now()`, which a wall clock stepping
    // back makes true even at staleTime 0, and then no settle would ever clear
    // `inFlight` and the URL would stop polling for good. `fetch` always reads,
    // or joins the read on the wire. Never cancelRefetch: a read on the wire is
    // never thrown away for another.
    const options = client.defaultQueryOptions(queryOptions(url));
    client.getQueryCache().build(client, options).fetch(options).catch(() => {
      // The query's state carries the error; the cache listener publishes it.
    });
  }

  /** Re-read now keeping the data on screen; in flight, queue exactly one more after it. */
  function refreshEntry(url: string, entry: Entry): void {
    if (entry.inFlight) {
      entry.queued = true;
      return;
    }
    cancelTimer(entry);
    start(url, entry);
  }

  /** A read settled (success or error): publish it, then the store's settle rules. */
  function settle(url: string, entry: Entry, read: Read<unknown>, signedOut = false): void {
    entry.inFlight = false;
    entry.signedOut = signedOut;
    entry.settledAt = deps.clock.now();
    if (read !== entry.read) entry.shownAt = entry.settledAt;
    entry.read = read;
    // A refresh queued behind this read is answered by the next one.
    if (!entry.queued) entry.asked = false;
    notify(entry);
    // Nobody reads it (they left while it was on the wire): the newest data
    // stays cached for a returning reader, but nothing polls a URL nobody reads.
    if (entry.subscribers.size === 0) {
      // A refresh queued behind this read means the data changed after it
      // started: the next reader must read at once (#68).
      if (entry.queued) entry.settledAt = null;
      entry.queued = false;
      return;
    }
    // Settled on the other side of a change of session: an answer from before
    // it ended must be marked old, and a refusal from before it was back asked
    // again. Not a one-shot's good answer, which may already hold a draft.
    const overtaken = signedOut ? !sessionEnded() : sessionEnded() && intervalOf(entry) !== null;
    if (entry.queued || overtaken) {
      entry.queued = false;
      // A listener's refresh during publish may already have started one.
      if (!entry.inFlight) start(url, entry);
      return;
    }
    schedule(url, entry);
  }

  function onCacheEvent(event: QueryCacheNotifyEvent): void {
    const url = event.query.queryKey[0];
    if (typeof url !== "string") return;
    const entry = entries.get(url);
    if (entry === undefined) return;
    if (event.type === "removed") {
      // Garbage-collected after KEEP_ALIVE_MS unread: a reader arriving now
      // must see a skeleton, not data FeedStamp would present as current.
      entry.read = LOADING;
      entry.settledAt = null;
      return;
    }
    if (event.type !== "updated") return;
    const query = event.query as ReadQuery;
    switch (event.action.type) {
      case "fetch":
        // Already announced when the layer started it; a prefetch's start is
        // news to the readers, and replaces any poll pending beside it.
        if (entry.inFlight) return;
        entry.inFlight = true;
        cancelTimer(entry);
        notify(entry);
        return;
      case "success": {
        const snapshot = query.state.data;
        if (snapshot === undefined) return;
        if (snapshot.problem !== null) {
          // Still a success to Query: the body is worth caching and the poll goes on as normal.
          settle(url, entry, {
            state: "error",
            message: `the machine could not read it: ${snapshot.problem}`,
            status: null,
            data: snapshot.data,
            answered: true,
            ...keptSince(snapshot),
          });
          return;
        }
        if (snapshot.unchanged && keepsShowing(entry, snapshot)) {
          settle(url, entry, entry.read);
          return;
        }
        if (snapshot.unchanged) reshowOthers(entry);
        settle(url, entry, readyRead(snapshot));
        return;
      }
      case "error": {
        const error = query.state.error;
        const last = query.state.data;
        const failed: Read<unknown> = {
          state: "error",
          message: error?.message ?? "read failed",
          status: error instanceof ReadError ? error.status : null,
          data: last === undefined ? null : last.data,
          answered: last !== undefined,
          ...(last === undefined ? {} : keptSince(last)),
        };
        settle(url, entry, failed, error instanceof ReadError && error.signedOut);
        return;
      }
      default:
        return;
    }
  }

  /** Whether an unchanged answer leaves the read on screen as it is. A clock stepped back hands it out. */
  function keepsShowing(entry: Entry, snapshot: Snapshot): boolean {
    if (entry.asked || entry.read.state !== "ready" || entry.shownAt === null) return false;
    const shown = snapshot.at - entry.shownAt;
    return shown >= 0 && shown < RESHOW_MS;
  }

  const readyRead = (snapshot: Snapshot): Read<unknown> => ({
    state: "ready",
    data: snapshot.data,
    at: new Date(snapshot.at),
    snapshotAt: snapshot.snapshotAt,
  });

  /**
   * Hands out every other read kept on screen with its latest times too. In
   * one tick React draws them all at once, and they then fall due together, so
   * the five-second reads cost one redraw a minute between them. A read that
   * itself polls by the minute has nothing newer to hand out, and draws alone.
   */
  function reshowOthers(shown: Entry): void {
    for (const [url, entry] of entries) {
      if (entry === shown || entry.subscribers.size === 0 || entry.read.state !== "ready") continue;
      const latest = client.getQueryData<Snapshot>([url]);
      if (latest === undefined || !latest.unchanged || latest.at <= entry.read.at.getTime()) continue;
      entry.read = readyRead(latest);
      entry.shownAt = deps.clock.now();
      notify(entry);
    }
  }

  // Listeners on Query's cache run synchronously inside the state change
  // (`notifyManager.batch` defers only observer callbacks), so a read's start
  // and settle reach the readers in the same tick as the store's did.
  client.getQueryCache().subscribe(onCacheEvent);

  /** Hold the URL's query in the cache while anyone reads it, so gcTime runs only once nobody does. */
  function hold(url: string, entry: Entry): void {
    if (entry.release !== null) return;
    // Disabled: it never fetches by itself; it only counts as a reader to Query.
    const observer = new QueryObserver<Snapshot, Error, Snapshot, Snapshot, [string]>(client, { queryKey: [url], enabled: false });
    entry.release = observer.subscribe(() => {});
  }

  function onVisibilityChange(): void {
    const next = isHidden();
    if (next === hidden) return;
    hidden = next;
    if (hidden) {
      for (const entry of entries.values()) cancelTimer(entry);
      return;
    }
    // Signed out, the session asks whether it is back; the reads follow if it is.
    if (sessionEnded()) return;
    for (const [url, entry] of entries) {
      // Only polling reads catch up. A one-shot read feeds things like a form
      // built from it, which must not reload under the operator merely
      // because they switched tabs.
      if (entry.subscribers.size === 0 || intervalOf(entry) === null) continue;
      refreshEntry(url, entry);
    }
  }

  // Once, for the layer's life: the page's client lives as long as the page.
  deps.visibility?.onChange(onVisibilityChange);

  /**
   * Ended: each polling read goes once more, is refused unsent, and so is
   * marked failed over the data it keeps. Back: they go for real, with every
   * one-shot that was refused. A one-shot that has its answer is left alone
   * both times, for the form that may be drawn from it.
   */
  function onSessionChange(): void {
    for (const [url, entry] of entries) {
      if (entry.subscribers.size === 0) continue;
      if (intervalOf(entry) === null && !entry.signedOut) continue;
      // On the wire: how it settles says whether it must go again.
      if (entry.inFlight) continue;
      refreshEntry(url, entry);
    }
  }

  deps.session?.onChange(onSessionChange);

  /** One request; `tag` names the answer the page holds, NO_TAG that it holds none, null asks as before tags. */
  async function ask(url: string, tag: string | null): Promise<Response> {
    try {
      // `no-store` keeps the operator's data out of the browser's cache, on
      // disk, so the tag is sent from the page's own memory, and a 304 comes
      // back here rather than being answered by the browser.
      return await deps.fetch(url, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json", ...(tag === null ? {} : { "if-none-match": tag }) },
      });
    } catch (error) {
      throw new ReadError(error instanceof Error ? error.message : String(error), null, error instanceof SessionEndedError);
    }
  }

  /** The held answer again, with the times of the read that confirmed it; null when the 304 does not fit it. */
  function confirmed(held: Snapshot | null, response: Response): Snapshot | null {
    if (held === null || held.tag === null || response.headers.get("etag") !== held.tag) return null;
    const timed = withReadTimes(held.data, response.headers.get(READ_TIMES_HEADER));
    return timed === null ? null : { ...held, data: timed.data, at: deps.clock.now(), unchanged: true };
  }

  /** The read itself; a failure throws a ReadError. */
  async function read(url: string): Promise<Snapshot> {
    // Only a polled read names what it holds: a one-shot feeds a form, which wants the answer itself.
    const entry = entries.get(url);
    const polled = entry !== undefined && intervalOf(entry) !== null;
    const held = polled ? (client.getQueryData<Snapshot>([url]) ?? null) : null;
    let response = await ask(url, deps.tags === true ? (held?.tag ?? NO_TAG) : null);
    if (response.status === 304) {
      const same = confirmed(held, response);
      if (same !== null) return same;
      // Not a 304 this page can use: ask in full, once, as before tags.
      response = await ask(url, null);
    }
    if (!response.ok) throw new ReadError(await readFailureMessage(response), response.status);
    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      throw new ReadError(error instanceof Error ? error.message : String(error), null);
    }
    return {
      data,
      snapshotAt: snapshotAtOf(response.headers),
      problem: snapshotProblemOf(response.headers),
      at: deps.clock.now(),
      tag: deps.tags === true ? response.headers.get("etag") : null,
      unchanged: false,
    };
  }

  /**
   * Fresh by the layer's clock, not Query's: Query stamps `dataUpdatedAt`
   * with `Date.now()`, and the clock here is injected (a fake one in tests).
   */
  function freshFor(query: ReadQuery): number {
    const snapshot = query.state.data;
    if (snapshot === undefined) return 0;
    return deps.clock.now() - snapshot.at < KEEP_ALIVE_MS ? Infinity : 0;
  }

  return {
    client,

    get<T>(url: string): Read<T> {
      return (entries.get(url)?.read ?? LOADING) as Read<T>;
    },

    subscribe(url, intervalMs, listener) {
      const entry = entryOf(url);
      const subscriber: Subscriber = { intervalMs, listener };
      const first = entry.subscribers.size === 0;
      entry.subscribers.add(subscriber);
      if (first) {
        // A one-shot read feeds a form that seeds its draft from the data, and
        // the old read store (deleted in #738) dropped it with its last reader (#734): served from
        // the cache, the form would open editable on up to KEEP_ALIVE_MS old
        // data, and the fresh read landing would throw the operator's edits
        // away (or a save would write over a newer config). So it opens on a
        // skeleton until its own read lands; polled reads keep the cache.
        if (intervalMs === null && !entry.inFlight) client.removeQueries({ queryKey: [url], exact: true });
        // A failure nobody was reading when it landed (a hover's prefetch)
        // with no data behind it: the reader opens on a skeleton while its own
        // read runs, as it always did, not on someone else's stale error.
        if (entry.read.state === "error" && entry.read.data === null) entry.read = LOADING;
        hold(url, entry);
        // A read already on the wire (a prefetch, or one the last reader left
        // behind) is joined: its settle arms the poll.
        if (!entry.inFlight) {
          // Ready data younger than the poll interval (the route's prefetch a
          // moment ago, or this panel's own read before a redirect remounted
          // it) is as fresh as the poll would keep it: wait out the rest of
          // the interval rather than read the URL twice on a cold load (#68).
          // An error, a skeleton, data a refresh marked stale, or a clock
          // stepped back behind the settle reads now. The subscribers' own
          // interval, never the change stream's slower fallback: no stream
          // may have watched the URL since it settled (the operator was on
          // another project), so the data is re-checked within one normal
          // poll, and the stream opening meanwhile does not push that back.
          const interval = intervalMs === null ? null : subscribedInterval(entry);
          const since = entry.settledAt === null ? null : deps.clock.now() - entry.settledAt;
          // Signed out, no timer would ever mark that data old: go, and be refused.
          if (interval !== null && !sessionEnded() && since !== null && entry.read.state === "ready" && since >= 0 && since < interval) {
            arm(url, entry, interval - since);
            entry.verifying = entry.hasTimer;
          } else start(url, entry, false);
        }
      } else if (!entry.inFlight && !entry.hasTimer) {
        // Every earlier subscriber was one-shot; a polling one starts the timer.
        schedule(url, entry);
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        entry.subscribers.delete(subscriber);
        // Others still read it: a timer already pending with the leaver's
        // shorter delay fires once as scheduled, and the next schedule uses
        // the remaining intervals. Rescheduling here would push a due read back.
        if (entry.subscribers.size > 0) return;
        // Nobody reads it any more: stop polling, but keep the data for
        // KEEP_ALIVE_MS so a reader coming back within it sees it at once
        // instead of a skeleton (#727). A queued refresh reads nothing now;
        // the settle of the read on the wire marks the data stale (#68).
        cancelTimer(entry);
        const release = entry.release;
        entry.release = null;
        release?.();
      };
    },

    refresh(url, by = "page") {
      const entry = entries.get(url);
      if (entry === undefined) return;
      if (by === "page") entry.asked = true;
      if (entry.subscribers.size === 0) {
        // The change stream says this data changed, and nobody reads it now:
        // the next reader must read at once, not wait out a fresh-looking
        // interval (#68). A null settle is what `livePoll` already counts as
        // overdue. A read on the wire
        // started before the change: its settle marks the data stale instead.
        if (entry.inFlight) entry.queued = true;
        else entry.settledAt = null;
        return;
      }
      refreshEntry(url, entry);
    },

    livePoll(url, intervalMs) {
      const entry = entryOf(url);
      if (entry.liveIntervalMs === intervalMs) return;
      entry.liveIntervalMs = intervalMs;
      // In flight: the settle schedules with the new interval. Unread: the
      // first subscriber's read does.
      if (entry.subscribers.size === 0 || entry.inFlight) return;
      // A re-check of data nobody vouched for (#68) is never pushed back by
      // the stream slowing the poll; its settle arms the slow poll.
      if (intervalMs !== null && entry.verifying) return;
      cancelTimer(entry);
      // Hidden: the change stream closing on hide lands here, and must not
      // read "overdue now"; the catch-up on show uses the new interval.
      if (isHidden()) return;
      const interval = intervalOf(entry);
      if (interval === null) return;
      if (intervalMs !== null) {
        // Slowing down never reads now: the stream says what changes.
        arm(url, entry, untilReshow(entry, interval));
        return;
      }
      // Back to the normal rule: a read already overdue by it goes now.
      const since = entry.settledAt === null ? interval : deps.clock.now() - entry.settledAt;
      if (since >= interval) start(url, entry);
      else arm(url, entry, interval - since);
    },

    inFlight(url) {
      const entry = entries.get(url);
      // "False for a URL nobody reads": a read the last reader left behind is nobody's busy flag.
      return entry !== undefined && entry.subscribers.size > 0 && entry.inFlight;
    },

    checkedAt(url) {
      return client.getQueryData<Snapshot>([url])?.at ?? null;
    },

    prefetch(url) {
      // An entry, so the cache listener publishes the answer to readers who
      // arrive while it is on the wire. Hidden or not, it reads: it is the
      // operator's own hover, not a background poll.
      const entry = entryOf(url);
      // One read per hover at most: none while one is on the wire, and none
      // within KEEP_ALIVE_MS of the last settle, a failure included. Query
      // marks a failed query invalidated (always stale), so without this a
      // failing project would be re-read on every pass of the pointer.
      if (entry.inFlight) return;
      if (entry.settledAt !== null && deps.clock.now() - entry.settledAt < KEEP_ALIVE_MS) return;
      // KEEP_ALIVE_MS of freshness, judged by the layer's clock (see freshFor).
      void client.prefetchQuery({ ...queryOptions(url), staleTime: (query) => freshFor(query as ReadQuery) });
    },
  };
}

/**
 * What a binding hands `useSyncExternalStore` for one target. A null URL (a
 * read that does not apply here, such as the bridge status locally) never
 * touches the store, so it never fetches. Kept here, React-free, so that rule
 * is tested without a DOM.
 */
export function bindRead<T>(store: () => ReadStore, url: string | null, intervalMs: number | null): {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => Read<T>;
  getInFlight: () => boolean;
  refresh: () => void;
} {
  if (url === null) {
    return { subscribe: () => () => {}, getSnapshot: () => LOADING, getInFlight: () => false, refresh: () => {} };
  }
  return {
    subscribe: (listener) => store().subscribe(url, intervalMs, listener),
    getSnapshot: () => store().get<T>(url),
    getInFlight: () => store().inFlight(url),
    refresh: () => store().refresh(url),
  };
}

/** One shared empty snapshot, so a binding over no targets keeps one identity. */
export const NO_READS: readonly Read<never>[] = [];

/**
 * `bindRead` over several targets at once, for a view that reads one URL per
 * project (the factory floor). Each URL keeps its own store entry, so one that
 * fails does not touch the others. The snapshot array is cached and handed
 * back unchanged while every element is the same object: a fresh array per
 * call would make `useSyncExternalStore` re-render forever.
 */
export function bindReads<T>(store: () => ReadStore, targets: readonly { url: string; intervalMs: number | null }[]): {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly Read<T>[];
  refresh: () => void;
} {
  if (targets.length === 0) {
    return { subscribe: () => () => {}, getSnapshot: () => NO_READS, refresh: () => {} };
  }
  let last: readonly Read<T>[] = NO_READS;
  return {
    subscribe: (listener) => {
      const unsubscribes = targets.map((target) => store().subscribe(target.url, target.intervalMs, listener));
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    getSnapshot: () => {
      const current = targets.map((target) => store().get<T>(target.url));
      const same = current.length === last.length && current.every((read, index) => read === last[index]);
      if (!same) last = current;
      return last;
    },
    refresh: () => {
      for (const target of targets) store().refresh(target.url);
    },
  };
}
