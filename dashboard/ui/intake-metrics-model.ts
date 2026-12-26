/**
 * The Métricas tables on a phone (#1072), apart from React: each row as a
 * two-line record, and every column of the desktop's table for its sheet.
 * Spanish throughout, as the page is.
 */
import type {
  IntakeMetricsRow,
  IntakeMetricsView,
  IntakeOverrideValue,
  IntakeParticipationRow,
  IntakePrecisionCorrection,
  IntakePrecisionFieldRow,
  IntakePrecisionView,
  IntakePrecisionWeekRow,
} from "../contracts";
import { CHILE_TIME_LABEL, chileDateTime, chileDayMonth, instantMs } from "./chile-time";
import {
  changesOf,
  duration,
  fieldLabel,
  numberKey,
  overridesOf,
  overrideValue,
  percent,
  reporterLabel,
  sortByKey,
  testReports,
  textKey,
  valuableRate,
  type SortDirection,
  type SortKey,
} from "./intake-model";

export type MetricsListId = "reporter" | "app" | "week" | "participation" | "precision-field" | "precision-week" | "corrections";

export interface MetricsRecord {
  /** Unique within its list, and the same after a refresh. */
  key: string;
  title: string;
  /** The second line. A fact the row does not have is left out, never a dash. */
  facts: string[];
  /** Every column of the desktop's table, in its order; a missing one is a dash. */
  fields: { label: string; value: string | string[] }[];
  /** What it sorts by, by column id. */
  sort: Record<string, SortKey>;
}

/** One column of the desktop's table: its text and its sort key together, so the sheet and the sort cannot drift. The phone suite holds the labels to the desktop's headings. */
interface Column<Row> {
  by: string;
  label: string;
  text: (row: Row) => string | string[];
  /** Null for a column the desktop does not sort by. */
  sort: ((row: Row) => SortKey) | null;
}

interface ListSpec<Row> {
  rows: (view: IntakeMetricsView) => readonly Row[];
  key: (row: Row) => string;
  title: (row: Row) => string;
  /** Null for a fact the row does not have. */
  facts: (row: Row) => (string | null)[];
  columns: readonly Column<Row>[];
}

interface MetricsList {
  records: (view: IntakeMetricsView) => MetricsRecord[];
  sorts: readonly { by: string; label: string }[];
}

/** A list with its row type closed over, so lists of different rows sit in one table. */
function metricsList<Row>({ rows, key, title, facts, columns }: ListSpec<Row>): MetricsList {
  return {
    records: (view) =>
      rows(view).map((row) => ({
        key: key(row),
        title: title(row),
        facts: facts(row).filter((fact) => fact !== null),
        fields: columns.map(({ label, text }) => ({ label, value: text(row) })),
        sort: Object.fromEntries(columns.flatMap(({ by, sort }) => (sort === null ? [] : [[by, sort(row)]]))),
      })),
    sorts: columns.filter(({ sort }) => sort !== null).map(({ by, label }) => ({ by, label })),
  };
}

const textColumn = <Row>(by: string, label: string, valueOf: (row: Row) => string | null): Column<Row> => ({
  by,
  label,
  text: (row) => valueOf(row) ?? "-",
  sort: (row) => textKey(valueOf(row)),
});

const numberColumn = <Row>(
  by: string,
  label: string,
  valueOf: (row: Row) => number | null,
  text: (value: number | null) => string = (value) => String(value ?? "-"),
): Column<Row> => ({ by, label, text: (row) => text(valueOf(row)), sort: (row) => numberKey(valueOf(row)) });

const timeColumn = <Row>(by: string, label: string, valueOf: (row: Row) => string | null): Column<Row> => ({
  by,
  label: `${label} (${CHILE_TIME_LABEL})`,
  text: (row) => chileDateTime(valueOf(row)),
  sort: (row) => numberKey(instantMs(valueOf(row))),
});

const listColumn = <Row>(by: string, label: string, itemsOf: (row: Row) => string[]): Column<Row> => ({
  by,
  label,
  text: (row) => {
    const items = itemsOf(row);
    return items.length === 0 ? "-" : items;
  },
  sort: null,
});

const reportCount = (count: number): string => `${count} ${count === 1 ? "reporte" : "reportes"}`;

/** A formatted value as a fact; the formatters' dash for a missing one is no fact. */
const fact = (text: string, say: (text: string) => string): string | null => (text === "-" ? null : say(text));

const CHANGES_LABEL = "Cambios más comunes (agente a persona)";

