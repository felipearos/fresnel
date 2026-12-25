/**
 * What the first screen of a loop's page says on a phone (#1009), without
 * drawing it: the loop's notices, most urgent first, and what it is doing now.
 * Ages and times stay ISO, or go through the caller's formatter, so this model
 * reads neither the clock nor the locale.
 */
import type { ActorView, CheckoutReport, ControlView, DashboardLoop, LoopRetryView, RunnerFailureView } from "../contracts";
import type { Tone } from "./agents-model";
import { controlsFor, type LoopControls } from "./control-model";
import { plural } from "./doctor-model";
import { retryLine } from "./retry-model";

/** In the order the notices are listed. */
export type NoticeKind =
  | "waiting"
  | "failed"
  | "interrupted"
  | "paused"
  | "no-checkout"
  | "control-unreadable"
  | "channel-degraded"
  | "given-up"
  | "state-record"
  | "agents-unknown"
  | "stop-pending"
  | "deferred"
  | "old-lineup"
  | "stuck"
  | "retrying"
  | "earlier-failure"
  | "ended";

export interface LoopNotice {
  /** Stable across polls; the kind, plus the command's key where there can be several. */
  id: string;
  kind: NoticeKind;
  tone: Tone;
  title: string;
  /** ISO, for its age. */
  at: string | null;
  reason: string;
  /** Short tags, such as "before finish" or "iteration 11". */
  facts: string[];
  hint: string | null;
}

/** A notice with only what it has to say; the rest is empty. */
const notice = (kind: NoticeKind, tone: Tone, title: string, reason: string, more: Partial<LoopNotice> = {}): LoopNotice => ({
  id: kind,
  kind,
  tone,
  title,
  at: null,
  reason,
  facts: [],
  hint: null,
  ...more,
});

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The hold as a notice. A hold a dead supervisor left behind is not a wait: nobody is there to be answered. */
function holdNotice(entry: DashboardLoop, status: ControlView | null, controls: LoopControls): LoopNotice | null {
  const { hold, live, canDecide, retryable } = controls;
  if (hold === null || !live) return null;
  const gate = hold.gate ? [`${hold.gate} gate`] : [];
  const hint =
    [
      canDecide ? "Stop loop ends this run as blocked." : null,
      retryable ? `Redo runs ${retryable} again in a fresh session, then goes on to ${hold.phase}.` : null,
    ]
      .filter(Boolean)
      .join(" ") || null;
  if (hold.kind === "pause") {
    return notice("paused", "warn", hold.phase ? `Paused before ${hold.phase}` : "Paused", hold.why, { at: hold.since, facts: gate, hint });
  }
  return notice("waiting", "warn", `${entry.loop} is waiting for you`, status?.pendingApprovals[0]?.question ?? hold.why, {
    at: hold.since,
    facts: [...(hold.phase ? [`before ${hold.phase}`] : []), ...gate],
    hint,
  });
}

const runnerFacts = (failure: RunnerFailureView): string[] => [
  failure.kind,
  failure.stage,
  ...(failure.iteration !== null ? [`iteration ${failure.iteration}`] : []),
  ...(failure.visibility === "post-hoc" ? ["found after the run"] : []),
];

/** One failure is one notice: the stop reason tells it, and the runner's own record only when there is none. */
function failedNotice(entry: DashboardLoop, controls: LoopControls): LoopNotice | null {
  if (entry.stopReason?.kind === "failed") {
    return notice("failed", "bad", "Failed", entry.stopReason.why, {
      at: entry.stopReason.at,
      facts: [...(entry.issue !== null ? [`#${entry.issue}`] : []), ...(entry.retry ? [`retried for ${entry.retry.cause}`] : [])],
      // It names two buttons, so it shows only where they do.
      hint: controls.canRetry
        ? "Retry & start clears the failure and runs the loop again. Start without retry starts it over the recorded failure."
        : null,
    });
  }
  const { state, reason, current } = entry.runnerFailure;
  // A loop that stopped for another reason leads with that one, whose buttons it needs.
  if (state !== "failed" || reason === null || !current || entry.stopReason !== null) return null;
  return notice("failed", "bad", "Runner failure", reason.summary, { at: reason.at, facts: runnerFacts(reason) });
}

function interruptedNotice(entry: DashboardLoop, controls: LoopControls): LoopNotice | null {
  const { interrupted, stopped, ticket } = controls;
  const recorded = entry.stopReason?.kind === "interrupted" ? entry.stopReason : null;
  if (!interrupted && recorded === null) return null;
  return notice(
    "interrupted",
    "warn",
    ticket !== null ? `${entry.loop} was stopped mid-ticket` : `${entry.loop} was stopped mid-iteration`,
    stopped?.why ?? recorded?.why ?? "stopped now",
    {
      at: stopped?.at ?? recorded?.at ?? null,
      facts: [
        ...(stopped !== null && stopped.iteration !== null ? [`iteration ${stopped.iteration}`] : []),
        ...(ticket !== null ? [`#${ticket} claimed`] : []),
      ],
      hint: interrupted
        ? "Picking up starts the loop again in this worktree, on the same branch and claim; it never resets to the base branch. Giving the ticket back frees it for any loop and keeps the branch and its commits."
        : null,
    },
  );
}

