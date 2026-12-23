#!/usr/bin/env bun
/**
 * Which open pull request's migration goes next, when more than one adds one.
 *
 * Why it exists: loggd, 2026-12-22. Migrations are numbered in one sequence and
 * applied to production one at a time, so of two open pull requests that add
 * one, only one can be right about its number. PR #5637 lost that race twice in
 * a day. It parked on the PR ahead of it, as it should, and woke when that PR
 * merged, but nothing knew that a third PR, #5223, was waiting for the same
 * number. Both renumbered to 0122 within a minute, #5223's was applied,
 * and #5637 spent an hour of CI to learn it.
 *
 * So the pull requests that add a migration form a lane, in one total order:
 *
 *   1. a migration production already has (`migration-applied`), since nothing
 *      else can be numbered until it merges;
 *   2. the lowest number the pull request needs. A number the base branch has
 *      taken since is spent, and that pull request needs the next free one;
 *   3. the lowest pull request number.
 *
 * The order is total, so at any moment two pull requests never wait on each
 * other. It changes as pull requests merge, so it is read off GitHub every time
 * and stored nowhere: a wait in it is parked as `migration-lane`, never as a
 * reference to the PR that was ahead, or two old answers could deadlock.
 *
 * A pull request nobody is moving holds nobody back: one a person put on
 * `hold`, or one untouched for STALE_DRAFT_HOURS as a draft or
 * STALE_READY_HOURS when ready, unless production already has its migration.
 *
 * On only for a project that names its `migrationsDir`. Anything unread is "no
 * answer", and the caller goes on as it did before this module (house rule 1).
 *
 *   migration-lane.ts [--pr N]
 *
 * Whether a migration that pull request numbers now would be next; without
 * --pr, one that has no pull request yet. Exit 0: go, or it cannot be told. 3: wait, with
 * the pull request ahead on stdout as `#n`. 64: usage.
 */
import { spawnSync } from "node:child_process";
import { posix } from "node:path";

import { readProjectRepo } from "../loop/backoff";
import { loadProjectConfig } from "../loop/project-config";
import { HOLD_LABEL } from "./park-store";

/** `loop/migration-applied.ts`'s `APPLIED_LABEL`; spelled here so the park store's readers do not load the tracker for it. */
export const APPLIED_LABEL = "migration-applied";

export const STALE_DRAFT_HOURS = 48;
export const STALE_READY_HOURS = 168;
export const WAIT_EXIT = 3;

export interface LanePr {
  number: number;
  isDraft: boolean;
  updatedAt: string;
  labels: string[];
  files: string[];
}

/** The number a migration file's name starts with, or null for any other file. */
export function migrationNumber(path: string, dir: string): number | null {
  if (posix.dirname(path) !== posix.normalize(dir).replace(/\/$/, "")) return null;
  const found = /^(\d+)_.+\.sql$/.exec(posix.basename(path));
  return found === null ? null : Number(found[1]);
}

/** The lowest number `pr` needs, or null when it adds no migration. */
function needs(pr: LanePr, dir: string, base: ReadonlySet<string>, taken: number): number | null {
  const numbers = pr.files
    // An edit to a migration the base branch has is not a new one.
    .filter((file) => !base.has(file))
    .map((file) => migrationNumber(file, dir))
    .filter((number): number is number => number !== null)
    .map((number) => (number > taken ? number : taken + 1));
  return numbers.length === 0 ? null : Math.min(...numbers);
}

/**
 * The open pull requests whose migrations go before `pr`'s, first to go first;
 * empty when it may go. `joining` asks for a migration not written yet: one
 * whose `pr` is null, or adds none so far, is then behind every other.
 */
export function laneAhead(pr: number | null, prs: LanePr[], dir: string, baseFiles: string[], now: string, joining = pr === null): number[] {
  const taken = Math.max(0, ...baseFiles.map((file) => migrationNumber(file, dir) ?? 0));
  const base = new Set(baseFiles);
  const lane = prs.flatMap((each) => {
    const need = needs(each, dir, base, taken);
    if (need === null) return [];
    const has = (name: string): boolean => each.labels.some((label) => label.toLowerCase() === name);
    const applied = has(APPLIED_LABEL);
    // An unreadable date is NaN, which is not older: the pull request counts.
    const stale = Date.parse(now) - Date.parse(each.updatedAt) > (each.isDraft ? STALE_DRAFT_HOURS : STALE_READY_HOURS) * 3_600_000;
    if (each.number !== pr && !applied && (has(HOLD_LABEL) || stale)) return [];
    return [{ number: each.number, need, applied }];
  });
  lane.sort((a, b) => Number(b.applied) - Number(a.applied) || a.need - b.need || a.number - b.number);
  const order = lane.map((each) => each.number);
  const at = pr === null ? -1 : order.indexOf(pr);
  // Not in the lane (merged, or it adds no migration): nothing to wait for, unless it is about to add one.
  return at === -1 ? (joining ? order : []) : order.slice(0, at);
}

