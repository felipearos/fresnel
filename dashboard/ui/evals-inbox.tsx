/**
 * The Evals tab's Inbox screen (#872): eval runs an agent or a person
 * recommended, waiting for the operator. Each row says what it runs, why,
 * who asked and when, and what it would use; Start starts it and Dismiss
 * drops it. Nothing here starts by itself: only a Start click does.
 *
 * The inbox is a relayed snapshot and start and dismiss are relayed commands,
 * so the remote page does all of it. The order is the server's (oldest
 * first): the page never re-sorts. The usage estimate is in `evals-model.ts`.
 */
import { CircleAlert } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { EvalInboxRowView, EvalInboxWriteResult, EvalsView } from "../contracts";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import { inboxCost } from "./evals-model";
import { evalsScreen } from "./evals-screen-model";
import { Quiet } from "./label";
import { SkeletonTable } from "./loading";
import { PageProse } from "./page-frame";
import { ReadNote } from "./read-note";
import { useEvalInbox, useEvals, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

/** A write's answer as the row's notice: the transport error, the CLI's refusal verbatim, or `done` (given the answer). */
function writeNotice(
  result: Awaited<ReturnType<ReturnType<typeof useCommand>["send"]>>,
  refused: string,
  done: (value: EvalInboxWriteResult | null) => string,
): React.ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  const value = result.value as EvalInboxWriteResult | null;
  if (value !== null && !value.ok) return <span>{refused}: {value.why}</span>;
  return <span className="text-status-good">{done(value)}</span>;
}

/** Start one entry: the only way anything in the inbox runs. A started run is opened on the Runs screen. */
function StartAction({ row, onChanged, onNotice, onOpenRun }: { row: EvalInboxRowView; onChanged: () => void; onNotice: (notice: React.ReactNode) => void; onOpenRun: (id: string) => void }) {
  const start = useCommand("/api/evals/inbox/start");

  const submit = async (): Promise<void> => {
    onNotice(null);
    const result = await start.send<EvalInboxWriteResult>({ entry: row.id });
    onChanged();
    // A queued remote start answers null: the run has no id until the machine takes it.
    onNotice(writeNotice(result, "Not started", (value) =>
      value?.ok && value.run !== undefined ? `Started ${value.run}. It shows in Runs as its trials run.` : "Started. It shows in Runs as its trials run."));
    if (result.ok && result.value !== null && result.value.ok && result.value.run !== undefined) onOpenRun(result.value.run);
  };

  return (
    <DisabledTip why={start.why} disabled={start.disabled || start.pending}>
      <Button size="sm" disabled={start.disabled || start.pending} onClick={() => void submit()}>
        {start.queued ? "Waiting for the machine…" : start.pending ? "Starting…" : "Start"}
      </Button>
    </DisabledTip>
  );
}

