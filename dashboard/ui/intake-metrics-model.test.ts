import { describe, expect, it } from "vitest";

import type { IntakeMetricsRow, IntakeMetricsView, IntakeParticipationRow, IntakePrecisionCorrection, IntakePrecisionFieldRow, IntakePrecisionWeekRow } from "../contracts";
import { METRICS_ORDER, metricsNotes, metricsRecords, metricsSortChoices, metricsSorts, precisionSentence, sortLabel, sortRecords, type MetricsListId } from "./intake-metrics-model";

const LISTS: readonly MetricsListId[] = ["reporter", "app", "week", "participation", "precision-field", "precision-week", "corrections"];

const row = (over: Partial<IntakeMetricsRow> = {}): IntakeMetricsRow => ({
  key: "U1",
  reports: 34,
  valuable: 17,
  noise: 10,
  pending: 5,
  duplicates: 2,
  noiseRate: 0.294,
  confirmed: 25,
  overrideRate: 0.2,
  overridesByField: { priority: 1, type: 3 },
  overrideRateByField: { priority: 0.04, type: 0.12 },
  topChanges: [{ field: "priority", agent: "Medium", human: "High", count: 3 }],
  medianConfirmLatencyMs: 90 * 60_000,
  ...over,
});

const EMPTY_ROW: Partial<IntakeMetricsRow> = {
  reports: 0,
  valuable: 0,
  noise: 0,
  noiseRate: null,
  confirmed: 0,
  overrideRate: null,
  overridesByField: {},
  overrideRateByField: {},
  topChanges: [],
  medianConfirmLatencyMs: null,
};

const person = (over: Partial<IntakeParticipationRow> = {}): IntakeParticipationRow => ({
  key: "U1",
  label: "Ana",
  reports: 34,
  last7Days: 4,
  last30Days: 12,
  lastReportAt: "2026-12-24T15:00:00.000Z",
  activeWeeks: 6,
  ...over,
});

const field = (over: Partial<IntakePrecisionFieldRow> = {}): IntakePrecisionFieldRow => ({
  field: "type",
  confirmed: 65,
  corrected: 16,
  precision: 49 / 65,
  topChanges: [
    { agent: "Bug", human: "Mejora", count: 9 },
    { agent: null, human: "Bug", count: 1 },
  ],
  ...over,
});

const week = (over: Partial<IntakePrecisionWeekRow> = {}): IntakePrecisionWeekRow => ({
  week: "2026-W52",
  confirmed: 8,
  exact: 6,
  precision: 0.75,
  correctedByField: { priority: 1, type: 2 },
  ...over,
});

const correction = (over: Partial<IntakePrecisionCorrection> = {}): IntakePrecisionCorrection => ({
  key: "INT-145",
  report: "1766.1",
  at: "2026-12-24T15:00:00.000Z",
  by: "Ana",
  field: "type",
  agent: "Bug",
  human: "Mejora",
  ...over,
});

type Rows = Partial<Pick<IntakeMetricsView, "byReporter" | "byApp" | "byWeek" | "participation">> & Partial<Pick<IntakeMetricsView["precision"], "corrections">> & {
  fields?: IntakePrecisionFieldRow[];
  weeks?: IntakePrecisionWeekRow[];
};

const view = ({ corrections = [], fields = [], weeks = [], ...rows }: Rows = {}): IntakeMetricsView => ({
  v: 1,
  available: true,
  reason: null,
  loop: "clara",
  generatedAt: "2026-12-25T12:00:00.000Z",
  skippedLines: 0,
  modes: { shadow: 0, quiet: 0, live: 1 },
  byReporter: [],
  byApp: [],
  byWeek: [],
  participation: [],
  precision: { confirmed: 0, exact: 0, precision: null, byField: fields, byWeek: weeks, corrections },
  ...rows,
});

const FULL = view({
  byReporter: [row({ label: "Ana" })],
  byApp: [row({ key: "pwa" })],
  byWeek: [row({ key: "2026-W52" })],
  participation: [person()],
  fields: [field()],
  weeks: [week()],
  corrections: [correction()],
});

const only = (list: MetricsListId, from: IntakeMetricsView) => {
  const [record, ...rest] = metricsRecords(list, from);
  if (record === undefined || rest.length > 0) throw new Error(`expected one record in ${list}`);
  return record;
};

