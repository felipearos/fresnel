/**
 * The project's cap on open pull requests (`maxOpenPullRequests` in the
 * project file, #921). Where a person merges, a loop would otherwise take
 * ticket after ticket with nobody reading what it opened.
 *
 * Counted: every open pull request a loop of the project opened, in every one
 * of its repositories, and every live claim that has none yet. Not counted:
 * drafts, which are a loop's own "not ready", and what people opened. At the
 * cap no new ticket is claimed. Everything else goes on: work begun, hand-offs,
 * specs to close, the other roles.
 *
 * `frontier/next-tasks.ts` asks for the dry run, and again under the claim
 * lock, which is what keeps two loops from both taking the last place. A
 * repository that cannot be read holds the claim: a cap that opened on a
 * failed read would not be one. A project without a cap asks GitHub nothing.
 */
import { leaseStatus, type ClaimLease, type LeaseClock } from "../claims/claim-lease";
import { isRateLimited } from "./github-rate-limit";

/** An open pull request, and the project's tickets it carries. */
export interface CapPull {
  isDraft: boolean;
  body: string | null;
  tickets: number[];
}

export interface CapCount {
  max: number;
  /** What counts: `pulls` and `claims` together. */
  open: number;
  pulls: number;
  /** Live claims that have no pull request yet. */
  claims: number;
}

export const isFull = (cap: CapCount): boolean => cap.open >= cap.max;

/** A ticket as the claims are read from it. */
export interface CapTicket {
  labels: ReadonlySet<string>;
  /** A spec is claimed to be closed, never built. */
  spec: boolean;
}

/**
 * The tickets a building loop holds now. The census says so by its labels, and
 * a lease taken since it was read by itself: under the claim lock that is a
 * sibling's claim of a moment ago. A label whose lease has expired is a dead
 * loop's, which any loop may take over, so counting it could hold a project at
 * its cap for ever.
 */
export function claimedTickets(options: {
  tickets: ReadonlyMap<number, CapTicket>;
  leases: Readonly<Record<string, ClaimLease>>;
  /** The claim labels of the loops whose work ends in a pull request. */
  labels: readonly string[];
  /** When the census was begun. */
  censusMs: number;
  clock: LeaseClock;
}): number[] {
  const { tickets, leases, labels, censusMs, clock } = options;
  const held = new Set<number>();
  for (const [number, ticket] of tickets) {
    const label = labels.find((name) => ticket.labels.has(name));
    if (label === undefined || ticket.spec) continue;
    const lease = leases[String(number)];
    if (lease === undefined || lease.claim !== label || leaseStatus(lease, clock) !== "expired") held.add(number);
  }
  for (const lease of Object.values(leases)) {
    if (Date.parse(lease.claimedAt) < censusMs || !labels.includes(lease.claim)) continue;
    if (tickets.get(lease.issue)?.spec !== true && leaseStatus(lease, clock) !== "expired") held.add(lease.issue);
  }
  return [...held];
}

/** `stamp` is the mark a loop leaves in its pull request's body (`provenance`). */
export function countOpen(max: number, pulls: readonly CapPull[], held: readonly number[], stamp: RegExp): CapCount {
  const ready = pulls.filter((pull) => !pull.isDraft);
  const opened = ready.filter((pull) => stamp.test(pull.body ?? "")).length;
  // A draft does not stand for its claim: the loop is still on it, and it would count for nothing.
  const carried = new Set(ready.flatMap((pull) => pull.tickets));
  const claims = held.filter((number) => !carried.has(number)).length;
  return { max, open: opened + claims, pulls: opened, claims };
}

const UNREAD = /^the open pull requests of \S+ could not be read/;
/** Whether a frontier run failed because the cap could not be counted: GitHub's fault, whatever the tracker is. */
export const isCapUnread = (reason: string | null): boolean => reason !== null && UNREAD.test(reason);

/** Every repository's open pull requests, or a throw that names the one that could not be read. */
export async function readCapPulls(slugs: readonly string[], read: (slug: string) => Promise<CapPull[]>): Promise<CapPull[]> {
  const all = await Promise.all(
    slugs.map(async (slug) => {
      try {
        return await read(slug);
      } catch (error) {
        // A throttle keeps its own type: it is waited out with its own backoff.
        if (isRateLimited(error)) throw error;
        throw new Error(`the open pull requests of ${slug} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  return all.flat();
}

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `6 of 6 open (5 pull requests, 1 claim without one)`. */
export const capText = (cap: CapCount): string =>
  `${cap.open} of ${cap.max} open (${plural(cap.pulls, "pull request")}${cap.claims === 0 ? "" : `, ${plural(cap.claims, "claim")} without one`})`;

/** A pick's `cap` field, which another process printed, or null when it is not one. */
export function parseCap(field: unknown): CapCount | null {
  if (typeof field !== "object" || field === null) return null;
  const cap = field as CapCount;
  return [cap.max, cap.open, cap.pulls, cap.claims].every((n) => Number.isInteger(n) && n >= 0) ? cap : null;
}
