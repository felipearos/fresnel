/**
 * The Overview of All projects on a phone (#1024): the floor's counters in one
 * strip, what needs the operator in any project, then every project in one
 * row. A row opens the loop's page, or a sheet with what the desktop draws in
 * full. The words and the order are `floor-phone-model.ts`'s.
 */
import { ChevronRight, TicketX, TriangleAlert } from "lucide-react";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import type { ProjectRead, ReadOutcome } from "./factory-model";
import { age, type ProjectSummary, projectSummaries, type StageColumn, type TicketAsk } from "./factory-views-model";
import { AgentFace, FloorContext, LOADING_LABEL, placeholderIds, plural, ProjectAgents, ProjectMark, TicketBar } from "./factory-views";
import { askTitle, floorCounts, isAsleep, type NeedsRow, needsRows, nothingLine, projectFacts, projectStatus, ticketsOutcome, ticketsPending } from "./floor-phone-model";
import type { StateGroup } from "./floor-agents-model";
import { Fold } from "./fold";
import { InAppLink } from "./in-app-link";
import { Loading } from "./loading";
import { asleepLine } from "./project-sleep-model";
import { ProjectSleepButton, useProjectSleeps } from "./project-sleep";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import { goToPlace } from "./scroll-to-place";
import { SummaryStrip } from "./summary-strip";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** How many of what needs the operator show before the button, so Projects starts on the first screen. */
const NEEDS_FIRST = 5;

/** Where the strip's two red counters go. */
const NEEDS_ID = "floor-needs-you";
const TICKETS_ID = "floor-needs-tickets";

/** Rows of 16 px padding, so their text sits on the page's gutter. */
export const ROW = "px-4";

