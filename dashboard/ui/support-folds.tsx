/**
 * Triage, Following, Sentinel and Reviewer on a phone (#998): each a closed
 * fold whose one line says how it stands, opened to its lists five rows at a
 * time. A row opens a sheet with every field the wide screen's row has; a
 * triage unit opens its ticket, since it has nothing else to show. The panels'
 * own files decide when there is anything to draw, and their models say the
 * lines. Those files also draw the wide cards: a field added to a card goes into
 * the sheet here too.
 */
import { useParams } from "@tanstack/react-router";
import { CircleAlert } from "lucide-react";
import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";

import type { LoopRole, ReviewerPanelView, SentinelPanelView } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useSwitchedOff } from "./agent-switch";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { Fold } from "./fold";
import type { FoldLine } from "./fold-model";
import { type FollowingGroup, type FollowingPanelView, followingChips, followingLine } from "./following-model";
import { issueRef } from "./issue-link";
import { Quiet } from "./label";
import { Loading } from "./loading";
import { PanelLink, PanelOpenerContext } from "./panel-link";
import { RecordList, RecordRow } from "./record-row";
import { type ReviewerPanel, type ReviewerRow, reviewerLine } from "./reviewer-model";
import { firstSentinelChip, type SentinelPanel, type SentinelRow, sentinelChips, sentinelLine } from "./sentinel-model";
import { ticketAndPull } from "./sheet-links";
import { shortAge } from "./side-panel-model";
import { revealInStrip } from "./tab-strip";
import { bucketTone, type TriagePanelView, type TriagerRow, triageLine, triageWaiting } from "./triage-model";
import { type DetailSheetControl, useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** How many rows a list shows before "Show all". */
const FIRST = 5;

/** The rows reach both edges of the screen; the folds lie against each other, whatever gap the page leaves between its parts. */
const BOX = "-mx-4 border-t [&_[data-slot=collapsible-trigger]]:px-4 [[data-support-fold]+&]:-mt-8";
const ROW = "px-4";
const WARN = "text-status-warn";

/** One panel as a fold. `children` is its content, and `sheet` what its rows open, which outlives a closed fold. */
function SupportFold({ title, line, children, sheet }: { title: string; line: FoldLine; children: ReactNode; sheet?: ReactNode }) {
  const { project } = useParams({ strict: false });
  return (
    <div data-support-fold={title.toLowerCase()} className={BOX}>
      <Fold
        memory={`${project}.agents-${title.toLowerCase()}`}
        title={title}
        summary={line.summary}
        tone={line.tone}
        startsOpen={line.failed}
        // One id for every failure: a reason that changes with each poll would open again what the operator closed.
        needs={line.failed ? ["read-failed"] : []}
      >
        <div className="space-y-3 pb-3">{children}</div>
      </Fold>
      {sheet}
    </div>
  );
}

/** The fold's place while its first read is out. */
export function SupportFoldLoading({ title }: { title: string }) {
  return (
    <div data-support-fold={title.toLowerCase()} className={BOX}>
      <Loading label={`Loading ${title}…`} className="flex h-12 flex-col justify-center gap-1.5 px-4">
        <p className="text-sm leading-5 font-medium">{title}</p>
        <Skeleton className="h-3 w-36" />
      </Loading>
    </div>
  );
}

function ReadFailed({ title, problem }: { title: string; problem: string }) {
  return (
    <div className="px-4">
      <Alert className="bg-transparent">
        <CircleAlert className="text-status-warn" />
        <AlertTitle className="line-clamp-none">{title}</AlertTitle>
        <AlertDescription>
          <p className="font-mono text-xs break-all">{problem}</p>
        </AlertDescription>
      </Alert>
    </div>
  );
}

interface Chip {
  id: string;
  label: string;
  count: number;
}

/** The groups of a panel in one row that scrolls sideways, one of them picked. */
function Chips({ label, chips, chosen, onChoose }: { label: string; chips: readonly Chip[]; chosen: string; onChoose: (id: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  // On every pick, and as the fold opens or the phone turns: a list can start on a chip past the edge.
  useLayoutEffect(() => {
    const row = strip.current;
    if (row === null) return;
    const observer = new ResizeObserver(() => {
      const item = row.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (item !== null) revealInStrip(row, item);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [chosen]);
  return (
    <div ref={strip} role="group" aria-label={label} className="flex gap-2 overflow-x-auto overscroll-x-contain px-4 [scrollbar-width:none]">
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          aria-pressed={chip.id === chosen}
          onClick={() => onChoose(chip.id)}
          className={cn(
            // The ring is inset: the row scrolls, so it would cut one drawn outside.
            "inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
            chip.id === chosen ? "border-foreground bg-accent" : "text-muted-foreground",
          )}
        >
          {chip.label} <span className="tabular-nums">{chip.count}</span>
        </button>
      ))}
    </div>
  );
}

/** One group's rows. Keyed by the caller, so "Show all" does not follow into the next group. */
function Rows<T extends { key: string }>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) {
  if (items.length === 0) {
    return (
      <div className="px-4">
        <Quiet>None.</Quiet>
      </div>
    );
  }
  return <RecordList groups={[{ items }]} first={FIRST} itemKey={(item) => item.key} render={render} />;
}

const Lines = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap gap-x-3 gap-y-0.5 px-4 text-xs text-muted-foreground">{children}</div>;

/** A field only where there is something to say, as on the wide screen's row. */
const when = (label: string, value: ReactNode): { label: string; value: ReactNode }[] => (value === null ? [] : [{ label, value }]);

const Warned = ({ children }: { children: ReactNode }) => <span className={WARN}>{children}</span>;

/* ---------------------------------------------------------------- triage */

/** `writes` draws a triager's writes line, the wide panel's own. */
export function TriageFold({ panel, writes }: { panel: TriagePanelView; writes: (row: TriagerRow) => ReactNode }) {
  const tf = useTimeFormat();
  const openTab = useContext(PanelOpenerContext);
  return (
    <SupportFold title="Triage" line={triageLine(panel)}>
      {panel.buckets === null ? (
        <ReadFailed title="The intake is unknown: the frontier could not be read" problem={panel.problem ?? "no reason was reported"} />
      ) : (
        <>
          {panel.problem !== null && <ReadFailed title="The latest read of the intake failed" problem={panel.problem} />}
          <ul
            aria-label="Intake buckets"
            // Nothing in it takes the focus, so a keyboard scrolls the row itself.
            tabIndex={0}
            className="flex gap-4 overflow-x-auto overscroll-x-contain px-4 text-sm outline-none [scrollbar-width:none] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            {panel.buckets.map((row) => (
              <li key={row.bucket} className="shrink-0 whitespace-nowrap">
                <span className={cn("font-semibold tabular-nums", bucketTone(row) === "info" && "text-status-info")}>{row.count}</span>{" "}
                <span className="text-muted-foreground">
                  {row.bucket}
                  {row.next && ", next"}
                </span>
              </li>
            ))}
          </ul>
          <Lines>
            {panel.unread !== null && (
              <span className={cn("[overflow-wrap:anywhere]", WARN)}>Counted without the latest of {panel.unread}</span>
            )}
            <span>
              {triageWaiting(panel)} waiting in the intake
              {panel.untriaged !== null && ` · ${panel.untriaged} untriaged (the routing bucket before the triager's eligibility fence)`}
            </span>
          </Lines>
        </>
      )}
      {panel.triagers.map((row) => (
        <div key={row.loop} className="space-y-2">
          <div className="space-y-1 px-4">
            <p className="font-mono text-xs text-muted-foreground">{row.loop}</p>
            {writes(row)}
            {row.units.length === 0 && <Quiet>No units applied yet.</Quiet>}
          </div>
          {row.units.length > 0 && (
            <RecordList
              groups={[{ items: row.units }]}
              first={FIRST}
              itemKey={(unit) => String(unit.issue)}
              render={(unit) => (
                <RecordRow
                  className={ROW}
                  title={issueRef(unit.issue)}
                  facts={[unit.outcome ?? "no outcome recorded"]}
                  factLines="all"
                  value={unit.at !== null && tf.stamp(unit.at)}
                  // Null for the moment before the page knows its width.
                  onOpen={() => openTab?.({ kind: "ticket", number: unit.issue })}
                />
              )}
            />
          )}
        </div>
      ))}
    </SupportFold>
  );
}

