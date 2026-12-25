/**
 * The Reconciliation page's decisions on a phone: the leftovers in groups, what
 * a row says of each and what to do about it. `.tsx` has no tests, so what the
 * page shows is pinned in `reconciliation-model.test.ts`.
 */
import type { DashboardOverview, LoopStatus, UnattributedWorktree } from "../contracts";

export type ReconciliationView = Pick<DashboardOverview, "reconciliation" | "unattributed">;

export type LeftoverKind = "orphaned" | "prunable" | "unattributed";

interface LeftoverPath {
  /** What an open entry is remembered by; the same path may be in two kinds. */
  key: string;
  /** The whole path, as it was read. */
  path: string;
  /** The folder's own name. */
  name: string;
  /** The folder it is in, or null for a bare name and for the root. */
  parent: string | null;
}

export type Leftover = LeftoverPath &
  ({ kind: "orphaned" | "prunable" } | { kind: "unattributed"; reason: string; loopStatus: LoopStatus });

export interface LeftoverGroup {
  kind: LeftoverKind;
  line: string;
  entries: Leftover[];
}

const GROUP_LINE: Record<LeftoverKind, string> = {
  orphaned: "Folder gone, Git keeps the entry.",
  prunable: "Folder gone, safe to clean up.",
  unattributed: "A record no roster loop owns.",
};

const WHAT_TO_DO: Record<LeftoverKind, string> = {
  orphaned:
    "Git does not offer to remove it: it may be locked, or on a drive that is not mounted. Check it on the host.",
  prunable:
    "Clean up in Settings removes only Git's entry. If the folder is on a drive that is not mounted, lock the worktree first to keep it.",
  unattributed:
    "A copied or moved record, or a loop that left the roster. Check the folder on the host before you delete anything.",
};

/** A path's last part and the folder it is in. Slashes at the end say nothing about either. */
export function splitPath(path: string): { name: string; parent: string | null } {
  const trimmed = path.replace(/\/+$/, "");
  // Only slashes: the root is its own name, since a row must have one.
  if (trimmed === "") return { name: path === "" ? "" : "/", parent: null };
  const slash = trimmed.lastIndexOf("/");
  if (slash === -1) return { name: trimmed, parent: null };
  return { name: trimmed.slice(slash + 1), parent: trimmed.slice(0, slash).replace(/\/+$/, "") || "/" };
}

/** Why no roster loop owns the record. The desktop table says it in the same words. */
export function unattributedReason(item: Pick<UnattributedWorktree, "owner" | "stateProblem">): string {
  if (item.owner) return `record owned by ${item.owner}`;
  return item.stateProblem ? `record ${item.stateProblem}` : "owner unknown";
}

function leftoverPath(kind: LeftoverKind, path: string): LeftoverPath {
  return { key: `${kind}:${path}`, path, ...splitPath(path) };
}

/** The groups that have an entry, always in the same order, each in the order read. */
export function leftoverGroups({ reconciliation, unattributed }: ReconciliationView): LeftoverGroup[] {
  const gone = (kind: "orphaned" | "prunable"): LeftoverGroup => ({
    kind,
    line: GROUP_LINE[kind],
    entries: reconciliation[kind].map((path) => ({ kind, ...leftoverPath(kind, path) })),
  });
  const unowned: LeftoverGroup = {
    kind: "unattributed",
    line: GROUP_LINE.unattributed,
    entries: unattributed.map((item) => ({
      kind: "unattributed",
      ...leftoverPath("unattributed", item.worktree),
      reason: unattributedReason(item),
      loopStatus: item.loopStatus,
    })),
  };
  return [gone("orphaned"), gone("prunable"), unowned].filter((group) => group.entries.length > 0);
}

/** Line two of a row: where the folder was, or why no loop owns the record. */
export function rowFact(entry: Leftover): string | null {
  return entry.kind === "unattributed" ? entry.reason : entry.parent;
}

export function countLine(count: number): string {
  return count === 1 ? "1 leftover, not a roster loop" : `${count} leftovers, none is a roster loop`;
}

/** How many entries Clean up in Settings can remove; none while the first read is out. */
export function prunableCount(groups: readonly LeftoverGroup[] | null): number {
  return groups?.find((group) => group.kind === "prunable")?.entries.length ?? 0;
}

export function whatToDo(kind: LeftoverKind): string {
  return WHAT_TO_DO[kind];
}

/** The entry a key names, or null when it is gone from the view. */
export function findLeftover(view: ReconciliationView, key: string): Leftover | null {
  return (
    leftoverGroups(view)
      .flatMap((group) => group.entries)
      .find((entry) => entry.key === key) ?? null
  );
}
