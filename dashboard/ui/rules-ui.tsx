/**
 * The pieces the header sheets (Verifier, Sentinel, Reviewer, Difficulty routing)
 * share, so they cannot drift: the kill switch strip, the mode cards, the
 * sensitivity presets, a number field that marks its own problem, the result
 * banner a save leaves at the top, a sheet that asks before it drops unsaved
 * edits, and the shape a sheet draws while its rules are read. Every word that is
 * judged lives in a `*-model.ts`, which is tested; this file only draws.
 */
import { useState, type ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, ExternalLink, Info, Power, RotateCcw, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import type { KillSwitchCopy, SaveNotice, Sensitivity } from "./rules-save-model";
import { SENSITIVITIES, SENSITIVITY_LABELS } from "./rules-save-model";
import { Loading } from "./loading";
import { DisabledTip } from "./tip";

/* ------------------------------------------------------------ result banner */

/**
 * What a save (or a switch) did, at the top of the sheet where it cannot be
 * missed: green for a commit, amber for a PR the rules wait on, red for a
 * refusal. A PR always carries its link.
 */
export function SaveBanner({ notice, children }: { notice: SaveNotice; children?: ReactNode }) {
  const bad = notice.tone === "bad";
  // A PR is amber whatever its tone: the rules wait on its merge, unlike a commit.
  const warn = !bad && (notice.tone === "warn" || notice.url !== undefined);
  const Icon = bad ? CircleAlert : warn ? TriangleAlert : CircleCheck;
  return (
    <Alert
      variant={bad ? "destructive" : "default"}
      className={cn(
        "bg-transparent",
        !bad && !warn && "border-status-good/50 [&>svg]:text-status-good",
        warn && "border-status-warn/50 [&>svg]:text-status-warn",
      )}
      role="status"
    >
      <Icon />
      <AlertTitle className={cn(!bad && !warn && "text-status-good", warn && "text-status-warn")}>{notice.text}</AlertTitle>
      {(notice.url || children) && (
        <AlertDescription>
          {notice.url && (
            <a className="inline-flex items-center gap-1 underline" href={notice.url} target="_blank" rel="noreferrer">
              Open the PR
              <ExternalLink className="size-3" />
            </a>
          )}
          {children}
        </AlertDescription>
      )}
    </Alert>
  );
}

/* --------------------------------------------------------------- kill switch */

/**
 * The agent's On/Off, apart from the rules: a status, one verb, and where the
 * change lands. It saves at once (a commit or a PR), through the rules' own POST
 * with the base branch's rules and only `enabled` changed, so it sits in its own
 * strip rather than among the fields that wait for Save, and a verb button is
 * harder to hit by accident than a segmented toggle.
 */
export function KillSwitch({
  on,
  copy,
  detail,
  busy,
  disabled,
  why,
  onSwitch,
}: {
  on: boolean;
  copy: KillSwitchCopy;
  /** Beside the status, e.g. the mode it runs in. */
  detail?: string;
  busy: boolean;
  disabled: boolean;
  /** Why the switch is disabled, on hover. */
  why?: string;
  onSwitch: (enabled: boolean) => void;
}) {
  return (
    <section className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-muted/60 px-3 py-2">
        <span className={cn("size-2 shrink-0 rounded-full", on ? "bg-status-good" : "bg-status-warn")} aria-hidden />
        <span className="text-sm font-medium">{copy.status}</span>
        {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
        <span className="ml-auto">
          <DisabledTip why={why} disabled={disabled || busy}>
            <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => onSwitch(!on)}>
              <Power className="size-3.5" />
              {busy ? "Switching…" : copy.action}
            </Button>
          </DisabledTip>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{copy.applies}</p>
    </section>
  );
}

/* ---------------------------------------------------------------- mode cards */

export interface ModeOption {
  value: string;
  label: string;
  hint: string;
  /** The mode that changes production or files work: drawn in the destructive tone. */
  danger?: boolean;
}

/**
 * Every mode at once, each with what it does, so the choice is a comparison,
 * not a guess; the one that can act on production is drawn red.
 */
export function ModeCards({
  id,
  label,
  value,
  options,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly ModeOption[];
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <section className="space-y-1.5">
      <Label id={id}>{label}</Label>
      <div role="radiogroup" aria-labelledby={id} className="grid gap-2">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(option.value)}
              className={cn(
                "flex items-start gap-2.5 border p-2.5 text-left transition-colors hover:bg-muted/40",
                selected && "border-primary bg-primary/5",
                selected && option.danger && "border-destructive bg-destructive/5",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 size-3.5 shrink-0 rounded-full border",
                  selected && (option.danger ? "border-4 border-destructive" : "border-4 border-primary"),
                )}
                aria-hidden
              />
              <span className="space-y-0.5">
                <span className={cn("block text-sm font-medium", option.danger && "text-destructive")}>{option.label}</span>
                <span className="block text-xs text-muted-foreground">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
      {error && <p className="text-xs text-status-bad">{error}</p>}
    </section>
  );
}

