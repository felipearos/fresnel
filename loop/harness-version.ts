#!/usr/bin/env bun
/**
 * Whether the harness the loops run is missing merged changes (#941).
 *
 * The harness is a shared checkout that updates when a loop starts
 * (`loop/harness-update.ts`) or somebody pulls it. This CLI is the one reading
 * of how far behind it is, and the dashboard shells out to it.
 *
 *   harness-version.ts --json [--no-fetch] [--worktree <dir>]... --start <path of start.sh>
 *   harness-version.ts --home <dir> --json
 *   harness-version.ts told --checkout <path> --commit <sha>
 *
 * Only the checkouts that running loops were started from are read; a loop
 * counts when it runs in one of the given worktrees. A reading always prints
 * and exits 0: what could not be read is `unknown`, never `current`.
 * `--no-fetch` compares with the origin/main of the last fetch, for a caller
 * that follows an update and has just made one.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { currentLeaseOf, readLeaseStore } from "../claims/claim-lease";
import { sharedStateDir } from "../projects/project-file";
import { changeLocked, hostStatePath } from "./locked-file";
import { STATE_RELATIVE_PATH, listSupervisors, parseLoopState, type LoopState, type SupervisorProcess } from "./loop-state";
import { processStartedAtMs } from "./process-start";
import { CANNOT_RELOAD, askedPath, readAsked, reloadStanding } from "./reload-state";

export interface HarnessLoop {
  /** The `--worktree` value exactly as given. */
  worktree: string;
  /** Whether it runs an older harness than its checkout now holds. */
  harness: "current" | "old" | "unknown";
  /**
   * Whether an old one has been asked to reload (`loop/harness-reload.ts`);
   * only on one that is old. `paused` was asked and waits for an operator's
   * hold or question; `cannot` has a script with no reload, and `failed` was
   * asked and did not reload: `why` says what is in the way and what to do.
   */
  reload?: {
    state: "not-asked" | "asked" | "paused" | "cannot" | "failed";
    why: string | null;
    /** The ticket an asked one works on before it reloads; null between two iterations, and when it is not known. */
    ticket: number | null;
  };
  /** It was asked in the last update of its checkout, whether or not it has reloaded since. */
  asked?: true;
}

export interface HarnessCheckout {
  /** The real path. */
  path: string;
  state: "current" | "behind" | "unknown";
  /** Why it is unknown, in our own words, never raw git output; null otherwise. */
  reason: string | null;
  /** What is missing; only when behind. */
  missing: {
    count: number;
    /** ISO. */
    oldestAt: string;
    oldestCommit: string;
    /** Newest first, at most {@link MAX_SUBJECTS}. */
    subjects: string[];
    /** How many more there are. */
    more: number;
  } | null;
  /** How to update, or why a pull cannot; only when behind. */
  update: { command: string } | { why: string } | null;
  /** The operator is owed a notification about this. */
  owed: boolean;
  /**
   * When `owed`: the given worktrees that belong to the harness's own
   * repository, so that its news can go out through its own project. Else empty.
   */
  own: string[];
  loops: HarnessLoop[];
}

export interface HarnessReading {
  version: 1;
  loops: "found" | "none" | "unreadable" | "not-asked";
  checkouts: HarnessCheckout[];
}

/** What a reading asks of the world, so that a test can stand in for it. */
export interface World {
  env: NodeJS.ProcessEnv;
  proc: string;
  now: () => number;
  /** For the whole reading, however many checkouts it has. */
  limitMs: number;
  /** Compare with the origin/main of the last fetch, and make none. */
  noFetch?: boolean;
}

export const LIMIT_MS = 90_000;
export const MAX_SUBJECTS = 20;
const OWED_AFTER_MS = 24 * 60 * 60_000;
const DEFAULT_FETCH_SECONDS = 30;

export const systemWorld = (): World => ({ env: process.env, proc: "/proc", now: Date.now, limitMs: LIMIT_MS });

/**
 * What every iteration records and no loop runs. Anchored at the top, so that a
 * folder of the same name deeper down still counts.
 */
export const CODE_PATHS = ["--", ":(top)", ":(top,exclude)journal/", ":(top,exclude)learnings/"];

export const realOrNull = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/* --------------------------------------------------------------------------
 * Git, bounded.
 * ----------------------------------------------------------------------- */

