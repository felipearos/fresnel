/**
 * The Ownership page's decisions on a phone: which group a ticket sits in, what
 * the counters and lines above the groups say, who has a ticket in a few words,
 * and which loops its sheet offers. `.tsx` has no
 * tests, so what the page shows is pinned in `ownership-model.test.ts`.
 */
import type { ClaimView, Ownership, OwnershipEntry, OwnershipStatus } from "../contracts";
import { issueRef } from "./issue-link";

export interface OwnershipGroup {
  status: OwnershipStatus;
  title: string;
  /** What the group's closed row says about the tickets in it. */
  summary: string;
  startsOpen: boolean;
  /** The ids that reopen a closed fold when a new one comes: only a clash is worth that. */
  needs?: string[];
  entries: OwnershipEntry[];
}

/** What needs the operator first: a clash, then a doubt, then what nobody holds. */
const GROUPS: readonly { status: OwnershipStatus; title: string }[] = [
  { status: "contested", title: "Contested" },
  { status: "unknown", title: "Unknown" },
  { status: "expired", title: "Expired" },
  { status: "active", title: "Active" },
];

const MEANINGS: Record<OwnershipStatus, string> = {
  contested: "More than one loop holds or works on this ticket. Open a loop to stop it.",
  unknown: "One loop has this ticket, but no active claim confirms it.",
  expired: "Every claim has run out. No loop owns this ticket.",
  active: "One loop holds a claim that is still running.",
};

/** Owners an active group names before it counts the rest. */
const NAMED_OWNERS = 3;

/** Loops the sheet pins as buttons. */
const PINNED_LOOPS = 2;

/** The contract allows an entry with no owner in any group, so a name is never assumed. */
const ownerName = (entry: OwnershipEntry): string => entry.owner ?? "owner unknown";

function summaryOf(status: OwnershipStatus, entries: readonly OwnershipEntry[]): string {
  if (status === "contested") return entries.map((entry) => issueRef(entry.issue)).join(", ");
  if (status === "expired") return "No owner";
  const owners = [...new Set(entries.map(ownerName))];
  if (status === "unknown" || owners.length <= NAMED_OWNERS) return owners.join(", ");
  return `${owners.slice(0, NAMED_OWNERS).join(", ")} +${owners.length - NAMED_OWNERS}`;
}

export function ownershipGroups(issues: readonly OwnershipEntry[]): OwnershipGroup[] {
  const filled = GROUPS.map((group) => ({
    ...group,
    entries: issues.filter((entry) => entry.status === group.status),
  })).filter((group) => group.entries.length > 0);
  return filled.map(({ status, title, entries }) => ({
    status,
    title,
    summary: summaryOf(status, entries),
    // Healthy tickets stay folded, unless that would leave a page of one closed row.
    startsOpen: status === "contested" || status === "unknown" || (status === "active" && filled.length === 1),
    ...(status === "contested" && { needs: entries.map((entry) => String(entry.issue)) }),
    entries,
  }));
}

/** The name a group's fold is remembered under: each project keeps its own. */
export const ownershipFoldMemory = (project: string, status: OwnershipStatus): string => `${project}-ownership-${status}`;

export interface OwnershipCounter {
  id: OwnershipStatus;
  count: number;
  label: string;
  tone?: "warn" | "bad";
}

const COUNTER_TONES: Partial<Record<OwnershipStatus, "warn" | "bad">> = { contested: "bad", unknown: "warn" };

/** The strip's counters, made from the groups so that a count cannot disagree with its fold. */
export function ownershipCounters(groups: readonly OwnershipGroup[]): OwnershipCounter[] {
  return groups.map(({ status, entries }) => {
    const tone = COUNTER_TONES[status];
    return { id: status, count: entries.length, label: status, ...(tone && { tone }) };
  });
}

/** What could not be read, or null when everything was. */
export function sourceLine({ github, leases }: Ownership["sources"]): string | null {
  const down = [...(github === "ok" ? [] : ["GitHub"]), ...(leases === "ok" ? [] : ["the claim records"])];
  return down.length === 0 ? null : `Could not read ${down.join(" or ")}. Some claims show as unknown.`;
}

/** Says that nothing clashes, or null: with a source down a clash may only be out of sight. */
export function noContestedLine({ issues, sources }: Ownership): string | null {
  if (issues.length === 0 || sourceLine(sources) !== null) return null;
  return issues.some((entry) => entry.status === "contested") ? null : "No contested tickets.";
}

