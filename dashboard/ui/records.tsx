/**
 * The loop records the observer reads beside presence: claimed tickets, the
 * machine-wide ownership map, the loop's journal, its token usage, and the
 * runner failure recorded for its run.
 *
 * Every one of them keeps the API's distinction between unknown and empty: a
 * `null` is a source that could not be read and says so, never an empty list
 * or a zero that would read as a quiet, healthy loop.
 */
import { CircleAlert } from "lucide-react";

import type {
  ClaimView,
  Dashboard,
  JournalEntryView,
  RunnerFailureProjection,
  TokenUsage as TokenCounts,
  UsageView,
} from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { IssueLink, Quiet } from "./label";
import { SkeletonTable } from "./loading";
import { PageProse } from "./page-frame";
import type { TimeFormat } from "./time-format";
import { compactTokens } from "./usage";
import { useTimeFormat } from "./use-reads";
import { Tip } from "./tip";

/* ------------------------------------------------------------- primitives */

type Tone = "good" | "warn" | "bad" | "neutral";

const TONE_TINT: Record<Tone, string> = {
  good: "border-status-good/30 bg-status-good/10 text-status-good",
  warn: "border-status-warn/30 bg-status-warn/10 text-status-warn",
  bad: "border-status-bad/30 bg-status-bad/10 text-status-bad",
  neutral: "border-border bg-muted/40 text-muted-foreground",
};

const STATUS_TONE: Record<string, Tone> = {
  active: "good",
  expired: "neutral",
  unknown: "warn",
  contested: "bad",
};

function StatusChip({ status }: { status: string }) {
  return (
    <Badge variant="outline" className={cn("capitalize", TONE_TINT[STATUS_TONE[status] ?? "neutral"])}>
      {status}
    </Badge>
  );
}

/* ----------------------------------------------------------------- claims */

/** A claim's expiry means something only while it is active; the others say what they are. */
export function expiry(claim: ClaimView, tf: TimeFormat): string {
  if (claim.status === "active" && claim.expiresAt) return `expires ${tf.timeSeconds(claim.expiresAt)}`;
  if (claim.status === "expired" && claim.expiresAt) return `expired ${tf.timeSeconds(claim.expiresAt)}`;
  return "expiry unknown";
}

/** Where a claim's evidence comes from: the lease, the label, or both. */
function evidence(claim: ClaimView): string {
  const label = claim.labeled === null ? "label unknown" : claim.labeled ? "labeled" : "no label";
  return claim.leased ? `leased · ${label}` : label;
}

/** The tickets one loop claims. */
export function ClaimsList({ claims, repoUrl }: { claims: ClaimView[]; repoUrl: string | null }) {
  const tf = useTimeFormat();
  if (claims.length === 0) return <Quiet>No claimed tickets.</Quiet>;
  return (
    <ul data-thumb-links className="divide-y">
      {claims.map((claim) => (
        <li key={`${claim.issue}-${claim.loop}`} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-mono text-xs">
              <IssueLink repoUrl={repoUrl} issue={claim.issue} />
            </span>
            <StatusChip status={claim.status} />
            <Tip content={claim.expiresAt ? tf.stamp(claim.expiresAt) : undefined}>
              <span className="text-xs text-muted-foreground">{expiry(claim, tf)}</span>
            </Tip>
            <span className="ml-auto text-xs text-muted-foreground">{evidence(claim)}</span>
          </div>
          {claim.title && <p className="truncate text-sm text-muted-foreground max-md:whitespace-normal">{claim.title}</p>}
        </li>
      ))}
    </ul>
  );
}

/* -------------------------------------------------------------- ownership */

/** The ownership table's columns, drawn before its rows have been read too. */
const OWNERSHIP_COLUMNS = ["Issue", "Owner", "Status", "Claims", "Working", "Title"] as const;

/**
 * Every claimed or in-flight ticket on the machine and the loop that owns it.
 * A contested ticket — two loops contending for it — is the row to look for.
 * `null` is the dashboard still on its first read: the heading and the
 * table's columns draw at once and only its rows wait, never an empty list.
 */