/* --------------------------------------------------------------------------
 * The real reads.
 * ----------------------------------------------------------------------- */

/** `migrationsDir`, or null when the project has none or its config cannot be read. */
export function migrationsDirOf(cwd: string): string | null {
  try {
    return loadProjectConfig(cwd).migrationsDir ?? null;
  } catch {
    return null;
  }
}

function gh(args: string[], env: Record<string, string | undefined>, cwd: string): string {
  const out = spawnSync("gh", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  const what = `gh ${args.slice(0, 2).join(" ")}`;
  if (out.error) throw new Error(`${what}: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`${what} exited ${out.status ?? out.signal}: ${(out.stderr ?? "").trim()}`);
  return out.stdout;
}

function ghList(args: string[], env: Record<string, string | undefined>, cwd: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(gh(args, env, cwd));
  if (!Array.isArray(parsed)) throw new Error(`gh ${args.slice(0, 2).join(" ")} printed no list`);
  return parsed as Record<string, unknown>[];
}

const names = (rows: unknown, key: string): string[] => {
  if (!Array.isArray(rows)) throw new Error(`a pull request came without its ${key}s`);
  return rows.map((row) => String((row as Record<string, unknown>)[key]));
};

/** `laneAhead` over GitHub as it is now. Throws when it cannot be read. */
export function readLaneAhead(pr: number | null, dir: string, env: Record<string, string | undefined>, cwd: string, joining?: boolean): number[] {
  const repo = readProjectRepo(cwd);
  if (repo === null) throw new Error("the project config names no repo");
  const branch = env.RALPH_BASE_BRANCH?.trim() || "main";
  // `gh pr list` stops at 100 files a PR, and a migration past them would read as none.
  const filesOf = (row: Record<string, unknown>): string[] => {
    const listed = names(row.files, "path");
    if (Number(row.changedFiles) <= listed.length) return listed;
    return gh(["api", "--paginate", `repos/${repo}/pulls/${Number(row.number)}/files?per_page=100`, "--jq", ".[].filename"], env, cwd).split("\n").filter(Boolean);
  };
  const prs = ghList(["pr", "list", "-R", repo, "--state", "open", "--limit", "200", "--json", "number,isDraft,updatedAt,labels,baseRefName,changedFiles,files"], env, cwd)
    // A PR into another branch numbers against that branch.
    .filter((row) => row.baseRefName === branch)
    .map((row): LanePr => ({
      number: Number(row.number),
      isDraft: row.isDraft === true,
      updatedAt: String(row.updatedAt),
      labels: names(row.labels, "name"),
      files: filesOf(row),
    }));
  // Read off GitHub, not `origin/<base>`: a park wakes on a merge this checkout has not fetched.
  const base = ghList(["api", `repos/${repo}/contents/${dir}?ref=${encodeURIComponent(branch)}`], env, cwd);
  return laneAhead(pr, prs, dir, names(base, "path"), new Date().toISOString(), joining);
}

export function main(argv: string[], env: Record<string, string | undefined> = process.env, cwd = process.cwd()): number {
  const [name, value, ...rest] = argv;
  if (rest.length > 0 || (name !== undefined && (name !== "--pr" || !/^[1-9]\d*$/.test(value ?? "")))) {
    console.error("usage: migration-lane.ts [--pr N]");
    return 64;
  }
  const dir = migrationsDirOf(cwd);
  if (dir === null) return 0;
  try {
    const ahead = readLaneAhead(value === undefined ? null : Number(value), dir, env, cwd, true).at(-1);
    if (ahead === undefined) return 0;
    console.log(`#${ahead}`);
    return WAIT_EXIT;
  } catch (error) {
    console.error(`migration-lane: cannot be told, so nothing waits: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
