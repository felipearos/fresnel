/**
 * A project's Worktrees on a phone (#1042): the registrations to clean up
 * first, the folder new worktrees go in, a row per setup step, and every
 * worktree behind a closed fold. Every row opens the one sheet of the page.
 * What a row says is decided in `settings-model.ts` and
 * `worktrees-phone-model.ts`; what both widths share is in
 * `worktrees-shared.tsx`.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, CircleCheck, Loader2, Package, Plus, RotateCcw, Trash2, TriangleAlert } from "lucide-react";

import type { ProjectSettingsView, SettingsSuggestionsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { Answer } from "./agent-setup";
import { AnswerLine, CommandNotice } from "./command";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { CommandField, NameField, OfferRows } from "./draft-sheet-parts";
import { Fold } from "./fold";
import { HelpTip } from "./help-tip";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import { fieldSheet, RowGroup, RowsLoading, SettingRow } from "./setting-row";
import { gatesFormList, SETUP_DEFAULT_SECONDS, SETUP_MAX_SECONDS, settingsDraftFromView, stepRowState, type FieldProblem, type RowState, type SettingsDraft, type SetupForm } from "./settings-form-model";
import { worktreesInOrder, worktreesLine, worktreeTitle, worktreeUse, type SettingsModel, type SettingsRow } from "./settings-model";
import { FieldError } from "./settings-save-parts";
import { copyConflicts, setupPresets, type SetupPreset } from "./settings-suggestions-model";
import { TONE_TEXT } from "./shell-parts";
import { toast } from "./toast";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useDraftRowIds } from "./use-draft-row-ids";
import { cleanUpConfirmLabel } from "./worktree-cleanup-model";
import { addStepDetail, blankStep, cleanUpRow, movedStep, setupTimeLine, stepLimit, stepMark } from "./worktrees-phone-model";
import {
  CLEAN_UP_HELP,
  CLEAN_UP_PLACE,
  FOLDER_HELP,
  FolderOfRepository,
  FolderVerdict,
  INSTALL_HELP,
  LocalMarker,
  STEPS_HELP,
  WorktreeList,
  type CleanUp,
  type WorktreesFolderSetting,
} from "./worktrees-shared";

type Step = SetupForm["steps"][number];

/** The records of the page's one sheet. */
const CLEAN_UP = "clean-up";
const FOLDER = "folder";
const ADD = "add";
const stepRecord = (id: string): string => `step:${id}`;
const worktreeRecord = (path: string): string => `worktree:${path}`;

/** How many worktrees show before "Show all". */
const FIRST_WORKTREES = 8;

const FOOT_BUTTON = "min-h-11 w-full";
const NONE: readonly Step[] = [];

export interface WorktreesPhoneProps {
  /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Held by the page, whose save bar makes way for it. */
  sheet: DetailSheetControl;
  project: string;
  repo?: string;
  /** Null while the settings are not read yet. */
  view: ProjectSettingsView | null;
  model: SettingsModel | null;
  draft: SettingsDraft | null;
  change: (update: (draft: SettingsDraft) => SettingsDraft) => void;
  problems: FieldProblem[];
  readOnly: boolean;
  suggestions: SettingsSuggestionsView | null;
  folder: WorktreesFolderSetting;
  cleanUp: CleanUp;
}