export function Ownership({
  ownership,
  repoUrls,
}: {
  ownership: Dashboard["ownership"] | null;
  repoUrls: Record<string, string | null>;
}) {
  const intro = (
    <div className="max-md:contents">
      <h2 className="text-sm font-medium max-md:sr-only">Ownership</h2>
      <PageProse
        className="text-sm text-muted-foreground"
        text="Claimed and in-flight tickets across every loop on this machine, and which loop owns each."
      />
    </div>
  );
  if (ownership === null) {
    return (
      <section className="space-y-3">
        {intro}
        <SkeletonTable columns={OWNERSHIP_COLUMNS} rows={4} />
      </section>
    );
  }
  const blind = Object.entries(ownership.sources)
    .filter(([, health]) => health !== "ok")
    .map(([source]) => source);
  // Every loop works one repo; any loop's link is the ticket's.
  const repoUrl = Object.values(repoUrls).find((url) => url !== null) ?? null;
  return (
    <section className="space-y-3">
      {intro}
      {blind.length > 0 && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>Unavailable: {blind.join(", ")}</AlertTitle>
          <AlertDescription>Claims that source would confirm show as unknown.</AlertDescription>
        </Alert>
      )}
      {ownership.issues.length === 0 ? (
        <Quiet>No claimed or in-flight tickets.</Quiet>
      ) : (
        <div data-page-box className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-20">Issue</TableHead>
                <TableHead>Owner</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Claims</TableHead>
                <TableHead>Working</TableHead>
                <TableHead className="w-full">Title</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ownership.issues.map((entry) => (
                <TableRow key={entry.issue} data-contested={entry.status === "contested" || undefined} className={cn(entry.status === "contested" && "bg-status-bad/[0.04]")}>
                  <TableCell className="font-mono text-xs">
                    <IssueLink repoUrl={repoUrl} issue={entry.issue} />
                  </TableCell>
                  <TableCell>{entry.owner ?? <span className="text-muted-foreground">none</span>}</TableCell>
                  <TableCell>
                    <StatusChip status={entry.status} />
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {entry.claims.map((claim) => `${claim.loop} (${claim.status})`).join(", ") || "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{entry.working.join(", ") || "—"}</TableCell>
                  <TableCell className="max-md:min-w-64 max-md:whitespace-normal md:max-w-0 md:truncate" title={entry.title ?? undefined}>
                    {entry.title ?? <span className="text-muted-foreground">title unknown</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

/** Reconciliation rows for loop records that resolve to no roster loop. */
export function unattributedRows(unattributed: Dashboard["unattributed"]): { kind: string; path: string; detail: string }[] {
  return unattributed.map((item) => ({
    kind: "unattributed",
    path: item.worktree,
    detail: item.owner ? `record owned by ${item.owner}` : item.stateProblem ? `record ${item.stateProblem}` : "owner unknown",
  }));
}

/* ---------------------------------------------------------------- journal */

/** The loop's own recent journal entries, newest first. */
export function JournalList({ journal, repoUrl }: { journal: JournalEntryView[] | null; repoUrl: string | null }) {
  const tf = useTimeFormat();
  if (journal === null) return <Quiet>Unknown: the journal could not be read.</Quiet>;
  if (journal.length === 0) return <Quiet>No entries signed by this loop.</Quiet>;
  return (
    <ul data-thumb-links className="divide-y">
      {journal.map((entry) => (
        <li key={entry.name} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-mono text-foreground">
              {entry.issue === null ? "no ticket" : <IssueLink repoUrl={repoUrl} issue={entry.issue} />}
            </span>
            <span>{entry.outcome ?? "no outcome recorded"}</span>
            {entry.at && (
              <Tip content={tf.stamp(entry.at)}>
                <span className="ml-auto tabular-nums">{tf.date(entry.at)}</span>
              </Tip>
            )}
          </div>
          <p className="truncate text-sm max-md:break-words max-md:whitespace-normal" title={entry.title ?? entry.name}>
            {entry.title ?? <span className="font-mono text-xs text-muted-foreground">{entry.name}</span>}
          </p>
        </li>
      ))}
    </ul>
  );
}

/* ----------------------------------------------------------------- tokens */

const inOut = (usage: TokenCounts): string =>
  `${compactTokens(usage.inputTotal)} in · ${compactTokens(usage.output)} out`;

/** The run's token usage and how full the model's context is. Null is unknown, never zero. */
export function TokenUsage({ usage }: { usage: UsageView | null }) {
  if (usage === null) return <Quiet>Unknown: no usage is attributed to this loop's run.</Quiet>;
  const { context } = usage;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-3 text-sm tabular-nums">
          <span>
            {compactTokens(context.tokens)}
            {context.window !== null && <span className="text-muted-foreground"> / {compactTokens(context.window)}</span>}
          </span>
          <span className="text-xs text-muted-foreground">
            {context.percent === null ? "window unknown" : `${context.percent}% of context`}
          </span>
        </div>
        {context.percent !== null && <Progress value={Math.min(100, context.percent)} className="h-1.5" />}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">Run</dt>
          <dd className="mt-0.5 truncate tabular-nums max-md:whitespace-normal">
            {usage.run === null ? (
              <span className="text-muted-foreground">unknown</span>
            ) : (
              `${inOut(usage.run.usage)} · ${usage.run.steps} steps`
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">Iteration</dt>
          <dd className="mt-0.5 truncate tabular-nums max-md:whitespace-normal">
            {inOut(usage.iteration.usage)} · {usage.iteration.turns} turns
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">Model</dt>
          <dd className="mt-0.5 truncate font-mono text-[13px] max-md:break-words max-md:whitespace-normal">
            {context.model ?? <span className="text-muted-foreground">unknown</span>}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">Session</dt>
          <dd className="mt-0.5 truncate font-mono text-[13px] max-md:break-words max-md:whitespace-normal" title={usage.session}>
            {usage.session}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/* --------------------------------------------------------- runner failure */

/**
 * The runner failure recorded for the run, when there is one. `none` is only a
 * readable record for a run that did not fail, so it and `unknown` render as a
 * quiet line, never as a clean bill of health.
 */
export function RunnerFailure({
  failure,
  repoUrl,
  compact = false,
}: {
  failure: RunnerFailureProjection;
  repoUrl: string | null;
  compact?: boolean;
}) {
  const tf = useTimeFormat();
  if (failure.state !== "failed" || failure.reason === null) {
    if (compact) return null;
    return (
      <Quiet>{failure.state === "none" ? "None recorded for this run." : "Unknown: no readable record for this run."}</Quiet>
    );
  }
  const reason = failure.reason;
  return (
    <Alert variant={failure.current ? "destructive" : "default"} className={cn("bg-transparent", compact && "px-3 py-2")}>
      <CircleAlert />
      <AlertTitle className="line-clamp-none">
        <span className="flex flex-wrap items-center gap-2">
          {failure.current ? "Runner failure" : "Earlier runner failure"}
          <Badge variant="outline" className="font-mono font-normal">
            {reason.kind}
          </Badge>
          <span className="font-mono text-xs font-normal text-muted-foreground">{reason.stage}</span>
          {reason.iteration !== null && (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">iteration {reason.iteration}</span>
          )}
          {reason.visibility === "post-hoc" && (
            <span className="text-xs font-normal text-muted-foreground">found after the run</span>
          )}
        </span>
      </AlertTitle>
      <AlertDescription className="space-y-2">
        <p className={cn(compact && "line-clamp-2")}>{reason.summary}</p>
        {!failure.current && <p className="text-xs text-muted-foreground">The loop carried on past it.</p>}
        {!compact && (
          <>
            {reason.evidence.length > 0 && (
              <pre className="overflow-x-auto rounded-md border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                {reason.evidence.join("\n")}
              </pre>
            )}
            <p data-thumb-links className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground max-md:items-center">
              {(reason.runner || reason.model) && (
                <span className="font-mono">{[reason.runner, reason.model].filter(Boolean).join(" · ")}</span>
              )}
              <span>exit {reason.exitCode}</span>
              {reason.issue !== null && (
                <span className="font-mono">
                  <IssueLink repoUrl={repoUrl} issue={reason.issue} />
                </span>
              )}
              <span className="tabular-nums">{tf.stamp(reason.at)}</span>
            </p>
            {reason.note && <p className="text-xs text-muted-foreground">{reason.note}</p>}
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
