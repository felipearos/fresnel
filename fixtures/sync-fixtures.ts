#!/usr/bin/env bun
/**
 * Refresh `fixtures/loggd/.ralph` from a loggd checkout's `origin/main`, the
 * one-command fix the daily `fixtures/mirror-check.ts` names when the mirror has drifted.
 *
 *   bun fixtures/sync-fixtures.ts                       # ~/loggd
 *   RALPH_MIRROR_SOURCE=/path/to/loggd bun fixtures/sync-fixtures.ts
 *
 * Fetches the checkout's `origin/main` first, then writes upstream bytes
 * verbatim, creates missing files, deletes fixture files that `origin/main` no
 * longer has, and prints each change. Exits 1 and writes nothing when the
 * fetch or a read fails.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { RALPH_HOME } from "../loop/paths";
import { FIXTURE_DIR, MIRROR_DIR, MIRROR_REF, fetchMain, findMirrorSource, git, readTree } from "./fixture-mirror";

function walk(dir: string, root = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path, root) : [relative(root, path)];
  });
}

/** Make `target` the `.ralph/` of `loggd`'s `origin/main`; the exit status. */
export function syncFixtures(loggd: string, target: string): number {
  const stale = fetchMain(loggd);
  if (stale !== null) {
    console.error(stale);
    return 1;
  }
  const upstream = readTree(loggd, MIRROR_DIR);
  if (upstream.files === null) {
    console.error(upstream.reason);
    return 1;
  }
  // Every read before the first write: a read that fails halfway must not
  // leave a mirror that is neither the old one nor the new one.
  const contents = new Map<string, Buffer>();
  for (const [file, blob] of upstream.files) {
    const shown = git(loggd, "cat-file", "blob", blob);
    if (shown.status !== 0) {
      console.error(`could not read ${MIRROR_DIR}/${file}: ${shown.stderr}`);
      return 1;
    }
    contents.set(file, shown.stdout);
  }

  let changed = 0;
  for (const [file, bytes] of contents) {
    const path = join(target, file);
    const current = existsSync(path) ? readFileSync(path) : undefined;
    if (current?.equals(bytes)) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    console.log(`${current === undefined ? "created" : "updated"} ${relative(process.cwd(), path)}`);
    changed += 1;
  }
  for (const file of walk(target)) {
    if (contents.has(file)) continue;
    rmSync(join(target, file));
    console.log(`removed ${relative(process.cwd(), join(target, file))}`);
    changed += 1;
  }
  const from = `${loggd} (${MIRROR_REF})`;
  console.log(changed === 0 ? `fixture already matches ${from}` : `${changed} file(s) synced from ${from}`);
  return 0;
}

if (import.meta.main) {
  const source = findMirrorSource();
  if (source.path === undefined) {
    console.error(source.reason);
    process.exit(1);
  }
  process.exit(syncFixtures(source.path, join(RALPH_HOME, FIXTURE_DIR)));
}