/** The fields as [label, value] pairs. */
const pairs = (list: MetricsListId, from: IntakeMetricsView) => only(list, from).fields.map(({ label, value }) => [label, value]);

/** The places in the given order of the sorted records, both ways. */
const sorted = (list: MetricsListId, by: string, from: IntakeMetricsView): { asc: string; desc: string } => {
  const records = metricsRecords(list, from);
  const places = (direction: "asc" | "desc") => sortRecords(records, { by, direction }).map((record) => records.indexOf(record)).join(" ");
  return { asc: places("asc"), desc: places("desc") };
};

describe("a record of the reports", () => {
  it("says who or what, and how its reports went", () => {
    expect(LISTS.slice(0, 3).map((list) => only(list, FULL).title)).toEqual(["Ana (U1)", "pwa", "2026-W52"]);
    for (const list of LISTS.slice(0, 3)) expect(only(list, FULL).facts, list).toEqual(["34 reportes", "50% valiosos", "29% ruido"]);
    expect(only("app", view({ byApp: [row({ reports: 1, valuable: 1, noiseRate: 0 })] })).facts).toEqual(["1 reporte", "100% valiosos", "0% ruido"]);
  });

  it("holds every column of the desktop's table", () => {
    expect(pairs("reporter", FULL)).toEqual([
      ["Reportero", "Ana (U1)"],
      ["Reportes", "34"],
      ["Valiosos", "17"],
      ["Ruido", "10"],
      ["Pendientes", "5"],
      ["Ya reportados", "2"],
      ["% valiosos", "50%"],
      ["% ruido", "29%"],
      ["Confirmados", "25"],
      ["Latencia de confirmación (mediana)", "1.5 h"],
      ["% corregidos", "20%"],
      ["Correcciones por campo", ["Tipo: 3 (12%)", "Prioridad: 1 (4%)"]],
      ["Cambios más comunes (agente a persona)", ["Prioridad: Media a Alta (3)"]],
    ]);
    expect(pairs("app", FULL)[0]).toEqual(["App", "pwa"]);
    expect(pairs("week", FULL)[0]).toEqual(["Semana", "2026-W52"]);
  });

  it("leaves a rate with nothing under it out of the facts, and shows it as a dash in the fields", () => {
    const from = view({ byApp: [row({ key: "pwa", ...EMPTY_ROW })] });
    expect(only("app", from).facts).toEqual(["0 reportes"]);
    const dashes = pairs("app", from).filter(([, value]) => value === "-").map(([label]) => label);
    expect(dashes).toEqual([
      "% valiosos",
      "% ruido",
      "Latencia de confirmación (mediana)",
      "% corregidos",
      "Correcciones por campo",
      "Cambios más comunes (agente a persona)",
    ]);
  });
});

describe("a record of the participation", () => {
  it("says how much and when last", () => {
    expect(only("participation", FULL)).toMatchObject({ key: "U1", title: "Ana (U1)", facts: ["34 reportes", "4 en 7 días", "último 24-12"] });
    expect(pairs("participation", FULL)).toEqual([
      ["Reportero", "Ana (U1)"],
      ["Reportes", "34"],
      ["Últimos 7 días", "4"],
      ["Últimos 30 días", "12"],
      ["Semanas activas", "6"],
      ["Último reporte (Hora de Chile)", "24-12-2026 12:00"],
    ]);
  });

  it("leaves out a last report nothing recorded", () => {
    const from = view({ participation: [person({ reports: 1, last7Days: 0, lastReportAt: null })] });
    expect(only("participation", from).facts).toEqual(["1 reporte", "0 en 7 días"]);
    expect(pairs("participation", from).at(-1)).toEqual(["Último reporte (Hora de Chile)", "-"]);
  });
});

