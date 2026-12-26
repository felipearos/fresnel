/**
 * The Ownership page: every claimed or in-flight ticket on the machine and the
 * loop that owns it. A contested ticket, two loops contending for it, is the
 * one to look for. A table on a wide screen; `ownership-phone.tsx` draws the
 * same tickets below 768 px.
 */
import { CircleAlert } from "lucide-react";

import type { Ownership, OwnershipEntry } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePhone } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { IssueLink, Quiet } from "./label";
import { SkeletonTable } from "./loading";
import { OwnershipPhone, OwnershipSheet, OwnershipSkeleton } from "./ownership-phone";
import { PageProse } from "./page-frame";
import { StatusChip } from "./records";
import { useDetailSheet } from "./use-detail-sheet";

/** The ownership table's columns, drawn before its rows have been read too. */
const OWNERSHIP_COLUMNS = ["Issue", "Owner", "Status", "Claims", "Working", "Title"] as const;

function OwnershipTable({ issues, repoUrl }: { issues: readonly OwnershipEntry[]; repoUrl: string | null }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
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
          {issues.map((entry) => (
            <TableRow key={entry.issue} className={cn(entry.status === "contested" && "bg-status-bad/[0.04]")}>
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
              <TableCell className="max-w-0 truncate" title={entry.title ?? undefined}>
                {entry.title ?? <span className="text-muted-foreground">title unknown</span>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * `ownership` is null while the dashboard is on its first read: the heading
 * and the table's columns draw at once and only the rows wait, never an empty
 * list.
 */
export function OwnershipPage({
  project,
  ownership,
  repoUrls,
}: {
  project: string;
  ownership: Ownership | null;
  /** By loop, for every loop the project lists. */
  repoUrls: Record<string, string | null>;
}) {
  const phone = usePhone();
  const sheet = useDetailSheet("ownership");
  const blind = Object.entries(ownership?.sources ?? {})
    .filter(([, health]) => health !== "ok")
    .map(([source]) => source);
  // Every loop works one repo; any loop's link is the ticket's.
  const repoUrl = Object.values(repoUrls).find((url) => url !== null) ?? null;
  const list = () => {
    if (ownership === null) return phone ? <OwnershipSkeleton /> : <SkeletonTable columns={OWNERSHIP_COLUMNS} rows={4} />;
    if (phone) return <OwnershipPhone project={project} ownership={ownership} sheet={sheet} />;
    if (ownership.issues.length === 0) return <Quiet>No claimed or in-flight tickets.</Quiet>;
    return <OwnershipTable issues={ownership.issues} repoUrl={repoUrl} />;
  };
  return (
    <section className="space-y-3">
      <div className="max-md:contents">
        <h2 className="text-sm font-medium max-md:sr-only">Ownership</h2>
        <PageProse
          className="text-sm text-muted-foreground"
          text="Claimed and in-flight tickets across every loop on this machine, and which loop owns each."
        />
      </div>
      {!phone && blind.length > 0 && (
        <Alert className="bg-transparent">
          <CircleAlert className="text-status-warn" />
          <AlertTitle>Unavailable: {blind.join(", ")}</AlertTitle>
          <AlertDescription>Claims that source would confirm show as unknown.</AlertDescription>
        </Alert>
      )}
      {list()}
      {/* Beside both, so a phone turned on its side keeps the ticket it has open. */}
      <OwnershipSheet ownership={ownership} sheet={sheet} project={project} repoUrl={repoUrl} listed={new Set(Object.keys(repoUrls))} />
    </section>
  );
}
