/**
 * The gate runner — the blocking wait every intake gate repeats (#315).
 *
 * A gate asks one question ("is there work for this role?") and the
 * supervisor waits on the answer for hours. The wait around that question was
 * copied into every gate: poll, print a waiting line, hand back for a secret
 * re-read on schedule, sleep in slices that watch the control inbox and the
 * supervisor, and stop when either calls. This module owns that wait once. A
 * gate gives it a name (its line prefix), a default poll interval (its role
 * descriptor's `pollSeconds`) and a poll, which it calls with the run's
 * context (`PollContext`); the runner does the rest: it prints every gate's
 * lines, character for character, for the operator (and for supervisors from
 * before #325, which matched them), and, given `RALPH_GATE_OUTCOME_FILE`,
 * writes the same outcome as fields (#316), which is all `ralph.sh` reads.
 *
 * The wait's helpers live here too, and every module takes them from here:
 * no gate re-exports them (#326). This file must not import from `frontier/`:
 * that would be a cycle.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";

import { loopTurn, type Place, type TurnDesk } from "../claims/loop-turn";
import { hasPendingControl } from "./control-inbox";
import { blindLimitSeconds, blindStorePath, notePollInFile, UNNAMED_SOURCE, type Alert, type Poll, type Unread } from "./gate-blind";
import { projectRosterEntries } from "../models/roster";
import { membershipOf } from "../projects/project-file";
import { roleDescriptor } from "../roles/roles";
import { harnessPath } from "./paths";
import { projectProblem } from "./project-config";
import { originProblem } from "./push-fence";

/** `4500` → `1h15m`. Short enough to sit at the end of a status line. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * The supervisor this gate serves. `ralph.sh` exports its own pid as
 * `RALPH_SUPERVISOR_PID` before it starts a gate; a gate run by hand has no
 * such variable and serves the shell that started it.
 */
export function supervisorPidFrom(env: Record<string, string | undefined>, ppid: number): number {
  // Trimmed because `ci-doctor/case-lease.ts`'s `supervisorPid` delegates here
  // and has always tolerated a padded value; the two must not disagree about
  // which pid a doctor leases a case to and which one its gate watches.
  const raw = env.RALPH_SUPERVISOR_PID?.trim();
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : ppid;
}

/**
 * The supervisor is gone. The gate blocks for hours by design, so a `kill` of
 * a backgrounded `ralph.sh` would otherwise leave it polling the GitHub API
 * forever with nobody to serve. Checked rather than trapped because no trap
 * survives `kill -9` of the parent.
 *
 * Asked of the pid, not of the gate's parent: `ralph.sh` runs the gate as a
 * function inside a pipeline whose body is a `( … exec bun … )` subshell, so
 * the gate's parent is an intermediate bash that outlives the supervisor and
 * `process.ppid` never changes. Signal 0 delivers nothing and answers whether
 * the pid exists; `EPERM` is alive under another user, which is still alive.
 */
export function supervisorGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "EPERM";
  }
}

