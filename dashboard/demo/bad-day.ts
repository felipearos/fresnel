/**
 * The demo's bad-day project (#103), `legacy-portal`: main has been red for
 * hours, one coder waits at a decision gate, one died on the red main holding
 * its ticket, one keeps working beside a stuck lease, and two tickets already
 * went to a person. It is the project an operator practises the controls on.
 *
 * This module is the engine only: a pure, deterministic discrete-event
 * simulation that REPLAYS the project from `(seed, elapsed, commands)` into the
 * state of each loop, the shared backlog and the answer to every operator
 * command. Like `world.ts`, the world is its inputs, so a router that replays on
 * every poll lands on the same state however irregularly the clock was stepped.
 *
 * Browser-safe: it imports only `../contracts` and `./sim`, and never reads a
 * clock or `Math.random`.
 */
import { PHASES, type ControlCommand, type Phase, type StopKind } from "../contracts";
import { HOUR, IDLE_MS, MINUTE, PHASE_MS, jitter, mulberry32, slugOf, streamOf } from "./sim";

export const BAD_DAY_ID = "legacy-portal";
/** The coders, in roster order: the order loops act in at equal times. */
export const BAD_DAY_LOOPS: readonly string[] = ["rex", "rosa", "remy"];
/** Main went red this long before the demo began, and nothing in the engine turns it green. */
export const MAIN_RED_SINCE = -4 * HOUR;

/** Every action the operator can send a demo loop: the control commands plus the lifecycle routes. */
export type DemoAction = ControlCommand | "start" | "restart" | "stop-now" | "resume-work";

export interface DemoCommand {
  /** Simulated ms since the world began when it was issued (>= 0). */
  at: number;
  loop: string;
  action: DemoAction;
  /** Idempotency key, unique per command. */
  key: string;
  /** For release / abandon. */
  issue: number | null;
  /** For pause / stop. */
  scope: "iteration" | "phase" | null;
  /** For arm-gate / disarm-gate. */
  phase: Phase | null;
  why: string | null;
  /** For stop. */
  stopKind: StopKind | null;
}

export interface CommandAnswer {
  key: string;
  loop: string;
  action: DemoAction;
  at: number;
  /** ControlOutcome for control commands; "started" | "already-running" | "refused" for start/resume-work, and "stop-pending" too for restart; "interrupted" | "refused" for stop-now. */
  outcome: string;
  why: string;
  /** True when the loop's record already holds the result. */
  recorded: boolean;
  issue: number | null;
}

export interface BacklogTicket {
  issue: number;
  title: string;
  filedAt: number;
}

/** A ticket handed to a person; static, commands never change them. */
export interface Handoff {
  issue: number;
  title: string;
  pr: number;
  label: string;
  loop: string;
  reason: string;
  at: number;
}

export interface MergedTicket {
  issue: number;
  title: string;
  pr: number;
  loop: string;
  iteration: number;
  claimedAt: number;
  mergedAt: number;
}

/** The claim a loop holds, alive or not. */
export interface LoopTicket {
  issue: number;
  title: string;
  filedAt: number;
  claimedAt: number;
  phase: Phase;
  phaseStartedAt: number;
  /** When the current phase ends while the loop runs; stale while held or dead (see `remaining`). */
  phaseEndsAt: number;
  /** What was left of the current phase when the loop froze (held or interrupted). */
  remaining: number;
  /**
   * Set when the ticket sits at a phase boundary: `phase` is done and this one
   * is next. Holds and phase-scope stops land there.
   */
  nextPhase: Phase | null;
  /** Each phase's drawn duration for this ticket. */
  durations: Record<Phase, number>;
  branch: string;
  pr: number | null;
  run: string;
}

export interface LoopHold {
  kind: "pause" | "approval";
  why: string;
  since: number;
  gate: string | null;
  phase?: Phase;
  after?: Phase;
}

export interface LoopStop {
  kind: StopKind;
  why: string;
  at: number;
  confirmation: "pending" | "confirmed";
  key: string | null;
  iteration: number | null;
  issue: number | null;
  phase?: Phase;
}

export interface StaleLease {
  issue: number;
  title: string;
  run: string;
  claimedAt: number;
  expiresAt: number;
}