/** `code` is null when git could not be started or was stopped. */
export interface Answer {
  code: number | null;
  out: string;
}
export type Git = (args: string[], timeoutMs?: number) => Promise<Answer>;

/** How long a stopped git gets to remove its lock files, which would fail every later fetch. */
const STOP_GRACE_MS = 1_000;

/** The process groups running now, for a signal that ends the CLI itself. */
const running = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

/** Variables that would point git at another repository, or change how a pathspec reads. */
const FOREIGN_GIT_ENV = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE", "GIT_PREFIX",
  "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
];

export function gitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -oBatchMode=yes" };
  for (const name of FOREIGN_GIT_ENV) delete (clean as NodeJS.ProcessEnv)[name];
  return clean;
}

/** `finishes`: a signal that ends the CLI leaves these gits running, for one that must not stop half way. */
export function gitIn(checkout: string, env: NodeJS.ProcessEnv, limit: AbortSignal, { finishes = false } = {}): Git {
  return (args, timeoutMs) =>
    new Promise((done) => {
      if (limit.aborted) return done({ code: null, out: "" });
      // Its own process group, so that stopping a fetch stops its ssh too.
      const child = spawn("git", ["-C", checkout, ...args], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
      const { pid } = child;
      if (pid !== undefined && !finishes) running.add(pid);
      let out = "";
      let stopped = false;
      let grace: NodeJS.Timeout | undefined;
      const finish = (code: number | null): void => {
        clearTimeout(timer);
        clearTimeout(grace);
        limit.removeEventListener("abort", stop);
        if (pid !== undefined) running.delete(pid);
        done({ code: stopped ? null : code, out });
      };
      const stop = (): void => {
        if (stopped) return;
        stopped = true;
        if (pid === undefined) return finish(null);
        signalGroup(pid, "SIGTERM");
        grace = setTimeout(() => {
          signalGroup(pid, "SIGKILL");
          finish(null);
        }, STOP_GRACE_MS);
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
      limit.addEventListener("abort", stop);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.on("error", () => finish(null));
      child.on("close", (code) => finish(code));
    });
}

/** `RALPH_FETCH_TIMEOUT` in seconds; anything but a positive number is the default. */
export function fetchSeconds(raw: string | undefined): number {
  const value = raw !== undefined && /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : 0;
  return value > 0 ? value : DEFAULT_FETCH_SECONDS;
}

/* --------------------------------------------------------------------------
 * One checkout.
 * ----------------------------------------------------------------------- */

/** A loop, and when it started, in epoch ms; null when that could not be read. */
export interface StartedLoop {
  worktree: string;
  pid: number;
  startedAt: number | null;
  /** The commit the supervisor says it runs, when it does; it wins over the start. */
  commit: string | null;
}

/** Ends a reading as `unknown`; the message is shown to the operator. */
export class Unknown extends Error {}

/** `owner/name` in lower case from an https, ssh or scp-like URL; null for anything else, a local path included. */
export function repositoryOf(url: string): string | null {
  const path =
    /^(?:https?|ssh):\/\/[^/]+\/(.+)$/i.exec(url)?.[1] ?? /^(?:[^@/:]+@)?[^@/:]+:(?!\/)(.+)$/.exec(url)?.[1] ?? "";
  const name = path.replace(/\/$/, "").replace(/\.git$/i, "");
  return /^[\w.-]+\/[\w.-]+$/.test(name) ? name.toLowerCase() : null;
}

/** A full commit id, SHA-1 or SHA-256. */
export const isCommit = (text: string): boolean => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(text);

const shellQuote = (text: string): string => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);

async function readMissing(git: Git, head: string, main: string): Promise<HarnessCheckout["missing"]> {
  // Along the first parent, a merge is compared with its first parent alone, so
  // a pull request is one change however it was merged.
  const log = await git([
    "-c", "log.showSignature=false", "log", "--first-parent", "-z", "--encoding=UTF-8", "--format=%H%x1f%ct%x1f%s",
    `${head}..${main}`, ...CODE_PATHS,
  ]);
  if (log.code !== 0) throw new Unknown("the missing changes could not be listed");
  const changes = log.out.split("\0").filter(Boolean).map((line) => line.split("\x1f"));
  const oldest = changes.at(-1);
  if (oldest === undefined) return null;
  return {
    count: changes.length,
    oldestAt: new Date(Number(oldest[1]) * 1000).toISOString(),
    oldestCommit: oldest[0]!,
    subjects: changes.slice(0, MAX_SUBJECTS).map((change) => change.slice(2).join(" ")),
    more: Math.max(0, changes.length - MAX_SUBJECTS),
  };
}

/** Fetch `origin main`, bounded. Twice: a publish at the same moment can hold the ref lock. */
export async function fetchMain(git: Git, world: World): Promise<void> {
  // Capped at the limit: a longer timer than 2^31 ms would fire at once.
  const timeoutMs = Math.min(fetchSeconds(world.env.RALPH_FETCH_TIMEOUT) * 1000, world.limitMs);
  const fetch = async (): Promise<boolean> => (await git(["fetch", "--quiet", "origin", "main"], timeoutMs)).code === 0;
  if (!((await fetch()) || (await fetch()))) throw new Unknown("origin/main could not be fetched, tried twice");
}

/** In groups of their own, the gits would outlive a caller's `timeout`. */
export function stopGitsOnSignal(): void {
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]] as const) {
    process.on(signal, () => {
      for (const pid of running) signalGroup(pid, "SIGTERM");
      process.exit(code);
    });
  }
}

