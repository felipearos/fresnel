/**
 * A setting on a phone (#1040): one row with its value, and the sheet the row
 * opens to read the rest or change it. The pages of a project's settings say
 * what each one holds; nothing here knows a setting by name.
 */
import { useId, type ReactNode } from "react";
import { ChevronRight, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { AnswerLine, CommandNotice } from "./command";
import type { CommandError } from "./command-model";
import type { SheetRecord } from "./detail-sheet";
import { Loading } from "./loading";
import { FieldError } from "./settings-save-parts";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";

/** A titled group of rows, which reach both edges of the screen: the page's gutter is theirs (#990). */
export function RowGroup({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const heading = useId();
  return (
    <section role="group" aria-labelledby={heading}>
      <div className="flex items-center justify-between gap-3 pb-1.5">
        <h3 id={heading} className="text-sm font-semibold">
          {title}
        </h3>
        {aside !== undefined && <span className="text-xs text-muted-foreground">{aside}</span>}
      </div>
      <div className="-mx-4 divide-y border-y">{children}</div>
    </section>
  );
}

/** Rows still to come. */
export function RowsLoading({ count }: { count: number }) {
  return (
    <Loading className="divide-y">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex h-12 items-center justify-between px-4">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3.5 w-20" />
        </div>
      ))}
    </Loading>
  );
}

interface SettingRowProps {
  label: string;
  value: string;
  mono?: boolean;
  /** Typed and not sent, or not saved. */
  edited?: boolean;
  problem?: boolean;
  /** The value waits for the operator. */
  warn?: boolean;
  onOpen: () => void;
  /** Names the row, so its sheet can give the focus back to it. */
  record: string;
}

export function SettingRow({ label, value, mono = false, edited = false, problem = false, warn = false, onOpen, record }: SettingRowProps) {
  return (
    <button
      type="button"
      data-setting-row
      data-record={record}
      // Where the save bar's "Fix 1 problem" goes: the field is in the sheet.
      data-setting-problem={problem || undefined}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari gives a tapped button no focus, and the sheet gives the focus back to what had it.
        event.currentTarget.focus({ preventScroll: true });
        onOpen();
      }}
      className="flex min-h-12 w-full min-w-0 cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm leading-5 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
    >
      {/* It wraps: a value too long for the label's line gets one of its own, and is cut there. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
        <span className="flex max-w-full items-center gap-2">
          <span>{label}</span>
          {/* The spaces take no room in a flex line; they keep a screen reader from joining the words. */}
          {edited && (
            <>
              {" "}
              <span className={cn("text-xs font-semibold", TONE_TEXT.warn)}>Edited</span>
            </>
          )}
        </span>{" "}
        <span className={cn("max-w-full truncate", mono && "font-mono text-xs leading-5", problem ? TONE_TEXT.bad : warn ? TONE_TEXT.warn : "text-muted-foreground")}>
          {problem && <span className="sr-only">Has a problem: </span>}
          {value}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

export interface FieldOfSheet {
  /** The input's id. */
  id: string;
  label: string;
  /** What is typed. */
  text: string;
  /** What is saved, shown as text where nothing can be changed. */
  saved: string;
  placeholder?: string;
  mono?: boolean;
  numeric?: boolean;
  help: ReactNode;
  problems: string[];
  /** Null where editing is locked. */
  onChange: ((text: string) => void) | null;
  /** For a field that is saved on its own; without one the draft keeps what is typed and the button is "Done". */
  save?: { canSave: boolean; pending: boolean; error: CommandError | null; run: () => void };
}

/** The sheet of one field, for a `DetailSheet`. */
export function fieldSheet(field: FieldOfSheet, sheet: DetailSheetControl): SheetRecord {
  const { id, label, help, problems, onChange, save } = field;
  const form = `${id}-form`;
  const note = `${id}-help`;
  const wrong = `${id}-problem`;
  if (onChange === null) {
    return {
      title: label,
      body: (
        <div className="space-y-2">
          <p className={cn("text-sm [overflow-wrap:anywhere]", field.mono && "font-mono")}>{field.saved}</p>
          <div className="text-xs leading-relaxed text-muted-foreground">{help}</div>
        </div>
      ),
    };
  }
  return {
    title: label,
    body: (
      <form
        id={form}
        noValidate
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (save === undefined) sheet.close();
          else if (save.canSave) save.run();
        }}
      >
        {/* The title says it to the eye. */}
        <Label htmlFor={id} className="sr-only">
          {label}
        </Label>
        <Input
          id={id}
          className={cn("h-11", field.mono && "font-mono")}
          inputMode={field.numeric === true ? "numeric" : undefined}
          autoComplete="off"
          autoCapitalize={field.mono === true ? "none" : undefined}
          value={field.text}
          placeholder={field.placeholder}
          aria-invalid={problems.length > 0}
          aria-describedby={problems.length > 0 ? `${wrong} ${note}` : note}
          onChange={(event) => onChange(event.target.value)}
        />
        <FieldError id={wrong} problems={problems} />
        {save != null && save.error !== null && (
          <AnswerLine className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.bad)} answer={save.error}>
            Not saved: <CommandNotice error={save.error} />
          </AnswerLine>
        )}
        <div id={note} className="text-xs leading-relaxed text-muted-foreground">
          {help}
        </div>
      </form>
    ),
    foot: (
      <Button type="submit" form={form} className="min-h-11 w-full" disabled={save !== undefined && !save.canSave}>
        {save?.pending === true && <Loader2 aria-hidden className="animate-spin" />}
        {save === undefined ? "Done" : "Save"}
      </Button>
    ),
  };
}
