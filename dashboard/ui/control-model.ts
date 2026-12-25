/**
 * Which loop controls apply, and where each one is posted, kept out of the
 * `Controls` component so the rules can be tested without rendering. The
 * component calls `controlsFor` once and gates every button and menu item on
 * its fields; nothing here fetches or reads the clock.
 */
import type {
  CheckoutReport,
  ClaimView,
  ControlCommand,
  ControlResult,
  ControlView,
  DashboardLoop,
  Phase,
  RestartResult,
  ResumeWorkResult,
  StartResult,
  StopNowResult,
} from "../contracts";
import { CONTROL_COMMANDS, ROLE_PANELS } from "../contracts";
import type { CommandError, CommandPath } from "./command-model";

/** Every button on the loop page: the channel's commands, plus start, restart, Stop now and Resume work. */
export type Action = ControlCommand | "start" | "restart" | "stop-now" | "resume-work";

/** The two commands that act on one claim, and so name its ticket. */
export type ClaimAction = "abandon" | "release";

export type Answer = ControlResult | StartResult | RestartResult | StopNowResult | ResumeWorkResult | { failed: CommandError };

/** Where a pause or stop applies. The loop's default is the next iteration; the split buttons offer the next phase. */
export type Scope = "iteration" | "phase";

/** The request field a scope is sent as: nothing for the default. */
export const scoped = (scope: Scope): Record<string, unknown> => (scope === "phase" ? { scope: "phase" } : {});

/**
 * Where each action is posted. The channel's commands go to `/api/control`;
 * start, restart, Stop now and Resume work to their own routes. Every command
 * but start and Resume work names the run the page last observed, so one
 * aimed at a replaced run comes back `needs-reconfirmation` instead of
 * stopping a supervisor nobody saw.
 */
export function requestFor(entry: DashboardLoop, action: Action, body: Record<string, unknown>): [CommandPath, Record<string, unknown>] {
  const run = entry.run === null ? {} : { run: entry.run };
  if (action === "start") return ["/api/start", { loop: entry.loop }];
  if (action === "restart") return ["/api/restart", { loop: entry.loop, ...run, ...body }];
  if (action === "stop-now") return ["/api/stop-now", { loop: entry.loop, ...run, ...body }];
  if (action === "resume-work") return ["/api/resume-work", { loop: entry.loop }];
  return ["/api/control", { loop: entry.loop, action, ...run, ...body }];
}

/** What a loop page may offer right now, from the observer and the control view. */
export interface LoopControls {
  live: boolean;
  gone: boolean;
  hold: ControlView["hold"];
  /** The control view's stop, when it is an interrupted one; its details show in the recovery panel. */
  stopped: NonNullable<ControlView["stop"]> | null;
  phases: boolean;
  /**
   * Held for a decision at a gate that is still armed before this phase: the
   * hold can be approved and the gate disarmed in one go ("Continue and stop
   * asking before …"). Null when there is no such gate to disarm.
   */
  stopAsking: Phase | null;
  interrupted: boolean;
  ticket: number | null;
  canStart: boolean;
  canPause: boolean;
  canResume: boolean;
  canDecide: boolean;
  retryable: Phase | null;
  canStop: boolean;
  canRestart: boolean;
  canRetry: boolean;
  releasable: ClaimView[];
  abandonable: ClaimView[];
  recoverable: { claim: ClaimView; action: ClaimAction }[];
  /** A live loop whose control view has not been read: nothing can be offered yet. */
  unavailable: boolean;
  /** The decision gates can be armed or disarmed: the view is read, the loop has a checkout and runs phases. */
  canGate: boolean;
  /** A loop with no checkout: the card's menu sends the operator to its page to create one. */
  canCreateCheckout: boolean;
  /** A command's answer can be re-issued against the run the loop holds now; never without a checkout. */
  canReissue: boolean;
  /**
   * The "No action applies" / "No checkout to act on" line shows: no control
   * and no recovery is offered. Restart is not counted, since it is offered
   * exactly when Stop is; an interruption is, since its recovery panel shows.
   */
  nothingApplies: boolean;
}

