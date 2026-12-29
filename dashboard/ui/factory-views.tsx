/**
 * The All projects page's other views, beside the lanes: the overview, the
 * attention inbox, the project-by-role matrix, the ticket pipeline and the
 * phase timeline, in the shell's own parts: its section frames, its agent
 * faces, the rail's project marks and state colours. Each draws a model from
 * `factory-views-model.ts`, so the views can only differ in layout, never in
 * what they say an agent is doing.
 */
import { Activity, ChevronRight, CircleX, Copy, ExternalLink, FolderOpen, GitPullRequest, RotateCcw, Tag } from "lucide-react";
import { createContext, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { DashboardLoop, LoopRole, Phase, PullState, TrackerLinkView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActorLine } from "./actor-line";
import { duration } from "./backlog-model";
import { copyText } from "./copy-text";
import { AGENT_WORD, type AgentCell, type AgentState, type ProjectRead, projectTickets, type ReadOutcome, SHIPPED_WINDOW_MS } from "./factory-model";
import {
  age,
  type AgentLine,
  ATTENTION_GROUPS,
  type AttentionGroup,
  type AttentionItem,
  attention,
  type HeldKind,
  type LabelStep,
  labelSteps,
  type PipelineRow,
  pipeline,
  type ProjectSummary,
  projectSummaries,
  queueGroups,
  type Sample,
  type Segment,
  segmentPlace,
  segmentWord,
  shipBuckets,
  STAGE_COLUMNS,
  type StageColumn,
  type StageHealth,
  stageHealth,
  type TicketChip,
  type ChipTrail,
  type StatusPart,
  type TrailStep,
  type StoppedTicket,
  stoppedTickets,
  cardLabel,
  cardStatus,
  ticketNow,
  ticketWrong,
  type TicketAsk,
  ticketAsks,
  timelineAxis,
  type Track,
  tracks,
} from "./factory-views-model";
import { emptyFloorLine, NO_AGENTS } from "./floor-reads-model";
import { InAppLink, isPlainClick } from "./in-app-link";
import { kindOn, pullsNameTickets, refOn } from "./issue-link";
import { lazyNamed } from "./lazy";
import { Loading, SkeletonRows, SkeletonStats } from "./loading";
import { projectHue } from "./project-rail-model";
import { ProjectSleepButton } from "./project-sleep";
import { expressionFor } from "./shell-parts";
import { type PanelTab, tabKey, tabKeyTarget, ticketRows } from "./side-panel-model";
import { Tip, TipCard, TipSection } from "./tip";
import { toast } from "./toast";
import { useTicketDetail, useTimeFormat } from "./use-reads";

export const ROLE_TITLE: Record<LoopRole, string> = {
  coder: "Coders",
  triager: "Triager",
  "ci-doctor": "CI doctor",
  "pr-medic": "PR medic",
  clerk: "Clerk",
  verifier: "Verifier",
  sentinel: "Sentinel",
  reviewer: "Reviewer",
};

/** The order a ticket passes the roles, as the lanes draw them. */
const ROLE_ORDER: readonly LoopRole[] = ["triager", "coder", "reviewer", "pr-medic", "ci-doctor", "clerk", "verifier", "sentinel"];

/**
 * What the views share with the rest of the shell: each project's rail
 * letters, and each agent's loop record, which its face is drawn from. A
 * context, so a chip deep in a table needs no prop for either.
 */
export interface FloorLook {
  /** `projectMarks` over the same list the rail draws, so a project reads the same in both. */
  marks: ReadonlyMap<string, string>;
  /** What each project is called, for those with a name of their own (#925). */
  names?: ReadonlyMap<string, string>;
  /** By `agentKey`. */
  loops: ReadonlyMap<string, DashboardLoop>;
}

export const agentKey = (project: string, loop: string): string => `${project}\n${loop}`;

export const FloorContext = createContext<FloorLook>({ marks: new Map(), loops: new Map() });

/**
 * An agent's look, the rail's colours at a larger size. The blues are the work
 * (vivid when moving, pale when parked on CI); grey is an agent with nothing
 * to take; amber is a pause the operator chose; red is a stop someone has to
 * look at; a hollow ring is an agent that is not running at all.
 */
export const AGENT_LOOK: Record<AgentState, string> = {
  working: "bg-factory shadow-[0_0_8px_var(--factory)] motion-safe:animate-pulse",
  waiting: "bg-factory-wait/80",
  idle: "bg-factory-idle/70",
  paused: "bg-status-warn/80",
  blocked: "bg-status-bad",
  down: "ring-1 ring-inset ring-muted-foreground/60",
};

export function AgentDot({ state, className }: { state: AgentState; className?: string }) {
  return <span className={cn("block size-2 shrink-0 rounded-full transition-colors duration-500", AGENT_LOOK[state], className)} />;
}

/** An agent on hover, wherever its name or square is drawn: who, in what state, on what, and its last word. */
export function AgentCard({ agent }: { agent: AgentCell }) {
  const hover = agent.hover;
  return (
    <TipCard
      eyebrow={`${agent.project} · ${hover.role}`}
      title={
        <span className="inline-flex items-center gap-2">
          {agent.loop}
          <span className="inline-flex items-center gap-1.5 text-[11px] font-normal text-muted-foreground">
            <AgentDot state={agent.state} className="size-1.5" />
            {AGENT_WORD[agent.state]}
          </span>
        </span>
      }
      rows={[
        hover.ticket !== null && ["Ticket", hover.ticket],
        hover.case !== null && ["Case", hover.case],
        hover.phase !== null && ["Phase", hover.phase],
        hover.last !== null && ["Last", hover.last],
        hover.age !== null && ["When", `${hover.age} ago`],
      ]}
      footer={hover.stop ?? undefined}
    />
  );
}

/** The agent's creature, with the face the sidebar and its own page give it. */
export function AgentFace({ project, loop, className }: { project: string; loop: string; className?: string }) {
  const entry = useContext(FloorContext).loops.get(agentKey(project, loop));
  return (
    <Blobatar
      name={loop}
      className={cn("size-5", className)}
      {...(entry === undefined ? {} : { blobatar: { expression: expressionFor(entry) } })}
    />
  );
}

/** The project's letters on its own hue, as its rail tile draws them. */
export function ProjectMark({ id }: { id: string }) {
  const mark = useContext(FloorContext).marks.get(id) ?? id.slice(0, 2).toUpperCase();
  const hue = projectHue(id);
  return (
    <span
      aria-hidden
      className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md px-1 text-[10px] font-semibold"
      style={{ backgroundColor: `oklch(0.7 0.11 ${hue} / 0.16)`, color: `oklch(var(--rail-mark-l) 0.11 ${hue})` } as CSSProperties}
    >
      {mark}
    </span>
  );
}

/** A project, by its mark and name, linking to its Agents page. */
function ProjectName({ id, quiet = false, compact = false }: { id: string; quiet?: boolean; compact?: boolean }) {
  const name = useContext(FloorContext).names?.get(id) ?? id;
  return (
    <InAppLink href={`/p/${encodeURIComponent(id)}`} title={name} className="group/project inline-flex max-w-full min-w-0 items-center gap-2 align-middle">
      <ProjectMark id={id} />
      {/* Compact, a narrow screen keeps the mark alone; the name stays for a screen reader. */}
      <span className={cn("truncate text-sm group-hover/project:underline", quiet ? "text-muted-foreground" : "font-medium", compact && "max-sm:sr-only")}>
        {name}
      </span>
    </InAppLink>
  );
}

const isQuiet = (agent: Pick<AgentLine, "state">) => agent.state === "idle" || agent.state === "down";

/** An agent, its face and its name, and with `detail` what it is on, linking to its loop page. */
function AgentChip({ agent, detail = false, dot = true }: { agent: AgentLine; detail?: boolean; dot?: boolean }) {
  const quiet = isQuiet(agent);
  return (
    <Tip content={<AgentCard agent={agent} />} card>
      <InAppLink href={agent.href} className="group/agent inline-flex min-w-0 items-center gap-1.5 text-xs">
        <AgentFace project={agent.project} loop={agent.loop} className={cn("size-4", agent.state === "down" && "opacity-50 grayscale")} />
        <span className={cn("group-hover/agent:underline", quiet ? "text-muted-foreground" : "font-medium")}>{agent.loop}</span>
        {dot && <AgentDot state={agent.state} className="size-1.5" />}
        {detail && !quiet && (
          <span className="truncate text-muted-foreground">
            {agent.issue !== null && <span className="font-mono">#{agent.issue} </span>}
            {agent.doing}
          </span>
        )}
      </InAppLink>
    </Tip>
  );
}

/** The quiet agents of a project, by state: a dot and its word, then who. */
function QuietAgents({ agents }: { agents: readonly AgentLine[] }) {
  if (agents.length === 0) return null;
  const states = [...new Set(agents.map((agent) => agent.state))];
  return (
    <div className="space-y-1.5">
      {states.map((state) => (
        <div key={state} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 max-md:gap-y-0">
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <AgentDot state={state} />
            {AGENT_WORD[state]}
          </span>
          {agents
            .filter((agent) => agent.state === state)
            .map((agent) => (
              <AgentChip key={agent.key} agent={agent} dot={false} />
            ))}
        </div>
      ))}
    </div>
  );
}

/** A titled, bordered section that folds, as the Backlog draws its own. */
function Panel({
  title,
  count,
  detail,
  mark,
  open = true,
  children,
}: {
  title: string;
  /** A node only for the placeholder a loading view draws in its place. */
  count: number | ReactNode;
  detail?: string;
  mark?: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible data-page-bleed defaultOpen={open} className="group/panel rounded-xl border">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-baseline gap-3 px-4 py-3 text-left select-none max-md:flex-wrap max-md:gap-y-1">
        {mark && <span className="self-center">{mark}</span>}
        <span className="shrink-0 text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
        {detail && <span className="truncate text-xs text-muted-foreground max-md:order-last max-md:basis-full max-md:whitespace-normal">{detail}</span>}
        <span className="ml-auto text-xs text-muted-foreground group-data-[state=open]/panel:hidden">show</span>
        <span className="ml-auto hidden text-xs text-muted-foreground group-data-[state=open]/panel:inline">hide</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p data-page-bleed className="rounded-xl border px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/* ---------------------------------------------------------------- counts */

function Count({ label, value, tone, onJump }: { label: string; value: number; tone?: string; onJump?: () => void }) {
  const body = (
    <>
      <span className={cn("text-2xl font-semibold tracking-tight tabular-nums", value > 0 ? tone : "text-muted-foreground")}>{value}</span>
      <span className="text-sm text-muted-foreground">{label}</span>
    </>
  );
  // A zero has no rows to show, so it stays plain text.
  if (onJump === undefined || value === 0) return <div className="flex items-baseline gap-2">{body}</div>;
  return (
    <button type="button" onClick={onJump} className="group/count flex cursor-pointer items-baseline gap-2 [&>span:last-child]:group-hover/count:text-foreground">
      {body}
    </button>
  );
}

/** The figures' labels, in the order `Counts` draws them, so its placeholder carries the same ones. */
const COUNT_LABELS = ["working", "waiting on CI", "idle", "need you", "queued", "shipped 24h"] as const;

/** The floor in six figures, above every view. `onInbox` opens the list the "need you" figure counts. */
export function Counts({ reads, nowMs, onInbox }: { reads: readonly ProjectRead[]; nowMs: number; onInbox: () => void }) {
  const { live, dormant } = projectSummaries(reads, nowMs);
  const groups = attention(reads, nowMs);
  const asks = ticketAsks(reads, nowMs);
  const sum = (pick: (project: ProjectSummary) => number) => [...live, ...dormant].reduce((total, project) => total + pick(project), 0);
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
      <Count label={COUNT_LABELS[0]} value={groups.moving.length} tone="text-factory" />
      <Count label={COUNT_LABELS[1]} value={groups.waiting.length} tone="text-factory-wait" />
      <Count label={COUNT_LABELS[2]} value={groups.idle.length} tone="text-foreground" />
      <Count label={COUNT_LABELS[3]} value={groups["needs-you"].length + asks.length} tone="text-status-bad" onJump={onInbox} />
      <Count label={COUNT_LABELS[4]} value={sum((project) => project.tickets.queued)} tone="text-foreground" />
      <Count label={COUNT_LABELS[5]} value={sum((project) => project.tickets.shipped)} tone="text-status-good" />
    </div>
  );
}

/** The six figures before any project has answered: their labels at once, the figures to come. */
export function CountsLoading() {
  return <SkeletonStats labels={COUNT_LABELS} />;
}

/* ---------------------------------------------------------------- needs you */

/** A row's long text on a phone: a line of its own under the rest, in full, where a wide screen cuts it. */
const PHONE_OWN_LINE = "max-md:order-last max-md:basis-full max-md:break-words max-md:whitespace-normal";

/** A blocked agent: who, on what, why and for how long, opening its loop page. */
function BlockedLine({ item, nowMs }: { item: AttentionItem; nowMs: number }) {
  const when = age(item.at, nowMs);
  return (
    <li className="flex items-center gap-2 text-sm max-md:flex-wrap">
      {/* As wide as an ask's chevron, so the two kinds of line start their words together. */}
      <span className="flex w-3.5 shrink-0 justify-center">
        <AgentDot state={item.state} />
      </span>
      <InAppLink href={item.href} className="inline-flex shrink-0 items-center gap-1.5 font-medium hover:underline">
        <AgentFace project={item.project} loop={item.loop} className="size-4" />
        {item.loop}
      </InAppLink>
      <span className={cn("min-w-0 flex-1 truncate text-muted-foreground", PHONE_OWN_LINE)}>
        {item.issue !== null && <span className="font-mono text-xs">#{item.issue} </span>}
        {item.title && <span className="text-foreground">{item.title} · </span>}
        {item.why}
      </span>
      {when && <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-md:ml-auto">{when}</span>}
      <Button asChild variant="outline" size="xs">
        <InAppLink href={item.href}>Open</InAppLink>
      </Button>
    </li>
  );
}

/** One project's tickets that wait on a person for one reason, counted, opening to the list. */
function AskLine({ ask }: { ask: TicketAsk }) {
  return (
    <li>
      <Collapsible className="group/ask">
        <div className="flex items-center gap-2 text-sm">
          <CollapsibleTrigger className="group/trigger flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left max-md:min-h-8">
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/ask:rotate-90" />
            <span className="shrink-0 font-medium tabular-nums">{plural(ask.tickets.length, "ticket")}</span>
            <span className="truncate text-muted-foreground group-hover/trigger:text-foreground max-md:whitespace-normal">{ask.why}</span>
          </CollapsibleTrigger>
          <Button asChild variant="outline" size="xs">
            <InAppLink href={ask.href}>Backlog</InAppLink>
          </Button>
        </div>
        <CollapsibleContent>
          <ul className="space-y-1 pt-1.5 pb-1 pl-5.5 text-sm">
            {ask.tickets.map((ticket) => (
              <li key={ticket.number}>
                <div className="truncate max-md:whitespace-normal">
                  {ticket.url ? (
                    <a href={ticket.url} target="_blank" rel="noreferrer" className="font-mono text-xs text-muted-foreground hover:underline">
                      {ticket.ref}
                    </a>
                  ) : (
                    <span className="font-mono text-xs text-muted-foreground">{ticket.ref}</span>
                  )}{" "}
                  {ticket.title}
                </div>
                {/* Below the title and whole: the reason is what the operator opened the group for. */}
                {ticket.detail && <p className="text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">{ticket.detail}</p>}
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/**
 * Everything that waits on the operator, a block per project: its blocked
 * agents, then its tickets by reason. One project's asks are read together,
 * so its name is written once instead of on every line.
 */
function NeedsYou({ items, asks, nowMs }: { items: readonly AttentionItem[]; asks: readonly TicketAsk[]; nowMs: number }) {
  if (items.length === 0 && asks.length === 0) return null;
  const tickets = asks.reduce((sum, ask) => sum + ask.tickets.length, 0);
  const projects = [...new Set([...items.map((item) => item.project), ...asks.map((ask) => ask.project)])];
  const detail = [items.length > 0 && `${plural(items.length, "agent")} stopped`, tickets > 0 && `${plural(tickets, "ticket")} waiting on a person`]
    .filter(Boolean)
    .join(" · ");
  return (
    <Panel title="Needs you" count={items.length + asks.length} detail={detail} mark={<AgentDot state="blocked" />}>
      <ul className="divide-y">
        {projects.map((project) => (
          <li key={project} className="grid gap-x-6 gap-y-2 px-4 py-3 md:grid-cols-[14rem_minmax(0,1fr)]">
            <div className="min-w-0">
              <ProjectName id={project} />
            </div>
            <ul className="min-w-0 space-y-2 md:pt-0.5">
              {items
                .filter((item) => item.project === project)
                .map((item) => (
                  <BlockedLine key={item.key} item={item} nowMs={nowMs} />
                ))}
              {asks
                .filter((ask) => ask.project === project)
                .map((ask) => (
                  <AskLine key={ask.key} ask={ask} />
                ))}
            </ul>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ---------------------------------------------------------------- overview */

const BAR_PARTS = [
  ["working", "working", "bg-factory"],
  ["waiting", "waiting", "bg-factory-wait"],
  ["queued", "queued", "bg-muted-foreground/40"],
  ["shipped", "shipped 24h", "bg-status-good"],
] as const;

/** The project's tickets as one bar: what is moving, waiting, queued and shipped. */
export function TicketBar({ project }: { project: ProjectSummary }) {
  const { tickets } = project;
  const total = BAR_PARTS.reduce((sum, [key]) => sum + tickets[key], 0);
  if (total === 0) return <p className="text-xs text-muted-foreground">No tickets.</p>;
  return (
    <div className="w-full space-y-2">
      <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted">
        {BAR_PARTS.map(([key, label, color]) =>
          tickets[key] === 0 ? null : <span key={label} className={color} style={{ width: `${(tickets[key] / total) * 100}%` }} />,
        )}
      </div>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        {BAR_PARTS.filter(([key]) => tickets[key] > 0).map(([key, label, color]) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span className={cn("block size-1.5 rounded-full", color)} />
            {tickets[key]} {label}
          </span>
        ))}
      </p>
    </div>
  );
}

/** What a busy agent is doing and for how long, in the tone of its state. */
function DoingBadge({ agent, nowMs }: { agent: AgentLine; nowMs: number }) {
  const when = age(agent.lastAt, nowMs);
  return (
    <Badge variant="outline" className={cn("max-w-40 gap-1.5 font-normal text-muted-foreground", agent.state === "blocked" && "border-status-bad/30 text-status-bad")}>
      <AgentDot state={agent.state} className="size-1.5" />
      <span className="truncate">{agent.doing}</span>
      {when && <span className="tabular-nums">· {when}</span>}
    </Badge>
  );
}

/** A busy agent's ticket on a phone: under the agent and its badge, in full. */
const PHONE_CARD_TITLE = "max-md:order-last max-md:col-span-2 max-md:break-words max-md:whitespace-normal";

/** A project's agents: the busy ones with their ticket, what they do and since when, then the quiet ones by name. */
export function ProjectAgents({ project, nowMs }: { project: ProjectSummary; nowMs: number }) {
  const busy = project.agents.filter((agent) => !isQuiet(agent));
  return (
    <div className="space-y-3">
      {busy.length > 0 && (
        <ul className="space-y-2">
          {busy.map((agent) => (
            <li key={agent.key} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 text-sm max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-0">
              <InAppLink href={agent.href} className="inline-flex items-center gap-1.5 font-medium hover:underline">
                <AgentFace project={agent.project} loop={agent.loop} />
                {agent.loop}
              </InAppLink>
              <Tip content={<AgentCard agent={agent} />} card>
                {agent.issueUrl ? (
                  <a href={agent.issueUrl} target="_blank" rel="noreferrer" className={cn("truncate text-muted-foreground hover:underline", PHONE_CARD_TITLE)}>
                    <span className="font-mono text-xs">{agent.issueRef}</span> {agent.title}
                  </a>
                ) : (
                  // A tracker with no pages to link still has numbers.
                  <span className={cn("truncate text-muted-foreground", PHONE_CARD_TITLE)}>
                    {agent.issueRef !== null && <span className="font-mono text-xs">{agent.issueRef}</span>} {agent.title}
                  </span>
                )}
              </Tip>
              <DoingBadge agent={agent} nowMs={nowMs} />
            </li>
          ))}
        </ul>
      )}
      <QuietAgents agents={project.agents.filter(isQuiet)} />
    </div>
  );
}

function ProjectCard({ project, nowMs }: { project: ProjectSummary; nowMs: number }) {
  const { outcome } = project;
  return (
    <Card size="sm" data-item-card data-project-card={project.id}>
      <CardHeader>
        <CardTitle className="min-w-0">
          <ProjectName id={project.id} />
        </CardTitle>
        <CardDescription className={cn("text-xs tabular-nums", outcome.state === "failed" && "text-status-warn")}>
          {outcome.state === "loading"
            ? "Reading…"
            : outcome.state === "failed"
              ? "Could not be read"
              : project.agents.length === 0
                ? "No agents"
                : `${project.busy} of ${plural(project.agents.length, "agent")} mid-iteration`}
        </CardDescription>
        <CardAction>
          <ProjectSleepButton project={project.id} />
        </CardAction>
      </CardHeader>
      {outcome.state === "failed" && (
        // In full: the reason is what the operator acts on, and its end is often the part that says it.
        <CardContent className="text-xs break-words text-muted-foreground">{outcome.message}</CardContent>
      )}
      {project.agents.length > 0 && (
        <CardContent>
          <ProjectAgents project={project} nowMs={nowMs} />
        </CardContent>
      )}
      {outcome.state === "read" && (
        <CardFooter className="mt-auto">
          <TicketBar project={project} />
        </CardFooter>
      )}
    </Card>
  );
}

/** The projects with nothing running, folded to one line that opens. */
function Dormant({ projects, children }: { projects: readonly ProjectSummary[]; children?: ReactNode }) {
  if (projects.length === 0) return null;
  const agents = projects.reduce((sum, project) => sum + project.agents.length, 0);
  return (
    <Panel title="Not running" count={projects.length} detail={`${plural(agents, "agent")} down`} open={false}>
      {children ?? (
        <ul className="divide-y">
          {projects.map((project) => (
            <li key={project.id} className="flex items-center gap-4 px-4 py-2 max-md:flex-wrap max-md:gap-y-0">
              <span className="w-56 min-w-0 shrink-0 max-md:w-auto max-md:flex-1">
                <ProjectName id={project.id} />
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 max-md:order-last max-md:basis-full">
                {project.agents.length === 0 ? (
                  <span className="text-xs text-muted-foreground">No agents</span>
                ) : (
                  project.agents.map((agent) => <AgentChip key={agent.key} agent={agent} dot={false} />)
                )}
              </span>
              <ProjectSleepButton project={project.id} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Overview({ reads, nowMs }: { reads: readonly ProjectRead[]; nowMs: number }) {
  const { live, dormant } = projectSummaries(reads, nowMs);
  const groups = attention(reads, nowMs);
  return (
    <div className="space-y-4">
      <NeedsYou items={groups["needs-you"]} asks={ticketAsks(reads, nowMs)} nowMs={nowMs} />
      {live.length === 0 ? (
        <Empty>No project has an agent running.</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {live.map((project) => (
            <ProjectCard key={project.id} project={project} nowMs={nowMs} />
          ))}
        </div>
      )}
      <Dormant projects={dormant} />
    </div>
  );
}

/* ---------------------------------------------------------------- inbox */

const GROUP_TITLE: Record<Exclude<AttentionGroup, "needs-you">, string> = {
  moving: "Moving",
  waiting: "Waiting on CI or merge",
  idle: "Idle",
  down: "Down",
};

const GROUP_STATE: Record<Exclude<AttentionGroup, "needs-you">, AgentState> = {
  moving: "working",
  waiting: "waiting",
  idle: "idle",
  down: "down",
};

/** One agent in an inbox group: who, where, on what, and since when. */
function AgentRow({ item, nowMs }: { item: AttentionItem; nowMs: number }) {
  const when = age(item.at, nowMs);
  return (
    <li className="flex items-center gap-4 px-4 py-2 text-sm max-md:flex-wrap max-md:gap-x-2 max-md:gap-y-0">
      <InAppLink href={item.href} className="inline-flex w-24 shrink-0 items-center gap-1.5 font-medium hover:underline max-md:w-20">
        <AgentFace project={item.project} loop={item.loop} className={cn(item.state === "down" && "opacity-50 grayscale")} />
        <span className="truncate">{item.loop}</span>
      </InAppLink>
      {/* Never hidden: two projects can each run a loop of the same name. */}
      <span className="min-w-0 shrink-0 max-md:flex-1 md:w-56">
        <ProjectName id={item.project} quiet />
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-muted-foreground", PHONE_OWN_LINE)}>
        {item.issue !== null && <span className="font-mono text-xs">#{item.issue} </span>}
        {item.title && <span className="text-foreground">{item.title} · </span>}
        {item.why}
      </span>
      {when && <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-md:ml-auto">{when}</span>}
      <AgentDot state={item.state} />
    </li>
  );
}

/** The inbox groups folded under a toggle rather than listed: many agents, rarely news. */
const INBOX_FOLDED: readonly AttentionGroup[] = ["idle", "down"];

export function Inbox({ reads, nowMs }: { reads: readonly ProjectRead[]; nowMs: number }) {
  const groups = attention(reads, nowMs);
  const asks = ticketAsks(reads, nowMs);
  const folded = INBOX_FOLDED;
  const nothing = groups["needs-you"].length === 0 && asks.length === 0;
  return (
    <div className="space-y-3">
      {nothing && (
        <p data-page-bleed className="rounded-xl border px-4 py-3 text-sm text-muted-foreground">
          {emptyFloorLine(reads, {
            all: "Nothing is waiting on you.",
            some: "Nothing is waiting on you on the projects that were read.",
          })}
        </p>
      )}
      <NeedsYou items={groups["needs-you"]} asks={asks} nowMs={nowMs} />
      {ATTENTION_GROUPS.map((group) => {
        if (group === "needs-you") return null;
        const items = groups[group];
        // An empty folded group is noise; an empty Moving or Waiting is itself the news.
        if (items.length === 0 && folded.includes(group)) return null;
        const projects = new Set(items.map((item) => item.project)).size;
        return (
          <Panel
            key={group}
            title={GROUP_TITLE[group]}
            count={items.length}
            {...(items.length > 0 ? { detail: `across ${plural(projects, "project")}` } : {})}
            mark={<AgentDot state={GROUP_STATE[group]} />}
            open={!folded.includes(group)}
          >
            {items.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">None.</p>
            ) : (
              <ul className="divide-y">
                {items.map((item) => (
                  <AgentRow key={item.key} item={item} nowMs={nowMs} />
                ))}
              </ul>
            )}
          </Panel>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- matrix */

/** A table in the frame the page's other sections sit in. */
function Framed({ children }: { children: ReactNode }) {
  return <div data-page-box className="overflow-hidden rounded-xl border">{children}</div>;
}

const HEAD = "h-9 text-xs font-normal text-muted-foreground";

/** A project's row while the page holds no overview of it: still reading, or why it could not be read. */
function UnreadCell({ outcome, span }: { outcome: Exclude<ReadOutcome, { state: "read" }>; span: number }) {
  const failed = outcome.state === "failed";
  return (
    // `anywhere`, not `break-words`: a table column is sized by its longest unbreakable word, and a path is one.
    <TableCell colSpan={span} className={cn("align-top text-xs wrap-anywhere whitespace-normal", failed ? "text-status-warn" : "text-muted-foreground")}>
      {failed ? `Could not be read: ${outcome.message}` : "Reading…"}
    </TableCell>
  );
}

function MatrixRows({ projects, roles }: { projects: readonly ProjectSummary[]; roles: readonly LoopRole[] }) {
  return projects.map((project) => (
    <TableRow key={project.id}>
      <TableCell className="max-w-56 pl-4 align-top">
        <ProjectName id={project.id} />
      </TableCell>
      {project.outcome.state !== "read" ? (
        // One cell for the row: a dash per role would claim the project has no agents.
        <UnreadCell outcome={project.outcome} span={roles.length} />
      ) : (
        roles.map((role) => {
          const agents = project.agents.filter((agent) => agent.role === role);
          return (
            <TableCell key={role} className="align-top whitespace-normal">
              {agents.length === 0 ? (
                <span className="text-muted-foreground/50">—</span>
              ) : (
                <div className="flex flex-wrap gap-x-3 gap-y-1.5 py-0.5 max-md:gap-y-0">
                  {agents.map((agent) => (
                    <AgentChip key={agent.key} agent={agent} />
                  ))}
                </div>
              )}
            </TableCell>
          );
        })
      )}
    </TableRow>
  ));
}

export function Matrix({ reads, nowMs }: { reads: readonly ProjectRead[]; nowMs: number }) {
  const { live, dormant } = projectSummaries(reads, nowMs);
  const present = new Set([...live, ...dormant].flatMap((project) => project.agents.map((agent) => agent.role)));
  const roles = ROLE_ORDER.filter((role) => present.has(role));
  if (roles.length === 0) {
    return <Empty>{emptyFloorLine(reads, NO_AGENTS)}</Empty>;
  }
  const header = (
    <TableHeader>
      <TableRow className="hover:bg-transparent">
        <TableHead className={cn(HEAD, "pl-4")}>Project</TableHead>
        {roles.map((role) => (
          <TableHead key={role} className={HEAD}>
            {ROLE_TITLE[role]}
          </TableHead>
        ))}
      </TableRow>
    </TableHeader>
  );
  return (
    <div className="space-y-3">
      {live.length === 0 ? (
        <Empty>No project has an agent running.</Empty>
      ) : (
        <Framed>
          <Table>
            {header}
            <TableBody>
              <MatrixRows projects={live} roles={roles} />
            </TableBody>
          </Table>
        </Framed>
      )}
      <Dormant projects={dormant}>
        <Table>
          {header}
          <TableBody>
            <MatrixRows projects={dormant} roles={roles} />
          </TableBody>
        </Table>
      </Dormant>
      <StateLegend />
    </div>
  );
}

/** Every agent state, a dot and its word. */
export function StateLegend({ children }: { children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 text-xs text-muted-foreground">
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        {(Object.keys(AGENT_LOOK) as AgentState[]).map((state) => (
          <span key={state} className="inline-flex items-center gap-1.5">
            {/* Still: a pulsing mark in a legend reads as a live agent. */}
            <AgentDot state={state} className="animate-none!" />
            {AGENT_WORD[state]}
          </span>
        ))}
      </span>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- pipeline */

const COLUMN_TITLE: Record<StageColumn, string> = {
  queued: "Queued",
  coding: "Coding",
  review: "PR and CI",
  shipped: "Shipped 24h",
};

const PR_DOT: Record<PullState, string> = {
  merged: "bg-status-done",
  queued: "bg-status-info",
  green: "bg-status-good",
  testing: "bg-status-warn",
  failing: "bg-status-bad",
  open: "bg-muted-foreground",
};

/** How many chips a column shows before it says "+n". */
const COLUMN_LIMIT = 6;

const CHIP = "inline-flex h-6 items-center gap-1.5 rounded-md border px-1.5 text-xs";

const PR_WORD: Record<PullState, string> = {
  merged: "merged",
  queued: "in the merge queue",
  green: "checks green",
  testing: "checks running",
  failing: "checks failing",
  open: "open",
};

const STEP_TONE: Record<TrailStep["tone"], string> = {
  bad: "text-status-bad",
  good: "text-status-good",
  muted: "text-muted-foreground",
};

/** The hour alone today, the day with it before: a trail can span days, and a bare 02:27 PM cannot say which. */
const when = (tf: ReturnType<typeof useTimeFormat>, iso: string): string => (tf.date(iso) === tf.date(Date.now()) ? tf.time(iso) : tf.dayTime(iso));

function TrailLine({ step }: { step: TrailStep }) {
  const tf = useTimeFormat();
  return (
    <div className="grid grid-cols-[16px_1fr_auto] items-center gap-2 py-px">
      {step.n !== null ? (
        <span
          className={cn(
            "grid size-4 place-items-center rounded-full text-[9px]",
            step.live ? "bg-factory text-white" : step.tone === "bad" ? "bg-status-bad/20 text-status-bad" : "bg-muted text-muted-foreground",
          )}
        >
          {step.n}
        </span>
      ) : step.kind === "ci" && step.tone === "bad" ? (
        <RotateCcw aria-label="bounced" className="mx-auto size-3 text-status-bad" />
      ) : (
        <span aria-hidden className={cn("mx-auto size-1.5 rounded-full bg-current", STEP_TONE[step.tone])} />
      )}
      <span className="truncate">
        <span className={step.kind === "iteration" ? undefined : STEP_TONE[step.tone]}>{step.label}</span>{" "}
        <span className="text-muted-foreground">{when(tf, step.startedAt)}</span>
      </span>
      <span className="text-muted-foreground tabular-nums">
        {duration(step.ms)}
        {step.live ? "…" : ""}
      </span>
    </div>
  );
}

/** What a pipeline chip says on hover: the ticket, who holds it, its PR, and how it has gone since the claim. */
function ChipCard({ chip }: { chip: TicketChip }) {
  const tf = useTimeFormat();
  const trail = chip.trail;
  const rows: [string, ReactNode][] = [];
  if (chip.agent) rows.push(["Agent", `${chip.agent.loop} · ${AGENT_WORD[chip.agent.state]}`]);
  if (chip.pr && chip.pr.state !== "merged") {
    rows.push([
      "Checks",
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("block size-1.5 rounded-full", PR_DOT[chip.pr.state])} />
        {PR_WORD[chip.pr.state]}
      </span>,
    ]);
  }
  if (chip.act) rows.push(["Who acts", <ActorLine actor={chip.act} full className="text-[11px] leading-4" />]);
  else if (chip.held) rows.push(["Held", chip.held]);
  if (trail !== null && trail.iterations > 0) {
    rows.push([
      "Iteration",
      <span>
        {trail.iterations}
        {trail.bounces !== null && trail.bounces > 0 && (
          <span className={trail.bounces >= 3 ? "text-status-bad" : "text-status-warn"}>
            {" "}
            · {trail.bounces} CI bounce{trail.bounces === 1 ? "" : "s"}
          </span>
        )}
      </span>,
    ]);
  }
  if (trail !== null && trail.ms !== null) {
    rows.push(["On ticket", `${duration(trail.ms)}${trail.claimedAt ? ` · since ${tf.time(trail.claimedAt)}` : ""}`]);
  }
  const waited = [
    trail !== null && trail.ciMs > 0 ? `CI ${duration(trail.ciMs)}` : null,
    trail !== null && trail.queueMs > 0 ? `queue ${duration(trail.queueMs)}` : null,
  ].filter((part): part is string => part !== null);
  return (
    <TipCard
      eyebrow={`#${chip.number}${chip.pr ? ` · PR #${chip.pr.number}` : ""}`}
      title={chip.title}
      rows={rows}
      footer={waited.length > 0 ? `waited on ${waited.join(" · ")}` : undefined}
    >
      {trail !== null && trail.steps.length > 0 && (
        <TipSection label={`Timeline${trail.earlier > 0 ? ` · ${trail.earlier} earlier` : ""}`}>
          {trail.steps.map((step, index) => (
            // Two waits can end in the same second; the order is the identity.
            // oxlint-disable-next-line react/no-array-index-key
            <TrailLine key={index} step={step} />
          ))}
        </TipSection>
      )}
    </TipCard>
  );
}

const MENU_ITEM = "py-1.5 text-[13px]";

export function copy(text: string, what: string) {
  const done = (ok: boolean) =>
    toast(ok ? { tone: "success", title: `Copied ${what}`, key: "chip-copy" } : { tone: "error", title: `Could not copy ${what}`, key: "chip-copy" });
  void copyText(text).then(done);
}

const openOut = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** What a right click on a pipeline chip offers: the hover card says, this menu does. */
function ChipMenu({ chip, project }: { chip: TicketChip; project: string }) {
  const build = chip.trail?.failedBuild ?? null;
  const links = [
    chip.url === null ? null : { label: `#${chip.number}`, url: chip.url, what: "the ticket link" },
    chip.pr?.url ? { label: `PR #${chip.pr.number}`, url: chip.pr.url, what: "the PR link" } : null,
  ].filter((link): link is { label: string; url: string; what: string } => link !== null);
  return (
    <ContextMenuContent className="min-w-56 p-1">
      {chip.url !== null && (
        <ContextMenuItem className={MENU_ITEM} onSelect={() => openOut(chip.url!)}>
          <ExternalLink />
          Open #{chip.number}
        </ContextMenuItem>
      )}
      {chip.pr?.url && (
        <ContextMenuItem className={MENU_ITEM} onSelect={() => openOut(chip.pr!.url!)}>
          <GitPullRequest />
          Open PR #{chip.pr.number}
        </ContextMenuItem>
      )}
      {build !== null && (
        <ContextMenuItem className={MENU_ITEM} onSelect={() => openOut(build)}>
          <CircleX className="text-status-bad" />
          Open failed build
        </ContextMenuItem>
      )}
      {(chip.url !== null || chip.pr?.url || build !== null) && <ContextMenuSeparator />}
      {chip.agent && (
        <ContextMenuItem asChild className={MENU_ITEM}>
          <InAppLink href={chip.agent.href}>
            <Activity />
            Go to {chip.agent.loop}
          </InAppLink>
        </ContextMenuItem>
      )}
      <ContextMenuItem asChild className={MENU_ITEM}>
        <InAppLink href={`/p/${encodeURIComponent(project)}`}>
          <FolderOpen />
          Go to {project}
        </InAppLink>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger className={MENU_ITEM}>
          <Copy />
          Copy
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-44 p-1">
          <ContextMenuItem className={MENU_ITEM} onSelect={() => copy(`#${chip.number}`, `#${chip.number}`)}>
            #{chip.number}
          </ContextMenuItem>
          {links.map((link) => (
            <ContextMenuItem key={link.url} className={MENU_ITEM} onSelect={() => copy(link.url, link.what)}>
              {link.label} link
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </ContextMenuContent>
  );
}

/** Opens a chip's drawer: the whole ticket, its trail and where to go next. Null outside the pipeline. */
const DrawerContext = createContext<((project: string, key: string) => void) | null>(null);

/*
 * The side panel's own ticket and PR views, in the drawer: the full ticket
 * (labels, assignees, description, comments) and its PRs, read on demand
 * through the tracker and gh like the panel reads them. Their chunk carries
 * the Markdown renderer, so it loads the first time a drawer opens.
 */
const DETAIL_LOADING = (
  <div className="space-y-2 p-4">
    <Skeleton className="h-5 w-3/4 rounded-md" />
    <Skeleton className="h-4 w-1/2 rounded-md" />
  </div>
);
const TicketDetailPanel = lazyNamed(() => import("./pull-detail"), "TicketDetailPanel", DETAIL_LOADING);
const PullDetailPanel = lazyNamed(() => import("./pull-detail"), "PullDetailPanel", DETAIL_LOADING);

function Chip({ chip, project }: { chip: TicketChip; project: string }) {
  const openDrawer = useContext(DrawerContext);
  return (
    <ContextMenu>
      <Tip content={<ChipCard chip={chip} />} card>
        <ContextMenuTrigger asChild>
          <span
            data-chip
            className={cn(
              CHIP,
              "max-md:h-8",
              openDrawer !== null && "cursor-pointer hover:bg-muted/60",
              chip.agent && chip.agent.state !== "down" && "border-factory/60 bg-factory/10",
              chip.agent?.state === "blocked" && "border-status-bad/50 bg-status-bad/10",
              chip.pr?.state === "merged" && "border-status-good/30 text-status-good",
              chip.held !== null && "border-dashed text-muted-foreground",
            )}
            onClick={(event) => {
              // The agent's name keeps its own link; the rest of the chip opens the drawer.
              if (openDrawer === null || (event.target as HTMLElement).closest("a") !== null) return;
              openDrawer(project, chip.key);
            }}
          >
            {chip.url ? (
              <a
                href={chip.url}
                target="_blank"
                rel="noreferrer"
                className="font-mono hover:underline"
                onClick={(event) => {
                  // A modified click keeps the browser's meaning: open the tracker.
                  if (openDrawer === null || !isPlainClick(event)) return;
                  event.preventDefault();
                  openDrawer(project, chip.key);
                }}
              >
                #{chip.number}
              </a>
            ) : (
              <span className="font-mono">#{chip.number}</span>
            )}
            {chip.pr && chip.pr.state !== "merged" && <span className={cn("block size-1.5 rounded-full", PR_DOT[chip.pr.state])} />}
            {chip.agent && (
              <InAppLink href={chip.agent.href} className="inline-flex items-center gap-1 font-medium text-foreground hover:underline">
                <AgentFace project={project} loop={chip.agent.loop} className="size-4" />
                {chip.agent.loop}
              </InAppLink>
            )}
          </span>
        </ContextMenuTrigger>
      </Tip>
      <ChipMenu chip={chip} project={project} />
    </ContextMenu>
  );
}

/** How many hidden tickets the "+n" card lists before it only counts the rest. */
const OVERFLOW_LIMIT = 8;

/** The tickets a column hides behind its "+n": a short list, so a long column cannot become a wall of text. */
function OverflowCard({ chips, project, column }: { chips: readonly TicketChip[]; project: string; column: StageColumn }) {
  const listed = chips.slice(0, OVERFLOW_LIMIT);
  const rest = chips.length - listed.length;
  return (
    <TipCard
      eyebrow={`${COLUMN_TITLE[column]} · ${project}`}
      title={`${chips.length} more ticket${chips.length === 1 ? "" : "s"}`}
      footer={rest > 0 ? `and ${rest} more in the backlog` : undefined}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 px-3 py-2">
        {listed.map((chip) => (
          <div key={chip.key} className="contents">
            <span className="text-muted-foreground tabular-nums">#{chip.number}</span>
            <span className="truncate font-sans">{chip.title}</span>
          </div>
        ))}
      </div>
    </TipCard>
  );
}

/** A folded row's "+n": only a label, since a click on it opens the row like the rest of the cell. */
function More({ chips, project, column, limit }: { chips: readonly TicketChip[]; project: string; column: StageColumn; limit: number }) {
  if (chips.length <= limit) return null;
  return (
    <Tip content={<OverflowCard chips={chips.slice(limit)} project={project} column={column} />} card>
      <span className="self-center px-1 text-xs text-muted-foreground tabular-nums">+{chips.length - limit}</span>
    </Tip>
  );
}

function PipelineCell({ chips, project, column }: { chips: readonly TicketChip[]; project: string; column: StageColumn }) {
  if (chips.length === 0) return <span className="text-muted-foreground/50">—</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {chips.slice(0, COLUMN_LIMIT).map((chip) => (
        <Chip key={chip.key} chip={chip} project={project} />
      ))}
      <More chips={chips} project={project} column={column} limit={COLUMN_LIMIT} />
    </div>
  );
}

/* ---------------------------------------------------------------- stage health */

/** Each column's header: its count across every project, and the one figure that says how the stage is doing. */
function StageHead({ column, health, nowMs }: { column: StageColumn; health: StageHealth; nowMs: number }) {
  const line: ReactNode = (() => {
    switch (column) {
      case "queued":
        return (
          <>
            {health.queued.ready} ready · {health.queued.held} held
          </>
        );
      case "coding":
        return health.coding.count === 0 ? (
          "nothing in hand"
        ) : (
          <>
            {health.coding.oldestMs !== null && <>oldest {duration(health.coding.oldestMs)} · </>}
            {plural(health.coding.iterations, "iteration")}
          </>
        );
      case "review":
        return health.review.count === 0 ? (
          "no open PR"
        ) : (
          <>
            {health.review.failing > 0 ? (
              <span className="text-status-bad">{health.review.failing} failing</span>
            ) : (
              <span className="text-status-good">none failing</span>
            )}
            {health.review.ciMs > 0 && <> · {duration(health.review.ciMs)} on CI</>}
          </>
        );
      case "shipped":
        return health.shipped.count === 0 ? (
          "nothing merged"
        ) : (
          <>
            {health.shipped.perHour.toFixed(1)}/h
            {health.shipped.lastAt !== null && <> · last {age(health.shipped.lastAt, nowMs)} ago</>}
          </>
        );
    }
  })();
  return (
    <div className="py-2 leading-tight">
      <div className="text-foreground">
        {COLUMN_TITLE[column]} <span className="text-muted-foreground tabular-nums">{health[column].count}</span>
      </div>
      <div className="mt-0.5 truncate text-[11px] tabular-nums">{line}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- expanded row */

const HELD_TITLE: Record<HeldKind, string> = {
  human: "On a person",
  stuck: "Stuck",
  blocked: "Blocked behind another",
  occupied: "Behind a pick",
};

const STRIP_TONE: Record<TrailStep["tone"], string> = {
  bad: "bg-status-bad",
  good: "bg-status-good",
  muted: "bg-muted-foreground/40",
};

/** One step's card: what it was, when, for how long, and what failed. */
function StepCard({ step, steps }: { step: TrailStep; steps: readonly TrailStep[] }) {
  const tf = useTimeFormat();
  const from = Date.parse(step.startedAt);
  const ci = steps.filter((other) => other.kind === "ci");
  const title =
    step.kind === "iteration"
      ? `${step.n === 1 ? "First try" : `Try ${step.n}`}: ${step.live ? "running" : (step.ended ?? "ended")}`
      : step.kind === "ci"
        ? `CI run ${ci.indexOf(step) + 1} of ${ci.length}: ${step.ended}`
        : `Merge queue: ${step.ended}`;
  return (
    <TipCard
      className="w-64"
      eyebrow={`${when(tf, step.startedAt)} to ${step.live ? "now" : tf.time(from + step.ms)} · ${duration(step.ms)}`}
      title={title}
      rows={[
        step.kind === "iteration" ? ["Agent", step.label.split(" · ")[0]] : false,
        step.failed.length > 0 ? ["Failed", step.failed.join(", ")] : false,
        step.url ? ["Build", `#${step.url.split("/").pop()}`] : false,
      ]}
    />
  );
}

/** A trail's line: its steps placed on the clock, each with its own card on hover. */
function TrailLane({
  label,
  steps,
  all,
  fromMs,
  total,
  tail,
  ticks,
}: {
  label: string;
  steps: readonly TrailStep[];
  all: readonly TrailStep[];
  fromMs: number;
  total: number;
  /** What the lane is doing now that no record holds yet: the PR's live wait, from its last record to now. */
  tail: { fromMs: number; tone: StatusPart["tone"]; text: string; since: string } | null;
  /** Tries after the first, marked where each began, so a restart shows on the PR's line. */
  ticks: readonly TrailStep[];
}) {
  return (
    <div aria-label={label}>
      {/* A taller row than the line, so a thin stretch is still easy to hover. */}
      <div className="relative h-2">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted-foreground/15" />
        {steps.map((step, index) => (
          // The order is the identity: two waits can share a start.
          // oxlint-disable-next-line react/no-array-index-key
          <Tip key={index} card content={<StepCard step={step} steps={all} />}>
            <span
              className="group/seg absolute inset-y-0 flex cursor-default items-center"
              style={{ left: `${((Date.parse(step.startedAt) - fromMs) / total) * 100}%`, width: `max(${(step.ms / total) * 100}%, 3px)` }}
              // A stretch explains itself; the rest of the card opens the drawer.
              onClick={(event) => event.stopPropagation()}
            >
              <span
                className={cn("block h-1 w-full rounded-full transition-[height] group-hover/seg:h-1.5", step.live ? "bg-factory" : STRIP_TONE[step.tone])}
              />
            </span>
          </Tip>
        ))}
        {ticks.map((step, index) => (
          // oxlint-disable-next-line react/no-array-index-key
          <Tip key={`t${index}`} card content={<StepCard step={step} steps={all} />}>
            <span
              className="group/tick absolute inset-y-0 z-10 flex w-2 -translate-x-1/2 cursor-default justify-center"
              style={{ left: `${((Date.parse(step.startedAt) - fromMs) / total) * 100}%` }}
              onClick={(event) => event.stopPropagation()}
            >
              <span className="block h-full w-px bg-foreground/70 group-hover/tick:w-0.5 group-hover/tick:bg-foreground" />
            </span>
          </Tip>
        ))}
        {tail !== null && (
          <Tip card content={<TipCard className="w-64" eyebrow={`since ${tail.since}, the last thing recorded`} title={`Now: ${tail.text}`} />}>
            <span
              className="group/seg absolute inset-y-0 right-0 flex cursor-default items-center"
              style={{ left: `${((tail.fromMs - fromMs) / total) * 100}%`, minWidth: 3 }}
              onClick={(event) => event.stopPropagation()}
            >
              <span className={cn("block h-1 w-full animate-pulse rounded-full transition-[height] group-hover/seg:h-1.5", TAIL_TONE[tail.tone])} />
            </span>
          </Tip>
        )}
      </div>
    </div>
  );
}

const TAIL_TONE: Record<StatusPart["tone"], string> = {
  bad: "bg-status-bad/70",
  good: "bg-status-good/70",
  warn: "bg-status-warn/70",
  muted: "bg-muted-foreground/40",
  info: "bg-status-info/70",
};

/**
 * A ticket's PR on one line, claim to now: each CI run and merge-queue wait
 * where it fell, a tick where each new try began, and an empty stretch where
 * nothing waited. A wait is only recorded once it ends, so the PR's live state
 * draws as a pulsing tail from its last record to now. A ticket with nothing on
 * it yet draws no line.
 */
function TrailStrip({ chip, trail }: { chip: TicketChip; trail: ChipTrail }) {
  const tf = useTimeFormat();
  const all = trail.all;
  if (all.length === 0) return null;
  const starts = all.map((step) => Date.parse(step.startedAt));
  const fromMs = Math.min(trail.claimedAt !== null ? Date.parse(trail.claimedAt) : Infinity, ...starts);
  const nowMs = Date.now();
  const toMs = Math.max(nowMs, ...all.map((step, index) => starts[index]! + step.ms));
  const total = Math.max(1, toMs - fromMs);
  const waits = all.filter((step) => step.kind !== "iteration");
  const ticks = all.filter((step) => step.kind === "iteration" && (step.n ?? 1) > 1);
  const lastWaitEnd = waits.length > 0 ? Math.max(...waits.map((step) => Date.parse(step.startedAt) + step.ms)) : null;
  const now = ticketNow(chip.pr);
  const tail =
    chip.pr !== null && chip.pr.state !== "merged" && chip.pr.state !== "open" && lastWaitEnd !== null && lastWaitEnd < nowMs
      ? { fromMs: lastWaitEnd, tone: now.tone, text: now.text.toLowerCase(), since: tf.time(lastWaitEnd) }
      : null;
  if (waits.length === 0 && ticks.length === 0) return null;
  return (
    <div className="mt-1.5">
      <TrailLane label="PR" steps={waits} all={all} fromMs={fromMs} total={total} tail={tail} ticks={ticks} />
    </div>
  );
}

export const STATUS_TONE: Record<StatusPart["tone"], string> = {
  bad: "text-status-bad",
  good: "text-status-good",
  warn: "text-status-warn",
  muted: "text-muted-foreground",
  info: "text-status-info",
};

const STATUS_DOT: Record<StatusPart["tone"], string> = {
  bad: "bg-status-bad",
  good: "bg-status-good",
  warn: "bg-status-warn",
  muted: "bg-muted-foreground/60",
  info: "bg-factory",
};

/**
 * A chip grown into a card, kept to three quiet lines: which ticket, its title,
 * and where it stands (`cardStatus`). Only a ticket that stays stopped until a
 * person moves is written in red, so those are the ones that stand out; the PR,
 * the trail and the reason are in the drawer the card opens. `named` says whose
 * ticket it is, where cards of several projects stand together.
 */
function TicketCard({ chip, project, named = false }: { chip: TicketChip; project: string; named?: boolean }) {
  const openDrawer = useContext(DrawerContext);
  const status = cardStatus(chip, Date.now());
  const about = named ? project : cardLabel(chip.labels);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          data-ticket-card
          onClick={() => openDrawer?.(project, chip.key)}
          className="block w-full min-w-0 cursor-pointer rounded-md border bg-card px-2 py-1.5 text-left text-xs outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
            <span className="font-mono">#{chip.number}</span>
            {about !== null && <span className="min-w-0 truncate">{about}</span>}
            {chip.trail?.ms != null && <span className="ml-auto shrink-0 tabular-nums">{duration(chip.trail.ms)}</span>}
          </span>
          <span className="mt-0.5 block truncate">{chip.title}</span>
          <span className={cn("mt-1 flex min-w-0 items-center gap-1.5 text-[10.5px]", status.tone === "bad" ? "text-status-bad" : "text-muted-foreground")}>
            <span className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[status.tone])} aria-hidden />
            <span className="truncate">{status.text}</span>
          </span>
        </button>
      </ContextMenuTrigger>
      <ChipMenu chip={chip} project={project} />
    </ContextMenu>
  );
}

/** How many cards each list above the table shows before its "+n more". */
const STOPPED_CARDS = 4;

function StoppedList({ title, tickets }: { title: string; tickets: readonly StoppedTicket[] }) {
  const [all, setAll] = useState(false);
  const listId = useId();
  if (tickets.length === 0) return null;
  const hidden = tickets.length - STOPPED_CARDS;
  return (
    <section aria-label={title} className="min-w-0 flex-1">
      <h3 className="mb-1.5 flex items-baseline gap-2 text-xs font-medium">
        {title}
        <span className="font-normal text-muted-foreground tabular-nums">{tickets.length}</span>
      </h3>
      <div id={listId} className="grid gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]">
        {(all ? tickets : tickets.slice(0, STOPPED_CARDS)).map(({ chip, project }) => (
          <TicketCard key={chip.key} chip={chip} project={project} named />
        ))}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={all}
          aria-controls={listId}
          className="mt-1 cursor-pointer rounded-md px-1.5 py-1 text-xs text-muted-foreground tabular-nums outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-8"
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `+${hidden} more`}
        </button>
      )}
    </section>
  );
}

/**
 * Above the table, whatever row is open: the tickets that go nowhere until a
 * person moves. Nothing is drawn when there are none.
 */
function Stopped({ rows, nowMs }: { rows: readonly PipelineRow[]; nowMs: number }) {
  const { you, nobody } = stoppedTickets(rows, nowMs);
  if (you.length === 0 && nobody.length === 0) return null;
  return (
    <div data-stopped className="flex items-start gap-6 max-lg:flex-col max-lg:gap-4 max-lg:[&>section]:w-full">
      <StoppedList title="Waiting on you" tickets={you} />
      <StoppedList title="Stuck, nobody on it" tickets={nobody} />
    </div>
  );
}

const GROUP_LABEL = "flex items-baseline justify-between text-[11px] text-muted-foreground";

/** How many cards an expanded queue shows per group, and the moving columns in all, before their "+n" is clicked. */
const READY_CARDS = 4;
const HELD_CARDS = 2;
const MOVING_CARDS = 8;
const SHIPPED_CHIPS = 9;

/** One column of an open row scrolls on its own, so a long queue neither pushes the page down nor hides its neighbours. */
const COLUMN_HEIGHT = "max-h-[70vh]";
/** The negative margin and the padding cancel out: they keep focus rings unclipped and the scrollbar off the cards. */
const COLUMN_SCROLL = "-mx-1 overflow-y-auto px-1 pb-1 [scrollbar-width:thin]";

/**
 * A list of an open row: its first `limit` tickets and a "+n" that lists the
 * rest in place. Open, the button sticks to the column's bottom edge, so
 * folding a hundred cards does not need a scroll to the end of them.
 */
function FoldedList({
  chips,
  project,
  column,
  limit,
  className,
  label,
  draw,
}: {
  chips: readonly TicketChip[];
  project: string;
  column: StageColumn;
  limit: number;
  /** How the tickets are laid out. */
  className: string;
  label?: ReactNode;
  draw: (chip: TicketChip) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const hidden = chips.length - limit;
  const button = (
    <button
      type="button"
      aria-expanded={all}
      aria-controls={listId}
      className={cn(
        "cursor-pointer rounded-md px-1.5 py-1 text-left text-xs text-muted-foreground tabular-nums outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-8",
        all && "sticky bottom-0 z-10 block w-full border bg-card text-center shadow-sm",
      )}
      onClick={() => {
        flushSync(() => setAll(!all));
        // Folding can leave the list above what the column shows: bring it back.
        if (all) root.current?.scrollIntoView({ block: "nearest" });
      }}
    >
      {all ? "Show fewer" : `+${hidden} more`}
    </button>
  );
  return (
    <div ref={root} className="space-y-1.5">
      {label}
      <div id={listId} className={className}>
        {(all ? chips : chips.slice(0, limit)).map(draw)}
      </div>
      {hidden > 0 && (
        // Always wrapped: a button that left its tooltip would remount and lose the keyboard's focus.
        <Tip content={all ? `Show the first ${limit} again` : <OverflowCard chips={chips.slice(limit)} project={project} column={column} />} card={!all}>
          {button}
        </Tip>
      )}
    </div>
  );
}

function ExpandedQueue({ chips, project }: { chips: readonly TicketChip[]; project: string }) {
  const { ready, held } = queueGroups(chips);
  if (chips.length === 0) return <span className="text-muted-foreground/50">—</span>;
  const groups = [
    ...(ready.length > 0 ? [{ key: "ready", title: "Ready next", chips: ready, limit: READY_CARDS }] : []),
    ...held.map((group) => ({ key: group.kind, title: HELD_TITLE[group.kind], chips: group.chips, limit: HELD_CARDS })),
  ];
  return (
    <div className={cn("space-y-2", COLUMN_HEIGHT, COLUMN_SCROLL)}>
      {groups.map((group) => (
        <FoldedList
          key={group.key}
          chips={group.chips}
          project={project}
          column="queued"
          limit={group.limit}
          className="space-y-1.5"
          label={
            <div className={GROUP_LABEL}>
              <span>{group.title}</span>
              <span className="tabular-nums">{group.chips.length}</span>
            </div>
          }
          draw={(chip) => <TicketCard key={chip.key} chip={chip} project={project} />}
        />
      ))}
    </div>
  );
}

/** How many merged tickets a bar's card lists before it only counts the rest. */
const BAR_LIST = 6;

/** One bar's card: its window on the clock and the tickets merged in it. */
function ShipBarCard({ chips, from, to }: { chips: readonly TicketChip[]; from: number; to: number }) {
  const tf = useTimeFormat();
  const listed = chips.slice(0, BAR_LIST);
  return (
    <TipCard
      eyebrow={`${when(tf, new Date(from).toISOString())} to ${tf.time(to)}`}
      title={chips.length === 0 ? "Nothing merged" : plural(chips.length, "merge")}
      footer={chips.length > listed.length ? `and ${chips.length - listed.length} more` : undefined}
    >
      {listed.length > 0 && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 px-3 py-2">
          {listed.map((chip) => (
            <div key={chip.key} className="contents">
              <span className="text-status-good tabular-nums">#{chip.number}</span>
              <span className="max-w-56 truncate font-sans">{chip.title}</span>
            </div>
          ))}
        </div>
      )}
    </TipCard>
  );
}

export function ShipSpark({ chips, nowMs }: { chips: readonly TicketChip[]; nowMs: number }) {
  const buckets = shipBuckets(chips, nowMs);
  const peak = Math.max(1, ...buckets);
  const total = buckets.reduce((sum, count) => sum + count, 0);
  const slice = SHIPPED_WINDOW_MS / buckets.length;
  // The tickets in each bar, newest first, by the same slicing `shipBuckets` counts with.
  const inSlot = (index: number) => {
    const to = nowMs - (buckets.length - 1 - index) * slice;
    const from = to - slice;
    const merged = chips
      .filter((chip) => chip.shippedAt !== null && Date.parse(chip.shippedAt) > from && Date.parse(chip.shippedAt) <= to)
      .sort((x, y) => Date.parse(y.shippedAt!) - Date.parse(x.shippedAt!));
    return { from, to, merged };
  };
  return (
    <div>
      {/* A baseline under every slot, so a quiet day reads as empty rather than as broken stubs. */}
      <div className="flex h-8 items-end gap-px border-b border-border/60" role="img" aria-label={`${plural(total, "merge")} over the last day`}>
        {buckets.map((count, index) => {
          const slot = inSlot(index);
          return (
            <Tip
              // A bucket is its slot in the day.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              card
              content={<ShipBarCard chips={slot.merged} from={slot.from} to={slot.to} />}
            >
              {/* The whole column hovers, so an empty slot has its card too. */}
              <span className="group/bar flex h-full flex-1 cursor-default items-end pb-px">
                <span
                  className={cn("block w-full rounded-t-[3px] transition-colors", count > 0 ? "bg-status-good/70 group-hover/bar:bg-status-good" : "")}
                  // A single merge still stands clear of the baseline next to the day's peak.
                  style={{ height: count > 0 ? `${Math.max(22, (count / peak) * 100)}%` : "0%" }}
                />
              </span>
            </Tip>
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
        <span>24h ago</span>
        {total > 0 && <span>most in 2h: {peak}</span>}
        <span>now</span>
      </div>
    </div>
  );
}

function ExpandedCell({ chips, project, column, nowMs }: { chips: readonly TicketChip[]; project: string; column: StageColumn; nowMs: number }) {
  if (column === "queued") return <ExpandedQueue chips={chips} project={project} />;
  if (chips.length === 0) return <span className="text-muted-foreground/50">—</span>;
  if (column === "shipped") {
    return (
      <div className={cn("flex flex-col gap-3", COLUMN_HEIGHT)}>
        <ShipSpark chips={chips} nowMs={nowMs} />
        {/* Only the tickets scroll: the day's bars stay above them. */}
        <div className={cn("min-h-0", COLUMN_SCROLL)}>
          <FoldedList
            chips={chips}
            project={project}
            column={column}
            limit={SHIPPED_CHIPS}
            className="flex flex-wrap gap-1"
            draw={(chip) => <Chip key={chip.key} chip={chip} project={project} />}
          />
        </div>
      </div>
    );
  }
  return (
    <div className={cn(COLUMN_HEIGHT, COLUMN_SCROLL)}>
      <FoldedList
        chips={chips}
        project={project}
        column={column}
        limit={MOVING_CARDS}
        className="space-y-1.5"
        draw={(chip) => <TicketCard key={chip.key} chip={chip} project={project} />}
      />
    </div>
  );
}

/** The page's sticky header, which covers the top of what scrolls; a row's `scroll-mt-16` clears it. */
const PAGE_HEADER_PX = 48;

/**
 * The one open project row, if any. A click anywhere on a row opens it, and a
 * click anywhere outside the open row folds it, unless that click lands in a
 * layer the page opened (the drawer, a menu, a hover card), so working a
 * ticket does not fold the row it came from.
 */
function useExpanded(drawerOpen: boolean): [string | null, (id: string) => void, (id: string) => void] {
  const [open, setOpen] = useState<string | null>(null);
  const toggle = useCallback((id: string) => setOpen((current) => (current === id ? null : id)), []);
  const expand = useCallback((id: string) => setOpen(id), []);
  useEffect(() => {
    if (open === null || drawerOpen) return;
    const outside = (target: Element | null): boolean =>
      target !== null &&
      !target.closest(`[data-pipeline-row="${CSS.escape(open)}"]`) &&
      !target.closest("[data-radix-popper-content-wrapper], [role='menu'], [data-slot='sheet-content'], [data-slot='sheet-overlay']");
    // The press decides and the click folds. Folding on the press moved the rows
    // below up before the release, so a click on one of them landed on nothing.
    // A press that began before this listener (the one that closed the drawer) folds nothing.
    let pressedOutside = false;
    const onDown = (event: PointerEvent) => {
      pressedOutside = outside(event.target as Element | null);
    };
    const onClick = (event: MouseEvent) => {
      const fold = pressedOutside && outside(event.target as Element | null);
      pressedOutside = false;
      if (fold) setOpen(null);
    };
    // In the capture phase, so the row the click opens has the last word.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [open, drawerOpen]);
  // The row that folded may have been a tall one above: the row just opened then
  // sits higher than where it was clicked, its name under the page's header.
  useLayoutEffect(() => {
    if (open === null) return;
    const row = document.querySelector(`[data-pipeline-row="${CSS.escape(open)}"]`);
    if (row !== null && row.getBoundingClientRect().top < PAGE_HEADER_PX) row.scrollIntoView({ block: "start" });
  }, [open]);
  return [open, toggle, expand];
}

/* ---------------------------------------------------------------- drawer */

const COLUMN_STAGE: Record<StageColumn, string> = {
  queued: "queued",
  coding: "being coded",
  review: "PR open, on CI and merge",
  shipped: "shipped",
};

function DrawerRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0">{children}</span>
    </div>
  );
}

type DrawerView = PanelTab | { kind: "trail" };

const DRAWER_TAB = "h-7 max-md:h-8 rounded-md px-2.5 text-xs text-muted-foreground hover:text-foreground data-[on=true]:bg-muted data-[on=true]:text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * One ticket in full. The Ticket tab is the side panel's ticket view (labels,
 * assignees, description, comments, linked PRs), a PR it links opens in its
 * own tab, and Pipeline is how it has gone here: stage, agent and the whole
 * trail. Only looks; every action is a link.
 */
function ChipDrawer({
  chip,
  column,
  project,
  read,
  nowMs,
  repoUrl,
  tracker,
}: {
  chip: TicketChip;
  column: StageColumn;
  project: string;
  /** The card's own project's. */
  read: ProjectRead | null;
  nowMs: number;
  repoUrl: string | null;
  /** The card's own project's: the table shows several, and the page's is the one of the project last opened. */
  tracker: TrackerLinkView | null;
}) {
  const [view, setView] = useState<DrawerView>({ kind: "ticket", number: chip.number });
  const base = useId();
  const panelId = `${base}-panel`;
  const linked = pullsNameTickets(kindOn(tracker));
  const frontier = read?.frontier ?? null;
  const joined = read === null ? null : projectTickets(read, nowMs);
  const tickets = joined !== null && frontier?.view ? ticketRows(joined) : null;
  // The panel's lists are not in the drawer: its back arrow returns to the ticket.
  const open = (tab: PanelTab) => setView(tab.kind === "tickets" || tab.kind === "pulls" ? { kind: "ticket", number: chip.number } : tab);
  const ticketNumber = view.kind === "ticket" ? view.number : chip.number;
  const showTicket = () => setView({ kind: "ticket", number: chip.number });
  const showTrail = () => setView({ kind: "trail" });
  const shown = view.kind === "pull" ? "pull" : view.kind === "trail" ? "trail" : "ticket";
  const kinds = shown === "pull" ? (["ticket", "pull", "trail"] as const) : (["ticket", "trail"] as const);
  const onTabKey = (event: ReactKeyboardEvent) => {
    // Alt+Left is the browser's Back, and the like.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const from = kinds.findIndex((kind) => kind === shown);
    const target = tabKeyTarget(event.key, from, kinds.length);
    if (target === null) return;
    event.preventDefault();
    // Selecting Ticket again would drop a linked ticket's number.
    if (target === from) return;
    const kind = kinds[target];
    // Before the switch: leaving the PR tab removes it, and focus with it.
    document.getElementById(`${base}-${kind}`)?.focus();
    if (kind === "ticket") showTicket();
    else if (kind === "trail") showTrail();
  };
  const tabProps = (kind: (typeof kinds)[number]) => ({
    type: "button" as const,
    role: "tab",
    id: `${base}-${kind}`,
    "aria-selected": kind === shown,
    "aria-controls": kind === shown ? panelId : undefined,
    tabIndex: kind === shown ? 0 : -1,
    "data-on": kind === shown,
    className: DRAWER_TAB,
    onKeyDown: onTabKey,
  });
  // The chip's own answer for its ticket, so the card and its drawer say the same; the row's for a ticket it links.
  const act = ticketNumber === chip.number ? chip.act : (tickets?.find((row) => row.number === ticketNumber)?.act ?? null);
  const ties = joined?.tied(ticketNumber);
  let body: ReactNode;
  if (view.kind === "trail") body = <PipelineFacts chip={chip} column={column} project={project} />;
  else if (view.kind === "pull")
    body = (
      <PullDetailPanel
        key={tabKey(view)}
        project={project}
        number={view.number}
        repo={view.repo}
        row={frontier?.pulls?.find((row) => row.number === view.number && row.repo === view.repo) ?? null}
        repoUrl={repoUrl}
        tracker={tracker}
        linked={linked}
        open={open}
      />
    );
  else
    body = (
      <>
        {act !== null && (
          <div className="shrink-0 border-b px-4 py-2">
            <ActorLine actor={act} full />
          </div>
        )}
        <TicketDetailPanel
          key={`ticket:${ticketNumber}`}
          project={project}
          number={ticketNumber}
          row={tickets?.find((row) => row.number === ticketNumber) ?? null}
          repoUrl={repoUrl}
          tracker={tracker}
          pulls={linked ? (frontier?.pulls ?? null) : null}
          status={ties?.pull ?? ties?.landed ?? null}
          open={open}
        />
      </>
    );
  return (
    <>
      <SheetHeader className="h-14 shrink-0 flex-row items-center gap-1 border-b py-0 pr-12 pl-3">
        <SheetTitle className="sr-only">{chip.title}</SheetTitle>
        <SheetDescription className="sr-only">The ticket in full, its pull requests and its trail through the pipeline.</SheetDescription>
        <ProjectName id={project} quiet compact />
        <div role="tablist" aria-label="Ticket views" className="ml-2 flex items-center gap-1">
          <button {...tabProps("ticket")} onClick={showTicket}>
            Ticket {refOn(tracker, ticketNumber)}
          </button>
          {view.kind === "pull" && <button {...tabProps("pull")}>PR #{view.number}</button>}
          <button {...tabProps("trail")} onClick={showTrail}>
            Pipeline
          </button>
        </div>
      </SheetHeader>
      <div role="tabpanel" id={panelId} aria-labelledby={`${base}-${shown}`} className="flex min-h-0 flex-1 flex-col">
        {body}
      </div>
    </>
  );
}

/** A label edit among the trail's steps: no duration, a tag where the iteration's number goes. */
function LabelLine({ step }: { step: LabelStep }) {
  const tf = useTimeFormat();
  return (
    <div className="grid grid-cols-[16px_1fr_auto] items-center gap-2 py-px">
      <Tag className={cn("mx-auto size-3", STEP_TONE[step.tone])} aria-hidden />
      <span className="truncate">
        <span className={STEP_TONE[step.tone]}>{step.label}</span> <span className="text-muted-foreground">{when(tf, step.at)}</span>
      </span>
      <span />
    </div>
  );
}

/** How a ticket has gone through the pipeline: stage, agent, PR, waits and every step of its trail and its label edits. */
export function PipelineTrail({ chip, column, project }: { chip: TicketChip; column: StageColumn; project: string }) {
  const tf = useTimeFormat();
  const trail = chip.trail;
  // The label edits come with the ticket's full read, the one the Ticket tab already made.
  const { read: detail } = useTicketDetail(project, chip.number);
  const labels: LabelStep[] | "loading" | "unread" | null =
    detail.state === "loading"
      ? "loading"
      : detail.data?.labelEvents
        ? labelSteps(detail.data.labelEvents)
        : detail.data === null || detail.data === undefined
          ? "unread"
          : null;
  // A label edit can come long before the claim, so the history spans more than the trail.
  const history = [
    ...(trail?.all ?? []).map((step) => ({ kind: "step" as const, at: Date.parse(step.startedAt), step })),
    ...(Array.isArray(labels) ? labels : []).map((step) => ({ kind: "label" as const, at: Date.parse(step.at), step })),
  ].sort((a, b) => a.at - b.at);
  const wrong = ticketWrong(chip, Date.now());
  return (
    <div className="flex-1 space-y-5 overflow-y-auto px-4 pt-4 pb-4 text-xs">
      <h2 className="text-base leading-snug font-semibold">{chip.title}</h2>
      <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2">
        <DrawerRow label="Stage">{COLUMN_STAGE[column]}</DrawerRow>
        {chip.agent && (
          <DrawerRow label="Agent">
            <InAppLink href={chip.agent.href} className="inline-flex items-center gap-1.5 hover:underline">
              <AgentFace project={project} loop={chip.agent.loop} className="size-4" />
              <span className="font-medium">{chip.agent.loop}</span>
              <span className="text-muted-foreground">· {AGENT_WORD[chip.agent.state]}</span>
            </InAppLink>
          </DrawerRow>
        )}
        {chip.pr && (
          <DrawerRow label="Pull request">
            <span className="inline-flex items-center gap-1.5">
              <span className={cn("block size-1.5 rounded-full", PR_DOT[chip.pr.state])} />#{chip.pr.number} · {PR_WORD[chip.pr.state]}
            </span>
          </DrawerRow>
        )}
        {chip.act !== null ? (
          <DrawerRow label="Who acts">
            <ActorLine actor={chip.act} full />
          </DrawerRow>
        ) : (
          chip.held !== null && (
            <DrawerRow label="Held">
              <span className="text-status-warn">{chip.held}</span>
            </DrawerRow>
          )
        )}
        {wrong !== null && (
          <DrawerRow label="Went wrong">
            <span className={STATUS_TONE[wrong.tone]}>{wrong.text}</span>
          </DrawerRow>
        )}
        {chip.frees > 0 && <DrawerRow label="Holds up">{plural(chip.frees, "ticket")}</DrawerRow>}
        {chip.labels.length > 0 && <DrawerRow label="Labels">{chip.labels.join(", ")}</DrawerRow>}
        {trail !== null && trail.iterations > 0 && (
          <DrawerRow label="Iterations">
            {trail.iterations}
            {trail.bounces !== null && trail.bounces > 0 && (
              <span className={trail.bounces >= 3 ? "text-status-bad" : "text-status-warn"}> · sent back by CI {plural(trail.bounces, "time")}</span>
            )}
          </DrawerRow>
        )}
        {trail?.ms != null && (
          <DrawerRow label="On ticket">
            {duration(trail.ms)}
            {trail.claimedAt && <span className="text-muted-foreground"> · since {tf.stamp(trail.claimedAt)}</span>}
          </DrawerRow>
        )}
        {trail !== null && (trail.ciMs > 0 || trail.queueMs > 0) && (
          <DrawerRow label="Waited">
            {[trail.ciMs > 0 ? `CI ${duration(trail.ciMs)}` : null, trail.queueMs > 0 ? `merge queue ${duration(trail.queueMs)}` : null]
              .filter(Boolean)
              .join(" · ")}
          </DrawerRow>
        )}
        {chip.shippedAt !== null && <DrawerRow label="Merged">{tf.stamp(chip.shippedAt)}</DrawerRow>}
      </div>

      {(history.length > 0 || labels === "loading" || labels === "unread") && (
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-[11px] text-muted-foreground">
            <span>History</span>
            <span className="tabular-nums">
              {trail !== null && trail.all.length > 0 && plural(trail.all.length, "step")}
              {trail !== null && trail.all.length > 0 && Array.isArray(labels) && labels.length > 0 && " · "}
              {Array.isArray(labels) && labels.length > 0 && plural(labels.length, "label edit")}
            </span>
          </div>
          {trail !== null && trail.all.length > 0 && <TrailStrip chip={chip} trail={trail} />}
          <div className="mt-2">
            {history.map((entry, index) =>
              entry.kind === "step" ? (
                // The order is the identity: two waits can end in the same second.
                // oxlint-disable-next-line react/no-array-index-key
                <TrailLine key={index} step={entry.step} />
              ) : (
                // oxlint-disable-next-line react/no-array-index-key
                <LabelLine key={index} step={entry.step} />
              ),
            )}
            {labels === "loading" && <Skeleton className="mt-1 h-4 w-2/3 rounded-md" />}
          </div>
          {labels === null && <p className="mt-2 text-[11px] text-muted-foreground">No label history: this tracker keeps none, or it could not be read.</p>}
          {labels === "unread" && <p className="mt-2 text-[11px] text-muted-foreground">The ticket could not be read, so its label edits are missing.</p>}
        </div>
      )}
    </div>
  );
}

/** The trail, with the links out under it. */
function PipelineFacts({ chip, column, project }: { chip: TicketChip; column: StageColumn; project: string }) {
  const build = chip.trail?.failedBuild ?? null;
  return (
    <>
      <PipelineTrail chip={chip} column={column} project={project} />
      <SheetFooter className="flex-row flex-wrap gap-1.5 border-t">
        {chip.url !== null && (
          <Button variant="outline" size="sm" onClick={() => openOut(chip.url!)}>
            <ExternalLink />
            Ticket
          </Button>
        )}
        {chip.pr?.url && (
          <Button variant="outline" size="sm" onClick={() => openOut(chip.pr!.url!)}>
            <GitPullRequest />
            PR #{chip.pr.number}
          </Button>
        )}
        {build !== null && (
          <Button variant="outline" size="sm" onClick={() => openOut(build)}>
            <CircleX className="text-status-bad" />
            Failed build
          </Button>
        )}
        {chip.agent && (
          <Button variant="outline" size="sm" asChild>
            <InAppLink href={chip.agent.href}>
              <Activity />
              {chip.agent.loop}
            </InAppLink>
          </Button>
        )}
        <Button variant="outline" size="sm" asChild>
          <InAppLink href={`/p/${encodeURIComponent(project)}`}>
            <FolderOpen />
            {project}
          </InAppLink>
        </Button>
        <Button variant="ghost" size="sm" onClick={() => copy(chip.url ?? `#${chip.number}`, chip.url ? "the ticket link" : `#${chip.number}`)}>
          <Copy />
          Copy
        </Button>
      </SheetFooter>
    </>
  );
}

/* ---------------------------------------------------------------- the table */

export function Pipeline({ reads, nowMs }: { reads: readonly ProjectRead[]; nowMs: number }) {
  const rows: PipelineRow[] = pipeline(reads, nowMs);
  const health = stageHealth(rows);
  const [drawer, setDrawer] = useState<{ project: string; key: string } | null>(null);
  const [expanded, toggle, expand] = useExpanded(drawer !== null);
  const openDrawer = useCallback((project: string, key: string) => setDrawer({ project, key }), []);
  // The drawer follows the live chip, so a poll that moves the ticket moves what it shows.
  const shown = (() => {
    if (drawer === null) return null;
    const row = rows.find((candidate) => candidate.id === drawer.project);
    for (const column of STAGE_COLUMNS) {
      const chip = row?.columns[column].find((candidate) => candidate.key === drawer.key);
      if (chip !== undefined) return { chip, column };
    }
    return null;
  })();
  if (rows.length === 0) {
    return (
      <Empty>
        {emptyFloorLine(reads, {
          all: "No project has tickets or a running agent.",
          some: "No tickets or running agents on the projects that were read.",
        })}
      </Empty>
    );
  }
  return (
    <DrawerContext.Provider value={openDrawer}>
      <div className="space-y-3">
        <Stopped rows={rows} nowMs={nowMs} />
        <Framed>
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "w-56 pl-4")}>Project</TableHead>
                {STAGE_COLUMNS.map((column) => (
                  <TableHead key={column} className={cn(HEAD, "h-auto")}>
                    <StageHead column={column} health={health} nowMs={nowMs} />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const awake = row.bench.filter((agent) => agent.state !== "down");
                const down = row.bench.length - awake.length;
                const open = expanded === row.id;
                return (
                  <TableRow
                  key={row.id}
                  data-pipeline-row={row.id}
                  className={cn("scroll-mt-16", open ? "hover:bg-transparent" : "cursor-pointer")}
                  onClick={(event) => {
                    // A chip, a card, a link or the toggle keeps its own click; the rest of a folded row opens it.
                    if (open || (event.target as Element).closest("a, button, [data-chip]")) return;
                    expand(row.id);
                  }}
                >
                    <TableCell className="py-3 pl-4 align-top whitespace-normal">
                      <div className="flex items-center gap-1">
                        <ProjectName id={row.id} />
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="ml-auto text-muted-foreground"
                          aria-expanded={open}
                          aria-label={open ? `Collapse ${row.id}` : `Expand ${row.id}`}
                          onClick={() => toggle(row.id)}
                        >
                          <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
                        </Button>
                      </div>
                      {row.bench.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 max-md:gap-y-0">
                          {awake.map((agent) => (
                            <AgentChip key={agent.key} agent={agent} />
                          ))}
                          {down > 0 && <span className="text-xs text-muted-foreground/70">+{down} down</span>}
                        </div>
                      )}
                    </TableCell>
                    {STAGE_COLUMNS.map((column) => (
                      <TableCell key={column} className="py-3 align-top whitespace-normal">
                        {open ? (
                          <ExpandedCell chips={row.columns[column]} project={row.id} column={column} nowMs={nowMs} />
                        ) : (
                          <PipelineCell chips={row.columns[column]} project={row.id} column={column} />
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Framed>
        <PipelineKey />
      </div>
      <Sheet open={shown !== null} onOpenChange={(next) => !next && setDrawer(null)}>
        <SheetContent className="w-full gap-0 sm:max-w-xl">
          {shown !== null && drawer !== null && (
            <ChipDrawer
              key={drawer.key}
              chip={shown.chip}
              column={shown.column}
              project={drawer.project}
              read={reads.find((read) => read.id === drawer.project) ?? null}
              nowMs={nowMs}
              repoUrl={reads.find((read) => read.id === drawer.project)?.dashboard?.loops.find((loop) => loop.repoUrl !== null)?.repoUrl ?? null}
              tracker={reads.find((read) => read.id === drawer.project)?.dashboard?.tracker ?? null}
            />
          )}
        </SheetContent>
      </Sheet>
    </DrawerContext.Provider>
  );
}

/** What the pipeline's chips and dots mean; it needs no read, so its placeholder draws it too. */
function PipelineKey() {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span className={cn(CHIP, "h-4 w-6 border-factory/60 bg-factory/10 px-0")} />
        an agent is on it
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className={cn(CHIP, "h-4 w-6 border-dashed px-0")} />
        held back
      </span>
      {(["testing", "green", "failing", "queued"] as const).map((state) => (
        <span key={state} className="inline-flex items-center gap-1.5">
          <span className={cn("block size-1.5 rounded-full", PR_DOT[state])} />
          {state === "queued" ? "PR in the merge queue" : `PR ${state}`}
        </span>
      ))}
      <span>The agents under a project are on no ticket.</span>
    </div>
  );
}

/* ---------------------------------------------------------------- timeline */

const PHASE_LOOK: Record<Phase, string> = {
  select: "bg-status-info/80",
  implement: "bg-factory",
  verify: "bg-factory/70",
  review: "bg-status-done/80",
  finish: "bg-status-good/70",
};

const STATE_SEGMENT: Partial<Record<AgentState, string>> = {
  waiting: "bg-factory-wait",
  blocked: "bg-status-bad",
  paused: "bg-status-warn/80",
};

/** A segment's colour class; the phone's timeline draws with the same ones. */
export const segmentLook = ({ state, phase }: Pick<Segment, "state" | "phase">): string | undefined =>
  state === "working" ? (phase ? PHASE_LOOK[phase] : "bg-factory") : STATE_SEGMENT[state];

export const NOTHING_WATCHED = "No agent has been mid-iteration since the page started watching.";

function TrackBar({ track, fromMs, toMs }: { track: Track; fromMs: number; toMs: number }) {
  const tf = useTimeFormat();
  return (
    <div className="relative h-6 overflow-hidden rounded-md bg-muted/60">
      {track.segments.map((segment) => {
        const { left, width } = segmentPlace(segment, fromMs, toMs);
        const label = segmentWord(segment);
        const look = segmentLook(segment);
        return (
          <Tip
            key={segment.from}
            card
            content={
              <TipCard
                eyebrow={`${track.project} · ${track.loop}`}
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("block size-1.5 rounded-full", look)} />
                    {label}
                  </span>
                }
                rows={[
                  segment.issue !== null && ["Ticket", `#${segment.issue}`],
                  ["Time", `${tf.time(segment.from)} – ${tf.time(segment.to)}`],
                  ["Lasted", duration(Math.max(segment.to - segment.from, 0))],
                ]}
              />
            }
          >
            <span
              className={cn("absolute inset-y-0 overflow-hidden rounded-sm px-1.5 text-[11px] leading-6 font-medium whitespace-nowrap text-white", look)}
              style={{ left: `${left}%`, width: `${width}%` }}
            >
              {label}
              {segment.issue !== null && <span className="font-mono font-normal"> #{segment.issue}</span>}
            </span>
          </Tip>
        );
      })}
    </div>
  );
}

/** What the timeline's colours mean. */
export function TimelineKey() {
  const legend: [string, string][] = [
    ...Object.entries(PHASE_LOOK),
    ["waiting", STATE_SEGMENT.waiting!],
    ["blocked", STATE_SEGMENT.blocked!],
    ["paused", STATE_SEGMENT.paused!],
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {legend.map(([label, look]) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <span className={cn("block size-2 rounded-full", look)} />
          {label}
        </span>
      ))}
    </div>
  );
}

/** Since when the page has watched, what a bar is, and how much the browser keeps. */
export function TimelineNote({ firstMs, windowMs }: { firstMs: number; windowMs: number }) {
  const tf = useTimeFormat();
  return (
    <p className="text-xs text-muted-foreground">
      Watching since {tf.time(firstMs)}. A bar is an agent mid-iteration, coloured by its phase, as this page saw it on
      each poll; this browser keeps the last {Math.round(windowMs / 3_600_000)} h.
    </p>
  );
}

export function Timeline({
  history,
  nowMs,
  windowMs,
  maxGapMs,
  loading = false,
}: {
  history: readonly Sample[];
  nowMs: number;
  windowMs: number;
  maxGapMs: number;
  /** No project has answered yet: an empty history is not yet "no agent has been mid-iteration". */
  loading?: boolean;
}) {
  const tf = useTimeFormat();
  const all = tracks(history, nowMs, maxGapMs);
  const { firstMs, fromMs, ticks } = timelineAxis(history, nowMs, windowMs);
  return (
    <div className="space-y-3">
      {all.length === 0 && loading ? (
        <TracksLoading />
      ) : all.length === 0 ? (
        <Empty>{NOTHING_WATCHED}</Empty>
      ) : (
        <div data-page-bleed className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2 rounded-xl border p-4 max-md:grid-cols-1 max-md:gap-y-1">
          {all.map((track) => (
            <div key={track.key} className="contents">
              <InAppLink href={track.href} className="group/track inline-flex min-w-0 items-center gap-1.5 text-sm">
                <AgentFace project={track.project} loop={track.loop} />
                <span className="font-medium group-hover/track:underline">{track.loop}</span>
                <span className="truncate text-xs text-muted-foreground">{track.project}</span>
              </InAppLink>
              <TrackBar track={track} fromMs={fromMs} toMs={nowMs} />
            </div>
          ))}
          <span className="max-md:hidden" />
          <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
            {ticks.map((tick, index) => (
              <span key={tick}>{index === ticks.length - 1 ? "now" : tf.time(tick)}</span>
            ))}
          </div>
        </div>
      )}
      <TimelineKey />
      <TimelineNote firstMs={firstMs} windowMs={windowMs} />
    </div>
  );
}

/* ---------------------------------------------------------------- loading */

/*
 * What each view draws before every project's first read answers. The
 * project ids come with the project list, before any read, so rows and cards
 * carry their real marks and names and only the agents and tickets wait; no
 * view says "no agents" or a zero before it has read any.
 */

export const LOADING_LABEL = "Reading every project…";

/** The ids a placeholder draws a row or card for: the known ones, or three unnamed while the project list itself loads. */
export const placeholderIds = (ids: readonly string[]): readonly (string | null)[] => (ids.length > 0 ? ids : [null, null, null]);

/**
 * A project's mark and name where it is known, placeholders of their size
 * where not. Not `ProjectName`: a link inside a placeholder the screen reader
 * is told to skip would still take keyboard focus.
 */
function PlaceholderName({ id }: { id: string | null }) {
  if (id === null) {
    return (
      <span className="inline-flex items-center gap-2 align-middle">
        <Skeleton className="size-6 rounded-md" />
        <Skeleton className="h-3.5 w-24" />
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2 align-middle">
      <ProjectMark id={id} />
      <span className="truncate text-sm font-medium">{id}</span>
    </span>
  );
}

/** The overview before it has read: a card per project, shaped as `ProjectCard`, its agents and tickets to come. */
export function OverviewLoading({ ids }: { ids: readonly string[] }) {
  return (
    <Loading label={LOADING_LABEL} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {placeholderIds(ids).map((id, index) => (
        <Card key={id ?? index} size="sm" data-item-card>
          <CardHeader>
            <CardTitle className="min-w-0">
              <PlaceholderName id={id} />
            </CardTitle>
            <Skeleton className="h-3 w-36" />
            <CardAction>
              <Skeleton className="h-6 w-16" />
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-2">
            {[0, 1].map((row) => (
              <div key={row} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Skeleton className="size-5 rounded-full" />
                  <Skeleton className="h-3.5 w-12" />
                </span>
                <Skeleton className={cn("h-3.5", row === 0 ? "w-3/4" : "w-1/2")} />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            ))}
          </CardContent>
          <CardFooter className="mt-auto">
            <div className="w-full space-y-2">
              <Skeleton className="h-1.5 w-full rounded-full" />
              <Skeleton className="h-3 w-40" />
            </div>
          </CardFooter>
        </Card>
      ))}
    </Loading>
  );
}

/**
 * The inbox before it has read: the groups it always draws, with their marks
 * and titles, their counts and agents to come. Whether anything needs the
 * operator is read too, so that panel waits rather than say "nothing".
 */
export function InboxLoading() {
  return (
    <div className="space-y-3">
      {ATTENTION_GROUPS.map((group) => {
        if (group === "needs-you" || INBOX_FOLDED.includes(group)) return null;
        return (
          <Panel
            key={group}
            title={GROUP_TITLE[group]}
            // A span, not `Skeleton`'s div: the panel's trigger is a button, which holds phrasing content only.
            count={<span aria-hidden="true" className="inline-block h-3 w-4 animate-pulse rounded-md bg-muted align-middle" />}
            mark={<AgentDot state={GROUP_STATE[group]} />}
          >
            <SkeletonRows count={2} className="px-4 py-3" />
          </Panel>
        );
      })}
    </div>
  );
}

/** The matrix before it has read: a row per project; which roles get a column is read too, so those heads wait. */
export function MatrixLoading({ ids }: { ids: readonly string[] }) {
  return (
    <div className="space-y-3">
      <Loading label={LOADING_LABEL}>
        <Framed>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "pl-4")}>Project</TableHead>
                {[0, 1, 2].map((column) => (
                  <TableHead key={column} className={HEAD}>
                    <Skeleton className="h-3 w-16" />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {placeholderIds(ids).map((id, index) => (
                <TableRow key={id ?? index} className="hover:bg-transparent">
                  <TableCell className="max-w-56 pl-4 align-top">
                    <PlaceholderName id={id} />
                  </TableCell>
                  {[0, 1, 2].map((column) => (
                    <TableCell key={column} className="align-top">
                      <span className="inline-flex items-center gap-1.5 py-0.5">
                        <Skeleton className="size-4 rounded-full" />
                        <Skeleton className="h-3 w-14" />
                      </span>
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Framed>
      </Loading>
      <StateLegend />
    </div>
  );
}

/** The pipeline before it has read: its real stage columns and key, a row per project with its tickets to come. */
export function PipelineLoading({ ids }: { ids: readonly string[] }) {
  return (
    <div className="space-y-3">
      <Loading label={LOADING_LABEL}>
        <Framed>
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(HEAD, "w-56 pl-4")}>Project</TableHead>
                {STAGE_COLUMNS.map((column) => (
                  <TableHead key={column} className={HEAD}>
                    {COLUMN_TITLE[column]}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {placeholderIds(ids).map((id, index) => (
                <TableRow key={id ?? index} className="hover:bg-transparent">
                  <TableCell className="py-3 pl-4 align-top whitespace-normal">
                    <PlaceholderName id={id} />
                    <Skeleton className="mt-2 h-3 w-24" />
                  </TableCell>
                  {STAGE_COLUMNS.map((column) => (
                    <TableCell key={column} className="py-3 align-top whitespace-normal">
                      <div className="flex flex-wrap gap-1">
                        <Skeleton className="h-6 w-12 rounded-md" />
                        <Skeleton className="h-6 w-10 rounded-md" />
                      </div>
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Framed>
      </Loading>
      <PipelineKey />
    </div>
  );
}

/** Timeline tracks still to come, laid out as the real ones: a face and a name, a bar. */
function TracksLoading() {
  return (
    <Loading
      label={LOADING_LABEL}
      data-page-bleed
      className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-2 rounded-xl border p-4 max-md:grid-cols-1 max-md:gap-y-1"
    >
      {[0, 1, 2].map((track) => (
        <div key={track} className="contents">
          <span className="inline-flex items-center gap-1.5">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className="h-3.5 w-24" />
          </span>
          <Skeleton className="h-6 w-full rounded-md" />
        </div>
      ))}
    </Loading>
  );
}