const sleep = (seconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * What a gate prints when it hands back so the supervisor can re-read the
 * secrets it could not read at startup (#759). The line is for the operator
 * (and for supervisors from before #325, which matched it anchored as
 * `^[A-Za-z0-9_.-]+: secret re-read due`); `ralph.sh` reads the hand-back
 * from the outcome file.
 */
export const SECRET_REREAD_PHRASE = "secret re-read due — handing back to the supervisor";

/**
 * The hand-back line. It carries the wait this poll chose (a jittered interval,
 * or a longer one when GitHub throttled the read) as `poll again in <n>s`, so
 * the supervisor sleeps what is left of THAT wait rather than its own default
 * interval, and a throttled gate is not asked again early.
 */
export const secretRereadLine = (prefix: string, waitSeconds?: number, poll?: number): string =>
  `${prefix}: ${SECRET_REREAD_PHRASE}`
  + (waitSeconds === undefined ? "" : ` — poll again in ${Math.max(0, Math.round(waitSeconds))}s`)
  // The poll it handed back after: one gate run can make several polls
  // between hand-backs (see `secretRereadPoll`), so the supervisor resumes the
  // count from this rather than counting hand-backs.
  + (poll === undefined ? "" : ` — after poll ${poll}`);

/**
 * Whether a no-work poll should hand back for a secret re-read (#759). A gate
 * blocks for hours, and the supervisor reads secrets only between gate runs:
 * boots where the keyring was still locked left loops polling all night
 * without a token. `RALPH_SECRET_REREAD=1` is required as well as an unread
 * secret because a gate runs fresh from `$RALPH_HOME` on every ask while
 * `ralph.sh` is parsed once: after a deploy without a restart, an old
 * supervisor already exports the unread names but would read this
 * hand-back's exit 0 as work and spawn an empty iteration.
 *
 * Only a secret the GATE uses counts (`RALPH_ROLE_SECRETS_GATE`, exported by
 * role-behaviour.ts): an iteration-only one, like the coder's Buildkite read
 * token, is re-read by the supervisor before each iteration, so its gate need
 * not restart for it.
 *
 * And not every poll: each hand-back restarts the gate and drops what it
 * caches in process — ci-doctor's three GitHub reads go cold against a
 * 12/hour budget, pr-medic re-lists its PRs, the clerk forgets its transient
 * backoff — so a long outage must not cost that on every poll; the spec asks
 * the re-read to back off. `poll` is the resumed count (`gateResume`), so the
 * schedule runs across hand-backs: polls 1, 2, 4, 8, then every 12th.
 */
export function secretRereadDue(env: NodeJS.ProcessEnv, poll: number): boolean {
  if (env.RALPH_SECRET_REREAD !== "1") return false;
  const gate = new Set((env.RALPH_ROLE_SECRETS_GATE ?? "").split(/\s+/).filter((name) => name !== ""));
  const unread = (env.RALPH_ROLE_SECRETS_UNREAD ?? "").split(/\s+/).filter((name) => name !== "");
  if (!unread.some((name) => gate.has(name))) return false;
  return secretRereadPoll(poll);
}

/**
 * The back-off schedule of `secretRereadDue`: polls 1, 2, 4, 8, then every
 * 12th from 24 (24, 36, …) — the doubling's next step, held at a fixed gap
 * so an outage that ends at 3am is still seen within twelve polls.
 */
export function secretRereadPoll(poll: number): boolean {
  if (!Number.isInteger(poll) || poll < 1) return false;
  if (poll <= 8) return (poll & (poll - 1)) === 0;
  return poll >= 24 && poll % 12 === 0;
}

/**
 * Where a gate's wait resumes: each secret re-read hand-back restarts the
 * gate, so without this every waiting line would read `poll 1, idle 0s` all
 * night and the operator would lose the "tokenless for hours" signal. The
 * supervisor passes `RALPH_GATE_WAITING_SINCE` (epoch seconds) and
 * `RALPH_GATE_POLLS` (polls already made); missing or malformed is a fresh wait.
 */
export function gateResume(env: NodeJS.ProcessEnv, now: Date): { waitingSince: Date; firstPoll: number } {
  const since = env.RALPH_GATE_WAITING_SINCE;
  const polls = env.RALPH_GATE_POLLS;
  if (since === undefined || polls === undefined || !/^\d+$/.test(since) || !/^\d+$/.test(polls)) {
    return { waitingSince: now, firstPoll: 1 };
  }
  const sinceMs = Number(since) * 1000;
  // A clock that stepped back must not show a negative idle.
  const waitingSince = sinceMs > now.getTime() ? now : new Date(sinceMs);
  return { waitingSince, firstPoll: Number(polls) + 1 };
}

/**
 * Sleep out one poll interval in slices, stopping early when `interrupt` says
 * so. The gate blocks for as long as the frontier stays empty, and it used to
 * sleep through whole intervals without looking at the control inbox: a stop
 * sent to an idle loop waited for work that never came. Returns why it woke
 * early, or null once the interval has elapsed.
 */
export async function sleepInSlices<T>(
  seconds: number,
  sliceSeconds: number,
  interrupt: () => T | null,
  nap: (seconds: number) => Promise<void> = sleep,
): Promise<T | null> {
  let slept = 0;
  while (slept < seconds) {
    const step = Math.min(sliceSeconds, seconds - slept);
    await nap(step);
    slept += step;
    const why = interrupt();
    if (why !== null) return why;
  }
  return null;
}

/** The supervisor's control poll interval, which is how often a wait looks at the inbox. */
export function controlSliceSeconds(raw: string | undefined): number {
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : 15;
}

/* --------------------------------------------------------------------------
 * The runner.
 * ----------------------------------------------------------------------- */

/**
 * Work described by fields (#316), for the supervisor to read from the
 * outcome file rather than parse out of the case text. Every field is
 * optional: a gate names only what it knows.
 */
export interface WorkFields {
  /** The frontier ticket number the supervisor checks claim races against. */
  ticket?: number;
  /** The gate already holds the ticket's claim. */
  claimed?: boolean;
  /** The pull request the supervisor's backoff watches. */
  watchPr?: number;
  /** The loop already holds this work (a usage drain may take it). */
  held?: boolean;
  /** Exported to the session only; the supervisor does not act on these. */
  intake?: Record<string, string>;
}

/**
 * What one poll answers: only what a gate on the runner needs today, so the
 * runner stays as small as its callers. Work, idle or broken; a control
 * hand-back the poll asks for itself (the clerk's gate sees a command its
 * own way, #322); and, for a role that holds a ticket (#771's hold record),
 * the two hand-backs that end a hold: its budget spent, or the hold released.
 *
 * `lines` (work, idle, control and broken): what else this poll has to say on
 * the supervisor log, printed in order right after the poll answers and
 * before anything else the poll prints (the waiting line, or the final line
 * `finishGate` prints: work, nothing, the hand-back, or a broken reason).
 * The gate decides whether a line is worth printing (the ci-doctor drops a
 * repeated retry line, say); the runner prints whatever it is given (#320).
 */
export type PollAnswer =
  | { kind: "work"; case: string; fields?: WorkFields; lines?: string[] }
  // `waitSeconds`: this poll names its own wait (a throttled read, say).
  // `unread`: the poll could not read the source it asks (#634), which counts
  // towards the alert for a gate blind too long. "not-asked" is a poll that
  // made no read of it, so it says nothing either way (a spent read budget).
  // Absent: the source was read, and there was nothing to do.
  // `nothingBegun`: this loop has no work begun here, although new work was not
  // looked for (#1003), so a loop turn (#920) need not be kept.
  | { kind: "idle"; reason: string; waitSeconds?: number; lines?: string[]; unread?: Unread | "not-asked"; nothingBegun?: true }
  | { kind: "broken"; reason: string; lines?: string[] }
  // Ends the run on the `control` outcome, as a command seen during the
  // sleep does, so the supervisor reads one hand-back whoever saw it. Answer it
  // in a blocking wait only: the supervisor's single ask reads exit 0 as work,
  // so a poll told `once` answers broken instead (the clerk's refusal does).
  | { kind: "control"; lines?: string[] }
  // `held`: the text between the dashes of the budget line, e.g.
  // `frontier ticket #42 held since 2026-12-08T10:00:00Z (3h)`.
  | { kind: "hold-budget"; held: string }
  | { kind: "hold-released"; reason: string };

/** What the runner tells each poll about the run it belongs to. */
export interface PollContext {
  /** A single ask (`--once`): no hold, no park sweep, a claim run that cannot answer falls back. */
  once: boolean;
  /** The poll number, resumed across hand-backs (`gateResume`); 1 on a single ask. */
  poll: number;
  /** The interval this run waits between polls (argv, else `defaultPollSeconds`). */
  intervalSeconds: number;
  /**
   * Take the loop turn (#920) for a new ticket at `place`, or with null for
   * work already begun: why this supervisor waits instead, or null to go on. A
   * poll that claims calls it before the claim, and answers idle with the
   * reason; for any other work answer the runner asks by itself. Absent, or
   * always null, in a project of one repository.
   */
  turn?: (place: Place | null) => string | null;
}

export interface GateDefinition {
  /** The line prefix, e.g. `reviewer-gate`, and the outcome file's `gate=`. */
  name: string;
  /** The role descriptor's `pollSeconds`, used when argv names no interval. */
  defaultPollSeconds: number;
  poll: (context: PollContext) => Promise<PollAnswer>;
}

/**
 * Every outside read the runner makes, injectable, so its suite runs the
 * hours-long wait in process with a fake clock instead of real sleeps.
 */
export interface GateWorld {
  now: () => Date;
  nap: (seconds: number) => Promise<void>;
  controlPending: () => boolean;
  supervisorGone: (pid: number) => boolean;
  env: NodeJS.ProcessEnv;
  ppid: number;
  /** stdout lines. */
  out: (line: string) => void;
  /** stderr lines. */
  err: (line: string) => void;
  /**
   * Put the outcome file in place. Optional so a world written before #316
   * still type-checks; absent means the real temp-and-rename write.
   */
  writeOutcome?: (path: string, text: string) => void;
  /** Note a poll in the host's record of blind gates; the alert it is owed, if any (#634). Absent: not recorded. */
  notePoll?: (poll: Poll) => Promise<Alert | null>;
  /** Send the operator that alert. */
  tellBlind?: (gate: string, alert: Alert) => void;
  /** Why the checkout cannot say which project it is (#916), or null. Absent: never asked. */
  projectProblem?: () => string | null;
  /** Why this loop's role does not work in this repository (#922), or null. Absent: never asked. */
  roleProblem?: () => string | null;
  /** Why it could push to another repository than its own (#919), or null. Absent: never asked. */
  originProblem?: () => string | null;
  /** The loop's turn among its project's repositories (#920). Absent: it has none to wait for. */
  turn?: (options: { waitSeconds: number; once: boolean }) => TurnDesk;
}

/**
 * Why a loop does not work in the checkout at `root`: its role is for the
 * project's home repository, and this is another one (#922). Null anywhere
 * else, and in a project of one repository. Its role is read off the roster, as
 * the rest of the gate reads it. Never throws: a roster that cannot be read is
 * another check's to report.
 */
export function homeOnlyProblem(root: string, env: Record<string, string | undefined>): string | null {
  const membership = membershipOf(root, env);
  if (membership.kind !== "member" || membership.isHome) return null;
  try {
    const loop = env.RALPH_LOOP_NAME?.trim() || "ralph";
    const role = projectRosterEntries(root).find((entry) => entry.name === loop)?.role;
    if (role === undefined || !roleDescriptor(role).homeOnly) return null;
    return `a ${role} works on the backlog of the whole project, so it runs only in its home repository, ${membership.project.home}; this is ${membership.repo.key}`;
  } catch {
    return null;
  }
}

/** The world a gate run by `ralph.sh` lives in. */
export function realWorld(root: string): GateWorld {
  return {
    now: () => new Date(),
    nap: sleep,
    controlPending: () => hasPendingControl(root),
    supervisorGone,
    env: process.env,
    ppid: process.ppid,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    writeOutcome: writeOutcomeFile,
    notePoll: (poll) => notePollInFile(blindStorePath(process.env), poll),
    tellBlind: pushBlindAlert,
    projectProblem: () => projectProblem(root),
    roleProblem: () => homeOnlyProblem(root, process.env),
    originProblem: () => originProblem(root),
    turn: ({ waitSeconds, once }) => loopTurn({
      root,
      loop: process.env.RALPH_LOOP_NAME?.trim() || "ralph",
      pid: supervisorPidFrom(process.env, process.ppid),
      waitSeconds,
      once,
      say: (line) => console.log(line),
    }),
  };
}

/** The alert's words: only fixed phrases, names and times, never the error's own text (#634). */
export function blindAlertText(gate: string, alert: Alert, limitSeconds: number): { occurrence: string; subject: string; body: string } {
  const since = new Date(alert.since).toISOString().replace(/\.\d+Z$/, "Z");
  const [loop, ...others] = alert.loops;
  return {
    // Hashed: the key can hold a project's id or a worktree's path, and an
    // occurrence is handed to the notify plugins as it is.
    occurrence: `gate-blind:${createHash("sha256").update(alert.key).digest("hex").slice(0, 12)}:${since}`,
    subject: `${loop} cannot read ${alert.source}`,
    body: `${gate} has not been able to read ${alert.source} since ${since}, over ${formatDuration(limitSeconds)}: ${alert.cause}. `
      + `The loop finds no work until it can; it keeps waiting and asking.`
      + (others.length === 0 ? "" : ` Blind for the same reason: ${others.join(", ")}.`)
      + ` This is the one alert for this source and cause on this host until it can be read again.`,
  };
}

/**
 * Through the harness's own notifier, like every alert the supervisor sends.
 * Not waited for: a push is slowest when the network is down, which is when
 * this one is sent, and the gate must go on watching its control inbox.
 */
function pushBlindAlert(gate: string, alert: Alert): void {
  const { occurrence, subject, body } = blindAlertText(gate, alert, blindLimitSeconds(process.env.RALPH_GATE_BLIND_ALERT_SECONDS));
  const push = spawn(
    process.execPath,
    [harnessPath("loop", "push-notification.ts"), "push", "--kind", "gate-blind", "--occurrence", occurrence,
      "--subject", subject, "--body", body, "--priority", "high"],
    { stdio: "ignore", detached: true },
  );
  // Unhandled, a spawn that fails would end the gate.
  push.on("error", () => {});
  push.unref();
}

/**
 * Write the whole file beside its destination, then rename it into place, so
 * the supervisor never reads half a file: a rename within one directory is
 * atomic. A failed write removes its temp file before it rethrows, so no
 * `.tmp-` file is left behind for the next run to trip on.
 */
export function writeOutcomeFile(path: string, text: string): void {
  const temp = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort: the write's own error is the one worth reporting.
    }
    throw error;
  }
}

