// @vitest-environment node
/**
 * `loop/locked-file.ts` is the one harness module that makes a lock file
 * (#1257), pinned statically in the manner of `tracker/one-gh-runner.test.ts`.
 *
 * Each store that wrote its own lock got some of it wrong: one gave up before
 * a dead writer's lock was old enough to break, another deleted the lock of
 * whoever had just broken the same one. The modules on the list below hold a
 * lock of another kind, which that module's rules do not fit.
 *
 * What counts is a file opened exclusively, by Node's flag or by `O_EXCL`. Out
 * of its sight: a lock made with `mkdir` or `link`, a flag put together at run
 * time or given as a number, and a lock taken in a shell script. A
 * `COPYFILE_EXCL` copy is no lock and does not count.
 *
 * `dashboard/` is left out on purpose: it may not import harness code (house
 * rule 3), and `projects/project-list-lock.test.ts` holds its one lock to the
 * same rules.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { RALPH_HOME } from "./paths";

const LOCKED_FILE = "loop/locked-file.ts";

/** The modules that may open a file exclusively beside it, each with its reason. */
const EXCEPTIONS: Record<string, string> = {
  "frontier/next-tasks.ts": "the claim lock is held across network reads, so it asks whether its holder is alive and not how old the lock is",
  "claims/claim-lease.ts": "takes that same claim lock for the leases, so it keeps to its rules",
  "reviewer/review.ts": "one review run of a head at a time, for as long as the panel takes: a second one is refused and does not wait",
  "evals/evals-proposals.ts": "one re-judge of a proposal at a time, for as long as the judge takes: a second one is refused and does not wait",
  "triage/gate.ts": "one hand-off, split-spec or re-queue pass at a time: a gate that finds another at it skips its own",
  "automations/automations.ts": "a tick goes through every recorded run under it, so it is broken when its holder is gone or after a minute, not after seconds",
  "records/journal-cache.ts": "gives up early on purpose and reads git itself: a miss costs one read",
};

/** Node's open flags that fail when the file is there. */
const EXCLUSIVE = new Set(["wx", "xw", "wx+", "xw+", "ax", "xa", "ax+", "xa+"]);

/** Cheap, and wider than the rule: parsing every module would be slow on a loaded host. */
const MAY_OPEN = /O_EXCL|["'`](?:wx|xw|ax|xa)\+?["'`]/;

/** Parsed, never matched as text: a comment may name a flag without using it. */
function opensExclusively(file: string, source: string): boolean {
  if (!MAY_OPEN.test(source)) return false;
  const visit = (node: ts.Node): boolean =>
    (ts.isStringLiteralLike(node) && (EXCLUSIVE.has(node.text) || node.text === "O_EXCL")) ||
    (ts.isIdentifier(node) && node.text === "O_EXCL") ||
    ts.forEachChild(node, visit) === true;
  return visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest));
}

/** Every non-test source of the harness, as repo paths. */
function harnessModules(dir = RALPH_HOME): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    const name = relative(RALPH_HOME, path);
    if (entry.isDirectory()) return name === "dashboard" ? [] : harnessModules(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) ? [name] : [];
  });
}

const ALLOWED = [LOCKED_FILE, ...Object.keys(EXCEPTIONS)];

/** What breaks the rule in `sources` (repo path → text), one line for each file. */
function problems(sources: Record<string, string>): string[] {
  const opening = Object.keys(sources).filter((path) => opensExclusively(path, sources[path] ?? ""));
  return [
    ...opening
      .filter((path) => !ALLOWED.includes(path))
      .map((path) => `${path} makes a lock file of its own: use withFileLock or changeLocked from ${LOCKED_FILE}`),
    ...ALLOWED.filter((path) => !opening.includes(path)).map((path) => `${path} no longer opens a file exclusively: take it off the list`),
  ];
}

const ALLOWED_SOURCES = Object.fromEntries(ALLOWED.map((path) => [path, 'openSync(lock, "wx")']));

describe("the one lock file", () => {
  it("is made by no other harness module, but for the exceptions", () => {
    const sources = Object.fromEntries(harnessModules().map((path) => [path, readFileSync(join(RALPH_HOME, path), "utf8")]));
    expect(problems(sources)).toEqual([]);
  });

  it.each([
    'openSync(lock, "wx", 0o600)',
    'writeFileSync(lock, token, { flag: "wx" })',
    "await open(lock, 'ax+')",
    "openSync(lock, `xw`)",
    'const flag = mine ? "w" : "wx+";',
    "openSync(lock, constants.O_CREAT | constants.O_EXCL)",
    'openSync(lock, constants["O_EXCL"])',
    'import { O_EXCL as only } from "node:constants";',
  ])("names a file that opens one exclusively: %s", (source) => {
    expect(problems({ ...ALLOWED_SOURCES, "acme/store.ts": source })).toEqual([
      `acme/store.ts makes a lock file of its own: use withFileLock or changeLocked from ${LOCKED_FILE}`,
    ]);
  });

  it.each([
    '// openSync(lock, "wx") was here',
    '/** Opened with `wx` and O_EXCL. */\nexport const a = 1;',
    'openSync(temp, "w")',
    'throw new Error("the \'wx\' flag and O_EXCL are not for you");',
    "copyFileSync(from, to, constants.COPYFILE_EXCL)",
    'withFileLock(`${path}.lock`, change)',
  ])("passes what opens none: %s", (source) => {
    expect(problems({ ...ALLOWED_SOURCES, "acme/store.ts": source })).toEqual([]);
  });

  it.each(Object.keys(EXCEPTIONS))("fails when %s needs its exception no more", (path) => {
    expect(problems({ ...ALLOWED_SOURCES, [path]: '// "wx" once' })).toEqual([`${path} no longer opens a file exclusively: take it off the list`]);
  });
});
