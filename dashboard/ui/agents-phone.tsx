/**
 * The Agents page on a phone (#996): the counters, then a row for each agent
 * in the order it needs the operator, and a sheet with everything its card
 * says on a wide screen. `agent-rows-model.ts` decides who goes where. A counter
 * leads to the first agent it counts, or to the page that lists its tickets.
 */
import { CircleCheck } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { ControlView, DashboardLoop, DashboardOverview, PullCap } from "../contracts";
import { ROLE_PANELS } from "../contracts";
import { Blobatar } from "@/components/ui/blobatar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { type AgentRow, agentRows, firstWith, offSummary, shownFor } from "./agent-rows-model";
import { ConfigOffNote, useSwitchedOff } from "./agent-switch";
import { capHeld, capParts } from "./cap-model";
import { ChatSheet, TalkButton, useTalk } from "./chat";
import { talkOnCard } from "./chat-model";
import { caseLine } from "./ci-health-model";
import { answerSettled, stopOnItsWay, waitingLine } from "./agent-actions-model";
import { settledBy } from "./control-model";
import { Controls, controlsBusy, HoldNotice, StopNotice, useControlsMemories } from "./controls";
import { supervisorLines } from "./crew-model";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { rowMark } from "./detail-sheet-model";
import { Fold, useFold } from "./fold";
import { IssueLink, RepoChip } from "./label";
import { Loading } from "./loading";
import { Iteration, RetryState, StageText, StateProblem, StopReason, Toned } from "./loop-parts";
import { pagePath } from "./project-model";
import { RunnerFailure } from "./records";
import { RecordList, RecordRow } from "./record-row";
import { goToPlace, scrollToPlace } from "./scroll-to-place";
import { Absent, Dot, expressionFor, Reading, RoleBadge, StatusBadge, TONE_TEXT } from "./shell-parts";
import { shortAge } from "./side-panel-model";
import { type Counter, SummaryStrip } from "./summary-strip";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";
import { useLoopControls } from "./use-reads";

/** How many agents show before "Show all": those that need the operator, and those at work. */
const NEEDS_FIRST = 12;
const RUNNING_FIRST = 6;

/** How long the rows wait for the control views, which only refine their order: a read that hangs must not hide the crew. */
const CONTROLS_WAIT_MS = 4_000;

type Talk = ReturnType<typeof useTalk>;

const SHEET = "agent";
const RUNNING_ID = "agents-running";

/** Each row's text is at the page's gutter, and the row itself reaches both edges of the screen. */
const TO_THE_EDGES = "-mx-4";

/** What the summary counts; the page counts it, as it does for a wide screen. */
export interface AgentCounts {
  failing: number;
  attention: number;
  unknown: number;
  healthy: number;
  contested: number;
  migrations: number;
  untriaged: number;
  ready: number;
}

