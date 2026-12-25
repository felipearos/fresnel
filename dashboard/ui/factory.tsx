/**
 * Every project's agents on one page, read several ways. The overview and the
 * inbox say what needs the operator; the overview's cards and the matrix say
 * who is on what, project by project; the pipeline says where each ticket stands; the
 * timeline says how the last hours went; the lanes are the original floor, a
 * face per agent in a lane per agent type. Above them all, the page's heading
 * and the floor in six figures, as every project page opens.
 * On a phone the views are three, and the bottom bar goes between them in place
 * of tabs (#1028): the Overview under a strip of counters (`floor-phone.tsx`,
 * #1024), one list of agents in place of the inbox, the matrix and the lanes
 * (`floor-agents.tsx`, #1025) with the timeline in a fold under it
 * (`floor-history.tsx`, #1027), and one stage of the pipeline at a time
 * (`floor-pipeline.tsx`, #1026).
 *
 * It reads each project's overview (`/api/p/:id/loops`) through the
 * Query read layer (`floorRead`, `useDashboards`), the same entry the project
 * pages poll, and beside it the project's full frontier (`/api/p/:id/frontier`,
 * `useFloorFrontiers`), whose tree and PRs that overview leaves out (#67), so
 * it adds no server route and no new process. A
 * project whose read fails keeps its last agents and is named in the header,
 * rather than vanishing and making the floor look quieter than it is; one
 * that never answered is named there with the reason (#638).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, LayoutDashboard, type LucideIcon, Menu, TriangleAlert, Workflow } from "lucide-react";
import { flushSync } from "react-dom";

import type { DashboardLoop, ProjectView } from "../contracts";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { type BarPlace, BarPlaces } from "./bottom-bar";
import {
  type AgentCell,
  type CellState,
  CELL_STATES,
  factoryFloor,
  type ProjectRead,
} from "./factory-model";
import { remember, type Sample, sampleOf, type StageColumn } from "./factory-views-model";
import {
  AgentCard,
  AgentDot,
  AgentFace,
  agentKey,
  Counts,
  CountsLoading,
  FloorContext,
  type FloorLook,
  Inbox,
  InboxLoading,
  Matrix,
  MatrixLoading,
  Overview,
  OverviewLoading,
  Pipeline,
  PipelineLoading,
  ROLE_TITLE,
  StateLegend,
  Timeline,
} from "./factory-views";
import { type GroupFolds, PhoneAgents, useGrouping } from "./floor-agents";
import { PHONE_VIEWS, type PhoneView, phoneView, type StateGroup, stateGroupId, WIDE_VIEWS, wideView } from "./floor-agents-model";
import { PhoneHistory } from "./floor-history";
import { PhoneNotes, PhoneOverview } from "./floor-phone";
import { needsRows, phoneNotes } from "./floor-phone-model";
import { PhonePipeline, useStage } from "./floor-pipeline";
import { FIRST_STAGE } from "./floor-pipeline-model";
import { emptyFloorLine, floorNotes, NO_AGENTS, projectRead } from "./floor-reads-model";
import { InAppLink } from "./in-app-link";
import { Loading } from "./loading";
import { PageProse, useOldData } from "./page-frame";
import { oldDataOf, oldest, type OldData } from "./page-frame-model";
import { projectMarks } from "./project-rail-model";
import { FLOOR_POLL_MS } from "./reads";
import { TabStrip } from "./tab-strip";
import { Tip, TipCard } from "./tip";
import { useDashboards, useFloorFrontiers } from "./use-reads";

/** How much of the timeline this browser keeps. */
const HISTORY_WINDOW_MS = 2 * 3_600_000;

/**
 * A longer silence than this is the page closed, not an agent still in its
 * phase. A poll waits for every project's read, and on a loaded host one
 * round can take a minute, so a few slow polls must not break a bar.
 */
const HISTORY_MAX_GAP_MS = 3 * 60_000;

const HISTORY_KEY = "ralph.factory.history";
const VIEW_KEY = "ralph.factory.view";

/** The views in the bottom bar; Agents looks as it does in a project's bar. */
const VIEW_ICON: Record<PhoneView, LucideIcon> = { overview: LayoutDashboard, agents: Bot, pipeline: Workflow };