/** The pull that would update the checkout, or why one cannot. */
export async function readUpdate(git: Git, path: string, head: string, main: string): Promise<HarnessCheckout["update"]> {
  const failed = new Unknown("the checkout's branch could not be read");
  const branch = await git(["symbolic-ref", "--quiet", "HEAD"]);
  if (branch.code === 1) return { why: "it is not on a branch (detached HEAD), so there is nothing to pull into" };
  if (branch.code !== 0) throw failed;
  const upstream = await git(["for-each-ref", "--format=%(upstream)", branch.out.trim()]);
  if (upstream.code !== 0) throw failed;
  if (upstream.out.trim() !== "refs/remotes/origin/main") return { why: "its branch does not track origin/main" };
  const own = await git(["rev-list", "--count", `${main}..${head}`]);
  if (own.code !== 0) throw failed;
  if (own.out.trim() !== "0") return { why: "it has commits of its own that are not on origin/main" };
  // It would break the one line the command is shown on.
  if (/\p{Cc}/u.test(path)) return { why: "its path holds a control character, so no command can be given" };
  return { command: `git -C ${shellQuote(path)} pull --ff-only` };
}

/** The record a running supervisor keeps of itself; null for another process's, and for none. */
export function stateOf(worktree: string, pid: number): LoopState | null {
  try {
    const state = parseLoopState(readFileSync(join(worktree, STATE_RELATIVE_PATH), "utf8"));
    return state?.owner.pid === pid ? state : null;
  } catch {
    return null;
  }
}

