/**
 * The loop controls: the buttons that start, restart, pause, stop and resume a
 * loop, decide a gate and give a claim back, the dialog that asks first, the
 * notices that say what came of a command, and the header of a loop's page.
 *
 * Kept out of the shell (`app.tsx`), so the states gallery and the phone's
 * agent sheet draw the same controls without importing the shell. Which
 * controls apply, where each is posted and how the state moves is
 * `control-model.ts`'s; what the menus hold is `agent-actions-model.ts`'s. This
 * module sends the commands, also for the action bar of a loop's page on a
 * phone, which `loop-bar.tsx` draws.
 */
import { type Dispatch, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useGaze } from "@blobatar/react/gaze";
import {
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleStop,
  CircleX,
  Clock,
  LockOpen,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  TriangleAlert,
  Undo2,
  Unplug,
  X,
  Zap,
} from "lucide-react";
import type {
  CheckoutReport,
  ControlResult,
  ControlView,
  DashboardLoop,
  RestartResult,
  ResumeWorkResult,
  StartResult,
  StopNowResult,
} from "../contracts";
import { PHASES as PHASE_NAMES, type Phase } from "../contracts";
import {
  type Action,
  type Answer,
  type Confirm,
  type ControlsEvent,
  type ControlsState,
  COMMAND_LABEL,
  NEW_RUN_LABEL,
  chainContinues,
  controlsFor,
  controlsReducer,
  headlineOf,
  INITIAL_CONTROLS,
  initialControls,
  reissueOf,
  requestFor,
  resultTone,
  scoped,
  settledBy,
} from "./control-model";
import { type MenuEntry, type MenuIcon, type MenuItem, answerSettled, CONTROLS_TO_COME, mainAction, menuOf, phoneMenu, wordFor } from "./agent-actions-model";
import { Badge } from "@/components/ui/badge";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { IssueLink } from "./label";
import { lazyNamed } from "./lazy";
import { keepLineupRestart, useLineupDraftCount, useLineupRestart } from "./lineup-drafts";
import { HelpTip } from "./help-tip";
import { leftBehind, loopNotices, type NoticeKind, shownStatus } from "./loop-notices-model";
import { type BarAnswer, focusControls, LoopActionBar, type LoopActionBarProps } from "./loop-bar";
import { loopAnswer } from "./loop-bar-model";
import { LoopNotices, type NoticeParts } from "./loop-phone";
import { MenuGlyph, sends, Unsaved } from "./menu-glyph";
import { expiry, RunnerFailure } from "./records";
import { api } from "./api";
// Aliased: this file already has its own `CommandNotice`, the answered-command panel.
import { CommandNotice as CommandErrorNotice, useCommand } from "./command";
import { decodeAnswer, noticeText } from "./command-model";
import { readAnswer, settleCommand, settleResult } from "./form-draft-session";
import { RELAY_QUEUED } from "./remote-model";
import { pageFetch, useSessionEnded } from "./session";
import { LineupLoading } from "./split-loading";
import { useSideSheetPlace } from "./use-keyboard";
import { useTimeFormat } from "./use-reads";
import {
  type Tone,
  TONE_TEXT,
  expressionFor,
  StatusBadge,
  Absent,
  RepoLink,
  RoleBadge,
  ageOf,
} from "./shell-parts";
import { DisabledTip, Tip } from "./tip";

// The lineup editor is its own chunk, fetched when first shown (#119):
// a static import of `./lineup` would pull it into the entry. While it loads,
// the sheet draws the editor's own frame, not the generic screen's heading
// and cards, so it keeps one shape through the chunk and the read after it.
const LineupEditor = lazyNamed(() => import("./lineup"), "LineupEditor", <LineupLoading />);

/* -------------------------------------------------------------- controls */

const ACTION_LABEL: Record<Action, string> = {
  ...COMMAND_LABEL,
  start: "Start",
  restart: "Restart",
  "stop-now": "Stop now",
  "resume-work": "Pick up where it left off",
};

const TONE_PANEL: Record<Tone, string> = {
  good: "border-status-good/25 bg-status-good/[0.04]",
  warn: "border-status-warn/25 bg-status-warn/[0.04]",
  bad: "border-status-bad/25 bg-status-bad/[0.04]",
  info: "border-status-info/25 bg-status-info/[0.04]",
  done: "border-status-done/25 bg-status-done/[0.04]",
  neutral: "border-border bg-muted/20",
};

const TONE_ICON: Record<Tone, string> = {
  good: "bg-status-good/10 text-status-good",
  warn: "bg-status-warn/10 text-status-warn",
  bad: "bg-status-bad/10 text-status-bad",
  info: "bg-status-info/10 text-status-info",
  done: "bg-status-done/10 text-status-done",
  neutral: "bg-muted text-muted-foreground",
};

/** A small bordered tag beside a notice's title. */
function Chip({ children, mono = false }: { children: React.ReactNode; mono?: boolean }) {
  return (
    <span data-thumb-links className={cn("rounded-md border px-1.5 py-px text-[11px] text-muted-foreground", mono && "font-mono")}>
      {children}
    </span>
  );
}

/**
 * "Ask me before": one pill per phase, pressed when a gate is armed before it.
 * A gate stays armed across iterations and restarts, so this row is the one
 * place an operator sees what the loop will stop and ask about. A click arms
 * or disarms; arming while no supervisor runs leaves the command for the next
 * one.
 */