/** What stands in for the groups when there is no ticket, or null when there is one. */
export function noTicketsLine({ issues, sources }: Ownership): string | null {
  if (issues.length > 0) return null;
  return sourceLine(sources) === null ? "No claimed or in-flight tickets." : "No tickets to show. This may be incomplete.";
}

/**
 * The loops that contend for the ticket, as `aggregate.ts` counts them: a claim
 * that has not lapsed (one nobody can date may still be live), or a running
 * loop whose work it is.
 */
export function contendingLoops(entry: OwnershipEntry): string[] {
  const claiming = new Set(entry.claims.filter((claim) => claim.status !== "expired").map((claim) => claim.loop));
  const working = new Set(entry.working);
  return [...new Set([...entry.loops.filter((loop) => claiming.has(loop) || working.has(loop)), ...entry.working])];
}

/** Every loop with something to do with the ticket, the contending ones first. */
export function involvedLoops(entry: OwnershipEntry): string[] {
  return [...new Set([...contendingLoops(entry), ...entry.loops])];
}

/** When the claim was last known to be taken, for ranking; undated ones come last. */
function claimRank(claim: ClaimView): number {
  const taken = Date.parse(claim.claimedAt ?? "");
  const at = Number.isNaN(taken) ? Date.parse(claim.expiresAt ?? "") : taken;
  return Number.isNaN(at) ? -Infinity : at;
}

/** Who has the ticket, in one line. */
export function holderPhrase(entry: OwnershipEntry): string {
  switch (entry.status) {
    case "contested": {
      const loops = contendingLoops(entry);
      if (loops.length > 2) return `${loops[0]}, ${loops[1]} and ${loops.length - 2} more`;
      return loops.join(" and ");
    }
    case "unknown": {
      // With no owner to match, any claim at all makes "no claim found" untrue.
      const claimed = entry.claims.some((claim) => entry.owner === null || claim.loop === entry.owner);
      return `${ownerName(entry)}, ${claimed ? "claim not confirmed" : "no claim found"}`;
    }
    case "expired": {
      let last: ClaimView | null = null;
      for (const claim of entry.claims) {
        if (last === null || claimRank(claim) > claimRank(last)) last = claim;
      }
      return last === null ? "no owner" : `no owner, last claimed by ${last.loop}`;
    }
    case "active": {
      const working = entry.owner !== null && entry.working.includes(entry.owner);
      return `${ownerName(entry)}, ${working ? "working on it" : "not working on it now"}`;
    }
  }
}

/**
 * The loops the ticket's sheet opens: two as buttons, the rest as links. A loop
 * the project does not list has no page to open, so it is in neither.
 */
export function sheetLoops(
  entry: OwnershipEntry,
  listed: ReadonlySet<string>,
): { pinned: string[]; linked: string[] } {
  const loops = involvedLoops(entry).filter((loop) => listed.has(loop));
  return { pinned: loops.slice(0, PINNED_LOOPS), linked: loops.slice(PINNED_LOOPS) };
}

export function statusMeaning(status: OwnershipStatus): string {
  return MEANINGS[status];
}

export interface ClaimTimes {
  taken: string;
  endLabel: "Expires" | "Expired";
  end: string;
}

/** The claim's two dates as `stamp` writes them, "unknown" for one that cannot be told. */
export function claimTimes(claim: ClaimView, stamp: (iso: string) => string): ClaimTimes {
  const written = (iso: string | null): string =>
    iso === null || Number.isNaN(Date.parse(iso)) ? "unknown" : stamp(iso);
  return {
    taken: written(claim.claimedAt),
    endLabel: claim.status === "expired" ? "Expired" : "Expires",
    // An unknown claim's expiry confirms nothing, so it is not shown as if it did.
    end: claim.status === "unknown" ? "unknown" : written(claim.expiresAt),
  };
}

/**
 * The ticket a key names, whichever group it is in now, or null when it is
 * gone. Undefined when it is not there but a source could not be read: its
 * claim may only be out of sight, so nobody can say that it was let go.
 */
export function findTicket({ issues, sources }: Ownership, key: string): OwnershipEntry | null | undefined {
  const found = issues.find((entry) => String(entry.issue) === key);
  if (found !== undefined) return found;
  return sources.leases === "ok" && sources.github === "ok" ? null : undefined;
}
