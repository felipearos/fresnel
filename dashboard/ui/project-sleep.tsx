/**
 * Sleep project / Wake project, in the project's top bar and in a project
 * tile's right-click menu in the rail, and the strip under the top bar that
 * says the project is asleep. A phone's top bar has neither: there Sleep is a
 * row of the Project page and Wake a button in the strip. Both read the same store entry
 * (`useProjectSleep`), so the toggle's refresh redraws the strip too.
 *
 * Sleeping asks first, because its effect outlasts the click: every agent
 * finishes its iteration, then waits until someone wakes the project. Waking
 * needs no confirmation; it only lets them go on. Local only, like the route:
 * the remote page reads nothing here and so draws nothing.
 */
import { createContext, useContext, useState } from "react";
import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ProjectSleepView } from "../contracts";
import { send, useCommand, useCommandAvailability } from "./command";
import { Loading } from "./loading";
import { NoticeWords } from "./page-frame";
import {
  asleepLine,
  settleToggle,
  SLEEP_EXPLANATION,
  sleepBody,
  sleepState,
  WAKE_BODY,
  wakeInstant,
  wakePreview,
  whyHint,
  type WakeChoice,
} from "./project-sleep-model";
import { LOCAL_ONLY } from "./remote-model";
import { toast } from "./toast";
import { shortTime } from "./time-format";
import { useProjectSleep, useTimeFormat, useTimeZone } from "./use-reads";
import { zoneLabel } from "./wake-time";
import { DisabledTip, Tip } from "./tip";

/** A project's sleep as the rail and the floor know it: asleep since when, why and until when, null awake, undefined unread. */
export type KnownSleep = { since: string; why: string | null; until: string | null } | null | undefined;

/** The dialog's wake choices, by the Select's value; "at" reveals a date-time field. */
const WAKE_OPTIONS: { value: string; label: string; choice: (local: string) => WakeChoice }[] = [
  { value: "never", label: "When I wake it", choice: () => ({ kind: "never" }) },
  { value: "in-1", label: "In 1 h", choice: () => ({ kind: "in", hours: 1 }) },
  { value: "in-4", label: "In 4 h", choice: () => ({ kind: "in", hours: 4 }) },
  { value: "in-8", label: "In 8 h", choice: () => ({ kind: "in", hours: 8 }) },
  { value: "tomorrow", label: "Tomorrow at 08:00", choice: () => ({ kind: "tomorrow" }) },
  { value: "at", label: "At…", choice: (local) => ({ kind: "at", local }) },
];

const wakeChoiceOf = (option: string, local: string): WakeChoice =>
  (WAKE_OPTIONS.find((entry) => entry.value === option) ?? WAKE_OPTIONS[0]!).choice(local);

/**
 * Every project's sleep for the rail and the floor's cards, from reads the
 * page already makes: the health read carries the other projects', and the
 * selected one's comes from the read its banner polls. `refresh` re-reads
 * both after a sleep or wake, so the moon moves at once.
 */
export interface ProjectSleeps {
  of: (project: string) => KnownSleep;
  refresh: () => void;
}
export const ProjectSleepsContext = createContext<ProjectSleeps>({ of: () => undefined, refresh: () => undefined });
export const useProjectSleeps = (): ProjectSleeps => useContext(ProjectSleepsContext);

/** What a sleep says once it lands: sleep is soft, so the toast says when it takes hold. */
const sleptToast = (project: string): void => {
  toast({
    tone: "info",
    title: `${project} is asleep`,
    description: "Agents finish their current iteration, then wait until you wake the project.",
    key: `sleep:${project}`,
  });
};

/**
 * The confirmation a sleep asks for, with its optional reason. Shared by the
 * top bar and a rail tile's menu; it posts to `project` by name, so a tile can
 * put to sleep a project the page is not showing.
 *
 * It also asks when the project wakes: when somebody wakes it, or by itself at a
 * time. That time is read in the zone the Time zone setting gives the page, so the
 * dialog names the zone and the instant before anything is sent.
 */
