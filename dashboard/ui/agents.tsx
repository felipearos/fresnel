/**
 * Growing and shrinking a project's crew: the Add agent dialog, the setup
 * cards of agents the roster does not list yet, Create checkout, the loop
 * page's worktree actions (Rerun setup, Retire), and Remove project.
 *
 * Every refusal is the server's; the page only offers what it would accept
 * and paints the answer through `agents-model.ts`.
 *
 * Every write goes through the command module (`command.tsx`), which knows
 * each route's remote behaviour: on the remote dashboard only Start goes on
 * to the machine; adding, merging, checking out, deleting and removing make
 * or remove worktrees and PRs, so they stay local and show disabled.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  BookOpen,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleStop,
  Code,
  Ellipsis,
  ExternalLink,
  FolderPlus,
  GitMerge,
  GitPullRequest,
  HeartPulse,
  Inbox,
  ListChecks,
  LoaderCircle,
  Play,
  Plus,
  RotateCw,
  ShieldCheck,
  Siren,
  ScanEye,
  Tag,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { ADD_STEPS, LOOP_ROLES, ROLE_SUMMARIES, type LoopRole } from "../contracts";
import { reposFor } from "../crew-view";
import type {
  AddAgentResult,
  AddProgressView,
  AddStepKey,
  AddStepView,
  AgentPreflightView,
  AgentsView,
  ControlResult,
  CreateCheckoutResult,
  DashboardLoop,
  DeleteAgentResult,
  MergeRosterPrResult,
  PendingAgentView,
  RemoveProjectResult,
  RerunSetupResult,
  RetryLabelsResult,
  RetryRosterPrResult,
  StartResult,
  WorktreeSetupRecord,
} from "../contracts";
import { api } from "./api";
import { AgentGuide } from "./agent-guide";
import { CommandNotice, LocalOnlyNote, useCommand, useCommandAvailability } from "./command";
import { anyLive, downBeside, missingCheckouts, namesOf, supervisorLines } from "./crew-model";
import { decodeAnswer, noticeText, type CommandError, type Result } from "./command-model";
import { requestFor } from "./control-model";
import { readAnswer, settleCommand, settleResult, settleWrite, type Settled } from "./form-draft-session";
import { Fold } from "./fold";
import { InAppLink } from "./in-app-link";
import { pagePath } from "./project-model";
import { RELAY_QUEUED } from "./remote-model";
import {
  ADD_STEP_FIX,
  ADD_STEP_LABELS,
  ADD_STEP_TONE,
  addNotice,
  agentNameProblem,
  agentStage,
  checkoutNotice,
  createNeedsHand,
  deleteNotice,
  FLOW_STEP_LABELS,
  CREW_FLOW_STEPS,
  FLOW_STEPS,
  mergeNotice,
  nextAction,
  ownLabels,
  pendingCard,
  prChecksText,
  preflightLine,
  readinessGroups,
  removeNotice,
  rerunNotice,
  resumeStep,
  retryLabelsNotice,
  retryPrNotice,
  roleCounts,
  roleCountText,
  setupLines,
  startNotice,
  suggestName,
  takenNames,
  type FlowStep,
  type Notice,
  type PendingCard,
  type ReadinessLine,
  type Tone,
} from "./agents-model";
import { useAgents } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

/** Why a card whose role could not be read opens its setup instead of the roster PR. */
export const ROLELESS = "Its role could not be read: choose one in its setup";

export const TONE_TEXT: Record<Tone, string> = {
  good: "text-status-good",
  warn: "text-status-warn",
  bad: "text-status-bad",
  info: "text-status-info",
  neutral: "text-muted-foreground",
};

/** A notice's box: a faint wash and border in its tone, and a solid left edge to mark which. */
const TONE_PANEL: Record<Tone, string> = {
  good: "border-status-good/35 border-l-status-good bg-status-good/[0.05]",
  warn: "border-status-warn/35 border-l-status-warn bg-status-warn/[0.05]",
  bad: "border-status-bad/35 border-l-status-bad bg-status-bad/[0.05]",
  info: "border-status-info/35 border-l-status-info bg-status-info/[0.05]",
  neutral: "border-border border-l-muted-foreground bg-muted/20",
};

/** What a panel shows: the server's answer painted by the model, or a command that failed. */
export type Said = Notice | { failure: CommandError };

export function Answer({ notice }: { notice: Said }) {
  const failure = "failure" in notice ? notice.failure : null;
  const { tone, title, detail }: Notice =
    "failure" in notice ? { tone: "bad", title: "The request failed", detail: "" } : notice;
  const Icon = tone === "good" ? CircleCheck : tone === "bad" ? CircleAlert : TriangleAlert;
  return (
    <div role="status" className={cn("flex items-start gap-2.5 border border-l-2 px-3 py-2.5 text-sm", TONE_PANEL[tone])}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT[tone])} />
      <div className="min-w-0 space-y-0.5">
        <p className={cn("font-semibold", TONE_TEXT[tone])}>{title}</p>
        {/* A div, not a p: the failure's problems are a list. */}
        <div className="break-words whitespace-pre-wrap text-muted-foreground">
          {failure === null ? detail : <CommandNotice error={failure} />}
        </div>
      </div>
    </div>
  );
}

/**
 * What a settled write shows (#336): a cancel nothing, a refusal or an empty
 * answer the failure, drawn the same way, and an answer what `paint` makes of it.
 */
export function saidOf<T>(settled: Settled<T>, paint: (answer: T) => Said | null): Said | null {
  if (settled === null) return null;
  return settled.ok ? paint(settled.answer) : { failure: settled.error };
}

/** A two-step destructive button: the first click arms it, the second sends. */
export function Confirming({
  label,
  confirm,
  busy,
  why = null,
  unavailable = false,
  armedDetails,
  onConfirm,
}: {
  label: string;
  confirm: string;
  /** A send in flight: every button waits. */
  busy: boolean;
  /**
   * The command cannot be sent now (remote, nothing to act on). It disables
   * arming and confirming but never Cancel, so a control armed before the
   * condition changed can always be put down.
   */
  unavailable?: boolean;
  /** Why the command is not offered here; availability leaves it null while it is. */
  why?: string | null;
  /** What the confirm click will act on, shown above the buttons once armed, so nothing is sent unseen. */
  armedDetails?: ReactNode;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <DisabledTip why={why} disabled={busy || unavailable}>
        <Button
          size="sm"
          variant="outline"
          className={TONE_TEXT.bad}
          disabled={busy || unavailable}
          onClick={() => setArmed(true)}
        >
          <Trash2 className="size-3.5" />
          {label}
        </Button>
      </DisabledTip>
    );
  }
  const buttons = (
    <span className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="destructive"
        disabled={busy || unavailable}
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      >
        {confirm}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setArmed(false)}>
        Cancel
      </Button>
    </span>
  );
  if (armedDetails === undefined) return buttons;
  return (
    <div className="space-y-2">
      {armedDetails}
      {buttons}
    </div>
  );
}

const READINESS_ICON: Record<Tone, LucideIcon> = {
  good: CircleCheck,
  warn: TriangleAlert,
  bad: CircleAlert,
  info: CircleDashed,
  neutral: CircleDashed,
};

/**
 * Readiness as a bordered list: one row per item, its label over its reason,
 * the state named on the right. Only the glyph and the state word take the
 * tone, so a long list stays readable. `action` puts a fix beside a row.
 */
