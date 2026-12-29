/**
 * The Pipeline of All projects on a phone (#1026): one stage at a time, in it
 * a fold per project, in that a row per ticket with its title. A row opens the
 * ticket in the shared detail sheet, with what the desktop's right click
 * offers at its foot. Which projects open, what comes first and what a row
 * says are `floor-pipeline-model.ts`'s.
 */
import { Activity, ChevronDown, CircleX, Copy, ExternalLink, FolderOpen, GitPullRequest } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { type ProjectRead, projectTickets } from "./factory-model";
import { type PipelineRow, pipeline, STAGE_COLUMNS, type StageColumn, type StageHealth, stageHealth, type TicketChip } from "./factory-views-model";
import { copy, LOADING_LABEL, PipelineTrail, placeholderIds, ProjectMark, ShipSpark, STATUS_TONE } from "./factory-views";
import { useShowAll } from "./floor-agents";
import { ROW, RowPlaceholder, useProjectName } from "./floor-phone";
import { ticketsPending } from "./floor-phone-model";
import { emptyStageLine, FIRST_STAGE, offTicket, readRows, sheetTab, stageLine, type StageProject, stageProjects, STAGES, standsLine, ticketsRead } from "./floor-pipeline-model";
import { Fold } from "./fold";
import { InAppLink } from "./in-app-link";
import { kindOn, pullsNameTickets, refOn } from "./issue-link";
import { Loading } from "./loading";
import type { AddressTab } from "./panel-address";
import { RecordList, RecordRow } from "./record-row";
import { Detail } from "./side-panel";
import { type PanelTab, tabKey, ticketRows } from "./side-panel-model";
import { useDetailSheet } from "./use-detail-sheet";

/** How many of a project's tickets show before the button. */
const PROJECT_FIRST = 5;

const STAGE_KEY = "ralph.factory.stage";

/** The stage on show, kept for the way back from an agent's or a project's page. */
export function useStage(): [StageColumn, (next: StageColumn) => void] {
  const [stage, setStage] = useState<StageColumn>(() => {
    try {
      const kept = sessionStorage.getItem(STAGE_KEY);
      return STAGE_COLUMNS.find((column) => column === kept) ?? FIRST_STAGE;
    } catch {
      return FIRST_STAGE;
    }
  });
  return [
    stage,
    (next) => {
      setStage(next);
      try {
        sessionStorage.setItem(STAGE_KEY, next);
      } catch {
        // A blocked store only loses the stage on the way back.
      }
    },
  ];
}