/* ------------------------------------------------------------- following */

const VERIFIER: ReadonlySet<LoopRole> = new Set(["verifier"]);

export function FollowingFold({ panel, repoUrl }: { panel: FollowingPanelView; repoUrl: string | null }) {
  const tf = useTimeFormat();
  const off = useSwitchedOff(VERIFIER)("verifier");
  const sheet = useDetailSheet("following");
  const [group, setGroup] = useState<FollowingGroup>("in-progress");
  const numbers = (row: { ticketRef: string; pr: number }): string => `${row.ticketRef} · PR #${row.pr}`;

  /** A row's record is `<kind>:<key>`. A watch keeps its record when it finishes, so its open sheet says how it ended. */
  const find = (record: string): SheetRecord | null | undefined => {
    if (panel.problem !== null) return undefined;
    const at = record.indexOf(":");
    const [kind, key] = [record.slice(0, at), record.slice(at + 1)];
    if (kind === "watch") {
      const going = panel.inProgress.find((row) => row.key === key);
      if (going !== undefined) {
        return {
          title: numbers(going),
          body: (
            <DetailFields
              fields={[
                { label: "State", value: "In progress" },
                { label: "Ticket", value: going.ticketRef },
                { label: "Pull request", value: `#${going.pr}` },
                { label: "Mode", value: going.mode },
                { label: "Round", value: going.round },
                { label: "Check-ins", value: going.checkIns },
                ...when(
                  "Next check-in",
                  going.next && (
                    <>
                      {going.next.label} · <span className={cn(going.next.overdue && WARN)}>{going.next.relative}</span>
                      <span className="block text-xs text-muted-foreground">{tf.stamp(going.next.dueAt)}</span>
                    </>
                  ),
                ),
              ]}
            />
          ),
          foot: ticketAndPull(going.ticket, going.pr, repoUrl),
        };
      }
      const done = panel.finished.find((row) => row.key === key);
      return done === undefined
        ? null
        : {
            title: numbers(done),
            body: (
              <DetailFields
                fields={[
                  { label: "Verdict", value: done.verdict ?? "no verdict recorded" },
                  ...when("Reason", done.reason),
                  ...when("Note", done.note && <Warned>{done.note}</Warned>),
                  { label: "Ticket", value: done.ticketRef },
                  { label: "Pull request", value: `#${done.pr}` },
                ]}
              />
            ),
            foot: ticketAndPull(done.ticket, done.pr, repoUrl),
          };
    }
    if (kind === "held") {
      const held = panel.wouldHaveActed.find((row) => row.key === key);
      return held === undefined
        ? null
        : {
            title: numbers(held),
            body: (
              <DetailFields
                fields={[
                  { label: "Would have been", value: held.verdict },
                  { label: "Reason", value: held.reason },
                  { label: "Decided", value: held.where },
                  { label: "Ticket", value: held.ticketRef },
                  { label: "Pull request", value: `#${held.pr}` },
                ]}
              />
            ),
            foot: ticketAndPull(held.ticket, held.pr, repoUrl),
          };
    }
    const criterion = panel.notVerifiableLive.find((row) => row.key === key);
    return criterion === undefined
      ? null
      : {
          title: criterion.criterion,
          body: <DetailFields fields={[...when("Why not", criterion.detail), { label: "Ticket", value: criterion.ticketRef }]} />,
          foot: ticketAndPull(criterion.ticket, null, repoUrl),
        };
  };

  return (
    <SupportFold
      title="Following"
      line={followingLine(panel, off)}
      sheet={
        <DetailSheet sheet={sheet} find={find}>
          {(record) => record}
        </DetailSheet>
      }
    >
      {panel.readAt !== null && (
        <Lines>
          {panel.stale === null ? (
            <span>read {tf.timeSeconds(panel.readAt)}</span>
          ) : (
            <span className={cn("[overflow-wrap:anywhere]", WARN)}>
              Stale since {tf.timeSeconds(panel.readAt)}: the latest read failed — {panel.stale}
            </span>
          )}
        </Lines>
      )}
      {panel.problem !== null ? (
        <ReadFailed title="What the verifier is following could not be read" problem={panel.problem} />
      ) : panel.empty !== null ? (
        <div className="px-4">
          <Quiet>{panel.empty}</Quiet>
        </div>
      ) : (
        <>
          <Chips label="Show the watches" chips={followingChips(panel)} chosen={group} onChoose={(id) => setGroup(id as FollowingGroup)} />
          {group === "in-progress" && (
            <Rows
              key={group}
              items={panel.inProgress}
              render={(row) => (
                <RecordRow
                  className={ROW}
                  title={numbers(row)}
                  value={row.next !== null && <span className={cn(row.next.overdue && WARN)}>{row.next.relative}</span>}
                  facts={[row.mode, `round ${row.round}`, `${row.checkIns} check-ins`]}
                  {...sheet.row(`watch:${row.key}`)}
                />
              )}
            />
          )}
          {group === "finished" && (
            <Rows
              key={group}
              items={panel.finished}
              render={(row) => (
                <RecordRow
                  className={ROW}
                  title={numbers(row)}
                  facts={[<span className="text-foreground">{row.verdict ?? "no verdict recorded"}</span>, row.note && <Warned>{row.note}</Warned>, row.reason]}
                  {...sheet.row(`watch:${row.key}`)}
                />
              )}
            />
          )}
          {group === "would-have-acted" && (
            <Rows
              key={group}
              items={panel.wouldHaveActed}
              render={(row) => (
                <RecordRow
                  className={ROW}
                  title={numbers(row)}
                  value={row.where}
                  facts={[<span className="text-foreground">{row.verdict}</span>, row.reason]}
                  {...sheet.row(`held:${row.key}`)}
                />
              )}
            />
          )}
          {group === "not-verifiable" && (
            <Rows
              key={group}
              items={panel.notVerifiableLive}
              render={(row) => <RecordRow className={ROW} title={row.criterion} facts={[row.ticketRef, row.detail]} {...sheet.row(`criterion:${row.key}`)} />}
            />
          )}
        </>
      )}
    </SupportFold>
  );
}

