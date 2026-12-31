/**
 * The Backlog's By spec view on a phone (#1004): a closed fold for each spec,
 * with its progress in one line, then the tickets with no spec, then the
 * finished specs. A row wears one mark and says one fact, both decided in
 * `backlog-model.ts`; a tap on it opens the ticket's sheet.
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Ban, Check, Circle, CircleDot, GitMerge, Loader2, type LucideIcon, Pause, Star, UserRound } from "lucide-react";

import type { FrontierTreeGroup, FrontierTreeNode } from "../contracts";
import { cn } from "@/lib/utils";
import { countNodes, type DrawnNode, nestHeld, rowFact, type RowSources, type RowTicket, type TicketMark, ticketMark, treeProgress } from "./backlog-model";
import { closedRecord } from "./backlog-phone";
import { flashRow } from "./flash-row";
import { Fold, useFold } from "./fold";
import { issueRef } from "./issue-link";
import { RecordList, RecordRow } from "./record-row";
import { ticketRepo } from "./repositories";
import type { DetailSheetControl } from "./use-detail-sheet";

/* ------------------------------------------------------------------ marks */

const MARKS: Record<TicketMark, { icon: LucideIcon; word: string; look: string }> = {
  yours: { icon: UserRound, word: "waits on you", look: "text-status-you stroke-[2.5]" },
  running: { icon: Loader2, word: "running", look: "text-status-info motion-safe:animate-spin" },
  claimed: { icon: CircleDot, word: "claimed, its loop is not running", look: "text-muted-foreground" },
  ready: { icon: Star, word: "ready", look: "text-status-good" },
  occupied: { icon: Pause, word: "occupied", look: "text-muted-foreground" },
  blocked: { icon: Ban, word: "blocked", look: "text-status-bad" },
  merging: { icon: GitMerge, word: "merging", look: "text-status-good" },
  merged: { icon: GitMerge, word: "merged", look: "text-status-done" },
  closed: { icon: Check, word: "closed", look: "text-muted-foreground" },
  open: { icon: Circle, word: "open", look: "text-muted-foreground" },
};

function Mark({ mark }: { mark: TicketMark }) {
  const { icon: Icon, word, look } = MARKS[mark];
  return <Icon role="img" aria-label={word} className={cn("size-3.5", look)} />;
}

/** The key to the marks, for the help button. A constant, since `PageHelp` needs the same node on every render. */
export const PHONE_MARK_HELP = (
  <span className="flex flex-wrap gap-x-4 gap-y-1">
    {Object.values(MARKS).map(({ icon: Icon, word, look }) => (
      <span key={word} className="inline-flex items-center gap-1.5">
        <Icon className={cn("size-3.5", look)} aria-hidden />
        {word}
      </span>
    ))}
  </span>
);

/* ------------------------------------------------------------------- jump */

/** One mounted fold, as a jump sees it. */
interface Landing {
  holds: (issue: number) => boolean;
  show: (issue: number) => void;
}

/** The page's way to a ticket's row, whichever fold it is in. */
export interface TreeJump {
  /** Opens the fold that holds the ticket and goes to its row. Not from an effect: it has to draw at once. */
  to: (issue: number) => void;
  /** For the folds alone: returns how to leave. */
  join: (landing: Landing) => () => void;
}

function newJump(): TreeJump {
  const landings = new Set<Landing>();
  return {
    to: (issue) => [...landings].find((landing) => landing.holds(issue))?.show(issue),
    join: (landing) => {
      landings.add(landing);
      return () => landings.delete(landing);
    },
  };
}

export function useTreeJump(): TreeJump {
  const [jump] = useState(newJump);
  return jump;
}

const rowId = (issue: number): string => `backlog-row-${issue}`;

/* ------------------------------------------------------------------- rows */

/** What every row of the ticket lists is drawn from. */
export interface RowContext {
  sources: RowSources;
  sheet: DetailSheetControl;
  /** Whether a row names its repository: not when the page shows one repository's. */
  named: boolean;
}

