#!/usr/bin/env bun
/**
 * Brings the harness a loop is about to run up to date, and names its version.
 *
 *   harness-update.ts --home <dir>
 *
 * `ralph.sh` runs it first thing at every start, under a lock per checkout, and
 * then execs itself, so that a restarted loop runs the newest merged code. It
 * prints one line, its fields split by tabs:
 *
 *   <state> <version> <commit> <detail>
 *
 * - `current`  nothing was missing.
 * - `updated`  the checkout moved; the detail names the version it came from.
 * - `held`     it is missing changes and could not take them; the detail says why.
 * - `unknown`  it could not be checked.
 * - `off`      RALPH_HARNESS_AUTO_UPDATE=off, for one launch on the code as it is.
 * - `none`     it is not a git checkout of its own, so it has no version.
 *
 * It always prints and exits 0: whatever it answers, the loop starts, on the
 * code the checkout then holds.
 *
 * Only a branch that follows `origin/main` and has no commits of its own is
 * moved, and only by a fast-forward. Local edits stay: git refuses to overwrite
 * them and the answer is `held`. The one file that is merged is the lineup,
 * because the dashboard edits it in place on every host, and one change to it
 * upstream would otherwise hold every loop on its old version.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { CODE_PATHS, fetchMain, gitEnv, gitIn, readUpdate, realOrNull, stopGitsOnSignal, systemWorld, Unknown, type Git, type World } from "./harness-version";

export const UPDATE_STATES = ["current", "updated", "held", "unknown", "off", "none"] as const;
export type UpdateState = (typeof UPDATE_STATES)[number];

export interface HarnessUpdate {
  state: UpdateState;
  /** `v412-abc1234`; empty when it cannot be told. */
  version: string;
  /** The full id of HEAD; empty when it cannot be told. */
  commit: string;
  detail: string;
}

const LINEUP = "models/models.json";
/** Held while the installed packages are older than the code: an install that failed or was cut short is tried again. */
const INSTALL_OWED = "ralph-install-owed";
const INSTALL_LIMIT_MS = 90_000;

const lines = (text: string): string[] => text.split("\n").filter(Boolean);

/**
 * `v<n>-<commit>`: the nth merged change to the code, and the short id of the
 * change. The number says at a glance which of two is newer. Journal and
 * learnings commits are no change, so two loops with one version run the same
 * code. `+local` marks a checkout whose code has uncommitted edits; the lineup
 * is left out of that, since it is edited on every host.
 */
export async function versionOf(git: Git, commit: string): Promise<string> {
  const last = await git(["-c", "log.showSignature=false", "log", "-1", "--first-parent", "--format=%H", commit, ...CODE_PATHS]);
  const count = await git(["rev-list", "--count", "--first-parent", commit, ...CODE_PATHS]);
  const shallow = await git(["rev-parse", "--is-shallow-repository"]);
  const id = last.out.trim().slice(0, 7);
  if (last.code !== 0 || id === "") return commit.slice(0, 7);
  const edits = await git(["diff", "--quiet", "--no-ext-diff", "HEAD", ...CODE_PATHS, `:(top,exclude)${LINEUP}`]);
  // A shallow clone holds too few commits to count.
  const number = count.code === 0 && shallow.out.trim() === "false" ? `v${count.out.trim()}-` : "";
  return `${number}${id}${edits.code === 1 ? "+local" : ""}`;
}

/** Ends an update as `held`; the message is shown to the operator. */
class Held extends Error {}

