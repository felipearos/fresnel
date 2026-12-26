/**
 * The Factory's Notifications on a phone (#1049): whether this device gets
 * alerts, then every device as a row, the one in hand and those that need
 * something first. A device's sheet has all of its facts and what can be done
 * to it; its alerts are chosen in the sheet's second view, with Save always in
 * sight. The order and the fact of each row are decided in `push-model.ts`.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BellRing, Pencil, Send, Trash2 } from "lucide-react";

import type { PushView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { AnswerLine } from "./command";
import { DetailFields, DetailSheet, type SheetRecord, type SheetView } from "./detail-sheet";
import { SkeletonRows } from "./loading";
import { NoticeWords, PageHelp } from "./page-frame";
import { ChoicesOnPhone } from "./push-choices";
import { alertsWarning, choicePatch, type ChoiceDraft, type ChoicePatch, choicesText, deviceFact, deviceMark, devicesByNeed, HERE_BLURB, LIST_BLURB, type ListedDevice, MAX_DEVICE_NAME, newDraft, noProjectLeft } from "./push-model";
import { TestOutcomes, type TestResult } from "./push-outcomes";
import { RecordList, RecordRow } from "./record-row";
import { TONE_TEXT } from "./shell-parts";
import { holdDraft } from "./unsaved-text";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

const SHEET = "push-device";
const CHOOSE = "choose";
const REMOVE = "remove";
const RENAME_FORM = "push-rename-form";
const CHOOSE_FORM = "push-choose-form";
const BUTTON = "min-h-11 w-full";
/** A device file the host cannot use tells no name. */
const NAMELESS = "Unnamed device";

