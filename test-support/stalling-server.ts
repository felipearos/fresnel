import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { vi } from "vitest";

/**
 * A local server that takes a request and never finishes it: no answer at
 * all, or headers and half a body. `dropped` resolves when the client lets
 * go of the first request.
 *
 * Until `close`, `AbortSignal.timeout` gives a signal that aborts once the
 * request has stalled, not after its time: a real limit short enough for a
 * test can run out on a loaded host before the server has seen the request.
 */
export async function stallingServer(stall: "no answer" | "half a body") {
  const requests: string[] = [];
  const limit = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  let letGo = (): void => {};
  const dropped = new Promise<void>((resolve) => (letGo = resolve));
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.on("close", letGo);
    if (stall === "no answer") return limit.abort();
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "1000" });
    response.write('{"data":');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    /** The clients only speak https to their tracker; the origin is all this changes. */
    fetch: (async (url: string, init: RequestInit) => {
      const response = await fetch(url.replace(/^https:\/\/[^/]+/, origin), init);
      // The headers are in: the limit runs out once the caller is reading the body.
      setImmediate(() => limit.abort());
      return response;
    }) as unknown as typeof fetch,
    requests,
    dropped,
    close: async (): Promise<void> => {
      timeout.mockRestore();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}
