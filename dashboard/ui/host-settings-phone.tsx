/**
 * The Factory's General settings on a phone (#1050): the time zone and the
 * loops' memory limit as two flat groups, each with its control at full width,
 * then what holds now, then what a change will do, and a Save that is there
 * only while there is something to save.
 *
 * The drafts live in `host-settings.tsx`, whose sections choose between this
 * and the wide page: a phone turned on its side keeps what was typed. So
 * everything here is handed in, and nothing here reads or sends.
 */
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Command } from "./command";
import type { DraftSnapshot, FormDraftSession } from "./form-draft-session";
import { HelpTip } from "./help-tip";
import type { TimeZoneForm } from "./host-settings-model";
import { Loading } from "./loading";
import { LOOP_MEMORY_APPLIES, LOOP_MEMORY_LABELS, loopMemoryFieldProblems, loopMemoryNow, type LoopMemoryForm } from "./loop-memory-model";
import { TONE_TEXT } from "./shell-parts";

/** A zone and a size are not prose: a phone's keyboard must not capitalise or correct them. */
const AS_TYPED = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false } as const;

/** What both groups are handed: their words, and the draft their section holds. */
interface GroupProps<Form> {
  id: string;
  title: string;
  help: ReactNode;
  state: DraftSnapshot<Form>;
  session: Pick<FormDraftSession<unknown, Form, unknown, unknown>, "edit" | "save">;
  command: Command;
  /** What the last save answered, drawn by the section so that both widths say it alike. */
  answer: ReactNode;
}

/** Above both groups on the remote page, once: neither can be changed there. */
export function ChangedOnTheMachine() {
  return <p className="text-sm text-muted-foreground">These are changed on the machine's own dashboard.</p>;
}

/** The time zone's group. */
export function TimeZoneOnPhone({
  automatic,
  zones,
  unknown,
  now,
  afterSaving,
  ...group
}: GroupProps<TimeZoneForm> & {
  /** Automatic's words, with this browser's zone in them. */
  automatic: string;
  zones: readonly string[];
  /** The typed text names no zone; false while the field is empty. */
  unknown: boolean;
  /** The effective zone's clock. */
  now: ReactNode;
  /** The clock of the zone not saved yet, or false when it would say the same. */
  afterSaving: ReactNode;
}) {
  const { state, session, command } = group;
  const { draft, base } = state;
  const listId = useId();
  const problemId = useId();
  // An empty field is not wrong yet, but Save appears with it and is off: say what it waits for.
  const empty = draft?.mode === "named" && draft.typed.trim() === "";
  return (
    <Group
      {...group}
      loading="Loading the time zone…"
      stored={base === null ? null : base.mode === "automatic" ? automatic : base.typed}
      facts={
        <>
          {/* Locked, there is no field to mark, and the clock is then of another zone than the one above it. */}
          {command.disabled && unknown && <p className={cn("text-xs", TONE_TEXT.warn)}>This browser does not know that zone, so times are in its own.</p>}
          {now}
        </>
      }
      waits={afterSaving}
    >
      {draft !== null && (
        <>
          <ModeSelect
            label="Time zone mode"
            value={draft.mode}
            options={[
              ["automatic", automatic],
              ["named", "A named zone"],
            ]}
            disabled={command.disabled}
            onChange={(mode) => session.edit({ ...draft, mode })}
          />
          {draft.mode === "named" && (
            <>
              <Input
                {...AS_TYPED}
                className="h-11"
                list={listId}
                value={draft.typed}
                placeholder="Search a zone, e.g. America/Santiago"
                aria-label="Time zone"
                aria-invalid={unknown}
                aria-describedby={unknown || empty ? problemId : undefined}
                disabled={command.disabled}
                onChange={(event) => session.edit({ ...draft, typed: event.target.value })}
              />
              <datalist id={listId}>
                {zones.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </>
          )}
          {empty && <p id={problemId} className="text-xs text-muted-foreground">Name a zone to save it.</p>}
          {unknown && <p id={problemId} className={cn("text-xs", TONE_TEXT.warn)}>{state.problems.join(" ")}</p>}
        </>
      )}
    </Group>
  );
}

/** The loops' memory limit's group. */
export function LoopMemoryOnPhone(group: GroupProps<LoopMemoryForm>) {
  const { state, session, command } = group;
  const { draft, base } = state;
  const sizesId = useId();
  const highProblemId = useId();
  const swapProblemId = useId();
  const problems = draft === null ? null : loopMemoryFieldProblems(draft);
  return (
    <Group
      {...group}
      loading="Loading the loop memory limit…"
      stored={base === null ? null : LOOP_MEMORY_LABELS[base.mode]}
      facts={base !== null && <p className="text-xs text-muted-foreground">{loopMemoryNow(base)}</p>}
      waits={
        state.dirty > 0 && (
          <p className="text-xs text-muted-foreground">{LOOP_MEMORY_APPLIES}</p>
        )
      }
    >
      {draft !== null && (
        <>
          <ModeSelect
            label="Loop memory limit"
            value={draft.mode}
            options={[
              ["default", LOOP_MEMORY_LABELS.default],
              ["off", LOOP_MEMORY_LABELS.off],
              ["custom", LOOP_MEMORY_LABELS.custom],
            ]}
            disabled={command.disabled}
            onChange={(mode) => session.edit({ ...draft, mode })}
          />
          {draft.mode === "custom" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <SizeOnPhone label="Memory" value={draft.high} describedBy={problems?.high ? `${highProblemId} ${sizesId}` : sizesId} invalid={Boolean(problems?.high)} disabled={command.disabled} onChange={(high) => session.edit({ ...draft, high })} />
                <SizeOnPhone label="Swap" value={draft.swap} describedBy={problems?.swap ? `${swapProblemId} ${sizesId}` : sizesId} invalid={Boolean(problems?.swap)} disabled={command.disabled} onChange={(swap) => session.edit({ ...draft, swap })} />
              </div>
              {problems?.high && <p id={highProblemId} className={cn("text-xs", TONE_TEXT.warn)}>{problems.high}</p>}
              {problems?.swap && <p id={swapProblemId} className={cn("text-xs", TONE_TEXT.warn)}>{problems.swap}</p>}
              <p id={sizesId} className="text-xs text-muted-foreground">
                A size is a percentage of this machine's, like <code>50%</code>, or gigabytes, like <code>12G</code>.
              </p>
            </>
          )}
        </>
      )}
    </Group>
  );
}

