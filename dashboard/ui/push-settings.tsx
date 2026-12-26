/**
 * The Factory's Notifications page (#872): push alerts on and off for the
 * browser in hand, and every device the host sends them to. On a phone the
 * list is `push-settings-phone.tsx`; what turns alerts on and sends a change
 * is here for both.
 *
 * The devices belong to the host, so the page needs no project. Nothing here
 * asks for permission or subscribes but a tap on "Turn on alerts".
 */
import { useEffect, useState, type ReactNode } from "react";
import { BellRing, MonitorSmartphone, Pencil, Send, Smartphone } from "lucide-react";

import type { PushDeviceRequest, PushDeviceResult, PushDeviceView, PushView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Confirming } from "./agents";
import { useCommand } from "./command";
import { plainNotice, type CommandError } from "./command-model";
import { readAnswer, settleWrite } from "./form-draft-session";
import { FormSection } from "./form-section";
import { SkeletonLines, SkeletonRows } from "./loading";
import { useOldData } from "./page-frame";
import { oldDataOf } from "./page-frame-model";
import { askPermission, currentSubscription, readSurface, subscribe, unsubscribe, type CurrentSubscription } from "./push-browser";
import { ChoicesForm } from "./push-choices";
import { type DeviceEdits, useDeviceEdits } from "./push-edits";
import { alertsWarning, cannotTurnOn, choicesText, defaultName, deviceId, deviceState, HERE_BLURB, LIST_BLURB, MAX_DEVICE_NAME, newDraft, REPAIR_TEXT, sameKey, STORE_OUTDATED, storeOutdated, type Blocked, type ChoicePatch } from "./push-model";
import { type Said, SaidAt, TestOutcomes, type TestResult } from "./push-outcomes";
import { DevicesOnPhone } from "./push-settings-phone";
import { TONE_TEXT } from "./shell-parts";
import { DisabledTip } from "./tip";
import { usePush, useTimeFormat } from "./use-reads";

const PATH = "/api/push/devices";

/** `where` is for an answer that belongs somewhere else than what was asked for: a removal that was refused. */
type Line = { ok: boolean; text: string; where?: string } | null;

const readTest = (value: unknown): TestResult | null => {
  const answer = readAnswer<TestResult>(value);
  return Array.isArray(answer?.sent) && Array.isArray(answer.skipped) ? answer : null;
};

function refusalText(error: CommandError): string {
  if (error.kind !== STORE_OUTDATED) return plainNotice(error);
  const { why, fix } = storeOutdated();
  return `${why} ${fix}`;
}