export type GateOutcome =
  | { kind: "work"; case: string; fields?: WorkFields }
  /** Only from a single ask (`--once`): a blocking run waits instead. */
  | { kind: "nothing"; reason: string }
  | { kind: "broken"; reason: string }
  | { kind: "control" }
  | { kind: "orphaned"; pid: number }
  | { kind: "secret-reread"; waitSeconds: number; poll: number }
  /** `poll`: the runner's resumed count for the poll that answered. */
  | { kind: "hold-budget"; held: string; poll: number }
  | { kind: "hold-released"; reason: string; poll: number };

/** The poll interval from argv: a positive whole number, else the gate's default. */
export function pollSeconds(arg: string | undefined, fallback: number): number {
  if (arg !== undefined && /^\d+$/.test(arg) && Number(arg) >= 1) return Number(arg);
  return fallback;
}

/**
 * The poll interval, or an error naming what was wrong with it. Rejecting a
 * bad value matters more here than it looks: `sleep` on a non-number fails
 * every cycle, and a gate that failed every cycle would poll the GitHub API in
 * a tight loop for as long as the supervisor lived. `name` is the gate's line
 * prefix, so the message reads as the gate's own.
 */
export function parseInterval(raw: string | undefined, name = "gate"): number {
  if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new Error(`${name}: poll interval must be a whole number of seconds; received ${raw ?? "nothing"}`);
  }
  return Number(raw);
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The first non-empty line, so a multi-line error keeps the waiting line on one line. */
const firstLine = (text: string): string => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";

