/**
 * The Backlog's first screen on a phone (#1002): the tickets that wait for the
 * operator, those that wait for somebody else, and the sheet a row opens with
 * all the page knows of a ticket. Which ticket is where, and what is known of
 * it, is decided in `backlog-model.ts` and `backlog-facts.ts`.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Ban, UserRound } from "lucide-react";

import type { DashboardLoop, FrontierView } from "../contracts";
import { Button } from "@/components/ui/button";
import { ActorChip } from "./actor-line";
import type { TicketFacts, TicketPullFact } from "./backlog-facts";
import { actorWords, droppedTip, type ForYouGroup, PULL_LOOK, STATE_WORD, type WaitingRow, waitingSummary } from "./backlog-model";
import type { TicketActor } from "./blocked-model";
import { ChatSheet, TalkButton, useTalk } from "./chat";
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

/**
 * The record of a row that shows a ticket the open backlog does not have. Its sheet may say so, while
 * the sheet of a ticket that closes under it says that it left the backlog.
 */
export const closedRecord = (issue: number): string => `closed-${issue}`;
const issueOf = (record: string): number => Number(record.replace(/^closed-/, ""));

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
  const needs = groups.flatMap((group) => group.items.map((ticket) => String(ticket.number)));
  const count = needs.length;
  return (
    <>
      {count === 0 && <p className="text-sm text-muted-foreground">Nothing waits for you.</p>}
      {(count > 0 || waiting.length > 0) && (
        // A header's text starts where a row's does.
        <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4 [&_[data-slot=record-list]>p]:px-4">
          {count > 0 && (
            <Fold fold={jump.fold} memory={`${project}-backlog-for-you`} title="For you" count={count} startsOpen needs={needs}>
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

interface Asked {
  loop: string;
  ticket: number;
}

/**
 * The chat about one ticket, mounted beside the ticket's sheet and not in it: a
 * sheet that closes takes what is in it away, and the answer on its way, or a
 * Stop & fix, would go with it. The button is drawn in the foot while the sheet
 * shows this ticket.
 */
function HeldTalk({ loop, ticket, live, foot }: Asked & { live: boolean; foot: HTMLElement | null }) {
  const talk = useTalk(loop, ticket);
  return (
    <>
      {foot !== null && createPortal(<TalkButton className="min-h-9 px-3" label={`Ask ${loop}`} status={talk.status} onClick={() => talk.setOpen(true)} />, foot)}
      <ChatSheet chat={talk.chat} loop={loop} ticket={ticket} live={live} open={talk.open} onOpenChange={talk.setOpen} />
    </>
  );
}

export interface TicketSheetProps {
  sheet: DetailSheetControl;
  /** The ticket as the page's last read has it: null once it left the backlog, undefined while there is no read. `closed` for one whose row said it is closed. */
  find: (issue: number, closed: boolean) => TicketFacts | null | undefined;
  /** The whole backlog, whatever the page is filtered to: a ticket sent to a repository can leave the filter with its sheet open. */
  view: FrontierView | null;
  actors: ReadonlyMap<number, TicketActor>;
  loops: readonly Pick<DashboardLoop, "loop" | "supervisor">[];
  repoUrl: string | null;
  /** The tickets with a row in By spec, which a blocker's number can lead to. */
  drawn: ReadonlySet<number>;
  /** Goes to a drawn ticket's row, once the sheet is away. */
  onShow: (issue: number) => void;
}

/** The sheet of the ticket a row opened: all the page knows of it, and what can be done. */
export function TicketSheet({ sheet, find, view, actors, loops, repoUrl, drawn, onShow }: TicketSheetProps) {
  const sends = useSends();
  /** The blocker to go to when the sheet has closed: until then it holds the page's scroll and its focus. */
  const next = useRef<number | null>(null);
  const showBlocker = (issue: number) => {
    next.current = issue;
    sheet.close();
  };
  const shown = sheet.record === null ? null : issueOf(sheet.record);
  /** The loop that gave up on the ticket on show. */
  const loop = view === null || shown === null ? null : blockingLoop(view, shown, loops.map((entry) => entry.loop));
  const [held, setHeld] = useState<readonly Asked[]>([]);
  useEffect(() => {
    if (loop === null || shown === null) return;
    setHeld((last) => (last.some((asked) => asked.ticket === shown && asked.loop === loop) ? last : [...last, { loop, ticket: shown }]));
  }, [loop, shown]);
  /** Where the foot has room for the chat's button. */
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  return (
    <>
      <DetailSheet
        sheet={sheet}
        find={(record) => find(issueOf(record), record !== String(issueOf(record)))}
        onClosed={() => {
          const issue = next.current;
          next.current = null;
          if (issue !== null) onShow(issue);
        }}
        texts={{ gone: "No longer in the open backlog. Below is how it was last seen.", missing: "No longer in the open backlog." }}
      >
        {(facts) => ({
          title: facts.title || issueRef(facts.number),
          body: <TicketBody facts={facts} repoUrl={repoUrl} drawn={drawn} onBlocker={showBlocker} />,
          foot: (
            <TicketFoot
              facts={facts}
              repoUrl={repoUrl}
              unplaced={actors.get(facts.number)?.human === "no-repository"}
              sends={sends}
              talk={loop !== null && <span ref={setFoot} className="contents" />}
            />
          ),
        })}
      </DetailSheet>
      {held.map((asked) => (
        <HeldTalk
          key={`${asked.loop}:${asked.ticket}`}
          {...asked}
          live={loops.find((entry) => entry.loop === asked.loop)?.supervisor === "alive"}
          foot={asked.ticket === shown && asked.loop === loop ? foot : null}
        />
      ))}
    </>
  );
}

function pullWords({ pr, standing }: TicketPullFact): string {
  if (standing === null) return `PR #${pr}`;
  const { word, why } = PULL_LOOK[standing.state];
  return `PR #${pr}${standing.draft ? ", draft" : ""}: ${word === why ? word : `${word}, ${why}`}`;
}

interface TicketBodyProps extends Pick<TicketSheetProps, "repoUrl" | "drawn"> {
  facts: TicketFacts;
  onBlocker: (issue: number) => void;
}

function TicketBody({ facts, repoUrl, drawn, onBlocker }: TicketBodyProps) {
  const { actor } = facts;
  const repo = ticketRepo(facts.repo);
  const lines = (text: string) => <span className="whitespace-pre-line">{text}</span>;
  const fields: { label: string; value: ReactNode }[] = [];
  const add = (label: string, value: ReactNode) => {
    if (value !== null) fields.push({ label, value });
  };
  add("Ticket", [issueRef(facts.number), repo].filter(Boolean).join(" · "));
  add("State", facts.state && STATE_WORD[facts.state]);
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
        {facts.blockers.map((issue) =>
          drawn.has(issue) ? (
            <button
              key={issue}
              type="button"
              aria-label={`Show ${issueRef(issue)} in the backlog`}
              className="min-h-8 min-w-8 cursor-pointer text-left underline decoration-dotted underline-offset-4"
              onClick={() => onBlocker(issue)}
            >
              {issueRef(issue)}
            </button>
          ) : (
            <IssueLink key={issue} repoUrl={repoUrl} issue={issue} />
          ),
        )}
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
  /** Where the button of its chat goes, when a loop gave up on it. */
  talk: ReactNode;
}

function TicketFoot({ facts, repoUrl, unplaced, sends, talk }: TicketFootProps) {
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
      {talk}
    </>
  );
}
