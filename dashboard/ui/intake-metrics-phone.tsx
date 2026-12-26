/**
 * The Métricas section of the intake page on a phone (#1072): a table's row is
 * a record with its key numbers, and a tap opens every column of it. The
 * tables of `intake.tsx` are the wider screen's; what a record says is in
 * `intake-metrics-model.ts`.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpDown } from "lucide-react";

import { Tabs, TabsContent } from "@/components/ui/tabs";

import type { IntakeMetricsView } from "../contracts";
import { DetailFields, DetailSheet, type DetailSheetTexts } from "./detail-sheet";
import { FilterSheet } from "./filter-sheet";
import { Fold } from "./fold";
import {
  METRICS_EMPTY,
  METRICS_ORDER,
  metricsNotes,
  metricsRecords,
  metricsSortChoices,
  precisionSentence,
  sortLabel,
  sortRecords,
  type MetricsListId,
  type MetricsRecord,
  type MetricsSort,
} from "./intake-metrics-model";
import { MetricsTabList, PrecisionTabList } from "./intake-metrics-tabs";
import { sortGroups } from "./intake-model";
import { FIRST_ROWS, LIST_TEXTS, PlaceholderRows, SHEET_TEXTS } from "./intake-phone";
import { RecordList, RecordRow } from "./record-row";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The history's names for the two sheets of this section: the page follows them. */
export const METRICS_ROW_SHEET = "intake-metrics";
export const METRICS_SORT_SHEET = "intake-metrics-sort";

const ROW_TEXTS: DetailSheetTexts = {
  ...SHEET_TEXTS,
  gone: "Esta fila ya no está en la lista. Abajo está como se vio por última vez.",
  missing: "Esta fila ya no está en la lista.",
};

type MetricsTab = "reporter" | "app" | "week" | "participation" | "precision";
type PrecisionTab = "field" | "week" | "corrections";

/** Where the reader is in Métricas. */
export interface MetricsPlace {
  tab: MetricsTab;
  precision: PrecisionTab;
  /** Each table has columns of its own, so each keeps an order of its own. */
  sorts: Partial<Record<MetricsListId, MetricsSort>>;
}

const PRECISION_LISTS: Record<PrecisionTab, MetricsListId> = { field: "precision-field", week: "precision-week", corrections: "corrections" };

/** One sheet serves every list, so a row's name there says which one it is in. */
const recordName = (list: MetricsListId, key: string): string => `${list}:${key}`;

function findRecord(name: string, view: IntakeMetricsView): MetricsRecord | null {
  const at = name.indexOf(":");
  const list = name.slice(0, at);
  // The name comes out of the browser's history, which an older version of the page may have written.
  if (!Object.hasOwn(METRICS_EMPTY, list)) return null;
  return metricsRecords(list as MetricsListId, view).find(({ key }) => key === name.slice(at + 1)) ?? null;
}

/** The tabs that show the list a sheet's record is in; null for a name of no list. */
function tabsOf(name: string): Partial<MetricsPlace> | null {
  const list = name.slice(0, name.indexOf(":"));
  if (list === "reporter" || list === "app" || list === "week" || list === "participation") return { tab: list };
  const precision = (Object.keys(PRECISION_LISTS) as PrecisionTab[]).find((tab) => PRECISION_LISTS[tab] === list);
  return precision === undefined ? null : { tab: "precision", precision };
}

/**
 * Held over the phone's lists and the wider screen's tables, so turning the
 * phone keeps the tab. A sheet the browser's history opens brings its own
 * list with it: closed, it leaves the reader on the row it was about.
 */
export function useMetricsPlace(sheet: DetailSheetControl): [MetricsPlace, (next: Partial<MetricsPlace>) => void] {
  const [place, setPlace] = useState<MetricsPlace>({ tab: "reporter", precision: "field", sorts: {} });
  const { isOpen, record } = sheet;
  useEffect(() => {
    const tabs = isOpen && record !== null ? tabsOf(record) : null;
    if (tabs !== null) setPlace((current) => ({ ...current, ...tabs }));
  }, [isOpen, record]);
  return [place, (next) => setPlace((current) => ({ ...current, ...next }))];
}

