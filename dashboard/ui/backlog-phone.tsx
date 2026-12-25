/**
 * The Backlog's first screen on a phone (#1002): the tickets that wait for the
 * operator, those that wait for somebody else, and the sheet a row opens with
 * all the page knows of a ticket. Which ticket is where, and what is known of
 * it, is decided in `backlog-model.ts` and `backlog-facts.ts`.
 */
import { type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Ban, UserRound } from "lucide-react";

import type { DashboardLoop, FrontierView } from "../contracts";
import { Button } from "@/components/ui/button";
import { ActorChip } from "./actor-line";
import type { TicketFacts, TicketPullFact } from "./backlog-facts";
import { actorWords, droppedTip, type ForYouGroup, PULL_LOOK, STATE_WORD, type WaitingRow, waitingSummary } from "./backlog-model";
import type { TicketActor } from "./blocked-model";
import { Talk } from "./chat";
import { blockingLoop } from "./chat-model";
import { CommandNotice, useCommand } from "./command";
import type { CommandError } from "./command-model";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold, type FoldHandle, useFold } from "./fold";
import { ForeignBlockers } from "./foreign-blockers";
import { settleCommand } from "./form-draft-session";
import { issueHref, issueRef } from "./issue-link";
import { IssueLink } from "./label";
import { PanelLink } from "./panel-link";
import { RecordList, RecordRow } from "./record-row";
import { pullHref, pullTab, repositories, ticketRepo } from "./repositories";
import type { DetailSheetControl } from "./use-detail-sheet";

/** How many tickets For you shows before "Show all". */
const FIRST = 5;

export interface ForYouJump {
  fold: FoldHandle;
  all: boolean;
  setAll: (all: boolean) => void;
  /** Opens For you with every row and goes to one of its groups, or to its header. */
  to: (group?: ForYouGroup["id"]) => void;
}

const groupId = (group: ForYouGroup["id"]): string => `backlog-for-you-${group}`;

/** Held by the page, since the strip above the list jumps into it. */
export function useForYouJump(): ForYouJump {
  const fold = useFold();
  const [all, setAll] = useState(false);
  const to = (group?: ForYouGroup["id"]) => {
    // A group can start past the first rows: it has to be drawn before there is a place to go to.
    flushSync(() => setAll(true));
    fold.reveal(group && groupId(group));
  };
  return { fold, all, setAll, to };
}

export interface PhoneWaitsProps {
  groups: readonly ForYouGroup[];
  waiting: readonly WaitingRow[];
  jump: ForYouJump;
  sheet: DetailSheetControl;
  /** Whether a row names its repository: not when the page shows one repository's. */
  named: boolean;
  project: string;
}

