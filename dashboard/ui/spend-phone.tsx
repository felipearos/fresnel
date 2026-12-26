/**
 * The Spend section of the Usage page on a phone (#1035): the scope beside the
 * title it changes, the range, the total and the recent figures, a chart that
 * is one tap to the Days tab, and the rest in a closed fold. What it says is
 * decided in `spend-phone-model.ts`; `usage.tsx` holds the scope, the range
 * and the tables, which the chart and both widths share.
 */
import { type ReactNode, useId } from "react";
import { ChevronDown } from "lucide-react";

import type { SpendWindows } from "../contracts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Fold } from "./fold";
import { Loading } from "./loading";
import { TONE_TEXT } from "./shell-parts";
import { cacheShare, type SpendMetric, type SpendOverview, type SpendRange } from "./spend-model";
import { DailyBars, MetricSwitch, metricTitle, PHONE_CHART_HEIGHT, providerAmount, RangeSwitch } from "./spend-panel";
import { phoneSpendFigures, type SpendFigure, tokensSummary } from "./spend-phone-model";
import { compactTokens, pct } from "./usage-format";
import { rangeLabel } from "./usage-limits-model";
import { ProviderMark, providerColor } from "./usage-parts";
import { providerBrand } from "./usagebar-brand";

export type SpendScope = "project" | "all" | "machine";

export interface SpendScopeOption {
  value: SpendScope;
  label: string;
  title?: string;
}

function Heading({ id, children }: { id: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 items-center gap-2">
      <h2 id={id} className="min-w-0 flex-1 text-sm font-medium">
        Spend
      </h2>
      {children}
    </div>
  );
}

