/**
 * What a loop's page keeps under the thumb on a phone (#1010): the action its
 * state asks for, the Controls sheet with every other one, and right above
 * them what became of the last command. `loop-bar-model.ts` decides what each
 * holds, but for the sheet's Models and Ask rows, which are added here;
 * `controls.tsx` sends, asks and keeps the state.
 */
import { Check, ChevronRight, MessageSquare, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import type { ControlView, DashboardLoop, Phase } from "../contracts";
import { PHASES } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { MenuItem } from "./agent-actions-model";
import { ActionBar } from "./bottom-bar";
import type { LoopControls } from "./control-model";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { loopBar, loopSheet } from "./loop-bar-model";
import { MenuGlyph, sends, Unsaved } from "./menu-glyph";
import { PRESS } from "./phone-parts";
import { Dot, type Tone, TONE_TEXT } from "./shell-parts";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/** The two records of the bar's one sheet. */
const CONTROLS = "controls";
const ANSWER = "answer";

/** The last command's answer: a line, and all of it for the sheet. */
export interface BarAnswer {
  tone: Tone;
  title: string;
  why: string;
  whole: ReactNode;
}

export interface LoopActionBarProps {
  entry: DashboardLoop;
  status: ControlView | null;
  controls: LoopControls;
  /** A command is out, or none can be sent. */
  busy: boolean;
  /** Why none can be sent. In words: a phone has no hover. */
  off: string | null;
  /** The button of the command that is out says so itself. */
  isOut: (item: MenuItem) => boolean;
  /** What to say while a command is out that has no button in the bar. */
  progress: string | null;
  /** It is with a machine that is slow to take it, which the button cannot say. */
  queued: boolean;
  /** Why the controls could not be read, when they never were. */
  unread: string | null;
  answer: BarAnswer | null;
  onDismiss: () => void;
  onRun: (item: MenuItem) => void;
  onGate: (phase: Phase, armed: boolean) => void;
  onModels: () => void;
  /** The chat about what happened, and what its row says; null where none is offered. */
  ask: { label: ReactNode; onOpen: () => void } | null;
  /** Lineup changes not saved yet. */
  drafts: number;
}

/** Where focus goes when a sheet that the Controls sheet opened closes: its own row went with that sheet. */
export const focusControls = (): void => document.querySelector<HTMLElement>("[data-action-bar] [data-record$=':controls']")?.focus({ preventScroll: true });

/** The bar before the loop is read, so nothing moves up when it is. */
export const LoopBarWaiting = () => (
  <ActionBar label="Loop actions">
    <Button variant="outline" className="h-11 flex-1" disabled>
      <SlidersHorizontal aria-hidden />
      Controls
    </Button>
  </ActionBar>
);

export function LoopActionBar({ entry, status, controls, busy, off, isOut, progress, queued, unread, answer, onDismiss, onRun, onGate, onModels, ask, drafts }: LoopActionBarProps) {
  const sheet = useDetailSheet("loop-bar");
  const { main, reading, deny } = loopBar(entry, controls);
  const out = main !== null && isOut(main);
  const door = sheet.row(CONTROLS);

  // An answer that came true, or whose command was sent again, leaves nothing to read, and would cover what comes next.
  const { close } = sheet;
  const over = sheet.isOpen && sheet.record === ANSWER && answer === null;
  useEffect(() => {
    if (over) close();
  }, [over, close]);

  const words = (
    <>
      {reading && off === null && (
        <p className={cn("pb-2 text-xs [overflow-wrap:anywhere]", unread === null ? "text-muted-foreground" : "text-status-warn")}>
          {unread === null ? "Reading the controls…" : `The controls could not be read: ${unread}`}
        </p>
      )}
      {off !== null && <p className="pb-2 text-xs text-status-warn [overflow-wrap:anywhere]">{off}</p>}
      {progress !== null && (queued || !out) && <p className="pb-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{progress}</p>}
      {answer !== null && <BarAnswerLine answer={answer} record={sheet.row(ANSWER).record} onOpen={() => sheet.open(ANSWER)} onDismiss={onDismiss} />}
    </>
  );

  return (
    <>
      <ActionBar label={`${entry.loop} actions`} className="flex-col flex-nowrap items-stretch gap-0">
        {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
        <div role="status" data-bar-words>
          {words}
        </div>
        <div className="flex min-w-0 items-stretch gap-2">
          {deny !== null && (
            // Far from Continue: it ends the run, and a thumb slips.
            <Button variant="outline" className={cn("mr-2 h-auto min-h-11 shrink-0", TONE_TEXT.bad)} disabled={busy} onClick={() => onRun(deny)}>
              <MenuGlyph icon="stop" />
              {deny.label}
            </Button>
          )}
          {main !== null && (
            <Button className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal" disabled={busy || reading} onClick={() => onRun(main)}>
              <MenuGlyph icon={main.icon} />
              {out ? `${main.label}…` : main.label}
            </Button>
          )}
          <Button
            variant="outline"
            className={cn("relative h-auto min-h-11", deny !== null ? "w-11 shrink-0 px-0" : main === null && "flex-1")}
            aria-label={drafts > 0 ? `Controls, ${drafts} unsaved in Models` : "Controls"}
            aria-haspopup="dialog"
            data-record={door.record}
            onClick={door.onOpen}
          >
            <SlidersHorizontal aria-hidden />
            {deny === null && "Controls"}
            {drafts > 0 && <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-status-info" />}
          </Button>
        </div>
      </ActionBar>
      <DetailSheet<BarAnswer | typeof CONTROLS> sheet={sheet} find={(record) => (record === ANSWER ? answer : CONTROLS)}>
        {(row): SheetRecord =>
          row === CONTROLS
            ? {
                title: `${entry.loop} controls`,
                body: (
                  <ControlRows
                    entry={entry}
                    controls={controls}
                    gates={status?.gates ?? []}
                    busy={busy}
                    drafts={drafts}
                    heard={progress ?? answer?.title ?? ""}
                    onGate={onGate}
                    onModels={() => {
                      sheet.close();
                      onModels();
                    }}
                    ask={
                      ask && {
                        label: ask.label,
                        onOpen: () => {
                          sheet.close();
                          ask.onOpen();
                        },
                      }
                    }
                    onRun={(item) => {
                      // The question comes over the page, and the answer above the bar: neither is under the sheet.
                      sheet.close();
                      onRun(item);
                    }}
                  />
                ),
                // The bar is under the sheet. Here it is in sight however far the rows are scrolled, and moves none of them.
                foot: (reading || off !== null || progress !== null || answer !== null) && (
                  <div data-bar-words className="w-full min-w-0">
                    {words}
                  </div>
                ),
              }
            : {
                title: "The last command",
                body: row.whole,
                foot: (
                  <Button
                    variant="outline"
                    className="flex-1"
                    onClick={() => {
                      sheet.close();
                      onDismiss();
                    }}
                  >
                    Dismiss
                  </Button>
                ),
              }
        }
      </DetailSheet>
    </>
  );
}

function BarAnswerLine({ answer, record, onOpen, onDismiss }: { answer: BarAnswer; record: string; onOpen: () => void; onDismiss: () => void }) {
  return (
    <div data-bar-answer className="-mt-1 mb-1 flex min-w-0 items-center">
      <button type="button" data-record={record} aria-haspopup="dialog" className={cn("flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-sm", PRESS)} onClick={onOpen}>
        <Dot tone={answer.tone} />
        <span className="min-w-0 truncate">
          <span className="font-medium">{answer.title}</span> <span className="text-muted-foreground">{answer.why}</span>
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      <Button variant="ghost" className="-mr-3 size-11 shrink-0" aria-label="Dismiss" onClick={onDismiss}>
        <X aria-hidden />
      </Button>
    </div>
  );
}

const ROW = cn("-mx-4 flex min-h-11 w-[calc(100%+2rem)] items-center gap-3 px-4 py-2 text-left text-sm disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0", PRESS);

function ControlRows({
  entry,
  controls,
  gates,
  busy,
  drafts,
  heard,
  onGate,
  onModels,
  ask,
  onRun,
}: {
  entry: DashboardLoop;
  controls: LoopControls;
  gates: ControlView["gates"];
  busy: boolean;
  drafts: number;
  /** What became of a command, for a screen reader: the foot that shows it comes and goes. */
  heard: string;
  onGate: (phase: Phase, armed: boolean) => void;
  onModels: () => void;
  ask: LoopActionBarProps["ask"];
  onRun: (item: MenuItem) => void;
}) {
  const tf = useTimeFormat();
  const { pause, hold, restart, giveBack, stop } = loopSheet(entry, controls);
  const row = (item: MenuItem) => (
    <button key={item.id} type="button" className={cn(ROW, item.red && TONE_TEXT.bad)} disabled={busy && sends(item)} onClick={() => onRun(item)}>
      <MenuGlyph icon={item.icon} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
    </button>
  );
  return (
    <div data-loop-controls>
      <div role="status" className="sr-only">
        {heard}
      </div>
      {controls.nothingApplies && (
        <p className="pb-2 text-sm text-muted-foreground">{entry.present ? "No action applies to this loop right now." : "No checkout yet: create one on this page to run this loop."}</p>
      )}
      {pause.map(row)}
      {hold.map(row)}
      {controls.canGate && (
        <section role="group" aria-label="Ask me before" className={cn("border-b py-2", pause.length + hold.length > 0 && "border-t")}>
          <h3 className="text-sm font-medium">Ask me before</h3>
          <p className="pb-1 text-xs text-muted-foreground">The loop pauses before the phase you pick, every iteration, and waits for you to continue or stop it.</p>
          {PHASES.map((phase) => {
            const gate = gates.find((armed) => armed.phase === phase);
            return (
              <button key={phase} type="button" aria-pressed={gate !== undefined} className={ROW} disabled={busy} onClick={() => onGate(phase, gate !== undefined)}>
                <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-sm border", gate !== undefined && "border-status-warn bg-status-warn/15 text-status-warn")}>
                  {gate !== undefined && <Check aria-hidden />}
                </span>
                <span className="min-w-0">
                  <span className="capitalize">{phase}</span>
                  {gate !== undefined && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{gate.why ?? `asking since ${tf.stamp(gate.since)}`}</span>}
                </span>
              </button>
            );
          })}
        </section>
      )}
      <button type="button" className={ROW} onClick={onModels}>
        <MenuGlyph icon="settings" />
        Models
        <Unsaved count={drafts} />
      </button>
      {ask !== null && (
        <button type="button" data-talk-row className={ROW} onClick={ask.onOpen}>
          <MessageSquare aria-hidden />
          <span className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">{ask.label}</span>
        </button>
      )}
      {restart !== null && row(restart)}
      {giveBack.map(row)}
      {stop.length > 0 && (
        <section role="group" aria-label={`Stop ${entry.loop}`} className="mt-4 border-t pt-3">
          <h3 className="text-sm font-medium">Stop {entry.loop}</h3>
          {stop.map(row)}
        </section>
      )}
    </div>
  );
}