/** The host's lineup edits on top of the incoming lineup, or a {@link Held}. */
function mergedLineup(path: string, base: string, incoming: string): string {
  const clash = new Held(`${LINEUP} was changed here and upstream in the same place, so it needs merging by hand`);
  const dir = mkdtempSync(join(tmpdir(), "ralph-lineup-"));
  try {
    writeFileSync(join(dir, "base"), base);
    writeFileSync(join(dir, "incoming"), incoming);
    const merge = spawnSync("git", ["merge-file", "-p", join(path, LINEUP), join(dir, "base"), join(dir, "incoming")], { encoding: "utf8", timeout: 10_000 });
    if (merge.status !== 0) throw clash;
    try {
      JSON.parse(merge.stdout);
    } catch {
      throw clash;
    }
    return merge.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Move the checkout from `head` to `main`, which is a fast-forward. Throws {@link Held} with the checkout as it was. */
async function fastForward(git: Git, path: string, env: NodeJS.ProcessEnv, head: string, main: string): Promise<void> {
  const names = async (...args: string[]): Promise<string[]> => {
    const { code, out } = await git(["-c", "core.quotePath=false", "diff", "--name-only", "--no-ext-diff", ...args]);
    if (code !== 0) throw new Unknown("the checkout's own changes could not be read");
    return lines(out);
  };
  const incoming = new Set(await names(head, main));
  const clashes = (await names("HEAD")).filter((name) => incoming.has(name));
  const others = clashes.filter((name) => name !== LINEUP);
  if (others.length > 0) throw new Held(`its uncommitted changes to ${others.slice(0, 3).join(", ")}${others.length > 3 ? " and others" : ""} would be overwritten`);

  let lineup: { base: string; incoming: string } | null = null;
  if (clashes.length > 0) {
    const [base, next, entry] = await Promise.all([git(["show", `${head}:${LINEUP}`]), git(["show", `${main}:${LINEUP}`]), git(["ls-tree", main, "--", LINEUP])]);
    const [mode, , blob] = entry.out.split(/\s/);
    if (base.code !== 0 || next.code !== 0 || !mode || !blob) throw new Held(`${LINEUP} was changed here and removed upstream`);
    lineup = { base: base.out, incoming: next.out };
    // Before anything moves, so that a clash leaves the checkout as it was.
    mergedLineup(path, lineup.base, lineup.incoming);
    // With the incoming file already in the index, git moves HEAD and leaves the
    // file in the worktree alone: no loop ever reads a lineup without the host's
    // edits, and a crash from here on loses none of them.
    const staged = await git(["update-index", "--cacheinfo", `${mode},${blob},${LINEUP}`]);
    if (staged.code !== 0) throw new Held(`${LINEUP} could not be merged`);
  }
  // Under no limit: stopped half way, it would leave two versions mixed.
  const moved = await gitIn(path, gitEnv(env), new AbortController().signal, { finishes: true })(["merge", "--quiet", "--ff-only", main]);
  if (moved.code !== 0) {
    if (lineup !== null) await git(["reset", "--quiet", "--", LINEUP]);
    throw new Held("git refused the fast-forward, which untracked files in the way or another git command can cause");
  }
  if (lineup !== null) {
    const file = join(path, LINEUP);
    const temp = `${file}.${process.pid}.tmp`;
    // Merged again, for an edit the dashboard saved meanwhile.
    writeFileSync(temp, mergedLineup(path, lineup.base, lineup.incoming), { mode: statSync(file).mode });
    renameSync(temp, file);
  }
}

/** Install the packages when they are owed; the words to add when that failed. */
async function installOwed(git: Git, path: string, env: NodeJS.ProcessEnv, changed: boolean): Promise<string> {
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.code !== 0) return "";
  const owed = join(common.out.trim(), INSTALL_OWED);
  if (changed) writeFileSync(owed, "");
  if (!existsSync(owed)) return "";
  const install = spawnSync("bun", ["install", "--frozen-lockfile"], { cwd: path, env, stdio: "ignore", timeout: INSTALL_LIMIT_MS });
  if (install.status !== 0) return "its packages could not be installed, which the next start tries again (bun install --frozen-lockfile)";
  rmSync(owed, { force: true });
  return "";
}

export async function updateHome(home: string, world: World = systemWorld()): Promise<HarnessUpdate> {
  const none: HarnessUpdate = { state: "none", version: "", commit: "", detail: "" };
  const path = realOrNull(home);
  if (path === null) return none;
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), world.limitMs);
  // Names the version whatever happened, so it is not under the limit.
  const git = gitIn(path, gitEnv(world.env), new AbortController().signal);
  const bounded = gitIn(path, gitEnv(world.env), limit.signal);
  const commitOf = async (ref: string): Promise<string> => {
    const { code, out } = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (code !== 0) throw new Unknown(`${ref === "HEAD" ? "the checkout's HEAD" : "origin/main"} could not be read`);
    return out.trim();
  };
  const now = async (state: UpdateState, detail: string): Promise<HarnessUpdate> => {
    const commit = await commitOf("HEAD").catch(() => "");
    return { state, version: commit === "" ? "" : await versionOf(git, commit), commit, detail };
  };
  try {
    // An in-repo copy sits inside the project's own repository, which is not the harness's.
    const top = await git(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0 || realOrNull(top.out.replace(/\n$/, "")) !== path) return none;
    if (world.env.RALPH_HARNESS_AUTO_UPDATE === "off") return await now("off", "RALPH_HARNESS_AUTO_UPDATE is off");

    await fetchMain(bounded, world);
    const head = await commitOf("HEAD");
    const main = await commitOf("refs/remotes/origin/main");
    const changed = async (...paths: string[]): Promise<boolean> => (await git(["diff", "--quiet", "--no-ext-diff", head, main, ...paths])).code !== 0;
    const install = (packages: boolean): Promise<string> => installOwed(git, path, world.env, packages);
    const holds = await git(["merge-base", "--is-ancestor", main, head]);
    if (holds.code === 0) return await now("current", await install(false));

    const code = await changed(...CODE_PATHS);
    const way = await readUpdate(bounded, path, head, main);
    // Missing only journal entries is not missing anything a loop runs.
    if (way !== null && "why" in way) return code ? await now("held", way.why) : await now("current", "");
    const from = await versionOf(git, head);
    const packages = await changed("--", "package.json", "bun.lock");
    try {
      await fastForward(git, path, world.env, head, main);
    } catch (error) {
      if (error instanceof Held && !code) return await now("current", "");
      throw error;
    }
    const problem = await install(packages);
    return await now(code ? "updated" : "current", [code ? `from ${from}` : "", problem].filter(Boolean).join("; "));
  } catch (error) {
    if (error instanceof Held) return await now("held", error.message);
    const detail = limit.signal.aborted
      ? `the update did not finish within ${world.limitMs / 1000} seconds`
      : error instanceof Unknown ? error.message : "the update failed";
    return await now("unknown", detail);
  } finally {
    clearTimeout(timer);
  }
}

/** One line for bash. A field that is empty is a dash: `read` would fold two tabs into one. */
export const updateLine = ({ state, version, commit, detail }: HarnessUpdate): string =>
  [state, version, commit, detail].map((field) => field.replaceAll(/\p{Cc}/gu, " ") || "-").join("\t");

async function main(argv: string[]): Promise<number> {
  let home: string | undefined;
  try {
    home = parseArgs({ args: argv, options: { home: { type: "string" } } }).values.home;
  } catch {
    // Said below.
  }
  if (!home) {
    console.error("usage: harness-update.ts --home <dir>");
    return 2;
  }
  stopGitsOnSignal();
  console.log(updateLine(await updateHome(home)));
  return 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