export interface AppliedCommand {
  key: string;
  command: ControlCommand;
  outcome: string;
  at: number;
  why: string;
}

export interface LoopState {
  name: string;
  run: string;
  supervisor: "alive" | "dead";
  ticket: LoopTicket | null;
  hold: LoopHold | null;
  gates: { phase: Phase; since: number; why: string | null }[];
  stop: LoopStop | null;
  pending: {
    pause?: { scope: "iteration" | "phase"; key: string; at: number };
    stop?: { scope: "iteration" | "phase"; kind: StopKind; why: string; key: string; at: number };
    /** A restart: the pending stop lands, then the loop starts again at once. */
    restart?: boolean;
  };
  /** Whether the one retry of the current failure has been used. */
  retried: boolean;
  iteration: number;
  /** When an alive, unheld loop with no ticket claims the next one. */
  nextClaimAt: number;
  lastEventName: string;
  lastEventAt: number;
  lastEventDetail: string;
  /** Claims from an older run of the loop, left behind with an expired lease. */
  staleLeases: StaleLease[];
  /** Control commands only, as the loop's record keeps them. */
  applied: AppliedCommand[];
}

export interface BadDayReplay {
  loops: LoopState[];
  ready: BacklogTicket[];
  handoffs: Handoff[];
  answers: CommandAnswer[];
  merged: MergedTicket[];
  elapsed: number;
}

const FIRST_ISSUE = 301;
/** A PR's number is its issue's plus this, so the two never collide in the demo. */
const PR_OFFSET = 100;
/** Open issues filed before the demo began: the five held or handed off, plus the ready ones. */
const INITIAL_OPEN = 12;
/** A new issue is filed each time a claim would leave fewer than this many ready. */
const READY_FLOOR = 3;
/** Stream kinds, so one loop's draws never shift another's numbers. */
const TICKET_KIND = 310;
const IDLE_KIND = 320;
const TITLE_SEED_SALT = 6151;

/** Made-up work on an old web portal. Fictional by house rule 5: no real repo, person or company. */
const TITLES: readonly string[] = [
  "Replace the jQuery date picker on /bookings",
  "Stop the session cookie leaking to http:// pages",
  "Move the /reports export off the synchronous XHR",
  "Drop the IE11 polyfills from the portal bundle",
  "Fix the double submit on the /invoices pay button",
  "Show a real error when the SOAP gateway times out",
  "Replace the Flash upload widget on /documents",
  "Paginate /admin/users past 500 rows",
  "Make the login form work with a password manager",
  "Escape user names in the /messages inbox",
  "Serve the portal's static assets with cache headers",
  "Remove the hard-coded staging URL from settings.js",
  "Keep the /search filters across a page reload",
  "Add a skip link and focus outline to the main nav",
  "Retry the nightly CSV import once on a dropped connection",
  "Split the 4000-line portal.js into modules",
];

/** Issue `index`'s title, from a seeded shuffle of the pool per cycle, as `world.ts` files them. */
function titleOf(seed: number, index: number): string {
  const cycle = Math.floor(index / TITLES.length);
  const random = mulberry32((seed * TITLE_SEED_SALT + cycle * 104_729) >>> 0);
  const order = TITLES.map((_, position) => position);
  for (let position = order.length - 1; position > 0; position--) {
    const other = Math.floor(random() * (position + 1));
    [order[position], order[other]] = [order[other]!, order[position]!];
  }
  return TITLES[order[index % TITLES.length]!]!;
}

/** The question an armed gate before `phase` asks about `issue`, on a day main is red. */
function gateQuestion(phase: Phase, issue: number): string {
  switch (phase) {
    case "select":
      return `Claim #${issue} while main is red?`;
    case "implement":
      return `Start writing code for #${issue} while main is red?`;
    case "verify":
      return `Run the checks for #${issue} against a red main?`;
    case "review":
      return `Send #${issue} to review while main is red?`;
    case "finish":
      return `Open the PR for #${issue} while main is red?`;
  }
}

const isControlCommand = (action: DemoAction): action is ControlCommand =>
  action !== "start" && action !== "restart" && action !== "stop-now" && action !== "resume-work";

