/**
 * The operator's write path over HTTP (#356): a registry handler over the
 * dispatch layer. The dispatcher owns the path, the method and the 405; this
 * row parses and validates one command, resolves the addressed loop to its
 * checkout, calls `dispatch`, and answers the structured result. The recorded
 * state the page shows next to it — hold, stop, recorded outcomes, deferrals —
 * is the read-only control view at `GET /api/loops/:name/control`
 * (`control-view.ts`), read back from the loop's own record rather than
 * inferred from a successful send.
 *
 * What lives here is the HTTP contract and nothing else:
 *
 *   - every request names its loop and its action; a request that does not, or
 *     names an action outside the dispatch roster, is a 400;
 *   - `stop`, `abandon` and `release` must carry `"confirm": true`. The server
 *     enforces it, so a misclick — or a hand-written `curl` — cannot end a
 *     loop or take a ticket;
 *   - `abandon` and `release` name the ticket as `issue`, and nothing else
 *     may;
 *   - a loop outside the roster is a 404, and a roster loop with no checkout to
 *     address is a 409, each distinct from a validation failure.
 *
 * Whether a command is applied, replayed, refused, deferred or refused for a
 * replaced run is dispatch's answer, returned as a 200 with that outcome. No
 * CLI, flag or environment variable is named here, and nothing signals a
 * process. Without controls configured the row falls through to the chain,
 * which answers its 404.
 */
import { ControlRouteError, parseControlRequest, readBody } from "./command-requests";
import type { Dashboard, Liveness } from "./contracts";
import type { ControlAdapter } from "./control-adapter";
import { DispatchRequestError, dispatch } from "./dispatch";
import type { LocalContext } from "./local-world";
import { FALL_THROUGH, type RouteWorld } from "./route-table";

/** The loop a command is addressed to, as the runtime read discovered it. */
export interface ControlTarget {
  loop: string;
  /** The loop's checkout: the root its control adapter is anchored at. */
  worktree: string;
  /** The supervisor's liveness as the same read saw it. */
  supervisor: Liveness;
  /**
   * The registry id of the project the loop belongs to, stamped by the
   * project's handler: a start hands it on to the loop as the key its lineup
   * and Jav blocks are under.
   */
  project?: string;
}

/** Build the adapter dispatch runs against for one loop's checkout; it owns its executor. */
export type ControlsFactory = (target: ControlTarget) => { adapter: ControlAdapter };

export interface ControlGroupDeps {
  controls: ControlsFactory;
  /** The same runtime read the observation routes serve. */
  dashboard: () => Promise<Dashboard>;
  now?: () => Date;
}

/** Resolve a roster loop to the checkout its commands are anchored at. */
export async function targetFor(dashboard: () => Promise<Dashboard>, loop: string): Promise<ControlTarget> {
  const panel = (await dashboard()).loops.find((entry) => entry.loop === loop);
  if (panel === undefined) {
    throw new ControlRouteError(404, "UnknownLoop", `no loop '${loop}' in the roster`);
  }
  if (!panel.present || panel.worktree === null) {
    throw new ControlRouteError(409, "LoopNotAddressable", `loop '${loop}' has no checkout to address`);
  }
  return { loop: panel.loop, worktree: panel.worktree, supervisor: panel.supervisor };
}

type ControlRows = Pick<RouteWorld<LocalContext>, "POST /api/control">;

/**
 * Client errors are refusals here; anything else propagates to the server's
 * own error mapping, so contract drift still surfaces as a 500.
 */
export function controlGroup(deps: ControlGroupDeps | undefined): ControlRows {
  if (deps === undefined) return { "POST /api/control": FALL_THROUGH };
  return {
    // The row's type is `ControlResult`, the answer the page reads through `contracts.ts`, so the two stay in step.
    "POST /api/control": async ({ context }) => {
      try {
        const command = parseControlRequest(await readBody(context.request));
        const target = await targetFor(deps.dashboard, command.loop);
        const result = await dispatch(
          {
            ...deps.controls(target),
            loop: target.loop,
            supervisor: target.supervisor,
            ...(deps.now === undefined ? {} : { now: deps.now }),
          },
          command,
        );
        return { body: result };
      } catch (error) {
        if (error instanceof ControlRouteError) {
          return { status: error.status, error: error.name, message: error.message };
        }
        if (error instanceof DispatchRequestError) {
          return { status: 400, error: "ControlRequestError", message: error.message };
        }
        throw error;
      }
    },
  };
}
