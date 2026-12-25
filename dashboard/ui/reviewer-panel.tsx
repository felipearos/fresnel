/**
 * The Reviewer panel (#293): what the reviewer has done with the open pull
 * requests, read from its pull store through `GET /api/reviewer`.
 *
 * Absent entirely on a project with no reviewer loop. The read is a relayed
 * snapshot, so the remote page draws it too. Every decision it makes is in
 * `reviewer-model.ts`; this file only draws, in the Sentinel panel's look.
 */
import { CircleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ReviewerFold, SupportFoldLoading } from "./support-folds";
import { usePhone } from "./hooks/use-mobile";
import { Quiet } from "./label";
import { Loading } from "./loading";
import { PanelLink } from "./panel-link";
import { reviewerPanel, type ReviewerRow } from "./reviewer-model";
import { useAgents, useReviewerPanel } from "./use-reads";
import { Tip } from "./tip";

const ROW = "space-y-1 py-2 text-sm first:pt-0 last:pb-0";
const LINE = "flex flex-wrap items-baseline gap-x-3 gap-y-1";

function PullLine({ row }: { row: ReviewerRow }) {
  return (
    <li className={ROW}>
      <div className={LINE}>
        <span className="font-mono text-xs">
          {row.href !== null ? (
            <PanelLink href={row.href} tab={{ kind: "pull", number: row.number }} className="underline-offset-4 hover:underline">
              {row.ref}
            </PanelLink>
          ) : (
            row.ref
          )}
        </span>
        <span className="font-medium">{row.title}</span>
        <span className="font-mono text-xs text-muted-foreground">{row.head}</span>
        <Badge variant="outline" className="text-[10px]">
          {row.stateLabel}
        </Badge>
        {row.skipped !== null && <span className="text-xs text-muted-foreground">{row.skipped}</span>}
        {row.attempts !== null && <span className="text-xs text-status-warn">{row.attempts}</span>}
        {row.posted !== null && <span className="text-xs tabular-nums text-muted-foreground">{row.posted}</span>}
        <Tip content={row.updatedAt}>
          <span className="ml-auto text-xs text-muted-foreground">{row.updated}</span>
        </Tip>
      </div>
      {row.runs !== null && row.runs.length > 0 && (
        <ul className="space-y-0.5 pl-4 text-xs text-muted-foreground">
          {row.runs.map((run) => (
            <li key={run.key} className={LINE}>
              <span className="text-foreground">{run.name}</span>
              <span className="font-mono">{run.via}</span>
              <span className={run.ok ? undefined : "text-status-warn"}>{run.outcome}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** The card while its first read is out: its title, and placeholder lines where the rows go. */
function ReviewerLoading() {
  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Reviewer</CardTitle>
        <Skeleton className="h-3 w-36" />
      </CardHeader>
      <CardContent className="px-5">
        <Loading label="Loading what the reviewer has done…">
          <ul className="divide-y">
            {["w-2/3", "w-1/2"].map((width) => (
              <li key={width} className={`${ROW} ${LINE}`}>
                <Skeleton className={`h-3.5 ${width}`} />
                <Skeleton className="h-3 w-16" />
                <Skeleton className="ml-auto h-3 w-10" />
              </li>
            ))}
          </ul>
        </Loading>
      </CardContent>
    </Card>
  );
}

export function ReviewerPanel({ repoUrls }: { repoUrls: Record<string, string | null> }) {
  const { read } = useReviewerPanel();
  const phone = usePhone();
  // The roster usually answers first and tells a project with no reviewer,
  // whose card would only flash, from one whose card is on its way.
  const roster = useAgents().read;
  if (read.state === "loading") {
    // Only a clean roster read, with every role known, can say there is no reviewer.
    const reviewerless =
      roster.state === "ready" &&
      roster.data.problem === null &&
      roster.data.roster.length > 0 &&
      roster.data.roster.every((entry) => entry.role !== null && entry.role !== "reviewer");
    return reviewerless ? null : phone ? <SupportFoldLoading title="Reviewer" /> : <ReviewerLoading />;
  }
  // A failed poll after a good one keeps the last answer; a first failure has
  // nothing to draw, and nobody knows whether this project has a reviewer.
  const data = read.data;
  if (data === null) return null;
  // Every loop works one repo; any loop's link is the pull request's.
  const repoUrl = Object.values(repoUrls).find((url) => url !== null) ?? null;
  const panel = reviewerPanel(data, new Date(), repoUrl);
  if (panel === null) return null;
  if (phone) return <ReviewerFold view={data} panel={panel} repoUrl={repoUrl} />;
  return (
    <Card className="gap-4 py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-sm">Reviewer</CardTitle>
        {(panel.headline !== null || panel.today !== null) && (
          <div className="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground">
            {panel.headline !== null && <span className="text-status-warn">{panel.headline}</span>}
            {panel.today !== null && <span className="tabular-nums">{panel.today}</span>}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-5 px-5">
        {panel.problem !== null ? (
          <Alert className="bg-transparent">
            <CircleAlert className="text-status-warn" />
            <AlertTitle>What the reviewer has done could not be read</AlertTitle>
            <AlertDescription>
              <p className="font-mono text-xs break-all">{panel.problem}</p>
            </AlertDescription>
          </Alert>
        ) : panel.empty !== null ? (
          <Quiet>{panel.empty}</Quiet>
        ) : (
          <ul data-thumb-links className="divide-y">
            {panel.rows.map((row) => (
              <PullLine key={row.key} row={row} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