/** The controls a loop page offers. */
export function controlsFor(entry: DashboardLoop, status: ControlView | null): LoopControls {
  const live = entry.supervisor === "alive";
  const hold = status?.hold ?? null;
  // Recovery needs a supervisor that is either there to apply it or known to
  // be gone, so the page applies it; one it cannot see would leave the
  // command for a new run, which refuses it as naming a replaced one.
  const gone = entry.supervisor === "dead";
  // Stopped now: the recovery panel offers Resume work and Release instead of a plain Start.
  const stopped = status?.stop?.kind === "interrupted" ? status.stop : null;
  const interrupted = entry.present && gone && (stopped !== null || entry.stopReason?.kind === "interrupted");
  const ticket = stopped?.issue ?? null;
  // A role that runs no phases has no phase to pause before, stop at, retry or
  // gate: the supervisor would never reach a boundary to honour them at. The
  // controls are hidden rather than offered and ignored.
  const phases = ROLE_PANELS[entry.role].phases;
  const canStart = entry.present && !live && !interrupted;
  const canPause = live && status !== null && hold === null;
  const canResume = live && hold?.kind === "pause";
  const canDecide = live && hold?.kind === "approval";
  // Held at a phase boundary: the phase just finished can be run again, in a fresh session.
  const retryable = phases && live && hold?.phase !== undefined ? (hold?.after ?? null) : null;
  // Only a gate armed before the held phase can be disarmed from the hold.
  const heldBefore = canDecide ? (hold?.phase ?? null) : null;
  const stopAsking = heldBefore !== null && (status?.gates ?? []).some((gate) => gate.phase === heldBefore) ? heldBefore : null;
  const canStop = live;
  const canRestart = live;
  // Only a failure is retried; the loop refuses any other ending.
  const canRetry = entry.present && gone && entry.stopReason?.kind === "failed";
  // A run gives up only its own claim, lapsed or not, and only while no
  // supervisor is working it.
  const releasable =
    entry.present && gone && entry.run !== null
      ? entry.claims.filter((claim) => (claim.status === "active" || claim.status === "expired") && claim.run === entry.run)
      : [];
  // Only a lapsed claim may be taken back; the loop refuses a live one, naming its expiry.
  // The run's own lapsed claim is released rather than abandoned.
  const abandonable =
    entry.present && entry.supervisor !== "unknown"
      ? entry.claims.filter((claim) => claim.status === "expired" && !releasable.includes(claim))
      : [];
  const recoverable = [
    ...abandonable.map((claim) => ({ claim, action: "abandon" as const })),
    // The interrupted ticket is offered in the recovery panel, beside Resume work.
    ...releasable
      .filter((claim) => !(interrupted && claim.issue === ticket))
      .map((claim) => ({ claim, action: "release" as const })),
  ];
  const unavailable = live && status === null;
  const canGate = status !== null && entry.present && phases;
  const canCreateCheckout = !entry.present;
  const canReissue = entry.present;
  const nothingApplies =
    !canStart && !canPause && !canResume && !canDecide && !canStop && !canRetry && !interrupted && recoverable.length === 0;
  return {
    live,
    gone,
    hold,
    stopped,
    phases,
    stopAsking,
    interrupted,
    ticket,
    canStart,
    canPause,
    canResume,
    canDecide,
    retryable,
    canStop,
    canRestart,
    canRetry,
    releasable,
    abandonable,
    recoverable,
    unavailable,
    canGate,
    canCreateCheckout,
    canReissue,
    nothingApplies,
  };
}

/** A command on its way: what was sent, so its button can say so. */
export type Pending = { action: Action; body: Record<string, unknown> };

/**
 * A destructive action waiting for the operator to confirm it in the dialog.
 * Stop, Stop now, Restart and giving a claim back all confirm the same way:
 * one dialog, a plain consequence, what stays in the worktree, an optional
 * reason. `claim` is a release or an abandon: the page calls both "give back"
 * and the action says which one the loop is sent. `deny` is Stop loop on a
 * held agent: a phone asks first, the desktop sends it at once.
 */
export type Confirm =
  | { kind: "stop"; scope: Scope }
  | { kind: "stop-now" }
  | { kind: "restart" }
  | { kind: "deny" }
  | { kind: "claim"; action: ClaimAction; issue: number };

/**
 * The loop controls' transient state: what is waiting for confirmation, what
 * is on its way and what the last command said back. It lives here, beside
 * `controlsFor`, so the rules that reset a confirmation when another opens
 * are cases of one reducer instead of setters each click handler has to
 * remember.
 */