/* ------------------------------------------------------------- sensitivity */

/**
 * Relaxed / Balanced / Strict over the thresholds, with the numbers the
 * chosen one sets spelled out. A hand-set bar shows as Custom, which is not a
 * button: it is what the Advanced fields made.
 */
export function SensitivityControl({
  id,
  value,
  summary,
  onPick,
}: {
  id: string;
  value: Sensitivity | "custom";
  summary: string;
  onPick: (preset: Sensitivity) => void;
}) {
  return (
    <section className="space-y-1.5">
      <Label htmlFor={id}>Sensitivity</Label>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          id={id}
          type="single"
          size="sm"
          className="inline-flex border p-0.5"
          aria-label="Sensitivity"
          value={value === "custom" ? "" : value}
          // Radix reports "" when the active item is clicked again: nothing changes then.
          onValueChange={(next) => {
            if ((SENSITIVITIES as readonly string[]).includes(next)) onPick(next as Sensitivity);
          }}
        >
          {SENSITIVITIES.map((preset) => (
            <ToggleGroupItem
              key={preset}
              value={preset}
              className="h-auto px-2.5 py-1 text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-primary/10 data-[state=on]:text-foreground"
            >
              {SENSITIVITY_LABELS[preset]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {value === "custom" && <span className="text-xs text-muted-foreground">Custom</span>}
      </div>
      <p className="text-xs text-muted-foreground">{summary}</p>
    </section>
  );
}

/* --------------------------------------------------------------- number field */

/**
 * A number input with its unit beside it, its default named, and its own
 * problem under it in place of the hint.
 */
export function UnitField({
  id,
  label,
  unit,
  hint,
  value,
  fallback,
  error,
  placeholder,
  wide,
  onChange,
}: {
  id: string;
  label: string;
  unit?: string;
  hint: string;
  value: string;
  /** The harness's default, named under the field. */
  fallback?: string;
  error?: string;
  placeholder?: string;
  wide?: boolean;
  onChange: (value: string) => void;
}) {
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className={cn("flex items-stretch", wide ? "max-w-60" : "max-w-40")}>
        <Input
          id={id}
          inputMode="decimal"
          className={cn("font-mono", unit && "border-r-0")}
          value={value}
          placeholder={placeholder}
          aria-invalid={error !== undefined}
          aria-describedby={hintId}
          onChange={(event) => onChange(event.target.value)}
        />
        {unit && (
          <span className="inline-flex items-center border bg-muted px-2 text-xs whitespace-nowrap text-muted-foreground">
            {unit}
          </span>
        )}
      </div>
      <p id={hintId} className={cn("text-xs", error ? "text-status-bad" : "text-muted-foreground")}>
        {error ?? (fallback === undefined ? hint : `${hint} Default ${fallback}.`)}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------- guarded sheet */

/**
 * A sheet that asks before closing over unsaved edits. Closing unmounts the
 * form, so without this an Esc or a click outside threw the draft away
 * silently. `dirty` is how many fields differ; 0 closes at once.
 */
export function GuardedSheet({
  open,
  onOpenChange,
  dirty,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dirty: number;
  children: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next && dirty > 0) setAsking(true);
          else onOpenChange(next);
        }}
      >
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-2xl">{children}</SheetContent>
      </Sheet>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent showCloseButton={false} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              Discard {dirty} unsaved {dirty === 1 ? "change" : "changes"}?
            </DialogTitle>
            <DialogDescription>Closing the sheet drops them. Nothing has been saved.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(false)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setAsking(false);
                onOpenChange(false);
              }}
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The footer's state: how many fields are unsaved, or that there are none. */
export function DirtyNote({ dirty }: { dirty: number }) {
  if (dirty === 0) return <span className="ml-auto text-xs text-muted-foreground">No unsaved changes.</span>;
  return (
    <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-status-warn">
      <span className="size-1.5 rounded-full bg-status-warn" aria-hidden />
      {dirty} unsaved
    </span>
  );
}

/** Under the Save button when it is greyed by problems: says why, so a disabled button is never a mystery. */
export function FixNote({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="text-xs text-status-bad">
      {count} {count === 1 ? "field" : "fields"} to fix
    </span>
  );
}

/* ------------------------------------------------------------------ loading */

/**
 * A Verifier or Sentinel sheet while its rules are read: everything that does
 * not depend on them (the strip's frame, the Rules divider, the sheet's own
 * fields from `children`, Advanced, the footer's Reset) drawn at once and
 * disabled, with a placeholder only where the read writes: On or Off and its
 * verb, where a save lands, and whether Save commits or proposes. A sheet
 * whose agent turns out not connected swaps it for the connect panel.
 */
export function RulesLoading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Loading label={label}>
      {/* Disabled as a whole: nothing here is the rules yet, so nothing may be picked. */}
      <fieldset disabled className="pointer-events-none min-w-0 space-y-6">
        <section className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-muted/60 px-3 py-2">
            <Skeleton className="size-2 shrink-0 rounded-full" />
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="ml-auto h-8 w-28" />
          </div>
          <Skeleton className="h-3 w-3/4" />
        </section>

        <div className="border-t pt-4 text-xs font-medium text-muted-foreground">Rules · saved with the button below</div>

        {children}

        <Button variant="ghost" size="sm" className="-ml-2">
          Advanced
          <ChevronDown />
        </Button>

        <div className="flex gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <div className="flex-1 space-y-1.5 pt-0.5">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>

        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
          <Skeleton className="h-8 w-24" />
          <Button size="sm" variant="ghost">
            <RotateCcw />
            Reset
          </Button>
        </div>
      </fieldset>
    </Loading>
  );
}

