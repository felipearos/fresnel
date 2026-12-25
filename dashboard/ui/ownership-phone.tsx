/**
 * The Ownership page on a phone (#1064, #1065): what could not be read, the
 * counters, the claimed tickets in groups, the contested ones first, and the
 * sheet a row opens with every claim on its ticket. What the words say is
 * decided in `ownership-model.ts`.
 */
import type { ReactNode } from "react";
import { CircleCheck, CircleDashed, CircleHelp, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";

import type { ClaimView, Ownership, OwnershipEntry, OwnershipStatus } from "../contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold, type FoldHandle, useFold } from "./fold";
import { InAppLink } from "./in-app-link";
import { issueHref, issueRef } from "./issue-link";
import { Quiet } from "./label";
import { SkeletonRows } from "./loading";
import {
  claimTimes,
  findTicket,
  holderPhrase,
  noContestedLine,
  noTicketsLine,
  ownershipCounters,
  ownershipFoldMemory,
  ownershipGroups,
  sheetLoops,
  sourceLine,
  statusMeaning,
} from "./ownership-model";
import { PanelLink } from "./panel-link";
import { pagePath } from "./project-model";
import { RecordList, RecordRow } from "./record-row";
import { evidence, StatusChip } from "./records";
import { SummaryStrip } from "./summary-strip";
import type { DetailSheetControl } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

const FIRST_IN_GROUP = 5;

const MARK: Record<OwnershipStatus, { icon: LucideIcon; color: string }> = {
  contested: { icon: OctagonX, color: "text-status-bad" },
  unknown: { icon: CircleHelp, color: "text-status-warn" },
  expired: { icon: CircleDashed, color: "text-muted-foreground" },
  active: { icon: CircleCheck, color: "text-status-good" },
};

function Mark({ status }: { status: OwnershipStatus }) {
  const { icon: Icon, color } = MARK[status];
  return <Icon className={cn("size-4 shrink-0", color)} role="img" aria-label={status} />;
}

const titleOf = (entry: OwnershipEntry): ReactNode => entry.title ?? <span className="text-muted-foreground">Title unknown</span>;

export function OwnershipSkeleton() {
  return (
    <div data-page-bleed className="border-y">
      {/* The first and last row get back the padding a list inside a card does without. */}
      <SkeletonRows count={4} className="[&>div]:px-4 [&>div:first-child]:pt-3 [&>div:last-child]:pb-3" />
    </div>
  );
}

interface OwnershipListProps {
  project: string;
  ownership: Ownership;
  sheet: DetailSheetControl;
}

/** Everything above the sheet, once the first read is in. */
export function OwnershipPhone(props: OwnershipListProps) {
  const unread = sourceLine(props.ownership.sources);
  const empty = noTicketsLine(props.ownership);
  return (
    <>
      {unread !== null && (
        <p role="status" className="flex items-start gap-1.5 text-xs text-status-warn">
          {/* As tall as a line of the text, so it stays on the first one when that wraps. */}
          <TriangleAlert className="h-4 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">{unread}</span>
        </p>
      )}
      {empty === null ? <OwnershipGroups {...props} /> : <Quiet>{empty}</Quiet>}
    </>
  );
}

function OwnershipGroups({ project, ownership, sheet }: OwnershipListProps) {
  const folds: Record<OwnershipStatus, FoldHandle> = {
    contested: useFold(),
    unknown: useFold(),
    expired: useFold(),
    active: useFold(),
  };
  const groups = ownershipGroups(ownership.issues);
  const calm = noContestedLine(ownership);
  return (
    <>
      <SummaryStrip
        label="Tickets by status"
        counters={ownershipCounters(groups).map((counter) => ({ ...counter, onJump: () => folds[counter.id].reveal() }))}
      />
      {calm !== null && <p className="text-xs text-muted-foreground">{calm}</p>}
      {/* Out to the screen's edges, with a header's text where a row's starts. */}
      <div data-page-bleed className="divide-y border-y [&_[data-slot=collapsible-trigger]]:px-4">
        {groups.map(({ status, title, summary, startsOpen, needs, entries }) => (
          <Fold
            key={status}
            fold={folds[status]}
            memory={ownershipFoldMemory(project, status)}
            title={title}
            count={entries.length}
            summary={summary}
            startsOpen={startsOpen}
            needs={needs}
          >
            <RecordList
              groups={[{ items: entries }]}
              first={FIRST_IN_GROUP}
              itemKey={(entry) => String(entry.issue)}
              render={(entry) => (
                <RecordRow
                  className={cn("px-4", status === "contested" && "bg-status-bad/[0.04]")}
                  leading={<Mark status={status} />}
                  title={titleOf(entry)}
                  facts={[issueRef(entry.issue), holderPhrase(entry)]}
                  {...sheet.row(String(entry.issue))}
                />
              )}
            />
          </Fold>
        ))}
      </div>
    </>
  );
}

const TEXTS = {
  gone: "No longer claimed or in flight.",
  missing: "No longer claimed or in flight.",
};

/** The sheet of the ticket a row opened. It follows the ticket through its groups, and keeps the last facts of one that left. */
export function OwnershipSheet({
  ownership,
  sheet,
  project,
  repoUrl,
  listed,
}: {
  /** Null while the first read is out. */
  ownership: Ownership | null;
  sheet: DetailSheetControl;
  project: string;
  repoUrl: string | null;
  /** The loops the project lists: only those have a page. */
  listed: ReadonlySet<string>;
}) {
  return (
    <DetailSheet sheet={sheet} texts={TEXTS} find={(key) => (ownership === null ? undefined : findTicket(ownership, key))}>
      {(entry) => {
        const { pinned, linked } = sheetLoops(entry, listed);
        const loopHref = (loop: string) => pagePath(project, `/loops/${encodeURIComponent(loop)}`);
        return {
          title: titleOf(entry),
          body: <TicketBody entry={entry} name={(loop) => (linked.includes(loop) ? <LoopLink loop={loop} href={loopHref(loop)} /> : loop)} />,
          foot: ticketFoot(entry, pinned.map((loop) => ({ loop, href: loopHref(loop) })), issueHref(repoUrl, entry.issue)),
        };
      }}
    </DetailSheet>
  );
}

function LoopLink({ loop, href }: { loop: string; href: string }) {
  return (
    <InAppLink href={href} className="inline-flex min-h-11 items-center underline underline-offset-4">
      Open {loop}
    </InAppLink>
  );
}

/** `name` draws a loop's name: a link for one with no button in the foot. */
function TicketBody({ entry, name }: { entry: OwnershipEntry; name: (loop: string) => ReactNode }) {
  // A loop can work on a ticket it has no claim on, so it has no block to be a link in.
  const claimed = new Set(entry.claims.map((claim) => claim.loop));
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm">
          <span className="font-mono">{issueRef(entry.issue)}</span>
          <StatusChip status={entry.status} />
        </p>
        <p className="text-sm">{statusMeaning(entry.status)}</p>
      </div>
      <DetailFields
        fields={[
          { label: "Owner", value: entry.owner ?? "none" },
          {
            label: "Working",
            value:
              entry.working.length === 0 ? (
                "nobody"
              ) : (
                <span className="flex flex-wrap items-center gap-x-3">
                  {entry.working.map((loop) => (
                    <span key={loop}>{claimed.has(loop) ? loop : name(loop)}</span>
                  ))}
                </span>
              ),
          },
        ]}
      />
      <section className="space-y-3">
        <h3 className="text-sm font-medium">Claims</h3>
        {entry.claims.length === 0 ? (
          <p className="text-sm text-muted-foreground">No claim found.</p>
        ) : (
          <ul className="divide-y border-y">
            {entry.claims.map((claim) => (
              <li key={claim.loop} className="space-y-2 py-3">
                <ClaimBlock claim={claim} name={name(claim.loop)} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ClaimBlock({ claim, name }: { claim: ClaimView; name: ReactNode }) {
  const { taken, endLabel, end } = claimTimes(claim, useTimeFormat().stamp);
  return (
    <>
      <p className="flex items-center justify-between gap-2 text-sm font-medium [overflow-wrap:anywhere]">
        <span className="min-w-0">{name}</span>
        <StatusChip status={claim.status} />
      </p>
      <DetailFields
        fields={[
          { label: "Taken", value: taken },
          { label: endLabel, value: end },
          { label: "Evidence", value: evidence(claim) },
        ]}
      />
    </>
  );
}

const FOOT_BUTTON = "h-11 min-w-0 flex-1 basis-[calc(50%-0.25rem)]";

/** A function and not a component: the sheet leaves out its foot only when it is given none. */
function ticketFoot(entry: OwnershipEntry, loops: readonly { loop: string; href: string }[], ticketUrl: string | null): ReactNode {
  if (loops.length === 0 && ticketUrl === null) return null;
  return (
    <>
      {loops.map(({ loop, href }) => (
        <Button key={loop} asChild className={FOOT_BUTTON}>
          <InAppLink href={href}>
            <span className="truncate">Open {loop}</span>
          </InAppLink>
        </Button>
      ))}
      {ticketUrl !== null && (
        <Button asChild variant="outline" className={FOOT_BUTTON}>
          <PanelLink href={ticketUrl} tab={{ kind: "ticket", number: entry.issue }}>
            Open ticket
          </PanelLink>
        </Button>
      )}
    </>
  );
}
