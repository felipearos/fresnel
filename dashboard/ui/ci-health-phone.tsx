/**
 * The top of the CI health page on a phone (#1030): which repository, main's
 * colour and who is on it, the counters, and the short list only a person can
 * move. What those say is decided in `ci-health-model.ts`. A row opens a sheet
 * with all the page knows of it, laid out here. `ci-health.tsx` draws the rest
 * of the page, and all of it on a wider screen.
 */
import type { ReactNode } from "react";
import { ChevronRight, OctagonX, TriangleAlert } from "lucide-react";

import type { CiCaseView, CiHealthView, CiParkedView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  ciCounters,
  mainBlock,
  needsYou,
  needText,
  parkedKey,
  redsText,
  reportedText,
  ruleText,
  stateWord,
  testName,
  type CiCounter,
  type CiHealthPanelView,
  type NeedRow,
} from "./ci-health-model";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { issueHref, issueRef } from "./issue-link";
import { Loading } from "./loading";
import { PanelLink } from "./panel-link";
import { RecordList, RecordRow } from "./record-row";
import { pullHref, pullTab } from "./repositories";
import { goToPlace } from "./scroll-to-place";
import { TONE_DOT, TONE_TEXT } from "./shell-parts";
import { SummaryStrip } from "./summary-strip";
import { useTimeFormat } from "./use-reads";
import type { DetailSheetControl } from "./use-detail-sheet";

/** The places of the page a counter goes to. */
export const CI_PLACES = {
  needs: "ci-needs-you",
  tests: "ci-tests",
  parked: "ci-parked",
  cost: "ci-cost",
  doctors: "ci-doctors",
} as const;

const PLACE_OF: Record<CiCounter["id"], string> = {
  incidents: CI_PLACES.needs,
  "handed-off": CI_PLACES.needs,
  retries: CI_PLACES.doctors,
  parked: CI_PLACES.parked,
  tests: CI_PLACES.tests,
  lost: CI_PLACES.cost,
};

/** How many rows "Needs you" shows before its button. */
const NEEDS_FIRST = 5;