const TASK_WORD: Record<CellState, string> = {
  queued: "queued",
  working: "in work",
  waiting: "waiting",
  shipped: "shipped",
};

function useFloor(projects: readonly ProjectView[] | null): { reads: ProjectRead[]; failed: string[]; loaded: boolean; old: OldData | null } {
  const ids = (projects ?? []).map((project) => project.id);
  const { reads: snapshot } = useDashboards(ids);
  // The tree and the PRs the cells draw are the full frontier's (#67), read at the floor's pace beside the overview.
  const { reads: frontierReads } = useFloorFrontiers(ids);
  const key = ids.join("\n");
  // What the floor last drew per project, and whether it ever loaded. A
  // change to the project list rebinds every entry, and the Query layer
  // forgets an entry nobody has held for a minute (or never read), so without
  // these an added project could send the floor back to a skeleton: a blip
  // is not an empty floor.
  const seen = useRef<Map<string, ProjectRead>>(new Map());
  const everLoaded = useRef(false);
  // Keyed on the store's snapshot, which keeps its identity until a read
  // changes: `Factory` and `useHistory` act on every new `reads`, and a fresh
  // array each render would set state and record a sample each render.
  return useMemo(() => {
    const list = key === "" ? [] : key.split("\n");
    // A failed read keeps the project's last cells (the store keeps the last
    // success's data, and `seen` covers a rebind); `projectRead` has the rules.
    const reads = list.map((id, index): ProjectRead => {
      const read = projectRead(id, snapshot[index], frontierReads[index], seen.current.get(id));
      seen.current.set(id, read);
      return read;
    });
    // No projects keeps the floor unloaded, as before the store.
    const settled = list.length > 0 && snapshot.length === list.length && snapshot.every((read) => read.state !== "loading");
    if (settled) everLoaded.current = true;
    return {
      reads,
      // A failed frontier read is named as a failed overview read is: before it ever
      // answered the coder lane is empty, after it the cells are the last frontier's, stale.
      failed: list.filter((_id, index) => snapshot[index]?.state === "error" || frontierReads[index]?.state === "error"),
      loaded: list.length > 0 && everLoaded.current,
      old: oldest([...snapshot, ...frontierReads].map((read) => oldDataOf(read))),
    };
  }, [snapshot, frontierReads, key]);
}

function AgentMark({ agent, showProject }: { agent: AgentCell; showProject: boolean }) {
  const label = agent.lines.join("\n");
  return (
    <Tip content={<AgentCard agent={agent} />} card>
      <InAppLink
        href={agent.href}
        aria-label={label}
        className="flex w-16 flex-col items-center gap-1 rounded-lg px-1 py-2 hover:bg-muted"
      >
        <span className="relative">
          <AgentFace project={agent.project} loop={agent.loop} className={cn("size-8", agent.state === "down" && "opacity-50 grayscale")} />
          {/* The ring is the page's colour, so the dot reads as cut out of the face, not laid on it. */}
          <AgentDot state={agent.state} className="absolute -right-0.5 -bottom-0.5 size-2.5 outline-2 outline-background" />
        </span>
        <span className="max-w-full truncate text-xs leading-tight">{agent.loop}</span>
        {showProject && <span className="max-w-full truncate text-[10px] leading-tight text-muted-foreground">{agent.project}</span>}
      </InAppLink>
    </Tip>
  );
}

