/**
 * A page's usage read, and its task table over it (`task-list-model.ts`).
 *
 * The first read is the page's: the totals, the limits, the newest tasks. The
 * change stream refreshes it. A second read exists only while the reader is
 * on rows the first does not hold (a later page, a search, an open sheet's
 * task further down), and is read again each time the first is, so the table
 * is as fresh as the figures above it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ProjectUsageReport, TaskCostView } from "../contracts";
import { firstUsageAsk } from "../usage-tasks";
import type { Read } from "./query-reads";
import { POLL_MS, SLOW_POLL_MS } from "./reads";
import {
  askFor,
  findTask,
  FIRST_TASKS,
  isFirstAsk,
  isPaged,
  sliceOf,
  type TaskListState,
  type TaskSlice,
  type UsageTasks,
  wholeSlice,
} from "./task-list-model";
import { useSessionEnded } from "./session";
import { useUsage, type Polled } from "./use-reads";

/** How long a search waits for the next letter before it asks the server. */
const TYPING_MS = 250;

export interface TaskList {
  /** What the table draws; the last answer's while the next is on its way. */
  slice: TaskSlice;
  /** The state `slice` answers. */
  drawn: TaskListState;
  /** What the reader chose last, for the controls to show at once. */
  chosen: TaskListState;
  /** The rows chosen are still being read. */
  waiting: boolean;
  /** The second read and the one still drawn, for the line that says a page could not be loaded; null when the first read draws it all. */
  rows: { read: Read<ProjectUsageReport>; last: Read<ProjectUsageReport> } | null;
  filter: (next: { query?: string; loop?: string | null }) => void;
  toPage: (at: number) => void;
  showRows: (rows: number) => void;
  reset: () => void;
  /** Keeps one more task in what is read, wherever it sits: the one an open sheet is about. */
  watch: (key: string | null) => void;
  /** As `DetailSheet`'s `find`: null once the task is gone, undefined while it is being read. */
  find: (key: string) => TaskCostView | null | undefined;
}

function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, settled, ms]);
  // Clearing the box goes at once: the first page is already there.
  return value === "" ? value : settled;
}

const NOTHING: UsageTasks = { tasks: [] };

/** `only`: one loop's usage; null for the project's. `current`: a task the page draws by itself (`taskKey`), wherever it sits. */
export function useUsageTasks(only: string | null, current: string | null = null): Polled<ProjectUsageReport> & { tasks: TaskList } {
  const { read, refresh } = useUsage(firstUsageAsk(only));
  const report = read.state === "loading" ? null : read.data;
  const [chosen, setChosen] = useState<TaskListState>(FIRST_TASKS);
  const [watched, watch] = useState<string | null>(null);

  const first: UsageTasks = report ?? NOTHING;
  const query = useSettled(chosen.query, TYPING_MS);
  const paged = isPaged(first);
  const missing = paged ? [current, watched].filter((key): key is string => key !== null && findTask(key, first, null, []) === undefined) : [];
  const ask = askFor(only, { ...chosen, query }, missing);
  const wanted = paged && !isFirstAsk(ask) ? ask : null;
  // The first read's refresh drives it; its own poll is only for when that one fails.
  const second = useUsage(wanted, SLOW_POLL_MS);

  // The first read moved, so the rows beside it may have: `data` is a new object at every good read.
  const { refresh: refreshRows } = second;
  const seen = useRef(report);
  useEffect(() => {
    if (seen.current !== null && seen.current !== report && wanted !== null) refreshRows();
    seen.current = report;
  });

  const answer = wanted === null || second.read.state === "loading" ? null : second.read.data;
  const source = wanted === null ? first : answer;
  const slice = useMemo(
    () => (!paged ? wholeSlice(first, only, chosen) : source === null ? null : sliceOf(source)),
    [paged, first, only, chosen, source],
  );
  const last = useRef<{ slice: TaskSlice; state: TaskListState; read: Read<ProjectUsageReport> } | null>(null);
  // Another loop's rows must not stand in while this one's first read is out.
  const scope = useRef(only);
  if (scope.current !== only) {
    scope.current = only;
    last.current = null;
  }
  if (slice !== null && report !== null) last.current = { slice, state: paged ? { ...chosen, query } : chosen, read: wanted === null ? read : second.read };
  const drawn = last.current;

  // The change stream slows the poll, so what it does not announce is read at the poll's usual pace: a read
  // that failed, UsageBar's and the machine's first read filling in, and an older server (it sends no
  // `taskPage`), whose stream has no usage event.
  const signedOut = useSessionEnded();
  const unannounced =
    read.state === "error" || (report !== null && (report.taskPage === undefined || report.usagebar?.state === "reading" || report.machineSpend?.state === "reading"));
  const rowsFailed = wanted !== null && second.read.state === "error";
  useEffect(() => {
    if (signedOut || !(unannounced || rowsFailed)) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (unannounced) refresh();
      else refreshRows();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [signedOut, unannounced, rowsFailed, refresh, refreshRows]);

  const filter = useCallback((next: { query?: string; loop?: string | null }) => setChosen((now) => ({ ...now, ...next, at: 0, rows: 0 })), []);
  const toPage = useCallback((at: number) => setChosen((now) => ({ ...now, at })), []);
  const showRows = useCallback((rows: number) => setChosen((now) => ({ ...now, rows })), []);
  const reset = useCallback(() => setChosen(FIRST_TASKS), []);
  const tasks: TaskList = {
    slice: drawn?.slice ?? wholeSlice(NOTHING, only, FIRST_TASKS),
    drawn: drawn?.state ?? FIRST_TASKS,
    chosen,
    waiting: slice === null || (paged && query !== chosen.query),
    rows: wanted === null || drawn === null ? null : { read: second.read, last: drawn.read },
    filter,
    toPage,
    showRows,
    reset,
    watch,
    find: (task) => findTask(task, first, answer, wanted?.also ?? []),
  };
  return { read, refresh, tasks };
}