/**
 * The waiting line a blocking wait prints after each idle poll. Exported so
 * the coder's gate's `waitingLine`, which its suite pins, spells it through
 * the runner rather than a copy of its own.
 */
export function runnerWaitingLine(name: string, reason: string, state: { poll: number; waitingSince: Date; now: Date; waitSeconds: number }): string {
  const idle = Math.max(0, Math.round((state.now.getTime() - state.waitingSince.getTime()) / 1000));
  const at = state.now.toISOString().replace(/\.\d+Z$/, "Z");
  return `${name}: ${reason} at ${at} — waiting ${state.waitSeconds}s (poll ${state.poll}, idle ${formatDuration(idle)})`;
}

/** A hold hand-back as the outcome it ends the run on, stamped with the poll that answered. */
function holdOutcome(answer: PollAnswer & { kind: "hold-budget" | "hold-released" }, poll: number): GateOutcome {
  return answer.kind === "hold-budget"
    ? { kind: "hold-budget", held: answer.held, poll }
    : { kind: "hold-released", reason: answer.reason, poll };
}

/** Print a work, idle, control or broken answer's extra lines, in order. A poll that threw has none. */
function printLines(answer: PollAnswer, world: GateWorld): void {
  if (answer.kind === "hold-budget" || answer.kind === "hold-released") return;
  for (const line of answer.lines ?? []) world.out(line);
}