/** Each phase's duration for a ticket, drawn from the loop's own stream for that issue. */
function durationsOf(seed: number, loopIndex: number, issue: number): Record<Phase, number> {
  const random = streamOf(seed, TICKET_KIND + loopIndex, issue);
  const durations = {} as Record<Phase, number>;
  for (const phase of PHASES) durations[phase] = jitter(PHASE_MS[phase], random);
  return durations;
}

const nextOf = (phase: Phase): Phase | null => PHASES[PHASES.indexOf(phase) + 1] ?? null;

function ticketOf(args: {
  seed: number;
  loopIndex: number;
  loop: string;
  run: string;
  issue: number;
  title: string;
  filedAt: number;
  claimedAt: number;
}): LoopTicket {
  const durations = durationsOf(args.seed, args.loopIndex, args.issue);
  return {
    issue: args.issue,
    title: args.title,
    filedAt: args.filedAt,
    claimedAt: args.claimedAt,
    phase: "select",
    phaseStartedAt: args.claimedAt,
    phaseEndsAt: args.claimedAt + durations.select,
    remaining: durations.select,
    nextPhase: null,
    durations,
    branch: `${args.loop}/${args.issue}-${slugOf(args.title)}`,
    pr: null,
    run: args.run,
  };
}

/** A ticket placed `phase` into its run, with its earlier phases laid out backwards from `phaseStartedAt`. */
function ticketInPhase(base: LoopTicket, phase: Phase, phaseStartedAt: number): LoopTicket {
  let claimedAt = phaseStartedAt;
  for (const earlier of PHASES.slice(0, PHASES.indexOf(phase))) claimedAt -= base.durations[earlier];
  return {
    ...base,
    claimedAt,
    phase,
    phaseStartedAt,
    phaseEndsAt: phaseStartedAt + base.durations[phase],
    remaining: base.durations[phase],
  };
}

/** The world at elapsed 0: the bad day as the operator finds it. */
function startingWorld(seed: number): { loops: LoopState[]; ready: BacklogTicket[]; handoffs: Handoff[] } {
  const filed = (index: number): BacklogTicket => ({
    issue: FIRST_ISSUE + index,
    title: titleOf(seed, index),
    // Filed a working day apart, oldest first, all before main went red.
    filedAt: MAIN_RED_SINCE - (INITIAL_OPEN - index) * 2 * HOUR,
  });
  const blank = (name: string): LoopState => ({
    name,
    run: `run-${name}-01`,
    supervisor: "alive",
    ticket: null,
    hold: null,
    gates: [],
    stop: null,
    pending: {},
    retried: false,
    iteration: 0,
    nextClaimAt: 0,
    lastEventName: "started",
    lastEventAt: -6 * HOUR,
    lastEventDetail: "",
    staleLeases: [],
    applied: [],
  });

  // rex finished review on #301 and waits at the armed finish gate: opening a
  // PR while main is red only adds one more red PR.
  const rex = blank("rex");
  const rexIssue = filed(0);
  const heldSince = -20 * MINUTE;
  const rexBase = ticketOf({ seed, loopIndex: 0, loop: "rex", run: rex.run, issue: rexIssue.issue, title: rexIssue.title, filedAt: rexIssue.filedAt, claimedAt: 0 });
  const rexTicket = ticketInPhase(rexBase, "review", heldSince - rexBase.durations.review);
  rex.ticket = { ...rexTicket, phaseEndsAt: heldSince, remaining: 0, nextPhase: "finish" };
  rex.gates = [{ phase: "finish", since: MAIN_RED_SINCE + 30 * MINUTE, why: "main is red: ask before opening a PR" }];
  rex.hold = {
    kind: "approval",
    why: `decision gate finish: ${gateQuestion("finish", rexIssue.issue)}`,
    since: heldSince,
    gate: "finish",
    phase: "finish",
    after: "review",
  };
  rex.iteration = 7;
  rex.lastEventName = "held";
  rex.lastEventAt = heldSince;
  rex.lastEventDetail = "decision gate finish";

  // rosa failed twice on the red main and died holding #302 mid-implement.
  const rosa = blank("rosa");
  const rosaIssue = filed(1);
  const failedAt = -90 * MINUTE;
  const rosaBase = ticketOf({ seed, loopIndex: 1, loop: "rosa", run: rosa.run, issue: rosaIssue.issue, title: rosaIssue.title, filedAt: rosaIssue.filedAt, claimedAt: 0 });
  const rosaTicket = ticketInPhase(rosaBase, "implement", failedAt - 6 * MINUTE);
  rosa.ticket = { ...rosaTicket, remaining: Math.max(0, rosaTicket.phaseEndsAt - failedAt) };
  rosa.supervisor = "dead";
  rosa.iteration = 5;
  rosa.stop = {
    kind: "failed",
    why: "iteration failed twice: main has been red for 4h and every PR inherits it",
    at: failedAt,
    confirmation: "confirmed",
    key: null,
    iteration: 5,
    issue: rosaIssue.issue,
    phase: "implement",
  };
  rosa.lastEventName = "stopped";
  rosa.lastEventAt = failedAt;
  rosa.lastEventDetail = "failed";

  // remy works normally, claiming at once, beside a lease its previous run left on #303.
  const remy = blank("remy");
  const stale = filed(2);
  remy.iteration = 4;
  remy.nextClaimAt = 0;
  remy.staleLeases = [{ issue: stale.issue, title: stale.title, run: "run-remy-00", claimedAt: -3 * HOUR, expiresAt: -1 * HOUR }];

  const handedRosa = filed(3);
  const handedRex = filed(4);
  const handoffs: Handoff[] = [
    {
      issue: handedRosa.issue,
      title: handedRosa.title,
      pr: handedRosa.issue + PR_OFFSET,
      label: "rosa-blocked",
      loop: "rosa",
      reason: `blocked: PR #${handedRosa.issue + PR_OFFSET} red on main's regression, not the diff`,
      at: MAIN_RED_SINCE + 45 * MINUTE,
    },
    {
      issue: handedRex.issue,
      title: handedRex.title,
      pr: handedRex.issue + PR_OFFSET,
      label: "rex-blocked",
      loop: "rex",
      reason: "blocked: needs a product decision on the session timeout",
      at: -2 * HOUR,
    },
  ];

  const ready: BacklogTicket[] = [];
  for (let index = 5; index < INITIAL_OPEN; index++) ready.push(filed(index));
  return { loops: [rex, rosa, remy], ready, handoffs };
}

