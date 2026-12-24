/**
 * The demo's loop controls and the writes beside them (#311): `/api/control`,
 * `/api/start`, `/api/restart`, `/api/stop-now` and `/api/resume-work` (#103),
 * Mark read (#105) and Start agent (#104). One handler per route-table row,
 * typed by that row (`RouteHandler<Id, DemoContext>`), as `world-reads.ts`'s
 * `DEMO_WORLD_READS`: a result that drifts from the live route's contract
 * fails to compile. Each writes through `DemoContext.log`, the router's
 * simulated store, and never holds the store itself.
 *
 * A control's body is judged by the live parser on its row; on
 * `legacy-portal` the command joins the operator's log and is answered from
 * the replay, anywhere else it is refused and recorded nowhere: only the bad
 * day is built to be operated on.
 *
 * It also holds the limits and helpers the router's other writes share (the
 * log caps, the crew refusals, a demo worktree, the read marks), since the
 * router imports this module and not the other way round.
 *
 * Browser-safe: no Node or Bun module, directly or through what it imports.
 * It imports `decisions.ts` for types only, since `decisions.ts` imports this
 * module.
 */
import {
  dispatchFieldProblem,
  invalid,
  parseAgentName,
  parseMarkRead,
  readBody,
  type DispatchRequest,
  type RestartRequest,
  type StopNowRequest,
} from "../command-requests";
import {
  INTERRUPT_CHECKS,
  type ControlOutcome,
  type ControlResult,
  type MarkReadResult,
  type RestartResult,
  type ResumeWorkResult,
  type StartOutcome,
  type StartResult,
  type StopNowOutcome,
  type StopNowResult,
} from "../contracts";
import type { RecordedStop } from "../control-adapter";
import type { RouteAnswer, RouteRefusal, RouteRequest, RouteRow } from "../route-table";
import { answerOf, BAD_DAY_ID, replayBadDay, type DemoAction, type DemoCommand } from "./bad-day";
import type { DemoContext, DemoHandlers, DemoLog } from "./decisions";
import { pendingAgentsOf, rosterEditable, type DemoEdit, type DemoProjectFacts } from "./world";
import { checkoutOf, DEMO_HOME, worktreeOf } from "./world-reads";

/**
 * The most commands a world takes: every read replays them all, so the log
 * bounds the work a poll does as the age cap bounds the time. Past it a
 * command is refused rather than the oldest dropped, since dropping one would
 * replay a different day (a release undone, a stop never sent).
 */
export const DEMO_MAX_COMMANDS = 500;

/** The most edits a world takes, for the same reason as `DEMO_MAX_COMMANDS`: every read replays them. */
export const DEMO_MAX_EDITS = 500;

/** Why a control on any project but the bad day is refused. */
export const CONTROLS_ELSEWHERE = "In the demo, loop controls act on legacy-portal: open it from the project rail.";
/** Why a command past `DEMO_MAX_COMMANDS` is refused. */
const LOG_FULL = "This demo world has taken all the commands it keeps: use Reset demo to start a fresh day.";
/** Why an edit past `DEMO_MAX_EDITS` is refused. */
export const EDITS_FULL = "This demo world has taken all the changes it keeps: use Reset demo to start a fresh day.";
/** Why Add agent and Delete agent are refused on `tiny-cli` and `legacy-portal`: their days are scripted around their crews. */
export const CREW_FIXED = "This demo project's crew is fixed; try acme-shop, storefront, pocket or ledger-api.";
export const SET_UP_FIRST = "Set the project up first.";

/** The worktree a crew loop runs in, as `crew.ts` names it. */
export const demoWorktree = (project: string, loop: string): string => `${DEMO_HOME}/worktrees/${project}/${loop}-loop`;

/** The supervisor pid every demo start and Stop now names: there is no process behind it. */
export const DEMO_PID = 4242;
const INTERRUPT_DETAIL: Record<(typeof INTERRUPT_CHECKS)[number], string> = {
  "pid-file": "supervisor.pid names the loop's supervisor",
  alive: "the pid is running",
  "ralph.sh": "the pid is ralph.sh",
  cwd: "it runs in the loop's worktree",
  group: "it leads its own process group",
};

/**
 * Each loop's read mark (#105) in one project: the furthest `through`, in
 * simulated ms. The furthest, not the newest, because the live `markRead`
 * keeps a standing mark a mark with an earlier `through` would move back.
 */
