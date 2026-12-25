/**
 * The runs waiting in the Evals inbox on a phone (#1055): a row per entry, and
 * the sheet it opens with the whole reason and what it would use right above
 * Start. `evals-inbox.tsx` holds the read and draws the desktop's table.
 */
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import type { EvalInboxRowView, EvalInboxWriteResult, EvalsView } from "../contracts";
import { AnswerLine } from "./command";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { dismissNotice, PhoneRows, startNotice, useListSheet } from "./evals-list-parts";
import { inboxCost, inboxShortCost } from "./evals-model";
import { RecordList, RecordRow } from "./record-row";
import { useTimeFormat } from "./use-reads";
import { useRunSends } from "./use-run-sends";

/** How many entries show before "Show all". */
const FIRST = 8;

export function InboxPhone({ phone, rows, history, onChanged, onOpenRun }: {
  /** The list is a phone's; the sheet is there at any width, so a phone turned on its side keeps it, and a start on its way. */
  phone: boolean;
  /** Undefined while the first read is out. */
  rows: readonly EvalInboxRowView[] | undefined;
  history: EvalsView["history"] | null;
  onChanged: () => void;
  onOpenRun: (id: string) => void;
}) {
  const tf = useTimeFormat();
  const { sheet, onClosed, settled, refused, answer } = useListSheet("evals-inbox", onChanged);
  const starts = useRunSends<EvalInboxWriteResult>("/api/evals/inbox/start");
  const dismissals = useRunSends<EvalInboxWriteResult>("/api/evals/inbox/dismiss");

  const start = async (id: string): Promise<void> => {
    dismissals.forget(id);
    const result = await starts.send(id, { entry: id });
    if (result === null) return;
    const line = <AnswerLine>{startNotice(result)}</AnswerLine>;
    if (!result.ok || result.value?.ok === false) return refused(id, line);
    const run = result.value?.run;
    settled(id, line, run === undefined ? undefined : () => onOpenRun(run));
  };
  const dismiss = async (id: string): Promise<void> => {
    starts.forget(id);
    const result = await dismissals.send(id, { entry: id });
    if (result === null) return;
    const line = <AnswerLine>{dismissNotice(result)}</AnswerLine>;
    if (!result.ok || result.value?.ok === false) refused(id, line);
    else settled(id, line);
  };

  return (
    <>
      {answer}
      {phone && rows !== undefined && rows.length > 0 && (
        <PhoneRows>
          <RecordList
            groups={[{ items: rows }]}
            first={FIRST}
            itemKey={(row) => row.id}
            render={(row) => (
              <RecordRow className="px-4" title={row.source} facts={[inboxShortCost(row.trials, history), `by ${row.recommendedBy.name}`]} firstGives {...sheet.row(row.id)} />
            )}
          />
        </PhoneRows>
      )}
      <DetailSheet
        sheet={sheet}
        find={(id) => (rows === undefined ? undefined : (rows.find((row) => row.id === id) ?? null))}
        onClosed={() => {
          if (sheet.record !== null) {
            starts.forget(sheet.record);
            dismissals.forget(sheet.record);
          }
          onClosed();
        }}
      >
        {(row) => ({
          title: row.source,
          body: (
            <DetailFields
              fields={[
                { label: "Why", value: row.reason.trim() || "No reason given." },
                { label: "Arms", value: row.arms.join(", ") },
                { label: "Repeats", value: row.repeats === 0 ? "None" : `${row.repeats} if the arms disagree` },
                { label: "Recommended by", value: `${row.recommendedBy.name} (${row.recommendedBy.kind}), ${tf.stamp(row.addedAt)}` },
              ]}
            />
          ),
          foot: <InboxFoot key={row.id} row={row} history={history} starts={starts} dismissals={dismissals} onStart={() => void start(row.id)} onDismiss={() => void dismiss(row.id)} />,
        })}
      </DetailSheet>
    </>
  );
}

type Sends = ReturnType<typeof useRunSends<EvalInboxWriteResult>>;

/** Start under the thumb; Dismiss at the other end, and it asks: a dismissed plan cannot be fetched back from here. */
function InboxFoot({ row, history, starts, dismissals, onStart, onDismiss }: { row: EvalInboxRowView; history: EvalsView["history"] | null; starts: Sends; dismissals: Sends; onStart: () => void; onDismiss: () => void }) {
  const [asking, setAsking] = useState(false);
  const dismissButton = useRef<HTMLButtonElement>(null);
  const start = starts.of(row.id);
  const dismissal = dismissals.of(row.id);
  const dismissing = dismissal.state !== "idle";
  const busy = start.state !== "idle" || dismissing;
  const notice = start.answer !== null ? startNotice(start.answer) : dismissal.answer !== null ? dismissNotice(dismissal.answer) : null;
  const why = starts.why ?? dismissals.why;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {notice !== null && <AnswerLine answer={start.answer ?? dismissal.answer} className="text-xs [overflow-wrap:anywhere]">{notice}</AnswerLine>}
      {asking || dismissing ? (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="destructive"
            className="h-11 flex-1"
            disabled={dismissals.disabled || busy}
            onClick={() => {
              setAsking(false);
              onDismiss();
            }}
          >
            {dismissal.state === "queued" ? "Waiting for the machine…" : dismissing ? "Dismissing…" : "Confirm dismiss"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 flex-1"
            autoFocus
            disabled={busy}
            onClick={() => {
              // Drawn at once, so the focus goes back to the button that asked.
              flushSync(() => setAsking(false));
              dismissButton.current?.focus();
            }}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <Button ref={dismissButton} type="button" variant="ghost" className="-mx-2 h-11 self-start px-2 text-muted-foreground" disabled={dismissals.disabled || busy} onClick={() => setAsking(true)}>
          Dismiss
        </Button>
      )}
      <p className="border-t pt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">Expected usage: {inboxCost(row.trials, history)}</p>
      <Button type="button" className="h-11 w-full" disabled={starts.disabled || busy || asking} onClick={onStart}>
        {start.state === "queued" ? "Waiting for the machine…" : start.state === "pending" ? "Starting…" : "Start"}
      </Button>
      {why !== null && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
  );
}
