/**
 * Start and restart-to-apply over HTTP (#357): registry handlers over
 * lifecycle dispatch. The dispatcher owns the path, the method, the 405 and
 * the loop segment's decoding; each row parses and validates one request,
 * resolves the addressed loop to its checkout, calls `start` or
 * `restartToApply` from `lifecycle.ts`, and answers the structured result.
 * `GET /api/loops/:name/checkout` answers the read-only checkout report the
 * page shows as a warning before an operator confirms a restart.
 *
 * What lives here is the HTTP contract and nothing else, in the same shape as
 * `control-group.ts`:
 *
 *   - every request names its loop; a request that does not is a 400;
 *   - `restart` must carry `"confirm": true`. The server enforces it, so a
 *     misclick or a hand-written `curl` cannot bounce a loop. `start` needs no
 *     confirmation: a second start is the worktree lock's "already running"
 *     no-op, never a second supervisor;
 *   - a loop outside the roster is a 404, and a roster loop with no checkout to
 *     address is a 409.
 *
 * Whether a restart started, halted on an unconfirmed or pending stop, or was
 * refused for a replaced run is lifecycle dispatch's answer, returned as a 200
 * carrying the stop confirmation, the start report and the checkout. No
 * command, flag or environment variable is named here, nothing is repaired in
 * the worktree, and nothing here signals a process.
 *
 * `POST /api/stop-now` and `POST /api/resume-work` are the emergency stop and
 * the way back from it. Stop now must carry `"confirm": true` too; whether its
 * checks passed, what was signalled and whether the loop recorded the stop is
 * `interrupt.ts`'s answer, and the signal itself is `interrupt-adapter.ts`'s.
 * Resume work needs no confirmation: like start, it is refused over a live
 * supervisor.
 *
 * An agent of a project with several repositories has a supervisor in each
 * (#927). A command goes to all of them, each decides for itself, and the answer
 * names the repository of one that did not do as told.
 *
 * Without a lifecycle factory no row is served; without an interrupt factory
 * only Stop now is not.
 */
import {
  ControlRouteError,
  parseRestartRequest,
  parseResumeWorkRequest,
  parseStartRequest,
  parseStopNowRequest,
  readBody,
} from "./command-requests";
import type { Dashboard, RestartResult, ResumeWorkResult, StartResult, StopNowResult } from "./contracts";
import { runOf, targetFor, targetsFor, toEach, type ControlTarget } from "./control-group";
import { stopNow, type InterruptDeps } from "./interrupt";
import { readCheckout, restartToApply, resumeWork, start, type LifecycleDeps } from "./lifecycle";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteRefusal, type RouteWorld } from "./route-table";

/**
 * Build what lifecycle dispatch runs against for one loop's checkout: the
 * control and lifecycle adapters, each owning its executor, and optionally
 * the wait's timing, which tests shorten.
 */
export type LifecycleFactory = (target: ControlTarget) => Omit<LifecycleDeps, "loop" | "now">;

/** Build what Stop now runs against for one loop's checkout: the signal adapter among them. */
export type InterruptFactory = (target: ControlTarget) => Omit<InterruptDeps, "loop" | "now">;

/**
 * A start that asks first whether the loop may start: a new agent may not
 * until its name is in `loops` on the base branch (`agents.ts`'s `gatedStart`).
 */
export type GatedStart = (target: ControlTarget, deps: LifecycleDeps) => Promise<StartResult>;

export interface LifecycleGroupDeps {
  lifecycle: LifecycleFactory;
  /** Absent, every start goes ahead ungated. */
  gatedStart?: GatedStart;
  /** Absent, `/api/stop-now` is not served. */
  interrupt?: InterruptFactory;
  /** The same runtime read the observation routes serve. */
  dashboard: () => Promise<Dashboard>;
  now?: () => Date;
}

const isUp = ({ outcome }: { outcome: string }): boolean => outcome === "started" || outcome === "already-running";

type LifecycleRows = Pick<
  RouteWorld<LocalContext>,
  | "POST /api/start"
  | "POST /api/restart"
  | "POST /api/stop-now"
  | "POST /api/resume-work"
  | "GET /api/loops/<loop>/checkout"
>;

/**
 * A client error is a refusal carrying its message; anything else propagates
 * to the server's own error mapping, so contract drift still surfaces as a 500.
 */
async function refusing<T>(answer: () => Promise<T>): Promise<T | RouteRefusal> {
  try {
    return await answer();
  } catch (error) {
    if (error instanceof ControlRouteError) {
      return { status: error.status, error: error.name, message: error.message };
    }
    throw error;
  }
}

export function lifecycleGroup(deps: LifecycleGroupDeps | undefined): LifecycleRows {
  if (deps === undefined) {
    return {
      "POST /api/start": NOT_SERVED,
      "POST /api/restart": NOT_SERVED,
      "POST /api/stop-now": NOT_SERVED,
      "POST /api/resume-work": NOT_SERVED,
      "GET /api/loops/<loop>/checkout": NOT_SERVED,
    };
  }
  const { interrupt } = deps;
  const depsFor = (target: ControlTarget): LifecycleDeps => ({
    ...deps.lifecycle(target),
    loop: target.loop,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  // Each row's type is the answer the page reads through `contracts.ts`, so the two stay in step.
  return {
    "POST /api/start": ({ context }) =>
      refusing(async () => {
        const command = parseStartRequest(await readBody(context.request));
        const begin = (target: ControlTarget): Promise<StartResult> => {
          const lifecycle = depsFor(target);
          return deps.gatedStart === undefined ? start(lifecycle, command) : deps.gatedStart(target, lifecycle);
        };
        return { body: await toEach(await targetsFor(deps.dashboard, command.loop), ({ supervisor }) => supervisor !== "alive", begin, isUp) };
      }),
    "POST /api/restart": ({ context }) =>
      refusing(async () => {
        const command = parseRestartRequest(await readBody(context.request));
        const targets = await targetsFor(deps.dashboard, command.loop);
        const restart = (target: ControlTarget): Promise<RestartResult> => restartToApply(depsFor(target), runOf(command, targets, target));
        return { body: await toEach(targets, () => true, restart, isUp) };
      }),
    "POST /api/stop-now":
      interrupt === undefined
        ? NOT_SERVED
        : ({ context }) =>
            refusing(async () => {
              const command = parseStopNowRequest(await readBody(context.request));
              const targets = await targetsFor(deps.dashboard, command.loop);
              const signal = (target: ControlTarget): Promise<StopNowResult> => {
                const signals: InterruptDeps = {
                  ...interrupt(target),
                  loop: target.loop,
                  ...(deps.now === undefined ? {} : { now: deps.now }),
                };
                return stopNow(signals, runOf(command, targets, target));
              };
              return { body: await toEach(targets, ({ supervisor }) => supervisor !== "dead", signal, ({ outcome }) => outcome === "interrupted") };
            }),
    "POST /api/resume-work": ({ context }) =>
      refusing(async () => {
        const command = parseResumeWorkRequest(await readBody(context.request));
        const resume = (target: ControlTarget): Promise<ResumeWorkResult> => resumeWork(depsFor(target), command);
        return { body: await toEach(await targetsFor(deps.dashboard, command.loop), ({ supervisor }) => supervisor !== "alive", resume, isUp) };
      }),
    // The dispatcher decoded the loop segment; a malformed escape never reaches here.
    "GET /api/loops/<loop>/checkout": ({ loop }) =>
      refusing(async () => {
        const target = await targetFor(deps.dashboard, loop);
        return { body: { loop: target.loop, checkout: await readCheckout(depsFor(target)) } };
      }),
  };
}
