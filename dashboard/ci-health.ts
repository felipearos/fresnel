/**
 * The dashboard's read of the ci-doctor's ci-health store.
 *
 * One JSON file off disk — `<git-common-dir>/ralph/ci-health.json`, the file
 * `ci-doctor/store.ts` owns — folded into `contracts.ts`'s vocabulary. No
 * subprocess, no `gh`, no network: ticket felipearos/ralph#160 asks for a
 * panel the operator can read while CI is down, so the store is the whole of
 * its source.
 *
 * It is a CACHE, and this module treats it as one. A missing, truncated,
 * half-written or wrong-version file folds to the empty view rather than
 * raising, because the next scan rebuilds it and an operator looking at a
 * project whose doctor has never run should see an empty panel, not an error.
 * `readStore` in `ci-doctor/store.ts` makes the same promise; this module
 * cannot call it (that module is no rule leaf, so house rule 3 keeps it out of `dashboard/`) and so
 * repeats it, one field at a time.
 *
 * The narrowing is deliberately paranoid for a second reason: `readStore`
 * itself returns `{ ...emptyStore(), ...value }`, so a store written by an
 * older doctor can reach the file with fields missing or of another shape, and
 * nothing upstream has validated it. Every unknown enum value DROPS its own
 * record and leaves the rest of the picture intact.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  CI_RETRY_PER_DAY_DEFAULT,
  type CiHealthRead,
  type CiWaitWindowView,
  type CiWaitsView,
} from "./contracts";
// The pure fold lives apart so the browser demo can import it without
// reaching node:fs; re-exported so every existing importer keeps this path.
import { count, DAY_MS, emptyCiHealthView, foldCiHealth, isObject, median, STORE_VERSION, text } from "./ci-health-fold";

export { emptyCiHealthView, foldCiHealth, STORE_VERSION, weigh } from "./ci-health-fold";

/**
 * Mirrors `STORE_RELATIVE_PATH` in `ci-doctor/store.ts`. Exported so
 * `dashboard/contract-parity.test.ts` can fence it: a store written somewhere
 * this never looks is a panel that is silently always empty.
 */
export const STORE_RELATIVE_PATH = join("ralph", "ci-health.json");

/** Mirrors `PROJECT_CONFIG_PATH` in `dashboard/adapter.ts`; declared here so this module imports nothing. */
const PROJECT_CONFIG_PATH = join(".ralph", "config.json");

/**
 * Mirrors the directory `ralph.sh` and `ci/merge-wait.ts` write wait results
 * into, and the filename they use: `pr-wait-<iteration key>-<round>.json`.
 * Fenced by `dashboard/contract-parity.test.ts`, because a pattern that stops
 * matching is a median that is silently always null.
 *
 * The `.jsonl` history `ralph.sh` also appends beside them holds the SAME
 * records and must never be read here — it would double every wait.
 */
export const WAIT_LOG_DIR = join(".ralph", "logs");
export const WAIT_RESULT = /^pr-wait-(.+)-(\d+)\.json$/;

/**
 * Outcomes that measured no CI time: the waiter could not read the PR, or
 * ended before CI could finish (a conflict, a required check that never came,
 * a build somebody cancelled).
 */
const UNMEASURED = new Set(["unreadable", "rounds-exhausted", "head-mismatch", "conflicting", "missing-check", "cancelled"]);

/* -------------------------------------------------------------- the path */

/**
 * The checkout's git common directory, by filesystem reads alone.
 *
 * Neither of the two existing answers fits. `ci-doctor/store.ts`'s
 * `storePathFromGit` shells out to `git rev-parse --git-common-dir`, and
 * nothing the adapter reaches may start a second process
 * (`dashboard/read-only.test.ts` pins that, and the pin reads this file's
 * source, so the words above avoid the names it looks for). `loop/project-id.ts`'s `projectIdFor` walks the same `.git` file but
 * answers a different question — the main checkout's NAME, for the project
 * registry — where this wants its common directory. The two agree for every
 * ordinary checkout and every linked worktree, which is every project the
 * dashboard sees; a repository whose main checkout keeps its admin directory
 * elsewhere (`core.worktree`, a submodule) resolves through the `gitdir:`
 * branch below.
 *
 * Null when `.git` could not be read at all. That is the one case the panel
 * reports as unknown rather than as empty.
 */