function Readiness({ lines, action }: { lines: ReadinessLine[]; action?: (line: ReadinessLine) => ReactNode }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Readiness" className="border">
      {lines.map((line) => {
        const Icon = READINESS_ICON[line.tone];
        const fix = action?.(line);
        return (
          <li key={line.key} className="grid grid-cols-[1rem_1fr_auto] items-start gap-2.5 border-b px-3 py-2 text-xs last:border-b-0">
            <Icon className={cn("mt-px size-3.5 shrink-0", TONE_TEXT[line.tone])} aria-hidden />
            <span className="min-w-0">
              <span className="block font-semibold">{line.label}</span>
              <span className="mt-px block break-words text-muted-foreground">{line.reason}</span>
            </span>
            {fix ?? (
              <span className={cn("text-xs font-semibold", TONE_TEXT[line.tone])}>
                {line.effect === "start-fixes" && line.state === "fail" ? "on start" : line.state}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const GROUP_TITLES = {
  blocks: { title: "Blocks Start", hint: "Start is refused while any of these fails." },
  advisory: { title: "Worth fixing", hint: "Start goes ahead without these, but the loop may struggle." },
  startFixes: { title: "Start handles", hint: "Start puts these right by itself." },
} as const;

/**
 * Readiness grouped by what each item means for Start, so a yellow row no
 * longer reads like the thing that stops it. Empty groups are left out.
 */
function GroupedReadiness({ lines, action }: { lines: ReadinessLine[]; action?: (line: ReadinessLine) => ReactNode }) {
  const groups = readinessGroups(lines);
  return (
    <div className="space-y-3">
      {(["blocks", "advisory", "startFixes"] as const).map((key) =>
        groups[key].length === 0 ? null : (
          <section key={key} className="space-y-1.5" aria-label={GROUP_TITLES[key].title}>
            <p className="flex items-baseline justify-between gap-2 text-xs font-semibold text-muted-foreground">
              <span>{GROUP_TITLES[key].title}</span>
              <span className="font-normal tracking-normal normal-case">{GROUP_TITLES[key].hint}</span>
            </p>
            <Readiness lines={groups[key]} action={action} />
          </section>
        ),
      )}
    </div>
  );
}

/**
 * A setup run's steps, each with how it ended and, behind a toggle, the tail
 * of what it printed — the part that says why a step stopped.
 */
export function SetupSteps({ record }: { record: WorktreeSetupRecord | null }) {
  const lines = setupLines(record);
  if (lines.length === 0) return null;
  return (
    <ul className="space-y-1.5" aria-label="Setup steps">
      {lines.map((line, index) => (
        <li key={`${index}-${line.name}`} className="space-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono">{line.name}</span>
            <Badge variant="outline" className={TONE_TEXT[line.tone]}>
              {line.state}
            </Badge>
            <span className="text-muted-foreground">{line.summary}</span>
          </div>
          {line.output !== "" && (
            <details>
              <summary className="cursor-pointer text-muted-foreground max-md:py-2">Output</summary>
              <pre className="mt-1 max-h-64 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[11px] break-words whitespace-pre-wrap text-muted-foreground">
                {line.output}
              </pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
const PR_BADGE: Record<"merged" | "open" | "closed", string> = {
  merged: "Merged",
  open: "Waiting to merge",
  closed: "Closed unmerged",
};

const BADGE_TONE: Record<Tone, string> = {
  good: "border-status-good/45 bg-status-good/10 text-status-good",
  warn: "border-status-warn/45 bg-status-warn/10 text-status-warn",
  bad: "border-status-bad/45 bg-status-bad/10 text-status-bad",
  info: "border-status-info/45 bg-status-info/10 text-status-info",
  neutral: "border-border bg-muted/20 text-muted-foreground",
};

/**
 * The preflight item, asked for rather than polled, and asked for by itself
 * when the Start step opens.
 *
 * `GET /api/agents` is re-read every five seconds and preflight makes three
 * network calls for each agent it judges, so it never rides that poll: the
 * Start step asks once as it opens, and again on request.
 */
function usePreflight(name: string): {
  line: ReadinessLine | null;
  busy: boolean;
  failure: string | null;
  disabled: boolean;
  why: string | null;
  ask: () => Promise<void>;
} {
  // A read, but it only serves the add flow, so it is offered where Add agent is.
  const { disabled, why } = useCommandAvailability("/api/agents");
  const [line, setLine] = useState<ReadinessLine | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const ask = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(api(`/api/agents/preflight?name=${encodeURIComponent(name)}`), { cache: "no-store" });
      // The command module's decoder, so a refusal reads as every notice does.
      const answer = settleCommand(await decodeAnswer<AgentPreflightView>(response));
      // Nothing aborts this read, so a cancel never reaches here; it would show nothing.
      if (answer.kind === "refused") setFailure(noticeText(answer.error));
      else if (answer.kind === "answered") setLine(preflightLine(answer.value));
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [name]);
  return { line, busy, failure, disabled, why, ask };
}

/** A glyph per role, so the choices can be told apart before their summaries are read. */
const ROLE_ICON: Record<LoopRole, LucideIcon> = {
  coder: Code,
  triager: ListChecks,
  "ci-doctor": Activity,
  "pr-medic": HeartPulse,
  clerk: Inbox,
  verifier: ShieldCheck,
  // It watches the error reporter for new or regressed production errors.
  sentinel: Siren,
  // It reads other loops' pull requests and comments on what it finds.
  reviewer: ScanEye,
};

/**
 * The role picker: every role with its summary and how many roster loops
 * hold it, so a gap in the crew shows ("none yet") before the choice, which
 * is hard to undo. A summary is cut at two lines; its title holds the rest.
 */
function RolePicker({
  role,
  counts,
  reading = false,
  brief = false,
  onPick,
}: {
  role: LoopRole;
  counts: Partial<Record<LoopRole, number>>;
  /** The roster's first read is out: each count is a placeholder, not a green "none yet". */
  reading?: boolean;
  /** On a phone: one line for each role, and the whole summary of the picked one. */
  brief?: boolean;
  onPick: (role: LoopRole) => void;
}) {
  return (
    <div className="grid grid-cols-1 overflow-hidden border sm:grid-cols-2" role="group" aria-label="New agent role">
      {LOOP_ROLES.map((option) => {
        const Icon = ROLE_ICON[option];
        const picked = option === role;
        const count = counts[option];
        return (
          <button
            key={option}
            type="button"
            aria-pressed={picked}
            title={ROLE_SUMMARIES[option]}
            onClick={() => onPick(option)}
            className={cn(
              brief ? "min-h-11 py-1.5" : "py-2.5",
              "-mr-px -mb-px border-r border-b px-3 text-left transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/40",
              picked && "bg-foreground/[0.07] shadow-[inset_2px_0_0_var(--foreground)] hover:bg-foreground/[0.07]",
            )}
          >
            <span className="flex items-center gap-2">
              <Icon aria-hidden className={cn("size-4 shrink-0", picked ? "text-foreground" : "text-muted-foreground")} />
              <span className="font-mono text-xs font-semibold">{option}</span>
              {reading ? (
                <span className="flex-1">
                  <Skeleton className="h-2.5 w-12" />
                </span>
              ) : (
                <span className={cn("flex-1 text-[10px]", count ? "text-muted-foreground" : TONE_TEXT.good)}>{roleCountText(count)}</span>
              )}
              {picked && <Check aria-hidden className="size-4 shrink-0" />}
            </span>
            {(!brief || picked) && (
              <span className={cn("mt-1 pl-6 text-xs text-muted-foreground", brief ? "block" : "line-clamp-2 block")}>{ROLE_SUMMARIES[option]}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The roster PR as one status card: the PR and its state, its checks, and —
 * while it waits — that the card refreshes itself, with a Refresh for
 * whoever just merged on GitHub and will not wait for the poll. "Merged"
 * follows the agent's status, not the PR's own state: the base branch naming
 * the agent is what lets Start through.
 */
function RosterPrCard({
  name,
  base,
  status,
  card,
  checks,
  refreshing,
  onRefresh,
}: {
  name: string;
  base: string;
  status: PendingAgentView["status"];
  card: PendingCard;
  checks: string;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const merged = status === "ready";
  const state = merged || card.pr?.state === "merged" ? "merged" : card.pr?.state === "closed" ? "closed" : "open";
  const Icon = merged ? GitMerge : GitPullRequest;
  return (
    <div className="border">
      <div className="flex items-center gap-3 border-b px-3.5 py-3">
        <Icon aria-hidden className={cn("size-4.5 shrink-0", TONE_TEXT[card.tone])} />
        <div className="min-w-0 flex-1">
          {card.pr === null ? (
            <p className="text-sm font-semibold">No roster PR found for {name}</p>
          ) : (
            <a href={card.pr.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold hover:underline">
              {card.pr.title}
              <ExternalLink aria-hidden className="size-3" />
            </a>
          )}
          <p className="font-mono text-xs text-muted-foreground">
            {merged ? `${name} is on ${base}'s roster` : `adds ${name} to ${base}'s roster`}
          </p>
        </div>
        {(card.pr !== null || merged) && (
          <span className={cn("border px-2 py-0.5 text-xs font-semibold", BADGE_TONE[card.tone])}>
            {PR_BADGE[state]}
          </span>
        )}
      </div>
      {!merged && checks !== "" && <p className="border-b px-3.5 py-2 text-xs text-muted-foreground">{checks}</p>}
      {!merged && (
        <p className="flex items-center gap-2 px-3.5 py-2 text-xs text-muted-foreground">
          <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-status-info" />
          <span className="flex-1">
            {card.pr?.state === "merged"
              ? `Merged; waiting for ${base} as read here to list ${name}. A refresh fetches it.`
              : `Moves on to Start by itself once it merges · you can close this and come back from ${name}'s card`}
          </span>
          {/* Never disabled: the poll keeps a read out most of the time, and a click then is still a fresh ask. */}
          <Button variant="outline" size="sm" className="shrink-0" onClick={onRefresh}>
            <RotateCw aria-hidden className={cn("size-3.5", refreshing && "animate-spin")} />
            Refresh
          </Button>
        </p>
      )}
    </div>
  );
}

/** The flow's steps as a bar; `done` marks the ones behind `step` with a check. */
export function FlowSteps({ step, compact = false, steps = FLOW_STEPS }: { step: FlowStep; compact?: boolean; steps?: readonly FlowStep[] }) {
  const at = steps.indexOf(step);
  return (
    <ol className="flex gap-1" aria-label="Steps">
      {steps.map((each, index) => (
        <li
          key={each}
          aria-current={index === at ? "step" : undefined}
          className={cn("flex-1 text-[11px] text-muted-foreground", index === at && "font-semibold text-foreground")}
        >
          <span className={cn("mb-1 block h-0.5 rounded-full bg-border", index <= at && "bg-foreground")} />
          {compact ? "" : `${index + 1} `}
          {index === 0 && compact ? "Created" : FLOW_STEP_LABELS[each]}
          {index < at && <Check aria-hidden className="ml-1 inline size-3" />}
        </li>
      ))}
    </ol>
  );
}

/** `GET /api/agents/progress` for one name; null when it cannot be read. */
async function readProgress(name: string): Promise<AddProgressView | null> {
  try {
    const response = await fetch(api(`/api/agents/progress?name=${encodeURIComponent(name)}`), { cache: "no-store" });
    const answer = await decodeAnswer<{ progress: AddProgressView | null }>(response);
    return answer.ok && answer.value !== null ? answer.value.progress : null;
  } catch {
    return null;
  }
}

/** How often the dialog asks for Add agent's progress while its POST is out. */
const PROGRESS_POLL_MS = 700;

const STEP_ICON: Record<AddStepView["state"], LucideIcon> = {
  waiting: CircleDashed,
  running: LoaderCircle,
  done: CircleCheck,
  failed: CircleAlert,
  skipped: CircleDashed,
};

/**
 * Add agent's four steps as a checklist: live while Create runs, then with a
 * fix beside any step that failed — Rerun setup, or Retry for the labels or
 * the roster PR — so a partial Create is finished here, not on another page.
 */
function CreateChecklist({
  steps,
  fix,
  labels = ADD_STEP_LABELS,
}: {
  steps: AddStepView[];
  labels?: Record<AddStepKey, string>;
  /** The fix beside a failed step; null while Create still runs, when there is nothing to fix yet. */
  fix: ((key: AddStepKey) => ReactNode | null) | null;
}) {
  return (
    <ul className="border" aria-label="What Create agent did">
      {steps.map((step) => {
        const Icon = STEP_ICON[step.state];
        const tone = ADD_STEP_TONE[step.state];
        return (
          <li key={step.key} className="grid grid-cols-[1rem_1fr_auto] items-start gap-2.5 border-b px-3 py-2 text-xs last:border-b-0">
            <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", TONE_TEXT[tone], step.state === "running" && "animate-spin")} />
            <span className="min-w-0">
              <span className="block font-semibold">{labels[step.key]}</span>
              {step.detail !== "" && <span className="mt-px block break-words text-muted-foreground">{step.detail}</span>}
            </span>
            {(step.state === "failed" ? fix?.(step.key) : null) ?? (
              <span className={cn("text-xs font-semibold", TONE_TEXT[tone])}>{step.state}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What is open: a fresh Add agent, or the setup of an agent that exists already. */
type FlowTarget = { kind: "new" } | { kind: "resume"; name: string };

/** The roster PR as a button names it: `PR #12`, or `the PR`. */
export const prName = (card: PendingCard | null): string => card?.pr?.title ?? "the PR";

/**
 * Add agent, as one dialog: Create (name, role, and what Create makes, on one
 * screen), Merge PR, then Start.
 *
 * Only Create holds state of its own. From Create on, the agent is a worktree
 * the server lists under `pending`, so the later steps paint the polled view
 * and closing the dialog loses nothing: the agent's card reopens it at
 * `resumeStep`.
 */
function AddAgentFlow({
  target,
  view,
  reading,
  refreshing,
  onClose,
  onChanged,
  onStarted,
}: {
  target: FlowTarget;
  view: AgentsView | null;
  /** The agents view has not been read yet (a failed first read is not this): the role counts wait for it. */
  reading: boolean;
  /** A read of the agents view is out: the roster PR step's Refresh spins meanwhile. */
  refreshing: boolean;
  onClose: () => void;
  onChanged: () => void;
  /** Start went through: the dialog closes and the page says so. */
  onStarted: (name: string) => void;
}) {
  const [step, setStep] = useState<FlowStep>(() => {
    if (target.kind === "new") return "create";
    const agent = view?.pending.find((each) => each.name === target.name);
    return agent === undefined ? "merge" : resumeStep(agent);
  });
  const taken = takenNames(view);
  const [seed, setSeed] = useState(0);
  const [name, setName] = useState(target.kind === "resume" ? target.name : suggestName(taken));
  // Whether the operator typed the name: an untouched suggestion moves on if
  // the agents read lands after it was made and names it.
  const [typed, setTyped] = useState(false);
  const [role, setRole] = useState<LoopRole>("coder");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Said | null>(null);
  // The last Add agent answer's setup run, painted under the checklist.
  const [setup, setSetup] = useState<WorktreeSetupRecord | null>(null);
  const [progress, setProgress] = useState<AddStepView[] | null>(null);
  const [guide, setGuide] = useState(false);
  const phone = usePhone();
  const adding = useCommand("/api/agents");
  // The repositories of a project whose roster is its own: no PR stands between Create and Start (#927).
  const crew = view?.repos ?? null;
  const afterCreate: FlowStep = crew === null ? "merge" : "start";
  // An agent already on the roster starts as any other does.
  const starting = useCommand(crew === null ? "/api/agents/start" : "/api/start");
  const merging = useCommand("/api/agents/merge");
  const rerunning = useCommand("/api/agents/setup");
  const relabelling = useCommand("/api/agents/labels");
  const reopening = useCommand("/api/agents/roster-pr");
  // Checked only before Create: once it runs, the poll lists the name as pending.
  // Before Create only: once it answers, the agent's own name is taken.
  const naming = target.kind === "new" && step === "create" && progress === null;
  const problem = naming ? agentNameProblem(name, taken) : null;
  const clashes = naming && !typed && taken.has(name);
  useEffect(() => {
    if (clashes) setName(suggestName(takenNames(view), seed));
  }, [clashes, view, seed]);
  // The Create run in flight, so a progress read that lands late — after the
  // final one, or after the dialog closed — is dropped rather than painted.
  const run = useRef(0);
  useEffect(() => () => {
    run.current += 1;
  }, []);
  const agent = view?.pending.find((each) => each.name === name) ?? null;
  const card = agent === null ? null : pendingCard(agent);
  const base = view?.baseBranch ?? "the base branch";
  // The role a roster PR is opened with again: the one Create was given, else
  // the one its PR branch names. Neither known, no retry is offered.
  // A resumed agent whose role cannot be read (no PR branch to read it from)
  // gets the picker back, so its roster PR can still be opened again.
  const [rolePicked, setRolePicked] = useState(false);
  const retryRole: LoopRole | null = agent?.role ?? (target.kind === "new" || rolePicked ? role : null);
  const counts = roleCounts(view);
  const preflight = usePreflight(name);
  const askPreflight = preflight.ask;

  const go = (next: FlowStep) => {
    setNotice(null);
    setStep(next);
  };

  // A merge, here or on GitHub, moves the flow on as soon as the poll sees it.
  useEffect(() => {
    if (step === "merge" && agent?.status === "ready") {
      setNotice(null);
      setStep("start");
    }
  }, [step, agent?.status]);

  // The Start step asks preflight once as it opens: it is the one check that
  // blocks Start, and nothing else would run it.
  useEffect(() => {
    if (step === "start" && agent?.status === "ready" && !preflight.disabled) void askPreflight();
    // Once per arrival on the step, not on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, agent?.status === "ready"]);

  const create = async () => {
    setBusy(true);
    setSetup(null);
    setNotice(null);
    setProgress(ADD_STEPS.map((key) => ({ key, state: key === "worktree" ? "running" : "waiting", detail: "" })));
    const mine = ++run.current;
    const current = () => run.current === mine;
    // One read at a time, and none painted once this run is over. A finished
    // record is an earlier run's: only an unfinished one is this one's.
    let reading = false;
    let polled: AddStepView[] | null = null;
    const poll = setInterval(() => {
      if (reading) return;
      reading = true;
      void readProgress(name).then((read) => {
        reading = false;
        if (current() && read !== null && !read.finished) {
          polled = read.steps;
          setProgress(read.steps);
        }
      });
    }, PROGRESS_POLL_MS);
    const result = await adding.send<AddAgentResult>({ name, role });
    clearInterval(poll);
    if (!current()) return;
    // The final read is the run's own: the polls still out are dropped.
    const answered = ++run.current;
    setBusy(false);
    const settled = settleWrite(result, readAnswer<AddAgentResult>, onChanged);
    if (settled === null || !settled.ok || settled.answer.outcome === "refused") {
      // Nothing was created: back to the form, with the reason.
      setProgress(null);
      setNotice(saidOf(settled, addNotice));
      return;
    }
    const final = await readProgress(name);
    if (run.current !== answered) return;
    // An unreadable final record keeps the last one polled rather than losing the checklist.
    const steps = final?.steps ?? polled;
    setProgress(steps);
    setSetup(settled.answer.setup);
    // Every step done: straight on to the roster PR. A step that failed stays
    // up here, with its fix beside it.
    if (steps === null || !createNeedsHand(steps)) go(afterCreate);
  };

  /** Mark one step of the checklist fixed once its retry went through. */
  const fixed = (key: AddStepKey, detail: string) =>
    setProgress((current) => current?.map((entry) => (entry.key === key ? { key, state: "done", detail } : entry)) ?? null);

  const retry = async (key: AddStepKey) => {
    setBusy(true);
    setNotice(null);
    if (key === "setup") {
      const settled = settleResult(await rerunning.send<RerunSetupResult>({ name }), readAnswer<RerunSetupResult>);
      setNotice(
        saidOf(settled, (answer) => {
          setSetup(answer.setup);
          if (answer.outcome !== "passed") return rerunNotice(answer);
          fixed("setup", answer.why);
          return null;
        }),
      );
    } else if (key === "labels") {
      const settled = settleResult(await relabelling.send<RetryLabelsResult>({ name }), readAnswer<RetryLabelsResult>);
      setNotice(
        saidOf(settled, (answer) => {
          if (answer.outcome !== "created") return retryLabelsNotice(answer);
          fixed("labels", answer.why);
          return null;
        }),
      );
    } else if (key === "pr") {
      const settled = settleResult(await reopening.send<RetryRosterPrResult>({ name, role: retryRole }), readAnswer<RetryRosterPrResult>);
      setNotice(
        saidOf(settled, (answer) => {
          if (answer.outcome !== "opened") return retryPrNotice(answer);
          fixed("pr", answer.pr?.url ?? answer.why);
          return null;
        }),
      );
    }
    setBusy(false);
    onChanged();
  };

  const merge = async () => {
    setBusy(true);
    setNotice(null);
    const result = await merging.send<MergeRosterPrResult>({ name, confirm: true });
    setBusy(false);
    setNotice(saidOf(settleWrite(result, readAnswer<MergeRosterPrResult>, onChanged), mergeNotice));
  };

  const reopen = async () => {
    setBusy(true);
    setNotice(null);
    const result = await reopening.send<RetryRosterPrResult>({ name, role: retryRole });
    setBusy(false);
    setNotice(saidOf(settleWrite(result, readAnswer<RetryRosterPrResult>, onChanged), retryPrNotice));
  };

  const start = async () => {
    setBusy(true);
    setNotice(null);
    // Relayed on the remote page: the module follows it, and `starting.queued` says so meanwhile.
    const result = await starting.send<StartResult>(crew === null ? { name } : { loop: name });
    setBusy(false);
    // The reads are refreshed whatever the answer: a refused start may still have changed what they show.
    const settled = settleWrite(result, readAnswer<StartResult>, onChanged);
    if (settled?.ok && settled.answer.outcome === "started") {
      onStarted(name);
      return;
    }
    setNotice(saidOf(settled, startNotice));
  };

  const fixCommands: Partial<Record<AddStepKey, typeof rerunning>> = { setup: rerunning, labels: relabelling, pr: reopening };
  const fixButton = (key: AddStepKey): ReactNode | null => {
    // Adding again goes on where the first run stopped, and keeps the worktrees there are.
    if (crew !== null && (key === "pr" || key === "worktree")) {
      return (
        <Button size="xs" variant="outline" disabled={busy || adding.disabled} onClick={() => void create()}>
          <RotateCw className="size-3" />
          Try again
        </Button>
      );
    }
    const command = fixCommands[key];
    const label = ADD_STEP_FIX[key];
    if (command === undefined || label === undefined) return null;
    const roleless = key === "pr" && retryRole === null;
    return (
      <DisabledTip why={roleless ? ROLELESS : command.why} disabled={busy || command.disabled || roleless}>
        <Button
          size="xs"
          variant="outline"
          disabled={busy || command.disabled || roleless}
          onClick={() => void retry(key)}
        >
          <RotateCw className="size-3" />
          {label}
        </Button>
      </DisabledTip>
    );
  };

  const action = agent === null ? null : nextAction(agent);
  const preflightRow: ReadinessLine | null =
    preflight.line ??
    (preflight.busy
      ? { key: "preflight", label: "preflight verdict", state: "unknown", effect: "blocks", tone: "info", reason: "checking…" }
      : null);
  const startLines = card === null ? [] : [...card.readiness, ...(preflightRow === null ? [] : [preflightRow])];
  const creating = step === "create" && progress !== null;
  const makes = (
    <ul className="space-y-1 text-muted-foreground">
      <li className="flex gap-2">
        <FolderPlus aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>
          a worktree <span className="font-mono text-foreground">{name || "<name>"}</span>{" "}
          {crew === null ? (
            <>
              at <span className="font-mono text-foreground">{base}</span>, and runs the project's setup steps in it
            </>
          ) : (
            <>
              in <span className="font-mono text-foreground">{namesOf(reposFor(crew, role).map((repo) => repo.key))}</span>, at the repository's base branch
              and with its setup steps
            </>
          )}
        </span>
      </li>
      <li className="flex gap-2">
        <GitPullRequest aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>
          {crew === null ? "a PR adding" : "no PR: it puts"} <span className="font-mono text-foreground">{name || "<name>"}</span> as a{" "}
          <span className="font-mono text-foreground">{role}</span> {crew === null ? "to the roster" : "on the project's roster"}
        </span>
      </li>
      <li className="flex gap-2">
        <Tag aria-hidden className="mt-px size-3.5 shrink-0" />
        <span>
          labels <span className="font-mono text-foreground">{ownLabels(name || "<name>").join(", ")}</span>, plus any its
          role needs
        </span>
      </li>
    </ul>
  );

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          // On a phone the middle scrolls, and the main button stays at the foot.
          className={phone ? "flex flex-col gap-3 overflow-hidden p-4" : "gap-4 sm:max-w-xl"}
          // The name field is the first, and its keyboard would cover the roles.
          onOpenAutoFocus={
            phone
              ? (event) => {
                  event.preventDefault();
                  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
                }
              : undefined
          }
        >
          {/* Clear of the dialog's close button, which sits over the top-right corner. */}
          <DialogHeader className="pr-10">
            <DialogTitle>{step === "create" && !creating ? `Add an agent to ${view?.project ?? "this project"}` : `Setting up ${name}`}</DialogTitle>
            <DialogDescription className="sr-only">Add a new agent, step by step.</DialogDescription>
            <FlowSteps step={step} steps={crew === null ? FLOW_STEPS : CREW_FLOW_STEPS} />
          </DialogHeader>

          {/* Out to the dialog's edges, so a field's focus ring is not cut. */}
          <div className={phone ? "-mx-4 min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-1" : "min-h-56 space-y-3"}>
            {step === "create" && !creating && (
              <form
                id="add-agent-create"
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (problem === null && !busy && !adding.disabled) void create();
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="new-agent-name">Name</Label>
                  <span className="flex gap-1.5">
                    <Input
                      id="new-agent-name"
                      autoFocus={!phone}
                      placeholder="one lowercase word"
                      className="font-mono"
                      value={name}
                      onChange={(event) => {
                        setTyped(true);
                        setName(event.target.value.trim());
                      }}
                      aria-invalid={name !== "" && problem !== null}
                      aria-describedby="new-agent-name-hint"
                    />
                    <Tip content="Suggest another name">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Suggest another name"
                        onClick={() => {
                          setTyped(false);
                          setSeed(seed + 1);
                          setName(suggestName(taken, seed + 1));
                        }}
                      >
                        <RotateCw className="size-3.5" />
                      </Button>
                    </Tip>
                  </span>
                  {name !== "" && problem !== null ? (
                    <p id="new-agent-name-hint" className="text-xs text-status-bad">
                      {problem}
                      {phone && taken.has(name) && <> Taken: {[...taken].sort().join(", ")}.</>}
                    </p>
                  ) : (
                    <p id="new-agent-name-hint" className="text-xs text-muted-foreground">
                      One lowercase word: the agent, its worktree and its claim labels.
                      {!phone && taken.size > 0 && <> Taken: {[...taken].sort().join(", ")}.</>}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5 pt-1">
                  <Label>Role</Label>
                  <p className="text-xs text-muted-foreground">
                    {crew === null ? "Hard to undo once the roster PR merges, so each role says what it does." : "An agent keeps its role, so each one says what it does."}
                  </p>
                  <RolePicker role={role} counts={counts} reading={reading} brief={phone} onPick={setRole} />
                </div>
                {phone ? (
                  <Fold
                    memory={null}
                    level={3}
                    title="Create agent will make"
                    summary={crew === null ? "a worktree, a roster PR and its labels" : "worktrees, its place on the roster and its labels"}
                    className="border"
                  >
                    <div className="px-3 pb-3 text-xs">{makes}</div>
                  </Fold>
                ) : (
                  <div className="border px-3 py-2.5 text-xs">
                    <p className="mb-1.5 text-xs font-semibold text-muted-foreground">Create agent will make</p>
                    {makes}
                  </div>
                )}
              </form>
            )}

            {creating && progress !== null && <CreateChecklist steps={progress} {...(crew === null ? {} : { labels: { ...ADD_STEP_LABELS, worktree: "Worktrees", pr: "Roster" } })} fix={busy && adding.pending ? null : fixButton} />}

            {step === "merge" && agent !== null && agent.role === null && target.kind === "resume" && action === "retry-pr" && (
              <div className="space-y-1.5">
                <Label>Role</Label>
                <p className="text-xs text-muted-foreground">
                  {name}'s role could not be read: there is no roster PR to read it from. Choose the role its roster PR adds it as.
                </p>
                <RolePicker
                  role={role}
                  counts={counts}
                  reading={reading}
                  brief={phone}
                  onPick={(picked) => {
                    setRole(picked);
                    setRolePicked(true);
                  }}
                />
              </div>
            )}
            {step === "merge" &&
              (agent === null || card === null ? (
                <p className="text-sm text-muted-foreground">Reading {name}'s worktree…</p>
              ) : (
                <RosterPrCard
                  name={name}
                  base={base}
                  status={agent.status}
                  card={card}
                  checks={prChecksText(agent.pr)}
                  refreshing={refreshing}
                  onRefresh={onChanged}
                />
              ))}

            {step === "start" && crew !== null && (
              <p className="text-sm text-muted-foreground">{name} is on the project's roster. Start runs it in each repository it has a worktree in, and it works in one of them at a time.</p>
            )}
            {step === "start" &&
              crew === null &&
              (agent === null || card === null ? (
                <p className="text-sm text-muted-foreground">
                  {name} is no longer listed as a new agent; it shows on the Agents page once its supervisor runs.
                </p>
              ) : (
                <>
                  <GroupedReadiness
                    lines={startLines}
                    action={(line) =>
                      line.key === "node-modules" && line.state === "fail" ? (
                        fixButton("setup")
                      ) : line.key === "labels" && line.state === "fail" ? (
                        fixButton("labels")
                      ) : line.key === "preflight" && !preflight.busy ? (
                        <DisabledTip why={preflight.why} disabled={preflight.disabled}>
                          <Tip content="Check preflight again">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={preflight.disabled}
                              onClick={() => void askPreflight()}
                            >
                              <RotateCw className="size-3" />
                              {line.state === "pass" ? "Again" : "Check again"}
                            </Button>
                          </Tip>
                        </DisabledTip>
                      ) : null
                    }
                  />
                  {preflight.failure !== null && <p className="text-xs text-status-bad">Preflight could not be asked: {preflight.failure}</p>}
                  {/* The preflight GET is no command route; it serves the add flow, so it shares Add agent's lock. */}
                  <LocalOnlyNote route="/api/agents" />
                </>
              ))}

            {starting.queued && <p className="text-xs text-muted-foreground">{RELAY_QUEUED}…</p>}
            {notice && <Answer notice={notice} />}
            <SetupSteps record={setup} />
          </div>

          <DialogFooter className={phone ? "shrink-0 flex-row flex-wrap items-center justify-between [&_:is(button,a)]:min-h-11" : "items-center sm:justify-between"}>
            <Button variant="ghost" size="sm" onClick={() => setGuide(true)}>
              <BookOpen className="size-3.5" />
              Manual steps
            </Button>
            <span className="flex flex-wrap items-center justify-end gap-2">
              <LocalOnlyNote route="/api/agents" />
              {step === "create" && !creating && (
                <DisabledTip why={adding.why} disabled={problem !== null || busy || adding.disabled}>
                  <Button
                    type="submit"
                    form="add-agent-create"
                    size="sm"
                    disabled={problem !== null || busy || adding.disabled}
                  >
                    <Plus className="size-3.5" />
                    Create agent
                  </Button>
                </DisabledTip>
              )}
              {creating && (
                <Button size="sm" variant={busy ? "outline" : "default"} disabled={busy} onClick={() => go(afterCreate)}>
                  {busy ? "Creating…" : "Continue"}
                </Button>
              )}
              {step === "merge" && action === "merge" && (
                <DisabledTip why={merging.why} disabled={busy || merging.disabled}>
                  <Button
                    size="sm"
                    disabled={busy || merging.disabled}
                    onClick={() => void merge()}
                  >
                    <GitMerge className="size-3.5" />
                    {busy ? "Merging…" : `Merge ${prName(card)}`}
                  </Button>
                </DisabledTip>
              )}
              {step === "merge" && action === "open-pr" && card?.pr && (
                <Button size="sm" variant="outline" asChild>
                  <a href={card.pr.href} target="_blank" rel="noreferrer">
                    Open {prName(card)} on GitHub
                    <ExternalLink className="size-3" />
                  </a>
                </Button>
              )}
              {step === "merge" && action === "retry-pr" && (
                <DisabledTip why={retryRole === null ? ROLELESS : reopening.why} disabled={busy || reopening.disabled || retryRole === null}>
                  <Button
                    size="sm"
                    disabled={busy || reopening.disabled || retryRole === null}
                    onClick={() => void reopen()}
                  >
                    <GitPullRequest className="size-3.5" />
                    Open roster PR again
                  </Button>
                </DisabledTip>
              )}
              {step === "merge" && action === "wait" && (
                <Button size="sm" disabled={refreshing} onClick={onChanged}>
                  <RotateCw className={cn("size-3.5", refreshing && "animate-spin")} />
                  Check {base} again
                </Button>
              )}
              {step === "start" && (
                <DisabledTip why={starting.why} disabled={busy || (agent === null && crew === null) || starting.disabled}>
                  <Button
                    size="sm"
                    disabled={busy || (agent === null && crew === null) || starting.disabled}
                    onClick={() => void start()}
                  >
                    <Play className="size-3.5" />
                    {busy ? "Starting…" : `Start ${name}`}
                  </Button>
                </DisabledTip>
              )}
            </span>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Sheet open={guide} onOpenChange={setGuide}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>Manual steps</SheetTitle>
            <SheetDescription>What Add agent automates, step by step, with this project's values.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            <AgentGuide name={name === "" || agentNameProblem(name) !== null ? null : name} />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** What one agent being set up waits for, and what its last command answered. */
export interface PendingSetup {
  busy: boolean;
  notice: Said | null;
  /** The last setup run's steps. */
  setup: WorktreeSetupRecord | null;
}

const NO_SETUP: PendingSetup = { busy: false, notice: null, setup: null };

export type PendingSetups = ReturnType<typeof usePendingSetups>;

/**
 * The commands of agents that are being set up, and where each agent stands
 * with its own. By name and above what draws them, so on a phone an answer
 * outlives the sheet it was asked from.
 */
export function usePendingSetups(onChanged: () => void, onStarted: (name: string) => void) {
  const [states, setStates] = useState<ReadonlyMap<string, PendingSetup>>(new Map());
  const merging = useCommand("/api/agents/merge");
  const starting = useCommand("/api/agents/start");
  const rerunning = useCommand("/api/agents/setup");
  const reopening = useCommand("/api/agents/roster-pr");
  const deleting = useCommand("/api/agents/delete");
  const relabelling = useCommand("/api/agents/labels");

  const patch = (name: string, change: Partial<PendingSetup>) =>
    setStates((all) => new Map(all).set(name, { ...(all.get(name) ?? NO_SETUP), ...change }));

  const run = async <T,>(name: string, send: () => Promise<Result<unknown, CommandError>>, paint: (value: T) => Said | null): Promise<Settled<T>> => {
    patch(name, { busy: true, notice: null });
    const result = await send();
    const settled = settleWrite(result, readAnswer<T>, onChanged);
    patch(name, { busy: false, notice: saidOf(settled, paint) });
    return settled;
  };

  return {
    of: (name: string): PendingSetup => states.get(name) ?? NO_SETUP,
    /** Drops what was said of an agent that is gone: another may take its name. */
    forget: useCallback((gone: (name: string) => boolean) => {
      setStates((all) => ([...all.keys()].some(gone) ? new Map([...all].filter(([name]) => !gone(name))) : all));
    }, []),
    merging,
    starting,
    rerunning,
    reopening,
    deleting,
    relabelling,
    merge: ({ name }: PendingAgentView) => run(name, () => merging.send<MergeRosterPrResult>({ name, confirm: true }), mergeNotice),
    start: async ({ name }: PendingAgentView) => {
      const settled = await run(name, () => starting.send<StartResult>({ name }), startNotice);
      if (settled?.ok && settled.answer.outcome === "started") {
        patch(name, { notice: null });
        onStarted(name);
      }
    },
    rerun: ({ name }: PendingAgentView) =>
      run(
        name,
        () => rerunning.send<RerunSetupResult>({ name }),
        (value: RerunSetupResult) => {
          patch(name, { setup: value.setup });
          return rerunNotice(value);
        },
      ),
    reopen: ({ name, role }: PendingAgentView) => run(name, () => reopening.send<RetryRosterPrResult>({ name, role }), retryPrNotice),
    relabel: ({ name }: PendingAgentView) => run(name, () => relabelling.send<RetryLabelsResult>({ name }), retryLabelsNotice),
    remove: ({ name }: PendingAgentView, deleteLabels: boolean) =>
      run(name, () => deleting.send<DeleteAgentResult>({ name, confirm: true, deleteLabels }), deleteNotice),
  };
}

/** Create could not make every label: Start stays refused until a retry does. */
export const labelsMissing = (agent: PendingAgentView): boolean => agent.readiness.some((item) => item.key === "labels" && item.state === "fail");

/** What Cancel, or Retire for one the base branch lists already, takes away. */
export function RemovalList({ agent, card }: { agent: PendingAgentView; card: PendingCard }) {
  return (
    <ul className="space-y-0.5 text-muted-foreground">
      <li>remove its worktree</li>
      {agent.status !== "ready" && card.pr?.state === "open" && <li>close {prName(card)} and delete its branch</li>}
      {agent.status === "ready" && <li>open a PR taking it off the roster</li>}
    </ul>
  );
}

/** The roster PR, its checks and how many of the readiness checks pass. */
export function PendingFacts({ agent, card }: { agent: PendingAgentView; card: PendingCard }) {
  const checks = prChecksText(agent.pr);
  return (
    <div className="space-y-0.5 text-xs">
      {card.pr ? (
        <a href={card.pr.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-status-info hover:underline">
          <GitPullRequest className="size-3.5" />
          {card.pr.label}
          <ExternalLink className="size-3" />
        </a>
      ) : (
        <p className="text-muted-foreground">No roster PR found</p>
      )}
      {agent.status !== "ready" && checks !== "" && <p className="text-muted-foreground">{checks}</p>}
      {card.readiness.length > 0 && (
        <p className={card.outstanding === 0 ? TONE_TEXT.good : TONE_TEXT.warn}>
          {card.outstanding === 0 ? `all ${card.readiness.length} checks pass` : `${card.outstanding} of ${card.readiness.length} checks outstanding`}
        </p>
      )}
    </div>
  );
}

/**
 * A new agent's card: where it is (Created, Merge PR, Start), its roster PR
 * and checks, and its next step as the main button — Merge, Open on GitHub,
 * Open roster PR again, or Start. Rerun setup and Cancel are under a visible
 * menu rather than always on the card.
 */
function PendingAgentCard({
  agent,
  onOpen,
  onChanged,
  onStarted,
}: {
  agent: PendingAgentView;
  onOpen: () => void;
  onChanged: () => void;
  onStarted: (name: string) => void;
}) {
  const card = pendingCard(agent);
  const action = nextAction(agent);
  const [cancelling, setCancelling] = useState(false);
  const [mergeArmed, setMergeArmed] = useState(false);
  const [dropLabels, setDropLabels] = useState(false);
  const setups = usePendingSetups(onChanged, onStarted);
  const { merging, starting, rerunning, reopening, deleting, relabelling } = setups;
  const { busy, notice, setup } = setups.of(agent.name);

  const primary: ReactNode = (() => {
    switch (action) {
      case "merge":
        // Two clicks: a merge changes the base branch, and a card is easy to hit by accident.
        return mergeArmed ? (
          <span className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={busy || merging.disabled}
              onClick={() => {
                setMergeArmed(false);
                void setups.merge(agent);
              }}
            >
              <GitMerge className="size-3.5" />
              Merge into the base branch
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMergeArmed(false)}>
              Cancel
            </Button>
          </span>
        ) : (
          <DisabledTip why={merging.why} disabled={busy || merging.disabled}>
            <Button
              size="sm"
              disabled={busy || merging.disabled}
              onClick={() => setMergeArmed(true)}
            >
              <GitMerge className="size-3.5" />
              Merge {prName(card)}…
            </Button>
          </DisabledTip>
        );
      case "wait":
        return (
          <Tip content="Merged; read the base branch again">
            <Button size="sm" variant="outline" disabled={busy} onClick={onChanged}>
              <RotateCw className="size-3.5" />
              Refresh
            </Button>
          </Tip>
        );
      case "open-pr":
        return card.pr === null ? null : (
          <Button size="sm" variant="outline" asChild>
            <a href={card.pr.href} target="_blank" rel="noreferrer">
              Open {prName(card)}
              <ExternalLink className="size-3" />
            </a>
          </Button>
        );
      case "retry-pr":
        return (
          <DisabledTip why={agent.role === null ? ROLELESS : reopening.why} disabled={busy || reopening.disabled}>
            <Tip content={agent.role === null ? ROLELESS : undefined}>
              <Button
                size="sm"
                disabled={busy || reopening.disabled}
                onClick={() => (agent.role === null ? onOpen() : void setups.reopen(agent))}
              >
                <GitPullRequest className="size-3.5" />
                Open roster PR again
              </Button>
            </Tip>
          </DisabledTip>
        );
      case "start":
        return (
          <DisabledTip why={starting.why} disabled={busy || starting.disabled}>
            <Button
              size="sm"
              disabled={busy || starting.disabled}
              onClick={() => void setups.start(agent)}
            >
              <Play className="size-3.5" />
              Start {agent.name}
            </Button>
          </DisabledTip>
        );
    }
  })();

  // The base branch lists it already: removing it now takes it off the roster by PR.
  const retiring = agent.status === "ready";
  return (
    <div className="space-y-3 rounded-xl border border-dashed bg-card p-4">
      <div className="flex items-center gap-2">
        <span className="font-mono font-semibold">{agent.name}</span>
        <span className="text-xs text-muted-foreground">{agent.role ?? "role unknown"}</span>
        <span className="flex-1" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="size-7" title="More actions" aria-label={`More actions for ${agent.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem
              disabled={busy || rerunning.disabled}
              onSelect={() => void setups.rerun(agent)}
            >
              <RotateCw />
              Rerun setup
            </DropdownMenuItem>
            {labelsMissing(agent) && (
              <DropdownMenuItem
                disabled={busy || relabelling.disabled}
                onSelect={() => void setups.relabel(agent)}
              >
                <Tag />
                Retry labels
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" disabled={busy || deleting.disabled} onSelect={() => setCancelling(true)}>
              <Trash2 />
              {retiring ? `Retire ${agent.name}…` : `Cancel ${agent.name}…`}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <FlowSteps step={agentStage(agent)} compact />
      <PendingFacts agent={agent} card={card} />
      {cancelling ? (
        <div className="space-y-2 border px-3 py-2.5 text-xs">
          <p className="text-xs font-semibold text-muted-foreground">
            {retiring ? "Retire" : "Cancel"} {agent.name} will
          </p>
          <RemovalList agent={agent} card={card} />
          {agent.status !== "ready" && (
            <label className="flex items-center gap-2">
              <Checkbox checked={dropLabels} onCheckedChange={(checked) => setDropLabels(checked === true)} />
              <span>also delete its labels ({ownLabels(agent.name).join(", ")})</span>
            </label>
          )}
          <span className="flex flex-wrap gap-2">
            <DisabledTip why={deleting.why} disabled={busy || deleting.disabled}>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy || deleting.disabled}
                onClick={() => {
                  setCancelling(false);
                  void setups.remove(agent, dropLabels);
                }}
              >
                {retiring ? "Retire" : "Cancel"} {agent.name}
              </Button>
            </DisabledTip>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setCancelling(false)}>
              Keep
            </Button>
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {primary}
          <Button size="sm" variant="outline" onClick={onOpen}>
            Open setup
          </Button>
        </div>
      )}
      {starting.queued && <p className="text-xs text-muted-foreground">{RELAY_QUEUED}…</p>}
      {notice && <Answer notice={notice} />}
      <SetupSteps record={setup} />
    </div>
  );
}

/** How long the "Started" toast stays up before it goes by itself. */
const STARTED_TOAST_MS = 10_000;

/** After Start: a toast with a link to the new agent's page, so the dialog can close. */
function StartedToast({ project, name, onDismiss }: { project: string; name: string; onDismiss: () => void }) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    const timer = setTimeout(() => dismiss.current(), STARTED_TOAST_MS);
    return () => clearTimeout(timer);
  }, [name]);
  const href = pagePath(project, `/loops/${encodeURIComponent(name)}`);
  return (
    <div
      role="status"
      data-corner-note
      className="fixed right-4 bottom-4 z-50 flex max-w-sm items-start gap-2.5 border border-l-2 border-status-good/35 border-l-status-good bg-popover px-3 py-2.5 text-sm shadow-lg"
    >
      <CircleCheck className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT.good)} />
      <div className="min-w-0 space-y-0.5">
        <p className={cn("font-semibold", TONE_TEXT.good)}>Started {name}</p>
        <p className="text-muted-foreground">
          Its first iteration is starting.{" "}
          <InAppLink href={href} className="text-status-info hover:underline" onClick={onDismiss}>
            Open {name} →
          </InAppLink>
        </p>
      </div>
      <Button size="icon" variant="ghost" className="size-6" aria-label="Dismiss" onClick={onDismiss}>
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

/** What a phone's page draws of `AgentsAdmin`, each where it belongs. */
export interface AdminParts {
  setup: {
    /** Null until the agents are read. */
    pending: readonly PendingAgentView[] | null;
    setups: PendingSetups;
    onOpen: (name: string) => void;
    onRefresh: () => void;
    /** The agent that was started last. */
    started: string | null;
  };
  add: ReactNode;
}

/**
 * The agents page's Add agent button, and a card for each agent its roster
 * does not list yet. The button opens the Add agent dialog fresh; a card's
 * Open setup opens it at the step its agent has reached.
 *
 * A phone puts the parts in other places of the page, so there `phone` draws
 * them (#999). The dialog stays here either way: turning the device keeps it
 * open, with what was typed in it.
 */
export function AgentsAdmin({
  onChanged,
  phone,
  main = false,
}: {
  onChanged: () => void;
  phone?: (parts: AdminParts) => ReactNode;
  /** On a phone: Add agent is the page's main button, not a quiet one after the agents. */
  main?: boolean;
}) {
  const agents = useAgents();
  // A failed read keeps the last roster on screen, and says it is stale.
  const view = agents.read.state === "loading" ? null : agents.read.data;
  const unreadable = agents.read.state === "error" ? agents.read.message : null;
  const { refresh } = agents;
  const [flow, setFlow] = useState<FlowTarget | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const adding = useCommandAvailability("/api/agents");
  const changed = useCallback(() => {
    refresh();
    onChanged();
  }, [refresh, onChanged]);
  const onStarted = useCallback((name: string) => {
    setFlow(null);
    setStarted(name);
  }, []);
  const setups = usePendingSetups(changed, onStarted);
  const wide = phone !== undefined;

  const add = (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className={cn("flex items-center gap-2", wide && "w-full flex-col items-stretch")}>
          <LocalOnlyNote route="/api/agents" />
          <DisabledTip why={adding.why} disabled={adding.disabled}>
            <Button
              size="sm"
              variant={wide && !main ? "outline" : "default"}
              className={wide ? "h-11 w-full" : undefined}
              disabled={adding.disabled}
              onClick={() => setFlow({ kind: "new" })}
            >
              <Plus className="size-3.5" />
              Add agent
            </Button>
          </DisabledTip>
        </span>
      </div>
      {unreadable !== null && <p className="text-xs text-muted-foreground">The agents could not be read: {unreadable}</p>}
      {view?.problem && <p className="text-xs text-muted-foreground">{view.problem}</p>}
    </>
  );
  const cards = view !== null && view.pending.length > 0 && (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Agents being set up">
      {view.pending.map((agent) => (
        <PendingAgentCard
          key={agent.name}
          agent={agent}
          onOpen={() => setFlow({ kind: "resume", name: agent.name })}
          onChanged={changed}
          onStarted={onStarted}
        />
      ))}
    </div>
  );

  return (
    <section className={phone ? "space-y-4" : "space-y-3"} aria-label={phone ? undefined : "Add and set up agents"}>
      {phone ? (
        phone({
          setup: { pending: view?.pending ?? null, setups, onOpen: (name) => setFlow({ kind: "resume", name }), onRefresh: changed, started },
          add: (
            <div className="space-y-3" role="group" aria-label="Add an agent">
              {add}
            </div>
          ),
        })
      ) : (
        <>
          {add}
          {cards}
        </>
      )}
      {flow !== null && (
        <AddAgentFlow
          key={flow.kind === "new" ? "new" : flow.name}
          target={flow}
          view={view}
          reading={agents.read.state === "loading"}
          refreshing={agents.busy}
          onClose={() => setFlow(null)}
          onChanged={changed}
          onStarted={onStarted}
        />
      )}
      {started !== null && view !== null && <StartedToast project={view.project} name={started} onDismiss={() => setStarted(null)} />}
    </section>
  );
}

/**
 * Give a roster loop the checkout it has none of, from its page — the case a
 * project onboarded through the dashboard leaves behind, where every name in
 * `loops` came from the setup PR and Add agent refuses it for being on the
 * roster already (felipearos/ralph#189).
 *
 * One click, not two: it creates a worktree and removes nothing.
 */
export function CreateAgentCheckout({ loop, missing = null, onCreated }: { loop: string; /** The repositories it has none in, in a project of several. */ missing?: string[] | null; onCreated: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Said | null>(null);
  const [setup, setSetup] = useState<WorktreeSetupRecord | null>(null);
  const command = useCommand("/api/agents/checkout");
  return (
    <div className="space-y-2">
      {missing === null ? (
        <p className="text-sm text-muted-foreground">
          Makes {loop}'s worktree at the workspace path, detached at the project's base branch, with its{" "}
          <code>.ralph/loop-name</code> and log directory — the same checkout Add agent makes. No roster PR: {loop} is on
          the roster already.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {loop} takes no ticket of {namesOf(missing)} until it has a worktree there. This makes it at the repository's base branch.
        </p>
      )}
      <DisabledTip why={command.why} disabled={busy || command.disabled}>
        <Button
          size="sm"
          disabled={busy || command.disabled}
          onClick={async () => {
            setBusy(true);
            setSetup(null);
            const result = await command.send<CreateCheckoutResult>({ name: loop });
            setBusy(false);
            // Refreshed whatever the answer: a checkout that failed part-way may still have made the worktree.
            const settled = settleWrite(result, readAnswer<CreateCheckoutResult>, onCreated);
            setNotice(saidOf(settled, checkoutNotice));
            setSetup(settled?.ok ? settled.answer.setup : null);
          }}
        >
          <FolderPlus className="size-3.5" />
          {busy ? "Creating checkout…" : "Create checkout"}
        </Button>
      </DisabledTip>
      <LocalOnlyNote route="/api/agents/checkout" className="ml-2" />
      {notice && <Answer notice={notice} />}
      <SetupSteps record={setup} />
    </div>
  );
}

/**
 * A roster loop's worktree actions, from its page: Rerun setup (the
 * project's `worktreeSetup` steps again, for a setup that stopped) and Retire
 * (remove the worktree and open a PR taking it off the roster). The server
 * refuses both while its supervisor runs, so while it does the section says
 * so once, with a Stop beside it, rather than leaving two dead buttons.
 */
export function WorktreeActions({ entry, onDone }: { entry: DashboardLoop; onDone: () => void }) {
  const { loop } = entry;
  const live = anyLive(entry);
  const several = entry.supervisors !== undefined;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Said | null>(null);
  const [setup, setSetup] = useState<WorktreeSetupRecord | null>(null);
  const [stopArmed, setStopArmed] = useState(false);
  const rerun = useCommand("/api/agents/setup");
  const retire = useCommand("/api/agents/delete");
  const stop = useCommand("/api/control");

  const sendStop = async () => {
    setStopArmed(false);
    setBusy(true);
    setNotice(null);
    const [path, body] = requestFor(entry, "stop", { stopKind: "blocked", why: "stopped from the dashboard", confirm: true });
    const result = await stop.send<ControlResult>(body, {}, path);
    setBusy(false);
    // An empty 2xx is no proof the stop was queued: it settles as a failure, never as "Stop sent".
    setNotice(
      saidOf(settleWrite(result, readAnswer<ControlResult>, onDone), () => ({
        tone: "info",
        title: `Stop sent to ${loop}`,
        detail: "It stops at its next iteration boundary; these unlock once its supervisor exits.",
      })),
    );
  };

  return (
    <div className="space-y-3">
      {live && (
        <div className="flex flex-wrap items-center gap-2 border border-l-2 border-status-warn/35 border-l-status-warn bg-status-warn/[0.05] px-3 py-2 text-sm">
          <span className="flex-1">{loop} is running. These need it stopped.</span>
          {stopArmed ? (
            <span className="flex gap-2">
              <Button size="sm" variant="destructive" disabled={busy || stop.disabled} onClick={() => void sendStop()}>
                <CircleStop className="size-3.5" />
                Stop at next iteration
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStopArmed(false)}>
                Cancel
              </Button>
            </span>
          ) : (
            <DisabledTip why={stop.why} disabled={busy || stop.disabled}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || stop.disabled}
                onClick={() => setStopArmed(true)}
              >
                <CircleStop className="size-3.5" />
                Stop {loop}…
              </Button>
            </DisabledTip>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Run the project's setup steps again, stopping at the first that fails.</p>
        {/* While it runs the notice above says why, so no dead button sits here. */}
        <span className={cn("flex items-center gap-2", live && "hidden")}>
          <LocalOnlyNote route="/api/agents/setup" />
          <DisabledTip why={rerun.disabled ? rerun.why : live ? `Stop ${loop} first.` : undefined} disabled={busy || live || rerun.disabled}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || live || rerun.disabled}
              onClick={async () => {
                setBusy(true);
                setSetup(null);
                setNotice(null);
                const result = await rerun.send<RerunSetupResult>({ name: loop });
                setBusy(false);
                const settled = settleWrite(result, readAnswer<RerunSetupResult>, onDone);
                setNotice(saidOf(settled, rerunNotice));
                if (settled?.ok) setSetup(settled.answer.setup);
              }}
            >
              <RotateCw className="size-3.5" />
              {busy && rerun.pending ? "Running setup…" : "Rerun setup"}
            </Button>
          </DisabledTip>
        </span>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {several ? <>Remove its worktree in every repository and take {loop} off the project's roster.</> : <>Remove its worktree and open a PR taking {loop} off the roster.</>}
        </p>
        <span className={cn("flex items-center gap-2", live && "hidden")}>
          <LocalOnlyNote route="/api/agents/delete" />
          <Confirming
            label={`Retire ${loop}…`}
            confirm={`Retire ${loop}`}
            busy={busy}
            unavailable={live || retire.disabled}
            why={retire.why ?? (live ? `Stop ${loop} first.` : null)}
            armedDetails={
              <p className="text-xs text-muted-foreground">
                {several ? "Refused while one of them has changes in it." : <><code>git worktree remove</code> refuses a worktree with changes in it; the roster PR still has to merge.</>}
              </p>
            }
            onConfirm={async () => {
              setBusy(true);
              setNotice(null);
              const result = await retire.send<DeleteAgentResult>({ name: loop, confirm: true });
              setBusy(false);
              setNotice(saidOf(settleWrite(result, readAnswer<DeleteAgentResult>, onDone), deleteNotice));
            }}
          />
        </span>
      </div>
      {notice && <Answer notice={notice} />}
      <SetupSteps record={setup} />
    </div>
  );
}

/**
 * An agent of a project with several repositories (#927): how it stands in each,
 * and the two things its header cannot offer, a checkout where it has none and a
 * start where it is down while it runs elsewhere.
 */
export function AgentRepositories({ entry, onChanged }: { entry: DashboardLoop; onChanged: () => void }) {
  const missing = missingCheckouts(entry);
  const down = downBeside(entry);
  const start = useCommand("/api/start");
  const [notice, setNotice] = useState<Said | null>(null);
  return (
    <div className="space-y-4">
      <ul className="divide-y" aria-label={`${entry.loop}'s repositories`}>
        {supervisorLines(entry).map((line) => (
          <li key={line.repo} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm first:pt-0 last:pb-0" data-supervisor={line.repo}>
            <span className="w-28 shrink-0 truncate font-mono text-xs" title={line.repo}>
              {line.repo}
            </span>
            <span className={cn("shrink-0", TONE_TEXT[line.tone])}>{line.state}</span>
            {line.worktree !== null && <span className="min-w-0 flex-1 basis-40 truncate text-right font-mono text-xs text-muted-foreground" title={line.worktree}>{line.worktree}</span>}
          </li>
        ))}
      </ul>
      {missing.length > 0 && <CreateAgentCheckout loop={entry.loop} missing={missing} onCreated={onChanged} />}
      {down.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <DisabledTip why={start.why} disabled={start.pending || start.disabled}>
            <Button
              size="sm"
              variant="outline"
              disabled={start.pending || start.disabled}
              onClick={() => void start.send<StartResult>({ loop: entry.loop }).then((result) => setNotice(saidOf(settleWrite(result, readAnswer<StartResult>, onChanged), startNotice)))}
            >
              <Play className="size-3.5" />
              Start in {namesOf(down)}
            </Button>
          </DisabledTip>
        </div>
      )}
      {notice && <Answer notice={notice} />}
    </div>
  );
}

/** Unregister the project. Nothing on disk, in its worktrees or on GitHub is touched. */
export function RemoveProject({ project }: { project: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Said | null>(null);
  // Top-level: the module addresses it without the project scope.
  const command = useCommand("/api/projects/remove");
  return (
    <section className="space-y-2" aria-label="Remove project">
      <p className="text-sm text-muted-foreground">
        Remove <span className="font-mono">{project}</span> from the dashboard. Only the project registry changes: its
        checkout, worktrees and GitHub repo stay as they are. Refused while any of its agents runs.
      </p>
      <Confirming
        label="Remove project…"
        confirm={`Remove ${project}`}
        busy={busy || command.disabled}
        why={command.why}
        onConfirm={async () => {
          setBusy(true);
          const result = await command.send<RemoveProjectResult>({ project, confirm: true });
          setBusy(false);
          // No read to refresh here: on success the page leaves for the home page, which reads afresh.
          const settled = settleResult(result, readAnswer<RemoveProjectResult>);
          setNotice(saidOf(settled, removeNotice));
          if (settled?.ok && settled.answer.outcome === "removed") window.location.assign("/");
        }}
      />
      <LocalOnlyNote route="/api/projects/remove" />
      {notice && <Answer notice={notice} />}
    </section>
  );
}