/** The ticket of the iteration a loop is in; null between two, and when its claim cannot be read. */
async function ticketOf(worktree: string, state: LoopState | null, git: Git): Promise<number | null> {
  if (state?.stage !== "iteration") return null;
  const common = await git(["-C", worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.code !== 0) return null;
  try {
    const store = readLeaseStore(join(sharedStateDir(common.out.trim()), "ralph-claim-leases.json"));
    return currentLeaseOf(store, { run: state.run, loop: state.owner.loop })?.issue ?? null;
  } catch {
    return null;
  }
}

async function reloadOf(worktree: string, pid: number, git: Git): Promise<NonNullable<HarnessLoop["reload"]>> {
  const state = stateOf(worktree, pid);
  const { able, asked, held, failed } = reloadStanding(worktree, state?.run ?? null);
  if (asked) return { state: held ? "paused" : "asked", why: null, ticket: await ticketOf(worktree, state, git) };
  if (able === false) return { state: "cannot", why: CANNOT_RELOAD, ticket: null };
  if (failed !== null) return { state: "failed", why: `${failed.why}; it goes on as it was, and updating again asks it again`, ticket: null };
  return { state: "not-asked", why: null, ticket: null };
}

/** Whether each loop started on code other than `head`, the commit its checkout holds. Local, so it needs no fetch. */
export async function judgeLoops(git: Git, head: string, loops: readonly StartedLoop[]): Promise<HarnessLoop[]> {
  if (loops.length === 0) return [];
  // The entries' own times. `HEAD@{<date>}` answers with the oldest entry for a
  // time before the reflog begins, and a commit's date says nothing about when
  // it was pulled.
  const reflog = await git(["-c", "log.showSignature=false", "reflog", "show", "--date=unix", "--format=%H %gd", "HEAD"]);
  const moves = reflog.code !== 0 ? [] : reflog.out.split("\n").flatMap((line) => {
    const move = /^([0-9a-f]+) .*@\{(\d+)\}$/.exec(line);
    return move === null ? [] : [{ commit: move[1]!, at: Number(move[2]) * 1000 }];
  });
  const compared = new Map<string, Promise<HarnessLoop["harness"]>>();
  const compare = async (commit: string): Promise<HarnessLoop["harness"]> => {
    const { code } = await git(["diff", "--quiet", "--no-ext-diff", commit, head, ...CODE_PATHS]);
    return code === 0 ? "current" : code === 1 ? "old" : "unknown";
  };
  const judged = async ({ startedAt, commit }: StartedLoop): Promise<HarnessLoop["harness"]> => {
    // The second of slack `wasRunningAt` gives: `btime` is whole seconds, so a
    // start reads up to one second too early, and a loop started right after a
    // pull would be put before it.
    const from = commit ?? (startedAt === null ? undefined : moves.find((move) => move.at <= startedAt + 1_000)?.commit);
    if (from === undefined) return "unknown";
    if (!compared.has(from)) compared.set(from, compare(from));
    return await compared.get(from)!;
  };
  return Promise.all(loops.map(async (loop) => {
    const harness = await judged(loop);
    return { worktree: loop.worktree, harness, ...(harness === "old" ? { reload: await reloadOf(loop.worktree, loop.pid, git) } : {}) };
  }));
}

/** Which worktrees have the checkout's repository as their origin; none when it cannot be told. */
async function sameRepository(checkout: string, worktrees: readonly string[], world: World, limit: AbortSignal): Promise<string[]> {
  const read = async (dir: string): Promise<string | null> => {
    const url = await gitIn(dir, gitEnv(world.env), limit)(["remote", "get-url", "origin"]);
    return url.code === 0 ? repositoryOf(url.out.trim()) : null;
  };
  const [harness, ...others] = await Promise.all([checkout, ...worktrees].map(read));
  return harness === null ? [] : worktrees.filter((_, at) => others[at] === harness);
}

/** Null: `path` is not the top of a git checkout, so there is nothing to say about it. */
async function readCheckout(
  path: string, loops: readonly StartedLoop[], worktrees: readonly string[], world: World, limit: AbortSignal,
): Promise<HarnessCheckout | null> {
  const git = gitIn(path, gitEnv(world.env), limit);
  const checkout: HarnessCheckout = {
    path, state: "unknown", reason: null, missing: null, update: null, owed: false, own: [],
    loops: loops.map(({ worktree }) => ({ worktree, harness: "unknown" })),
  };
  // An in-repo copy (`<project>/ralph/ralph.sh`) sits inside the project's own
  // repository, which is not the harness's.
  const top = await git(["rev-parse", "--show-toplevel"]);
  if (top.code === 0 ? realOrNull(top.out.replace(/\n$/, "")) !== path : !existsSync(join(path, ".git"))) return null;
  try {
    if (top.code !== 0) throw new Unknown("git could not read the checkout");
    const commit = async (ref: string, name: string): Promise<string> => {
      const { code, out } = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      if (code !== 0) throw new Unknown(`${name} could not be read`);
      return out.trim();
    };
    const headNow = (): Promise<string> => commit("HEAD", "the checkout's HEAD");
    // Before the fetch, which may use up the whole limit.
    const asked = new Set((readAsked(askedPath(world.env))[path] ?? []).map((worktree) => realOrNull(worktree) ?? worktree));
    checkout.loops = (await judgeLoops(git, await headNow(), loops)).map((loop) =>
      asked.has(realOrNull(loop.worktree) ?? loop.worktree) ? { ...loop, asked: true } : loop);

    if (world.noFetch !== true) await fetchMain(git, world);
    // Shas from here on, so that a pull meanwhile cannot mix two answers.
    const head = await headNow();
    const main = await commit("refs/remotes/origin/main", "origin/main");

    const missing = await readMissing(git, head, main);
    if (missing === null) return { ...checkout, state: "current" };
    const update = await readUpdate(git, path, head, main);
    const owed = loops.length > 0 && world.now() - Date.parse(missing.oldestAt) > OWED_AFTER_MS
      && !readTold(toldPath(world.env))[path]?.includes(missing.oldestCommit);
    const own = owed ? await sameRepository(path, worktrees, world, limit) : [];
    return { ...checkout, state: "behind", missing, update, owed, own };
  } catch (error) {
    checkout.reason = limit.aborted
      ? `the check did not finish within ${world.limitMs / 1000} seconds`
      : error instanceof Unknown ? error.message : "the check failed";
    return checkout;
  }
}

/** Every checkout at once, under the one limit. */
async function readCheckouts(
  checkouts: ReadonlyMap<string, readonly StartedLoop[]>, worktrees: readonly string[], world: World,
): Promise<HarnessCheckout[]> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), world.limitMs);
  try {
    const read = await Promise.all([...checkouts].map(([path, loops]) => readCheckout(path, loops, worktrees, world, limit.signal)));
    return read.filter((checkout) => checkout !== null);
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------------------------------------------------------
 * The readings.
 * ----------------------------------------------------------------------- */

/** One checkout, with no look for loops. */
export async function readHome(home: string, world: World = systemWorld()): Promise<HarnessReading> {
  const path = realOrNull(home);
  return { version: 1, loops: "not-asked", checkouts: path === null ? [] : await readCheckouts(new Map([[path, []]]), [], world) };
}

/**
 * The oldest of a worktree's supervisor processes: a subshell of `ralph.sh`
 * carries the same command line and starts later. One whose start cannot be
 * read may be the oldest, so it leaves the start unknown.
 */
function oldestOf(processes: readonly SupervisorProcess[], proc: string): { pid: number; script: string; startedAt: number | null } | null {
  const started = processes
    .map(({ pid, script }) => ({ pid, script, startedAt: processStartedAtMs(pid, proc) }))
    // A subshell that has exited since the listing is not a process any more.
    .filter(({ pid, startedAt }) => startedAt !== null || existsSync(join(proc, String(pid))))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.pid - b.pid);
  return started[0] ?? null;
}

