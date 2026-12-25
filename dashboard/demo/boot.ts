/**
 * The demo's boot (#99): runs in the visitor's browser before the dashboard
 * shell, and puts the seeded world of `router.ts` behind the shell's own
 * `/api` requests, so the real, unforked shell draws a simulated factory with
 * no server at all.
 *
 * - `window.fetch` answers same-origin `/api/...` from one demo router and
 *   passes everything else (the shell's assets, any other origin) through.
 * - `window.EventSource` is a stand-in that is closed at once and says the
 *   stream is unavailable: there is no live stream, so the shell polls.
 * - A banner, outside React's `#root`, says it is a demo, runs the world's
 *   clock (a speed from 1x to 60x, pause and resume, through the router's
 *   `DEMO_CLOCK_PATH`) and resets the world.
 */
import { createDemoRouter, DEMO_CLOCK_PATH, DEMO_RESET_PATH, type DemoStore } from "./router";
import { CREW_WARM_MS, DEMO_SPEED } from "./world";

/** Where the visitor's world is kept between visits. */
const STORAGE_KEY = "software-factory.demo";

/**
 * Every access is guarded: a blocked or full storage (private mode, a
 * disabled cookie setting) only means the world starts fresh each visit.
 */
const store: DemoStore = {
  load() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  },
  save(value) {
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Unsaved: the next visit starts a fresh world.
    }
  },
  clear() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing kept, nothing to clear.
    }
  },
};

// One router for the page: the world it advances is the one every view reads.
// Warmed: the busy projects open on two weeks of history rather than on an empty first minute.
const answer = createDemoRouter({ now: () => Date.now(), store, warmMs: CREW_WARM_MS });

const originalFetch = window.fetch.bind(window);

/** The absolute URL a fetch input names, resolved the way the browser would. */
function urlOf(input: RequestInfo | URL): URL {
  if (input instanceof Request) return new URL(input.url);
  return new URL(input instanceof URL ? input.href : input, window.location.href);
}

async function demoFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let url: URL;
  try {
    url = urlOf(input);
  } catch {
    return originalFetch(input, init);
  }
  if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return originalFetch(input, init);
  // Rebuilt with the absolute URL: the router matches on it, and a relative
  // string is not a valid `Request` URL outside a document's own fetch.
  const source = input instanceof Request ? input : undefined;
  const method = init?.method ?? source?.method ?? "GET";
  const headers = new Headers(init?.headers ?? source?.headers);
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = !hasBody ? undefined : init?.body !== undefined ? init.body : source ? await source.arrayBuffer() : undefined;
  // The signal is carried over: the chat's events read is long-polled, and
  // the page aborts it when it leaves; dropped, the read would hold to its cap.
  const signal = init?.signal ?? source?.signal ?? undefined;
  return answer(new Request(url.href, { method, headers, body: body ?? undefined, signal }));
}

window.fetch = demoFetch as typeof window.fetch;

/**
 * A demo has no live stream. The stand-in answers like the remote dashboard's
 * unrelayed stream: closed at once, with an `unavailable` event (on which
 * `ui/live-stream.ts` falls back to polling and never reopens) and then an
 * error. The loop page's Raw log (`ui/output-stream.ts`) says it is not
 * connected and does not retry either. It never throws.
 */
class NoEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly url: string;
  readonly withCredentials = false;
  readonly readyState = 2;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    // After the caller has attached its handlers, as a real connection would fail.
    setTimeout(() => {
      this.dispatchEvent(new Event("unavailable"));
      const error = new Event("error");
      this.onerror?.(error);
      this.dispatchEvent(error);
    }, 0);
  }

  close(): void {
    // Already closed; nothing to stop.
  }
}

window.EventSource = NoEventSource as unknown as typeof EventSource;

/** The bar's height on one line, reserved under the page and under the shell's fixed panels until it is measured. */
const BANNER_HEIGHT = "2.5rem";

/**
 * The banner's look, and the room it keeps. Unlayered rules outrank the
 * shell's Tailwind utilities (which live in a cascade layer), so the shell's
 * fixed sidebar and side sheets end above the bar instead of under it, with
 * no edit to the shell's own sources.
 */
