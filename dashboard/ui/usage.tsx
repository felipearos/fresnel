import { useMemo, useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, RotateCw, TriangleAlert, type LucideIcon } from "lucide-react";

import type {
  AccountUsageView,
  LoopSpendView,
  MachineSpendView,
  ModelSpendView,
  ProjectUsageReport,
  TaskCostView,
  TokenTotals,
  UsageReport,
} from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { compactTokens, usd } from "./usage-format";
import { providerBrand } from "./usagebar-brand";
import { localDay, providerOf, spendOverview, totalTokens, type SpendRange } from "./spend-model";
import { DayBreakdown, ModelBreakdown, ShareBar, SpendPanel } from "./spend-panel";
import { limitRows, rangeLabel, spendKpis, type LimitRow, type LimitWindow, type Tone } from "./usage-limits-model";
import { ProviderMark, Segmented, Tile } from "./usage-parts";
import { TONE_TEXT } from "./shell-parts";
import { page } from "./api";
import { usePreloadHref } from "./in-app-link";
import { IssueLink } from "./label";
import { Loading, SkeletonTable } from "./loading";
import { PageProse } from "./page-frame";
import { matchesQuery, paginate } from "./pager-model";
import { FacetSelect, Pager, SearchBox } from "./pager";
import { useTimeFormat } from "./use-reads";
import { Tip } from "./tip";

export { compactTokens, usd } from "./usage-format";

// A number formatter, not toLocaleString: the time-format guard bans that call.
const tokenCount = new Intl.NumberFormat();

/* ------------------------------------------------------------- formatting */

function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

const ago = (iso: string, nowMs: number): string => {
  const ms = nowMs - Date.parse(iso);
  return ms < 60_000 ? "just now" : `${span(ms)} ago`;
};

function codexTokens(models: ModelSpendView[]): TokenTotals {
  const totals: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const model of models) {
    if (providerOf(model.model) !== "codex") continue;
    for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const) totals[field] += model.tokens[field];
  }
  return totals;
}

