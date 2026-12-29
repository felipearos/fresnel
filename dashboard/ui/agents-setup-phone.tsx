/**
 * The agents that are being set up, on a phone (#999): a row for each with its
 * next step, and a sheet with what its card holds on a wide screen. The
 * commands are the card's own (`usePendingSetups`). Merge and Cancel, or Retire,
 * ask in the sheet's second view, so Back takes the question away.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, GitMerge, GitPullRequest, Play, RotateCw, Tag, Trash2 } from "lucide-react";

import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PendingAgentView } from "../contracts";
import { Answer, FlowSteps, labelsMissing, PendingFacts, type PendingSetup, type PendingSetups, prName, RemovalList, ROLELESS, SetupSteps } from "./agent-setup";
import { agentStage, nextAction, nextStepLine, ownLabels, pendingCard } from "./agents-model";
import { Group } from "./agents-phone";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { RecordList, RecordRow } from "./record-row";
import { RELAY_QUEUED } from "./remote-model";
import { useDetailSheet } from "./use-detail-sheet";

const SHEET = "setting-up";

/** Line two of a row: a command sent from the sheet, while it runs and when it failed with the sheet closed, else the next step. */
function rowLine(agent: PendingAgentView, { busy, notice }: PendingSetup): string {
  if (busy) return "Command sent, waiting for its answer";
  if (notice !== null && ("failure" in notice || notice.tone === "bad" || notice.tone === "warn")) return "Command failed, open to see why";
  return nextStepLine(agent);
}

