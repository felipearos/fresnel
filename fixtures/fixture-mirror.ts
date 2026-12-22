/**
 * `fixtures/loggd/.ralph` is a copy of the real `.ralph/` in felipearos/loggd,
 * and copies drift. These helpers find a loggd checkout, compare the two and
 * read the files a sync writes. No test compares against the real loggd: a
 * merge there would turn every build here red whatever its diff. The daily
 * `fixtures/mirror-check.ts` does, and `fixtures/sync-fixtures.ts` is the fix.
 *
 * The source checkout is `RALPH_MIRROR_SOURCE` when set, else `~/loggd`; either
 * must have an `origin` remote pointing at felipearos/loggd. `origin/main` is
 * compared rather than the working tree so the answer does not depend on which
 * branch that checkout happens to have out.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MIRROR_REF = "origin/main";
export const MIRROR_DIR = ".ralph";
/** The mirror, relative to this repository's root. */
export const FIXTURE_DIR = "fixtures/loggd/.ralph";
const LOGGD_REMOTE = /github\.com[/:]felipearos\/loggd(?:\.git)?$/;

const LOCAL_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 120_000;

export interface GitResult {
  /** Null when git never ran or was killed at its timeout. */
  status: number | null;
  /** The bytes git printed, undecoded: a sync writes them as they are. */
  stdout: Buffer;
  /** Never empty on a failure: it is the reason a caller prints. */
  stderr: string;
}

function gitWithin(timeout: number, cwd: string, args: readonly string[]): GitResult {
  const result = spawnSync("git", args, {
    cwd,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    // Nobody is there to answer: a credential prompt, on a terminal or in a
    // window, must be a failure and not a wait.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" },
  });
  const stdout = result.stdout ?? Buffer.alloc(0);
  const said = (result.stderr ?? "").toString().trim();
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (error !== undefined) {
    const why = error.code === "ETIMEDOUT" ? `timed out after ${timeout / 1000}s` : `could not run (${error.message})`;
    return { status: null, stdout, stderr: `git ${args[0]} ${why}${said === "" ? "" : `: ${said}`}` };
  }
  if (result.status !== 0 && said === "") {
    return { status: result.status, stdout, stderr: `git ${args[0]} ended with ${result.status ?? result.signal} and no message` };
  }
  return { status: result.status, stdout, stderr: said };
}

export const git = (cwd: string, ...args: string[]): GitResult => gitWithin(LOCAL_TIMEOUT_MS, cwd, args);

/** Bring a checkout's `origin/main` up to date; the reason it could not, or null. */
export function fetchMain(checkout: string): string | null {
  // The refspec is spelled out so the remote-tracking ref moves whatever the
  // clone's own configuration, and FETCH_HEAD is left to whoever works there.
  const fetched = gitWithin(FETCH_TIMEOUT_MS, checkout, [
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  return fetched.status === 0 ? null : `could not fetch ${MIRROR_REF} in ${checkout}: ${fetched.stderr}`;
}

/** A loggd checkout to mirror from, or `undefined` with the reason none was usable. */
export function findMirrorSource(env: NodeJS.ProcessEnv = process.env): { path?: string; reason: string } {
  const candidates = [env.RALPH_MIRROR_SOURCE, join(env.HOME?.trim() || homedir(), "loggd")].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  const tried: string[] = [];
  for (const candidate of candidates) {
    if (!existsSync(join(candidate, ".git"))) {
      tried.push(`${candidate}: not a git checkout`);
      continue;
    }
    const url = git(candidate, "remote", "get-url", "origin");
    if (url.status !== 0) {
      tried.push(`${candidate}: ${url.stderr}`);
      continue;
    }
    if (!LOGGD_REMOTE.test(url.stdout.toString().trim())) {
      tried.push(`${candidate}: origin is not felipearos/loggd`);
      continue;
    }
    return { path: candidate, reason: `${candidate} (${MIRROR_REF})` };
  }
  return { reason: `no loggd checkout: ${tried.join("; ") || "set RALPH_MIRROR_SOURCE or clone to ~/loggd"}` };
}

/** Blob id by path, relative to the directory read. */
export type TreeFiles = Map<string, string>;

export type TreeReading = { files: TreeFiles } | { files: null; reason: string };

/** Every file of one directory on `origin/main`. An empty one is a failed read: neither side is ever empty. */
export function readTree(checkout: string, dir: string): TreeReading {
  const tree = `${MIRROR_REF}:${dir}`;
  const listed = git(checkout, "ls-tree", "-r", "-z", "--full-tree", tree);
  if (listed.status !== 0) return { files: null, reason: `could not list ${tree} in ${checkout}: ${listed.stderr}` };
  const files: TreeFiles = new Map();
  // One entry is `<mode> <type> <blob id>\t<path>`.
  for (const entry of listed.stdout.toString().split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    files.set(entry.slice(tab + 1), entry.slice(0, tab).split(" ")[2]!);
  }
  if (files.size === 0) return { files: null, reason: `${tree} in ${checkout} has no files` };
  return { files };
}

export type MirrorComparison =
  | { kind: "unreadable"; reason: string }
  | {
      kind: "read";
      /** The loggd checkout compared against. A host path: for the operator's terminal, never a ticket. */
      source: string;
      /** How many files upstream has. */
      files: number;
      changed: string[];
      /** Upstream has it, the mirror does not. */
      missing: string[];
      /** The mirror has it, upstream does not. */
      extra: string[];
    };

/**
 * Compare the mirror on `fresnel`'s `origin/main` with loggd's, fetching both.
 * Not `fresnel`'s working tree: the checkout the daily check runs from can lag
 * main, and would report drift that is already fixed.
 */
export function compareMirror(fresnel: string, env: NodeJS.ProcessEnv = process.env): MirrorComparison {
  const source = findMirrorSource(env);
  if (source.path === undefined) return { kind: "unreadable", reason: source.reason };
  const stale = fetchMain(source.path) ?? fetchMain(fresnel);
  if (stale !== null) return { kind: "unreadable", reason: stale };
  const upstream = readTree(source.path, MIRROR_DIR);
  if (upstream.files === null) return { kind: "unreadable", reason: upstream.reason };
  const mirror = readTree(fresnel, FIXTURE_DIR);
  if (mirror.files === null) return { kind: "unreadable", reason: mirror.reason };
  const theirs = upstream.files;
  const ours = mirror.files;
  return {
    kind: "read",
    source: source.reason,
    files: theirs.size,
    changed: [...theirs.keys()].filter((file) => ours.has(file) && ours.get(file) !== theirs.get(file)).sort(),
    missing: [...theirs.keys()].filter((file) => !ours.has(file)).sort(),
    extra: [...ours.keys()].filter((file) => !theirs.has(file)).sort(),
  };
}
