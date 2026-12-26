/**
 * The Test set on a phone (#1056): what it needs from the operator, then its
 * cases, a row each. One sheet holds a case, an improver's suggestion and the
 * two forms, so a sheet never opens on a sheet. `evals-set.tsx` holds the
 * reads and draws the desktop's table; the words are in `evals-model.ts`.
 */
import { Plus } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { EvalProposalRowView, EvalSetRowView, EvalSetView, EvalSetWriteResult, EvalsView, EvalStartResult } from "../contracts";
import { isRemote } from "./api";
import { ActionBar } from "./bottom-bar";
import { AnswerLine, CommandNotice } from "./command";
import { DetailFields, DetailSheet, type SheetRecord, type SheetView } from "./detail-sheet";
import { PhoneRows, useListSheet } from "./evals-list-parts";
import {
  buildCaseAdd,
  buildCaseCheck,
  buildCaseEdit,
  calibrationAxes,
  calibrationCountLabel,
  calibrationVerdictLabel,
  caseEditForm,
  caseLabel,
  caseMark,
  defaultCaseRepo,
  defaultNoiseFloorArms,
  estimate,
  EVAL_AXIS_LABELS,
  lastRunLabel,
  noiseFloorForm,
  noiseFloorPlan,
  noiseStatusLabel,
  proposalTitle,
  saturationNote,
  setCaseFacts,
  setNeeds,
  setShortVersion,
  setupSummary,
  suggestedForSet,
  suggestionConfirm,
  suggestionLine,
  suggestionWhy,
  type CaseAddForm,
  type CaseCheckForm,
  type CaseEditForm,
  type SetupStep,
} from "./evals-model";
import { CASE_ADD_INTRO, CaseAddFields, CaseCheckInputs, CaseEditInputs, NOISE_FLOOR_ABOUT, NoiseArmsField, keepWords, RETIRE_WORDS, StepIcon, STEP_MARK, writeNotice } from "./evals-set-parts";
import { Fold, useFold } from "./fold";
import { Quiet } from "./label";
import { SkeletonFields } from "./loading";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import { screenProject } from "./screen-project";
import { SummaryStrip } from "./summary-strip";
import { useEvalSetCase, useTimeFormat } from "./use-reads";
import { useRunSends, type HeldSend } from "./use-run-sends";

/** How many cases show before "Show all", and how many of a list that waits. */
const FIRST_CASES = 8;
const FIRST_WAITING = 3;

/** The sheet's records: the two forms, and a case or a suggestion under a prefix, since their ids could be the same. */
const ADD = "form:add";
const NOISE = "form:noise";
const caseRecord = (id: string): string => `case:${id}`;
const suggestionRecord = (id: string): string => `suggested:${id}`;

const EDIT = "edit";
const CHECK = "check";
/** How an answer is drawn in a foot. */
const SAID = "text-xs [overflow-wrap:anywhere]";
const NO_CHECK: CaseCheckForm = { kind: "test", value: "" };

type Shown = { kind: "add" } | { kind: "noise"; view: EvalSetView } | { kind: "case"; row: EvalSetRowView } | { kind: "suggested"; row: EvalProposalRowView };
type Write = EvalSetWriteResult;
type Writes = ReturnType<typeof useRunSends<Write>>;

/** What an edit is judged against: the case as it was when the typing began, or as it was last saved. */
interface EditBase { id: string; tags: string[]; notes?: string }
interface EditDraft { form: CaseEditForm; base: EditBase; notesKnown: boolean }

const refused = <T extends { ok: boolean }>(answer: NonNullable<HeldSend<T>["answer"]>): boolean => !answer.ok || answer.value?.ok === false;