interface Row {
  ticket: RowTicket;
  title: string;
  repo?: string;
  /** Not in the open backlog, so its sheet has less to say. */
  away: boolean;
  /** How deep it hangs in its fold. */
  level: number;
  /** Said when the ticket has no fact of its own. */
  otherwise?: string;
}

/** A ticket and what hangs under it, in the order they are drawn. */
function rowsOf(node: DrawnNode, level: number): Row[] {
  return [{ ticket: node, title: node.title, repo: node.repo, away: node.state === "done", level }, ...node.children.flatMap((child) => rowsOf(child, level + 1))];
}

type TreeSpec = NonNullable<FrontierTreeGroup["spec"]>;

const specTitle = (spec: TreeSpec): string => spec.title ?? issueRef(spec.number);

/** The spec as a row of its own. The read has no state of one that has closed. */
function specRow(spec: TreeSpec, under: number | null, unread: boolean): Row {
  const { number, stuck, detail, state } = spec;
  return {
    ticket: { number, stuck, detail, state: state ?? (unread ? "open" : "done"), heldBy: null, frees: 0 },
    title: specTitle(spec),
    away: state === null || state === "done",
    level: 0,
    ...(unread ? { otherwise: "not in this read" } : under !== null && { otherwise: `under ${issueRef(under)}` }),
  };
}

/** 12px a level, and no more than two of them: a long chain must not squeeze its titles. */
const indentOf = (level: number): number => Math.min(level, 2) * 0.75;

export interface TicketRowProps {
  row: Pick<Row, "ticket" | "title" | "repo" | "otherwise"> & Partial<Pick<Row, "away" | "level">>;
  context: RowContext;
  /** The one fact, for a list with one of its own. */
  fact?: string | null;
  /** In place of the ticket's mark, for a list that is about something else. */
  mark?: ReactNode;
}

/** A ticket as every list of the phone draws it, but For you and Waiting. */
export function TicketRow({ row, context: { sources, sheet, named }, fact, mark }: TicketRowProps) {
  const { ticket, title, repo, away = ticket.state === "done", level = 0, otherwise } = row;
  return (
    <RecordRow
      className="px-4"
      title={ticket.state === "done" ? <span className="text-muted-foreground">{title}</span> : title}
      facts={[issueRef(ticket.number), named && ticketRepo(repo), (fact === undefined ? rowFact(ticket, sources) : fact) ?? otherwise]}
      value={<span className="flex h-5 items-center">{mark ?? <Mark mark={ticketMark(ticket, sources)} />}</span>}
      indent={indentOf(level)}
      {...sheet.row(away ? closedRecord(ticket.number) : String(ticket.number))}
    />
  );
}

/* ------------------------------------------------------------------ folds */

interface TicketFoldProps {
  context: RowContext;
  jump: TreeJump;
  title: string;
  summary: string;
  /** Null while the page searches: the fold is then open, and forgets that it was. */
  memory: string | null;
  level?: 2 | 3;
  /** Rows that stay together when the list is cut: a ticket with what hangs under it. */
  blocks: readonly Row[][];
  /** How many blocks show before "Show all"; every one when absent. */
  first?: number;
}

