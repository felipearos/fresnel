/**
 * What the desktop's run card and the phone's run sheet draw alike (#1053): the
 * fields and the answers of "I disagree", the improver's two actions, and the
 * words of a stop's answer. And a case as the desktop draws it; the phone's is
 * `evals-case-phone.tsx`.
 */
import { Flag } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { EVAL_AXES, type EvalCaseView, type EvalImproveResult, type EvalRunView, type EvalSetRowView, type EvalSetWriteResult, type EvalStopResult } from "../contracts";
import { isRemote } from "./api";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import type { CommandError, Result } from "./command-model";
import {
  armLabel,
  armResolutionFor,
  calibrationBody,
  calibrationCaseId,
  calibrationDefaults,
  caseHasGrade,
  contestedFor,
  contestedLine,
  costLabel,
  durationLabel,
  EVAL_AXIS_LABELS,
  graderLabel,
  judgeScoreLabel,
  modelsLabel,
  objectiveLabel,
  patchOpens,
  pickAgainst,
  pickBetter,
  rankingLabel,
  tokensLabel,
  type CalibrationForm,
} from "./evals-model";
import { Field } from "./evals-run-form";
import { AddCaseCard } from "./evals-set";
import { writeNotice } from "./evals-set-parts";
import { evalPatchUrl } from "./reads";
import { DisabledTip, Tip } from "./tip";

