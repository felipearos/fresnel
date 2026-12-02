import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import data from "../../../docs/images/data.json";

/**
 * The factory's own records (`docs/images/data.json`, the source of the
 * README's cards), drawn as page-native charts.
 */

const format = new Intl.NumberFormat("en-US");
const percent = (part: number, whole: number) => Math.round((part / whole) * 100);

const [workStart, workEnd] = data.hours.workday as [number, number];
const inHours = data.hours.merged.slice(workStart, workEnd).reduce((sum, value) => sum + value, 0);

/** The headline figures, each derived from the same file. */
const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const HEADLINES = {
  since: longDate.format(new Date(data.since)),
  asOf: longDate.format(new Date(data.asOf)),
  totalRounded: format.format(Math.floor(data.total / 50) * 50),
  qodoPrs: String(data.qodo.prsReviewed),
  total: format.format(data.total),
  codebases: String(data.projects.length),
  outsideHours: `${100 - percent(inHours, data.total)}%`,
  findingsFixed: `${percent(data.qodo.fixed, data.qodo.findings)}%`,
};

/** Marks its element `data-in` once it scrolls into view, which lets the bars grow in. */
function useInView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      node.dataset.in = "";
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          node.dataset.in = "";
          observer.disconnect();
        }
      },
      { threshold: 0.2 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return ref;
}

