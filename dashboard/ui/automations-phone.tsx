/**
 * The Automations page on a phone (#1047): one row per automation or run, the
 * ones that went wrong first, and a sheet for each with all the desktop's
 * tables have and the actions under the thumb. The order, the counts and the
 * marks are `automations-model.ts`'s; the editor is `automations.tsx`'s.
 */
import { ChevronRight, CircleAlert, Pause, Pencil, Play, Plus, RotateCw, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { AutomationRunView, AutomationView, AutomationsView } from "../contracts";
import {
  actionLabel,
  ALL_PROJECTS_LABEL,
  automationCounters,
  type AutomationCounterId,
  describeSchedule,
  filterAutomations,
  filterRuns,
  lastRunMark,
  listUnread,
  nextRunLabel,
  phoneAutomations,
  phoneRuns,
  projectLabel,
  RUN_STATUS_LABELS,
  RUN_STATUS_MARKS,
  runCounters,
  type RunCounterId,
  runTime,
  scheduleFormOf,
  scopeFilterOf,
  scopeFilterValue,
  type ScopeFilter,
} from "./automations-model";
import { AnswerLine, useCommand } from "./command";
import { noticeText, type CommandPath } from "./command-model";
import { copyText } from "./copy-text";
import { DetailFields, DetailSheet, type SheetView } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import { Fold } from "./fold";
import { Quiet } from "./label";
import { SkeletonRows, SkeletonStrip } from "./loading";
import { PageProse } from "./page-frame";
import { SearchBox } from "./pager";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import { goToPlace } from "./scroll-to-place";
import { SummaryStrip } from "./summary-strip";
import { toast } from "./toast";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

export type AutomationsTab = "automations" | "runs";
export type Said = { ok: boolean; text: string } | null;

/** What the page shows, held by the page itself: the desktop's tables read the same. */
export interface AutomationsShown {
  tab: AutomationsTab;
  filter: ScopeFilter;
  query: string;
  /** The counter chosen on each tab's strip. */
  chosen: { automations: AutomationCounterId | null; runs: RunCounterId | null };
}

const FIRST = 10;
const TOP = "automations-top";
const ANSWER = "automations-answer";

export function AutomationsOnPhone({
  view,
  unread,
  stale,
  said,
  projects,
  shown,
  onShow,
  busy,
  onRefresh,
  onNew,
  sheets,
}: {
  /** Null while the first read is out, and when it failed. */
  view: AutomationsView | null;
  /** Why the first read failed. */
  unread: string | null;
  /** Why a later read failed: `view` is then the one before it. */
  stale: string | null;
  said: Said;
  projects: readonly string[];
  shown: AutomationsShown;
  onShow: (next: Partial<AutomationsShown>) => void;
  busy: boolean;
  onRefresh: () => void;
  onNew: () => void;
  sheets: AutomationSheetsControl;
}) {
  const { tab, filter, query, chosen } = shown;
  const nowMs = Date.now();
  const controls = useRef<HTMLDivElement>(null);
  const loading = view === null && unread === null;
  const nothingRead = view === null || listUnread(view);

  // Counted after the filter and the search, so a tap on a counter leaves just what it counts.
  const automations = view === null ? [] : filterAutomations(view.automations, filter, query);
  const runs = view === null ? [] : filterRuns(view.runs, view.automations, filter, query);
  const kept = phoneAutomations(automations, chosen.automations);
  const keptRuns = phoneRuns(runs, chosen.runs, nowMs);
  const count = tab === "runs" ? keptRuns.length : kept.active.length + kept.paused.length;

  const showAll = () => onShow({ filter: { kind: "every" }, query: "", chosen: { ...chosen, [tab]: null } });
  const clear = () => {
    showAll();
    // The button that asked goes with the empty list. Not to the search box: that would open the keyboard.
    controls.current?.querySelector<HTMLElement>('[data-slot="filter-button"]')?.focus({ preventScroll: true });
  };

  return (
    <div className="space-y-3">
      <PageProse text="They run on this machine whether or not this page is open." />
      {view !== null && !nothingRead && !view.timer.active && <TimerLine command={view.timer.installCommand} />}
      {view !== null && view.problem !== null && <p className="text-sm text-status-bad [overflow-wrap:anywhere]">{view.problem}</p>}
      {stale !== null && <p className="text-xs text-status-warn [overflow-wrap:anywhere]">The last refresh failed ({stale}); this is the list from the read before it.</p>}
      {said !== null && (
        <div id={ANSWER} className="outline-none">
          <AnswerLine answer={said} className={cn("text-sm [overflow-wrap:anywhere]", said.ok ? "text-muted-foreground" : "text-status-bad")}>
            {said.text}
          </AnswerLine>
        </div>
      )}

      <Tabs value={tab} onValueChange={(value) => onShow({ tab: value as AutomationsTab })} className="gap-3">
        <div id={TOP} className="flex items-center justify-between gap-2 outline-none">
          <TabsList className="group-data-horizontal/tabs:h-11">
            <TabsTrigger value="automations">Automations</TabsTrigger>
            <TabsTrigger value="runs">Runs</TabsTrigger>
          </TabsList>
          {/* Not before the list lands: a draft started blind could repeat one the page has not drawn yet. */}
          <Button className="h-11" aria-label="New automation" disabled={view === null} onClick={onNew}>
            <Plus aria-hidden />
            New
          </Button>
        </div>
        <div ref={controls} className="flex items-center gap-2">
          <SearchBox
            value={query}
            onChange={(next) => onShow({ query: next })}
            placeholder={tab === "runs" ? "Search runs" : "Search"}
            label="Search"
            className="min-w-0 flex-1 [&_input]:h-11"
          />
          <FilterSheet
            id="automations-filter"
            count={count}
            groups={[
              {
                id: "scope",
                label: "Show automations of",
                kind: "one",
                rest: "every",
                value: scopeFilterValue(filter),
                choices: [
                  { value: "every", label: "Every automation" },
                  { value: "global", label: `${ALL_PROJECTS_LABEL} only` },
                  ...projects.map((id) => ({ value: scopeFilterValue({ kind: "project", project: id }), label: id })),
                ],
                onChange: (value) => onShow({ filter: scopeFilterOf(value) }),
              },
            ]}
            onClear={showAll}
          />
          <Button variant="outline" className="size-11 shrink-0" aria-label="Refresh" disabled={busy || loading} onClick={onRefresh}>
            <RotateCw aria-hidden className={cn(busy && "animate-spin")} />
          </Button>
        </div>

        {unread !== null && <Quiet>The automations could not be read ({unread}). They are read on the machine running the loops.</Quiet>}
        <TabsContent value="automations" className="space-y-3">
          {loading ? (
            <ListLoading labels={automationCounters([]).map(({ label }) => label)} />
          ) : nothingRead ? null : view.automations.length === 0 ? (
            <div className="space-y-3">
              <Quiet>No automations yet.</Quiet>
              <Button variant="outline" className="h-11 w-full" onClick={onNew}>
                New automation
              </Button>
            </div>
          ) : (
            <>
              <SummaryStrip
                label="Automations in numbers"
                counters={automationCounters(automations).map((counter) => ({ ...counter, tone: COUNTER_TONES[counter.id], filter: true }))}
                chosen={chosen.automations}
                onChoose={(id) => onShow({ chosen: { ...chosen, automations: id as AutomationCounterId | null } })}
              />
              {count === 0 ? (
                <NothingMatches onClear={clear} />
              ) : (
                <AutomationRows
                  // By counter: a list opened to its end under one starts cut again under the next.
                  key={chosen.automations}
                  {...kept} narrowed={chosen.automations !== null || query.trim() !== ""} nowMs={nowMs} sheet={sheets.automation} />
              )}
            </>
          )}
        </TabsContent>
        <TabsContent value="runs" className="space-y-3">
          {loading ? (
            <ListLoading labels={runCounters([], nowMs).map(({ label }) => label)} />
          ) : nothingRead ? null : view.runs.length === 0 ? (
            <Quiet>No runs yet.</Quiet>
          ) : (
            <>
              <SummaryStrip
                label="Runs in numbers"
                counters={runCounters(runs, nowMs).map((counter) => ({ ...counter, tone: counter.id.startsWith("failed") ? "bad" : undefined, filter: true }))}
                chosen={chosen.runs}
                onChoose={(id) => onShow({ chosen: { ...chosen, runs: id as RunCounterId | null } })}
              />
              {count === 0 ? <NothingMatches onClear={clear} /> : <RunRows key={chosen.runs} runs={keptRuns} sheet={sheets.run} />}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

const COUNTER_TONES = { failed: "bad", running: "info", missed: "warn", active: undefined, paused: undefined } as const;

function ListLoading({ labels }: { labels: readonly string[] }) {
  return (
    <>
      <SkeletonStrip labels={labels} />
      <div data-page-bleed>
        {/* The first and last row get back the padding a list inside a card does without. */}
        <SkeletonRows count={6} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
      </div>
    </>
  );
}

function NothingMatches({ onClear }: { onClear: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <p role="status" className="text-sm text-muted-foreground">
        Nothing matches.
      </p>
      <Button variant="outline" className="h-11" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

function TimerLine({ command }: { command: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    const done = await copyText(command);
    setCopied(done);
    // Refused, the way out is to select it.
    if (!done) setOpen(true);
  };
  return (
    <div className="rounded-md border border-status-warn/40 bg-status-warn/5 text-sm">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
        <CircleAlert aria-hidden className="size-4 shrink-0 text-status-warn" />
        <span className="min-w-0 flex-1">The scheduler is not running, so nothing fires.</span>
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open && <code className="block px-3 pb-2 font-mono text-xs whitespace-pre-wrap select-text [overflow-wrap:anywhere]">{command}</code>}
      <div className="px-3 pb-3">
        <Button variant="outline" className="h-11 w-full" onClick={() => void copy()}>
          <span role="status">{copied === null ? "Copy command" : copied ? "Copied" : "Copy failed: select the command"}</span>
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ rows */

function AutomationRows({
  active,
  paused,
  narrowed,
  nowMs,
  sheet,
}: {
  active: AutomationView[];
  paused: AutomationView[];
  /** A search or a counter asked for these, so none of them is behind a fold. */
  narrowed: boolean;
  nowMs: number;
  sheet: DetailSheetControl;
}) {
  const row = (automation: AutomationView) => (
    <RecordRow
      className="px-4"
      title={automation.name}
      strong
      status={lastRunMark(automation.lastRun, nowMs)}
      facts={[nextRunLabel(automation, nowMs), projectLabel(automation.project)]}
      {...sheet.row(automation.id)}
    />
  );
  const key = (automation: AutomationView) => automation.id;
  return (
    // Out to the screen's edges, with the fold's text where a row's starts.
    <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4 [&_[data-slot=record-list]>p]:px-4">
      {narrowed ? (
        <RecordList first={FIRST} itemKey={key} render={row} groups={[{ items: active }, { heading: `Paused · ${paused.length}`, items: paused }]} />
      ) : (
        <>
          {active.length > 0 && <RecordList first={FIRST} itemKey={key} render={row} groups={[{ items: active }]} />}
          {paused.length > 0 && (
            <Fold memory="factory-automations-paused" title="Paused" count={paused.length}>
              <RecordList first={FIRST} itemKey={key} render={row} groups={[{ items: paused }]} />
            </Fold>
          )}
        </>
      )}
    </div>
  );
}

function RunRows({ runs, sheet }: { runs: AutomationRunView[]; sheet: DetailSheetControl }) {
  const tf = useTimeFormat();
  return (
    <div data-page-bleed className="border-y">
      <RecordList
        first={FIRST}
        groups={[{ items: runs }]}
        itemKey={(run) => run.id}
        render={(run) => (
          <RecordRow
            className="px-4"
            title={run.automationName}
            strong
            status={{ tone: RUN_STATUS_MARKS[run.status], label: RUN_STATUS_LABELS[run.status] }}
            facts={[tf.dayTime(runTime(run)), run.summary]}
            {...sheet.row(run.id)}
          />
        )}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- sheets */

/** The page's hold on both sheets and on the actions of the first. */
export interface AutomationSheetsControl {
  automation: DetailSheetControl;
  run: DetailSheetControl;
  /** A command is on its way. */
  pending: boolean;
  /** No command can be sent from here now. */
  disabled: boolean;
  /** The last answer about the automation on show. */
  answer: Said;
  act: (path: CommandPath, automation: AutomationView, body: object, done: string) => Promise<void>;
  remove: (automation: AutomationView) => Promise<void>;
  /** Says what came of an action: in its automation's sheet, or in a toast when that is closed, since the page may be scrolled anywhere. */
  tell: (automation: { id: string; name: string }, said: NonNullable<Said>) => void;
  /** Leaves the sheet for this automation's runs. */
  seeRuns: (automation: AutomationView) => void;
  /** For the automation's sheet alone. */
  onClosed: () => void;
}

const SAVE = "/api/automations";
const REMOVE = "/api/automations/remove";
const ENABLED = "/api/automations/enabled";
const RUN = "/api/automations/run";

/** Called by the page at every width, so a phone turned on its side keeps its open sheet and the answer of a command on its way. */
export function useAutomationSheets({ onSaid, onSent, onRuns }: { onSaid: (said: Said) => void; onSent: () => void; onRuns: (name: string) => void }): AutomationSheetsControl {
  const automation = useDetailSheet("automation");
  const run = useDetailSheet("automation-run");
  const { send, pending, disabled } = useCommand(SAVE);
  const [held, setHeld] = useState<{ id: string; said: Said } | null>(null);

  // An answer comes long after the render that sent it: the sheet may be closed by then, or on another automation.
  const open = automation.isOpen ? automation.record : null;
  const now = useRef(open);
  useEffect(() => {
    now.current = open;
  }, [open]);
  /** Off the state: a second tap comes before the page has drawn the first. */
  const sending = useRef(false);
  /** Where to go once the sheet is closed: closing is a step back in the history, after which the page's scroll and focus are put back. */
  const goTo = useRef<{ runsOf: string } | "answer" | null>(null);

  const tell: AutomationSheetsControl["tell"] = ({ id, name }, said) => {
    if (now.current === id) setHeld({ id, said });
    else if (said.ok) toast({ tone: "success", title: said.text });
    else toast({ tone: "error", title: name, description: said.text });
  };
  const post = async (path: CommandPath, body: object): Promise<Awaited<ReturnType<typeof send>> | null> => {
    if (sending.current) return null;
    sending.current = true;
    setHeld(null);
    onSaid(null);
    try {
      return await send(body, {}, path);
    } finally {
      sending.current = false;
      onSent();
    }
  };

  return {
    automation,
    run,
    pending,
    disabled,
    answer: held !== null && held.id === automation.record ? held.said : null,
    tell,
    act: async (path, target, body, done) => {
      const result = await post(path, { id: target.id, ...body });
      if (result !== null) tell(target, result.ok ? { ok: true, text: done } : { ok: false, text: noticeText(result.error) });
    },
    remove: async (target) => {
      const result = await post(REMOVE, { id: target.id });
      if (result === null) return;
      const said = result.ok ? { ok: true, text: `Deleted “${target.name}”.` } : { ok: false, text: noticeText(result.error) };
      if (!result.ok || now.current !== target.id) return tell(target, said);
      onSaid(said);
      goTo.current = "answer";
      automation.close();
    },
    seeRuns: ({ name }) => {
      goTo.current = { runsOf: name };
      automation.close();
    },
    onClosed: () => {
      const to = goTo.current;
      goTo.current = null;
      setHeld(null);
      if (to === "answer") goToPlace(ANSWER);
      else if (to !== null) {
        // Drawn first: the list that comes is shorter, and the place moves with it.
        flushSync(() => onRuns(to.runsOf));
        goToPlace(TOP);
      } else if (document.activeElement === document.body) {
        // The row went into the closed fold with a pause, so there was none to give the focus back to.
        const top = document.getElementById(TOP);
        top?.setAttribute("tabindex", "-1");
        top?.focus({ preventScroll: true });
      }
    },
  };
}

/** A record that is gone has nothing left to say or to do here. */
function useLeaves(sheet: DetailSheetControl, gone: boolean): void {
  const { isOpen, close } = sheet;
  useEffect(() => {
    if (isOpen && gone) close();
  }, [isOpen, gone, close]);
}

export function AutomationSheets({
  view: read,
  unread,
  control,
  onEdit,
}: {
  view: AutomationsView | null;
  /** Why the first read failed. */
  unread: string | null;
  control: AutomationSheetsControl;
  onEdit: (automation: AutomationView) => void;
}) {
  const { automation: sheet, run: runSheet } = control;
  // Not read is not gone: the sheet then stays as it was last seen.
  const view = read === null || listUnread(read) ? null : read;
  const why = unread ?? read?.problem ?? null;
  const texts = why === null ? undefined : { loading: `This could not be read (${why}).` };
  const findIn = useCallback(<T extends { id: string }>(items: readonly T[] | undefined, id: string) => (items === undefined ? undefined : (items.find((item) => item.id === id) ?? null)), []);
  useLeaves(sheet, sheet.record !== null && findIn(view?.automations, sheet.record) === null);
  useLeaves(runSheet, runSheet.record !== null && findIn(view?.runs, runSheet.record) === null);
  return (
    <>
      <DetailSheet sheet={sheet} texts={texts} find={(id) => findIn(view?.automations, id)} onClosed={control.onClosed}>
        {(automation) => ({
          title: automation.name,
          body: <AutomationBody automation={automation} control={control} />,
          foot: <AutomationFoot automation={automation} control={control} onEdit={() => onEdit(automation)} />,
          views: { [DELETE]: deleteView(automation, control) },
        })}
      </DetailSheet>
      <DetailSheet sheet={runSheet} texts={texts} find={(id) => findIn(view?.runs, id)}>
        {(run) => ({ title: run.automationName, body: <RunBody run={run} /> })}
      </DetailSheet>
    </>
  );
}

/** The sheet's second view. */
const DELETE = "delete";

function AutomationBody({ automation, control }: { automation: AutomationView; control: AutomationSheetsControl }) {
  const tf = useTimeFormat();
  const nowMs = Date.now();
  const { lastRun, nextRunAt, schedule, timezone, action } = automation;
  const next = nextRunLabel(automation, nowMs);
  const fields: { label: string; value: ReactNode }[] = [
    {
      label: "Last run",
      value: (
        <>
          <span className="flex flex-wrap items-center gap-x-1">
            <StatusMark status={lastRunMark(lastRun, nowMs)} />
            {lastRun !== null && <span className="text-muted-foreground"> · {tf.dayTime(lastRun.endedAt ?? runTime(lastRun))}</span>}
          </span>
          {lastRun !== null && <p className="mt-1 whitespace-pre-wrap">{lastRun.summary}</p>}
        </>
      ),
    },
    { label: "Next run", value: automation.enabled && nextRunAt !== null ? `${next} · ${tf.dayTime(nextRunAt)}` : next },
    {
      label: "Schedule",
      value: (
        <>
          {describeSchedule(schedule)} · {timezone}
          {/* A custom line is already its own description. */}
          {scheduleFormOf(schedule).preset !== "custom" && <span className="block font-mono text-xs text-muted-foreground">{schedule}</span>}
        </>
      ),
    },
    { label: "Project", value: projectLabel(automation.project) },
  ];
  if (action.kind === "prompt" && action.repo) fields.push({ label: "Repository", value: action.repo });
  fields.push({ label: "Action", value: actionLabel(action) });
  if (action.kind === "prompt") fields.push({ label: "Prompt", value: <PromptText text={action.prompt} /> });
  return (
    <div className="space-y-4">
      <DetailFields fields={fields} />
      <Button variant="outline" className="h-11 w-full" onClick={() => control.seeRuns(automation)}>
        See its runs
      </Button>
      <div className="border-t pt-3">
        <Button variant="ghost" className="h-11 w-full text-status-bad" disabled={control.disabled} onClick={() => control.automation.show(DELETE)}>
          <Trash2 aria-hidden />
          Delete
        </Button>
      </div>
    </div>
  );
}

/** Six lines, and a button for the rest when there is more. */
function PromptText({ text }: { text: string }) {
  const words = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = words.current;
    // Open there is nothing cut to measure, and the button has to stay.
    if (element === null || open) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    // The width changes when the phone turns, and with it the lines.
    const seen = new ResizeObserver(measure);
    seen.observe(element);
    return () => seen.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={words} className={cn("whitespace-pre-wrap", !open && "line-clamp-6")}>
        {text}
      </p>
      {cut && (
        <Button variant="link" className="h-11 px-0" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show the whole prompt"}
        </Button>
      )}
    </>
  );
}

function AutomationAnswer({ answer }: { answer: Said }) {
  if (answer === null) return null;
  return (
    <AnswerLine answer={answer} className={cn("max-h-24 w-full overflow-y-auto text-sm [overflow-wrap:anywhere]", answer.ok ? "text-muted-foreground" : "text-status-bad")}>
      {answer.text}
    </AnswerLine>
  );
}

/** Not `disabled` while a command is out: a button that is loses the focus. The send itself refuses a second one. */
const WAITS = "h-11 aria-disabled:opacity-50";

function AutomationFoot({ automation, control, onEdit }: { automation: AutomationView; control: AutomationSheetsControl; onEdit: () => void }) {
  const { name, enabled } = automation;
  const { act, answer, disabled, pending } = control;
  return (
    <>
      <AutomationAnswer answer={answer} />
      <Button className={cn(WAITS, "flex-1")} disabled={disabled} aria-disabled={pending} onClick={() => void act(RUN, automation, {}, `Started a run of “${name}”.`)}>
        <Play aria-hidden />
        Run now
      </Button>
      <Button
        variant="outline"
        className={WAITS}
        disabled={disabled}
        aria-disabled={pending}
        onClick={() => void act(ENABLED, automation, { enabled: !enabled }, enabled ? `Paused “${name}”.` : `Resumed “${name}”.`)}
      >
        {enabled ? <Pause aria-hidden /> : <Play aria-hidden />}
        {enabled ? "Pause" : "Resume"}
      </Button>
      <Button variant="outline" className="h-11" onClick={onEdit}>
        <Pencil aria-hidden />
        Edit
      </Button>
    </>
  );
}

function deleteView(automation: AutomationView, control: AutomationSheetsControl): SheetView {
  return {
    title: `Delete “${automation.name}”?`,
    body: <p className="text-sm">It stops running. Its past runs stay listed; a run in progress finishes.</p>,
    foot: (
      <>
        <AutomationAnswer answer={control.answer} />
        <Button variant="outline" className="h-11 flex-1" onClick={control.automation.back}>
          Cancel
        </Button>
        <Button variant="destructive" className={cn(WAITS, "flex-1")} disabled={control.disabled} aria-disabled={control.pending} onClick={() => void control.remove(automation)}>
          Delete
        </Button>
      </>
    ),
  };
}

function RunBody({ run }: { run: AutomationRunView }) {
  const tf = useTimeFormat();
  return (
    <DetailFields
      fields={[
        { label: "Run", value: `#${run.number}${run.trigger === "manual" ? " · manual" : ""}` },
        { label: "Time", value: tf.dayTime(runTime(run)) },
        { label: "Result", value: <StatusMark status={{ tone: RUN_STATUS_MARKS[run.status], label: RUN_STATUS_LABELS[run.status] }} /> },
        { label: "Summary", value: <p className="whitespace-pre-wrap">{run.summary}</p> },
        { label: "Log", value: <span className="font-mono text-xs select-text">{run.logPath}</span> },
        {
          label: "Worktrees",
          value:
            run.workspaces.length === 0 ? (
              "None"
            ) : (
              <ul className="space-y-1">
                {run.workspaces.map(({ path, removed }) => (
                  <li key={path}>
                    {removed ? "Removed" : "Kept"} · <span className="font-mono text-xs select-text">{path}</span>
                  </li>
                ))}
              </ul>
            ),
        },
      ]}
    />
  );
}