const without = <V,>(all: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> => new Map([...all].filter(([other]) => other !== key));

export function SetPhone({ phone, loading, view, answered, rows, proposals, evals, steps, onHide, onChanged, onOpenRun }: {
  /** The page is a phone's; the sheet is there at any width, so a phone turned on its side keeps it, and what was typed. */
  phone: boolean;
  /** The first read is out. */
  loading: boolean;
  /** Null until a read answered. */
  view: EvalSetView | null;
  /** The set, when it was read without a problem. */
  answered: EvalSetView | null;
  /** The cases for an open sheet; undefined while no answered read says which there are. */
  rows: readonly EvalSetRowView[] | undefined;
  /** Undefined while they are unread. */
  proposals: readonly EvalProposalRowView[] | undefined;
  evals: EvalsView | null;
  /** Null once the set is ready, or the checklist was hidden. */
  steps: SetupStep[] | null;
  onHide: () => void;
  onChanged: () => void;
  onOpenRun: (id: string) => void;
}) {
  const tf = useTimeFormat();
  const project = screenProject();
  const { sheet, onClosed, settled, stays, answer } = useListSheet("evals-set", onChanged);
  const adds = useRunSends<Write>("/api/evals/set/add");
  const checks = useRunSends<Write>("/api/evals/set/check");
  const retires = useRunSends<Write>("/api/evals/set/retire");
  const keeps = useRunSends<Write>("/api/evals/set/keep");
  const edits = useRunSends<Write>("/api/evals/set/edit");
  const starts = useRunSends<EvalStartResult>("/api/evals/start");
  const byPath = { "/api/evals/set/add": adds, "/api/evals/set/check": checks, "/api/evals/set/retire": retires } as const;

  /** What was typed is the page's: Back, or a closed sheet, must not lose it. */
  const [addForm, setAddForm] = useState<CaseAddForm | null>(null);
  const [arms, setArms] = useState<number | null>(null);
  const [editDrafts, setEditDrafts] = useState<ReadonlyMap<string, EditDraft>>(new Map());
  const [checkForms, setCheckForms] = useState<ReadonlyMap<string, CaseCheckForm>>(new Map());

  const [saturatedOnly, setSaturatedOnly] = useState(false);
  const suggestedFold = useFold();
  const calibrateFold = useFold();

  const remote = isRemote();
  const editing = sheet.isOpen && sheet.view === EDIT && sheet.record?.startsWith("case:") === true ? sheet.record.slice("case:".length) : null;
  const { read: caseRead, reload: reloadCase } = useEvalSetCase(remote ? null : editing);

  const suggested = proposals === undefined ? undefined : suggestedForSet(proposals);

  const add = async (body: { repo: string; prs: number[] }): Promise<void> => {
    const result = await adds.send(ADD, body);
    if (result === null) return;
    if (refused(result)) return stays(ADD, <AnswerLine>{writeNotice(result, "Not added", "")}</AnswerLine>);
    // The repository stays: the next case is most likely from the same one.
    setAddForm((last) => (last === null ? null : { ...last, prs: "", reason: "", tags: "", notes: "" }));
    settled(ADD, <AnswerLine>{writeNotice(result, "", "Added. It shows in the set below.")}</AnswerLine>);
  };

  const measure = async (count: number): Promise<void> => {
    const plan = noiseFloorPlan(evals, view, count, new Date().toISOString());
    if (!plan.ok) return;
    const result = await starts.send(NOISE, { plan: plan.plan });
    if (result === null) return;
    const line = <AnswerLine>{startWords(result)}</AnswerLine>;
    if (refused(result)) return stays(NOISE, line);
    const id = result.ok && result.value?.ok ? result.value.id : undefined;
    settled(NOISE, line, id === undefined ? undefined : () => onOpenRun(id));
  };

  const confirm = async (row: EvalProposalRowView): Promise<void> => {
    const sends = suggestionConfirm(row.suggestion);
    if (sends === null) return;
    const record = suggestionRecord(row.id);
    const result = await byPath[sends.path].send(record, sends.body);
    if (result === null) return;
    const line = <AnswerLine>{writeNotice(result, sends.refused, sends.done)}</AnswerLine>;
    if (refused(result)) stays(record, line);
    else settled(record, line);
  };

  /** A write on a case that leaves it in the list: its sheet stays, and says what came of it. */
  const onCase = async (sends: Writes, row: EvalSetRowView, body: unknown, words: { refused: string; done: string }): Promise<boolean> => {
    const record = caseRecord(row.id);
    // The foot has one place for an answer, and the last one is no longer the news.
    for (const other of [keeps, retires]) if (other !== sends) other.forget(record);
    const result = await sends.send(record, body);
    if (result === null) return false;
    stays(record, <AnswerLine>{`${row.title}: `}{writeNotice(result, words.refused, words.done)}</AnswerLine>);
    // A queued remote write answers null: nothing says yet that it was stored.
    return result.ok && result.value?.ok === true;
  };

  const editView = (row: EvalSetRowView): SheetView => {
    const title = "Edit case";
    const record = caseRecord(row.id);
    const draft = editDrafts.get(row.id);
    if (draft === undefined && !remote && caseRead.state === "loading") return { title, form: true, body: <SkeletonFields count={2} /> };
    if (draft === undefined && !remote && caseRead.state === "error") {
      return { title, form: true, body: <p className="text-sm text-status-warn [overflow-wrap:anywhere]">The case's notes could not be read: {caseRead.message}</p> };
    }
    const fresh: EditBase = !remote && caseRead.state === "ready"
      ? { id: row.id, tags: caseRead.data.tags, notes: caseRead.data.notes }
      : { id: row.id, tags: row.tags, ...(view?.details === true && row.notes !== undefined ? { notes: row.notes } : {}) };
    const base = draft?.base ?? fresh;
    const notesKnown = draft?.notesKnown ?? base.notes !== undefined;
    const form = draft?.form ?? caseEditForm(base);
    const built = buildCaseEdit(base, form, notesKnown);
    const said = edits.of(record).answer;
    // A draft outlives its sheet, so the case may have been edited elsewhere. Not after a send: the read is then behind this page's own save.
    const overtaken = draft !== undefined && built.ok && said === null && edits.of(record).state === "idle" && (remote || caseRead.state === "ready")
      && buildCaseEdit(fresh, caseEditForm(base), base.notes !== undefined && fresh.notes !== undefined).ok;
    const save = async (): Promise<void> => {
      if (!built.ok) return;
      const { tags, notes } = built.body;
      if (!(await onCase(edits, row, built.body, { refused: "Not saved", done: "Saved." }))) return;
      // The next edit is judged against what was saved.
      setEditDrafts((last) => new Map(last).set(row.id, {
        form,
        base: { ...base, ...(tags === undefined ? {} : { tags }), ...(notes === undefined ? {} : { notes }) },
        notesKnown: notesKnown || notes !== undefined,
      }));
      if (!remote) reloadCase();
    };
    return {
      title,
      form: true,
      body: (
        <FormFields busy={edits.of(record).state !== "idle"}>
          <CaseEditInputs
            form={form}
            notesKnown={notesKnown}
            onChange={(next) => {
              edits.forget(record);
              setEditDrafts((last) => new Map(last).set(row.id, { form: next, base, notesKnown }));
            }}
          />
        </FormFields>
      ),
      foot: (
        <FormFoot sends={edits} id={record} said={said !== null && <AnswerLine answer={said} className={SAID}>{writeNotice(said, "Not saved", "Saved.")}</AnswerLine>} label="Save" pending="Saving…" ready={built.ok} blocker={overtaken ? "The case was changed since you began. Save puts what is here in its place." : said === null && !built.ok ? "Nothing changed" : null} quiet={!overtaken} onSend={() => void save()} />
      ),
    };
  };

  const checkView = (row: EvalSetRowView): SheetView => {
    const record = caseRecord(row.id);
    const form = checkForms.get(row.id) ?? NO_CHECK;
    const built = buildCaseCheck(row.id, form);
    const said = checks.of(record).answer;
    const words = { refused: "Not attached", done: "Attached. Set runs grade this case on its check." };
    return {
      title: "Attach check",
      form: true,
      body: (
        <FormFields busy={checks.of(record).state !== "idle"}>
          <CaseCheckInputs
            phone
            form={form}
            onChange={(next) => {
              checks.forget(record);
              setCheckForms((last) => new Map(last).set(row.id, next));
            }}
          />
        </FormFields>
      ),
      foot: (
        <FormFoot sends={checks} id={record} said={said !== null && <AnswerLine answer={said} className={SAID}>{writeNotice(said, words.refused, words.done)}</AnswerLine>} label="Attach check" pending="Checking…" ready={built.ok} blocker={built.ok || form.value.trim() === "" ? null : built.why} onSend={() => built.ok && void onCase(checks, row, built.body, words)} />
      ),
    };
  };

  const addView = (): SheetRecord => {
    const form = addForm ?? { repo: defaultCaseRepo(view), prs: "", reason: "", tags: "", notes: "" };
    const built = buildCaseAdd(form);
    const said = adds.of(ADD).answer;
    const started = form.prs.trim() !== "" || form.reason.trim() !== "";
    return {
      title: "Add a case",
      form: true,
      body: (
        <FormFields busy={adds.of(ADD).state !== "idle"}>
          <p className="text-xs text-muted-foreground">{CASE_ADD_INTRO}</p>
          <CaseAddFields form={form} onChange={setAddForm} />
        </FormFields>
      ),
      foot: <FormFoot sends={adds} id={ADD} said={said !== null && <AnswerLine answer={said} className={SAID}>{writeNotice(said, "Not added", "Added.")}</AnswerLine>} label="Add" pending="Adding…" ready={built.ok} blocker={!built.ok && started ? built.why : null} onSend={() => built.ok && void add(built.body)} />,
    };
  };

  const noiseView = (set: EvalSetView): SheetRecord => {
    const count = arms ?? defaultNoiseFloorArms(evals);
    // When it was measured only matters at the send; the plan built here judges whether it would go.
    const built = noiseFloorPlan(evals, set, count, new Date(0).toISOString());
    const said = starts.of(NOISE).answer;
    return {
      title: "Noise floor",
      form: true,
      body: (
        <FormFields busy={starts.of(NOISE).state !== "idle"}>
          <p className={cn("text-sm [overflow-wrap:anywhere]", set.noiseFloor?.state !== "fresh" && "text-status-warn")}>{noiseStatusLabel(set.noiseFloor, false, tf.date)}</p>
          <p className="text-xs text-muted-foreground">{NOISE_FLOOR_ABOUT}</p>
          <NoiseArmsField arms={count} onChange={setArms} />
          <p className="text-xs text-muted-foreground">{estimate(noiseFloorForm(evals, count), evals?.history ?? null, set.cases).text}</p>
        </FormFields>
      ),
      foot: <FormFoot sends={starts} id={NOISE} said={said !== null && <AnswerLine answer={said} className={SAID}>{startWords(said)}</AnswerLine>} label="Measure noise floor" pending="Starting…" ready={built.ok} blocker={built.ok ? null : built.why} onSend={() => void measure(count)} />,
    };
  };

  const draw = (shown: Shown): SheetRecord => {
    if (shown.kind === "add") return addView();
    if (shown.kind === "noise") return noiseView(shown.view);
    if (shown.kind === "suggested") {
      const { row } = shown;
      const sends = suggestionConfirm(row.suggestion);
      const said = sends === null ? null : byPath[sends.path].of(suggestionRecord(row.id)).answer;
      return {
        title: proposalTitle(row),
        body: <SuggestionBody row={row} />,
        foot: sends === null
          ? <p className="text-xs text-muted-foreground">Its details are not on this page, so there is nothing to confirm here. Add it with Add case.</p>
          : <FormFoot sends={byPath[sends.path]} id={suggestionRecord(row.id)} said={said !== null && <AnswerLine answer={said} className={SAID}>{writeNotice(said, sends.refused, sends.done)}</AnswerLine>} label="Confirm" pending="Confirming…" ready blocker={null} onSend={() => void confirm(row)} />,
      };
    }
    const { row } = shown;
    const retired = row.status === "retired";
    return {
      title: row.title,
      body: <CaseBody row={row} />,
      foot: (
        <CaseFoot
          key={row.id}
          row={row}
          keeps={keeps}
          retires={retires}
          onKeep={() => void onCase(keeps, row, { case: row.id }, keepWords(row))}
          onRetire={() => void onCase(retires, row, { case: row.id }, RETIRE_WORDS)}
          onEdit={() => sheet.show(EDIT)}
          onCheck={() => sheet.show(CHECK)}
        />
      ),
      views: { [EDIT]: editView(row), ...(retired ? {} : { [CHECK]: checkView(row) }) },
    };
  };

  const find = (record: string): Shown | null | undefined => {
    if (record === ADD) return { kind: "add" };
    if (record === NOISE) return view === null ? undefined : { kind: "noise", view };
    if (record.startsWith("case:")) {
      const row = rows?.find((entry) => caseRecord(entry.id) === record);
      return row !== undefined ? { kind: "case", row } : rows === undefined ? undefined : null;
    }
    const row = suggested?.find((entry) => suggestionRecord(entry.id) === record);
    return row !== undefined ? { kind: "suggested", row } : suggested === undefined ? undefined : null;
  };

  const needs = answered === null ? null : setNeeds(answered, proposals ?? []);
  const cases = answered?.cases ?? [];
  const listed = saturatedOnly ? cases.filter((row) => saturationNote(row) !== null) : cases;
  const addRow = sheet.row(ADD);
  const openNoise = sheet.row(NOISE).onOpen;
  return (
    <>
      {phone && answered !== null && (
        <p className="text-sm text-muted-foreground">
          {answered.cases.length} case{answered.cases.length === 1 ? "" : "s"}, {answered.version === null ? "none committed yet" : `set ${setShortVersion(answered.version)}`}
        </p>
      )}
      {answer}
      {phone && needs !== null && (
        <SummaryStrip
          label="What the test set needs"
          counters={[
            { id: "suggested", count: needs.suggested, label: "suggested", tone: "warn", onJump: () => suggestedFold.reveal() },
            { id: "calibrate", count: needs.calibrate, label: "to calibrate", tone: "warn", onJump: () => calibrateFold.reveal() },
            { id: "saturated", count: needs.saturated, label: "saturated", tone: "warn", filter: true },
            // Counted as one so it always shows: it is also the way to measure.
            { id: "noise", count: 1, label: "Noise floor", value: needs.noise.value, tone: needs.noise.warn ? "warn" : "neutral", onJump: openNoise },
          ]}
          chosen={saturatedOnly ? "saturated" : null}
          onChoose={(id) => setSaturatedOnly(id === "saturated")}
        />
      )}
      {phone && (
        <PhoneRows>
          <div className="divide-y border-y empty:hidden">
            {answered !== null && suggested !== undefined && suggested.length > 0 && (
              <Fold fold={suggestedFold} level={3} memory={`${project}-evals-set-suggested`} title="Suggested by the improver" count={suggested.length} startsOpen>
                <RecordList
                  groups={[{ items: suggested }]}
                  first={FIRST_WAITING}
                  itemKey={(row) => row.id}
                  render={(row) => <RecordRow className="px-4" title={proposalTitle(row)} facts={[suggestionWhy(row)]} factLines={2} {...sheet.row(suggestionRecord(row.id))} />}
                />
              </Fold>
            )}
            {answered !== null && answered.calibrationSuggestions.length > 0 && (
              <Fold fold={calibrateFold} level={3} memory={`${project}-evals-set-calibrate`} title="Calibrate next" count={answered.calibrationSuggestions.length} startsOpen>
                <RecordList
                  groups={[{ items: answered.calibrationSuggestions }]}
                  first={FIRST_WAITING}
                  itemKey={(row) => row.id}
                  render={(row) => (
                    <RecordRow className="px-4" title={row.title} facts={[calibrationAxes(row), calibrationCountLabel(row.calibrations) ?? "no verdict yet"]} factLines={2} onOpen={() => onOpenRun(row.run)} />
                  )}
                />
              </Fold>
            )}
            {steps !== null && <SetupFold steps={steps} memory={`${project}-evals-set-setup`} onAdd={addRow.onOpen} onMeasure={openNoise} onHide={onHide} />}
          </div>
          {cases.length > 0 && (
            <RecordList
              key={saturatedOnly ? "saturated" : "all"}
              groups={[{ heading: saturatedOnly ? `Saturated ${listed.length}` : `Cases ${listed.length}`, items: listed }]}
              first={FIRST_CASES}
              itemKey={(row) => row.id}
              render={(row) => {
                const mark = caseMark(row);
                return <RecordRow className="px-4" title={row.title} value={mark !== null && <StatusMark status={mark} />} facts={setCaseFacts(row, tf.day)} {...sheet.row(caseRecord(row.id))} />;
              }}
            />
          )}
          {saturatedOnly && listed.length === 0 && <div className="px-4 py-3"><Quiet>No case is saturated now. Tap saturated again for all of them.</Quiet></div>}
        </PhoneRows>
      )}
      {phone && (
        <ActionBar label="Add to the test set">
          {/* Off until the first read: the form's repository comes from it. */}
          <Button type="button" className="h-11 flex-1" aria-haspopup="dialog" data-record={addRow.record} disabled={loading} onClick={addRow.onOpen}>
            <Plus aria-hidden /> Add case
          </Button>
        </ActionBar>
      )}
      <DetailSheet
        sheet={sheet}
        find={find}
        onClosed={() => {
          const { record } = sheet;
          if (record !== null) {
            for (const sends of [adds, checks, retires, keeps, edits, starts]) sends.forget(record);
            // An edit with nothing left to save starts over from the case; one half typed stays.
            const id = record.startsWith("case:") ? record.slice("case:".length) : null;
            const draft = id === null ? undefined : editDrafts.get(id);
            if (id !== null && draft !== undefined && !buildCaseEdit(draft.base, draft.form, draft.notesKnown).ok) setEditDrafts((last) => without(last, id));
          }
          onClosed();
        }}
      >
        {draw}
      </DetailSheet>
    </>
  );
}

function startWords(result: NonNullable<HeldSend<EvalStartResult>["answer"]>): ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  if (result.value !== null && !result.value.ok) return <span>Not started: {result.value.why}</span>;
  return <span className="text-status-good">Started{result.value === null ? "" : ` (${result.value.id})`}. It shows under Runs as its trials run.</span>;
}

/** What is on its way is what will be written: a change made now would be lost with the form. */
const FormFields = ({ busy, children }: { busy: boolean; children: ReactNode }) => (
  <fieldset disabled={busy} className="min-w-0 space-y-4">{children}</fieldset>
);

/** A form's one button under the thumb, with why it is off and what came of the last send. */
function FormFoot<T>({ sends, id, said, label, pending, ready, blocker, quiet = false, onSend }: {
  sends: ReturnType<typeof useRunSends<T>>;
  id: string;
  /** The answer of the last send, as its own `AnswerLine`. */
  said: ReactNode;
  label: string;
  pending: string;
  ready: boolean;
  blocker: string | null;
  /** The blocker is no mistake to put right. */
  quiet?: boolean;
  onSend: () => void;
}) {
  const { state } = sends.of(id);
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {said}
      {blocker !== null && <p className={cn("text-xs [overflow-wrap:anywhere]", quiet ? "text-muted-foreground" : "text-status-warn")}>{blocker}</p>}
      <Button type="button" className="h-11 w-full" disabled={!ready || sends.disabled || state !== "idle"} onClick={onSend}>
        {state === "queued" ? "Waiting for the machine…" : state === "pending" ? pending : label}
      </Button>
      {sends.why !== null && <p className="text-xs text-muted-foreground">{sends.why}</p>}
    </div>
  );
}