const BANNER_CSS = `
:root { --demo-banner-height: calc(${BANNER_HEIGHT} + env(safe-area-inset-bottom, 0px)); }
body { padding-bottom: var(--demo-banner-height); }
[data-slot="sidebar-container"],
[data-slot="sheet-content"][data-side="left"],
[data-slot="sheet-content"][data-side="right"] { bottom: var(--demo-banner-height); height: auto; }
[data-slot="sheet-content"][data-side="bottom"] { bottom: var(--demo-banner-height); }
[data-detail-sheet] { --sheet-lifted: var(--demo-banner-height); }
@media (width < 48rem) {
  [data-slot="sidebar"][data-mobile="true"] { bottom: var(--demo-banner-height); height: auto; }
  [data-corner-note], [data-save-bar] { bottom: calc(1rem + var(--demo-banner-height) + var(--dock, 0px)); }
  /* The banner is over the home bar already. */
  [data-phone-dock] { bottom: var(--demo-banner-height); --safe-bottom: 0px; }
}
.demo-banner {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483000;
  box-sizing: border-box; min-height: calc(${BANNER_HEIGHT} + env(safe-area-inset-bottom, 0px));
  padding: 0.375rem 0.75rem calc(0.375rem + env(safe-area-inset-bottom, 0px));
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.25rem 0.75rem;
  /* Fixed colours: readable on the shell's dark theme without its variables. */
  background: #3b2f0b; color: #fde68a; border-top: 1px solid #a16207;
  font: 500 0.8125rem/1.3 system-ui, sans-serif; text-align: center;
}
.demo-banner button {
  background: transparent; color: #fde68a; border: 1px solid #ca8a04; border-radius: 0.375rem;
  padding: 0.125rem 0.625rem; font: inherit; cursor: pointer;
}
.demo-banner button:hover { background: #4d3d0f; }
.demo-banner button:focus-visible { outline: 2px solid #fde68a; outline-offset: 2px; }
.demo-banner button:disabled { opacity: 0.6; cursor: default; }
.demo-banner label { display: inline-flex; align-items: center; gap: 0.375rem; }
.demo-banner select {
  background: transparent; color: #fde68a; border: 1px solid #ca8a04; border-radius: 0.375rem;
  padding: 0.125rem 0.375rem; font: inherit; cursor: pointer;
}
/* The open list draws on the platform's own surface: a dark fill keeps the pale text readable. */
.demo-banner option { background: #3b2f0b; color: #fde68a; }
.demo-banner select:hover { background: #4d3d0f; }
.demo-banner select:focus-visible { outline: 2px solid #fde68a; outline-offset: 2px; }
.demo-banner select:disabled { opacity: 0.6; cursor: default; }
`;

/** How often the banner reads the clock again, for a change made in another tab. */
const CLOCK_REFRESH_MS = 5_000;

/** The speeds the banner offers; the router takes any whole number from 1 to 60. */
const SPEEDS = [1, 2, 5, 10, 20, 30, 60];

/** What the clock route answers: the clock as the router holds it. */
interface ClockState {
  speed: number;
  paused: boolean;
}

/** The clock from a route answer, or null if it is not one (a failed or odd answer). */
async function clockOfAnswer(response: Response): Promise<ClockState | null> {
  if (response.status !== 200) return null;
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null) return null;
  const { speed, paused } = body as { speed?: unknown; paused?: unknown };
  if (typeof speed !== "number" || !Number.isInteger(speed) || typeof paused !== "boolean") return null;
  return { speed, paused };
}

/**
 * The clock controls: a speed select and a pause button. Each change goes
 * through the router's own route and the controls then show its answer; a
 * failed one puts them back to the last known clock. The world itself needs
 * no refresh (the shell polls), but the controls do: another tab may change
 * the clock, and a world past the simulated cap starts afresh at the default,
 * so they read the clock again every few seconds and when the tab is shown.
 */
