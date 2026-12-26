/**
 * The Evals tab's Test set screen (#856): the committed cases a run samples,
 * with their tags, graders and last run, and the curation an operator does on
 * them — add a case from merged PRs, edit its tags and notes, attach a check
 * (#857), retire it, or confirm what the improver suggested for the set
 * (#878). A case every arm passed in its last set runs is flagged saturated
 * and suggested for retirement, with Retire and a Keep that clears the
 * suggestion (#860).
 *
 * The set is a relayed snapshot and add, edit, check, retire and keep are relayed
 * commands, so the remote page does all of it. A case's reason and notes stay
 * on the host unless the project relays details: the local page reads them
 * for the edit form from the local-only case route, and the remote page of a
 * summary-only project edits notes blind. Every decision is in `evals-model.ts`
 * and `evals-screen-model.ts`.
 */
import { ChevronRight, Circle, CircleAlert, CircleCheck, CircleDashed, Ellipsis, Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EvalCalibrationSuggestionView, EvalProposalRowView, EvalSetRowView, EvalSetView, EvalSetWriteResult, EvalsView, EvalStartResult } from "../contracts";
import { isRemote } from "./api";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import {
  buildCaseAdd,
  buildCaseCheck,
  buildCaseEdit,
  calibrationCountLabel,
  calibrationVerdictLabel,
  caseEditForm,
  caseLabel,
  defaultCaseRepo,
  defaultNoiseFloorArms,
  estimate,
  EVAL_AXIS_LABELS,
  isTestSetProposal,
  lastRunLabel,
  MAX_ARMS,
  MIN_NOISE_FLOOR_ARMS,
  noiseFloorForm,
  noiseFloorPlan,
  noiseStatusLabel,
  proposalLabel,
  saturationNote,
  setVersionLabel,
  suggestionConfirm,
  suggestionLine,
  type CaseAddForm,
  type CaseCheckForm,
  type CaseEditForm,
  attentionCount,
  setupChecklist,
  type SetupStep,
} from "./evals-model";
import { evalsScreen } from "./evals-screen-model";
import { Quiet } from "./label";
import { SkeletonFields, SkeletonTable } from "./loading";
import { ReadNote } from "./read-note";
import { screenProject } from "./screen-project";
import { useEvalProposals, useEvalSet, useEvalSetCase, useEvals, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const Field = ({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) => (
  <label className={cn("flex flex-col gap-1 text-xs text-muted-foreground", className)}>
    <span>{label}</span>
    {children}
  </label>
);

/** A write's answer as the notice beside its button: the transport error, the CLI's refusal verbatim, or `done`. Results' "I disagree" (#876) answers the same way. */
export function writeNotice(result: Awaited<ReturnType<ReturnType<typeof useCommand>["send"]>>, refused: string, done: string): React.ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  const value = result.value as EvalSetWriteResult | null;
  if (value !== null && !value.ok) return <span>{refused}: {value.why}</span>;
  return <span className="text-status-good">{done}</span>;
}

/** What a case is, over the form that adds one. */
export const CASE_ADD_INTRO = "A case is one or more merged PRs whose ticket a run replays. It is committed to the set with why it belongs.";

/** The add form's fields alone: `AddCaseCard` frames them on a page, and a phone's sheet (#1055) has its title and its Add in its own places. */
export function CaseAddFields({ form, onChange }: { form: CaseAddForm; onChange: (form: CaseAddForm) => void }) {
  const set = (patch: Partial<CaseAddForm>) => onChange({ ...form, ...patch });
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Repository (owner/name)">
          <Input value={form.repo} onChange={(event) => set({ repo: event.target.value })} placeholder="acme/app" />
        </Field>
        <Field label="Merged PRs">
          <Input value={form.prs} onChange={(event) => set({ prs: event.target.value })} placeholder="2731, 2740" />
        </Field>
        <Field label="Tags (comma-separated)">
          <Input value={form.tags} onChange={(event) => set({ tags: event.target.value })} placeholder="ui, migration" />
        </Field>
      </div>
      <Field label="Reason">
        <Input value={form.reason} onChange={(event) => set({ reason: event.target.value })} placeholder="Why this case belongs in the set" />
      </Field>
      <Field label="Notes (optional)">
        <Textarea value={form.notes} onChange={(event) => set({ notes: event.target.value })} rows={2} />
      </Field>
    </>
  );
}

/**
 * The add form. The Suggestions screen (#858) opens it under a suggestion with
 * `initial` (its repo, PR and a drafted reason) and its own `title` and `done`
 * text, so a case is added one way from either screen.
 */
