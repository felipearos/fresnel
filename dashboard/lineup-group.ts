/**
 * The lineup's rows, answered by the registry (#352): each hands the request
 * to the lineup editor's own handler (`lineup/server.ts`), whose response goes
 * back as it is. The editor keeps its own route list and method checks; each
 * path has one method. A request with no row here (an off-table
 * `/api/lineup/*` sub-path, or a method its path does not serve) is handed to
 * the editor by the server before the registry, so the editor answers it as
 * it always has. Without the editor no row is served.
 */
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteRaw, type RouteRequest, type RouteWorld } from "./route-table";

type LineupId =
  | "GET /api/lineup"
  | "GET /api/roots"
  | "GET /api/lineup/catalog"
  | "GET /api/lineup/updates"
  | "POST /api/lineup/preview"
  | "POST /api/lineup/edit"
  | "POST /api/lineup/save"
  | "POST /api/lineup/updates/answer";

type LineupRows = Pick<RouteWorld<LocalContext>, LineupId>;

export function lineupGroup(lineup: ((request: Request) => Promise<Response>) | undefined): LineupRows {
  if (lineup === undefined) {
    return {
      "GET /api/lineup": NOT_SERVED,
      "GET /api/roots": NOT_SERVED,
      "GET /api/lineup/catalog": NOT_SERVED,
      "GET /api/lineup/updates": NOT_SERVED,
      "POST /api/lineup/preview": NOT_SERVED,
      "POST /api/lineup/edit": NOT_SERVED,
      "POST /api/lineup/save": NOT_SERVED,
      "POST /api/lineup/updates/answer": NOT_SERVED,
    };
  }
  // One handler for every row: a raw answer is not checked against the row's body type.
  const handOn = async ({ context }: RouteRequest<LocalContext>): Promise<RouteRaw> => ({ raw: await lineup(context.request) });
  return {
    "GET /api/lineup": handOn,
    "GET /api/roots": handOn,
    "GET /api/lineup/catalog": handOn,
    "GET /api/lineup/updates": handOn,
    "POST /api/lineup/preview": handOn,
    "POST /api/lineup/edit": handOn,
    "POST /api/lineup/save": handOn,
    "POST /api/lineup/updates/answer": handOn,
  };
}
