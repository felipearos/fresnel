/**
 * What an agent offers on a phone (#997): the actions of its sheet, the
 * one the sheet leads with, and what line two says while a command's answer
 * waits to be read. Pure: `controlsFor` decides what applies, `menuOf` puts it
 * in the order the card's long-press menu has, and the phone's list is made
 * from that menu, so the two can never offer different things.
 */
import type { DashboardLoop, Phase } from "../contracts";
import { type Action, type Answer, type Confirm, type ControlsState, type LoopControls, COMMAND_LABEL, scoped } from "./control-model";

/** The icons the menu draws, by what they mean; the component owns the drawings. */
export type MenuIcon = "retry" | "play" | "undo" | "check" | "x" | "pause" | "stop" | "zap" | "restart" | "activity" | "settings" | "folder";

export type MenuRun =
  | { kind: "send"; action: Action; body?: Record<string, unknown> }
  /** Retry, then start once the retry is recorded. */
  | { kind: "retry-start" }
  /** Approve, then disarm the gate before `phase`. */
  | { kind: "stop-asking"; phase: Phase }
  | { kind: "confirm"; confirm: Confirm }
  /** The loop's own page. */
  | { kind: "page" }
  | { kind: "models" };

export interface MenuItem {
  id: string;
  label: string;
  /** Its label outside its submenu, where the submenu's own word is gone. */
  full?: string;
  icon: MenuIcon;
  run: MenuRun;
  red?: boolean;
}

export interface MenuSub {
  id: string;
  label: string;
  icon: MenuIcon;
  red?: boolean;
  items: (MenuItem | "separator")[];
}

export type MenuEntry = MenuItem | MenuSub | "separator" | { note: string };

const send = (action: Action, body?: Record<string, unknown>): MenuRun => (body === undefined ? { kind: "send", action } : { kind: "send", action, body });
const ask = (confirm: Confirm): MenuRun => ({ kind: "confirm", confirm });

/** The long-press menu: what the loop's state asks for first, the page links and Models last. */
export function menuOf(controls: LoopControls): MenuEntry[] {
  const { canRetry, canStart, interrupted, ticket, recoverable, canDecide, stopAsking, canResume, retryable, canPause, canStop, canRestart, phases } = controls;
  const menu: MenuEntry[] = [];

  if (canRetry) {
    menu.push(
      { id: "retry-start", label: "Retry & start", icon: "retry", run: { kind: "retry-start" } },
      { id: "start", label: "Start without retry", icon: "play", run: send("start") },
    );
  }
  if (canStart && !canRetry) menu.push({ id: "start", label: "Start", icon: "play", run: send("start") });
  if (interrupted) menu.push({ id: "resume-work", label: "Pick up where it left off", icon: "play", run: send("resume-work") });
  const claims = [
    ...(interrupted && ticket !== null ? [{ action: "release" as const, issue: ticket }] : []),
    ...recoverable.map(({ claim, action }) => ({ action, issue: claim.issue })),
  ];
  for (const { action, issue } of claims) {
    menu.push({ id: `${action}-${issue}`, label: `Give #${issue} back…`, icon: "undo", run: ask({ kind: "claim", action, issue }) });
  }
  if (canDecide) {
    menu.push({ id: "approve", label: "Continue", icon: "check", run: send("approve") });
    if (stopAsking !== null) {
      menu.push({ id: "stop-asking", label: `Continue and stop asking before ${stopAsking}`, icon: "check", run: { kind: "stop-asking", phase: stopAsking } });
    }
  }
  if (canResume) menu.push({ id: "resume", label: "Resume", icon: "play", run: send("resume") });
  if (retryable !== null) menu.push({ id: "retry-phase", label: `Redo ${retryable}`, icon: "retry", run: send("retry-phase") });
  if (canDecide) menu.push({ id: "deny", label: "Stop loop", icon: "x", red: true, run: send("deny") });

  if (canPause && phases) {
    menu.push({
      id: "pause",
      label: "Pause",
      icon: "pause",
      items: [
        { id: "pause-iteration", label: "After this iteration", full: "Pause after this iteration", icon: "pause", run: send("pause") },
        { id: "pause-phase", label: "After this phase", full: "Pause after this phase", icon: "pause", run: send("pause", scoped("phase")) },
      ],
    });
  } else if (canPause) {
    menu.push({ id: "pause", label: "Pause", icon: "pause", run: send("pause") });
  }

  if (canStop) {
    const items: MenuSub["items"] = [
      { id: "stop-iteration", label: "After this iteration…", full: "Stop after this iteration…", icon: "stop", red: true, run: ask({ kind: "stop", scope: "iteration" }) },
    ];
    if (phases) {
      items.push({ id: "stop-phase", label: "After this phase…", full: "Stop after this phase…", icon: "stop", red: true, run: ask({ kind: "stop", scope: "phase" }) });
    }
    items.push("separator", { id: "stop-now", label: "Right now…", full: "Stop right now…", icon: "zap", red: true, run: ask({ kind: "stop-now" }) });
    if (canRestart) items.push("separator", { id: "restart", label: "Restart with current lineup…", icon: "restart", run: ask({ kind: "restart" }) });
    menu.push({ id: "stop", label: "Stop", icon: "stop", red: true, items });
  }

  if (controls.unavailable) menu.push({ note: "Controls load with the next refresh" });
  menu.push(
    "separator",
    { id: "page", label: "View details", icon: "activity", run: { kind: "page" } },
    { id: "models", label: "Models", icon: "settings", run: { kind: "models" } },
  );
  // Its page is where the request's answer can be read, so the menu only leads there.
  if (controls.canCreateCheckout) menu.push({ id: "create-checkout", label: "Create checkout on its page", icon: "folder", run: { kind: "page" } });
  return menu;
}