export function WorktreesPhone({ phone, sheet, repo, view, model, draft, change, problems, readOnly, suggestions, folder, cleanUp }: WorktreesPhoneProps) {
  const ready = view !== null && model !== null;
  const stepsReady = view !== null && view.config !== null && draft !== null;
  // The same list until the settings are read again: the ids are kept by it.
  const seed = useMemo(() => (view === null ? NONE : settingsDraftFromView(view).setup.steps), [view]);
  const drafted: readonly Step[] = stepsReady ? draft.setup.steps : NONE;
  // Of the draft, locked or not: a lock comes and goes with the bridge, and an open sheet must find its step after it.
  const { ids: draftIds, idsOf } = useDraftRowIds(stepsReady ? drafted : null);
  // Locked, the rows and their sheets both say what the loops read.
  const steps: readonly Step[] = stepsReady && readOnly ? seed : drafted;
  const ids = readOnly ? idsOf(seed) : draftIds;
  const presets = stepsReady && !readOnly ? setupPresets(suggestions, steps, gatesFormList(draft.gates.refuseFiles)) : [];
  const warnings = stepsReady && !readOnly ? copyConflicts(draft) : [];

  const setSteps = (update: (steps: Step[]) => Step[]) => change((current) => ({ ...current, setup: { ...current.setup, steps: update(current.setup.steps) } }));
  const edit = (at: number, part: Partial<Step>) => setSteps((all) => all.map((step, index) => (index === at ? { ...step, ...part } : step)));

  /** The sheet as it is when an answer comes, which may be on another record by then. */
  const now = useRef(sheet);
  useEffect(() => {
    now.current = sheet;
  });

  const saveFolder = async (next: string | null) => {
    const notice = await folder.commit(next);
    if (notice === null) return;
    if (now.current.isOpen && now.current.record === FOLDER) now.current.close();
    toast({ tone: "success", title: notice.text, key: "worktrees-folder" });
  };

  /** The id of the step to take off once its sheet is gone, or it would say that its step left the list. */
  const removing = useRef<string | null>(null);
  const remove = () => {
    const at = removing.current === null ? -1 : draftIds.indexOf(removing.current);
    removing.current = null;
    if (at === -1) return;
    setSteps((all) => all.filter((_, index) => index !== at));
    // Its row had the focus and goes with it.
    document.querySelector<HTMLElement>("[data-step-add] button")?.focus({ preventScroll: true });
  };

  const stepAt = (index: number, step: Step = steps[index]!) => {
    const of = (list: readonly FieldProblem[], part: "name" | "command" | "timeoutSeconds"): string[] =>
      readOnly ? [] : list.filter(({ field }) => field.kind === "step" && field.index === index && field.part === part).map(({ text }) => text);
    const wrong = { name: of(problems, "name"), command: of(problems, "command"), limit: of(problems, "timeoutSeconds") };
    const conflicts = of(warnings, "command");
    // Locked, a saved step is drawn as saved: only one of the draft alone is not.
    const row: RowState = readOnly && step === seed[index] ? "same" : stepRowState(step, [...seed]);
    const problem = wrong.name.length + wrong.command.length + wrong.limit.length > 0;
    return { step, wrong, conflicts, problem, mark: stepMark({ row, problem, warning: conflicts.length > 0 }) };
  };

  /** What the open record holds now: null once it is gone, undefined while the settings are read. */
  const find = (record: string): { sheet: () => SheetRecord } | null | undefined => {
    if (!ready) return undefined;
    if (record === CLEAN_UP) return cleanUpDrawn(cleanUp) ? { sheet: () => cleanUpSheet(cleanUp) } : null;
    if (record === FOLDER) return repo === undefined ? { sheet: () => folderSheet(view, folder, saveFolder, sheet) } : null;
    const worktree = model.rows?.find(({ path }) => worktreeRecord(path) === record);
    if (worktree !== undefined) return { sheet: () => worktreeSheet(worktree) };
    if (!stepsReady) return view.config === null ? null : undefined;
    if (record === ADD) return { sheet: addSheet };
    const saved = ids.findIndex((id) => stepRecord(id) === record);
    // Locked with the sheet of a step that only the draft has: it stays, to read.
    const index = saved === -1 && readOnly ? draftIds.findIndex((id) => stepRecord(id) === record) : saved;
    if (index === -1) return null;
    const at = stepAt(index, saved === -1 ? drafted[index] : steps[index]);
    return {
      sheet: () => ({
        title: at.step.name.trim() === "" ? "New step" : at.step.name,
        body: (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-3 text-sm">
              {at.mark !== null && <StatusMark status={at.mark} />}
              {saved !== -1 && (
                <span role="status" className="text-xs text-muted-foreground">
                  Step {index + 1} of {steps.length}
                </span>
              )}
            </div>
            {readOnly ? <StepFacts step={at.step} /> : <StepFields {...at} onChange={(part) => edit(index, part)} />}
            {!readOnly && (
              <>
                {steps.length > 1 && (
                  <div className="flex gap-2">
                    {([-1, 1] as const).map((by) => (
                      <Button
                        key={by}
                        type="button"
                        variant="outline"
                        className="h-11 flex-1 aria-disabled:opacity-50"
                        // Not `disabled`: the button at the end of the list keeps the focus it was pressed with.
                        aria-disabled={steps[index + by] === undefined}
                        onClick={() => setSteps((all) => movedStep(all, index, by))}
                      >
                        {by === -1 ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />}
                        {by === -1 ? "Move up" : "Move down"}
                      </Button>
                    ))}
                  </div>
                )}
                <div className="border-t pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    className={cn("h-11", TONE_TEXT.bad)}
                    onClick={() => {
                      removing.current = ids[index] ?? null;
                      sheet.close();
                    }}
                  >
                    <Trash2 aria-hidden />
                    Remove step
                  </Button>
                </div>
              </>
            )}
          </div>
        ),
        foot: !readOnly && (
          <Button type="button" className={FOOT_BUTTON} onClick={() => sheet.close()}>
            Done
          </Button>
        ),
      }),
    };
  };

  const addSheet = (): SheetRecord => ({
    title: "Add step",
    // Open when the lock came: what it added would show in no row.
    body: readOnly ? (
      <p className="text-sm text-muted-foreground">Read only for now: a step cannot be added.</p>
    ) : (
      <OfferRows
        heading="Found in the main checkout"
        empty={suggestions === null ? "The main checkout is not read yet." : "Nothing in the main checkout suggests another step."}
        offers={presets.map(({ id, label, step }: SetupPreset) => ({ key: id, title: label, command: step.command, label: `Add step ${step.name}`, name: step.name }))}
        onAdd={(index) => setSteps((all) => [...all, presets[index]!.step])}
      />
    ),
    foot: !readOnly && (
      <Button
        type="button"
        variant="outline"
        className={FOOT_BUTTON}
        onClick={() => {
          const blank = blankStep();
          const id = idsOf([...steps, blank]).at(-1)!;
          setSteps((all) => [...all, blank]);
          sheet.open(stepRecord(id));
        }}
      >
        <Plus aria-hidden />
        Custom step
      </Button>
    ),
  });

  const time = stepsReady ? setupTimeLine({ steps: [...steps] }) : null;
  const refused = folder.save.kind === "refused";
  return (
    <>
      {phone && !ready && (
        <div className="-mx-4 border-y">
          <RowsLoading count={7} />
        </div>
      )}
      {phone && ready && (
        <div className="space-y-4">
          <CleanUpRow cleanUp={cleanUp} sheet={sheet} />
          {repo === undefined ? (
            <div className="-mx-4 border-y">
              <SettingRow
                label="Agent worktrees folder"
                value={folder.typed ? folder.text || "Empty" : `${view.worktreesDir}${view.worktreesDefault ? " (default)" : ""}`}
                mono
                edited={folder.typed}
                problem={refused || (folder.typed && folder.problems.length > 0)}
                {...sheet.row(FOLDER)}
              />
            </div>
          ) : (
            <FolderOfRepository repo={repo} dir={view.worktreesDir} />
          )}
          {stepsReady && (
            // Marked as the config draft's, for the save bar's way to a problem: a step's row, or else the time they share.
            <div data-draft-rows data-draft-fields>
              <RowGroup title="Setup steps" aside={<HelpTip label="About setup steps">{STEPS_HELP}</HelpTip>}>
                {steps.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">No setup steps: a new worktree is used as git worktree add leaves it.</p>}
                <ol aria-label="Setup steps" className="divide-y empty:hidden">
                  {steps.map((step, index) => {
                    const { mark, problem } = stepAt(index);
                    return (
                      <li key={ids[index]} data-setting-problem={problem || undefined}>
                        <RecordRow
                          className="min-h-14 px-4"
                          strong
                          leading={<span className="w-4 text-xs text-muted-foreground tabular-nums">{index + 1}</span>}
                          title={
                            <>
                              {step.name.trim() === "" ? "Unnamed step" : step.name}
                              {step.installsDependencies && (
                                <>
                                  {" "}
                                  <Package aria-hidden className="mb-0.5 inline size-3.5 text-muted-foreground" />
                                  <span className="sr-only">(dependency install)</span>
                                </>
                              )}
                            </>
                          }
                          facts={[step.command.trim() === "" ? "No command" : <span className="align-top font-mono">{step.command}</span>]}
                          value={
                            <span className="flex h-5 items-center gap-1.5">
                              {problem && <span className="sr-only">Has a problem: </span>}
                              {mark !== null && <StatusMark status={mark} />} {stepLimit(step)}
                              <ChevronRight aria-hidden className="size-4" />
                            </span>
                          }
                          {...sheet.row(stepRecord(ids[index]!))}
                        />
                      </li>
                    );
                  })}
                </ol>
                {!readOnly && (
                  <div data-step-add>
                    <RecordRow
                      className="min-h-12 px-4"
                      leading={<Plus aria-hidden className="size-4 text-muted-foreground" />}
                      title="Add step"
                      facts={[addStepDetail(presets.length)]}
                      {...sheet.row(ADD)}
                    />
                  </div>
                )}
              </RowGroup>
              {time !== null && steps.length > 0 && (
                <p data-step-time data-field-error={!readOnly && time.over ? "" : undefined} className={cn("pt-2 text-xs outline-none", time.over ? TONE_TEXT.bad : "text-muted-foreground")}>
                  {time.text}
                </p>
              )}
            </div>
          )}
          <WorktreesFold model={model} sheet={sheet} />
        </div>
      )}
      <DetailSheet sheet={sheet} find={find} onClosed={remove}>
        {(found) => found.sheet()}
      </DetailSheet>
    </>
  );
}

/** Whether there is something to clean up, or an answer to read. */
const cleanUpDrawn = ({ candidates, busy, failure, outcome }: CleanUp): boolean => candidates.length > 0 || busy || failure !== null || outcome !== null;

/** The registrations whose folder is gone; after a clean-up that leaves none, what it did, until the page is left. */
function CleanUpRow({ cleanUp, sheet }: { cleanUp: CleanUp; sheet: DetailSheetControl }) {
  if (!cleanUpDrawn(cleanUp)) return null;
  const { candidates, busy, outcome } = cleanUp;
  const count = candidates.length;
  const { title, detail } = count > 0 ? cleanUpRow(count) : { title: busy ? "Cleaning up…" : (outcome?.notice.title ?? "The clean-up request failed"), detail: null };
  const good = count === 0 && outcome?.notice.tone === "good";
  const Icon = good ? CircleCheck : TriangleAlert;
  return (
    <section id={CLEAN_UP_PLACE} aria-label="Clean up worktrees" className="-mx-4 border-y outline-none">
      <RecordRow
        className={cn("min-h-14 px-4", !good && "bg-status-warn/5")}
        strong
        leading={<Icon aria-hidden className={cn("size-4", good ? TONE_TEXT.good : TONE_TEXT.warn)} />}
        title={title}
        facts={[detail]}
        value={<ChevronRight aria-hidden className="mt-0.5 size-4" />}
        {...sheet.row(CLEAN_UP)}
      />
    </section>
  );
}

function cleanUpSheet(cleanUp: CleanUp): SheetRecord {
  const { candidates, busy, failure, outcome, disabled } = cleanUp;
  const count = candidates.length;
  return {
    title: count > 0 ? cleanUpRow(count).title : "Clean up worktrees",
    body: (
      <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
        {failure !== null && <Answer notice={failure} />}
        {outcome !== null && (
          <div className="space-y-3">
            <Answer notice={outcome.notice} />
            {outcome.pruned.length > 0 && <WorktreeList title="Pruned:" entries={outcome.pruned} />}
            {outcome.skipped.length > 0 && <WorktreeList title="Skipped:" entries={outcome.skipped} />}
          </div>
        )}
        {count > 0 && (
          <>
            <WorktreeList title="Gone, and still registered:" entries={candidates} />
            <p className="text-xs leading-relaxed text-muted-foreground">{CLEAN_UP_HELP}</p>
          </>
        )}
        <LocalMarker route="/api/settings/worktrees/cleanup">Clean up is local only</LocalMarker>
      </div>
    ),
    foot: !disabled && (count > 0 || busy) && <CleanUpFoot count={count} busy={busy} run={cleanUp.run} />,
  };
}

function CleanUpFoot({ count, busy, run }: { count: number; busy: boolean; run: () => Promise<void> }) {
  const [armed, setArmed] = useState(false);
  const question = useId();
  if (!armed || busy) {
    return (
      <Button type="button" variant="outline" className={cn(FOOT_BUTTON, TONE_TEXT.bad)} disabled={busy} onClick={() => setArmed(true)}>
        {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Trash2 aria-hidden />}
        {busy ? "Cleaning up…" : "Clean up"}
      </Button>
    );
  }
  return (
    <>
      <p id={question} className="w-full text-xs">
        Remove git's registration of {count === 1 ? "the folder" : `the ${count} folders`} above? Nothing on disk changes.
      </p>
      <Button
        type="button"
        variant="destructive"
        className={FOOT_BUTTON}
        onClick={() => {
          setArmed(false);
          void run();
        }}
      >
        {cleanUpConfirmLabel(count)}
      </Button>
      {/* Last, where the first tap was: a second one by accident then prunes nothing. */}
      <Button type="button" variant="outline" className={FOOT_BUTTON} autoFocus aria-describedby={question} onClick={() => setArmed(false)}>
        Cancel
      </Button>
    </>
  );
}

function folderSheet(view: ProjectSettingsView, folder: WorktreesFolderSetting, save: (next: string | null) => Promise<void>, sheet: DetailSheetControl): SheetRecord {
  const saving = folder.save.kind === "saving";
  const error = folder.save.kind === "refused" ? folder.save.error : null;
  const drawn = fieldSheet(
    {
      id: "settings-worktrees-folder-sheet",
      label: "Agent worktrees folder",
      text: folder.text,
      saved: view.worktreesDir,
      placeholder: view.defaultWorktreesDir,
      mono: true,
      problems: folder.problems,
      onChange: folder.disabled ? null : folder.type,
      save: { canSave: folder.canSave, pending: saving, error: folder.typed ? error : null, run: () => void save(folder.text) },
      help: (
        <div className="space-y-2">
          <div role="status" className="empty:hidden">
            <FolderVerdict folder={folder} inEffect={view.worktreesDir} />
          </div>
          <p>{FOLDER_HELP}</p>
          <LocalMarker route="/api/settings/worktrees">Changed on the machine</LocalMarker>
        </div>
      ),
    },
    sheet,
  );
  if (folder.disabled || (view.worktreesDefault && !folder.typed)) return drawn;
  return {
    ...drawn,
    body: (
      <div className="space-y-4">
        {drawn.body}
        {folder.typed && (
          <div className="space-y-2 border-t pt-3">
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              In effect now: <span className="font-mono">{view.worktreesDir}</span>
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={saving}
              onClick={() => {
                // Typing takes a refusal of the last save away too.
                folder.type(view.worktreesDir);
                folder.cancel();
              }}
            >
              Keep this folder
            </Button>
          </div>
        )}
        {!view.worktreesDefault && (
          <div className="space-y-2 border-t pt-3">
            {/* Apart from the field: it saves at once. */}
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              The default is <span className="font-mono">{view.defaultWorktreesDir}</span>
            </p>
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={() => void save(null)}>
              <RotateCcw aria-hidden />
              Reset to default
            </Button>
            {/* A refused reset has nothing typed over it. */}
            {!folder.typed && error !== null && (
              <AnswerLine className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.bad)} answer={error}>
                Not saved: <CommandNotice error={error} />
              </AnswerLine>
            )}
          </div>
        )}
      </div>
    ),
  };
}

