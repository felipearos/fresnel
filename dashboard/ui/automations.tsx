/**
 * The Automations page: the machine's scheduled loop actions and agent
 * prompts, in two tabs: the automations, grouped Active and Paused, and their
 * recent runs, under the last day's and week's successes and failures. The
 * editor creates one, from scratch or a template, or edits one: a dialog, or on
 * a phone a full-height sheet (#1046), two layouts over one draft and one set
 * of fields. The sheet folds the timezone, grace, precheck and worktree into
 * More options, which opens by itself when a save fails on one of them.
 *
 * Under 768 px the lists are rows and sheets (`automations-phone.tsx`, #1047);
 * the reads, what is shown, the editor and the answers are held here for both.
 *
 * An automation belongs to the machine, not a project: it reaches one project
 * or every one, so it lives in the Factory's Settings. It opens on every
 * automation unless `opening` narrows it; the filter changes that.
 *
 * Every write goes through `/api/automations*`, which runs the harness's
 * `automations.ts`; its systemd user timer fires them whether or not this
 * page is open. Local only, like the routes. Every decision is in
 * `automations-model.ts`; this file only draws.
 */
import { useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  ChevronRight,
  CircleAlert,
  Copy,
  EllipsisVertical,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";

import {
  AUTOMATION_LOOP_OPS,
  AUTOMATION_RUNNERS,
  type AutomationRunView,
  type AutomationView,
  type AutomationsView,
} from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { isRemote } from "./api";
import { ChipInput } from "./chip-input";
import { AnswerLine, useCommand } from "./command";
import { noticeText } from "./command-model";
import {
  ALL_PROJECTS_LABEL,
  GRACE_OPTIONS,
  LOOP_OP_HINTS,
  LOOP_OP_LABELS,
  PRECHECK_TIMEOUTS,
  PRESET_LABELS,
  RUN_STATUS_LABELS,
  RUN_STATUS_TONES,
  RUNNER_LABELS,
  SCHEDULE_PRESETS,
  TEMPLATES,
  WEEKDAY_NAMES,
  actionLabel,
  cronOf,
  describeSchedule,
  draftOf,
  emptyDraft,
  filterAutomations,
  filterRuns,
  groupAutomations,
  isMoreOptionsProblem,
  lastRunLabel,
  moreOptionsSummary,
  nextRunLabel,
  runStats,
  scopeFilterOf,
  scopeFilterValue,
  repositoryChoices,
  specOf,
  workspaceLabel,
  type AutomationDraft,
  type ScheduleForm,
  type SchedulePreset,
  type ScopeFilter,
} from "./automations-model";
import { AutomationSheets, AutomationsOnPhone, useAutomationSheets, type AutomationsShown, type AutomationsTab, type Said } from "./automations-phone";
import { copyText } from "./copy-text";
import { Quiet } from "./label";
import { SkeletonTable } from "./loading";
import { PageProse, useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { LOCAL_ONLY } from "./remote-model";
import { Dot } from "./shell-parts";
import { useAutomations, useProjectRepos, useProjects, useTimeFormat } from "./use-reads";
import { Tip } from "./tip";

const SAVE = "/api/automations";
const REMOVE = "/api/automations/remove";
const ENABLED = "/api/automations/enabled";
const RUN = "/api/automations/run";

export function AutomationsPage({ project, opening }: { project: string; opening?: ScopeFilter }) {
  // The routes are local only: the automations and their timer live on the machine.
  if (isRemote()) return <Quiet>{LOCAL_ONLY}</Quiet>;
  return <Automations project={project} opening={opening ?? { kind: "every" }} />;
}

function Automations({ project, opening }: { project: string; opening: ScopeFilter }) {
  const { read, refresh, busy } = useAutomations();
  useOldData(oldDataOf(read));
  const projectsRead = useProjects().read;
  const projects = projectsRead.state === "loading" ? [] : (projectsRead.data?.projects.map((entry) => entry.id) ?? []);
  const [shown, setShown] = useState<AutomationsShown>({ tab: "automations", filter: opening, query: "", chosen: { automations: null, runs: null } });
  const show = (next: Partial<AutomationsShown>) => setShown((last) => ({ ...last, ...next }));
  const { tab, filter, query } = shown;
  const [editing, setEditing] = useState<AutomationDraft | null>(null);
  const [said, setSaid] = useState<Said>(null);
  // Read here, not in the editor, so both ways to open one get the same form.
  const phone = useIsMobile();
  const sheets = useAutomationSheets({
    onSaid: setSaid,
    onSent: refresh,
    onRuns: (name) => setShown((last) => ({ ...last, tab: "runs", query: name, chosen: { ...last.chosen, runs: null } })),
  });
  const nowMs = Date.now();

  const loading = read.state === "loading";
  // `null` only while the first read is out: the intro, the buttons, the tabs
  // and the filters draw at once, and placeholders hold the table and figures.
  const view: AutomationsView | null = loading ? null : read.data;
  const unread = loading || view !== null ? null : read.state === "error" ? read.message : "no answer";
  if (unread !== null && !phone) {
    return <Quiet>The automations could not be read ({unread}). They are read on the machine running the loops.</Quiet>;
  }
  const stale = view !== null && read.state === "error" ? read.message : null;
  const projectIds = [...new Set([project, ...projects])];
  const onNew = () => setEditing(emptyDraft(project));

  return (
    <div className="space-y-4">
      {phone ? (
        <AutomationsOnPhone
          view={view}
          unread={unread}
          stale={stale}
          said={said}
          projects={projectIds}
          shown={shown}
          onShow={show}
          busy={busy}
          onRefresh={refresh}
          onNew={onNew}
          sheets={sheets}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <PageProse className="mr-auto max-w-prose text-xs text-muted-foreground" text="They run on this machine whether or not this page is open." />
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={refresh} aria-label="Refresh">
              <RotateCw className={cn("size-3.5", busy && "animate-spin")} />
            </Button>
            {/* Not before the list lands: a draft started blind could duplicate
                one the page has not drawn yet, and its project picker would
                offer only this project. */}
            <Button size="sm" disabled={loading} onClick={onNew}>
              <Plus className="size-3.5" />
              New automation
            </Button>
          </div>

          {view !== null && !view.timer.active && <TimerBanner command={view.timer.installCommand} />}
          {view !== null && view.problem !== null && <p className="text-sm text-status-bad">{view.problem}</p>}
          {stale !== null && <p className="text-xs text-status-warn">The last refresh failed ({stale}); this is the list from the read before it.</p>}
          {said !== null && <AnswerLine answer={said} className={cn("text-sm", said.ok ? "text-muted-foreground" : "text-status-bad")}>{said.text}</AnswerLine>}

          <Tabs value={tab} onValueChange={(value) => show({ tab: value as AutomationsTab })}>
            <div className="flex flex-wrap items-center gap-2">
              <TabsList>
                <TabsTrigger value="automations">Automations</TabsTrigger>
                <TabsTrigger value="runs">Runs</TabsTrigger>
              </TabsList>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Select value={scopeFilterValue(filter)} onValueChange={(value) => show({ filter: scopeFilterOf(value) })}>
                  <SelectTrigger size="sm" className="w-48" aria-label="Show automations of">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="every">Every automation</SelectItem>
                    <SelectItem value="global">{ALL_PROJECTS_LABEL} only</SelectItem>
                    {projectIds.map((id) => (
                      <SelectItem key={id} value={scopeFilterValue({ kind: "project", project: id })}>
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(event) => show({ query: event.target.value })}
                    placeholder={tab === "runs" ? "Search runs…" : "Search…"}
                    className="h-8 w-48 pl-7"
                    aria-label="Search"
                  />
                </div>
              </div>
            </div>
            <TabsContent value="automations" className="mt-3">
              {view === null ? (
                <SkeletonTable columns={AUTOMATION_COLUMNS} rows={4} className="rounded-none border-0" />
              ) : (
                <AutomationsTable
                  automations={filterAutomations(view.automations, filter, query)}
                  nowMs={nowMs}
                  onEdit={(automation) => setEditing(draftOf(automation))}
                  onSaid={(next) => {
                    setSaid(next);
                    refresh();
                  }}
                />
              )}
            </TabsContent>
            <TabsContent value="runs" className="mt-3 space-y-3">
              <RunStatsCards runs={view === null ? null : filterRuns(view.runs, view.automations, filter, "")} nowMs={nowMs} />
              {view === null ? (
                <SkeletonTable columns={RUN_COLUMNS} rows={4} className="rounded-none border-0" />
              ) : (
                <RunsTable runs={filterRuns(view.runs, view.automations, filter, query)} />
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
      <AutomationSheets view={view} unread={unread} control={sheets} onEdit={(automation) => setEditing(draftOf(automation))} />

      {editing !== null && (
        <AutomationDialog
          draft={editing}
          phone={phone}
          projects={projectIds}
          onClose={() => setEditing(null)}
          onSaved={(name, created) => {
            const { id } = editing;
            setEditing(null);
            const answer = { ok: true, text: created ? `Created “${name}”. It runs automatically until paused.` : `Saved “${name}”.` };
            // Saved from its sheet, it is answered there; a new one has none yet, nor has the desktop's.
            if (id !== null && sheets.automation.isOpen) sheets.tell({ id, name }, answer);
            else setSaid(answer);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function TimerBanner({ command }: { command: string }) {
  // null: nothing to say; false: the copy failed.
  const [copied, setCopied] = useState<boolean | null>(null);
  // "Copied" stays; a failure fades, so a second failed click says so again.
  useEffect(() => {
    if (copied !== false) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-status-warn/40 bg-status-warn/5 px-3 py-2 text-sm">
      <CircleAlert className="size-4 shrink-0 text-status-warn" />
      <span>The scheduler timer isn't running — automations won't fire.</span>
      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{command}</code>
      <Button
        size="sm"
        variant="ghost"
        className="h-7"
        onClick={() => void copyText(command).then(setCopied)}
      >
        <Copy className="size-3.5" />
        {copied === null ? "Copy" : copied ? "Copied" : "Copy failed"}
      </Button>
    </div>
  );
}

/* ---------------------------------------------------------- automations */

/** The automations table's headings, shared with its placeholder so the two cannot drift. */
const AUTOMATION_COLUMNS = ["Name", "Project", "Action", "Next run", "Last run"] as const;

function AutomationsTable({
  automations,
  nowMs,
  onEdit,
  onSaid,
}: {
  automations: AutomationView[];
  nowMs: number;
  onEdit: (automation: AutomationView) => void;
  onSaid: (said: Said) => void;
}) {
  const groups = groupAutomations(automations);
  if (groups.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">
        <CalendarClock className="size-5" />
        No automations here yet. Create one, or start from a template in the editor.
      </div>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {AUTOMATION_COLUMNS.map((column) => (
            <TableHead key={column}>{column}</TableHead>
          ))}
          <TableHead className="w-10">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {groups.map((group) => [
          <TableRow key={`group-${group.title}`} className="hover:bg-transparent">
            <TableCell colSpan={6} className="pt-4 pb-1 text-xs font-medium text-muted-foreground">
              {group.title} · {group.automations.length}
            </TableCell>
          </TableRow>,
          ...group.automations.map((automation) => (
            <AutomationRow key={automation.id} automation={automation} nowMs={nowMs} onEdit={onEdit} onSaid={onSaid} />
          )),
        ])}
      </TableBody>
    </Table>
  );
}

function AutomationRow({
  automation,
  nowMs,
  onEdit,
  onSaid,
}: {
  automation: AutomationView;
  nowMs: number;
  onEdit: (automation: AutomationView) => void;
  onSaid: (said: Said) => void;
}) {
  const command = useCommand(SAVE);
  const [deleting, setDeleting] = useState(false);
  const last = automation.lastRun;
  const act = async (path: typeof REMOVE | typeof ENABLED | typeof RUN, body: unknown, done: string): Promise<boolean> => {
    const result = await command.send(body, {}, path);
    onSaid(result.ok ? { ok: true, text: done } : { ok: false, text: noticeText(result.error) });
    return result.ok;
  };
  return (
    <TableRow className={cn(!automation.enabled && "text-muted-foreground")}>
      <TableCell>
        <button type="button" className="text-left" onClick={() => onEdit(automation)}>
          <div className="font-medium text-foreground">{automation.name}</div>
          <Tip content={`${automation.schedule} (${automation.timezone})`}>
            <div className="text-xs text-muted-foreground">
              {describeSchedule(automation.schedule)}
            </div>
          </Tip>
        </button>
      </TableCell>
      <TableCell>
        {automation.project === null ? <Badge variant="secondary">{ALL_PROJECTS_LABEL}</Badge> : <span>{automation.project}</span>}
      </TableCell>
      <TableCell className="max-w-56 truncate" title={automation.action.kind === "prompt" ? automation.action.prompt : undefined}>
        {actionLabel(automation.action)}
      </TableCell>
      <Tip content={automation.nextRunAt}>
        <TableCell>
          <span className="inline-flex items-center gap-1.5">
            {!automation.enabled && <Pause className="size-3" />}
            {nextRunLabel(automation, nowMs)}
          </span>
        </TableCell>
      </Tip>
      <Tip content={last?.summary}>
        <TableCell>
          {last === null ? (
            <span className="text-muted-foreground">Never</span>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <Dot tone={RUN_STATUS_TONES[last.status]} pulse={last.status === "running"} />
              {lastRunLabel(last, nowMs)}
            </span>
          )}
        </TableCell>
      </Tip>
      <TableCell>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label={`Actions for ${automation.name}`} disabled={command.disabled || command.pending}>
              <EllipsisVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void act(RUN, { id: automation.id }, `Started a run of “${automation.name}”.`)}>
              <Play />
              Run now
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                void act(
                  ENABLED,
                  { id: automation.id, enabled: !automation.enabled },
                  automation.enabled ? `Paused “${automation.name}”.` : `Resumed “${automation.name}”.`,
                )
              }
            >
              {automation.enabled ? <Pause /> : <Play />}
              {automation.enabled ? "Pause" : "Resume"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onEdit(automation)}>
              <Pencil />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
              <Trash2 />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={deleting} onOpenChange={setDeleting}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete “{automation.name}”?</DialogTitle>
              <DialogDescription>
                It stops running. Its past runs stay listed; a run in progress finishes.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleting(false)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={command.pending}
                onClick={async () => {
                  if (await act(REMOVE, { id: automation.id }, `Deleted “${automation.name}”.`)) setDeleting(false);
                }}
              >
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

/* ----------------------------------------------------------------- runs */

/** `runs` is null while the first read is out: the labels draw, a placeholder holds each figure rather than a zero. */
function RunStatsCards({ runs, nowMs }: { runs: AutomationRunView[] | null; nowMs: number }) {
  const stats = runs === null ? null : runStats(runs, nowMs);
  const cards = [
    { label: "Successful · 24h", value: stats?.done24h ?? null, bad: false },
    { label: "Failed · 24h", value: stats?.failed24h ?? null, bad: true },
    { label: "Successful · 7d", value: stats?.done7d ?? null, bad: false },
    { label: "Failed · 7d", value: stats?.failed7d ?? null, bad: true },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {cards.map((card) => (
        <Card key={card.label} data-item-card className="py-3">
          <CardContent className="px-4">
            <div className="text-xs text-muted-foreground">{card.label}</div>
            {card.value === null ? (
              <Skeleton className="my-1 h-6 w-10" />
            ) : (
              <div className={cn("text-2xl font-semibold tabular-nums", card.bad && card.value > 0 && "text-status-bad")}>{card.value}</div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** The runs table's headings, shared with its placeholder. */
const RUN_COLUMNS = ["Run", "Automation", "Result", "Workspace"] as const;

function RunsTable({ runs }: { runs: AutomationRunView[] }) {
  const tf = useTimeFormat();
  if (runs.length === 0) return <Quiet>No runs yet.</Quiet>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {RUN_COLUMNS.map((column) => (
            <TableHead key={column}>{column}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => (
          <TableRow key={run.id}>
            <TableCell className="align-top">
              <div className="font-medium">
                Run #{run.number}
                {run.trigger === "manual" && <span className="ml-1.5 text-xs font-normal text-muted-foreground">manual</span>}
              </div>
              <div className="text-xs text-muted-foreground">{tf.dayTime(run.startedAt ?? run.scheduledFor)}</div>
            </TableCell>
            <TableCell className="max-w-md align-top">
              <div>{run.automationName}</div>
              <div className="truncate text-xs text-muted-foreground" title={`${run.summary}\n${run.logPath}`}>
                {run.summary}
              </div>
            </TableCell>
            <TableCell className="align-top">
              <span className="inline-flex items-center gap-1.5">
                <Dot tone={RUN_STATUS_TONES[run.status]} pulse={run.status === "running"} />
                {RUN_STATUS_LABELS[run.status]}
              </span>
            </TableCell>
            <Tip content={run.workspaces.map((entry) => entry.path).join("\n")}>
              <TableCell className="align-top">
                {workspaceLabel(run)}
              </TableCell>
            </Tip>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/* --------------------------------------------------------------- dialog */

const GLOBAL_PROJECT = "__all__";
const SectionLabel = ({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
    {children}
  </Label>
);

/** Which of the project's repositories a prompt runs in (#928); a project of one repository has nothing to pick. */
function PromptRepository({ project, repo, onRepo }: { project: string; repo: string | null; onRepo: (repo: string | null) => void }) {
  const { read } = useProjectRepos(project);
  const choices = repositoryChoices(read.state === "loading" ? null : (read.data?.repos ?? null), repo);
  if (choices === null) return null;
  return (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-repo">Repository</SectionLabel>
      <Select value={choices.value} onValueChange={(value) => onRepo(value === choices.home ? null : value)}>
        <SelectTrigger id="automation-repo" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.keys.map((key) => (
            <SelectItem key={key} value={key}>
              {key}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">The prompt runs in a workspace of this repository only.</p>
    </div>
  );
}

function AutomationDialog({
  draft: initial,
  phone,
  projects,
  onClose,
  onSaved,
}: {
  draft: AutomationDraft;
  /** Draw the sheet, not the dialog. It may change while open (a phone turned), so all state is kept here, above both. */
  phone: boolean;
  projects: string[];
  onClose: () => void;
  onSaved: (name: string, created: boolean) => void;
}) {
  const command = useCommand(SAVE);
  const [draft, setDraft] = useState(initial);
  const [problems, setProblems] = useState<string[]>([]);
  /** The sheet's "More options"; the dialog shows those fields always. */
  const [moreOpen, setMoreOpen] = useState(false);
  // Turned on its side a phone gets the dialog. A draft begun in the sheet keeps its promise there: no stray tap loses it, no field takes focus.
  const [begunInSheet] = useState(phone);
  const set = (fields: Partial<AutomationDraft>) => setDraft((current) => ({ ...current, ...fields }));
  const setSchedule = (fields: Partial<ScheduleForm>) =>
    setDraft((current) => {
      const schedule = { ...current.schedule, ...fields };
      // Leaving a preset for Custom starts from the line it stood for.
      if (fields.preset === "custom" && current.schedule.preset !== "custom") schedule.cron = cronOf(current.schedule);
      return { ...current, schedule };
    });
  const creating = draft.id === null;
  const projectChoices = useMemo(() => {
    const all = new Set(projects);
    if (draft.project !== null) all.add(draft.project);
    return [...all];
  }, [projects, draft.project]);

  const save = async () => {
    const built = specOf(draft);
    if (!built.ok) {
      setProblems(built.problems);
      if (built.problems.some(isMoreOptionsProblem)) setMoreOpen(true);
      return;
    }
    setProblems([]);
    const result = await command.send(built.spec);
    if (result.ok) onSaved(built.spec.name, creating);
    else {
      setProblems([noticeText(result.error)]);
      // The bare message: `noticeText` may put the error's kind before it.
      if (isMoreOptionsProblem(result.error.message)) setMoreOpen(true);
    }
  };

  const takesLoops = draft.op !== "sleep" && draft.op !== "wake";

  // The fields, once: the two layouts below only place them, so both save the same values.
  const templateMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <Sparkles className="size-3.5" />
          Use template
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={phone ? "max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-80 max-w-[calc(100vw-2rem)]" : "w-80"}>
        {TEMPLATES.map((template) => (
          <DropdownMenuItem
            key={template.id}
            className="flex-col items-start gap-0.5"
            onSelect={() => {
              setDraft((current) => template.apply(current));
              setProblems([]);
            }}
          >
            <DropdownMenuLabel className="p-0 text-[10px] tracking-wide text-muted-foreground uppercase">{template.category}</DropdownMenuLabel>
            <span className="font-medium">{template.title}</span>
            <span className="text-xs text-muted-foreground">{template.description}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const nameInput = (
    <Input
      value={draft.name}
      onChange={(event) => set({ name: event.target.value })}
      placeholder="Weekday repo audit"
      {...(phone
        ? { id: "automation-name" }
        : {
            "aria-label": "Name",
            className: "h-auto border-0 px-0 text-2xl font-semibold shadow-none focus-visible:ring-0 md:text-2xl",
            autoFocus: !begunInSheet,
          })}
    />
  );
  const actionField = (
    <div className="space-y-1.5">
      <SectionLabel>Action</SectionLabel>
      <ToggleGroup
        type="single"
        variant="outline"
        className="w-full"
        value={draft.kind}
        onValueChange={(value) => value !== "" && set({ kind: value as AutomationDraft["kind"] })}
      >
        <ToggleGroupItem value="loop" className="flex-1">
          Loop action
        </ToggleGroupItem>
        <ToggleGroupItem value="prompt" className="flex-1">
          Agent prompt
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
  const projectField = (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-project">Project</SectionLabel>
      <Select
        value={draft.project ?? GLOBAL_PROJECT}
        onValueChange={(value) => set({ project: value === GLOBAL_PROJECT ? null : value, repo: null })}
      >
        <SelectTrigger id="automation-project" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={GLOBAL_PROJECT}>{ALL_PROJECTS_LABEL}</SelectItem>
          {projectChoices.map((id) => (
            <SelectItem key={id} value={id}>
              {id}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {draft.project === null && (
        <p className="text-xs text-muted-foreground">Runs once for each registered project.</p>
      )}
    </div>
  );
  const repositoryField = draft.kind === "prompt" && draft.project !== null && (
    <PromptRepository key={draft.project} project={draft.project} repo={draft.repo} onRepo={(repo) => set({ repo })} />
  );
  const loopFields = (
    <>
      <div className="space-y-1.5">
        <SectionLabel htmlFor="automation-op">Loop action</SectionLabel>
        <Select value={draft.op} onValueChange={(value) => set({ op: value as AutomationDraft["op"] })}>
          <SelectTrigger id="automation-op" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AUTOMATION_LOOP_OPS.map((op) => (
              <SelectItem key={op} value={op}>
                {LOOP_OP_LABELS[op]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {takesLoops && (
        <div className="space-y-1.5">
          <SectionLabel htmlFor="automation-loops">Loops</SectionLabel>
          <ChipInput id="automation-loops" values={draft.loops} onChange={(loops) => set({ loops })} placeholder="Every loop" mono />
        </div>
      )}
    </>
  );
  const loopReach = (
    <div className="space-y-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">{LOOP_OP_LABELS[draft.op]}</p>
      <p>{LOOP_OP_HINTS[draft.op]}</p>
      <p>
        Reaches {takesLoops && draft.loops.length > 0 ? draft.loops.join(", ") : "every loop"} of{" "}
        {draft.project ?? "every registered project"}, {describeSchedule(cronOf(draft.schedule)).toLowerCase()}.
      </p>
    </div>
  );
  const promptFields = (
    <>
      <SectionLabel htmlFor="automation-prompt">Prompt</SectionLabel>
      <Textarea
        id="automation-prompt"
        value={draft.prompt}
        onChange={(event) => set({ prompt: event.target.value })}
        placeholder="Run the weekly dependency audit and summarise risky changes."
        // Capped on a phone, so the whole field fits above the keyboard.
        className={phone ? "max-h-60 min-h-32 font-mono text-sm" : "min-h-64 flex-1 font-mono text-sm"}
      />
      <p className="text-xs text-muted-foreground">
        Supports skills and slash commands like <code className="rounded bg-muted px-1">/improve</code>. Runs in a fresh
        worktree of the project, unattended.
      </p>
    </>
  );
  const runnerField = (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-runner">Agent</SectionLabel>
      <Select value={draft.runner} onValueChange={(value) => set({ runner: value as AutomationDraft["runner"] })}>
        <SelectTrigger id="automation-runner" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {AUTOMATION_RUNNERS.map((runner) => (
            <SelectItem key={runner} value={runner}>
              {RUNNER_LABELS[runner]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
  const worktreeField = (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-base">Worktree from</SectionLabel>
      <Input
        id="automation-base"
        value={draft.base}
        onChange={(event) => set({ base: event.target.value })}
        placeholder="default branch"
        className="font-mono"
      />
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <Checkbox checked={draft.keepWorkspace} onCheckedChange={(checked) => set({ keepWorkspace: checked === true })} />
        Keep the worktree even when the agent left it clean
      </label>
    </div>
  );
  const timezoneField = (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-timezone">Timezone</SectionLabel>
      <Input
        id="automation-timezone"
        value={draft.timezone}
        onChange={(event) => set({ timezone: event.target.value })}
        className="font-mono"
      />
    </div>
  );
  const graceField = (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-grace">Grace</SectionLabel>
      <Select value={String(draft.graceMinutes)} onValueChange={(value) => set({ graceMinutes: Number(value) })}>
        <SelectTrigger id="automation-grace" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {GRACE_OPTIONS.some((option) => option.minutes === draft.graceMinutes) || (
            <SelectItem value={String(draft.graceMinutes)}>{draft.graceMinutes} minutes</SelectItem>
          )}
          {GRACE_OPTIONS.map((option) => (
            <SelectItem key={option.minutes} value={String(option.minutes)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">A slot missed while the machine was off still runs this late.</p>
    </div>
  );
  const precheckField = (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel htmlFor="automation-precheck">Precheck</SectionLabel>
        <Select
          value={String(draft.precheckTimeoutSeconds)}
          onValueChange={(value) => set({ precheckTimeoutSeconds: Number(value) })}
        >
          <SelectTrigger size="sm" className="h-7 w-24" aria-label="Precheck timeout">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PRECHECK_TIMEOUTS.some((option) => option.seconds === draft.precheckTimeoutSeconds) || (
              <SelectItem value={String(draft.precheckTimeoutSeconds)}>{draft.precheckTimeoutSeconds} sec</SelectItem>
            )}
            {PRECHECK_TIMEOUTS.map((option) => (
              <SelectItem key={option.seconds} value={String(option.seconds)}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Textarea
        id="automation-precheck"
        value={draft.precheck}
        onChange={(event) => set({ precheck: event.target.value })}
        placeholder="gh pr list --json number -q '.[0].number'"
        className={cn("min-h-16 font-mono text-xs", phone && "max-h-40")}
      />
      <p className="text-xs text-muted-foreground">Optional. A non-zero exit skips the run.</p>
    </div>
  );
  const problemItems = problems.map((problem) => <li key={problem}>{problem}</li>);
  const savedLine = (
    <p className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground">
      <CalendarClock className="size-3.5" />
      {draft.enabled ? "Once saved, runs automatically until paused." : "Paused: saving keeps it paused."}
    </p>
  );
  const scheduleField = <ScheduleFields schedule={draft.schedule} onChange={setSchedule} />;
  const cancelButton = (
    <Button variant="outline" className={cn(phone && "h-11")} onClick={onClose}>
      Cancel
    </Button>
  );
  const saveButton = (
    <Button className={cn(phone && "h-11")} onClick={() => void save()} disabled={command.disabled || command.pending}>
      {creating ? "Create" : "Save"}
    </Button>
  );
  const title = creating ? "Create automation" : "Edit automation";
  const description = "An automation runs a loop control or an agent prompt on a schedule.";

  if (phone) {
    return (
      // No `onOpenChange`: Escape or a stray tap must not lose what was typed, so only Cancel and a save close it.
      <Sheet open>
        <SheetContent
          showCloseButton={false}
          // The sheet itself takes focus: a field would open the keyboard over the form.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          // `phone.css` keeps a right-hand sheet clear of the notch on every side but the left, which this one reaches too.
          className="w-full max-w-none gap-0 pl-(--safe-left) outline-none sm:max-w-none"
        >
          <SheetHeader className="shrink-0 flex-row items-center justify-between border-b px-4 py-3">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription className="sr-only">{description}</SheetDescription>
            {templateMenu}
          </SheetHeader>

          {/* The only scroller, and a plain block: in a flex column the fields would shrink onto each other. */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 break-words">
            <div className="space-y-1.5">
              <SectionLabel htmlFor="automation-name">Name</SectionLabel>
              {nameInput}
            </div>
            {actionField}
            {projectField}
            {repositoryField}
            {draft.kind === "loop" ? (
              <>
                {loopFields}
                {loopReach}
              </>
            ) : (
              <>
                <div className="space-y-1.5">{promptFields}</div>
                {runnerField}
              </>
            )}
            {scheduleField}
            <Collapsible open={moreOpen} onOpenChange={setMoreOpen} className="border-t">
              <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2 py-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">More options</span>
                  <span className="block text-xs text-muted-foreground">{moreOptionsSummary(draft)}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-4 pt-2">
                {timezoneField}
                {graceField}
                {precheckField}
                {draft.kind === "prompt" && worktreeField}
              </CollapsibleContent>
            </Collapsible>
          </div>

          <SheetFooter className="shrink-0 border-t px-4 py-3">
            {problems.length > 0 && (
              <ul className="max-h-20 space-y-0.5 overflow-y-auto text-sm break-words text-status-bad">{problemItems}</ul>
            )}
            {savedLine}
            <div className="grid grid-cols-2 gap-2">
              {cancelButton}
              {saveButton}
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !begunInSheet && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-4xl" showCloseButton={false}>
        <DialogHeader className="flex-row items-center justify-between border-b px-5 py-3">
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
          {templateMenu}
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[1fr_18rem]">
          <div className="flex min-h-0 flex-col gap-3 p-5">
            {nameInput}
            {draft.kind === "prompt" ? promptFields : loopReach}
          </div>

          <div className="space-y-4 border-t p-5 md:border-t-0 md:border-l">
            {actionField}
            {projectField}
            {repositoryField}
            {draft.kind === "loop" ? (
              loopFields
            ) : (
              <>
                {runnerField}
                {worktreeField}
              </>
            )}
            {scheduleField}
            {timezoneField}
            {graceField}
            {precheckField}
          </div>
        </div>

        {problems.length > 0 && <ul className="space-y-0.5 border-t px-5 py-2 text-sm text-status-bad">{problemItems}</ul>}
        <DialogFooter className="items-center border-t px-5 py-3">
          {savedLine}
          {cancelButton}
          {saveButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ScheduleFields({ schedule, onChange }: { schedule: ScheduleForm; onChange: (fields: Partial<ScheduleForm>) => void }) {
  const clock = `${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`;
  return (
    <div className="space-y-1.5">
      <SectionLabel htmlFor="automation-schedule">Schedule</SectionLabel>
      <Select value={schedule.preset} onValueChange={(value) => onChange({ preset: value as SchedulePreset })}>
        <SelectTrigger id="automation-schedule" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SCHEDULE_PRESETS.map((preset) => (
            <SelectItem key={preset} value={preset}>
              {PRESET_LABELS[preset]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {schedule.preset === "weekly" && (
        <Select value={String(schedule.weekday)} onValueChange={(value) => onChange({ weekday: Number(value) })}>
          <SelectTrigger className="w-full" aria-label="Day of the week">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WEEKDAY_NAMES.map((name, index) => (
              <SelectItem key={name} value={String(index)}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {schedule.preset === "custom" ? (
        <Input
          value={schedule.cron}
          onChange={(event) => onChange({ cron: event.target.value })}
          placeholder="0 9 * * 1-5"
          aria-label="Cron line"
          className="font-mono"
        />
      ) : schedule.preset === "hourly" ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">At minute</span>
          <Input
            type="number"
            min={0}
            max={59}
            value={schedule.minute}
            onChange={(event) => onChange({ minute: Math.min(59, Math.max(0, Number(event.target.value) || 0)) })}
            className="w-20"
            aria-label="Minute"
          />
        </div>
      ) : (
        <Input
          type="time"
          value={clock}
          onChange={(event) => {
            const [hour, minute] = event.target.value.split(":").map(Number);
            if (hour !== undefined && minute !== undefined && !Number.isNaN(hour) && !Number.isNaN(minute)) onChange({ hour, minute });
          }}
          aria-label="Time"
        />
      )}
    </div>
  );
}