/**
 * Replays `legacy-portal` from its seed to `elapsed`, applying `commands` at
 * their times. Commands from beyond `elapsed` are not issued yet and get no
 * answer. Never throws: a command that does not fit is refused, not raised.
 */
export function replayBadDay(seed: number, elapsed: number, commands: readonly DemoCommand[]): BadDayReplay {
  const until = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
  const world = startingWorld(seed);
  const { loops, ready, handoffs } = world;
  const merged: MergedTicket[] = [];
  const answers: CommandAnswer[] = [];
  const answered = new Map<string, CommandAnswer>();
  // Extra draws (idle waits, a retried phase) count per loop, so one loop's
  // commands never shift another's numbers.
  const draws = loops.map(() => 0);
  let nextIndex = INITIAL_OPEN;

  const indexOf = (loop: LoopState): number => loops.indexOf(loop);
  const draw = (loop: LoopState, nominal: number): number => {
    const index = indexOf(loop);
    const random = streamOf(seed, IDLE_KIND + index, draws[index]!);
    draws[index]! += 1;
    return jitter(nominal, random);
  };
  const note = (loop: LoopState, name: string, at: number, detail: string): void => {
    loop.lastEventName = name;
    loop.lastEventAt = at;
    loop.lastEventDetail = detail;
  };
  const scheduleClaim = (loop: LoopState, now: number): void => {
    loop.nextClaimAt = now + draw(loop, IDLE_MS);
  };
  /** The loop starts `phase` of its ticket now, opening the PR as finish starts. */
  const enter = (loop: LoopState, phase: Phase, now: number): void => {
    const ticket = loop.ticket!;
    ticket.phase = phase;
    ticket.phaseStartedAt = now;
    ticket.phaseEndsAt = now + ticket.durations[phase];
    ticket.remaining = ticket.durations[phase];
    ticket.nextPhase = null;
    if (phase === "finish" && ticket.pr === null) ticket.pr = ticket.issue + PR_OFFSET;
    note(loop, "phase", now, phase);
  };
  const landStop = (loop: LoopState, now: number): void => {
    const pending = loop.pending.stop;
    const restart = loop.pending.restart === true;
    loop.supervisor = "dead";
    // A pause stays on the record across a stop, as the live control record
    // keeps it: only resume, approve, deny and retry-phase clear a hold.
    if (loop.hold?.kind !== "pause") loop.hold = null;
    loop.pending = {};
    loop.retried = false;
    const ticket = loop.ticket;
    if (ticket !== null && ticket.nextPhase === null) ticket.remaining = Math.max(0, ticket.phaseEndsAt - now);
    if (pending !== undefined) {
      loop.stop = {
        kind: pending.kind,
        why: pending.why,
        at: pending.at,
        confirmation: "confirmed",
        key: pending.key,
        iteration: loop.iteration,
        issue: ticket?.issue ?? null,
        ...(ticket === null ? {} : { phase: ticket.phase }),
      };
    }
    note(loop, "stopped", now, loop.stop?.kind ?? "stopped");
    if (restart) {
      // The restart's start follows its confirmed stop at once, as live restart does.
      loop.supervisor = "alive";
      loop.stop = null;
      note(loop, "started", now, "restart");
      if (loop.hold === null) carryOn(loop, now, "phase-start");
    }
  };
  const hold = (loop: LoopState, value: LoopHold, now: number): void => {
    loop.hold = value;
    note(loop, "held", now, value.gate === null ? "paused" : `decision gate ${value.gate}`);
    // A stop asked for earlier lands as soon as the loop holds: there is no
    // work left in flight to finish first.
    if (loop.pending.stop !== undefined) landStop(loop, now);
  };
  /** The ticket reached the start of `next` after `after`: a gate holds it there, else it goes on. */
  const arrive = (loop: LoopState, after: Phase | undefined, next: Phase, now: number): void => {
    const ticket = loop.ticket!;
    if (loop.gates.some((gate) => gate.phase === next)) {
      ticket.nextPhase = next;
      ticket.remaining = 0;
      hold(
        loop,
        {
          kind: "approval",
          why: `decision gate ${next}: ${gateQuestion(next, ticket.issue)}`,
          since: now,
          gate: next,
          phase: next,
          ...(after === undefined ? {} : { after }),
        },
        now,
      );
      return;
    }
    enter(loop, next, now);
  };
  /** An idle, unheld loop runs on: claim the first ready ticket. */
  const claim = (loop: LoopState, now: number): void => {
    const next = ready.shift();
    // The floor keeps the backlog from running dry, so `next` is always there;
    // the guard only keeps a broken invariant from throwing.
    while (ready.length < READY_FLOOR) {
      ready.push({ issue: FIRST_ISSUE + nextIndex, title: titleOf(seed, nextIndex), filedAt: now });
      nextIndex += 1;
    }
    if (next === undefined) {
      scheduleClaim(loop, now);
      return;
    }
    loop.iteration += 1;
    loop.ticket = ticketOf({ seed, loopIndex: indexOf(loop), loop: loop.name, run: loop.run, issue: next.issue, title: next.title, filedAt: next.filedAt, claimedAt: now });
    note(loop, "claimed", now, `#${next.issue}`);
    if (loop.gates.some((gate) => gate.phase === "select")) arrive(loop, undefined, "select", now);
  };
  /** The boundary after the current phase: merge after finish, else on to the next phase. */
  const boundary = (loop: LoopState, now: number): void => {
    const ticket = loop.ticket!;
    const next = nextOf(ticket.phase);
    if (next === null) {
      merged.push({
        issue: ticket.issue,
        title: ticket.title,
        pr: ticket.pr ?? ticket.issue + PR_OFFSET,
        loop: loop.name,
        iteration: loop.iteration,
        claimedAt: ticket.claimedAt,
        mergedAt: now,
      });
      loop.ticket = null;
      note(loop, "merged", now, `#${ticket.issue}`);
      // The merge ends the iteration: any scope of stop or pause lands here.
      if (loop.pending.stop !== undefined) return landStop(loop, now);
      if (loop.pending.pause !== undefined) {
        delete loop.pending.pause;
        return hold(loop, { kind: "pause", why: "paused from the dashboard", since: now, gate: null }, now);
      }
      scheduleClaim(loop, now);
      return;
    }
    if (loop.pending.stop?.scope === "phase") {
      ticket.nextPhase = next;
      ticket.remaining = 0;
      return landStop(loop, now);
    }
    if (loop.pending.pause?.scope === "phase") {
      delete loop.pending.pause;
      ticket.nextPhase = next;
      ticket.remaining = 0;
      return hold(loop, { kind: "pause", why: "paused from the dashboard", since: now, gate: null, phase: next, after: ticket.phase }, now);
    }
    arrive(loop, ticket.phase, next, now);
  };
  /** The loop runs again after a hold or a stop: on from a boundary, the rest of its phase, or a claim. */
  const carryOn = (loop: LoopState, now: number, from: "remaining" | "phase-start"): void => {
    const ticket = loop.ticket;
    if (ticket === null) return scheduleClaim(loop, now);
    if (ticket.nextPhase !== null) return arrive(loop, ticket.phase, ticket.nextPhase, now);
    if (from === "phase-start") return enter(loop, ticket.phase, now);
    ticket.phaseEndsAt = now + ticket.remaining;
  };

  /** When the loop next acts by itself; Infinity while held or dead. */
  const dueAt = (loop: LoopState): number => {
    if (loop.supervisor === "dead" || loop.hold !== null) return Infinity;
    return loop.ticket === null ? loop.nextClaimAt : loop.ticket.phaseEndsAt;
  };

  const apply = (command: DemoCommand, loop: LoopState | undefined): { outcome: string; why: string; recorded: boolean } => {
    const now = command.at;
    if (loop === undefined) return { outcome: "not-for-this-loop", why: `${BAD_DAY_ID} has no loop named ${command.loop}`, recorded: false };
    const refused = (why: string) => ({ outcome: "refused", why, recorded: false });
    const alive = loop.supervisor === "alive";
    const ticket = loop.ticket;
    switch (command.action) {
      case "pause": {
        if (!alive) return refused("the loop is not running");
        if (loop.hold !== null) return refused(`the loop is already held (${loop.hold.kind})`);
        if (loop.pending.pause !== undefined) return refused("a pause is already on its way");
        const scope = command.scope ?? "iteration";
        if (ticket === null) {
          hold(loop, { kind: "pause", why: "paused from the dashboard", since: now, gate: null }, now);
          return { outcome: "applied", why: "paused now: the loop held no ticket", recorded: true };
        }
        loop.pending.pause = { scope, key: command.key, at: now };
        return { outcome: "applied", why: `will pause at the next ${scope} boundary`, recorded: false };
      }
      case "resume": {
        if (loop.hold?.kind !== "pause") return refused("the loop is not paused");
        loop.hold = null;
        note(loop, "resumed", now, "");
        // A stopped loop keeps a pause on its record (landStop): resuming one
        // only clears the hold, and the next start carries it on.
        if (alive) carryOn(loop, now, "remaining");
        return { outcome: "applied", why: "resumed", recorded: true };
      }
      case "approve": {
        if (loop.hold?.kind !== "approval") return refused("nothing is waiting for approval");
        const phase = loop.hold.phase ?? ticket?.nextPhase ?? null;
        loop.hold = null;
        // Approval bypasses the gate it answers; the gate stays armed for the next ticket.
        if (ticket !== null && phase !== null) enter(loop, phase, now);
        else carryOn(loop, now, "remaining");
        return { outcome: "applied", why: `approved: on into ${phase ?? "work"}`, recorded: true };
      }
      case "deny": {
        if (loop.hold?.kind !== "approval") return refused("nothing is waiting for approval");
        loop.hold = null;
        loop.supervisor = "dead";
        loop.pending = {};
        loop.retried = false;
        loop.stop = {
          kind: "blocked",
          why: `approval denied — ${command.why ?? "from the dashboard"}`,
          at: now,
          confirmation: "confirmed",
          key: command.key,
          iteration: loop.iteration,
          issue: ticket?.issue ?? null,
          ...(ticket === null ? {} : { phase: ticket.phase }),
        };
        note(loop, "stopped", now, "blocked");
        return { outcome: "applied", why: "denied: the loop stopped blocked and keeps its ticket", recorded: true };
      }
      case "stop": {
        if (!alive) return refused("the loop is not running");
        if (loop.pending.stop !== undefined) return refused("a stop is already on its way");
        const scope = command.scope ?? "iteration";
        const kind = command.stopKind ?? "blocked";
        const why = command.why ?? "stopped from the dashboard";
        loop.pending.stop = { scope, kind, why, key: command.key, at: now };
        loop.stop = { kind, why, at: now, confirmation: "pending", key: command.key, iteration: loop.iteration, issue: ticket?.issue ?? null };
        if (loop.hold !== null || ticket === null) {
          landStop(loop, now);
          return { outcome: "applied", why: "stopped now: the loop was not mid-phase", recorded: true };
        }
        return { outcome: "applied", why: `will stop at the next ${scope} boundary`, recorded: false };
      }
      case "stop-now": {
        if (!alive) return refused("the loop is not running");
        if (ticket !== null && ticket.nextPhase === null && loop.hold === null) ticket.remaining = Math.max(0, ticket.phaseEndsAt - now);
        loop.supervisor = "dead";
        if (loop.hold?.kind !== "pause") loop.hold = null;
        loop.pending = {};
        loop.retried = false;
        loop.stop = {
          kind: "interrupted",
          why: command.why ?? "stopped now from the dashboard",
          at: now,
          confirmation: "confirmed",
          key: command.key,
          iteration: loop.iteration,
          issue: ticket?.issue ?? null,
          ...(ticket === null ? {} : { phase: ticket.phase }),
        };
        note(loop, "stopped", now, "interrupted");
        return { outcome: "interrupted", why: "interrupted", recorded: true };
      }
      case "resume-work": {
        if (alive || loop.stop?.kind !== "interrupted") return refused("nothing interrupted to resume");
        loop.supervisor = "alive";
        loop.stop = null;
        note(loop, "started", now, "resume work");
        // Still paused: it comes back held, and Resume carries it on from there.
        if (loop.hold === null) carryOn(loop, now, "remaining");
        return { outcome: "started", why: ticket === null ? "started: claims the next ticket" : `resumed #${ticket.issue} where it left off`, recorded: true };
      }
      case "start":
      case "restart": {
        if (alive) {
          if (command.action === "start") return { outcome: "already-running", why: "the loop is already running", recorded: true };
          if (loop.pending.stop !== undefined) return refused("a stop is already on its way");
          const why = command.why ?? "restart to apply the current lineup";
          loop.pending.stop = { scope: "iteration", kind: "blocked", why, key: command.key, at: now };
          loop.pending.restart = true;
          loop.stop = { kind: "blocked", why, at: now, confirmation: "pending", key: command.key, iteration: loop.iteration, issue: ticket?.issue ?? null };
          if (loop.hold !== null || ticket === null) {
            landStop(loop, now);
            return { outcome: "started", why: "restarted with the current lineup", recorded: true };
          }
          // Live restart reports stop-pending until the stop is confirmed; the start follows it.
          return { outcome: "stop-pending", why: "stops at the iteration boundary, then starts with the current lineup", recorded: false };
        }
        if (loop.stop?.kind === "interrupted") {
          return refused(ticket === null ? "the loop was interrupted: use Resume work" : `the loop was interrupted holding #${ticket.issue}: use Resume work, or give #${ticket.issue} back`);
        }
        loop.supervisor = "alive";
        loop.stop = null;
        loop.retried = false;
        note(loop, "started", now, command.action);
        if (loop.hold === null) carryOn(loop, now, "phase-start");
        else if (ticket !== null && ticket.nextPhase === null) ticket.remaining = ticket.durations[ticket.phase];
        return { outcome: "started", why: ticket === null ? "started: claims the next ticket" : `started: continues #${ticket.issue} from the start of ${ticket.nextPhase ?? ticket.phase}`, recorded: true };
      }
      case "retry": {
        if (alive || loop.stop?.kind !== "failed") return refused("nothing failed to retry");
        if (loop.retried) return refused("the retry of this failure is already used");
        loop.stop = null;
        loop.retried = true;
        return { outcome: "applied", why: "the failure is cleared: start the loop to retry", recorded: true };
      }
      case "release": {
        if (command.issue === null) return refused("name the issue to give back");
        if (alive) return refused("the loop is running; stop it first");
        if (ticket === null || ticket.issue !== command.issue) return refused(`${loop.name} holds no claim on #${command.issue}`);
        ready.unshift({ issue: ticket.issue, title: ticket.title, filedAt: ticket.filedAt });
        loop.ticket = null;
        return { outcome: "applied", why: `#${command.issue} is back at the front of the ready queue`, recorded: true };
      }
      case "abandon": {
        const at = loop.staleLeases.findIndex((lease) => lease.issue === command.issue);
        if (command.issue === null || at < 0) return refused(`no stale lease on #${command.issue ?? "?"}`);
        const [lease] = loop.staleLeases.splice(at, 1);
        const filedAt = MAIN_RED_SINCE - 2 * HOUR * (INITIAL_OPEN - (lease!.issue - FIRST_ISSUE));
        ready.unshift({ issue: lease!.issue, title: lease!.title, filedAt });
        return { outcome: "applied", why: `#${command.issue} is back at the front of the ready queue`, recorded: true };
      }
      case "arm-gate": {
        if (command.phase === null) return refused("name the phase to gate");
        if (loop.gates.some((gate) => gate.phase === command.phase)) return refused(`a gate before ${command.phase} is already armed`);
        loop.gates.push({ phase: command.phase, since: now, why: command.why });
        return { outcome: "applied", why: `gate armed before ${command.phase}`, recorded: true };
      }
      case "disarm-gate": {
        const at = loop.gates.findIndex((gate) => gate.phase === command.phase);
        if (command.phase === null || at < 0) return refused(`no gate armed before ${command.phase ?? "that phase"}`);
        loop.gates.splice(at, 1);
        return { outcome: "applied", why: `gate before ${command.phase} disarmed`, recorded: true };
      }
      case "retry-phase": {
        const after = loop.hold?.after;
        if (after === undefined || ticket === null) return refused("nothing to retry: the loop is not held after a phase");
        // A dead supervisor runs no phase: Redo would enter one nothing ever ends.
        if (!alive) return refused("the loop is not running");
        loop.hold = null;
        ticket.durations[after] = draw(loop, PHASE_MS[after]);
        enter(loop, after, now);
        return { outcome: "applied", why: `${after} runs again`, recorded: true };
      }
      default:
        // An action from outside the vocabulary (a stale client) is refused, never thrown.
        return refused(`unknown action ${String(command.action)}`);
    }
  };

  const issued = commands
    .map((command, order) => ({ command, order }))
    .filter(({ command }) => Number.isFinite(command.at) && command.at <= until)
    .sort((a, b) => a.command.at - b.command.at || a.order - b.order)
    .map(({ command }) => ({ ...command, at: Math.max(0, command.at) }));
  let cursor = 0;
  for (;;) {
    const command = issued[cursor];
    let soonest: LoopState | null = null;
    let soonestAt = Infinity;
    for (const loop of loops) {
      const due = dueAt(loop);
      if (due < soonestAt) {
        soonest = loop;
        soonestAt = due;
      }
    }
    // At equal times commands go first, then loops in roster order (the strict < above).
    if (command !== undefined && command.at <= soonestAt) {
      cursor += 1;
      const loop = loops.find((entry) => entry.name === command.loop);
      const seen = answered.get(command.key);
      if (seen !== undefined) {
        answers.push({ ...seen, at: command.at, outcome: "replayed", recorded: true });
        continue;
      }
      const result = apply(command, loop);
      const answer: CommandAnswer = { key: command.key, loop: command.loop, action: command.action, at: command.at, ...result, issue: command.issue };
      answered.set(command.key, answer);
      answers.push(answer);
      if (loop !== undefined && isControlCommand(command.action)) {
        loop.applied.push({ key: command.key, command: command.action, outcome: result.outcome, at: command.at, why: result.why });
      }
      continue;
    }
    if (soonest === null || soonestAt > until) break;
    if (soonest.ticket === null) claim(soonest, soonestAt);
    else boundary(soonest, soonestAt);
  }

  return { loops, ready, handoffs, answers, merged, elapsed: until };
}

/** The answer a command got in a replay (its first, before any replay of its key), or null when it was not issued yet. */
export function answerOf(replay: BadDayReplay, key: string): CommandAnswer | null {
  return replay.answers.find((answer) => answer.key === key) ?? null;
}
