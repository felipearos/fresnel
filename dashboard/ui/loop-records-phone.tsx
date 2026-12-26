/**
 * A loop's Runs and Control history on a phone (#1011): the rows of
 * `RunHistory`, `AuditHistory` and the control record, each with a sheet for
 * what those say of it. The words come from `feed-model.ts`, as theirs do.
 */
import { type ReactNode } from "react";

import type { ControlView, HistoryEntryView, HistoryView, Liveness, LoopRunView } from "../contracts";
import { OUTCOME_TONE } from "./control-model";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { historyNotes, outcomeTone, refusalLine, runOutcome, SOURCE_WORD, updateLineOf } from "./feed-model";
import { issueRef } from "./issue-link";
import { SkeletonRows } from "./loading";
import { Toned } from "./loop-parts";
import { FIRST, Part, recordStatus, SectionText, useMoment } from "./loop-sections-phone";
import type { Read } from "./query-reads";
import { ReadNote } from "./read-note";
import { RecordList, RecordRow } from "./record-row";
import { ageOf } from "./shell-parts";
import { useDetailSheet } from "./use-detail-sheet";
import { useLoopHistory } from "./use-reads";

/** A read's body: the old data with its note, else that it waits or failed. */
function Unread({ read, what }: { read: Read<HistoryView>; what: string }) {
  if (read.state !== "error") return <SkeletonRows count={3} className="px-3" />;
  return <SectionText className="text-status-warn">{`${what} could not be loaded: ${read.message}`}</SectionText>;
}

const Note = ({ read }: { read: Read<HistoryView> }) => (
  <div className="px-3 empty:hidden">
    <ReadNote read={read} />
  </div>
);

const iterationsOf = ({ iterations }: LoopRunView): string | null => (iterations === null ? null : `${iterations} ${iterations === 1 ? "iteration" : "iterations"}`);

/** Each start of the loop, newest first, with the harness version it ran. */
export function PhoneRuns({ loop, supervisor }: { loop: string; supervisor: Liveness }) {
  const { read } = useLoopHistory(loop);
  const sheet = useDetailSheet("loop-runs");
  const nowMs = Date.now();
  const moment = useMoment(nowMs);
  const data = read.state === "loading" ? null : read.data;
  // A host whose dashboard is older than the run log sends none.
  const log = data?.runs;
  const runs = log?.runs ?? [];

  const body = (): ReactNode => {
    if (data === null) return <Unread read={read} what="The runs" />;
    if (log !== undefined && log.problem !== null && log.problem.kind !== "missing") {
      return <SectionText className={log.problem.kind === "unreadable" ? "text-status-warn" : undefined}>{log.problem.detail}</SectionText>;
    }
    if (runs.length === 0) return <SectionText>No run has been recorded yet. The next start of this loop is the first.</SectionText>;
    return (
      <RecordList
        groups={[{ items: runs }]}
        first={FIRST}
        itemKey={({ run }) => run}
        render={(run) => {
          const outcome = runOutcome(run, supervisor);
          return (
            <RecordRow
              title={run.harness?.version ?? "no version"}
              status={recordStatus(outcome.word, outcome.tone)}
              facts={[iterationsOf(run), run.why]}
              value={ageOf(run.startedAt, nowMs)}
              {...sheet.row(run.run)}
            />
          );
        }}
      />
    );
  };

  return (
    <>
      <Note read={read} />
      {body()}
      <DetailSheet sheet={sheet} find={(key) => (data === null ? undefined : (runs.find(({ run }) => run === key) ?? null))}>
        {(run) => {
          const update = updateLineOf(run);
          return {
            title: `Run on ${run.harness?.version ?? "no version"}`,
            body: (
              <DetailFields
                fields={[
                  { label: "Outcome", value: runOutcome(run, supervisor).word },
                  ...(run.why === null ? [] : [{ label: "Why", value: run.why }]),
                  ...(run.iterations === null ? [] : [{ label: "Iterations", value: run.iterations }]),
                  { label: "Started", value: moment(run.startedAt) },
                  ...(run.endedAt === null ? [] : [{ label: "Ended", value: moment(run.endedAt) }]),
                  ...(update === null ? [] : [{ label: "Harness update", value: update.text }]),
                  { label: "Run", value: <span className="font-mono text-xs">{run.run}</span> },
                ]}
              />
            ),
          };
        }}
      </DetailSheet>
    </>
  );
}

type Command = ControlView["commands"][number];

