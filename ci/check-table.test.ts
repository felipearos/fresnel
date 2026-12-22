/**
 * Which check conclusions count as failed is written once, in
 * `ci/check-reading.ts` (#607), pinned statically in the manner of
 * `loop/gate-imports.test.ts`.
 *
 * A second list of them drifts from the first, and then two parts of the
 * harness disagree on whether one commit is red. A module that needs the
 * answer reads the checks through `readPullRequest` or `readCommitChecks`.
 *
 * What gives a copy away is an array, or an object's keys, holding GitHub's
 * `failure` beside another failed conclusion. Buildkite's job states are spelled `failed` and
 * `canceled`, so a list of those is not one.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

const HOME = "ci/check-reading.ts";

/** Reads the conclusions of GitHub Actions jobs, to find a log or a re-run. A job is not a check. */
const JOBS = "ci/gh-actions-log.ts";

/**
 * `dashboard/` is another process that may not import the harness, held to
 * these rules by its own parity test. `fake-gh/` plays GitHub, so it has to
 * spell the conclusions out.
 */
const SKIPPED_FOLDERS: readonly string[] = ["dashboard", "fake-gh"];

const OTHER_FAILURES: readonly string[] = ["cancelled", "timed_out", "action_required", "startup_failure", "stale"];

/** Every non-test `.ts` source the rule covers, as repo paths. */
function sourceModules(dir = ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_FOLDERS.includes(relative(ROOT, path)) ? [] : sourceModules(path);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
    return [relative(ROOT, path)];
  });
}

/** The line of every array or object literal in a source that lists failed check conclusions. */
function failureTables(source: string): number[] {
  // Parsing every source is slow on a loaded host, and few of them say the word.
  if (!/failure/i.test(source)) return [];
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
      const names: readonly (ts.Node | undefined)[] = ts.isArrayLiteralExpression(node)
        ? node.elements
        : node.properties.map((property) => property.name);
      const held = names.flatMap((name) =>
        name !== undefined && (ts.isStringLiteralLike(name) || ts.isIdentifier(name)) ? [name.text.toLowerCase()] : [],
      );
      if (held.includes("failure") && held.some((name) => OTHER_FAILURES.includes(name))) {
        lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

const readRepo = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("the table of failed check conclusions (#607)", () => {
  it("is written in ci/check-reading.ts alone", () => {
    const modules = sourceModules();
    // The scan reaches the folders it must, and leaves out the ones it must not.
    for (const module of [HOME, JOBS, "loop/backoff.ts", "ci-doctor/scan.ts"]) expect(modules).toContain(module);
    expect(modules.filter((path) => /^(dashboard|fake-gh)\//.test(path))).toEqual([]);
    const copies = modules
      .filter((path) => path !== HOME && path !== JOBS)
      .flatMap((path) => failureTables(readRepo(path)).map((line) => `${path}:${line}`));
    expect(copies, `ask ${HOME} what the checks say instead of listing failed conclusions again`).toEqual([]);
  });

  it("finds the one table in its home", () => {
    // The detector on the real thing: a rewrite it cannot see must fail here,
    // not pass the scan above by matching nothing.
    expect(failureTables(readRepo(HOME))).toHaveLength(1);
  });

  it.each<[string, string, number[]]>([
    ["upper case", 'const RED = new Set(["FAILURE", "TIMED_OUT"]);', [1]],
    ["lower case", 'const RED = new Set(["failure", "cancelled"]);', [1]],
    ["single quotes", "const RED = ['stale', 'failure'];", [1]],
    ["several lines", '// Red.\nconst RED = new Set([\n  "failure", // it ran\n  // nobody approved it\n  "action_required",\n]);', [2]],
    ["no variable", 'if (["failure", "startup_failure"].includes(state)) stop();', [1]],
    ["an object's keys", 'const STATE = { failure: "fail", "timed_out": "fail" };', [1]],
    ["two tables", 'const A = ["failure", "stale"];\nconst B = ["CANCELLED", "FAILURE"];', [1, 2]],
  ])("flags a table in %s", (_what, source, lines) => {
    expect(failureTables(source)).toEqual(lines);
  });

  it.each([
    ["Buildkite's job states", 'const FAILED = new Set(["failed", "timed_out", "canceled", "expired", "errored"]);'],
    ["a commit status's states", 'const RED = ["failure", "error"];'],
    ["failure alone", 'const RED = ["failure"];'],
    ["other conclusions without failure", 'const GONE = ["cancelled", "stale"];'],
    ["two arrays that hold one each", 'const A = ["failure"];\nconst B = ["cancelled"];'],
    ["a comment", '// ["failure", "cancelled"]\nconst none: string[] = [];'],
  ])("passes %s", (_what, source) => {
    expect(failureTables(source)).toEqual([]);
  });
});