/** Every field of the desktop's row. The reason, the notes and the verdicts are there only for a project that relays them. */
function CaseBody({ row }: { row: EvalSetRowView }) {
  const tf = useTimeFormat();
  const saturation = saturationNote(row);
  const mark = caseMark(row);
  const verdicts = calibrationCountLabel(row.calibrations);
  const written = row.calibration ?? [];
  return (
    <div className="space-y-3">
      <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{caseLabel(row)}</p>
      <DetailFields
        fields={[
          { label: "Graders", value: row.graders.join(", ") || "None" },
          {
            label: "Status",
            value: (
              <>
                {mark === null ? "Active" : <StatusMark status={mark} />}
                {saturation !== null && <span className="block text-status-warn">{saturation}</span>}
              </>
            ),
          },
          ...(row.tags.length === 0 ? [] : [{ label: "Tags", value: <span className="flex flex-wrap gap-1 pt-0.5">{row.tags.map((tag) => <Badge key={tag} variant="outline" className="max-w-full whitespace-normal">{tag}</Badge>)}</span> }]),
          { label: "Last run", value: lastRunLabel(row, tf.date) },
          ...(row.reason ? [{ label: "Reason", value: row.reason }] : []),
          ...(row.notes ? [{ label: "Notes", value: row.notes }] : []),
          ...(verdicts === null && written.length === 0 ? [] : [{
            label: "Verdicts",
            value: written.length === 0 ? verdicts : written.map((verdict, index) => (
              <span key={`${verdict.at}-${index}`} className="block py-1">
                <span className="block font-medium">{EVAL_AXIS_LABELS[verdict.axis]}: {calibrationVerdictLabel(verdict)}</span>
                <span className="block">{verdict.reason}</span>
                <span className="block text-xs text-muted-foreground">{verdict.by}, {tf.stamp(verdict.at)}</span>
              </span>
            )),
          }]),
        ]}
      />
    </div>
  );
}

