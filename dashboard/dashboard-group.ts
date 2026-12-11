/**
 * The dashboard read and its projections as registry decisions (#354): the
 * full snapshot at `/api/dashboard`, and the overview, ownership, frontier
 * and loop panel projected from that same read by the row's named projection,
 * so every derived row answers from one snapshot. A loop the panel projection
 * does not find is the loop's 404, `{ error }` with no message, as the chain
 * answers it. Without the dashboard read the five rows are not served, so the
 * server answers its generic 404.
 */
import type { Dashboard } from "./contracts";
import type { LocalContext } from "./local-world";
import {
  NOT_SERVED,
  PROJECTIONS,
  type ProjectionBody,
  type ProjectionName,
  type RouteAnswer,
  type RouteRefusal,
  type RouteWorld,
} from "./route-table";

export interface DashboardGroupDeps {
  /** The project's dashboard read; the group keeps no copy of its own. */
  dashboard: () => Promise<Dashboard>;
}

type DashboardRows = Pick<
  RouteWorld<LocalContext>,
  "GET /api/dashboard" | "GET /api/loops" | "GET /api/ownership" | "GET /api/frontier" | "GET /api/loops/<loop>"
>;

export function dashboardGroup(deps: DashboardGroupDeps | undefined): DashboardRows {
  if (deps === undefined) {
    return {
      "GET /api/dashboard": NOT_SERVED,
      "GET /api/loops": NOT_SERVED,
      "GET /api/ownership": NOT_SERVED,
      "GET /api/frontier": NOT_SERVED,
      "GET /api/loops/<loop>": NOT_SERVED,
    };
  }
  // Named per row rather than read off the row object, so each handler's body
  // type is the projection's own and a mismatch with the row is a type error.
  const project =
    <N extends ProjectionName>(projection: N) =>
    async ({ loop, search }: { loop: string; search: URLSearchParams }): Promise<RouteAnswer<ProjectionBody[N]> | RouteRefusal> => {
      const projected = PROJECTIONS[projection](await deps.dashboard(), { loop, search });
      return projected.found ? { body: projected.body } : { status: 404, error: `no loop '${loop}'` };
    };
  return {
    "GET /api/dashboard": async () => ({ body: await deps.dashboard() }),
    "GET /api/loops": project("overview"),
    "GET /api/ownership": project("ownership"),
    "GET /api/frontier": project("frontier"),
    "GET /api/loops/<loop>": project("loop-panel"),
  };
}
