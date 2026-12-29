/**
 * The operator's write path over HTTP (#356): a registry handler over the
 * dispatch layer. The dispatcher owns the path, the method and the 405; this
 * row parses and validates one command, resolves the addressed loop to its
 * checkout (or to one in each repository of its project, for a command about
 * the agent itself), calls `dispatch`, and answers the structured result, or a
 * refusal as `{ error, message }`. The recorded state the page shows next to
 * it — hold, stop, recorded outcomes, deferrals — is the read-only control
 * view at `GET /api/loops/:name/control` (`control-view.ts`), read back from
 * the loop's own record rather than inferred from a successful send.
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
 * process. Without controls configured the row is not served.
 *
 * It is also the home of `targetFor`, `ControlTarget` and `ControlsFactory`:
 * the lifecycle, doctor, chat and records routes resolve a loop through them,
 * so an unknown loop is the same refusal on every one.
 */
import { ControlRouteError, parseControlRequest, readBody } from "./command-requests";
import type { ControlCommand, ControlResult, Dashboard, Liveness } from "./contracts";
import type { ControlAdapter } from "./control-adapter";
import { joinAnswers } from "./crew-view";
import { DispatchRequestError, dispatch } from "./dispatch";
import type { LocalContext } from "./local-world";
import { NOT_SERVED, type RouteWorld } from "./route-table";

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

/** One of an agent's supervisors, in the repository `repo` of its project. */
export interface RepoTarget extends ControlTarget {
  repo: string;
  /** The run on its record: a command that names the run the operator saw names each supervisor's own. */
  run: string | null;
}

/** An agent as a command finds it: the supervisor its row reads, and all of them when its project has several repositories (#927). */
export interface AgentTargets {
  shown: ControlTarget;
  /** Null in a project of one repository: the command goes to `shown`, as it always did. */
  supervisors: RepoTarget[] | null;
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
export const targetFor = async (dashboard: () => Promise<Dashboard>, loop: string): Promise<ControlTarget> => (await targetsFor(dashboard, loop)).shown;

/** The same, with its supervisors in the project's other repositories. */
export async function targetsFor(dashboard: () => Promise<Dashboard>, loop: string): Promise<AgentTargets> {
  const panel = (await dashboard()).loops.find((entry) => entry.loop === loop);
  if (panel === undefined) {
    throw new ControlRouteError(404, "UnknownLoop", `no loop '${loop}' in the roster`);
  }
  if (!panel.present || panel.worktree === null) {
    throw new ControlRouteError(409, "LoopNotAddressable", `loop '${loop}' has no checkout to address`);
  }
  const supervisors = panel.supervisors?.flatMap(({ repo, worktree, supervisor, run }): RepoTarget[] =>
    worktree === null || supervisor === "none" ? [] : [{ loop: panel.loop, repo, worktree, supervisor, run }],
  );
  return { shown: { loop: panel.loop, worktree: panel.worktree, supervisor: panel.supervisor }, supervisors: supervisors ?? null };
}

/**
 * Send one command to every supervisor of the agent that `wants` picks, at
 * once, and answer for all of them. One that refuses, or fails, stops none of
 * the others. When none is picked it goes to the one the row reads, whose own
 * answer says why there was nothing to do.
 */
export async function toEach<Result extends { outcome: string; why: string }>(
  { shown, supervisors }: AgentTargets,
  wants: (target: RepoTarget) => boolean,
  send: (target: ControlTarget & { run?: string | null }) => Promise<Result>,
  done: (result: Result) => boolean,
): Promise<Result> {
  if (supervisors === null) return send(shown);
  const picked = supervisors.filter(wants);
  if (picked.length === 0) return send(shown);
  const settled = await Promise.allSettled(picked.map((target) => send(target)));
  const answers = settled.flatMap((answer, at) => (answer.status === "fulfilled" ? [{ repo: picked[at]!.repo, result: answer.value, ok: done(answer.value) }] : []));
  // Nothing was answered at all: the server's own error mapping says so, as for one supervisor.
  const lost = settled.flatMap((answer, at) => (answer.status === "rejected" ? [{ repo: picked[at]!.repo, reason: answer.reason as unknown }] : []));
  if (answers.length === 0) throw lost[0]!.reason;
  const failed = lost.map(({ repo, reason }) => ({ repo, ok: false, result: { ...answers[0]!.result, outcome: "failed", why: reason instanceof Error ? reason.message : String(reason) } }));
  return joinAnswers([...answers, ...failed]);
}

/** The commands about the agent rather than about one ticket or one question: each of its supervisors gets them. */
const FOR_EVERY_SUPERVISOR: readonly ControlCommand[] = ["pause", "resume", "stop", "arm-gate", "disarm-gate"];

/**
 * The command as `target` is to get it. The page names the run its row shows;
 * a sibling is told its own, which is the same protection: a run that was
 * replaced since the page read it is not stopped in its place.
 */
export const runOf = <Command extends { run?: string | null }>(command: Command, { shown }: AgentTargets, target: ControlTarget & { run?: string | null }): Command =>
  command.run == null || target.worktree === shown.worktree || target.run === undefined ? command : { ...command, run: target.run };

type ControlRows = Pick<RouteWorld<LocalContext>, "POST /api/control">;

/**
 * Client errors are refusals here; anything else propagates to the server's
 * own error mapping, so contract drift still surfaces as a 500.
 */
export function controlGroup(deps: ControlGroupDeps | undefined): ControlRows {
  if (deps === undefined) return { "POST /api/control": NOT_SERVED };
  return {
    // The row's type is `ControlResult`, the answer the page reads through `contracts.ts`, so the two stay in step.
    "POST /api/control": async ({ context }) => {
      try {
        const command = parseControlRequest(await readBody(context.request));
        const targets = await targetsFor(deps.dashboard, command.loop);
        const send = (target: ControlTarget & { run?: string | null }) =>
          dispatch(
            {
              ...deps.controls(target),
              loop: target.loop,
              supervisor: target.supervisor,
              ...(deps.now === undefined ? {} : { now: deps.now }),
            },
            runOf(command, targets, target),
          );
        if (!FOR_EVERY_SUPERVISOR.includes(command.action)) return { body: await send(targets.shown) };
        // Nothing reads the inbox of one that is not running, and its next start would obey what it finds there.
        return { body: await toEach<ControlResult>(targets, ({ supervisor }) => supervisor !== "dead", send, ({ outcome }) => outcome === "applied" || outcome === "replayed" || outcome === "deferred") };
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
