/**
 * The New run form on a phone (#1052): one button at the foot of the Runs tab,
 * and the form in a sheet of its own, so the page opens on the runs. The state,
 * the two sends and the fields are `evals-run-form.tsx`'s, shared with the
 * desktop's card; here is only how a phone lays them out and where an answer
 * shows.
 */
import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { EvalSetView, EvalsView } from "../contracts";
import { ActionBar } from "./bottom-bar";
import { DetailSheet } from "./detail-sheet";
import { armLine, judgingSummary, MAX_ARMS } from "./evals-model";
import { ArmFields, JudgingFields, RunAnswerLine, RunFormCard, SOURCE_WORDS, SourceField, SourceFields, TRIALS_WAIT, useRunForm, type RunAnswer, type RunFormState } from "./evals-run-form";
import { HelpTip } from "./help-tip";
import { scrollToPlace } from "./scroll-to-place";
import { useDetailSheet } from "./use-detail-sheet";

/** The sheet's one record: there is one form. */
const FORM = "form";

/** The bar with the one button; off while there is nothing to open. */
function NewRunBar({ opens }: { opens?: { onOpen: () => void; record: string } }) {
  return (
    <ActionBar label="Start a run">
      <Button type="button" className="h-11 flex-1" aria-haspopup="dialog" data-record={opens?.record} disabled={opens === undefined} onClick={opens?.onOpen}>
        <Plus aria-hidden /> New run
      </Button>
    </ActionBar>
  );
}

/** The bar while the first read is out: the form's defaults come from it. */
export const NewRunWaiting = () => <NewRunBar />;

/**
 * The New run form at any width: the desktop's card, or the phone's button and
 * sheet. The form, its sends and their answer are here, over both, so a phone
 * turned on its side keeps an open sheet, and the answer of a send on its way.
 */
export function NewRun({ phone, view, setView, project, onStarted, onOpenRun, onOpenForm }: {
  phone: boolean;
  view: EvalsView | null;
  setView: EvalSetView | null;
  project: string | null;
  onStarted: () => void;
  /** Opens a run once the refreshed list has it: its card, or on a phone its sheet. */
  onOpenRun: (id: string) => void;
  /** The sheet of the form is about to open. */
  onOpenForm: () => void;
}) {
  const run = useRunForm({ view, setView, project });
  const sheet = useDetailSheet("evals-new-run");
  const { isOpen, close } = sheet;
  /** `late`: it came with no sheet open to say it, so the page has to. */
  const [answer, setAnswer] = useState<(RunAnswer & { late: boolean }) | null>(null);
  const [folded, setFolded] = useState(false);
  /** Where to go once the sheet is closed: a started run, or the answer itself, which is above a list that may be scrolled. */
  const goTo = useRef<{ run: string } | "answer" | null>(null);
  const said = useRef<HTMLDivElement>(null);

  // An answer comes long after the render that sent it: the sheet may be closed by then, or the page be on another tab.
  const now = useRef({ isOpen, mounted: true });
  useEffect(() => {
    now.current.isOpen = isOpen;
    // Said and read: the next run starts without it. A refusal stays, in the foot.
    if (isOpen) setAnswer((last) => (last?.ok ? null : last));
  }, [isOpen]);
  useEffect(() => {
    const at = now.current;
    at.mounted = true;
    return () => {
      at.mounted = false;
    };
  }, []);

  /** Only now: closing is a step back in the history, after which the router puts the page's scroll back and the sheet its focus. */
  const onClosed = (): void => {
    const to = goTo.current;
    goTo.current = null;
    if (to === "answer") {
      if (said.current !== null) scrollToPlace(said.current);
    } else if (to !== null) onOpenRun(to.run);
  };

  const settle = (next: RunAnswer): void => {
    const { isOpen: inSheet, mounted } = now.current;
    setAnswer({ ...next, late: !inSheet });
    if (!next.ok) return;
    if (next.run !== undefined) setFolded(true);
    // Unmounted, an open sheet is another form's, and closing it would take that one away.
    if (inSheet && mounted) {
      goTo.current = next.run === undefined ? "answer" : { run: next.run };
      close();
    } else if (next.run !== undefined) onOpenRun(next.run);
  };
  const submit = async (): Promise<void> => {
    setAnswer(null);
    const next = await run.submit();
    if (next === null) return;
    onStarted();
    settle(next);
  };
  const addToInbox = async (): Promise<void> => {
    setAnswer(null);
    const next = await run.addToInbox();
    if (next !== null) settle(next);
  };
  const sends = { onSubmit: () => void submit(), onAdd: () => void addToInbox() };

  const { onOpen, record } = sheet.row(FORM);
  const open = (): void => {
    // Left open, the reason's field would take focus and bring the keyboard up over the form.
    if (!run.add.pending) run.setInboxOpen(false);
    onOpenForm();
    onOpen();
  };

  return (
    <>
      {phone ? (
        <>
          {answer !== null && !isOpen && (answer.ok || answer.late) && (
            <div ref={said} className="outline-none">
              <RunAnswerLine answer={answer} className="text-sm [overflow-wrap:anywhere]" />
            </div>
          )}
          <NewRunBar opens={{ onOpen: open, record }} />
        </>
      ) : (
        <RunFormCard run={run} answer={isOpen ? null : answer} folded={folded} setFolded={setFolded} {...sends} />
      )}
      <DetailSheet sheet={sheet} find={(name) => (name === FORM ? run : null)} onClosed={onClosed}>
        {() => ({
          title: "New run",
          form: true,
          body: <FormBody run={run} />,
          foot: <FormFoot run={run} refusal={answer !== null && !answer.ok ? answer : null} {...sends} />,
        })}
      </DetailSheet>
    </>
  );
}