export function PhoneAgents({
  project,
  data,
  counts,
  settingUpAt,
  navigate,
  onSent,
}: {
  project: string;
  data: DashboardOverview;
  counts: AgentCounts;
  /** Takes the place of the agents the roster does not list yet, after those that need the operator: `AgentsAdmin` draws them there. */
  settingUpAt: (place: HTMLElement | null) => void;
  navigate: (path: string) => void;
  onSent: () => void;
}) {
  const { loops } = data;
  const cap = data.frontier?.view?.cap;
  const { reads, refresh } = useLoopControls(loops.map((entry) => entry.loop));
  const controls = new Map(loops.map((entry, index) => [entry.loop, viewOf(reads[index])]));
  const offOf = useSwitchedOff(new Set(loops.map((entry) => entry.role)));
  const sheet = useDetailSheet(SHEET);
  const off = useFold();
  const [allNeeds, setAllNeeds] = useState(false);
  const [allRunning, setAllRunning] = useState(false);
  const memoryOf = useControlsMemories();
  // Apart from the rows': each half shows the answers to its own commands.
  const footMemoryOf = useControlsMemories();
  // The chats live here and not in the sheet: closing an agent's sheet must not lose what was said in it.
  const [talks, setTalks] = useState<ReadonlyMap<string, Talk>>(new Map());
  const keepTalk = useCallback((loop: string, talk: Talk) => setTalks((all) => new Map(all).set(loop, talk)), []);

  const controlOf = (loop: string): ControlView | null => controls.get(loop) ?? null;
  /** What a row says of a command sent from its sheet, once the sheet is closed over the answer. */
  const waitsOf = (loop: string): string | null => (sheet.isOpen && sheet.record === loop ? null : waitingLine(footMemoryOf(loop).state));
  const rows = agentRows(loops, { controlOf, cap, offOf, waitsOf });
  // Without these an agent that waits for an answer would sit among the paused ones, then jump to the top.
  const settled = useWaited(CONTROLS_WAIT_MS) || (reads.length === loops.length && reads.every((read) => read.state !== "loading"));

  const placeOf = (loop: string): Element | null =>
    document.querySelector(`[data-agents-phone] [data-record="${CSS.escape(rowMark(SHEET, loop))}"]`);
  /** Goes to an agent's row, wherever it is: past "Show all", or in the closed fold. */
  const goTo = (loop: string): void => {
    if (rows.off.some((row) => row.entry.loop === loop)) off.reveal();
    flushSync(() => {
      if (!shownFor(rows.needs, loop, NEEDS_FIRST)) setAllNeeds(true);
      if (rows.running.some((row) => row.entry.loop === loop) && !shownFor(rows.running, loop, RUNNING_FIRST)) setAllRunning(true);
    });
    const row = placeOf(loop);
    if (row instanceof HTMLElement) scrollToPlace(row);
  };
  type Jump = "failing" | "attention" | "unknown" | "healthy";
  const go = (what: Jump): void => {
    // The healthy ones that do not run are idle, in the fold.
    if (what === "healthy") return void (goToPlace(RUNNING_ID) || off.reveal());
    const loop = firstWith(rows, what);
    if (loop !== null) goTo(loop);
  };
  // The strip is drawn before the rows: a tap then goes once they are there.
  const [wanted, setWanted] = useState<Jump | null>(null);
  const jump = (what: Jump) => () => (settled ? go(what) : setWanted(what));

  // What to do once the rows of this draw are on the page, always as of the last one.
  const settle = useRef(() => {});
  settle.current = () => {
    if (settled && wanted !== null) {
      setWanted(null);
      go(wanted);
      return;
    }
    // A command can move its agent into the closed fold or past "Show all", and its dialog or answer goes with the row.
    const hidden = busy.find((loop) => placeOf(loop) === null);
    if (settled && hidden !== undefined) goTo(hidden);
  };
  const busy = loops.map((entry) => entry.loop).filter((loop) => controlsBusy(memoryOf(loop)) || waitsOf(loop) !== null);
  const groupOf = new Map([...rows.needs, ...rows.running, ...rows.off].map((row) => [row.entry.loop, row.group]));
  const moved = busy.map((loop) => `${loop} ${groupOf.get(loop)}`).join();
  useEffect(() => {
    // After the effects: `goTo` draws at once, which React refuses inside one.
    const timer = window.setTimeout(() => settle.current());
    return () => window.clearTimeout(timer);
  }, [settled, moved]);

  // A closed sheet draws no controls, so the page lets an answer go once the agent shows what it promised.
  useEffect(() => {
    for (const entry of loops) {
      const { state, dispatch } = footMemoryOf(entry.loop);
      const control = controlOf(entry.loop);
      // A stop takes until the next boundary, and the row has no other word of it.
      if (stopOnItsWay(state.last, control)) continue;
      if (settledBy(state.last, state.lastBody, control)) dispatch({ type: "dismiss" });
      else if (!state.seen && answerSettled(state.last, state.lastBody, entry, control)) dispatch({ type: "seen" });
    }
  });

  const backlog = pagePath(project, "/backlog");
  const counters: Counter[] = [
    { id: "failing", count: counts.failing, label: "failing", tone: "bad", onJump: jump("failing") },
    { id: "attention", count: counts.attention, label: "attention", tone: "warn", onJump: jump("attention") },
    { id: "unknown", count: counts.unknown, label: "unknown", onJump: jump("unknown") },
    { id: "contested", count: counts.contested, label: "contested tickets", tone: "bad", href: pagePath(project, "/ownership") },
    { id: "migrations", count: counts.migrations, label: "need a migration", tone: "info", href: backlog },
    { id: "untriaged", count: counts.untriaged, label: "untriaged", tone: "info", href: backlog },
    { id: "ready", count: counts.ready, label: "ready tickets", tone: "info", href: backlog },
    { id: "healthy", count: counts.healthy, label: "healthy", tone: "good", onJump: jump("healthy") },
  ];

  const sentFor = (loop: string) => () => {
    refresh(loop);
    onSent();
  };
  const draw = (row: AgentRow): ReactNode => (
    <Controls
      entry={row.entry}
      status={controlOf(row.entry.loop)}
      onSent={sentFor(row.entry.loop)}
      contextMenu
      part="menu"
      memory={memoryOf(row.entry.loop)}
      navigate={navigate}
    >
      <Row row={row} control={controlOf(row.entry.loop)} sheet={sheet} />
    </Controls>
  );
  const keyOf = (row: AgentRow): string => row.entry.loop;

  return (
    <div data-agents-phone className="space-y-4">
      <SummaryStrip label="Agents and tickets" counters={counters} />
      {!settled ? (
        <RowsLoading />
      ) : loops.length === 0 ? (
        <>
          <p className="py-6 text-center text-sm text-muted-foreground">No agents yet</p>
          <div ref={settingUpAt} className="empty:hidden" />
        </>
      ) : (
        <>
          {rows.needs.length === 0 ? (
            <p className="flex min-h-11 items-center gap-2 text-sm">
              <CircleCheck className="size-4 shrink-0 text-status-good" aria-hidden />
              Nobody needs you
            </p>
          ) : (
            <Group id="agents-needs" title="Needs you" count={rows.needs.length}>
              <RecordList groups={[{ items: rows.needs }]} render={draw} itemKey={keyOf} first={NEEDS_FIRST} all={allNeeds} onAll={setAllNeeds} />
            </Group>
          )}
          <div ref={settingUpAt} className="empty:hidden" />
          {rows.running.length > 0 && (
            <Group id={RUNNING_ID} title="Running" count={rows.running.length}>
              <RecordList groups={[{ items: rows.running }]} render={draw} itemKey={keyOf} first={RUNNING_FIRST} all={allRunning} onAll={setAllRunning} />
            </Group>
          )}
          {rows.off.length > 0 && (
            <Fold
              fold={off}
              memory={`${project}.agents-off`}
              title="Not running"
              count={rows.off.length}
              summary={offSummary(rows.off)}
              className={cn(TO_THE_EDGES, "[&_[data-slot=collapsible-trigger]]:px-4")}
            >
              <RecordList groups={[{ items: rows.off }]} render={draw} itemKey={keyOf} />
            </Fold>
          )}
        </>
      )}
      {loops.map((entry) => (
        <KeptTalk key={entry.loop} loop={entry.loop} onTalk={keepTalk} />
      ))}
      <DetailSheet sheet={sheet} find={(loop) => loops.find((entry) => entry.loop === loop) ?? null}>
        {(entry): SheetRecord => ({
          title: entry.loop,
          body: (
            <AgentDetail
              entry={entry}
              control={controlOf(entry.loop)}
              cap={cap}
              talk={talks.get(entry.loop) ?? null}
            />
          ),
          foot: (
            <Controls
              entry={entry}
              status={controlOf(entry.loop)}
              onSent={sentFor(entry.loop)}
              contextMenu
              part="foot"
              shown={sheet.isOpen}
              memory={footMemoryOf(entry.loop)}
              navigate={navigate}
            />
          ),
        })}
      </DetailSheet>
    </div>
  );
}

