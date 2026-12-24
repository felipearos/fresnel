/**
 * The project's cap on open pull requests, as the page says it (#928): the
 * gate's own count, off the backlog's read, and which agents it holds.
 */
import type { DashboardLoop, FrontierRead, PullCap } from "../contracts";

/** The count, or undefined for a project with no cap and one whose backlog is not read. */
export const capOf = (frontier: Pick<FrontierRead, "view"> | null | undefined): PullCap | undefined => frontier?.view?.cap;

/** Whether no new ticket is claimed. One that could not be counted holds too, as the gate's does. */
export const capHolds = (cap: PullCap | undefined): cap is PullCap => cap !== undefined && ("unread" in cap || cap.open >= cap.max);

/** `6 of 6 open`, or that nobody could count. */
export const capCount = (cap: PullCap): string => ("unread" in cap ? "open pull requests not counted" : `${cap.open} of ${cap.max} open`);

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * The count that goes with the cap now set, or undefined until there is one:
 * the backlog is read once a minute at most, so just after a change it still has the
 * count against the old one.
 */
export const countFor = (cap: number | null, count: PullCap | undefined): PullCap | undefined =>
  count !== undefined && ("unread" in count || count.max === cap) ? count : undefined;

/** What the count is made of, or why there is none. */
export const capParts = (cap: PullCap): string =>
  "unread" in cap ? cap.unread : [plural(cap.pulls, "pull request"), ...(cap.claims === 0 ? [] : [`${plural(cap.claims, "ticket")} being built with none yet`])].join(" and ");

/** What an agent is held by, when it would otherwise take a ticket: only a coder's new work counts against the cap. */
export function capHeld(entry: Pick<DashboardLoop, "role" | "stage" | "supervisor" | "claims">, cap: PullCap | undefined): string | null {
  const looking = entry.supervisor === "alive" && entry.stage === "gate" && !entry.claims.some((claim) => claim.status === "active");
  return looking && entry.role === "coder" && capHolds(cap) ? capCount(cap) : null;
}

/** The backlog's line while the cap holds the crew. */
export const capNote = (cap: PullCap | undefined): string | null =>
  !capHolds(cap)
    ? null
    : "unread" in cap
      ? `No new ticket is claimed while the open pull requests cannot be counted: ${cap.unread}`
      : `No new ticket is claimed: ${capCount(cap)} (${capParts(cap)}). One closing lets the next in.`;

/** A typed cap: a whole number of at least 1, null for none, or undefined while it is neither. */
export function typedCap(text: string): number | null | undefined {
  const typed = text.trim();
  if (typed === "") return null;
  return /^[1-9]\d{0,3}$/.test(typed) ? Number(typed) : undefined;
}
