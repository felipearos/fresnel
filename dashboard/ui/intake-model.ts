/**
 * The intake page's rules (felipearos/ralph#459), apart from React: which
 * tickets each tab holds, what the filters offer and keep, and how numbers
 * read. Spanish throughout: the page is the team's, as the canvas is.
 */
import { chileDate, chileDateTime, chileDayMonth, chileTime, instantMs } from "./chile-time";
import type { CommandError } from "./command-model";
import type { FilterGroup } from "./filter-sheet-model";
import { workflowState } from "./intake-signal-model";
import { latestRank, latestStep, stepLabel } from "./intake-trail";
import type { IntakeAssignee, IntakeMetricsRow, IntakeMetricsView, IntakeSessionView, IntakeTicketView, IntakeView } from "../contracts";

export type IntakeTab = "recientes" | "backlog" | "por-decidir" | "no-se-hace" | "historial" | "todos";

export const TICKET_TABS: readonly { id: IntakeTab; title: string; empty: string }[] = [
  { id: "recientes", title: "Recientes", empty: "El canvas no muestra tickets ahora." },
  { id: "backlog", title: "Backlog", empty: "No hay tickets abiertos." },
  { id: "por-decidir", title: "Por decidir", empty: "No hay tickets por decidir." },
  { id: "no-se-hace", title: "No se hace", empty: "No hay tickets marcados como que no se hacen." },
  { id: "historial", title: "Historial", empty: "Todavía no hay tickets cerrados ni movidos." },
  { id: "todos", title: "Todos", empty: "No hay tickets." },
];

/**
 * Recientes is what the canvas shows; Backlog every open ticket; Por decidir
 * and No se hace the OAI columns of those names, read off the intake ticket's
 * own status (a later PR or team step does not move it out); Historial the
 * closed and the moved; Todos every one.
 */
export function ticketsOf(tab: IntakeTab, tickets: readonly IntakeTicketView[]): IntakeTicketView[] {
  if (tab === "recientes") return tickets.filter((ticket) => ticket.onCanvas);
  if (tab === "backlog") return tickets.filter((ticket) => ticket.stage === "abierto");
  if (tab === "por-decidir") return tickets.filter((ticket) => workflowState(ticket.status) === "deciding");
  if (tab === "no-se-hace") return tickets.filter((ticket) => workflowState(ticket.status) === "wont-do");
  if (tab === "todos") return [...tickets];
  return tickets.filter((ticket) => ticket.stage !== "abierto");
}

/** One number a ticket goes by: its intake key, the team key it moved to, or a PR that names either. */
export interface TicketNumber {
  label: string;
  href: string | null;
}

const repoName = (repo: string): string => repo.split("/").pop() ?? repo;

/** The team's own ticket, once the report has moved there; null before, and while a move is held. */
function teamNumber(ticket: IntakeTicketView): TicketNumber | null {
  const team = ticket.trail.find((step) => step.kind === "team" && step.key !== null);
  const found = team?.kind === "team" ? team : null;
  const label = ticket.movedTo ?? found?.key ?? null;
  return label === null ? null : { label, href: ticket.movedToUrl ?? found?.url ?? null };
}

/**
 * Every number a ticket goes by, intake key first. A team names the OA key or
 * the PR, never the OAI one, so the page lists them all and the search finds
 * a ticket by any of them.
 */
export function ticketNumbers(ticket: IntakeTicketView): TicketNumber[] {
  const numbers: TicketNumber[] = [{ label: ticket.key, href: ticket.url }];
  const team = teamNumber(ticket);
  if (team !== null) numbers.push(team);
  for (const step of ticket.trail) {
    if (step.kind !== "pr") continue;
    const label = `PR #${step.number} (${repoName(step.repo)})`;
    if (!numbers.some((number) => number.label === label)) numbers.push({ label, href: step.url });
  }
  return numbers;
}

/** The one number a phone's row has room for: the team's key, which is the one the team uses, else the intake key. */
export const rowNumber = (ticket: IntakeTicketView): string => teamNumber(ticket)?.label ?? ticket.key;

/**
 * The date of a phone's row, "24-12": when it was reported, or in Historial
 * when it was closed. Null when nothing says, and the row leaves it out: the
 * other date in its place would be read as this one.
 */
export function rowDate(ticket: IntakeTicketView, tab: IntakeTab): string | null {
  const day = chileDayMonth(tab === "historial" ? ticket.closedAt : ticket.created);
  if (day === "-") return null;
  return tab === "historial" ? `Cerrado ${day}` : day;
}