export function SettingUp({
  pending,
  setups,
  at,
  onOpen,
  onRefresh,
  started,
}: {
  /** Null until the agents are read. */
  pending: readonly PendingAgentView[] | null;
  setups: PendingSetups;
  /** Where the page wants the rows; null while it has no place for them. The sheet does not wait for it. */
  at: HTMLElement | null;
  onOpen: (name: string) => void;
  onRefresh: () => void;
  /** The agent that was started last. */
  started: string | null;
}) {
  const sheet = useDetailSheet(SHEET);
  const [dropLabels, setDropLabels] = useState(false);
  const { isOpen, record, close } = sheet;

  // Started, it is an agent of the page below, and the note about it links there.
  useEffect(() => {
    if (started !== null && isOpen && record === started) close();
    // Once per start: the sheet may be opened again on an agent of that name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  // An answer is read once its sheet closes: the row then says the next step again, which may be another one by now.
  const { forget, dismiss } = setups;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const now = isOpen ? record : null;
    if (shown.current !== null && shown.current !== now) dismiss(shown.current);
    shown.current = now;
  }, [isOpen, record, dismiss]);

  // What Cancel answered stays readable in the sheet, which outlives its agent.
  useEffect(() => {
    if (pending === null) return;
    forget((name) => !pending.some((agent) => agent.name === name) && !(isOpen && record === name));
  }, [pending, isOpen, record, forget]);

  // The tick is for one question: the next agent's starts without it.
  useEffect(() => {
    if (sheet.view !== "remove") setDropLabels(false);
  }, [sheet.view]);

  const draw = (agent: PendingAgentView): SheetRecord => {
    const { name } = agent;
    const card = pendingCard(agent);
    const { busy, queued, notice, setup } = setups.of(name);
    const step = nextAction(agent);
    // The base branch lists it already: removing it now takes it off the roster by PR.
    const retiring = agent.status === "ready";
    const remove = retiring ? "Retire" : "Cancel";

    const { main, why } = ((): { main: ReactNode; why: string | null } => {
      switch (step) {
        case "merge":
          return {
            why: setups.merging.why,
            main: (
              <Button className="h-11 w-full" disabled={busy || setups.merging.disabled} onClick={() => sheet.show("merge")}>
                <GitMerge />
                Merge {prName(card)}…
              </Button>
            ),
          };
        case "wait":
          return {
            why: null,
            main: (
              <Button className="h-11 w-full" disabled={busy} onClick={onRefresh}>
                <RotateCw />
                Refresh
              </Button>
            ),
          };
        case "open-pr":
          return {
            why: null,
            main: card.pr && (
              <Button className="h-11 w-full" asChild>
                <a href={card.pr.href} target="_blank" rel="noreferrer">
                  Open {prName(card)}
                  <ExternalLink />
                </a>
              </Button>
            ),
          };
        case "retry-pr":
          return {
            why: agent.role === null ? ROLELESS : setups.reopening.why,
            main: (
              <Button className="h-11 w-full" disabled={busy || setups.reopening.disabled} onClick={() => (agent.role === null ? onOpen(name) : void setups.reopen(agent))}>
                <GitPullRequest />
                Open roster PR again
              </Button>
            ),
          };
        case "start":
          return {
            why: setups.starting.why,
            main: (
              <Button className="h-11 w-full" disabled={busy || setups.starting.disabled} onClick={() => void setups.start(agent)}>
                <Play />
                Start {name}
              </Button>
            ),
          };
      }
    })();
    // Said in words: a phone has no hover, and a control that is off without a reason reads as broken.
    const reasons = new Set([why, setups.rerunning.why, setups.deleting.why].filter((reason) => reason !== null));

    return {
      title: name,
      body: (
        <div className="space-y-4">
          <div className="flex min-w-0 items-center gap-3">
            <Blobatar name={name} className="size-12" />
            <span className="text-sm text-muted-foreground">{agent.role ?? "role unknown"}</span>
          </div>
          <FlowSteps step={agentStage(agent)} compact />
          <div data-thumb-links>
            <PendingFacts agent={agent} card={card} />
          </div>
          <SetupSteps record={setup} />
        </div>
      ),
      foot: (
        <div className="flex w-full min-w-0 flex-col gap-2">
          {/* A long answer scrolls in its own box: the buttons under it stay in reach. */}
          <div className="max-h-[35dvh] space-y-2 overflow-y-auto overscroll-contain empty:hidden">
            {busy && <p className="text-xs text-muted-foreground">{queued ? `${RELAY_QUEUED}…` : "Working…"}</p>}
            {notice && <Answer notice={notice} />}
          </div>
          {[...reasons].map((reason) => (
            <p key={reason} className="text-xs text-status-warn">
              {reason}
            </p>
          ))}
          {main}
          <div className="flex gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="h-11 flex-1">
                  More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="w-64">
                <DropdownMenuItem className="min-h-11" disabled={busy || setups.rerunning.disabled} onSelect={() => void setups.rerun(agent)}>
                  <RotateCw />
                  Rerun setup
                </DropdownMenuItem>
                {labelsMissing(agent) && (
                  <DropdownMenuItem className="min-h-11" disabled={busy || setups.relabelling.disabled} onSelect={() => void setups.relabel(agent)}>
                    <Tag />
                    Retry labels
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="min-h-11" variant="destructive" disabled={busy || setups.deleting.disabled} onSelect={() => sheet.show("remove")}>
                  <Trash2 />
                  {remove} {name}…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" className="h-11 flex-1" onClick={() => onOpen(name)}>
              Open setup
            </Button>
          </div>
        </div>
      ),
      views: {
        // Gone with the step: the sheet then goes back by itself, and a PR whose checks turned red is not merged.
        ...(step === "merge" && {
          merge: {
            title: `Merge ${prName(card)}?`,
            body: (
              <p className="text-sm">
                This merges {prName(card)} into the base branch, which puts {name} on the roster{agent.role !== null && ` as a ${agent.role}`}.
              </p>
            ),
            foot: (
              <Question
                confirm="Merge into the base branch"
                keep="Not now"
                disabled={busy || setups.merging.disabled}
                onKeep={sheet.back}
                onConfirm={() => {
                  sheet.back();
                  void setups.merge(agent);
                }}
              />
            ),
          },
        }),
        remove: {
          title: `${remove} ${name}?`,
          body: (
            <div className="space-y-3 text-sm">
              <p>
                {remove} {name} will
              </p>
              <RemovalList agent={agent} card={card} />
              {!retiring && (
                <label className="flex min-h-11 items-center gap-2">
                  <Checkbox checked={dropLabels} onCheckedChange={(checked) => setDropLabels(checked === true)} />
                  <span className="min-w-0">also delete its labels ({ownLabels(name).join(", ")})</span>
                </label>
              )}
            </div>
          ),
          foot: (
            <Question
              confirm={`${remove} ${name}`}
              keep="Keep"
              destructive
              disabled={busy || setups.deleting.disabled}
              onKeep={sheet.back}
              onConfirm={() => {
                sheet.back();
                void setups.remove(agent, dropLabels);
              }}
            />
          ),
        },
      },
    };
  };

  return (
    <>
      {at !== null &&
        pending !== null &&
        pending.length > 0 &&
        createPortal(
          <Group id="agents-setting-up" title="Setting up" count={pending.length}>
            <RecordList
              groups={[{ items: pending }]}
              itemKey={(agent) => agent.name}
              render={(agent) => (
                <RecordRow
                  className="min-h-14 px-4"
                  title={agent.name}
                  strong
                  value={agent.role ?? "role unknown"}
                  facts={[rowLine(agent, setups.of(agent.name))]}
                  factLines={2}
                  leading={<Blobatar name={agent.name} className="size-7" />}
                  {...sheet.row(agent.name)}
                />
              )}
            />
          </Group>,
          at,
        )}
      <DetailSheet sheet={sheet} find={(name) => (pending === null ? undefined : (pending.find((agent) => agent.name === name) ?? null))}>
        {draw}
      </DetailSheet>
    </>
  );
}

/** The foot of a question: the way out at the left, and what was asked for at the right. */
function Question({
  confirm,
  keep,
  destructive = false,
  disabled,
  onKeep,
  onConfirm,
}: {
  confirm: string;
  /** What the way out says. */
  keep: string;
  destructive?: boolean;
  disabled: boolean;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="flex w-full gap-2">
      <Button variant="outline" className="h-11" onClick={onKeep}>
        {keep}
      </Button>
      <Button variant={destructive ? "destructive" : "default"} className="h-11 flex-1" disabled={disabled} onClick={onConfirm}>
        {confirm}
      </Button>
    </div>
  );
}