/** The outcome a work answer ends on: its lines are printed, not carried. */
const workOutcome = (answer: PollAnswer & { kind: "work" }): GateOutcome =>
  answer.fields === undefined
    ? { kind: "work", case: answer.case }
    : { kind: "work", case: answer.case, fields: answer.fields };

/** The outcome a control or broken answer ends on: like work, its lines are printed, not carried. */
const endOutcome = (answer: PollAnswer & { kind: "control" | "broken" }): GateOutcome =>
  answer.kind === "control" ? { kind: "control" } : { kind: "broken", reason: answer.reason };

/**
 * Note one poll of a blocking wait, and tell the operator when the gate has
 * been unable to read its source for too long (#634). Only for a gate a
 * supervisor runs: a hand-run one is somebody already looking. A record that
 * cannot be kept is one log line, never the end of the wait (house rule 1).
 */
async function watchBlindness(gate: string, answer: PollAnswer, waitSeconds: number, world: GateWorld): Promise<void> {
  const { RALPH_PROJECT: id, RALPH_LOOP_NAME: loop, RALPH_RUN_ID: run } = world.env;
  if (world.notePoll === undefined || !id || !loop || !run) return;
  // A control hand-back says nothing about the source.
  const unread = answer.kind === "idle" ? answer.unread ?? null : answer.kind === "control" ? "not-asked" : null;
  try {
    const alert = await world.notePoll({
      id, loop, project: world.env.RALPH_PROJECT_ID || id, unread, waitSeconds,
      now: world.now().getTime(),
      limitSeconds: blindLimitSeconds(world.env.RALPH_GATE_BLIND_ALERT_SECONDS),
    });
    if (alert === null) return;
    const since = new Date(alert.since).toISOString().replace(/\.\d+Z$/, "Z");
    world.out(`${gate}: ${alert.source} unreadable since ${since} — ${alert.cause}; telling the operator, and still waiting`);
    world.tellBlind?.(gate, alert);
  } catch (error) {
    world.out(`${gate}: could not record that poll for the blind-gate alert: ${firstLine(messageOf(error))}`);
  }
}