export function AddCaseCard({ view, onChanged, onAdded, initial, title = "Add a case", done = "Added. It shows in the set below.", doneSaidAbove = false }: {
  view: EvalSetView | null;
  onChanged: () => void;
  /** Called with the new case's id once the add is committed, before the refresh. */
  onAdded?: (id: string) => void;
  initial?: Partial<CaseAddForm>;
  title?: string;
  done?: string;
  /** The screen announces the add itself from `onAdded`: the card then draws `done` without announcing it again. */
  doneSaidAbove?: boolean;
}) {
  const add = useCommand("/api/evals/set/add");
  const [form, setForm] = useState<CaseAddForm>(() => ({ repo: defaultCaseRepo(view), prs: "", reason: "", tags: "", notes: "", ...initial }));
  const [notice, setNotice] = useState<React.ReactNode>(null);
  // The add is committed and the screen says so: `done` is drawn, not announced.
  const [quietDone, setQuietDone] = useState(false);
  const built = buildCaseAdd(form);

  const submit = async (): Promise<void> => {
    setNotice(null);
    setQuietDone(false);
    if (!built.ok) return;
    const result = await add.send<EvalSetWriteResult>(built.body);
    // A queued remote add answers null: nothing is committed yet, so no id to report.
    const caseId = result.ok && result.value !== null && result.value.ok ? result.value.id : null;
    if (caseId !== null) onAdded?.(caseId);
    onChanged();
    if (doneSaidAbove && caseId !== null) setQuietDone(true);
    else setNotice(writeNotice(result, "Not added", done));
    if (result.ok && (result.value === null || result.value.ok)) setForm({ ...form, prs: "", reason: "", tags: "", notes: "" });
  };

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">{title}</CardTitle>
        <p className="text-xs text-muted-foreground">{CASE_ADD_INTRO}</p>
      </CardHeader>
      <CardContent className="space-y-4 px-5">
        <CaseAddFields form={form} onChange={setForm} />
        {!built.ok && (form.prs.trim() !== "" || form.reason.trim() !== "") && <p className="text-xs text-status-warn">{built.why}</p>}
        {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
        {quietDone && <div className="text-xs"><span className="text-status-good">{done}</span></div>}
        <div className="flex items-center gap-3">
          <DisabledTip why={add.why} disabled={!built.ok || add.disabled || add.pending}>
            <Button size="sm" disabled={!built.ok || add.disabled || add.pending} onClick={() => void submit()}>
              {add.queued ? "Waiting for the machine…" : add.pending ? "Adding…" : "Add"}
            </Button>
          </DisabledTip>
          {add.why !== null && <span className="text-xs text-muted-foreground">{add.why}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The set's noise floor (#859): whether the latest one still describes the
 * set, and a start of N identical live arms over the whole set to measure it
 * again. The trial count shows before the button, as on the Run card.
 */
function NoiseFloorSection({ view, evals, onStarted, onOpenRun }: { view: EvalSetView; evals: EvalsView | null; onStarted: () => void; onOpenRun: (id: string) => void }) {
  const tf = useTimeFormat();
  const start = useCommand("/api/evals/start");
  const [arms, setArms] = useState(() => defaultNoiseFloorArms(evals));
  const [notice, setNotice] = useState<React.ReactNode>(null);
  // measuredAt only matters at send; the plan built here judges whether it would go.
  const built = noiseFloorPlan(evals, view, arms, new Date().toISOString());
  const cost = estimate(noiseFloorForm(evals, arms), evals?.history ?? null, view.cases);

  const submit = async (): Promise<void> => {
    setNotice(null);
    const plan = noiseFloorPlan(evals, view, arms, new Date().toISOString());
    if (!plan.ok) return;
    const result = await start.send<EvalStartResult>({ plan: plan.plan });
    onStarted();
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value !== null && !result.value.ok) setNotice(<span>Not started: {result.value.why}</span>);
    else {
      setNotice(<span className="text-status-good">Started{result.value?.ok ? ` (${result.value.id})` : ""}. It shows under Runs as its trials run.</span>);
      if (result.value?.ok) onOpenRun(result.value.id);
    }
  };

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Noise floor</CardTitle>
        <p className={cn("text-xs", view.noiseFloor?.state === "fresh" ? "text-muted-foreground" : "text-status-warn")}>{noiseStatusLabel(view.noiseFloor, false, tf.date)}</p>
      </CardHeader>
      <CardContent className="space-y-4 px-5">
        <p className="text-xs text-muted-foreground">
          Identical arms on the live lineup replay every active case; how far they drift apart is the gap a later run must beat to count.
        </p>
        <Field label={`Identical arms (${MIN_NOISE_FLOOR_ARMS}–${MAX_ARMS})`} className="w-40">
          <Input
            type="number"
            min={MIN_NOISE_FLOOR_ARMS}
            max={MAX_ARMS}
            step={1}
            value={Number.isNaN(arms) ? "" : arms}
            onChange={(event) => setArms(event.target.value === "" ? Number.NaN : Number(event.target.value))}
          />
        </Field>
        <p className="text-xs text-muted-foreground">{cost.text}</p>
        {!built.ok && <p className="text-xs text-status-warn">{built.why}</p>}
        {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
        <div className="flex items-center gap-3">
          <DisabledTip why={start.why ?? (built.ok ? undefined : built.why)} disabled={!built.ok || start.disabled || start.pending}>
            <Button size="sm" disabled={!built.ok || start.disabled || start.pending} onClick={() => void submit()}>
              {start.queued ? "Waiting for the machine…" : start.pending ? "Starting…" : "Measure noise floor"}
            </Button>
          </DisabledTip>
          {start.why !== null && <span className="text-xs text-muted-foreground">{start.why}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * The inline edit form under a row. Locally the notes come from the case
 * route, read once on open; remotely from the row when the project relays
 * details, else they are unknown and a blank field leaves them as they are.
 */
function EditCaseForm({ row, details, onClose, onChanged }: { row: EvalSetRowView; details: boolean; onClose: () => void; onChanged: () => void }) {
  const remote = isRemote();
  const { read } = useEvalSetCase(remote ? null : row.id);
  // The two fields the form opens on (tags, notes), held until the notes are read.
  if (!remote && read.state === "loading") return <SkeletonFields count={2} />;
  if (!remote && read.state === "error") {
    return (
      <div className="space-y-2 text-xs">
        <p className="text-status-warn">The case's notes could not be read: {read.message}</p>
        <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
      </div>
    );
  }
  const current = !remote && read.state === "ready"
    ? { id: row.id, tags: read.data.tags, notes: read.data.notes }
    : { id: row.id, tags: row.tags, ...(details && row.notes !== undefined ? { notes: row.notes } : {}) };
  const notesKnown = current.notes !== undefined;
  return <EditCaseFields current={current} notesKnown={notesKnown} onClose={onClose} onChanged={onChanged} />;
}

function EditCaseFields({ current, notesKnown, onClose, onChanged }: {
  current: { id: string; tags: string[]; notes?: string };
  notesKnown: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const edit = useCommand("/api/evals/set/edit");
  const [form, setForm] = useState<CaseEditForm>(() => caseEditForm(current));
  const [notice, setNotice] = useState<React.ReactNode>(null);
  // What the case holds now: the form stays open after a save, so the next
  // edit is judged against what was saved, not against what the form opened on.
  const [baseline, setBaseline] = useState(current);
  const [baselineNotesKnown, setBaselineNotesKnown] = useState(notesKnown);
  const built = buildCaseEdit(baseline, form, baselineNotesKnown);

  const submit = async (): Promise<void> => {
    setNotice(null);
    if (!built.ok) return;
    const result = await edit.send<EvalSetWriteResult>(built.body);
    const value = result.ok ? result.value : null;
    if (value !== null && value.ok) {
      const { tags, notes } = built.body;
      setBaseline({ ...baseline, ...(tags === undefined ? {} : { tags }), ...(notes === undefined ? {} : { notes }) });
      if (notes !== undefined) setBaselineNotesKnown(true);
    }
    onChanged();
    setNotice(writeNotice(result, "Not saved", "Saved."));
  };

  return (
    <div className="space-y-3">
      <Field label="Tags (comma-separated)">
        <Input value={form.tags} onChange={(event) => setForm({ ...form, tags: event.target.value })} />
      </Field>
      <Field label="Notes">
        <Textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} rows={3} />
      </Field>
      {!baselineNotesKnown && <Quiet>Notes stay on the host for this project: a blank field leaves them as they are, and text typed here replaces them.</Quiet>}
      {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
      <div className="flex items-center gap-3">
        <DisabledTip why={edit.why ?? (built.ok ? undefined : "Nothing changed")} disabled={!built.ok || edit.disabled || edit.pending}>
          <Button size="sm" disabled={!built.ok || edit.disabled || edit.pending} onClick={() => void submit()}>
            {edit.queued ? "Waiting for the machine…" : edit.pending ? "Saving…" : "Save"}
          </Button>
        </DisabledTip>
        <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        {edit.why !== null && <span className="text-xs text-muted-foreground">{edit.why}</span>}
      </div>
    </div>
  );
}

/**
 * The inline attach-check form under a row (#857). The server runs the check
 * on the case's base and reference and stores it only if it fails on one and
 * passes on the other; its refusal reason is the notice. The stored check is
 * never shown back: the set view does not carry it.
 */
function CheckCaseForm({ row, onClose, onChanged }: { row: EvalSetRowView; onClose: () => void; onChanged: () => void }) {
  const check = useCommand("/api/evals/set/check");
  const [form, setForm] = useState<CaseCheckForm>({ kind: "test", value: "" });
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const built = buildCaseCheck(row.id, form);

  const submit = async (): Promise<void> => {
    setNotice(null);
    if (!built.ok) return;
    const result = await check.send<EvalSetWriteResult>(built.body);
    onChanged();
    setNotice(writeNotice(result, "Not attached", "Attached. Set runs grade this case on its check."));
  };

  return (
    <div className="space-y-3">
      <div className="inline-flex gap-1">
        <Button size="sm" variant={form.kind === "test" ? "secondary" : "ghost"} onClick={() => setForm({ ...form, kind: "test" })}>Test file</Button>
        <Button size="sm" variant={form.kind === "command" ? "secondary" : "ghost"} onClick={() => setForm({ ...form, kind: "command" })}>Command</Button>
      </div>
      <Input
        value={form.value}
        onChange={(event) => setForm({ ...form, value: event.target.value })}
        aria-label={form.kind === "test" ? "Test file" : "Command"}
        placeholder={form.kind === "test" ? "src/feature.test.ts" : "bun test src/feature.test.ts"}
        className="font-mono"
      />
      <Quiet>Accepted only if it fails on the case's base and passes on its reference. Running it takes a few minutes.</Quiet>
      {!built.ok && form.value.trim() !== "" && <p className="text-xs text-status-warn">{built.why}</p>}
      {notice !== null && <AnswerLine className="text-xs">{notice}</AnswerLine>}
      <div className="flex items-center gap-3">
        <DisabledTip why={check.why ?? (built.ok ? undefined : built.why)} disabled={!built.ok || check.disabled || check.pending}>
          <Button size="sm" disabled={!built.ok || check.disabled || check.pending} onClick={() => void submit()}>
            {check.queued ? "Waiting for the machine…" : check.pending ? "Checking…" : "Attach check"}
          </Button>
        </DisabledTip>
        <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        {check.why !== null && <span className="text-xs text-muted-foreground">{check.why}</span>}
      </div>
    </div>
  );
}

/** Retire on a second click: the row's menu arms it, so one stray click retires nothing. */
function RetireConfirm({ row, onChanged, onNotice, onCancel }: { row: EvalSetRowView; onChanged: () => void; onNotice: (notice: React.ReactNode) => void; onCancel: () => void }) {
  const retire = useCommand("/api/evals/set/retire");

  const submit = async (): Promise<void> => {
    onNotice(null);
    const result = await retire.send<EvalSetWriteResult>({ case: row.id });
    onCancel();
    onChanged();
    onNotice(writeNotice(result, "Not retired", "Retired. No run samples it from now on."));
  };

  return (
    <span className="inline-flex items-center gap-1">
      <DisabledTip why={retire.why} disabled={retire.disabled || retire.pending}>
        <Button size="sm" variant="destructive" disabled={retire.disabled || retire.pending} onClick={() => void submit()}>
          {retire.queued ? "Waiting for the machine…" : retire.pending ? "Retiring…" : "Confirm retire"}
        </Button>
      </DisabledTip>
      <Button size="sm" variant="ghost" disabled={retire.pending} onClick={onCancel}>Cancel</Button>
    </span>
  );
}

/** Keep a saturated case (#860): one click, since it only clears the suggestion until more runs flag it again. */
function KeepAction({ row, onChanged, onNotice }: { row: EvalSetRowView; onChanged: () => void; onNotice: (notice: React.ReactNode) => void }) {
  const keep = useCommand("/api/evals/set/keep");
  const runs = row.saturation?.window ?? 0;

  const submit = async (): Promise<void> => {
    onNotice(null);
    const result = await keep.send<EvalSetWriteResult>({ case: row.id });
    onChanged();
    onNotice(writeNotice(result, "Not kept", `Kept. It is flagged again only after ${runs} more set run${runs === 1 ? "" : "s"} that every arm passes.`));
  };

  return (
    <DisabledTip why={keep.why} disabled={keep.disabled || keep.pending}>
      <Button size="sm" variant="ghost" disabled={keep.disabled || keep.pending} onClick={() => void submit()}>
        {keep.queued ? "Waiting for the machine…" : keep.pending ? "Keeping…" : "Keep"}
      </Button>
    </DisabledTip>
  );
}

/**
 * A case's calibration verdicts (#876), only on a row that carries them
 * (details on): a summary-only row has the count alone, and the page never
 * draws a reason the data does not hold.
 */
function CalibrationList({ verdicts }: { verdicts: NonNullable<EvalSetRowView["calibration"]> }) {
  const tf = useTimeFormat();
  return (
    <ul className="mt-1 space-y-1">
      {verdicts.map((verdict, index) => (
        <li key={`${verdict.at}-${index}`}>
          <span className="font-medium">{EVAL_AXIS_LABELS[verdict.axis]}: {calibrationVerdictLabel(verdict)}</span>
          <span className="text-muted-foreground">
            {" "}
            — {verdict.reason} · {verdict.by},{" "}
            <Tip content={tf.stamp(verdict.at)}>
              <span>{tf.date(verdict.at)}</span>
            </Tip>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Calibrate next (#876): the contested cases worth a verdict, in the order the set view gives (uncalibrated first). */
function CalibrateNextSection({ suggestions }: { suggestions: EvalCalibrationSuggestionView[] }) {
  return (
    <Card className="gap-2 py-4 shadow-none">
      <CardHeader className="px-5"><CardTitle className="text-sm">Calibrate next</CardTitle></CardHeader>
      <CardContent className="px-5">
        <ul className="space-y-1 text-sm">
          {suggestions.map((suggestion) => (
            <li key={suggestion.id}>
              <span className="font-medium">{suggestion.title}</span>
              <span className="text-xs text-muted-foreground">
                {" · "}{suggestion.contested.map((item) => `${EVAL_AXIS_LABELS[item.axis]} (${item.arms.join(" vs ")})`).join("; ")}
                {" · "}<span className="font-mono">{suggestion.run}</span>
                {" · "}{calibrationCountLabel(suggestion.calibrations) ?? "no verdict yet"}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function CaseRow({ row, details, onChanged }: { row: EvalSetRowView; details: boolean; onChanged: () => void }) {
  const tf = useTimeFormat();
  // One inline form at a time under the row: the edit form or the attach-check form.
  const [open, setOpen] = useState<"edit" | "check" | null>(null);
  const toggle = (form: "edit" | "check") => setOpen(open === form ? null : form);
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const [retiring, setRetiring] = useState(false);
  const retired = row.status === "retired";
  const saturation = saturationNote(row);
  const columns = details ? 7 : 6;
  const verdicts = calibrationCountLabel(row.calibrations);
  return (
    <>
      <TableRow className={cn(retired && "text-muted-foreground")}>
        <TableCell className="max-w-80 whitespace-normal">
          <div className="font-medium">{row.title}</div>
          <div className="font-mono text-xs text-muted-foreground">{caseLabel(row)}</div>
        </TableCell>
        <TableCell>
          <div className="flex flex-wrap gap-1">
            {row.tags.map((tag) => <Badge key={tag} variant="outline" className="text-[10px]">{tag}</Badge>)}
          </div>
        </TableCell>
        <TableCell className="text-xs">{row.graders.join(", ")}</TableCell>
        <TableCell className="font-mono text-xs">{lastRunLabel(row, tf.date)}</TableCell>
        <TableCell>
          <div className="flex flex-wrap gap-1">
            <Badge variant={retired ? "secondary" : "outline"} className={cn("text-[10px]", row.status === "saturated" && "text-status-warn")}>{row.status}</Badge>
            {saturation !== null && row.status !== "saturated" && (
              <Badge variant="outline" className="text-[10px] text-status-warn" title={saturation}>saturated</Badge>
            )}
          </div>
          {saturation !== null && <p className="mt-1 max-w-60 whitespace-normal text-xs text-status-warn">{saturation}</p>}
          {verdicts !== null && <p className="mt-1 text-xs text-muted-foreground">{verdicts}</p>}
        </TableCell>
        {details && (
          <TableCell className="max-w-80 whitespace-normal text-xs">
            {row.reason !== undefined && row.reason !== "" && <p>{row.reason}</p>}
            {row.notes !== undefined && row.notes !== "" && <p className="text-muted-foreground">{row.notes}</p>}
            {(row.calibration ?? []).length > 0 && <CalibrationList verdicts={row.calibration!} />}
          </TableCell>
        )}
        <TableCell className="text-right">
          {retiring ? (
            <RetireConfirm row={row} onChanged={onChanged} onNotice={setNotice} onCancel={() => setRetiring(false)} />
          ) : (
            <span className="inline-flex items-center gap-1">
              {saturation !== null && <KeepAction row={row} onChanged={onChanged} onNotice={setNotice} />}
              <Button size="sm" variant="ghost" onClick={() => toggle("edit")}>{open === "edit" ? "Close" : "Edit"}</Button>
              {!retired && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon-sm" variant="ghost" title="More actions" aria-label={`More actions for ${row.title}`}>
                      <Ellipsis className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuItem onSelect={() => toggle("check")}>{open === "check" ? "Close check" : "Attach check…"}</DropdownMenuItem>
                    <DropdownMenuItem className="text-destructive" onSelect={() => setRetiring(true)}>Retire…</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          )}
          {notice !== null && <AnswerLine className="mt-1 text-xs">{notice}</AnswerLine>}
        </TableCell>
      </TableRow>
      {open === "edit" && (
        <TableRow>
          <TableCell colSpan={columns} className="whitespace-normal">
            <EditCaseForm row={row} details={details} onClose={() => setOpen(null)} onChanged={onChanged} />
          </TableCell>
        </TableRow>
      )}
      {open === "check" && !retired && (
        <TableRow>
          <TableCell colSpan={columns} className="whitespace-normal">
            <CheckCaseForm row={row} onClose={() => setOpen(null)} onChanged={onChanged} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/**
 * One improver suggestion for the set (#878). Confirm sends the set's own add,
 * check or retire, so a check still has to fail on the base and pass on the
 * reference, and a refusal reads as the CLI's reason. Nothing reaches the set
 * before that click. A row without a suggestion (a summary-only project) has
 * nothing to send, so it has no Confirm.
 */
function SuggestedRow({ row, onChanged }: { row: EvalProposalRowView; onChanged: () => void }) {
  const confirm = suggestionConfirm(row.suggestion);
  const command = useCommand(confirm?.path ?? "/api/evals/set/add");
  const [notice, setNotice] = useState<React.ReactNode>(null);

  const submit = async (): Promise<void> => {
    if (confirm === null) return;
    setNotice(null);
    const result = await command.send<EvalSetWriteResult>(confirm.body);
    onChanged();
    setNotice(writeNotice(result, confirm.refused, confirm.done));
  };

  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="text-[10px]">{proposalLabel(row)}</Badge>
        <span className="break-all">{suggestionLine(row)}</span>
        {confirm !== null && (
          <DisabledTip why={command.why} disabled={command.disabled || command.pending}>
            <Button size="xs" variant="outline" disabled={command.disabled || command.pending} onClick={() => void submit()}>
              {command.queued ? "Waiting for the machine…" : command.pending ? "Confirming…" : "Confirm"}
            </Button>
          </DisabledTip>
        )}
      </div>
      {confirm === null && <Quiet>This project does not relay eval details, so its content is not here to confirm; add it with the form above.</Quiet>}
      {notice !== null && <AnswerLine>{notice}</AnswerLine>}
    </li>
  );
}

/** The improver's suggestions for the set (#878), waiting on an operator: shown only when there is one. */
function SuggestedSection({ proposals, onChanged }: { proposals: EvalProposalRowView[]; onChanged: () => void }) {
  const suggested = proposals.filter((row) => isTestSetProposal(row.kind) && row.status === "suggested");
  if (suggested.length === 0) return null;
  return (
    <section className="space-y-2 text-xs">
      <h3 className="font-medium">Suggested by the improver</h3>
      <ul className="space-y-2">
        {suggested.map((row) => <SuggestedRow key={row.id} row={row} onChanged={onChanged} />)}
      </ul>
    </section>
  );
}

const STEP_MARK: Record<SetupStep["state"], { Icon: typeof Circle; className: string }> = {
  done: { Icon: CircleCheck, className: "text-status-good" },
  partial: { Icon: CircleDashed, className: "" },
  todo: { Icon: Circle, className: "text-muted-foreground" },
};

const StepIcon = ({ state }: { state: SetupStep["state"] }) => {
  const { Icon } = STEP_MARK[state];
  return <Icon aria-hidden="true" className="size-3.5" />;
};

/** Where a project remembers its set was ready once: a checklist that came back over a stale floor would only nag. */
const readyKey = (project: string | null): string => `ralph.evals.setReady.${project ?? "_"}`;

function loadReady(project: string | null): boolean {
  try {
    return localStorage.getItem(readyKey(project)) === "1";
  } catch {
    // Storage blocked: the checklist shows whenever the set is not ready.
    return false;
  }
}

function saveReady(project: string | null): void {
  try {
    localStorage.setItem(readyKey(project), "1");
  } catch {
    // Storage blocked: the checklist just comes back on the next unready read.
  }
}

/**
 * Get this set ready: the order a new set becomes useful in (cases, checks,
 * the noise floor, a first run), each step with the button that does it.
 * Gone once every step is done (`setupChecklist` is then null), and for good
 * after that or after Hide: a stale floor or a retired case later should not
 * bring a beginner's checklist back to an established set.
 */
function SetupChecklist({ steps, onAdd, onMeasure, onHide }: { steps: SetupStep[]; onAdd: () => void; onMeasure: () => void; onHide: () => void }) {
  return (
    <Card className="gap-2 py-4 shadow-none">
      <CardHeader className="flex flex-row items-center justify-between px-5">
        <CardTitle className="text-sm">Get this set ready</CardTitle>
        <Button size="xs" variant="ghost" onClick={onHide}>Hide</Button>
      </CardHeader>
      <CardContent className="px-5">
        <ol className="space-y-1.5 text-sm">
          {steps.map((step, index) => (
            <li key={step.key} className={cn("flex flex-wrap items-center gap-2", STEP_MARK[step.state].className)}>
              <StepIcon state={step.state} />
              <span>{index + 1}. {step.label}</span>
              {step.detail !== null && <span className="text-xs text-muted-foreground">({step.detail})</span>}
              {step.key === "cases" && step.state !== "done" && <Button size="xs" variant="outline" onClick={onAdd}>Add case</Button>}
              {step.key === "checks" && step.state !== "done" && <span className="text-xs text-muted-foreground">Attach check… in a row's ⋯ menu</span>}
              {step.key === "noise" && step.state !== "done" && <Button size="xs" variant="outline" onClick={onMeasure}>Measure</Button>}
              {step.key === "run" && step.state !== "done" && <span className="text-xs text-muted-foreground">New run on Runs, Source Test set</span>}
              <span className="sr-only">{step.state}</span>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

/** The case table's headings bar the details column, shared with its placeholder. */
const CASE_COLUMNS = ["Case", "Tags", "Graders", "Last run", "Status"] as const;

/**
 * The Test set screen: the cases first, under a toolbar that holds the noise
 * floor's state and the two forms (each in a side sheet), everything waiting
 * on the operator gathered in Needs attention, and a setup checklist while
 * the set is new.
 */
export function EvalSetScreen({ onOpenRun }: { onOpenRun: (id: string) => void }) {
  const tf = useTimeFormat();
  const { read, refresh } = useEvalSet();
  const { read: evalsRead, refresh: refreshEvals } = useEvals();
  const { read: proposalsRead, refresh: refreshProposals } = useEvalProposals();
  const [sheet, setSheet] = useState<"add" | "noise" | null>(null);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const project = screenProject();
  const [ready, setReady] = useState(() => loadReady(project));
  const hideChecklist = (): void => { saveReady(project); setReady(true); };
  const screen = evalsScreen(read, (set) => set.cases.length);
  // `null` while the first read is out too: the header's buttons and the
  // table's headings draw at once, placeholders hold the version, the noise
  // floor and the rows. The buttons stay off until then: both sheets' forms
  // are keyed on the read, so one opened early would reset under the typing.
  const { view } = screen;
  const loading = screen.show === "loading";
  // The runs tell a first A/B from a noise-floor measurement; null until they are read.
  const runs = evalsRead.state === "loading" ? null : evalsRead.data?.runs ?? null;
  // A set that reaches ready is remembered, so the checklist stays gone (see SetupChecklist).
  useEffect(() => {
    if (!ready && view !== null && view.problem === null && setupChecklist(view, runs) === null) {
      saveReady(project);
      setReady(true);
    }
  }, [ready, view, runs, project]);
  // The arm count and panel come from the evals view; before it is in, the card opens on 3 and the default panel.
  const evals = evalsRead.state === "loading" ? null : evalsRead.data;
  const proposals = proposalsRead.state === "loading" ? [] : proposalsRead.data?.proposals ?? [];
  const saturatedCount = (view?.cases ?? []).filter((row) => saturationNote(row) !== null).length;
  const attention = attentionCount(view, proposals);
  const steps = ready || view === null || view.problem !== null ? null : setupChecklist(view, runs);
  const noiseState = view?.noiseFloor?.state ?? "missing";
  // A set with a problem has no version, count or noise floor anybody read.
  const answered = screen.show === "empty" || screen.show === "rows" ? screen.view : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {loading && (
          <>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-6 w-36 rounded-md" />
          </>
        )}
        {answered !== null && (
          <p className="text-sm">
            <span className="font-medium">{setVersionLabel(answered)}</span>
            <span className="text-muted-foreground"> · {answered.cases.length} case{answered.cases.length === 1 ? "" : "s"}</span>
          </p>
        )}
        {answered !== null && (
          <Tip content={noiseStatusLabel(answered.noiseFloor, false, tf.date)}>
            <button
              type="button"
              className={cn("rounded-md border px-2 py-0.5 text-xs hover:bg-muted", noiseState === "fresh" ? "text-muted-foreground" : "text-status-warn")}
              onClick={() => setSheet("noise")}
            >
              Noise floor: {noiseState === "fresh" ? "fresh" : noiseState === "stale" ? "stale" : "not measured"}
            </button>
          </Tip>
        )}
        <span className="flex-1" />
        {(loading || view !== null) && <Button size="sm" variant="outline" disabled={loading} onClick={() => setSheet("noise")}>Measure noise floor</Button>}
        <Button size="sm" disabled={loading} onClick={() => setSheet("add")}><Plus /> Add case</Button>
      </div>
      {screen.stale && <ReadNote read={read} />}
      {screen.show === "problem" && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>The project's test set could not be read</AlertTitle>
          <AlertDescription><p className="font-mono text-xs break-all">{screen.problem}</p></AlertDescription>
        </Alert>
      )}
      {screen.show === "failed" && <Quiet>{screen.message}</Quiet>}
      {steps !== null && <SetupChecklist steps={steps} onAdd={() => setSheet("add")} onMeasure={() => setSheet("noise")} onHide={hideChecklist} />}
      {attention > 0 && (
        <Collapsible open={attentionOpen} onOpenChange={setAttentionOpen} className="rounded-md border border-status-warn/40 px-4 py-2">
          <CollapsibleTrigger className="group flex w-full items-center gap-1.5 text-left text-sm">
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />
            <span className="font-medium">Needs attention ({attention})</span>
            <span className="text-xs text-muted-foreground">
              {[
                proposals.filter((row) => isTestSetProposal(row.kind) && row.status === "suggested").length > 0 && "improver suggestions",
                (view?.calibrationSuggestions ?? []).length > 0 && "cases to calibrate",
                saturatedCount > 0 && `${saturatedCount} saturated`,
              ].filter(Boolean).join(" · ")}
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 pt-3">
            <SuggestedSection proposals={proposals} onChanged={() => { refresh(); refreshProposals(); }} />
            {(view?.calibrationSuggestions ?? []).length > 0 && <CalibrateNextSection suggestions={view!.calibrationSuggestions} />}
            {saturatedCount > 0 && (
              <p className="text-xs text-status-warn">{saturatedCount} saturated case{saturatedCount === 1 ? "" : "s"} suggested for retirement: Keep or Retire it in its row below.</p>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
      {loading && <SkeletonTable columns={CASE_COLUMNS} rows={5} className="rounded-none border-0" />}
      {screen.show === "empty" && (
        <Quiet>No case in the set yet. Add case takes merged PRs; Suggestions lists the ones the loops struggled with.</Quiet>
      )}
      {screen.show === "rows" && (
        <Table>
          <TableHeader>
            <TableRow>
              {CASE_COLUMNS.map((column) => <TableHead key={column}>{column}</TableHead>)}
              {screen.view.details && <TableHead>Reason · notes</TableHead>}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {screen.view.cases.map((row) => <CaseRow key={row.id} row={row} details={screen.view.details} onChanged={refresh} />)}
          </TableBody>
        </Table>
      )}
      <Sheet open={sheet !== null} onOpenChange={(open) => { if (!open) setSheet(null); }}>
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
          <SheetHeader className="border-b pr-12">
            <SheetTitle>{sheet === "noise" ? "Noise floor" : "Add a case"}</SheetTitle>
            <SheetDescription>
              {sheet === "noise"
                ? "How far identical arms drift apart: the gap a run must beat to count."
                : "One ticket's merged PRs, committed to the set with why they belong."}
            </SheetDescription>
          </SheetHeader>
          <div className="p-4">
            {sheet === "noise" && view !== null && (
              <NoiseFloorSection
                key={evals === null ? "empty" : "read"}
                view={view}
                evals={evals}
                onStarted={refreshEvals}
                onOpenRun={(id) => { setSheet(null); onOpenRun(id); }}
              />
            )}
            {sheet === "add" && <AddCaseCard key={view === null ? "empty" : "read"} view={view} onChanged={refresh} />}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
