/**
 * The installed app's service worker, served at `/sw.js`.
 *
 * It stores nothing: no Cache Storage, no IndexedDB. Every page and every read
 * comes from the network or not at all, so old loop state, a login redirect or
 * an old build can never be served in place of the real answer.
 *
 * It also shows the host's push alerts, and opens the page a tapped one is
 * about (#872). The page's side of a tap is `ui/open-address.ts`.
 *
 * A plain script, with no import and no export: the browser runs it as a
 * classic script. `app-install.ts` compiles it into the shell's build.
 */

/** The build this worker came with, the same id as the document's `ralph-build` meta. The build declares it. */
declare const BUILD_ID: string;

// `self` is typed as any worker's scope; this one is a service worker's.
const worker = self as unknown as ServiceWorkerGlobalScope;

/** Shown when the dashboard cannot be reached. Self-contained: with no network, a linked file would not load. */
const NO_CONNECTION_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>No connection</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 24rem; padding: 1.5rem; text-align: center; }
h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
p { margin: 0 0 1.5rem; }
button { min-height: 44px; padding: 0 1.25rem; font: inherit; }
</style>
</head>
<body>
<main>
<h1>No connection</h1>
<p>The dashboard could not be reached. No loop state is shown, because it would be old.</p>
<button type="button" onclick="location.reload()">Try again</button>
</main>
</body>
</html>
`;

// A new worker takes over at once, open pages included. That is safe only
// because it stores nothing: there is no cache of the old build that a page
// still open could lose or mix with the new one.
worker.addEventListener("install", () => {
  void worker.skipWaiting();
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(worker.clients.claim());
});

worker.addEventListener("fetch", (event) => {
  // Scripts, icons and API reads go to the network as if there were no worker.
  if (event.request.mode !== "navigate") return;
  // The request exactly as it came, and the answer too: Vercel's login is a
  // redirect, which the browser follows only when it is handed back untouched.
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(NO_CONNECTION_PAGE, {
          status: 503,
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        }),
    ),
  );
});

/* ------------------------------------------------------------------ alerts */

/** Shown for a push that cannot be read. An iPhone withdraws a subscription whose push shows nothing. */
const UNREADABLE_ALERT = "Fresnel: something needs you";
const ICON = "/icon-192.png";
/**
 * How long the open windows have to say whether they can be moved. A browser
 * lets a tap open a window for about a second, so this cannot wait longer: a
 * window that says nothing (asleep, or from an older build) is left alone.
 */
const ANSWER_WAIT_MS = 500;

interface Alert {
  title: string;
  body: string;
  tag: string;
  navigate: string;
}

/** The alert in a push (the web push plugin writes it), or null when it holds none. */
function alertOf(data: PushMessageData | null): Alert | null {
  try {
    const notification = (data?.json() as { notification?: Record<string, unknown> } | null | undefined)?.notification;
    const text = (value: unknown): string => (typeof value === "string" ? value : "");
    const title = text(notification?.title).trim();
    return title === "" ? null : { title, body: text(notification?.body), tag: text(notification?.tag), navigate: text(notification?.navigate) };
  } catch {
    return null;
  }
}

const showUnreadable = (): Promise<void> => worker.registration.showNotification(UNREADABLE_ALERT, { icon: ICON, data: { navigate: "/" } });

worker.addEventListener("push", (event) => {
  const alert = alertOf(event.data);
  if (alert === null) return event.waitUntil(showUnreadable());
  const { title, body, tag, navigate } = alert;
  // `renotify`: a second alert with the same tag replaces the first, and would do it without a sound. Not in TypeScript's types.
  const options: NotificationOptions & { renotify: boolean } = { body, tag, renotify: tag !== "", icon: ICON, data: { navigate } };
  event.waitUntil(worker.registration.showNotification(title, options).catch(showUnreadable));
});

/** The address a tap opens: this dashboard's own, or its front page in place of any other. */
function addressOf(notification: Notification): string {
  const front = `${worker.location.origin}/`;
  try {
    const url = new URL((notification.data as { navigate: string }).navigate, front);
    return url.origin === worker.location.origin ? url.href : front;
  } catch {
    return front;
  }
}

/** Whether a window can be moved: it answers false while a form in it holds unsaved text. */
function canMove(client: WindowClient): Promise<boolean> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const settle = (answer: boolean): void => {
      clearTimeout(timer);
      port1.close();
      resolve(answer);
    };
    const timer = setTimeout(() => settle(false), ANSWER_WAIT_MS);
    port1.onmessage = (event) => settle(event.data === true);
    client.postMessage({ type: "can-move" }, [port2]);
  });
}

async function openAddress(href: string): Promise<void> {
  // The last used window comes first, and all are asked at once: see ANSWER_WAIT_MS.
  const windows = await worker.clients.matchAll({ type: "window", includeUncontrolled: true });
  const movable = await Promise.all(windows.map(canMove));
  const open = windows.find((_, index) => movable[index]);
  if (open !== undefined) {
    try {
      const focused = await open.focus();
      // The page goes there by its own router: `navigate()` would load it again.
      focused.postMessage({ type: "open", href });
      return;
    } catch {
      // Closed since it answered.
    }
  }
  await worker.clients.openWindow(href);
}

worker.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openAddress(addressOf(event.notification)));
});

// A page asks which build the worker is from, on a MessageChannel's port.
worker.addEventListener("message", (event) => {
  event.ports[0]?.postMessage(BUILD_ID);
});