/**
 * Ask once (`--once`) or wait until there is work, a command (seen in the
 * inbox, or asked for by the poll), a secret re-read, a hold hand-back or no
 * supervisor. Never throws for a poll error (house rule 1): a single ask
 * reports it as broken, a blocking wait logs it and polls again. A poll's
 * `lines` are printed as soon as it answers, so they come before the waiting
 * line or the final line `finishGate` prints.
 */
export async function runGate(gate: GateDefinition, argv: string[], world: GateWorld): Promise<GateOutcome> {
  const interval = pollSeconds(argv.find((arg) => !arg.startsWith("--")), gate.defaultPollSeconds);

  // Asked before every poll, not once: the file is on the host and can break or
  // be mended during a wait of hours, and a poll that ran anyway would read the
  // checkout as a project of its own and offer it its siblings' tickets (#916).
  const poll = async (context: PollContext): Promise<PollAnswer> => {
    const problem = world.projectProblem?.() ?? null;
    if (problem !== null) return { kind: "idle", reason: problem, unread: { source: "the project file", detail: problem } };
    const elsewhere = world.roleProblem?.() ?? null;
    if (elsewhere !== null) return { kind: "idle", reason: elsewhere, unread: "not-asked" };
    const origin = world.originProblem?.() ?? null;
    if (origin !== null) return { kind: "idle", reason: origin, unread: { source: "which repository this checkout is", detail: origin } };
    return desk === undefined ? gate.poll(context) : pollInTurn(desk, context);
  };

  // The loop's supervisors in the project's other repositories take turns with
  // this one (#920). While one of them has the turn, the tracker is not read.
  const desk = world.turn?.({ waitSeconds: interval, once: argv.includes("--once") });
  let forTurn = false;
  const pollInTurn = async (desk: TurnDesk, context: PollContext): Promise<PollAnswer> => {
    const waits = (reason: string, lines?: string[]): PollAnswer => {
      forTurn = true;
      return { kind: "idle", reason, unread: "not-asked", ...(lines === undefined ? {} : { lines }) };
    };
    forTurn = false;
    const elsewhere = desk.arrive();
    if (elsewhere !== null) return waits(elsewhere);
    let said: string | null | undefined;
    const turn = (place: Place | null): string | null => (said = desk.take(place));
    let answer: PollAnswer;
    try {
      answer = await gate.poll({ ...context, turn });
    } catch (error) {
      desk.nothing(false);
      throw error;
    }
    if (answer.kind === "work" && said === undefined) turn(null);
    if (typeof said === "string") return waits(said, "lines" in answer ? answer.lines : undefined);
    if (answer.kind === "idle") desk.nothing(answer.unread === undefined || answer.nothingBegun === true);
    return answer;
  };

  if (argv.includes("--once")) {
    let answer: PollAnswer;
    try {
      answer = await poll({ once: true, poll: 1, intervalSeconds: interval });
    } catch (error) {
      return { kind: "broken", reason: messageOf(error) };
    }
    printLines(answer, world);
    if (answer.kind === "idle") return { kind: "nothing", reason: answer.reason };
    if (answer.kind === "hold-budget" || answer.kind === "hold-released") return holdOutcome(answer, 1);
    if (answer.kind === "work") return workOutcome(answer);
    return endOutcome(answer);
  }

  const { waitingSince, firstPoll } = gateResume(world.env, world.now());
  const pid = supervisorPidFrom(world.env, world.ppid);
  const slice = controlSliceSeconds(world.env.RALPH_CONTROL_POLL_SECONDS);

  for (let count = firstPoll; ; count++) {
    let answer: PollAnswer;
    try {
      answer = await poll({ once: false, poll: count, intervalSeconds: interval });
    } catch (error) {
      // A failed read is one bad poll, not the end of an overnight wait.
      // Which source it was asking is not known here; a gate that knows
      // answers `unread` itself.
      const detail = messageOf(error);
      answer = { kind: "idle", reason: `the poll failed: ${firstLine(detail)}`, unread: { source: UNNAMED_SOURCE, detail } };
    }
    printLines(answer, world);
    // A broken answer ends the run, and the supervisor reports that itself.
    if (answer.kind !== "broken") {
      await watchBlindness(gate.name, answer, answer.kind === "idle" ? answer.waitSeconds ?? interval : interval, world);
    }
    // A hold hand-back ends the wait at once: no waiting line, no sleep.
    if (answer.kind === "hold-budget" || answer.kind === "hold-released") return holdOutcome(answer, count);
    if (answer.kind === "work") return workOutcome(answer);
    if (answer.kind !== "idle") return endOutcome(answer);
    const wait = answer.waitSeconds ?? interval;
    world.out(runnerWaitingLine(gate.name, answer.reason, { poll: count, waitingSince, now: world.now(), waitSeconds: wait }));
    // No sleep before this hand-back: the supervisor re-reads its unread
    // secrets, then sleeps what is left of `wait` itself.
    if (secretRereadDue(world.env, count)) return { kind: "secret-reread", waitSeconds: wait, poll: count };
    const woke = await sleepInSlices(
      wait,
      slice,
      () =>
        world.supervisorGone(pid) ? ("orphaned" as const)
        : world.controlPending() ? ("control" as const)
        // Heard within a slice, so a loop does not idle a whole interval between two repositories.
        : forTurn && desk?.over() ? ("turn" as const)
        : null,
      world.nap,
    );
    if (woke === "orphaned") return { kind: "orphaned", pid };
    if (woke === "control") return { kind: "control" };
  }
}

