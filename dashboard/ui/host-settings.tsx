/**
 * The host's Settings page (#134), at the unscoped `/settings`: what is set
 * once for this machine rather than per project. Today that is the time zone
 * every timestamp on the dashboard is shown in, the memory limit all loops of
 * the machine share (#957), and whether the Backlog marks tickets open in other apps.
 *
 * The settings live in one file on the host, read by every browser on the
 * local page and by the remote page alike. Writing them is local only: the
 * remote page shows them and the command layer locks the save there. Each
 * section saves its own field and the server keeps the other.
 *
 * On a phone the sections are drawn by `host-settings-phone.tsx` (#1050); they
 * keep their drafts here, so turning the phone on its side loses none.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { AppWindow, Globe, MemoryStick } from "lucide-react";

import type { HostSettingsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { FormSection } from "./form-section";
import { AnswerLine, LocalOnlyNote, useCommand, useCommandAvailability, type Command } from "./command";
import { plainNotice } from "./command-model";
import { useFormDraft } from "./form-draft";
import type { DraftSnapshot } from "./form-draft-session";
import { browserTimeZone, hostTimeZoneFields, isKnownTimeZone, sameZone, timeZoneOptions, wantedZone, zoneClock, type TimeZoneForm } from "./host-settings-model";
import { ChangedOnTheMachine, LoopMemoryOnPhone, TimeZoneOnPhone } from "./host-settings-phone";
import { Loading } from "./loading";
import { LOOP_MEMORY_APPLIES, LOOP_MEMORY_EFFECT, LOOP_MEMORY_LABELS, loopMemoryFieldProblems, loopMemoryFields, type LoopMemoryForm } from "./loop-memory-model";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { TONE_TEXT } from "./shell-parts";
import { ticketAppsOn } from "./ticket-work-model";
import { useHostSettings, useTimeZone } from "./use-reads";
import { DisabledTip } from "./tip";

const PATH = "/api/host-settings";
/** How often the clocks tick: a minute-precision clock needs no faster, and 15s keeps it under a quarter-minute late. */
const TICK_MS = 15_000;

/** The wall clock, re-read every tick; the interval is cleared on unmount. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** "14:05 · UTC−03:00" for a zone; never throws, since a zone that slipped past the checks must not blank the page. */
function ZoneClock({ zone, now, label }: { zone: string; now: Date; label: string }) {
  let text: string;
  try {
    const clock = zoneClock(zone, now);
    text = `${clock.time} · ${clock.offset}`;
  } catch {
    text = "unknown zone";
  }
  return (
    <p className="text-xs text-muted-foreground">
      {label} <span className="font-medium text-foreground tabular-nums">{text}</span> in {zone}
    </p>
  );
}

/** The Factory's General page: what is set once for this machine. */
export function HostSettings() {
  // Here once: both sections draw this one read.
  const { read } = useHostSettings();
  useOldData(oldDataOf(read));
  const phone = useIsMobile();
  const locked = useCommandAvailability(PATH).disabled;
  const unread = read.state === "error" && read.data === null;
  return (
    <section className="space-y-8" aria-label="General">
      {/* Said once for both groups, which share the read and the lock. */}
      {phone && unread && <p className={cn("text-sm [overflow-wrap:anywhere]", TONE_TEXT.bad)}>{read.message}</p>}
      {phone && locked && !unread && <ChangedOnTheMachine />}
      <TimeZoneSection phone={phone} />
      <LoopMemorySection phone={phone} />
      {/* Only the wide Backlog has the marks it turns off. */}
      {!phone && <TicketAppsSection />}
    </section>
  );
}

/** What a section's last save answered. */
function SaveAnswer({ outcome }: { outcome: DraftSnapshot<unknown>["outcome"] }) {
  if (outcome === null) return null;
  if (outcome.kind === "refused") return <AnswerLine className={cn("text-xs", TONE_TEXT.bad)}>{plainNotice(outcome.error)}</AnswerLine>;
  return <AnswerLine className={cn("text-xs", outcome.notice.tone !== "bad" ? "text-muted-foreground" : TONE_TEXT.bad)}>{outcome.notice.text}</AnswerLine>;
}