export interface ControlsState {
  pending: Pending | null;
  /** The confirmation dialog's subject; null while it is closed. */
  confirm: Confirm | null;
  /** The operator's reason, typed in the confirmation dialog. */
  why: string;
  /** What the worktree holds, read when a confirmation opens so the dialog can say what stays. */
  checkout: CheckoutReport | { failed: string } | null;
  /** What an interrupted loop left in its worktree, as the recovery panel shows it. */
  recovery: CheckoutReport | { failed: string } | null;
  last: Answer | null;
  /** The body the last answered command was sent with: its scope, phase or ticket, for its headline and re-issue. */
  lastBody: Record<string, unknown> | null;
  /** Whether the operator has seen `last` where answers are drawn: a phone's sheet may be closed before it comes. */
  seen: boolean;
  /** Remote only: the command is with the machine and has not been applied yet. */
  queued: boolean;
}

export const INITIAL_CONTROLS: ControlsState = {
  pending: null,
  confirm: null,
  why: "",
  checkout: null,
  recovery: null,
  last: null,
  lastBody: null,
  seen: false,
  queued: false,
};

/** The defaults, overlaid by a seed: `useReducer`'s init, and the states gallery's starting points. */
export function initialControls(seed: Partial<ControlsState> = {}): ControlsState {
  return { ...INITIAL_CONTROLS, ...seed };
}

export type ControlsEvent =
  | { type: "open-confirm"; confirm: Confirm }
  | { type: "close-confirm" }
  | { type: "edit-why"; text: string }
  | { type: "send"; action: Action; body: Record<string, unknown> }
  | { type: "answer"; answer: Answer }
  | { type: "failed"; error: CommandError }
  // The operator cancelled the send: nothing to show, so the last answer stays (#336).
  | { type: "cancelled" }
  | { type: "queued" }
  | { type: "seen" }
  | { type: "checkout-read"; report: CheckoutReport }
  | { type: "checkout-failed"; message: string }
  | { type: "recovery-reading" }
  | { type: "recovery-read"; report: CheckoutReport }
  | { type: "recovery-failed"; message: string }
  | { type: "dismiss" }
  | { type: "reissue" };

/** What re-issuing the last answer does: reopen a destructive confirmation, or send the command again. */
export type Reissue = { kind: "confirm"; confirm: Confirm } | { kind: "send"; action: Action; body: Record<string, unknown> } | null;

/** The fields a command's body carries that are about the command, not the run it was aimed at. */
function resendable(body: Record<string, unknown> | null): Record<string, unknown> {
  if (body === null) return {};
  const { run: _run, reconfirm: _reconfirm, ...rest } = body;
  return rest;
}

/**
 * What the last answer's re-issue does, or null when it has none (a failure,
 * or a start, restart, Stop now or Resume work answer, which show no re-issue).
 * WHY a helper rather than a state field: the reducer cannot send, so the
 * renderer reads `reissueOf(last, lastBody)` before dispatching `reissue` and
 * calls its own send for the `send` kind; the reducer handles the confirm
 * kind with the same helper, so both sides agree on which is which.
 */
export function reissueOf(last: Answer | null, lastBody: Record<string, unknown> | null = null): Reissue {
  if (last === null || !("action" in last)) return null;
  if (last.action === "start" || last.action === "restart-to-apply" || last.action === "stop-now" || last.action === "resume-work") {
    return null;
  }
  // The destructive ones still ask first, at the scope they were sent with.
  if (last.action === "stop") return { kind: "confirm", confirm: { kind: "stop", scope: lastBody?.scope === "phase" ? "phase" : "iteration" } };
  if ((last.action === "abandon" || last.action === "release") && last.issue !== null) {
    return { kind: "confirm", confirm: { kind: "claim", action: last.action, issue: last.issue } };
  }
  return { kind: "send", action: last.action, body: resendable(lastBody) };
}

