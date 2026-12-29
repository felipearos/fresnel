/**
 * A pull request over a phone's whole screen (#1016): what it is, who acts
 * next, then everything that stops it from merging in one short list, where a
 * tap goes to the checks or the comments behind a reason. The desktop's panel
 * (`PullDetailPanel`) shows the same facts in its own order;
 * `pull-phone-model.ts` holds what this one decides.
 *
 * What the backlog knows is drawn at once. When the full read is missing, the
 * same top and list stand on that alone, and one notice says so.
 */
import {
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";

import type { PullCheckView, PullDetailView, PullRowView, PullStatusView, TrackerLinkView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { ActorLine } from "./actor-line";
import { DetailFields } from "./detail-sheet";
import { Fold, useFold } from "./fold";
import { pageTracker, refOn } from "./issue-link";
import { SkeletonLines } from "./loading";
import { OpenBar } from "./open-bar";
import { NumberButton, Part, PRESS, UnreadNotice } from "./phone-parts";
import { FilePhone } from "./pull-code-phone";
import { PullComments } from "./pull-comments-phone";
import {
  BodySkeleton,
  Code,
  Folding,
  MERGE_WORD,
  NO_THREADS,
  NOT_RELAYED,
  PullTabs,
  RESULT_LOOK,
  STATUS_LOOK,
  VERDICT_LOOK,
  Who,
  type DetailTab,
  type HeldTab,
} from "./pull-detail";
import { checkDuration, displayLogin, headerTitle, labelStyle, pullHeaderStatus, tallyChecks, type PullHeaderStatus } from "./pull-detail-model";
import { checksSummary, commentsFold, inTheWay, pullActor, pullAge, pullDetailsSummary, restWord, splitChecks, type WayPart, type WayRow, type WayTone } from "./pull-phone-model";
import { TimelinePhone } from "./pull-timeline-phone";
import { ReadNote } from "./read-note";
import { pullRead } from "./reads";
import { pullHref, repoPage } from "./repositories";
import { CHECK_LOOK, Diffstat, REVIEW_LOOK, useNow } from "./side-panel";
import { tabKey, type PanelTab, type TicketRow } from "./side-panel-model";
import { usePullDetail, useReadBusy } from "./use-reads";

const STATUS_ICON: Record<PullHeaderStatus, { icon: LucideIcon; tone: string }> = {
  open: { icon: GitPullRequestArrow, tone: "text-status-good" },
  draft: { icon: GitPullRequestDraft, tone: "text-muted-foreground" },
  merged: { icon: GitMerge, tone: "text-status-done" },
  closed: { icon: GitPullRequestClosed, tone: "text-status-bad" },
};

/** A shape of its own for each tone, so the mark reads without telling colours apart. */
const WAY_LOOK: Record<WayTone, { icon: LucideIcon; tone: string }> = {
  bad: { icon: CircleX, tone: "text-status-bad" },
  warn: { icon: TriangleAlert, tone: "text-status-warn" },
  good: { icon: CircleCheck, tone: "text-status-good" },
  done: { icon: GitMerge, tone: "text-status-done" },
  quiet: { icon: CircleDashed, tone: "text-muted-foreground" },
};

export function PullPhone({
  project,
  number,
  repo,
  row,
  status,
  loop,
  tickets,
  repoUrl,
  tracker = pageTracker(),
  linked,
  open,
  held: [tab, setTab],
}: {
  project: string;
  number: number;
  /** The key of its repository; absent for the project's home one. */
  repo?: string;
  /** Its row in the open list; null for a closed or merged one. */
  row: PullRowView | null;
  /** What the backlog says of it, merged included. */
  status: PullStatusView | null;
  /** The loop on it now, when the backlog names one. */
  loop: string | null;
  /** The backlog's tickets, for who acts next; null when a pull request does not name them on this tracker. */
  tickets: readonly TicketRow[] | null;
  repoUrl: string | null;
  /** Its project's tracker; the page's own when absent. Null is GitHub, as in a snapshot that names none. */
  tracker?: TrackerLinkView | null;
  /** Whether the numbers it closes are this project's tickets. */
  linked: boolean;
  open: (tab: PanelTab) => void;
  held: HeldTab;
}) {
  const { read, refresh } = usePullDetail(project, number, repo);
  const busy = useReadBusy(pullRead(project, number, repo));
  const now = useNow();
  const detail = read.state === "loading" ? null : read.data;
  const pending = read.state === "loading";
  const known = { detail, row, status };
  const title = headerTitle(detail?.title || row?.title || null, pending, `#${number}`);
  // The status alone knows a merged one, which the open list has let go.
  const state = detail === null && row === null && status?.state === "merged" ? "merged" : pullHeaderStatus(detail, row ?? status);
  const look = state === null ? null : STATUS_ICON[state];
  const author = detail?.author?.login ?? row?.author ?? null;
  const age = pullAge(known, now);
  const size = detail ?? row;
  const closes = linked ? (detail?.closes ?? row?.closes ?? (status === null ? [] : [status.issue])) : [];
  const actor = pullActor({ number, repo, ended: state === "merged" || state === "closed" }, closes, tickets);
  const href = detail?.url ?? pullHref(repoUrl, number, repo);
  const ticket = closes[0];
  /** Whether the agent, or that there is none, is known: the latter takes both the row and the tickets. */
  const agentKnown = loop !== null || (row !== null && tickets !== null);

  const facts: { key: string; fact: ReactNode }[] = [];
  if (state !== null && look !== null) {
    facts.push({
      key: "state",
      fact: (
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <look.icon className={cn("size-3.5 shrink-0", look.tone)} aria-hidden />
          {STATUS_LOOK[state].word}
        </span>
      ),
    });
  }
  if (author !== null) facts.push({ key: "author", fact: <span className="min-w-0 [overflow-wrap:anywhere]">{displayLogin(author)}</span> });
  if (age !== null) facts.push({ key: "age", fact: age });
  if (size !== null) facts.push({ key: "size", fact: <Diffstat pull={size} /> });

  const scroller = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  /** Whether the title was scrolled away when the tab turned: a short tab then needs the height to keep it so. */
  const [tall, setTall] = useState(false);
  /** Another tab starts at its top. The title stays scrolled away if it was: the bar of tabs must not jump. */
  const turn = (next: string): void => {
    const box = scroller.current;
    if (box !== null && tabs.current !== null) {
      const top = box.scrollTop + tabs.current.getBoundingClientRect().top - box.getBoundingClientRect().top;
      // A pixel of slack: `scrollTop` can be rounded, while `top` is fractional.
      const past = box.scrollTop >= top - 1;
      if (past) box.scrollTop = top;
      setTall(past);
    }
    setTab(next as DetailTab);
  };

  return (
    <>
      <div
        ref={scroller}
        // By pull request: the router puts back what was scrolled, and a linked one would get this one's place.
        data-scroll-restoration-id={tabKey({ kind: "pull", number, repo })}
        data-place-scroll
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="px-4 pt-3 pb-2">
          {title === null ? <Skeleton className="h-6 w-3/4 rounded-md" /> : <h2 className="text-base leading-6 font-semibold [overflow-wrap:anywhere]">{title}</h2>}
          {facts.length > 0 && (
            <p className="flex min-h-8 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {facts.map(({ key, fact }, index) => (
                <Fragment key={key}>
                  {index > 0 && <span aria-hidden>·</span>}
                  {fact}
                </Fragment>
              ))}
            </p>
          )}
          {actor !== null && <ActorLine actor={actor} full />}
          <div className="pt-1 empty:hidden">
            <ReadNote read={read} />
          </div>
        </div>
        {read.state === "error" && detail === null ? (
          <>
            <InTheWay rows={inTheWay({ ...known, nowMs: now })} go={null} />
            <UnreadNotice
              what="The pull request"
              parts="The description, the comments and the patch"
              message={read.status === NOT_RELAYED ? null : read.message}
              where={href === null ? null : "GitHub"}
              retry={refresh}
              busy={busy}
            />
            {(row !== null || status !== null) && (
              <DetailsFold summary={agentKnown ? (loop ?? "No agent") : undefined}>
                <KnownDetails row={row} status={status} agent={agentKnown ? (loop ?? "None") : null} closes={closes} tracker={tracker} repository={repositoryOf(repoUrl, repo)} open={open} />
              </DetailsFold>
            )}
          </>
        ) : (
          <Tabs ref={tabs} value={tab} onValueChange={turn} className={cn("min-w-0 gap-0", tall && "min-h-full")}>
            <div data-place-sticky className="sticky top-0 z-20 border-b bg-background">
              <PullTabs detail={detail} className="group-data-horizontal/tabs:h-11 p-0 px-4" tabClassName="h-11 group-data-horizontal/tabs:after:bottom-0" />
            </div>
            <TabsContent value="summary" className="min-w-0">
              {detail === null ? (
                <PendingSummary rows={inTheWay({ ...known, nowMs: now })} />
              ) : (
                <Summary detail={detail} rows={inTheWay({ ...known, nowMs: now })} closes={closes} tracker={tracker} repository={repositoryOf(repoUrl, repo)} open={open} />
              )}
            </TabsContent>
            <TabsContent value="timeline" className="min-w-0">
              {detail === null ? <BodySkeleton /> : <TimelinePhone detail={detail} />}
            </TabsContent>
            {/* `clip`, not `hidden`: that one would make a second scroll of it. */}
            <TabsContent value="code" className="min-w-0 overflow-x-clip">
              <Code project={project} number={number} repo={repo} threads={detail === null ? NO_THREADS : detail.threads} threadsProblem={detail?.problems.threads ?? null} active={tab === "code"} PhoneFile={FilePhone} />
            </TabsContent>
          </Tabs>
        )}
      </div>
      <OpenBar
        linked={ticket === undefined ? null : { label: `Ticket ${refOn(tracker, ticket)}`, open: () => open({ kind: "ticket", number: ticket }) }}
        href={href}
        where="GitHub"
      />
    </>
  );
}