function CodexUsage({ models }: { models: ModelSpendView[] }) {
  const tokens = codexTokens(models);
  const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return (
    <section aria-label="Codex token usage" className="space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">Codex tokens</h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Total" value={compactTokens(total)} />
        <Tile label="Input (uncached)" value={compactTokens(tokens.input)} />
        <Tile label="Output" value={compactTokens(tokens.output)} />
        <Tile label="Cache read" value={compactTokens(tokens.cacheRead)} />
      </div>
      <p className="text-xs text-muted-foreground">
        {total === 0 ? "No Codex usage recorded for this loop yet." : "Across all stages in this loop’s logs. Cached input is counted once. Codex does not report a dollar cost."}
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- limits */

const TONE_FILL: Record<Tone, string> = {
  good: "bg-status-good",
  warn: "bg-status-warn",
  bad: "bg-status-bad",
  neutral: "bg-muted-foreground/50",
};

const TONE_ICON: Record<Tone, LucideIcon | null> = {
  good: CircleCheck,
  warn: TriangleAlert,
  bad: CircleAlert,
  neutral: null,
};

const WINDOW_NAME: Record<string, string> = { five_hour: "5-hour", seven_day: "7-day" };

function LimitMeter({ window }: { window: LimitWindow }) {
  const tf = useTimeFormat();
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-medium">{window.label}</span>
        {window.percent === null ? (
          <span className="text-xs text-muted-foreground">no reading</span>
        ) : (
          <span className={cn("text-sm font-semibold tabular-nums", TONE_TEXT[window.tone])}>{window.percent}%</span>
        )}
      </div>
      <div
        // No reading is no value: only a window with a figure is a meter.
        {...(window.percent === null
          ? { "aria-hidden": true }
          : {
              role: "meter",
              "aria-label": `${window.label} usage`,
              "aria-valuemin": 0,
              "aria-valuemax": 100,
              "aria-valuenow": window.percent,
              "aria-valuetext":
                window.expectedPercent === null
                  ? `${window.percent}%`
                  : `${window.percent}%, ${Math.round(window.expectedPercent)}% expected by now`,
            })}
        className="relative h-1.5 rounded-full bg-muted"
      >
        {window.percent !== null && (
          <div className={cn("h-full rounded-full", TONE_FILL[window.tone])} style={{ width: `${window.percent}%` }} />
        )}
        {window.expectedPercent !== null && (
          <Tip content={`At an even pace it would be at ${Math.round(window.expectedPercent)}% by now`}>
            <div
              className="absolute -top-0.5 h-2.5 w-0.5 rounded-full bg-foreground/80"
              style={{ left: `calc(${window.expectedPercent}% - 1px)` }}
            />
          </Tip>
        )}
      </div>
      {(window.reset !== null || window.pace !== null) && (
        <p className="text-xs text-muted-foreground">
          {window.reset !== null && (
            <Tip content={window.resetsAt === null ? undefined : tf.stamp(window.resetsAt)}>
              <span>{window.reset}</span>
            </Tip>
          )}
          {window.reset !== null && window.pace !== null && " · "}
          {window.pace !== null && <span className={TONE_TEXT[window.paceTone]}>{window.pace}</span>}
        </p>
      )}
    </div>
  );
}

function LimitSource({ row, nowMs }: { row: LimitRow; nowMs: number }) {
  const tf = useTimeFormat();
  const source = row.source;
  if (source.kind === "none") return <>{source.text}</>;
  if (source.kind === "usagebar") {
    if (source.account === null && source.updatedAt === null) return null;
    return (
      <>
        {source.account}
        {source.account !== null && source.updatedAt !== null && " · "}
        {source.updatedAt !== null && (
          <Tip content={tf.stamp(source.updatedAt)}>
            <span>updated {ago(source.updatedAt, nowMs)}</span>
          </Tip>
        )}
      </>
    );
  }
  return (
    <>
      <Tip content={tf.stamp(source.at)}>
        <span>Reported {ago(source.at, nowMs)}</span>
      </Tip>{" "}
      by <span className="font-mono">{source.loop}</span>
      {source.project !== null && (
        <>
          {" "}
          in <span className="font-mono">{source.project}</span>
        </>
      )}
      {source.limitingWindow !== null && WINDOW_NAME[source.limitingWindow] && <> · the {WINDOW_NAME[source.limitingWindow]} window binds</>}
      {source.windowsAt !== null && source.windowsAt !== source.at && <> · figures from {ago(source.windowsAt, nowMs)}</>}
    </>
  );
}

function LimitRowItem({ row, nowMs }: { row: LimitRow; nowMs: number }) {
  const Icon = TONE_ICON[row.state.tone];
  const name = providerBrand(row.provider).name;
  return (
    <li className="space-y-3 py-3 first:pt-0 last:pb-0">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ProviderMark provider={row.provider} />
          <span className="text-sm">{name}</span>
          {row.plan !== null && (
            <Badge variant="outline" className="text-[11px]">
              {row.plan}
            </Badge>
          )}
          <span className={cn("ml-auto flex items-center gap-1 text-xs", TONE_TEXT[row.state.tone])}>
            {Icon !== null && <Icon className="size-3.5 shrink-0" aria-hidden />}
            {row.state.text}
          </span>
        </div>
        <p className="pl-6 text-xs text-muted-foreground md:truncate">
          <LimitSource row={row} nowMs={nowMs} />
        </p>
        {row.note !== null && (
          <p className={cn("flex items-start gap-1.5 pl-6 text-xs break-words", TONE_TEXT[row.note.tone])}>
            {(row.note.tone === "warn" || row.note.tone === "bad") && <TriangleAlert className="mt-px size-3.5 shrink-0" />}
            <span>{row.note.text}</span>
          </p>
        )}
      </div>
      {row.windows.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-4 pl-6 sm:grid-cols-2 lg:grid-cols-3">
          {row.windows.map((window, index) => (
            // Labels repeat when an extra limit shares a standard window's name.
            <LimitMeter key={`${index}:${window.label}`} window={window} />
          ))}
        </div>
      )}
    </li>
  );
}

/**
 * Every provider's limits in one card, a row each, as the Connectors page
 * lists a Slot's Connectors. The limits are the account's, so the card says
 * every project shares them, and a project whose logs could not be read says
 * so: a quiet project must never read as a healthy plan.
 */
