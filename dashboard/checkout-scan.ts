/**
 * The git checkouts on this host that the Add project dialog offers under
 * "Found on this machine", so adding a local project is usually a click
 * rather than a typed absolute path.
 *
 * Bounded on purpose: it walks the home folder a few levels down (and the
 * folders registered projects already sit in), skips hidden folders and
 * dependency trees, stops descending at a checkout, and gives up after a fixed
 * number of folders. A slow or huge home answers fewer checkouts, never a
 * hung dialog. It reads asynchronously, so the server's other requests and
 * streams go on while it walks. Only a main checkout counts (`.git` is a directory): a linked
 * worktree's `.git` is a file, and adding one registers its main checkout
 * anyway, which the scan already lists.
 */
import { readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** How far below a root the scan looks: `~/Projects/Personal/widget` is depth 3. */
export const SCAN_DEPTH = 3;
/** The most folders one scan reads before it stops, whatever it has found. */
export const SCAN_FOLDER_BUDGET = 4_000;
/** The most checkouts one scan answers. */
export const SCAN_MAX_CHECKOUTS = 200;

/** Folders that hold dependencies or build output, never a checkout worth offering. */
const SKIPPED = new Set(["node_modules", "vendor", "target", "dist", "build", "Library", "snap"]);

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Every main checkout under `roots`, at most `depth` folders down from each,
 * sorted by path. Unreadable folders are skipped silently: the scan is a
 * suggestion list, and the typed path and Browse stay beside it.
 */
export async function scanCheckouts(
  roots: readonly string[],
  { depth = SCAN_DEPTH, budget = SCAN_FOLDER_BUDGET, max = SCAN_MAX_CHECKOUTS } = {},
): Promise<string[]> {
  const found = new Set<string>();
  // The shallowest level each folder was reached at: a root reached before
  // from deeper down (`~/Projects` under `~`) is walked again from level 0,
  // so its own three levels are looked at.
  const reached = new Map<string, number>();
  let left = budget;
  const walk = async (folder: string, level: number): Promise<void> => {
    if (left <= 0 || found.size >= max) return;
    const before = reached.get(folder);
    if (before !== undefined && before <= level) return;
    reached.set(folder, level);
    if (before === undefined) left -= 1;
    if (await isDirectory(join(folder, ".git"))) {
      found.add(folder);
      return;
    }
    if (level >= depth) return;
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue;
      // One folder at a time: the budget and the order stay what a sync walk gives.
      await walk(join(folder, entry.name), level + 1);
    }
  };
  for (const root of roots) await walk(resolve(root), 0);
  return [...found].sort((a, b) => a.localeCompare(b));
}

/**
 * Where a GitHub clone goes by default: the folder most registered projects
 * sit in, so a new clone lands beside them; the home folder when none is
 * registered, or when no folder holds more than one. A tie goes to the
 * folder named first.
 */
export function defaultCloneParent(projectPaths: readonly string[], home: string): string {
  const counts = new Map<string, number>();
  for (const path of projectPaths) {
    const parent = dirname(resolve(path));
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  let best: string | null = null;
  let most = 0;
  for (const [parent, count] of counts) {
    if (count > most) {
      best = parent;
      most = count;
    }
  }
  if (best === null) return resolve(home);
  // One project alone says little about where the operator keeps repos,
  // unless it is the only one there is.
  return most > 1 || counts.size === 1 ? best : resolve(home);
}

/** `~` and `~/…` against `home`; any other path is returned as given. */
export function expandHome(path: string, home: string): string {
  if (path === "~") return resolve(home);
  if (path.startsWith("~/")) return join(resolve(home), path.slice(2));
  return path;
}