/** Whose CI to show, in one row that scrolls sideways, each repository with a dot in its main's colour. */
export function RepoPicker({
  repos,
  mains,
  value,
  onChange,
}: {
  repos: readonly string[];
  mains: Record<string, "red" | "green" | null>;
  value: string;
  onChange: (repo: string) => void;
}) {
  return (
    <div role="group" aria-label="Show the CI of" className="flex gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] md:hidden">
      {repos.map((repo) => {
        const main = mains[repo] ?? null;
        return (
          <button
            key={repo}
            type="button"
            aria-pressed={repo === value}
            onClick={() => onChange(repo)}
            className={cn(
              // The ring is inset: the row scrolls, so it would cut one drawn outside.
              "inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
              repo === value ? "border-foreground/30 bg-muted font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {main !== null && <span aria-hidden data-main={main} className={cn("size-2 rounded-full", TONE_DOT[main === "red" ? "bad" : "good"])} />}
            <span>
              {repo}
              {main !== null && <span className="sr-only">, main {main}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The tint reaches both edges of the screen, and the padding is the page's gutter. */
const BLOCK = "block w-full px-4 py-3 text-left";

function MainBlock({ panel, sheet }: { panel: CiHealthPanelView; sheet: DetailSheetControl }) {
  const tf = useTimeFormat();
  const block = mainBlock(panel, Date.now());
  const content = (
    <>
      <span className="flex items-baseline gap-2">
        <span className={cn("min-w-0 text-xl leading-7 font-semibold", block.tone !== "neutral" && TONE_TEXT[block.tone])}>{block.title}</span>{" "}
        {block.age !== null && <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{block.age}</span>}{" "}
        {panel.readAt !== null && (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
            <span className="sr-only">read </span>
            {tf.timeSeconds(panel.readAt)}
          </span>
        )}
      </span>{" "}
      {block.build !== null && <span className="block text-xs leading-5 text-muted-foreground">{block.build}</span>}{" "}
      {block.line !== null && (
        <span className={cn("flex items-center gap-2 text-sm leading-5", block.line.tone === "warn" && TONE_TEXT.warn)}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{block.line.text}</span>
          {block.opens !== null && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        </span>
      )}
    </>
  );
  const look = cn(BLOCK, block.tone === "bad" && "bg-status-bad/[0.07]");
  if (block.opens === null) {
    return (
      <div data-main-block data-page-bleed className="border-0">
        <div className={look}>{content}</div>
      </div>
    );
  }
  const { onOpen, record } = sheet.row(block.opens);
  return (
    <div data-main-block data-page-bleed className="border-0">
      <button
        type="button"
        aria-haspopup="dialog"
        data-record={record}
        onClick={onOpen}
        className={cn(look, "cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted")}
      >
        {content}
      </button>
    </div>
  );
}

function Counters({ health }: { health: CiHealthView }) {
  return (
    <SummaryStrip
      label="CI in numbers"
      counters={ciCounters(health).map(({ tone, ...counter }) => ({
        ...counter,
        ...(tone !== "neutral" && { tone }),
        onJump: () => void goToPlace(PLACE_OF[counter.id]),
      }))}
    />
  );
}

function NeedRecord({ row, sheet }: { row: NeedRow; sheet: DetailSheetControl }) {
  const { title, facts, tone } = needText(row);
  const Mark = tone === "bad" ? OctagonX : TriangleAlert;
  return (
    <RecordRow
      className="px-4"
      title={title}
      leading={<Mark aria-hidden className={cn("size-4", TONE_TEXT[tone])} />}
      facts={[
        ...facts.map((fact) => (fact.tone === undefined ? fact.text : <span className={TONE_TEXT[fact.tone]}>{fact.text}</span>)),
        row.entry.issue !== null && issueRef(row.entry.issue),
      ]}
      {...sheet.row(row.key)}
    />
  );
}

function NeedsYou({ rows, sheet }: { rows: readonly NeedRow[]; sheet: DetailSheetControl }) {
  if (rows.length === 0) return null;
  return (
    <section id={CI_PLACES.needs} aria-labelledby={`${CI_PLACES.needs}-title`} className="outline-none">
      <h2 id={`${CI_PLACES.needs}-title`} className="text-sm font-medium">
        Needs you <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
      </h2>
      <div data-page-bleed>
        <RecordList groups={[{ items: rows }]} first={NEEDS_FIRST} itemKey={(row) => row.key} render={(row) => <NeedRecord row={row} sheet={sheet} />} />
      </div>
    </section>
  );
}

/** The page's first screen, which answers whether work can land and what waits for you. */
export function CiPhoneTop({ panel, sheet }: { panel: CiHealthPanelView; sheet: DetailSheetControl }) {
  const { health } = panel;
  return (
    <div className="space-y-3 md:hidden">
      <MainBlock panel={panel} sheet={sheet} />
      {health !== null && <Counters health={health} />}
      {health !== null && <NeedsYou rows={needsYou(health)} sheet={sheet} />}
    </div>
  );
}

/** The first screen before the read: nothing stands in for "Needs you", which may not exist. */
export function CiPhoneTopLoading() {
  return (
    <div className="md:hidden">
      <Loading label="Loading CI health…" className="space-y-3">
        <div className="space-y-2 py-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-4 w-56" />
        </div>
        <div className="flex h-11 gap-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-full flex-1" />
          ))}
        </div>
      </Loading>
    </div>
  );
}

/* ------------------------------------------------------------- the sheet */

type Found = { type: "case"; entry: CiCaseView } | { type: "parked"; entry: CiParkedView };

/** A record of the page by its key; undefined while there is no picture to look in. */
function findRecord(health: CiHealthView | null, key: string): Found | null | undefined {
  if (health === null) return undefined;
  const kase = [...health.cases, ...health.incidents].find((entry) => entry.key === key);
  if (kase !== undefined) return { type: "case", entry: kase };
  const parked = health.parked.find((entry) => parkedKey(entry) === key);
  return parked === undefined ? null : { type: "parked", entry: parked };
}

/** The sheet's buttons; one that has nowhere to go is not drawn. */
function footOf(issue: number | null, pr: number | null, repoUrl: string | null, repo?: string): ReactNode {
  const ticketUrl = issue === null ? null : issueHref(repoUrl, issue);
  const pullUrl = pr === null ? null : pullHref(repoUrl, pr, repo);
  if (ticketUrl === null && pullUrl === null) return null;
  return (
    <>
      {issue !== null && ticketUrl !== null && (
        <Button asChild className="flex-1">
          <PanelLink href={ticketUrl} tab={{ kind: "ticket", number: issue }}>
            Open ticket {issueRef(issue)}
          </PanelLink>
        </Button>
      )}
      {pr !== null && pullUrl !== null && (
        <Button asChild variant={ticketUrl === null ? "default" : "outline"} className="flex-1">
          <PanelLink href={pullUrl} tab={pullTab(pr, repo)}>
            Open PR #{pr}
          </PanelLink>
        </Button>
      )}
    </>
  );
}

const QUIET = "text-muted-foreground";

function caseRecord(entry: CiCaseView, repoUrl: string | null, repo?: string): SheetRecord {
  const { name, path } = testName(entry.subject);
  const reported = reportedText(entry);
  const none = (text: string) => <span className={QUIET}>{text}</span>;
  return {
    title: name,
    body: (
      <DetailFields
        fields={[
          ...(path === null ? [] : [{ label: "File", value: <span className="font-mono text-xs">{path}</span> }]),
          { label: "Kind", value: entry.kind },
          { label: "State", value: stateWord(entry.state) },
          ...(entry.kind === "infra" ? [{ label: "Reported", value: <span className={cn(reported.tone && TONE_TEXT[reported.tone])}>{reported.text}</span> }] : []),
          { label: "Held by", value: entry.heldBy ?? none("nobody") },
          { label: "Reds", value: redsText(entry) },
          { label: "Reds on main", value: <span className={cn(entry.mainReds > 0 && TONE_TEXT.bad)}>{entry.mainReds}</span> },
          { label: "Dequeues", value: entry.dequeues },
          { label: "Ticket", value: entry.issue === null ? none("not filed") : issueRef(entry.issue) },
          ...(entry.pr === null ? [] : [{ label: "Pull request", value: `#${entry.pr}` }]),
        ]}
      />
    ),
    foot: footOf(entry.issue, entry.pr, repoUrl, repo),
  };
}

function ParkedBody({ entry }: { entry: CiParkedView }) {
  const tf = useTimeFormat();
  return (
    <DetailFields
      fields={[
        { label: "Waits for", value: entry.rule === null ? <span className={QUIET}>not recorded</span> : ruleText(entry.rule) },
        { label: "State", value: stateWord(entry.state) },
        { label: "Held by", value: entry.heldBy ?? <span className={QUIET}>nobody</span> },
        {
          label: "Unparked",
          value:
            entry.unparks.length === 0 ? (
              <span className={QUIET}>never</span>
            ) : (
              <ul className="space-y-1">
                {entry.unparks.map((unpark, index) => (
                  <li key={`${unpark.at}-${index}`}>
                    <span className={cn("tabular-nums", QUIET)}>{tf.stamp(unpark.at)}</span> {ruleText(unpark.diagnosis)}
                  </li>
                ))}
              </ul>
            ),
        },
      ]}
    />
  );
}

/** The one sheet of the page: the Main block and every row of "Needs you" open it. */
export function CiRecordSheet({
  health,
  sheet,
  repoUrl,
  repo,
}: {
  health: CiHealthView | null;
  sheet: DetailSheetControl;
  repoUrl: string | null;
  /** The pull requests' repository, by its key; absent for the home one. */
  repo?: string;
}) {
  return (
    <DetailSheet sheet={sheet} find={(key) => findRecord(health, key)}>
      {(found) =>
        found.type === "case"
          ? caseRecord(found.entry, repoUrl, repo)
          : { title: `Parked ticket ${issueRef(found.entry.issue)}`, body: <ParkedBody entry={found.entry} />, foot: footOf(found.entry.issue, null, repoUrl) }
      }
    </DetailSheet>
  );
}
