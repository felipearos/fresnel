/**
 * A project's Gates on a phone (#1041): how the last run went in one line, a
 * row per gate in run order, and the two lists the config keeps beside them.
 * Every row opens the one sheet of the page. What a row and the run line say
 * is decided in `gates-phone-model.ts` and `gate-run-model.ts`.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Lock, Play, Plus, Square, Trash2 } from "lucide-react";

import type { ProjectSettingsView, SettingsSuggestionsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ChipInput } from "./chip-input";
import { AnswerLine, CommandNotice } from "./command";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { gateLists, listChanged, ListOffers, type GateList } from "./gate-lists";
import { gateRunLine, gateRunResult, type GateRunResult } from "./gate-run-model";
import { addGateDetail, commandText, gateIds, gateMark, listValue } from "./gates-phone-model";
import { RecordRow, StatusMark } from "./record-row";
import { RowsLoading, SettingRow } from "./setting-row";
import { gateRowState, gateVar, kebabName, settingsDraftFromView, type FieldProblem, type RowState, type SettingsDraft } from "./settings-form-model";
import { FieldError } from "./settings-save-parts";
import { gateOffers } from "./settings-suggestions-model";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useGateCommands, type GateRun } from "./use-gate-run";
import { useTimeFormat } from "./use-reads";

type Gate = SettingsDraft["gates"]["gates"][number];
type GateCommands = ReturnType<typeof useGateCommands>;

/** The records of the page's one sheet; a list's is its key. */
const ADD = "add";
const gateRecord = (id: string): string => `gate:${id}`;

const NONE: readonly Gate[] = [];

interface GatesPhoneProps {
  /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Held by the page, whose save bar makes way for it. */
  sheet: DetailSheetControl;
  repo?: string;
  /** Null while the settings are not read yet. */
  view: ProjectSettingsView | null;
  draft: SettingsDraft | null;
  change: (update: (draft: SettingsDraft) => SettingsDraft) => void;
  problems: readonly FieldProblem[];
  readOnly: boolean;
  gateRun: GateRun;
  suggestions: SettingsSuggestionsView | null;
}

/** The ids of the draft's gates, kept from one draft to the next. */
function useGateIds(gates: readonly Gate[] | null): { ids: string[]; idsOf: (next: readonly Gate[]) => string[] } {
  const [last, setLast] = useState<{ gates: readonly Gate[]; ids: string[] } | null>(null);
  let held = last;
  // Not while the draft is still being read: an empty list would lose the ids.
  if (gates !== null && gates !== last?.gates) {
    held = { gates, ids: gateIds(last, gates) };
    setLast(held);
  }
  return { ids: held?.ids ?? [], idsOf: (next) => gateIds(held, next) };
}

