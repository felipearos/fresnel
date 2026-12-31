/**
 * Which tickets the threads and workspaces open in other apps are about, pure.
 * The page draws them as marks on the Backlog's rows; they say nothing of who
 * may take a ticket, and no loop reads them.
 */
import type { HostSettingsView, TicketWorkRow } from "../contracts";
import { issueHref } from "./issue-link";
import { pullHref } from "./repositories";

/** The host's setting; a host on an older version answers without it, which is on. */
export const ticketAppsOn = (view: Partial<Pick<HostSettingsView, "ticketApps">>): boolean => view.ticketApps !== false;

/** `github.com/acme/shop/issues/7`: one spelling for an address, so two that name the same thing compare equal. */
const plain = (address: string): string => address.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();

/**
 * The work about one ticket, one row for each app, a working one before a
 * waiting one and then the latest: it names the ticket, or a pull request tied to it.
 */
export function workOn(
  work: readonly TicketWorkRow[],
  ticket: { number: number; pull: { pr: number; repo?: string } | null },
  repoUrl: string | null,
): TicketWorkRow[] {
  if (work.length === 0) return [];
  // The page's own tracker says where a ticket is; Linear's addresses go on with the title after it.
  const at = issueHref(repoUrl, ticket.number);
  const issue = at === null ? null : plain(at);
  const names = (address: string): boolean => issue !== null && (plain(address) === issue || plain(address).startsWith(`${issue}/`));
  const href = ticket.pull === null ? null : pullHref(repoUrl, ticket.pull.pr, ticket.pull.repo);
  const pull = href === null ? null : plain(href);
  const best = new Map<string, TicketWorkRow>();
  const about = work
    .filter((row) => row.issues.some(names) || (pull !== null && row.pulls.some((one) => plain(one) === pull)))
    .sort((a, b) => Number(b.state === "working") - Number(a.state === "working") || (b.at ?? "").localeCompare(a.at ?? ""));
  for (const row of about) if (!best.has(row.app.id)) best.set(row.app.id, row);
  return [...best.values()];
}