const reportList = (first: string, firstOf: (row: IntakeMetricsRow) => string, rows: (view: IntakeMetricsView) => readonly IntakeMetricsRow[]): MetricsList =>
  metricsList<IntakeMetricsRow>({
    rows,
    key: (row) => row.key,
    title: firstOf,
    facts: (row) => [
      reportCount(row.reports),
      fact(valuableRate(row), (rate) => `${rate} valiosos`),
      fact(percent(row.noiseRate), (rate) => `${rate} ruido`),
    ],
    columns: [
      textColumn("key", first, firstOf),
      numberColumn("reports", "Reportes", (row) => row.reports),
      numberColumn("valuable", "Valiosos", (row) => row.valuable),
      numberColumn("noise", "Ruido", (row) => row.noise),
      numberColumn("pending", "Pendientes", (row) => row.pending),
      numberColumn("duplicates", "Ya reportados", (row) => row.duplicates),
      {
        by: "valuableRate",
        label: "% valiosos",
        text: valuableRate,
        sort: (row) => numberKey(row.reports === 0 ? null : row.valuable / row.reports),
      },
      numberColumn("noiseRate", "% ruido", (row) => row.noiseRate, percent),
      numberColumn("confirmed", "Confirmados", (row) => row.confirmed),
      numberColumn("medianConfirmLatencyMs", "Latencia de confirmación (mediana)", (row) => row.medianConfirmLatencyMs, duration),
      numberColumn("overrideRate", "% corregidos", (row) => row.overrideRate, percent),
      listColumn("overrides", "Correcciones por campo", (row) => overridesOf(row).map(({ field, count, rate }) => `${field}: ${count} (${rate})`)),
      listColumn("changes", CHANGES_LABEL, changesOf),
    ],
  });

const changeText = (field: string, agent: IntakeOverrideValue, human: IntakeOverrideValue): string =>
  `${overrideValue(field, agent)} a ${overrideValue(field, human)}`;

const precisionFacts = (confirmed: number, corrected: number, precision: number | null): (string | null)[] =>
  confirmed === 0 ? ["0 confirmados"] : [fact(percent(precision), (rate) => `${rate} sin cambios`), `${corrected} de ${confirmed} corregidos`];

const LISTS: Record<MetricsListId, MetricsList> = {
  reporter: reportList("Reportero", reporterLabel, (view) => view.byReporter),
  app: reportList("App", (row) => row.key, (view) => view.byApp),
  week: reportList("Semana", (row) => row.key, (view) => view.byWeek),
  participation: metricsList<IntakeParticipationRow>({
    rows: (view) => view.participation,
    key: (row) => row.key,
    title: reporterLabel,
    facts: (row) => [reportCount(row.reports), `${row.last7Days} en 7 días`, fact(chileDayMonth(row.lastReportAt), (day) => `último ${day}`)],
    columns: [
      textColumn("key", "Reportero", reporterLabel),
      numberColumn("reports", "Reportes", (row) => row.reports),
      numberColumn("last7Days", "Últimos 7 días", (row) => row.last7Days),
      numberColumn("last30Days", "Últimos 30 días", (row) => row.last30Days),
      numberColumn("activeWeeks", "Semanas activas", (row) => row.activeWeeks),
      timeColumn("lastReportAt", "Último reporte", (row) => row.lastReportAt),
    ],
  }),
  "precision-field": metricsList<IntakePrecisionFieldRow>({
    rows: (view) => view.precision.byField,
    key: (row) => row.field,
    title: (row) => fieldLabel(row.field),
    facts: (row) => precisionFacts(row.confirmed, row.corrected, row.precision),
    columns: [
      textColumn("field", "Campo", (row) => fieldLabel(row.field)),
      numberColumn("confirmed", "Confirmados", (row) => row.confirmed),
      numberColumn("corrected", "Corregidos", (row) => row.corrected),
      numberColumn("precision", "% sin cambios", (row) => row.precision, percent),
      listColumn("changes", CHANGES_LABEL, (row) => row.topChanges.map(({ agent, human, count }) => `${changeText(row.field, agent, human)} (${count})`)),
    ],
  }),
  "precision-week": metricsList<IntakePrecisionWeekRow>({
    rows: (view) => view.precision.byWeek,
    key: (row) => row.week,
    title: (row) => row.week,
    facts: (row) => precisionFacts(row.confirmed, row.confirmed - row.exact, row.precision),
    columns: [
      textColumn("week", "Semana", (row) => row.week),
      numberColumn("confirmed", "Confirmados", (row) => row.confirmed),
      numberColumn("exact", "Sin cambios", (row) => row.exact),
      numberColumn("precision", "% sin cambios", (row) => row.precision, percent),
      listColumn("fields", "Campos corregidos", (row) =>
        Object.entries(row.correctedByField)
          .sort((a, b) => b[1] - a[1])
          .map(([field, count]) => `${fieldLabel(field)}: ${count}`),
      ),
    ],
  }),
  corrections: metricsList<IntakePrecisionCorrection>({
    rows: (view) => view.precision.corrections,
    // One ticket is corrected in several fields, so its key alone is not unique.
    key: (row) => [row.report, row.key, row.field, row.at].join(" "),
    title: (row) => `${row.key} · ${fieldLabel(row.field)}`,
    facts: (row) => [changeText(row.field, row.agent, row.human), row.by, fact(chileDayMonth(row.at), (day) => day)],
    columns: [
      textColumn("key", "Ticket", (row) => row.key),
      textColumn("field", "Campo", (row) => fieldLabel(row.field)),
      textColumn("agent", "Agente", (row) => overrideValue(row.field, row.agent)),
      textColumn("human", "Persona", (row) => overrideValue(row.field, row.human)),
      textColumn("by", "Quién", (row) => row.by),
      timeColumn("at", "Cuándo", (row) => row.at),
    ],
  }),
};

