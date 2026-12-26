/**
 * The Tickets section of the intake page on a phone (#1070): a report is a
 * row in its own words, and a tap opens all there is about it, its trail
 * first. The table of `intake.tsx` is the wider screen's. Spanish throughout,
 * the shared pieces' own words included.
 */
import { useRef } from "react";
import { ArrowUpRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import type { IntakeTicketView, IntakeView } from "../contracts";
import { DetailFields, DetailSheet, type DetailSheetTexts } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import {
  ALL,
  clearFilters,
  computedAtLabel,
  FILTER_FIELDS,
  filterChoices,
  modeNote,
  ownershipLabel,
  rowDate,
  rowNumber,
  sortGroups,
  TICKET_SORT_CHOICES,
  ticketCount,
  ticketFields,
  ticketNumbers,
  type filterOptions,
  type IntakeFilters,
  type IntakeTab,
  type TicketSort,
} from "./intake-model";
import { IntakeSignalIcon } from "./intake-signal";
import { intakeSignal } from "./intake-signal-model";
import { trailEntries, type TrailEntry } from "./intake-trail";
import type { RecordListTexts } from "./record-list-model";
import { RecordList, RecordRow } from "./record-row";
import type { DetailSheetControl } from "./use-detail-sheet";

/** How many rows show before "Mostrar todos". */
export const FIRST_ROWS = 15;
const PLACEHOLDER_ROWS = 8;

export const LIST_TEXTS: RecordListTexts = { showAll: (total) => `Mostrar todos (${total})`, showFewer: "Mostrar menos" };

export const SHEET_TEXTS: DetailSheetTexts = {
  close: "Cerrar",
  back: "Volver",
  gone: "Este ticket ya no está en la lista. Abajo está como se vio por última vez.",
  missing: "Este ticket ya no está en la lista.",
  loading: "Cargando…",
};

/** What a tab, or the filter sheet, says when the search or a filter left no ticket. */
const NO_MATCH = "Ningún ticket coincide.";

/** The history's name for the filter sheet: the page follows it, as it does the ticket's. */
export const INTAKE_FILTERS_SHEET = "intake-filters";

const external = { target: "_blank", rel: "noreferrer noopener" } as const;

/** The rows of a list whose read is still out. */
export function PlaceholderRows() {
  return (
    <div aria-busy="true" className="divide-y">
      <span role="status" className="sr-only">
        Cargando…
      </span>
      {Array.from({ length: PLACEHOLDER_ROWS }, (_, row) => (
        <div key={row} aria-hidden="true" data-placeholder-row className="space-y-2 py-3">
          <Skeleton className={cn("h-4", row % 2 === 0 ? "w-11/12" : "w-3/4")} />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** The state and the date stay whole, whatever the clerk's board calls its states: the reporter gives way first. */
function TicketFacts({ ticket, tab }: { ticket: IntakeTicketView; tab: IntakeTab }) {
  const signal = intakeSignal(ticket);
  const date = rowDate(ticket, tab);
  return (
    <span className="flex min-w-0 items-start gap-1 text-xs leading-5 text-muted-foreground">
      <span className="flex min-w-0 items-start gap-1">
        <span className="flex h-5 shrink-0 items-center">
          <IntakeSignalIcon state={signal.state} />
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{signal.label}</span>
      </span>{" "}
      <span className="shrink-0">
        <span aria-hidden>· </span>
        {rowNumber(ticket)}
      </span>{" "}
      {ticket.reporter !== null && (
        // From no width of its own, so it takes only what the others leave.
        <span className="min-w-0 flex-[1_1_0] truncate">
          <span aria-hidden>· </span>
          {ticket.reporter}
        </span>
      )}{" "}
      {date !== null && <span className="ml-auto shrink-0 pl-1 tabular-nums">{date}</span>}
    </span>
  );
}

/** The page's filters and the order of its rows, behind one button beside the search. */
export function IntakeFiltersPhone({
  filters,
  options,
  sort,
  count,
  empty,
  onFilters,
  onSort,
  onChanged,
}: {
  filters: IntakeFilters;
  options: ReturnType<typeof filterOptions>;
  sort: TicketSort;
  /** The tickets of the open tab that are left; null while the first read is out. */
  count: number | null;
  /** What the open tab says when it holds no ticket at all; null when it does. */
  empty: string | null;
  onFilters: (filters: IntakeFilters) => void;
  onSort: (sort: TicketSort) => void;
  /** After a sheet in which something was picked is gone. */
  onChanged: () => void;
}) {
  const picked = useRef(false);
  const pickFilters = (next: IntakeFilters): void => {
    picked.current = true;
    onFilters(next);
  };
  return (
    <FilterSheet
      id={INTAKE_FILTERS_SHEET}
      count={count ?? 0}
      groups={[
        ...FILTER_FIELDS.map(({ field, label }) => ({
          id: field,
          label,
          kind: "one" as const,
          rest: ALL,
          value: filters[field],
          choices: filterChoices(field, options[field], filters[field]),
          onChange: (value: string) => pickFilters({ ...filters, [field]: value }),
        })),
        ...sortGroups(TICKET_SORT_CHOICES, "board", sort, (next) => {
          picked.current = true;
          onSort(next);
        }),
      ]}
      onClear={() => pickFilters(clearFilters(filters))}
      onClosed={() => {
        if (picked.current) onChanged();
        picked.current = false;
      }}
      texts={{
        ...SHEET_TEXTS,
        filter: "Filtros",
        active: (on) => `${on} ${on === 1 ? "activo" : "activos"}`,
        title: "Filtros",
        show: (left) => `Ver ${ticketCount(left)}`,
        none: count === null ? SHEET_TEXTS.loading : (empty ?? NO_MATCH),
        clear: "Limpiar filtros",
      }}
    />
  );
}

/** One tab's tickets. `view` is null while the first read is out. */
export function IntakeTicketsPhone({
  view,
  tab,
  tickets,
  empty,
  resetKey,
  onClear,
  sheet,
}: {
  view: IntakeView | null;
  tab: IntakeTab;
  tickets: IntakeTicketView[];
  /** What the tab says when it holds no ticket at all; null when it does, and the search or a filter hides them. */
  empty: string | null;
  /** A list opened to its end folds again when this changes. */
  resetKey: string;
  onClear: () => void;
  sheet: DetailSheetControl;
}) {
  if (view === null) return <PlaceholderRows />;
  const note = modeNote(view.mode);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted-foreground tabular-nums">
        <span role="status">{ticketCount(tickets.length)}</span>
        {view.generatedAt !== null && <span>Actualizado {computedAtLabel(view.generatedAt, Date.now())}</span>}
      </div>
      {note !== null && <p className="mt-1 text-xs text-muted-foreground first-letter:uppercase">{note}</p>}
      {tickets.length > 0 ? (
        <div data-page-bleed className="mt-2 border-t">
          <RecordList
            key={resetKey}
            groups={[{ items: tickets }]}
            itemKey={(ticket) => ticket.key}
            first={FIRST_ROWS}
            texts={LIST_TEXTS}
            render={(ticket) => <RecordRow className="px-4" title={ticket.summary} second={<TicketFacts ticket={ticket} tab={tab} />} {...sheet.row(ticket.key)} />}
          />
        </div>
      ) : (
        <div className="py-6 text-center text-sm text-muted-foreground">
          <p>{empty ?? NO_MATCH}</p>
          {empty === null && (
            <Button variant="outline" className="mt-3 h-11" onClick={onClear}>
              Limpiar búsqueda y filtros
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** One stage of the trail: a link as tall as a thumb needs, or text when the stage has no page. */
function Stage({ entry }: { entry: TrailEntry }) {
  const facts = [entry.status, entry.when === "-" ? null : entry.when].filter(Boolean).join(" · ");
  const body = (
    <>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block text-sm leading-5 font-medium">{entry.title}</span>
        {facts !== "" && <span className="block text-xs leading-5 text-muted-foreground tabular-nums">{facts}</span>}
      </span>
      {entry.href !== null && <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
    </>
  );
  const look = "flex min-h-11 items-center gap-2 py-1.5";
  if (entry.href === null) return <div className={look}>{body}</div>;
  return (
    <a href={entry.href} {...external} className={cn(look, "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-muted")}>
      {body}
      <span className="sr-only">(abre en una pestaña nueva)</span>
    </a>
  );
}

function TicketDetail({ ticket }: { ticket: IntakeTicketView }) {
  const signal = intakeSignal(ticket);
  const ownership = ownershipLabel(ticket.assignee);
  const entries = trailEntries(ticket.trail);
  const numbers = (
    <span data-thumb-links className="flex flex-col items-start">
      {ticketNumbers(ticket).map((number) =>
        number.href === null ? (
          <span key={number.label}>{number.label}</span>
        ) : (
          <a key={number.label} className="underline underline-offset-4" href={number.href} {...external}>
            {number.label}
          </a>
        ),
      )}
    </span>
  );
  return (
    <div className="space-y-5">
      <div>
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <IntakeSignalIcon state={signal.state} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{signal.label}</span>
        </p>
        <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{signal.detail}</p>
        {ownership !== null && <p className="text-xs leading-5 text-muted-foreground">{ownership}</p>}
      </div>
      <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{ticket.summary}</p>
      {entries.length > 0 && (
        <section aria-label="Seguimiento">
          <h3 className="text-xs font-medium text-muted-foreground">Seguimiento</h3>
          <ol className="divide-y">
            {entries.map((entry) => (
              <li key={entry.id}>
                <Stage entry={entry} />
              </li>
            ))}
          </ol>
        </section>
      )}
      <section aria-label="Datos">
        <h3 className="mb-2 text-xs font-medium text-muted-foreground">Datos</h3>
        <DetailFields fields={[{ label: "Tickets", value: numbers }, ...ticketFields(ticket)]} />
      </section>
    </div>
  );
}

/** Everything about one report: what the table's trail menu, summary dialog and columns say. */
export function IntakeTicketSheet({ sheet, view }: { sheet: DetailSheetControl; view: IntakeView | null }) {
  return (
    <DetailSheet sheet={sheet} texts={SHEET_TEXTS} find={(key) => (view === null ? undefined : (view.tickets.find((ticket) => ticket.key === key) ?? null))}>
      {(ticket) => ({
        title: `Reporte ${rowNumber(ticket)}`,
        body: <TicketDetail ticket={ticket} />,
        foot: (
          <Button asChild className="w-full">
            <a href={ticket.url} {...external}>
              Abrir ticket
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
        ),
      })}
    </DetailSheet>
  );
}
