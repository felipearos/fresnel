/**
 * The lineup's rows, answered by the registry (#352): each hands the request
 * to the lineup editor's own handler (`lineup/server.ts`), whose response goes
 * back as it is. The editor keeps its own route list and method checks; each
 * path has one method. A request with no row here (an off-table
 * `/api/lineup/*` sub-path, or a method its path does not serve) is handed to
 * the editor by the server before the registry, so the editor answers it as
 * it always has. Without the editor every row falls through, as the PR and
 * control groups do: the chain answers its GET-only 405 or 404, as it did when
 * no editor was mounted.
 */
import type { LocalContext } from "./local-world";
import { FALL_THROUGH, type RouteRaw, type RouteRequest, type RouteWorld } from "./route-table";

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
      "GET /api/lineup": FALL_THROUGH,
      "GET /api/roots": FALL_THROUGH,
      "GET /api/lineup/catalog": FALL_THROUGH,
      "GET /api/lineup/updates": FALL_THROUGH,
      "POST /api/lineup/preview": FALL_THROUGH,
      "POST /api/lineup/edit": FALL_THROUGH,
      "POST /api/lineup/save": FALL_THROUGH,
      "POST /api/lineup/updates/answer": FALL_THROUGH,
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