describe("a record of the precision", () => {
  it("says how often a field was left as proposed", () => {
    expect(only("precision-field", FULL)).toMatchObject({ key: "type", title: "Tipo", facts: ["75% sin cambios", "16 de 65 corregidos"] });
    expect(pairs("precision-field", FULL)).toEqual([
      ["Campo", "Tipo"],
      ["Confirmados", "65"],
      ["Corregidos", "16"],
      ["% sin cambios", "75%"],
      ["Cambios más comunes (agente a persona)", ["Bug a Mejora (9)", "nada a Bug (1)"]],
    ]);
  });

  it("says how often a week's tickets were", () => {
    expect(only("precision-week", FULL)).toMatchObject({ key: "2026-W52", title: "2026-W52", facts: ["75% sin cambios", "2 de 8 corregidos"] });
    expect(pairs("precision-week", FULL)).toEqual([
      ["Semana", "2026-W52"],
      ["Confirmados", "8"],
      ["Sin cambios", "6"],
      ["% sin cambios", "75%"],
      ["Campos corregidos", ["Tipo: 2", "Prioridad: 1"]],
    ]);
  });

  it("says only that nothing was confirmed when nothing was", () => {
    const from = view({
      fields: [field({ confirmed: 0, corrected: 0, precision: null, topChanges: [] })],
      weeks: [week({ confirmed: 0, exact: 0, precision: null, correctedByField: {} })],
    });
    for (const list of ["precision-field", "precision-week"] as const) {
      expect(only(list, from).facts, list).toEqual(["0 confirmados"]);
      expect(pairs(list, from).slice(-2).map(([, value]) => value), list).toEqual(["-", "-"]);
    }
  });
});

describe("a record of a correction", () => {
  it("says what changed, who changed it and when", () => {
    expect(only("corrections", FULL)).toMatchObject({ title: "INT-145 · Tipo", facts: ["Bug a Mejora", "Ana", "24-12"] });
    expect(pairs("corrections", FULL)).toEqual([
      ["Ticket", "INT-145"],
      ["Campo", "Tipo"],
      ["Agente", "Bug"],
      ["Persona", "Mejora"],
      ["Quién", "Ana"],
      ["Cuándo (Hora de Chile)", "24-12-2026 12:00"],
    ]);
  });

  it("leaves out a person nothing names, and reads a priority in Spanish", () => {
    const from = view({ corrections: [correction({ by: null, field: "priority", agent: null, human: "High" })] });
    expect(only("corrections", from).facts).toEqual(["nada a Alta", "24-12"]);
    expect(pairs("corrections", from)[4]).toEqual(["Quién", "-"]);
  });

  it("has a key of its own for each field of one ticket", () => {
    const from = view({ corrections: [correction(), correction({ field: "app" }), correction({ key: "INT-146", report: "1766.2" })] });
    const keys = metricsRecords("corrections", from).map((record) => record.key);
    expect(new Set(keys).size).toBe(3);
    expect(metricsRecords("corrections", from).map((record) => record.key)).toEqual(keys);
  });
});