export const ticketCount = (count: number): string => `${count} ${count === 1 ? "ticket" : "tickets"}`;

export const ownershipLabel = (assignee: IntakeAssignee | null): string | null =>
  assignee === null ? null : `Asignado a ${assignee === "agente" ? "un agente" : "una persona"}`;

/** Every field of a ticket but its summary, its trail and its numbers, as its detail sheet lists them; a missing one is a dash. */
export function ticketFields(ticket: IntakeTicketView): { label: string; value: string }[] {
  return [
    { label: "App", value: ticket.app ?? "-" },
    { label: "Tipo", value: ticket.type ?? "-" },
    { label: "Prioridad", value: priorityLabel(ticket.priority) },
    { label: "Dificultad", value: difficultyLabel(ticket.difficulty) },
    { label: "Puntos", value: String(ticket.storyPoints ?? "-") },
    { label: "Asignado a", value: assigneeLabel(ticket.assignee) },
    { label: "Reportado por", value: ticket.reporter ?? "-" },
    { label: "Reportado", value: chileDateTime(ticket.created) },
    { label: "Cerrado", value: chileDate(ticket.closedAt) },
  ];
}

/** "Todos" in every filter: no value of the field is excluded. */
export const ALL = "__all__";
/** The value a filter offers for a ticket that does not say. */
export const NONE = "__none__";

export interface IntakeFilters {
  text: string;
  status: string;
  app: string;
  difficulty: string;
  assignee: string;
}

export const NO_FILTERS: IntakeFilters = { text: "", status: ALL, app: ALL, difficulty: ALL, assignee: ALL };

/** The four filters off. The text stays: it is typed in the page's search box, not in the filter sheet. */
export const clearFilters = (filters: IntakeFilters): IntakeFilters => ({ ...NO_FILTERS, text: filters.text });

/** The filters of the page beside its search, in the order they are drawn. */
export const FILTER_FIELDS = [
  { field: "status", label: "Estado" },
  { field: "app", label: "App" },
  { field: "difficulty", label: "Dificultad" },
  { field: "assignee", label: "Asignado a" },
] as const;

type Field = (typeof FILTER_FIELDS)[number]["field"];

const valueOf = (ticket: IntakeTicketView, field: Field): string => ticket[field] ?? NONE;

export const PRIORITY_ORDER: readonly string[] = ["Highest", "High", "Medium", "Low", "Lowest", "Sin Prioridad"];
export const DIFFICULTY_ORDER: readonly string[] = ["easy", "medium", "hard"];

/** Where a value stands in its order; one the order does not know, or none, comes after all of it. */
export const ranked = (order: readonly string[], value: string | null): number => {
  const at = value === null ? -1 : order.indexOf(value);
  return at === -1 ? order.length : at;
};

/** The values each filter offers: those the tickets carry, in a stable order, "sin dato" last. */
export function filterOptions(tickets: readonly IntakeTicketView[]): Record<Field, string[]> {
  const options = (field: Field): string[] => {
    const values = [...new Set(tickets.map((ticket) => valueOf(ticket, field)))];
    const rank = (value: string): number => (value === NONE ? 1 : 0);
    return values.sort((a, b) => {
      if (field === "difficulty") {
        const at = (value: string) => (DIFFICULTY_ORDER.includes(value) ? DIFFICULTY_ORDER.indexOf(value) : DIFFICULTY_ORDER.length);
        return rank(a) - rank(b) || at(a) - at(b) || a.localeCompare(b);
      }
      return rank(a) - rank(b) || a.localeCompare(b, "es");
    });
  };
  return { status: options("status"), app: options("app"), difficulty: options("difficulty"), assignee: options("assignee") };
}

/** The tickets every filter keeps; the text matches any of its numbers (OAI, OA, PR), the summary or the reporter. */
export function applyFilters(tickets: readonly IntakeTicketView[], filters: IntakeFilters): IntakeTicketView[] {
  const text = filters.text.trim().toLocaleLowerCase("es");
  return tickets.filter((ticket) => {
    for (const field of ["status", "app", "difficulty", "assignee"] as const) {
      if (filters[field] !== ALL && valueOf(ticket, field) !== filters[field]) return false;
    }
    if (text === "") return true;
    return [...ticketNumbers(ticket).map((number) => number.label), ticket.summary, ticket.reporter ?? ""].some((value) => value.toLocaleLowerCase("es").includes(text));
  });
}

