/**
 * Sleep project / Wake project, in the project's top bar and in a project
 * tile's right-click menu in the rail, and the strip under the top bar that
 * says the project is asleep. Both read the same store entry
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
import type { ProjectSleepView } from "../contracts";
import { send, useCommand, useCommandAvailability } from "./command";
import { asleepLine, settleToggle, SLEEP_EXPLANATION, sleepBody, sleepState, WAKE_BODY, whyHint } from "./project-sleep-model";
import { toast } from "./toast";
import { useProjectSleep, useTimeFormat } from "./use-reads";

/** A project's sleep as the rail and the floor know it: asleep since when and why, null awake, undefined unread. */
export type KnownSleep = { since: string; why: string | null } | null | undefined;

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
  const [why, setWhy] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const hint = whyHint(why);

  const close = (): void => {
    setFailure(null);
    setWhy("");
    onOpenChange(false);
  };
  const submit = async (): Promise<void> => {
    setFailure(null);
    const result = await command.send<ProjectSleepView>(sleepBody(why), { project });
    // Read again whatever the answer: a failed write may still have landed.
    refresh();
    onSettled?.();
    const settled = settleToggle(true, result);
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
            if (hint === null) void submit();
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
          {failure !== null && <span className="text-xs text-status-bad">{failure}</span>}
        </form>
        <DialogFooter>
          <Button variant="outline" size="sm" disabled={command.pending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={`project-sleep-${project}`} size="sm" disabled={command.pending || command.disabled || hint !== null}>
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
  toast(
    settled.ok
      ? { tone: "success", title: `${project} is awake`, description: "Agents go on with their next iteration.", key: `sleep:${project}` }
      : { tone: "error", title: `${project} did not wake`, description: settled.message, key: `sleep:${project}` },
  );
  return settled.ok;
}

export function ProjectSleepToggle({ project }: { project: string }) {
  const tf = useTimeFormat();
  const { read, refresh } = useProjectSleep(project);
  const sleeps = useProjectSleeps();
  const state = sleepState(read, tf.stamp);
  const { disabled, why } = useCommandAvailability("/api/sleep");
  const [confirming, setConfirming] = useState(false);
  const [waking, setWaking] = useState(false);

  if (state.kind === "hidden") return null;
  if (state.kind === "unknown") {
    return (
      <span className="text-xs text-muted-foreground" title={state.problem}>
        Sleep unreadable
      </span>
    );
  }
  if (state.kind === "asleep") {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={waking || disabled}
        title={why ?? "Let every agent go on with its next iteration"}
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
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        title={why ?? "Pause every agent of the project at its next iteration boundary"}
        onClick={() => setConfirming(true)}
      >
        <Moon className="size-3.5" />
        Sleep project
      </Button>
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
  const state = sleepState(read, tf.stamp);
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
 * known, nor on the remote page, whose sleep route is local only.
 */
export function ProjectSleepButton({ project }: { project: string }) {
  const tf = useTimeFormat();
  const sleeps = useProjectSleeps();
  const known = sleeps.of(project);
  const { disabled } = useCommandAvailability("/api/sleep");
  const [confirming, setConfirming] = useState(false);
  const [waking, setWaking] = useState(false);
  if (disabled || known === undefined) return null;
  if (known !== null) {
    return (
      <span className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1 text-xs text-status-info" title={asleepLine(known, tf.stamp)}>
          <Moon aria-hidden className="size-3" />
          Asleep
        </span>
        <Button
          size="xs"
          variant="outline"
          disabled={waking}
          title="Let every agent go on with its next iteration"
          onClick={() => {
            setWaking(true);
            void wakeProject(project, sleeps.refresh).then(() => setWaking(false));
          }}
        >
          <Sun />
          {waking ? "Waking…" : "Wake"}
        </Button>
      </span>
    );
  }
  return (
    <>
      <Button size="xs" variant="ghost" title="Pause every agent of the project at its next iteration boundary" onClick={() => setConfirming(true)}>
        <Moon />
        Sleep…
      </Button>
      {confirming && <ProjectSleepDialog project={project} open onOpenChange={setConfirming} onSettled={sleeps.refresh} />}
    </>
  );
}

/** The strip under the top bar while the project sleeps; nothing otherwise. */
export function ProjectSleepBanner({ project }: { project: string }) {
  const tf = useTimeFormat();
  const state = sleepState(useProjectSleep(project).read, tf.stamp);
  if (state.kind !== "asleep") return null;
  return (
    <div
      role="status"
      aria-label="Project asleep"
      data-sleep-banner
      className="sticky top-12 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-status-info/25 bg-status-info/[0.06] px-4 py-1.5 text-xs backdrop-blur"
      title={state.by === null ? state.since : `${state.since}, by ${state.by}`}
    >
      <span className="inline-flex items-center gap-2 text-foreground">
        <Moon className="size-3.5 text-status-info" />
        {state.line}
      </span>
      <span className="text-muted-foreground">Agents wait before their next iteration until you wake the project.</span>
    </div>
  );
}