/** One table's records, under the line that says their order. */
function MetricsList({
  list,
  view,
  sort,
  onSort,
  onChanged,
  sheet,
}: {
  list: MetricsListId;
  view: IntakeMetricsView | null;
  sort: MetricsSort;
  onSort: (sort: MetricsSort) => void;
  /** After a sort sheet in which something was picked is gone. */
  onChanged: () => void;
  sheet: DetailSheetControl;
}) {
  const picked = useRef(false);
  const records = view === null ? [] : sortRecords(metricsRecords(list, view), sort);
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground">{sortLabel(list, sort)}</p>
        <FilterSheet
          id={METRICS_SORT_SHEET}
          icon={ArrowUpDown}
          className="shrink-0"
          count={records.length}
          groups={sortGroups(metricsSortChoices(list), METRICS_ORDER.by, sort, (next) => {
            picked.current = true;
            onSort(next);
          })}
          onClosed={() => {
            if (picked.current) onChanged();
            picked.current = false;
          }}
          texts={{ ...SHEET_TEXTS, filter: "Ordenar", title: "Ordenar", show: () => "Listo", none: view === null ? SHEET_TEXTS.loading : METRICS_EMPTY[list] }}
        />
      </div>
      {view === null ? (
        <PlaceholderRows />
      ) : records.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{METRICS_EMPTY[list]}</p>
      ) : (
        <div data-page-bleed className="mt-2 border-y">
          <RecordList
            // A list opened to its end folds again in another order.
            key={`${sort.by} ${sort.direction}`}
            groups={[{ items: records }]}
            itemKey={({ key }) => key}
            first={FIRST_ROWS}
            texts={LIST_TEXTS}
            render={({ key, title, facts }) => (
              // A correction's change can be long, and who and when come after it.
              <RecordRow className="px-4" title={title} strong facts={facts} firstGives={list === "corrections"} {...sheet.row(recordName(list, key))} />
            )}
          />
        </div>
      )}
    </div>
  );
}

/** `view` is null while the numbers are read: the tabs can be used, and placeholder rows hold the list. */
export function IntakeMetricsPhone({
  project,
  view,
  place: { tab, precision, sorts },
  onPlace,
  sheet,
  toTop,
}: {
  project: string;
  view: IntakeMetricsView | null;
  place: MetricsPlace;
  onPlace: (next: Partial<MetricsPlace>) => void;
  sheet: DetailSheetControl;
  toTop: () => void;
}) {
  const notes = view === null ? null : metricsNotes(view);
  const listOf = (list: MetricsListId) => (
    <MetricsList
      key={list}
      list={list}
      view={view}
      sort={sorts[list] ?? METRICS_ORDER}
      onSort={(sort) => onPlace({ sorts: { ...sorts, [list]: sort } })}
      onChanged={toTop}
      sheet={sheet}
    />
  );
  return (
    <>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          onPlace({ tab: value as MetricsTab });
          toTop();
        }}
        className="min-w-0"
      >
        <MetricsTabList chosen={tab} />
        <TabsContent value={tab} className="min-w-0">
          {tab !== "precision" ? (
            listOf(tab)
          ) : (
            <Tabs
              value={precision}
              onValueChange={(value) => {
                onPlace({ precision: value as PrecisionTab });
                toTop();
              }}
              className="min-w-0"
            >
              {view !== null && <p className="text-xs leading-5 text-muted-foreground">{precisionSentence(view.precision)}</p>}
              <PrecisionTabList chosen={precision} corrections={view === null ? null : view.precision.corrections.length} />
              <TabsContent value={precision} className="min-w-0">
                {listOf(PRECISION_LISTS[precision])}
              </TabsContent>
            </Tabs>
          )}
        </TabsContent>
      </Tabs>
      {notes !== null && (
        <div data-page-bleed>
          <Fold memory={`${project}-intake-metrics-notes`} title={notes.title} summary={notes.summary} level={3} className="[&>h3>button]:px-4">
            <div className="space-y-2 px-4 pb-3 text-xs leading-5 text-muted-foreground">
              {notes.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </Fold>
        </div>
      )}
    </>
  );
}

/** Every column of one row. */
export function IntakeMetricsSheet({ sheet, view }: { sheet: DetailSheetControl; view: IntakeMetricsView | null }) {
  return (
    <DetailSheet sheet={sheet} texts={ROW_TEXTS} find={(name) => (view === null ? undefined : findRecord(name, view))}>
      {({ title, fields }) => ({
        title,
        body: (
          <DetailFields
            fields={fields.map(({ label, value }) => ({
              label,
              value: Array.isArray(value) ? (
                <ul className="space-y-1">
                  {value.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : (
                value
              ),
            }))}
          />
        ),
      })}
    </DetailSheet>
  );
}
