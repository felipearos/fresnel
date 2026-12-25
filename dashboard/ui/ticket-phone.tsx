/**
 * A ticket over a phone's whole screen (#1015): what it is, who acts next, its
 * pull requests, then the reading, with what only sometimes matters in a
 * closed fold. The desktop's panel (`TicketDetailPanel`) shows the same facts
 * in its own order; `ticket-phone-model.ts` holds what this one decides.
 *
 * What the backlog knows is drawn at once. The full read fills in the rest,
 * and when it is missing one notice says so: no row stands in for it.
 */
import { ChevronRight, CircleAlert, CircleCheck, CircleDot, CircleMinus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import type { PullRowView, PullStatusView, TicketCommentView, TicketDetailView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ActorLine } from "./actor-line";
import { DetailFields } from "./detail-sheet";
import { Fold } from "./fold";
import { issueHref, issueRef, trackerKind } from "./issue-link";
import { SkeletonLines } from "./loading";
import { OpenBar } from "./open-bar";
import { whereOf } from "./panel-link";
import { CommentCard, Folding, NOT_RELAYED, Who } from "./pull-detail";
import { headerTitle } from "./pull-detail-model";
import { ReadNote } from "./read-note";
import { ticketRead } from "./reads";
import { RecordRow } from "./record-row";
import { pullRepo, pullTab, repositories, ticketRepo } from "./repositories";
import { CHECK_LOOK, GROUP_ICON, ticketNote, useNow } from "./side-panel";
import { TICKET_GROUP_WORD, tabKey, type PanelTab, type TicketRow } from "./side-panel-model";
import { closedWord, detailsSummary, earlierWord, linkedPulls, pullFacts, splitComments, type TicketPull } from "./ticket-phone-model";
import { useReadBusy, useTicketDetail } from "./use-reads";

export function TicketPhone({
  project,
  number,
  row,
  doneTitle,
  repoUrl,
  pulls,
  status,
  open,
}: {
  project: string;
  number: number;
  /** Its row in the backlog census, while it is open; null for a closed ticket. */
  row: TicketRow | null;
  /** Its title when the backlog's tree holds it as closed. */
  doneTitle: string | null;
  repoUrl: string | null;
  /** The open PRs, when a PR names the tickets it closes on this tracker (GitHub); null elsewhere. */
  pulls: PullRowView[] | null;
  /** The newest PR the backlog ties to it, open or merged. */
  status: PullStatusView | null;
  open: (tab: PanelTab) => void;
}) {
  const { read, refresh } = useTicketDetail(project, number);
  const now = useNow();
  const detail = read.state === "loading" ? null : read.data;
  const pending = read.state === "loading";
  const title = headerTitle(detail?.title || row?.title || doneTitle, pending, issueRef(number));
  const linked = useMemo(
    () => linkedPulls({ number, pulls, status, urls: detail?.pullRequests ?? [], repoUrl, repos: repositories() }),
    [pulls, status, detail, number, repoUrl],
  );
  const closed = detail === null ? doneTitle !== null && row === null : detail.state === "closed";
  const word = closed ? closedWord(detail, now) : row ? TICKET_GROUP_WORD[row.group] : detail === null ? null : "Open";
  const look = closed
    ? detail?.closedAs === "canceled"
      ? { icon: CircleMinus, tone: "text-muted-foreground" }
      : { icon: CircleCheck, tone: "text-status-done" }
    : row
      ? GROUP_ICON[row.group]
      : { icon: CircleDot, tone: "text-status-good" };
  const where = whereOf({ kind: "ticket", number });
  const href = detail?.url ?? issueHref(repoUrl, number);
  const spec = row?.spec ?? null;
  const first = linked[0];

  return (
    <>
      <div
        // By ticket: the router puts back what was scrolled, and a linked ticket would get this one's place.
        data-scroll-restoration-id={`ticket:${number}`}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="px-4 pt-3 pb-2">
          {title === null ? <Skeleton className="h-6 w-3/4 rounded-md" /> : <h2 className="text-base leading-6 font-semibold [overflow-wrap:anywhere]">{title}</h2>}
          {(word !== null || spec !== null) && (
            <p className="flex min-h-8 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {word !== null && (
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  <look.icon className={cn("size-3.5 shrink-0", look.tone)} aria-hidden />
                  {word}
                </span>
              )}
              {spec !== null && (
                <>
                  {word !== null && <span aria-hidden>·</span>}
                  <NumberButton onClick={() => open({ kind: "ticket", number: spec.number })}>under {issueRef(spec.number)}</NumberButton>
                </>
              )}
            </p>
          )}
          {!closed && row !== null && <NextStep row={row} open={open} />}
          <div className="pt-1 empty:hidden">
            <ReadNote read={read} />
          </div>
        </div>
        {linked.length > 0 && (
          <Part title="Pull requests" flush>
            <ul className="divide-y divide-border">
              {linked.map((pull) => (
                <li key={tabKey({ kind: "pull", ...pull })}>
                  <PullRecord pull={pull} open={open} />
                </li>
              ))}
            </ul>
          </Part>
        )}
        {read.state === "error" && detail === null && (
          <Notice project={project} number={number} message={read.status === NOT_RELAYED ? null : read.message} where={href === null ? null : where} retry={refresh} />
        )}
        {(pending || detail !== null) && (
          <Part title="Description">
            {detail === null ? (
              <SkeletonLines count={4} />
            ) : detail.body.trim() === "" ? (
              <p className="text-xs text-muted-foreground">No description.</p>
            ) : (
              <Folding body={detail.body} />
            )}
          </Part>
        )}
        {(pending || detail !== null) && <Part title="Comments">{detail === null ? <SkeletonLines /> : <Comments comments={detail.comments} />}</Part>}
        {(detail !== null || row !== null) && (
          <Fold memory={`ticket:${project}:${number}`} title="Details" summary={detailsSummary(detail, row?.loop ?? null)} level={3} className="border-t [&_button]:px-4">
            <div className="px-4 pb-4">
              <Details detail={detail} row={row} word={word} open={open} />
            </div>
          </Fold>
        )}
      </div>
      <OpenBar
        linked={first === undefined ? null : { label: `Pull #${first.number}`, open: () => open(pullTab(first.number, first.repo)) }}
        href={href}
        where={where}
      />
    </>
  );
}