/** The original floor: a face per agent, in a lane per agent type, in the order work flows through them. */
function Lanes({ reads, nowMs }: { reads: readonly ProjectRead[]; nowMs: number }) {
  const floor = useMemo(() => factoryFloor(reads, nowMs), [reads, nowMs]);
  const many = reads.length > 1;

  if (floor.lanes.length === 0) {
    return (
      <p data-page-bleed className="rounded-xl border px-4 py-8 text-center text-sm text-muted-foreground">
        {emptyFloorLine(reads, NO_AGENTS)}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {/* One frame, a section per agent type split by rules, each as wide as
          its share of the agents. On a narrow screen they stack. */}
      <div data-page-bleed className="flex flex-col overflow-hidden rounded-xl border md:flex-row">
        {floor.lanes.map((lane, index) => {
          const tasks = Object.fromEntries(
            CELL_STATES.map((state) => [state, lane.cells.filter((cell) => cell.state === state).length]),
          ) as Record<CellState, number>;
          const counts = (
            <TipCard
              eyebrow={ROLE_TITLE[lane.role]}
              title={`${lane.running} of ${lane.agents} working`}
              rows={CELL_STATES.map((state) => [TASK_WORD[state].replace(/^./, (c) => c.toUpperCase()), String(tasks[state])] as const)}
              className="w-56"
            />
          );
          const work = CELL_STATES.filter((state) => tasks[state] > 0)
            .map((state) => `${tasks[state]} ${TASK_WORD[state]}`)
            .join(" · ");
          return (
            <div
              key={lane.role}
              className={cn("min-w-0 space-y-3 p-4 md:min-w-[9rem]", index > 0 && "border-t md:border-t-0 md:border-l")}
              style={{ flex: `${Math.max(lane.agents, 1)} 1 0` }}
            >
              <div className="space-y-0.5">
                <p className="flex items-baseline gap-2">
                  <span className="text-sm font-medium">{ROLE_TITLE[lane.role]}</span>
                  <Tip content={counts} card>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {lane.running}/{lane.agents}
                    </span>
                  </Tip>
                </p>
                <Tip content={counts} card>
                  <p className="truncate text-xs text-muted-foreground tabular-nums">{work === "" ? "no tasks" : work}</p>
                </Tip>
              </div>
              {lane.agentCells.length === 0 ? (
                <p className="text-xs text-muted-foreground">No agent of this type runs.</p>
              ) : (
                <div className="-mx-1 flex flex-wrap gap-y-1">
                  {lane.agentCells.map((agent) => (
                    <AgentMark key={agent.key} agent={agent} showProject={many} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <StateLegend>
        <span className="tabular-nums">
          {floor.tasks} tasks · {floor.shipped} shipped in 24h
        </span>
      </StateLegend>
    </div>
  );
}

/** The lanes before any project has answered: which agent types get a lane is read, so the frame and the legend draw and the lanes wait. */
function LanesLoading() {
  return (
    <div className="space-y-3">
      <Loading data-page-bleed label="Reading every project…" className="flex flex-col overflow-hidden rounded-xl border md:flex-row">
        {[0, 1, 2].map((lane) => (
          <div key={lane} className={cn("min-w-0 flex-1 space-y-3 p-4 md:min-w-[9rem]", lane > 0 && "border-t md:border-t-0 md:border-l")}>
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-20" />
              <Skeleton className="h-3 w-28" />
            </div>
            <div className="-mx-1 flex flex-wrap gap-y-1">
              {[0, 1].map((agent) => (
                <div key={agent} className="flex w-16 flex-col items-center gap-1 px-1 py-2">
                  <Skeleton className="size-8 rounded-full" />
                  <Skeleton className="h-3 w-10" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </Loading>
      <StateLegend>
        <Skeleton className="h-3.5 w-40" />
      </StateLegend>
    </div>
  );
}

function stored<T>(key: string, read: (raw: string) => T, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : read(raw);
  } catch {
    return fallback;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A blocked or full store only loses what the page remembers across reloads.
  }
}

/**
 * The timeline's polls, kept in this browser so a reload does not start the
 * bars over. Nothing on the server records phase history, and the floor adds
 * no server route, so the page remembers what it saw itself. Each project's
 * read settles on its own (and the open project's at the shell's 5 s), so
 * the store changes several times per floor poll; a sample is kept at most
 * once per `FLOOR_POLL_MS`, as when the floor polled every project at once,
 * or the stored history would grow with the project count.
 */
function useHistory(reads: readonly ProjectRead[], loaded: boolean, nowMs: number): Sample[] {
  const [history, setHistory] = useState<Sample[]>(() =>
    stored(HISTORY_KEY, (raw) => {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Sample[]) : [];
    }, []),
  );
  useEffect(() => {
    if (!loaded) return;
    setHistory((previous) => {
      const last = previous[previous.length - 1];
      if (last !== undefined && nowMs - last.at >= 0 && nowMs - last.at < FLOOR_POLL_MS) return previous;
      const next = remember(previous, sampleOf(reads, nowMs), HISTORY_WINDOW_MS);
      store(HISTORY_KEY, JSON.stringify(next));
      return next;
    });
  }, [reads, loaded, nowMs]);
  return history;
}

export function Factory({
  projects,
  more,
}: {
  projects: readonly ProjectView[] | null;
  /** The sheet that the bottom bar's More opens, on a phone: the shell's. */
  more: { open: boolean; onOpen: () => void };
}) {
  const { reads, failed, loaded, old } = useFloor(projects);
  useOldData(old);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => setNowMs(Date.now()), [reads]);
  const history = useHistory(reads, loaded, nowMs);
  const notes = floorNotes(reads, failed);
  // Another tree on a phone, not another layout of this one, so `max-md:` cannot say it.
  const phone = usePhone();
  const said = phoneNotes(reads, failed);
  /** The chosen view, on a phone. */
  const section = useRef<HTMLElement>(null);
  // As it was left, on a phone or not: only a tap changes it, so a window made narrow and wide again finds its own view.
  const [remembered, setRemembered] = useState(() => stored(VIEW_KEY, (raw) => raw, "overview"));
  const view = phone ? phoneView(remembered) : wideView(remembered);
  const choose = (next: string) => {
    setRemembered(next);
    store(VIEW_KEY, next);
  };
  const [grouping, setGrouping] = useGrouping();
  const [stage, setStage] = useStage();
  const [folds] = useState<GroupFolds>(() => new Map());
  /** From a counter of agents: to the group it counts, open and under the header. */
  const jumpToAgents = (group: StateGroup) => {
    // The group has to be drawn before it can be opened.
    flushSync(() => {
      setGrouping("state");
      choose("agents");
    });
    folds.get(stateGroupId(group))?.reveal();
  };
  /** From a counter, which leaves the page with its view: the focus goes to the new one. */
  const jumpToStage = (next: StageColumn) => {
    flushSync(() => {
      setStage(next);
      choose("pipeline");
    });
    section.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };
  const openView = (next: PhoneView) => {
    if (next !== view) {
      // From the bar it opens where work jams; only the way back from another page finds the stage as it was.
      if (next === "pipeline") setStage(FIRST_STAGE);
      choose(next);
    }
    window.scrollTo(0, 0);
  };
  // The same rows as the Overview's list, so the dot and the list cannot disagree.
  const needsYou = useMemo(() => phone && loaded && needsRows(reads, nowMs).length > 0, [phone, loaded, reads, nowMs]);
  const places: BarPlace[] = [
    ...PHONE_VIEWS.map(([id, label]): BarPlace => ({
      id,
      label,
      icon: VIEW_ICON[id],
      current: view === id,
      onTap: () => openView(id),
      ...(id === "overview" && { mark: { dot: needsYou, tone: "bad", says: "something needs you" } }),
    })),
    { id: "more", label: "More", icon: Menu, current: false, expanded: more.open, onTap: more.onOpen },
  ];
  const agents = useMemo(() => reads.reduce((sum, read) => sum + (read.dashboard?.loops.length ?? 0), 0), [reads]);
  // What every view draws a project and an agent from: the rail's letters, and the loop record behind each face.
  const projectIds = useMemo(() => (projects ?? []).map((project) => project.id), [projects]);
  const ids = projectIds.join("\n");
  const names = useMemo(() => new Map((projects ?? []).flatMap(({ id, name }) => (name === undefined ? [] : [[id, name] as const]))), [projects]);
  const look = useMemo((): FloorLook => {
    const loops = new Map<string, DashboardLoop>();
    for (const read of reads) for (const loop of read.dashboard?.loops ?? []) loops.set(agentKey(read.id, loop.loop), loop);
    return { marks: projectMarks(ids === "" ? [] : ids.split("\n")), names, loops };
  }, [reads, ids, names]);

  const counts = loaded ? <Counts reads={reads} nowMs={nowMs} onInbox={() => choose("inbox")} /> : <CountsLoading />;

  return (
    <FloorContext.Provider value={look}>
      <section data-thumb data-thumb-links className="space-y-4 max-md:space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2 max-md:contents">
          <div className="max-md:contents">
            <h2 className="text-sm font-medium max-md:sr-only">All projects</h2>
            <PageProse
              className="text-sm text-muted-foreground"
              text="Every project's agents on one page: what needs you, who is on what and where each ticket stands."
            />
          </div>
          {/* On a phone each list says its own count. */}
          {phone ? null : loaded ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              {reads.length} project{reads.length === 1 ? "" : "s"} · {agents} agent{agents === 1 ? "" : "s"}
            </p>
          ) : (
            <Skeleton aria-hidden="true" className="h-3.5 w-32" />
          )}
        </div>
        {/* Until every project's first read answers, the figures' labels, the
            tabs or the bar and each view's frame draw at once and only what the reads
            fill waits, so the page opens at its own shape and never says "no
            agents" or a zero before it has read any. */}
        {loaded && phone && said !== null && <PhoneNotes {...said} />}
        {loaded && !phone && notes.length > 0 && (
          <div data-floor-notes className="flex items-start gap-2 text-xs text-status-warn">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            {/* A reason can hold a long path, which must wrap rather than widen the page. */}
            <div className="min-w-0 space-y-1 break-words">
              {notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          </div>
        )}
        {!phone && counts}
        {phone ? (
          <>
            <BarPlaces label="Views of All projects" places={places} />
            {/* Focused by script alone, after a jump from a counter. */}
            <section
              ref={section}
              data-floor-view={view}
              aria-label={PHONE_VIEWS.find(([id]) => id === view)?.[1]}
              tabIndex={-1}
              className={cn("outline-none", view === "agents" && "space-y-3")}
            >
              {view === "overview" && (
                <PhoneOverview reads={reads} failed={failed} loaded={loaded} ids={projectIds} nowMs={nowMs} onAgents={jumpToAgents} onStage={jumpToStage} />
              )}
              {view === "agents" && (
                <>
                  <PhoneAgents reads={reads} loaded={loaded} ids={projectIds} nowMs={nowMs} grouping={grouping} onGrouping={setGrouping} folds={folds} />
                  <PhoneHistory history={history} nowMs={nowMs} windowMs={HISTORY_WINDOW_MS} maxGapMs={HISTORY_MAX_GAP_MS} loading={!loaded} />
                </>
              )}
              {view === "pipeline" && <PhonePipeline reads={reads} loaded={loaded} ids={projectIds} nowMs={nowMs} stage={stage} onStage={setStage} />}
            </section>
          </>
        ) : (
          <Tabs value={view} onValueChange={choose} className="gap-4">
            <TabStrip chosen={view} aria-label="View the factory">
              {WIDE_VIEWS.map(([id, title]) => (
                <TabsTrigger key={id} value={id} className="h-7 flex-none px-2.5">
                  {title}
                </TabsTrigger>
              ))}
            </TabStrip>
            <TabsContent value="overview">{loaded ? <Overview reads={reads} nowMs={nowMs} /> : <OverviewLoading ids={projectIds} />}</TabsContent>
            <TabsContent value="inbox">{loaded ? <Inbox reads={reads} nowMs={nowMs} /> : <InboxLoading />}</TabsContent>
            <TabsContent value="matrix">{loaded ? <Matrix reads={reads} nowMs={nowMs} /> : <MatrixLoading ids={projectIds} />}</TabsContent>
            <TabsContent value="pipeline">{loaded ? <Pipeline reads={reads} nowMs={nowMs} /> : <PipelineLoading ids={projectIds} />}</TabsContent>
            <TabsContent value="timeline">
              <Timeline history={history} nowMs={nowMs} windowMs={HISTORY_WINDOW_MS} maxGapMs={HISTORY_MAX_GAP_MS} loading={!loaded} />
            </TabsContent>
            <TabsContent value="lanes">{loaded ? <Lanes reads={reads} nowMs={nowMs} /> : <LanesLoading />}</TabsContent>
          </Tabs>
        )}
      </section>
    </FloorContext.Provider>
  );
}