/** The loop controls' transitions. Pure: the fetches stay in the component, which dispatches what they read. */
export function controlsReducer(state: ControlsState, event: ControlsEvent): ControlsState {
  switch (event.type) {
    case "open-confirm":
      // The worktree is read again for each opening, so the last report is
      // cleared until it lands, and a reason typed for another action is not
      // carried over to this one.
      return { ...state, confirm: event.confirm, why: "", checkout: null };
    case "close-confirm":
      return { ...state, confirm: null };
    case "edit-why":
      return { ...state, why: event.text };
    case "send":
      return { ...state, confirm: null, why: "", pending: { action: event.action, body: event.body } };
    case "answer":
      return { ...state, last: event.answer, lastBody: state.pending?.body ?? null, seen: false, pending: null, queued: false };
    case "failed":
      return { ...state, last: { failed: event.error }, lastBody: state.pending?.body ?? null, seen: false, pending: null, queued: false };
    case "cancelled":
      // A cancel is the operator's own doing, not a failure: the send ends and
      // what was on screen before it stays.
      return { ...state, pending: null, queued: false };
    case "queued":
      return { ...state, queued: true };
    case "seen":
      // The same object when nothing changes, so an effect that reports it does not draw again.
      return state.seen ? state : { ...state, seen: true };
    case "checkout-read":
      return { ...state, checkout: event.report };
    case "checkout-failed":
      return { ...state, checkout: { failed: event.message } };
    case "recovery-reading":
      return { ...state, recovery: null };
    case "recovery-read":
      return { ...state, recovery: event.report };
    case "recovery-failed":
      return { ...state, recovery: { failed: event.message } };
    case "dismiss":
      return { ...state, last: null };
    case "reissue": {
      const next = reissueOf(state.last, state.lastBody);
      const cleared = { ...state, last: null };
      if (next?.kind === "confirm") return controlsReducer(cleared, { type: "open-confirm", confirm: next.confirm });
      // A plain command is sent by the renderer, which read `reissueOf` first.
      return cleared;
    }
  }
}

/**
 * Whether a command in a chain (Retry & start, Continue and stop asking)
 * landed well enough for the next one to be sent. Only an applied or
 * replayed command does: a deferred retry has not cleared the failure yet,
 * and starting over it would run the loop into the same stop. With
 * `recorded`, an applied command must also have been read back from the
 * loop's record: a retry only queued for a dead supervisor names the old
 * run, which the started one would refuse, leaving the failure in place.
 */
export function chainContinues(answer: Answer, { recorded = false }: { recorded?: boolean } = {}): boolean {
  if ("failed" in answer) return false;
  if (!("action" in answer)) return false;
  if (answer.outcome === "replayed") return true;
  return answer.outcome === "applied" && (!recorded || !("recorded" in answer) || answer.recorded);
}

const phaseIn = (body: Record<string, unknown> | null): string | null => (typeof body?.phase === "string" ? body.phase : null);
const boundary = (body: Record<string, unknown> | null): string => (body?.scope === "phase" ? "this phase" : "this iteration");

/** What each command is called: on the buttons that send it, and in its answer's headline. */
export const COMMAND_LABEL: Record<ControlCommand, string> = {
  pause: "Pause",
  resume: "Resume",
  stop: "Stop",
  approve: "Continue",
  deny: "Stop loop",
  "arm-gate": "Ask before",
  "disarm-gate": "Stop asking",
  retry: "Retry",
  abandon: "Give back",
  release: "Give back",
  "retry-phase": "Redo",
};

/**
 * The headline of a channel command's answer, in the operator's words rather
 * than the channel's: "Pausing after this iteration…" while the loop has not
 * read it back, "Will pause after this iteration" once it has. `body` is what
 * the command was sent with, for its scope, phase or ticket. `hint` adds what
 * the headline cannot say on its own.
 */