export function readMarksOf(edits: readonly DemoEdit[], project: string): Map<string, number> {
  const marks = new Map<string, number>();
  for (const edit of edits) {
    if (edit.kind !== "mark-read" || edit.project !== project) continue;
    marks.set(edit.loop, Math.max(marks.get(edit.loop) ?? -Infinity, edit.through));
  }
  return marks;
}

/**
 * A simulated instant as the ISO a read at `nowMs` stamps it, rounded UP to
 * the ms: the page sent a stamp `Date` had already truncated, so rounding
 * down could leave the very alert it marked unread on the next read.
 */
export const markStampOf = (elapsed: number, nowMs: number, simMs: number): string => new Date(Math.ceil(nowMs - (elapsed - simMs))).toISOString();

/** The loop's recorded stop, null when it has none or no readable record. */
function recordedStopOf(facts: DemoProjectFacts, loop: string): RecordedStop | null {
  const read = facts.controls[loop];
  return read?.kind === "record" ? read.record.stop : null;
}

function runOf(facts: DemoProjectFacts, loop: string): string | null {
  const read = facts.controls[loop];
  return read?.kind === "record" ? read.record.ralphRun : null;
}

/** Each lifecycle control's route result, by the command kind its row names. */
interface CommandResults {
  control: ControlResult;
  start: StartResult;
  restart: RestartResult;
  "stop-now": StopNowResult;
  "resume-work": ResumeWorkResult;
}

type CommandKind = keyof CommandResults;

/** A command as a route's body names it, before it is stamped with a key and a time. */
type IssuedCommand = Omit<DemoCommand, "at" | "key"> & { id: string | null; run: string | null; reconfirm: boolean };

/** The parsed body of a control route as the engine's command: each lifecycle route is an action of its own. */
function issuedOf(kind: CommandKind, parsed: unknown): IssuedCommand {
  const none = { issue: null, scope: null, phase: null, why: null, stopKind: null, id: null, run: null, reconfirm: false };
  switch (kind) {
    case "control": {
      const request = parsed as DispatchRequest;
      // The checks live dispatch makes before anything is sent: a body it refuses is a 400 here too.
      const problem = dispatchFieldProblem(request);
      if (problem !== null) throw invalid(problem);
      return {
        loop: request.loop,
        action: request.action,
        id: request.id ?? null,
        issue: request.issue ?? null,
        scope: request.scope ?? null,
        phase: request.phase ?? null,
        why: request.why ?? null,
        stopKind: request.stopKind ?? null,
        run: request.run ?? null,
        reconfirm: request.reconfirm === true,
      };
    }
    case "restart": {
      const request = parsed as RestartRequest;
      return { ...none, loop: request.loop, action: "restart", id: request.id ?? null, why: request.why ?? null, run: request.run ?? null, reconfirm: request.reconfirm === true };
    }
    case "stop-now": {
      const request = parsed as StopNowRequest;
      return { ...none, loop: request.loop, action: "stop-now", id: request.id ?? null, why: request.why ?? null, run: request.run ?? null, reconfirm: request.reconfirm === true };
    }
    default:
      // start and resume-work: a loop name and nothing else.
      return { ...none, loop: (parsed as { loop: string }).loop, action: kind as DemoAction };
  }
}

/** What a command came to, in the engine's words. */
interface Settled {
  key: string;
  outcome: string;
  why: string;
  recorded: boolean;
}

/** What every route's result reads off the facts after a command. */
interface ResultRead {
  issued: IssuedCommand;
  settled: Settled;
  facts: DemoProjectFacts;
  loop: string;
  at: string;
  worktree: string;
  run: string | null;
  recorded: RecordedStop | null;
  started: boolean;
}