/**
 * The line a gate ends on, for the operator (and for supervisors from before
 * #325, which matched it); `ralph.sh` reads the outcome file. For broken, the
 * reason alone.
 */
export function outcomeLine(name: string, outcome: GateOutcome): string {
  switch (outcome.kind) {
    case "work":
      return `${name}: work available — ${outcome.case}`;
    case "nothing":
      return `${name}: nothing to do — ${outcome.reason}`;
    case "broken":
      return outcome.reason;
    case "control":
      return `${name}: control command waiting — handing back to the supervisor`;
    case "orphaned":
      return `${name}: supervisor ${outcome.pid} is gone — stopping.`;
    case "secret-reread":
      return secretRereadLine(name, outcome.waitSeconds, outcome.poll);
    case "hold-budget":
      return `${name}: hold budget spent — ${outcome.held} — after poll ${outcome.poll}`;
    case "hold-released":
      return `${name}: hold released — ${outcome.reason}`;
  }
}

/**
 * The exit status `ralph.sh` reads: 0 hands back (work, or a reason to return
 * to the supervisor, a hold hand-back among them), 1 is a single ask's "nothing", 2 a broken gate.
 */
export function exitStatus(outcome: GateOutcome): number {
  if (outcome.kind === "nothing") return 1;
  if (outcome.kind === "broken") return 2;
  return 0;
}

/** Every value is one line: the supervisor's reader runs a value to end of line. */
const oneLine = (value: string): string => value.replace(/[\r\n]+/g, " ");

