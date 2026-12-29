/**
 * The improver's proposals on a phone (#1055), by what each one needs: a PR, a
 * step on another tab, or nothing yet. Those that need nothing, being tested or
 * settled, are in closed folds. The groups and the marks are decided in
 * `evals-model.ts`; `evals-proposals.tsx` holds the read and draws the
 * desktop's table.
 */
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { EvalOpenPrResult, EvalProposalRowView } from "../contracts";
import { AnswerLine } from "./command";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { openPrNotice, PhoneRows, useListSheet } from "./evals-list-parts";
import {
  conditionsMet,
  proposalGroups,
  proposalLabel,
  proposalMark,
  proposalNextTab,
  proposalOpensPr,
  proposalStanding,
  proposalTitle,
  proposalVerdictSummary,
  settledSummary,
  verdictConditions,
  type EvalsTab,
} from "./evals-model";
import { Fold } from "./fold";
import { RecordList, RecordRow, StatusMark } from "./record-row";
import { screenProject } from "./screen-project";
import { useTimeFormat } from "./use-reads";
import { useRunSends } from "./use-run-sends";

/** How many proposals of a group that waits show before "Show all". */
const FIRST = 5;

/** The link to the PR in an answer, tall enough for a thumb. */
const LINKS = "[&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center";

const noRefresh = (): void => {};

export function ProposalsPhone({ phone, rows, onOpenRun, onOpenTab }: {
  /** The list is a phone's; the sheet is there at any width, so a phone turned on its side keeps it. */
  phone: boolean;
  /** Undefined while the first read is out. */
  rows: readonly EvalProposalRowView[] | undefined;
  onOpenRun: (id: string) => void;
  onOpenTab: (tab: EvalsTab) => void;
}) {
  const tf = useTimeFormat();
  // Nothing done here takes a proposal off the list, so there is nothing to read again.
  const { sheet, stays, answer } = useListSheet("evals-proposals", noRefresh);
  const opens = useRunSends<EvalOpenPrResult>("/api/evals/proposals/open-pr");
  const openPr = async (id: string): Promise<void> => {
    const result = await opens.send(id, { proposal: id });
    if (result !== null) stays(id, <AnswerLine className={LINKS}>{openPrNotice(result)}</AnswerLine>);
  };
  const groups = proposalGroups(rows ?? []);
  const project = screenProject();
  const draw = (row: EvalProposalRowView) => (
    <RecordRow
      className="px-4"
      title={proposalTitle(row)}
      value={<StatusMark status={proposalMark(row)} />}
      facts={[conditionsMet(row.verdict), `from ${row.run}`, tf.day(row.createdAt)]}
      {...sheet.row(row.id)}
    />
  );
  const list = (items: readonly EvalProposalRowView[], heading?: string) => (
    <RecordList groups={[{ heading, items }]} first={heading === undefined ? undefined : FIRST} itemKey={(row) => row.id} render={draw} />
  );
  return (
    <>
      {answer}
      {phone && rows !== undefined && rows.length > 0 && (
        <PhoneRows>
          {list(groups.ready, `Ready for a PR ${groups.ready.length}`)}
          {list(groups.waiting, `Waiting on you ${groups.waiting.length}`)}
          <div className="divide-y border-t">
            {groups.testing.length > 0 && (
              <Fold level={3} memory={`${project}-evals-proposals-testing`} title="Being tested" count={groups.testing.length}>
                {list(groups.testing)}
              </Fold>
            )}
            {groups.settled.length > 0 && (
              <Fold level={3} memory={`${project}-evals-proposals-settled`} title="Settled" count={groups.settled.length} summary={settledSummary(groups.settled)}>
                {list(groups.settled)}
              </Fold>
            )}
          </div>
        </PhoneRows>
      )}
      <DetailSheet
        sheet={sheet}
        find={(id) => (rows === undefined ? undefined : (rows.find((row) => row.id === id) ?? null))}
        onClosed={() => {
          if (sheet.record !== null) opens.forget(sheet.record);
        }}
      >
        {(row) => {
          const next = proposalNextTab(row);
          return {
            title: proposalLabel(row),
            body: <ProposalBody row={row} onOpenRun={(id) => sheet.leave(() => onOpenRun(id))} />,
            foot: proposalOpensPr(row) ? (
              <OpenPrFoot opens={opens} id={row.id} onOpen={() => void openPr(row.id)} />
            ) : (
              next !== null && (
                <Button
                  type="button"
                  className="h-11 w-full"
                  onClick={() =>
                    sheet.leave(() => {
                      onOpenTab(next);
                      // The other tab is a list of its own, which would open as far down as this one was read.
                      window.scrollTo({ top: 0, behavior: "instant" });
                    })
                  }
                >
                  {next === "inbox" ? "Go to Inbox" : "Go to Test set"}
                </Button>
              )
            ),
          };
        }}
      </DetailSheet>
    </>
  );
}

