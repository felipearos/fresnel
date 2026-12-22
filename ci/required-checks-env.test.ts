/**
 * The list of required checks a loop started with, `RALPH_REQUIRED_CHECKS`, is
 * read once, in `ci/check-reading.ts` (#608), pinned statically in the manner
 * of `ci/check-table.test.ts`.
 *
 * That list goes stale the moment the base branch changes `requiredChecks`. A
 * module that reads it for itself waits on a check that no longer reports, so
 * it asks `requiredFromBase`, which reads the base branch first.
 *
 * A read is a property access, an element access with the name as a literal, or
 * a destructuring. A comment, a prompt that names the variable and the
 * `export` line `loop/project-config.ts` prints are none of these.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

const HOME = "ci/check-reading.ts";

const VARIABLE = "RALPH_REQUIRED_CHECKS";

/** `dashboard/` is another process that may not import the harness, and `fake-gh/` plays GitHub. */
const SKIPPED_FOLDERS: readonly string[] = ["dashboard", "fake-gh"];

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

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** Is this object literal the left side of an assignment, so that its keys are read rather than written? */
function isPattern(literal: ts.Node): boolean {
  let node = literal;
  while (ts.isObjectLiteralExpression(node.parent) || ts.isArrayLiteralExpression(node.parent) || ts.isPropertyAssignment(node.parent)) {
    node = node.parent;
  }
  return isAssignment(node.parent) && node.parent.left === node;
}

/** The key a node takes from an object, when it takes one by a name written in the source. */
function keyRead(node: ts.Node): string | null {
  const literal = (name: ts.Node | undefined): string | null => {
    if (name === undefined) return null;
    if (ts.isComputedPropertyName(name)) return literal(name.expression);
    return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : null;
  };
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    // Setting or deleting the variable for a child is not reading it.
    if (isAssignment(node.parent) && node.parent.left === node) return null;
    if (ts.isDeleteExpression(node.parent)) return null;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
  }
  if (ts.isBindingElement(node)) return ts.isObjectBindingPattern(node.parent) ? literal(node.propertyName ?? node.name) : null;
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) return isPattern(node.parent) ? literal(node.name) : null;
  return null;
}

/** The line of every read of the variable in a source. */
function startupListReads(source: string): number[] {
  // Parsing every source is slow on a loaded host, and few of them name it.
  if (!source.includes(VARIABLE)) return [];
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (keyRead(node) === VARIABLE) lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

const readRepo = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("the startup list of required checks (#608)", () => {
  it("is read in ci/check-reading.ts alone", () => {
    const modules = sourceModules();
    // The scan reaches the readers that once had their own copy, and the module that prints the export line.
    for (const module of [HOME, "ci/bk-log.ts", "claims/host-lease.ts", "ci-doctor/scan.ts", "loop/project-config.ts"]) {
      expect(modules).toContain(module);
    }
    expect(modules.filter((path) => /^(dashboard|fake-gh)\//.test(path))).toEqual([]);
    const reads = modules
      .filter((path) => path !== HOME)
      .flatMap((path) => startupListReads(readRepo(path)).map((line) => `${path}:${line}`));
    expect(reads, `ask requiredFromBase in ${HOME} for the required checks instead of reading ${VARIABLE}`).toEqual([]);
  });

  it("finds the read in its home", () => {
    // The detector on the real thing: a read it cannot see must fail here, not
    // pass the scan above by matching nothing.
    expect(startupListReads(readRepo(HOME))).not.toEqual([]);
  });

  it("is not taken through requiredFromEnv either", () => {
    // The exported helper is the same stale list. The CI wait's argument
    // parser starts from it, and `resolveRequired` then replaces it.
    const callers = sourceModules().filter((path) => path !== HOME && /\brequiredFromEnv\b/.test(readRepo(path)));
    expect(callers, `ask requiredFromBase in ${HOME} instead`).toEqual(["ci/pr-wait.ts"]);
  });

  it.each<[string, string, number[]]>([
    ["a property access", "const list = process.env.RALPH_REQUIRED_CHECKS;", [1]],
    ["an optional access", 'const list = env?.RALPH_REQUIRED_CHECKS ?? "";', [1]],
    ["an element access", 'const list = env["RALPH_REQUIRED_CHECKS"];', [1]],
    ["an element access in single quotes", "const list = env['RALPH_REQUIRED_CHECKS'];", [1]],
    ["a destructuring", "const { RALPH_REQUIRED_CHECKS } = process.env;", [1]],
    ["a renamed destructuring", 'const { RALPH_REQUIRED_CHECKS: list = "" } = env;', [1]],
    ["a quoted destructuring", 'const { "RALPH_REQUIRED_CHECKS": list } = env;', [1]],
    ["a parameter's destructuring", "function read({ RALPH_REQUIRED_CHECKS }: NodeJS.ProcessEnv) {}", [1]],
    ["a destructuring assignment", "let list;\n({ RALPH_REQUIRED_CHECKS: list } = env);", [2]],
    ["a template's expression", "const line = `checks: ${env.RALPH_REQUIRED_CHECKS}`;", [1]],
    ["the right side of an assignment", "child.RALPH_REQUIRED_CHECKS = env.RALPH_REQUIRED_CHECKS;", [1]],
    ["two reads", 'const a = env.RALPH_REQUIRED_CHECKS;\nconst b = env["RALPH_REQUIRED_CHECKS"];', [1, 2]],
  ])("flags %s", (_what, source, lines) => {
    expect(startupListReads(source)).toEqual(lines);
  });

  it.each([
    ["a comment", "// env.RALPH_REQUIRED_CHECKS is the startup list\nconst none = 1;"],
    ["a prompt that names it", 'const text = "`RALPH_REQUIRED_CHECKS`, the list exported at loop startup";'],
    ["the export line", "const line = `export RALPH_REQUIRED_CHECKS=${shellQuote(names)}`;"],
    ["a child's environment", 'const env = { ...base, RALPH_REQUIRED_CHECKS: "test" };'],
    ["setting it", 'env.RALPH_REQUIRED_CHECKS = "test";'],
    ["deleting it", "delete env.RALPH_REQUIRED_CHECKS;"],
    ["another variable", "const list = env.RALPH_REQUIRED_CHECKS_FILE;"],
  ])("passes %s", (_what, source) => {
    expect(startupListReads(source)).toEqual([]);
  });
});