/** An intake name the supervisor can export as-is; `case` would shadow the case line. */
const INTAKE_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * The outcome as fields (#316), the only verdict `ralph.sh` reads (#325):
 * `version=1`, `gate=`, `outcome=`, the outcome's own lines, `end`.
 * The `end` line lets the reader tell a complete file from a torn one. Broken
 * writes no file (null): the supervisor already reads it from the exit status.
 */
export function outcomeFileText(name: string, outcome: GateOutcome): string | null {
  const lines = ["version=1", `gate=${oneLine(name)}`];
  switch (outcome.kind) {
    case "broken":
      return null;
    case "work": {
      lines.push("outcome=work", `case=${oneLine(outcome.case)}`);
      const fields = outcome.fields;
      if (fields === undefined) {
        lines.push("fields=no");
        break;
      }
      lines.push("fields=yes");
      if (fields.ticket !== undefined) lines.push(`ticket=${fields.ticket}`);
      if (fields.claimed === true) lines.push("claimed=yes");
      if (fields.watchPr !== undefined) lines.push(`watch_pr=${fields.watchPr}`);
      if (fields.held === true) lines.push("held=yes");
      for (const [key, value] of Object.entries(fields.intake ?? {})) {
        // Skipped, not an error: one odd name must not cost the loop its work.
        if (!INTAKE_NAME.test(key) || key === "case") continue;
        lines.push(`intake.${key}=${oneLine(value)}`);
      }
      break;
    }
    case "nothing":
      lines.push("outcome=nothing", `reason=${oneLine(outcome.reason)}`);
      break;
    case "control":
      lines.push("outcome=control");
      break;
    case "orphaned":
      lines.push("outcome=supervisor-gone", `pid=${outcome.pid}`);
      break;
    case "secret-reread":
      // Rounded as `secretRereadLine` rounds it, so file and line agree.
      lines.push("outcome=secret-reread", `wait=${Math.max(0, Math.round(outcome.waitSeconds))}`, `poll=${outcome.poll}`);
      break;
    // The supervisor reads `reason` and `poll` from these (#324).
    case "hold-budget":
      lines.push("outcome=hold-budget", `reason=${oneLine(outcome.held)}`, `poll=${outcome.poll}`);
      break;
    case "hold-released":
      lines.push("outcome=hold-released", `reason=${oneLine(outcome.reason)}`, `poll=${outcome.poll}`);
      break;
  }
  lines.push("end");
  return `${lines.join("\n")}\n`;
}

/**
 * Write the outcome file when `RALPH_GATE_OUTCOME_FILE` names one. A failed
 * write is one line before the last, never a throw (house rule 1). It leaves
 * an exit-0 ask with no verdict, since the supervisor reads only the file and
 * the exit status (#325): it retries the gate and then stops on it as broken,
 * never spawning a session on a guess. The printed
 * `could not write the outcome file` line is the operator's clue to why.
 */
function writeOutcome(name: string, outcome: GateOutcome, world: GateWorld): void {
  const path = world.env.RALPH_GATE_OUTCOME_FILE;
  if (path === undefined || path === "") return;
  const text = outcomeFileText(name, outcome);
  if (text === null) return;
  try {
    (world.writeOutcome ?? writeOutcomeFile)(path, text);
  } catch (error) {
    // On stdout, not stderr: the supervisor merges the two into one pipe and
    // quotes the last line in its retry note, and a stderr line flushed after
    // the buffered stdout one would become that last line.
    world.out(`${name}: could not write the outcome file ${path}: ${firstLine(messageOf(error))}`);
  }
}

/**
 * Write the outcome file, then print the final line (broken on stderr, the
 * rest on stdout) and return the exit status. The file goes first: a
 * supervisor that sees the last line (one from before #325 did) may read the
 * file at once.
 */
export function finishGate(name: string, outcome: GateOutcome, world: GateWorld): number {
  writeOutcome(name, outcome, world);
  const line = outcomeLine(name, outcome);
  if (outcome.kind === "broken") world.err(line);
  else world.out(line);
  return exitStatus(outcome);
}

/** A gate's `main`: run it, print how it ended, set the exit status. */
export async function gateMain(gate: GateDefinition, argv: string[], world: GateWorld): Promise<void> {
  process.exitCode = finishGate(gate.name, await runGate(gate, argv, world), world);
}

/**
 * For a gate's `main`, before it reads its own config: true when the run ended
 * while the checkout's project could not be read, so `main` returns. A gate is
 * wired from the roster and the tracker, and wiring one with neither throws,
 * which the supervisor counts as a broken gate and stops on after a few tries.
 * So the wait comes first (#916), and so does the wait of a role that has no
 * work in this repository (#922). Readable, which every checkout without a
 * marker is, it answers at once and prints nothing.
 */
export async function projectHeld(name: string, argv: string[], root: string, defaultPollSeconds: number): Promise<boolean> {
  const world = realWorld(root);
  if ((world.projectProblem?.() ?? world.roleProblem?.() ?? null) === null) return false;
  const readable = async (): Promise<PollAnswer> => ({ kind: "work", case: "this checkout can be worked in again" });
  const outcome = await runGate({ name, defaultPollSeconds, poll: readable }, argv, world);
  if (outcome.kind === "work") return false;
  process.exitCode = finishGate(name, outcome, world);
  return true;
}