const DIFFICULTY_LABELS: Record<string, string> = { easy: "Fácil", medium: "Media", hard: "Difícil" };

/** A filter value as the select shows it. */
export function optionLabel(field: Field, value: string): string {
  if (value === ALL) return "Todos";
  if (value === NONE) return "Sin dato";
  if (field === "difficulty") return DIFFICULTY_LABELS[value] ?? value;
  if (field === "assignee") return assigneeLabel(value as IntakeAssignee);
  return value;
}

/**
 * What a filter offers, "Todos" first. The chosen value stays on offer after a
 * refresh in which no ticket has it: it still filters, and has to be named in
 * the page's words to be taken off.
 */
export function filterChoices(field: Field, options: readonly string[], chosen: string): { value: string; label: string }[] {
  const values = [ALL, ...options];
  if (!values.includes(chosen)) values.push(chosen);
  return values.map((value) => ({ value, label: optionLabel(field, value) }));
}

export const difficultyLabel = (value: string | null): string => (value === null ? "-" : (DIFFICULTY_LABELS[value] ?? value));

const PRIORITY_LABELS: Record<string, string> = {
  Highest: "Muy alta",
  High: "Alta",
  Medium: "Media",
  Low: "Baja",
  Lowest: "Muy baja",
  "Sin Prioridad": "Sin prioridad",
};

export const priorityLabel = (value: string | null): string => (value === null ? "-" : (PRIORITY_LABELS[value] ?? value));

export const assigneeLabel = (value: IntakeAssignee | null): string => (value === "agente" ? "Agente" : value === "persona" ? "Persona" : "-");

/** The columns the desktop table sorts by, in its order. Its Fecha and Hora sort by the same instant, so they are one choice. */
export const TICKET_SORTS = [
  { by: "trail", label: "Seguimiento" },
  { by: "numbers", label: "Tickets" },
  { by: "summary", label: "Resumen" },
  { by: "app", label: "App" },
  { by: "type", label: "Tipo" },
  { by: "priority", label: "Prioridad" },
  { by: "difficulty", label: "Dificultad" },
  { by: "storyPoints", label: "Puntos" },
  { by: "assignee", label: "Asignado a" },
  { by: "reporter", label: "Reportado por" },
  { by: "created", label: "Fecha y hora" },
  { by: "closedAt", label: "Cerrado" },
] as const;

export type TicketSortColumn = (typeof TICKET_SORTS)[number]["by"];
export type SortDirection = "asc" | "desc";

export interface TicketSort {
  by: TicketSortColumn | "board";
  direction: SortDirection;
}

/** The order the tickets came in, which is the board's own. */
export const BOARD_ORDER: TicketSort = { by: "board", direction: "asc" };

/** What "Ordenar por" offers for the tickets. */
export const TICKET_SORT_CHOICES = [{ by: "board", label: "Orden del tablero" }, ...TICKET_SORTS] as const;

/**
 * The sort of a list, as the filter sheet's last groups: the tickets' and
 * Métricas' own columns (#1072). `unsorted` is the choice that keeps the
 * list's own order, which has no direction to choose. The direction comes
 * under the columns, so its arrival moves none of them.
 */
export function sortGroups<By extends string>(
  choices: readonly { by: By; label: string }[],
  unsorted: By,
  sort: { by: By; direction: SortDirection },
  onChange: (sort: { by: By; direction: SortDirection }) => void,
): FilterGroup[] {
  const by: FilterGroup = {
    id: "sort",
    label: "Ordenar por",
    kind: "sort",
    value: sort.by,
    choices: choices.map((choice) => ({ value: choice.by, label: choice.label })),
    onChange: (value) => {
      const choice = choices.find((each) => each.by === value);
      if (choice !== undefined) onChange({ ...sort, by: choice.by });
    },
  };
  if (sort.by === unsorted) return [by];
  return [
    by,
    {
      id: "direction",
      label: "Dirección",
      kind: "sort",
      value: sort.direction,
      choices: [
        { value: "asc", label: "Ascendente" },
        { value: "desc", label: "Descendente" },
      ],
      onChange: (value) => onChange({ ...sort, direction: value === "desc" ? "desc" : "asc" }),
    },
  ];
}

/** Numeric, so INT-9 comes before INT-10; one for all, since making a collator is the slow part of a comparison. */
const COLLATOR = new Intl.Collator("es", { numeric: true });

