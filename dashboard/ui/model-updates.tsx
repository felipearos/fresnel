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
 */
import { useMemo, useState } from "react";
import { Clock, Ellipsis } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ModelUpdateAnswer, ModelUpdateResult } from "../../lineup/contracts";
import { CommandNotice, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { answerBody, answerMessage, menuAnswers, stageChange, updatePanel, type UpdateCard } from "./model-updates-model";
import { useModelUpdates, useTimeFormat } from "./use-reads";

const ROUTE = "/api/lineup/updates/answer";

type Outcome = { kind: "done"; text: string } | { kind: "failed"; error: CommandError };

/** An answer that moves the agent now: its change waits for the next start. */
const MOVES: readonly ModelUpdateAnswer[] = ["update", "auto"];

export function ModelUpdatesPanel() {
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
  // unless something just moved and still waits for its next start.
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
  return (
    <Card className="border-amber-500/40">
      <CardHeader>
        <CardTitle>
          {asking.length > 0
            ? `${asking.length} ${asking.length === 1 ? "agent runs" : "agents run"} an older model`
            : quiet.length > 0
              ? "Agents on an older model"
              : "Model updates"}
        </CardTitle>
        <CardDescription>
          {data !== null && Object.keys(data.latest).length > 0 && (
            <>
              Latest:{" "}
              <span className="font-mono">
                {Object.entries(data.latest)
                  .map(([family, id]) => `${family} → ${id}`)
                  .join(" · ")}
              </span>
              .{" "}
            </>
          )}
          <span className="inline-flex items-center gap-1">
            <Clock aria-hidden className="size-3.5" />
            Applies at each agent's next start; nothing here restarts one.
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {asking.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={locked} title={why} onClick={() => void sendAll("update")}>
              {busy === "*" ? "Saving…" : asking.length === 1 ? "Update" : `Update all ${asking.length}`}
            </Button>
            <Button size="sm" variant="outline" disabled={locked} title={why} onClick={() => void sendAll("auto")}>
              {asking.length === 1 ? "Always keep it updated" : "Always update all"}
            </Button>
          </div>
        )}
        {bulk !== null && <p className="text-xs text-destructive">{bulk}</p>}
        {asking.length > 0 && (
          <ul className="border" aria-label="Agents on an older model">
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
        )}
        {quiet.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {quiet.map((card) => (
              <div key={card.key} className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{card.name}</span>
                <span className="font-mono text-xs">{card.agent.outdated.map(stageChange).join(", ")}</span>
                <span>· {card.quiet}</span>
                <Button size="xs" variant="ghost" disabled={locked} title={why} onClick={() => void send(card, "ask")}>
                  Ask again
                </Button>
                <OutcomeLine outcome={outcomes[card.key]} />
              </div>
            ))}
          </div>
        )}
        {moved.length > 0 && (
          <ul className="space-y-1 border-t pt-3 text-xs text-status-info" aria-label="Waiting for the next start">
            {moved.map((entry) => (
              <li key={entry.key} className="flex items-start gap-1.5">
                <Clock aria-hidden className="mt-px size-3.5 shrink-0" />
                <span>{entry.text}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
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
    <li className="border-b px-3 py-2 last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="font-mono text-sm font-medium">{card.name}</span>
          {card.kind !== "agent" && <span className="text-xs text-muted-foreground"> · {card.kind}</span>}
          <span className="block font-mono text-xs text-muted-foreground">{card.agent.outdated.map(stageChange).join(" · ")}</span>
        </span>
        <span className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={disabled} title={why ?? `Update to ${card.targets.join(", ")}`} onClick={() => onAnswer("update")}>
            {busy ? "Saving…" : "Update"}
          </Button>
          <Button size="xs" variant="ghost" disabled={disabled} title={why ?? "Ask again in a week"} onClick={() => onAnswer("snooze")}>
            Not now
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="size-6" disabled={disabled} aria-label={`More answers for ${card.name}`} title={why ?? "More answers"}>
                <Ellipsis className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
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
  if (outcome.kind === "done") return <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">{outcome.text}</p>;
  return (
    <div className="mt-1 text-xs text-destructive">
      <CommandNotice error={outcome.error} />
    </div>
  );
}