/** {@link SensitivityControl} before the thresholds are read: the presets, none picked, and no numbers yet. */
export function SensitivityLoading() {
  return (
    <section className="space-y-1.5">
      <Label>Sensitivity</Label>
      <div className="flex">
        <div className="inline-flex border p-0.5">
          {SENSITIVITIES.map((preset) => (
            <span key={preset} className="px-2.5 py-1 text-sm font-medium text-muted-foreground">
              {SENSITIVITY_LABELS[preset]}
            </span>
          ))}
        </div>
      </div>
      <Skeleton className="h-3 w-2/3" />
    </section>
  );
}

/** {@link UnitField} before its value is read: its label, unit and hint, and a placeholder in the box. */
export function UnitFieldLoading({ label, unit, hint, fallback, wide }: { label: string; unit?: string; hint: string; fallback?: string; wide?: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className={cn("flex items-stretch", wide ? "max-w-60" : "max-w-40")}>
        <div className={cn("flex h-9 flex-1 items-center border px-3", unit && "border-r-0")}>
          <Skeleton className="h-3.5 w-8" />
        </div>
        {unit && (
          <span className="inline-flex items-center border bg-muted px-2 text-xs whitespace-nowrap text-muted-foreground">{unit}</span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{fallback === undefined ? hint : `${hint} Default ${fallback}.`}</p>
    </div>
  );
}