/* -------------------------------------------------------------- sentinel */

/** What a sentinel's sheet opens: its ticket, and the issue in the error reporter. */
function sentinelFoot(row: SentinelRow): ReactNode {
  const { ticket, sentryUrl } = row;
  const linked = ticket !== null && ticket.href !== null;
  if (!linked && sentryUrl === null) return null;
  return (
    <>
      {ticket !== null && ticket.href !== null && (
        <Button asChild className="flex-1">
          {ticket.number === null ? (
            <a href={ticket.href} target="_blank" rel="noreferrer">
              Open ticket
            </a>
          ) : (
            <PanelLink href={ticket.href} tab={{ kind: "ticket", number: ticket.number }}>
              Open ticket {ticket.label}
            </PanelLink>
          )}
        </Button>
      )}
      {sentryUrl !== null && (
        <Button asChild variant={linked ? "outline" : "default"} className="flex-1">
          <a href={sentryUrl} target="_blank" rel="noreferrer">
            Open error report
          </a>
        </Button>
      )}
    </>
  );
}

/** The groups of an open fold. The one it starts on is settled as it opens, so a poll never swaps the list under the reader. */
function SentinelGroups({ panel, sheet, picked, onPick }: { panel: SentinelPanel; sheet: DetailSheetControl; picked: string | null; onPick: (id: string) => void }) {
  const chips = sentinelChips(panel);
  const [start] = useState(() => firstSentinelChip(chips));
  // A picked group can go: "Would have filed" is there only while it has rows.
  const chosen = [picked, start, firstSentinelChip(chips)].map((id) => chips.find((chip) => chip.id === id)).find((chip) => chip !== undefined);
  if (chosen === undefined) return null;
  return (
    <>
      <Chips label="Show the issues" chips={chips} chosen={chosen.id} onChoose={onPick} />
      {chosen.note !== null && <Lines>{chosen.note}</Lines>}
      {chosen.id === "would-have-filed" ? (
        <Rows key={chosen.id} items={panel.wouldHaveFiled} render={(row) => <RecordRow className={ROW} title={row.text} {...sheet.row(row.key)} />} />
      ) : (
        <Rows
          key={chosen.id}
          items={panel.groups.find((group) => group.state === chosen.id)?.rows ?? []}
          render={(row) => (
            <RecordRow
              className={ROW}
              title={row.title}
              value={shortAge(row.updatedAt, Date.now())}
              facts={[row.ticket?.label, row.attempts && <Warned>{row.attempts}</Warned>, row.regressed, row.counts]}
              {...sheet.row(row.key)}
            />
          )}
        />
      )}
    </>
  );
}