/**
 * One agent's chat, with nothing drawn. It hands the chat up after each draw of
 * its own; `memo` keeps the page's draw that follows from starting another.
 */
const KeptTalk = memo(function KeptTalk({ loop, onTalk }: { loop: string; onTalk: (loop: string, talk: Talk) => void }) {
  const talk = useTalk(loop, null);
  useEffect(() => onTalk(loop, talk));
  return null;
});

/** True once `ms` have passed since the first draw. */
function useWaited(ms: number): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setWaited(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return waited;
}

/** A failed read keeps the last view; one that never came is null, as on the cards. */
const viewOf = (read: ReturnType<typeof useLoopControls>["reads"][number] | undefined): ControlView | null =>
  read === undefined || read.state === "loading" ? null : read.data;

export function Group({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={TO_THE_EDGES}>
      <h2 id={id} className="px-4 pb-1 text-sm font-medium outline-none">
        {title} <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      </h2>
      {children}
    </section>
  );
}

function Row({ row, control, sheet }: { row: AgentRow; control: ControlView | null; sheet: DetailSheetControl }) {
  const { entry } = row;
  const age = shortAge(row.since, Date.now());
  return (
    <RecordRow
      className="min-h-14 px-4 select-none"
      title={entry.loop}
      strong
      value={
        <>
          <span className={cn(row.group === "needs" && ["font-medium", TONE_TEXT[row.tone]])}>{row.state}</span>
          {age !== null && ` ${age}`}
        </>
      }
      facts={[row.line]}
      factLines={row.long ? 2 : 1}
      leading={
        <span className="relative">
          <Blobatar name={entry.loop} className="size-7" blobatar={{ expression: expressionFor(entry, control) }} />
          {/* The ring is the page's colour, so the dot reads on any face. */}
          <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full ring-2 ring-background">
            <Dot tone={row.tone} />
          </span>
        </span>
      }
      {...sheet.row(entry.loop)}
    />
  );
}

