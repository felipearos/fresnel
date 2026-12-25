/**
 * The clerk's intake page (felipearos/ralph#459), at `/p/:project/intake`.
 *
 * It stands on its own, with its own report navigation: the team opens
 * it from the Slack canvas's "Ver todo el backlog" line, and on the open
 * intake deployment it is the only page there is. It reads three routes and
 * nothing else: `/api/intake` (the tickets, open), `/api/intake/session` and
 * `/api/intake/metrics` (the operator's numbers). The server decides who may
 * read the metrics; this page only asks, and shows the password form when the
 * answer is no.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, BarChart3, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, GitBranch, Inbox, Kanban, Lock, LogOut } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
  SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

import type {
  IntakeLinkView,
  IntakeMetricsRow,
  IntakeMetricsView,
  IntakeParticipationRow,
  IntakePrecisionCorrection,
  IntakePrecisionFieldRow,
  IntakePrecisionView,
  IntakePrecisionWeekRow,
  IntakeTicketView,
  IntakeView,
} from "../contracts";
import { CHILE_TIME_LABEL, chileDate, chileDateTime, chileTime, instantMs } from "./chile-time";
import {
  ALL,
  applyFilters,
  assigneeLabel,
  BOARD_ORDER,
  changesOf,
  DIFFICULTY_ORDER,
  difficultyLabel,
  duration,
  fieldLabel,
  FILTER_FIELDS,
  filterOptions,
  NO_FILTERS,
  optionLabel,
  overridesOf,
  percent,
  PRIORITY_ORDER,
  priorityLabel,
  ranked,
  reporterLabel,
  modeNotice,
  overrideValue,
  ownershipLabel,
  sortTickets,
  testReports,
  TICKET_TABS,
  ticketNumbers,
  ticketsOf,
  valuableRate,
  type IntakeFilters,
  type IntakeTab,
  type TicketSort,
  computedAtLabel,
  LOGOUT_PROBLEM,
  loginProblem,
  metricsLocked,
  rateLimitSeconds,
  waitLabel,
} from "./intake-model";
import { pagePath } from "./project-model";
import { INTAKE_NOT_FOUND_TITLE, INTAKE_TITLE } from "./screen-title";
import { send } from "./command";
import type { CommandError } from "./command-model";
import { latestRank, latestStep, stepLabel, trailEntries } from "./intake-trail";
import { TrailEntryItem } from "./trail-entry";
import { INTAKE_FILTERS_SHEET, IntakeFiltersPhone, IntakeTicketSheet, IntakeTicketsPhone } from "./intake-phone";
import { IntakeThemeSelector } from "./intake-theme";
import { TabStrip } from "./tab-strip";
import { intakeSignal } from "./intake-signal-model";
import { IntakeSignalIcon } from "./intake-signal";
import { OldDataLine, PageFrame, PageHelpButton, PageProse, useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { SessionEndedStrip } from "./remote";
import { useSessionEnded } from "./session";
import { Tip } from "./tip";
import { useDetailSheet, type DetailSheetControl } from "./use-detail-sheet";
import type { Read } from "./query-reads";
import { useIntake, useIntakeMetrics, useIntakeSession } from "./use-reads";

/**
 * The data a read shows: the last good answer, kept through a failed refresh,
 * so a blip at the minute's poll does not blank the page to an error.
 */
function shown<T>(read: Read<T>): T | null {
  return read.state === "loading" ? null : read.data;
}

const REFRESH_NOTE = "Actualización automática cada minuto";

/** A refresh failed but earlier data is still on screen: say so, quietly. */
function Stale<T>({ read }: { read: Read<T> }) {
  useOldData(oldDataOf(read));
  if (read.state !== "error" || read.data === null) return null;
  return <p className="text-xs text-muted-foreground">No se pudo actualizar: {read.message}</p>;
}

/* ------------------------------------------------------------ data table */

const PAGE_SIZES = [10, 25, 50, 100];
/** Rows a table draws while its read is out, and the widths they cycle through so they do not read as one ruled block. */
const PLACEHOLDER_ROWS = 8;
const PLACEHOLDER_WIDTHS = ["w-16", "w-24", "w-12", "w-20"] as const;

/**
 * A shadcn table over TanStack Table: every column sorts on a header click,
 * and the rows come a page at a time. `resetKey` sends it back to the first
 * page when the filters change; the minute's refresh keeps the page, since
 * the data array is new on every render and TanStack's own reset would fire.
 */
