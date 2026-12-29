/**
 * The Evals tab (#801): start an A/B on a merged PR, a clerk's person tickets
 * or the project's test set (#854) — arms that are a lineup
 * and, optionally, a prompt overlay — and read every run's results: each
 * arm's outcome and numbers per case, every judge's axis scores with the
 * contested ones flagged, the analyst's improvements and the repeats.
 *
 * The read is a relayed snapshot and Start and Stop are relayed commands, so
 * the remote page does all of it; a trial's patch is the project's code, so
 * it opens on the local page, and on the remote page only for a project that
 * set `relayEvalPatches`. Every decision is in `evals-model.ts`
 * and `evals-screen-model.ts`.
 */
import { ChevronRight, CircleAlert } from "lucide-react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { EVAL_AXES, type EvalRepeatView, type EvalRunView, type EvalSetRowView, type EvalSetView, type EvalImproveResult, type EvalStopResult } from "../contracts";
import { AnswerLine, useCommand } from "./command";
import {
  accuracyAxisLines,
  attentionCount,
  judgeAccuracyHeadline,
  contestedExcludedLabel,
  armGapLabel,
  goalVerdictLabel,
  guardrailConditionLabel,
  costLabel,
  durationLabel,
  armResolutionFor,
  EVAL_AXIS_LABELS,
  firstTrialLabel,
  floorRunLabel,
  judgeTotalLabel,
  NO_NOISE_FLOOR,
  modelsLabel,
  noiseStatusLabel,
  objectiveTotalLabel,
  openablePrCount,
  qualityCostPlot,
  runConfigLabel,
  runHasGrades,
  runHeadline,
  runProgress,
  runStatus,
  setShortVersion,
  sourceLabel,
  spreadLabel,
  tokensLabel,
  type EvalsTab,
  repoSlug,
} from "./evals-model";
import { sheetEntry } from "./detail-sheet-model";
import { QualityCostChart } from "./evals-plot";
import { EvalInboxScreen } from "./evals-inbox";
import { EvalProposalsScreen } from "./evals-proposals";
import { NewRun, NewRunWaiting } from "./evals-run-sheet";
import { CaseBlock, ProposeImprovement, StopWords, type ProposeAnswer, type ProposeGoal, type StopAnswer } from "./evals-run-parts";
import { PhoneRuns, RunSheet } from "./evals-runs-phone";
import { evalsScreen } from "./evals-screen-model";
import { EvalSetScreen } from "./evals-set";
import { EvalSuggestionsScreen } from "./evals-suggestions";
import { Quiet } from "./label";
import { SkeletonCard, SkeletonCards, SkeletonFields, SkeletonRows } from "./loading";
import { ReadNote } from "./read-note";
import { screenProject } from "./screen-project";
import { scrollToPlace } from "./scroll-to-place";
import { useDetailSheet } from "./use-detail-sheet";
import { useEvalInbox, useEvalProposals, useEvalSet, useEvals, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const TONE: Record<ReturnType<typeof runStatus>["tone"], string> = {
  live: "text-status-info",
  ok: "text-status-good",
  warn: "text-status-warn",
  muted: "text-muted-foreground",
};

/**
 * One folded section of a run card: a header that says the section's status
 * at a glance, the body one click away. The headline above the folds answers
 * who won; these hold the evidence.
 */
function Fold({ title, status, statusClass, defaultOpen = false, children }: { title: string; status?: string | null; statusClass?: string; defaultOpen?: boolean; children: React.ReactNode }) {
  return (
    <Collapsible defaultOpen={defaultOpen} className="space-y-2">
      <CollapsibleTrigger className="group flex items-center gap-1.5 text-xs">
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
        <span className="font-medium text-muted-foreground">{title}</span>
        {status != null && <span className={cn("normal-case", statusClass ?? "text-muted-foreground")}>{status}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const HEADLINE_TONE: Record<"ok" | "warn" | "muted", string> = {
  ok: "border-status-good/40",
  warn: "border-status-warn/40",
  muted: "",
};

function RunCard({ run, project, relayPatches, setRows, onChanged, onSetChanged, onOpenTab, highlighted }: {
  run: EvalRunView;
  project: string | null;
  relayPatches: boolean;
  setRows: readonly EvalSetRowView[] | null;
  onChanged: () => void;
  onSetChanged: () => void;
  onOpenTab: (tab: EvalsTab) => void;
  highlighted: boolean;
}) {
  const tf = useTimeFormat();
  const stop = useCommand("/api/evals/stop");
  const [answer, setAnswer] = useState<StopAnswer | null>(null);
  const status = runStatus(run);
  const configLabel = runConfigLabel(run);
  const plot = qualityCostPlot(run);
  const grades = runHasGrades(run);
  const headline = runHeadline(run);
  const progress = runProgress(run);
  const contested = run.cases.filter((entry) => entry.contested.length > 0).length;
  // Controlled, so a run link or a fresh start opens a card that is already drawn and folded.
  const [open, setOpen] = useState(run.running || highlighted);
  useEffect(() => { if (highlighted) setOpen(true); }, [highlighted]);
  const stopRun = async (): Promise<void> => {
    const result = await stop.send<EvalStopResult>({ run: run.dir });
    onChanged();
    setAnswer(result);
  };
  return (
    // The anchor a proposal's run link and a fresh start scroll to (#874): runs are named by id.
    <Collapsible id={`eval-run-${run.id}`} open={open} onOpenChange={setOpen}>
      <Card data-item-card className={cn("gap-3 py-4 shadow-none transition-shadow", highlighted && "ring-2 ring-status-info")}>
        <CardHeader className="px-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <CollapsibleTrigger className="text-left text-sm font-medium hover:underline">{sourceLabel(run)}</CollapsibleTrigger>
            <Badge variant="outline" className="text-[10px]">{run.kind}</Badge>
            <span className={cn("text-xs", TONE[status.tone])}>{status.label}</span>
            <Tip content={tf.stamp(run.startedAt)}>
              <span className="text-xs text-muted-foreground">{tf.dayTime(run.startedAt)}</span>
            </Tip>
            <span className="text-xs text-muted-foreground">{run.arms.map((arm) => arm.name).join(" · ")}</span>
            {run.running && (
              <span className="ml-auto">
                <DisabledTip why={stop.why} disabled={stop.disabled || stop.pending}>
                  <Tip content="Kills the current trial; starting the same plan again resumes the run.">
                    <Button variant="outline" size="xs" disabled={stop.disabled || stop.pending} onClick={() => void stopRun()}>
                      {stop.queued ? "Waiting…" : "Stop (resumable)"}
                    </Button>
                  </Tip>
                </DisabledTip>
              </span>
            )}
          </div>
          {progress !== null && (
            <div className="space-y-1 pt-1">
              {progress.total !== null && progress.done > 0 && <Progress value={progress.total === 0 ? 0 : (progress.done / progress.total) * 100} className="h-1" aria-label="Cases reported" />}
              <p className="text-xs text-muted-foreground tabular-nums">{progress.label}{progress.done === 0 ? ". Trials may wait for the host lease and a Claude window." : ""}</p>
            </div>
          )}
          {headline !== null && <p className={cn("mt-1 rounded-md border px-3 py-2 text-sm", HEADLINE_TONE[headline.tone])}>{headline.text}</p>}
          {configLabel !== null && <div className="text-xs text-muted-foreground">{configLabel}</div>}
          {run.source.kind === "set" && (
            <div className="text-xs text-muted-foreground">
              Set <span className="font-mono">{setShortVersion(run.source.version)}</span>
              {run.source.unrunnable.length > 0 && (
                <ul className="mt-1 text-status-warn">
                  {run.source.unrunnable.map((entry) => <li key={entry.id}>Unrunnable: <span className="font-mono">{entry.id}</span> — {entry.reason}</li>)}
                </ul>
              )}
            </div>
          )}
          {answer !== null && <AnswerLine answer={answer} className="text-xs"><StopWords answer={answer} /></AnswerLine>}
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4 px-5">
            {run.problem !== null && <Quiet>{run.problem}</Quiet>}
            {run.totals.length > 0 && (
              <Fold title="Totals" status={`${run.totals.length} arms`} defaultOpen>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Arm</TableHead>
                      <TableHead>Runs</TableHead>
                      <TableHead>Green</TableHead>
                      <TableHead>Panel wins</TableHead>
                      <TableHead>Held-out</TableHead>
                      <TableHead>Median time</TableHead>
                      <TableHead>Tokens</TableHead>
                      <TableHead>Cost</TableHead>
                      {grades && <TableHead>Objective</TableHead>}
                      {grades && <TableHead>Judge score</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {run.totals.map((total) => {
                      const arm = run.arms.find((entry) => entry.name === total.arm);
                      const models = modelsLabel(armResolutionFor(run, total.arm));
                      return (
                        <TableRow key={total.arm}>
                          <TableCell title={models ?? undefined}>
                            <span className="font-medium">{total.arm}</span>
                            <span className="ml-2 text-xs text-muted-foreground">{arm?.lineup ?? ""}{arm?.overlay ? " + overlay" : ""}</span>
                            {models !== null && <div className="text-xs text-muted-foreground">{models}</div>}
                          </TableCell>
                          <TableCell className="tabular-nums">{total.ran}</TableCell>
                          <TableCell className="tabular-nums">{total.green}/{total.ran}</TableCell>
                          <TableCell className="tabular-nums">{total.judged === 0 ? "—" : `${total.wins}/${total.judged}`}</TableCell>
                          <TableCell className="tabular-nums">{total.heldOut ?? "—"}</TableCell>
                          <TableCell className="tabular-nums">{durationLabel(total.medianWallSeconds)}</TableCell>
                          <TableCell className="tabular-nums">{tokensLabel(total.tokens)}</TableCell>
                          <TableCell className="tabular-nums">{costLabel(total.costUsd, total.costPartial)}</TableCell>
                          {grades && <TableCell className="tabular-nums">{objectiveTotalLabel(total.objective)}</TableCell>}
                          {grades && <TableCell className="tabular-nums">{judgeTotalLabel(total.judge)}</TableCell>}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Fold>
            )}
            {/* != null: a snapshot from a host before #859 has neither field. */}
            {run.noiseFloor != null && (
              <Fold title="Noise-floor measurement" status={run.noiseFloor.stored ? "stored" : run.running ? "running" : "not stored"} statusClass={run.noiseFloor.stored || run.running ? undefined : "text-status-warn"}>
                <p className={cn("text-xs", run.noiseFloor.stored ? "text-muted-foreground" : !run.running && "text-status-warn")}>{floorRunLabel(run.noiseFloor, run.running)}</p>
              </Fold>
            )}
            {run.noise != null && (
              <Fold title="Against the noise floor" status={run.noise.state} statusClass={run.noise.state === "fresh" ? "text-status-good" : "text-status-warn"}>
                <p className={cn("text-xs", run.noise.state === "fresh" ? "text-muted-foreground" : "text-status-warn")}>{noiseStatusLabel(run.noise, true, tf.date)}</p>
                {run.noise.gaps.length > 0 && (
                  <ul className="space-y-0.5 text-xs tabular-nums">
                    {run.noise.gaps.map((gap) => <li key={`${gap.arm}-${gap.vs}`}>{armGapLabel(gap)}</li>)}
                  </ul>
                )}
              </Fold>
            )}
            {/* != null: a snapshot from a host before #871 has no verdict. */}
            {run.guardrails != null && (
              <Fold
                title="Guardrails"
                status={run.guardrails.goals.map((goal) => `${goal.goal} ${goal.pass ? "pass" : "fail"}`).join(" · ")}
                statusClass={run.guardrails.goals.every((goal) => goal.pass) ? "text-status-good" : "text-status-warn"}
              >
                <p className="text-xs text-muted-foreground">{run.guardrails.proposal} against the baseline {run.guardrails.baseline}</p>
                {run.guardrails.goals.map((goal) => (
                  <div key={goal.goal} className="space-y-0.5">
                    <p className={cn("text-xs font-medium", goal.pass ? "text-status-good" : "text-status-warn")}>{goalVerdictLabel(goal)}</p>
                    <ul className="space-y-0.5 text-xs tabular-nums">
                      {goal.conditions.map((condition) => (
                        <li key={condition.id} className={cn(!condition.pass && "text-status-warn")}>{guardrailConditionLabel(condition)}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </Fold>
            )}
            {/* != null: a snapshot from a host before #877 has no judge accuracy. */}
            {run.judgeAccuracy != null && (
              <Fold title="Judge accuracy" status={run.judgeAccuracy.overall.accuracy === null ? "no verdicts" : `${Math.round(run.judgeAccuracy.overall.accuracy * 100)}%`}>
                <p className="text-xs font-medium tabular-nums">{judgeAccuracyHeadline(run.judgeAccuracy)}</p>
                {accuracyAxisLines(run.judgeAccuracy).length > 0 && (
                  <ul className="space-y-0.5 text-xs tabular-nums">
                    {accuracyAxisLines(run.judgeAccuracy).map((line) => <li key={line}>{line}</li>)}
                  </ul>
                )}
                {contestedExcludedLabel(run.judgeAccuracy.contested) !== null && (
                  <p className="text-xs text-muted-foreground">{contestedExcludedLabel(run.judgeAccuracy.contested)}</p>
                )}
              </Fold>
            )}
            {plot !== null && (
              <Fold title="Quality vs cost" status={`${plot.points.length} arms, cost in ${plot.unit === "usd" ? "dollars" : "tokens"}`}>
                <QualityCostChart plot={plot} />
              </Fold>
            )}
            {run.cases.length === 0 && !run.running && run.problem === null && <Quiet>No case finished.</Quiet>}
            {run.cases.length > 0 && (
              <Fold
                title="Cases"
                status={`${run.cases.length}${contested > 0 ? ` · ${contested} contested` : ""}`}
                statusClass={contested > 0 ? "text-status-warn" : undefined}
                defaultOpen={run.running || run.cases.length === 1}
              >
                <div className="space-y-5 pt-1">
                  {run.cases.map((entry) => <CaseBlock key={entry.key} run={run} entry={entry} project={project} relayPatches={relayPatches} setRows={setRows} onSetChanged={onSetChanged} />)}
                </div>
              </Fold>
            )}
            {run.repeated.length > 0 && (
              <Fold title="Repeats" status={`${run.repeated.length}`}>
                <p className="text-xs text-muted-foreground">
                  The arms disagreed on these cases, or the panel contested them, so each ran again and every run was scored and judged.
                  Axis scores are the mean over the arm's runs, lowest and highest in brackets. The verdict above stays the first trial's.
                </p>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Case</TableHead>
                      <TableHead>Arm</TableHead>
                      <TableHead>Green</TableHead>
                      <TableHead>Judged</TableHead>
                      {EVAL_AXES.map((axis) => <TableHead key={axis}>{EVAL_AXIS_LABELS[axis]}</TableHead>)}
                      <TableHead>First trial</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {run.repeated.map((entry) => (
                      <TableRow key={`${entry.case}-${entry.arm}`}>
                        <TableCell>{entry.case}</TableCell>
                        <TableCell className="font-medium">{entry.arm}</TableCell>
                        <TableCell className="tabular-nums">{entry.ran === 0 ? "—" : `${entry.green}/${entry.ran}`}</TableCell>
                        <TableCell className="tabular-nums">{entry.judged ?? "—"}</TableCell>
                        {EVAL_AXES.map((axis) => <TableCell key={axis} className="tabular-nums">{spreadLabel((entry.axes as EvalRepeatView["axes"] | undefined)?.[axis])}</TableCell>)}
                        <TableCell className="text-xs">{firstTrialLabel(entry)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Fold>
            )}
            {run.analysis !== null && (
              <Fold
                title="Analyst"
                status={run.analysis.status === "unavailable" ? "not analysed" : `${run.analysis.improvements.length} idea${run.analysis.improvements.length === 1 ? "" : "s"}`}
                defaultOpen={!run.running}
              >
                {run.analysis.status === "unavailable" ? (
                  <Quiet>Not analysed: {run.analysis.reason}</Quiet>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm">{run.analysis.summary}</p>
                    {run.analysis.improvements.length === 0 ? (
                      <Quiet>No improvement the evidence supports.</Quiet>
                    ) : (
                      <ul className="list-disc space-y-1 pl-5 text-sm">
                        {run.analysis.improvements.map((entry, index) => (
                          <li key={index}>
                            <Badge variant="outline" className="mr-2 text-[10px]">{entry.knob}{entry.target ? ` · ${entry.target}` : ""}</Badge>
                            {entry.change} <span className="text-xs text-muted-foreground">(arm {entry.arm}; {entry.evidence.join(", ")})</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="text-xs text-muted-foreground">The analyst knew which arm ran what; the judges did not.</p>
                    {!run.running && run.analysis.improvements.length > 0 && <CardProposal run={run} onOpenTab={onOpenTab} />}
                  </div>
                )}
              </Fold>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

/** The improver's actions on a card, which holds their answer as long as the section is open. */
function CardProposal({ run, onOpenTab }: { run: EvalRunView; onOpenTab: (tab: EvalsTab) => void }) {
  const propose = useCommand("/api/evals/improve/propose");
  const [answer, setAnswer] = useState<ProposeAnswer | null>(null);
  const send = async (goal: ProposeGoal): Promise<void> => setAnswer(await propose.send<EvalImproveResult>({ run: run.dir, goal }));
  return (
    <ProposeImprovement
      onSet={run.source.kind === "set"}
      disabled={propose.disabled}
      why={propose.why}
      pending={propose.pending}
      answer={answer}
      onSend={(goal) => void send(goal)}
      onOpenInbox={() => onOpenTab("inbox")}
    />
  );
}

/** How long a run link waits for the Runs screen to list the run, whose card it then scrolls to or, on a phone, whose sheet it opens: a fresh start needs a refresh first. */
const OPEN_RUN_WAIT_MS = 15_000;
const OPEN_RUN_POLL_MS = 150;
/** How long the opened card stays outlined, so the eye finds it after the scroll. */
const HIGHLIGHT_MS = 4_000;

/** A count beside a tab's name; nothing at zero. */
const TabCount = ({ count, tone }: { count: number; tone?: "warn" }) =>
  count <= 0 ? null : (
    <span className={cn("ml-1.5 rounded-full px-1.5 text-[10px] tabular-nums", tone === "warn" ? "bg-status-warn/20 text-status-warn" : "bg-muted text-foreground")}>{count}</span>
  );

const TAB_NAMES: Record<EvalsTab, string> = { runs: "Runs", set: "Test set", suggestions: "Suggestions", inbox: "Inbox", proposals: "Proposals" };
const TABS: readonly EvalsTab[] = ["runs", "set", "suggestions", "inbox", "proposals"];
/** On a phone the strip scrolls, so what waits for an answer comes before what is set up once. The document has this order too, so the focus follows it. */
const PHONE_TABS: readonly EvalsTab[] = ["runs", "inbox", "proposals", "set", "suggestions"];

/** The tab of each list's own sheet; any other sheet of the page is of Runs. */
const SHEET_TABS: Readonly<Record<string, EvalsTab | undefined>> = { "evals-inbox": "inbox", "evals-proposals": "proposals", "evals-suggestions": "suggestions", "evals-set": "set" };

/** The Evals tab: Runs (the default), the Test set they sample (#856), the merged PRs suggested for it (#858), the recommended runs waiting in the Inbox (#872), and the improver's Proposals (#874). */
export function EvalsPage({ repoUrls }: { repoUrls: Record<string, string | null> }) {
  // Controlled, so a proposal's run link can switch to Runs (#874).
  const router = useRouter();
  // A page that is reloaded has its open sheet in the history still, so it opens on the tab the sheet is of.
  const [tab, setTab] = useState<EvalsTab>(() => SHEET_TABS[sheetEntry(router.history.location.state)?.sheet ?? ""] ?? "runs");
  const [highlight, setHighlight] = useState<string | null>(null);
  // On a phone a run opens in its sheet: the one asked for and not in the list yet, and the one that never came.
  const [wanted, setWanted] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  // The pending look-up and outline timers, so a second run link cancels the first's and nothing fires after unmount.
  const timers = useRef<number[]>([]);
  const clearTimers = (): void => {
    for (const handle of timers.current) window.clearTimeout(handle);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);
  // The counts read the same polled reads the screens do, so a tab says what waits behind it.
  const { read: inboxRead } = useEvalInbox();
  const { read: proposalsRead } = useEvalProposals();
  const { read: setRead } = useEvalSet();
  const proposals = proposalsRead.state === "loading" ? [] : proposalsRead.data?.proposals ?? [];
  const inboxCount = inboxRead.state === "loading" ? 0 : inboxRead.data?.entries.length ?? 0;
  const setCount = attentionCount(setRead.state === "loading" ? null : setRead.data, proposals);
  const prCount = openablePrCount(proposals);
  const counts: Partial<Record<EvalsTab, React.ReactNode>> = {
    set: <TabCount count={setCount} tone="warn" />,
    inbox: <TabCount count={inboxCount} />,
    proposals: <TabCount count={prCount} />,
  };
  const phone = usePhone();
  const strip = useRef<HTMLDivElement | null>(null);
  // On a phone the strip scrolls sideways, and a screen can open another's tab,
  // a count can widen one, a turn of the phone can undo the scroll. Only the
  // strip moves: `scrollIntoView` would take the page along.
  useEffect(() => {
    const list = strip.current;
    if (list === null) return;
    const show = (): void => {
      const chosen = list.querySelector<HTMLElement>('[data-state="active"]')?.getBoundingClientRect();
      const outer = list.getBoundingClientRect();
      if (chosen === undefined || (chosen.left >= outer.left && chosen.right <= outer.right)) return;
      list.scrollLeft += chosen.left + chosen.width / 2 - (outer.left + outer.width / 2);
    };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(list);
    return () => resized.disconnect();
  }, [tab, inboxCount, setCount, prCount]);
  // A run link switches the tab with the focus still on the old one. A sheet gives the focus back
  // to where it was, and a tab that gets it is chosen: closing the run would leave Runs.
  useEffect(() => {
    const list = strip.current;
    if (list === null || document.activeElement?.getAttribute("role") !== "tab" || !list.contains(document.activeElement)) return;
    list.querySelector<HTMLElement>('[data-state="active"]')?.focus({ preventScroll: true });
  }, [tab]);
  const later = (fn: () => void, ms: number): void => { timers.current.push(window.setTimeout(fn, ms)); };
  /** The operator went on to something else (another tab, a run's row, the New run form), so a run that comes late must not open over it. */
  const forgetRun = (): void => {
    clearTimers();
    setWanted(null);
    setMissing(null);
  };
  const openRun = (id: string): void => {
    clearTimers();
    setTab("runs");
    setMissing(null);
    if (phone) {
      setWanted(id);
      later(() => {
        setWanted(null);
        setMissing(id);
      }, OPEN_RUN_WAIT_MS);
      return;
    }
    setHighlight(id);
    // The Runs screen mounts on the switch and its read may still be loading
    // (a fresh start is not in it until the refresh), so look for the card
    // until it draws, then drop the outline; give up quietly if it never does.
    const until = Date.now() + OPEN_RUN_WAIT_MS;
    const look = (): void => {
      const card = document.getElementById(`eval-run-${id}`);
      if (card !== null) {
        card.scrollIntoView({ behavior: "smooth", block: "start" });
        later(() => setHighlight(null), HIGHLIGHT_MS);
      } else if (Date.now() < until) later(look, OPEN_RUN_POLL_MS);
      else setHighlight(null);
    };
    later(look, 0);
  };
  return (
    <Tabs value={tab} onValueChange={(value) => { if (phone) forgetRun(); setTab(value as EvalsTab); }} className="gap-4">
      <TabsList ref={strip} data-tab-strip variant="line" className="h-auto flex-wrap justify-start gap-1 p-0" aria-label="Evals screen">
        {(phone ? PHONE_TABS : TABS).map((value) => (
          <TabsTrigger key={value} value={value} className="h-7 flex-none px-2.5">
            {TAB_NAMES[value]}
            {counts[value]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="runs">
        <RunsScreen ownRepo={repoSlug(Object.values(repoUrls).find((url) => url !== null))} onOpenRun={openRun} onOpenTab={setTab} highlight={highlight} wanted={wanted} missing={missing} onForgetRun={forgetRun} />
      </TabsContent>
      <TabsContent value="set">
        <EvalSetScreen onOpenRun={openRun} />
      </TabsContent>
      <TabsContent value="suggestions">
        <EvalSuggestionsScreen />
      </TabsContent>
      <TabsContent value="inbox">
        <EvalInboxScreen onOpenRun={openRun} />
      </TabsContent>
      <TabsContent value="proposals">
        <EvalProposalsScreen onOpenRun={openRun} onOpenTab={setTab} />
      </TabsContent>
    </Tabs>
  );
}

function RunsScreen({ ownRepo, onOpenRun, onOpenTab, highlight, wanted, missing, onForgetRun }: {
  ownRepo: string | null;
  onOpenRun: (id: string) => void;
  onOpenTab: (tab: EvalsTab) => void;
  highlight: string | null;
  wanted: string | null;
  missing: string | null;
  onForgetRun: () => void;
}) {
  const { read, refresh } = useEvals();
  const { read: setRead, refresh: refreshSet } = useEvalSet();
  const project = screenProject();
  // A set read that failed with nothing cached shows as the set's problem, so
  // the form says why it refuses instead of waiting on a read that is over.
  const setView: EvalSetView | null = setRead.state === "loading"
    ? null
    : setRead.data ?? { version: null, details: false, cases: [], noiseFloor: NO_NOISE_FLOOR, calibrationSuggestions: [], problem: setRead.state === "error" ? setRead.message : null };
  const screen = evalsScreen(read, (view) => view.runs.length);
  const phone = usePhone();
  const sheet = useDetailSheet("evals-run");
  const runs = screen.view?.runs ?? [];
  const setRows = setView !== null && setView.problem === null ? setView.cases : null;
  const found = wanted === null ? undefined : runs.find((run) => run.id === wanted)?.dir;
  const { open } = sheet;
  /** Off the history: the form's sheet, or another run's. */
  const reading = useRouterState({ select: (at) => sheetEntry(at.location.state) !== null });
  useEffect(() => {
    if (found === undefined) return;
    onForgetRun();
    // A start that was answered late: what the operator has open since stays, and the run is in the list.
    if (!reading) open(found);
    // No list of dependencies: `open` and `onForgetRun` are new on every render, and `found` alone decides.
  });
  const lost = missing !== null && !runs.some((run) => run.id === missing);
  const lostLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Under a sheet opened since, the page stays where it is.
    if (lost && !reading && lostLine.current !== null) scrollToPlace(lostLine.current);
  }, [lost]);
  return (
    <div className="space-y-4">
      {screen.stale && <ReadNote read={read} />}
      {screen.show === "problem" && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>The project's eval runs could not be read</AlertTitle>
          <AlertDescription><p className="font-mono text-xs break-all">{screen.problem}</p></AlertDescription>
        </Alert>
      )}
      {screen.show === "failed" && <Quiet>{screen.message}</Quiet>}
      {/* The form seeds its defaults from the first read and is keyed on it, so
          drawing it before then would redraw it under anyone typing: a
          placeholder holds its place until the read answers. */}
      {screen.show === "loading" ? (
        <RunsPlaceholder phone={phone} />
      ) : (
        <NewRun key={screen.view === null ? "empty" : "read"} phone={phone} view={screen.view} setView={setView} project={project} onStarted={refresh} onOpenRun={onOpenRun} onOpenForm={onForgetRun} />
      )}
      {screen.show === "empty" && (
        <Quiet>{phone ? "No eval run yet. Start one with New run, or build a test set first." : "No eval run yet. Name a merged PR above and Start, or build a test set first."}</Quiet>
      )}
      {/* Always there, so the line is announced when it comes. */}
      {phone && (
        <div role="status" className="empty:hidden">
          {lost && <p ref={lostLine} className="text-sm outline-none">The run is not in the list yet.</p>}
        </div>
      )}
      {phone && (
        <PhoneRuns
          runs={runs}
          ownRepo={ownRepo}
          row={(dir) => {
            const { onOpen, record } = sheet.row(dir);
            return { record, onOpen: () => { onForgetRun(); onOpen(); } };
          }}
        />
      )}
      {/* At any width, so a phone turned on its side keeps its open sheet and a stop on its way. */}
      <RunSheet
        sheet={sheet}
        runs={screen.show === "loading" ? undefined : runs}
        ownRepo={ownRepo}
        project={project}
        relayPatches={screen.view?.relayPatches ?? false}
        setRows={setRows}
        onChanged={refresh}
        onSetChanged={refreshSet}
        onOpenInbox={() => onOpenTab("inbox")}
      />
      {!phone && screen.view?.runs.map((run) => (
        <RunCard
          key={run.dir}
          run={run}
          project={project}
          relayPatches={screen.view.relayPatches}
          setRows={setRows}
          onChanged={refresh}
          onSetChanged={refreshSet}
          onOpenTab={onOpenTab}
          highlighted={highlight === run.id}
        />
      ))}
    </div>
  );
}

/** The Runs screen while its first read is out: the New run card's fields (on a phone its button, not on yet), then run cards one under another, or a phone's rows. */
function RunsPlaceholder({ phone }: { phone: boolean }) {
  return (
    <>
      {phone ? (
        <NewRunWaiting />
      ) : (
        <SkeletonCard>
          <SkeletonFields count={3} />
        </SkeletonCard>
      )}
      {phone ? <SkeletonRows count={5} /> : <SkeletonCards count={2} className="md:grid-cols-1 xl:grid-cols-1" />}
    </>
  );
}
