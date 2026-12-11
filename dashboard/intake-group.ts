/**
 * The intake page on the local dashboard, answered by the registry (#352):
 * GET only, a thin group over the intake adapter (felipearos/ralph#459).
 *
 * The local dashboard has no login by design — the machine's user is the
 * operator — so the metrics are served as they are and the session answers
 * `local`. The password belongs to the remote dashboard, where the page is
 * open to whoever has its link (`remote/intake-auth.ts`).
 *
 * The metrics and session rows are hosted-only by policy (`RemoteOnlyServes`),
 * yet the local server answers them: the bridge collects the metrics from it,
 * and the page reads the session on either surface. A hosted-only row may
 * carry a local handler. The dispatcher owns the paths and the 405. Without
 * an adapter all three rows are not served, so the server answers its generic
 * 404.
 */
import type { LocalContext } from "./local-world";
import type { IntakeSessionView } from "./contracts";
import type { IntakeAdapter } from "./intake-adapter";
import { NOT_SERVED, type RouteWorld } from "./route-table";

type IntakeRows = Pick<RouteWorld<LocalContext>, "GET /api/intake" | "GET /api/intake/metrics" | "GET /api/intake/session">;

export function intakeGroup(intake: IntakeAdapter | undefined): IntakeRows {
  if (intake === undefined) {
    return { "GET /api/intake": NOT_SERVED, "GET /api/intake/metrics": NOT_SERVED, "GET /api/intake/session": NOT_SERVED };
  }
  return {
    "GET /api/intake": async () => ({ body: await intake.tickets() }),
    "GET /api/intake/metrics": async () => ({ body: await intake.metrics() }),
    "GET /api/intake/session": () => ({ body: { access: "local" } satisfies IntakeSessionView }),
  };
}
