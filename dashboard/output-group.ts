/**
 * A loop's iteration output as a registry decision (#354): the panel the
 * dashboard read names gives the loop's checkout, whose log is followed and
 * streamed (`iteration-output.ts`) until the client goes. A loop with no
 * checkout gets one `reset` saying why rather than an empty stream; a name
 * outside the dashboard is the loop's 404. Without an output follower the row
 * is not served, so the server answers its generic 404.
 */
import type { Dashboard } from "./contracts";
import { outputResponse, type Emit, type Follower } from "./iteration-output";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

export interface OutputGroupDeps {
  /** Follow one checkout's iteration log, emitting what it reads. */
  output: (worktree: string, emit: Emit) => Follower;
  /** The project's dashboard read, for the loop's panel and its checkout. */
  dashboard: () => Promise<Dashboard>;
}

type OutputRows = Pick<RouteWorld<LocalContext>, "GET /api/loops/<loop>/output">;

export function outputGroup(deps: OutputGroupDeps | undefined): OutputRows {
  if (deps === undefined) return { "GET /api/loops/<loop>/output": NOT_SERVED };
  return {
    "GET /api/loops/<loop>/output": async ({ loop, context }) => {
      const panel = (await deps.dashboard()).loops.find((entry) => entry.loop === loop);
      if (panel === undefined) return { status: 404, error: `no loop '${loop}'` };
      const worktree = panel.worktree;
      const response = outputResponse((emit) => {
        if (worktree !== null) return deps.output(worktree, emit);
        emit({ kind: "reset", log: null, reason: "No checkout is attributed to this loop, so it has no log." });
        return { stop: () => undefined };
      }, context.request.signal);
      return { status: response.status, headers: Object.fromEntries(response.headers), body: response.body };
    },
  };
}
