#!/usr/bin/env bun
/**
 * The newest journal entries, for a loop's orientation step.
 *
 *     bun "$RALPH_HOME/records/journal-read.ts" recent [--count 8]
 *
 * Every prompt used to read the journal with its own `git -C "$RALPH_HOME"`
 * pipeline against the harness's `origin/main`. Since `journal.branch` a
 * project's entries may live on a branch of the project's own repository
 * instead, and one reader that resolves that (`records/journal-home.ts`) is how the
 * prompts cannot drift from the publisher.
 *
 * It fetches the one ref first, bounded, because these are every loop's
 * entries and the point is to see the one another loop wrote an hour ago. A
 * failed fetch still prints what the last fetch left: a stale journal is
 * worth reading, and a loop must never stop over it.
 *
 * One fetch serves every loop of the host for FRESH_MS: they read the same ref
 * of the same clone, and the fetch was nearly all of a read's 3 seconds. An
 * entry published from this host is on the ref at once, by its push; only one
 * from another host can be that much late.
 */
import { spawnSync } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { journalLocation } from "./journal-home";
import { harnessJournalReader } from "../loop/observe";
import { projectRoot } from "../loop/paths";

const DEFAULT_COUNT = 8;
const FETCH_TIMEOUT_MS = 30_000;
/** How long a fetch of the journal's ref counts as current. */
export const FRESH_MS = 5 * 60_000;

/** The mark of the last fetch of `branch`, beside the refs it updated; null when git cannot say where that is. */
function fetchMark(home: string, branch: string): string | null {
  const out = spawnSync("git", ["-C", home, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: FETCH_TIMEOUT_MS });
  const common = out.status === 0 ? out.stdout.trim() : "";
  return common === "" ? null : join(common, `ralph-journal-fetched-${encodeURIComponent(branch)}`);
}

/** Whether `mark` was written in the last FRESH_MS. One from the future is a clock that moved, and says nothing. */
function isFresh(mark: string | null, nowMs: number): boolean {
  if (mark === null) return false;
  try {
    const age = nowMs - statSync(mark).mtimeMs;
    return age >= 0 && age < FRESH_MS;
  } catch {
    return false;
  }
}

function refresh(home: string, branch: string, ref: string): void {
  const mark = fetchMark(home, branch);
  if (isFresh(mark, Date.now())) return;
  const fetched = spawnSync("git", ["-C", home, "fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/${ref}`], {
    timeout: FETCH_TIMEOUT_MS,
    stdio: "ignore",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  // Only a fetch that worked: after a failed one the next reader tries again.
  if (fetched.status !== 0 || mark === null) return;
  try {
    writeFileSync(mark, "");
  } catch {
    // Without the mark the next read fetches, as every read used to.
  }
}

export function main(args: string[], env: Record<string, string | undefined> = process.env): number {
  if (args[0] !== "recent") {
    process.stderr.write("usage: journal-read.ts recent [--count <n>]\n");
    return 2;
  }
  const at = args.indexOf("--count");
  const raw = at < 0 ? DEFAULT_COUNT : Number(args[at + 1]);
  const count = Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_COUNT;
  const root = projectRoot(process.cwd(), env);
  const place = journalLocation(root, env);
  refresh(place.home, place.branch, place.ref);
  const entries = harnessJournalReader(root, place.projectSide ? undefined : place.home, env)().slice(-count);
  if (entries.length === 0) {
    process.stdout.write(`(no journal entries yet on ${place.ref} of ${place.home})\n`);
    return 0;
  }
  for (const entry of entries) process.stdout.write(`\n=== ${entry.name}\n${entry.body}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