const FOLD_ROW = "group flex min-h-11 w-full items-center gap-2 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
const Chevron = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />;

function FormBody({ run }: { run: RunFormState }) {
  const { form, source, arms, judgeProblem, judgingOpen, setJudgingOpen } = run;
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-center gap-1.5">
          <h3 className="text-sm font-medium">What to run</h3>
          <HelpTip label="What this run does">{SOURCE_WORDS[source].about}</HelpTip>
        </div>
        <SourceField run={run} />
        <SourceFields run={run} />
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium">Arms</h3>
        <div className="divide-y border-y">
          {form.arms.map((arm, index) => {
            const row = arms.rows[index];
            if (row === undefined) return null;
            return (
              <Collapsible key={row.key} open={row.open} onOpenChange={(open) => arms.turn(index, open)}>
                <CollapsibleTrigger className={FOLD_ROW} aria-disabled={row.held || undefined}>
                  <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{armLine(arm)}</span>
                  <Chevron />
                </CollapsibleTrigger>
                <CollapsibleContent className="grid gap-3 pt-1 pb-4">
                  <ArmFields run={run} index={index} />
                  <Button type="button" variant="outline" className="h-11" aria-label={`Remove arm ${arm.name}`.trim()} disabled={form.arms.length === 1} onClick={() => arms.remove(index)}>
                    Remove arm
                  </Button>
                </CollapsibleContent>
              </Collapsible>
            );
          })}
        </div>
        <Button type="button" variant="outline" className="h-11 w-full" disabled={form.arms.length >= MAX_ARMS} onClick={arms.add}>
          <Plus aria-hidden /> Arm
        </Button>
      </section>

      {/* A tap while a judge has a problem changes nothing: taken as a close, it would fold on the keystroke that fixes it. */}
      <Collapsible open={judgingOpen || judgeProblem} onOpenChange={(open) => !judgeProblem && setJudgingOpen(open)} className="border-y">
        <CollapsibleTrigger className={FOLD_ROW} aria-disabled={judgeProblem || undefined}>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Judging &amp; limits</span>
            <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{judgingSummary(form)}</span>
          </span>
          <Chevron />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-1 pb-4">
          <JudgingFields run={run} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function FormFoot({ run, refusal, onSubmit, onAdd }: { run: RunFormState; refusal: RunAnswer | null; onSubmit: () => void; onAdd: () => void }) {
  const { cost, chips, ready, blocker, emptyPrs, start, add, reason, setReason, inboxOpen, setInboxOpen } = run;
  const addButton = useRef<HTMLButtonElement>(null);
  // One send at a time: the sheet has one place for an answer.
  const busy = start.pending || add.pending;
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex items-start gap-1.5">
        <p className="min-w-0 flex-1 text-xs tabular-nums">{chips.join(" · ")}</p>
        <HelpTip label="About this estimate" className="mt-px">
          <span className="block">{cost.text}</span>
          <span className="mt-1 block">{TRIALS_WAIT}</span>
        </HelpTip>
      </div>
      {blocker !== null && <p className={cn("text-xs [overflow-wrap:anywhere]", emptyPrs ? "text-muted-foreground" : "text-status-warn")}>{blocker}</p>}
      {start.why !== null && <p className="text-xs text-muted-foreground">{start.why}</p>}
      {/* A refusal can list many problems, and the buttons under it must stay on the screen. */}
      {refusal !== null && <RunAnswerLine answer={refusal} className="max-h-32 overflow-y-auto overscroll-contain text-xs [overflow-wrap:anywhere]" />}
      {inboxOpen ? (
        <>
          <Input className="h-11" placeholder="Why (optional)" aria-label="Why add to the inbox" value={reason} autoFocus onChange={(event) => setReason(event.target.value)} />
          <Button type="button" className="h-11 w-full" disabled={!ready || add.disabled || busy} onClick={onAdd}>
            {run.addWords}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-11 w-full"
            disabled={add.pending}
            onClick={() => {
              // Drawn at once, so focus goes back to the button that opened this and not to the sheet's top.
              flushSync(() => setInboxOpen(false));
              addButton.current?.focus();
            }}
          >
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button type="button" className="h-11 w-full" disabled={!ready || start.disabled || busy} onClick={onSubmit}>
            {run.startWords}
          </Button>
          <Button ref={addButton} type="button" variant="outline" className="h-11 w-full" disabled={!ready || add.disabled || busy} onClick={() => setInboxOpen(true)}>
            Add to inbox
          </Button>
        </>
      )}
    </div>
  );
}