/** Keep, Edit and Attach check under the thumb; Retire apart from them, and it asks. */
function CaseFoot({ row, keeps, retires, onKeep, onRetire, onEdit, onCheck }: { row: EvalSetRowView; keeps: Writes; retires: Writes; onKeep: () => void; onRetire: () => void; onEdit: () => void; onCheck: () => void }) {
  const [asked, setAsking] = useState(false);
  const retireButton = useRef<HTMLButtonElement>(null);
  const record = caseRecord(row.id);
  const keep = keeps.of(record);
  const retire = retires.of(record);
  const retired = row.status === "retired";
  // Retired from elsewhere meanwhile: the question is gone, and must not hold Edit back.
  const asking = asked && !retired;
  const retiring = retire.state !== "idle";
  const busy = keep.state !== "idle" || retiring;
  const why = retires.why ?? keeps.why;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {keep.answer !== null && <AnswerLine answer={keep.answer} className={SAID}>{writeNotice(keep.answer, "Not kept", keepWords(row).done)}</AnswerLine>}
      {retire.answer !== null && <AnswerLine answer={retire.answer} className={SAID}>{writeNotice(retire.answer, RETIRE_WORDS.refused, RETIRE_WORDS.done)}</AnswerLine>}
      {!retired && (asking || retiring ? (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="destructive"
            className="h-11 flex-1"
            disabled={retires.disabled || busy}
            onClick={() => {
              setAsking(false);
              onRetire();
            }}
          >
            {retire.state === "queued" ? "Waiting for the machine…" : retiring ? "Retiring…" : "Confirm retire"}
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
              retireButton.current?.focus();
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button ref={retireButton} type="button" variant="ghost" className="-mx-2 h-11 self-start px-2 text-status-bad" disabled={retires.disabled || busy} onClick={() => setAsking(true)}>
          Retire
        </Button>
      ))}
      <div className={cn("flex flex-wrap gap-2", !retired && "border-t pt-3")}>
        {saturationNote(row) !== null && (
          <Button type="button" className="h-11 w-full" disabled={keeps.disabled || busy || asking} onClick={onKeep}>
            {keep.state === "queued" ? "Waiting for the machine…" : keep.state === "pending" ? "Keeping…" : "Keep"}
          </Button>
        )}
        <Button type="button" variant="outline" className="h-11 flex-1" disabled={busy || asking} onClick={onEdit}>Edit</Button>
        {!retired && <Button type="button" variant="outline" className="h-11 flex-1" disabled={busy || asking} onClick={onCheck}>Attach check</Button>}
      </div>
      {why !== null && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  );
}

