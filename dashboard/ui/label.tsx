/**
 * The small shared pieces of text the panels draw: a label's words (URLs as
 * links, file paths as a short chip that leads with the file name), an issue
 * number as a link to the tracker, and the quiet prose that stands in for an
 * absence. And `CutText`, a text that a phone cuts short and a tap opens.
 *
 * The links and the quiet prose live here because three panels had grown their
 * own identical copy, and a panel's "no entries" line and its issue links are
 * the two things every panel needs to read the same way.
 */
import { useState } from "react";

import { cn } from "@/lib/utils";
import { issueHref, issueRef } from "./issue-link";
import { PanelLink } from "./panel-link";
import { pullHref, pullTab } from "./repositories";

import { segments, type PathPiece } from "./activity-model";

/**
 * A path shown as `…/dir/name.ext`, with the whole of it on hover. The
 * directories give way first: `compact` drops them, and a narrow row elides
 * them, so the file name is the last thing to go.
 */
export function FilePath({ path, compact = false }: { path: PathPiece; compact?: boolean }) {
  return (
    <span
      className="inline-flex max-w-full min-w-0 items-baseline rounded-sm bg-muted/60 px-1 align-baseline font-mono text-[11px]"
      title={path.full}
    >
      {path.dir && !compact && <span className="min-w-0 truncate text-muted-foreground">{path.dir}</span>}
      <span className={cn("shrink-0 font-medium text-foreground", compact && "max-w-[22ch] truncate")}>{path.name}</span>
    </span>
  );
}

/** The label's text, with its URLs and file paths given their own shape. */
export function LabelText({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <>
      {segments(text).map((piece, index) => {
        if (piece.kind === "link") {
          return (
            <a
              key={index}
              href={piece.href}
              target="_blank"
              rel="noreferrer"
              className="text-status-info underline underline-offset-2 hover:text-foreground"
              onClick={(event) => event.stopPropagation()}
            >
              {piece.text}
            </a>
          );
        }
        if (piece.kind === "path") return <FilePath key={index} path={piece.path} compact={compact} />;
        return <span key={index}>{piece.text}</span>;
      })}
    </>
  );
}

/**
 * Text cut short on a phone, where nothing hovers to show a `title`: a tap
 * opens it, another closes it. `cut` is a `max-md:line-clamp-N`, so wider
 * screens draw what `className` says and a click there changes nothing.
 */
export function CutText({
  cut,
  title,
  className,
  children,
  ...rest
}: {
  cut: `max-md:line-clamp-${number}`;
  /** A hook for the phone suite, which measures the titles of a row. */
  "data-row-title"?: string;
  title?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span {...rest} className={cn(className, !open && cut)} title={title} onClick={() => setOpen((was) => !was)}>
      {children}
    </span>
  );
}

/** Secondary prose: an absence, an unknown, or a "nothing here yet". */
export const Quiet = ({ children }: { children: React.ReactNode }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);

/** A ticket number as the project's tracker spells and links it (`issue-link.ts`). */
export function IssueLink({ repoUrl, issue }: { repoUrl: string | null; issue: number }) {
  const href = issueHref(repoUrl, issue);
  if (href === null) return <>{issueRef(issue)}</>;
  return (
    <PanelLink href={href} tab={{ kind: "ticket", number: issue }} className="underline-offset-4 hover:underline">
      {issueRef(issue)}
    </PanelLink>
  );
}

/** A pull request number, linked the same way. Beside `IssueLink` so the two cannot drift apart. */
export function PullLink({ repoUrl, pr, repo }: { repoUrl: string | null; pr: number; /** Its repository's key; absent for the home one. */ repo?: string }) {
  const href = pullHref(repoUrl, pr, repo);
  if (href === null) return <>PR #{pr}</>;
  return (
    <PanelLink href={href} tab={pullTab(pr, repo)} className="underline-offset-4 hover:underline">
      PR #{pr}
    </PanelLink>
  );
}

/**
 * The repository a ticket or a pull request is in, where a project has several
 * (`ticketRepo`, `pullRepo` say which, and null draws nothing).
 */
export function RepoChip({ repo }: { repo: string | null }) {
  if (repo === null) return null;
  return (
    <span
      data-repo-chip={repo}
      title={`In the ${repo} repository`}
      className="inline-block max-w-28 shrink-0 truncate rounded border border-border bg-muted/40 px-1 align-baseline font-mono text-[10px] leading-4 text-muted-foreground"
    >
      {repo}
    </span>
  );
}
