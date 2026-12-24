/**
 * The Evals tab's Proposals screen (#874): what the improver proposed from a
 * finished run, and where each proposal stands — its subset run, its full-set
 * run and the verdict that settled it. Nothing here starts a run: a proposal's
 * subset run waits in the Inbox for a Start click.
 *
 * The proposals are a relayed snapshot, so the remote page shows them too. The
 * rationale and the analyst's answers arrive only from a project that relays
 * eval patches, so a row without them says nothing about them. The order is
 * the server's (newest first): the page never re-sorts. Labels are in
 * `evals-model.ts`.
 *
 * A passed proposal has one action, Open PR (#875): a command request that
 * opens a PR against ralph with the change and its evidence. A person merges
 * it there; nothing on this page merges or applies anything. A test-set
 * proposal (#878) never opens a PR: it is confirmed on the Test set screen.
 */
import { CircleAlert } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { EvalOpenPrResult, EvalProposalRowView } from "../contracts";
import { AnswerLine, CommandNotice, useCommand } from "./command";
import { isTestSetProposal, proposalLabel, proposalOpensPr, proposalStatus, proposalVerdictSummary, type EvalsTab, type ProposalTone } from "./evals-model";
import { evalsScreen } from "./evals-screen-model";
import { Quiet } from "./label";
import { SkeletonTable } from "./loading";
import { PageProse } from "./page-frame";
import { ReadNote } from "./read-note";
import { useEvalProposals, useTimeFormat } from "./use-reads";
import { DisabledTip, Tip } from "./tip";

const TONE_CLASS: Record<ProposalTone, string> = {
  good: "text-status-good",
  bad: "text-status-bad",
  neutral: "",
};

/** A run link: a button, because the Runs screen is a tab of this page, not a route. */
function RunLink({ label, id, onOpenRun }: { label: string; id: string; onOpenRun: (id: string) => void }) {
  return (
    <div>
      <span className="text-muted-foreground">{label} </span>
      <button type="button" className="font-mono underline underline-offset-2 hover:text-foreground" onClick={() => onOpenRun(id)}>{id}</button>
    </div>
  );
}

/**
 * Open PR (#875), shown on a passed proposal only. The machine re-checks the
 * verdict before it opens anything, so a stale row is refused there, not here.
 */