function Gates({
  gates,
  busy,
  onArm,
  onDisarm,
}: {
  gates: ControlView["gates"];
  busy: boolean;
  onArm: (phase: Phase) => void;
  onDisarm: (phase: Phase) => void;
}) {
  const tf = useTimeFormat();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Ask me before">
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        Ask me before
        <HelpTip label="What asking before a phase does">
          The loop pauses before the phase you pick, every iteration, and waits for you to continue or stop it.
        </HelpTip>
      </span>
      {PHASE_NAMES.map((phase) => {
        const gate = gates.find((armed) => armed.phase === phase);
        return (
          <Tip key={phase} content={gate ? (gate.why ?? `asking since ${tf.stamp(gate.since)}`) : `Ask before ${phase}`}>
            <button
              type="button"
              aria-pressed={gate !== undefined}
              disabled={busy}
              onClick={() => (gate ? onDisarm(phase) : onArm(phase))}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-md:min-h-8 max-md:px-3",
                gate
                  ? "border-status-warn/45 bg-status-warn/15 text-status-warn"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {gate && <Check className="size-3" aria-hidden />}
              {phase}
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/** An instant's age for a notice's title row. */
function Age({ iso }: { iso: string }) {
  const tf = useTimeFormat();
  return (
    <Tip content={tf.stamp(iso)}>
      <span className="text-muted-foreground tabular-nums">{ageOf(iso, Date.now())}</span>
    </Tip>
  );
}

/**
 * A toned panel under the loop header: icon, a title row with tags, the
 * message, and actions to the right (below on a phone).
 */
function Notice({
  tone,
  icon: Icon,
  iconClassName,
  title,
  meta,
  hint,
  actions,
  onDismiss,
  children,
}: {
  tone: Tone;
  icon: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  title: React.ReactNode;
  meta?: React.ReactNode;
  hint?: React.ReactNode;
  actions?: React.ReactNode;
  onDismiss?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        // A size container: the panel also sits in the narrow sidebar on a wide
        // screen, where a viewport breakpoint would lay it out side by side and
        // squeeze the message to one letter per line.
        "@container relative rounded-lg border p-4",
        onDismiss && "pr-12",
        TONE_PANEL[tone],
      )}
    >
      <div className="flex flex-col gap-3 @md:flex-row @md:items-center @md:gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          {/* Dropped in a narrow panel: the title already carries the tone, and the width goes to the message. */}
          <div className={cn("hidden size-8 shrink-0 items-center justify-center rounded-full @xs:flex", TONE_ICON[tone])}>
            <Icon className={cn("size-4", iconClassName)} />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className={cn("font-medium", TONE_TEXT[tone])}>{title}</span>
              {meta}
            </div>
            <div className="text-sm break-words whitespace-pre-wrap text-foreground">{children}</div>
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 @xs:pl-11 @md:pl-0">{actions}</div>}
      </div>
      {onDismiss && (
        <Button
          size="icon-xs"
          variant="ghost"
          className="absolute top-3 right-3 text-muted-foreground"
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

type Icon = React.ComponentType<{ className?: string }>;

/**
 * How a command's answer is painted. A sent command that the loop has not
 * read back yet is info, not good: nothing has happened. For a stop, the
 * confirmation says more than `recorded` does.
 */
function resultLook(result: ControlResult): { tone: Tone; icon: Icon; state: string | null } {
  const tone = resultTone(result);
  if (result.outcome === "applied" && result.stop) {
    switch (result.stop.confirmation) {
      case "confirmed":
        return { tone, icon: CircleCheck, state: "confirmed by the loop" };
      case "pending":
        return { tone, icon: Clock, state: "waiting for the loop to stop" };
      case "unreachable":
        return { tone, icon: TriangleAlert, state: "loop unreachable" };
    }
  }
  const icons: Record<ControlResult["outcome"], Icon> = {
    applied: result.recorded ? CircleCheck : Clock,
    replayed: CircleCheck,
    deferred: Clock,
    refused: Ban,
    "needs-reconfirmation": TriangleAlert,
    "not-for-this-loop": CircleX,
  };
  // The headline says whether the loop has it yet; no chip repeats it.
  return { tone, icon: icons[result.outcome], state: null };
}

const START_LOOK: Record<StartResult["outcome"], { tone: Tone; icon: Icon; label: string }> = {
  started: { tone: "good", icon: CircleCheck, label: "Start: started" },
  "already-running": { tone: "neutral", icon: CircleCheck, label: "Start: already running, nothing launched" },
  failed: { tone: "bad", icon: CircleAlert, label: "Start failed" },
  refused: { tone: "warn", icon: Ban, label: "Start refused, nothing was started" },
  "not-for-this-loop": { tone: "bad", icon: CircleX, label: "Start went to the wrong loop" },
};

const RESTART_LOOK: Record<RestartResult["outcome"], { tone: Tone; icon: Icon; label: string }> = {
  started: { tone: "good", icon: CircleCheck, label: "Restarted" },
  "already-running": { tone: "warn", icon: TriangleAlert, label: "Restart: a supervisor was already running" },
  failed: { tone: "bad", icon: CircleAlert, label: "Restart stopped the loop, but the start failed" },
  halted: { tone: "warn", icon: TriangleAlert, label: "Restart halted, nothing was started" },
  "not-for-this-loop": { tone: "bad", icon: CircleX, label: "Restart went to the wrong loop" },
};

const RESUME_LOOK: Record<ResumeWorkResult["outcome"], { tone: Tone; icon: Icon; label: string }> = {
  started: { tone: "good", icon: CircleCheck, label: "Picked up where it left off, in the same worktree" },
  "already-running": { tone: "neutral", icon: CircleCheck, label: "Pick up: a supervisor was already running" },
  failed: { tone: "bad", icon: CircleAlert, label: "Picking up failed to start" },
  refused: { tone: "warn", icon: Ban, label: "Pick up refused, nothing was started" },
  "not-for-this-loop": { tone: "bad", icon: CircleX, label: "Pick up went to the wrong loop" },
};

/** How a Stop now's answer is painted: only a recorded interruption reads as done. */
function stopNowLook(result: StopNowResult): { tone: Tone; icon: Icon; label: string } {
  switch (result.outcome) {
    case "interrupted":
      return result.recorded
        ? { tone: "warn", icon: Zap, label: "Stopped now" }
        : { tone: "warn", icon: TriangleAlert, label: "Stopped now, but the loop's record does not say so" };
    case "refused":
      return { tone: "bad", icon: Ban, label: "Stop now refused, nothing was signalled" };
    case "survived":
      return { tone: "bad", icon: CircleAlert, label: "Stop now: the supervisor is still running" };
    case "needs-reconfirmation":
      return { tone: "warn", icon: TriangleAlert, label: "Stop now: the loop restarted since this page loaded, nothing was signalled" };
    case "not-for-this-loop":
      return { tone: "bad", icon: CircleX, label: "Stop now went to the wrong loop" };
  }
}

/** One line for any command's answer. */
function answerLine(last: Answer | null, lastBody: Record<string, unknown> | null): Omit<BarAnswer, "whole"> | null {
  if (last === null) return null;
  const said = loopAnswer(last, lastBody);
  if ("failed" in last) return said && { ...said, why: noticeText(last.failed) };
  if (said !== null) return { ...said, why: last.why };
  const look =
    last.action === "start"
      ? START_LOOK[last.outcome]
      : last.action === "restart-to-apply"
        ? RESTART_LOOK[last.outcome]
        : last.action === "resume-work"
          ? RESUME_LOOK[last.outcome]
          : last.action === "stop-now"
            ? stopNowLook(last)
            : null;
  return look && { tone: look.tone, title: look.label, why: last.why };
}

/** The checks Stop now ran before any signal, each passed or failed with its detail. */
export function SignalChecks({ checks }: { checks: StopNowResult["checks"] }) {
  return (
    <ul className="mt-2 space-y-0.5 text-xs">
      {checks.map((check) => (
        <li key={check.check} className="flex items-start gap-2">
          {check.ok ? (
            <Check className={cn("mt-px size-3.5 shrink-0", TONE_TEXT.good)} />
          ) : (
            <X className={cn("mt-px size-3.5 shrink-0", TONE_TEXT.bad)} />
          )}
          <span className="shrink-0 font-mono">{check.check}</span>
          <span className="min-w-0 break-words text-muted-foreground">{check.detail}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * What an interrupted iteration left in the worktree, from the checkout
 * report: the branch, uncommitted changes and commits no remote has. Read,
 * never repaired.
 */
export function InterruptedWork({
  checkout,
  whole = false,
}: {
  checkout: CheckoutReport;
  /** Every line, wrapped, for a sheet: nothing else on a phone shows the rest. */
  whole?: boolean;
}) {
  const first = whole ? undefined : 5;
  const lines = (items: string[]) => (
    <ul className="mt-1 font-mono text-muted-foreground">
      {items.slice(0, first).map((line) => (
        <li key={line} className={whole ? "[overflow-wrap:anywhere]" : "truncate"}>
          {line}
        </li>
      ))}
      {!whole && items.length > 5 && <li>…and {items.length - 5} more</li>}
    </ul>
  );
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  return (
    <div className="space-y-1.5 text-xs">
      <p>
        Branch <span className="font-mono">{checkout.branch ?? "unknown (detached, or git could not say)"}</span>
      </p>
      {!checkout.readable ? (
        <p className={TONE_TEXT.warn}>git status could not be read, so uncommitted changes are unknown.</p>
      ) : checkout.dirty ? (
        <div className={TONE_TEXT.warn}>
          <p>{plural(checkout.changes.length, "uncommitted change")}</p>
          {lines(checkout.changes)}
        </div>
      ) : (
        <p className="text-muted-foreground">No uncommitted changes.</p>
      )}
      {checkout.unpushed === null ? (
        <p className={TONE_TEXT.warn}>Whether any commits are unpushed could not be read.</p>
      ) : checkout.unpushed.length > 0 ? (
        <div className={TONE_TEXT.warn}>
          <p>{plural(checkout.unpushed.length, "unpushed commit")}</p>
          {lines(checkout.unpushed)}
        </div>
      ) : (
        <p className="text-muted-foreground">No unpushed commits.</p>
      )}
    </div>
  );
}

/**
 * What a restart would leave behind, from the checkout report. Reported, never
 * repaired: commits, claims and uncommitted work stay for the new supervisor.
 */
export function CheckoutWarnings({ checkout }: { checkout: CheckoutReport }) {
  const clean = checkout.readable && !checkout.dirty && !checkout.midTicket;
  return (
    <div className="space-y-1.5 text-xs">
      {!checkout.readable && (
        <p className={TONE_TEXT.warn}>git status could not be read, so the checkout's state is unknown.</p>
      )}
      {checkout.dirty && (
        <div className={TONE_TEXT.warn}>
          <p>
            {checkout.changes.length} uncommitted change{checkout.changes.length === 1 ? "" : "s"} in the worktree
          </p>
          <ul className="mt-1 font-mono text-muted-foreground">
            {checkout.changes.slice(0, 5).map((line) => (
              <li key={line} className="truncate">
                {line}
              </li>
            ))}
            {checkout.changes.length > 5 && <li>…and {checkout.changes.length - 5} more</li>}
          </ul>
        </div>
      )}
      {checkout.midTicket && (
        <p className={TONE_TEXT.warn}>
          Mid-ticket on {checkout.claims.map((claim) => `#${claim.issue}`).join(", ")}
          {checkout.branch && ` (branch ${checkout.branch})`}
        </p>
      )}
      {clean && <p className="text-muted-foreground">Clean checkout, no ticket claimed.</p>}
      <p className="text-muted-foreground">
        Restart never resets, checks out, cleans or stashes: commits, claims and uncommitted work stay in this worktree.
      </p>
    </div>
  );
}

/*
 * The controls' one read besides the command module: commands go through
 * `useCommand`, and the reducer stays pure, so this is the only fetch here.
 */

/** What the loop's worktree holds now: read for an armed restart and for an interrupted loop's recovery panel. */
async function readCheckout(loop: string): Promise<CheckoutReport> {
  const response = await pageFetch(api(`/api/loops/${encodeURIComponent(loop)}/checkout`), { cache: "no-store" });
  // Decoded by the command module, so a refused read says what a refused command does.
  const answer = settleCommand(await decodeAnswer<{ checkout: CheckoutReport }>(response));
  // Nothing aborts this read, so a cancel is just another failure here.
  if (answer.kind !== "answered") throw new Error(noticeText(answer.error));
  return answer.value.checkout;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The confirmation every destructive action goes through: Stop (after this
 * iteration or phase), Stop now, Restart, giving a ticket back and, on a
 * phone, Stop loop. One dialog, so the right-click menu and the page ask the
 * same way: what happens, in plain words, what stays in the worktree, an
 * optional reason, and the mechanics folded away under "Technical details".
 */
function ConfirmDialog({
  entry,
  confirm,
  checkout,
  why,
  busy,
  lockTitle,
  still,
  onWhy,
  onCancel,
  onConfirm,
}: {
  entry: DashboardLoop;
  confirm: Confirm | null;
  checkout: ControlsState["checkout"];
  why: string;
  busy: boolean;
  lockTitle: string | undefined;
  /** Drawn in place rather than as a modal: a confirmation seeded by the states gallery. */
  still: boolean;
  onWhy: (text: string) => void;
  onCancel: () => void;
  onConfirm: (confirm: Confirm) => void;
}) {
  const loop = entry.loop;
  const copy = confirm === null ? null : confirmCopy(loop, confirm);
  const worktree =
    checkout === null ? (
      <p className="text-xs text-muted-foreground">Reading the worktree…</p>
    ) : "failed" in checkout ? (
      <p className={cn("text-xs", TONE_TEXT.warn)}>The worktree could not be read: {checkout.failed}</p>
    ) : confirm?.kind === "restart" ? (
      <CheckoutWarnings checkout={checkout} />
    ) : (
      <InterruptedWork checkout={checkout} />
    );
  if (confirm === null || copy === null) return null;
  const body = (
    // The dialog is a grid: without a floor of 0, a long file name in the worktree's list pushes it off a phone.
    <div className="min-w-0 space-y-3">
      <div className="rounded-md border bg-muted/20 p-3">
        <p className="mb-1.5 text-xs font-medium">What stays in the worktree</p>
        {worktree}
      </div>
      {/* A disabled field takes no hover: the lock's reason hangs on a wrapper that keeps the field's full width. */}
      <DisabledTip why={lockTitle} disabled={busy} className="flex w-full">
        <div className="w-full">
          <Input
            aria-label="Reason"
            placeholder="Reason (optional, kept with the record)"
            value={why}
            maxLength={300}
            disabled={busy}
            onChange={(event) => onWhy(event.target.value)}
          />
        </div>
      </DisabledTip>
      {/* A phone has no hover to give the reason. */}
      {lockTitle !== undefined && <p className="text-xs text-status-warn md:hidden">{lockTitle}</p>}
      {copy.details && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none max-md:py-2">Technical details</summary>
          <p className="mt-1.5">{copy.details}</p>
        </details>
      )}
    </div>
  );
  const buttons = (
    <>
      <Button variant="outline" onClick={onCancel}>
        Cancel
      </Button>
      <DisabledTip why={lockTitle} disabled={busy}>
        <Button variant="destructive" disabled={busy} onClick={() => onConfirm(confirm)}>
          {copy.icon}
          {copy.confirm}
        </Button>
      </DisabledTip>
    </>
  );
  // The states gallery draws a seeded confirmation in place: a dozen open
  // modals would stack over the page.
  if (still) {
    return (
      <div role="dialog" aria-label={copy.title} className="grid max-w-lg gap-4 rounded-lg border bg-popover p-5 text-sm text-popover-foreground">
        <div className="space-y-1.5">
          <p className="font-medium">{copy.title}</p>
          <p className="text-muted-foreground">{copy.description}</p>
        </div>
        {body}
        <div className="flex justify-end gap-2">{buttons}</div>
      </div>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>{buttons}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What the confirmation dialog says for each destructive action. */
function confirmCopy(
  loop: string,
  confirm: Confirm,
): { title: string; description: string; details: string | null; confirm: string; icon: React.ReactNode } {
  switch (confirm.kind) {
    case "stop": {
      const boundary = confirm.scope === "phase" ? "this phase" : "this iteration";
      return {
        title: `Stop ${loop} after ${boundary}?`,
        description: `The loop finishes ${boundary}, then exits. Its claim, branch and worktree stay as they are, and Start runs it again.`,
        details: "Recorded as a blocked stop. The supervisor stops at the boundary; until then the page shows the stop as pending.",
        confirm: "Stop",
        icon: <CircleStop className="size-3.5" />,
      };
    }
    case "stop-now":
      return {
        title: `Stop ${loop} right now?`,
        description:
          "Cuts the iteration in progress short instead of waiting for its boundary. The ticket stays claimed, and its commits and uncommitted files stay in the worktree, so you can pick up where it left off or give the ticket back.",
        details:
          "SIGTERM to the loop's process group, then SIGKILL if it has not ended within 10 seconds. Only the process group named by this checkout's supervisor.pid is signalled, and only once that pid is checked to be this checkout's ralph.sh. Every signal is recorded in .ralph/control/signals.jsonl.",
        confirm: "Stop now",
        icon: <Zap className="size-3.5" />,
      };
    case "deny":
      return {
        title: `Stop ${loop} instead of continuing?`,
        description: "Ends this run as blocked. Its claim, branch and worktree stay as they are, and Start runs it again.",
        details: "Sent as deny: the answer to what the loop asked, recorded as a blocked stop.",
        confirm: "Stop loop",
        icon: <CircleStop className="size-3.5" />,
      };
    case "restart":
      return {
        title: `Restart ${loop} with the current lineup?`,
        description: "Stops the loop after this iteration, then starts it again with the saved lineup. It can take up to 2 minutes.",
        details:
          "Sends a blocked stop at the next iteration boundary, waits until the stop is confirmed and the supervisor has exited, then runs start. It halts without starting if the stop stays pending or unreachable.",
        confirm: "Restart",
        icon: <RotateCcw className="size-3.5" />,
      };
    case "claim":
      return {
        title: `Give #${confirm.issue} back?`,
        description:
          confirm.action === "release"
            ? `Frees #${confirm.issue} so any loop can take it. The branch, its commits and any uncommitted files stay in this worktree.`
            : `${loop}'s lease on #${confirm.issue} has run out. Giving it back frees it for any loop; the branch and its commits are kept.`,
        details:
          confirm.action === "release"
            ? "Sent as release: this run gives up its own claim (lease and label)."
            : "Sent as abandon: takes back a claim whose lease has expired (lease and label).",
        confirm: `Give #${confirm.issue} back`,
        icon: <Undo2 className="size-3.5" />,
      };
  }
}

/**
 * A button with its default action on the left and the alternatives behind a
 * chevron on the right: Pause and Stop each carry their own "after this
 * phase", so no separate scope switch has to say which one it changes.
 */
function SplitButton({
  label,
  icon,
  variant,
  size = "sm",
  disabled,
  why,
  onClick,
  moreLabel,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  variant: "outline" | "destructive" | "default";
  size?: "sm" | "xs";
  disabled: boolean;
  /** Why it is disabled, on hover over either half. */
  why: string | undefined;
  onClick: () => void;
  moreLabel: string;
  children: React.ReactNode;
}) {
  return (
    <DisabledTip why={why} disabled={disabled}>
      <div className="inline-flex">
        <Button size={size} variant={variant} className="rounded-r-none" disabled={disabled} onClick={onClick}>
          {icon}
          {label}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size={size === "xs" ? "icon-xs" : "icon-sm"}
              variant={variant}
              className={cn(size === "xs" ? "w-6 rounded-l-none" : "w-7 rounded-l-none", "max-md:w-8", variant === "outline" ? "border-l-0" : "border-l border-l-black/15")}
              disabled={disabled}
              aria-label={moreLabel}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60 max-md:[&_[role=menuitem]]:min-h-10">
            {children}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </DisabledTip>
  );
}

/** One entry of the long-press menu, as `menuOf` lists them. */
function LongPressEntry({
  entry,
  busy,
  lockTitle,
  drafts,
  onRun,
}: {
  entry: MenuEntry;
  busy: boolean;
  lockTitle: string | undefined;
  drafts: number;
  onRun: (item: MenuItem) => void;
}) {
  if (entry === "separator") return <ContextMenuSeparator />;
  if ("note" in entry) return <ContextMenuItem disabled>{entry.note}</ContextMenuItem>;
  const itemOf = (item: MenuItem, under?: MenuIcon) => (
    <ContextMenuItem
      key={item.id}
      disabled={busy && sends(item)}
      title={sends(item) ? lockTitle : undefined}
      variant={item.red ? "destructive" : "default"}
      onSelect={() => onRun(item)}
    >
      {/* The submenu's own icon is not said again on each line of it. */}
      {item.icon !== under && <MenuGlyph icon={item.icon} />}
      {item.label}
      {item.run.kind === "models" && <Unsaved count={drafts} />}
    </ContextMenuItem>
  );
  if (!("items" in entry)) return itemOf(entry);
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger disabled={busy} title={lockTitle} className={entry.red ? "text-destructive" : undefined}>
        <MenuGlyph icon={entry.icon} />
        {entry.label}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {entry.items.map((item, index) => (item === "separator" ? <ContextMenuSeparator key={index} /> : itemOf(item, entry.icon)))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** What a loop's controls remember between draws. */
export interface ControlsMemory {
  state: ControlsState;
  dispatch: Dispatch<ControlsEvent>;
  /** Whether the Models sheet is open. */
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  /**
   * The steps a chain still had to send when its last answer asked to be
   * re-issued against a new run: "Send to the new run" sends them too, so a
   * re-issued Retry & start still starts. Kept with the very answer it
   * follows, so a later plain command's answer can never pick up another
   * chain's leftover steps.
   */
  chainTail: { current: { answer: Answer; steps: [Action, Record<string, unknown>][] } | null };
}

function useOwnMemory(initial?: Partial<ControlsState>): ControlsMemory {
  const [state, dispatch] = useReducer(controlsReducer, initial, initialControls);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const chainTail: ControlsMemory["chainTail"] = useRef(null);
  return { state, dispatch, settingsOpen, setSettingsOpen, chainTail };
}

/** Whether the controls have a dialog open, a command out or an answer to show. */
export const controlsBusy = ({ state, settingsOpen }: ControlsMemory): boolean =>
  settingsOpen || state.confirm !== null || state.pending !== null || state.last !== null;

type Kept = { state: ControlsState; settingsOpen: boolean };
const NOTHING_KEPT: Kept = { state: INITIAL_CONTROLS, settingsOpen: false };

/**
 * The memory of every loop on a page, by name. A list that sorts its loops
 * into groups draws a loop anew when it changes group, often because of the
 * very command that is out: kept here, its answer and a half-typed reason stay.
 */
export function useControlsMemories(): (loop: string) => ControlsMemory {
  const [kept, setKept] = useState<ReadonlyMap<string, Kept>>(new Map());
  // One set of handles per loop for good, since the controls' effects and callbacks depend on them.
  const handles = useRef(new Map<string, Pick<ControlsMemory, "dispatch" | "setSettingsOpen" | "chainTail">>()).current;
  return (loop) => {
    let handle = handles.get(loop);
    if (handle === undefined) {
      const change = (next: (before: Kept) => Kept) => setKept((all) => new Map(all).set(loop, next(all.get(loop) ?? NOTHING_KEPT)));
      handle = {
        dispatch: (event) => change((before) => ({ ...before, state: controlsReducer(before.state, event) })),
        setSettingsOpen: (settingsOpen) => change((before) => ({ ...before, settingsOpen })),
        chainTail: { current: null },
      };
      handles.set(loop, handle);
    }
    return { ...(kept.get(loop) ?? NOTHING_KEPT), ...handle };
  };
}

/**
 * The buttons at the top of a loop page, and what the last one said back.
 * The rules below are `controlsFor`'s (`ui/control-model.ts`); this
 * component only draws what it returns.
 *
 * Which buttons show is decided from what the observer and the control view
 * say: a loop with no live supervisor can be started; a live one paused or
 * stopped (after this iteration or this phase, right now, or restarted to
 * apply a lineup edit); a paused one resumed; one held on a decision gate
 * continued or stopped. One that stopped `failed` offers Retry & start; one
 * stopped now offers to pick up where it left off or give its ticket back;
 * expired claims can be given back. Every destructive action asks first in
 * one dialog. Every answer is the recorded outcome, or the honest "not yet
 * applied" — the page never claims a command has landed because the button
 * was pressed.
 */
export function Controls({
  entry,
  status,
  onSent,
  initial,
  contextMenu = false,
  part,
  shown = false,
  memory,
  navigate,
  now,
  unread = null,
  create,
  ask = null,
  children,
}: {
  entry: DashboardLoop;
  status: ControlView | null;
  onSent: () => void;
  initial?: Partial<ControlsState>;
  contextMenu?: boolean;
  /**
   * What a phone draws in place of the card (#996, #997): `menu` is the row
   * with its long press, `foot` the actions at the foot of the sheet the row
   * opens. Each shows the answers to its own, and both ask before Stop loop.
   * `page` is the loop's own page there (#1009): its notices, `now` under
   * them, and the bar with its Controls sheet (#1010).
   */
  part?: "menu" | "foot" | "page";
  /** With `page`: what the loop is doing now. */
  now?: React.ReactNode;
  /** With `page`: why the control view could not be read, when there is none to draw. */
  unread?: string | null;
  /** With `page`: what makes a checkout, for a loop that has none. */
  create?: React.ReactNode;
  /** With `page`: the chat with the loop, for its row in the Controls sheet. */
  ask?: LoopActionBarProps["ask"];
  /** With `foot`: whether its sheet is open, so that an answer drawn in it has been seen. */
  shown?: boolean;
  /** Where the state is kept, for a page that may draw this loop's controls in another place while a command is out. */
  memory?: ControlsMemory;
  navigate?: (path: string) => void;
  // The loop's heading; the action buttons sit to its right.
  children?: React.ReactNode;
}) {
  const own = useOwnMemory(initial);
  const { state, dispatch, settingsOpen, setSettingsOpen, chainTail } = memory ?? own;
  const tf = useTimeFormat();
  const { pending, confirm, why, checkout, recovery, last, lastBody, queued } = state;
  // Every Controls route is a relayed one, so `/api/control`'s lock is theirs.
  const command = useCommand("/api/control");
  const lock = { disabled: command.disabled, why: command.why };

  // Lineup edits outlive the sheet; the Models button says when some are waiting.
  const draftChanges = useLineupDraftCount(entry.loop);
  // A saved orchestrator change waits for this run to be restarted.
  const restartRun = useLineupRestart(entry.loop);
  const menuTrigger = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const controls = controlsFor(entry, status);
  const {
    live,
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
    recoverable,
    unavailable,
    canGate,
    canReissue,
    nothingApplies,
  } = controls;
  // The sidebar and the agent cards are narrow: there a hold's decision buttons
  // must sit side by side without crowding the question they answer.
  const holdSize = contextMenu ? "xs" : "sm";

  const send = useCallback(
    async (action: Action, body: Record<string, unknown> = {}): Promise<Answer | null> => {
      dispatch({ type: "send", action, body });
      try {
        const [url, payload] = requestFor(entry, action, body);
        // The module follows a relay and reports it queued; it never throws.
        const result = await command.send<Answer>(payload, { onQueued: () => dispatch({ type: "queued" }) }, url);
        // The shared settle step tells a cancel, a refusal and an empty answer apart (#336).
        const settled = settleResult(result, readAnswer<Answer>);
        if (settled === null) {
          // A cancelled send shows nothing, and a chain stops as on a failure.
          dispatch({ type: "cancelled" });
          return null;
        }
        if (!settled.ok) {
          dispatch({ type: "failed", error: settled.error });
          return null;
        }
        dispatch({ type: "answer", answer: settled.answer });
        return settled.answer;
      } finally {
        onSent();
      }
    },
    [entry, onSent, command.send, dispatch],
  );

  /**
   * Commands sent one after another, each only once the last landed
   * (`chainContinues`; `recorded` when the next step must wait for the loop's
   * own record, as start must for a retry).
   */
  const sendChain = useCallback(
    async (steps: [Action, Record<string, unknown>][], { recorded = false }: { recorded?: boolean } = {}) => {
      chainTail.current = null;
      for (const [index, [action, body]] of steps.entries()) {
        const answer = await send(action, body);
        if (answer === null || !chainContinues(answer, { recorded })) {
          const rest = steps.slice(index + 1);
          if (answer !== null && "outcome" in answer && answer.outcome === "needs-reconfirmation" && rest.length > 0) {
            chainTail.current = { answer, steps: rest };
          }
          return;
        }
      }
    },
    [send, chainTail],
  );

  const open = (next: Confirm) => dispatch({ type: "open-confirm", confirm: next });

  // Opening a confirmation reads the worktree, so what stays in it is on screen
  // before the confirming click. A read from an earlier opening is fenced by
  // the token. A seeded confirmation (the states gallery) that names its own
  // `checkout` is shown as seeded, never fetched.
  const seededConfirm = useRef(initial !== undefined && "checkout" in initial ? (initial.confirm ?? null) : null).current;
  const readToken = useRef(0);
  // Both worktree reads below wait while the hosted session has ended, and go
  // again once it is back: they are not the read layer's, which does that itself.
  const sessionEnded = useSessionEnded();
  useEffect(() => {
    if (confirm === null || confirm === seededConfirm || sessionEnded) return;
    const token = ++readToken.current;
    (async () => {
      try {
        const report = await readCheckout(entry.loop);
        if (token === readToken.current) dispatch({ type: "checkout-read", report });
      } catch (error) {
        if (token === readToken.current) dispatch({ type: "checkout-failed", message: message(error) });
      }
    })();
  }, [confirm, seededConfirm, sessionEnded, entry.loop]);

  // An interrupted loop's page reads what it left in the worktree, once, so
  // the operator sees it before choosing to pick up or give the ticket back. A
  // seed that names `recovery` (even null, the gallery's "reading the
  // worktree") is shown as seeded, never fetched; captured once so the effect
  // stays stable.
  const seeded = useRef(initial !== undefined && "recovery" in initial).current;
  useEffect(() => {
    if (!interrupted || seeded || sessionEnded) return;
    let cancelled = false;
    dispatch({ type: "recovery-reading" });
    (async () => {
      try {
        const report = await readCheckout(entry.loop);
        if (!cancelled) dispatch({ type: "recovery-read", report });
      } catch (error) {
        if (!cancelled) dispatch({ type: "recovery-failed", message: message(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [interrupted, seeded, sessionEnded, entry.loop]);

  // An answer gives way to the state it led to (a pause to the Paused panel, a
  // decision to the loop moving on). A seeded answer stays for the gallery.
  const seededLast = useRef(initial?.last ?? null).current;
  useEffect(() => {
    if (last !== null && last !== seededLast && settledBy(last, lastBody, status)) dispatch({ type: "dismiss" });
  }, [last, lastBody, status, seededLast]);

  // A new run is a restart: whatever lineup was saved is the one it read.
  useEffect(() => {
    if (restartRun !== null && entry.run !== null && entry.run !== restartRun) keepLineupRestart(entry.loop, null);
  }, [restartRun, entry.run, entry.loop]);

  /** Send what a confirmation was opened for, with the reason typed in it. */
  const confirmed = (subject: Confirm) => {
    const reason = why.trim();
    const withWhy = (fallback: string | null) => (reason !== "" ? { why: reason } : fallback === null ? {} : { why: fallback });
    switch (subject.kind) {
      case "stop":
        return void send("stop", { ...scoped(subject.scope), stopKind: "blocked", ...withWhy("stopped from the dashboard"), confirm: true });
      case "stop-now":
        return void send("stop-now", { ...withWhy(null), confirm: true });
      case "restart":
        return void send("restart", { stopKind: "blocked", ...withWhy("restarted from the dashboard to apply the lineup"), confirm: true });
      case "deny":
        return void send("deny", withWhy(null));
      case "claim":
        return void send(subject.action, { issue: subject.issue, ...withWhy(null), confirm: true });
    }
  };

  // Remotely, a machine that cannot take commands turns every control off,
  // with the reason on hover; locally the lock never closes.
  const busy = pending !== null || lock.disabled;
  const lockTitle = lock.disabled ? (lock.why ?? undefined) : undefined;
  const label = (action: Action) => (pending?.action === action ? `${ACTION_LABEL[action]}…` : ACTION_LABEL[action]);
  const stale = live && entry.run !== null && restartRun === entry.run;
  const failure = canRetry ? entry.stopReason : null;
  const retryAndStart = () => void sendChain([["retry", {}], ["start", {}]], { recorded: true });
  const continueAndStopAsking = (phase: Phase) => void sendChain([["approve", {}], ["disarm-gate", { phase }]]);
  const openPage = () => navigate?.(`/loops/${encodeURIComponent(entry.loop)}`);
  /** What an item of the long press or of the sheet's foot does. */
  const run = (item: MenuItem): void => {
    const what = item.run;
    switch (what.kind) {
      case "send":
        return void send(what.action, what.body);
      case "retry-start":
        return retryAndStart();
      case "stop-asking":
        return continueAndStopAsking(what.phase);
      case "confirm":
        return open(what.confirm);
      case "page":
        return openPage();
      case "models":
        return setSettingsOpen(true);
    }
  };

  /** The answer whose re-issue was asked for. */
  const reissued = useRef<Answer | null>(null);
  const inFoot = part === "foot";
  const onPage = part === "page";
  // The sheet a phone's page shows an answer in has a Dismiss of its own.
  const dismiss = onPage ? undefined : () => dispatch({ type: "dismiss" });
  // There the answer lies over the page's end, so one that came true goes; a refused or failed one stays.
  useEffect(() => {
    if (onPage && answerSettled(last, lastBody, entry, status)) dispatch({ type: "dismiss" });
  }, [onPage, last, lastBody, entry, status, dispatch]);
  useEffect(() => {
    if (inFoot && shown && last !== null && !state.seen) dispatch({ type: "seen" });
  }, [inFoot, shown, last, state.seen, dispatch]);
  // A phone's Back closes the sheet from under its dialog: left open, the dialog would be there when the sheet opens next.
  useEffect(() => {
    if (!inFoot) return;
    return () => {
      dispatch({ type: "close-confirm" });
      setSettingsOpen(false);
    };
  }, [inFoot, dispatch, setSettingsOpen]);

  // At any width: a tablet's keyboard covers the save bar as well.
  const modelsPlace = useSideSheetPlace(settingsOpen);
  const models = (
    <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
      <SheetTrigger asChild>
        <Button size="sm" variant="outline" className={contextMenu || onPage ? "hidden" : undefined}>
          <Settings className="size-3.5" />
          Models
          {draftChanges > 0 && (
            <span className="inline-flex items-center gap-1 text-xs font-normal text-status-info">
              <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
              {draftChanges} unsaved
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-2xl"
        style={modelsPlace}
        onCloseAutoFocus={contextMenu || onPage ? (event) => {
          event.preventDefault();
          if (onPage) focusControls();
          else (inFoot ? more : menuTrigger).current?.focus();
        } : undefined}
      >
        <SheetHeader className="border-b pr-12">
          <SheetTitle className="flex items-center gap-2">
            Model lineup
            <Badge variant="outline" className="font-mono font-normal text-muted-foreground">
              {entry.loop}
            </Badge>
          </SheetTitle>
          <SheetDescription>Which model runs each stage of this loop.</SheetDescription>
        </SheetHeader>
        {/* On a phone the editor's bar stands at the sheet's foot, however short the form is. */}
        <div className="p-4 max-md:flex max-md:flex-1 max-md:flex-col">
          <LineupEditor
            loop={entry.loop}
            role={entry.role}
            // Restart's own confirmation, with its worktree warning, over the page.
            onRestart={canRestart && !busy ? () => {
              setSettingsOpen(false);
              open({ kind: "restart" });
            } : undefined}
            // The run going now read the previous lineup: the page says so until it is restarted.
            onOrchestratorSaved={live && entry.run !== null ? () => keepLineupRestart(entry.loop, entry.run) : undefined}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
  const dialog = (
    <ConfirmDialog
      entry={entry}
      confirm={confirm}
      checkout={checkout}
      why={why}
      busy={busy}
      lockTitle={lockTitle}
      still={confirm !== null && confirm === seededConfirm}
      onWhy={(text) => dispatch({ type: "edit-why", text })}
      onCancel={() => dispatch({ type: "close-confirm" })}
      onConfirm={confirmed}
    />
  );
  const waiting = (
    <>
      {queued && (
        <Notice tone="info" icon={Clock} title="Relayed">
          {RELAY_QUEUED}…
        </Notice>
      )}

      {pending?.action === "stop-now" && !queued && (
        <Notice tone="info" icon={Clock} title="Stopping now">
          Signalling the loop's process group and waiting for it to exit…
        </Notice>
      )}
    </>
  );
  const restarting = pending?.action === "restart" && (
    <Notice tone="info" icon={Clock} title="Restarting">
      Waiting for the stop to be confirmed and the supervisor to exit…
    </Notice>
  );
  const answer = (
    <>
      {last && "failed" in last && (
        <Notice tone="bad" icon={CircleAlert} title="The command could not be sent" onDismiss={dismiss}>
          <CommandErrorNotice error={last.failed} />
        </Notice>
      )}
      {last && "action" in last && last.action === "start" && (
        <Notice
          tone={START_LOOK[last.outcome].tone}
          icon={START_LOOK[last.outcome].icon}
          title={START_LOOK[last.outcome].label}
          meta={
            <>
              {last.pid !== null && <Chip mono>pid {last.pid}</Chip>}
              <Age iso={last.at} />
            </>
          }
          onDismiss={dismiss}
        >
          {last.why}
        </Notice>
      )}
      {last && "action" in last && last.action === "restart-to-apply" && (
        <Notice
          tone={RESTART_LOOK[last.outcome].tone}
          icon={RESTART_LOOK[last.outcome].icon}
          title={RESTART_LOOK[last.outcome].label}
          meta={
            <>
              {last.halt && <Chip mono>{last.halt}</Chip>}
              <Chip>stop {last.confirmation ?? "not sent"}</Chip>
              {last.start?.pid != null && <Chip mono>pid {last.start.pid}</Chip>}
              <Age iso={last.at} />
            </>
          }
          onDismiss={dismiss}
          hint={
            last.stop?.outcome === "needs-reconfirmation"
              ? "Nothing was stopped: the loop restarted since this page loaded. Restart again to restart the new run."
              : undefined
          }
        >
          <p>{last.why}</p>
          {last.checkout && (last.checkout.dirty || last.checkout.midTicket || !last.checkout.readable) && (
            <div className="mt-2">
              <CheckoutWarnings checkout={last.checkout} />
            </div>
          )}
        </Notice>
      )}
      {last && "action" in last && last.action === "stop-now" && (
        <Notice
          tone={stopNowLook(last).tone}
          icon={stopNowLook(last).icon}
          title={stopNowLook(last).label}
          meta={
            <>
              {last.target.pid !== null && <Chip mono>pid {last.target.pid}</Chip>}
              {last.target.group !== null && <Chip mono>group {last.target.group}</Chip>}
              {last.signals.map((signal) => (
                <Chip key={signal} mono>
                  {signal}
                </Chip>
              ))}
              {last.stop && <Chip>stop {last.stop.confirmation}</Chip>}
              <Age iso={last.at} />
            </>
          }
          hint={`Recorded in ${last.audit}.`}
          onDismiss={dismiss}
        >
          <p>{last.why}</p>
          {last.checks.length > 0 && <SignalChecks checks={last.checks} />}
        </Notice>
      )}
      {last && "action" in last && last.action === "resume-work" && (
        <Notice
          tone={RESUME_LOOK[last.outcome].tone}
          icon={RESUME_LOOK[last.outcome].icon}
          title={RESUME_LOOK[last.outcome].label}
          meta={
            <>
              {last.pid !== null && <Chip mono>pid {last.pid}</Chip>}
              <Age iso={last.at} />
            </>
          }
          onDismiss={dismiss}
        >
          {last.why}
        </Notice>
      )}
      {last &&
        "action" in last &&
        last.action !== "start" &&
        last.action !== "restart-to-apply" &&
        last.action !== "stop-now" &&
        last.action !== "resume-work" && (
        <CommandNotice
          result={last}
          body={lastBody}
          // Until the page has read the run that replaced the named one, a
          // re-issue would name the replaced run again.
          busy={busy || !canReissue || (last.outcome === "needs-reconfirmation" && entry.run === last.run)}
          onDismiss={dismiss}
          onReissue={() => {
            // Re-issued against the run the loop holds now, from a fresh read,
            // and only when the operator asks. The destructive ones still ask
            // first (the reducer reopens their confirmation; a plain command
            // is sent from here, since the reducer cannot send).
            // Once per answer: a sheet that slides out still takes a second tap, on a button from before the first.
            if (reissued.current === state.last) return;
            reissued.current = state.last;
            const next = reissueOf(state.last, state.lastBody);
            const tail = next?.kind === "send" && chainTail.current?.answer === state.last ? chainTail.current.steps : [];
            if ((contextMenu || onPage) && next?.kind === "send" && next.action === "deny") {
              // On a phone Stop loop asks first, the second time too.
              dispatch({ type: "dismiss" });
              open({ kind: "deny" });
              return;
            }
            dispatch({ type: "reissue" });
            if (next?.kind === "send") void sendChain([[next.action, next.body], ...tail]);
          }}
        />
      )}
    </>
  );

  /** Whether what `item` sends is on its way: a retry's start is the second half of its button. */
  const isOut = ({ run: what }: MenuItem): boolean =>
    pending !== null &&
    (what.kind === "send"
      ? what.action === pending.action
      : what.kind === "retry-start" && (pending.action === "retry" || (pending.action === "start" && last !== null && "action" in last && last.action === "retry")));
  // Said in words: a phone has no hover, and a control that is off without a reason reads as broken.
  const lockWords = lock.disabled ? lock.why : null;

  if (inFoot) {
    const main = mainAction(entry, controls);
    const { items, last: ending } = phoneMenu(controls);
    const off = lockWords ?? (unavailable ? CONTROLS_TO_COME : null);
    const itemOf = (item: MenuItem) => (
      <DropdownMenuItem key={item.id} className="min-h-11" variant={item.red ? "destructive" : "default"} disabled={busy && sends(item)} onSelect={() => run(item)}>
        <MenuGlyph icon={item.icon} />
        {item.label}
        {item.run.kind === "models" && <Unsaved count={draftChanges} />}
      </DropdownMenuItem>
    );
    return (
      <div data-agent-foot className="flex w-full min-w-0 flex-col gap-2">
        {dialog}
        {models}
        {/* A long answer scrolls in its own box: the buttons under it stay in reach. */}
        <div className="max-h-[35dvh] space-y-2 overflow-y-auto overscroll-contain empty:hidden">
          {waiting}
          {restarting}
          {answer}
        </div>
        {off !== null && <p className="text-xs text-status-warn">{off}</p>}
        {main !== null && (
          // At the far sides of the foot: one ends the run, and a thumb slips.
          <div className="flex justify-between gap-2">
            {canDecide && (
              <Button variant="outline" className={cn("h-11 min-w-28", TONE_TEXT.bad)} disabled={busy} onClick={() => open({ kind: "deny" })}>
                <CircleStop />
                Stop loop…
              </Button>
            )}
            <Button className={cn("h-11", canDecide ? "min-w-28" : "flex-1")} disabled={busy} onClick={() => run(main)}>
              <MenuGlyph icon={main.icon} />
              {isOut(main) ? `${main.label}…` : main.label}
            </Button>
          </div>
        )}
        <div className="flex gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={more} variant="outline" className="h-11 flex-1">
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-72">
              {items.map(itemOf)}
              {ending.length > 0 && <DropdownMenuSeparator />}
              {ending.map(itemOf)}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant={main === null ? "default" : "outline"} className="h-11 flex-1" onClick={openPage}>
            Open page
          </Button>
        </div>
      </div>
    );
  }

  const buttons = (
    <>
      {!contextMenu && canStart && !canRetry && (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button size="sm" disabled={busy} onClick={() => void send("start")}>
            <Play className="size-3.5 fill-current" />
            {label("start")}
          </Button>
        </DisabledTip>
      )}
      {!contextMenu && canResume && (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button size="sm" disabled={busy} onClick={() => void send("resume")}>
            <Play className="size-3.5 fill-current" />
            {label("resume")}
          </Button>
        </DisabledTip>
      )}
      {!contextMenu && canPause && (phases ? (
        <SplitButton
          label={label("pause")}
          icon={<Pause className="size-3.5 fill-current" />}
          variant="outline"
          disabled={busy}
          why={lockTitle}
          onClick={() => void send("pause")}
          moreLabel="More pause options"
        >
          <DropdownMenuItem disabled={busy} onSelect={() => void send("pause")}>After this iteration</DropdownMenuItem>
          <DropdownMenuItem disabled={busy} onSelect={() => void send("pause", scoped("phase"))}>After this phase</DropdownMenuItem>
        </SplitButton>
      ) : (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void send("pause")}>
            <Pause className="size-3.5 fill-current" />
            {label("pause")}
          </Button>
        </DisabledTip>
      ))}
      {!contextMenu && canStop && (
        <SplitButton
          // An ellipsis: it opens the confirmation.
          label="Stop…"
          icon={<CircleStop className="size-3.5" />}
          variant="destructive"
          disabled={busy}
          why={lockTitle}
          onClick={() => open({ kind: "stop", scope: "iteration" })}
          moreLabel="More stop options"
        >
          <DropdownMenuItem disabled={busy} onSelect={() => open({ kind: "stop", scope: "iteration" })}>After this iteration…</DropdownMenuItem>
          {phases && <DropdownMenuItem disabled={busy} onSelect={() => open({ kind: "stop", scope: "phase" })}>After this phase…</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={busy} variant="destructive" onSelect={() => open({ kind: "stop-now" })}>
            <Zap />
            Right now (cut it short)…
          </DropdownMenuItem>
          {canRestart && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={busy} onSelect={() => open({ kind: "restart" })}>
                <RotateCcw />
                Restart with current lineup…
              </DropdownMenuItem>
            </>
          )}
        </SplitButton>
      )}
      {models}
      {nothingApplies && (
        <span className="text-sm text-muted-foreground">
          {entry.present ? "No action applies to this loop right now." : "No checkout yet: create one below to run this loop."}
        </span>
      )}
    </>
  );
  const restartNow =
    canRestart && (
      <DisabledTip why={lockTitle} disabled={busy}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => open({ kind: "restart" })}>
          <RotateCcw className="size-3.5" />
          Restart now…
        </Button>
      </DisabledTip>
    );
  const retryButtons = (
    <>
      <DisabledTip why={lockTitle} disabled={busy}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void send("start")}>
          <Play className="size-3.5" />
          Start without retry
        </Button>
      </DisabledTip>
      <DisabledTip why={lockTitle} disabled={busy}>
        <Button size="sm" disabled={busy} onClick={retryAndStart}>
          <RotateCw className="size-3.5" />
          {pending?.action === "retry" || pending?.action === "start" ? "Retry & start…" : "Retry & start"}
        </Button>
      </DisabledTip>
    </>
  );
  // Stacked, primary first: two long labels side by side would squeeze the worktree report.
  const pickUp = (
    <div className="flex flex-col items-stretch gap-2">
      <DisabledTip why={lockTitle} disabled={busy}>
        <Button size="sm" disabled={busy} onClick={() => void send("resume-work")}>
          <Play className="size-3.5 fill-current" />
          {label("resume-work")}
        </Button>
      </DisabledTip>
      {ticket !== null && (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => open({ kind: "claim", action: "release", issue: ticket })}
          >
            <Undo2 className="size-3.5" />
            Give #{ticket} back…
          </Button>
        </DisabledTip>
      )}
    </div>
  );
  const stuckTickets = (
    <ul data-thumb-links className="space-y-2">
      {recoverable.map(({ claim, action }) => (
        <li key={`${action}-${claim.issue}`} className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="font-mono">
              <IssueLink repoUrl={entry.repoUrl} issue={claim.issue} />
            </span>
            {claim.title && <span className="min-w-0 truncate max-md:whitespace-normal">{claim.title}</span>}
            <span className="text-xs text-muted-foreground">
              {action === "abandon" ? "lease ran out" : "held by this stopped run"} · {expiry(claim, tf)}
            </span>
          </span>
          <DisabledTip why={lockTitle} disabled={busy}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => open({ kind: "claim", action, issue: claim.issue })}
            >
              <Undo2 className="size-3.5" />
              Give back…
            </Button>
          </DisabledTip>
        </li>
      ))}
    </ul>
  );
  const holdButtons = (
    <>
      {retryable && (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button size={holdSize} variant="outline" disabled={busy} onClick={() => void send("retry-phase")}>
            <RotateCw className="size-3.5" />
            {pending?.action === "retry-phase" ? `Redo ${retryable}…` : `Redo ${retryable}`}
          </Button>
        </DisabledTip>
      )}
      {canResume && (
        <DisabledTip why={lockTitle} disabled={busy}>
          <Button size={holdSize} disabled={busy} onClick={() => void send("resume")}>
            <Play className="size-3.5 fill-current" />
            {label("resume")}
          </Button>
        </DisabledTip>
      )}
      {canDecide && (
        <>
          <DisabledTip why={lockTitle} disabled={busy}>
            <Button size={holdSize} variant="outline" className={TONE_TEXT.bad} disabled={busy} onClick={() => (onPage ? open({ kind: "deny" }) : void send("deny"))}>
              <CircleStop className="size-3.5" />
              {/* On a phone it asks first. */}
              {onPage ? "Stop loop…" : label("deny")}
            </Button>
          </DisabledTip>
          {stopAsking ? (
            <SplitButton
              label={label("approve")}
              icon={<Check className="size-3.5" />}
              variant="default"
              size={holdSize}
              disabled={busy}
              why={lockTitle}
              onClick={() => void send("approve")}
              moreLabel="More ways to continue"
            >
              <DropdownMenuItem disabled={busy} onSelect={() => void send("approve")}>Continue</DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={() => continueAndStopAsking(stopAsking)}>
                Continue and stop asking before {stopAsking}
              </DropdownMenuItem>
            </SplitButton>
          ) : (
            <DisabledTip why={lockTitle} disabled={busy}>
              <Button size={holdSize} disabled={busy} onClick={() => void send("approve")}>
                <Check className="size-3.5" />
                {label("approve")}
              </Button>
            </DisabledTip>
          )}
        </>
      )}
    </>
  );
  const gates =
    !contextMenu && status && canGate && (
      <Gates
        gates={status.gates}
        busy={busy}
        onArm={(phase) => void send("arm-gate", { phase })}
        onDisarm={(phase) => void send("disarm-gate", { phase })}
      />
    );

  if (onPage) {
    const line = answerLine(last, lastBody);
    const progress =
      pending === null
        ? null
        : queued
          ? `${RELAY_QUEUED}…`
          : pending.action === "stop-now"
            ? "Stopping now: waiting for the loop's process group to exit…"
            : pending.action === "restart"
              ? "Restarting: waiting for the stop to be confirmed and the supervisor to exit…"
              : `${wordFor(pending.action)} sent…`;
    const parts: Partial<Record<NoticeKind, NoticeParts>> = {
      waiting: { actions: holdButtons, inBar: true },
      paused: { actions: holdButtons, inBar: true },
      failed: {
        actions: canRetry && retryButtons,
        inBar: true,
        ...(entry.runnerFailure.current &&
          entry.runnerFailure.reason !== null && {
            link: "What the runner said",
            detail: <RunnerFailure failure={entry.runnerFailure} repoUrl={entry.repoUrl} />,
          }),
      },
      interrupted: interrupted
        ? {
            actions: pickUp,
            inBar: true,
            link: leftBehind(recovery),
            detail: recovery !== null && !("failed" in recovery) && <InterruptedWork checkout={recovery} whole />,
          }
        : {},
      "no-checkout": { actions: create },
      "channel-degraded": { detail: status?.channel.retryAt && <p className="text-sm">Next try at {tf.timeSeconds(status.channel.retryAt)}</p> },
      "old-lineup": { actions: restartNow },
      stuck: { actions: <div className="w-full">{stuckTickets}</div> },
      "earlier-failure": { detail: <RunnerFailure failure={entry.runnerFailure} repoUrl={entry.repoUrl} /> },
    };
    return (
      <div className="space-y-4">
        {children}
        <LoopNotices entry={entry} notices={loopNotices({ entry, status, staleLineup: stale })} parts={parts} reading={status === null} acting={pending !== null || confirm !== null} />
        {now}
        {dialog}
        {models}
        <LoopActionBar
          entry={entry}
          status={status}
          controls={controls}
          busy={busy}
          off={lockWords}
          isOut={isOut}
          progress={progress}
          queued={queued}
          unread={unread}
          answer={line && { ...line, whole: answer }}
          onDismiss={() => dispatch({ type: "dismiss" })}
          onRun={run}
          onGate={(phase, armed) => void send(armed ? "disarm-gate" : "arm-gate", { phase })}
          onModels={() => setSettingsOpen(true)}
          ask={ask}
          drafts={draftChanges}
        />
      </div>
    );
  }

  return (
    // On a card (contextMenu) the wrapper fills its grid cell, so every card in a row ends level.
    <div className={contextMenu ? "flex h-full flex-col gap-3" : "space-y-3"}>
      <div className={cn("flex flex-wrap items-start justify-between gap-4", contextMenu && "flex-1")}>
        {contextMenu ? (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div ref={menuTrigger} className="w-full self-stretch rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" tabIndex={0} aria-label={`${entry.loop} actions`}>
                {children}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`${entry.loop} actions`}>
              <ContextMenuLabel>{entry.loop}</ContextMenuLabel>
              {part === "menu" && lockTitle !== undefined && <ContextMenuLabel className="max-w-64 text-xs font-normal text-status-warn">{lockTitle}</ContextMenuLabel>}
              {menuOf(controls, { asks: part === "menu" }).map((line, index) => (
                <LongPressEntry key={index} entry={line} busy={busy} lockTitle={lockTitle} drafts={draftChanges} onRun={run} />
              ))}
            </ContextMenuContent>
          </ContextMenu>
        ) : children}
        <div className={cn("ml-auto flex flex-wrap items-center justify-end gap-2", contextMenu && "hidden")}>
          {buttons}
        </div>
      </div>

      {dialog}
      {waiting}

      {!contextMenu && stale && (
        <Notice
          tone="info"
          icon={RotateCcw}
          title="Running with the previous lineup"
          hint="The orchestrator reads the lineup only when the loop starts."
          actions={restartNow}
        >
          The saved lineup changed the orchestrator; this run started before that.
        </Notice>
      )}

      {!contextMenu && failure && (
        <Notice
          tone="bad"
          icon={CircleAlert}
          title="Failed"
          meta={
            <>
              {entry.issue !== null && (
                <Chip mono>
                  <IssueLink repoUrl={entry.repoUrl} issue={entry.issue} />
                </Chip>
              )}
              <Age iso={failure.at} />
            </>
          }
          hint="Retry & start clears the failure and runs the loop again. Start without retry starts it over the recorded failure."
          actions={retryButtons}
        >
          {failure.why}
        </Notice>
      )}

      {!contextMenu && interrupted && (
        <Notice
          tone="warn"
          icon={Zap}
          title={ticket !== null ? `${entry.loop} was stopped mid-ticket` : `${entry.loop} was stopped mid-iteration`}
          meta={
            <>
              {stopped?.iteration != null && <Chip>iteration {stopped.iteration}</Chip>}
              {ticket !== null && (
                <Chip mono>
                  <IssueLink repoUrl={entry.repoUrl} issue={ticket} />{" "}
                  claimed
                </Chip>
              )}
              {stopped && <Age iso={stopped.at} />}
            </>
          }
          hint="Picking up starts the loop again in this worktree, on the same branch and claim; it never resets to the base branch. Giving the ticket back frees it for any loop and keeps the branch and its commits."
          actions={pickUp}
        >
          <p>{stopped?.why ?? entry.stopReason?.why ?? "stopped now"}</p>
          <p className="mb-2 text-muted-foreground">The iteration was cut short; what it left is still in this worktree.</p>
          {recovery === null ? (
            <p className="text-xs text-muted-foreground">Reading the worktree…</p>
          ) : "failed" in recovery ? (
            <p className={cn("text-xs", TONE_TEXT.warn)}>The worktree could not be read: {recovery.failed}</p>
          ) : (
            <InterruptedWork checkout={recovery} />
          )}
        </Notice>
      )}

      {!contextMenu && recoverable.length > 0 && (
        <Notice
          tone="neutral"
          icon={LockOpen}
          title={interrupted ? "Other tickets stuck on this loop" : "Tickets stuck on this loop"}
          hint="Giving a ticket back frees it for any loop. The branch and its commits are kept."
        >
          {stuckTickets}
        </Notice>
      )}

      {restarting}

      {hold && part === undefined && (!contextMenu || canDecide) && (
        <HoldNotice
          entry={entry}
          status={status}
          actions={holdButtons}
        />
      )}

      {gates}

      {!contextMenu && status && <ChannelNotices status={status} present={entry.present} />}

      {answer}
    </div>
  );
}

/**
 * What a held loop waits for: its question, or why it is paused. A phone's
 * sheet draws it with no buttons, since those are at the sheet's foot (#997).
 */
export function HoldNotice({ entry, status, actions }: { entry: DashboardLoop; status: ControlView | null; actions?: React.ReactNode }) {
  const { hold, canDecide, retryable } = controlsFor(entry, status);
  if (hold === null) return null;
  return (
    <Notice
      tone="warn"
      icon={hold.kind === "pause" ? Pause : TriangleAlert}
      iconClassName={hold.kind === "pause" ? "fill-current" : undefined}
      title={
        hold.kind === "pause"
          ? hold.phase
            ? `Paused before ${hold.phase}`
            : "Paused"
          : `${entry.loop} is waiting for you`
      }
      meta={
        <>
          {hold.kind === "approval" && hold.phase && <Chip mono>before {hold.phase}</Chip>}
          {hold.gate && <Chip mono>{hold.gate} gate</Chip>}
          <Age iso={hold.since} />
        </>
      }
      hint={
        [
          canDecide ? "Stop loop ends this run as blocked." : null,
          retryable ? `Redo runs ${retryable} again in a fresh session, then goes on to ${hold.phase}.` : null,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      actions={actions}
    >
      {hold.kind === "approval" ? (status?.pendingApprovals[0]?.question ?? hold.why) : hold.why}
    </Notice>
  );
}

/** The answer to one of the channel's commands. */
function CommandNotice({
  result,
  body,
  busy,
  onDismiss,
  onReissue,
}: {
  result: ControlResult;
  body: Record<string, unknown> | null;
  busy: boolean;
  onDismiss?: () => void;
  onReissue: () => void;
}) {
  const look = resultLook(result);
  const { title, hint } = headlineOf(result, body);
  return (
    <Notice
      tone={look.tone}
      icon={look.icon}
      title={title}
      meta={
        <>
          {look.state && <Chip>{look.state}</Chip>}
          {result.stop && <Chip>{result.stop.kind} stop</Chip>}
          <Age iso={result.at} />
        </>
      }
      onDismiss={onDismiss}
      hint={hint ?? undefined}
      actions={
        result.outcome === "needs-reconfirmation" && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onReissue}>
            {NEW_RUN_LABEL[result.action]}
          </Button>
        )
      }
    >
      {result.why}
    </Notice>
  );
}

/** A stop that was sent and has not happened yet. */
export function StopNotice({ status }: { status: ControlView | null }) {
  const stop = status?.stop ?? null;
  if (stop === null || stop.confirmation === "confirmed") return null;
  const pending = stop.confirmation === "pending";
  return (
    <Notice
      tone={pending ? "info" : "warn"}
      icon={pending ? Clock : TriangleAlert}
      title={pending ? "Stop pending" : "Stop unreachable"}
      meta={
        <>
          <Chip>{stop.kind} stop</Chip>
          <Age iso={stop.at} />
        </>
      }
      hint={pending ? "The loop stops at its next iteration boundary." : "The supervisor could not be reached to confirm it."}
    >
      {stop.why}
    </Notice>
  );
}

/**
 * What the control record says beyond a hold: a channel that is degraded or
 * could not be read, a stop not yet confirmed, and commands still deferred or
 * given up on. A degraded channel is never drawn as a hold or a stop.
 */
function ChannelNotices({ status, present }: { status: ControlView; present: boolean }) {
  const { channel } = status;
  const tf = useTimeFormat();
  return (
    <>
      {present && channel.state === "degraded" && (
        <Notice
          tone="warn"
          icon={Unplug}
          title="Control channel degraded"
          meta={
            <>
              {channel.since && <Age iso={channel.since} />}
              {channel.retryAt && <Chip>retrying {tf.timeSeconds(channel.retryAt)}</Chip>}
            </>
          }
          hint="Commands sent now are deferred until the channel recovers."
        >
          {channel.why}
        </Notice>
      )}
      {present && channel.state === "unreachable" && (
        <Notice tone="warn" icon={Unplug} title="Control record unreadable">
          {channel.why ?? "The loop's control record could not be read, so holds and stops are unknown."}
        </Notice>
      )}
      <StopNotice status={status} />
      {status.deferrals.map((deferral) => (
        <Notice
          key={deferral.key}
          tone="info"
          icon={Clock}
          title={`${deferral.command} deferred`}
          meta={
            <>
              <Chip>attempt {deferral.attempts}</Chip>
              <Age iso={deferral.since} />
            </>
          }
        >
          Waiting for the loop to accept it.
        </Notice>
      ))}
      {status.givenUp.map((gone) => (
        <Notice
          key={gone.key}
          tone="bad"
          icon={Ban}
          title={`${gone.command} given up after ${gone.attempts} attempts`}
          meta={<Age iso={gone.at} />}
        >
          {gone.remedy}
        </Notice>
      ))}
    </>
  );
}

/** Where a branch lives on GitHub; the observer reports a detached HEAD as `detached <sha>`. */
function branchPath(branch: string): string {
  const detached = /^detached ([0-9a-f]+)$/.exec(branch);
  return detached ? `commit/${detached[1]}` : `tree/${branch.split("/").map(encodeURIComponent).join("/")}`;
}

/** The top of a loop page: name, status and stage badges, subtitle, and the controls. */
export function LoopHeader({
  entry,
  status,
  onSent,
  initial,
  memory,
}: {
  entry: DashboardLoop;
  status: ControlView | null;
  onSent: () => void;
  initial?: Partial<ControlsState>;
  memory?: ControlsMemory;
}) {
  const { ref: gazeRef } = useGaze({ travel: 3, lookAt: "pointer" });
  const shown = shownStatus(entry, status);
  return (
    <Controls entry={entry} status={status} onSent={onSent} initial={initial} memory={memory}>
      <div className="flex min-w-0 max-w-full items-center gap-4">
        <Blobatar
          name={entry.loop}
          className="size-20"
          blobatar={{ animate: "always", expression: expressionFor(entry, status) }}
          blobatarRef={gazeRef}
        />
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight max-md:sr-only">{entry.loop}</h1>
            <RoleBadge role={entry.role} />
            <StatusBadge status={shown} />
            {entry.stage && entry.stage !== shown && (
              <Badge variant="outline" className="capitalize text-muted-foreground">
                {entry.stage}
              </Badge>
            )}
            {entry.harness !== undefined && (
              <Tip content={`The harness version this run started on${entry.harness.update === undefined ? "" : ` (${entry.harness.update})`}`}>
                <Badge variant="outline" data-harness-version className="font-mono text-muted-foreground">
                  {entry.harness.version}
                </Badge>
              </Tip>
            )}
          </div>
          <p data-thumb-links className="flex min-w-0 items-center gap-x-1.5 font-mono text-xs text-muted-foreground max-md:flex-wrap">
            {entry.issue === null && entry.branch === null ? (
              <Absent>no issue or branch</Absent>
            ) : (
              <>
                {entry.issue !== null && (
                  <span className="shrink-0">
                    <IssueLink repoUrl={entry.repoUrl} issue={entry.issue} />
                  </span>
                )}
                {entry.issueTitle && (
                  <span className="max-w-56 min-w-0 shrink truncate font-sans max-md:max-w-full max-md:whitespace-normal sm:max-w-sm" title={entry.issueTitle}>
                    {entry.issueTitle}
                  </span>
                )}
                {entry.issue !== null && entry.branch !== null && <span className="shrink-0">·</span>}
                {entry.branch !== null && (
                  <span className="-mb-1.5 max-w-72 min-w-0 truncate pb-1.5 max-md:mb-0 max-md:max-w-full max-md:pb-0 max-md:break-all max-md:whitespace-normal sm:max-w-md" title={entry.branch}>
                    <RepoLink repoUrl={entry.repoUrl} path={branchPath(entry.branch)}>
                      {entry.branch}
                    </RepoLink>
                  </span>
                )}
              </>
            )}
          </p>
        </div>
      </div>
    </Controls>
  );
}
