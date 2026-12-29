/**
 * The pinned harness code, kept on disk per commit of `origin/main`.
 *
 * `frontier/next.ts` runs the frontier from `origin/main`, never from the
 * checkout. It used to rebuild that code on every poll, one `git show` per
 * module, into a temp folder it threw away: ~65 processes a poll, for code that
 * changes with a commit. A commit's files never change, so the tree built for
 * one is good for every later poll of every loop on the host.
 *
 * Which commit to run is still asked of git on every poll; only the copy is
 * kept. Nothing here waits or locks: launchers that race each build their own
 * and one rename wins. Whatever goes wrong, the answer is null and the launcher
 * builds a temp copy as it always did.
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** Raise it when the way a tree is laid out changes: the commit alone would then name a tree of the old shape. */
const LAYOUT = "v1";

/** What each file must hash to. Written last, so a tree without it was never finished. */
const MANIFEST = ".kept-tree.json";

/** The names this module makes, and so the only ones it may remove. */
const OURS = /^(?:v\d+-[0-9a-f]{40,64}|building-.+|damaged-.+)$/;

/** How long a tree nobody started from is left alone. Far longer than a launcher takes from choosing a tree to running it. */
export const UNUSED_MS = 60 * 60_000;

/** `$XDG_CACHE_HOME/ralph/frontier`, else under `~/.cache`: the operator's own folder, since what is in it gets run. */
export function keptTreesDir(env: Record<string, string | undefined> = process.env): string {
  const xdg = env.XDG_CACHE_HOME?.trim();
  return join(xdg !== undefined && isAbsolute(xdg) ? xdg : join(homedir(), ".cache"), "ralph", "frontier");
}

const digest = (contents: string | Buffer): string => createHash("sha256").update(contents).digest("hex");

/**
 * Is this tree whole? Every file is read and hashed, because a truncated module
 * can still parse and then answer wrongly. The time stamp goes first: it is
 * what keeps `prune` in another launcher off a tree this one is about to run.
 */
function isWhole(tree: string): boolean {
  try {
    const now = new Date();
    utimesSync(tree, now, now);
    const files = Object.entries(JSON.parse(readFileSync(join(tree, MANIFEST), "utf8")) as Record<string, string>);
    return files.length > 0 && files.every(([path, hash]) => digest(readFileSync(join(tree, path))) === hash);
  } catch {
    return false;
  }
}

/** Put a finished build in place. Losing the race to a good tree is a success; a damaged one is moved aside, not deleted, as it may be in use. */
async function publish(building: string, tree: string, dir: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rename(building, tree);
      return true;
    } catch {
      if (isWhole(tree)) return false;
      await rename(tree, join(dir, `damaged-${randomUUID()}`)).catch(() => undefined);
    }
  }
  throw new Error(`could not put ${tree} in place`);
}

/** The command line of every process on the host, or null when it cannot be asked. */
function commandLines(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-ww", "-o", "args="], { maxBuffer: 64 * 1024 * 1024, timeout: 10_000 }, (error, stdout) => {
      resolve(error ? null : stdout);
    });
  });
}

/**
 * Remove the trees and abandoned builds nobody uses. A payload loads some
 * modules late, so a tree must outlive every process started from it: one is
 * removed only when it was last chosen over `UNUSED_MS` ago AND no process
 * names it. When the processes cannot be listed, everything stays.
 */
export async function prune(
  dir: string,
  keep: string,
  list: () => Promise<string | null> = commandLines,
): Promise<void> {
  const unused = (name: string): boolean => {
    try {
      return Date.now() - statSync(join(dir, name)).mtimeMs > UNUSED_MS;
    } catch {
      return false;
    }
  };
  try {
    const old = readdirSync(dir).filter((name) => OURS.test(name) && name !== keep && unused(name));
    if (old.length === 0) return;
    const running = await list();
    if (running === null) return;
    for (const name of old) {
      // Asked again: a launcher may have chosen it while the processes were listed.
      if (running.includes(`/${name}/`) || !unused(name)) continue;
      await rm(join(dir, name), { recursive: true, force: true });
    }
  } catch {
    // Left for the next build to remove.
  }
}

/**
 * The folder holding `commit`'s code, built if there is none that is whole, or
 * null when it can be neither read nor built. `build` writes the files into the
 * folder it is given and returns their contents by path; it must throw rather
 * than leave a file out, or the gap would be kept for every later poll.
 */
export async function keptTree(
  dir: string,
  commit: string,
  build: (into: string) => Promise<ReadonlyMap<string, string>>,
): Promise<string | null> {
  const name = `${LAYOUT}-${commit}`;
  const tree = join(dir, name);
  if (isWhole(tree)) return tree;
  let building: string | null = null;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    building = await mkdtemp(join(dir, "building-"));
    const files = await build(building);
    const manifest = Object.fromEntries([...files].map(([path, contents]) => [path, digest(contents)]));
    await writeFile(join(building, MANIFEST), JSON.stringify(manifest), "utf8");
    if (await publish(building, tree, dir)) await prune(dir, name);
    else await rm(building, { recursive: true, force: true });
    return tree;
  } catch {
    if (building !== null) await rm(building, { recursive: true, force: true }).catch(() => undefined);
    return null;
  }
}

export interface CommitFiles {
  /** A file's contents, or null when the commit has no such file. Throws when git could not say. */
  read(path: string): Promise<string | null>;
  close(): void;
}

/**
 * Read a commit's files through one `git cat-file --batch`, not a process each.
 *
 * The commit's file list is read first, so "no such file" is known and never
 * guessed from a failed read: a git that dies half way must fail the build, not
 * leave modules out of a tree that is then kept.
 */
export async function openCommit(root: string, commit: string, timeoutMs: number): Promise<CommitFiles> {
  const listing = await new Promise<string>((resolve, reject) => {
    execFile(
      "git",
      ["ls-tree", "-r", "-z", commit],
      { cwd: root, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  const blobs = new Map<string, string>();
  for (const entry of listing.split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match) blobs.set(match[2]!, match[1]!);
  }

  const child = spawn("git", ["cat-file", "--batch"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
  // Either failure also ends stdout, which is where `more` reports it.
  child.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const chunks = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let buffered: Buffer = Buffer.alloc(0);
  const more = async (): Promise<void> => {
    const next = await chunks.next();
    if (next.done) throw new Error("git cat-file ended early");
    buffered = Buffer.concat([buffered, next.value]);
  };
  const take = (length: number): Buffer => {
    const taken = buffered.subarray(0, length);
    buffered = buffered.subarray(length);
    return taken;
  };

  return {
    async read(path) {
      const blob = blobs.get(path);
      if (blob === undefined) return null;
      child.stdin.write(`${blob}\n`);
      while (!buffered.includes(10)) await more();
      const header = take(buffered.indexOf(10) + 1).toString("utf8");
      const size = /^[0-9a-f]+ blob (\d+)\n$/.exec(header)?.[1];
      if (size === undefined) throw new Error(`git cat-file: ${header.trim()}`);
      // The contents are followed by a newline of git's own.
      while (buffered.length < Number(size) + 1) await more();
      return take(Number(size) + 1).subarray(0, -1).toString("utf8");
    },
    close() {
      clearTimeout(timer);
      child.kill("SIGKILL");
    },
  };
}
