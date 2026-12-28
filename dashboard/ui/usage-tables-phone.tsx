/**
 * "Where it went", the Usage page's tables on a phone (#1036): a row per
 * record with its cost at the right, five at first, and one sheet for what the
 * desktop's columns and tips say. The agent's own page draws its tasks with
 * the same rows. What they say is decided in `usage-tables-phone-model.ts`.
 */
import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";

import type { ProjectUsageReport, TaskCostView } from "../contracts";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { page } from "./api";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import { InAppLink } from "./in-app-link";
import { issueHref, issueRef } from "./issue-link";
import { Quiet } from "./label";
import { Loading } from "./loading";
import { SearchBox } from "./pager";
import { PanelLink } from "./panel-link";
import { ReadNote } from "./read-note";
import { RecordRow } from "./record-row";
import type { SpendDay, SpendOverview, SpendRange } from "./spend-model";
import { DetailList, type SpendScope, textRows } from "./spend-phone";
import { TabStrip } from "./tab-strip";
import { calendarDay } from "./time-format";
import { usd } from "./usage-format";
import { ProviderMark } from "./usage-parts";
import {
  type BreakdownTab,
  dayKey,
  dayRow,
  daySheet,
  FIRST_ROWS,
  loopKey,
  loopRow,
  loopsByCost,
  loopSheet,
  modelKey,
  modelRow,
  phoneCaption,
  phonePage,
  type PhoneRecord,
  projectKey,
  projectRow,
  projectsByCost,
  projectSheet,
  recordOf,
  taskCountText,
  taskKey,
  taskRow,
  taskSheet,
} from "./usage-tables-phone-model";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";
import type { TaskList } from "./use-task-list";

/** With fewer, a search box takes more room than it saves. */
const SEARCHED_FROM = 11;
/** The filter's own choice for every loop: no loop's name has a space. */
const EVERY_LOOP = "every loop";

/** One sheet serves every kind of row, so its record says which kind it is. */
const markOf = (kind: "task" | "loop" | "project" | "day", key: string): string => `${kind}:${key}`;

const loopHref = (loop: string): string => page(`/loops/${encodeURIComponent(loop)}`);
const taskTitle = (task: TaskCostView): string => (task.issue === null ? "No issue" : issueRef(task.issue));

function LoopName({ loop }: { loop: string }) {
  return (
    <>
      <Blobatar name={loop} className="mr-1 inline-block size-4 align-text-bottom" />
      {loop}
    </>
  );
}

/** What a row takes from its record. Its facts wrap: a figure cut in half says nothing. */
const rowOf = ({ value, facts }: PhoneRecord) => ({
  value: <span className="text-sm font-medium text-foreground">{value}</span>,
  facts,
  factLines: "all" as const,
  className: "px-4",
});

interface RowsProps<T> {
  items: readonly T[];
  itemKey: (item: T) => string;
  render: (item: T) => ReactNode;
}

function Rows<T>(props: RowsProps<T>) {
  const [limit, setLimit] = useState(FIRST_ROWS);
  return <RowsTo {...props} total={props.items.length} limit={limit} onLimit={setLimit} />;
}

/** Rows out to the screen's edges, and one button for how many of them there are: `items` may be only the first of `total`. */
function RowsTo<T>({ items, itemKey, render, total, limit, onLimit }: RowsProps<T> & { total: number; limit: number; onLimit: (limit: number) => void }) {
  const { shown, button } = phonePage(total, limit);
  return (
    <div data-slot="record-list" data-page-bleed className="divide-y border-y">
      <ul className="divide-y divide-border">
        {items.slice(0, shown).map((item) => (
          <li key={itemKey(item)}>{render(item)}</li>
        ))}
      </ul>
      {button !== null && (
        <Button type="button" variant="link" aria-expanded={shown > FIRST_ROWS} className="h-11 w-full" onClick={() => onLimit(button.next)}>
          {button.text}
        </Button>
      )}
    </div>
  );
}