export function PushSettings() {
  const phone = usePhone();
  const { read, refresh } = usePush();
  useOldData(oldDataOf(read));
  const command = useCommand(PATH);
  const [facts, setFacts] = useState(readSurface);
  /** Undefined until the browser has been asked. */
  const [subscription, setSubscription] = useState<CurrentSubscription | null | undefined>(undefined);
  const [registered, setRegistered] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);
  /** What is running ("on", "off", "test", or a device's id); one thing at a time, since each changes the same list. */
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<Said>(null);
  const [tested, setTested] = useState<TestResult | null>(null);
  // A failed poll after a good one keeps the last answer.
  const view: PushView | null = read.state === "loading" ? null : read.data;

  const edits = useDeviceEdits(view);

  const lookUp = async () => setSubscription(await currentSubscription());
  useEffect(() => void lookUp(), []);

  // The read has caught up with the registration, so from here the read decides.
  if (registered !== null && view?.devices.some(({ id }) => id === registered)) setRegistered(null);

  const run = async (what: string, where: string, work: () => Promise<Line>) => {
    setBusy(what);
    setSaid(null);
    try {
      const line = await work();
      setSaid({ where: line?.where ?? where, line });
    } finally {
      setBusy(null);
    }
  };

  const change = async <T,>(request: PushDeviceRequest, answer: (value: unknown) => T | null) => {
    const settled = settleWrite(await command.send(request), answer, refresh);
    if (settled !== null && !settled.ok && settled.error.kind === STORE_OUTDATED) setOutdated(true);
    return settled;
  };
  const changed = (request: PushDeviceRequest) => change(request, readAnswer<PushDeviceResult>);

  const turnOn = async (asked: Promise<NotificationPermission>, { publicKey }: PushView): Promise<Line> => {
    const permission = await asked;
    const now = readSurface();
    setFacts(now);
    // Either is told in place of the button.
    if (now.permission === "denied" || publicKey === null) return null;
    if (permission !== "granted") return { ok: false, text: "The browser's question was closed without an answer, so alerts stay off. Turn them on again to be asked again." };
    const made = await subscribe(publicKey);
    if (!made.ok) {
      await lookUp();
      return { ok: false, text: made.why };
    }
    const id = await deviceId(made.endpoint);
    const settled = await changed({
      action: "register",
      endpoint: made.endpoint,
      keys: made.keys,
      name: defaultName(navigator.userAgent, facts),
      origin: window.location.origin,
    });
    if (settled?.ok) setRegistered(id);
    await lookUp();
    if (settled === null) return null;
    if (settled.ok) return { ok: true, text: "Send a test below to see one arrive." };
    // An outdated store is told in place of the button.
    return settled.error.kind === STORE_OUTDATED ? null : { ok: false, text: refusalText(settled.error) };
  };

  const turnOff = async (id: string): Promise<Line> => {
    // The browser first, so alerts stop here even when the host cannot be reached.
    const stopped = await unsubscribe();
    const settled = await changed({ action: "remove", device: id });
    setRegistered(null);
    await lookUp();
    if (settled === null) return null;
    if (settled.ok) return { ok: true, text: "Alerts are off for this device." };
    const why = refusalText(settled.error);
    return { ok: false, text: stopped ? `Alerts are off here, but the host still lists this device: ${why}` : `Alerts could not be turned off: ${why}` };
  };

  /** Whether it was renamed, so a refusal leaves what was typed. */
  const rename = async (id: string, name: string): Promise<boolean> => {
    let renamed = false;
    await run(id, id, async () => {
      const settled = await changed({ action: "rename", device: id, name });
      renamed = settled?.ok === true;
      return settled && (settled.ok ? { ok: true, text: `Renamed to ${name}.` } : { ok: false, text: refusalText(settled.error) });
    });
    return renamed;
  };

  /** Whether it was saved, so a refusal leaves what was ticked. */
  const choose = async (id: string, patch: ChoicePatch): Promise<boolean> => {
    let saved = false;
    await run(id, id, async () => {
      const settled = await changed({ action: "choose", device: id, ...patch });
      saved = settled?.ok === true;
      return settled && (settled.ok ? { ok: true, text: "Saved. The next alert follows it." } : { ok: false, text: refusalText(settled.error) });
    });
    return saved;
  };

  /** Whether it was removed. A refusal is said at the list, or in the sheet it was asked from. */
  const remove = async (id: string, name: string, refusalAt = "list"): Promise<boolean> => {
    let removed = false;
    const own = id === subscription?.id;
    await run(own ? "off" : id, "list", async () => {
      let line: Line;
      if (own) line = await turnOff(id);
      else {
        const settled = await changed({ action: "remove", device: id });
        line = settled && (settled.ok ? { ok: true, text: `Removed ${name}.` } : { ok: false, text: refusalText(settled.error) });
      }
      removed = line?.ok === true;
      return line === null || line.ok ? line : { ...line, where: refusalAt };
    });
    return removed;
  };

  const sendTest = () =>
    run("test", "test", async () => {
      setTested(null);
      const settled = await change({ action: "test" }, readTest);
      if (settled?.ok) setTested(settled.answer);
      return settled === null || settled.ok ? null : { ok: false, text: refusalText(settled.error) };
    });

  const wide = phone ? "min-h-11 w-full" : undefined;
  const answerAt = (where: string): ReactNode => <SaidAt said={said} where={where} />;
  const unread = read.state === "error" && view === null ? <p className={cn("text-xs", TONE_TEXT.bad)}>{read.message}</p> : null;

  /** The sentence and the button of this device; a phone's button is as wide as the page. */
  const here = (): ReactNode => {
    if (unread !== null) return unread;
    if (view === null || subscription === undefined) return <SkeletonLines count={2} />;
    const { publicKey } = view;
    const state = deviceState({
      subscription: subscription && { id: subscription.id, sameKey: publicKey !== null && sameKey(subscription.serverKey, publicKey) },
      view,
      registered,
    });
    const blocked = cannotTurnOn(facts, view);
    if (blocked !== null) return <BlockedText blocked={blocked} />;
    if (state.kind === "on") {
      return (
        <div className={phone ? "space-y-3" : "flex flex-wrap items-center justify-between gap-3"}>
          <p className="text-sm font-medium">Alerts are on for this device</p>
          {/* Not locked with the command: turning off works in the browser alone. */}
          <Button size="sm" variant="outline" className={wide} disabled={busy !== null} onClick={() => void run("off", "here", () => turnOff(state.id))}>
            {busy === "off" ? "Turning off…" : "Turn off"}
          </Button>
        </div>
      );
    }
    if (outdated) return <BlockedText blocked={storeOutdated()} />;
    const disabled = busy !== null || command.disabled;
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {state.repair === null ? "Alerts are off for this device. Your browser will ask whether to allow them." : REPAIR_TEXT[state.repair]}
        </p>
        <DisabledTip why={command.why} disabled={disabled} className={wide}>
          <Button
            size="sm"
            className={wide}
            disabled={disabled}
            onClick={() => {
              // First, before any state or await: see `askPermission`.
              const asked = askPermission();
              void run("on", "here", () => turnOn(asked, view));
            }}
          >
            {busy === "on" ? "Turning on…" : "Turn on alerts"}
          </Button>
        </DisabledTip>
      </div>
    );
  };

  const list = (): ReactNode => {
    if (unread !== null) return unread;
    if (view === null) return <SkeletonRows count={2} />;
    const warning = alertsWarning(view);
    const none = view.devices.length === 0;
    const testLocked = none || busy !== null || command.disabled;
    const row = { busy: busy !== null, disabled: command.disabled, why: command.why };
    return (
      <div className="space-y-4">
        {warning !== null && <p className={cn("text-xs break-words", TONE_TEXT.warn)}>{warning}</p>}
        {none && view.malformed.length === 0 ? (
          <p className="text-sm text-muted-foreground">No device gets alerts yet. Open this page on a phone or desktop and turn them on there.</p>
        ) : (
          <ul className="divide-y">
            {view.devices.map((device) => (
              <DeviceRow
                key={device.id}
                {...row}
                device={device}
                own={device.id === subscription?.id}
                edits={edits}
                kinds={view.kinds}
                projects={view.projects}
                onChoose={(patch) => choose(device.id, patch)}
                onRename={(name) => rename(device.id, name)}
                onRemove={() => void remove(device.id, device.name)}
                answer={answerAt(device.id)}
              />
            ))}
            {view.malformed.map(({ id, why }) => (
              <li key={id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-sm font-medium">A device that cannot be used</p>
                  <p className="text-xs break-words text-muted-foreground">{why}</p>
                </div>
                <Confirming label="Remove" confirm="Remove it" busy={row.busy} unavailable={row.disabled} why={row.why} onConfirm={() => void remove(id, "the device that could not be used")} />
              </li>
            ))}
          </ul>
        )}
        <DisabledTip why={command.why ?? (none ? "No device to send to yet" : null)} disabled={testLocked}>
          <Button size="sm" variant="outline" disabled={testLocked} onClick={() => void sendTest()}>
            <Send className="size-3.5" />
            {busy === "test" ? "Sending…" : "Send test"}
          </Button>
        </DisabledTip>
        {answerAt("list")}
        {answerAt("test")}
        {tested !== null && <TestOutcomes tested={tested} />}
      </div>
    );
  };

  return (
    <section className="space-y-8" aria-label="Notifications">
      {/* At both widths: its sheet stays open on a phone turned on its side. */}
      <DevicesOnPhone
        phone={phone}
        view={view}
        own={subscription?.id ?? null}
        failed={unread}
        here={
          <>
            {here()}
            {answerAt("here")}
          </>
        }
        edits={edits}
        busy={busy}
        disabled={command.disabled}
        why={command.why}
        said={said}
        onSeen={(id) => setSaid((last) => (last?.where === id ? null : last))}
        tested={tested}
        onChoose={choose}
        onRename={rename}
        onRemove={remove}
        onTest={() => void sendTest()}
      />
      {!phone && (
        <>
          <FormSection title="This device" blurb={HERE_BLURB} icon={Smartphone}>
            <div className="space-y-3">
              {here()}
              {answerAt("here")}
            </div>
          </FormSection>
          <FormSection title="All devices" blurb={LIST_BLURB} icon={MonitorSmartphone}>
            {list()}
          </FormSection>
        </>
      )}
    </section>
  );
}