/** For you, open, and Waiting, not on you, closed: together every stuck ticket once. */
export function PhoneWaits({ groups, waiting, jump, sheet, named, project }: PhoneWaitsProps) {
  const row = (ticket: ForYouGroup["items"][number] | WaitingRow, mark: ReactNode) => (
    <RecordRow
      className="px-4"
      title={ticket.title}
      facts={[issueRef(ticket.number), named && ticketRepo(ticket.repo), actorWords(ticket.actor)]}
      value={<span className="flex h-5 items-center">{mark}</span>}
      {...sheet.row(String(ticket.number))}
    />
  );
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <>
      {count === 0 && <p className="text-sm text-muted-foreground">Nothing waits for you.</p>}
      {(count > 0 || waiting.length > 0) && (
        // A header's text starts where a row's does.
        <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4 [&_[data-slot=record-list]>p]:px-4">
          {count > 0 && (
            <Fold fold={jump.fold} memory={`${project}-backlog-for-you`} title="For you" count={count} startsOpen>
              <RecordList
                groups={groups.map(({ id, heading, items }) => ({ id: groupId(id), heading: `${heading} ${items.length}`, items }))}
                first={FIRST}
                all={jump.all}
                onAll={jump.setAll}
                itemKey={(ticket) => String(ticket.number)}
                render={(ticket) => row(ticket, <UserRound role="img" className="size-3.5 text-foreground" strokeWidth={2.5} aria-label="waits on you" />)}
              />
            </Fold>
          )}
          {waiting.length > 0 && (
            <Fold memory={`${project}-backlog-waiting`} title="Waiting, not on you" count={waiting.length} summary={waitingSummary(waiting)}>
              <RecordList
                groups={[{ items: waiting }]}
                itemKey={(ticket) => String(ticket.number)}
                render={(ticket) => row(ticket, <Ban role="img" className="size-3.5" aria-label="blocked" />)}
              />
            </Fold>
          )}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ sheet */

type Sending = { state: "pending" | "sent"; repo: string } | { state: "refused"; error: CommandError };

interface Sends {
  /** Off where the page cannot send one: then there is nothing to offer. */
  disabled: boolean;
  of: (issue: number) => Sending | undefined;
  send: (issue: number, repo: string) => void;
}

/** Each ticket's Send to, kept by the page: the sheet can be closed, or on another ticket, when the answer comes. */
function useSends(): Sends {
  const command = useCommand("/api/repos");
  const [sends, setSends] = useState<ReadonlyMap<number, Sending>>(new Map());
  /** Off the state: a second tap comes before the page has drawn the first. */
  const inFlight = useRef(new Set<number>());
  const put = (issue: number, sending: Sending | null) =>
    setSends((last) => {
      const next = new Map(last);
      if (sending === null) next.delete(issue);
      else next.set(issue, sending);
      return next;
    });
  const send = (issue: number, repo: string): void => {
    if (inFlight.current.has(issue)) return;
    inFlight.current.add(issue);
    put(issue, { state: "pending", repo });
    void command.send({ action: "route", ticket: issue, repo }).then((result) => {
      inFlight.current.delete(issue);
      const answer = settleCommand(result);
      if (answer.kind === "refused") put(issue, { state: "refused", error: answer.error });
      else put(issue, answer.kind === "cancelled" ? null : { state: "sent", repo });
    });
  };
  return { disabled: command.disabled, of: (issue) => sends.get(issue), send };
}

export interface TicketSheetProps {
  sheet: DetailSheetControl;
  /** The ticket as the page's last read has it: null once it left the backlog, undefined while there is no read. */
  find: (issue: number) => TicketFacts | null | undefined;
  view: FrontierView | null;
  actors: ReadonlyMap<number, TicketActor>;
  loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[];
  repoUrl: string | null;
}

/** The sheet of the ticket a row opened: all the page knows of it, and what can be done. */
export function TicketSheet({ sheet, find, view, actors, loops, repoUrl }: TicketSheetProps) {
  const sends = useSends();
  return (
    <DetailSheet
      sheet={sheet}
      find={(record) => find(Number(record))}
      texts={{ gone: "No longer in the open backlog. Below is how it was last seen.", missing: "No longer in the open backlog." }}
    >
      {(facts) => ({
        title: facts.title || issueRef(facts.number),
        body: <TicketBody facts={facts} repoUrl={repoUrl} />,
        foot: (
          <TicketFoot
            facts={facts}
            repoUrl={repoUrl}
            unplaced={actors.get(facts.number)?.human === "no-repository"}
            sends={sends}
            asked={view === null ? null : blockingLoop(view, facts.number, loops.map(({ loop }) => loop))}
            loops={loops}
          />
        ),
      })}
    </DetailSheet>
  );
}

function pullWords({ pr, standing }: TicketPullFact): string {
  if (standing === null) return `PR #${pr}`;
  const { word, why } = PULL_LOOK[standing.state];
  return `PR #${pr}${standing.draft ? ", draft" : ""}: ${word === why ? word : `${word}, ${why}`}`;
}

function TicketBody({ facts, repoUrl }: { facts: TicketFacts; repoUrl: string | null }) {
  const { actor } = facts;
  const repo = ticketRepo(facts.repo);
  const lines = (text: string) => <span className="whitespace-pre-line">{text}</span>;
  const fields: { label: string; value: ReactNode }[] = [];
  const add = (label: string, value: ReactNode) => {
    if (value !== null) fields.push({ label, value });
  };
  add("Ticket", [issueRef(facts.number), repo].filter(Boolean).join(" · "));
  add("State", STATE_WORD[facts.state]);
  add(
    "Next",
    actor && (
      <>
        <ActorChip actor={actor} /> {actorWords(actor)}
        {facts.why !== null && <span className="mt-1 block text-xs text-muted-foreground">{facts.why}</span>}
      </>
    ),
  );
  add("Reason", facts.reason);
  add("Stuck for", facts.stuckFor);
  add("Park", facts.park);
  add("Migration to apply", facts.migration && <code className="font-mono text-xs">{facts.migration}</code>);
  add("Pull request", facts.pull && pullWords(facts.pull));
  add("Claim", facts.claim && lines(facts.claim));
  add(
    "Blocked by",
    facts.blockers.length + facts.foreignBlockers.length === 0 ? null : (
      <span className="flex flex-wrap gap-x-3">
        {facts.blockers.map((issue) => (
          <IssueLink key={issue} repoUrl={repoUrl} issue={issue} />
        ))}
        {facts.foreignBlockers.length > 0 && (
          <span className="min-w-0">
            <ForeignBlockers blockers={facts.foreignBlockers} />
          </span>
        )}
      </span>
    ),
  );
  add("Held by", facts.heldBy && <IssueLink repoUrl={repoUrl} issue={facts.heldBy} />);
  add("Frees", facts.frees === 0 ? null : `${facts.frees} ${facts.frees === 1 ? "ticket" : "tickets"}`);
  add(
    "Spec",
    facts.spec && (
      <>
        <IssueLink repoUrl={repoUrl} issue={facts.spec.number} /> {facts.spec.title}
      </>
    ),
  );
  add("Ignored references", facts.dropped.length === 0 ? null : lines(droppedTip(facts.dropped)));
  return (
    <div data-thumb-links>
      <DetailFields fields={fields} />
    </div>
  );
}

interface TicketFootProps {
  facts: TicketFacts;
  repoUrl: string | null;
  /** No loop takes it until somebody says which repository builds it. */
  unplaced: boolean;
  sends: Sends;
  /** The loop that gave up on it. */
  asked: string | null;
  loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[];
}

function TicketFoot({ facts, repoUrl, unplaced, sends, asked, loops }: TicketFootProps) {
  const { number, pull } = facts;
  const sending = sends.of(number);
  const pending = sending?.state === "pending";
  const places = unplaced && !sends.disabled && sending?.state !== "sent" ? repositories() : [];
  const ticketUrl = issueHref(repoUrl, number);
  const pullUrl = pull && pullHref(repoUrl, pull.pr, pull.repo);
  return (
    <>
      {/* Always there, so a change is announced. */}
      <div role="status" className="w-full text-xs [overflow-wrap:anywhere] empty:hidden">
        {sending?.state === "sent" && <span className="text-status-good">Sent to {sending.repo}</span>}
        {sending?.state === "refused" && (
          <span className="text-status-bad">
            <CommandNotice error={sending.error} />
          </span>
        )}
      </div>
      {places.map(({ key }) => (
        <Button key={key} type="button" className="max-w-full" disabled={pending} onClick={() => sends.send(number, key)}>
          <span className="truncate">{pending && sending.repo === key ? `Sending to ${key}…` : `Send to ${key}`}</span>
        </Button>
      ))}
      {ticketUrl !== null && (
        <Button asChild variant={places.length > 0 ? "outline" : "default"}>
          <PanelLink href={ticketUrl} tab={{ kind: "ticket", number }} leavesSheet>
            Open ticket
          </PanelLink>
        </Button>
      )}
      {pull && pullUrl && (
        <Button asChild variant="outline">
          <PanelLink href={pullUrl} tab={pullTab(pull.pr, pull.repo)} leavesSheet>
            Open PR #{pull.pr}
          </PanelLink>
        </Button>
      )}
      {asked !== null && <Talk loop={asked} ticket={number} live={loops.find(({ loop }) => loop === asked)?.supervisor === "alive"} className="min-h-9 px-3" />}
    </>
  );
}