function DataTable<T>({ columns, data, empty, resetKey, loading = false }: {
  columns: ColumnDef<T>[];
  data: T[];
  empty: string;
  resetKey?: string;
  /** The read is still out: the real headings draw, placeholder rows hold the body, and `empty` is not said yet. */
  loading?: boolean;
}) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 25 });
  const table = useReactTable({
    data,
    columns,
    state: { sorting, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  useEffect(() => setPagination((current) => ({ ...current, pageIndex: 0 })), [resetKey]);
  const pageCount = Math.max(1, table.getPageCount());
  // A refresh that leaves fewer rows must not strand the table past its last page.
  useEffect(() => {
    if (pagination.pageIndex >= pageCount) setPagination((current) => ({ ...current, pageIndex: pageCount - 1 }));
  }, [pagination.pageIndex, pageCount]);
  const first = data.length === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1;
  const last = Math.min(data.length, (pagination.pageIndex + 1) * pagination.pageSize);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden" aria-busy={loading || undefined}>
      {loading && (
        <span role="status" className="sr-only">
          Cargando…
        </span>
      )}
      <div data-page-box className="flex min-h-0 min-w-0 flex-1 overflow-hidden border max-md:border-x-0 [&>[data-slot=table-container]]:min-h-0 [&>[data-slot=table-container]]:overflow-auto">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-background">
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <TableHead key={header.id} className="whitespace-nowrap">
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 hover:text-foreground"
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === "asc" ? <ArrowUp className="size-3" /> : sorted === "desc" ? <ArrowDown className="size-3" /> : <ArrowUpDown className="size-3 opacity-40" />}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {loading ? (
              Array.from({ length: PLACEHOLDER_ROWS }, (_, row) => (
                <TableRow key={row} aria-hidden="true" className="hover:bg-transparent">
                  {columns.map((_, cell) => (
                    <TableCell key={cell}>
                      <Skeleton className={cn("h-3.5", PLACEHOLDER_WIDTHS[(row + cell) % PLACEHOLDER_WIDTHS.length])} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : table.getRowModel().rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="py-6 text-center text-muted-foreground">
                  {empty}
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id} className="align-top">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {/* A table that fits on the smallest page needs no pager. */}
      {data.length > PAGE_SIZES[0]! && (
        <nav aria-label="Paginación" className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {first}–{last} de {data.length}
          </span>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 whitespace-nowrap">
              Filas por página
              <Select value={String(pagination.pageSize)} onValueChange={(value) => table.setPageSize(Number(value))}>
                <SelectTrigger size="sm" className="w-20">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZES.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <span className="whitespace-nowrap tabular-nums">
              Página {pagination.pageIndex + 1} de {pageCount}
            </span>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon-sm" aria-label="Primera página" disabled={!table.getCanPreviousPage()} onClick={() => table.firstPage()}>
                <ChevronsLeft />
              </Button>
              <Button variant="outline" size="icon-sm" aria-label="Página anterior" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}>
                <ChevronLeft />
              </Button>
              <Button variant="outline" size="icon-sm" aria-label="Página siguiente" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}>
                <ChevronRight />
              </Button>
              <Button variant="outline" size="icon-sm" aria-label="Última página" disabled={!table.getCanNextPage()} onClick={() => table.lastPage()}>
                <ChevronsRight />
              </Button>
            </div>
          </div>
        </nav>
      )}
    </div>
  );
}

const external = { target: "_blank", rel: "noreferrer noopener" } as const;

/** Keep the table compact while leaving the complete summary available on click or Enter. */
function TicketSummary({ ticket }: { ticket: IntakeTicketView }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`Leer resumen completo de ${ticket.key}: ${ticket.summary}`}
          className="block w-64 cursor-pointer text-left underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-80"
        >
          <span className="block truncate">{ticket.summary}</span>
        </button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} className="flex max-h-[85dvh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Resumen del reporte</DialogTitle>
          <DialogDescription>{ticket.key}</DialogDescription>
        </DialogHeader>
        <p className="min-h-0 overflow-y-auto whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{ticket.summary}</p>
        <DialogFooter>
          <Button variant="outline" asChild>
            <a href={ticket.url} {...external}>Abrir ticket</a>
          </Button>
          <DialogClose asChild>
            <Button>Cerrar</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Seguimiento cell: the furthest stage the report reached, opening a
 * menu of every stage it went through, oldest first. A ticket with no trail
 * (a snapshot from before it was recorded) falls back to its own link.
 */
function Trail({ ticket }: { ticket: IntakeTicketView }) {
  const entries = trailEntries(ticket.trail);
  const signal = intakeSignal(ticket);
  const ownership = ownershipLabel(ticket.assignee);
  const hint = [signal.label, signal.detail, ownership].filter(Boolean).join("\n");
  if (entries.length === 0) {
    return (
      <Tip content={hint}>
        <a className="inline-flex items-center gap-2 font-medium whitespace-nowrap underline-offset-4 hover:underline" href={ticket.url} aria-label={`${ticket.key}. ${signal.label}`} {...external}>
          {ticket.key}
          <IntakeSignalIcon state={signal.state} />
        </a>
      </Tip>
    );
  }
  return (
    <DropdownMenu>
      <Tip content={hint}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="xs" className="gap-2 normal-case tracking-normal" aria-label={`${stepLabel(latestStep(ticket.trail))}. ${signal.label}. Ver seguimiento`}>
            {stepLabel(latestStep(ticket.trail))}
            <IntakeSignalIcon state={signal.state} />
            <ChevronDown data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent className="w-auto max-w-sm">
        <DropdownMenuLabel className="flex flex-col gap-0.5 normal-case tracking-normal">
          <span>{signal.label}</span>
          {ownership && <span className="font-normal text-muted-foreground">{ownership}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {entries.map((entry) => (
          <DropdownMenuItem key={entry.id} asChild>
            <TrailEntryItem entry={entry} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The Tickets cell: every number the ticket goes by (OAI, OA, PRs), each a link. */
function TicketNumbers({ ticket }: { ticket: IntakeTicketView }) {
  return (
    <div className="flex flex-col gap-0.5 whitespace-nowrap">
      {ticketNumbers(ticket).map((number) =>
        number.href === null ? (
          <span key={number.label}>{number.label}</span>
        ) : (
          <a key={number.label} className="underline-offset-4 hover:underline" href={number.href} {...external}>
            {number.label}
          </a>
        ),
      )}
    </div>
  );
}

/** A date column sorts by the whole instant, so two reports on one day keep their order. */
const byInstant =
  (field: "created" | "closedAt") =>
  (a: { original: IntakeTicketView }, b: { original: IntakeTicketView }): number =>
    instantMs(a.original[field]) - instantMs(b.original[field]);

/** The column's header, saying which clock it reads on hover. */
const chileHeader = (text: string) => () => (
  <Tip content={CHILE_TIME_LABEL}>
    <span>{text}</span>
  </Tip>
);

const TICKET_COLUMNS: ColumnDef<IntakeTicketView>[] = [
  {
    id: "trail",
    header: "Seguimiento",
    accessorFn: (ticket) => stepLabel(latestStep(ticket.trail)),
    // Furthest stage first when sorted descending; the label breaks ties.
    sortingFn: (a, b) => latestRank(a.original.trail) - latestRank(b.original.trail) || stepLabel(latestStep(a.original.trail)).localeCompare(stepLabel(latestStep(b.original.trail))),
    cell: ({ row }) => <Trail ticket={row.original} />,
  },
  {
    id: "numbers",
    header: "Tickets",
    accessorFn: (ticket) => ticketNumbers(ticket).map((number) => number.label).join(" "),
    cell: ({ row }) => <TicketNumbers ticket={row.original} />,
  },
  { accessorKey: "summary", header: "Resumen", cell: ({ row }) => <TicketSummary ticket={row.original} /> },
  { accessorKey: "app", header: "App", cell: ({ row }) => row.original.app ?? "-" },
  { accessorKey: "type", header: "Tipo", cell: ({ row }) => row.original.type ?? "-" },
  {
    accessorKey: "priority",
    header: "Prioridad",
    sortingFn: (a, b) => ranked(PRIORITY_ORDER, a.original.priority) - ranked(PRIORITY_ORDER, b.original.priority),
    cell: ({ row }) => priorityLabel(row.original.priority),
  },
  {
    accessorKey: "difficulty",
    header: "Dificultad",
    sortingFn: (a, b) => ranked(DIFFICULTY_ORDER, a.original.difficulty) - ranked(DIFFICULTY_ORDER, b.original.difficulty),
    cell: ({ row }) => difficultyLabel(row.original.difficulty),
  },
  {
    accessorKey: "storyPoints",
    header: "Puntos",
    sortUndefined: "last",
    cell: ({ row }) => <span className="tabular-nums">{row.original.storyPoints ?? "-"}</span>,
  },
  { accessorKey: "assignee", header: "Asignado a", cell: ({ row }) => assigneeLabel(row.original.assignee) },
  { accessorKey: "reporter", header: "Reportado por", cell: ({ row }) => row.original.reporter ?? "-" },
  {
    accessorKey: "created",
    header: chileHeader("Fecha"),
    sortingFn: byInstant("created"),
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{chileDate(row.original.created)}</span>,
  },
  {
    // The same instant as Fecha: sorting either sorts by the whole timestamp.
    id: "createdTime",
    accessorFn: (ticket) => ticket.created,
    header: chileHeader("Hora"),
    sortingFn: byInstant("created"),
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{chileTime(row.original.created)}</span>,
  },
  {
    accessorKey: "closedAt",
    header: chileHeader("Cerrado"),
    sortingFn: byInstant("closedAt"),
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{chileDate(row.original.closedAt)}</span>,
  },
];

/* --------------------------------------------------------------- tickets */

function FilterSelect({
  label,
  field,
  value,
  options,
  onChange,
}: {
  label: string;
  field: "status" | "app" | "difficulty" | "assignee";
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-0.5 text-xs whitespace-nowrap text-muted-foreground xl:flex-row xl:items-center xl:gap-2">
      {label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" className="w-full min-w-0 xl:data-[size=sm]:h-8">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {[ALL, ...options].map((option) => (
            <SelectItem key={option} value={option}>
              {optionLabel(field, option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

/** Where a phone's list starts: only its header stays in place, so the page itself goes back. */
const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });

/** One empty list for a view not read yet, so the memos below do not rerun on every render. */
const NO_TICKETS: IntakeTicketView[] = [];

/**
 * `view` is null while the first read is out: the filters and the tabs draw
 * at once (they need no data, and what is typed into them stays when the
 * read lands), the counts and rows as placeholders.
 */
/** `shown`: it is the section on the screen. It stays mounted behind the other, and must not speak for it in the header's help. */
function Tickets({ view, shown, sheet }: { view: IntakeView | null; shown: boolean; sheet: DetailSheetControl }) {
  const [tab, setTab] = useState<IntakeTab>("recientes");
  const [filters, setFilters] = useState<IntakeFilters>(NO_FILTERS);
  /** A phone's rows have no headings to sort by. Kept here, over the tabs, so a change of tab keeps it. */
  const [sort, setSort] = useState<TicketSort>(BOARD_ORDER);
  const phone = useIsMobile();
  const tickets = view?.tickets ?? NO_TICKETS;
  const options = useMemo(() => filterOptions(tickets), [tickets]);
  const set = (field: keyof IntakeFilters) => (value: string) => setFilters((current) => ({ ...current, [field]: value }));
  // A search looks for one ticket whatever its state, so starting one shows every tab's rows.
  const search = (value: string) => {
    if (filters.text.trim() === "" && value.trim() !== "") setTab("todos");
    set("text")(value);
    if (phone) toTop();
  };
  const filtered = useMemo(() => applyFilters(tickets, filters), [tickets, filters]);
  const sorted = useMemo(() => sortTickets(filtered, sort), [filtered, sort]);
  /** What a tab with no ticket of its own says; null when only the search or a filter can have emptied it. */
  const emptyOf = (entry: (typeof TICKET_TABS)[number]) => (ticketsOf(entry.id, tickets).length > 0 ? null : entry.empty);

  return (
    // The list's boxes end at the screen's edges on a phone, so nothing around it may clip there.
    <div className="flex min-h-0 flex-1 flex-col gap-2 md:overflow-hidden">
      <div className="grid shrink-0 grid-cols-2 items-end gap-x-3 gap-y-2 max-md:grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-4 xl:grid-cols-[minmax(12rem,2fr)_repeat(4,minmax(0,1fr))_auto]">
        <label className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground md:col-span-2 xl:col-span-1 xl:flex-row xl:items-center xl:gap-2">
          <span className="max-md:sr-only">Buscar</span>
          <Input
            className="h-11 max-md:placeholder:text-sm max-md:placeholder:text-ellipsis md:h-9 xl:h-8"
            value={filters.text}
            onChange={(event) => search(event.target.value)}
            placeholder={phone ? "Buscar número, resumen o persona" : "OAI, OA o PR, resumen o quien reportó"}
          />
        </label>
        {phone ? (
          <IntakeFiltersPhone
            filters={filters}
            options={options}
            sort={sort}
            count={view === null ? null : ticketsOf(tab, filtered).length}
            empty={emptyOf(TICKET_TABS.find((entry) => entry.id === tab)!)}
            onFilters={setFilters}
            onSort={setSort}
            onChanged={toTop}
          />
        ) : (
          <>
            {FILTER_FIELDS.map(({ field, label }) => (
              <FilterSelect key={field} label={label} field={field} value={filters[field]} options={options[field]} onChange={set(field)} />
            ))}
            <Button variant="ghost" size="sm" className="col-span-2 justify-self-end xl:col-span-1 xl:h-8" onClick={() => setFilters(NO_FILTERS)}>
              Limpiar filtros
            </Button>
          </>
        )}
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value as IntakeTab);
          if (phone) toTop();
        }}
        className="min-h-0 flex-1 md:overflow-hidden"
      >
        <TabStrip variant="default" chosen={tab} className="max-md:h-auto!">
          {TICKET_TABS.map((entry) => (
            // As wide as its words: a thumb's minimum width would let the row squeeze it to that.
            <TabsTrigger key={entry.id} value={entry.id} className="max-md:flex-none">
              {entry.title}{" "}
              {view === null ? <Skeleton className="inline-block h-3 w-5 align-middle" /> : `(${ticketsOf(entry.id, filtered).length})`}
            </TabsTrigger>
          ))}
        </TabStrip>
        {TICKET_TABS.map((entry) => (
          <TabsContent key={entry.id} value={entry.id} className="flex min-h-0 flex-col gap-2 md:overflow-hidden">
            {shown && entry.id === "recientes" && view !== null && view.canvasRowCap !== null && (
              <PageProse
                className="text-xs text-muted-foreground"
                text={`Los mismos tickets que muestra el canvas del canal, que tiene un máximo de ${view.canvasRowCap} filas por sección.`}
              />
            )}
            {phone ? (
              <IntakeTicketsPhone
                view={view}
                tab={entry.id}
                tickets={ticketsOf(entry.id, sorted)}
                empty={emptyOf(entry)}
                resetKey={JSON.stringify([filters, sort])}
                onClear={() => {
                  setFilters(NO_FILTERS);
                  toTop();
                }}
                sheet={sheet}
              />
            ) : (
              <DataTable columns={TICKET_COLUMNS} data={ticketsOf(entry.id, filtered)} empty={entry.empty} resetKey={JSON.stringify(filters)} loading={view === null} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

/* --------------------------------------------------------------- metrics */

const reportColumns = (first: string, firstOf: (row: IntakeMetricsRow) => string): ColumnDef<IntakeMetricsRow>[] => [
  { id: "key", accessorFn: firstOf, header: first },
  { accessorKey: "reports", header: "Reportes" },
  { accessorKey: "valuable", header: "Valiosos" },
  { accessorKey: "noise", header: "Ruido" },
  { accessorKey: "pending", header: "Pendientes" },
  { accessorKey: "duplicates", header: "Ya reportados" },
  { id: "valuableRate", accessorFn: (row) => (row.reports === 0 ? -1 : row.valuable / row.reports), header: "% valiosos", cell: ({ row }) => valuableRate(row.original) },
  { accessorKey: "noiseRate", header: "% ruido", cell: ({ row }) => percent(row.original.noiseRate) },
  { accessorKey: "confirmed", header: "Confirmados" },
  { accessorKey: "medianConfirmLatencyMs", header: "Latencia de confirmación (mediana)", cell: ({ row }) => duration(row.original.medianConfirmLatencyMs) },
  { accessorKey: "overrideRate", header: "% corregidos", cell: ({ row }) => percent(row.original.overrideRate) },
  {
    id: "overrides",
    header: "Correcciones por campo",
    enableSorting: false,
    cell: ({ row }) => {
      const fields = overridesOf(row.original);
      return fields.length === 0 ? "-" : (
        <ul className="text-xs">
          {fields.map((field) => (
            <li key={field.field}>
              {field.field}: {field.count} ({field.rate})
            </li>
          ))}
        </ul>
      );
    },
  },
  {
    id: "changes",
    header: "Cambios más comunes (agente a persona)",
    enableSorting: false,
    cell: ({ row }) => {
      const changes = changesOf(row.original);
      return changes.length === 0 ? "-" : (
        <ul className="min-w-56 text-xs">
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      );
    },
  },
];

const PARTICIPATION_COLUMNS: ColumnDef<IntakeParticipationRow>[] = [
  { id: "key", accessorFn: reporterLabel, header: "Reportero" },
  { accessorKey: "reports", header: "Reportes" },
  { accessorKey: "last7Days", header: "Últimos 7 días" },
  { accessorKey: "last30Days", header: "Últimos 30 días" },
  { accessorKey: "activeWeeks", header: "Semanas activas" },
  {
    accessorKey: "lastReportAt",
    header: `Último reporte (${CHILE_TIME_LABEL})`,
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{chileDateTime(row.original.lastReportAt)}</span>,
  },
];

const PRECISION_FIELD_COLUMNS: ColumnDef<IntakePrecisionFieldRow>[] = [
  { id: "field", accessorFn: (row) => fieldLabel(row.field), header: "Campo" },
  { accessorKey: "confirmed", header: "Confirmados" },
  { accessorKey: "corrected", header: "Corregidos" },
  { id: "precision", accessorFn: (row) => row.precision ?? -1, header: "% sin cambios", cell: ({ row }) => percent(row.original.precision) },
  {
    id: "changes",
    header: "Cambios más comunes (agente a persona)",
    enableSorting: false,
    cell: ({ row }) =>
      row.original.topChanges.length === 0 ? (
        "-"
      ) : (
        <ul className="min-w-56 text-xs">
          {row.original.topChanges.map((change) => (
            <li key={`${change.agent}>${change.human}`}>
              {overrideValue(row.original.field, change.agent)} a {overrideValue(row.original.field, change.human)} ({change.count})
            </li>
          ))}
        </ul>
      ),
  },
];

const PRECISION_WEEK_COLUMNS: ColumnDef<IntakePrecisionWeekRow>[] = [
  { accessorKey: "week", header: "Semana" },
  { accessorKey: "confirmed", header: "Confirmados" },
  { accessorKey: "exact", header: "Sin cambios" },
  { id: "precision", accessorFn: (row) => row.precision ?? -1, header: "% sin cambios", cell: ({ row }) => percent(row.original.precision) },
  {
    id: "fields",
    header: "Campos corregidos",
    enableSorting: false,
    cell: ({ row }) => {
      const fields = Object.entries(row.original.correctedByField).sort((a, b) => b[1] - a[1]);
      return fields.length === 0 ? "-" : fields.map(([field, count]) => `${fieldLabel(field)}: ${count}`).join(", ");
    },
  },
];

const PRECISION_CORRECTION_COLUMNS: ColumnDef<IntakePrecisionCorrection>[] = [
  { accessorKey: "key", header: "Ticket" },
  { id: "field", accessorFn: (row) => fieldLabel(row.field), header: "Campo" },
  { id: "agent", accessorFn: (row) => overrideValue(row.field, row.agent), header: "Agente", cell: ({ getValue }) => <span className="block max-w-80 text-xs">{getValue() as string}</span> },
  { id: "human", accessorFn: (row) => overrideValue(row.field, row.human), header: "Persona", cell: ({ getValue }) => <span className="block max-w-80 text-xs">{getValue() as string}</span> },
  { id: "by", accessorFn: (row) => row.by ?? "-", header: "Quién" },
  {
    accessorKey: "at",
    header: `Cuándo (${CHILE_TIME_LABEL})`,
    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{chileDateTime(row.original.at)}</span>,
  },
];

/** How often confirmers correct the clerk: the share of fields and tickets left as proposed, and each correction. */
function PrecisionTables({ view }: { view: IntakePrecisionView }) {
  const [tab, setTab] = useState("field");
  return (
    <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      <p className="text-xs text-muted-foreground">
        {view.confirmed === 0
          ? "Todavía no hay tickets confirmados con una propuesta del agente para comparar."
          : `${view.exact} de ${view.confirmed} tickets confirmados quedaron tal como los propuso el agente (${percent(view.precision)}). Cada cambio de una persona al confirmar cuenta como una corrección.`}
      </p>
      <TabStrip variant="default" chosen={tab}>
        <TabsTrigger value="field">Por campo</TabsTrigger>
        <TabsTrigger value="week">Por semana</TabsTrigger>
        <TabsTrigger value="corrections">Correcciones ({view.corrections.length})</TabsTrigger>
      </TabStrip>
      <TabsContent value="field" className="flex min-h-0 overflow-hidden">
        <DataTable columns={PRECISION_FIELD_COLUMNS} data={view.byField} empty="Sin tickets confirmados." />
      </TabsContent>
      <TabsContent value="week" className="flex min-h-0 overflow-hidden">
        <DataTable columns={PRECISION_WEEK_COLUMNS} data={view.byWeek} empty="Sin tickets confirmados." />
      </TabsContent>
      <TabsContent value="corrections" className="flex min-h-0 overflow-hidden">
        <DataTable columns={PRECISION_CORRECTION_COLUMNS} data={view.corrections} empty="Nadie ha corregido al agente todavía." />
      </TabsContent>
    </Tabs>
  );
}

/** `view` is null while the metrics are read: the tabs and headings draw, placeholder rows hold each table. */
function MetricsTables({ view }: { view: IntakeMetricsView | null }) {
  const [tab, setTab] = useState("reporter");
  if (view === null) {
    return (
      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 overflow-hidden">
        <MetricsTabList chosen={tab} />
        <TabsContent value="reporter" className="flex min-h-0 overflow-hidden">
          <DataTable columns={reportColumns("Reportero", reporterLabel)} data={[]} empty="" loading />
        </TabsContent>
        <TabsContent value="app" className="flex min-h-0 overflow-hidden">
          <DataTable columns={reportColumns("App", (row) => row.key)} data={[]} empty="" loading />
        </TabsContent>
        <TabsContent value="week" className="flex min-h-0 overflow-hidden">
          <DataTable columns={reportColumns("Semana", (row) => row.key)} data={[]} empty="" loading />
        </TabsContent>
        <TabsContent value="participation" className="flex min-h-0 overflow-hidden">
          <DataTable columns={PARTICIPATION_COLUMNS} data={[]} empty="" loading />
        </TabsContent>
        <TabsContent value="precision" className="flex min-h-0 overflow-hidden">
          <DataTable columns={PRECISION_FIELD_COLUMNS} data={[]} empty="" loading />
        </TabsContent>
      </Tabs>
    );
  }
  if (!view.available) {
    return (
      <Alert>
        <AlertTitle>Sin métricas</AlertTitle>
        <AlertDescription>{view.reason ?? "El clerk todavía no ha registrado reportes."}</AlertDescription>
      </Alert>
    );
  }
  return (
    <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 overflow-hidden">
      <MetricsTabList chosen={tab} />
      <TabsContent value="reporter" className="flex min-h-0 overflow-hidden">
        <DataTable columns={reportColumns("Reportero", reporterLabel)} data={view.byReporter} empty="Sin reportes registrados." />
      </TabsContent>
      <TabsContent value="app" className="flex min-h-0 overflow-hidden">
        <DataTable columns={reportColumns("App", (row) => row.key)} data={view.byApp} empty="Sin reportes registrados." />
      </TabsContent>
      <TabsContent value="week" className="flex min-h-0 overflow-hidden">
        <DataTable columns={reportColumns("Semana", (row) => row.key)} data={view.byWeek} empty="Sin reportes registrados." />
      </TabsContent>
      <TabsContent value="participation" className="flex min-h-0 overflow-hidden">
        <DataTable columns={PARTICIPATION_COLUMNS} data={view.participation} empty="Nadie ha reportado todavía." />
      </TabsContent>
      <TabsContent value="precision" className="flex min-h-0 flex-col overflow-hidden">
        <PrecisionTables view={view.precision} />
      </TabsContent>
      {testReports(view) !== null && <p className="text-xs text-muted-foreground">{testReports(view)}</p>}
      {view.skippedLines > 0 && (
        <p className="text-xs text-muted-foreground">Se omitieron {view.skippedLines} líneas ilegibles del registro.</p>
      )}
    </Tabs>
  );
}

/** The metrics' tabs, the same before and after the read. */
function MetricsTabList({ chosen }: { chosen: string }) {
  return (
    <TabStrip variant="default" chosen={chosen}>
      <TabsTrigger value="reporter">Por reportero</TabsTrigger>
      <TabsTrigger value="app">Por app</TabsTrigger>
      <TabsTrigger value="week">Por semana</TabsTrigger>
      <TabsTrigger value="participation">Participación</TabsTrigger>
      <TabsTrigger value="precision">Precisión</TabsTrigger>
    </TabStrip>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<CommandError | null>(null);
  // When a rate limit lifts (ms since epoch); the button counts down to it.
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const field = useRef<HTMLInputElement>(null);
  const waiting = waitUntil !== null && waitUntil > nowMs;

  useEffect(() => {
    if (waitUntil === null) return;
    const tick = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= waitUntil) {
        setWaitUntil(null);
        // The wait is over, so "too many tries" no longer is.
        setProblem(null);
        field.current?.focus();
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [waitUntil]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    // An open route: sendCommand sends same-origin credentials, so the session cookie it sets sticks.
    const answer = await send("/api/intake/login", { password });
    setBusy(false);
    if (!answer.ok) {
      setProblem(answer.error);
      if (answer.error.kind === "RateLimited") {
        const now = Date.now();
        setNowMs(now);
        setWaitUntil(now + rateLimitSeconds(answer.error) * 1000);
      }
      // Selected, so the next try overwrites the wrong one instead of appending to it.
      requestAnimationFrame(() => field.current?.select());
      return;
    }
    setPassword("");
    onDone();
  };
  return (
    <Card className="max-h-full min-h-0 w-full max-w-md overflow-y-auto max-md:rounded-none max-md:bg-transparent max-md:shadow-none max-md:ring-0 max-md:[--card-spacing:--spacing(1)]">
      <CardHeader>
        <CardTitle>Métricas protegidas</CardTitle>
        <CardDescription>Ingresa la contraseña de las métricas para verlas.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <Input
            ref={field}
            type="password"
            autoComplete="current-password"
            autoFocus
            aria-label="Contraseña"
            aria-invalid={problem !== null}
            aria-describedby={problem === null ? undefined : "login-problem"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Contraseña"
          />
          {problem !== null && (
            <p id="login-problem" role="alert" className="text-sm text-destructive">
              {loginProblem(problem)}
            </p>
          )}
          <Button type="submit" disabled={busy || waiting || password === ""}>
            {busy ? "Verificando..." : waiting ? waitLabel((waitUntil - nowMs) / 1000) : "Entrar"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

/** Who may see the numbers, the time they were computed, and the way out: one line above the tables. */
function SessionLine({
  access,
  generatedAt,
  onLogout,
}: {
  access: "local" | "unlocked";
  generatedAt: string | null;
  /** Null when the logout went through; the refusal otherwise. */
  onLogout: () => Promise<CommandError | null>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (access === "local" && generatedAt === null) return null;
  const pieces = [
    ...(access === "unlocked" ? ["Sesión abierta"] : []),
    ...(generatedAt === null ? [] : [`Métricas calculadas ${computedAtLabel(generatedAt, Date.now())} (${CHILE_TIME_LABEL})`]),
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {access === "unlocked" && <span aria-hidden="true" className="size-2 rounded-full bg-status-good" />}
      <span>{pieces.join(" · ")}</span>
      {failed && (
        <span role="alert" className="text-destructive">
          {LOGOUT_PROBLEM}
        </span>
      )}
      {access === "unlocked" && (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(false);
            const problem = await onLogout();
            setBusy(false);
            setFailed(problem !== null);
          }}
        >
          <LogOut />
          {busy ? "Cerrando..." : "Cerrar sesión"}
        </Button>
      )}
    </div>
  );
}

function Metrics({ project }: { project: string }) {
  const sessionRead = useIntakeSession(project);
  const session = sessionRead.read;
  const access = shown(session)?.access ?? null;
  const open = access === "local" || access === "unlocked";
  // Asked only once the server says this browser may read it.
  const metricsRead = useIntakeMetrics(project, open);
  const metrics = metricsRead.read;
  // A refused metrics read means access is gone: the gated numbers must not
  // stay up as merely stale, the way an open read's data does.
  const refused = metrics.state === "error" && (metrics.status === 401 || metrics.status === 403);
  const metricsView = refused ? null : shown(metrics);
  // After a login or a logout the session's answer changes: read it again now.
  // Only the session: metrics are read only while it is open, so a login
  // subscribes them fresh, and re-reading them on a logout would race the
  // session to a 401 and flash a refresh failure over numbers about to go.
  const again = sessionRead.refresh;

  // Until the session answers, whether this browser sees the tables or the
  // password form is unknown, so the slot holds a neutral block, not either one.
  if (session.state === "loading") {
    return (
      <div role="status" aria-busy="true">
        <span className="sr-only">Comprobando el acceso…</span>
        <Skeleton aria-hidden="true" className="h-32 w-full" />
      </div>
    );
  }
  if (session.state === "error" && session.data === null) {
    return (
      <Alert variant="destructive">
        <AlertTitle>No se pudo consultar el acceso</AlertTitle>
        <AlertDescription>{session.message}</AlertDescription>
      </Alert>
    );
  }
  if (access === "unconfigured") {
    return (
      <Alert>
        <Lock />
        <AlertTitle>Métricas no disponibles</AlertTitle>
        <AlertDescription>Pídele al operador que configure la contraseña.</AlertDescription>
      </Alert>
    );
  }
  if (access === "locked") {
    return (
      // On a phone the card has no box; the 4px it keeps are for the ring of a focused field, which its scrolling would cut.
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden max-md:-mx-1">
        <Login onDone={again} />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <SessionLine
        access={access === "unlocked" ? "unlocked" : "local"}
        generatedAt={metricsView?.available ? metricsView.generatedAt : null}
        onLogout={async () => {
          const answer = await send("/api/intake/logout");
          // Re-read either way: the session's answer says whether it is still open.
          again();
          return answer.ok ? null : answer.error;
        }}
      />
      <Stale read={session} />
      {!refused && <Stale read={metrics} />}
      {metricsView !== null ? (
        <MetricsTables view={metricsView} />
      ) : metrics.state === "error" ? (
        <Alert variant="destructive">
          <AlertTitle>No se pudieron cargar las métricas</AlertTitle>
          <AlertDescription>{metrics.message}</AlertDescription>
        </Alert>
      ) : (
        <MetricsTables view={null} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ page */

type IntakeSection = "tickets" | "metrics";

/**
 * The sidebar's shortcuts, grouped. They come with the snapshot, from the
 * clerk's config, so the page names no team's repos or boards itself.
 */
const RESOURCE_ICONS = { GitHub: GitBranch, Jira: Kanban } as const;

function resourceGroups(links: readonly IntakeLinkView[]) {
  return (["GitHub", "Jira"] as const)
    .map((label) => ({ label, icon: RESOURCE_ICONS[label], links: links.filter((link) => link.group === label) }))
    .filter((group) => group.links.length > 0);
}

function IntakeSidebar({
  section,
  onNavigate,
  title,
  links,
  metricsNeedPassword,
}: {
  section: IntakeSection;
  onNavigate: (section: IntakeSection) => void;
  title: string | null;
  links: readonly IntakeLinkView[];
  /** The metrics need a password this browser has not given (or none is set): the item says so before the click. */
  metricsNeedPassword: boolean;
}) {
  const { setOpenMobile } = useSidebar();
  const navigate = (next: IntakeSection) => {
    onNavigate(next);
    setOpenMobile(false);
  };
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-14 justify-center border-b px-3">
        <div className="flex items-center gap-2 font-semibold">
          <Inbox className="size-5 shrink-0" />
          <span className="group-data-[collapsible=icon]:hidden">{title ?? "Intake"}</span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Reportes del canal</SidebarGroupLabel>
          <SidebarGroupContent>
            <nav aria-label="Navegación principal">
              <SidebarMenu>
                {([
                  { id: "tickets", label: "Tickets", icon: Inbox },
                  { id: "metrics", label: "Métricas", icon: BarChart3 },
                ] as const).map((item) => (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={section === item.id}
                      aria-current={section === item.id ? "page" : undefined}
                      tooltip={item.label}
                      onClick={() => navigate(item.id)}
                    >
                      <item.icon />
                      <span>{item.label}</span>
                      {item.id === "metrics" && metricsNeedPassword && <Lock aria-label="protegidas con contraseña" className="ml-auto size-3.5 text-muted-foreground" />}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
        {resourceGroups(links).map((group, index) => (
          <SidebarGroup key={group.label} className={index === 0 ? "mt-auto" : undefined}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <nav aria-label={`Enlaces de ${group.label}`}>
                <SidebarMenu>
                  {group.links.map((link) => (
                    <SidebarMenuItem key={link.url}>
                      <SidebarMenuButton asChild tooltip={`${group.label} · ${link.label}`}>
                        <a href={link.url} {...external}>
                          <group.icon aria-hidden="true" />
                          <span className="flex-1 truncate">{link.label}</span>
                          <ArrowUpRight aria-hidden="true" className="ml-auto text-muted-foreground group-data-[collapsible=icon]:hidden" />
                          <span className="sr-only">(abre en una pestaña nueva)</span>
                        </a>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </nav>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="border-t p-4 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
        {REFRESH_NOTE}
      </SidebarFooter>
    </Sidebar>
  );
}

/**
 * Any page but the intake page on the open intake deployment: the team gets
 * there by trimming the link, and it serves nothing else to show.
 */
export function IntakeNotFound({ project }: { project: string | null }) {
  return (
    <main className="flex h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{INTAKE_NOT_FOUND_TITLE}</CardTitle>
          <CardDescription>Esta dirección no existe. Aquí solo está el intake de reportes del canal.</CardDescription>
        </CardHeader>
        {project !== null && (
          <CardContent>
            <Button asChild>
              <a href={pagePath(project, "/intake")}>Ir al intake de reportes</a>
            </Button>
          </CardContent>
        )}
      </Card>
    </main>
  );
}

/** The frame's clock here is Chile's, as every time on this page. */
const CLOCK = { date: chileDate, time: chileTime, dayTime: chileDateTime };

const oldDataText = (time: string | null): string =>
  time === null ? "Datos antiguos, la última lectura falló" : `Datos ${time.includes(" ") ? "del" : "de las"} ${time}, la última lectura falló`;

export function IntakePage(props: { project: string }) {
  return (
    <PageFrame>
      <Intake {...props} />
    </PageFrame>
  );
}

function Intake({ project }: { project: string }) {
  const { read: tickets, refresh } = useIntake(project);
  const view = shown(tickets);
  const sessionEnded = useSessionEnded();
  const [section, setSection] = useState<IntakeSection>("tickets");
  // The same read the Métricas section makes (one query per URL), for the sidebar's lock.
  const access = shown(useIntakeSession(project).read)?.access ?? null;
  const phone = useIsMobile();
  const sheet = useDetailSheet("intake-tickets");
  const { isOpen: filtering, close: closeFilters } = useDetailSheet(INTAKE_FILTERS_SHEET);
  const hasTickets = view === null ? tickets.state !== "error" : view.available;
  // A wider screen, or a read with no tickets to give, takes the filter sheet away: left open in
  // the history, it would be a Back that does nothing, and come up by itself later.
  useEffect(() => {
    if (filtering && !(phone && hasTickets)) closeFilters();
  }, [filtering, phone, hasTickets, closeFilters]);
  // The browser's Forward can open a closed sheet again from Métricas: both are the tickets', so the tickets come with it.
  useEffect(() => {
    if (sheet.isOpen || filtering) setSection("tickets");
  }, [sheet.isOpen, filtering]);
  /** The failure "Reintentar" was pressed on: the read stays that one until the new try lands. */
  const [retried, setRetried] = useState<Read<IntakeView> | null>(null);
  // On a phone the tickets scroll with the page; the numbers still scroll in a box of their own (#1072).
  const inPage = section === "tickets";
  return (
    <SidebarProvider className={inPage ? "md:h-dvh md:min-h-0 md:overflow-hidden" : "h-dvh min-h-0 overflow-hidden"}>
      <IntakeSidebar
        section={section}
        onNavigate={setSection}
        title={view?.title ?? null}
        links={view?.links ?? []}
        metricsNeedPassword={metricsLocked(access)}
      />
      <SidebarInset className={inPage ? "min-w-0 md:h-dvh md:overflow-hidden" : "h-dvh overflow-hidden"}>
        <header data-frame-header className="flex h-14 shrink-0 items-center gap-3 border-b px-4 max-md:sticky max-md:top-0 max-md:z-20 max-md:bg-background/80 max-md:backdrop-blur">
          <SidebarTrigger aria-label="Mostrar u ocultar menú" />
          <Separator orientation="vertical" className="data-[orientation=vertical]:h-4 max-md:hidden" />
          <nav aria-label="Ubicación" className="flex min-w-0 items-center gap-2 text-sm">
            {view?.title && (
              <>
                <span className="hidden text-muted-foreground sm:inline">{view.title}</span>
                <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">/</span>
              </>
            )}
            <h1 className="truncate font-medium">{phone && section === "metrics" ? "Métricas" : INTAKE_TITLE}</h1>
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-3">
            <Badge variant="outline" className="hidden sm:inline-flex">{section === "tickets" ? "Tickets" : "Métricas"}</Badge>
            <PageHelpButton label="Acerca de esta página" after={`${CHILE_TIME_LABEL}. ${REFRESH_NOTE}.`} />
            <IntakeThemeSelector />
          </div>
        </header>
        {sessionEnded && <SessionEndedStrip text="Tu sesión terminó." action="Iniciar sesión" />}
        {!sessionEnded && <OldDataLine clock={CLOCK} words={oldDataText} />}
        <div
          data-page-body={inPage || undefined}
          data-thumb={inPage || undefined}
          className={cn("flex min-h-0 flex-1 flex-col gap-2 px-4 py-3 md:px-6", inPage ? "md:overflow-hidden" : "overflow-hidden")}
        >
          {/* A phone's header has the title, and its ticket list says when it was read. */}
          <div className={cn("flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1", inPage && "max-md:contents")}>
            <h2 className="text-base font-medium max-md:sr-only">{section === "tickets" ? "Tickets" : "Métricas"}</h2>
            {view !== null && view.generatedAt !== null && (
              <p className={cn("text-xs text-muted-foreground", inPage && "max-md:hidden")}>
                Actualizado: {chileDateTime(view.generatedAt)} ({CHILE_TIME_LABEL}){modeNotice(view.mode)}
              </p>
            )}
          </div>
          <div className={inPage ? "flex min-h-0 flex-1 flex-col md:overflow-hidden" : "hidden"}>
            {inPage && <Stale read={tickets} />}
            {/* Loading and ready draw the same `Tickets` in the same slot, so
                filters typed before the read lands survive it. */}
            {view === null && tickets.state === "error" ? (
              <Alert variant="destructive">
                <AlertTitle>No se pudieron cargar los tickets</AlertTitle>
                <AlertDescription>{tickets.message}</AlertDescription>
                <Button
                  variant="outline"
                  className="mt-2 h-11 justify-self-start md:hidden"
                  onClick={() => {
                    setRetried(tickets);
                    refresh();
                  }}
                >
                  {retried === tickets ? "Reintentando…" : "Reintentar"}
                </Button>
              </Alert>
            ) : view !== null && !view.available ? (
              <Alert>
                <AlertTitle>Sin tickets</AlertTitle>
                <AlertDescription>{view.reason ?? "Todavía no hay tickets."}</AlertDescription>
              </Alert>
            ) : (
              <Tickets view={view} shown={inPage} sheet={sheet} />
            )}
          </div>
          {section === "metrics" && <Metrics project={project} />}
          {/* Outside the list: a filter, or a read with no tickets to give, can take the row from under an open sheet. */}
          <IntakeTicketSheet sheet={sheet} view={view} />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
