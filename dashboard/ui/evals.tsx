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
import { ChevronRight, CircleAlert, Flag } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { EVAL_AXES, type EvalCaseView, type EvalRepeatView, type EvalRunView, type EvalSetRowView, type EvalSetView, type EvalSetWriteResult, type EvalImproveResult, type EvalStopResult } from "../contracts";
import { isRemote } from "./api";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import {
  accuracyAxisLines,
  attentionCount,
  judgeAccuracyHeadline,
  contestedExcludedLabel,
  armGapLabel,
  goalVerdictLabel,
  guardrailConditionLabel,
  armLabel,
  calibrationBody,
  calibrationCaseId,
  calibrationDefaults,
  caseHasGrade,
  contestedFor,
  costLabel,
  durationLabel,
  armResolutionFor,
  EVAL_AXIS_LABELS,
  firstTrialLabel,
  floorRunLabel,
  graderLabel,
  judgeScoreLabel,
  judgeTotalLabel,
  NO_NOISE_FLOOR,
  modelsLabel,
  noiseStatusLabel,
  objectiveLabel,
  objectiveTotalLabel,
  openablePrCount,
  patchOpens,
  pickAgainst,
  pickBetter,
  qualityCostPlot,
  rankingLabel,
  runConfigLabel,
  runHasGrades,
  runHeadline,
  runProgress,
  runStatus,
  setShortVersion,
  sourceLabel,
  spreadLabel,
  tokensLabel,
  type CalibrationForm,
  type EvalsTab,
} from "./evals-model";
import { QualityCostChart } from "./evals-plot";
import { EvalInboxScreen } from "./evals-inbox";
import { EvalProposalsScreen } from "./evals-proposals";
import { Field, RunFormCard } from "./evals-run-form";
import { NewRunSheet, NewRunWaiting } from "./evals-run-sheet";
import { evalsScreen } from "./evals-screen-model";
import { AddCaseCard, EvalSetScreen, writeNotice } from "./evals-set";
import { EvalSuggestionsScreen } from "./evals-suggestions";
import { Quiet } from "./label";
import { SkeletonCard, SkeletonCards, SkeletonFields } from "./loading";
import { ReadNote } from "./read-note";
import { evalPatchUrl } from "./reads";
import { screenProject } from "./screen-project";
import { scrollToPlace } from "./scroll-to-place";
import { useEvalInbox, useEvalProposals, useEvalSet, useEvals, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const TONE: Record<ReturnType<typeof runStatus>["tone"], string> = {
  live: "text-status-info",
  ok: "text-status-good",
  warn: "text-status-warn",
  muted: "text-muted-foreground",
};

/**
 * "I disagree" on a Results case (#876): the operator's verdict on which of
 * two arms was better on one axis, stored on the test-set case so the panel
 * can be calibrated against it. It reads as one sentence: on an axis, the
 * better arm was one of the chips (and, with 3+ arms, than which). A case the
 * set does not hold has nowhere to store it, so it offers to add the case to
 * the set instead. `undefined` means the set was not read (loading or
 * failed): "not in the test set" would then be a guess, so it says so.
 */
function DisagreeAction({ entry, caseId, onSetChanged }: { entry: EvalCaseView; caseId: string | null | undefined; onSetChanged: () => void }) {
  const calibrate = useCommand("/api/evals/set/calibrate");
  const [form, setForm] = useState<CalibrationForm | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<React.ReactNode>(null);
  // Held here, above the branches: the set refresh that holds the new case swaps the add form out for I disagree.
  const [added, setAdded] = useState<string | null>(null);
  if (caseId === undefined) {
    return <Button size="sm" variant="outline" disabled>Test set not read</Button>;
  }
  if (caseId === null) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          Disagree with the panel? A verdict is stored on a test-set case, and this one is not in the set ·{" "}
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add this case to the test set"}</button>
        </p>
        {adding && (
          <AddCaseCard
            view={null}
            onChanged={onSetChanged}
            onAdded={(id) => setAdded(`Added as case ${id}. I disagree records verdicts on it now.`)}
            initial={{ repo: entry.repo, prs: entry.prs.join(", ") }}
            title="Add this case to the test set"
            done="Added. Its I disagree records verdicts once the set refreshes."
          />
        )}
      </div>
    );
  }
  const built = form === null ? null : calibrationBody(caseId, form);
  const arms = entry.arms.map((arm) => arm.arm);

  const submit = async (): Promise<void> => {
    if (built === null || !built.ok) return;
    setNotice(null);
    const result = await calibrate.send<EvalSetWriteResult>(built.body);
    const value = result.ok ? (result.value as EvalSetWriteResult | null) : null;
    if (result.ok && (value === null || value.ok)) setForm(null);
    setNotice(writeNotice(result, "Not recorded", "Recorded. It shows on the case in the Test set."));
  };

  if (form === null) {
    return (
      <div className="space-y-1">
        {/* A plain p: the add form already announced it. */}
        {added !== null && <p className="text-xs text-status-good">{added}</p>}
        <Button size="sm" variant="outline" onClick={() => { setNotice(null); setAdded(null); setForm(calibrationDefaults(entry)); }}>I disagree</Button>
        {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
      </div>
    );
  }
  const chip = (arm: string, on: boolean, onClick: () => void) => (
    <Button key={arm} size="xs" variant={on ? "default" : "outline"} aria-pressed={on} onClick={onClick}>{armLabel(arm, entry)}</Button>
  );
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>On</span>
        <Select value={form.axis} onValueChange={(axis) => setForm({ ...form, axis: axis as CalibrationForm["axis"] })}>
          <SelectTrigger size="sm" aria-label="Axis" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            {EVAL_AXES.map((axis) => <SelectItem key={axis} value={axis}>{EVAL_AXIS_LABELS[axis]}</SelectItem>)}
          </SelectContent>
        </Select>
        <span>the better one was</span>
        <span className="flex flex-wrap gap-1" role="group" aria-label="Better arm">
          {arms.map((arm) => chip(arm, form.preferred === arm, () => setForm(pickBetter(form, arm, arms))))}
        </span>
      </div>
      {/* Two arms leave nothing to choose: the other one is the comparison. */}
      {arms.length > 2 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>than</span>
          <span className="flex flex-wrap gap-1" role="group" aria-label="Compared with">
            {arms.filter((arm) => arm !== form.preferred).map((arm) => chip(arm, form.armB === arm, () => setForm(pickAgainst(form, arm))))}
          </span>
        </div>
      )}
      <Field label="Why">
        <Textarea rows={2} value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} />
      </Field>
      {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
      <div className="flex items-center gap-2">
        <DisabledTip why={calibrate.why ?? (built !== null && !built.ok ? built.why : undefined)} disabled={built === null || !built.ok || calibrate.disabled || calibrate.pending}>
          <Button size="sm" disabled={built === null || !built.ok || calibrate.disabled || calibrate.pending} onClick={() => void submit()}>
            {calibrate.queued ? "Waiting for the machine…" : calibrate.pending ? "Recording…" : "Record verdict"}
          </Button>
        </DisabledTip>
        <Button size="sm" variant="ghost" disabled={calibrate.pending} onClick={() => { setForm(null); setNotice(null); }}>Cancel</Button>
        {built !== null && !built.ok && <span className="text-xs text-muted-foreground">{built.why}</span>}
      </div>
    </div>
  );
}