export function ProjectSleepDialog({
  project,
  open,
  onOpenChange,
  onSettled,
}: {
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After the sleep was asked for, whatever came of it: the rail and floor re-read. */
  onSettled?: () => void;
}) {
  const { refresh } = useProjectSleep(project);
  const command = useCommand("/api/sleep");
  const zone = useTimeZone();
  const [why, setWhy] = useState("");
  const [wakeOption, setWakeOption] = useState("never");
  const [wakeAt, setWakeAt] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const hint = whyHint(why);
  const choice = wakeChoiceOf(wakeOption, wakeAt);
  // The preview ticks only on a re-render; the instant sent is computed again at submit.
  const now = new Date();
  const wake = wakeInstant(choice, zone, now);
  const wakeValid = wake.ok;
  // The zone's offset AT the wake time: a wake past a DST change keeps the other one.
  const wakeAtInstant = wake.ok ? wake.until : null;
  const blocked = hint !== null || !wakeValid;

  const close = (): void => {
    setFailure(null);
    setWhy("");
    setWakeOption("never");
    setWakeAt("");
    onOpenChange(false);
  };
  const submit = async (): Promise<void> => {
    setFailure(null);
    const wake = wakeInstant(choice, zone, new Date());
    if (!wake.ok) {
      setFailure(wake.error);
      return;
    }
    const result = await command.send<ProjectSleepView>(sleepBody(why, wake.until), { project });
    // Read again whatever the answer: a failed write may still have landed.
    refresh();
    onSettled?.();
    const settled = settleToggle(true, result, wake.until === null ? null : wake.until.toISOString());
    // A cancelled request is the operator's own doing: no failure text, and the dialog stays open.
    if (settled === null) return;
    if (settled.ok) {
      sleptToast(project);
      close();
    } else setFailure(settled.message);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !command.pending && (next ? onOpenChange(true) : close())}>
      <DialogContent className="gap-4 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Put {project} to sleep?</DialogTitle>
          <DialogDescription>{SLEEP_EXPLANATION}</DialogDescription>
        </DialogHeader>
        <form
          id={`project-sleep-${project}`}
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!blocked) void submit();
          }}
        >
          <Label htmlFor={`project-sleep-why-${project}`}>Reason (optional)</Label>
          <Input
            id={`project-sleep-why-${project}`}
            value={why}
            placeholder="e.g. deploy freeze until Monday"
            onChange={(event) => setWhy(event.target.value)}
          />
          {hint !== null && <span className="text-xs text-status-warn">{hint}</span>}
          <Label htmlFor={`project-sleep-wake-${project}`} className="mt-2">
            Wake
          </Label>
          <Select value={wakeOption} onValueChange={setWakeOption}>
            <SelectTrigger id={`project-sleep-wake-${project}`} size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WAKE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {wakeOption === "at" && (
            <Input
              type="datetime-local"
              aria-label="Wake at"
              value={wakeAt}
              onChange={(event) => setWakeAt(event.target.value)}
            />
          )}
          <span className="text-xs text-muted-foreground">
            Times in {zoneLabel(zone, wakeAtInstant ?? now)}. <span className={wakeValid ? undefined : "text-status-warn"}>{wakePreview(choice, zone, now)}</span>
          </span>
          {failure !== null && <span className="text-xs text-status-bad">{failure}</span>}
        </form>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={command.pending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={`project-sleep-${project}`} size="sm" disabled={command.pending || command.disabled || blocked}>
            <Moon className="size-3.5" />
            {command.pending ? "Sleeping…" : "Sleep project"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Wake `project`, and say how it went in a toast: woken, or why not. Needs no
 * confirmation: it only lets the agents go on. Answers whether it woke.
 */
export async function wakeProject(project: string, refresh: () => void): Promise<boolean> {
  const result = await send<ProjectSleepView>("/api/sleep", WAKE_BODY, { project });
  refresh();
  const settled = settleToggle(false, result);
  // A cancelled request is the operator's own doing: no toast.
  if (settled === null) return false;
  toast(
    settled.ok
      ? { tone: "success", title: `${project} is awake`, description: "Agents go on with their next iteration.", key: `sleep:${project}` }
      : { tone: "error", title: `${project} did not wake`, description: settled.message, key: `sleep:${project}` },
  );
  return settled.ok;
}

/**
 * `compact` is the header's: awake, a quiet moon icon (the dialog still asks
 * first); asleep, the labelled Wake button, since that state is the one to see.
 */
export function ProjectSleepToggle({ project, compact = false }: { project: string; compact?: boolean }) {
  const tf = useTimeFormat();
  const { read, refresh } = useProjectSleep(project);
  const sleeps = useProjectSleeps();
  const state = sleepState(read, tf.stamp, tf.zone);
  const { disabled, why } = useCommandAvailability("/api/sleep");
  const [confirming, setConfirming] = useState(false);
  const [waking, setWaking] = useState(false);

  // Still reading: hold the button's place rather than pop it into the header
  // later. The remote page never reads (the route is local only), and a 404
  // stays hidden, so only a read in flight on this machine gets the placeholder.
  if (read.state === "loading" && why !== LOCAL_ONLY) {
    return (
      <Loading label="Checking sleep…">
        <Skeleton className="h-8 w-28" />
      </Loading>
    );
  }
  if (state.kind === "hidden") return null;
  if (state.kind === "unknown") {
    return (
      <Tip content={state.problem}>
        <span className="text-xs text-muted-foreground">Sleep unreadable</span>
      </Tip>
    );
  }
  if (state.kind === "asleep") {
    return (
      <DisabledTip why={why} disabled={waking || disabled}>
        <Tip content="Let every agent go on with its next iteration">
          <Button
            size="sm"
            variant="outline"
            disabled={waking || disabled}
            onClick={() => {
              setWaking(true);
              void wakeProject(project, () => {
                refresh();
                sleeps.refresh();
              }).then(() => setWaking(false));
            }}
          >
            <Sun className="size-3.5" />
            {waking ? "Waking…" : "Wake project"}
          </Button>
        </Tip>
      </DisabledTip>
    );
  }
  return (
    <>
      {compact ? (
        <DisabledTip why={why} disabled={disabled}>
          <Tip content="Sleep project: pause every agent at its next iteration boundary">
            <Button
              size="icon"
              variant="ghost"
              className="size-8 text-muted-foreground"
              disabled={disabled}
              aria-label="Sleep project"
              onClick={() => setConfirming(true)}
            >
              <Moon className="size-4" />
            </Button>
          </Tip>
        </DisabledTip>
      ) : (
        <DisabledTip why={why} disabled={disabled}>
          <Tip content="Pause every agent of the project at its next iteration boundary">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => setConfirming(true)}
            >
              <Moon className="size-3.5" />
              Sleep project
            </Button>
          </Tip>
        </DisabledTip>
      )}
      <ProjectSleepDialog project={project} open={confirming} onOpenChange={setConfirming} onSettled={sleeps.refresh} />
    </>
  );
}

/**
 * Sleep project… / Wake project in a rail tile's right-click menu. Mounted only
 * while the menu is open, so the rail does not poll every project's sleep; the
 * read starts when the menu opens. The confirmation and a failed wake are the
 * tile's to show, since the menu closes on a pick and takes this with it.
 */
export function ProjectSleepMenuItems({
  project,
  onSleep,
  onWake,
}: {
  project: string;
  onSleep: () => void;
  onWake: (refresh: () => void) => void;
}) {
  const tf = useTimeFormat();
  const { read, refresh } = useProjectSleep(project);
  const state = sleepState(read, tf.stamp, tf.zone);
  const { disabled, why } = useCommandAvailability("/api/sleep");
  // The remote page reads nothing here and offers nothing: the route is local only.
  if (disabled) return null;
  // A dashboard older than the route answers 404: nothing to offer.
  if (state.kind === "hidden" && read.state !== "loading") return null;
  return (
    <>
      <ContextMenuSeparator />
      {state.kind === "asleep" ? (
        <ContextMenuItem title={state.line} onSelect={() => onWake(refresh)}>
          <Sun />
          Wake project
        </ContextMenuItem>
      ) : (
        <ContextMenuItem
          disabled={state.kind !== "awake"}
          title={state.kind === "unknown" ? state.problem : (why ?? undefined)}
          onSelect={onSleep}
        >
          <Moon />
          {state.kind === "unknown" ? "Sleep unreadable" : state.kind === "hidden" ? "Checking sleep…" : "Sleep project…"}
        </ContextMenuItem>
      )}
    </>
  );
}

/**
 * Sleep… / Wake on a floor card: the visible way in, beside the rail's
 * right-click menu, so it works on touch and without knowing the menu is
 * there. Reads the sleep the page already has; draws nothing until it is
 * known, nor on the remote page, whose sleep route is local only. `inSheet` is
 * a phone sheet's: a full button at the far end of its foot, away from the
 * main one, and without the word Asleep, which the sheet says in full.
 */
export function ProjectSleepButton({ project, inSheet = false }: { project: string; inSheet?: boolean }) {
  const tf = useTimeFormat();
  const sleeps = useProjectSleeps();
  const read = sleeps.of(project);
  // Past its wake time the next read says awake; the card need not wait for it.
  const known = read != null && read.until !== null && Date.parse(read.until) <= Date.now() ? null : read;
  const { disabled } = useCommandAvailability("/api/sleep");
  const [confirming, setConfirming] = useState(false);
  const [waking, setWaking] = useState(false);
  if (disabled || known === undefined) return null;
  const size = inSheet ? "default" : "xs";
  if (known !== null) {
    return (
      <span className={cn("flex items-center gap-2", inSheet && "ml-auto")}>
        {!inSheet && (
          <Tip content={asleepLine(known, tf.stamp, tf.zone)}>
            <span className="inline-flex items-center gap-1 text-xs text-status-info">
              <Moon aria-hidden className="size-3" />
              Asleep
            </span>
          </Tip>
        )}
        <Tip content="Let every agent go on with its next iteration">
          <Button
            size={size}
            variant="outline"
            disabled={waking}
            onClick={() => {
              setWaking(true);
              void wakeProject(project, sleeps.refresh).then(() => setWaking(false));
            }}
          >
            <Sun />
            {waking ? "Waking…" : "Wake"}
          </Button>
        </Tip>
      </span>
    );
  }
  return (
    <>
      <Tip content="Pause every agent of the project at its next iteration boundary">
        <Button size={size} variant={inSheet ? "outline" : "ghost"} className={cn(inSheet && "ml-auto")} onClick={() => setConfirming(true)}>
          <Moon />
          Sleep…
        </Button>
      </Tip>
      {confirming && <ProjectSleepDialog project={project} open onOpenChange={setConfirming} onSettled={sleeps.refresh} />}
    </>
  );
}

/** The strip's way to wake the project, on a phone: its header has no button for it. */
function WakeButton({ project, refresh }: { project: string; refresh: () => void }) {
  const sleeps = useProjectSleeps();
  const { disabled, why } = useCommandAvailability("/api/sleep");
  const [waking, setWaking] = useState(false);
  return (
    <DisabledTip why={why} disabled={waking || disabled}>
      {/* A thumb's height, around a button that leaves the strip its look. */}
      <button
        type="button"
        disabled={waking || disabled}
        className="group flex h-11 shrink-0 items-center outline-none disabled:opacity-50 md:hidden"
        onClick={() => {
          setWaking(true);
          void wakeProject(project, () => {
            refresh();
            sleeps.refresh();
          }).then(() => setWaking(false));
        }}
      >
        <span className="flex h-8 items-center rounded-md border bg-background px-3 font-medium text-foreground group-focus-visible:ring-2 group-focus-visible:ring-ring">
          {waking ? "Waking…" : "Wake"}
        </span>
      </button>
    </DisabledTip>
  );
}

/** The strip under the top bar while the project sleeps; nothing otherwise. */
export function ProjectSleepBanner({ project }: { project: string }) {
  const tf = useTimeFormat();
  const phone = useIsMobile();
  const { read, refresh } = useProjectSleep(project);
  const state = sleepState(read, tf.stamp, tf.zone);
  if (state.kind !== "asleep") return null;
  // A phone has no room for a full stamp and the reason beside Wake; the opened notice has them.
  const short = asleepLine({ ...state, why: null }, (iso) => shortTime(new Date(iso), new Date(), tf), tf.zone);
  const since = state.by === null ? state.since : `${state.since}, by ${state.by}`;
  return (
    // On a phone the opened notice says it: a tap there would focus its button and open the tooltip over the header.
    <Tip content={phone ? null : since}>
      <div
        role="status"
        aria-label="Project asleep"
        data-sleep-banner
        className="sticky top-12 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-status-info/25 bg-status-info/[0.06] px-4 py-1.5 text-xs backdrop-blur max-md:flex-nowrap max-md:py-0"
      >
        <NoticeWords
          short={
            <>
              <Moon aria-hidden className="mr-2 inline size-3.5 text-status-info" />
              {short}
            </>
          }
        >
          <span className="inline-flex items-center gap-2 text-foreground max-md:inline">
            <Moon className="size-3.5 text-status-info max-md:mr-2 max-md:inline" />
            {state.line}
          </span>
          <span className="text-muted-foreground max-md:ml-2">Agents wait before their next iteration until you wake the project.</span>
          {/* The tooltip's words, which a finger never sees. */}
          <span className="ml-2 text-muted-foreground md:hidden">{since}.</span>
        </NoticeWords>
        <WakeButton project={project} refresh={refresh} />
      </div>
    </Tip>
  );
}
