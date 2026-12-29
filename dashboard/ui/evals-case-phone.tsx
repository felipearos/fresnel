/**
 * One case of an eval run on a phone (#1054): the second view of the run's
 * sheet. Where the panel contested the case comes first, then a fold per arm
 * with its numbers and the judges' scores, open for the arms the panel
 * contested, and "I disagree" under the thumb.
 * `evals-run-parts.tsx` draws the same case for the desktop.
 */
import { Flag } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { EVAL_AXES, type EvalCaseArmView, type EvalCaseView, type EvalRunView, type EvalSetRowView, type EvalSetWriteResult } from "../contracts";
import { AnswerLine } from "./command";
import type { SheetView } from "./detail-sheet";
import {
  armContested,
  armLabel,
  armResolutionFor,
  calibrationBody,
  calibrationDefaults,
  caseArmFacts,
  caseHasGrade,
  contestedFor,
  contestedLine,
  costLabel,
  durationLabel,
  EVAL_AXIS_LABELS,
  graderLabel,
  judgeScoreLabel,
  modelLines,
  objectiveLabel,
  rankingLabel,
  tokensLabel,
  type CalibrationForm,
} from "./evals-model";
import { AddThisCase, caseAdded, patchHref, VerdictFields, verdictCaseId, verdictNotice } from "./evals-run-parts";
import { Fold } from "./fold";
import { useRunSends } from "./use-run-sends";

/** The name of a case's view in the run's sheet. */
export const caseViewName = (entry: Pick<EvalCaseView, "key">): string => `case:${entry.key}`;

/**
 * "I disagree" for every case the sheet can show. The page holds it: a verdict
 * half written, or on its way, is still there after Back.
 */
export function useVerdicts() {
  const sends = useRunSends<EvalSetWriteResult>("/api/evals/set/calibrate");
  /** The open forms, by case. */
  const [forms, setForms] = useState<ReadonlyMap<string, CalibrationForm>>(new Map());
  /** The case whose add form is open, and the one that was just added. */
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<{ id: string; text: string } | null>(null);
  const put = (id: string, form: CalibrationForm | null): void =>
    setForms((last) => {
      const next = new Map(last);
      if (form === null) next.delete(id);
      else next.set(id, form);
      return next;
    });
  /** Under the run's folder, as its other sends are: another run can have the same case. */
  const idOf = (run: EvalRunView, entry: EvalCaseView): string => `${run.dir}/${entry.key}`;
  const record = async (id: string, body: unknown): Promise<void> => {
    const answer = await sends.send(id, body);
    if (answer?.ok === true && (answer.value === null || answer.value.ok)) put(id, null);
  };
  /** Once the run's sheet is closed: its answers were read. */
  const forget = (dir: string): void => {
    sends.forgetUnder(`${dir}/`);
    setAdding(null);
    setAdded(null);
  };
  return { sends, forms, put, idOf, record, forget, adding, setAdding, added, setAdded };
}

export interface CaseViewProps {
  run: EvalRunView;
  entry: EvalCaseView;
  verdicts: ReturnType<typeof useVerdicts>;
  project: string | null;
  relayPatches: boolean;
  setRows: readonly EvalSetRowView[] | null;
  onSetChanged: () => void;
}

/** The case as the sheet's second view. */
export function caseView(props: CaseViewProps): SheetView {
  const { run, entry, verdicts, setRows, onSetChanged } = props;
  const id = verdicts.idOf(run, entry);
  // One arm alone was not better than another.
  const compares = entry.arms.length >= 2;
  const caseId = verdictCaseId(run, entry, setRows);
  const form = compares && caseId != null ? (verdicts.forms.get(id) ?? null) : null;
  const adding = compares && caseId === null && verdicts.adding === id;
  return {
    title: entry.title,
    form: form !== null || adding,
    body: (
      <CaseBody {...props}>
        {form !== null && (
          <section aria-label="I disagree" data-case-form className="scroll-mb-3 rounded-md border p-3">
            {/* What is on its way is what will be recorded: a change made now would be lost with the form. */}
            <fieldset disabled={verdicts.sends.of(id).state !== "idle"} className="min-w-0 space-y-3">
              <VerdictFields phone entry={entry} form={form} onChange={(next) => verdicts.put(id, next)} />
            </fieldset>
          </section>
        )}
        {adding && (
          <section aria-label="Add this case" data-case-form className="scroll-mb-3">
            <AddThisCase entry={entry} onChanged={onSetChanged} onAdded={(as) => verdicts.setAdded({ id, text: caseAdded(as) })} />
          </section>
        )}
      </CaseBody>
    ),
    foot: compares && <CaseFoot key={id} id={id} entry={entry} caseId={caseId} form={form} adding={adding} verdicts={verdicts} />,
  };
}

