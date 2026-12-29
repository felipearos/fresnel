/**
 * The first screen of a loop's page on a phone (#1009): who the loop is, its
 * most urgent notice in full with the others as one line each, and what it is
 * doing now. `loop-notices-model.ts` decides what each says; the commands stay
 * in `controls.tsx`, which hands over the buttons of each notice.
 */
import { ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { ControlView, DashboardLoop } from "../contracts";
import { ROLE_PANELS } from "../contracts";
import { Blobatar } from "@/components/ui/blobatar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DetailSheet, type SheetRecord } from "./detail-sheet";
import { issueHref, issueRef } from "./issue-link";
import { CutText, LabelText } from "./label";
import { type LoopNotice, type NoticeKind, nowView, retryWords, shownStatus } from "./loop-notices-model";
import { oldDataTime } from "./page-frame-model";
import { PanelLink } from "./panel-link";
import { RecordRow } from "./record-row";
import { ageOf, Dot, expressionFor, RoleBadge, StatusBadge, TONE_TEXT, TONE_TINT } from "./shell-parts";
import { useDetailSheet } from "./use-detail-sheet";
import { useTimeFormat } from "./use-reads";

/**
 * A small face, the state and the role, then the ticket. The name is in the
 * frame's header, so here only a screen reader hears it. The other two facts of
 * the desktop's header are in the sections below: the harness version is what
 * the closed Runs says, and the branch is in Run.
 */
export function LoopHead({ entry, status }: { entry: DashboardLoop; status: ControlView | null }) {
  const href = entry.issue === null ? null : issueHref(entry.repoUrl, entry.issue);
  return (
    <header data-loop-head className="space-y-1">
      <h1 className="sr-only">{entry.loop}</h1>
      <div className="flex min-w-0 items-center gap-3">
        <Blobatar name={entry.loop} className="size-10" blobatar={{ animate: "always", expression: expressionFor(entry, status) }} />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StatusBadge status={shownStatus(entry, status)} />
          <RoleBadge role={entry.role} />
        </div>
      </div>
      {entry.issue === null ? (
        <p className="text-sm text-muted-foreground">No ticket right now</p>
      ) : href === null ? (
        <p className="text-sm font-medium">
          {/* No link opens the ticket here, so a tap shows the whole title. */}
          <CutText cut="max-md:line-clamp-2" className="[overflow-wrap:anywhere]">
            {issueRef(entry.issue)} {entry.issueTitle}
          </CutText>
        </p>
      ) : (
        <PanelLink href={href} tab={{ kind: "ticket", number: entry.issue }} className="flex min-h-11 items-center text-sm font-medium">
          <span className="line-clamp-2 [overflow-wrap:anywhere]">
            {issueRef(entry.issue)} {entry.issueTitle}
          </span>
        </PanelLink>
      )}
    </header>
  );
}

/** What the page adds to a notice that is more than words. */
export interface NoticeParts {
  /** Its buttons. */
  actions?: ReactNode;
  /** The action bar holds them already, so only the sheet, which covers the bar, draws them. */
  inBar?: boolean;
  /** A line under the reason that opens the sheet, for what is only counted or named here. */
  link?: string;
  /** What the sheet shows of it, under the full text. */
  detail?: ReactNode;
}

/** The first notice in full and the others as one line each; every one opens the same sheet. */
export function LoopNotices({
  entry,
  notices,
  parts,
  reading,
  acting,
}: {
  entry: DashboardLoop;
  notices: LoopNotice[];
  parts: Partial<Record<NoticeKind, NoticeParts>>;
  /** The control view has not been read, so a notice of its own may still come. */
  reading: boolean;
  /** A command is out or asks to be confirmed: the page shows both, so the sheet gives way to it. */
  acting: boolean;
}) {
  const sheet = useDetailSheet("notice");
  const tf = useTimeFormat();
  const [first, ...others] = notices;
  const retry =
    entry.retry === undefined
      ? null
      : retryWords(entry.retry, (iso) => oldDataTime({ at: new Date(iso) }, new Date(), tf) ?? iso);
  const retryOf = ({ kind }: LoopNotice): string | null => (kind === "failed" || kind === "retrying" ? retry : null);

  const { close } = sheet;
  useEffect(() => {
    if (acting) close();
  }, [acting, close]);

  return (
    <>
      {first && <FirstNotice key={first.id} notice={first} retry={retryOf(first)} parts={parts[first.kind] ?? {}} onMore={() => sheet.open(first.id)} />}
      {others.length > 0 && (
        <ul aria-label="More about this loop" data-loop-notices className="divide-y border-y">
          {others.map((notice) => (
            <li key={notice.id}>
              <RecordRow
                title={
                  <span className="block truncate">
                    <span className="font-medium">{notice.title}</span> <span className="text-muted-foreground">{notice.reason}</span>
                  </span>
                }
                value={notice.at === null ? undefined : ageOf(notice.at, Date.now())}
                leading={<Dot tone={notice.tone} />}
                {...sheet.row(notice.id)}
              />
            </li>
          ))}
        </ul>
      )}
      <DetailSheet sheet={sheet} find={(id) => notices.find((notice) => notice.id === id) ?? (reading ? undefined : null)}>
        {(notice): SheetRecord => {
          const { actions, detail } = parts[notice.kind] ?? {};
          const words = retryOf(notice);
          return {
            title: notice.title,
            body: (
              <div className="space-y-3 text-sm">
                {(notice.at !== null || notice.facts.length > 0) && (
                  <p className="text-xs text-muted-foreground">{[notice.at === null ? null : tf.stamp(notice.at), ...notice.facts].filter(Boolean).join(" · ")}</p>
                )}
                {notice.reason !== "" && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{notice.reason}</p>}
                {words !== null && <p>{words}</p>}
                {detail}
                {notice.hint !== null && <p className="text-xs text-muted-foreground">{notice.hint}</p>}
              </div>
            ),
            foot: actions || undefined,
          };
        }}
      </DetailSheet>
    </>
  );
}

function FirstNotice({ notice, retry, parts, onMore }: { notice: LoopNotice; retry: string | null; parts: NoticeParts; onMore: () => void }) {
  const reason = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const text = reason.current;
    if (text === null) return;
    const measure = () => setCut(text.scrollHeight > text.clientHeight + 1);
    measure();
    // The width changes when the phone turns, and with it the lines.
    const seen = new ResizeObserver(measure);
    seen.observe(text);
    return () => seen.disconnect();
  }, [notice.reason]);
  // A link opens the same sheet, so what only the sheet says needs no second way in.
  const more = cut || (parts.link === undefined && (notice.hint !== null || notice.facts.length > 0 || Boolean(parts.detail)));

  return (
    <section role="status" aria-label={notice.title} data-loop-notice className={cn("space-y-2 rounded-lg border p-3", TONE_TINT[notice.tone])}>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <h2 className="min-w-0 font-medium [overflow-wrap:anywhere]">{notice.title}</h2>
        {notice.at !== null && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{ageOf(notice.at, Date.now())}</span>}
      </div>
      <div className="space-y-1 text-sm text-foreground">
        {notice.reason !== "" && (
          <p ref={reason} className="line-clamp-4 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {notice.reason}
          </p>
        )}
        {retry !== null && <p className="text-xs text-muted-foreground">{retry}</p>}
      </div>
      {(parts.link !== undefined || more) && (
        <div className="flex flex-wrap items-center gap-x-4">
          {parts.link !== undefined && <SheetLink onClick={onMore}>{parts.link}</SheetLink>}
          {more && <SheetLink onClick={onMore}>More</SheetLink>}
        </div>
      )}
      {parts.actions && parts.inBar !== true && <div className="flex flex-wrap items-center gap-2 text-foreground">{parts.actions}</div>}
    </section>
  );
}

function SheetLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 h-auto min-h-8 max-w-full shrink px-2 text-left whitespace-normal text-foreground" onClick={onClick}>
      {children}
      <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
    </Button>
  );
}

/** What the loop is doing, or did last. */
export function LoopNow({ entry, nowMs }: { entry: DashboardLoop; nowMs: number }) {
  const view = nowView(entry, ROLE_PANELS[entry.role].phases);
  if (view === null) {
    return (
      <section data-loop-now aria-label="Now">
        <p className="text-sm text-muted-foreground">{entry.presenceProblem === "unattributed" ? "The observer could not tell which loop this is" : "The observer could not read this loop"}</p>
      </section>
    );
  }
  const { phase } = view;
  return (
    <section data-loop-now aria-label={view.label} className="space-y-1.5 text-sm">
      <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <h2 className="font-medium">{view.label}</h2>
        {view.at !== null && <span className="tabular-nums">{ageOf(view.at, nowMs)}</span>}
      </div>
      {view.title !== null && <p className="font-medium">{view.title}</p>}
      {/* The title says the same in words. */}
      {phase !== null && (
        <div aria-hidden data-loop-phases className="flex gap-1">
          {Array.from({ length: phase.total }, (_, index) => (
            <span
              key={index}
              className={cn("h-1.5 flex-1 rounded-full", index + 1 < phase.index ? "bg-status-good" : index + 1 === phase.index ? "bg-status-info" : "bg-muted")}
            />
          ))}
        </div>
      )}
      <p>
        <CutText cut="max-md:line-clamp-2" className="[overflow-wrap:anywhere]">
          <LabelText text={view.action} />
        </CutText>
      </p>
      {view.warning !== null && <p className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.warn)}>{view.warning}</p>}
    </section>
  );
}
