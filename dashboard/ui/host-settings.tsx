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

import type { HostSettingsRequest, HostSettingsView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { FormSection } from "./form-section";
import { LocalOnlyNote, useCommand } from "./command";
import { plainNotice } from "./command-model";
import { browserTimeZone, isKnownTimeZone, sameZone, timeZoneOptions, zoneClock } from "./host-settings-model";
import { Loading } from "./loading";
import { TONE_TEXT } from "./shell-parts";
import { useHostSettings, useTimeZone } from "./use-reads";
import { DisabledTip } from "./tip";

const PATH = "/api/host-settings";
/** How often the clocks tick: a minute-precision clock needs no faster, and 15s keeps it under a quarter-minute late. */
const TICK_MS = 15_000;

type Mode = "automatic" | "named";
type Said = { ok: boolean; text: string } | null;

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
  const now = useNow();
  const command = useCommand(PATH);
  const view: HostSettingsView | null = read.state === "loading" ? null : read.data;
  const stored = view?.timeZone ?? null;

  // The draft is seeded from each new stored value: a poll that brings the
  // same value back leaves what is being typed alone.
  const [mode, setMode] = useState<Mode>("automatic");
  const [typed, setTyped] = useState("");
  const [said, setSaid] = useState<Said>(null);
  const loaded = view !== null;
  useEffect(() => {
    if (!loaded) return;
    setMode(stored === null ? "automatic" : "named");
    setTyped(stored ?? "");
  }, [loaded, stored]);

  const pick = typed.trim();
  const pickKnown = isKnownTimeZone(pick);
  const wanted: string | null = mode === "automatic" ? null : pick;
  // Zones compare by identity, not spelling: engines disagree on aliases
  // (`Asia/Kolkata` and `Asia/Calcutta`) and on case, so a zone another
  // browser saved must not read here as a change still to save.
  const changed = view !== null && !sameZone(wanted, stored);
  // Only a zone this browser's Intl accepts is sent; the server checks it again.
  const canSave = changed && !command.disabled && !command.pending && (mode === "automatic" || pickKnown);

  const save = async () => {
    setSaid(null);
    const request: HostSettingsRequest = { timeZone: wanted };
    const result = await command.send<HostSettingsView>(request);
    if (!result.ok) {
      if (result.error.kind !== "Aborted") setSaid({ ok: false, text: plainNotice(result.error) });
      return;
    }
    refresh();
    setSaid({ ok: true, text: "Saved" });
  };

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
              {view === null ? (
                <Loading label="Loading the time zone…">
                  <Skeleton className="h-8 w-72 max-w-full" />
                </Loading>
              ) : (
                <Select
                  value={mode}
                  disabled={view === null || command.disabled}
                  onValueChange={(next) => {
                    setSaid(null);
                    setMode(next as Mode);
                  }}
                >
                  <DisabledTip why={command.why} disabled={view === null || command.disabled} className="max-w-full">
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
              {mode === "named" && (
                <>
                  <Input
                    className="h-8 w-64 max-w-full"
                    list={listId}
                    value={typed}
                    placeholder="Search a zone, e.g. America/Santiago"
                    aria-label="Time zone"
                    aria-invalid={pick !== "" && !pickKnown}
                    disabled={view === null || command.disabled}
                    onChange={(event) => {
                      setSaid(null);
                      setTyped(event.target.value);
                    }}
                  />
                  <datalist id={listId}>
                    {zones.map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>
                </>
              )}
              <DisabledTip why={command.why} disabled={!canSave}>
                <Button size="sm" disabled={!canSave} onClick={() => void save()}>
                  {command.pending ? "Saving…" : "Save"}
                </Button>
              </DisabledTip>
              {said !== null && <span className={cn("text-xs", said.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>{said.text}</span>}
            </div>
            {mode === "named" && pick !== "" && !pickKnown && <p className={cn("text-xs", TONE_TEXT.warn)}>Not a time zone this browser knows: pick one from the list.</p>}
            {/* The effective zone falls back to the browser's until the stored one is read, so its clock waits too. */}
            {view === null ? <Skeleton aria-hidden="true" className="h-3.5 w-56" /> : <ZoneClock zone={effective} now={now} label="Now:" />}
            {/* The pick not saved yet, so its clock can be checked before it applies to every page. */}
            {changed && (mode === "automatic" ? browser !== effective : pickKnown && !sameZone(wanted, effective)) && (
              <ZoneClock zone={mode === "automatic" ? browser : pick} now={now} label="After saving:" />
            )}
          </>
        )}
      </div>
    </FormSection>
  );
}