/** What the control channel says of itself. The next try is not a fact here: it is a time, and only the caller can word one. */
function channelNotice(entry: DashboardLoop, status: ControlView | null): LoopNotice | null {
  if (status === null || !entry.present) return null;
  const { state, why, since } = status.channel;
  if (state === "unreachable") {
    return notice(
      "control-unreadable",
      "warn",
      "Control record unreadable",
      why ?? "The loop's control record could not be read, so holds and stops are unknown.",
    );
  }
  if (state !== "degraded") return null;
  return notice("channel-degraded", "warn", "Control channel degraded", why ?? "", {
    at: since,
    hint: "Commands sent now are deferred until the channel recovers.",
  });
}

/** A stop that was sent and has not happened yet. */
function stopNotice(status: ControlView | null): LoopNotice | null {
  const stop = status?.stop ?? null;
  if (stop === null || stop.confirmation === "confirmed") return null;
  const pending = stop.confirmation === "pending";
  return notice("stop-pending", pending ? "info" : "warn", pending ? "Stop pending" : "Stop unreachable", stop.why, {
    at: stop.at,
    facts: [`${stop.kind} stop`],
    hint: pending ? "The loop stops at its next iteration boundary." : "The supervisor could not be reached to confirm it.",
  });
}

function retryNotice(retry: LoopRetryView | undefined): LoopNotice | null {
  const line = retryLine(retry);
  if (line === null) return null;
  // The attempt and the next time are `retryWords`', which the caller draws under it.
  return notice("retrying", "warn", line.next.kind === "spent" ? "Retries spent" : "Retrying", `for ${line.cause}`);
}

function endedNotice({ stopReason }: DashboardLoop): LoopNotice | null {
  if (stopReason?.kind !== "blocked" && stopReason?.kind !== "completed") return null;
  const blocked = stopReason.kind === "blocked";
  return notice("ended", blocked ? "warn" : "neutral", blocked ? "Blocked" : "Completed", stopReason.why, { at: stopReason.at });
}

/** Everything the page has to say about the loop, in `NoticeKind`'s order: the first is drawn in full. */
export function loopNotices({
  entry,
  status,
  staleLineup,
}: {
  entry: DashboardLoop;
  status: ControlView | null;
  staleLineup: boolean;
}): LoopNotice[] {
  const controls = controlsFor(entry, status);
  const hold = holdNotice(entry, status, controls);
  const failed = failedNotice(entry, controls);
  const beside = entry.runnerFailure.state === "failed" ? entry.runnerFailure : null;
  const { recoverable } = controls;
  const listed: (LoopNotice | null | false)[] = [
    hold?.kind === "waiting" && hold,
    failed,
    interruptedNotice(entry, controls),
    hold?.kind === "paused" && hold,
    !entry.present &&
      notice(
        "no-checkout",
        "neutral",
        "No checkout is attributed to this loop",
        "It is on the roster, but no registered worktree carries its record or name. Nothing about it is known.",
      ),
    // One slot for two kinds: the channel is in one state at a time.
    channelNotice(entry, status),
    ...(status?.givenUp ?? []).map((gone) =>
      notice("given-up", "bad", `${gone.command} given up after ${gone.attempts} attempts`, gone.remedy, { id: `given-up-${gone.key}`, at: gone.at }),
    ),
    entry.stateProblem !== null &&
      notice(
        "state-record",
        "warn",
        `State record ${entry.stateProblem}`,
        "Status is derived from live presence only until the loop writes a readable record.",
      ),
    entry.present &&
      entry.presence === null &&
      notice(
        "agents-unknown",
        "warn",
        "Agents unknown",
        entry.presenceProblem === "unattributed"
          ? "The observer read this worktree but did not attribute it to this loop, so its agents are not shown."
          : "The observer could not read this worktree, so only the durable record is shown.",
      ),
    stopNotice(status),
    ...(status?.deferrals ?? []).map((deferral) =>
      notice("deferred", "info", `${deferral.command} deferred`, "Waiting for the loop to accept it.", {
        id: `deferred-${deferral.key}`,
        at: deferral.since,
        facts: [`attempt ${deferral.attempts}`],
      }),
    ),
    staleLineup &&
      notice(
        "old-lineup",
        "info",
        "Running with the previous lineup",
        "The saved lineup changed the orchestrator; this run started before that.",
        { hint: "The orchestrator reads the lineup only when the loop starts." },
      ),
    recoverable.length > 0 &&
      notice(
        "stuck",
        "neutral",
        controls.interrupted ? "Other tickets stuck on this loop" : "Tickets stuck on this loop",
        recoverable.map(({ claim }) => `#${claim.issue}`).join(", "),
        { hint: "Giving a ticket back frees it for any loop. The branch and its commits are kept." },
      ),
    failed === null && retryNotice(entry.retry),
    failed === null &&
      beside !== null &&
      beside.reason !== null &&
      notice("earlier-failure", "neutral", beside.current ? "Runner failure" : "Earlier runner failure", beside.reason.summary, {
        at: beside.reason.at,
        facts: runnerFacts(beside.reason),
        hint: beside.current ? null : "The loop carried on past it.",
      }),
    endedNotice(entry),
  ];
  return listed.filter((item): item is LoopNotice => item !== null && item !== false);
}