export function commonDirOf(root: string): string | null {
  const dotGit = join(resolve(root), ".git");
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return dotGit;
  let text: string;
  try {
    text = readFileSync(dotGit, "utf8");
  } catch {
    return null;
  }
  const gitdir = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
  if (gitdir === undefined || gitdir === "") return null;
  const admin = resolve(dirname(dotGit), gitdir);
  // A linked worktree's admin directory is `<main>/.git/worktrees/<name>`, and
  // the common directory is the `.git` two levels above it.
  return basename(dirname(admin)) === "worktrees" && basename(dirname(dirname(admin))) === ".git"
    ? dirname(dirname(admin))
    : admin;
}

/* ------------------------------------------------------- the wait times */

/** One wait result, reduced to what the medians need. */
interface Wait {
  /** The iteration the filename groups it under. */
  key: string;
  mode: "ci" | "merge";
  seconds: number;
  /** When the file was written — the only clock a `WaitResult` has. */
  at: number;
}

/**
 * Every wait result under one worktree's `.ralph/logs`.
 *
 * The window has to come from the file's mtime: a `WaitResult` carries
 * `elapsedSeconds` but no timestamp, and the leading stamp in the filename is
 * LOCAL time, which cannot be compared against a UTC `nowMs` without knowing
 * the supervisor's zone. mtime is the moment the wait ended, which is the
 * moment the window is about.
 *
 * An ABSENT `.ralph/logs` is no waits, not a failure: a worktree whose loop has
 * never opened a PR has no log directory, and that is the ordinary state of a
 * fresh checkout. Only a directory that exists and still could not be listed —
 * a permission, a dangling symlink — comes back null, so a caller can tell a
 * worktree where nobody waited apart from one where nobody looked.
 */
function waitsIn(worktree: string): Wait[] | null {
  let names: string[];
  try {
    names = readdirSync(join(worktree, WAIT_LOG_DIR));
  } catch (error) {
    const code = isObject(error) ? error.code : null;
    return code === "ENOENT" || code === "ENOTDIR" ? [] : null;
  }
  const out: Wait[] = [];
  for (const name of names) {
    const match = WAIT_RESULT.exec(name);
    if (match === null) continue;
    const path = join(worktree, WAIT_LOG_DIR, name);
    let raw: unknown;
    let at: number;
    try {
      at = statSync(path).mtimeMs;
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (!isObject(raw)) continue;
    const mode = raw.mode === "ci" || raw.mode === "merge" ? raw.mode : null;
    const seconds = count(raw.elapsedSeconds, -1);
    // Two different non-waits, from two different writers. `ralph.sh:1314,1327`
    // files `rounds-exhausted` and `unreadable` itself, with no mode and no
    // elapsed time at all — those fall out on the fields above. But
    // `ci/merge-wait.ts` files an `unreadable` of its own WITH a real elapsed
    // time, and that one has to be named: the script spent those seconds
    // failing to read `gh`, not waiting on a queue, and a median that counted
    // it would describe the loops' GitHub trouble as the queue's latency.
    // `pr-wait.ts` likewise files `conflicting`, `missing-check` and `cancelled`
    // with a real elapsed time, spent before CI could finish: no CI time was measured.
    if (mode === null || seconds < 0 || UNMEASURED.has(text(raw.outcome) ?? "")) continue;
    // The worktree is part of the key: two loops' supervisors can mint the
    // same `<ts>-<pid>-<iteration>` and those are different iterations.
    out.push({ key: `${worktree}\u0000${match[1]!}`, mode, seconds, at });
  }
  return out;
}

/** The medians over one window: summed per iteration and mode, then medianed. */
function waitWindow(waits: readonly Wait[], since: number): CiWaitWindowView {
  const totals = new Map<string, number>();
  for (const wait of waits) {
    if (wait.at < since) continue;
    const key = `${wait.mode}\u0000${wait.key}`;
    totals.set(key, (totals.get(key) ?? 0) + wait.seconds);
  }
  const minutes = (mode: "ci" | "merge"): number[] =>
    [...totals.entries()]
      .filter(([key]) => key.startsWith(`${mode}\u0000`))
      .map(([, seconds]) => seconds / 60);
  const ci = minutes("ci");
  const queue = minutes("merge");
  return {
    ciIterations: ci.length,
    ciMinutes: median(ci),
    queueIterations: queue.length,
    queueMinutes: median(queue),
  };
}

/**
 * Median CI and queue minutes per coder iteration, over 24 hours and 7 days,
 * across every worktree handed in. Filesystem reads only — no process, no API.
 */
export function readCiWaits(worktrees: readonly string[], nowMs: number = Date.now()): CiWaitsView {
  const waits: Wait[] = [];
  const unreadable: string[] = [];
  for (const worktree of worktrees) {
    const read = waitsIn(worktree);
    if (read === null) unreadable.push(worktree);
    else waits.push(...read);
  }
  return {
    day: waitWindow(waits, nowMs - DAY_MS),
    week: waitWindow(waits, nowMs - 7 * DAY_MS),
    unreadable: unreadable.sort(),
  };
}

/* ------------------------------------------------------------ the reads */

/**
 * `ciDoctor.retry.perDay` from the checkout's project config, else the
 * documented default. An unreadable or malformed config is the default: the
 * cap is shown as the scale the count is read against, and refusing to show
 * the panel over a config typo would be the wrong trade.
 */
function retryCap(root: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(root, PROJECT_CONFIG_PATH), "utf8"));
  } catch {
    return CI_RETRY_PER_DAY_DEFAULT;
  }
  if (!isObject(parsed) || !isObject(parsed.ciDoctor)) return CI_RETRY_PER_DAY_DEFAULT;
  const retry = parsed.ciDoctor.retry;
  if (!isObject(retry)) return CI_RETRY_PER_DAY_DEFAULT;
  // Clamped, because `loop/project-config.ts` REFUSES a raised value: the key may be
  // lowered but never raised past `RETRY_CEILINGS.perDay`. This module reads the
  // raw file rather than the validator, so without the clamp the panel would
  // show a cap the harness would not start with.
  return Math.min(count(retry.perDay, CI_RETRY_PER_DAY_DEFAULT), CI_RETRY_PER_DAY_DEFAULT);
}

