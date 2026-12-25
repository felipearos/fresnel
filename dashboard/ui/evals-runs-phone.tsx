/**
 * The eval runs on a phone (#1053): a row per run, the ones that go first, and
 * the sheet a row opens with all the desktop's card has. The answer, the mark
 * and what a row says are decided in `evals-model.ts`; a case and the
 * improver's actions are drawn by `evals-run-parts.tsx`, as on the desktop.
 */
import { ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import { EVAL_AXES, type EvalArmTotalView, type EvalCaseView, type EvalImproveResult, type EvalRepeatView, type EvalRunView, type EvalSetRowView, type EvalStopResult } from "../contracts";
import { AnswerLine, useCommand } from "./command";
import type { CommandError, CommandPath, Result } from "./command-model";
import { DetailFields, DetailSheet } from "./detail-sheet";
import {
  accuracyAxisLines,
  armFacts,
  armGapLabel,
  armResolutionFor,
  caseFacts,
  caseOrder,
  contestedExcludedLabel,
  costLabel,
  EVAL_AXIS_LABELS,
  firstTrialLabel,
  floorRunLabel,
  goalVerdictLabel,
  guardrailConditionLabel,
  guardrailConditions,
  judgeAccuracyHeadline,
  judgeTotalLabel,
  modelLines,
  noiseStatusLabel,
  objectiveTotalLabel,
  panelLines,
  progressLabel,
  qualityCostPlot,
  runAnswer,
  runHasGrades,
  runHeadline,
  runMark,
  runProgress,
  setShortVersion,
  sourceTitle,
  spreadLabel,
  tokensLabel,
  guardrailFailed,
  sourceLabel,
} from "./evals-model";
import { PhoneQualityCostChart } from "./evals-plot";
import { CaseBlock, ProposeImprovement, StopWords, type ProposeAnswer, type ProposeGoal, type StopAnswer } from "./evals-run-parts";
import { Fold } from "./fold";
import { Quiet } from "./label";
import { PRESS } from "./phone-parts";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** How many ended runs, and cases of a run, show before "Show all". */
const FIRST = 5;

/** Every run as a row: all that are going, then the last ones that ended. */
export function PhoneRuns({ runs, ownRepo, row }: {
  runs: readonly EvalRunView[];
  /** The project's own repository, which a row does not name. */
  ownRepo: string | null;
  /** What a row that opens the run takes. */
  row: (dir: string) => { onOpen: () => void; record: string };
}) {
  const tf = useTimeFormat();
  const running = runs.filter((run) => run.running);
  const ended = runs.filter((run) => !run.running);
  const draw = (run: EvalRunView) => {
    const source = sourceTitle(run, ownRepo);
    const answer = runAnswer(run);
    const arms = `${run.arms.length} ${run.arms.length === 1 ? "arm" : "arms"}`;
    return (
      <RecordRow
        className="px-4"
        title={answer ?? source}
        facts={[answer !== null && source, progressLabel(run), arms, tf.day(run.startedAt)]}
        firstGives={answer !== null}
        value={<StatusMark status={runMark(run)} />}
        {...row(run.dir)}
      />
    );
  };
  if (runs.length === 0) return null;
  return (
    <div data-page-bleed className="[&_[data-slot=record-list]>p]:px-4">
      <RecordList groups={[{ heading: `Running ${running.length}`, items: running }]} itemKey={(run) => run.dir} render={draw} />
      <RecordList groups={[{ heading: `Ended ${ended.length}`, items: ended }]} first={FIRST} itemKey={(run) => run.dir} render={draw} />
    </div>
  );
}

/* ------------------------------------------------------------------ sends */

interface HeldSend<T> {
  state: "idle" | "pending" | "queued";
  answer: Result<T | null, CommandError> | null;
}

const IDLE = { state: "idle", answer: null } as const;

/** One command's send per run, kept by the page: the sheet can be closed, or on another run, when the answer comes. */
function useRunSends<T>(route: CommandPath, onAnswer?: () => void) {
  const { disabled, why, send: post } = useCommand(route);
  const [held, setHeld] = useState<ReadonlyMap<string, HeldSend<T>>>(new Map());
  /** Off the state: a second tap comes before the page has drawn the first. */
  const inFlight = useRef(new Set<string>());
  const put = (dir: string, next: HeldSend<T>) => setHeld((last) => new Map(last).set(dir, next));
  const send = async (dir: string, body: unknown): Promise<void> => {
    if (inFlight.current.has(dir)) return;
    inFlight.current.add(dir);
    put(dir, { state: "pending", answer: null });
    const answer = await post<T>(body, { onQueued: () => put(dir, { state: "queued", answer: null }) });
    inFlight.current.delete(dir);
    put(dir, { state: "idle", answer });
    onAnswer?.();
  };
  /** Once an answer was read: the run can be resumed, and "Stopped" would then stand under a run that goes. */
  const forget = (dir: string): void => {
    if (!inFlight.current.has(dir)) put(dir, IDLE);
  };
  return { disabled, why, of: (dir: string): HeldSend<T> => held.get(dir) ?? IDLE, send, forget };
}

/* ------------------------------------------------------------------ sheet */

export interface RunSheetProps {
  sheet: DetailSheetControl;
  /** The runs as last read; undefined while the first read is out. */
  runs: readonly EvalRunView[] | undefined;
  ownRepo: string | null;
  project: string | null;
  relayPatches: boolean;
  setRows: readonly EvalSetRowView[] | null;
  onChanged: () => void;
  onSetChanged: () => void;
  onOpenInbox: () => void;
}

/** The sheet of the run a row, a run link or a fresh start opened. */
export function RunSheet({ sheet, runs, ownRepo, project, relayPatches, setRows, onChanged, onSetChanged, onOpenInbox }: RunSheetProps) {
  const stops = useRunSends<EvalStopResult>("/api/evals/stop", onChanged);
  const proposals = useRunSends<EvalImproveResult>("/api/evals/improve/propose");
  /** The Inbox is another tab, which takes this sheet off the page: the sheet closes first, or its history entry would open it again. */
  const toInbox = useRef(false);
  const onClosed = (): void => {
    if (sheet.record !== null) {
      stops.forget(sheet.record);
      proposals.forget(sheet.record);
    }
    if (!toInbox.current) return;
    toInbox.current = false;
    onOpenInbox();
  };
  return (
    <DetailSheet sheet={sheet} find={(dir) => (runs === undefined ? undefined : (runs.find((run) => run.dir === dir) ?? null))} onClosed={onClosed}>
      {(run) => {
        const stop = stops.of(run.dir);
        const proposal = proposals.of(run.dir);
        return {
          title: sourceTitle(run, ownRepo),
          body: (
            <RunBody
              run={run}
              drawCase={(entry) => <CaseBlock run={run} entry={entry} project={project} relayPatches={relayPatches} setRows={setRows} onSetChanged={onSetChanged} />}
              propose={
                <ProposeImprovement
                  phone
                  onSet={run.source.kind === "set"}
                  disabled={proposals.disabled}
                  why={proposals.why}
                  pending={proposal.state !== "idle"}
                  answer={proposal.answer satisfies ProposeAnswer | null}
                  onSend={(goal: ProposeGoal) => void proposals.send(run.dir, { run: run.dir, goal })}
                  onOpenInbox={() => {
                    toInbox.current = true;
                    sheet.close();
                  }}
                />
              }
            />
          ),
          foot: (run.running || stop.answer !== null) && (
            <StopFoot key={run.dir} running={run.running} send={stop} disabled={stops.disabled} why={stops.why} onStop={() => void stops.send(run.dir, { run: run.dir })} />
          ),
        };
      }}
    </DetailSheet>
  );
}

/** Stop, which asks once here: a trial that ran for an hour is lost by it. */
function StopFoot({ running, send, disabled, why, onStop }: { running: boolean; send: HeldSend<EvalStopResult>; disabled: boolean; why: string | null; onStop: () => void }) {
  const [asking, setAsking] = useState(false);
  const stopButton = useRef<HTMLButtonElement>(null);
  const answer: StopAnswer | null = send.answer;
  const busy = send.state !== "idle";
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {answer !== null && (
        <AnswerLine answer={answer} className="text-xs [overflow-wrap:anywhere]">
          <StopWords answer={answer} />
        </AnswerLine>
      )}
      {running && (asking || busy) && (
        <>
          <p role="alert" className="text-sm">Stop this run? The current trial is lost. The same plan resumes it.</p>
          <div className="flex gap-2">
            <Button type="button" variant="destructive" className="h-11 flex-1" disabled={disabled || busy}
              onClick={() => {
                // Asked and answered here, not when the send's answer comes: that one is held, and would close the next question too.
                setAsking(false);
                onStop();
              }}
            >
              {send.state === "queued" ? "Waiting…" : busy ? "Stopping…" : "Stop run"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 flex-1"
              autoFocus
              disabled={busy}
              onClick={() => {
                // Drawn at once, so the focus goes back to the button that asked.
                flushSync(() => setAsking(false));
                stopButton.current?.focus();
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      )}
      {running && !asking && !busy && (
        <Button ref={stopButton} type="button" variant="outline" className="h-11 w-full" disabled={disabled} onClick={() => setAsking(true)}>
          Stop (resumable)
        </Button>
      )}
      {running && why !== null && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  );
}

const TONE = { ok: "border-status-good/40", warn: "border-status-warn/40", muted: "" } as const;

/** Text and lists inside a fold, whose own rows reach both edges of the sheet. */
const Inside = ({ className, children }: { className?: string; children: ReactNode }) => <div className={cn("space-y-2 px-4 pb-4 text-xs [overflow-wrap:anywhere]", className)}>{children}</div>;

function RunBody({ run, drawCase, propose }: { run: EvalRunView; drawCase: (entry: EvalCaseView) => ReactNode; propose: ReactNode }) {
  const tf = useTimeFormat();
  const progress = runProgress(run);
  // With a failed guardrail the sentence says it itself, but its green frame would still say win.
  const failed = guardrailFailed(run);
  const headline = runHeadline(run);
  const plot = qualityCostPlot(run);
  const contested = run.cases.filter((entry) => entry.contested.length > 0).length;
  const unrunnable = run.source.kind === "set" ? run.source.unrunnable : [];
  // Nothing is kept of a fold: a run is opened to be read, from the top.
  const fold = { memory: null, level: 3 } as const;
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <StatusMark status={runMark(run)} />
        <span>started {tf.stamp(run.startedAt)}</span>
      </p>
      {progress !== null && (
        <div className="space-y-1">
          {progress.total !== null && progress.done > 0 && <Progress value={(progress.done / progress.total) * 100} className="h-1" aria-label="Cases reported" />}
          <p className="text-xs text-muted-foreground tabular-nums">{progress.label}{progress.done === 0 ? ". Trials may wait for the host lease and a Claude window." : ""}</p>
        </div>
      )}
      {headline !== null && <p className={cn("rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere]", TONE[failed ? "warn" : headline.tone])}>{headline.text}</p>}
      {run.problem !== null && <p className="text-sm text-status-warn [overflow-wrap:anywhere]">{run.problem}</p>}
      {unrunnable.length > 0 && (
        <ul className="space-y-1 text-xs text-status-warn [overflow-wrap:anywhere]">
          {unrunnable.map((entry) => <li key={entry.id}>Unrunnable: <span className="font-mono">{entry.id}</span> — {entry.reason}</li>)}
        </ul>
      )}
      {run.cases.length === 0 && !run.running && run.problem === null && <Quiet>No case finished.</Quiet>}

      {/* The rows start where the sheet's own text does. */}
      <div className="-mx-4 divide-y border-y [&_[data-slot=fold]>h3>button]:px-4">
        {run.totals.length > 0 && (
          <Fold {...fold} title="Arms" count={run.totals.length} startsOpen>
            <ul className="divide-y">
              {run.totals.map((total) => <li key={total.arm}><ArmRow run={run} total={total} /></li>)}
            </ul>
          </Fold>
        )}
        {plot !== null && (
          <Fold {...fold} title="Quality vs cost" startsOpen>
            <Inside><PhoneQualityCostChart plot={plot} /></Inside>
          </Fold>
        )}
        {/* != null here and below: a snapshot from an older host lacks the field. */}
        {run.guardrails != null && (
          <Fold {...fold} title="Guardrails" summary={run.guardrails.goals.map((goal) => `${goal.goal} ${goal.pass ? "pass" : "fail"}`).join(", ")} tone={failed ? "warn" : undefined} startsOpen={failed}>
            <Inside>
              <p className="text-muted-foreground">{run.guardrails.proposal} against the baseline {run.guardrails.baseline}</p>
              {[...run.guardrails.goals].sort((x, y) => Number(x.pass) - Number(y.pass)).map((goal) => (
                <div key={goal.goal} className="space-y-1">
                  <p className={cn("font-medium", goal.pass ? "text-status-good" : "text-status-warn")}>{goalVerdictLabel(goal)}</p>
                  <ul className="space-y-1 tabular-nums">
                    {guardrailConditions(goal).map((condition) => (
                      <li key={condition.id} className={cn(!condition.pass && "text-status-warn")}>{guardrailConditionLabel(condition)}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </Inside>
          </Fold>
        )}
        {run.cases.length > 0 && (
          <Fold {...fold} title="Cases" count={run.cases.length} summary={contested > 0 ? `${contested} contested` : undefined} tone={contested > 0 ? "warn" : undefined} startsOpen>
            <RecordList groups={[{ items: caseOrder(run.cases) }]} first={FIRST} itemKey={(entry) => entry.key} render={(entry) => <CaseRow entry={entry}><div data-thumb-links>{drawCase(entry)}</div></CaseRow>} />
          </Fold>
        )}
        {run.analysis !== null && (
          <Fold {...fold} title="Analyst" summary={run.analysis.status === "unavailable" ? "not analysed" : `${run.analysis.improvements.length} idea${run.analysis.improvements.length === 1 ? "" : "s"}`}>
            <Inside>
              {run.analysis.status === "unavailable" ? (
                <p className="text-muted-foreground">Not analysed: {run.analysis.reason}</p>
              ) : (
                <>
                  <p className="text-sm">{run.analysis.summary}</p>
                  {run.analysis.improvements.length === 0 ? (
                    <p className="text-muted-foreground">No improvement the evidence supports.</p>
                  ) : (
                    <ul className="space-y-3 text-sm">
                      {run.analysis.improvements.map((entry, index) => (
                        <li key={index}>
                          <Badge variant="outline" className="max-w-full whitespace-normal">{entry.knob}{entry.target ? ` · ${entry.target}` : ""}</Badge>
                          <span className="block">{entry.change}</span>
                          <span className="block text-xs text-muted-foreground">arm {entry.arm}; {entry.evidence.join(", ")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-muted-foreground">The analyst knew which arm ran what; the judges did not.</p>
                  {!run.running && run.analysis.improvements.length > 0 && propose}
                </>
              )}
            </Inside>
          </Fold>
        )}
        {run.noiseFloor != null && (
          <Fold {...fold} title="Noise-floor measurement" summary={run.noiseFloor.stored ? "stored" : run.running ? "running" : "not stored"} tone={run.noiseFloor.stored || run.running ? undefined : "warn"}>
            <Inside><p>{floorRunLabel(run.noiseFloor, run.running)}</p></Inside>
          </Fold>
        )}
        {run.noise != null && (
          <Fold {...fold} title="Against the noise floor" summary={run.noise.state} tone={run.noise.state === "fresh" ? undefined : "warn"}>
            <Inside>
              <p className={cn(run.noise.state === "fresh" ? "text-muted-foreground" : "text-status-warn")}>{noiseStatusLabel(run.noise, true, tf.date)}</p>
              <ul className="space-y-1 tabular-nums">
                {run.noise.gaps.map((gap) => <li key={`${gap.arm}-${gap.vs}`}>{armGapLabel(gap)}</li>)}
              </ul>
            </Inside>
          </Fold>
        )}
        {run.judgeAccuracy != null && (
          <Fold {...fold} title="Judge accuracy" summary={run.judgeAccuracy.overall.accuracy === null ? "no verdicts" : `${Math.round(run.judgeAccuracy.overall.accuracy * 100)}%`}>
            <Inside className="tabular-nums">
              <p className="font-medium">{judgeAccuracyHeadline(run.judgeAccuracy)}</p>
              <ul className="space-y-1">
                {accuracyAxisLines(run.judgeAccuracy).map((line) => <li key={line}>{line}</li>)}
              </ul>
              {contestedExcludedLabel(run.judgeAccuracy.contested) !== null && <p className="text-muted-foreground">{contestedExcludedLabel(run.judgeAccuracy.contested)}</p>}
            </Inside>
          </Fold>
        )}
        {run.repeated.length > 0 && (
          <Fold {...fold} title="Repeats" count={run.repeated.length}>
            <Inside>
              <p className="text-muted-foreground">
                The arms disagreed on these cases, or the panel contested them, so each ran again and every run was scored and judged.
                Axis scores are the mean over the arm's runs, lowest and highest in brackets. The verdict above stays the first trial's.
              </p>
              <ul className="divide-y">
                {run.repeated.map((entry) => <li key={`${entry.case}-${entry.arm}`} className="py-3"><RepeatBlock entry={entry} /></li>)}
              </ul>
            </Inside>
          </Fold>
        )}
        <Fold {...fold} title="Run details">
          <Inside><DetailFields fields={runFields(run)} /></Inside>
        </Fold>
      </div>
    </div>
  );
}

/** One value to a line. */
const Lines = ({ of }: { of: readonly string[] }) => <>{of.map((line) => <span key={line} className="block">{line}</span>)}</>;

const lineupOf = (arm: EvalRunView["arms"][number]): string => `${arm.lineup}${arm.overlay ? " + overlay" : ""}`;

function runFields(run: EvalRunView): { label: string; value: ReactNode }[] {
  const seed = run.resolved?.seed ?? null;
  return [
    { label: "Run", value: run.id },
    { label: "Kind", value: run.kind },
    // The title cuts a long list, and a run that has no case yet names its PRs nowhere else.
    ...(run.source.kind === "pr" ? [{ label: "Pull requests", value: sourceLabel(run) }] : []),
    ...(run.source.kind === "set" ? [{ label: "Test set version", value: setShortVersion(run.source.version) }] : []),
    { label: "Arms", value: <Lines of={run.arms.map((arm) => `${arm.name}: ${lineupOf(arm)}`)} /> },
    ...(run.panel.length > 0 ? [{ label: "Panel", value: <Lines of={panelLines(run)} /> }] : []),
    ...(seed !== null ? [{ label: "Seed", value: seed }] : []),
  ];
}

const Chevron = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />;

/** A row that opens in place, under itself. */
function OpenRow({ title, value, facts, children }: { title: ReactNode; value?: ReactNode; facts: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className={cn("group flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left", PRESS)}>
        <span className="min-w-0 flex-1">
          <span className="flex items-start gap-3 text-sm leading-5">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>{" "}
            {value}
          </span>{" "}
          {facts !== "" && <span className="block text-xs leading-5 text-muted-foreground tabular-nums [overflow-wrap:anywhere]">{facts}</span>}
        </span>
        <Chevron />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pt-1 pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function ArmRow({ run, total }: { run: EvalRunView; total: EvalArmTotalView }) {
  const arm = run.arms.find((entry) => entry.name === total.arm);
  const models = modelLines(armResolutionFor(run, total.arm));
  const cost = total.costUsd === null ? "cost unknown" : costLabel(total.costUsd, total.costPartial);
  return (
    <OpenRow title={<span className="font-medium">{total.arm}</span>} value={<span className="shrink-0 tabular-nums">{cost}</span>} facts={armFacts(total)}>
      <DetailFields
        fields={[
          { label: "Runs", value: total.ran },
          { label: "Held-out", value: total.heldOut ?? "—" },
          { label: "Tokens", value: tokensLabel(total.tokens) },
          ...(runHasGrades(run) ? [{ label: "Objective", value: objectiveTotalLabel(total.objective) }, { label: "Judge score", value: judgeTotalLabel(total.judge) }] : []),
          ...(arm === undefined ? [] : [{ label: "Lineup", value: lineupOf(arm) }]),
          ...(models.length === 0 ? [] : [{ label: "Models", value: <Lines of={models} /> }]),
        ]}
      />
    </OpenRow>
  );
}

function CaseRow({ entry, children }: { entry: EvalCaseView; children: ReactNode }) {
  return (
    <OpenRow
      title={entry.title}
      value={entry.contested.length > 0 && <span className="shrink-0 text-xs leading-5"><StatusMark status={{ tone: "warn", label: "Contested" }} /></span>}
      facts={caseFacts(entry).join(" · ")}
    >
      {children}
    </OpenRow>
  );
}

function RepeatBlock({ entry }: { entry: EvalRepeatView }) {
  return (
    <>
      <p className="text-sm font-medium">{entry.case}, {entry.arm}</p>
      <p className="text-muted-foreground tabular-nums">
        {entry.ran === 0 ? "nothing ran" : `${entry.green}/${entry.ran} green`}, {entry.judged ?? "—"} judged. First trial: {firstTrialLabel(entry)}
      </p>
      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
        {EVAL_AXES.map((axis) => (
          <div key={axis} className="flex flex-wrap justify-between gap-x-2">
            <dt className="text-muted-foreground">{EVAL_AXIS_LABELS[axis]}</dt>
            <dd className="tabular-nums">{spreadLabel((entry.axes as EvalRepeatView["axes"] | undefined)?.[axis])}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
