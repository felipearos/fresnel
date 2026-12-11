/**
 * The host's settings, answered by the registry (#352): `GET /api/host-settings`
 * reads them, `POST /api/host-settings` replaces them.
 *
 *   {"timeZone": "America/Santiago"}   show every time in that zone
 *   {"timeZone": null}                 Automatic: each viewer's browser zone
 *
 * Both answer the `HostSettingsView` a read gives afterwards. A body that is
 * not that shape, or a zone the runtime does not know, is a 400 in the same
 * `{ error, message }` body the other routes answer; a write the disk refused
 * is a 500. The dispatcher owns the path and the 405. Without the server's
 * environment both rows are not served, so the server answers its generic 404.
 */
import type { LocalContext } from "./local-world";
import type { Env, HostSettingsRequest } from "./contracts";
import { ControlRouteError, invalid, parseHostSettingsRequest, readBody } from "./command-requests";
import { HostSettingsError, readHostSettings, writeHostSettings } from "./host-settings";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type HostSettingsRows = Pick<RouteWorld<LocalContext>, "GET /api/host-settings" | "POST /api/host-settings">;

export function hostSettingsGroup(env: Env | undefined): HostSettingsRows {
  if (env === undefined) return { "GET /api/host-settings": NOT_SERVED, "POST /api/host-settings": NOT_SERVED };
  return {
    "GET /api/host-settings": () => ({ body: readHostSettings(env) }),
    "POST /api/host-settings": async ({ context }) => {
      let parsed: HostSettingsRequest;
      try {
        parsed = parseHostSettingsRequest(await readBody(context.request));
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
      try {
        return { body: writeHostSettings(env, parsed) };
      } catch (error) {
        if (error instanceof HostSettingsError) {
          // An unknown zone is the operator's to fix: the same 400 a malformed body is.
          const refused = invalid(error.message);
          return { status: refused.status, error: refused.name, message: refused.message };
        }
        const message = error instanceof Error ? error.message : String(error);
        return { status: 500, error: "HostSettingsWriteError", message: `could not save the host settings: ${message}` };
      }
    },
  };
}