const commandKey = ({ key }: Command): string => `command:${key}`;
const entryKey = ({ source, id }: HistoryEntryView): string => `${source}:${id}`;
const historyMark = (entry: HistoryEntryView): string => `history:${entryKey(entry)}`;

/** What the control record says now, this run's commands, and everything operators did before. */
export function PhoneControlHistory({ loop, status }: { loop: string; status: ControlView | null }) {
  const { read } = useLoopHistory(loop);
  const sheet = useDetailSheet("loop-control");
  const nowMs = Date.now();
  const moment = useMoment(nowMs);
  const data = read.state === "loading" ? null : read.data;
  const notes = data === null ? null : historyNotes(data);
  const commands = status?.commands ?? [];
  const entries = data?.entries ?? [];

  return (
    <>
      <Part title="Control record">
        {status === null ? (
          <SkeletonRows count={2} className="px-3" />
        ) : (
          <>
            <SectionText>
              <Toned word={status.status} />, channel {status.channel.state}
            </SectionText>
            {status.blocked && (
              <SectionText>
                Blocked ({status.blocked.source}): {status.blocked.reason}
              </SectionText>
            )}
            {commands.length === 0 ? (
              <SectionText>No commands recorded for this run.</SectionText>
            ) : (
              <RecordList
                groups={[{ items: commands }]}
                first={FIRST}
                itemKey={commandKey}
                render={(command) => (
                  <RecordRow
                    title={command.command}
                    status={recordStatus(command.outcome, OUTCOME_TONE[command.outcome])}
                    facts={[command.why]}
                    value={ageOf(command.at, nowMs)}
                    {...sheet.row(commandKey(command))}
                  />
                )}
              />
            )}
          </>
        )}
      </Part>
      <Part title="History">
        <Note read={read} />
        {data === null || notes === null ? (
          <Unread read={read} what="The history" />
        ) : entries.length === 0 ? (
          <SectionText>{notes.empty}</SectionText>
        ) : (
          <RecordList
            groups={[{ items: entries }]}
            first={FIRST}
            itemKey={entryKey}
            render={(entry) => (
              <RecordRow
                title={entry.action}
                status={recordStatus(entry.outcome, outcomeTone(entry.outcome))}
                facts={[refusalLine(entry), SOURCE_WORD[entry.source], entry.issue !== null && issueRef(entry.issue), entry.reason ?? entry.detail]}
                value={ageOf(entry.at, nowMs)}
                {...sheet.row(historyMark(entry))}
              />
            )}
          />
        )}
        {notes?.warnings.map((warning) => (
          <SectionText key={warning} className="text-status-warn">
            {warning}
          </SectionText>
        ))}
      </Part>
      <DetailSheet
        sheet={sheet}
        find={(key) => {
          const command = commands.find((item) => commandKey(item) === key);
          if (command !== undefined) {
            return {
              title: command.command,
              body: (
                <DetailFields
                  fields={[
                    { label: "Outcome", value: command.outcome },
                    ...(command.why ? [{ label: "Why", value: command.why }] : []),
                    { label: "When", value: moment(command.at) },
                  ]}
                />
              ),
            };
          }
          const entry = entries.find((item) => historyMark(item) === key);
          if (entry === undefined) return key.startsWith("history:") ? (data === null ? undefined : null) : status === null ? undefined : null;
          const refusal = refusalLine(entry);
          return {
            title: entry.action,
            body: (
              <DetailFields
                fields={[
                  { label: "Outcome", value: [entry.outcome, refusal].filter(Boolean).join(", ") },
                  { label: "Kind", value: SOURCE_WORD[entry.source] },
                  ...(entry.reason === null ? [] : [{ label: "Reason", value: entry.reason }]),
                  ...(entry.detail === null ? [] : [{ label: "Detail", value: entry.detail }]),
                  ...(entry.issue === null ? [] : [{ label: "Ticket", value: issueRef(entry.issue) }]),
                  ...(entry.via === null ? [] : [{ label: "Sent by", value: entry.via }]),
                  ...(entry.signals.length === 0 ? [] : [{ label: "Signals", value: entry.signals.join(" → ") }]),
                  { label: "When", value: moment(entry.at) },
                  ...(entry.run === null ? [] : [{ label: "Run", value: <span className="font-mono text-xs">{entry.run}</span> }]),
                ]}
              />
            ),
          };
        }}
      >
        {(record) => record}
      </DetailSheet>
    </>
  );
}
