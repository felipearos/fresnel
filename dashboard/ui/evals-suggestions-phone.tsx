/**
 * The merged PRs suggested for the test set on a phone (#1055): a row per PR
 * with why it ranks in a few words, the sheet with every reason, and the add
 * form as the sheet's second view. `evals-suggestions.tsx` holds the read and
 * draws the desktop's cards.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { EvalSetWriteResult, EvalSuggestionView } from "../contracts";
import { AnswerLine } from "./command";
import { DetailFields, DetailSheet, type SheetView } from "./detail-sheet";
import { PhoneRows, useListSheet } from "./evals-list-parts";
import { buildCaseAdd, signalsLine, signalWord, suggestionAddForm, suggestionLabel, type CaseAddForm } from "./evals-model";
import { CASE_ADD_INTRO, CaseAddFields, writeNotice } from "./evals-set-parts";
import { RecordList, RecordRow } from "./record-row";
import { useTimeFormat } from "./use-reads";
import { useRunSends } from "./use-run-sends";

/** How many suggestions show before "Show all". */
const FIRST = 8;

/** The name of the add form's view in a suggestion's sheet. */
const ADD = "add";

const formOf = (suggestion: EvalSuggestionView): CaseAddForm => ({ repo: "", prs: "", reason: "", tags: "", notes: "", ...suggestionAddForm(suggestion) });

export function SuggestionsPhone({ phone, rows, onChanged }: {
  /** The list is a phone's; the sheet is there at any width, so a phone turned on its side keeps it, and what was typed. */
  phone: boolean;
  /** Undefined while the first read is out. */
  rows: readonly EvalSuggestionView[] | undefined;
  onChanged: () => void;
}) {
  const tf = useTimeFormat();
  const { sheet, onClosed, settled, stays, answer } = useListSheet("evals-suggestions", onChanged);
  const adds = useRunSends<EvalSetWriteResult>("/api/evals/set/add");
  /** The forms as edited, by PR: Back, or a closed sheet, must not lose what was typed. */
  const [forms, setForms] = useState<ReadonlyMap<string, CaseAddForm>>(new Map());

  const add = async (suggestion: EvalSuggestionView, body: { repo: string; prs: number[] }): Promise<void> => {
    const id = suggestionLabel(suggestion);
    const result = await adds.send(id, body);
    if (result === null) return;
    if (!result.ok || result.value?.ok === false) return stays(id, <AnswerLine>{writeNotice(result, "Not added", "")}</AnswerLine>);
    setForms((last) => new Map([...last].filter(([key]) => key !== id)));
    // A queued remote add answers null: nothing is committed yet, so there is no id to name.
    const as = result.value === null ? "" : ` as case ${result.value.id}`;
    // As sent: the form can name other pull requests than the suggestion's.
    settled(id, <AnswerLine className="text-status-good">{`Added ${body.repo}#${body.prs.join(", #")}${as}. It shows in the Test set.`}</AnswerLine>);
  };

  const addView = (suggestion: EvalSuggestionView): SheetView => {
    const id = suggestionLabel(suggestion);
    const form = forms.get(id) ?? formOf(suggestion);
    const built = buildCaseAdd(form);
    const { state, answer: said } = adds.of(id);
    const busy = state !== "idle";
    return {
      title: "Add this PR as a case",
      form: true,
      body: (
        // What is on its way is what will be added: a change made now would be lost with the form.
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <p className="text-xs text-muted-foreground">{CASE_ADD_INTRO}</p>
          <CaseAddFields form={form} onChange={(next) => setForms((last) => new Map(last).set(id, next))} />
        </fieldset>
      ),
      foot: (
        <div className="flex w-full min-w-0 flex-col gap-2">
          {said !== null && <AnswerLine answer={said} className="text-xs [overflow-wrap:anywhere]">{writeNotice(said, "Not added", "Added.")}</AnswerLine>}
          {!built.ok && <p className="text-xs text-status-warn">{built.why}</p>}
          <Button type="button" className="h-11 w-full" disabled={!built.ok || adds.disabled || busy} onClick={() => built.ok && void add(suggestion, built.body)}>
            {state === "queued" ? "Waiting for the machine…" : busy ? "Adding…" : "Add"}
          </Button>
          {adds.why !== null && <p className="text-xs text-muted-foreground">{adds.why}</p>}
        </div>
      ),
    };
  };

  return (
    <>
      {answer}
      {phone && rows !== undefined && rows.length > 0 && (
        <PhoneRows>
          <RecordList
            groups={[{ items: rows }]}
            first={FIRST}
            itemKey={suggestionLabel}
            render={(row) => (
              <RecordRow className="px-4" title={row.title} facts={[`#${row.pr}`, tf.day(row.mergedAt), signalsLine(row.reasons)]} factLines={2} {...sheet.row(suggestionLabel(row))} />
            )}
          />
        </PhoneRows>
      )}
      <DetailSheet
        sheet={sheet}
        find={(id) => (rows === undefined ? undefined : (rows.find((row) => suggestionLabel(row) === id) ?? null))}
        onClosed={() => {
          if (sheet.record !== null) adds.forget(sheet.record);
          onClosed();
        }}
      >
        {(row) => ({
          title: row.title,
          body: <SuggestionBody suggestion={row} />,
          foot: (
            <Button type="button" className="h-11 w-full" onClick={() => sheet.show(ADD)}>
              Add to test set
            </Button>
          ),
          views: { [ADD]: addView(row) },
        })}
      </DetailSheet>
    </>
  );
}

function SuggestionBody({ suggestion }: { suggestion: EvalSuggestionView }) {
  const tf = useTimeFormat();
  return (
    <div className="space-y-3">
      <a href={suggestion.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-mono text-sm underline underline-offset-4 [overflow-wrap:anywhere]">
        {suggestionLabel(suggestion)}
      </a>
      <section aria-label="Why it is suggested" className="space-y-2">
        <h3 className="text-xs text-muted-foreground">Why it is suggested</h3>
        {suggestion.reasons.length === 0 ? (
          <p className="text-sm">No reason given.</p>
        ) : (
          <ul className="space-y-2">
            {suggestion.reasons.map((reason, index) => (
              <li key={index} className="text-sm leading-5 [overflow-wrap:anywhere]">
                <span className="block font-medium first-letter:uppercase">{signalWord(reason.signal)}</span>
                <span className="block">{reason.text}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <DetailFields
        fields={[
          { label: "Merged", value: tf.stamp(suggestion.mergedAt) },
          ...(suggestion.tickets.length > 0 ? [{ label: "Tickets", value: suggestion.tickets.map((ticket) => `#${ticket}`).join(", ") }] : []),
          { label: "Ranking score", value: suggestion.score },
        ]}
      />
    </div>
  );
}
