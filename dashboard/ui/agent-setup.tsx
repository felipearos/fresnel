/**
 * What an agent that is being set up is drawn with, on its card (`agents.tsx`)
 * and in its sheet on a phone (`agents-setup-phone.tsx`): the notice of an
 * answer, the steps, the facts and the commands with their state.
 */
import { useCallback, useState } from "react";
import { Check, CircleAlert, CircleCheck, ExternalLink, GitPullRequest, TriangleAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type {
  DeleteAgentResult,
  MergeRosterPrResult,
  PendingAgentView,
  RerunSetupResult,
  RetryLabelsResult,
  RetryRosterPrResult,
  StartResult,
  WorktreeSetupRecord,
} from "../contracts";
import { CommandNotice, useCommand } from "./command";
import type { CommandError, Result } from "./command-model";
import { readAnswer, settleWrite, type Settled } from "./form-draft-session";
import {
  deleteNotice,
  FLOW_STEP_LABELS,
  FLOW_STEPS,
  mergeNotice,
  prChecksText,
  rerunNotice,
  retryLabelsNotice,
  retryPrNotice,
  setupLines,
  startNotice,
  type FlowStep,
  type Notice,
  type PendingCard,
  type Tone,
} from "./agents-model";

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

/** The roster PR as a button names it: `PR #12`, or `the PR`. */
export const prName = (card: PendingCard | null): string => card?.pr?.title ?? "the PR";

/** What one agent being set up waits for, and what its last command answered. */
export interface PendingSetup {
  busy: boolean;
  /** Its start was relayed, and waits for the machine. */
  queued: boolean;
  notice: Said | null;
  /** The last setup run's steps. */
  setup: WorktreeSetupRecord | null;
}

const NO_SETUP: PendingSetup = { busy: false, queued: false, notice: null, setup: null };

export type PendingSetups = ReturnType<typeof usePendingSetups>;

/**
 * The commands of agents that are being set up, and where each agent stands
 * with its own. By name and above what draws them, so an answer outlives the
 * sheet it was asked from, and the turn from the phone's sheet to the card.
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
    patch(name, { busy: false, queued: false, notice: saidOf(settled, paint) });
    return settled;
  };

  return {
    of: (name: string): PendingSetup => states.get(name) ?? NO_SETUP,
    /** Drops what was said of an agent that is gone: another may take its name. */
    forget: useCallback((gone: (name: string) => boolean) => {
      setStates((all) => ([...all.keys()].some(gone) ? new Map([...all].filter(([name]) => !gone(name))) : all));
    }, []),
    /** Its answer was read. */
    dismiss: useCallback((name: string) => {
      setStates((all) => {
        const state = all.get(name);
        return state === undefined || state.notice === null ? all : new Map(all).set(name, { ...state, notice: null });
      });
    }, []),
    merging,
    starting,
    rerunning,
    reopening,
    deleting,
    relabelling,
    merge: ({ name }: PendingAgentView) => run(name, () => merging.send<MergeRosterPrResult>({ name, confirm: true }), mergeNotice),
    start: async ({ name }: PendingAgentView) => {
      const settled = await run(name, () => starting.send<StartResult>({ name }, { onQueued: () => patch(name, { queued: true }) }), startNotice);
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
