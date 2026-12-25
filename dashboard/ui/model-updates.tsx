/**
 * The Agents page's model-update panel (#851): which agents run an older
 * Claude model than their family's latest, and the operator's answer for each.
 *
 * The answers are `models/model-updates.ts`'s, through the lineup handler; this view
 * decides nothing. A change applies at the loop's next start — this never
 * restarts a loop — and an unanswered row changes nothing at all.
 *
 * The common answer is the same for every agent, so the panel leads with
 * "Update all" and "Always update all"; each row keeps its own Update, Not
 * now and a menu for the rest. An answer that moved an agent takes its row
 * away on the next read, so what moved is listed under the panel until the
 * page reloads: the change itself waits for that agent's next start.
 *
 * On a phone the same content is a fold, closed at first (#999): one line says
 * how many agents are behind. The answers live in the panel, not in the fold,
 * so closing it or turning the device loses none.
 */
import { useMemo, useState } from "react";
import { Clock, Ellipsis } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import type { ModelUpdateAnswer, ModelUpdateResult } from "../../lineup/contracts";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { Fold } from "./fold";
import { answerBody, answerMessage, menuAnswers, stageChange, updatePanel, type UpdateCard, updatesLine } from "./model-updates-model";
import { screenProject } from "./screen-project";
import { useModelUpdates, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const ROUTE = "/api/lineup/updates/answer";

type Outcome = { kind: "done"; text: string } | { kind: "failed"; error: CommandError };

/** An answer that moves the agent now: its change waits for the next start. */
const MOVES: readonly ModelUpdateAnswer[] = ["update", "auto"];

export function ModelUpdatesPanel() {
  const phone = usePhone();
  const tf = useTimeFormat();
  const updates = useModelUpdates();
  const answer = useCommand(ROUTE);
  // One outcome per block, so an answer's line stays under its own row.
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  // What moved, kept after its row goes: it applies at that agent's next start.
  const [moved, setMoved] = useState<{ key: string; text: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  // How the last Update all went, when any of it failed: the rows that moved are gone by then.
  const [bulk, setBulk] = useState<string | null>(null);
  const data = updates.read.state === "loading" ? null : updates.read.data;
  const panel = useMemo(() => (data === null ? null : updatePanel(data, Date.now(), tf.date)), [data, tf]);

  // Nothing outdated, a read that failed, or the remote page: no panel at all,
  // unless something just moved and still waits for its next start. Nor while
  // the read is out: almost every answer is "nothing outdated", so a
  // placeholder would mostly draw a card only to take it away again.
  const empty = panel === null || (panel.asking.length === 0 && panel.quiet.length === 0);
  if (empty && moved.length === 0) return null;

  const record = (card: UpdateCard, choice: ModelUpdateAnswer, result: Awaited<ReturnType<typeof answer.send<ModelUpdateResult>>>) => {
    setOutcomes((current) => ({
      ...current,
      [card.key]: result.ok
        ? { kind: "done", text: result.value === null ? "Recorded." : answerMessage(result.value, tf.date) }
        : { kind: "failed", error: result.error },
    }));
    if (result.ok && MOVES.includes(choice) && (result.value === null || result.value.changes.length > 0)) {
      const text = result.value === null ? `${card.name}: moves at its next start.` : answerMessage(result.value, tf.date);
      setMoved((current) => [...current.filter((entry) => entry.key !== card.key), { key: card.key, text }]);
    }
  };

  const send = async (card: UpdateCard, choice: ModelUpdateAnswer) => {
    setBusy(card.key);
    record(card, choice, await answer.send<ModelUpdateResult>(answerBody(card.agent, choice)));
    setBusy(null);
    updates.reload();
  };

  /** One answer for every asking row, in turn: the route answers one block at a time. */
  const sendAll = async (choice: ModelUpdateAnswer) => {
    setBusy("*");
    setBulk(null);
    const failed: string[] = [];
    for (const card of panel?.asking ?? []) {
      const result = await answer.send<ModelUpdateResult>(answerBody(card.agent, choice));
      if (!result.ok) failed.push(card.name);
      record(card, choice, result);
    }
    if (failed.length > 0) setBulk(`Not saved for ${failed.join(", ")}: see each row.`);
    setBusy(null);
    updates.reload();
  };

  const asking = panel?.asking ?? [];
  const quiet = panel?.quiet ?? [];
  const locked = answer.disabled || busy !== null;
  const why = answer.why ?? undefined;
  const headline =
    asking.length > 0
      ? `${asking.length} ${asking.length === 1 ? "agent runs" : "agents run"} an older model`
      : quiet.length > 0
        ? "Agents on an older model"
        : null;
  const latest = data === null ? [] : Object.entries(data.latest);
  const note = (
    <span className="inline-flex items-center gap-1">
      <Clock aria-hidden className="size-3" />
      Applies at each agent's next start; nothing here restarts one.
    </span>
  );
  const sections = (
    <>
      {latest.length > 0 && (
        <Section title="Latest">
          <ul className="flex flex-wrap gap-1.5" aria-label="Latest model per family">
            {latest.map(([family, id]) => (
              <li key={family}>
                <Badge variant="outline" className="gap-1 font-mono text-[11px] font-normal">
                  <span className="text-muted-foreground">{family}</span>
                  {id}
                </Badge>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {asking.length > 0 && (
        <Section
          title="Older model"
          wrapActions={phone}
          count={asking.length}
          actions={
            <>
              <DisabledTip why={why} disabled={locked}>
                <Button size="xs" disabled={locked} onClick={() => void sendAll("update")}>
                  {busy === "*" ? "Saving…" : asking.length === 1 ? "Update" : `Update all ${asking.length}`}
                </Button>
              </DisabledTip>
              <DisabledTip why={why} disabled={locked}>
                <Button size="xs" variant="outline" disabled={locked} onClick={() => void sendAll("auto")}>
                  {asking.length === 1 ? "Always keep it updated" : "Always update all"}
                </Button>
              </DisabledTip>
            </>
          }
        >
          {bulk !== null && <p className="text-xs text-destructive">{bulk}</p>}
          <ul className="divide-y" aria-label="Agents on an older model">
            {asking.map((card) => (
              <AskingRow
                key={card.key}
                card={card}
                busy={busy === card.key}
                disabled={locked}
                why={why}
                outcome={outcomes[card.key]}
                onAnswer={(choice) => void send(card, choice)}
              />
            ))}
          </ul>
        </Section>
      )}
      {quiet.length > 0 && (
        <Section title="Not asking" count={quiet.length}>
          <ul className="divide-y">
            {quiet.map((card) => (
              <li key={card.key} className={ROW}>
                <span className="font-mono font-medium">{card.name}</span>
                <span className="font-mono text-xs text-muted-foreground">{card.agent.outdated.map(stageChange).join(", ")}</span>
                <span className="text-xs text-muted-foreground">{card.quiet}</span>
                <span className="ml-auto">
                  <DisabledTip why={why} disabled={locked}>
                    <Button size="xs" variant="ghost" disabled={locked} onClick={() => void send(card, "ask")}>
                      Ask again
                    </Button>
                  </DisabledTip>
                </span>
                <OutcomeLine outcome={outcomes[card.key]} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {moved.length > 0 && (
        <Section title="Waiting for the next start" count={moved.length}>
          <ul className="divide-y" aria-label="Waiting for the next start">
            {moved.map((entry) => (
              <li key={entry.key} className={`${ROW} text-xs text-status-info`}>
                <Clock aria-hidden className="size-3 shrink-0 self-center" />
                <span>{entry.text}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
  if (phone) {
    return (
      <Fold
        memory={`${screenProject() ?? "all"}.model-updates`}
        title="Model updates"
        summary={updatesLine(asking.length, quiet.length, moved.length) ?? undefined}
        tone={asking.length > 0 ? "warn" : undefined}
        // Both edges of the screen, with the text at the page's gutter, as the "Not running" fold.
        className="-mx-4 [&_[data-slot=collapsible-trigger]]:px-4"
      >
        {/* A long agent name breaks before it can push its row's buttons off a narrow screen. */}
        <div data-thumb className="space-y-5 px-4 pb-4 wrap-anywhere">
          <p className="text-xs text-muted-foreground">{note}</p>
          {sections}
        </div>
      </Fold>
    );
  }
  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Model updates</CardTitle>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {headline !== null && <span className="text-status-warn">{headline}</span>}
          {note}
        </div>
      </CardHeader>
      <CardContent className="space-y-5 px-5">
        {sections}
      </CardContent>
    </Card>
  );
}

const ROW = "flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-sm first:pt-0 last:pb-0";

/** A section heading with its count, in the weight the other Agents-page panels use. */
function Section({
  title,
  count,
  actions,
  wrapActions = false,
  children,
}: {
  title: string;
  count?: number;
  actions?: React.ReactNode;
  /** On a phone two buttons may need a line each. */
  wrapActions?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          {title}
          {count !== undefined && (
            <>
              {" "}
              · <span className="tabular-nums">{count}</span>
            </>
          )}
        </p>
        {actions !== undefined && <span className={cn("ml-auto flex items-center gap-1.5", wrapActions && "flex-wrap justify-end")}>{actions}</span>}
      </div>
      {children}
    </div>
  );
}

function AskingRow({
  card,
  busy,
  disabled,
  why,
  outcome,
  onAnswer,
}: {
  card: UpdateCard;
  busy: boolean;
  disabled: boolean;
  why: string | undefined;
  outcome: Outcome | undefined;
  onAnswer: (choice: ModelUpdateAnswer) => void;
}) {
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="text-sm">
            <span className="font-mono font-medium">{card.name}</span>
            {card.kind !== "agent" && <span className="text-xs text-muted-foreground"> · {card.kind}</span>}
          </span>
          <span className="block font-mono text-xs text-muted-foreground">{card.agent.outdated.map(stageChange).join(" · ")}</span>
        </span>
        <span className="flex items-center gap-1">
          <DisabledTip why={why} disabled={disabled}>
            <Tip content={`Update to ${card.targets.join(", ")}`}>
              <Button size="xs" variant="outline" disabled={disabled} onClick={() => onAnswer("update")}>
                {busy ? "Saving…" : "Update"}
              </Button>
            </Tip>
          </DisabledTip>
          <DisabledTip why={why} disabled={disabled}>
            <Tip content="Ask again in a week">
              <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onAnswer("snooze")}>
                Not now
              </Button>
            </Tip>
          </DisabledTip>
          <DropdownMenu>
            <DisabledTip why={why} disabled={disabled}>
              <DropdownMenuTrigger asChild>
                <Button size="icon-xs" variant="ghost" disabled={disabled} title="More answers" aria-label={`More answers for ${card.name}`}>
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
            </DisabledTip>
            <DropdownMenuContent align="end" className="w-72">
              {menuAnswers(card).map((choice) => (
                <DropdownMenuItem key={choice.answer} className="flex-col items-start gap-0.5" onSelect={() => onAnswer(choice.answer)}>
                  <span>{choice.label}</span>
                  <span className="text-xs text-muted-foreground">{choice.hint}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
      <OutcomeLine outcome={outcome} />
    </li>
  );
}

function OutcomeLine({ outcome }: { outcome: Outcome | undefined }) {
  if (outcome === undefined) return null;
  if (outcome.kind === "done") return <AnswerLine answer={outcome} className="mt-1 basis-full text-xs text-status-good">{outcome.text}</AnswerLine>;
  return (
    <AnswerLine answer={outcome} className="mt-1 basis-full text-xs text-destructive">
      <CommandNotice error={outcome.error} />
    </AnswerLine>
  );
}