describe("the sort of the metrics", () => {
  it("offers the columns the desktop sorts by, under the same labels and in the same order", () => {
    for (const list of LISTS) {
      const offered = metricsSorts(list).map((sort) => sort.label);
      const labels = only(list, FULL).fields.map((each) => each.label);
      expect(labels.filter((label) => offered.includes(label)), list).toEqual(offered);
      expect(Object.keys(only(list, FULL).sort), list).toEqual(metricsSorts(list).map((sort) => sort.by));
      expect(metricsSortChoices(list), list).toEqual([{ by: "given", label: "Orden inicial" }, ...metricsSorts(list)]);
    }
    const left = LISTS.map((list) => only(list, FULL).fields.length - metricsSorts(list).length);
    expect(left).toEqual([2, 2, 2, 0, 1, 1, 0]);
  });

  it("keeps the order given for its own choice and for a column these records do not have", () => {
    const from = view({ byApp: [row({ key: "pwa" }), row({ key: "app" })] });
    expect(sorted("app", METRICS_ORDER.by, from)).toEqual({ asc: "0 1", desc: "0 1" });
    expect(sorted("app", "lastReportAt", from)).toEqual({ asc: "0 1", desc: "0 1" });
  });

  it("sorts counts as numbers, and equal ones in the order given both ways", () => {
    const from = view({ byApp: [9, 34, 9, 100].map((reports, index) => row({ key: `app-${index}`, reports })) });
    expect(sorted("app", "reports", from)).toEqual({ asc: "0 2 1 3", desc: "3 1 0 2" });
  });

  it("puts a rate with nothing under it last in both directions", () => {
    const from = view({
      byApp: [row(EMPTY_ROW), row({ valuable: 34, noiseRate: 0.9 }), row({ valuable: 0, noiseRate: 0 })],
      fields: [field({ confirmed: 0, precision: null }), field({ precision: 0.9 }), field({ precision: 0 })],
    });
    for (const by of ["valuableRate", "noiseRate"]) expect(sorted("app", by, from), by).toEqual({ asc: "2 1 0", desc: "1 2 0" });
    expect(sorted("precision-field", "precision", from)).toEqual({ asc: "2 1 0", desc: "1 2 0" });
  });

  it("sorts dates by instant, a missing one last", () => {
    // Place 2 is 14:30 UTC, before place 1, though its text reads later.
    const times = [null, "2026-12-24T15:00:00.000Z", "2026-12-24T16:30:00.000+02:00", "2027-01-02T09:00:00.000Z"];
    const from = view({ participation: times.map((lastReportAt) => person({ lastReportAt })) });
    expect(sorted("participation", "lastReportAt", from)).toEqual({ asc: "2 1 3 0", desc: "3 1 2 0" });
  });

  it("sorts text by what is shown, a missing person last", () => {
    const from = view({ corrections: [correction({ key: "INT-10", by: null }), correction({ key: "INT-9", by: "Zoe" }), correction({ key: "INT-11" })] });
    expect(sorted("corrections", "key", from)).toEqual({ asc: "1 0 2", desc: "2 0 1" });
    expect(sorted("corrections", "by", from)).toEqual({ asc: "2 1 0", desc: "1 2 0" });
  });
});

describe("the words over a list", () => {
  it("say its order, and the one given for a column it does not have", () => {
    expect(sortLabel("app", METRICS_ORDER)).toBe("Orden inicial");
    expect(sortLabel("app", { by: "reports", direction: "desc" })).toBe("Reportes, descendente");
    expect(sortLabel("app", { by: "reports", direction: "asc" })).toBe("Reportes, ascendente");
    expect(sortLabel("app", { by: "lastReportAt", direction: "desc" })).toBe("Orden inicial");
  });

  it("say how many tickets stayed as proposed, or that none can be compared yet", () => {
    const { precision } = view();
    expect(precisionSentence(precision)).toBe("Todavía no hay tickets confirmados con una propuesta del agente para comparar.");
    expect(precisionSentence({ ...precision, confirmed: 8, exact: 6, precision: 0.75 })).toBe(
      "6 de 8 tickets confirmados quedaron tal como los propuso el agente (75%). Cada cambio de una persona al confirmar cuenta como una corrección.",
    );
  });
});

describe("the notes on the metrics", () => {
  const live = { shadow: 0, quiet: 0, live: 7 };

  it("are none when every report is live and every line was read", () => {
    expect(metricsNotes({ modes: live, skippedLines: 0 })).toBeNull();
  });

  it("count the test reports of both modes", () => {
    const notes = metricsNotes({ modes: { shadow: 5, quiet: 15, live: 7 }, skippedLines: 0 });
    expect(notes?.title).toBe("Incluye 20 reportes de prueba");
    expect(notes?.lines).toEqual([expect.stringContaining("15 en modo quiet y 5 en modo shadow, de 27 en total")]);
    expect(metricsNotes({ modes: { ...live, quiet: 1 }, skippedLines: 0 })?.title).toBe("Incluye 1 reporte de prueba");
  });

  it("count the lines skipped", () => {
    expect(metricsNotes({ modes: live, skippedLines: 3 })).toEqual({ title: "3 líneas omitidas", summary: undefined, lines: ["Se omitieron 3 líneas ilegibles del registro."] });
    expect(metricsNotes({ modes: live, skippedLines: 1 })?.title).toBe("1 línea omitida");
  });

  it("give each a line of its own", () => {
    const notes = metricsNotes({ modes: { ...live, quiet: 20 }, skippedLines: 3 });
    expect(notes).toMatchObject({ title: "Incluye 20 reportes de prueba", summary: "3 líneas omitidas" });
    expect(notes?.lines).toHaveLength(2);
  });
});
