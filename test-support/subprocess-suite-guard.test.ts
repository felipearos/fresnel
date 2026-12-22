// @vitest-environment node
/**
 * A test file that imports `child_process` calls `subprocessSuite` (house
 * rule 4 in AGENTS.md, #774). A suite that starts a process only through a
 * module it imports is not seen here, and has to make the call unprompted.
 *
 * Without the call its tests sit under Vitest's 5 s default, which they meet
 * on an idle host and miss on one that runs other loops: the file passes
 * review, then fails every loop's `test` gate at night. Nothing in the file
 * looks wrong, so the rule is read off the whole tree here.
 *
 * Decided on the syntax tree: several suites hold `child_process` or
 * `subprocessSuite` in the text of a fixture, which is neither an import nor
 * a call.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { subprocessSuite } from "./test-timeouts";

subprocessSuite("lists the repository's test files with git");

const ROOT = dirname(__dirname);

/** Every test file, tracked or new and unignored, that is still on disk. */
const testFiles = (): string[] =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.test.ts"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "" && existsSync(join(ROOT, path)));

const isChildProcess = (node: ts.Node | undefined): boolean =>
  node !== undefined && ts.isStringLiteralLike(node) && /^(node:)?child_process$/.test(node.text);

/** Does an import of this clause survive to run time? A missing clause is a side-effect import, which does. */
function bindsValue(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name !== undefined) return true;
  const bindings = clause.namedBindings;
  if (bindings === undefined) return false;
  return ts.isNamespaceImport(bindings) || bindings.elements.some((element) => !element.isTypeOnly);
}

/** Is this statement a `subprocessSuite(...)` call? Only one at module level counts: inside a test it comes after the timeout is set. */
const declaresBudget = (node: ts.Statement): boolean =>
  ts.isExpressionStatement(node) &&
  ts.isCallExpression(node.expression) &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "subprocessSuite";

/** Does this source import `child_process` for its values and never call `subprocessSuite` at module level? */
function lacksBudget(source: string): boolean {
  // Parsing every suite is slow on a loaded host, and many never say the word.
  if (!source.includes("child_process")) return false;
  const file = ts.createSourceFile("source.test.ts", source, ts.ScriptTarget.Latest);
  if (file.statements.some(declaresBudget)) return false;
  let imports = false;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (isChildProcess(node.moduleSpecifier) && bindsValue(node.importClause)) imports = true;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      // `typeof import(...)` is an import type node, not a call, so it never gets here.
      if (isChildProcess(node.arguments[0])) imports = true;
    }
    if (!imports) ts.forEachChild(node, visit);
  };
  visit(file);
  return imports;
}

describe("a test file that starts processes", () => {
  it("calls subprocessSuite", () => {
    const files = testFiles();
    // The listing reaches the root, a folder and a nested one, so an empty answer is not a pass.
    for (const file of ["end-to-end.test.ts", "test-support/subprocess-suite-guard.test.ts", "dashboard/remote/wake.test.ts"]) {
      expect(files).toContain(file);
    }
    expect(
      files.filter((path) => lacksBudget(readFileSync(join(ROOT, path), "utf8"))),
      'these files import child_process under Vitest\'s 5 s default: call subprocessSuite("<what it spawns>") from test-support/test-timeouts.ts right after the imports',
    ).toEqual([]);
  });

  it.each<[string, string]>([
    ["a named import", 'import { spawn } from "node:child_process";'],
    ["the bare module name", 'import { spawn } from "child_process";'],
    ["a default import", 'import cp from "node:child_process";'],
    ["a namespace import", 'import * as cp from "node:child_process";'],
    ["one value among types", 'import { type ChildProcess, spawn } from "node:child_process";'],
    ["a side-effect import", 'import "node:child_process";'],
    ["a dynamic import", 'const cp = await import("node:child_process");'],
    ["a dynamic import inside a test", 'it("x", async () => { await import("child_process"); });'],
  ])("is seen by %s", (_name, source) => {
    expect(lacksBudget(source)).toBe(true);
    expect(lacksBudget(`${source}\nsubprocessSuite("runs git");`)).toBe(false);
  });

  it.each<[string, string]>([
    ["a type-only import", 'import type { ChildProcess } from "node:child_process";'],
    ["named bindings that are all types", 'import { type ChildProcess, type SpawnOptions } from "node:child_process";'],
    ["typeof import(...)", 'type Cp = typeof import("node:child_process");'],
    ["a string", "const fixture = 'import { spawn } from \"node:child_process\";';"],
    ["a comment", '// import { spawn } from "node:child_process";'],
    ["another module", 'import { spawn } from "./fake-child_process";'],
  ])("is not taken from %s", (_name, source) => {
    expect(lacksBudget(source)).toBe(false);
  });

  it.each<[string, string]>([
    ["a string", "const fixture = 'subprocessSuite(\"runs git\")';"],
    ["a comment", '// subprocessSuite("runs git");'],
    ["a call inside a test", 'it("x", () => { subprocessSuite("runs git"); });'],
    ["an import alone", 'import { subprocessSuite } from "./test-timeouts";'],
  ])("is not excused by subprocessSuite in %s", (_name, mention) => {
    expect(lacksBudget(`import { spawn } from "node:child_process";\n${mention}`)).toBe(true);
  });
});
