import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, CircleCheck, CircleDashed, CircleX, LoaderCircle, RefreshCw, Wrench } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { DOCTOR_DISABLE_REPAIR as DISABLE, type DoctorAction, type DoctorCheckView, type DoctorPluginView, type DoctorView } from "../contracts";
import {
  checkOutcomes,
  checkRepairs,
  disableOffer,
  doctorPresence,
  fixAllCount,
  fixAllLabel,
  mergeDoctorView,
  plural,
  repairHistory,
  repairKey,
  repairLabelsOf,
  type CheckOutcome,
  type RepairHistory,
  type RepairLabels,
  type Tone,
} from "./doctor-model";
import { AnswerLine, CommandNotice, send, useCommandAvailability } from "./command";
import { noticeText, type CommandError } from "./command-model";
import { readAnswer, settleResult } from "./form-draft-session";
import type { PluginsRead } from "./loop-folds-model";
import { Tip } from "./tip";

const TONE_TEXT: Record<Tone, string> = {
  good: "text-status-good",
  bad: "text-status-bad",
  warn: "text-status-warn",
  neutral: "text-muted-foreground",
};

const STATUS_ICON: Record<DoctorCheckView["status"], { icon: typeof CircleCheck; tone: Tone; word: string }> = {
  pass: { icon: CircleCheck, tone: "good", word: "passed" },
  fail: { icon: CircleX, tone: "bad", word: "failed" },
  skipped: { icon: CircleDashed, tone: "neutral", word: "not checked" },
};

interface Request {
  action: DoctorAction;
  plugin?: string;
  check?: string;
  repair?: string;
  confirm?: boolean;
}

/** Why the last request of the doctor failed; nothing when it did not. */
export function DoctorFailure({ failure }: { failure: PluginDoctorState["failure"] }) {
  if (failure === null) return null;
  if (failure.unasked) return <div className={FAILED_BOX}>Fix: {noticeText(failure.error)}</div>;
  return (
    <AnswerLine className={FAILED_BOX}>
      Fix: <CommandNotice error={failure.error} />
    </AnswerLine>
  );
}

/** Sends one repair of a plugin's check, and after the plugin is turned off asks again, so its panel goes. */
export async function sendRepair(ask: PluginDoctorState["ask"], plugin: string, check: string, repair: string): Promise<void> {
  const answer = await ask({ action: "repair", plugin, check, repair, ...(repair === DISABLE ? { confirm: true } : {}) }, busyKey(plugin, check, repair));
  if (repair === DISABLE && answer?.steps[0]?.result === "repaired") void ask({ action: "diagnose" }, "diagnose");
}

const FAILED_BOX = "rounded-md border border-status-bad/40 px-3 py-2 text-xs text-status-bad";

/** The plugin doctor's answers and the way to ask it, from `usePluginDoctor`. */
export interface PluginDoctorState {
  /** What a page needs to say of the plugins without drawing them. */
  read: PluginsRead;
  /** `unasked`: from the diagnosis the page runs by itself, which answers no press. */
  failure: { error: CommandError; unasked: boolean } | null;
  busy: string | null;
  /** Which plugin the newest steps belong to: a diagnosis carries none. */
  stepsOf: string | null;
  labels: RepairLabels;
  ask: (request: Request, key: string) => Promise<DoctorView | null>;
}

/**
 * Asks the plugin doctor once for the loop, as soon as the page has `wanted`
 * it. The page holds this and `PluginDoctor` only draws it, so a panel that
 * comes and goes (a phone's fold) asks nothing again and loses no answer. It
 * does not wait for that fold to open: the answer is what the closed row says.
 */