/** Each route's own result for a settled command. */
const RESULTS: { readonly [K in CommandKind]: (read: ResultRead) => CommandResults[K] } = {
  control: ({ issued, settled, loop, at, run, recorded }) => ({
    loop,
    action: issued.action as ControlResult["action"],
    key: settled.key,
    run,
    issue: issued.issue,
    outcome: settled.outcome as ControlOutcome,
    recorded: settled.recorded,
    why: settled.why,
    at,
    // Only the stop this command recorded: a refused stop or deny must not carry an older one.
    stop:
      (issued.action === "stop" || issued.action === "deny") && recorded !== null && recorded.key === settled.key
        ? { kind: recorded.kind, confirmation: recorded.confirmation }
        : null,
  }),
  start: ({ settled, loop, at, worktree, started }) => ({
    loop,
    action: "start",
    worktree,
    outcome: settled.outcome as StartOutcome | "refused",
    pid: started ? DEMO_PID : null,
    why: settled.why,
    at,
  }),
  "resume-work": ({ settled, facts, loop, at, worktree, started }) => ({
    loop,
    action: "resume-work",
    worktree,
    outcome: settled.outcome as StartOutcome | "refused",
    pid: started ? DEMO_PID : null,
    why: settled.why,
    at,
    checkout: checkoutOf(facts, loop),
  }),
  restart: ({ settled, facts, loop, at, worktree, run, recorded, started }) => {
    // As live restartToApply: a stop still on its way halts the restart
    // `stop-pending`, carrying that stop; the start follows once it lands.
    const pending = settled.outcome === "stop-pending";
    const stop: ControlResult | null =
      pending && recorded !== null && recorded.key === settled.key
        ? {
            loop,
            action: "stop",
            key: settled.key,
            run,
            issue: null,
            outcome: "applied",
            recorded: false,
            why: settled.why,
            at,
            stop: { kind: recorded.kind, confirmation: recorded.confirmation },
          }
        : null;
    return {
      loop,
      action: "restart-to-apply",
      key: settled.key,
      worktree,
      outcome: started ? "started" : "halted",
      halt: pending ? "stop-pending" : started ? null : "stop-refused",
      why: settled.why,
      at,
      stop,
      confirmation: stop === null ? null : (stop.stop?.confirmation ?? null),
      start: started ? { outcome: "started", pid: DEMO_PID, why: settled.why } : null,
      checkout: checkoutOf(facts, loop),
    };
  },
  "stop-now": ({ settled, loop, at, worktree, run, recorded }) => {
    const interrupted = settled.outcome === "interrupted";
    return {
      loop,
      action: "stop-now",
      key: settled.key,
      worktree,
      run,
      outcome: settled.outcome as StopNowOutcome,
      why: settled.why,
      at,
      target: { pidFile: ".ralph/logs/supervisor.pid", pid: DEMO_PID, group: DEMO_PID },
      checks: interrupted ? INTERRUPT_CHECKS.map((check) => ({ check, ok: true, detail: INTERRUPT_DETAIL[check] })) : [],
      signals: interrupted ? ["SIGTERM"] : [],
      recorded: settled.recorded,
      stop: interrupted ? { kind: "interrupted", confirmation: "confirmed", iteration: recorded?.iteration ?? null, issue: recorded?.issue ?? null } : null,
      audit: ".ralph/logs/stop-now.jsonl",
    };
  },
};

/** The route's own result for a settled command, read off the facts after it. */
function resultOf<K extends CommandKind>(kind: K, issued: IssuedCommand, settled: Settled, facts: DemoProjectFacts, nowMs: number): CommandResults[K] {
  const { loop } = issued;
  return RESULTS[kind]({
    issued,
    settled,
    facts,
    loop,
    at: new Date(nowMs).toISOString(),
    worktree: worktreeOf(facts, loop),
    // A refused stale run is answered under the run the request named, as live dispatch does.
    run: settled.outcome === "needs-reconfirmation" ? issued.run : runOf(facts, loop),
    recorded: recordedStopOf(facts, loop),
    started: settled.outcome === "started",
  });
}

/** A key no stored command holds: `demo-<origin>-<n>`, n counting the log. */
function freshKey(log: DemoLog): string {
  const commands = log.commands();
  const origin = log.origin();
  const taken = new Set(commands.map((command) => command.key));
  let n = commands.length;
  while (taken.has(`demo-${origin}-${n}`)) n += 1;
  return `demo-${origin}-${n}`;
}

/** The body parser a command row carries; every row these handlers answer is one. */
function parserOf(row: RouteRow): (body: unknown) => unknown {
  if (row.kind !== "command") throw new Error(`${row.method} ${row.path} is not a command row`);
  return row.parse;
}

/**
 * One control route. The body is judged by the live parser; on the bad day
 * the command joins the log at this instant and is answered from the replay,
 * anywhere else it is refused and nothing is kept.
 */