export function GatesPhone({ phone, sheet, repo, view, draft, change, problems, readOnly, gateRun, suggestions }: GatesPhoneProps) {
  const tf = useTimeFormat();
  const commands = useGateCommands(gateRun, repo);
  const { run } = gateRun;
  const broken = view !== null && view.config === null;
  const ready = view !== null && draft !== null && !broken;
  // The same list until the settings are read again: the ids are kept by it.
  const seed = useMemo(() => (view === null ? NONE : settingsDraftFromView(view).gates.gates), [view]);
  const drafted: readonly Gate[] = ready ? draft.gates.gates : NONE;
  // Of the draft, locked or not: a lock comes and goes with the bridge, and an open sheet must find its gate after it.
  const { ids: draftIds, idsOf } = useGateIds(ready ? drafted : null);
  // Locked, the rows and their sheets both say what the loops read.
  const gates: readonly Gate[] = ready && readOnly ? seed : drafted;
  const ids = readOnly ? idsOf(seed) : draftIds;
  const offers = ready && !readOnly ? gateOffers(suggestions, gates) : [];
  const lists = ready ? gateLists({ view, draft, change, problems, readOnly, suggestions }) : [];

  const setGates = (update: (gates: Gate[]) => Gate[]) => change((current) => ({ ...current, gates: { ...current.gates, gates: update(current.gates.gates) } }));
  const edit = (at: number, part: Partial<Gate>) => setGates((all) => all.map((gate, index) => (index === at ? { ...gate, ...part } : gate)));

  // A chip is added when its field loses the focus, which Back alone does not take from it.
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (!sheet.isOpen && field instanceof HTMLElement && field.closest("[data-detail-sheet]") !== null) field.blur();
  }, [sheet.isOpen]);

  /** The id of the gate to take off once its sheet is gone, or it would say that its gate left the list. */
  const removing = useRef<string | null>(null);
  const remove = () => {
    const at = removing.current === null ? -1 : ids.indexOf(removing.current);
    removing.current = null;
    if (at === -1) return;
    setGates((all) => all.filter((_, index) => index !== at));
    // Its row had the focus and goes with it.
    document.querySelector<HTMLElement>("[data-gate-add] button")?.focus({ preventScroll: true });
  };

  const gateAt = (index: number, gate: Gate = gates[index]!) => {
    // Locked, a saved gate is drawn as saved: only one of the draft alone is not.
    const row: RowState = readOnly && gate === seed[index] ? "same" : gateRowState(gate, seed);
    const wrong = (part: "name" | "command"): string[] =>
      readOnly ? [] : problems.filter(({ field }) => field.kind === "gate" && field.index === index && field.part === part).map((problem) => problem.text);
    return {
      gate,
      row,
      nameProblems: wrong("name"),
      commandProblems: wrong("command"),
      // A run is of the saved command: a gate that is new or edited has none to show yet.
      result: row === "same" ? gateRunResult(run, gate.name, tf.stamp) : null,
    };
  };
  const markOf = ({ gate, row, nameProblems, commandProblems }: ReturnType<typeof gateAt>) =>
    gateMark({ row, run, gate: gate.name, problem: nameProblems.length + commandProblems.length > 0 });

  /** What the open record holds now: null once it is gone, undefined while the settings are read. */
  const find = (record: string): { sheet: () => SheetRecord } | null | undefined => {
    if (!ready) return broken ? null : undefined;
    if (record === ADD) return { sheet: addSheet };
    const list = lists.find(({ key }) => key === record);
    if (list !== undefined) return { sheet: () => listSheet(list, readOnly, sheet) };
    const saved = ids.findIndex((id) => gateRecord(id) === record);
    // Locked with the sheet of a gate that only the draft has: it stays, to read.
    const index = saved === -1 && readOnly ? draftIds.findIndex((id) => gateRecord(id) === record) : saved;
    if (index === -1) return null;
    const at = gateAt(index, saved === -1 ? drafted[index] : gates[index]);
    const mark = markOf(at);
    return {
      sheet: () => ({
        title: at.gate.name.trim() === "" ? "New gate" : at.gate.name,
        body: (
          <div className="space-y-4">
            {at.row !== "same" && mark !== null && <StatusMark status={mark} />}
            {at.row === "same" && commands.canRun && (
              <GateState
                mark={mark}
                result={at.result}
                // With no run read, the sheet says what the run line says.
                none={run === null ? gateRunLine({ ...gateRun, now: commands.now }).text : "Not in the last run"}
                live={commands.inFlight && run?.gate === at.gate.name}
              />
            )}
            <GateFields
              gate={at.gate}
              nameProblems={at.nameProblems}
              commandProblems={at.commandProblems}
              onChange={readOnly ? null : (part) => edit(index, part)}
            />
            {!readOnly && (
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
                  Remove gate
                </Button>
              </div>
            )}
          </div>
        ),
        foot: commands.canRun && <GateFoot gate={at.gate.name} row={at.row} running={run?.gate ?? null} commands={commands} />,
      }),
    };
  };

  const addSheet = (): SheetRecord => ({
    title: "Add gate",
    body: (
      <FoundGates
        offers={offers}
        waiting={suggestions === null}
        onAdd={(offer) => setGates((all) => [...all, offer])}
      />
    ),
    foot: (
      <>
        {offers.length > 1 && (
          <Button
            type="button"
            className="h-11 flex-1"
            onClick={() => {
              setGates((all) => [...all, ...offers]);
              sheet.close();
            }}
          >
            Add all
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="h-11 flex-1"
          onClick={() => {
            const blank: Gate = { name: "", command: "" };
            const id = idsOf([...gates, blank]).at(-1)!;
            setGates((all) => [...all, blank]);
            sheet.open(gateRecord(id));
          }}
        >
          <Plus aria-hidden />
          Blank gate
        </Button>
      </>
    ),
  });

  return (
    <>
      {phone && broken && <p className="text-sm text-muted-foreground">The config has problems (see General), so there are no gates to show. Fix it on the base branch.</p>}
      {phone && !broken && !ready && (
        <div className="-mx-4 border-y">
          <RowsLoading count={6} />
        </div>
      )}
      {phone && ready && (
        <div className="space-y-3">
          {seed.length > 0 && <RunLine gateRun={gateRun} commands={commands} />}
          {/* Marked as the config draft's, for the save bar's way to a problem. */}
          <div data-draft-rows className="space-y-4">
            {gates.length === 0 && <p className="text-sm text-muted-foreground">No gates yet. A loop with no gates hands work off without checking anything locally.</p>}
            <ul aria-label="Gates" className="-mx-4 divide-y border-y empty:hidden">
              {gates.map((gate, index) => {
                const at = gateAt(index);
                const mark = markOf(at);
                const wrong = at.nameProblems.length + at.commandProblems.length > 0;
                return (
                  <li key={ids[index]} data-setting-problem={wrong || undefined}>
                    <RecordRow
                      className="min-h-14 px-4"
                      strong
                      title={gate.name.trim() === "" ? "Unnamed gate" : gate.name}
                      facts={[gate.command.trim() === "" ? "No command" : <span className="align-top font-mono">{gate.command}</span>]}
                      value={
                        <span className="flex h-5 items-center gap-1.5">
                          {wrong && <span className="sr-only">Has a problem: </span>}
                          {mark !== null && <StatusMark status={mark} />}
                          <ChevronRight aria-hidden className="size-4" />
                        </span>
                      }
                      {...sheet.row(gateRecord(ids[index]!))}
                    />
                  </li>
                );
              })}
              {!readOnly && (
                <li data-gate-add>
                  <RecordRow className="min-h-12 px-4" leading={<Plus aria-hidden className="size-4 text-muted-foreground" />} title="Add gate" facts={[addGateDetail(offers.length)]} {...sheet.row(ADD)} />
                </li>
              )}
            </ul>
            <div className="-mx-4 divide-y border-y">
              {lists.map((list) => (
                <SettingRow
                  key={list.key}
                  label={list.label}
                  value={listValue(readOnly ? list.saved : list.values)}
                  edited={!readOnly && listChanged(list)}
                  problem={!readOnly && list.problems.length > 0}
                  {...sheet.row(list.key)}
                />
              ))}
            </div>
          </div>
        </div>
      )}
      <DetailSheet sheet={sheet} find={find} onClosed={remove}>
        {(found) => found.sheet()}
      </DetailSheet>
    </>
  );
}

const RUN_TONE = { ...TONE_TEXT, quiet: "text-muted-foreground" } as const;

/** How the last run went, and the button that starts or stops one. */
function RunLine({ gateRun, commands }: { gateRun: GateRun; commands: GateCommands }) {
  const { run, known, problem } = gateRun;
  if (!commands.canRun) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock aria-hidden className="size-3" />
        Gates run from the local dashboard only.
      </p>
    );
  }
  const line = gateRunLine({ run, known, problem, now: commands.now });
  return (
    <div data-run-line>
      <div className="flex min-h-11 items-center gap-3">
        <p className={cn("min-w-0 flex-1 text-sm font-medium tabular-nums [overflow-wrap:anywhere]", RUN_TONE[line.tone])}>{line.text}</p>
        {commands.inFlight ? (
          <StopButton commands={commands} />
        ) : (
          <Button type="button" variant="outline" className="h-11 shrink-0" disabled={commands.offered.disabled} onClick={() => void commands.start({ all: true })}>
            <Play aria-hidden />
            Run all
          </Button>
        )}
      </div>
      <Refused commands={commands} />
      {problem !== null && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{problem}</p>}
    </div>
  );
}