function SuggestionBody({ row }: { row: EvalProposalRowView }) {
  const tf = useTimeFormat();
  return (
    <DetailFields
      fields={[
        { label: "What Confirm does", value: suggestionLine(row) },
        ...(row.rationale ? [{ label: "Why the improver proposed it", value: row.rationale }] : []),
        { label: "From", value: `${row.run}, ${tf.stamp(row.createdAt)}` },
      ]}
    />
  );
}

/** The setup checklist, closed to a line; open by itself only while the set has too few cases to mean much. */
function SetupFold({ steps, memory, onAdd, onMeasure, onHide }: { steps: SetupStep[]; memory: string; onAdd: () => void; onMeasure: () => void; onHide: () => void }) {
  const { line, few } = setupSummary(steps);
  // A memory for each: a fold never closes by itself, and this one should once there are enough cases.
  return (
    <Fold level={3} memory={few ? `${memory}-few` : memory} title="Get this set ready" summary={line} startsOpen={few}>
      <div className="space-y-1 px-4 pb-3">
        <ol className="space-y-1 text-sm">
          {steps.map((step, index) => (
            <li key={step.key} className={cn("space-y-1 py-1", STEP_MARK[step.state].className)}>
              <span className="flex items-start gap-2">
                <span className="flex h-5 items-center"><StepIcon state={step.state} /></span>
                <span className="min-w-0 flex-1">
                  {index + 1}. {step.label}
                  {step.detail !== null && <span className="text-xs text-muted-foreground"> ({step.detail})</span>}
                  <span className="sr-only"> {step.state}</span>
                </span>
              </span>
              {step.state !== "done" && step.key === "cases" && <Button type="button" variant="outline" className="ml-6 h-11" onClick={onAdd}>Add case</Button>}
              {step.state !== "done" && step.key === "checks" && <span className="ml-6 block text-xs text-muted-foreground">Attach check is in a case's sheet</span>}
              {step.state !== "done" && step.key === "noise" && <Button type="button" variant="outline" className="ml-6 h-11" onClick={onMeasure}>Measure</Button>}
              {step.state !== "done" && step.key === "run" && <span className="ml-6 block text-xs text-muted-foreground">New run on Runs, Source Test set</span>}
            </li>
          ))}
        </ol>
        <Button type="button" variant="ghost" className="-mx-2 h-11 px-2 text-muted-foreground" onClick={onHide}>Hide</Button>
      </div>
    </Fold>
  );
}