/** The four stages in one row. The count is under the word: beside it, four do not fit a small phone. */
function StageChoice({ stage, health, onStage }: { stage: StageColumn; health: StageHealth | null; onStage: (next: StageColumn) => void }) {
  return (
    <ToggleGroup
      type="single"
      className="grid w-full grid-cols-4 border p-0.5"
      aria-label="Stage"
      value={stage}
      // Radix reports "" when the active item is tapped again: the choice stays.
      onValueChange={(next) => {
        const chosen = STAGE_COLUMNS.find((column) => column === next);
        if (chosen !== undefined) onStage(chosen);
      }}
    >
      {STAGES.map(([id, title]) => (
        <ToggleGroupItem
          key={id}
          value={id}
          className="h-11 min-w-0 flex-col gap-0 text-xs leading-4 text-muted-foreground hover:bg-transparent data-[state=on]:text-foreground"
        >
          <span>{title}</span>{" "}
          {health === null ? <Skeleton className="h-3 w-6" /> : <span className="font-normal tabular-nums">{health[id].count}</span>}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function TicketRecord({ chip, refOf, nowMs, press }: { chip: TicketChip; refOf: (number: number) => string; nowMs: number; press: { onOpen: () => void; record: string } }) {
  const stands = standsLine(chip, nowMs);
  return (
    <RecordRow
      className={ROW}
      title={chip.title}
      // Two lines: who acts and why is the longest of them, and what the row is for.
      factLines={2}
      facts={[refOf(chip.number), chip.agent?.loop ?? "no agent", <span className={STATUS_TONE[stands.tone]}>{stands.text}</span>]}
      {...press}
    />
  );
}

function ProjectFold({ project, refOf, stage, nowMs, row }: { project: StageProject; refOf: (number: number) => string; stage: StageColumn; nowMs: number; row: (key: string) => { onOpen: () => void; record: string } }) {
  const nameOf = useProjectName();
  const id = `pipeline:${stage}:${project.id}`;
  const [all, setAll] = useShowAll(id);
  return (
    <Fold
      memory={`floor-${id}`}
      level={3}
      title={nameOf(project.id)}
      count={project.count}
      {...(project.summary === null ? {} : { summary: project.summary })}
      {...(project.troubled.length > 0 ? { tone: "bad" as const } : {})}
      startsOpen={project.startsOpen}
      // Another ticket that goes wrong opens its project again, once.
      needs={project.troubled}
      className="[&_[data-slot=record-list]>p]:px-4 [&_h3>button]:px-4"
    >
      <RecordList
        groups={project.groups.map((group) => ({ ...(group.title === null ? {} : { heading: `${group.title} ${group.chips.length}` }), items: group.chips }))}
        itemKey={(chip) => chip.key}
        first={PROJECT_FIRST}
        all={all}
        onAll={setAll}
        render={(chip) => <TicketRecord chip={chip} refOf={refOf} nowMs={nowMs} press={row(chip.key)} />}
      />
    </Fold>
  );
}

/** Who could take a ticket and holds none, in one line that wraps. */
function OffTicket({ rows }: { rows: readonly PipelineRow[] }) {
  const nameOf = useProjectName();
  const off = offTicket(rows);
  if (off.length === 0) return null;
  const said = off.map(({ project, awake, down }) => `${nameOf(project)}: ${[...awake, ...(down > 0 ? [`${down} down`] : [])].join(", ")}`);
  return <p className="text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">On no ticket: {said.join(" · ")}</p>;
}

/* ------------------------------------------------------------------- sheet */

interface Shown {
  chip: TicketChip;
  column: StageColumn;
  project: string;
}

function shownTicket(rows: readonly PipelineRow[], key: string): Shown | null {
  for (const row of rows) {
    for (const column of STAGE_COLUMNS) {
      const chip = row.columns[column].find((candidate) => candidate.key === key);
      if (chip !== undefined) return { chip, column, project: row.id };
    }
  }
  return null;
}

/** What the desktop's right click on a ticket offers, as buttons. */
function TicketActions({ chip, ticket, project }: { chip: TicketChip; /** As its tracker writes it. */ ticket: string; project: string }) {
  const nameOf = useProjectName();
  const build = chip.trail?.failedBuild ?? null;
  const pull = chip.pr?.url ? { number: chip.pr.number, url: chip.pr.url } : null;
  return (
    <>
      {chip.url !== null && (
        <Button asChild>
          <a href={chip.url} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden />
            Open {ticket}
          </a>
        </Button>
      )}
      {pull !== null && (
        <Button variant="outline" asChild>
          <a href={pull.url} target="_blank" rel="noreferrer">
            <GitPullRequest aria-hidden />
            Open PR #{pull.number}
          </a>
        </Button>
      )}
      {build !== null && (
        <Button variant="outline" asChild>
          <a href={build} target="_blank" rel="noreferrer">
            <CircleX className="text-status-bad" aria-hidden />
            Open failed build
          </a>
        </Button>
      )}
      {chip.agent !== null && (
        <Button variant="outline" asChild>
          <InAppLink href={chip.agent.href}>
            <Activity aria-hidden />
            Go to {chip.agent.loop}
          </InAppLink>
        </Button>
      )}
      <Button variant="outline" className="max-w-full" asChild>
        <InAppLink href={`/p/${encodeURIComponent(project)}`}>
          <FolderOpen aria-hidden />
          <span className="truncate">Go to {nameOf(project)}</span>
        </InAppLink>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <Copy aria-hidden />
            Copy
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem className="min-h-11" onSelect={() => copy(ticket, ticket)}>
            {ticket}
          </DropdownMenuItem>
          {chip.url !== null && (
            <DropdownMenuItem className="min-h-11" onSelect={() => copy(chip.url!, "the ticket link")}>
              {ticket} link
            </DropdownMenuItem>
          )}
          {pull !== null && (
            <DropdownMenuItem className="min-h-11" onSelect={() => copy(pull.url, "the PR link")}>
              PR #{pull.number} link
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

const TAB = "h-11 flex-none px-0 text-xs group-data-horizontal/tabs:after:bottom-0";

/* ------------------------------------------------------------------- view */

export interface PhonePipelineProps {
  reads: readonly ProjectRead[];
  loaded: boolean;
  /** Every project's id, known before any has answered. */
  ids: readonly string[];
  nowMs: number;
  stage: StageColumn;
  onStage: (next: StageColumn) => void;
}

export function PhonePipeline({ reads, loaded, ids, nowMs, stage, onStage }: PhonePipelineProps) {
  const nameOf = useProjectName();
  const tickets = useDetailSheet("floor-ticket");
  const rows = useMemo(() => readRows(pipeline(reads, nowMs), reads), [reads, nowMs]);
  const pending = ticketsPending(reads);
  const health = useMemo(() => stageHealth(rows), [rows]);
  const projects = useMemo(() => stageProjects(rows, stage, nowMs, pending), [rows, stage, nowMs, pending]);
  const line = stageLine(stage, health, reads, nowMs);
  /** By each project's own tracker: the shell's is the one of the project last opened. */
  const trackerOf = (project: string) => reads.find(({ id }) => id === project)?.dashboard?.tracker;
  const refIn = (project: string) => (number: number) => refOn(trackerOf(project), number);

  /** The ticket on show, with what it links to as a second view over it: another ticket, or a pull request. */
  const ticketSheet = ({ chip, column, project }: Shown): SheetRecord => {
    const read = reads.find(({ id }) => id === project);
    const frontier = read?.frontier ?? null;
    const loops = read?.dashboard?.loops ?? [];
    const linked = pullsNameTickets(kindOn(trackerOf(project)));
    const refOf = refIn(project);
    const own: AddressTab = { kind: "ticket", number: chip.number };
    const open = (tab: PanelTab) => {
      // The panel's lists are not in a sheet: what would open one goes back to the ticket.
      if (!("number" in tab) || tabKey(tab) === tabKey(own)) {
        if (tickets.view !== null) tickets.back();
      } else tickets.show(tabKey(tab));
    };
    const joined = read === undefined ? null : projectTickets(read, nowMs);
    const detail = {
      project,
      repoUrl: loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null,
      // Null, not absent, when its snapshot names none: absent is the page's own, the project last opened.
      tracker: trackerOf(project) ?? null,
      data: frontier,
      joined,
      tickets: joined !== null && frontier?.view ? ticketRows(joined) : null,
      linked,
      open,
      phone: true,
    };
    const over = sheetTab(tickets.view);
    return {
      title: `${refOf(chip.number)} · ${nameOf(project)}`,
      whole: true,
      body: (
        <Tabs defaultValue="ticket" className="min-h-0 min-w-0 flex-1 gap-0">
          <TabsList variant="line" aria-label="Ticket views" className="w-full shrink-0 justify-start gap-4 border-b p-0 px-4 group-data-horizontal/tabs:h-11">
            <TabsTrigger value="ticket" className={TAB}>
              Ticket
            </TabsTrigger>
            <TabsTrigger value="pipeline" className={TAB}>
              Pipeline
            </TabsTrigger>
          </TabsList>
          <TabsContent value="ticket" data-ticket-view className="flex min-h-0 min-w-0 flex-col">
            <Detail {...detail} tab={own} bar={false} />
          </TabsContent>
          <TabsContent value="pipeline" data-thumb-links className="flex min-h-0 min-w-0 flex-col">
            <PipelineTrail chip={chip} column={column} project={project} />
          </TabsContent>
        </Tabs>
      ),
      foot: <TicketActions chip={chip} ticket={refOf(chip.number)} project={project} />,
      ...(over !== null && {
        views: {
          [tabKey(over)]: {
            title: over.kind === "pull" ? `PR #${over.number}` : refOf(over.number),
            whole: true,
            body: (
              <div data-ticket-view className="flex min-h-0 min-w-0 flex-1 flex-col">
                <Detail {...detail} tab={over} />
              </div>
            ),
          },
        },
      }),
    };
  };

  return (
    <div className="space-y-3">
      <StageChoice stage={stage} health={loaded && !pending ? health : null} onStage={onStage} />
      {!loaded ? (
        <PipelineLoading ids={ids} nameOf={nameOf} />
      ) : (
        <>
          {projects.length === 0 ? (
            <p className="text-sm text-muted-foreground">{emptyStageLine(stage, reads)}</p>
          ) : (
            <>
              <p data-stage-health className={cn("text-xs tabular-nums", STATUS_TONE[line.tone])}>
                {line.text}
              </p>
              {stage === "shipped" && <ShipSpark chips={rows.flatMap((row) => row.columns.shipped)} nowMs={nowMs} />}
              <div data-page-bleed className="divide-y border-y">
                {projects.map((project) => (
                  <ProjectFold key={`${stage}:${project.id}`} project={project} refOf={refIn(project.id)} stage={stage} nowMs={nowMs} row={tickets.row} />
                ))}
              </div>
            </>
          )}
          {stage === "coding" && <OffTicket rows={rows} />}
        </>
      )}
      <DetailSheet sheet={tickets} find={(key) => shownTicket(rows, key) ?? (loaded && ticketsRead(reads, key) ? null : undefined)}>
        {ticketSheet}
      </DetailSheet>
    </div>
  );
}

/** The list before every project has answered; the projects' names are known already. */
function PipelineLoading({ ids, nameOf }: { ids: readonly string[]; nameOf: (id: string) => string }) {
  return (
    <Loading label={LOADING_LABEL} className="space-y-3">
      <Skeleton className="h-4 w-32" />
      <div data-page-bleed className="divide-y divide-border border-y">
        {placeholderIds(ids).map((id, index) =>
          id === null ? (
            <RowPlaceholder key={index} leading={<Skeleton className="size-6 shrink-0 rounded-md" />} />
          ) : (
            <RowPlaceholder key={id} leading={<ProjectMark id={id} />} title={nameOf(id)} />
          ),
        )}
      </div>
    </Loading>
  );
}