/** `children` is the open form: at the end of the text, right over the button that opened it, where a keyboard leaves it room to scroll. */
function CaseBody({ run, entry, project, relayPatches, children }: CaseViewProps & { children: ReactNode }) {
  const ranking = rankingLabel(entry);
  const grader = graderLabel(entry.grade);
  const contested = contestedLine(entry);
  const abstained = entry.judges.filter((judge) => judge.status === "unavailable");
  return (
    <div className="space-y-3 text-xs [overflow-wrap:anywhere]">
      <div className="space-y-1 text-muted-foreground">
        <p><span className="font-mono">{entry.key}</span>{entry.prs.length > 0 && ` · ${entry.prs.map((pr) => `#${pr}`).join(", ")}`}</p>
        {ranking !== null && <p className="text-foreground">Panel: {ranking}</p>}
        {grader !== null && <p>Grader: {grader}</p>}
      </div>
      {contested !== null && <p className="text-sm text-status-warn">{contested}</p>}
      {contested === null && entry.contestedRule !== null && <p className="text-muted-foreground">Nothing contested by {entry.contestedRule}.</p>}
      {/* The rows start where the sheet's own text does. */}
      <div className="-mx-4 divide-y border-y [&_[data-slot=fold]>h3>button]:px-4">
        {entry.arms.map((arm) => (
          <Fold key={arm.arm} memory={null} level={3} title={armLabel(arm.arm, entry)} summary={caseArmFacts(arm)} startsOpen={armContested(entry, arm.arm)}>
            <ArmBody run={run} entry={entry} arm={arm} patch={patchHref(run, entry, arm.arm, project, relayPatches)} />
          </Fold>
        ))}
      </div>
      {abstained.map((judge) => <p key={judge.name} className="text-muted-foreground">{judge.name} abstained: {judge.reason}</p>)}
      {children}
    </div>
  );
}

function ArmBody({ run, entry, arm, patch }: { run: EvalRunView; entry: EvalCaseView; arm: EvalCaseArmView; patch: string | null }) {
  const reference = arm.arm === "a";
  const models = modelLines(armResolutionFor(run, arm.arm));
  const numbers: [label: string, value: string][] = [
    ["Findings", arm.findings === null ? "—" : `P1 ${arm.findings.P1} · P2 ${arm.findings.P2} · P3 ${arm.findings.P3}`],
    ["Rounds", String(arm.rounds ?? "—")],
    [reference ? "Open to merge" : "Trial run time", durationLabel(arm.wallSeconds)],
    ["Tokens", tokensLabel(arm.tokens)],
    ["Cost", reference ? "—" : costLabel(arm.costUsd)],
    ...(caseHasGrade(entry) ? [["Objective", objectiveLabel(arm.objective)], ["Judge score", judgeScoreLabel(arm.judge)]] satisfies [string, string][] : []),
  ];
  return (
    <div className="space-y-3 px-4 pb-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        {numbers.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-sm leading-5 tabular-nums">{value}</dd>
          </div>
        ))}
        {models.length > 0 && (
          <div className="col-span-2 min-w-0">
            <dt className="text-muted-foreground">Models</dt>
            <dd>{models.map((line) => <span key={line} className="block">{line}</span>)}</dd>
          </div>
        )}
      </dl>
      {arm.axes.length > 0 && <Scores entry={entry} arm={arm} />}
      {patch !== null && (
        <a className="inline-flex min-h-11 items-center text-sm underline underline-offset-4" href={patch} target="_blank" rel="noreferrer">
          Patch
        </a>
      )}
    </div>
  );
}