/**
 * The commit a supervisor says it runs, from the environment it was exec'd with.
 * `ralph.sh` updates the checkout and then execs itself, which keeps the pid and
 * its start time, so the start alone would put every loop that has just updated
 * before its own update. The pid beside it tells the supervisor's own word from
 * one inherited from another loop. Null for a supervisor that did
 * not update itself, or whose environment cannot be read: its start time decides.
 */
function commitOf(pid: number, proc: string): string | null {
  try {
    const env = readFileSync(join(proc, String(pid), "environ"), "utf8").split("\0");
    const value = (name: string): string | undefined => env.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
    const commit = value("RALPH_HARNESS_COMMIT") ?? "";
    return value("RALPH_HARNESS_PID") === String(pid) && isCommit(commit) ? commit : null;
  } catch {
    return null;
  }
}

/**
 * The loop whose supervisor runs in `cwd`, and the checkout it runs from: null
 * when none does. `home` is null when its script is not where its command line
 * says: a symlink since removed, or a path relative to where it was started.
 */
export function loopIn(
  cwd: string, worktree: string, supervisors: readonly SupervisorProcess[], proc: string,
): { home: string | null; loop: StartedLoop } | null {
  const oldest = oldestOf(supervisors.filter((supervisor) => supervisor.cwd === cwd), proc);
  if (oldest === null) return null;
  const script = realOrNull(oldest.script);
  return {
    home: script === null ? null : dirname(script),
    loop: { worktree, pid: oldest.pid, startedAt: oldest.startedAt, commit: commitOf(oldest.pid, proc) },
  };
}

/** The checkouts the loops in `worktrees` run from, or the one of `start` when none is found. */
export async function readLoops(worktrees: readonly string[], start: string, world: World = systemWorld()): Promise<HarnessReading> {
  const listed = listSupervisors(world.proc);
  const checkouts = new Map<string, StartedLoop[]>();
  let found = false;
  let lost = false;
  for (const worktree of new Set(worktrees)) {
    const cwd = realOrNull(worktree);
    const running = cwd === null ? null : loopIn(cwd, worktree, listed?.supervisors ?? [], world.proc);
    if (running === null) continue;
    if (running.home === null) {
      lost = true;
      continue;
    }
    found = true;
    checkouts.set(running.home, [...(checkouts.get(running.home) ?? []), running.loop]);
  }
  if (!found) {
    const script = realOrNull(start);
    if (script !== null) checkouts.set(dirname(script), []);
  }
  const loops = found ? "found" : lost || listed === null || listed.sawUnknown ? "unreadable" : "none";
  return { version: 1, loops, checkouts: await readCheckouts(checkouts, worktrees, world) };
}