/**
 * One read of the project's ci-health store, from the checkout at `root`.
 *
 * The temporary file the writer renames over the store (`ci-health.json.<pid>.tmp`)
 * is a different path and is never read, and the rename is atomic, so this
 * read needs no cooperation with `withStore`'s lock: it either sees the whole
 * previous store or the whole new one.
 */
export function readCiHealth(
  root: string,
  nowMs: number = Date.now(),
  worktrees: readonly string[] = [root],
): CiHealthRead {
  const readAt = new Date(nowMs).toISOString();
  const cap = retryCap(root);
  const common = commonDirOf(root);
  if (common === null) {
    return { readAt, view: null, problem: `could not read ${join(resolve(root), ".git")}` };
  }
  // After that guard, not before it: a `view: null` has nowhere to put the
  // waits, so reading them first would walk every worktree's log directory to
  // throw the answer away. They are read from EVERY worktree rather than just
  // `root` — one `.ralph/logs` per coder — and they survive a store this
  // cannot use, which is why `foldCiHealth` takes them separately.
  const waits = readCiWaits(worktrees, nowMs);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(common, STORE_RELATIVE_PATH), "utf8"));
  } catch {
    // Missing or unreadable: the doctor has not run here, or its cache is
    // gone. Either way the empty picture is the true one.
    return { readAt, view: { ...emptyCiHealthView(cap, nowMs), waits }, problem: null };
  }
  return { readAt, view: foldCiHealth(parsed, cap, nowMs, waits), problem: null };
}

/** What a pr-medic last read of one PR it put down. Mirrors the used part of `MedicWait` in `ci-doctor/store.ts`. */
export interface MedicWaitEntry {
  /** The head its comments were read at; empty while no read of them has succeeded. */
  head: string;
  /** The newest wait marker found then; null when there was none. */
  wait: { head: string; on: number } | null;
  /** The PR it waits for was read as closed. */
  closed: boolean;
}

/** One `medicWaits` entry, or null when malformed. */
function medicWait(value: unknown): MedicWaitEntry | null {
  if (!isObject(value) || typeof value.head !== "string") return null;
  const closed = value.closed === true;
  if (value.wait === null) return { head: value.head, wait: null, closed };
  // A wait this cannot read drops the entry: kept as null it would say the wait is over.
  if (!isObject(value.wait) || typeof value.wait.head !== "string") return null;
  const on = count(value.wait.on);
  return on === 0 ? null : { head: value.head, wait: { head: value.wait.head, on }, closed };
}

/**
 * The pr-medics' remembered waits, by PR number, from the same store. Whatever
 * cannot be read is absent, which the caller draws as a wait not known yet.
 */
export function readMedicWaits(root: string): Map<number, MedicWaitEntry> {
  const waits = new Map<number, MedicWaitEntry>();
  const common = commonDirOf(root);
  if (common === null) return waits;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(common, STORE_RELATIVE_PATH), "utf8"));
  } catch {
    return waits;
  }
  if (!isObject(parsed) || parsed.version !== STORE_VERSION || !isObject(parsed.medicWaits)) return waits;
  for (const [key, value] of Object.entries(parsed.medicWaits)) {
    const entry = /^[1-9]\d*$/.test(key) ? medicWait(value) : null;
    if (entry !== null) waits.set(Number(key), entry);
  }
  return waits;
}