function CaseBlock({ run, entry, project, relayPatches, setRows, onSetChanged }: { run: EvalRunView; entry: EvalCaseView; project: string | null; relayPatches: boolean; setRows: readonly EvalSetRowView[] | null; onSetChanged: () => void }) {
  const ranking = rankingLabel(entry);
  const patch = patchOpens(isRemote(), relayPatches);
  const scored = entry.arms.flatMap((arm) => arm.axes.map((axes) => ({ arm: arm.arm, ...axes })));
  const grader = graderLabel(entry.grade);
  const graded = caseHasGrade(entry);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium">{entry.title}</span>
        <span className="font-mono text-xs text-muted-foreground">{entry.key} · {entry.prs.map((pr) => `#${pr}`).join(", ")}</span>
        {ranking !== null && <span className="text-xs">Panel: {ranking}</span>}
        {grader !== null && <span className="text-xs text-muted-foreground">Grader: {grader}</span>}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Arm</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead>Gates</TableHead>
            <TableHead>Held-out</TableHead>
            <TableHead>Findings</TableHead>
            <TableHead>Rounds</TableHead>
            <TableHead>Time</TableHead>
            <TableHead>Tokens</TableHead>
            <TableHead>Cost</TableHead>
            {graded && <TableHead>Objective</TableHead>}
            {graded && <TableHead>Judge score</TableHead>}
            {patch && <TableHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {entry.arms.map((arm) => (
            <TableRow key={arm.arm}>
              <Tip content={modelsLabel(armResolutionFor(run, arm.arm))}>
                <TableCell className="font-medium">{armLabel(arm.arm, entry)}</TableCell>
              </Tip>
              <TableCell>{arm.outcome ?? "merged"}</TableCell>
              <TableCell className="tabular-nums">{arm.gates ?? "—"}</TableCell>
              <TableCell className="tabular-nums">{arm.heldOut ?? "—"}</TableCell>
              <TableCell className="tabular-nums">{arm.findings === null ? "—" : `P1 ${arm.findings.P1} · P2 ${arm.findings.P2} · P3 ${arm.findings.P3}`}</TableCell>
              <TableCell className="tabular-nums">{arm.rounds ?? "—"}</TableCell>
              <Tip content={arm.arm === "a" ? "open to merge" : "trial run time"}>
                <TableCell className="tabular-nums">{durationLabel(arm.wallSeconds)}</TableCell>
              </Tip>
              <TableCell className="tabular-nums">{tokensLabel(arm.tokens)}</TableCell>
              <TableCell className="tabular-nums">{arm.arm === "a" ? "—" : costLabel(arm.costUsd)}</TableCell>
              {graded && <TableCell>{objectiveLabel(arm.objective)}</TableCell>}
              {graded && <TableCell className="tabular-nums">{judgeScoreLabel(arm.judge)}</TableCell>}
              {patch && (
                <TableCell>
                  {arm.arm !== "a" && (
                    <a className="text-xs underline-offset-4 hover:underline" href={evalPatchUrl(project, run.dir, entry.key, arm.arm)} target="_blank" rel="noreferrer">
                      Patch
                    </a>
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {scored.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Arm</TableHead>
              <TableHead>Judge</TableHead>
              {EVAL_AXES.map((axis) => <TableHead key={axis}>{EVAL_AXIS_LABELS[axis]}</TableHead>)}
              <TableHead>Did better</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {scored.map((row) => (
              <TableRow key={`${row.arm}-${row.judge}`}>
                <TableCell className="font-medium">{armLabel(row.arm, entry)}</TableCell>
                <TableCell>{row.judge}</TableCell>
                {EVAL_AXES.map((axis) => (
                  <TableCell key={axis} className="tabular-nums">
                    {row.scores[axis] ?? "—"}
                    {contestedFor(entry, row.arm, axis) && <Flag aria-label="contested" className="ml-1 inline size-3 text-status-warn" />}
                  </TableCell>
                ))}
                <TableCell className="max-w-md text-xs">{row.better}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {entry.contested.length === 0 && entry.contestedRule !== null && (
        <p className="text-xs text-muted-foreground">Nothing contested by {entry.contestedRule}.</p>
      )}
      {entry.contested.length > 0 && (
        <p className="text-xs text-status-warn">
          Contested by {entry.contestedRule} — read the diffs:{" "}
          {entry.contested.map((contested) => `${EVAL_AXIS_LABELS[contested.axis]} (${contested.arms.map((arm) => armLabel(arm, entry)).join(" vs ")})`).join("; ")}
        </p>
      )}
      {entry.judges.filter((judge) => judge.status === "unavailable").map((judge) => (
        <p key={judge.name} className="text-xs text-muted-foreground">{judge.name} abstained: {judge.reason}</p>
      ))}
      {entry.arms.length >= 2 && <DisagreeAction entry={entry} caseId={run.source.kind !== "set" && setRows === null ? undefined : calibrationCaseId(run, entry, setRows ?? [])} onSetChanged={onSetChanged} />}
    </div>
  );
}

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
  const [notice, setNotice] = useState<React.ReactNode>(null);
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
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value === null) setNotice(<span>Sent. The run stops once the machine takes it.</span>);
    else if (!result.value.stopped) setNotice(<span>{result.value.why ?? "Not stopped."}</span>);
    else setNotice(<span>Stopped. Starting the same plan again resumes it.</span>);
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
          {notice !== null && <AnswerLine answer={notice} className="text-xs">{notice}</AnswerLine>}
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
                    {!run.running && run.analysis.improvements.length > 0 && <ProposeImprovement run={run.dir} onSet={run.source.kind === "set"} onOpenTab={onOpenTab} />}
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

/**
 * Propose improvement (#873): the improver reads this run's allowed material
 * and puts one proposal's recommended run in the Inbox. The goal is the verb:
 * Improve quality or Cut cost. It runs in the background, so the answer here
 * is only that it started, with the Inbox one click away. The improver works
 * from a test-set run's cases, so any other run says so instead of hiding it.
 */
function ProposeImprovement({ run, onSet, onOpenTab }: { run: string; onSet: boolean; onOpenTab: (tab: EvalsTab) => void }) {
  const propose = useCommand("/api/evals/improve/propose");
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const send = async (goal: "quality" | "cost"): Promise<void> => {
    const result = await propose.send<EvalImproveResult>({ run, goal });
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value === null) setNotice(<span>Waiting for the machine…</span>);
    else if (!result.value.ok) setNotice(<span className="text-status-warn">{result.value.why}</span>);
    else {
      setNotice(
        <span className="text-status-good">
          The improver started. Its proposed run will wait in the{" "}
          <button type="button" className="underline underline-offset-2" onClick={() => onOpenTab("inbox")}>Inbox</button>; nothing runs until you start it.
        </span>,
      );
    }
  };
  const disabled = !onSet || propose.disabled || propose.pending;
  const title = !onSet ? "The improver proposes from a test-set run's cases" : propose.why ?? undefined;
  return (
    <div className="space-y-1 pt-1">
      <p className="text-xs text-muted-foreground">Let the improver turn these into one change and a run that tests it:</p>
      <div className="flex flex-wrap items-center gap-2">
        <DisabledTip why={title} disabled={disabled}>
          <Button variant="outline" size="xs" disabled={disabled} onClick={() => void send("quality")}>
            {propose.pending ? "Starting…" : "Improve quality"}
          </Button>
        </DisabledTip>
        <DisabledTip why={title} disabled={disabled}>
          <Button variant="outline" size="xs" disabled={disabled} onClick={() => void send("cost")}>
            {propose.pending ? "Starting…" : "Cut cost"}
          </Button>
        </DisabledTip>
        {!onSet && <span className="text-xs text-muted-foreground">Needs a test-set run: start one with these arms from New run, Source Test set.</span>}
      </div>
      {notice !== null && <AnswerLine answer={notice} className="text-xs">{notice}</AnswerLine>}
    </div>
  );
}

/** How long a run link waits for the Runs screen to read and draw the run's card: a fresh start needs a refresh first. */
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
/** On a phone the strip scrolls, so what waits for an answer comes before what is set up once. */
const PHONE_TABS: readonly EvalsTab[] = ["runs", "inbox", "proposals", "set", "suggestions"];

/** The Evals tab: Runs (the default), the Test set they sample (#856), the merged PRs suggested for it (#858), the recommended runs waiting in the Inbox (#872), and the improver's Proposals (#874). */
export function EvalsPage() {
  // Controlled, so a proposal's run link can switch to Runs (#874).
  const [tab, setTab] = useState<EvalsTab>("runs");
  const [highlight, setHighlight] = useState<string | null>(null);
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
  const later = (fn: () => void, ms: number): void => { timers.current.push(window.setTimeout(fn, ms)); };
  const openRun = (id: string): void => {
    clearTimers();
    setTab("runs");
    setHighlight(id);
    // The Runs screen mounts on the switch and its read may still be loading
    // (a fresh start is not in it until the refresh), so look for the card
    // until it draws, then drop the outline; give up quietly if it never does.
    const until = Date.now() + OPEN_RUN_WAIT_MS;
    const look = (): void => {
      const card = document.getElementById(`eval-run-${id}`);
      if (card !== null) {
        // A phone's header sticks to the top, and would lie over the card's title.
        if (phone) scrollToPlace(card);
        else card.scrollIntoView({ behavior: "smooth", block: "start" });
        later(() => setHighlight(null), HIGHLIGHT_MS);
      } else if (Date.now() < until) later(look, OPEN_RUN_POLL_MS);
      else setHighlight(null);
    };
    later(look, 0);
  };
  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as EvalsTab)} className="gap-4">
      <TabsList ref={strip} data-tab-strip variant="line" className="h-auto flex-wrap justify-start gap-1 p-0" aria-label="Evals screen">
        {(phone ? PHONE_TABS : TABS).map((value) => (
          <TabsTrigger key={value} value={value} className="h-7 flex-none px-2.5">
            {TAB_NAMES[value]}
            {counts[value]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="runs">
        <RunsScreen onOpenRun={openRun} onOpenTab={setTab} highlight={highlight} />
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

function RunsScreen({ onOpenRun, onOpenTab, highlight }: { onOpenRun: (id: string) => void; onOpenTab: (tab: EvalsTab) => void; highlight: string | null }) {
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
  const RunForm = phone ? NewRunSheet : RunFormCard;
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
        <RunForm key={screen.view === null ? "empty" : "read"} view={screen.view} setView={setView} project={project} onStarted={refresh} onOpenRun={onOpenRun} />
      )}
      {screen.show === "empty" && (
        <Quiet>{phone ? "No eval run yet. Start one with New run, or build a test set first." : "No eval run yet. Name a merged PR above and Start, or build a test set first."}</Quiet>
      )}
      {screen.view?.runs.map((run) => (
        <RunCard
          key={run.dir}
          run={run}
          project={project}
          relayPatches={screen.view.relayPatches}
          setRows={setView !== null && setView.problem === null ? setView.cases : null}
          onChanged={refresh}
          onSetChanged={refreshSet}
          onOpenTab={onOpenTab}
          highlighted={highlight === run.id}
        />
      ))}
    </div>
  );
}

/** The Runs screen while its first read is out: the New run card's fields (on a phone its button, not on yet), then run cards one under another. */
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
      <SkeletonCards count={2} className="md:grid-cols-1 xl:grid-cols-1" />
    </>
  );
}