export function SentinelFold({ view, panel }: { view: SentinelPanelView; panel: SentinelPanel }) {
  const tf = useTimeFormat();
  const sheet = useDetailSheet("sentinel");
  const [picked, setPicked] = useState<string | null>(null);
  const issues = panel.groups.flatMap((group) => group.rows.map((row) => ({ row, state: group.label })));

  return (
    <SupportFold
      title="Sentinel"
      line={sentinelLine(view, panel)}
      sheet={
        <DetailSheet sheet={sheet} find={(key) => (panel.problem !== null ? undefined : (issues.find(({ row }) => row.key === key) ?? null))}>
          {({ row, state }): SheetRecord => ({
            title: row.title,
            body: (
              <DetailFields
                fields={[
                  { label: "State", value: state },
                  { label: "Seen", value: row.counts },
                  ...when("Attempts", row.attempts && <Warned>{row.attempts}</Warned>),
                  ...when("Ticket", row.ticket && row.ticket.label),
                  ...when("Recurrence", row.regressed),
                  ...when("Held back by observe mode", panel.wouldHaveFiled.find((draft) => draft.key === row.key)?.text ?? null),
                  {
                    label: "Updated",
                    value: (
                      <>
                        {row.updated}
                        <span className="block text-xs text-muted-foreground">{tf.stamp(row.updatedAt)}</span>
                      </>
                    ),
                  },
                ]}
              />
            ),
            foot: sentinelFoot(row),
          })}
        </DetailSheet>
      }
    >
      {(panel.headline !== null || panel.cap !== null) && (
        <Lines>
          {panel.headline !== null && <Warned>{panel.headline}</Warned>}
          {panel.cap !== null && <span className="tabular-nums">{panel.cap}</span>}
          {panel.capAlert !== null && <Warned>{panel.capAlert}</Warned>}
        </Lines>
      )}
      {panel.problem !== null ? (
        <ReadFailed title="What the sentinel has seen could not be read" problem={panel.problem} />
      ) : panel.empty !== null ? (
        <div className="px-4">
          <Quiet>{panel.empty}</Quiet>
        </div>
      ) : (
        <SentinelGroups panel={panel} sheet={sheet} picked={picked} onPick={setPicked} />
      )}
    </SupportFold>
  );
}