function OpenPr({ proposal }: { proposal: string }) {
  const open = useCommand("/api/evals/proposals/open-pr");
  const [notice, setNotice] = useState<React.ReactNode>(null);
  const send = async (): Promise<void> => {
    const result = await open.send<EvalOpenPrResult>({ proposal });
    if (!result.ok) setNotice(<CommandNotice error={result.error} />);
    else if (result.value === null) setNotice(<span>Waiting for the machine…</span>);
    else if (!result.value.ok) setNotice(<span className="text-status-warn">{result.value.why}</span>);
    else {
      const pr = result.value;
      setNotice(
        <span>
          {pr.kind === "opened" ? "Opened " : "Already open: "}
          <a href={pr.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">PR #{pr.number}</a>
          {" — a person merges it."}
        </span>,
      );
    }
  };
  return (
    <div className="space-y-1">
      <DisabledTip why={open.why} disabled={open.disabled || open.pending}>
        <Tip content="Opens a PR against ralph with this change and its evidence; it is never merged for you.">
          <Button size="xs" disabled={open.disabled || open.pending} onClick={() => void send()}>
            {open.queued ? "Waiting for the machine…" : open.pending ? "Opening…" : "Open PR"}
          </Button>
        </Tip>
      </DisabledTip>
      {notice !== null && <AnswerLine answer={notice} className="text-xs">{notice}</AnswerLine>}
    </div>
  );
}

/**
 * Where a proposal's next step waits, if it is on another screen: a proposed
 * one's subset run in the Inbox, a suggested set change on the Test set.
 */
const nextStepTab = (row: Pick<EvalProposalRowView, "status" | "kind">): EvalsTab | null =>
  row.status === "proposed" ? "inbox" : row.status === "suggested" && isTestSetProposal(row.kind) ? "set" : null;

function ProposalRow({ row, onOpenRun, onOpenTab }: { row: EvalProposalRowView; onOpenRun: (id: string) => void; onOpenTab: (tab: EvalsTab) => void }) {
  const tf = useTimeFormat();
  const status = proposalStatus(row.status, row.kind);
  const next = nextStepTab(row);
  const verdict = proposalVerdictSummary(row.verdict);
  return (
    <TableRow>
      <TableCell className="align-top">
        <div className="font-medium">{proposalLabel(row)}</div>
        {row.target !== undefined && <div className="text-xs">{row.target}</div>}
        <Tip content={tf.stamp(row.createdAt)}>
          <div className="text-xs text-muted-foreground">{tf.dayTime(row.createdAt)}</div>
        </Tip>
      </TableCell>
      <TableCell className="align-top">
        {next === null ? (
          <Badge variant="outline" className={cn("text-[10px]", TONE_CLASS[status.tone])}>{status.label}</Badge>
        ) : (
          <button type="button" className={cn("text-left text-xs underline underline-offset-2 hover:text-foreground", TONE_CLASS[status.tone])} onClick={() => onOpenTab(next)}>
            {status.label} →
          </button>
        )}
      </TableCell>
      <TableCell className="max-w-96 space-y-1.5 align-top text-xs whitespace-normal">
        {row.reason !== null && <p>{row.reason}</p>}
        {verdict !== null && (
          <div>
            <div className={cn("font-medium", row.verdict!.pass ? "text-status-good" : "text-status-bad")}>{verdict.headline}</div>
            <ul className="space-y-0.5">
              {verdict.conditions.map((condition, index) => (
                <li key={index} className={cn(!condition.pass && "text-status-warn")}>{condition.label}</li>
              ))}
            </ul>
          </div>
        )}
        {row.rationale !== undefined && <p className="text-muted-foreground">{row.rationale}</p>}
        {row.answers !== undefined && row.answers.length > 0 && (
          <ul className="space-y-0.5">
            {row.answers.map((answer, index) => (
              <li key={index}>
                <Badge variant="outline" className="mr-2 text-[10px]">{answer.knob} → {answer.target}</Badge>
                {answer.change}
              </li>
            ))}
          </ul>
        )}
      </TableCell>
      <TableCell className="align-top text-xs">
        <RunLink label="From" id={row.run} onOpenRun={onOpenRun} />
        {row.runs.subset !== null && <RunLink label="Subset" id={row.runs.subset} onOpenRun={onOpenRun} />}
        {row.runs.full !== null && <RunLink label="Full set" id={row.runs.full} onOpenRun={onOpenRun} />}
      </TableCell>
      <TableCell className="align-top">
        {proposalOpensPr(row) && <OpenPr proposal={row.id} />}
      </TableCell>
    </TableRow>
  );
}

/** The proposals table's headings, shared with its placeholder. */
const PROPOSAL_COLUMNS = ["Proposal", "Status", "Why and verdict", "Runs"] as const;

export function EvalProposalsScreen({ onOpenRun, onOpenTab }: { onOpenRun: (id: string) => void; onOpenTab: (tab: EvalsTab) => void }) {
  const { read } = useEvalProposals();
  const screen = evalsScreen(read, (view) => view.proposals.length, (view) => view.problems.length);
  return (
    <div className="space-y-4">
      <PageProse className="text-xs text-muted-foreground" text="What the improver proposed from a run, and the runs and verdict that settle each proposal." />
      {screen.stale && <ReadNote read={read} />}
      {screen.show === "problem" && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>The proposals could not be read</AlertTitle>
          <AlertDescription><p className="font-mono text-xs break-all">{screen.problem}</p></AlertDescription>
        </Alert>
      )}
      {screen.show === "failed" && <Quiet>{screen.message}</Quiet>}
      {screen.show === "loading" && <SkeletonTable columns={PROPOSAL_COLUMNS} rows={3} className="rounded-none border-0" />}
      {screen.show === "empty" && (
        <Quiet>No proposals yet: Improve quality or Cut cost under a finished test-set run's Analyst starts one.</Quiet>
      )}
      {screen.show === "rows" && (
        <Table>
          <TableHeader>
            <TableRow>
              {PROPOSAL_COLUMNS.map((column) => <TableHead key={column}>{column}</TableHead>)}
              <TableHead><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {screen.view.proposals.map((row) => <ProposalRow key={row.id} row={row} onOpenRun={onOpenRun} onOpenTab={onOpenTab} />)}
          </TableBody>
        </Table>
      )}
      {(screen.show === "rows" || screen.show === "partial") && screen.view.problems.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {screen.view.problems.map((problem, index) => <li key={index} className="font-mono break-all">{problem}</li>)}
        </ul>
      )}
    </div>
  );
}