/** Tasks, with their search and filter once there are enough to look through. `showLoop` is off on a loop's own page. */
export function PhoneTasks({ tasks, sheet, showLoop, nowMs }: { tasks: TaskList; sheet: DetailSheetControl; showLoop: boolean; nowMs: number }) {
  const { slice, drawn, waiting, reset } = tasks;
  const { query, loop } = tasks.chosen;
  const { all, total, loops } = slice.page;
  const search = useRef<HTMLDivElement>(null);
  // The list opens with its first rows each time it is come back to.
  useEffect(() => reset, [reset]);
  const filtered = query !== "" || loop !== null;
  if (all === 0 && !filtered) return <Quiet>No task has reported a cost yet.</Quiet>;
  return (
    <div className="space-y-2">
      {/* Kept while a filter is on, so a refresh that shrinks the list never hides the way to clear it. */}
      {(all >= SEARCHED_FROM || filtered) && (
        <div ref={search} className="flex items-center gap-2">
          <SearchBox value={query} onChange={(next) => tasks.filter({ query: next })} placeholder="Issue, stage or model" label="Search tasks" className="min-w-0 flex-1 [&_input]:h-11" />
          {showLoop && (loops.length > 1 || loop !== null) && (
            <FilterSheet
              id="usage-task-filters"
              count={total}
              groups={[
                {
                  id: "loop",
                  label: "Loop",
                  kind: "one",
                  rest: EVERY_LOOP,
                  value: loop ?? EVERY_LOOP,
                  choices: [{ value: EVERY_LOOP, label: "All loops" }, ...loops.map((name) => ({ value: name, label: name }))],
                  onChange: (next) => tasks.filter({ loop: next === EVERY_LOOP ? null : next }),
                },
              ]}
              onClear={reset}
              className="shrink-0"
            />
          )}
        </div>
      )}
      {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
      <p role="status" className="text-xs text-muted-foreground tabular-nums empty:hidden">
        {filtered && !waiting && taskCountText(total, all)}
      </p>
      {tasks.rows !== null && <ReadNote {...tasks.rows} />}
      {total === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <Quiet>No task matches.</Quiet>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={() => {
              reset();
              // This button goes with the last filter, and the focus with it.
              search.current?.querySelector("input")?.focus({ preventScroll: true });
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <RowsTo
          items={slice.tasks}
          total={total}
          limit={Math.max(drawn.rows, FIRST_ROWS)}
          onLimit={tasks.showRows}
          itemKey={taskKey}
          render={(task) => {
            const row = rowOf(taskRow(task, nowMs));
            return (
              <RecordRow
                {...row}
                title={taskTitle(task)}
                facts={showLoop ? [<LoopName loop={task.loop} />, ...row.facts] : row.facts}
                {...sheet.row(markOf("task", taskKey(task)))}
              />
            );
          }}
        />
      )}
    </div>
  );
}

/** With its scope: the page goes back to the first scope on a reload, and an open day must not take that one's figures. */
const dayMark = (scope: SpendScope, day: SpendDay): string => markOf("day", `${scope}:${dayKey(day)}`);

function PhoneDays({ ov, scope, sheet }: { ov: SpendOverview; scope: SpendScope; sheet: DetailSheetControl }) {
  return (
    <Rows
      items={ov.activeDays}
      itemKey={dayKey}
      render={(day) => <RecordRow {...rowOf(dayRow(day))} title={calendarDay(day.date)} {...sheet.row(dayMark(scope, day))} />}
    />
  );
}

interface TablesProps {
  report: ProjectUsageReport;
  /** Whose spend `ov` is. */
  scope: SpendScope;
  ov: SpendOverview;
  sheet: DetailSheetControl;
  nowMs: number;
  tasks: TaskList;
}

function TabBody({ tab, report, scope, ov, sheet, nowMs, tasks }: TablesProps & { tab: BreakdownTab }) {
  if (tab === "tasks") return <PhoneTasks tasks={tasks} sheet={sheet} showLoop nowMs={nowMs} />;
  if (tab === "loops") {
    if (report.loops.length === 0) return <Quiet>No loop has reported a cost yet.</Quiet>;
    return (
      <Rows
        items={loopsByCost(report.loops)}
        itemKey={loopKey}
        render={(loop) => (
          <RecordRow {...rowOf(loopRow(loop))} leading={<Blobatar name={loop.loop} className="size-5" />} title={loop.loop} {...sheet.row(markOf("loop", loopKey(loop)))} />
        )}
      />
    );
  }
  if (tab === "projects") {
    const projects = projectsByCost(report.account?.projectSpend ?? []);
    if (projects.length === 0) return <Quiet>No project's logs could be read.</Quiet>;
    return (
      <Rows
        items={projects}
        itemKey={projectKey}
        render={(project) => <RecordRow {...rowOf(projectRow(project))} title={project.project} {...sheet.row(markOf("project", projectKey(project)))} />}
      />
    );
  }
  if ((tab === "models" ? ov.models : ov.activeDays).length === 0) return <Quiet>Nothing ran in this range.</Quiet>;
  if (tab === "days") return <PhoneDays ov={ov} scope={scope} sheet={sheet} />;
  return (
    <Rows
      items={ov.models}
      itemKey={modelKey}
      render={(model) => {
        const row = modelRow(model, ov);
        return (
          <RecordRow
            {...rowOf(row)}
            // Muted where there is no figure, so the figures stand out.
            {...(model.costUsd === null && { value: row.value })}
            leading={<ProviderMark provider={model.provider} />}
            title={model.model}
            wholeTitle
          />
        );
      }}
    />
  );
}

const TAB = "h-[38px] px-2.5";

function Section({ children, ref }: { children: ReactNode; ref?: Ref<HTMLElement> }) {
  const id = useId();
  return (
    <section ref={ref} aria-labelledby={id} data-tables-phone>
      <h2 id={id} className="flex h-11 items-center text-sm font-medium">
        Where it went
      </h2>
      {children}
    </section>
  );
}

const Caption = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;

export function PhoneTables({
  tabs,
  tab,
  onTab,
  range,
  ref,
  ...tables
}: TablesProps & {
  tabs: readonly { value: BreakdownTab; label: string; count?: number }[];
  /** One of `tabs`. */
  tab: BreakdownTab;
  onTab: (tab: BreakdownTab) => void;
  range: SpendRange;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <Section ref={ref}>
      <Tabs value={tab} onValueChange={(value) => onTab(value as BreakdownTab)} className="gap-2">
        <TabStrip variant="default" chosen={tab}>
          {tabs.map(({ value, label, count }) => (
            <TabsTrigger key={value} value={value} className={TAB}>
              {label}
              {count !== undefined && <span className="text-xs font-normal text-muted-foreground tabular-nums">{count}</span>}
            </TabsTrigger>
          ))}
        </TabStrip>
        <Caption>{phoneCaption(tab, range)}</Caption>
        {tabs.map(({ value }) => (
          <TabsContent key={value} value={value}>
            <TabBody tab={value} {...tables} />
          </TabsContent>
        ))}
      </Tabs>
    </Section>
  );
}

/** The section before the report answers, with the tabs of the scope the page opens on. */
export function PhoneTablesLoading() {
  return (
    <Section>
      <Tabs value="tasks" className="gap-2">
        <TabsList>
          {["Tasks", "Loops", "Models", "Days"].map((label) => (
            <TabsTrigger key={label} value={label.toLowerCase()} disabled className={TAB}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <Caption>{phoneCaption("tasks", 30)}</Caption>
        <Loading label="Loading tasks…" data-page-bleed className="divide-y border-y">
          {Array.from({ length: FIRST_ROWS }, (_, row) => (
            <div key={row} className="px-4 py-2">
              {/* As tall as a row's two lines, so nothing moves when the rows land. */}
              <div className="flex h-5 items-center justify-between">
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="h-3.5 w-14" />
              </div>
              <div className="flex h-5 items-center">
                <Skeleton className="h-3 w-48" />
              </div>
            </div>
          ))}
        </Loading>
      </Tabs>
    </Section>
  );
}

/* ---------------------------------------------------------------- sheets */

function TaskBody({ task, nowMs }: { task: TaskCostView; nowMs: number }) {
  const tf = useTimeFormat();
  const { stages, unpricedTotal, unpriced, iterations, lastActivity, meanings } = taskSheet(task, nowMs);
  return (
    <div className="space-y-4">
      {meanings.length > 0 && (
        <div className="space-y-1 text-sm leading-5 text-muted-foreground">
          {meanings.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      <DetailFields
        fields={[
          { label: "Cost", value: usd(task.costUsd) },
          { label: "Loop", value: <LoopName loop={task.loop} /> },
          iterations,
          { label: lastActivity.label, value: `${lastActivity.value} · ${tf.stamp(lastActivity.at)}` },
          ...(unpricedTotal === null ? [] : [unpricedTotal]),
        ]}
      />
      {stages.length > 0 && <DetailList title="Stages" rows={textRows(stages)} />}
      {unpriced.length > 0 && <DetailList title="Tokens with no cost reported" rows={textRows(unpriced)} />}
    </div>
  );
}

function taskRecord(task: TaskCostView, repoUrl: string | null, showLoop: boolean, nowMs: number): SheetRecord {
  const ticket = task.issue === null ? null : issueHref(repoUrl, task.issue);
  return {
    title: taskTitle(task),
    body: <TaskBody task={task} nowMs={nowMs} />,
    foot: (ticket !== null || showLoop) && (
      <>
        {task.issue !== null && ticket !== null && (
          <Button asChild className="min-h-11 flex-1">
            <PanelLink href={ticket} tab={{ kind: "ticket", number: task.issue }}>
              Open {issueRef(task.issue)}
            </PanelLink>
          </Button>
        )}
        {showLoop && <OpenLoop loop={task.loop} second={ticket !== null} />}
      </>
    ),
  };
}

function OpenLoop({ loop, second = false }: { loop: string; second?: boolean }) {
  return (
    <Button asChild variant={second ? "outline" : "default"} className="min-h-11 max-w-full flex-1">
      <InAppLink href={loopHref(loop)}>
        <span className="truncate">Open {loop}</span>
      </InAppLink>
    </Button>
  );
}

const TASK_MARK = markOf("task", "");

/** The task of an open sheet stays in what is read, though a refresh or a reload leaves its row out of the first ones. */
function useOpenTask({ watch }: TaskList, { isOpen, record }: DetailSheetControl): void {
  const key = isOpen && record?.startsWith(TASK_MARK) === true ? record.slice(TASK_MARK.length) : null;
  useEffect(() => {
    watch(key);
    return () => watch(null);
  }, [watch, key]);
}

/** The sheet of a task on the loop's own page, so without a way to that page. */
export function PhoneTaskSheet({ tasks, sheet, repoUrl, nowMs }: { tasks: TaskList; sheet: DetailSheetControl; repoUrl: string | null; nowMs: number }) {
  useOpenTask(tasks, sheet);
  return (
    <DetailSheet sheet={sheet} find={(mark) => tasks.find(mark.slice(TASK_MARK.length))}>
      {(task) => taskRecord(task, repoUrl, false, nowMs)}
    </DetailSheet>
  );
}

/** The one sheet of the section. The page mounts it beside the section, not in it, so it outlives a turn to a wide screen. */
export function PhoneTablesSheet({ report, scope, ov, sheet, nowMs, repoUrls, tasks }: TablesProps & { repoUrls: Record<string, string | null> }) {
  useOpenTask(tasks, sheet);
  const find = (mark: string): SheetRecord | null | undefined => {
    const key = mark.slice(mark.indexOf(":") + 1);
    switch (mark.slice(0, mark.indexOf(":"))) {
      case "task": {
        const task = tasks.find(key);
        return task && taskRecord(task, repoUrls[task.loop] ?? null, true, nowMs);
      }
      case "loop": {
        const loop = recordOf(report.loops, loopKey, key);
        return loop && { title: <LoopName loop={loop.loop} />, body: <DetailFields fields={loopSheet(loop)} />, foot: <OpenLoop loop={loop.loop} /> };
      }
      case "project": {
        const project = recordOf(report.account?.projectSpend ?? [], projectKey, key);
        return project && { title: project.project, body: <DetailFields fields={projectSheet(project)} /> };
      }
      case "day": {
        const day = ov.activeDays.find((each) => dayMark(scope, each) === mark) ?? null;
        return day && { title: calendarDay(day.date), body: <DetailFields fields={daySheet(day, ov)} /> };
      }
      default:
        return null;
    }
  };
  return (
    <DetailSheet sheet={sheet} find={find}>
      {(record) => record}
    </DetailSheet>
  );
}
