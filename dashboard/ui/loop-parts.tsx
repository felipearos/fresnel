/**
 * What a loop's card, its own page and its sheet on a phone (#996) all draw of
 * it: the facts, the stop reason, the retry. Out of the shell `app.tsx`, so the
 * phone's page can use them without importing the shell that draws it.
 */
import { useEffect, useState } from "react";
import { Check, CircleAlert, CircleCheck, CircleSlash, Copy, RotateCcw, TriangleAlert, Zap } from "lucide-react";

import type { DashboardLoop, IssueHistoryView, IssueState, StopKind } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { copyText } from "./copy-text";
import { retryLine } from "./retry-model";
import { Absent, Dot, TONE_TEXT, type Tone, toneOf } from "./shell-parts";
import { Tip } from "./tip";
import { useTimeFormat } from "./use-reads";

const ISSUE_LABEL: Record<IssueState, string> = {
  active: "Active",
  merged: "Merged",
  pr: "PR open",
  handoff: "Handed off",
  blocked: "Blocked",
  failed: "Failed",
};

/**
 * An issue outcome in words, with its tone. A block that waits only on a
 * person applying a migration reads apart from any other block: the code is
 * done, and clearing it is a different job from triaging a ticket the loop
 * could not finish.
 */
export const issueWord = ({ state, block }: Pick<IssueHistoryView, "state" | "block">): [word: string, tone: Tone] =>
  state === "blocked" && block === "migration" ? ["Needs migration", "info"] : [ISSUE_LABEL[state], toneOf(state)];

/** Copies the raw record, and says in its own place whether it did. */
export function CopyRaw({ text }: { text: string }) {
  // null: nothing to say; false: the copy failed.
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={() => void copyText(text).then(setCopied)}
      // It hides the visible label from a screen reader, so it says the outcome too.
      aria-label={copied === null ? "Copy raw record" : copied ? "Raw record copied" : "Copy failed"}
    >
      {copied ? <Check /> : <Copy />}
      {copied === null ? "Copy" : copied ? "Copied" : "Copy failed"}
    </Button>
  );
}

/** A status word with its dot, inline. */
export function Toned({ word }: { word: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 capitalize">
      <Dot tone={toneOf(word)} />
      {word}
    </span>
  );
}

export const Label = ({ children }: { children: React.ReactNode }) => (
  <div className="text-xs font-medium text-muted-foreground">{children}</div>
);

/** A quiet key/value pair for the facts grid. */
export function Fact({
  label,
  children,
  mono = false,
  wrap = false,
}: {
  label: string;
  children: React.ReactNode;
  mono?: boolean;
  wrap?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Label>{label}</Label>
      <div className={cn("mt-0.5 text-sm", wrap ? "break-all" : "truncate max-md:break-words max-md:whitespace-normal", mono && "font-mono text-[13px]")}>
        {children}
      </div>
    </div>
  );
}

/**
 * The loop's stage, and inside an iteration the phase it is in. A loop paused
 * at a phase boundary names the phase it is held before; an iteration that
 * picked an interrupted ticket up from its ledger says so until it moves on.
 */
export function StageText({
  stage,
  phase,
  resumedAt = null,
}: {
  stage: DashboardLoop["stage"];
  phase: DashboardLoop["phase"];
  resumedAt?: DashboardLoop["resumedAt"];
}) {
  if (!stage) return <Absent />;
  return (
    <span>
      <span className="capitalize">{stage}</span>
      {phase && (
        <span className="font-mono text-xs text-muted-foreground">
          {" · "}
          {stage === "paused" ? `held before ${phase}` : stage === "iteration" && resumedAt === phase ? `resuming at ${phase}` : phase}
        </span>
      )}
    </span>
  );
}

/** `placeholder` draws an empty bar under a missing iteration, so a card without one keeps its neighbours' height. */
export function Iteration({ entry, placeholder = false }: { entry: DashboardLoop["iteration"]; placeholder?: boolean }) {
  if (!entry && placeholder) {
    return (
      <div className="space-y-2">
        <div className="text-sm">
          <Absent />
        </div>
        <Progress value={0} className="h-1.5" />
      </div>
    );
  }
  if (!entry) return <Absent />;
  if (entry.max === null) return <span className="tabular-nums">{entry.index}</span>;
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-sm tabular-nums">
        <span>
          {entry.index} <span className="text-muted-foreground">/ {entry.max}</span>
        </span>
        <span className="text-xs text-muted-foreground">{Math.round((entry.index / entry.max) * 100)}%</span>
      </div>
      <Progress value={(entry.index / entry.max) * 100} className="h-1.5" />
    </div>
  );
}

