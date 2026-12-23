/**
 * The installed app's service worker, served at `/sw.js`.
 *
 * It stores nothing: no Cache Storage, no IndexedDB. Every page and every read
 * comes from the network or not at all, so old loop state, a login redirect or
 * an old build can never be served in place of the real answer.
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

// A page asks which build the worker is from, on a MessageChannel's port.
worker.addEventListener("message", (event) => {
  event.ports[0]?.postMessage(BUILD_ID);
});