/** Everything the wide screen's card says of an agent, with nothing cut: what it needs first, the plain facts last. */
function AgentDetail({
  entry,
  control,
  cap,
  talk,
}: {
  entry: DashboardLoop;
  control: ControlView | null;
  cap: PullCap | undefined;
  /** Null for the one draw before the page has it. */
  talk: Talk | null;
}) {
  const held = capHeld(entry, cap);
  const panels = ROLE_PANELS[entry.role];
  // The chat is drawn over this sheet, so it closes with it; what was said stays.
  const setTalkOpen = talk?.setOpen;
  useEffect(() => () => setTalkOpen?.(false), [setTalkOpen]);
  // As on the card: a chat that was started stays on offer once the loop runs again.
  const offerTalk = talk !== null && (talkOnCard(entry) || talk.chat.state.chat !== null);
  const talkButton = (label: string): ReactNode => <TalkButton className="min-h-8" label={label} status={talk?.status ?? "none"} onClick={() => talk?.setOpen(true)} />;
  const current = entry.claims.filter((claim) => claim.status !== "expired");
  const expired = entry.claims.filter((claim) => claim.status === "expired");

  return (
    <div data-agent-detail className="space-y-4">
      <div className="flex min-w-0 items-center gap-3">
        <Blobatar name={entry.loop} className="size-12" blobatar={{ expression: expressionFor(entry, control) }} />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <RoleBadge role={entry.role} />
          <StatusBadge status={entry.loopStatus} />
        </div>
      </div>
      <ConfigOffNote role={entry.role} />
      {!entry.present ? (
        <p className="text-sm text-muted-foreground">No checkout is attributed to this loop, so nothing about it is known.</p>
      ) : (
        <>
          {/* A hold a dead supervisor left behind is not what the agent waits for. */}
          {entry.supervisor === "alive" && <HoldNotice entry={entry} status={control} />}
          {entry.supervisor === "alive" && <StopNotice status={control} />}
          {entry.stopReason && <StopReason reason={entry.stopReason} action={offerTalk && talkButton("Investigate")} />}
          {entry.runnerFailure.current && <RunnerFailure failure={entry.runnerFailure} repoUrl={entry.repoUrl} />}
          {entry.retry && <RetryState retry={entry.retry} />}
          {entry.stateProblem && <StateProblem problem={entry.stateProblem} />}
          {offerTalk && !entry.stopReason && talkButton("Ask why it stopped")}
        </>
      )}
      <div data-thumb-links>
        <DetailFields
          fields={[
            ...(entry.case === null ? [] : [{ label: "CI case", value: caseLine(entry.case) }]),
            {
              label: "Ticket",
              value:
                entry.issue === null ? (
                  <Absent>none</Absent>
                ) : (
                  <>
                    <IssueLink repoUrl={entry.repoUrl} issue={entry.issue} /> {entry.issueTitle}
                  </>
                ),
            },
            { label: "Branch", value: entry.branch === null ? <Absent>none</Absent> : <span className="font-mono text-[13px]">{entry.branch}</span> },
          ]}
        />
      </div>
      {entry.present && (
        <>
          {/* A stopped agent's last step says nothing its reason does not, as on the card. */}
          {!entry.stopReason && entry.presence && <Reading presence={entry.presence} whole showPhase={panels.phases} />}
          <div data-thumb-links>
            <DetailFields
              fields={[
                ...(held === null || cap === undefined ? [] : [{ label: "Takes no new ticket", value: <span className="text-status-warn">{`${held}: ${capParts(cap)}`}</span> }]),
                { label: "Iteration", value: <Iteration entry={entry.iteration} /> },
                { label: "Stage", value: <StageText stage={entry.stage} phase={panels.phases ? entry.phase : null} resumedAt={entry.resumedAt} /> },
                { label: "Supervisor", value: <Toned word={entry.supervisor} /> },
                { label: "Worktree", value: <Toned word={entry.worktreeStatus} /> },
                { label: "Run", value: entry.run === null ? <Absent /> : <span className="font-mono text-[13px]">{entry.run}</span> },
                {
                  label: "Claims",
                  value:
                    entry.claims.length === 0 ? (
                      <Absent>none</Absent>
                    ) : (
                      [...current, ...expired].map((claim) => (
                        <span key={claim.issue} className="block">
                          <IssueLink repoUrl={entry.repoUrl} issue={claim.issue} /> {claim.status}
                          {claim.title && ` · ${claim.title}`}
                        </span>
                      ))
                    ),
                },
                ...(entry.supervisors === undefined
                  ? []
                  : [
                      {
                        label: "Repositories",
                        value: supervisorLines(entry).map((line) => (
                          <span key={line.repo} className="flex items-center gap-1.5 py-0.5">
                            <RepoChip repo={line.repo} />
                            <span className={TONE_TEXT[line.tone]}>{line.state}</span>
                          </span>
                        )),
                      },
                    ]),
              ]}
            />
          </div>
        </>
      )}
      {talk !== null && (offerTalk || talk.open) && (
        <ChatSheet chat={talk.chat} loop={entry.loop} live={entry.supervisor === "alive"} open={talk.open} onOpenChange={talk.setOpen} />
      )}
    </div>
  );
}

/** Rows with no title over them: which groups there are is not known yet. */
function RowsLoading() {
  return (
    <Loading className="divide-y">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex h-14 items-center gap-3">
          <Skeleton className="size-7 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-1/4" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** The page before its first read. */
export function PhoneAgentsLoading() {
  return (
    <div data-agents-phone className="space-y-4">
      <Loading className="flex h-11 gap-2 overflow-hidden">
        {["w-24", "w-28", "w-24", "w-32"].map((width, index) => (
          <Skeleton key={index} className={cn("h-11 shrink-0 rounded-lg", width)} />
        ))}
      </Loading>
      <RowsLoading />
    </div>
  );
}
