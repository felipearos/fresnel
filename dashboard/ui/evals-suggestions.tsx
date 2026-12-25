/**
 * The Evals tab's Suggestions screen (#858): merged PRs the live signals say
 * the loops struggled with, ranked by the server as candidates for the test
 * set. The operator judges each by its reasons and adds it through the Test
 * set's own add form, prefilled, so a case is added one way from either screen.
 *
 * The suggestions are a relayed snapshot and the add is the relayed set-add
 * command, so the remote page does all of it. The order is the server's: the
 * page never re-sorts. Every decision is in `evals-model.ts`
 * and `evals-screen-model.ts`. On a phone they are rows with a sheet each
 * (`evals-suggestions-phone.tsx`).
 */
import { CircleAlert } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { usePhone } from "@/hooks/use-mobile";
import type { EvalSuggestionView } from "../contracts";
import { AnswerLine } from "./command";
import { missingLine, suggestionAddForm, suggestionLabel } from "./evals-model";
import { evalsScreen } from "./evals-screen-model";
import { AddCaseCard } from "./evals-set";
import { SuggestionsPhone } from "./evals-suggestions-phone";
import { Quiet } from "./label";
import { SkeletonCards, SkeletonRows } from "./loading";
import { PageProse } from "./page-frame";
import { ReadNote } from "./read-note";
import { useEvalSuggestions, useTimeFormat } from "./use-reads";
import { Tip } from "./tip";

function SuggestionRow({ suggestion, onChanged, onAdded }: { suggestion: EvalSuggestionView; onChanged: () => void; onAdded: (line: string) => void }) {
  const tf = useTimeFormat();
  const [adding, setAdding] = useState(false);
  return (
    <Card data-item-card className="gap-3 py-4 shadow-none">
      <CardContent className="space-y-2 px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">{suggestion.title}</div>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <a href={suggestion.url} target="_blank" rel="noopener noreferrer" className="font-mono underline-offset-2 hover:underline">
                {suggestionLabel(suggestion)}
              </a>
              <Tip content={tf.stamp(suggestion.mergedAt)}>
                <span>merged {tf.date(suggestion.mergedAt)}</span>
              </Tip>
              {suggestion.tickets.length > 0 && <span>tickets {suggestion.tickets.map((ticket) => `#${ticket}`).join(", ")}</span>}
              {/* The score only orders the list; the reasons are what the operator judges. */}
              <Tip content="Ranking score">
                <span>score {suggestion.score}</span>
              </Tip>
            </div>
          </div>
          <Button size="sm" variant={adding ? "ghost" : "outline"} onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add"}</Button>
        </div>
        <ul className="space-y-1 text-xs">
          {suggestion.reasons.map((reason, index) => (
            <li key={`${reason.signal}-${index}`} className="flex items-start gap-2">
              <Badge variant="outline" className="text-[10px]">{reason.signal}</Badge>
              <span>{reason.text}</span>
            </li>
          ))}
        </ul>
        {adding && (
          // A successful add holds the PR in the set, so the refresh drops this
          // row and the form's own notice with it: the screen says it instead.
          <AddCaseCard
            view={null}
            onChanged={onChanged}
            onAdded={(id) => onAdded(`Added ${suggestionLabel(suggestion)} as case ${id}. It shows in the Test set.`)}
            initial={suggestionAddForm(suggestion)}
            title="Add this PR as a case"
            done="Added. It shows in the Test set and leaves these suggestions."
            doneSaidAbove
          />
        )}
      </CardContent>
    </Card>
  );
}

export function EvalSuggestionsScreen() {
  const phone = usePhone();
  const { read, refresh } = useEvalSuggestions();
  const [added, setAdded] = useState<string | null>(null);
  const screen = evalsScreen(read, (view) => view.suggestions.length, (view) => view.missing.length);
  const missing = screen.view === null ? null : missingLine(screen.view.missing);
  return (
    <div className="space-y-4">
      <PageProse
        className="text-xs text-muted-foreground"
        text="Merged PRs the loops struggled with, most telling first. Add the ones worth replaying to the test set."
      />
      {screen.stale && <ReadNote read={read} />}
      {screen.show === "problem" && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>The suggestions could not be read</AlertTitle>
          <AlertDescription><p className="font-mono text-xs break-all">{screen.problem}</p></AlertDescription>
        </Alert>
      )}
      {screen.show === "failed" && <Quiet>{screen.message}</Quiet>}
      {screen.show === "loading" && (phone ? <SkeletonRows count={5} /> : <SkeletonCards count={3} className="md:grid-cols-1 xl:grid-cols-1" />)}
      {added !== null && <AnswerLine className="text-xs text-status-good">{added}</AnswerLine>}
      {missing !== null && <p className="text-xs text-status-warn">{missing}</p>}
      {screen.show === "pending" && <Quiet>Reading the merged PRs and the tracker; the suggestions appear on the next refresh.</Quiet>}
      {screen.show === "empty" && (
        <Quiet>No merged PR shows the loops struggling, or every one that does is already in the set.</Quiet>
      )}
      {/* Beside a problem too: the first failed refresh on the machine keeps its last good list. */}
      <SuggestionsPhone phone={phone} rows={screen.show === "loading" ? undefined : (screen.view?.suggestions ?? [])} onChanged={refresh} />
      {!phone && screen.view?.suggestions.map((suggestion) => (
        <SuggestionRow key={`${suggestion.repo}#${suggestion.pr}`} suggestion={suggestion} onChanged={refresh} onAdded={setAdded} />
      ))}
    </div>
  );
}