function TicketFold({ context, jump, title, summary, memory, level, blocks, first }: TicketFoldProps) {
  const fold = useFold();
  const [all, setAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // After every render, so a jump always looks through the rows as they are now.
  useLayoutEffect(() =>
    jump.join({
      holds: (issue) => blocks.some((rows) => rows.some((row) => row.ticket.number === issue)),
      show: (issue) => {
        // The row can be past the first ones: it has to be drawn before there is a place to go to.
        flushSync(() => setAll(true));
        fold.reveal(rowId(issue));
        const row = root.current?.querySelector<HTMLElement>(`#${rowId(issue)}`);
        if (row) flashRow(row);
      },
    }),
  );
  const count = blocks.reduce((sum, rows) => sum + rows.length, 0);
  const searching = memory === null;
  return (
    <div ref={root}>
      <Fold fold={fold} memory={memory} title={title} summary={summary} level={level} startsOpen={searching}>
        <RecordList
          groups={[{ items: blocks }]}
          first={searching ? undefined : first}
          all={all}
          onAll={setAll}
          // It counts tickets, not the blocks they are cut by.
          texts={{ showAll: () => `Show all ${count}` }}
          itemKey={(rows) => String(rows[0]!.ticket.number)}
          render={(rows) => (
            <div className="divide-y">
              {rows.map((row) => (
                // What a jump goes to: the row itself is a button, and its id is not the page's to set.
                <div key={row.ticket.number} id={rowId(row.ticket.number)} className="outline-none">
                  <TicketRow row={row} context={context} />
                </div>
              ))}
            </div>
          )}
        />
      </Fold>
    </div>
  );
}

/** How many tickets with no spec, and how many finished specs, show before "Show all". */
const FIRST = 10;

export interface PhoneTreeProps extends RowContext {
  jump: TreeJump;
  project: string;
  /** Specs with open work, as the filter cuts them. */
  live: readonly FrontierTreeGroup[];
  /** The same specs uncut, by number: their progress must not shrink with the filter. */
  whole: ReadonlyMap<number, FrontierTreeGroup>;
  standalone: readonly FrontierTreeNode[];
  wholeStandalone: readonly FrontierTreeNode[];
  finished: readonly FrontierTreeGroup[];
  /** The operator's tickets. */
  mine: ReadonlySet<number>;
  searching: boolean;
  /** Said in place of the tickets when none passes the filter. */
  nothing: ReactNode;
}

export function PhoneTree({ jump, project, live, whole, standalone, wholeStandalone, finished, mine, searching, nothing, ...context }: PhoneTreeProps) {
  const memory = (fold: string): string | null => (searching ? null : `${project}-backlog-${fold}`);
  const specFold = (group: FrontierTreeGroup, level: 2 | 3) => {
    const { spec, roots, under, subSpecs, specStillOpen } = group;
    const uncut = spec === null ? group : (whole.get(spec.number) ?? group);
    const progress = [spec && issueRef(spec.number), treeProgress(uncut.roots, uncut.total, mine, subSpecs.length), group.complete && specStillOpen && "spec still open"];
    const number = spec?.number ?? roots[0]!.number;
    return (
      <TicketFold
        key={number}
        context={context}
        jump={jump}
        title={spec === null ? roots[0]!.title : specTitle(spec)}
        summary={progress.filter(Boolean).join(" · ")}
        memory={memory(`spec-${number}`)}
        level={level}
        blocks={[...(spec === null ? [] : [[specRow(spec, under, context.sources.tickets.unread.has(spec.number))]]), ...nestHeld(roots).map((node) => rowsOf(node, spec === null ? 0 : 1))]}
      />
    );
  };
  return (
    <>
      {nothing}
      {live.length + standalone.length + finished.length > 0 && (
        // A header's text starts where a row's does.
        <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4">
          {live.map((group) => specFold(group, 2))}
          {standalone.length > 0 && (
            <TicketFold
              context={context}
              jump={jump}
              title="Standalone"
              summary={treeProgress(wholeStandalone, countNodes(wholeStandalone), mine)}
              memory={memory("standalone")}
              blocks={nestHeld(standalone).map((node) => rowsOf(node, 0))}
              first={FIRST}
            />
          )}
          {finished.length > 0 && (
            <Fold memory={memory("finished")} title="Finished specs" count={finished.length} summary="every child has closed" startsOpen={searching}>
              <RecordList
                groups={[{ items: finished }]}
                first={searching ? undefined : FIRST}
                itemKey={(group) => String(group.spec?.number ?? group.roots[0]?.number)}
                render={(group) => specFold(group, 3)}
              />
            </Fold>
          )}
        </div>
      )}
    </>
  );
}
