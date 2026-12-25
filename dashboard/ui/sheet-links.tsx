/** The buttons at the foot of a record's sheet that open its ticket and its pull request, shared by the phone pages. */
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { issueHref, issueRef } from "./issue-link";
import { PanelLink } from "./panel-link";
import { pullHref, pullTab } from "./repositories";

/** The sheet's buttons; one that has nowhere to go is not drawn. */
export function ticketAndPull(issue: number | null, pr: number | null, repoUrl: string | null, repo?: string): ReactNode {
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
