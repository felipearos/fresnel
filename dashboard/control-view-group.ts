/**
 * The loops' control views as registry decisions (#354): every loop's view at
 * `/api/controls` and one loop's at `/api/loops/<loop>/control`, each composed
 * from one runtime read and the loop's own control record (`control-view.ts`),
 * never from what a command's send reported. A name outside the roster is the
 * loop's 404, `{ error }` with no message, as the chain answers it. Without
 * the runtime read the two rows are not served, so the server answers its
 * generic 404.
 */
import type { Clock, RuntimeSnapshot } from "./contracts";
import type { ControlStatusRead } from "./control-adapter";
import { composeControlView, composeControlViews } from "./control-view";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

export interface ControlViewGroupDeps {
  /** The same runtime read the dashboard is aggregated from. */
  read: () => Promise<RuntimeSnapshot>;
  /** One checkout's control record, as its control adapter reads it. */
  status: (worktree: string) => Promise<ControlStatusRead>;
  now: () => Clock;
}

type ControlViewRows = Pick<RouteWorld<LocalContext>, "GET /api/controls" | "GET /api/loops/<loop>/control">;

export function controlViewGroup(deps: ControlViewGroupDeps | undefined): ControlViewRows {
  if (deps === undefined) {
    return { "GET /api/controls": NOT_SERVED, "GET /api/loops/<loop>/control": NOT_SERVED };
  }
  return {
    // Every loop's control view from one runtime read, not one per loop.
    "GET /api/controls": async () => ({ body: { loops: await composeControlViews(await deps.read(), deps.status, deps.now()) } }),
    "GET /api/loops/<loop>/control": async ({ loop }) => {
      const view = await composeControlView(await deps.read(), loop, deps.status, deps.now());
      return view === null ? { status: 404, error: `no loop '${loop}'` } : { body: view };
    },
  };
}