/** What an item sorts by in one column. The direction turns `values` around, never `group`. */
export interface SortKey {
  /** 0 a value the column knows, 1 one outside its order, 2 none. */
  group: 0 | 1 | 2;
  /** Compared in turn; the same kinds for every item of a column. */
  values: readonly (string | number)[];
}

const MISSING: SortKey = { group: 2, values: [] };
export const textKey = (value: string | null): SortKey => (value === null || value.trim() === "" ? MISSING : { group: 0, values: [value] });
export const numberKey = (value: number | null): SortKey => (value === null || !Number.isFinite(value) ? MISSING : { group: 0, values: [value] });
const rankKey = (order: readonly string[], value: string | null): SortKey => {
  if (value === null || value.trim() === "") return MISSING;
  const at = ranked(order, value);
  return { group: at === order.length ? 1 : 0, values: [at] };
};

function sortKey(ticket: IntakeTicketView, by: TicketSortColumn): SortKey {
  switch (by) {
    case "trail": {
      const step = latestStep(ticket.trail);
      return step === null ? MISSING : { group: 0, values: [latestRank(ticket.trail), stepLabel(step)] };
    }
    case "numbers":
      return textKey(ticketNumbers(ticket).map((number) => number.label).join(" "));
    case "priority":
      return rankKey(PRIORITY_ORDER, ticket.priority);
    case "difficulty":
      return rankKey(DIFFICULTY_ORDER, ticket.difficulty);
    case "storyPoints":
      return numberKey(ticket.storyPoints);
    case "assignee":
      return textKey(ticket.assignee === null ? null : assigneeLabel(ticket.assignee));
    case "created":
    case "closedAt":
      return numberKey(instantMs(ticket[by]));
    case "summary":
    case "app":
    case "type":
    case "reporter":
      return textKey(ticket[by]);
  }
}

function compareValues(a: SortKey["values"], b: SortKey["values"]): number {
  for (const [index, left] of a.entries()) {
    const right = b[index];
    const order = typeof left === "number" && typeof right === "number" ? left - right : COLLATOR.compare(String(left), String(right));
    if (order !== 0) return order;
  }
  return 0;
}

/**
 * The items in the order of their keys, as a new array. An item with no value
 * goes last in both directions: a phone's row does not show most columns, so
 * blanks first would look like no sort at all. Equal items keep the order
 * given in both directions, which is why descending turns the comparison
 * around and not the result.
 */
export function sortByKey<Item>(items: readonly Item[], keyOf: (item: Item) => SortKey, direction: SortDirection): Item[] {
  const sign = direction === "asc" ? 1 : -1;
  return items
    .map((item) => ({ item, key: keyOf(item) }))
    .sort((a, b) => a.key.group - b.key.group || sign * compareValues(a.key.values, b.key.values))
    .map(({ item }) => item);
}

/** The tickets in the order chosen on a phone, as a new array. */
export function sortTickets(tickets: readonly IntakeTicketView[], sort: TicketSort): IntakeTicketView[] {
  const { by } = sort;
  if (by === "board") return [...tickets];
  return sortByKey(tickets, (ticket) => sortKey(ticket, by), sort.direction);
}

/** A rate as a whole percent; a rate with nothing under it is a dash, never NaN. */
export const percent = (rate: number | null): string => (rate === null || !Number.isFinite(rate) ? "-" : `${Math.round(rate * 100)}%`);