function Panel({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useInView<HTMLDivElement>();
  return (
    <Card ref={ref} data-reveal className={cn("flex flex-col p-6 sm:p-7", className)}>
      {children}
    </Card>
  );
}

function Headline({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div>
      <div className="text-[13px] text-muted-foreground">{label}</div>
      <div className="mt-2 text-[40px] leading-none font-semibold tracking-[-0.03em] sm:text-[48px]">{value}</div>
      {note && <div className="mt-2 text-[13px] text-muted-foreground">{note}</div>}
    </div>
  );
}

function MonthlyChart() {
  const months = [...data.months, { ...data.current, partial: true }] as Array<{
    label: string;
    merged: number;
    projected?: number;
    partial?: boolean;
  }>;
  const top = Math.max(...months.map((month) => month.projected ?? month.merged));
  return (
    <div
      role="img"
      aria-label={
        "Tickets merged by month: " +
        data.months.map((month) => `${month.label} ${month.merged}`).join(", ") +
        `, ${data.current.label} ${data.current.merged} so far, ${data.current.projected} projected`
      }
      className="flex h-56 items-stretch gap-3 sm:h-64 sm:gap-5"
    >
      {months.map(({ label, merged, projected, partial }, index) => (
        <div key={label} className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex-1">
            {projected !== undefined && (
              <div
                className="bar bar-ghost absolute inset-x-0 bottom-0 rounded-t-md border border-b-0 border-dashed border-primary/50 bg-primary/[0.06]"
                style={{ height: `${(projected / top) * 100}%`, "--bar-i": index } as CSSProperties}
              >
                <span className="absolute inset-x-0 -top-6 text-center font-mono text-[12px] text-muted-foreground">
                  ~{projected}
                </span>
              </div>
            )}
            <div
              className={cn(
                "bar absolute inset-x-0 bottom-0 rounded-t-md",
                partial ? "bg-primary" : "bg-[linear-gradient(180deg,var(--primary),oklch(0.567_0.159_275.2/0.45))]",
              )}
              style={{ height: `max(3px, ${(merged / top) * 100}%)`, "--bar-i": index } as CSSProperties}
            >
              {projected === undefined && (
                <span className="absolute inset-x-0 -top-6 text-center font-mono text-[12px] text-card-foreground">
                  {merged}
                </span>
              )}
            </div>
          </div>
          <div className="mt-3 border-t border-border pt-2 text-center text-[13px] text-muted-foreground">
            {label}
            {partial && <span className="hidden sm:inline"> · {merged} so far</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** One shade per project; a project past the list reuses them in turn. */
const PROJECT_SHADES = ["bg-primary", "bg-primary/55", "bg-primary/25"];
const shade = (index: number) => PROJECT_SHADES[index % PROJECT_SHADES.length];

function ProjectSplit() {
  return (
    <div>
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {data.projects.map(({ name, merged }, index) => (
          <span key={name} className={shade(index)} style={{ flexGrow: merged }} />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
        {data.projects.map(({ name, merged }, index) => (
          <li key={name} className="flex items-center gap-2">
            <span className={cn("size-2 rounded-full", shade(index))} />
            <span className="text-card-foreground">{format.format(merged)}</span> {name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CoderBars() {
  const top = data.coders[0]!.merged;
  return (
    <ul className="mt-6 flex flex-col gap-2.5">
      {data.coders.map(({ name, merged }, index) => (
        <li key={name} className="grid grid-cols-[3.25rem_1fr_2.25rem] items-center gap-3 font-mono text-[12px]">
          <span className="text-card-foreground">{name}</span>
          <span className="h-2 overflow-hidden rounded-full bg-secondary">
            <span
              className="hbar block h-full rounded-full bg-primary"
              style={{ width: `${(merged / top) * 100}%`, "--bar-i": index } as CSSProperties}
            />
          </span>
          <span className="text-right text-muted-foreground">{merged}</span>
        </li>
      ))}
    </ul>
  );
}

function ReviewBreakdown() {
  const { qodo } = data;
  const shown = qodo.categories.slice(0, 4);
  const top = shown[0]!.count;
  return (
    <>
      <div className="mt-6 h-2 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
        <span
          className="hbar block h-full rounded-full bg-ok"
          style={{ width: `${(qodo.fixed / qodo.findings) * 100}%` }}
        />
      </div>
      <ul className="mt-6 flex flex-col gap-2.5">
        {shown.map(({ name, count }, index) => (
          <li key={name} className="grid grid-cols-[1fr_5rem_2rem] items-center gap-3 text-[13px]">
            <span className="text-muted-foreground">{name}</span>
            <span className="h-1.5 overflow-hidden rounded-full bg-secondary">
              <span
                className="hbar block h-full rounded-full bg-muted-foreground/70"
                style={{ width: `max(3px, ${(count / top) * 100}%)`, "--bar-i": index } as CSSProperties}
              />
            </span>
            <span className="text-right font-mono text-[12px] text-card-foreground">{count}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function HoursChart() {
  const { merged } = data.hours;
  const top = Math.max(...merged);
  return (
    <div className="mt-6">
      <div
        role="img"
        aria-label={`Tickets merged by hour of day, ${data.hours.timezone}. The busiest hour is ${merged.indexOf(top)}:00.`}
        className="flex h-24 items-end gap-[3px]"
      >
        {merged.map((value, hour) => {
          const working = hour >= workStart && hour < workEnd;
          return (
            <span
              key={hour}
              className={cn("bar flex-1 rounded-t-[2px]", working ? "bg-muted-foreground/35" : "bg-primary")}
              style={{ height: `${(value / top) * 100}%`, "--bar-i": hour / 3 } as CSSProperties}
            />
          );
        })}
      </div>
      <div className="mt-2 flex justify-between border-t border-border pt-2 font-mono text-[11px] text-muted-foreground">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>23</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-primary" /> Outside the workday
        </span>
        <span className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-muted-foreground/35" /> {String(workStart).padStart(2, "0")}:00 to{" "}
          {workEnd}:00
        </span>
      </div>
    </div>
  );
}

export function NumbersGrid() {
  const { qodo, current } = data;
  return (
    <div className="mt-14 grid gap-4 lg:grid-cols-3">
      <Panel className="lg:col-span-3">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.6fr)] lg:gap-14">
          <div className="flex flex-col justify-between gap-8">
            <Headline
              label="Tickets merged by agents"
              value={HEADLINES.total}
              note={`Since ${HEADLINES.since}, each ticket counted on its first merge.`}
            />
            <ProjectSplit />
          </div>
          <div className="pt-6">
            <MonthlyChart />
            <p className="mt-4 text-[13px] text-muted-foreground">
              {current.label} is {current.merged} so far. The dashed bar projects {current.projection}.
            </p>
          </div>
        </div>
      </Panel>

      <Panel>
        <Headline
          label="Review findings fixed"
          value={HEADLINES.findingsFixed}
          note={`${qodo.fixed} of ${qodo.findings} Qodo findings across ${qodo.prsReviewed} reviewed PRs, ${qodo.window}.`}
        />
        <ReviewBreakdown />
      </Panel>

      <Panel>
        <Headline
          label="Merged outside working hours"
          value={HEADLINES.outsideHours}
          note={`By hour of day, ${data.hours.timezone}. ${data.hours.weekendShare}% landed on a weekend.`}
        />
        <HoursChart />
      </Panel>

      <Panel>
        <Headline
          label="Coders with merged tickets"
          value={String(data.coders.length)}
          note="Tickets merged per coding agent, each claimed under a lease."
        />
        <CoderBars />
      </Panel>
    </div>
  );
}
