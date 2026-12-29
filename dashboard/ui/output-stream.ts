/**
 * Follows one loop's raw log stream (#616), React-free like `live-stream.ts`.
 *
 * The browser retries a dropped connection by itself, but not a source that got
 * a non-stream answer (a 404, a 502): that one is CLOSED, so it is opened again
 * here after a backoff (`reopen-backoff.ts`) instead of saying "reconnecting" for
 * ever. Neither clears the pane: the lines already received stay until the next
 * stream's first event replaces them, and a pane with no lines says the log could
 * not be read until a stream opens (`emptyOutputText` in `output-model.ts`).
 */
import type { OutputEvent } from "../contracts";
import type { LiveSource } from "./live-stream";
import { parseOutputEvent, type Connection } from "./output-model";
import { createReopenBackoff, type ReopenTimer } from "./reopen-backoff";

export interface OutputStreamOptions extends ReopenTimer {
  url: string;
  onEvent: (event: OutputEvent) => void;
  onConnection: (connection: Connection) => void;
  openSource?: (url: string) => LiveSource;
}

export interface OutputStream {
  close(): void;
}

/** `EventSource.CLOSED`, spelled out so this loads where there is no EventSource. */
const CLOSED = 2;

const browserSource = (url: string): LiveSource => new EventSource(url) as unknown as LiveSource;

export function followOutput({
  url,
  onEvent,
  onConnection,
  openSource = browserSource,
  setTimeout,
  clearTimeout,
}: OutputStreamOptions): OutputStream {
  const backoff = createReopenBackoff({ setTimeout, clearTimeout });
  // Null once closed or unavailable, which makes every source's later events stale.
  let source: LiveSource | null = null;
  // Since the last open, an answer was refused: only an open takes "failed" back.
  let failed = false;

  const stop = (): void => {
    backoff.cancel();
    source?.close();
    source = null;
  };

  function connect(): void {
    let opening: LiveSource;
    try {
      opening = openSource(url);
    } catch {
      // No EventSource here at all: trying again would throw again.
      stop();
      onConnection("unavailable");
      return;
    }
    source = opening;
    // A replaced source's late events are not this stream's.
    const stale = (): boolean => source !== opening;
    opening.onopen = () => {
      if (stale()) return;
      backoff.reset();
      failed = false;
      onConnection("open");
    };
    opening.onmessage = (message) => {
      if (stale() || typeof message.data !== "string") return;
      const event = parseOutputEvent(message.data);
      if (event !== null) onEvent(event);
    };
    opening.onerror = () => {
      if (stale()) return;
      if (opening.readyState === CLOSED) {
        failed = true;
        backoff.schedule(connect);
      }
      // Not CLOSED: the browser is retrying, and a second source would double the log.
      onConnection(failed ? "failed" : "reconnecting");
    };
    // The demo has no stream: reopening is pointless. It fires an error right
    // after, which is stale by then. (The remote dashboard answers this route
    // with one `withheld` event instead, and the browser's own retry.)
    opening.addEventListener("unavailable", () => {
      if (stale()) return;
      stop();
      onConnection("unavailable");
    });
  }

  connect();

  return { close: stop };
}