const commandWrite =
  <K extends CommandKind>(kind: K) =>
  async ({ row, context }: RouteRequest<DemoContext>): Promise<RouteAnswer<CommandResults[K]> | RouteRefusal> => {
    const { log, nowMs } = context;
    const facts = context.project();
    // A body the parser refuses throws its `ControlRouteError`, which the router answers as `{ error, message }`.
    const issued = issuedOf(kind, parserOf(row)(await readBody(context.request)));
    if (!facts.snapshot.roster.some((entry) => entry.name === issued.loop)) return { status: 404, error: `no loop '${issued.loop}'` };
    // Reading the body yielded, and another tab may have saved meanwhile: read
    // the store again, so the read, the key and the append below run as one
    // synchronous step and never write over that tab's command.
    log.reload(nowMs);
    const key = issued.id ?? freshKey(log);
    if (facts.project.id !== BAD_DAY_ID) {
      return { body: resultOf(kind, issued, { key, outcome: "refused", why: CONTROLS_ELSEWHERE, recorded: false }, facts, nowMs) };
    }
    // A re-sent key is a replay, as live dispatch answers it: the first answer
    // stands, nothing is applied twice, and the log does not grow.
    if (log.commands().some((command) => command.key === key)) {
      const first = answerOf(replayBadDay(log.seed(), log.simAt(nowMs), log.commands()), key);
      const why = first === null ? "already sent; not applied yet" : first.why;
      const outcome = kind === "control" ? "replayed" : (first?.outcome ?? "refused");
      return { body: resultOf(kind, issued, { key, outcome, why, recorded: true }, facts, nowMs) };
    }
    // As live dispatch: a command naming a run the loop no longer holds is
    // refused, never redirected, and nothing is sent or logged.
    const observed = runOf(facts, issued.loop);
    if (issued.run !== null && observed !== null && issued.run !== observed && !issued.reconfirm) {
      const why = `issued against run ${issued.run}, which ${observed} replaced — re-issue it against ${observed}, or send it again with "reconfirm": true`;
      return { body: resultOf(kind, issued, { key, outcome: "needs-reconfirmation", why, recorded: false }, facts, nowMs) };
    }
    if (log.commands().length >= DEMO_MAX_COMMANDS) {
      return { body: resultOf(kind, issued, { key, outcome: "refused", why: LOG_FULL, recorded: false }, facts, nowMs) };
    }
    // Never before the newest command, so the log stays in the order it was issued.
    const at = Math.max(log.simAt(nowMs), log.commands().at(-1)?.at ?? 0);
    const { loop, action, issue, scope, phase, why, stopKind } = issued;
    const command: DemoCommand = { at, loop, action, key, issue, scope, phase, why, stopKind };
    log.appendCommand(command);
    const answer = answerOf(replayBadDay(log.seed(), at, log.commands()), key);
    const after = log.factsIn(log.worldAt(at), BAD_DAY_ID, nowMs)!;
    const settled: Settled =
      answer === null ? { key, outcome: "refused", why: "the demo could not apply the command", recorded: false } : { key, outcome: answer.outcome, why: answer.why, recorded: answer.recorded };
    return { body: resultOf(kind, issued, settled, after, nowMs) };
  };

