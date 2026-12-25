/**
 * The Labels page: every label the project's loops claim, park, finish and
 * triage with, which loops need each, and whether the repository has it — then
 * the repository's labels no loop needs.
 *
 * Read-only. A missing label is shown with the command that creates it, the
 * same remedy `preflight`'s `loop-labels` check gives; nothing here creates
 * one. Every decision is in `labels-model.ts`; this file only draws, and
 * `labels-phone.tsx` draws the same labels below 768 px.
 */
import { RotateCw } from "lucide-react";

import type { ProjectLabelView } from "../contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { usePhone } from "@/hooks/use-mobile";
import { isRemote } from "./api";
import { Quiet } from "./label";
import { SkeletonRows } from "./loading";
import { PageProse } from "./page-frame";
import { LOCAL_ONLY } from "./remote-model";
import { createCommand, labelHref, labelsPage } from "./labels-model";
import { CommandsSheet, LabelSheet, LabelsOnPhone, LabelsUnread, Presence, Swatch } from "./labels-phone";
import { useDetailSheet } from "./use-detail-sheet";
import { useLabels } from "./use-reads";
import { Tip } from "./tip";

function Row({ label, repo }: { label: ProjectLabelView; repo: string | null }) {
  const href = labelHref(repo, label.name);
  return (
    <li className="space-y-1 py-2.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Presence onRepo={label.onRepo} />
        <Swatch color={label.color} />
        {href === null || label.onRepo === false ? (
          <span className="font-mono text-sm">{label.name}</span>
        ) : (
          <a href={href} target="_blank" rel="noreferrer" className="font-mono text-sm underline-offset-4 hover:underline">
            {label.name}
          </a>
        )}
        <span className="ml-auto flex flex-wrap gap-1">
          {label.usedBy.map((user) => (
            <Tip key={user.loop} content={user.role}>
              <Badge variant="outline" className="font-mono text-[11px]">
                {user.loop}
              </Badge>
            </Tip>
          ))}
        </span>
      </div>
      {label.description !== null && <p className="pl-11 text-xs text-muted-foreground">{label.description}</p>}
      {label.onRepo === false && (
        <p className="pl-11 text-xs text-status-bad">
          Missing — the preflight refuses these loops a start. <code className="font-mono">{createCommand(repo, label.name)}</code>
        </p>
      )}
    </li>
  );
}

export function LabelsPage() {
  // The remote dashboard does not relay this read: it runs a `bun` per loop.
  if (isRemote()) return <Quiet>{LOCAL_ONLY}</Quiet>;
  return <LabelsList />;
}

/**
 * `GET /api/labels` through the shared Query layer: on mount, a minute after
 * each read settles (`labelsRead` in `reads.ts`), and on Refresh. Not every
 * five seconds like the agents feed: each read is a `bun` per loop and a
 * GitHub call, and labels change when an operator changes them. Refresh is
 * disabled while a read is in flight; the store never stacks a second on one.
 * An error after a good read keeps the labels on screen.
 */
function LabelsList() {
  const { read, refresh, busy } = useLabels();
  const phone = usePhone();
  const sheet = useDetailSheet("labels");
  const commands = useDetailSheet("label-commands");
  const loading = read.state === "loading";
  const view = loading ? null : read.data;
  // Not loading and no data can only be a first read that failed.
  if (!loading && view === null) {
    const why = read.state === "error" ? read.message : "no answer";
    const sentence = <Quiet>The labels could not be read ({why}). They are read on the machine running the loops.</Quiet>;
    return phone ? (
      <LabelsUnread busy={busy} onRetry={refresh}>
        {sentence}
      </LabelsUnread>
    ) : (
      sentence
    );
  }
  // A minute between polls is long to look at stale labels without knowing.
  const stale = read.state === "error" ? read.message : null;
  // `null` only while the first read is out: the intro, Refresh and the card
  // frame draw at once, and placeholders hold the rows and the count.
  const page = view === null ? null : labelsPage(view);
  const repo = view?.repo ?? "the repository";
  // Mounted on a phone too: the header's help button shows its text.
  const prose = (
    <PageProse
      className="text-sm text-muted-foreground"
      text={`The labels this project's loops need — each loop's preflight, and the frontier labels every coder reads — checked against ${repo}.`}
    >
      The labels this project's loops need — each loop's preflight, and the frontier labels every coder reads —
      checked against{" "}
      <span className="font-mono">{repo}</span>.
    </PageProse>
  );
  const staleLine = stale !== null && (
    <p className="text-xs text-status-warn">The last refresh failed ({stale}); these are the labels from the read before it.</p>
  );
  const wide = () => (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        {prose}
        <Button size="sm" variant="outline" className="ml-auto" disabled={busy || loading} onClick={refresh}>
          <RotateCw className="size-3.5" />
          Refresh
        </Button>
      </div>
      {staleLine}
      {view?.problems.map((problem) => (
        <p key={problem} className="text-xs text-status-warn">
          {problem}
        </p>
      ))}
      <Card className="gap-4 py-5 shadow-none">
        <CardHeader className="px-5">
          <CardTitle className="text-sm">
            Needed by the loops
            {page === null ? (
              <Skeleton className="ml-2 inline-block h-5 w-6 align-middle" />
            ) : (
              <Badge variant="secondary" className="ml-2 tabular-nums">
                {page.needed.length}
              </Badge>
            )}
            {page !== null && page.missing > 0 && (
              <Badge variant="outline" className="ml-2 text-status-bad tabular-nums">
                {page.missing} missing
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="px-5">
          {page === null || view === null ? (
            <SkeletonRows count={6} />
          ) : page.needed.length === 0 ? (
            <Quiet>No loop's labels could be read.</Quiet>
          ) : (
            <ul className="divide-y">
              {page.needed.map((label) => (
                <Row key={label.name} label={label} repo={view.repo} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {page !== null && view !== null && page.other.length > 0 && (
        <Card className="gap-4 py-5 shadow-none">
          <CardHeader className="px-5">
            <CardTitle className="text-sm">
              Other labels on the repository, needed by no loop
              <Badge variant="secondary" className="ml-2 tabular-nums">
                {page.other.length}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-5">
            <ul className="divide-y">
              {page.other.map((label) => (
                <Row key={label.name} label={label} repo={view.repo} />
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
  return (
    <>
      {phone ? (
        <>
          {prose}
          <LabelsOnPhone view={view} stale={stale} refreshOff={busy || loading} onRefresh={refresh} sheet={sheet} commands={commands} />
        </>
      ) : (
        wide()
      )}
      {/* Beside both, so a phone turned on its side keeps the label it has open. */}
      <LabelSheet view={view} sheet={sheet} />
      <CommandsSheet view={view} sheet={commands} />
    </>
  );
}