/** What the notes about failed reads say, in one amber line that opens to the sentences. */
export function PhoneNotes({ line, notes }: { line: string; notes: readonly string[] }) {
  return (
    <Collapsible data-floor-notes className="group/notes text-xs text-status-warn">
      <CollapsibleTrigger className="flex min-h-8 w-full cursor-pointer items-center gap-2 text-left">
        <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">{line}</span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 transition-transform group-data-[state=open]/notes:rotate-90" />
      </CollapsibleTrigger>
      {/* A reason can hold a long path, which must wrap rather than widen the page. */}
      <CollapsibleContent className="space-y-1 pb-1 [overflow-wrap:anywhere]">
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Section({ id, title, count, children }: { id?: string; title: string; count?: number; children: ReactNode }) {
  return (
    <section>
      <h3 id={id} className="flex h-8 items-center gap-1.5 text-sm font-medium outline-none">
        {title} {count !== undefined && <span className="font-normal text-muted-foreground tabular-nums">{count}</span>}
      </h3>
      <div data-page-bleed className="border-y">
        {children}
      </div>
    </section>
  );
}

/** What a project is called; its id when it has no name of its own. */
export function useProjectName(): (id: string) => string {
  const { names } = useContext(FloorContext);
  return (id) => names?.get(id) ?? id;
}

function NeedsRecord({ row, nowMs, onAsk }: { row: NeedsRow; nowMs: number; onAsk: (key: string) => { onOpen: () => void; record: string } }) {
  const nameOf = useProjectName();
  if (row.kind === "ask") {
    return (
      <RecordRow
        className={ROW}
        title={askTitle(row.ask)}
        facts={[nameOf(row.ask.project)]}
        leading={<TicketX aria-hidden className="size-5 text-status-bad" />}
        {...onAsk(row.key)}
      />
    );
  }
  const { item } = row;
  const held = [item.issue !== null && `#${item.issue}`, item.title].filter(Boolean).join(" ");
  const since = age(item.at, nowMs);
  return (
    <RecordRow
      className={ROW}
      href={item.href}
      title={held || item.loop}
      facts={[held !== "" && item.loop, nameOf(item.project), item.why]}
      value={
        since !== null && (
          <>
            <span className="sr-only">stopped for </span>
            {since}
          </>
        )
      }
      leading={<AgentFace project={item.project} loop={item.loop} />}
    />
  );
}

/** The tickets of one project that wait for one reason, each with its own. */
function askSheet(ask: TicketAsk, project: string): SheetRecord {
  return {
    title: askTitle(ask),
    body: (
      <div data-thumb-links className="space-y-2">
        <p className="text-xs text-muted-foreground">{project}</p>
        <ul className="divide-y">
          {ask.tickets.map((ticket) => {
            const words = (
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-mono text-xs text-muted-foreground">#{ticket.number}</span> {ticket.title}
              </span>
            );
            return (
              <li key={ticket.number} className="py-2 text-sm leading-5">
                {ticket.url === null ? (
                  words
                ) : (
                  <a href={ticket.url} target="_blank" rel="noreferrer" className="flex min-h-8 items-center hover:underline">
                    {words}
                  </a>
                )}
                {ticket.detail && <p className="text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">{ticket.detail}</p>}
              </li>
            );
          })}
        </ul>
      </div>
    ),
    foot: (
      <Button asChild>
        <InAppLink href={ask.href}>Open backlog</InAppLink>
      </Button>
    ),
  };
}

/** The desktop's card in full, and what can be done with the project. */
function ProjectDetail({ project, tickets, asleep, nowMs }: { project: ProjectSummary; tickets: ReadOutcome; asleep: string | null; nowMs: number }) {
  const { outcome } = project;
  return (
    <div data-thumb data-thumb-links className="space-y-4">
      {asleep !== null && <p className="text-xs leading-5 [overflow-wrap:anywhere] text-status-info">{asleep}</p>}
      {outcome.state === "failed" && (
        <div className="space-y-1 text-xs leading-5 [overflow-wrap:anywhere]">
          <p className="text-status-warn">Could not be read</p>
          <p className="text-muted-foreground">{outcome.message}</p>
        </div>
      )}
      {outcome.state === "loading" && <p className="text-xs text-muted-foreground">Reading…</p>}
      {outcome.state === "read" && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {project.agents.length === 0 ? "No agents" : `${project.busy} of ${plural(project.agents.length, "agent")} mid-iteration`}
        </p>
      )}
      {project.agents.length > 0 && <ProjectAgents project={project} nowMs={nowMs} />}
      {outcome.state === "read" &&
        (tickets.state === "read" ? (
          <TicketBar project={project} />
        ) : (
          <p className="text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">
            {tickets.state === "loading" ? "Reading the tickets…" : `The tickets could not be read: ${tickets.message}`}
          </p>
        ))}
    </div>
  );
}

export interface PhoneOverviewProps {
  reads: readonly ProjectRead[];
  /** The projects whose last read failed, whatever is still drawn of them. */
  failed: readonly string[];
  loaded: boolean;
  /** Every project's id, known before any has answered. */
  ids: readonly string[];
  nowMs: number;
  /** Goes to the Agents view, by state, with the group a counter counts open. */
  onAgents: (group: StateGroup) => void;
  /** Goes to the Pipeline view, at the stage a counter counts. */
  onStage: (stage: StageColumn) => void;
}

export function PhoneOverview({ reads, failed, loaded, ids, nowMs, onAgents, onStage }: PhoneOverviewProps) {
  const nameOf = useProjectName();
  const sleeps = useProjectSleeps();
  const tf = useTimeFormat();
  const [all, setAll] = useState(false);
  const askRecords = useDetailSheet("floor-ask");
  const projectRecords = useDetailSheet("floor-project");
  const needs = useMemo(() => needsRows(reads, nowMs), [reads, nowMs]);
  const counts = useMemo(() => floorCounts(reads, nowMs), [reads, nowMs]);
  const { live, dormant } = useMemo(() => projectSummaries(reads, nowMs), [reads, nowMs]);

  const ticketsBy = useMemo(() => new Map(reads.map((read) => [read.id, ticketsOutcome(read)])), [reads]);
  const ticketsFor = (id: string): ReadOutcome => ticketsBy.get(id) ?? { state: "read" };

  const projectRow = (project: ProjectSummary) => (
    <RecordRow
      className={ROW}
      title={nameOf(project.id)}
      facts={projectFacts(project)}
      value={<StatusMark status={projectStatus(project, { asleep: isAsleep(sleeps.of(project.id), nowMs), old: failed.includes(project.id), tickets: ticketsFor(project.id) })} />}
      leading={<ProjectMark id={project.id} />}
      {...projectRecords.row(project.id)}
    />
  );
  const projectList = (projects: readonly ProjectSummary[]) => (
    <RecordList groups={[{ items: projects }]} itemKey={(project) => project.id} render={projectRow} />
  );
  const firstAsk = needs.find((row) => row.kind === "ask")?.key;

  const page = loaded ? (
    <div className="space-y-4">
      <SummaryStrip
        label="Every project in figures"
        counters={[
          { id: "stopped", count: counts.stopped, label: `${counts.stopped === 1 ? "agent" : "agents"} stopped`, tone: "bad", onJump: () => goToPlace(NEEDS_ID) },
          {
            id: "tickets",
            count: counts.tickets,
            label: counts.tickets === 1 ? "ticket needs you" : "tickets need you",
            tone: "bad",
            onJump: () => {
              // The first ticket can be past the fold of the list: it has to be drawn before there is a place to go to.
              flushSync(() => setAll(true));
              goToPlace(TICKETS_ID);
            },
          },
          { id: "working", count: counts.working, label: "working", onJump: () => onAgents("working") },
          { id: "waiting", count: counts.waiting, label: "waiting on CI", onJump: () => onAgents("waiting") },
          { id: "idle", count: counts.idle, label: "idle", onJump: () => onAgents("idle") },
          { id: "queued", count: counts.queued, label: "queued", onJump: () => onStage("queued") },
          { id: "shipped", count: counts.shipped, label: "shipped 24h", tone: "good", onJump: () => onStage("shipped") },
        ]}
      />
      {needs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {nothingLine(reads)}
        </p>
      ) : (
        <Section id={NEEDS_ID} title="Needs you" count={ticketsPending(reads) ? undefined : needs.length}>
          <RecordList
            groups={[{ items: needs }]}
            itemKey={(row) => row.key}
            first={NEEDS_FIRST}
            all={all}
            onAll={setAll}
            render={(row) => (
              <div id={row.key === firstAsk ? TICKETS_ID : undefined} className="outline-none">
                <NeedsRecord row={row} nowMs={nowMs} onAsk={askRecords.row} />
              </div>
            )}
          />
        </Section>
      )}
      {live.length === 0 ? (
        <p className="text-sm text-muted-foreground">No project has an agent running.</p>
      ) : (
        <Section title="Projects" count={reads.length}>
          {projectList(live)}
        </Section>
      )}
      {dormant.length > 0 && (
        <div data-page-bleed className="border-y">
          <Fold
            memory="floor-not-running"
            level={3}
            title="Not running"
            summary={`${plural(dormant.length, "project")} · ${plural(dormant.reduce((sum, project) => sum + project.agents.length, 0), "agent")} down`}
            startsOpen={live.length === 0}
            className="[&_h3>button]:px-4"
          >
            {projectList(dormant)}
          </Fold>
        </div>
      )}
    </div>
  ) : (
    <PhoneOverviewLoading ids={ids} nameOf={nameOf} />
  );

  return (
    <>
      {page}
      <DetailSheet sheet={askRecords} find={(key) => (loaded ? (needs.find((row) => row.key === key) ?? null) : undefined)}>
        {(row) => (row.kind === "ask" ? askSheet(row.ask, nameOf(row.ask.project)) : { title: row.item.loop, body: null })}
      </DetailSheet>
      <DetailSheet sheet={projectRecords} find={(id) => (loaded ? ([...live, ...dormant].find((project) => project.id === id) ?? null) : undefined)}>
        {(project) => {
          const sleep = sleeps.of(project.id);
          return {
            title: nameOf(project.id),
            body: <ProjectDetail project={project} tickets={ticketsFor(project.id)} asleep={sleep != null && isAsleep(sleep, nowMs) ? asleepLine(sleep, tf.stamp, tf.zone) : null} nowMs={nowMs} />,
            foot: (
              <>
                <Button asChild>
                  <InAppLink href={`/p/${encodeURIComponent(project.id)}`}>Open project</InAppLink>
                </Button>
                <ProjectSleepButton project={project.id} inSheet />
              </>
            ),
          };
        }}
      </DetailSheet>
    </>
  );
}