/** Dismiss on a second click, as Retire does: a dismissed plan cannot be fetched back from here. */
function DismissAction({ row, onChanged, onNotice }: { row: EvalInboxRowView; onChanged: () => void; onNotice: (notice: React.ReactNode) => void }) {
  const dismiss = useCommand("/api/evals/inbox/dismiss");
  const [armed, setArmed] = useState(false);

  const submit = async (): Promise<void> => {
    onNotice(null);
    const result = await dismiss.send<EvalInboxWriteResult>({ entry: row.id });
    setArmed(false);
    onChanged();
    onNotice(writeNotice(result, "Not dismissed", () => "Dismissed. It leaves the inbox."));
  };

  if (!armed) {
    return (
      <DisabledTip why={dismiss.why} disabled={dismiss.disabled}>
        <Button size="sm" variant="ghost" disabled={dismiss.disabled} onClick={() => setArmed(true)}>
          Dismiss
        </Button>
      </DisabledTip>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="destructive" disabled={dismiss.disabled || dismiss.pending} onClick={() => void submit()}>
        {dismiss.queued ? "Waiting for the machine…" : dismiss.pending ? "Dismissing…" : "Confirm dismiss"}
      </Button>
      <Button size="sm" variant="ghost" disabled={dismiss.pending} onClick={() => setArmed(false)}>Cancel</Button>
    </span>
  );
}

function InboxRow({ row, history, onChanged, onOpenRun }: { row: EvalInboxRowView; history: EvalsView["history"] | null; onChanged: () => void; onOpenRun: (id: string) => void }) {
  const tf = useTimeFormat();
  const [notice, setNotice] = useState<React.ReactNode>(null);
  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="font-medium">{row.source}</div>
        <div className="text-xs text-muted-foreground">
          arms {row.arms.join(", ")}{row.repeats > 0 ? ` · ${row.repeats} repeat${row.repeats === 1 ? "" : "s"} if they disagree` : ""}
        </div>
      </TableCell>
      <TableCell className="max-w-80 align-top text-xs whitespace-normal">{row.reason}</TableCell>
      <TableCell className="align-top text-xs">
        <div className="flex items-center gap-1.5">
          <span>{row.recommendedBy.name}</span>
          <Badge variant="outline" className="text-[10px]">{row.recommendedBy.kind}</Badge>
        </div>
        <Tip content={tf.stamp(row.addedAt)}>
          <div className="text-muted-foreground">{tf.dayTime(row.addedAt)}</div>
        </Tip>
      </TableCell>
      <TableCell className="max-w-64 align-top text-xs whitespace-normal text-muted-foreground">{inboxCost(row.trials, history)}</TableCell>
      <TableCell className="align-top">
        <div className="flex justify-end gap-1">
          <StartAction row={row} onChanged={onChanged} onNotice={setNotice} onOpenRun={onOpenRun} />
          <DismissAction row={row} onChanged={onChanged} onNotice={setNotice} />
        </div>
        {notice !== null && <AnswerLine className="mt-1 text-right text-xs">{notice}</AnswerLine>}
      </TableCell>
    </TableRow>
  );
}

/** The inbox table's headings, shared with its placeholder. */
const INBOX_COLUMNS = ["Runs", "Why", "Recommended by", "Expected usage"] as const;

export function EvalInboxScreen({ onOpenRun }: { onOpenRun: (id: string) => void }) {
  const { read, refresh } = useEvalInbox();
  const { read: evalsRead, refresh: refreshEvals } = useEvals();
  const screen = evalsScreen(read, (view) => view.entries.length);
  // The usage estimate needs the runs' medians; before they are in, a row says it has none.
  const history = evalsRead.state === "loading" ? null : evalsRead.data?.history ?? null;
  // A started entry leaves the inbox and appears in Runs, so both are read again.
  const changed = () => { refresh(); refreshEvals(); };
  const entries = screen.view?.entries ?? [];
  return (
    <div className="space-y-4">
      <PageProse className="text-xs text-muted-foreground" text="Runs recommended by an agent or a person, waiting for you to start or dismiss them." />
      {screen.stale && <ReadNote read={read} />}
      {screen.show === "problem" && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>The inbox could not be read</AlertTitle>
          <AlertDescription><p className="font-mono text-xs break-all">{screen.problem}</p></AlertDescription>
        </Alert>
      )}
      {screen.show === "failed" && <Quiet>{screen.message}</Quiet>}
      {screen.show === "loading" && <SkeletonTable columns={INBOX_COLUMNS} rows={3} className="rounded-none border-0" />}
      {screen.show === "empty" && (
        <Quiet>Nothing waiting. Agents and the Run screen's Add to inbox put runs here; nothing here starts by itself.</Quiet>
      )}
      {entries.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              {INBOX_COLUMNS.map((column) => <TableHead key={column}>{column}</TableHead>)}
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((row) => <InboxRow key={row.id} row={row} history={history} onChanged={changed} onOpenRun={onOpenRun} />)}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