const STOP_ICON: Record<StopKind, React.ComponentType<{ className?: string }>> = {
  completed: CircleCheck,
  blocked: TriangleAlert,
  failed: CircleAlert,
  interrupted: Zap,
};

/** A loop's stop reason; `action` is what to do about it (the card's Talk), drawn inside it, beside the problem. */
export function StopReason({ reason, action = null }: { reason: NonNullable<DashboardLoop["stopReason"]>; action?: React.ReactNode }) {
  const Icon = STOP_ICON[reason.kind];
  const tf = useTimeFormat();
  return (
    <Alert variant={reason.kind === "failed" ? "destructive" : "default"} className="bg-transparent">
      <Icon className={cn(reason.kind !== "failed" && TONE_TEXT[toneOf(reason.kind)])} />
      <AlertTitle className="capitalize">{reason.kind}</AlertTitle>
      <AlertDescription>
        <p>{reason.why}</p>
        <p className="text-xs tabular-nums">{tf.stamp(reason.at)}</p>
        {action}
      </AlertDescription>
    </Alert>
  );
}

/**
 * A card's stop reason, two lines in the slot the live reading holds: a
 * stopped loop's "last seen" says nothing useful, and stacking the full
 * reason under it made that card taller than its row. The full text is on
 * hover and on the loop page.
 */
export function CardStopReason({ reason, action = null }: { reason: NonNullable<DashboardLoop["stopReason"]>; action?: React.ReactNode }) {
  const Icon = STOP_ICON[reason.kind];
  const tone = toneOf(reason.kind);
  const tf = useTimeFormat();
  return (
    <Tip content={`${reason.why}\n${tf.stamp(reason.at)}`}>
      <Alert variant={reason.kind === "failed" ? "destructive" : "default"} className="px-3 py-2 has-[>svg]:grid-cols-[auto_minmax(0,1fr)]">
        <Icon className={TONE_TEXT[tone]} />
        <AlertTitle className="line-clamp-none">
          <div className="flex min-w-0 items-center gap-2">
            <Badge variant="outline" className={cn("capitalize", TONE_TEXT[tone])}>
              {reason.kind}
            </Badge>
            <span className="truncate text-xs font-normal text-muted-foreground tabular-nums">
              {tf.dayTime(reason.at)}
            </span>
            {action && <span className="ml-auto shrink-0">{action}</span>}
          </div>
        </AlertTitle>
        <AlertDescription className="text-foreground">
          <span className="block w-full truncate">{reason.why}</span>
        </AlertDescription>
      </Alert>
    </Tip>
  );
}

/** The reconciler's retry schedule for an errored loop, shown beside any stop reason. */
export function RetryState({ retry }: { retry: NonNullable<DashboardLoop["retry"]> }) {
  const line = retryLine(retry);
  const tf = useTimeFormat();
  if (line === null) return null;
  return (
    <Alert className="bg-transparent">
      <RotateCcw className={TONE_TEXT.warn} />
      <AlertTitle>Retrying</AlertTitle>
      <AlertDescription>
        <p>attempt {line.attempt} · for {line.cause}</p>
        <p className="text-xs tabular-nums">
          {line.next.kind === "spent"
            ? "retries spent — press Start once the cause is fixed"
            : `next attempt ${tf.stamp(line.next.at)}`}
        </p>
      </AlertDescription>
    </Alert>
  );
}

export function StateProblem({ problem }: { problem: NonNullable<DashboardLoop["stateProblem"]> }) {
  return (
    <Alert className="bg-transparent">
      <CircleSlash className={TONE_TEXT.warn} />
      <AlertTitle>State record {problem}</AlertTitle>
      <AlertDescription>
        Status is derived from live presence only until the loop writes a readable record.
      </AlertDescription>
    </Alert>
  );
}
