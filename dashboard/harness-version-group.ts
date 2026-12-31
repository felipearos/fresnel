/**
 * Whether the harness the loops run is missing merged changes, answered by the
 * registry (#941): `GET /api/harness-version` is the keeper's last reading,
 * so the page never waits for a fetch. `POST /api/harness-update` starts the
 * update of it and answers at once: how it goes is in the same reading. The
 * harness is the host's, so both rows are served whatever the project list
 * holds. Without a keeper neither is.
 */
import { ControlRouteError, parseHarnessUpdate, readBody } from "./command-requests";
import type { HarnessVersionKeeper } from "./harness-version";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type HarnessVersionRows = Pick<RouteWorld<LocalContext>, "GET /api/harness-version" | "POST /api/harness-update">;

export function harnessVersionGroup(harness: Pick<HarnessVersionKeeper, "latest" | "update"> | undefined): HarnessVersionRows {
  if (harness === undefined) return { "GET /api/harness-version": NOT_SERVED, "POST /api/harness-update": NOT_SERVED };
  return {
    "GET /api/harness-version": () => ({ body: harness.latest() }),
    "POST /api/harness-update": async ({ context }) => {
      try {
        parseHarnessUpdate(await readBody(context.request));
      } catch (error) {
        if (error instanceof ControlRouteError) return { status: error.status, error: error.name, message: error.message };
        throw error;
      }
      const started = harness.update();
      return started.ok ? { body: { startedAt: started.startedAt } } : { status: 409, error: "NothingToUpdate", message: started.why };
    },
  };
}