/** The one shape of both groups: the control, what holds now, what waits, Save, its answer. */
function Group<Form>({
  id,
  title,
  help,
  state,
  session,
  command,
  answer,
  loading,
  stored,
  facts,
  waits,
  children,
}: GroupProps<Form> & {
  /** What a screen reader hears until the read answers. */
  loading: string;
  /** The saved value as text, for the page that cannot change it; null until it is read. */
  stored: string | null;
  facts: ReactNode;
  waits: ReactNode;
  /** The select and the fields of its mode. */
  children: ReactNode;
}) {
  const heading = useId();
  const saving = state.busy === "save";
  return (
    // A long zone or a refusal's long word wraps rather than pushing the page sideways.
    <section id={id} role="group" aria-labelledby={heading} className="scroll-mt-16 space-y-3 [overflow-wrap:anywhere]">
      {/* The help is beside the heading, not in it, so the group is not named after its button too. */}
      <div className="flex items-center gap-2">
        <h3 id={heading} className="text-sm font-semibold">
          {title}
        </h3>
        <HelpTip label={`About ${title}`}>{help}</HelpTip>
      </div>
      {stored === null ? (
        // Until the read answers the mode is unknown: any value here would claim a setting nobody read.
        <Loading label={loading} className="space-y-3">
          <Skeleton className={cn("w-full", command.disabled ? "h-5" : "h-11")} />
          <Skeleton className="h-4 w-56 max-w-full" />
        </Loading>
      ) : command.disabled ? (
        <>
          <p className="text-sm">{stored}</p>
          {facts}
        </>
      ) : (
        <>
          {children}
          {facts}
          {waits}
          {(state.dirty > 0 || saving) && (
            <Button className="h-11 w-full" disabled={state.problems.length > 0 || state.busy !== null} onClick={() => void session.save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          )}
          {answer}
        </>
      )}
    </section>
  );
}

function ModeSelect<Mode extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: Mode;
  options: readonly (readonly [mode: Mode, words: string])[];
  disabled: boolean;
  onChange: (mode: Mode) => void;
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(next) => onChange(next as Mode)}>
      {/* The trigger sets its height by its size, which a plain `h-11` would not beat. */}
      <SelectTrigger className="w-full data-[size=default]:h-11" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([mode, words]) => (
          <SelectItem key={mode} value={mode}>
            {words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One size of a custom limit, half the screen wide. */
function SizeOnPhone({
  label,
  value,
  invalid,
  describedBy,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  invalid: boolean;
  describedBy: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        {...AS_TYPED}
        // Not on the zone's field: some browsers then hide its list too.
        autoComplete="off"
        id={id}
        className="h-11"
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
