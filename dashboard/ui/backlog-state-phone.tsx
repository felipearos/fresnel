/**
 * The Backlog's By state view on a phone (#1005): the five lists of the
 * frontier, each a closed fold with its count, whose rows are those of By spec
 * and open the same sheet. Which ticket is in which list, and what its row
 * says, is decided in `backlog-model.ts`.
 */
import { type ReactNode, useMemo } from "react";
import { TriangleAlert } from "lucide-react";

import type { FrontierView } from "../contracts";
import { inFlightFact, type StateRow, stateRows } from "./backlog-model";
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
}

function Rows({ context, groups, empty, fact, mark }: RowsProps & { fact?: (row: StateRow) => string | null; mark?: ReactNode }) {
  if (groups.every(({ items }) => items.length === 0)) return <p className="px-4 pt-1 pb-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <RecordList
      groups={groups}
      first={FIRST}
      itemKey={({ ticket }) => String(ticket.number)}
      render={(row) => <TicketRow row={row} context={context} fact={fact?.(row)} mark={mark} />}
    />
  );
}

export interface PhoneStatesProps extends RowContext {
  jump: StateJump;
  project: string;
  /** The backlog as the page is filtered. */
  view: FrontierView;
}

export function PhoneStates({ jump, project, view, ...context }: PhoneStatesProps) {
  const { ready, inFlight, occupied, blocked, gates, specsAndStuck } = useMemo(() => stateRows(view), [view]);
  const memory = (list: string): string => `${project}-backlog-state-${list}`;
  return (
    // A header's text starts where a row's does, and so does a group's heading.
    <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4 [&_[data-slot=record-list]>p]:px-4">
      <Fold
        fold={jump.ready}
        memory={memory("ready")}
        title="Ready now"
        count={ready.reduce((sum, { items }) => sum + items.length, 0)}
        summary="one agent per group, in parallel"
      >
        <Rows context={context} groups={ready} empty="Nothing is ready. Every unblocked ticket is claimed, occupied or a spec." />
      </Fold>
      <Fold fold={jump["in-flight"]} memory={memory("in-flight")} title="In flight" count={inFlight.length} summary="claimed by a loop, an assignee or a PR">
        <Rows context={context} groups={[{ items: inFlight }]} fact={({ ticket }) => inFlightFact(ticket, context.sources)} empty="No ticket is claimed." />
      </Fold>
      <Fold fold={jump.occupied} memory={memory("occupied")} title="Occupied" count={occupied.length} summary="unblocked, but their staffing group is taken">
        <Rows context={context} groups={[{ items: occupied }]} empty="Nothing is waiting behind a pick." />
      </Fold>
      <Fold fold={jump.blocked} memory={memory("blocked")} title="Blocked" count={blocked.length} summary="open blockers, claimed ones included">
        <Rows context={context} groups={[{ items: blocked }]} empty="Nothing is blocked." />
        {/* A list of its own: past the first ten of the blocked ones, "Show all" would hide the gates. */}
        {gates.length > 0 && (
          <div data-gates className="border-t">
            <Rows context={context} groups={[{ heading: "Gates work but are not queued for an agent", items: gates }]} mark={GATE_MARK} />
          </div>
        )}
      </Fold>
      {specsAndStuck.length > 0 && (
        <Fold memory={memory("specs")} title="Specs and stuck" count={specsAndStuck.length} summary="containers, not work; and tickets wedged off the queue">
          <Rows context={context} groups={[{ items: specsAndStuck }]} />
        </Fold>
      )}
    </div>
  );
}
