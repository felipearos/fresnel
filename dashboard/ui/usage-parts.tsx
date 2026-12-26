/**
 * Small pieces the Usage page's sections share: the provider logo, the
 * figure tile, the segmented switch every range and scope picker on the page
 * is drawn with, and what the Limits card shares with the phone's section
 * (#1034): a window's bar, the tones' looks and the loops' own reading.
 */
import { CircleAlert, CircleCheck, TriangleAlert, type LucideIcon } from "lucide-react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { Tip } from "./tip";
import { useTimeFormat } from "./use-reads";
import { ago } from "./usage-format";
import type { LimitRow, LimitWindow, Tone } from "./usage-limits-model";
import { providerBrand } from "./usagebar-brand";

/** A provider's colour, or the muted foreground for one with no brand colour. */
export const providerColor = (provider: string): string => providerBrand(provider).color ?? "var(--muted-foreground)";

/** A provider's logo in its brand colour; a dot of that colour when there is no logo. */
export function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const brand = providerBrand(provider);
  const color = providerColor(provider);
  if (brand.logo === null) {
    return (
      <span aria-hidden className={cn("inline-grid size-4 shrink-0 place-items-center", className)}>
        <span className="size-2 rounded-full" style={{ backgroundColor: color }} />
      </span>
    );
  }
  const mask = `url("${brand.logo}") center / contain no-repeat`;
  return (
    <span
      aria-hidden
      className={cn("inline-block size-4 shrink-0", className)}
      style={{ backgroundColor: color, mask, WebkitMask: mask }}
    />
  );
}

const ITEM =
  "h-auto px-2.5 py-1 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-muted data-[state=on]:text-foreground";

/** One choice of several, as the page's other toggles are drawn. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  wide = false,
}: {
  label: string;
  options: readonly { value: T; label: string; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  /** The full width in equal parts, 44px high, for a phone. */
  wide?: boolean;
}) {
  return (
    <ToggleGroup
      type="single"
      size="sm"
      className={cn("inline-flex border p-0.5", wide && "flex w-full")}
      aria-label={label}
      value={value}
      // Radix reports "" when the active item is clicked again: the choice stays.
      onValueChange={(next) => {
        const option = options.find((entry) => entry.value === next);
        if (option !== undefined) onChange(option.value);
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value} className={cn(ITEM, wide && "h-11 min-w-0 flex-1 px-0 text-sm")} {...(option.title === undefined ? {} : { title: option.title })}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** One figure with its label, and a hint under it when there is one. */
export function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-lg border px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tracking-tight break-words tabular-nums md:truncate">{value}</div>
      {hint && <div className="mt-0.5 text-xs break-words text-muted-foreground md:truncate">{hint}</div>}
    </div>
  );
}

const TONE_FILL: Record<Tone, string> = {
  good: "bg-status-good",
  warn: "bg-status-warn",
  bad: "bg-status-bad",
  neutral: "bg-muted-foreground/50",
};

export const TONE_ICON: Record<Tone, LucideIcon | null> = {
  good: CircleCheck,
  warn: TriangleAlert,
  bad: CircleAlert,
  neutral: null,
};

const WINDOW_NAME: Record<string, string> = { five_hour: "5-hour", seven_day: "7-day" };

/** One window's bar, with a tick where an even pace would be by now. `tip` explains the tick on hover, which a finger has not. */
export function LimitBar({ window, tip = false }: { window: LimitWindow; tip?: boolean }) {
  const tick =
    window.expectedPercent === null ? null : (
      <div
        className="absolute -top-0.5 h-2.5 w-0.5 rounded-full bg-foreground/80"
        style={{ left: `calc(${window.expectedPercent}% - 1px)` }}
      />
    );
  return (
    <div
      // No reading is no value: only a window with a figure is a meter.
      {...(window.percent === null
        ? { "aria-hidden": true }
        : {
            role: "meter",
            "aria-label": `${window.label} usage`,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": window.percent,
            "aria-valuetext":
              window.expectedPercent === null
                ? `${window.percent}%`
                : `${window.percent}%, ${Math.round(window.expectedPercent)}% expected by now`,
          })}
      className="relative h-1.5 rounded-full bg-muted"
    >
      {window.percent !== null && (
        <div className={cn("h-full rounded-full", TONE_FILL[window.tone])} style={{ width: `${window.percent}%` }} />
      )}
      {tick !== null && (tip ? <Tip content={`At an even pace it would be at ${Math.round(window.expectedPercent ?? 0)}% by now`}>{tick}</Tip> : tick)}
    </div>
  );
}

/** Which loop reported the harness's own reading, and when. `exact` writes the times out, where nothing hovers. */
export function HarnessReading({
  source,
  nowMs,
  exact = false,
}: {
  source: Extract<LimitRow["source"], { kind: "harness" }>;
  nowMs: number;
  exact?: boolean;
}) {
  const tf = useTimeFormat();
  const when = (iso: string): string => (exact ? `${ago(iso, nowMs)} (${tf.stamp(iso)})` : ago(iso, nowMs));
  return (
    <>
      <Tip content={exact ? undefined : tf.stamp(source.at)}>
        <span>Reported {when(source.at)}</span>
      </Tip>{" "}
      by <span className="font-mono">{source.loop}</span>
      {source.project !== null && (
        <>
          {" "}
          in <span className="font-mono">{source.project}</span>
        </>
      )}
      {source.limitingWindow !== null && WINDOW_NAME[source.limitingWindow] && <> · the {WINDOW_NAME[source.limitingWindow]} window binds</>}
      {source.windowsAt !== null && source.windowsAt !== source.at && <> · figures from {when(source.windowsAt)}</>}
    </>
  );
}
