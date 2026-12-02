/**
 * The host's settings over HTTP: `GET /api/host-settings` reads them,
 * `POST /api/host-settings` replaces them.
 *
 *   {"timeZone": "America/Santiago"}   show every time in that zone
 *   {"timeZone": null}                 Automatic: each viewer's browser zone
 *
 * Both answer the `HostSettingsView` a read gives afterwards. A body that is
 * not that shape, or a zone the runtime does not know, is a 400 in the same
 * `{ error, message }` body the other routes answer; a write the disk refused
 * is a 500.
 */
import type { Env, HostSettingsRequest, HostSettingsView } from "./contracts";
import { ControlRouteError, invalid, json, readBody } from "./command-requests";
import { HostSettingsError, readHostSettings, writeHostSettings } from "./host-settings";

export const HOST_SETTINGS_PATH = "/api/host-settings";

export function parseHostSettingsRequest(body: unknown): HostSettingsRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw invalid("the request body must be a JSON object");
  const fields = body as Record<string, unknown>;
  if (!("timeZone" in fields)) throw invalid("'timeZone' is required: an IANA zone, or null for Automatic");
  const timeZone = fields.timeZone;
  if (timeZone !== null && typeof timeZone !== "string") throw invalid("'timeZone' must be a string or null");
  return { timeZone };
}

/** The response for the host-settings path, or null when the path is not its own. */
export async function handleHostSettingsRoute(
  request: Request,
  pathname: string,
  options: { env: Env },
): Promise<Response | null> {
  if (pathname !== HOST_SETTINGS_PATH) return null;
  if (request.method === "GET") return json(readHostSettings(options.env) satisfies HostSettingsView);
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, POST" } });
  }
  let parsed: HostSettingsRequest;
  try {
    parsed = parseHostSettingsRequest(await readBody(request));
  } catch (error) {
    if (error instanceof ControlRouteError) return json({ error: error.name, message: error.message }, error.status);
    throw error;
  }
  try {
    return json(writeHostSettings(options.env, parsed) satisfies HostSettingsView);
  } catch (error) {
    if (error instanceof HostSettingsError) {
      const refused = invalid(error.message);
      return json({ error: refused.name, message: refused.message }, refused.status);
    }
    const message = error instanceof Error ? error.message : String(error);
    return json({ error: "HostSettingsWriteError", message: `could not save the host settings: ${message}` }, 500);
  }
}
