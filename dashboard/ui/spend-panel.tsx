import { useState } from "react";
import { Info } from "lucide-react";

import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { niceCeil, SPEND_RANGES, type SpendDay, type SpendMetric, type SpendOverview, type SpendProvider, type SpendRange } from "./spend-model";
import { cacheShare } from "./spend-phone-model";
import type { SpendKpi } from "./usage-limits-model";
import { ProviderMark, providerColor, Segmented } from "./usage-parts";
import { TONE_TEXT } from "./shell-parts";
import { compactTokens, pct, usd } from "./usage-format";
import { calendarDay } from "./time-format";
import { Tip, TipCard } from "./tip";
import { providerBrand } from "./usagebar-brand";

/*
 * The Spend card: UsageBar's cost dashboard laid out in this page's own
 * cards — a range switch, the range's figures, daily bars by cost or tokens
 * with each provider's total, and the token split. The breakdown by model
 * and by day sits in the page's tabbed breakdown card, on the same range.
 */

const CHART_HEIGHT = 168;
export const PHONE_CHART_HEIGHT = 120;
const MAX_MODELS = 12;
const MAX_DAYS = 12;

/** `Nov 4`, read as a calendar date so no time zone moves it. */
const dayText = calendarDay;

const heading = "text-xs font-medium text-muted-foreground";

/** What a provider cost in the range and its share of it, or its tokens when it reports no cost. */
export function providerAmount(provider: SpendProvider, ov: SpendOverview): string {
  if (!provider.priced) return `${compactTokens(provider.tokens)} tokens, unpriced`;
  return `${usd(provider.costUsd)}${ov.costUsd > 0 && ov.providers.length > 1 ? ` · ${pct(provider.costUsd / ov.costUsd)}` : ""}`;
}

export const metricTitle = (metric: SpendMetric): string => (metric === "cost" ? "Daily cost" : "Daily tokens");