export function headlineOf(result: ControlResult, body: Record<string, unknown> | null): { title: string; hint: string | null } {
  const phase = phaseIn(body) ?? "the phase";
  const ticket = result.issue !== null ? `#${result.issue}` : "the ticket";
  const noun = COMMAND_LABEL[result.action];
  switch (result.outcome) {
    case "applied": {
      const progress: Record<ControlCommand, string> = {
        pause: `Pausing after ${boundary(body)}…`,
        resume: "Resuming…",
        stop: `Stopping after ${boundary(body)}…`,
        approve: "Continuing…",
        deny: "Stopping the loop…",
        "arm-gate": `Asking before ${phase} from now on…`,
        "disarm-gate": `No longer asking before ${phase}…`,
        retry: "Retry requested…",
        abandon: `Giving ${ticket} back…`,
        release: `Giving ${ticket} back…`,
        "retry-phase": "Redoing the last phase…",
      };
      const done: Record<ControlCommand, string> = {
        pause: `Will pause after ${boundary(body)}`,
        resume: "Resumed",
        stop: `Will stop after ${boundary(body)}`,
        approve: "Continued",
        deny: "Stopped the loop",
        "arm-gate": `Asks before ${phase}`,
        "disarm-gate": `No longer asks before ${phase}`,
        retry: "Retry recorded",
        abandon: `Gave ${ticket} back`,
        release: `Gave ${ticket} back`,
        "retry-phase": "Redo recorded",
      };
      if (!result.recorded) {
        // A retry is sent only by Retry & start, which waits for it to be recorded before starting.
        const hint = result.action === "retry"
          ? "Start was not sent: start the loop once the retry is recorded."
          : "The loop picks it up at its next check.";
        return { title: progress[result.action], hint };
      }
      return { title: done[result.action], hint: result.action === "retry" ? "It runs the next time the loop starts." : null };
    }
    case "replayed":
      return { title: `${noun}: already done`, hint: null };
    case "deferred":
      return { title: `${noun}: waiting for the loop to accept it`, hint: null };
    case "refused":
      return { title: `${noun} refused`, hint: null };
    case "needs-reconfirmation":
      return { title: "The loop restarted since this page loaded", hint: `${noun} was not sent: a new run holds the loop now.` };
    case "not-for-this-loop":
      return { title: `${noun} went to the wrong loop`, hint: null };
  }
}

/** A command's outcome as a tone. */
export const OUTCOME_TONE: Record<ControlResult["outcome"], "good" | "neutral" | "info" | "warn" | "bad"> = {
  applied: "good",
  replayed: "neutral",
  deferred: "info",
  refused: "bad",
  "needs-reconfirmation": "warn",
  "not-for-this-loop": "bad",
};

/**
 * The tone of one answer, wherever it is drawn. A command the loop has not
 * read back yet is info, not good: nothing has happened. For a stop, the
 * confirmation says more than `recorded` does.
 */
export function resultTone(result: ControlResult): (typeof OUTCOME_TONE)[ControlResult["outcome"]] {
  if (result.outcome !== "applied") return OUTCOME_TONE[result.outcome];
  if (result.stop) return ({ confirmed: "good", pending: "info", unreachable: "warn" } as const)[result.stop.confirmation];
  return result.recorded ? "good" : "info";
}

const CONTROL_COMMAND_SET: ReadonlySet<string> = new Set<string>(CONTROL_COMMANDS);

/** The button that sends a command again to the run that replaced the one it was aimed at. */
export const NEW_RUN_LABEL: Record<ControlCommand, string> = {
  pause: "Pause the new run",
  resume: "Resume the new run",
  stop: "Stop the new run…",
  approve: "Continue the new run",
  deny: "Stop the new run",
  "arm-gate": "Ask the new run",
  "disarm-gate": "Tell the new run",
  retry: "Retry on the new run",
  abandon: "Give it back from the new run…",
  release: "Give it back from the new run…",
  "retry-phase": "Redo on the new run",
};

/**
 * Whether the control view now shows what the last answer promised, so its
 * notice can give way to the state it led to: a pause to the Paused panel
 * (with Resume in it), a decision or a resume to the loop moving on, a gate
 * to its pill. Only an applied command settles; anything else stays on screen
 * until dismissed.
 */
export function settledBy(last: Answer | null, lastBody: Record<string, unknown> | null, status: ControlView | null): boolean {
  if (last === null || status === null || !("action" in last) || !("outcome" in last)) return false;
  if (!CONTROL_COMMAND_SET.has(last.action) || last.outcome !== "applied") return false;
  // A run that replaced the one the command reached proves nothing about it.
  if (last.run && status.run && last.run !== status.run) return false;
  const hold = status.hold;
  const phase = phaseIn(lastBody);
  switch (last.action as ControlCommand) {
    case "pause":
      return hold?.kind === "pause";
    case "resume":
    case "approve":
    case "deny":
    case "retry-phase":
      return hold === null;
    case "stop":
      // The control view's own stop notice ("Stop pending") takes over.
      return status.stop !== null;
    case "arm-gate":
      return phase !== null && status.gates.some((gate) => gate.phase === phase);
    case "disarm-gate":
      return phase !== null && !status.gates.some((gate) => gate.phase === phase);
    default:
      return false;
  }
}