/** `owner/name`, as its page's address spells it. */
const repositoryOf = (repoUrl: string | null, repo: string | undefined): string | null => repoPage(repoUrl, repo)?.replace(/^https?:\/\/[^/]+\//, "") ?? null;

/* --------------------------------------------------------------- summary */

/** Each reason a row; one with a part of the sheet behind it goes there. `go` null: those parts are not on the page. */
function InTheWay({ rows, go }: { rows: readonly WayRow[]; go: ((part: WayPart) => void) | null }) {
  if (rows.length === 0) return null;
  return (
    <Part title="In the way" flush>
      <ul data-in-the-way className="divide-y divide-border">
        {rows.map(({ key, text, tone, part }) => {
          const look = WAY_LOOK[tone];
          const body = (
            <>
              <look.icon className={cn("size-4 shrink-0", look.tone)} aria-hidden />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</span>
            </>
          );
          const shape = "flex min-h-11 w-full items-center gap-2.5 px-4 py-2 text-left text-sm leading-5";
          return (
            <li key={key}>
              {go !== null && part !== null ? (
                <button type="button" onClick={() => go(part)} className={cn(shape, PRESS)}>
                  {body}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              ) : (
                <div className={shape}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </Part>
  );
}

/** While the full read is out. More may turn up in the way once it arrives, so "Checks passed" waits. */
function PendingSummary({ rows }: { rows: readonly WayRow[] }) {
  const passed = rows.some((row) => row.key === "passed");
  return (
    <>
      {passed || rows.length === 0 ? (
        <Part title="In the way">
          <SkeletonLines count={1} />
        </Part>
      ) : (
        <InTheWay rows={rows} go={null} />
      )}
      <Part title="Description">
        <SkeletonLines count={4} />
      </Part>
    </>
  );
}

function Summary({
  detail,
  rows,
  closes,
  tracker,
  repository,
  open,
}: {
  detail: PullDetailView;
  rows: readonly WayRow[];
  closes: readonly number[];
  tracker: TrackerLinkView | null;
  repository: string | null;
  open: (tab: PanelTab) => void;
}) {
  const checks = useFold();
  const comments = useFold();
  const tally = tallyChecks(detail.checks);
  const alarmed = tally.fail > 0 || tally.pending > 0;
  const said = commentsFold(detail, useNow());
  return (
    <>
      <InTheWay rows={rows} go={(part) => (part === "checks" ? checks : comments).reveal()} />
      <Part title="Description">
        {detail.body.trim() === "" ? <p className="text-xs text-muted-foreground">No description.</p> : <Folding body={detail.body} />}
      </Part>
      <Fold fold={checks} memory={null} title="Checks" summary={checksSummary(tally)} startsOpen={alarmed} tone={tally.fail > 0 ? "bad" : undefined} level={3} className={FOLD}>
        <Checks checks={detail.checks} />
      </Fold>
      <Fold fold={comments} memory={null} title="Comments" count={said.count} summary={said.summary} startsOpen={said.startsOpen} tone={said.tone} level={3} className={FOLD}>
        <PullComments detail={detail} />
      </Fold>
      <DetailsFold summary={pullDetailsSummary(detail)}>
        <Details detail={detail} closes={closes} tracker={tracker} repository={repository} open={open} />
      </DetailsFold>
    </>
  );
}

/** A fold in line with the parts above it. */
const FOLD = "border-t [&>h3>button]:px-4";

function DetailsFold({ summary, children }: { summary?: string; children: ReactNode }) {
  return (
    <Fold memory={null} title="Details" summary={summary} level={3} className={FOLD}>
      <div className="px-4 pb-4">{children}</div>
    </Fold>
  );
}

/** What failed or runs, then the rest behind one tap; with nothing to look at first, the fold itself was that tap. */
function Checks({ checks }: { checks: readonly PullCheckView[] }) {
  const [all, setAll] = useState(false);
  const { first, rest } = splitChecks(checks);
  if (checks.length === 0) return <p className="px-4 pb-4 text-xs text-muted-foreground">No checks reported.</p>;
  const folds = first.length > 0 && rest.length > 0;
  return (
    <>
      <CheckRows checks={first} />
      {folds && (
        <div className="border-t px-4 py-2">
          <Button variant="outline" className="h-11 w-full" aria-expanded={all} onClick={() => setAll(!all)}>
            {restWord(tallyChecks(checks), all)}
          </Button>
        </div>
      )}
      {(!folds || all) && <CheckRows checks={rest} />}
    </>
  );
}

function CheckRows({ checks }: { checks: readonly PullCheckView[] }) {
  if (checks.length === 0) return null;
  return (
    <ul data-checks className="divide-y divide-border border-t">
      {checks.map((check, index) => {
        const look = RESULT_LOOK[check.result];
        const took = checkDuration(check);
        const body = (
          <>
            <look.icon className={cn("size-4 shrink-0", look.tone, check.result === "pending" && "animate-spin")} role="img" aria-label={look.word} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {check.workflow && <span className="text-muted-foreground">{check.workflow} / </span>}
              {check.name}
            </span>
            {took && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{took}</span>}
          </>
        );
        const shape = "flex min-h-11 items-center gap-2.5 px-4 py-2 text-sm leading-5";
        return (
          <li key={`${check.workflow}:${check.name}:${index}`}>
            {check.url === null ? (
              <div className={shape}>{body}</div>
            ) : (
              <a href={check.url} target="_blank" rel="noreferrer" className={cn(shape, PRESS)}>
                {body}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* --------------------------------------------------------------- details */

type Field = { label: string; value: ReactNode };

function ticketsField(closes: readonly number[], tracker: TrackerLinkView | null, open: (tab: PanelTab) => void): Field {
  return {
    label: "Closes",
    value:
      closes.length === 0 ? (
        "None"
      ) : (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {closes.map((number) => (
            <NumberButton key={number} onClick={() => open({ kind: "ticket", number })}>
              {refOn(tracker, number)}
            </NumberButton>
          ))}
        </span>
      ),
  };
}

/** Every fact the desktop's rows have, with the names in full. */
function Details({ detail, closes, tracker, repository, open }: { detail: PullDetailView; closes: readonly number[]; tracker: TrackerLinkView | null; repository: string | null; open: (tab: PanelTab) => void }) {
  const merge = detail.status === "open" && detail.mergeState ? MERGE_WORD[detail.mergeState] : undefined;
  const fields: Field[] = [
    {
      label: "Reviewers",
      value:
        detail.reviewers.length === 0 ? (
          "None"
        ) : (
          <span className="block space-y-1">
            {detail.reviewers.map(({ login, bot, verdict, requested }) => {
              const said = requested ? "Review requested" : verdict === null ? null : VERDICT_LOOK[verdict].word;
              return (
                <span key={login} className="flex flex-wrap items-center gap-x-1.5">
                  <Who actor={{ login, bot }} size="xs" />
                  {said !== null && <span className="text-xs text-muted-foreground">{said}</span>}
                </span>
              );
            })}
          </span>
        ),
    },
    {
      label: "Labels",
      value:
        detail.labels.length === 0 ? (
          "None"
        ) : (
          <span className="flex flex-wrap gap-1.5 pt-0.5">
            {detail.labels.map(({ name, color }) => (
              <Badge key={name} variant="outline" className="h-auto max-w-full rounded-full font-normal whitespace-normal" style={labelStyle(color) ?? undefined}>
                {name}
              </Badge>
            ))}
          </span>
        ),
    },
    {
      label: "Assignees",
      value:
        detail.assignees.length === 0 ? (
          "None"
        ) : (
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {detail.assignees.map((actor) => (
              <Who key={actor.login} actor={actor} size="xs" />
            ))}
          </span>
        ),
    },
  ];
  if (merge) fields.push({ label: "Merge", value: merge.word });
  if (detail.author !== null) fields.push({ label: "Author", value: <Who actor={detail.author} size="xs" /> });
  fields.push(ticketsField(closes, tracker, open));
  if (repository !== null) fields.push({ label: "Repository", value: repository });
  fields.push({ label: "Into", value: detail.base }, { label: "From", value: detail.head });
  fields.push({
    label: "Size",
    value: (
      <span className="flex items-center gap-2">
        {detail.changedFiles} {detail.changedFiles === 1 ? "file" : "files"} <Diffstat pull={detail} />
      </span>
    ),
  });
  return <DetailFields fields={fields} />;
}

/** The same without the full read: only what the backlog knows, and nothing said of the rest. */
function KnownDetails({
  row,
  status,
  agent,
  closes,
  tracker,
  repository,
  open,
}: {
  row: PullRowView | null;
  status: PullStatusView | null;
  /** Null when it is not known whether one is on it. */
  agent: string | null;
  closes: readonly number[];
  tracker: TrackerLinkView | null;
  repository: string | null;
  open: (tab: PanelTab) => void;
}) {
  const state = row?.state ?? status?.state ?? null;
  const branch = row?.head ?? status?.branch ?? null;
  const fields: Field[] = [];
  if (agent !== null) fields.push({ label: "Agent", value: agent });
  if (state !== null && state !== "merged") fields.push({ label: "Checks", value: <span className="inline-block first-letter:uppercase">{CHECK_LOOK[state].word}</span> });
  if (row !== null && row.review !== null) fields.push({ label: "Review", value: REVIEW_LOOK[row.review].word });
  if (closes.length > 0) fields.push(ticketsField(closes, tracker, open));
  if (repository !== null) fields.push({ label: "Repository", value: repository });
  if (branch !== null) fields.push({ label: "From", value: branch });
  return <DetailFields fields={fields} />;
}