export function usePluginDoctor({ loop, plugins, wanted }: { loop: string; plugins: readonly string[] | null; wanted: boolean }): PluginDoctorState {
  const [view, setView] = useState<DoctorView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<PluginDoctorState["failure"]>(null);
  const [stepsOf, setStepsOf] = useState<string | null>(null);
  const labels = useRef<RepairLabels>(new Map());
  const { disabled } = useCommandAvailability("/api/doctor");
  const presence = doctorPresence(plugins, !disabled);

  const ask = useCallback(
    async (request: Request, key: string, unasked = false) => {
      setBusy(key);
      setFailure(null);
      try {
        const result = await send<DoctorView>("/api/doctor", { loop, ...request });
        // A server without the doctor mounted (the preview's) has no panel to show.
        if (!result.ok && request.action === "diagnose" && (result.error.status === 404 || result.error.status === 405)) return null;
        // The shared settle step (#336): a cancel shows nothing, an empty answer is an error, never a quiet panel.
        // No re-read to start: the doctor's answer is its read (each diagnosis is recorded), and a refused
        // repair keeps the last diagnosis on screen until the operator asks again.
        const settled = settleResult(result, readAnswer<DoctorView>);
        if (settled === null) return null;
        if (!settled.ok) {
          setFailure({ error: settled.error, unasked });
          return null;
        }
        const body = settled.answer;
        labels.current = repairLabelsOf(body, labels.current);
        setStepsOf(request.action === "diagnose" ? null : (request.plugin ?? null));
        setView((previous) => mergeDoctorView(previous, body, request.action === "diagnose" ? null : (request.plugin ?? null)));
        return body;
      } finally {
        setBusy(null);
      }
    },
    [loop],
  );

  // Once per loop: every diagnosis is recorded in the loop's repair history,
  // so an effect run twice (StrictMode does) must not ask twice.
  // Before the paint, so the line that says it is checking is there from the
  // first frame and does not push what is under it.
  const asked = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!wanted || disabled || asked.current === loop) return;
    asked.current = loop;
    setView(null);
    void ask({ action: "diagnose" }, "diagnose", true);
  }, [loop, ask, disabled, wanted]);

  return {
    read: { presence, view, failed: failure !== null, checking: busy === "diagnose" },
    failure,
    busy,
    stepsOf,
    labels: labels.current,
    ask,
  };
}

/**
 * Fix: one panel per enabled plugin that has a doctor, naming which of its
 * checks failed and offering the repair that fits each. Absent entirely when
 * no plugin is enabled for the project — plugins are off by default.
 *
 * The page asks the harness's plugin doctor and nothing else; what the checks
 * are and what each repair does arrive in its answer. A repair here never
 * holds, stops or slows the loop — the loop's controls do not go through any
 * plugin.
 *
 * The doctor runs on the machine, can take minutes and edits its config, so
 * where its route is not offered (the remote page) the page asks nothing: it
 * says, in one line, that the checks run locally — and only for a project
 * whose config enables a plugin (`plugins`, off the snapshot). Every request
 * goes through the command module.
 */
export function PluginDoctor({ doctor }: { doctor: PluginDoctorState }) {
  const { failure, busy, stepsOf, labels, ask } = doctor;
  const { presence, view, checking } = doctor.read;

  if (presence.kind === "hidden") return null;
  if (presence.kind === "remote") return <RemoteFix plugins={presence.plugins} />;
  if (view === null && failure === null) {
    // Only while the first diagnosis is in flight: a server without the doctor
    // (404/405) answers with nothing to show, and the line must go with it.
    return presence.placeholder === null || !checking ? null : (
      <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground" data-doctor-checking>
        <LoaderCircle className="size-3.5 animate-spin" />
        {presence.placeholder}
      </p>
    );
  }
  if (view !== null && view.problem === null && view.plugins.length === 0) return null;

  return (
    <div className="space-y-4">
      <DoctorFailure failure={failure} />
      {view?.problem != null && (
        <p className="rounded-md border border-status-warn/40 px-3 py-2 text-xs text-status-warn">
          The plugin doctor could not be read: {view.problem}
        </p>
      )}
      {view?.plugins.map((plugin) => (
        <PluginPanel
          key={plugin.plugin}
          plugin={plugin}
          view={view}
          labels={labels}
          stepsHere={stepsOf === plugin.plugin}
          busy={busy}
          onDiagnose={() => void ask({ action: "diagnose" }, "diagnose")}
          onFixAll={() => void ask({ action: "fix-all", plugin: plugin.plugin }, `fix-all:${plugin.plugin}`)}
          onRepair={(check, repair) => void sendRepair(ask, plugin.plugin, check, repair)}
        />
      ))}
    </div>
  );
}

