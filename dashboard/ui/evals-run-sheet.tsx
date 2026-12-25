/**
 * The New run form on a phone (#1052): one button at the foot of the Runs tab,
 * and the form in a sheet of its own, so the page opens on the runs. The state,
 * the two sends and the fields are `evals-run-form.tsx`'s, shared with the
 * desktop's card; here is only how a phone lays them out and where an answer
 * shows.
 */
import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { EvalSetView, EvalsView } from "../contracts";
import { ActionBar } from "./bottom-bar";
import { AnswerLine } from "./command";
import { DetailSheet } from "./detail-sheet";
import { armLine, hasFieldProblems, judgingSummary, MAX_ARMS } from "./evals-model";
import { ArmFields, JudgingFields, nextArm, SOURCE_WORDS, SourceField, SourceFields, TRIALS_WAIT, useRunForm, type RunAnswer, type RunFormState } from "./evals-run-form";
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

export function NewRunSheet({ view, setView, project, onStarted, onOpenRun }: {
  view: EvalsView | null;
  setView: EvalSetView | null;
  project: string | null;
  onStarted: () => void;
  /** Scrolls to a run's card once the refreshed list draws it. */
  onOpenRun: (id: string) => void;
}) {
  // Here and not in the sheet, which is taken down when it closes: what was typed stays.
  const run = useRunForm({ view, setView, project });
  const arms = useArmFolds(run);
  const sheet = useDetailSheet("evals-new-run");
  const { isOpen, close } = sheet;
  /** `late`: it came after the operator closed the sheet, so the page has to say it. */
  const [answer, setAnswer] = useState<(RunAnswer & { late: boolean }) | null>(null);
  /** Where to go once the sheet is closed: a started run, or the answer itself, which is above a list that may be scrolled. */
  const [goTo, setGoTo] = useState<{ run: string } | "answer" | null>(null);
  const said = useRef<HTMLDivElement>(null);

  // An answer comes long after the render that sent it.
  const openNow = useRef(isOpen);
  useEffect(() => {
    openNow.current = isOpen;
    // Said and read: the next run starts without it. A refusal stays, in the foot.
    if (isOpen) setAnswer((last) => (last?.ok ? null : last));
  }, [isOpen]);

  // Closing is a step back in the history, and the router then puts the page's
  // scroll back: a jump made before that would be undone.
  useEffect(() => {
    if (goTo === null || isOpen) return;
    setGoTo(null);
    if (goTo !== "answer") onOpenRun(goTo.run);
    // A turn later, as `onOpenRun` looks for its card: the router's own scroll comes after this effect.
    else window.setTimeout(() => said.current !== null && scrollToPlace(said.current), 0);
  }, [goTo, isOpen, onOpenRun]);

  const settle = (next: RunAnswer): void => {
    const late = !openNow.current;
    setAnswer({ ...next, late });
    if (!next.ok) return;
    if (next.run !== undefined) setGoTo({ run: next.run });
    // Late, the operator is reading something else by now.
    else if (!late) setGoTo("answer");
    close();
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

  const { onOpen, record } = sheet.row(FORM);
  const open = (): void => {
    // Left open, the reason's field would take focus and bring the keyboard up over the form.
    if (!run.add.pending) run.setInboxOpen(false);
    onOpen();
  };

  return (
    <>
      {answer !== null && !isOpen && (answer.ok || answer.late) && (
        <div ref={said} className="outline-none">
          <AnswerLine className="text-sm [overflow-wrap:anywhere]">{answer.notice}</AnswerLine>
        </div>
      )}
      <NewRunBar opens={{ onOpen: open, record }} />
      <DetailSheet sheet={sheet} find={(name) => (name === FORM ? run : null)}>
        {() => ({
          title: "New run",
          form: true,
          body: <FormBody run={run} arms={arms} />,
          foot: <FormFoot run={run} refusal={answer !== null && !answer.ok ? answer.notice : null} onSubmit={() => void submit()} onAdd={() => void addToInbox()} />,
        })}
      </DetailSheet>
    </>
  );
}

interface ArmFolds {
  /** One per arm, in the form's order. */
  rows: readonly { key: number; open: boolean; held: boolean }[];
  turn: (index: number, open: boolean) => void;
  add: () => void;
  remove: (index: number) => void;
}

/**
 * Which arms are open. An arm has nothing of its own to be known by (its name
 * is typed), and by its place a removed arm would hand its fold to the next
 * one, so each gets a key here, and arms come and go only through this.
 */
function useArmFolds({ form, set, armIssues }: RunFormState): ArmFolds {
  const [keys, setKeys] = useState<readonly number[]>(() => form.arms.map((_, index) => index));
  const [opened, setOpened] = useState<readonly number[]>([]);
  const next = useRef(keys.length);
  const rows = form.arms.map((_, index) => {
    const key = keys[index] ?? index;
    // Not to be closed while it has a problem: Start is off and the reason would be out of sight.
    return { key, open: opened.includes(key), held: hasFieldProblems([armIssues[index] ?? {}]) };
  });
  // Kept as open and not worked out on each draw: the keystroke that fixes the
  // field would fold it shut and drop the focused input (as `judgingOpen`).
  const troubled = rows.filter((row) => row.held && !row.open).map((row) => row.key);
  if (troubled.length > 0) setOpened([...opened, ...troubled]);

  return {
    rows,
    turn: (index, open) => {
      const row = rows[index];
      if (row === undefined || row.held) return;
      setOpened(open ? [...opened, row.key] : opened.filter((key) => key !== row.key));
    },
    add: () => {
      const key = next.current++;
      set({ arms: [...form.arms, nextArm(form.arms)] });
      setKeys([...keys, key]);
      setOpened([...opened, key]);
    },
    remove: (index) => {
      set({ arms: form.arms.filter((_, at) => at !== index) });
      setKeys(keys.filter((_, at) => at !== index));
      setOpened(opened.filter((key) => key !== keys[index]));
    },
  };
}

const FOLD_ROW = "group flex min-h-11 w-full items-center gap-2 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
const Chevron = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />;

function FormBody({ run, arms }: { run: RunFormState; arms: ArmFolds }) {
  const { form, source, judgeProblem, judgingOpen, setJudgingOpen } = run;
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

function FormFoot({ run, refusal, onSubmit, onAdd }: { run: RunFormState; refusal: ReactNode; onSubmit: () => void; onAdd: () => void }) {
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
      {refusal !== null && <AnswerLine className="max-h-32 overflow-y-auto text-xs [overflow-wrap:anywhere]">{refusal}</AnswerLine>}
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