function StepFacts({ step }: { step: Step }) {
  return (
    <DetailFields
      fields={[
        { label: "Command", value: <span className="font-mono">{step.command}</span> },
        { label: "Time limit", value: stepLimit(step) },
        { label: "Dependency install", value: step.installsDependencies ? "Yes" : "No" },
      ]}
    />
  );
}

function StepFields({
  step,
  wrong,
  conflicts,
  onChange,
}: {
  step: Step;
  wrong: { name: string[]; command: string[]; limit: string[] };
  conflicts: string[];
  onChange: (part: Partial<Step>) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-4">
      {/* A custom step was asked for a moment ago, to be typed in. */}
      <NameField id={`${id}-name`} value={step.name} problems={wrong.name} autoFocus={step.name === "" && step.command === ""} onChange={(name) => onChange({ name })} />
      {/* A warning, never a refusal: read off the command's text, which can spell a copy many ways. */}
      <CommandField id={`${id}-command`} value={step.command} problems={wrong.command} warnings={conflicts} help="$RALPH_MAIN_CHECKOUT names the main checkout, to copy an env file from it, say." onChange={(command) => onChange({ command })} />
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-limit`}>Time limit in seconds</Label>
        <Input
          id={`${id}-limit`}
          className="h-11"
          inputMode="numeric"
          autoComplete="off"
          value={step.timeoutSeconds}
          placeholder={String(SETUP_DEFAULT_SECONDS)}
          aria-invalid={wrong.limit.length > 0}
          aria-describedby={wrong.limit.length > 0 ? `${id}-limit-error ${id}-limit-help` : `${id}-limit-help`}
          onChange={(event) => onChange({ timeoutSeconds: event.target.value })}
        />
        <FieldError id={`${id}-limit-error`} problems={wrong.limit} />
        <p id={`${id}-limit-help`} className="text-xs leading-relaxed text-muted-foreground">
          Empty means {SETUP_DEFAULT_SECONDS} s. All the steps together may take {SETUP_MAX_SECONDS} s.
        </p>
      </div>
      <div>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <Checkbox aria-describedby={`${id}-install-help`} checked={step.installsDependencies} onCheckedChange={(checked) => onChange({ installsDependencies: checked === true })} />
          Dependency install
        </label>
        <p id={`${id}-install-help`} className="text-xs leading-relaxed text-muted-foreground">
          {INSTALL_HELP}
        </p>
      </div>
    </div>
  );
}

function WorktreesFold({ model, sheet }: { model: SettingsModel; sheet: DetailSheetControl }) {
  const { rows } = model;
  return (
    // Nothing remembers it, so it is closed each time the page opens.
    <Fold
      memory={null}
      title="Worktrees on this machine"
      level={3}
      className="-mx-4 border-y [&_button]:px-4"
      startsOpen={rows === null}
      tone={rows === null ? "warn" : undefined}
      summary={rows === null ? "They could not be listed" : worktreesLine(rows)}
    >
      {rows === null ? (
        <div className="px-4 pb-3 text-sm">
          <p className={cn("font-medium", TONE_TEXT.warn)}>The worktrees could not be listed</p>
          <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{model.worktreesProblem}</p>
        </div>
      ) : (
        <RecordList
          groups={[{ items: worktreesInOrder(rows) }]}
          itemKey={({ path }) => path}
          first={FIRST_WORKTREES}
          render={(row) => (
            <RecordRow
              strong
              title={worktreeTitle(row)}
              facts={[<span className="align-top font-mono">{row.branch}</span>, <span className={TONE_TEXT[row.tone]}>{worktreeUse(row)}</span>]}
              firstGives
              value={<ChevronRight aria-hidden className="mt-0.5 size-4" />}
              {...sheet.row(worktreeRecord(row.path))}
            />
          )}
        />
      )}
    </Fold>
  );
}

function worktreeSheet(row: SettingsRow): SheetRecord {
  return {
    title: worktreeTitle(row),
    body: (
      <DetailFields
        fields={[
          { label: "Path", value: <span className="font-mono">{row.path}</span> },
          { label: "Branch", value: <span className="font-mono">{row.branch}</span> },
          { label: "Loop", value: row.loop ?? "None" },
          { label: "Use", value: <span className={TONE_TEXT[row.tone]}>{worktreeUse(row)}</span> },
          { label: "Note", value: row.detail ?? "None" },
        ]}
      />
    ),
  };
}
