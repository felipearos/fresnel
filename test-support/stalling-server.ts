import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A local server that takes a request and never finishes it: no answer at
 * all, or headers and half a body. `dropped` resolves when the client lets
 * go of the first request.
 */
export async function stallingServer(stall: "no answer" | "half a body") {
  const requests: string[] = [];
  let letGo = (): void => {};
  const dropped = new Promise<void>((resolve) => (letGo = resolve));
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.on("close", letGo);
    if (stall === "no answer") return;
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "1000" });
    response.write('{"data":');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    dropped,
    close: async (): Promise<void> => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}
