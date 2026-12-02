/**
 * The project's Connectors over HTTP (#159): `GET /api/connectors` reads
 * which Connector fills each Slot, whether it is connected and as whom. A
 * read only; the adapter turns any failure into a view with a problem, so
 * the route answers 200 with what it could tell.
 */
import { json } from "./command-requests";
import type { ConnectorsView } from "./contracts";
import type { ConnectorsAdapter } from "./connectors-adapter";

export const CONNECTORS_PATH = "/api/connectors";

/** The response for the connectors path, or null when the path is not its. */
export async function handleConnectorsRoute(request: Request, pathname: string, connectors: ConnectorsAdapter): Promise<Response | null> {
  if (pathname !== CONNECTORS_PATH) return null;
  if (request.method !== "GET") return new Response("method not allowed", { status: 405, headers: { allow: "GET" } });
  return json((await connectors.view()) satisfies ConnectorsView);
}
