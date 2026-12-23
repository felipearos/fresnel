/**
 * Whether the harness the loops run is missing merged changes, answered by the
 * registry (#941): `GET /api/harness-version` is the keeper's last reading,
 * so the page never waits for a fetch. The harness is the host's, so the row
 * is served whatever the project list holds. Without a keeper it is not.
 */
import type { HarnessVersionKeeper } from "./harness-version";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type HarnessVersionRows = Pick<RouteWorld<LocalContext>, "GET /api/harness-version">;

export function harnessVersionGroup(harness: Pick<HarnessVersionKeeper, "latest"> | undefined): HarnessVersionRows {
  if (harness === undefined) return { "GET /api/harness-version": NOT_SERVED };
  return { "GET /api/harness-version": () => ({ body: harness.latest() }) };
}