function LimitsCard({ report, nowMs }: { report: ProjectUsageReport; nowMs: number }) {
  const tf = useTimeFormat();
  const account = report.account;
  const usagebar = report.usagebar;
  const daily = account?.daily ?? report.daily ?? [];
  const rows = limitRows({
    usagebar,
    harnessPlan: account === undefined ? report.plan : account.plan,
    across: account === undefined ? "loop" : "project",
    codexTokens: daily.some((day) => day.models.some((model) => providerOf(model.model) === "codex")),
    nameOf: (provider) => providerBrand(provider).name,
    nowMs,
  });
  const unread = account?.unread ?? [];
  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">
          Limits
          {account !== undefined && (
            <Badge variant="secondary" className="ml-2">
              Shared by every project
            </Badge>
          )}
        </CardTitle>
        {account !== undefined && (
          <CardDescription className="text-xs md:truncate" title={account.projects.join(", ")}>
            Claude's reading is the newest across {account.projects.length} project{account.projects.length === 1 ? "" : "s"}:{" "}
            {account.projects.join(", ") || "none"}
          </CardDescription>
        )}
        {usagebar !== undefined && (
          <CardAction className="text-xs text-muted-foreground">
            {usagebar.state === "read" ? (
              <Tip content={tf.stamp(usagebar.readAt)}>
                <span>UsageBar · read {ago(usagebar.readAt, nowMs)}</span>
              </Tip>
            ) : usagebar.state === "reading" ? (
              "Reading UsageBar…"
            ) : (
              "UsageBar not available"
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-3 px-5">
        <ul className="divide-y">
          {rows.map((row) => (
            <LimitRowItem key={row.provider} row={row} nowMs={nowMs} />
          ))}
        </ul>
        {usagebar?.state === "read" && usagebar.providers.length === 0 && (
          <p className="text-xs text-muted-foreground">UsageBar has no provider enabled; enable one there to see its limits here.</p>
        )}
        {usagebar?.state === "unavailable" && (
          <p className="text-xs text-muted-foreground">
            UsageBar is not available: {usagebar.why}. Install UsageBar and enable providers to see every provider's limits here.
          </p>
        )}
        {unread.length > 0 && (
          <details className="group rounded-lg border px-3 py-2 text-xs">
            <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
              <TriangleAlert className="mt-px size-3.5 shrink-0 text-status-warn" />
              <span className="flex-1">
                Not read: {unread.length === 1 ? "1 project's logs" : `${unread.length} projects' logs`}, so the Claude reading may
                be older than the newest one.
              </span>
              <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                Details
                <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <ul className="mt-2 space-y-1 pl-5.5 text-muted-foreground">
              {unread.map((entry) => (
                <li key={entry.project} className="break-words">
                  <span className="font-mono text-foreground">{entry.project}</span>: {entry.why}
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------------------------------------- tables */

function IssueCell({ task, repoUrl }: { task: TaskCostView; repoUrl: string | null }) {
  if (task.issue === null) {
    return (
      <Tip content="No ledger label names the issue these runs worked on">
        <span className="text-muted-foreground">No issue</span>
      </Tip>
    );
  }
  return (
    <span className="font-mono">
      <IssueLink repoUrl={repoUrl} issue={task.issue} />
    </span>
  );
}

/** Rows a page of the task table draws. */
const TASKS_PER_PAGE = 10;
const ALL_LOOPS = "__all__";

/** The first stages the factory's blue carries; any past these share the muted grey. */
const STAGE_COLORS = ["var(--factory-wait)", "var(--factory)", "var(--status-done)", "var(--status-info)"];

/** Each stage's colour, in the order the stages first appear, so a stage keeps its colour down the table. */
function stageColors(tasks: readonly TaskCostView[]): Map<string, string> {
  const colors = new Map<string, string>();
  for (const task of tasks) {
    for (const stage of task.stages) {
      if (!colors.has(stage.stage)) colors.set(stage.stage, STAGE_COLORS[colors.size] ?? "var(--muted-foreground)");
    }
  }
  return colors;
}

function StageSplit({ task, colors }: { task: TaskCostView; colors: Map<string, string> }) {
  const total = task.stages.reduce((sum, stage) => sum + Math.max(0, stage.costUsd), 0);
  if (task.stages.length === 0 || total <= 0) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Tip content={task.stages.map((stage) => `${stage.stage} ${usd(stage.costUsd)}`).join("\n")}>
      <span
        className="flex h-1.5 w-28 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={task.stages.map((stage) => `${stage.stage} ${usd(stage.costUsd)}`).join(", ")}
      >
        {task.stages.map((stage) => (
          <span
            key={stage.stage}
            className="h-full"
            style={{ width: `${(Math.max(0, stage.costUsd) / total) * 100}%`, backgroundColor: colors.get(stage.stage) }}
          />
        ))}
      </span>
    </Tip>
  );
}

function TaskTable({
  tasks,
  repoUrls,
  showLoop,
  nowMs,
}: {
  tasks: TaskCostView[];
  repoUrls: Record<string, string | null>;
  showLoop: boolean;
  nowMs: number;
}) {
  const tf = useTimeFormat();
  const [query, setQuery] = useState("");
  const [loop, setLoop] = useState(ALL_LOOPS);
  const [at, setAt] = useState(0);
  const colors = useMemo(() => stageColors(tasks), [tasks]);
  if (tasks.length === 0) return <p className="text-sm text-muted-foreground">No task has reported a cost yet.</p>;
  // A column every row leaves empty is noise: it shows only when a task has unpriced tokens.
  const unpriced = tasks.some((task) => task.unpricedTokens > 0);
  const loops = [...new Set(tasks.map((task) => task.loop))].sort();
  const matching = tasks.filter(
    (task) =>
      (loop === ALL_LOOPS || task.loop === loop) &&
      matchesQuery(
        query,
        task.issue,
        task.issue === null ? "no issue" : null,
        task.loop,
        ...task.stages.map((stage) => stage.stage),
        ...task.models.map((model) => model.model),
      ),
  );
  const shown = paginate(matching, at, TASKS_PER_PAGE);
  // A new filter starts from the first page: the reader is looking for something else now.
  const search = (next: string) => {
    setQuery(next);
    setAt(0);
  };
  const pick = (next: string) => {
    setLoop(next);
    setAt(0);
  };
  const filtered = query !== "" || loop !== ALL_LOOPS;
  const columns = 5 + (showLoop ? 1 : 0) + (unpriced ? 1 : 0);
  return (
    <div className="space-y-2">
      {/* Kept while a filter is on, so a refresh that shrinks the list never hides the way to clear it. */}
      {(tasks.length > TASKS_PER_PAGE || filtered) && (
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox value={query} onChange={search} placeholder="Issue, stage or model" label="Search tasks" />
          {showLoop && (loops.length > 1 || loop !== ALL_LOOPS) && (
            <FacetSelect
              label="Loop"
              every="All loops"
              value={loop === ALL_LOOPS ? null : loop}
              options={loops.map((name) => ({ value: name }))}
              onChange={(next) => pick(next ?? ALL_LOOPS)}
            />
          )}
          {filtered && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {matching.length} of {tasks.length} tasks
            </span>
          )}
        </div>
      )}
      <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5 max-md:pl-4">Task</TableHead>
              {showLoop && <TableHead>Loop</TableHead>}
              <TableHead className="text-right">Cost</TableHead>
              <TableHead>Where it went</TableHead>
              {unpriced && <TableHead className="text-right">Unpriced tokens</TableHead>}
              <TableHead className="text-right">Iterations</TableHead>
              <TableHead className="pr-5 max-md:pr-4 text-right">Last activity</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns} className="py-6 text-center text-xs text-muted-foreground">
                  No task matches.
                </TableCell>
              </TableRow>
            )}
            {shown.rows.map((task) => (
              <TableRow key={`${task.loop}:${task.issue ?? "none"}`}>
                <TableCell className="pl-5 max-md:pl-4">
                  <IssueCell task={task} repoUrl={repoUrls[task.loop] ?? null} />
                </TableCell>
                {showLoop && (
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Blobatar name={task.loop} className="size-4" />
                      {task.loop}
                    </span>
                  </TableCell>
                )}
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    {task.unreported && (
                      <Tip content="An iteration of this task has not reported its cost yet: it is still running, or ended without a final report.">
                        <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal text-status-info">
                          pending
                        </Badge>
                      </Tip>
                    )}
                    <span className="font-medium tabular-nums">{usd(task.costUsd)}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <StageSplit task={task} colors={colors} />
                </TableCell>
                {unpriced && (
                  <TableCell className="text-right text-xs tabular-nums">
                    {task.unpricedTokens === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <Tip
                        content={task.models
                          .filter((model) => model.costUsd === null)
                          .map((model) => `${model.model}: ${tokenCount.format(totalTokens(model))} tokens`)
                          .join("\n")}
                      >
                        <span>{compactTokens(task.unpricedTokens)}</span>
                      </Tip>
                    )}
                  </TableCell>
                )}
                <TableCell className="text-right tabular-nums">{task.iterations}</TableCell>
                <Tip content={tf.stamp(task.lastAt)}>
                  <TableCell className="pr-5 max-md:pr-4 text-right text-xs text-muted-foreground">
                    {ago(task.lastAt, nowMs)}
                  </TableCell>
                </Tip>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {[...colors].map(([stage, color]) => (
            <span key={stage} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-2 rounded-full" style={{ backgroundColor: color }} />
              {stage}
            </span>
          ))}
        </span>
        <Pager page={shown} onPage={setAt} noun="tasks" className="ml-auto" />
      </div>
    </div>
  );
}

function ModelTable({ models }: { models: ModelSpendView[] }) {
  if (models.length === 0) return <p className="text-sm text-muted-foreground">No model usage recorded.</p>;
  return (
    <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-5 max-md:pl-4">Model</TableHead>
            <TableHead className="text-right">Reported cost</TableHead>
            <TableHead className="text-right">Input</TableHead>
            <TableHead className="text-right">Output</TableHead>
            <TableHead className="text-right">Cache read</TableHead>
            <TableHead className="pr-5 max-md:pr-4 text-right">Cache write</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {models.map((model) => (
            <TableRow key={model.model}>
              <TableCell className="pl-5 max-md:pl-4 font-mono text-xs">{model.model}</TableCell>
              <TableCell className="text-right tabular-nums">
                {model.costUsd === null ? (
                  <Tip content="This harness reports tokens but no cost">
                    <span className="text-xs text-muted-foreground">not reported</span>
                  </Tip>
                ) : (
                  usd(model.costUsd)
                )}
              </TableCell>
              <TableCell className="text-right text-xs tabular-nums">{compactTokens(model.tokens.input)}</TableCell>
              <TableCell className="text-right text-xs tabular-nums">{compactTokens(model.tokens.output)}</TableCell>
              <TableCell className="text-right text-xs tabular-nums">{compactTokens(model.tokens.cacheRead)}</TableCell>
              <TableCell className="pr-5 max-md:pr-4 text-right text-xs tabular-nums">{compactTokens(model.tokens.cacheWrite)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const codexTotal = (loop: LoopSpendView): number =>
  loop.models.filter((model) => providerOf(model.model) === "codex").reduce((sum, model) => sum + totalTokens(model), 0);

function LoopSpendTable({ loops, navigate }: { loops: LoopSpendView[]; navigate: (path: string) => void }) {
  const sorted = [...loops].sort((left, right) => right.costUsd - left.costUsd || right.last7d - left.last7d);
  const preloadHref = usePreloadHref();
  if (sorted.length === 0) return <p className="text-sm text-muted-foreground">No loop has reported a cost yet.</p>;
  const top = Math.max(0, ...sorted.map((loop) => loop.costUsd));
  // Columns every loop leaves at zero are noise: each shows once a loop has something in it.
  const codex = sorted.some((loop) => codexTotal(loop) > 0);
  const unpriced = sorted.some((loop) => loop.unpricedTokens > 0);
  return (
    <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-5 max-md:pl-4">Loop</TableHead>
            <TableHead>All logs</TableHead>
            <TableHead className="text-right">Last 7 days</TableHead>
            <TableHead className="text-right">Runs</TableHead>
            <TableHead className={cn("text-right", !codex && !unpriced && "pr-5 max-md:pr-4")}>Per run</TableHead>
            {codex && <TableHead className={cn("text-right", !unpriced && "pr-5 max-md:pr-4")}>Codex tokens</TableHead>}
            {unpriced && <TableHead className="pr-5 max-md:pr-4 text-right">Unpriced tokens</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((loop) => {
            const href = `/loops/${encodeURIComponent(loop.loop)}`;
            return (
              <TableRow key={loop.loop}>
                <TableCell className="pl-5 max-md:pl-4">
                  <a
                    href={page(href)}
                    className="flex items-center gap-2 underline-offset-4 hover:underline"
                    onPointerEnter={() => preloadHref(page(href))}
                    onFocus={() => preloadHref(page(href))}
                    onClick={(event) => {
                      event.preventDefault();
                      navigate(href);
                    }}
                  >
                    <Blobatar name={loop.loop} className="size-4" />
                    {loop.loop}
                  </a>
                </TableCell>
                <TableCell>
                  <ShareBar value={loop.costUsd} top={top} />
                </TableCell>
                <TableCell className={cn("text-right tabular-nums", loop.last7d === 0 && "text-muted-foreground")}>
                  {loop.last7d === 0 ? "—" : usd(loop.last7d)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{loop.runs}</TableCell>
                <TableCell className={cn("text-right text-xs text-muted-foreground tabular-nums", !codex && !unpriced && "pr-5 max-md:pr-4")}>
                  {loop.runs === 0 ? "—" : usd(loop.costUsd / loop.runs)}
                </TableCell>
                {codex && (
                  <TableCell className={cn("text-right text-xs tabular-nums", !unpriced && "pr-5 max-md:pr-4")}>{compactTokens(codexTotal(loop))}</TableCell>
                )}
                {unpriced && (
                  <TableCell className="pr-5 max-md:pr-4 text-right text-xs tabular-nums">
                    {loop.unpricedTokens === 0 ? <span className="text-muted-foreground">—</span> : compactTokens(loop.unpricedTokens)}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function ProjectSpendTable({ account }: { account: AccountUsageView }) {
  const sorted = [...account.projectSpend].sort(
    (left, right) => right.spend.last7d - left.spend.last7d || right.spend.total - left.spend.total,
  );
  if (sorted.length === 0) return <p className="text-sm text-muted-foreground">No project's logs could be read.</p>;
  const top = Math.max(0, ...sorted.map(({ spend }) => spend.last7d));
  return (
    <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-5 max-md:pl-4">Project</TableHead>
            <TableHead>Last 7 days</TableHead>
            <TableHead className="text-right">Last 5 hours</TableHead>
            <TableHead className="text-right">Last 24 hours</TableHead>
            <TableHead className="pr-5 max-md:pr-4 text-right">All logs</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map(({ project, spend }) => (
            <TableRow key={project}>
              <TableCell className="pl-5 max-md:pl-4 font-mono text-xs">{project}</TableCell>
              <TableCell>
                <ShareBar value={spend.last7d} top={top} />
              </TableCell>
              <TableCell className="text-right tabular-nums">{usd(spend.last5h)}</TableCell>
              <TableCell className="text-right tabular-nums">{usd(spend.last24h)}</TableCell>
              <TableCell className="pr-5 max-md:pr-4 text-right tabular-nums">{usd(spend.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const COST_NOTE =
  "Costs are reported by the runners. Tokens without a reported cost, including Codex tokens, are shown as unpriced.";

const INTRO = "What the loops cost, and how close each plan is to its limit.";

const TASKS_CAPTION = "One issue in one loop, from the usage ledger's step labels · all logs";

const MACHINE_NOTE =
  "Every Claude and Codex session on this machine, loops or not, as UsageBar's cost view reads it: an estimate, priced as if billed at full API rates.";

/* --------------------------------------------------------------- overview */

export type SpendScope = "project" | "all" | "machine";

function ScopeSwitch({
  scope,
  onScope,
  projects,
  machine,
}: {
  scope: SpendScope;
  onScope: (scope: SpendScope) => void;
  /** Whether the server reads every project, so All projects means something. */
  projects: boolean;
  /** Whether the server has a UsageBar cost reader. */
  machine: boolean;
}) {
  const options: { value: SpendScope; label: string; title?: string }[] = [{ value: "project", label: "This project" }];
  if (projects) options.push({ value: "all", label: "All projects" });
  if (machine) {
    options.push({
      value: "machine",
      label: "This machine",
      title: "Every Claude and Codex session on this host, as UsageBar's cost view reads it",
    });
  }
  return <Segmented label="Spend scope" options={options} value={scope} onChange={onScope} />;
}

/**
 * The machine scope before UsageBar's cost view lands: its first read scans
 * every session log and takes minutes, so the card says so rather than
 * showing an empty chart.
 */
function MachineSpendPending({ view }: { view: Exclude<MachineSpendView, { state: "read" }> }) {
  return (
    <Card className="gap-3 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Spend</CardTitle>
        <CardDescription>
          {view.state === "reading" ? (
            <>
              Reading this machine's spend with <span className="font-mono">codexbar cost</span>. It scans every session
              log, which takes a couple of minutes; this card fills in on its own when it's done.
            </>
          ) : (
            <span className="inline-flex items-start gap-1.5 text-status-warn">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              This machine's spend could not be read: {view.why}
            </span>
          )}
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

type BreakdownTab = "tasks" | "loops" | "projects" | "models" | "days";

/**
 * The page's tables in one card, a tab each, as Automations draws its
 * Automations and Runs: the project's tasks and loops (or every project), and
 * the Spend range's models and days.
 */
function Breakdown({
  tabs,
  captions,
  children,
}: {
  tabs: { value: BreakdownTab; label: string; count?: number }[];
  captions: Partial<Record<BreakdownTab, string>>;
  children: Partial<Record<BreakdownTab, React.ReactNode>>;
}) {
  const [chosen, setChosen] = useState<BreakdownTab>(tabs[0]!.value);
  // A scope switch can drop the chosen tab: fall back to the first.
  const tab = tabs.some((entry) => entry.value === chosen) ? chosen : tabs[0]!.value;
  return (
    <Card className="gap-0 py-5 shadow-none">
      <Tabs value={tab} onValueChange={(value) => setChosen(value as BreakdownTab)} className="gap-4">
        <div className="flex flex-wrap items-center gap-2 px-5 max-md:px-0">
          <TabsList>
            {tabs.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value}>
                {entry.label}
                {entry.count !== undefined && <span className="text-xs font-normal text-muted-foreground tabular-nums">{entry.count}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
          {captions[tab] !== undefined && <span className="ml-auto text-xs text-muted-foreground">{captions[tab]}</span>}
        </div>
        {tabs.map((entry) => (
          <TabsContent key={entry.value} value={entry.value} className="px-5 max-md:px-0">
            {children[entry.value]}
          </TabsContent>
        ))}
      </Tabs>
    </Card>
  );
}

/**
 * The Usage page: every provider's limits, then spend over the range the
 * operator picks — this project's loops, every project's, or every session on
 * the machine — with its breakdown in one tabbed card.
 */
export function UsageOverview({
  report,
  repoUrls,
  navigate,
  onRefresh,
}: {
  report: ProjectUsageReport;
  repoUrls: Record<string, string | null>;
  navigate: (path: string) => void;
  onRefresh?: () => void;
}) {
  const nowMs = Date.parse(report.generatedAt);
  const [scope, setScope] = useState<SpendScope>("project");
  const [range, setRange] = useState<SpendRange>(30);
  const account = report.account;
  const all = scope === "all" && account !== undefined;
  const machineSpend = report.machineSpend;
  const machine = scope === "machine" && machineSpend !== undefined;
  const daily = machine ? (machineSpend.state === "read" ? machineSpend.daily : []) : all ? account.daily : (report.daily ?? []);
  const today = localDay(report.generatedAt);
  const ov = useMemo(() => spendOverview(daily, range, today), [daily, range, today]);
  const kpis = spendKpis(ov, machine ? null : all ? account.spend : report.spend, machine);
  const scopeLabel = machine
    ? `Every session on this machine${machineSpend.state === "read" ? ` · read ${ago(machineSpend.readAt, nowMs)}` : ""} · * at full API rates`
    : all
      ? `Every project's loops · ${account.projectSpend.length} project${account.projectSpend.length === 1 ? "" : "s"}`
      : `This project's loops · ${report.sources.results} runs in ${report.sources.files} files`;
  const rangeCaption = `${rangeLabel(range)} · ${machine ? "this machine" : all ? "all projects" : "this project"}`;

  const tabs: { value: BreakdownTab; label: string; count?: number }[] = machine
    ? []
    : all
      ? [{ value: "projects", label: "Projects", count: account.projectSpend.length }]
      : [
          { value: "tasks", label: "Tasks", count: report.tasks.length },
          { value: "loops", label: "Loops", count: report.loops.length },
        ];
  tabs.push({ value: "models", label: "Models", count: ov.models.length }, { value: "days", label: "Days", count: ov.activeDays.length });

  return (
    <section className="space-y-4" aria-label="Usage">
      <div className="flex flex-wrap items-center gap-3">
        <PageProse className="text-sm text-muted-foreground" text={INTRO} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {(account !== undefined || machineSpend !== undefined) && (
            <ScopeSwitch scope={scope} onScope={setScope} projects={account !== undefined} machine={machineSpend !== undefined} />
          )}
          {onRefresh !== undefined && (
            <Button size="sm" variant="outline" onClick={onRefresh}>
              <RotateCw className="size-3.5" />
              Refresh
            </Button>
          )}
        </div>
      </div>

      <LimitsCard report={report} nowMs={nowMs} />

      {machine && machineSpend.state !== "read" ? (
        <MachineSpendPending view={machineSpend} />
      ) : (
        <>
          <SpendPanel ov={ov} kpis={kpis} range={range} onRange={setRange} scopeLabel={scopeLabel} note={machine ? MACHINE_NOTE : COST_NOTE} />
          <Breakdown
            tabs={tabs}
            captions={{
              tasks: TASKS_CAPTION,
              loops: "Each loop's reported cost · all logs",
              projects: "Each project's reported cost, from its own loops' logs",
              models: rangeCaption,
              days: rangeCaption,
            }}
          >
            {{
              tasks: <TaskTable tasks={report.tasks} repoUrls={repoUrls} showLoop nowMs={nowMs} />,
              loops: <LoopSpendTable loops={report.loops} navigate={navigate} />,
              ...(account === undefined ? {} : { projects: <ProjectSpendTable account={account} /> }),
              models: <ModelBreakdown ov={ov} />,
              days: <DayBreakdown ov={ov} />,
            }}
          </Breakdown>
        </>
      )}
    </section>
  );
}

/** The task table's headings before any task is read: the columns every report draws. */
const TASK_COLUMNS = ["Task", "Loop", "Cost", "Where it went", "Iterations", "Last activity"] as const;

/** The trailing windows the Spend strip reads for this project at the 30-day range the page opens on. */
const KPI_LABELS = [rangeLabel(30), "Last 7 days", "Last 24 hours", "Last 5 hours"] as const;

/**
 * The Usage page before its report answers: the intro, the Limits and Spend
 * card titles, the Spend strip's labels and the breakdown's tabs and task
 * headings are known without it, so they draw at once and only the readings
 * wait. It takes this project's shape, the scope the page opens on: which
 * other scopes exist (and so the scope switch) is in the report.
 */
export function UsageLoading() {
  return (
    <section className="space-y-4" aria-label="Usage">
      <div className="flex flex-wrap items-center gap-3">
        <PageProse className="text-sm text-muted-foreground" text={INTRO} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Disabled, not hidden: a refresh has nothing to do until the first read lands. */}
          <Button size="sm" variant="outline" disabled>
            <RotateCw className="size-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      <Card className="gap-4 py-5 shadow-none">
        <CardHeader className="px-5">
          <CardTitle className="text-sm">Limits</CardTitle>
        </CardHeader>
        <CardContent className="px-5">
          {/* A row per provider, its meters beneath it, as LimitRowItem lays them out. */}
          <Loading label="Loading limits…" className="divide-y">
            {[0, 1].map((row) => (
              <div key={row} className="space-y-3 py-3 first:pt-0 last:pb-0">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <Skeleton className="size-4 shrink-0 rounded-full" />
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="ml-auto h-3 w-28" />
                  </div>
                  <Skeleton className="ml-6 h-3 w-48" />
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-4 pl-6 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1].map((meter) => (
                    <div key={meter} className="space-y-1.5">
                      <Skeleton className="h-3 w-20" />
                      <Skeleton className="h-1.5 w-full rounded-full" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </Loading>
        </CardContent>
      </Card>

      <Card className="gap-5 py-5 shadow-none">
        <CardHeader className="px-5">
          <CardTitle className="text-sm">Spend</CardTitle>
          <CardDescription>This project's loops</CardDescription>
          <CardAction>
            <Skeleton className="h-8 w-56 rounded-md" />
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-5 px-5">
          <Loading label="Loading spend…" className="space-y-5">
            <div className="grid grid-cols-2 overflow-hidden rounded-lg border md:grid-cols-[1.4fr_1fr_1fr_1fr]">
              {KPI_LABELS.map((label, index) => (
                <div
                  key={label}
                  className={cn(
                    "min-w-0 px-4 py-3",
                    index % 2 === 1 && "border-l",
                    index >= 2 && "border-t md:border-t-0",
                    index >= 1 && "md:border-l",
                  )}
                >
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <Skeleton className={cn("mt-1.5", index === 0 ? "h-7 w-24" : "h-6 w-20")} />
                </div>
              ))}
            </div>
            <div className="space-y-3">
              <h3 className="text-xs font-medium text-muted-foreground">Daily cost</h3>
              <Skeleton className="h-40 w-full" />
            </div>
          </Loading>
        </CardContent>
      </Card>

      <Card className="gap-0 py-5 shadow-none">
        {/* The tabs this project's breakdown opens with; they switch once there are rows to switch between. */}
        <Tabs value="tasks" className="gap-4">
          <div className="flex flex-wrap items-center gap-2 px-5 max-md:px-0">
            <TabsList>
              {["Tasks", "Loops", "Models", "Days"].map((label) => (
                <TabsTrigger key={label} value={label.toLowerCase()} disabled>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <span className="ml-auto text-xs text-muted-foreground">{TASKS_CAPTION}</span>
          </div>
          <TabsContent value="tasks" className="px-5 max-md:px-0">
            <SkeletonTable columns={TASK_COLUMNS} rows={5} className="-mx-5 rounded-none border-x-0 border-b-0 max-md:mx-0" />
          </TabsContent>
        </Tabs>
      </Card>
    </section>
  );
}

/** One loop's usage: its spend and what each of its tasks cost. */
export function LoopUsage({ report, loop, repoUrl }: { report: UsageReport; loop: string; repoUrl: string | null }) {
  const nowMs = Date.parse(report.generatedAt);
  const spend = report.loops.find((entry) => entry.loop === loop);
  const tasks = report.tasks.filter((task) => task.loop === loop);
  return (
    <Card className="gap-4 py-5 shadow-none md:col-span-2">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Usage</CardTitle>
        <CardDescription>{COST_NOTE}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 px-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="Last 7 days" value={usd(spend?.last7d ?? 0)} />
          <Tile label="All logs" value={usd(spend?.costUsd ?? 0)} />
          <Tile label="Runs with a cost" value={String(spend?.runs ?? 0)} />
          <Tile label="Unpriced tokens" value={compactTokens(spend?.unpricedTokens ?? 0)} />
        </div>
        <CodexUsage models={spend?.models ?? []} />
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">Cost per task</h3>
          <TaskTable tasks={tasks} repoUrls={{ [loop]: repoUrl }} showLoop={false} nowMs={nowMs} />
        </div>
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">By model</h3>
          <ModelTable models={spend?.models ?? []} />
        </div>
      </CardContent>
    </Card>
  );
}
