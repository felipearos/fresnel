/**
 * A loop's plugins on a phone (#1011): a row each with how many checks failed,
 * and a sheet with the checks, the repairs, the history and the way to turn
 * the plugin off. It draws the same `usePluginDoctor` as the desktop's panels.
 */
import { LoaderCircle, RefreshCw, Wrench } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DOCTOR_DISABLE_REPAIR as DISABLE, type DoctorPluginView, type DoctorView } from "../contracts";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { busyKey, CheckRow, DoctorFailure, PluginDoctor, type PluginDoctorState, RepairRows, sendRepair } from "./doctor";
import { checkOutcomes, disableOffer, fixAllCount, fixAllLabel, repairHistory } from "./doctor-model";
import { FIRST, recordStatus, SectionText } from "./loop-sections-phone";
import { pluginLine } from "./loop-sections-model";
import { RecordList, RecordRow } from "./record-row";
import { TONE_TEXT } from "./shell-parts";
import { useDetailSheet } from "./use-detail-sheet";

/** The sheet's second view, which asks before the plugin is turned off. */
const TURN_OFF = "turn-off";

export function PhonePlugins({ doctor }: { doctor: PluginDoctorState }) {
  const sheet = useDetailSheet("loop-plugins");
  const { failure, busy, stepsOf, labels, ask } = doctor;
  const { view } = doctor.read;
  const working = busy !== null;
  const recheck = (
    <Button type="button" variant="outline" className="h-11" disabled={working} onClick={() => void ask({ action: "diagnose" }, "diagnose")}>
      {busy === "diagnose" ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
      Re-check
    </Button>
  );

  const record = (plugin: DoctorPluginView, from: DoctorView): SheetRecord => {
    const fixable = fixAllCount(plugin);
    const stepsHere = stepsOf === plugin.plugin;
    const outcomes = stepsHere ? checkOutcomes(plugin.plugin, from.steps, labels) : null;
    const disable = disableOffer(plugin);
    return {
      title: `${plugin.title} plugin`,
      body: (
        <div className="space-y-5">
          <div className="space-y-2 empty:hidden">
            <DoctorFailure failure={failure} />
            {stepsHere && from.stopped !== null && <p className="text-xs text-status-warn">Fix all stopped: {from.stopped}</p>}
            {plugin.problem !== null && <p className="text-sm text-status-bad [overflow-wrap:anywhere]">{plugin.problem}</p>}
          </div>
          <p className="text-sm text-muted-foreground">{pluginLine(plugin).text}. The loop's controls work either way.</p>
          <ol aria-label="Checks" className="divide-y">
            {plugin.checks.map((check, index) => (
              <CheckRow
                key={check.id}
                check={check}
                index={index}
                plugin={plugin.plugin}
                outcome={outcomes?.get(check.id) ?? null}
                busy={busy}
                onRepair={(id, repair) => void sendRepair(ask, plugin.plugin, id, repair)}
              />
            ))}
          </ol>
          <section className="space-y-1">
            <h3 className="text-xs font-medium text-muted-foreground">Repair history</h3>
            <RepairRows history={repairHistory(from.history, plugin.plugin, labels, Date.now())} />
          </section>
          {disable !== null && (
            <div className="border-t pt-4">
              <Button type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal text-status-bad" disabled={working} onClick={() => sheet.show(TURN_OFF)}>
                {busy === busyKey(plugin.plugin, disable.check, DISABLE) ? "Disabling…" : disable.label}
              </Button>
            </div>
          )}
        </div>
      ),
      foot: (
        <>
          {recheck}
          {fixable > 0 && (
            <Button
              type="button"
              className="flex-1"
              disabled={working}
              onClick={() => void ask({ action: "fix-all", plugin: plugin.plugin }, `fix-all:${plugin.plugin}`)}
            >
              {busy === `fix-all:${plugin.plugin}` ? <LoaderCircle className="animate-spin" /> : <Wrench />}
              {fixAllLabel(fixable)}
            </Button>
          )}
        </>
      ),
      views:
        disable === null
          ? undefined
          : {
              [TURN_OFF]: {
                title: `Disable the ${plugin.title} plugin?`,
                body: (
                  <p className="text-sm text-muted-foreground">
                    This turns it off in the project&apos;s .ralph/config.json. The loop keeps running without it, and its row goes away.
                  </p>
                ),
                foot: (
                  <>
                    <Button type="button" variant="outline" className="flex-1" onClick={sheet.back}>
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      className="flex-1"
                      disabled={working}
                      onClick={() => {
                        // The row goes with the plugin, so the page is where the answer shows.
                        sheet.close();
                        void sendRepair(ask, plugin.plugin, disable.check, DISABLE);
                      }}
                    >
                      Disable
                    </Button>
                  </>
                ),
              },
            },
    };
  };

  // Turning a plugin off closes its sheet, and the doctor can answer that it did not: that is said here.
  const refused = view !== null && stepsOf !== null ? [...checkOutcomes(stepsOf, view.steps, labels).values()].filter(({ tone }) => tone !== "good") : [];
  // With no plugin named and nothing read, the page has no line for a check under way, so the section would go while it ran.
  const canRecheck = view !== null || (doctor.read.presence.kind === "ask" && doctor.read.presence.placeholder !== null);

  // Nothing to list: the doctor's own words say why.
  const listed = view !== null && view.problem === null && view.plugins.length > 0;
  return (
    <>
      {listed ? (
        <>
          {!sheet.isOpen && failure !== null && (
            <div className="px-3">
              <DoctorFailure failure={failure} />
            </div>
          )}
          {!sheet.isOpen && (
            // Always there, so a screen reader speaks what arrives in it.
            <div role="status" className="empty:hidden">
              {refused.map(({ text, tone }) => (
                <SectionText key={text} className={TONE_TEXT[tone]}>
                  {view.plugins.find(({ plugin }) => plugin === stepsOf)?.title ?? stepsOf}: {text}
                </SectionText>
              ))}
            </div>
          )}
          <RecordList
            groups={[{ items: view.plugins }]}
            first={FIRST}
            itemKey={({ plugin }) => plugin}
            render={(plugin) => {
              const line = pluginLine(plugin);
              return <RecordRow title={plugin.title} status={recordStatus(line.text, line.tone)} {...sheet.row(plugin.plugin)} />;
            }}
          />
          <SectionText className="text-xs">The loop works either way.</SectionText>
        </>
      ) : (
        <div className="px-3">
          <PluginDoctor doctor={doctor} />
        </div>
      )}
      {canRecheck && (listed || view?.problem != null || (view === null && failure !== null)) && <div className="px-3">{recheck}</div>}
      <DetailSheet sheet={sheet} find={(key) => (view === null ? undefined : (view.plugins.find(({ plugin }) => plugin === key) ?? null))}>
        {(plugin) => record(plugin, view!)}
      </DetailSheet>
    </>
  );
}