function StopButton({ commands, className }: { commands: GateCommands; className?: string }) {
  return (
    <Button type="button" variant="outline" className={cn("h-11 shrink-0", className)} disabled={commands.stopping} onClick={() => void commands.stop()}>
      <Square aria-hidden />
      Stop
    </Button>
  );
}

function Refused({ commands: { refusal } }: { commands: GateCommands }) {
  if (refusal === null) return null;
  return (
    <AnswerLine className={cn("w-full text-xs [overflow-wrap:anywhere]", TONE_TEXT.bad)} answer={refusal.error}>
      {refusal.of === "start" ? "Not started: " : "Not stopped: "}
      <CommandNotice error={refusal.error} />
    </AnswerLine>
  );
}

/** The foot of a gate's sheet: the run of its saved command, or why it cannot be run yet. */
function GateFoot({ gate, row, running, commands }: { gate: string; row: RowState; running: string | null; commands: GateCommands }) {
  if (row !== "same") return <p className="text-xs text-muted-foreground">Runs once the change is proposed and merged.</p>;
  const { inFlight, offered } = commands;
  return (
    <>
      {commands.refusal?.gate === gate && <Refused commands={commands} />}
      {inFlight && running === gate ? (
        <StopButton commands={commands} className="w-full" />
      ) : (
        <>
          {inFlight && <p className="w-full text-xs text-muted-foreground">Waits for {running}, which is running.</p>}
          <Button type="button" className="min-h-11 w-full" disabled={offered.disabled} onClick={() => void commands.start({ gate })}>
            <Play aria-hidden />
            Run
          </Button>
        </>
      )}
    </>
  );
}