/** A row's shape while its text is read. */
export function RowPlaceholder({ leading, title }: { leading: ReactNode; title?: string }) {
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2">
      {leading}
      <div className="min-w-0 flex-1 space-y-1.5">
        {title === undefined ? <Skeleton className="h-3.5 w-3/4" /> : <p className="truncate text-sm leading-5">{title}</p>}
        <Skeleton className="h-3 w-1/2" />
      </div>
    </div>
  );
}

/** The page before every project has answered: its shape, and the projects' names, which are known already. */
function PhoneOverviewLoading({ ids, nameOf }: { ids: readonly string[]; nameOf: (id: string) => string }) {
  return (
    <Loading label={LOADING_LABEL} className="space-y-4">
      <div className="flex h-11 gap-2 overflow-hidden">
        {["w-32", "w-40", "w-24"].map((width) => (
          <Skeleton key={width} className={`h-full shrink-0 rounded-lg ${width}`} />
        ))}
      </div>
      <Section title="Needs you">
        <div className="divide-y divide-border">
          {Array.from({ length: NEEDS_FIRST }, (_, row) => (
            <RowPlaceholder key={row} leading={<Skeleton className="size-5 shrink-0 rounded-full" />} />
          ))}
        </div>
      </Section>
      <Section title="Projects">
        <div className="divide-y divide-border">
          {placeholderIds(ids).map((id, index) =>
            id === null ? (
              <RowPlaceholder key={index} leading={<Skeleton className="size-6 shrink-0 rounded-md" />} />
            ) : (
              <RowPlaceholder key={id} leading={<ProjectMark id={id} />} title={nameOf(id)} />
            ),
          )}
        </div>
      </Section>
    </Loading>
  );
}