function clockControls(): HTMLElement[] {
  const clockUrl = new URL(DEMO_CLOCK_PATH, window.location.href).href;
  // The router's default until the first read answers, so the controls never show a clock nobody set.
  let known: ClockState = { speed: DEMO_SPEED, paused: false };
  /** Changes in flight: a background read never overwrites the controls under one. */
  let sending = 0;

  const label = document.createElement("label");
  label.textContent = "Speed";
  const select = document.createElement("select");
  for (const speed of SPEEDS) select.append(new Option(`${speed}x`, String(speed)));
  label.append(select);

  const pause = document.createElement("button");
  pause.type = "button";
  pause.textContent = "Pause";
  pause.setAttribute("aria-pressed", "false");

  /** Shows a clock; a stored speed off the list gets its own option, so the select tells the truth. */
  const show = (clock: ClockState): void => {
    const value = String(clock.speed);
    if (![...select.options].some((option) => option.value === value)) {
      const extra = new Option(`${clock.speed}x`, value);
      const after = [...select.options].find((option) => Number(option.value) > clock.speed);
      select.add(extra, after ?? null);
    }
    select.value = value;
    pause.textContent = clock.paused ? "Resume" : "Pause";
    pause.setAttribute("aria-pressed", String(clock.paused));
  };

  /** One call to the route; never throws, and always gives the control back. */
  const send = async (control: HTMLSelectElement | HTMLButtonElement, init?: RequestInit): Promise<void> => {
    control.disabled = true;
    sending += 1;
    try {
      const clock = await clockOfAnswer(await answer(new Request(clockUrl, init)));
      if (clock) known = clock;
    } catch {
      // Unanswered: the controls go back to the last clock the router gave.
    } finally {
      sending -= 1;
      control.disabled = false;
      show(known);
    }
  };

  /** A background read: never disables a control, and yields to a change in flight. */
  const refresh = async (): Promise<void> => {
    if (sending > 0) return;
    try {
      const clock = await clockOfAnswer(await answer(new Request(clockUrl)));
      if (clock === null || sending > 0) return;
      known = clock;
      show(known);
    } catch {
      // The next read tries again; the controls keep the last clock the router gave.
    }
  };

  const post = (body: Partial<ClockState>): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  select.addEventListener("change", () => {
    const speed = Number(select.value);
    void send(select, post({ speed }));
  });
  pause.addEventListener("click", () => {
    void send(pause, post({ paused: !known.paused }));
  });

  show(known);
  void send(select);
  // Cheap: the clock route reads the store and replays nothing.
  window.setInterval(() => void refresh(), CLOCK_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  return [label, pause];
}

/** Plain DOM outside React's `#root`: the demo adds the banner, the shell never knows. */
function addBanner(): void {
  const style = document.createElement("style");
  // Named so the phone suite can switch it off: its lifts stand in for the home bar's room, which is what is tested.
  style.id = "demo-banner-css";
  style.textContent = BANNER_CSS;
  document.head.append(style);

  const banner = document.createElement("div");
  banner.className = "demo-banner";
  banner.setAttribute("role", "region");
  banner.setAttribute("aria-label", "Demo");
  banner.setAttribute("data-demo-banner", "");

  const text = document.createElement("span");
  text.textContent = "Demo — a simulated factory; nothing here is real.";

  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "Reset demo";
  reset.addEventListener("click", () => {
    reset.disabled = true;
    // Through the router itself: the reset is the demo's own route. The page
    // reloads at `/` even if it failed, so a click never leaves it stuck.
    void answer(new Request(new URL(DEMO_RESET_PATH, window.location.href).href, { method: "POST" }))
      .catch(() => undefined)
      .finally(() => window.location.assign("/"));
  });

  banner.append(text, ...clockControls(), reset);
  document.body.append(banner);
  // On a phone it wraps to two lines, and lay over the foot of the shell's own bar (#991).
  new ResizeObserver(() => {
    // Not rounded, or a hair of the page shows between the two. Hidden by a test, it has none.
    const { height } = banner.getBoundingClientRect();
    if (height > 0) document.documentElement.style.setProperty("--demo-banner-height", `${height}px`);
    // The border box: the room for the home bar is padding, which the default does not watch.
  }).observe(banner, { box: "border-box" });
}

if (document.body) addBanner();
else document.addEventListener("DOMContentLoaded", addBanner, { once: true });