/** A line per judge and a column per axis, always as wide as the sheet; what each judge wrote is under it. */
function Scores({ entry, arm }: { entry: EvalCaseView; arm: EvalCaseArmView }) {
  return (
    <div className="space-y-2">
      <table className="w-full table-fixed border-collapse" data-case-scores>
        <thead>
          <tr className="border-b text-muted-foreground">
            <th scope="col" className="w-[24%] py-1.5 text-left font-normal">Judge</th>
            {EVAL_AXES.map((axis) => <th key={axis} scope="col" className="py-1.5 text-center font-normal [overflow-wrap:normal]">{EVAL_AXIS_LABELS[axis]}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y">
          {arm.axes.map((row) => (
            <tr key={row.judge}>
              <th scope="row" className="py-1.5 pr-2 text-left font-normal">{row.judge}</th>
              {EVAL_AXES.map((axis) => {
                const contested = contestedFor(entry, arm.arm, axis);
                return (
                  <td key={axis} className={contested ? "py-1.5 text-center text-sm text-status-warn tabular-nums" : "py-1.5 text-center text-sm tabular-nums"}>
                    {row.scores[axis] ?? "—"}
                    {contested && <Flag role="img" aria-label="contested" className="ml-0.5 inline size-3" />}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {arm.axes.filter((row) => row.better !== "").map((row) => (
        <p key={row.judge}><span className="text-muted-foreground">Did better, by {row.judge}:</span> {row.better}</p>
      ))}
    </div>
  );
}

/** "I disagree" and what stands in its place: the form's two buttons, or why no verdict can be stored yet. */
function CaseFoot({ id, entry, caseId, form, adding, verdicts }: { id: string; entry: EvalCaseView; caseId: string | null | undefined; form: CalibrationForm | null; adding: boolean; verdicts: ReturnType<typeof useVerdicts> }) {
  const { sends, added } = verdicts;
  const foot = useRef<HTMLDivElement>(null);
  /** Draws the form at once and goes to it: it is at the end of a text the operator may be at the top of. */
  const openForm = (draw: () => void): void => {
    flushSync(draw);
    const section = foot.current?.closest("[data-detail-sheet]")?.querySelector<HTMLElement>("[data-case-form]");
    section?.querySelector<HTMLElement>('input, button, [role="combobox"]')?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "end" });
  };
  /** The button that was pressed is gone, so the focus goes to the one that opens the form again. */
  const closeForm = (draw: () => void): void => {
    flushSync(draw);
    foot.current?.querySelector<HTMLButtonElement>("button:last-of-type")?.focus({ preventScroll: true });
  };

  if (caseId === undefined) {
    return <Button type="button" variant="outline" className="h-11 w-full" disabled>Test set not read</Button>;
  }
  if (caseId === null) {
    return (
      <div ref={foot} className="flex w-full min-w-0 flex-col gap-2">
        {!adding && <p className="text-xs text-muted-foreground">Disagree with the panel? A verdict is stored on a test-set case, and this one is not in the set.</p>}
        <Button type="button" variant="outline" className="h-11 w-full" onClick={() => (adding ? closeForm(() => verdicts.setAdding(null)) : openForm(() => verdicts.setAdding(id)))}>
          {adding ? "Cancel" : "Add this case to the test set"}
        </Button>
      </div>
    );
  }
  const { state, answer } = sends.of(id);
  const notice = answer !== null && <AnswerLine className="text-xs [overflow-wrap:anywhere]">{verdictNotice(answer)}</AnswerLine>;
  if (form === null) {
    return (
      <div ref={foot} className="flex w-full min-w-0 flex-col gap-2">
        {/* A plain p: the add form already announced it. */}
        {added?.id === id && <p className="text-xs text-status-good">{added.text}</p>}
        {notice}
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          onClick={() =>
            openForm(() => {
              sends.forget(id);
              verdicts.setAdded(null);
              verdicts.put(id, calibrationDefaults(entry));
            })
          }
        >
          I disagree
        </Button>
      </div>
    );
  }
  const built = calibrationBody(caseId, form);
  const busy = state !== "idle";
  return (
    <div ref={foot} className="flex w-full min-w-0 flex-col gap-2">
      {notice}
      {!built.ok && <p className="text-xs text-muted-foreground">{built.why}</p>}
      <div className="flex gap-2">
        <Button type="button" className="h-11 flex-1" disabled={!built.ok || sends.disabled || busy} onClick={() => built.ok && void verdicts.record(id, built.body)}>
          {state === "queued" ? "Waiting for the machine…" : busy ? "Recording…" : "Record verdict"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11"
          disabled={busy}
          onClick={() =>
            closeForm(() => {
              sends.forget(id);
              verdicts.put(id, null);
            })
          }
        >
          Cancel
        </Button>
      </div>
      {sends.why !== null && <p className="text-xs text-muted-foreground">{sends.why}</p>}
    </div>
  );
}