/* --------------------------------------------------------------------------
 * The episodes the operator has been told about: one oldest missing commit of
 * one checkout. Kept for the host and not in a project's push record, since the
 * project a notification goes out from can change.
 * ----------------------------------------------------------------------- */

const MAX_TOLD = 50;

export const toldPath = (env: NodeJS.ProcessEnv): string => hostStatePath(env, "harness-behind.json");

/** The told commits by checkout, oldest first. A missing or damaged file, or entry, is nothing told. */
export function readTold(path: string): Record<string, string[]> {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; checkouts?: unknown } | null;
    if (value?.version !== 1 || typeof value.checkouts !== "object" || value.checkouts === null) return {};
    return Object.fromEntries(Object.entries(value.checkouts).filter(
      (entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((commit) => typeof commit === "string"),
    ));
  } catch {
    return {};
  }
}

/** Record an episode. Throws when it cannot be written. */
export async function noteTold(checkout: string, commit: string, env: NodeJS.ProcessEnv): Promise<void> {
  const path = toldPath(env);
  // The reading's own spelling, whichever one the caller has.
  const key = realOrNull(checkout) ?? resolve(checkout);
  await changeLocked(path, () => {
    const checkouts = readTold(path);
    checkouts[key] = [...(checkouts[key] ?? []).filter((told) => told !== commit), commit].slice(-MAX_TOLD);
    return { store: { version: 1, checkouts }, result: undefined };
  });
}

/* --------------------------------------------------------------------------
 * The command line.
 * ----------------------------------------------------------------------- */

const USAGE =
  "usage: harness-version.ts --json [--no-fetch] [--worktree <dir>]... --start <start.sh> | --home <dir> --json | told --checkout <path> --commit <sha>";

type Command =
  | { kind: "loops"; worktrees: string[]; start: string; noFetch: boolean }
  | { kind: "home"; home: string }
  | { kind: "told"; checkout: string; commit: string };

/** Throws on anything that is not one of the three command lines. */
function parseCommand(argv: string[]): Command {
  const string = { type: "string" } as const;
  const flag = { type: "boolean" } as const;
  if (argv[0] === "told") {
    const { checkout, commit } = parseArgs({ args: argv.slice(1), options: { checkout: string, commit: string } }).values;
    if (!checkout || !commit || !isCommit(commit)) throw new Error("told needs --checkout and a full --commit");
    return { kind: "told", checkout, commit };
  }
  const { json, home, start, worktree, "no-fetch": noFetch = false } = parseArgs({
    args: argv,
    options: { json: flag, home: string, start: string, worktree: { type: "string", multiple: true }, "no-fetch": flag },
  }).values;
  if (home !== undefined) {
    if (home === "" || start !== undefined || worktree !== undefined || noFetch || !json) throw new Error("--home takes a directory and --json");
    return { kind: "home", home };
  }
  // An empty path would resolve to the current directory.
  if (!json || !start || worktree?.includes("")) throw new Error("--json needs --start, and a directory for each --worktree");
  return { kind: "loops", worktrees: worktree ?? [], start, noFetch };
}

async function main(argv: string[]): Promise<number> {
  let command: Command;
  try {
    command = parseCommand(argv);
  } catch (error) {
    console.error(`harness-version: ${(error as Error).message.split("\n")[0]}; ${USAGE}`);
    return 2;
  }
  if (command.kind === "told") {
    try {
      await noteTold(command.checkout, command.commit, process.env);
      return 0;
    } catch (error) {
      console.error(`harness-version: the episode was not recorded: ${(error as Error).message}`);
      return 1;
    }
  }
  stopGitsOnSignal();
  const reading = command.kind === "home" ? await readHome(command.home) : await readLoops(command.worktrees, command.start, { ...systemWorld(), noFetch: command.noFetch });
  console.log(JSON.stringify(reading));
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