/** The busy key of one repair's request. */
export const busyKey = (plugin: string, check: string, repair: string): string => `repair:${repairKey(plugin, check, repair)}`;

/** The remote page cannot ask the doctor: one line, for a project that has a plugin to check. */
function RemoteFix({ plugins }: { plugins: string }) {
  return (
    <p className="flex items-center gap-2 px-1 text-xs text-muted-foreground" data-remote-fix>
      <Wrench className="size-3.5" />
      Plugin doctor ({plugins}): checks and repairs run on the local dashboard.
    </p>
  );
}

function PluginPanel({
  plugin,
  view,
  labels,
  stepsHere,
  busy,
  onDiagnose,
  onFixAll,
  onRepair,
}: {
  plugin: DoctorPluginView;
  view: DoctorView;
  labels: RepairLabels;
  /** The view's steps answer this plugin's repair or Fix all. */
  stepsHere: boolean;
  busy: string | null;
  onDiagnose: () => void;
  onFixAll: () => void;
  onRepair: (check: string, repair: string) => void;
}) {
  const failing = plugin.checks.filter((check) => check.status === "fail");
  const fixable = fixAllCount(plugin);
  const [showHistory, setShowHistory] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const history = repairHistory(view.history, plugin.plugin, labels, Date.now());
  const outcomes = stepsHere ? checkOutcomes(plugin.plugin, view.steps, labels) : new Map<string, CheckOutcome>();
  const disable = disableOffer(plugin);
  const working = busy !== null;

  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="flex items-center gap-2 text-sm max-md:col-span-2">
          <Wrench className="size-4 text-muted-foreground" />
          Fix · {plugin.title} plugin
        </CardTitle>
        <CardDescription className="text-xs max-md:col-span-2">
          {plugin.problem !== null
            ? "The plugin's doctor did not answer."
            : stepsHere && view.stopped !== null
              ? <span className="text-status-warn">Fix all stopped: {view.stopped}</span>
              : failing.length === 0
                ? "Every check that could be asked passed."
                : `${plural(failing.length, "check")} failed. The loop's controls work either way.`}
        </CardDescription>
        {/* Under the text on a phone, where beside it they left the words a sliver. */}
        <CardAction className="flex gap-1.5 max-md:col-span-2 max-md:col-start-1 max-md:row-span-1 max-md:row-start-3 max-md:-ml-2 max-md:justify-self-start">
          <Button variant="ghost" size="xs" onClick={onDiagnose} disabled={working}>
            {busy === "diagnose" ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
            Re-check
          </Button>
          {fixable > 0 && (
            <Button size="xs" onClick={onFixAll} disabled={working}>
              {busy === `fix-all:${plugin.plugin}` ? <LoaderCircle className="animate-spin" /> : <Wrench />}
              {fixAllLabel(fixable)}
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4 px-5">
        {plugin.problem !== null && <p className="text-sm text-status-bad">{plugin.problem}</p>}
        <ol className="divide-y">
          {plugin.checks.map((check, index) => (
            <CheckRow
              key={check.id}
              check={check}
              index={index}
              plugin={plugin.plugin}
              outcome={outcomes.get(check.id) ?? null}
              busy={busy}
              onRepair={onRepair}
            />
          ))}
        </ol>

        <div>
          <Button
            variant="ghost"
            size="xs"
            className="-ml-2 text-muted-foreground"
            onClick={() => setShowHistory((value) => !value)}
            aria-expanded={showHistory}
          >
            <ChevronDown className={cn("transition-transform", showHistory && "rotate-180")} />
            Repair history ({history.count})
          </Button>
          {showHistory && (
            <div className="space-y-1 pt-1">
              <RepairRows history={history} />
            </div>
          )}
        </div>

        {disable !== null && (
          <div className="flex flex-wrap items-center gap-x-1 border-t pt-3 text-xs text-muted-foreground">
            Not using {plugin.title} here?
            <button
              type="button"
              className="text-status-bad underline-offset-2 hover:underline disabled:opacity-60 max-md:min-h-8"
              disabled={working}
              onClick={() => setConfirmDisable(true)}
            >
              {busy === busyKey(plugin.plugin, disable.check, DISABLE) ? "Disabling…" : disable.label}
            </button>
            <Dialog open={confirmDisable} onOpenChange={setConfirmDisable}>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Disable the {plugin.title} plugin?</DialogTitle>
                  <DialogDescription>
                    This turns it off in the project&apos;s .ralph/config.json. The loop keeps running without it, and this panel goes away.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      setConfirmDisable(false);
                      onRepair(disable.check, DISABLE);
                    }}
                  >
                    Disable
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The repairs asked for before, newest first, and how many check-ups there were. */
export function RepairRows({ history }: { history: RepairHistory }) {
  return (
    <>
      {history.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No repairs yet.</p>
      ) : (
        <ul className="divide-y">
          {history.rows.map((row) => (
            <li key={row.key} className={cn("space-y-0.5 py-1.5", row.nested && "pl-4")}>
              <div className="flex flex-wrap items-center gap-x-3 text-xs">
                <span>{row.what}</span>
                <span className={TONE_TEXT[row.tone]}>{row.result}</span>
                <Tip content={row.at}>
                  <span className="ml-auto text-muted-foreground">{row.when}</span>
                </Tip>
              </div>
              {row.why && <p className="text-xs break-words text-muted-foreground">{row.why}</p>}
            </li>
          ))}
        </ul>
      )}
      {history.checkups !== null && (
        <p className="text-xs text-muted-foreground">
          + {plural(history.checkups.count, "check-up")}, last {history.checkups.last}
        </p>
      )}
    </>
  );
}

export function CheckRow({
  check,
  index,
  plugin,
  outcome,
  busy,
  onRepair,
}: {
  check: DoctorCheckView;
  index: number;
  plugin: string;
  outcome: CheckOutcome | null;
  busy: string | null;
  onRepair: (check: string, repair: string) => void;
}) {
  const look = STATUS_ICON[check.status];
  const Icon = look.icon;
  const repairs = check.status === "fail" ? checkRepairs(check) : [];
  return (
    <li className="space-y-1.5 py-2.5 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2.5">
        <Icon className={cn("mt-0.5 size-4 shrink-0", TONE_TEXT[look.tone])} aria-label={look.word} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="text-xs text-muted-foreground tabular-nums">{index + 1}.</span>
            <span className="font-medium">{check.label}</span>
            <span className={cn("text-xs", TONE_TEXT[look.tone])}>{look.word}</span>
          </div>
          {outcome !== null && <p className={cn("text-xs break-words", TONE_TEXT[outcome.tone])}>{outcome.text}</p>}
          {check.detail && <p className="text-xs break-words text-muted-foreground">{check.detail}</p>}
          {repairs.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {repairs.map((repair) => {
                const key = busyKey(plugin, check.id, repair.id);
                return (
                  <Button
                    key={repair.id}
                    size="xs"
                    variant={repair.default ? "default" : "outline"}
                    disabled={busy !== null}
                    onClick={() => onRepair(check.id, repair.id)}
                  >
                    {busy === key && <LoaderCircle className="animate-spin" />}
                    {repair.label}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