/* -------------------------------------------------------------- reviewer */

function reviewerFields(row: ReviewerRow, stamp: string) {
  return [
    { label: "State", value: row.stateLabel },
    ...when("Why skipped", row.skipped),
    { label: "Head", value: <span className="font-mono text-[13px]">{row.head}</span> },
    ...when("Attempts", row.attempts && <Warned>{row.attempts}</Warned>),
    ...when("Posted", row.posted),
    ...when(
      "Reviewers",
      row.runs !== null && row.runs.length > 0 ? (
        <ul className="space-y-2">
          {row.runs.map((run) => (
            <li key={run.key}>
              {run.name} <span className="font-mono text-xs text-muted-foreground">{run.via}</span>
              <span className={cn("block", run.ok ? "text-muted-foreground" : WARN)}>{run.outcome}</span>
            </li>
          ))}
        </ul>
      ) : null,
    ),
    {
      label: "Updated",
      value: (
        <>
          {row.updated}
          <span className="block text-xs text-muted-foreground">{stamp}</span>
        </>
      ),
    },
  ];
}

export function ReviewerFold({ view, panel, repoUrl }: { view: ReviewerPanelView; panel: ReviewerPanel; repoUrl: string | null }) {
  const tf = useTimeFormat();
  const sheet = useDetailSheet("reviewer");
  return (
    <SupportFold
      title="Reviewer"
      line={reviewerLine(view, panel)}
      sheet={
        <DetailSheet sheet={sheet} find={(key) => (panel.problem !== null ? undefined : (panel.rows.find((row) => row.key === key) ?? null))}>
          {(row): SheetRecord => ({
            title: `${row.ref} ${row.title}`,
            body: <DetailFields fields={reviewerFields(row, tf.stamp(row.updatedAt))} />,
            foot: ticketAndPull(null, row.number, repoUrl),
          })}
        </DetailSheet>
      }
    >
      {(panel.headline !== null || panel.today !== null) && (
        <Lines>
          {panel.headline !== null && <Warned>{panel.headline}</Warned>}
          {panel.today !== null && <span className="tabular-nums">{panel.today}</span>}
        </Lines>
      )}
      {panel.problem !== null ? (
        <ReadFailed title="What the reviewer has done could not be read" problem={panel.problem} />
      ) : panel.empty !== null ? (
        <div className="px-4">
          <Quiet>{panel.empty}</Quiet>
        </div>
      ) : (
        <Rows
          items={panel.rows}
          render={(row) => (
            <RecordRow
              className={ROW}
              title={row.title}
              value={shortAge(row.updatedAt, Date.now())}
              facts={[row.ref, <span className={cn(row.state === "failed" && WARN)}>{row.stateLabel}</span>, row.skipped, row.attempts && <Warned>{row.attempts}</Warned>, row.posted]}
              {...sheet.row(row.key)}
            />
          )}
        />
      )}
    </SupportFold>
  );
}
