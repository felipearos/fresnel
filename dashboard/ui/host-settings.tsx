/**
 * The host's Settings page (#134), at the unscoped `/settings`: what is set
 * once for this machine rather than per project. Today that is the time zone
 * every timestamp on the dashboard is shown in.
 *
 * The setting lives in one file on the host, read by every browser on the
 * local page and by the remote page alike. Writing it is local only: the
 * remote page shows it and the command layer locks the save there.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { Globe } from "lucide-react";

import type { HostSettingsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { FormSection } from "./form-section";
import { AnswerLine, LocalOnlyNote, useCommand } from "./command";
import { plainNotice } from "./command-model";
import { useFormDraft } from "./form-draft";
import { browserTimeZone, hostTimeZoneFields, isKnownTimeZone, sameZone, timeZoneOptions, wantedZone, zoneClock, type TimeZoneForm } from "./host-settings-model";
import { Loading } from "./loading";
import { TONE_TEXT } from "./shell-parts";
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
  return (
    <section className="space-y-8" aria-label="General">
      <TimeZoneSection />
    </section>
  );
}

function TimeZoneSection() {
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
  const { draft, outcome } = state;

  const pick = draft?.typed.trim() ?? "";
  const pickKnown = isKnownTimeZone(pick);
  const wanted = draft === null ? null : wantedZone(draft);
  // The session compares zones by identity, not spelling (`timeZoneChangedCount`),
  // so a zone another browser saved under an alias is not a change still to save.
  const changed = state.dirty > 0;
  // Only a zone this browser's Intl accepts is sent (`timeZoneProblems`); the server checks it again.
  const canSave = changed && state.problems.length === 0 && !command.disabled && state.busy === null;

  return (
    <FormSection
      id="time-zone"
      title="Time zone"
      blurb="The zone every time on the dashboard is shown in."
      icon={Globe}
      help="Stored once for this host: every browser that opens this dashboard, and the remote page, read the same setting. Automatic shows each viewer their own browser's zone."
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
                    <SelectItem value="automatic">{`Automatic (${browser})`}</SelectItem>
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
              <DisabledTip why={command.why} disabled={!canSave}>
                <Button size="sm" disabled={!canSave} onClick={() => void session.save()}>
                  {state.busy === "save" ? "Saving…" : "Save"}
                </Button>
              </DisabledTip>
              {outcome?.kind === "notice" && (
                <AnswerLine className={cn("text-xs", outcome.notice.tone !== "bad" ? "text-muted-foreground" : TONE_TEXT.bad)}>{outcome.notice.text}</AnswerLine>
              )}
              {outcome?.kind === "refused" && <AnswerLine className={cn("text-xs", TONE_TEXT.bad)}>{plainNotice(outcome.error)}</AnswerLine>}
            </div>
            {/* The model's problems, in its words; held back while the field is empty, which Save already refuses. */}
            {pick !== "" && state.problems.length > 0 && <p id={problemId} className={cn("text-xs", TONE_TEXT.warn)}>{state.problems.join(" ")}</p>}
            {/* The effective zone falls back to the browser's until the stored one is read, so its clock waits too. */}
            {view === null ? <Skeleton aria-hidden="true" className="h-3.5 w-56" /> : <ZoneClock zone={effective} now={now} label="Now:" />}
            {/* The pick not saved yet, so its clock can be checked before it applies to every page. */}
            {changed && (draft?.mode === "automatic" ? browser !== effective : pickKnown && !sameZone(wanted, effective)) && (
              <ZoneClock zone={draft?.mode === "automatic" ? browser : pick} now={now} label="After saving:" />
            )}
          </>
        )}
      </div>
    </FormSection>
  );
}
