/**
 * What the Inbox, Proposals, Suggestions and, on a phone, Test set screens of
 * Evals share: the words of an answer, drawn alike at both widths, and on a
 * phone (#1055) where an answer goes: in the sheet a row opens, or above the list. That one is of the screen
 * and not of the sheet, since an answer can come after the sheet is closed.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";

import type { EvalInboxWriteResult, EvalOpenPrResult } from "../contracts";
import { CommandNotice } from "./command";
import type { CommandError, Result } from "./command-model";
import { scrollToPlace } from "./scroll-to-place";
import { useDetailSheet } from "./use-detail-sheet";

/** A write's answer as the entry's notice: the transport error, the CLI's refusal verbatim, or `done` (given the answer). */
export function inboxNotice(
  result: Result<EvalInboxWriteResult | null, CommandError>,
  refused: string,
  done: (value: EvalInboxWriteResult | null) => string,
): ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  if (result.value !== null && !result.value.ok) return <span>{refused}: {result.value.why}</span>;
  return <span className="text-status-good">{done(result.value)}</span>;
}

// A queued remote start answers null: the run has no id until the machine takes it.
export const startNotice = (result: Result<EvalInboxWriteResult | null, CommandError>): ReactNode =>
  inboxNotice(result, "Not started", (value) =>
    value?.ok && value.run !== undefined ? `Started ${value.run}. It shows in Runs as its trials run.` : "Started. It shows in Runs as its trials run.");

export const dismissNotice = (result: Result<EvalInboxWriteResult | null, CommandError>): ReactNode =>
  inboxNotice(result, "Not dismissed", () => "Dismissed. It leaves the inbox.");

/** What Open PR answered: the PR to go to, or why there is none. */
export function openPrNotice(result: Result<EvalOpenPrResult | null, CommandError>): ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  if (result.value === null) return <span>Waiting for the machine…</span>;
  if (!result.value.ok) return <span className="text-status-warn">{result.value.why}</span>;
  const pr = result.value;
  return (
    <span>
      {pr.kind === "opened" ? "Opened " : "Already open: "}
      <a href={pr.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">PR #{pr.number}</a>
      {" — a person merges it."}
    </span>
  );
}

/** The rows of a list reach both edges of the phone, under text that starts where the page's own does. */
export const PhoneRows = ({ children }: { children: ReactNode }) => (
  <div data-page-bleed className="[&_[data-slot=fold]>h3>button]:px-4 [&_[data-slot=record-list]>p]:px-4">{children}</div>
);

/**
 * Work that waits for a sheet to be gone and must happen all the same. What
 * `leave` is given is dropped when the sheet opens again or the page goes
 * first; what is owed here is then done at that moment. Once, whichever comes.
 */
export function useOwed(): { owe: (work: () => void) => void; pay: () => void } {
  const [owed, setOwed] = useState<{ work: () => void } | null>(null);
  // The work is the cleanup: it runs when `pay` clears it, and when the page goes.
  useEffect(() => owed?.work, [owed]);
  return { owe: (work) => setOwed({ work }), pay: () => setOwed(null) };
}

/**
 * The sheet of one of these lists, and where the answer of an action shows
 * once the action took its record away: above the list, with the sheet closed.
 * `refresh` reads the list again. An answer is given as its own `AnswerLine`.
 */
export function useListSheet(id: string, refresh: () => void) {
  const sheet = useDetailSheet(id);
  const { isOpen, record, isOn, leave } = sheet;
  const [said, setSaid] = useState<{ line: ReactNode; turn: number } | null>(null);
  /** A line of its own for each answer: the same words twice would change nothing on the page, and not be announced. */
  const say = (line: ReactNode): void => setSaid((last) => ({ line, turn: (last?.turn ?? 0) + 1 }));
  const line = useRef<HTMLDivElement>(null);
  const { owe, pay } = useOwed();
  useEffect(() => {
    if (!isOpen) return;
    // Said and read: what is opened next is not what it was about.
    setSaid(null);
    // Opened again while it slid out, so the list is read now.
    pay();
  }, [isOpen, record]);

  /** The action took `about` off the list. `then` goes on from there; without it the page goes to the answer. */
  const settled = (about: string, answer: ReactNode, then?: () => void): void => {
    if (isOn(about)) {
      say(answer);
      const closing = leave(() => {
        pay();
        if (then !== undefined) then();
        else if (line.current !== null) scrollToPlace(line.current);
      });
      // Read at once, the list would drop the record under the sheet that slides out. Under a ticket the sheet stays, and the list must not wait for it.
      if (closing) owe(refresh);
      else refresh();
      return;
    }
    refresh();
    // Under another record's sheet the page stays: the operator went on.
    if (then === undefined || !isOn(null)) say(answer);
    // Closed, or about to be: a sheet still on its way out is waited for.
    else if (!leave(then)) then();
  };
  /** The record stays, and the sheet that asked says the answer. Closed since, it cannot, so the page does. */
  const stays = (about: string, answer: ReactNode): void => {
    refresh();
    if (!isOn(about)) say(answer);
  };
  return {
    sheet,
    settled,
    stays,
    /** Goes above the list. */
    answer: said !== null && (
      <div key={said.turn} ref={line} className="text-xs outline-none [overflow-wrap:anywhere]">{said.line}</div>
    ),
  };
}