/** The loop's status word. A held loop is still "running" to the observer; the word says what the operator needs to know. */
export function shownStatus(entry: DashboardLoop, status: ControlView | null): string {
  const hold = status?.hold?.kind;
  if ((entry.loopStatus !== "running" && entry.loopStatus !== "idle") || !hold) return entry.loopStatus;
  return hold === "pause" ? "paused" : "waiting";
}

/** The retry schedule in one sentence; `time` words the next attempt's time. */
export function retryWords(retry: LoopRetryView, time: (iso: string) => string): string {
  const line = retryLine(retry);
  if (line === null) return "";
  return line.next.kind === "spent"
    ? `Retries spent after attempt ${line.attempt}. Press Start once the cause is fixed.`
    : `Retrying, attempt ${line.attempt}, next at ${time(line.next.at)}`;
}

/** What an interrupted loop left in its worktree, in one line; null while it is being read. */
export function leftBehind(recovery: CheckoutReport | { failed: string } | null): string {
  if (recovery === null) return "Reading the worktree…";
  if ("failed" in recovery) return `The worktree could not be read: ${recovery.failed}`;
  const { readable, changes, unpushed } = recovery;
  const parts: string[] = [];
  // A part git could not say is named as unknown: left out, it would read as nothing there.
  if (!readable) parts.push("uncommitted changes unknown");
  else if (changes.length > 0) parts.push(plural(changes.length, "uncommitted change"));
  if (unpushed === null) parts.push("unpushed commits unknown");
  else if (unpushed.length > 0) parts.push(plural(unpushed.length, "unpushed commit"));
  return parts.length === 0 ? "Nothing uncommitted or unpushed" : sentence(parts.join(", "));
}

export interface NowView {
  label: "Now" | "Last seen";
  at: string | null;
  title: string | null;
  phase: { index: number; total: number } | null;
  action: string;
  warning: string | null;
}

/** The newest of these actors that has said what it did. */
function newestActing(actors: readonly ActorView[]): (ActorView & { lastAction: string }) | null {
  const when = (actor: ActorView): number => Date.parse(actor.activityAt ?? actor.startedAt ?? "") || 0;
  return actors
    .filter((actor): actor is ActorView & { lastAction: string } => Boolean(actor.lastAction))
    .reduce<(ActorView & { lastAction: string }) | null>((newest, actor) => (newest === null || when(actor) > when(newest) ? actor : newest), null);
}

/** What the loop does now, or did last. Never why it failed: the failed notice already tells it. */
export function nowView(entry: DashboardLoop, showPhase: boolean): NowView | null {
  const { presence } = entry;
  if (presence === null) return null;
  const { step, phase } = presence;
  const live = presence.status === "running" && presence.supervisor === "alive";
  const inPhase = showPhase && phase.index > 0;
  const name = sentence(phase.label);
  // A step that only says the phase again tells nothing the title does not.
  const repeats = step !== null && step.action.trim().toLowerCase() === phase.label.trim().toLowerCase();
  const actor = step === null ? newestActing(entry.actors) : repeats ? newestActing(entry.actors.filter(({ stage }) => stage === step.stage)) : null;
  const doing = actor !== null ? { stage: actor.stage, action: actor.lastAction } : step;
  return {
    label: live ? "Now" : "Last seen",
    at: live ? entry.heartbeat : (entry.lastEvent?.at ?? entry.heartbeat),
    title: !showPhase ? null : inPhase ? `${name}, phase ${phase.index} of ${phase.total}` : name,
    phase: inPhase ? { index: phase.index, total: phase.total } : null,
    // An idle loop does wait; one that stopped or is held does not, and its last event is what was seen of it.
    action: doing !== null ? `${doing.stage}: ${doing.action}` : !live && presence.status !== "idle" && entry.lastEvent !== null ? entry.lastEvent.name : "Waiting for activity",
    warning: presence.warning,
  };
}