/** `phone` draws it lower and without tips, and dates only its two ends, which then have the room to be whole. */
export function DailyBars({ days, providers, metric, phone = false }: { days: SpendDay[]; providers: string[]; metric: SpendMetric; phone?: boolean }) {
  const height = phone ? PHONE_CHART_HEIGHT : CHART_HEIGHT;
  const valuesOf = (day: SpendDay) => (metric === "cost" ? day.cost : day.tokens);
  const peak = Math.max(0, ...days.map((day) => valuesOf(day).reduce((sum, value) => sum + value, 0)));
  const top = niceCeil(peak);
  const tick = (value: number) => (metric === "cost" ? usd(value) : compactTokens(value, { exact: true }));
  const labelled = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  // The range's daily average, so a spike reads against it.
  const average = days.length > 1 ? days.reduce((sum, day) => sum + valuesOf(day).reduce((a, b) => a + b, 0), 0) / days.length : 0;
  return (
    <div className="flex gap-2">
      <div
        className="flex min-w-12 flex-col justify-between text-right text-[10px] text-muted-foreground tabular-nums"
        style={{ height }}
      >
        <span>{tick(top)}</span>
        <span>{tick(top / 2)}</span>
        <span>{tick(0)}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative flex items-end gap-px border-b" style={{ height }}>
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed" />
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed" />
          {average > 0 && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-muted-foreground/70"
              style={{ bottom: `${(average / top) * 100}%` }}
            >
              <span className={cn("absolute -top-4 left-1 rounded-sm px-1 text-[10px] text-muted-foreground tabular-nums", phone ? "bg-background/90" : "bg-card/90")}>avg {tick(average)}/day</span>
            </div>
          )}
          {days.map((day) => {
            const values = valuesOf(day);
            const total = values.reduce((sum, value) => sum + value, 0);
            const bar = (
              <div key={day.date} className="relative flex h-full min-w-0 flex-1 flex-col-reverse hover:bg-muted/60">
                {providers.map((provider, index) => {
                  const value = values[index] ?? 0;
                  if (value <= 0) return null;
                  return (
                    <div
                      key={provider}
                      className="w-full"
                      style={{ height: `${(value / top) * 100}%`, backgroundColor: providerColor(provider) }}
                    />
                  );
                })}
              </div>
            );
            if (phone) return bar;
            return (
              <Tip
                key={day.date}
                card
                content={
                  <TipCard
                    eyebrow={dayText(day.date)}
                    title={tick(total)}
                    rows={providers.flatMap((provider, index) =>
                      (values[index] ?? 0) > 0 ? [[providerBrand(provider).name, tick(values[index] ?? 0)] as const] : [],
                    )}
                    className="w-56"
                  />
                }
              >
                {bar}
              </Tip>
            );
          })}
        </div>
        {phone ? (
          <div data-chart-dates className="mt-1 flex justify-between text-[10px] whitespace-nowrap text-muted-foreground">
            {[...new Set([days[0], days.at(-1)])].map((day) => day !== undefined && <span key={day.date}>{dayText(day.date)}</span>)}
          </div>
        ) : (
          <div className="mt-1 flex text-[10px] text-muted-foreground">
            {days.map((day, index) => (
              <span
                key={day.date}
                className={cn("min-w-0 flex-1 whitespace-nowrap", index === days.length - 1 && days.length > 1 ? "text-right" : index > 0 && "text-center")}
              >
                {labelled.has(index) ? dayText(day.date) : ""}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const RANGE_OPTIONS = SPEND_RANGES.map((option) => ({
  value: String(option.days) as `${SpendRange}`,
  label: option.days === 1 ? "Today" : `${option.days} days`,
}));

/** `wide` fills a phone's width with four equal parts a thumb can hit. */
export function RangeSwitch({ range, onRange, wide = false }: { range: SpendRange; onRange: (range: SpendRange) => void; wide?: boolean }) {
  return (
    <Segmented
      label="Spend range"
      options={RANGE_OPTIONS}
      value={String(range) as `${SpendRange}`}
      onChange={(value) => onRange(Number(value) as SpendRange)}
      wide={wide}
    />
  );
}

export function MetricSwitch({ metric, onMetric }: { metric: SpendMetric; onMetric: (metric: SpendMetric) => void }) {
  return (
    <Segmented
      label="Chart metric"
      options={[
        { value: "cost", label: "Cost" },
        { value: "tokens", label: "Tokens" },
      ]}
      value={metric}
      onChange={onMetric}
    />
  );
}

/** The range's figures in one bordered strip, the first one the headline. */
function KpiStrip({ kpis }: { kpis: SpendKpi[] }) {
  return (
    <dl
      className={cn(
        "grid overflow-hidden rounded-lg border",
        kpis.length === 1 ? "grid-cols-1" : "grid-cols-2",
        kpis.length === 4 && "md:grid-cols-[1.4fr_1fr_1fr_1fr]",
        kpis.length === 3 && "md:grid-cols-[1.4fr_1fr_1fr]",
      )}
    >
      {kpis.map((kpi, index) => (
        <div
          key={`${index}:${kpi.label}`}
          className={cn(
            "min-w-0 px-4 py-3",
            index % 2 === 1 && "border-l",
            index >= 2 && "border-t md:border-t-0",
            index >= 1 && "md:border-l",
          )}
        >
          <dt className="text-xs text-muted-foreground">{kpi.label}</dt>
          <dd className={cn("mt-0.5 font-semibold tracking-tight break-words tabular-nums md:truncate", index === 0 ? "text-2xl" : "text-xl")}>{kpi.value}</dd>
          {kpi.hint !== null && <dd className={cn("mt-0.5 text-xs break-words md:truncate", TONE_TEXT[kpi.hintTone])}>{kpi.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

/**
 * The Spend card for one scope's overview (this project's, every project's,
 * or the machine's): the range switch, the figures strip, daily bars by cost
 * or tokens with each provider's total in the legend, and the token split.
 * The range is the page's, so the breakdown tables below follow it.
 */
export function SpendPanel({
  ov,
  kpis,
  range,
  onRange,
  scopeLabel,
  note,
}: {
  ov: SpendOverview;
  kpis: SpendKpi[];
  range: SpendRange;
  onRange: (range: SpendRange) => void;
  scopeLabel: string;
  /** Where the figures come from, behind the info tip. */
  note: string;
}) {
  const [metric, setMetric] = useState<SpendMetric>("cost");
  const providers = ov.providers.map((provider) => provider.provider);

  return (
    <Card className="gap-5 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="flex items-center gap-1.5 text-sm">
          Spend
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="text-muted-foreground hover:text-foreground" aria-label="Where these figures come from">
                <Info className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-72">{note}</TooltipContent>
          </Tooltip>
        </CardTitle>
        <CardDescription>{scopeLabel}</CardDescription>
        <CardAction>
          <RangeSwitch range={range} onRange={onRange} />
        </CardAction>
      </CardHeader>

      <CardContent className="space-y-5 px-5">
        <KpiStrip kpis={kpis} />

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h3 className={cn(heading, "flex-1")}>{metricTitle(metric)}</h3>
            {ov.providers.map((provider) => (
              <span key={provider.provider} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full" style={{ backgroundColor: providerColor(provider.provider) }} />
                {providerBrand(provider.provider).name}
                <span className="tabular-nums text-foreground">{providerAmount(provider, ov)}</span>
              </span>
            ))}
            <MetricSwitch metric={metric} onMetric={setMetric} />
          </div>
          {ov.providers.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing ran in this range.</p>
          ) : (
            <DailyBars days={ov.days} providers={providers} metric={metric} />
          )}
        </div>

        <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t pt-4 text-xs text-muted-foreground">
          <div className="flex gap-1">
            <dt className="order-2">tokens processed</dt>
            <dd className="font-medium text-foreground tabular-nums">{compactTokens(ov.tokens)}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="order-2">input from cache</dt>
            <dd className="font-medium text-foreground tabular-nums">{pct(cacheShare(ov))}</dd>
          </div>
          <Tip content={`${compactTokens(ov.cacheWrite)} cache writes`}>
            <div className="flex gap-1">
              <dt className="order-2">uncached input</dt>
              <dd className="font-medium text-foreground tabular-nums">{compactTokens(ov.input)}</dd>
            </div>
          </Tip>
          <div className="flex gap-1">
            <dt className="order-2">output</dt>
            <dd className="font-medium text-foreground tabular-nums">{compactTokens(ov.output)}</dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

/** The range's cost by model, for the breakdown card's Models tab. */
export function ModelBreakdown({ ov }: { ov: SpendOverview }) {
  if (ov.models.length === 0) return <p className="text-sm text-muted-foreground">Nothing ran in this range.</p>;
  const top = Math.max(0, ...ov.models.map((model) => model.costUsd ?? 0));
  return (
    <div className="space-y-2">
      <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5 max-md:pl-4">Model</TableHead>
              <TableHead>Cost</TableHead>
              <TableHead className="text-right">Share</TableHead>
              <TableHead className="pr-5 max-md:pr-4 text-right">Tokens</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ov.models.slice(0, MAX_MODELS).map((model) => (
              <TableRow key={`${model.provider}:${model.model}`}>
                <TableCell className="pl-5 max-md:pl-4">
                  <span className="flex items-center gap-2">
                    <ProviderMark provider={model.provider} className="size-3.5" />
                    <span className="font-mono text-xs">{model.model}</span>
                  </span>
                </TableCell>
                <TableCell>
                  {model.costUsd === null ? (
                    <Tip content="No cost was reported for this model">
                      <span className="text-xs text-muted-foreground">not reported</span>
                    </Tip>
                  ) : (
                    <ShareBar value={model.costUsd} top={top} color={providerColor(model.provider)} />
                  )}
                </TableCell>
                <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                  {model.costUsd === null ? "—" : pct(ov.costUsd > 0 ? model.costUsd / ov.costUsd : 0)}
                </TableCell>
                <TableCell className="pr-5 max-md:pr-4 text-right text-xs tabular-nums">{compactTokens(model.tokens)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {ov.models.length > MAX_MODELS && <p className="text-xs text-muted-foreground">+{ov.models.length - MAX_MODELS} more models</p>}
    </div>
  );
}

/** The range's active days, newest first, for the breakdown card's Days tab. */
export function DayBreakdown({ ov }: { ov: SpendOverview }) {
  if (ov.activeDays.length === 0) return <p className="text-sm text-muted-foreground">Nothing ran in this range.</p>;
  return (
    <div className="space-y-2">
      <div className="-mx-5 overflow-x-auto border-t max-md:-mx-4">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5 max-md:pl-4">Day</TableHead>
              {ov.providers.map((provider) => (
                <TableHead key={provider.provider} className="text-right">
                  {providerBrand(provider.provider).name}
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="pr-5 max-md:pr-4 text-right">Tokens</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ov.activeDays.slice(0, MAX_DAYS).map((day) => (
              <TableRow key={day.date}>
                <TableCell className="pl-5 max-md:pl-4">{dayText(day.date)}</TableCell>
                {ov.providers.map((provider, index) => (
                  <TableCell key={provider.provider} className="text-right text-xs text-muted-foreground tabular-nums">
                    {provider.priced ? usd(day.cost[index] ?? 0) : `${compactTokens(day.tokens[index] ?? 0)} tok`}
                  </TableCell>
                ))}
                <TableCell className="text-right font-medium tabular-nums">{usd(day.totalCost)}</TableCell>
                <TableCell className="pr-5 max-md:pr-4 text-right text-xs tabular-nums">{compactTokens(day.totalTokens)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {ov.activeDays.length > MAX_DAYS && <p className="text-xs text-muted-foreground">+{ov.activeDays.length - MAX_DAYS} earlier active days</p>}
    </div>
  );
}

/** A figure with a bar scaled to the column's largest, so a column ranks at a glance. */
export function ShareBar({ value, top, color }: { value: number; top: number; color?: string }) {
  return (
    <span className="flex items-center gap-3">
      <span className="min-w-16 font-medium tabular-nums">{usd(value)}</span>
      <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full"
          style={{ width: `${top > 0 ? Math.max(0, Math.min(1, value / top)) * 100 : 0}%`, backgroundColor: color ?? "var(--muted-foreground)" }}
        />
      </span>
    </span>
  );
}
