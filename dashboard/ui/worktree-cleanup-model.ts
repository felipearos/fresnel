/**
 * The Settings page's Clean up worktrees control (#696), the pure parts:
 * which registrations it offers to prune, what its confirm button says, and
 * how the server's answer is painted.
 *
 * The candidates are what the Reconciliation page lists as prunable: a
 * registration whose directory is gone. The server re-checks every path it is
 * sent and skips what is no longer stale, so the list here is an offer, not
 * the decision.
 */
import type { CleanUpWorktreesResult, ProjectSettingsView } from "../contracts";
import type { Notice } from "./agents-model";
import { pagePath } from "./project-model";

export interface CleanUpCandidate {
  path: string;
  branch: string | null;
}

/** The prunable registrations of a loaded view; none while it loads or when the worktrees could not be read. */
export function cleanUpCandidates(view: ProjectSettingsView | null): CleanUpCandidate[] {
  if (view === null || view.worktrees === null) return [];
  return view.worktrees
    .filter((worktree) => worktree.reconciliation === "prunable")
    .map((worktree) => ({ path: worktree.path, branch: worktree.branch }));
}

const CLEAN_UP_HASH = "#clean-up";

/** The Clean up panel of a project's Settings; with a path, the one that lists it, since each repository of the project has its own. */
export const cleanUpHref = (project: string, path?: string): string =>
  pagePath(project, `/settings/worktrees${CLEAN_UP_HASH}${path === undefined ? "" : `=${encodeURIComponent(path)}`}`);

/** What an address's hash asks for: null when it is no link to the panel, and a null path for any entry. */
export function cleanUpLink(hash: string): { path: string | null } | null {
  if (hash === CLEAN_UP_HASH) return { path: null };
  if (!hash.startsWith(`${CLEAN_UP_HASH}=`)) return null;
  try {
    return { path: decodeURIComponent(hash.slice(CLEAN_UP_HASH.length + 1)) };
  } catch {
    // Cut or typed by hand: still a link to the panel.
    return { path: null };
  }
}

/**
 * What a page opened by that link does now: "go" to the panel, "wait" for a
 * read that can still bring it, or "stay" where it is for good. Times are in ms.
 */
export function cleanUpArrival({
  candidates,
  readAt,
  arrivedAt,
  failed,
}: {
  candidates: number;
  /** When the data on the screen was read; null when there is none. */
  readAt: number | null;
  arrivedAt: number;
  /** Whether the last read failed. */
  failed: boolean;
}): "go" | "wait" | "stay" {
  if (candidates > 0) return "go";
  // A page that moved after a later retry would move under somebody reading the error.
  if (failed) return "stay";
  // An answer from before the arrival is a cached one: the page's own read is still out.
  return readAt === null || readAt < arrivedAt ? "wait" : "stay";
}

/**
 * The repository to look in next, or null when all were: the Reconciliation
 * page lists the entries of every repository of the project (#917) without
 * saying which, and Settings shows one at a time.
 */
export function nextToLookIn(repos: NonNullable<ProjectSettingsView["repos"]>, looked: ReadonlySet<string>): string | null {
  return repos.find(({ key, home }) => !home && !looked.has(key))?.key ?? null;
}

const registrations = (count: number): string => `${count} registration${count === 1 ? "" : "s"}`;

/** The armed, destructive button's label. */
export function cleanUpConfirmLabel(count: number): string {
  return `Prune ${registrations(count)}`;
}

/** Why the unarmed button is not offered: the command's own reason first, then an empty list. */
export function cleanUpWhy(commandWhy: string | null, candidates: number): string | null {
  if (commandWhy !== null) return commandWhy;
  return candidates === 0 ? "No stale registrations to clean up" : null;
}

export interface CleanUpOutcome {
  notice: Notice;
  pruned: CleanUpWorktreesResult["pruned"];
  skipped: CleanUpWorktreesResult["skipped"];
}

/**
 * The server's answer as a notice plus the two lists the panel draws under it.
 * `sent` is the paths the confirm click named. The server also lists every
 * orphaned registration, which was never offered here, and a sent path git no
 * longer lists is already out of the way; neither warns. Only a sent
 * registration that is still there does.
 */
export function cleanUpOutcome(result: CleanUpWorktreesResult, sent: readonly string[]): CleanUpOutcome {
  const { pruned, skipped } = result;
  if (result.outcome === "refused") {
    return { notice: { tone: "bad", title: "Clean-up refused, nothing was pruned", detail: result.why }, pruned, skipped };
  }
  const title =
    skipped.length === 0
      ? `Pruned ${registrations(pruned.length)}`
      : `Pruned ${registrations(pruned.length)}, skipped ${skipped.length}`;
  // A sent path that was skipped is not a failure, but it is a registration
  // still in the way, so it warns.
  const stillInTheWay = skipped.some((entry) => entry.registered && sent.includes(entry.path));
  return { notice: { tone: stillInTheWay ? "warn" : "good", title, detail: result.why }, pruned, skipped };
}