/** A number in a line of text that opens its ticket. Its underline says so: there is no hover here. */
function NumberButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-sm underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      {children}
    </button>
  );
}

/** Who acts next and what they must do; with nobody to name, why the ticket sits where it does. */
function NextStep({ row, open }: { row: TicketRow; open: (tab: PanelTab) => void }) {
  if (row.act !== null) return <ActorLine actor={row.act} full />;
  // `ticketNote` names the blockers last, after what a person or a label holds; here each is a tap.
  if (row.human === null && row.stuck === null && row.blockers.length > 0) {
    return (
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        Blocked by
        {row.blockers.map((blocker) => (
          <NumberButton key={blocker} onClick={() => open({ kind: "ticket", number: blocker })}>
            {issueRef(blocker)}
          </NumberButton>
        ))}
      </p>
    );
  }
  const note = ticketNote(row) ?? (row.loop === null ? "Unclaimed" : null);
  return note === null ? null : <p className="text-xs leading-5 [overflow-wrap:anywhere] text-muted-foreground">{note}</p>;
}

function Part({ title, flush = false, children }: { title: string; /** Its rows bring their own padding. */ flush?: boolean; children: ReactNode }) {
  return (
    <section className={cn("border-t pt-2.5", flush ? "pb-0" : "px-4 pb-3")}>
      <h3 className={cn("text-xs font-medium text-muted-foreground", flush ? "px-4" : "pb-1.5")}>{title}</h3>
      {children}
    </section>
  );
}

function PullRecord({ pull, open }: { pull: TicketPull; open: (tab: PanelTab) => void }) {
  const { state, checks } = pullFacts(pull);
  const look = checks === null ? null : CHECK_LOOK[checks];
  return (
    <RecordRow
      className="px-4"
      title={pull.row?.title ?? "Pull request"}
      facts={[
        pullRepo(pull.repo),
        `#${pull.number}`,
        state,
        look && (
          <span className={look.tone}>
            <look.icon className="mr-1 inline size-3 align-[-1px]" aria-hidden />
            {look.word}
          </span>
        ),
      ]}
      value={<ChevronRight className="mt-0.5 size-4" aria-hidden />}
      onOpen={() => open(pullTab(pull.number, pull.repo))}
    />
  );
}