/** The rows of one table as a phone shows them, in the view's own order. */
export const metricsRecords = (list: MetricsListId, view: IntakeMetricsView): MetricsRecord[] => LISTS[list].records(view);

/** What a table with no row says. */
export const METRICS_EMPTY: Record<MetricsListId, string> = {
  reporter: "Sin reportes registrados.",
  app: "Sin reportes registrados.",
  week: "Sin reportes registrados.",
  participation: "Nadie ha reportado todavía.",
  "precision-field": "Sin tickets confirmados.",
  "precision-week": "Sin tickets confirmados.",
  corrections: "Nadie ha corregido al agente todavía.",
};

/** Precisión's own sentence, over its three tabs. */
export const precisionSentence = (view: IntakePrecisionView): string =>
  view.confirmed === 0
    ? "Todavía no hay tickets confirmados con una propuesta del agente para comparar."
    : `${view.exact} de ${view.confirmed} tickets confirmados quedaron tal como los propuso el agente (${percent(view.precision)}). Cada cambio de una persona al confirmar cuenta como una corrección.`;

/** The columns the desktop table sorts by, in its order. */
export const metricsSorts = (list: MetricsListId): readonly { by: string; label: string }[] => LISTS[list].sorts;

export interface MetricsSort {
  /** A column id of the list, or "given". */
  by: string;
  direction: SortDirection;
}

/** The order the rows came in, which is the server's own. */
export const METRICS_ORDER: MetricsSort = { by: "given", direction: "asc" };

/** What "Ordenar por" offers for a list. */
export const metricsSortChoices = (list: MetricsListId): { by: string; label: string }[] => [{ by: METRICS_ORDER.by, label: "Orden inicial" }, ...metricsSorts(list)];

/**
 * The records in the order chosen, as a new array. A column they do not have
 * is missing in every one, so "given", or a sort left over from another list,
 * keeps their order.
 */
export const sortRecords = (records: readonly MetricsRecord[], sort: MetricsSort): MetricsRecord[] =>
  sortByKey(records, (record) => record.sort[sort.by] ?? textKey(null), sort.direction);

/** The order a list is in, in the words of its sheet: "Reportes, descendente". */
export function sortLabel(list: MetricsListId, sort: MetricsSort): string {
  const { by, label } = metricsSortChoices(list).find((choice) => choice.by === sort.by) ?? metricsSortChoices(list)[0]!;
  return by === METRICS_ORDER.by ? label : `${label}, ${sort.direction === "asc" ? "ascendente" : "descendente"}`;
}

/** What the numbers leave out or mix in: a title and a second line short enough for a phone, and the desktop's sentences; null when nothing. */
export function metricsNotes(view: Pick<IntakeMetricsView, "modes" | "skippedLines">): { title: string; summary: string | undefined; lines: string[] } | null {
  const titles: string[] = [];
  const lines: string[] = [];
  const tests = testReports(view);
  if (tests !== null) {
    titles.push(`Incluye ${reportCount(view.modes.quiet + view.modes.shadow)} de prueba`);
    lines.push(tests);
  }
  const skipped = view.skippedLines;
  if (skipped > 0) {
    titles.push(skipped === 1 ? "1 línea omitida" : `${skipped} líneas omitidas`);
    lines.push(`Se omitieron ${skipped} líneas ilegibles del registro.`);
  }
  const [title, summary] = titles;
  return title === undefined ? null : { title, summary, lines };
}