export function DevicesOnPhone({
  phone,
  view,
  own,
  failed,
  here,
  busy,
  disabled,
  why,
  said,
  onSeen,
  tested,
  onChoose,
  onRename,
  onRemove,
  onTest,
}: {
  /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Null until the first read. */
  view: PushView | null;
  /** The id of this browser's subscription; null when it has none, or before it is known. */
  own: string | null;
  /** Why there is no list to show. */
  failed: ReactNode;
  /** Whether this device gets alerts, and the button that changes it. */
  here: ReactNode;
  /** What is running: one thing at a time, since each changes the same list. */
  busy: string | null;
  disabled: boolean;
  why: string | null;
  /** The last answer, and what it is about: "here", "list" or a device's id. */
  said: { where: string; line: { ok: boolean; text: string } | null } | null;
  /** The answer about this device was read, and its sheet is closed. */
  onSeen: (id: string) => void;
  tested: TestResult | null;
  /** Each answers whether it was done, so a refusal keeps what was typed or ticked. */
  onChoose: (id: string, patch: ChoicePatch) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  /** The third is where a refusal is said. */
  onRemove: (id: string, name: string, refused: string) => Promise<boolean>;
  onTest: () => void;
}) {
  const tf = useTimeFormat();
  const sheet = useDetailSheet(SHEET);
  // Here and not in the sheet: a stray tap beside it closes it, and that must not cost the ticks.
  const [drafts, setDrafts] = useState<Readonly<Record<string, ChoiceDraft>>>({});
  /** The name being typed, and whose. */
  const [typed, setTyped] = useState<{ id: string; name: string } | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const outcomes = useRef<HTMLDivElement>(null);

  const entries = view === null ? [] : devicesByNeed(view, own);
  const kinds = view?.kinds;
  const shown = sheet.isOpen ? sheet.record : null;
  /** What is in front now, for an answer that comes later. */
  const showing = useRef({ shown, view: sheet.view });
  useEffect(() => {
    showing.current = { shown, view: sheet.view };
  }, [shown, sheet.view]);

  const patchOf = (draft: ChoiceDraft): ChoicePatch | null => (kinds === undefined ? null : choicePatch(kinds, draft.before, draft.after));
  // One of a device that has left the list can never be saved, so it holds nothing.
  const unsaved = entries.filter(({ id }) => drafts[id] !== undefined && patchOf(drafts[id]) !== null);
  const dirty = unsaved.length > 0;
  useEffect(() => (dirty ? holdDraft() : undefined), [dirty]);
  const drop = (id: string): void => setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([one]) => one !== id)));

  // The page's last lines: what a test did would otherwise land under the bottom bar.
  useEffect(() => {
    if (tested !== null) outcomes.current?.scrollIntoView({ block: "nearest" });
  }, [tested]);

  // Removed from another page: nothing is left to say or to do. Not before a read says so.
  const { close } = sheet;
  const gone = shown !== null && view !== null && !entries.some(({ id }) => id === shown);
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);

  /** An answer goes with the sheet it was read in, but not with one that closed by itself: a refusal because the device is gone was read by nobody. */
  const leave = useRef({ gone, onSeen });
  useEffect(() => {
    leave.current = { gone, onSeen };
  });
  useEffect(() => (shown === null ? undefined : () => void (!leave.current.gone && leave.current.onSeen(shown))), [shown]);

  const locked = busy !== null || disabled;
  const named = (id: string): string | undefined => view?.devices.find((device) => device.id === id)?.name;
  const line = (id: string): ReactNode =>
    said?.where === id &&
    said.line !== null && (
      // A long refusal scrolls in its own box: the buttons under it stay in reach.
      <div className="max-h-[30dvh] w-full overflow-y-auto overscroll-contain">
        <AnswerLine answer={said} className={cn("text-xs [overflow-wrap:anywhere]", said.line.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>
          {said.line.text}
        </AnswerLine>
      </div>
    );
  /** What a sheet's command answered, over its buttons, and why they are off. In the view in front only: the first stays drawn under the second. */
  const answer = (id: string, inView: string | null): ReactNode =>
    sheet.view === inView && (
      <>
        {why !== null && <p className={cn("w-full text-xs", TONE_TEXT.warn)}>{why}</p>}
        {line(id)}
      </>
    );

  const removeView = (id: string, name: string, mine: boolean): SheetView => {
    const running = busy === id || (mine && busy === "off");
    return {
      title: mine ? "Turn off and remove this device?" : `Remove ${name}?`,
      body: (
        <p className="text-sm">
          {mine ? "Alerts stop on this device, and it leaves the list." : "The host sends it no more alerts. To get them there again, open this page on that device and turn them on."}
        </p>
      ),
      foot: (
        <>
          {answer(id, REMOVE)}
          <div className="flex w-full gap-2">
            <Button variant="outline" className="h-11" disabled={running} onClick={sheet.back}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal"
              // This browser's own can always go: it stops the alerts in the browser first.
              disabled={busy !== null || (disabled && !mine)}
              onClick={() => {
                void onRemove(id, name, id).then((removed) => {
                  if (removed && showing.current.shown === id) sheet.close();
                });
              }}
            >
              {running ? "Removing…" : mine ? "Turn off and remove" : "Remove it"}
            </Button>
          </div>
        </>
      ),
    };
  };
  const removeButton = (mine: boolean): ReactNode => (
    <Button variant="ghost" className={cn(BUTTON, TONE_TEXT.bad)} disabled={busy !== null || (disabled && !mine)} onClick={() => sheet.show(REMOVE)}>
      <Trash2 />
      Remove…
    </Button>
  );

  const chooseView = ({ id, device }: Extract<ListedDevice, { kind: "device" }>): SheetView | null => {
    if (kinds === undefined || device.choices === undefined) return null;
    // From the first tick on it stands still: a poll must not undo one.
    const draft = drafts[id] ?? newDraft(device.choices);
    const patch = patchOf(draft);
    const noProject = noProjectLeft(patch);
    const canSave = patch !== null && !noProject && !locked;
    const backOut = (): void => {
      if (showing.current.shown === id && showing.current.view === CHOOSE) sheet.back();
    };
    return {
      title: `Alerts for ${device.name}`,
      form: true,
      body: (
        <ChoicesOnPhone
          form={CHOOSE_FORM}
          name={device.name}
          kinds={kinds}
          projects={view?.projects ?? null}
          noProject={noProject}
          draft={draft}
          busy={busy !== null}
          onDraft={(next) => setDrafts((all) => ({ ...all, [id]: next }))}
          onSubmit={() => {
            if (!canSave) return;
            void onChoose(id, patch).then((saved) => {
              if (!saved) return;
              drop(id);
              backOut();
            });
          }}
        />
      ),
      foot: (
        <>
          {answer(id, CHOOSE)}
          <div className="flex w-full gap-2">
            <Button
              variant="outline"
              className="h-11 flex-1"
              disabled={busy !== null}
              onClick={() => {
                drop(id);
                backOut();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" form={CHOOSE_FORM} className="h-11 flex-1" disabled={!canSave}>
              {busy === id ? "Saving…" : "Save"}
            </Button>
          </div>
        </>
      ),
    };
  };

  const deviceSheet = (entry: ListedDevice): SheetRecord => {
    const { id } = entry;
    if (entry.kind === "broken") {
      return {
        title: NAMELESS,
        body: <DetailFields fields={[{ label: "Cannot be used", value: <span className={TONE_TEXT.warn}>{entry.why}</span> }]} />,
        foot: (
          <>
            {answer(id, null)}
            {removeButton(false)}
          </>
        ),
        views: { [REMOVE]: removeView(id, "the device that could not be used", false) },
      };
    }
    const { device } = entry;
    const { last } = device;
    const chosen = choicesText(kinds, device.choices);
    const choose = chooseView(entry);
    const name = typed?.id === id ? typed.name : null;
    const canRename = name !== null && name.trim() !== "" && !locked;
    const fields: { label: string; value: ReactNode }[] = [];
    if (last !== null && !last.ok) fields.push({ label: "Last failure", value: <span className={TONE_TEXT.bad}>{last.why ?? "No reason given"}</span> });
    if (chosen !== null) fields.push({ label: "Alerts", value: <span className={cn(chosen.silent && TONE_TEXT.warn)}>{chosen.text}</span> });
    fields.push({ label: "Last sent", value: last === null ? "Nothing sent yet" : tf.stamp(last.at) }, { label: "Registered from", value: device.origin });
    return {
      title: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0">{device.name}</span>
          {entry.own && <Badge variant="outline">This device</Badge>}
        </span>
      ),
      body: (
        <div className="space-y-3">
          {name !== null && (
            <form
              id={RENAME_FORM}
              className="space-y-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                if (canRename) void onRename(id, name.trim()).then((renamed) => renamed && setTyped((now) => (now?.id === id ? null : now)));
              }}
            >
              <Label htmlFor="push-rename">New name</Label>
              <Input
                ref={nameField}
                id="push-rename"
                className="h-11"
                autoComplete="off"
                maxLength={MAX_DEVICE_NAME}
                value={name}
                disabled={busy !== null}
                onChange={(event) => setTyped({ id, name: event.target.value })}
              />
            </form>
          )}
          <DetailFields fields={fields} />
        </div>
      ),
      foot: (
        <>
          {answer(id, null)}
          {name !== null ? (
            <div className="flex w-full gap-2">
              <Button variant="outline" className="h-11 flex-1" disabled={busy !== null} onClick={() => setTyped(null)}>
                Cancel
              </Button>
              <Button type="submit" form={RENAME_FORM} className="h-11 flex-1" disabled={!canRename}>
                {busy === id ? "Saving…" : "Save"}
              </Button>
            </div>
          ) : (
            <>
              {unsaved.includes(entry) && <p className={cn("w-full text-xs", TONE_TEXT.warn)}>Your choice of alerts is not saved yet.</p>}
              {choose !== null && (
                <Button className={BUTTON} disabled={locked} onClick={() => sheet.show(CHOOSE)}>
                  <BellRing />
                  Choose alerts
                </Button>
              )}
              <Button
                variant="outline"
                className={BUTTON}
                disabled={locked}
                onClick={() => {
                  // Drawn and focused inside the tap: an iPhone raises its keyboard for no later focus.
                  flushSync(() => setTyped({ id, name: device.name }));
                  nameField.current?.focus();
                }}
              >
                <Pencil />
                Rename
              </Button>
              <div className="mt-1 w-full border-t pt-3">{removeButton(entry.own)}</div>
            </>
          )}
        </>
      ),
      views: { [REMOVE]: removeView(id, device.name, entry.own), ...(choose !== null && { [CHOOSE]: choose }) },
    };
  };

  const warning = view === null ? null : alertsWarning(view);
  // An answer whose sheet was closed before it came is said over the list, with the name it is about.
  const homeless = said !== null && said.line !== null && said.where !== "here" && said.where !== shown ? said : null;

  return (
    <>
      {phone && (
        <div className="space-y-5">
          <PageHelp>{HERE_BLURB}</PageHelp>
          <PageHelp>{LIST_BLURB}</PageHelp>
          {failed ?? (
            <>
              {warning !== null && (
                <p className={cn("flex text-xs", TONE_TEXT.warn)}>
                  <NoticeWords>{warning}</NoticeWords>
                </p>
              )}
              <section aria-label="This device" className="space-y-2">
                <h3 className="text-sm font-semibold">This device</h3>
                {here}
              </section>
              <section aria-label="All devices" className="space-y-3">
                <h3 className="text-sm font-semibold">All devices</h3>
                {homeless !== null && (
                  <AnswerLine answer={homeless} className={cn("text-xs [overflow-wrap:anywhere]", homeless.line!.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>
                    {[named(homeless.where), homeless.line!.text].filter(Boolean).join(": ")}
                  </AnswerLine>
                )}
                {unsaved.length > 0 && shown === null && (
                  <p className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.warn)}>Alerts chosen and not saved yet: {unsaved.map(({ id }) => named(id)).join(", ")}.</p>
                )}
                {view === null ? (
                  <div data-page-bleed className="border-y">
                    {/* The first and last row get back the padding a list inside a card does without. */}
                    <SkeletonRows count={4} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
                  </div>
                ) : entries.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No device gets alerts yet. Open this page on a phone or desktop and turn them on there.</p>
                ) : (
                  <div data-page-bleed className="border-y">
                    <RecordList
                      groups={[{ items: entries }]}
                      itemKey={({ id }) => id}
                      render={(entry) => (
                        <RecordRow
                          className="px-4"
                          title={entry.kind === "broken" ? NAMELESS : entry.device.name}
                          value={entry.kind === "device" && entry.own ? "This device" : undefined}
                          status={deviceMark(entry, kinds) ?? undefined}
                          facts={[deviceFact(entry, kinds)]}
                          {...sheet.row(entry.id)}
                        />
                      )}
                    />
                  </div>
                )}
                {why !== null && <p className={cn("text-xs", TONE_TEXT.warn)}>{why}</p>}
                <Button variant="outline" className={BUTTON} disabled={view === null || view.devices.length === 0 || locked} onClick={onTest}>
                  <Send />
                  {busy === "test" ? "Sending…" : "Send test"}
                </Button>
                {tested !== null && (
                  <div ref={outcomes} className="scroll-mb-28">
                    <TestOutcomes tested={tested} />
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}
      <DetailSheet sheet={sheet} find={(id) => (view === null ? undefined : (entries.find((entry) => entry.id === id) ?? null))}>
        {deviceSheet}
      </DetailSheet>
    </>
  );
}