/** A section's Save and what its last save answered. */
function SaveControl({ state, command, onSave }: { state: DraftSnapshot<unknown>; command: Command; onSave: () => void }) {
  // Only a draft without problems is sent; the server checks it again.
  const canSave = state.dirty > 0 && state.problems.length === 0 && !command.disabled && state.busy === null;
  return (
    <>
      <DisabledTip why={command.why} disabled={!canSave}>
        <Button size="sm" disabled={!canSave} onClick={onSave}>
          {state.busy === "save" ? "Saving…" : "Save"}
        </Button>
      </DisabledTip>
      <SaveAnswer outcome={state.outcome} />
    </>
  );
}

const ZONE_TITLE = "Time zone";
const ZONE_BLURB = "The zone every time on the dashboard is shown in.";
const ZONE_HELP =
  "Stored once for this host: every browser that opens this dashboard, and the remote page, read the same setting. Automatic shows each viewer their own browser's zone.";

function TimeZoneSection({ phone }: { phone: boolean }) {
  const { read, refresh } = useHostSettings();
  const effective = useTimeZone();
  const browser = useMemo(() => browserTimeZone(), []);
  const zones = useMemo(() => timeZoneOptions(), []);
  const listId = useId();
  const problemId = useId();
  const now = useNow();
  const command = useCommand(PATH);
  const view: HostSettingsView | null = read.state === "loading" ? null : read.data;
  // The draft's life (seed, rebase, dirty count, save, settle) is the session's: a
  // poll that brings the same zone back leaves what is being typed alone.
  const { state, session } = useFormDraft(hostTimeZoneFields, read, command, refresh);
  const { draft } = state;

  const pick = draft?.typed.trim() ?? "";
  const pickKnown = isKnownTimeZone(pick);
  const wanted = draft === null ? null : wantedZone(draft);
  // The session compares zones by identity, not spelling (`timeZoneChangedCount`),
  // so a zone another browser saved under an alias is not a change still to save.
  const changed = state.dirty > 0;
  const automatic = `Automatic (${browser})`;
  const nowClock = <ZoneClock zone={effective} now={now} label="Now:" />;
  // The pick not saved yet, so its clock can be checked before it applies to every page.
  const afterClock = changed && (draft?.mode === "automatic" ? browser !== effective : pickKnown && !sameZone(wanted, effective)) && (
    <ZoneClock zone={draft?.mode === "automatic" ? browser : pick} now={now} label="After saving:" />
  );

  if (phone) {
    // The page says once, above both groups, why there is nothing to show.
    if (read.state === "error" && view === null) return null;
    return (
      <TimeZoneOnPhone
        id="time-zone"
        title={ZONE_TITLE}
        help={`${ZONE_BLURB} ${ZONE_HELP}`}
        state={state}
        session={session}
        command={command}
        answer={<SaveAnswer outcome={state.outcome} />}
        automatic={automatic}
        zones={zones}
        unknown={pick !== "" && !pickKnown}
        now={nowClock}
        afterSaving={afterClock}
      />
    );
  }

  return (
    <FormSection
      id="time-zone"
      title={ZONE_TITLE}
      blurb={ZONE_BLURB}
      icon={Globe}
      help={ZONE_HELP}
    >
      <div className="space-y-3" aria-label="Time zone">
        <LocalOnlyNote route={PATH} />
        {read.state === "error" && view === null ? (
          <p className={cn("text-xs", TONE_TEXT.bad)}>{read.message}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {/* Until the read answers the mode is unknown: "Automatic" here would claim a setting nobody read. */}
              {view === null || draft === null ? (
                <Loading label="Loading the time zone…">
                  <Skeleton className="h-8 w-72 max-w-full" />
                </Loading>
              ) : (
                <Select
                  value={draft.mode}
                  disabled={command.disabled}
                  onValueChange={(next) => session.edit({ ...draft, mode: next as TimeZoneForm["mode"] })}
                >
                  <DisabledTip why={command.why} disabled={command.disabled} className="max-w-full">
                    <SelectTrigger size="sm" className="w-72 max-w-full" aria-label="Time zone mode">
                      <SelectValue />
                    </SelectTrigger>
                  </DisabledTip>
                  <SelectContent>
                    <SelectItem value="automatic">{automatic}</SelectItem>
                    <SelectItem value="named">A named zone</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {draft?.mode === "named" && (
                <>
                  <Input
                    className="h-8 w-64 max-w-full"
                    list={listId}
                    value={draft.typed}
                    placeholder="Search a zone, e.g. America/Santiago"
                    aria-label="Time zone"
                    aria-invalid={pick !== "" && !pickKnown}
                    aria-describedby={pick !== "" && state.problems.length > 0 ? problemId : undefined}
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
              <SaveControl state={state} command={command} onSave={() => void session.save()} />
            </div>
            {/* The model's problems, in its words; held back while the field is empty, which Save already refuses. */}
            {pick !== "" && state.problems.length > 0 && <p id={problemId} className={cn("text-xs", TONE_TEXT.warn)}>{state.problems.join(" ")}</p>}
            {/* The effective zone falls back to the browser's until the stored one is read, so its clock waits too. */}
            {view === null ? <Skeleton aria-hidden="true" className="h-3.5 w-56" /> : nowClock}
            {afterClock}
          </>
        )}
      </div>
    </FormSection>
  );
}

const MEMORY_TITLE = "Loop memory";
const MEMORY_BLURB = "The memory all loops of this machine may use together.";
const MEMORY_HELP = "One limit for all the loops, not one for each. It keeps memory free for everything else on this machine.";

function LoopMemorySection({ phone }: { phone: boolean }) {
  const { read, refresh } = useHostSettings();
  const command = useCommand(PATH);
  const sizesId = useId();
  const highProblemId = useId();
  const swapProblemId = useId();
  const { state, session } = useFormDraft(loopMemoryFields, read, command, refresh);
  const { draft } = state;
  const problems = draft === null ? null : loopMemoryFieldProblems(draft);

  if (phone) {
    // As above: the page says it once.
    if (read.state === "error" && read.data === null) return null;
    return (
      <LoopMemoryOnPhone
        id="loop-memory"
        title={MEMORY_TITLE}
        help={`${MEMORY_BLURB} ${MEMORY_HELP} ${LOOP_MEMORY_EFFECT}`}
        state={state}
        session={session}
        command={command}
        answer={<SaveAnswer outcome={state.outcome} />}
      />
    );
  }

  return (
    <FormSection
      id="loop-memory"
      title={MEMORY_TITLE}
      blurb={MEMORY_BLURB}
      icon={MemoryStick}
      help={MEMORY_HELP}
    >
      <div className="space-y-3">
        <LocalOnlyNote route={PATH} />
        {read.state === "error" && read.data === null ? (
          <p className={cn("text-xs", TONE_TEXT.bad)}>{read.message}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-2">
              {/* Until the read answers the mode is unknown: "Default" here would claim a setting nobody read. */}
              {draft === null ? (
                <Loading label="Loading the loop memory limit…">
                  <Skeleton className="h-8 w-72 max-w-full" />
                </Loading>
              ) : (
                <Select
                  value={draft.mode}
                  disabled={command.disabled}
                  onValueChange={(next) => session.edit({ ...draft, mode: next as LoopMemoryForm["mode"] })}
                >
                  <DisabledTip why={command.why} disabled={command.disabled} className="max-w-full">
                    <SelectTrigger size="sm" className="w-72 max-w-full" aria-label="Loop memory limit">
                      <SelectValue />
                    </SelectTrigger>
                  </DisabledTip>
                  <SelectContent>
                    <SelectItem value="default">{LOOP_MEMORY_LABELS.default}</SelectItem>
                    <SelectItem value="off">{LOOP_MEMORY_LABELS.off}</SelectItem>
                    <SelectItem value="custom">{LOOP_MEMORY_LABELS.custom}</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {draft?.mode === "custom" && (
                <>
                  <SizeField label="Memory" value={draft.high} describedBy={problems?.high ? `${highProblemId} ${sizesId}` : sizesId} invalid={Boolean(problems?.high)} disabled={command.disabled} onChange={(high) => session.edit({ ...draft, high })} />
                  <SizeField label="Swap" value={draft.swap} describedBy={problems?.swap ? `${swapProblemId} ${sizesId}` : sizesId} invalid={Boolean(problems?.swap)} disabled={command.disabled} onChange={(swap) => session.edit({ ...draft, swap })} />
                </>
              )}
              <SaveControl state={state} command={command} onSave={() => void session.save()} />
            </div>
            {/* Under the row, not in the fields: a line below one input would push it out of line with the rest. */}
            {problems?.high && <p id={highProblemId} className={cn("text-xs", TONE_TEXT.warn)}>{problems.high}</p>}
            {problems?.swap && <p id={swapProblemId} className={cn("text-xs", TONE_TEXT.warn)}>{problems.swap}</p>}
            {draft?.mode === "custom" && (
              <p id={sizesId} className="text-xs text-muted-foreground">
                A size is a percentage of this machine's, like <code>50%</code>, or gigabytes, like <code>12G</code>.
              </p>
            )}
          </>
        )}
        <p className="text-xs text-muted-foreground">
          {LOOP_MEMORY_EFFECT} {LOOP_MEMORY_APPLIES}
        </p>
      </div>
    </FormSection>
  );
}

const APPS_LABEL = "Mark tickets open in other apps";

/** One switch, sent as it is flipped: there is nothing to draft. */
function TicketAppsSection() {
  const { read, refresh } = useHostSettings();
  const command = useCommand(PATH);
  const labelId = useId();
  const [failed, setFailed] = useState<string | null>(null);
  const view = read.state === "loading" ? null : read.data;

  const flip = async (ticketApps: boolean) => {
    setFailed(null);
    const answer = await command.send<HostSettingsView>({ ticketApps });
    if (!answer.ok) setFailed(plainNotice(answer.error));
    refresh();
  };

  return (
    <FormSection
      id="ticket-apps"
      title="Other apps"
      blurb="Show on the Backlog which tickets are open in T3 Code or another app on this machine."
      icon={AppWindow}
      help="An app's icon on a ticket's row: bright while an agent works on it there, dim while it waits. It only informs: a loop may still take the ticket."
    >
      <div className="space-y-3">
        <LocalOnlyNote route={PATH} />
        {read.state === "error" && view === null ? (
          <p className={cn("text-xs", TONE_TEXT.bad)}>{read.message}</p>
        ) : view === null ? (
          <Loading label="Loading the setting…">
            <Skeleton className="h-5 w-64 max-w-full" />
          </Loading>
        ) : (
          <div className="flex items-center gap-3">
            <span id={labelId} className="text-sm">
              {APPS_LABEL}
            </span>
            <DisabledTip why={command.why} disabled={command.disabled}>
              <Switch aria-labelledby={labelId} checked={ticketAppsOn(view)} disabled={command.disabled || command.pending} onCheckedChange={(next) => void flip(next)} />
            </DisabledTip>
          </div>
        )}
        {failed !== null && <AnswerLine className={cn("text-xs", TONE_TEXT.bad)}>{failed}</AnswerLine>}
      </div>
    </FormSection>
  );
}

/** One size of a custom limit: its visible label and the field. */
function SizeField({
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
  /** The ids of the line that says what a size may be and, when there is one, of this field's problem. */
  describedBy: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input
        id={id}
        className="h-8 w-24"
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