/** The menu's items in its order, those of a submenu in the submenu's place. */
function leavesOf(menu: MenuEntry[]): MenuItem[] {
  return menu.flatMap((entry) => {
    if (entry === "separator" || "note" in entry) return [];
    return "items" in entry ? entry.items.filter((item) => item !== "separator") : [entry];
  });
}

/** Whether an item ends the agent's work or gives something up. */
const givesUp = ({ run }: MenuItem): boolean => run.kind === "confirm" || (run.kind === "send" && run.action === "deny");

/**
 * The same menu as one flat list, for a sheet: a submenu is a second small
 * target on a phone. `last` is kept apart from `items`, so what ends or gives
 * up something is never the neighbour of what a thumb was aiming for.
 */
export function phoneMenu(controls: LoopControls): { items: MenuItem[]; last: MenuItem[] } {
  const all = leavesOf(menuOf(controls)).map(({ full, ...item }) => ({ ...item, label: full ?? item.label }));
  return { items: all.filter((item) => !givesUp(item)), last: all.filter(givesUp) };
}

/** What a phone does for an item: Stop loop asks first there, where a tap goes astray easily. */
export function askFirst(run: MenuRun): MenuRun {
  return run.kind === "send" && run.action === "deny" ? ask({ kind: "deny" }) : run;
}

/** The one action the sheet leads with, or null when its state asks for none. */
export function mainAction(entry: DashboardLoop, controls: LoopControls): MenuItem | null {
  const id = controls.canDecide
    ? "approve"
    : controls.canResume
      ? "resume"
      : controls.canRetry
        ? "retry-start"
        : controls.interrupted
          ? "resume-work"
          // A supervisor nobody can see may well be working: Start is in the menu, but not urged.
          : controls.canStart && entry.supervisor === "dead"
            ? "start"
            : null;
  return id === null ? null : (leavesOf(menuOf(controls)).find((item) => item.id === id) ?? null);
}

type Answered = Exclude<Answer, { failed: unknown }>;

/** A command's word. A restart is answered under another name than it is sent under. */
function wordFor(action: Action | Answered["action"]): string {
  switch (action) {
    case "start":
      return "Start";
    case "restart":
    case "restart-to-apply":
      return "Restart";
    case "stop-now":
      return "Stop now";
    case "resume-work":
      return "Pick up";
    default:
      return COMMAND_LABEL[action];
  }
}

/** Whether the outcome is what was asked for, now or once the loop gets to it. */
function didIt(answer: Answered): boolean {
  switch (answer.action) {
    case "start":
    case "restart-to-apply":
    case "resume-work":
      return answer.outcome === "started" || answer.outcome === "already-running";
    case "stop-now":
      return answer.outcome === "interrupted";
    default:
      return answer.outcome === "applied" || answer.outcome === "replayed" || answer.outcome === "deferred";
  }
}

/**
 * Line two of a row whose sheet was closed before its command's answer came:
 * without it, a refusal would go unread. Null when nothing is on its way and
 * no answer waits.
 */
export function waitingLine(state: ControlsState): string | null {
  const { pending, last, seen } = state;
  if (pending !== null) return `${wordFor(pending.action)} sent`;
  if (last === null || seen) return null;
  if ("failed" in last) return "Command failed, tap to see why";
  return didIt(last) ? `${wordFor(last.action)} sent, tap for the answer` : `${wordFor(last.action)} not done, tap to see why`;
}

/**
 * Whether the agent now shows what a start, a restart, a pick up or a Stop now
 * promised, so its answer has nothing left to say. The channel's commands are
 * `settledBy`'s.
 */
export function answerSettled(last: Answer | null, entry: DashboardLoop): boolean {
  if (last === null || "failed" in last || !didIt(last)) return false;
  switch (last.action) {
    case "start":
    case "restart-to-apply":
    case "resume-work":
      return entry.supervisor === "alive";
    case "stop-now":
      return entry.supervisor === "dead";
    default:
      return false;
  }
}