function OpenPrFoot({ opens, id, onOpen }: { opens: ReturnType<typeof useRunSends<EvalOpenPrResult>>; id: string; onOpen: () => void }) {
  const { state, answer } = opens.of(id);
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {answer === null ? (
        <p className="text-xs text-muted-foreground">Opens a PR against ralph with this change and its evidence; it is never merged for you.</p>
      ) : (
        <AnswerLine answer={answer} className={cn("text-sm [overflow-wrap:anywhere]", LINKS)}>{openPrNotice(answer)}</AnswerLine>
      )}
      <Button type="button" className="h-11 w-full" disabled={opens.disabled || state !== "idle"} onClick={onOpen}>
        {state === "queued" ? "Waiting for the machine…" : state === "pending" ? "Opening…" : "Open PR"}
      </Button>
      {opens.why !== null && <p className="text-xs text-muted-foreground">{opens.why}</p>}
    </div>
  );
}

function ProposalBody({ row, onOpenRun }: { row: EvalProposalRowView; onOpenRun: (id: string) => void }) {
  const tf = useTimeFormat();
  const verdict = proposalVerdictSummary(row.verdict);
  const runs = [
    { label: "From", id: row.run },
    ...(row.runs.subset === null ? [] : [{ label: "Subset", id: row.runs.subset }]),
    ...(row.runs.full === null ? [] : [{ label: "Full set", id: row.runs.full }]),
  ];
  const mark = proposalMark(row);
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <StatusMark status={{ tone: mark.tone, label: proposalStanding(row) }} />
        <span>{tf.stamp(row.createdAt)}</span>
      </p>
      {row.target !== undefined && <p className="text-sm font-medium [overflow-wrap:anywhere]">{row.target}</p>}
      {row.reason !== null && <p className="text-sm [overflow-wrap:anywhere]">{row.reason}</p>}
      {verdict !== null && (
        <section aria-label="Verdict" className="space-y-1 text-xs [overflow-wrap:anywhere]">
          <p className={cn("font-medium", row.verdict!.pass ? "text-status-good" : "text-status-bad")}>{verdict.headline}</p>
          <ul className="space-y-1 tabular-nums">
            {verdictConditions(row.verdict).map((condition, index) => <li key={index} className={cn(!condition.pass && "text-status-warn")}>{condition.label}</li>)}
          </ul>
        </section>
      )}
      <DetailFields
        fields={[
          // A project that relays no details sends neither.
          ...(row.rationale ? [{ label: "Why the improver proposed it", value: row.rationale }] : []),
          ...(row.answers !== undefined && row.answers.length > 0
            ? [{
                label: "Changes",
                value: row.answers.map((change, index) => (
                  <span key={index} className="block py-1">
                    <Badge variant="outline" className="max-w-full whitespace-normal">{change.knob} → {change.target}</Badge>
                    <span className="block">{change.change}</span>
                  </span>
                )),
              }]
            : []),
        ]}
      />
      <section aria-label="Runs">
        <h3 className="text-xs text-muted-foreground">Runs</h3>
        {/* The rows start where the sheet's own text does. */}
        <div className="-mx-4 divide-y border-y">
          {runs.map((run) => <RecordRow key={run.label} className="px-4" title={run.id} value={run.label} onOpen={() => onOpenRun(run.id)} />)}
        </div>
      </section>
    </div>
  );
}