/** Instead of the full read: why it is missing, and what to do. `message` null is the hosted dashboard, where nothing failed. */
function Notice({ project, number, message, where, retry }: { project: string; number: number; message: string | null; where: string | null; retry: () => void }) {
  const busy = useReadBusy(ticketRead(project, number));
  if (message === null) {
    return (
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        The description, the labels and the comments are on the machine's own dashboard{where === null ? "." : `, and on ${where}.`}
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2 border-t px-4 py-2 text-xs">
      <CircleAlert className="size-3.5 shrink-0 text-status-warn" aria-hidden />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">The ticket could not be read in full: {message}</p>
      <Button variant="outline" className="h-11 shrink-0" onClick={retry} disabled={busy}>
        {busy ? "Trying…" : "Try again"}
      </Button>
    </div>
  );
}

/** The latest comment, then the ones before it behind one tap, newest first. */
function Comments({ comments }: { comments: readonly TicketCommentView[] }) {
  const [open, setOpen] = useState(false);
  const { latest, earlier, markers } = splitComments(comments);
  if (latest === null) return <p className="text-xs text-muted-foreground">{markers > 0 ? "Only the loops' hidden markers." : "No comments yet."}</p>;
  return (
    <div className="space-y-2">
      {/* By how many came before it, so a newer one starts folded. */}
      <Comment key={earlier.length} comment={latest} />
      {earlier.length > 0 && (
        <Button variant="outline" className="h-11 w-full" aria-expanded={open} onClick={() => setOpen(!open)}>
          {earlierWord(earlier.length, open)}
        </Button>
      )}
      {open && (
        <div className="divide-y divide-border">
          {earlier.map((comment, index) => (
            // From the oldest: a new comment must not hand its place, and its fold, to another.
            <div key={earlier.length - index} className="py-3 first:pt-1">
              <Comment comment={comment} />
            </div>
          ))}
        </div>
      )}
      {markers > 0 && <p className="text-xs text-muted-foreground">{markers} more from the loops: hidden markers only, nothing to read.</p>}
    </div>
  );
}

function Comment({ comment: { author, body, at } }: { comment: TicketCommentView }) {
  return (
    <CommentCard
      flat
      github={trackerKind() === "github"}
      comment={{ id: "", author: author === null ? null : { login: author, bot: author.endsWith("[bot]") }, body, at, url: null, verdict: null }}
    />
  );
}

/** Every fact the desktop's panel has rows for; what the full read did not bring is left out. */
function Details({ detail, row, word, open }: { detail: TicketDetailView | null; row: TicketRow | null; word: string | null; open: (tab: PanelTab) => void }) {
  const github = trackerKind() === "github";
  const person = (login: string): ReactNode => <Who key={login} actor={{ login, bot: false }} size="xs" github={github} />;
  const repo = row === null ? null : ticketRepo(row.repo);
  const why = row === null ? null : ticketNote(row);
  const spec = row?.spec ?? null;
  const fields: { label: string; value: ReactNode }[] = [];
  if (repo !== null) fields.push({ label: "Repository", value: repo });
  if (row !== null) fields.push({ label: "Agent", value: row.loop ?? "Unclaimed" });
  if (why !== null) fields.push({ label: "Why", value: why });
  if (spec !== null) {
    fields.push({
      label: "Under",
      value: (
        <button type="button" className="text-left underline underline-offset-2" onClick={() => open({ kind: "ticket", number: spec.number })}>
          {issueRef(spec.number)} {spec.title}
        </button>
      ),
    });
  }
  // The tracker's own word where it has one; GitHub's only repeats open or closed.
  const status = detail?.status && detail.status.toLowerCase() !== detail.state ? detail.status : word;
  if (status !== null) fields.push({ label: "Status", value: status });
  if (detail !== null) {
    fields.push({
      label: "Labels",
      value:
        detail.labels.length === 0 ? (
          "None"
        ) : (
          <span className="flex flex-wrap gap-1.5 pt-0.5">
            {detail.labels.map((label) => (
              <Badge key={label} variant="outline" className="h-auto max-w-full rounded-full font-normal whitespace-normal">
                {label}
              </Badge>
            ))}
          </span>
        ),
    });
    fields.push({ label: "Assignees", value: detail.assignees.length === 0 ? "None" : <span className="flex flex-wrap gap-x-3 gap-y-1">{detail.assignees.map(person)}</span> });
    if (detail.author !== null) fields.push({ label: "Author", value: person(detail.author) });
  }
  return <DetailFields fields={fields} />;
}