/** A latency as minutes, hours or days. */
export function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "-";
  const minutes = ms / 60_000;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`;
}

const FIELD_LABELS: Record<string, string> = {
  type: "Tipo",
  app: "App",
  priority: "Prioridad",
  difficulty: "Dificultad",
  storyPoints: "Puntos",
  assigneeKind: "Asignado a",
  assignee: "Responsable",
  summary: "Resumen",
  description: "Descripción",
};

export const fieldLabel = (field: string): string => FIELD_LABELS[field] ?? field;

/** Each overridden field with its rate, most overridden first. */
export function overridesOf(row: IntakeMetricsRow): { field: string; count: number; rate: string }[] {
  return Object.entries(row.overridesByField)
    .map(([field, count]) => ({ field: fieldLabel(field), count, rate: percent(row.overrideRateByField[field] ?? null) }))
    .sort((a, b) => b.count - a.count || a.field.localeCompare(b.field, "es"));
}

const shown = (value: string | number | null): string => (value === null ? "nada" : String(value));

/** One side of a correction as shown: a priority in Spanish, a long text cut, "nada" for none. */
export const overrideValue = (field: string, value: string | number | null): string => {
  if (field === "priority" && typeof value === "string") return priorityLabel(value);
  const text = shown(value);
  return text.length > 140 ? `${text.slice(0, 140)}...` : text;
};

/** The clerk-to-person changes, as "Prioridad: Media a Alta (3)". */
export const changesOf = (row: IntakeMetricsRow): string[] =>
  row.topChanges.map((change) => `${fieldLabel(change.field)}: ${overrideValue(change.field, change.agent)} a ${overrideValue(change.field, change.human)} (${change.count})`);

/** A reporter as recorded: their name when the ledger had it, with the Slack id beside it. */
export const reporterLabel = (row: { key: string; label?: string }): string => (row.label ? `${row.label} (${row.key})` : row.key);

/** The share of a row's reports that were valuable; a dash with none. */
export const valuableRate = (row: IntakeMetricsRow): string => percent(row.reports === 0 ? null : row.valuable / row.reports);

/**
 * What the header says about the clerk's mode: shadow tickets are not real;
 * quiet ones are on the intake board but nobody in Slack was told
 * (felipearos/ralph#443). Empty for live.
 */
export function modeNotice(mode: IntakeView["mode"]): string {
  const note = modeNote(mode);
  return note === null ? "" : ` · ${note}`;
}

/** The same on a line of its own; null for live. */
export function modeNote(mode: IntakeView["mode"]): string | null {
  if (mode === "shadow") return "modo shadow: estos tickets no existen todavía";
  if (mode === "quiet") return "modo quiet: tickets reales en el tablero de intake, sin avisos en Slack";
  return null;
}

/**
 * What part of the numbers is test data (felipearos/ralph#443): a quiet or
 * shadow run records into the same ledger, and the tables count every mode.
 * Null when every report is live.
 */
export function testReports(view: Pick<IntakeMetricsView, "modes">): string | null {
  const { shadow, quiet, live } = view.modes;
  if (shadow + quiet === 0) return null;
  const parts = [...(quiet > 0 ? [`${quiet} en modo quiet`] : []), ...(shadow > 0 ? [`${shadow} en modo shadow`] : [])];
  return `Incluye reportes de prueba: ${parts.join(" y ")}, de ${live + shadow + quiet} en total. Solo los del equipo: bun clerk-metrics.ts --mode live.`;
}

/**
 * What a failed metrics login says, in the page's Spanish: never the
 * server's machine kind (`WrongPassword:`) in front. The rate limit's wait is
 * the button's countdown, so its sentence only says why.
 */
export function loginProblem(error: CommandError): string {
  switch (error.kind) {
    case "WrongPassword":
      return "Contraseña incorrecta. Inténtalo de nuevo.";
    case "RateLimited":
      return "Demasiados intentos. Espera antes de volver a intentarlo.";
    case "Network":
      return "No hubo conexión con el servidor. Inténtalo de nuevo.";
    case "SignedOut":
      return "Tu sesión terminó. Inicia sesión de nuevo e inténtalo otra vez.";
    default:
      // The server's other refusals are an operator's English: the team gets a sentence of its own.
      return "No se pudo iniciar sesión. Inténtalo de nuevo.";
  }
}

/** What a failed logout says; the session's re-read then shows whether it is still open. */
export const LOGOUT_PROBLEM = "No se pudo cerrar la sesión. Inténtalo de nuevo.";

/** How long a rate limit holds, in seconds: the server's `retry-after`, else a minute (its own default). */
export const rateLimitSeconds = (error: CommandError): number => error.retryAfterSeconds ?? 60;

/** The metrics need a password this browser has not given, or none is set: the sidebar item carries a lock. */
export const metricsLocked = (access: IntakeSessionView["access"] | null): boolean => access === "locked" || access === "unconfigured";

/**
 * When the numbers were computed, in Chile time: the hour alone for today,
 * the date too for an older computation, so a stale table never reads as fresh.
 */
export function computedAtLabel(generatedAt: string, nowMs: number): string {
  return chileDate(generatedAt) === chileDate(nowMs) ? chileTime(generatedAt) : chileDateTime(generatedAt);
}

/** The login button while a rate limit holds: `Espera 0:47`. */
export function waitLabel(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `Espera ${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