function BlockedText({ blocked }: { blocked: Blocked }) {
  return (
    // A status, since it can take the button's place under the operator's finger.
    <div role="status" className="space-y-1 text-sm break-words">
      <p className="font-medium">{blocked.why}</p>
      <p className="text-muted-foreground">{blocked.fix}</p>
    </div>
  );
}

function DeviceRow({
  device,
  kinds,
  projects,
  own,
  edits,
  busy,
  disabled,
  why,
  onChoose,
  onRename,
  onRemove,
  answer,
}: {
  device: PushDeviceView;
  kinds: PushView["kinds"];
  projects: PushView["projects"];
  /** This is the browser the page is open in. */
  own: boolean;
  edits: DeviceEdits;
  busy: boolean;
  disabled: boolean;
  why: string | null;
  onChoose: (patch: ChoicePatch) => Promise<boolean>;
  onRename: (name: string) => Promise<boolean>;
  onRemove: () => void;
  answer: ReactNode;
}) {
  const tf = useTimeFormat();
  /** The name being typed; null while the row is not being renamed. */
  const typed = edits.names[device.id] ?? null;
  const setTyped = (name: string | null): void => edits.setName(device.id, name);
  const draft = edits.drafts[device.id];
  // Open at once on a choice that a phone, now on its side, had begun.
  const [choosing, setChoosing] = useState(draft !== undefined);
  const chosen = choicesText(kinds, device.choices);
  const name = typed?.trim() ?? "";
  const canSave = name !== "" && !busy && !disabled;
  const { last } = device;
  return (
    <li className="space-y-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-0.5 text-xs text-muted-foreground">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
            <span className="min-w-0 break-words">{device.name}</span>
            {own && <Badge variant="outline">This device</Badge>}
          </p>
          <p className="break-all">Registered from {device.origin}</p>
          <p>{last === null ? "Nothing sent yet" : `Last sent ${tf.stamp(last.at)}`}</p>
          {chosen !== null && <p className={cn("break-words", chosen.silent && TONE_TEXT.warn)}>{chosen.text}</p>}
          {last !== null && !last.ok && <p className={cn("break-words", TONE_TEXT.bad)}>Last failure: {last.why ?? "no reason given"}</p>}
        </div>
        {typed === null && !choosing && (
          <div className="flex flex-wrap items-center gap-2">
            {chosen !== null && (
              <DisabledTip why={why} disabled={busy || disabled}>
                <Button size="sm" variant="outline" disabled={busy || disabled} onClick={() => setChoosing(true)}>
                  <BellRing className="size-3.5" />
                  Choose alerts
                </Button>
              </DisabledTip>
            )}
            <DisabledTip why={why} disabled={busy || disabled}>
              <Button size="sm" variant="outline" disabled={busy || disabled} onClick={() => setTyped(device.name)}>
                <Pencil className="size-3.5" />
                Rename
              </Button>
            </DisabledTip>
            {/* This browser's own row can always go: it stops the alerts in the browser first. */}
            <Confirming label="Remove" confirm={own ? "Turn off and remove" : "Remove it"} busy={busy} unavailable={disabled && !own} why={why} onConfirm={onRemove} />
          </div>
        )}
      </div>
      {typed !== null && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) void onRename(name).then((renamed) => renamed && setTyped(null));
          }}
        >
          <Input
            className="h-8 w-64 max-w-full"
            aria-label={`New name for ${device.name}`}
            value={typed}
            maxLength={MAX_DEVICE_NAME}
            autoFocus
            disabled={busy}
            onChange={(event) => setTyped(event.target.value)}
          />
          <DisabledTip why={why} disabled={!canSave}>
            <Button type="submit" size="sm" disabled={!canSave}>
              Save
            </Button>
          </DisabledTip>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setTyped(null)}>
            Cancel
          </Button>
        </form>
      )}
      {choosing && kinds !== undefined && device.choices !== undefined && (
        <ChoicesForm device={device} draft={draft ?? newDraft(device.choices)} onDraft={(next) => edits.setDraft(device.id, next)} kinds={kinds} projects={projects ?? null} busy={busy} disabled={disabled} why={why} onSave={onChoose} onClose={() => (edits.setDraft(device.id, null), setChoosing(false))} />
      )}
      {answer}
    </li>
  );
}