function ScopeMenu({ scopes, scope, onScope }: { scopes: readonly SpendScopeOption[]; scope: SpendScope; onScope: (scope: SpendScope) => void }) {
  const chosen = scopes.find((option) => option.value === scope)?.label ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Pulled out by its own padding, so its icon ends at the gutter. */}
        <Button type="button" variant="ghost" className="-mr-3 h-11 shrink-0 gap-1 px-3 text-sm font-normal" aria-label={`Spend scope: ${chosen}`}>
          {chosen}
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuRadioGroup
          aria-label="Spend scope"
          value={scope}
          onValueChange={(next) => {
            const option = scopes.find((entry) => entry.value === next);
            if (option !== undefined) onScope(option.value);
          }}
        >
          {scopes.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className="min-h-11">
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROW = "grid auto-cols-fr grid-flow-col gap-3";

/** Equal columns, the label over its value. */
function FigureRow({ row }: { row: SpendFigure[] }) {
  return (
    <dl className={ROW}>
      {row.map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-base font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Names at the left and figures at the right, under a title: a fold and the sheets of the tables draw it. */
export function DetailList({ title, rows }: { title: string; rows: { key: string; label: ReactNode; value: string }[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-1.5">
      <h4 id={id} className="text-xs font-medium text-muted-foreground">
        {title}
      </h4>
      <dl className="space-y-1.5 text-sm leading-5">
        {rows.map(({ key, label, value }) => (
          <div key={key} className="flex items-start justify-between gap-3">
            <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
            <dd className="text-right text-muted-foreground tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export const textRows = (rows: SpendFigure[]) => rows.map(({ label, value }) => ({ key: label, label, value }));

function Details({ ov, hints, read, note }: { ov: SpendOverview; hints: SpendFigure[]; read: string; note: string }) {
  return (
    <div className="space-y-4 px-4 pt-1 pb-4">
      {ov.providers.length > 0 && (
        <DetailList
          title="Providers"
          rows={ov.providers.map((provider) => ({
            key: provider.provider,
            label: (
              <span className="flex items-center gap-2">
                <ProviderMark provider={provider.provider} />
                {providerBrand(provider.provider).name}
              </span>
            ),
            value: providerAmount(provider, ov),
          }))}
        />
      )}
      <DetailList
        title="Tokens"
        rows={textRows([
          { label: "Processed", value: compactTokens(ov.tokens) },
          { label: "Input from cache", value: pct(cacheShare(ov)) },
          { label: "Uncached input", value: compactTokens(ov.input) },
          { label: "Cache writes", value: compactTokens(ov.cacheWrite) },
          { label: "Output", value: compactTokens(ov.output) },
        ])}
      />
      {hints.length > 0 && <DetailList title="Figures" rows={textRows(hints)} />}
      <div className="space-y-1 text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        <p>{read}</p>
        <p>{note}</p>
      </div>
    </div>
  );
}

export function PhoneSpend({
  project,
  ov,
  windows,
  scopes,
  scope,
  onScope,
  range,
  onRange,
  metric,
  onMetric,
  onDays,
  estimate,
  read,
  note,
  pending,
}: {
  /** Names its fold: every project shares the browser's storage. */
  project: string;
  ov: SpendOverview;
  /** Null for this machine, whose cost view has no trailing windows. */
  windows: SpendWindows | null;
  /** The scopes this server can read; with one there is nothing to choose. */
  scopes: readonly SpendScopeOption[];
  scope: SpendScope;
  onScope: (scope: SpendScope) => void;
  range: SpendRange;
  onRange: (range: SpendRange) => void;
  metric: SpendMetric;
  onMetric: (metric: SpendMetric) => void;
  /** Shows the range's days in the tables below. */
  onDays: () => void;
  /** What the star on the figures means; null when they carry none. */
  estimate: string | null;
  /** What was read for these figures. */
  read: string;
  /** Where the costs come from. */
  note: string;
  /** Said in place of the figures while there are none to draw. */
  pending: ReactNode;
}) {
  const id = useId();
  const { total, row, above, hints } = phoneSpendFigures(ov, windows);
  return (
    <section aria-labelledby={id} data-spend-phone>
      <Heading id={id}>{scopes.length > 1 && <ScopeMenu scopes={scopes} scope={scope} onScope={onScope} />}</Heading>
      {pending ? (
        <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{pending}</div>
      ) : (
        <>
          <div className="space-y-4">
            <RangeSwitch range={range} onRange={onRange} wide />
            <div className="space-y-3">
              <div>
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-2xl font-semibold tracking-tight tabular-nums">{total.value}</span>{" "}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {total.label}
                    {total.average !== null && ` · ${total.average}`}
                  </span>
                </p>
                {estimate !== null && <p className="text-xs text-muted-foreground">{estimate}</p>}
              </div>
              {row.length > 0 && <FigureRow row={row} />}
              {above !== null && <p className={cn("text-xs", TONE_TEXT[above.tone])}>{above.text}</p>}
            </div>
            {ov.providers.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing ran in this range.</p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <h3 className="flex-1 text-xs font-medium text-muted-foreground">{metricTitle(metric)}</h3>
                  <MetricSwitch metric={metric} onMetric={onMetric} />
                </div>
                <div className="relative">
                  <DailyBars days={ov.days} providers={ov.providers.map(({ provider }) => provider)} metric={metric} phone />
                  {/* Over the chart, not around it: a button's content is read as one long name. */}
                  <button
                    type="button"
                    aria-label={`${metricTitle(metric)}: show the days`}
                    onClick={onDays}
                    className="absolute inset-0 cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-foreground/5"
                  />
                </div>
                <ul aria-label="Providers" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {ov.providers.map((provider) => (
                    <li key={provider.provider} className="inline-flex items-center gap-1.5">
                      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: providerColor(provider.provider) }} />
                      {providerBrand(provider.provider).name}
                      {!provider.priced && <span className="text-muted-foreground">no cost</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div data-page-bleed className="mt-4 border-t">
            <Fold memory={`${project}-usage-spend`} title="Tokens and providers" summary={tokensSummary(ov)} level={3} className="[&>h3>button]:px-4">
              <Details ov={ov} hints={hints} read={read} note={note} />
            </Fold>
          </div>
        </>
      )}
    </section>
  );
}

/** The section before the report answers. The scope waits too: which ones exist is in the report. */
export function PhoneSpendLoading() {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <Heading id={id} />
      <Loading label="Loading spend…" className="space-y-4">
        <Skeleton className="h-[50px] w-full" />
        <div className="space-y-3">
          <div className="flex h-8 items-center gap-2">
            <Skeleton className="h-7 w-28" />
            <span className="text-xs text-muted-foreground">{rangeLabel(30)}</span>
          </div>
          <div className={ROW}>
            {["Last 5 hours", "Last 24 hours", "Last 7 days"].map((label) => (
              <div key={label} className="min-w-0">
                <div className="text-xs text-muted-foreground">{label}</div>
                <Skeleton className="mt-1 h-5 w-16" />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex h-8 items-center text-xs font-medium text-muted-foreground">{metricTitle("cost")}</div>
          <Skeleton className="w-full" style={{ height: PHONE_CHART_HEIGHT }} />
        </div>
        <Skeleton className="h-8 w-48" />
      </Loading>
    </section>
  );
}
