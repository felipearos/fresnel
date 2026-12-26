/**
 * The Backlog's By state view on a phone (#1005): the five lists of the
 * frontier, each a closed fold with its count, whose rows are those of By spec
 * and open the same sheet. A search opens the ones with a match, and adds the
 * tickets that are in none of them (#1006). Which ticket is in which list, and what its row
 * says, is decided in `backlog-model.ts`.
 */
import { type ReactNode, useMemo } from "react";
import { TriangleAlert } from "lucide-react";

import { countStateRows, inFlightFact, type StateRow, type StateRows } from "./backlog-model";
import { type RowContext, TicketRow } from "./backlog-tree-phone";
import { Fold, type FoldHandle, useFold } from "./fold";
import type { RecordGroup } from "./record-list-model";
import { RecordList } from "./record-row";

/** The lists a counter of the page's strip leads to. */
export type StateList = "ready" | "in-flight" | "occupied" | "blocked";
/** Each list's fold, held by the page: the strip above opens it, and goes to its header. */
export type StateJump = Readonly<Record<StateList, FoldHandle>>;

export function useStateJump(): StateJump {
  const ready = useFold();
  const inFlight = useFold();
  const occupied = useFold();
  const blocked = useFold();
  return useMemo(() => ({ ready, "in-flight": inFlight, occupied, blocked }), [ready, inFlight, occupied, blocked]);
}

/** How many tickets a list shows before "Show all". */
const FIRST = 10;

const GATE_MARK = <TriangleAlert role="img" className="size-3.5 text-status-warn" aria-label="gates other work" />;

interface RowsProps {
  context: RowContext;
  groups: readonly RecordGroup<StateRow>[];
  /** Said when the list has no ticket. */
  empty?: string;
  /** A search shows every match: what it found must not be behind "Show all". */
  searching: boolean;
}

function Rows({ context, groups, empty, searching, fact, mark }: RowsProps & { fact?: (row: StateRow) => string | null; mark?: ReactNode }) {
  if (groups.every(({ items }) => items.length === 0)) return <p className="px-4 pt-1 pb-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <RecordList
      groups={groups}
      first={searching ? undefined : FIRST}
      itemKey={({ ticket }) => String(ticket.number)}
      render={(row) => <TicketRow row={row} context={context} fact={fact?.(row)} mark={mark} />}
    />
  );
}

export interface PhoneStatesProps extends RowContext {
  jump: StateJump;
  project: string;
  /** The lists as the page is filtered and searched. */
  rows: StateRows;
  searching: boolean;
  /** Said in place of the lists when no ticket passes the search and the filters. */
  nothing: ReactNode;
}

export function PhoneStates({ jump, project, rows, searching, nothing, ...context }: PhoneStatesProps) {
  const { ready, inFlight, occupied, blocked, gates, specsAndStuck, others } = rows;
  const readyCount = ready.reduce((sum, { items }) => sum + items.length, 0);
  // A search draws only the lists with a match, open; without a memory they forget that they were.
  const fold = (list: string) => ({ memory: searching ? null : `${project}-backlog-state-${list}`, startsOpen: searching });
  const drawn = (count: number): boolean => !searching || count > 0;
  if (countStateRows(rows) === 0) return nothing;
  // A search can match the gates alone, and "Blocked 0" over a row is wrong.
  const blockedCount = searching ? new Set([...blocked, ...gates].map(({ ticket }) => ticket.number)).size : blocked.length;
  return (
    // A header's text starts where a row's does, and so does a group's heading.
    <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4 [&_[data-slot=record-list]>p]:px-4">
      {drawn(readyCount) && (
        <Fold {...fold("ready")} fold={jump.ready} title="Ready now" count={readyCount} summary="one agent per group, in parallel">
          <Rows context={context} searching={searching} groups={ready} empty="Nothing is ready. Every unblocked ticket is claimed, occupied or a spec." />
        </Fold>
      )}
      {drawn(inFlight.length) && (
        <Fold {...fold("in-flight")} fold={jump["in-flight"]} title="In flight" count={inFlight.length} summary="claimed by a loop, an assignee or a PR">
          <Rows context={context} searching={searching} groups={[{ items: inFlight }]} fact={({ ticket }) => inFlightFact(ticket, context.sources)} empty="No ticket is claimed." />
        </Fold>
      )}
      {drawn(occupied.length) && (
        <Fold {...fold("occupied")} fold={jump.occupied} title="Occupied" count={occupied.length} summary="unblocked, but their staffing group is taken">
          <Rows context={context} searching={searching} groups={[{ items: occupied }]} empty="Nothing is waiting behind a pick." />
        </Fold>
      )}
      {drawn(blocked.length + gates.length) && (
        <Fold {...fold("blocked")} fold={jump.blocked} title="Blocked" count={blockedCount} summary="open blockers, claimed ones included">
          {drawn(blocked.length) && <Rows context={context} searching={searching} groups={[{ items: blocked }]} empty="Nothing is blocked." />}
          {/* A list of its own: past the first ten of the blocked ones, "Show all" would hide the gates. */}
          {gates.length > 0 && (
            <div data-gates className="border-t">
              <Rows context={context} searching={searching} groups={[{ heading: "Gates work but are not queued for an agent", items: gates }]} mark={GATE_MARK} />
            </div>
          )}
        </Fold>
      )}
      {specsAndStuck.length > 0 && (
        <Fold {...fold("specs")} title="Specs and stuck" count={specsAndStuck.length} summary="containers, not work; and tickets wedged off the queue">
          <Rows context={context} searching={searching} groups={[{ items: specsAndStuck }]} />
        </Fold>
      )}
      {searching && others.length > 0 && (
        <Fold {...fold("others")} title="Not queued" count={others.length} summary="open, and in none of the lists above">
          <Rows context={context} searching={searching} groups={[{ items: others }]} />
        </Fold>
      )}
    </div>
  );
}