/** `none`: what to say without a result. */
function GateState({ mark, result, none, live }: { mark: ReturnType<typeof gateMark>; result: GateRunResult | null; none: string; live: boolean }) {
  if (result === null) return <p className="text-sm text-muted-foreground">{none}</p>;
  const facts = [result.exit, result.duration, result.started === null ? null : `started ${result.started}`].filter((fact) => fact !== null);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        {mark !== null && <StatusMark status={mark} />}
        <span className="text-xs text-muted-foreground">{facts.join(" · ")}</span>
      </div>
      {result.error !== null && <p className={cn("text-xs whitespace-pre-wrap [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{result.error}</p>}
      {result.output !== "" && <GateOutput output={result.output} truncated={result.truncated} failed={result.failed} live={live} />}
    </div>
  );
}

/** What the gate printed, open by itself when it failed, and at its end: that is where a command says why. */
function GateOutput({ output, truncated, failed, live }: { output: string; truncated: boolean; failed: boolean; live: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  /** Until the operator scrolls up to read, new lines keep the end in sight. */
  const atEnd = useRef(true);
  const toEnd = () => {
    if (box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  };
  useLayoutEffect(() => {
    if (atEnd.current) toEnd();
  }, [output]);
  return (
    <details
      open={failed}
      className="text-xs"
      onToggle={(event) => {
        if (!event.currentTarget.open) return;
        atEnd.current = true;
        toEnd();
      }}
    >
      <summary className="min-h-11 cursor-pointer py-3 text-muted-foreground">
        Output{live ? " so far" : ""}
        {truncated ? " (earlier lines cut)" : ""}
      </summary>
      <pre
        ref={box}
        data-gate-output
        // A box that scrolls has to be reached by the keyboard too.
        tabIndex={0}
        aria-label="Output"
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          // A closed one has no height, and says nothing about where it was read.
          if (clientHeight > 0) atEnd.current = scrollHeight - scrollTop - clientHeight < 8;
        }}
        className="max-h-[42dvh] overflow-x-hidden overflow-y-auto rounded-md border bg-muted/40 p-2 font-mono text-xs leading-4 whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {output}
      </pre>
    </details>
  );
}

function GateFields({
  gate,
  nameProblems,
  commandProblems,
  onChange,
}: {
  gate: Gate;
  nameProblems: string[];
  commandProblems: string[];
  /** Null where editing is locked. */
  onChange: ((part: Partial<Gate>) => void) | null;
}) {
  const id = useId();
  if (onChange === null) {
    return (
      <div>
        <p className="text-xs text-muted-foreground">Command</p>
        <p className="font-mono text-sm [overflow-wrap:anywhere]">{gate.command}</p>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          className="h-11 font-mono"
          // A blank gate was asked for a moment ago, to be typed in.
          autoFocus={gate.name === "" && gate.command === ""}
          autoComplete="off"
          autoCapitalize="none"
          value={gate.name}
          placeholder="name"
          aria-invalid={nameProblems.length > 0}
          aria-describedby={nameProblems.length > 0 ? `${id}-name-error` : undefined}
          onChange={(event) => onChange({ name: kebabName(event.target.value) })}
        />
        {gate.name !== "" && <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">${gateVar(gate.name)}</p>}
        <FieldError id={`${id}-name-error`} problems={nameProblems} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-command`}>Command</Label>
        <Textarea
          id={`${id}-command`}
          className="min-h-11 resize-none font-mono [overflow-wrap:anywhere]"
          // For a browser that cannot size a field by its text, which ignores this where it can: about 30 letters fit a line.
          rows={Math.max(1, Math.ceil(gate.command.length / 30))}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="done"
          value={gate.command}
          placeholder="command"
          aria-invalid={commandProblems.length > 0}
          aria-describedby={commandProblems.length > 0 ? `${id}-command-error` : undefined}
          onKeyDown={(event) => {
            // The keyboard's Done, not a line: but Enter also ends a word being composed.
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
          onChange={(event) => {
            // A phone's keyboard may add the line without a key that says so.
            const command = commandText(event.target.value, (event.nativeEvent as InputEvent).inputType);
            if (command !== null) onChange({ command });
          }}
        />
        <FieldError id={`${id}-command-error`} problems={commandProblems} />
      </div>
    </div>
  );
}

/** The gates `package.json` suggests, one tap each. The sheet stays, for the next one. */
function FoundGates({ offers, waiting, onAdd }: { offers: Gate[]; waiting: boolean; onAdd: (offer: Gate) => void }) {
  const [added, setAdded] = useState<readonly string[]>([]);
  return (
    <div className="space-y-2">
      {offers.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground">Found in package.json</p>
          <ul className="-mx-4 divide-y border-y">
            {offers.map((offer) => (
              <li key={offer.name}>
                <button
                  type="button"
                  aria-label={`Add gate ${offer.name}`}
                  className="flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
                  onClick={() => {
                    setAdded([...added, offer.name]);
                    onAdd(offer);
                  }}
                >
                  <Plus aria-hidden className={cn("size-4 shrink-0", TONE_TEXT.info)} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">{offer.name}</span>
                    <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{offer.command}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        added.length === 0 && (
          <p className="text-sm text-muted-foreground">{waiting ? "The scripts of package.json are not read yet." : "package.json has no other script that looks like a gate."}</p>
        )
      )}
      {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
      <p role="status" className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.good)}>
        {added.length > 0 && `Added ${added.join(", ")}.`}
      </p>
    </div>
  );
}

function listSheet(list: GateList, readOnly: boolean, sheet: DetailSheetControl): SheetRecord {
  const { label, help, saved, values, mono, problems, placeholder, onChange } = list;
  // Not the wide page's id: a phone turned on its side draws that field behind the sheet.
  const id = `${list.id}-sheet`;
  const note = <p className="text-xs leading-relaxed text-muted-foreground">{help}</p>;
  if (readOnly) {
    return {
      title: label,
      body: (
        <div className="space-y-2">
          {saved.length === 0 ? (
            <p className="text-sm text-muted-foreground">None.</p>
          ) : (
            <ul className={cn("list-disc space-y-0.5 pl-4 text-sm [overflow-wrap:anywhere]", mono && "font-mono text-xs leading-5")}>
              {saved.map((value, index) => (
                <li key={`${index}:${value}`}>{value}</li>
              ))}
            </ul>
          )}
          {note}
        </div>
      ),
    };
  }
  return {
    title: label,
    body: (
      <div className="space-y-2">
        {/* The title says it to the eye. */}
        <Label htmlFor={id} className="sr-only">
          {label}
        </Label>
        <ChipInput id={id} values={values} onChange={onChange} placeholder={placeholder} mono={mono} invalid={problems.length > 0} />
        <FieldError field={id} problems={problems} />
        <ListOffers list={list} />
        {note}
      </div>
    ),
    foot: (
      <Button type="button" className="min-h-11 w-full" onClick={() => sheet.close()}>
        Done
      </Button>
    ),
  };
}