/** The loop controls, Mark read and Start agent, each typed by its row. */
export const DEMO_CONTROL_WRITES = {
  "POST /api/control": commandWrite("control"),
  "POST /api/start": commandWrite("start"),
  "POST /api/restart": commandWrite("restart"),
  "POST /api/stop-now": commandWrite("stop-now"),
  "POST /api/resume-work": commandWrite("resume-work"),

  /**
   * `POST /api/notifications/read` (#105): the body judged by the live parser,
   * the loop looked up on the roster as the live `targetFor` does, then the
   * mark kept as an edit, so it survives a reload and Reset clears it. As the
   * live `markRead`, a mark at or behind the standing one keeps the standing
   * one and records nothing new.
   */
  "POST /api/notifications/read": async ({ context }) => {
    const { log, nowMs } = context;
    const facts = context.project();
    const { loop, through } = parseMarkRead(await readBody(context.request));
    if (!facts.snapshot.roster.some((entry) => entry.name === loop)) {
      return { status: 404, error: "UnknownLoop", message: `no loop '${loop}' in the roster` };
    }
    log.reload(nowMs);
    const id = facts.project.id;
    const elapsed = log.alertSimAt(facts, nowMs);
    // Back onto the clock the alerts age on, the inverse of the stamp the page read the alert at.
    // Inverted at the click, not at the page's last read, which the demo cannot
    // know: at speed N the mark lands (N-1)x the click's delay past the alert
    // the page sent, so an alert raised in that gap may read as read. Known,
    // and small at the feed's poll interval.
    // Paused (#100), every read stamps the same alert later by the real time
    // since the pause, so the stamp alone cannot say when the page read it:
    // anywhere from the pause to this click. Subtracting the click's whole
    // delay puts the mark at or before the alert it names; mapping back from
    // the pause puts it at or after, over newer alerts too. No alert arrives
    // while paused, so the alert named is the loop's first at or after the
    // earlier bound, and the mark lands on it exactly. Alerts of `fixedAges`
    // (#1077) are the same case, standing since the world began.
    const throughMs = Date.parse(through);
    // The read the page took the stamp from settles it exactly (`servedMark`);
    // the bounds above are for a stamp this router did not serve.
    const simThrough =
      log.servedMark(facts, loop, nowMs, throughMs) ?? (log.alertsStandStill(facts, nowMs) ? log.pausedMark(facts, loop, elapsed, nowMs, throughMs) : elapsed - (nowMs - throughMs));
    const edits = log.edits();
    const standing = readMarksOf(edits, id).get(loop);
    if (standing !== undefined && standing >= simThrough) {
      return { body: { loop, readThrough: markStampOf(elapsed, nowMs, standing), recorded: true, why: null } satisfies MarkReadResult };
    }
    // Only the furthest mark is ever read (`readMarksOf`), so a loop keeps one
    // entry, moved forward in its slot: the feed's Mark read sends one request
    // per loop, and appending each would fill the log every other write shares.
    // In its slot, not re-appended, so the log stays in time order and an
    // add-agent edit keeps the index its roster PR is numbered from.
    const slot = edits.findIndex((edit) => edit.kind === "mark-read" && edit.project === id && edit.loop === loop);
    if (slot >= 0) {
      log.replaceEdit(slot, { kind: "mark-read", at: edits[slot]!.at, project: id, loop, through: simThrough });
      return { body: { loop, readThrough: through, recorded: true, why: null } satisfies MarkReadResult };
    }
    if (edits.length >= DEMO_MAX_EDITS) return { body: { loop, readThrough: through, recorded: false, why: EDITS_FULL } satisfies MarkReadResult };
    log.appendEdit({ kind: "mark-read", at: log.editAt(nowMs), project: id, loop, through: simThrough });
    return { body: { loop, readThrough: through, recorded: true, why: null } satisfies MarkReadResult };
  },

  /**
   * `POST /api/agents/start`: a pending agent joins the roster at this
   * instant, from when it claims work; one already on it is `already-running`.
   */
  "POST /api/agents/start": async ({ context }) => {
    const { log, nowMs } = context;
    const id = context.project().project.id;
    const { name } = parseAgentName(await readBody(context.request));
    log.reload(nowMs);
    const at = log.editAt(nowMs);
    const world = log.worldAt(at);
    const facts = log.factsIn(world, id, nowMs);
    if (facts === undefined) return { status: 404, error: "UnknownProject", message: `no project '${id}' in the demo` };
    const answer = (outcome: StartResult["outcome"], why: string, pid: number | null = null) => ({
      body: {
        loop: name,
        action: "start",
        worktree: worktreeOf(facts, name) || demoWorktree(id, name),
        outcome,
        pid,
        why,
        at: new Date(nowMs).toISOString(),
      } satisfies StartResult,
    });
    if (facts.setup.status !== "ready") return answer("refused", SET_UP_FIRST);
    if (!rosterEditable(world, id)) return answer("refused", CREW_FIXED);
    if (facts.snapshot.roster.some((entry) => entry.name === name)) return answer("already-running", `${name} is already on ${id}'s roster and running`);
    if (!pendingAgentsOf(world, id).includes(name)) return answer("refused", `no new agent '${name}' in ${id}: add it first`);
    if (log.edits().length >= DEMO_MAX_EDITS) return answer("refused", EDITS_FULL);
    log.appendEdit({ kind: "start-agent", at, project: id, name });
    return answer("started", `${name} is on ${id}'s roster and starts claiming work`, DEMO_PID);
  },
} satisfies DemoHandlers;