/** The sentence of "I disagree": on an axis, the better arm was one of these and, with 3+ arms, than which; and why. */
export function VerdictFields({ entry, form, onChange, phone = false }: { entry: EvalCaseView; form: CalibrationForm; onChange: (form: CalibrationForm) => void; phone?: boolean }) {
  const arms = entry.arms.map((arm) => arm.arm);
  const chip = (arm: string, on: boolean, onClick: () => void) => (
    <Button key={arm} type="button" size="xs" className={cn(phone && "h-auto max-w-full px-3 py-[11px] text-sm [overflow-wrap:anywhere] whitespace-normal")} variant={on ? "default" : "outline"} aria-pressed={on} onClick={onClick}>{armLabel(arm, entry)}</Button>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>On</span>
        <Select value={form.axis} onValueChange={(axis) => onChange({ ...form, axis: axis as CalibrationForm["axis"] })}>
          <SelectTrigger size="sm" aria-label="Axis" className={cn("w-36", phone && "data-[size=sm]:h-11")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {EVAL_AXES.map((axis) => <SelectItem key={axis} value={axis}>{EVAL_AXIS_LABELS[axis]}</SelectItem>)}
          </SelectContent>
        </Select>
        <span>the better one was</span>
        <span className="flex flex-wrap gap-1" role="group" aria-label="Better arm">
          {arms.map((arm) => chip(arm, form.preferred === arm, () => onChange(pickBetter(form, arm, arms))))}
        </span>
      </div>
      {/* Two arms leave nothing to choose: the other one is the comparison. */}
      {arms.length > 2 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>than</span>
          <span className="flex flex-wrap gap-1" role="group" aria-label="Compared with">
            {arms.filter((arm) => arm !== form.preferred).map((arm) => chip(arm, form.armB === arm, () => onChange(pickAgainst(form, arm))))}
          </span>
        </div>
      )}
      <Field label="Why">
        <Textarea rows={2} value={form.reason} onChange={(event) => onChange({ ...form, reason: event.target.value })} />
      </Field>
    </>
  );
}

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
        {adding && <AddThisCase entry={entry} onChanged={onSetChanged} onAdded={(id) => setAdded(caseAdded(id))} />}
      </div>
    );
  }
  const built = form === null ? null : calibrationBody(caseId, form);

  const submit = async (): Promise<void> => {
    if (built === null || !built.ok) return;
    setNotice(null);
    const result = await calibrate.send<EvalSetWriteResult>(built.body);
    const value = result.ok ? (result.value as EvalSetWriteResult | null) : null;
    if (result.ok && (value === null || value.ok)) setForm(null);
    setNotice(verdictNotice(result));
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
  return (
    <div className="space-y-2 rounded-md border p-3">
      <VerdictFields entry={entry} form={form} onChange={setForm} />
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

/** Which test-set case a verdict on this one is stored on: null when the set has none, undefined when the set was not read. */
export const verdictCaseId = (run: EvalRunView, entry: EvalCaseView, setRows: readonly EvalSetRowView[] | null): string | null | undefined =>
  run.source.kind !== "set" && setRows === null ? undefined : calibrationCaseId(run, entry, setRows ?? []);

/** Where an arm's patch opens; null where it does not: the merged PR has none, and a remote page only the ones a project relays. */
export const patchHref = (run: EvalRunView, entry: EvalCaseView, arm: string, project: string | null, relayPatches: boolean): string | null =>
  arm !== "a" && patchOpens(isRemote(), relayPatches) ? evalPatchUrl(project, run.dir, entry.key, arm) : null;

/** What the page says once a verdict was sent. */
export const verdictNotice = (result: Parameters<typeof writeNotice>[0]): React.ReactNode => writeNotice(result, "Not recorded", "Recorded. It shows on the case in the Test set.");

/** What the page says once the case itself was added, which its verdict was waiting for. */
export const caseAdded = (id: string): string => `Added as case ${id}. I disagree records verdicts on it now.`;

/** The case's repo and PRs in the form that adds it to the set. */
export function AddThisCase({ entry, onChanged, onAdded }: { entry: EvalCaseView; onChanged: () => void; onAdded: (id: string) => void }) {
  return (
    <AddCaseCard
      view={null}
      onChanged={onChanged}
      onAdded={onAdded}
      initial={{ repo: entry.repo, prs: entry.prs.join(", ") }}
      title="Add this case to the test set"
      done="Added. Its I disagree records verdicts once the set refreshes."
    />
  );
}

/** One case of a run as the desktop's card shows it. */
export function CaseBlock({ run, entry, project, relayPatches, setRows, onSetChanged }: { run: EvalRunView; entry: EvalCaseView; project: string | null; relayPatches: boolean; setRows: readonly EvalSetRowView[] | null; onSetChanged: () => void }) {
  const ranking = rankingLabel(entry);
  const patches = new Map(entry.arms.map((arm) => [arm.arm, patchHref(run, entry, arm.arm, project, relayPatches) ?? undefined]));
  const patch = [...patches.values()].some((href) => href !== undefined);
  const scored = entry.arms.flatMap((arm) => arm.axes.map((axes) => ({ arm: arm.arm, ...axes })));
  const grader = graderLabel(entry.grade);
  const graded = caseHasGrade(entry);
  const contested = contestedLine(entry);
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
                  {patches.get(arm.arm) !== undefined && (
                    <a className="text-xs underline-offset-4 hover:underline" href={patches.get(arm.arm)} target="_blank" rel="noreferrer">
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
      {contested !== null && <p className="text-xs text-status-warn">{contested}</p>}
      {entry.judges.filter((judge) => judge.status === "unavailable").map((judge) => (
        <p key={judge.name} className="text-xs text-muted-foreground">{judge.name} abstained: {judge.reason}</p>
      ))}
      {entry.arms.length >= 2 && <DisagreeAction entry={entry} caseId={verdictCaseId(run, entry, setRows)} onSetChanged={onSetChanged} />}
    </div>
  );
}

export type StopAnswer = Result<EvalStopResult | null, CommandError>;

/** What a stop came to, in words. */
export function StopWords({ answer }: { answer: StopAnswer }) {
  if (!answer.ok) return <CommandNotice error={answer.error} />;
  if (answer.value === null) return <span>Sent. The run stops once the machine takes it.</span>;
  if (!answer.value.stopped) return <span>{answer.value.why ?? "Not stopped."}</span>;
  return <span>Stopped. Starting the same plan again resumes it.</span>;
}

export type ProposeAnswer = Result<EvalImproveResult | null, CommandError>;
export type ProposeGoal = "quality" | "cost";

function ProposeWords({ answer, onOpenInbox }: { answer: ProposeAnswer; onOpenInbox: () => void }) {
  if (!answer.ok) return <CommandNotice error={answer.error} />;
  if (answer.value === null) return <span>Waiting for the machine…</span>;
  if (!answer.value.ok) return <span className="text-status-warn">{answer.value.why}</span>;
  return (
    <span className="text-status-good">
      The improver started. Its proposed run will wait in the{" "}
      <button type="button" className="underline underline-offset-2" onClick={onOpenInbox}>Inbox</button>; nothing runs until you start it.
    </span>
  );
}

/**
 * Propose improvement (#873): the improver reads this run's allowed material
 * and puts one proposal's recommended run in the Inbox. The goal is the verb:
 * Improve quality or Cut cost. It runs in the background, so the answer here
 * is only that it started, with the Inbox one click away. The improver works
 * from a test-set run's cases, so any other run says so instead of hiding it.
 * The send and its answer are the caller's: a phone's sheet closes over them.
 */
export function ProposeImprovement({ onSet, disabled: off, why, pending, answer, onSend, onOpenInbox, phone = false }: {
  onSet: boolean;
  disabled: boolean;
  why: string | null;
  pending: boolean;
  answer: ProposeAnswer | null;
  onSend: (goal: ProposeGoal) => void;
  onOpenInbox: () => void;
  phone?: boolean;
}) {
  const disabled = !onSet || off || pending;
  const title = !onSet ? "The improver proposes from a test-set run's cases" : why ?? undefined;
  const action = (goal: ProposeGoal, words: string) => (
    <DisabledTip why={title} disabled={disabled}>
      <Button variant="outline" size="xs" className={cn(phone && "h-11 px-4 text-sm")} disabled={disabled} onClick={() => onSend(goal)}>
        {pending ? "Starting…" : words}
      </Button>
    </DisabledTip>
  );
  return (
    <div className="space-y-1 pt-1">
      <p className="text-xs text-muted-foreground">Let the improver turn these into one change and a run that tests it:</p>
      <div className="flex flex-wrap items-center gap-2">
        {action("quality", "Improve quality")}
        {action("cost", "Cut cost")}
        {!onSet && <span className="text-xs text-muted-foreground">Needs a test-set run: start one with these arms from New run, Source Test set.</span>}
        {/* A phone has no hover to read the tip with. */}
        {phone && onSet && why !== null && <span className="text-xs text-muted-foreground">{why}</span>}
      </div>
      {answer !== null && <AnswerLine answer={answer} className="text-xs"><ProposeWords answer={answer} onOpenInbox={onOpenInbox} /></AnswerLine>}
    </div>
  );
}
