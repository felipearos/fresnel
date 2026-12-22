/// <reference types="node" />
// The UI tsconfig carries no Node types; this test alone reads files from disk.
/**
 * The guard for #615: the loop page's body is keyed by its project and loop,
 * so moving to another loop mounts a fresh `LoopDetail` and no pending
 * command, answer or typed reason crosses over. The key holds nothing else: a
 * polled value in it would remount the page, and drop what the operator is
 * typing, on every poll. The component cannot be rendered in node, so this
 * reads the source, through the TypeScript parser: a comment or a `>` inside a
 * prop's braces cannot fool it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("./app.tsx", import.meta.url));

/** Whether a key is a template of exactly `project` and `name`, with a separator so two pairs cannot spell one key. */
function isLoopKey(key: ts.Expression | undefined): boolean {
  if (key === undefined || !ts.isTemplateExpression(key) || key.templateSpans.length !== 2) return false;
  const values = key.templateSpans.map(({ expression }) => (ts.isIdentifier(expression) ? expression.text : ""));
  return values.sort().join() === "name,project" && key.templateSpans[0]!.literal.text !== "";
}

/** Every `<LoopDetail>` element in the source, by line, and whether its key names its loop and nothing else. */
function loopDetails(source: string): { line: number; keyed: boolean }[] {
  const file = ts.createSourceFile("app.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { line: number; keyed: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(file) === "LoopDetail") {
      const key = node.attributes.properties
        .filter(ts.isJsxAttribute)
        .find((attribute) => attribute.name.getText(file) === "key")?.initializer;
      found.push({
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        keyed: isLoopKey(key !== undefined && ts.isJsxExpression(key) ? key.expression : undefined),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("loop page key guard", () => {
  it("refuses an element with no key, or with one only in a comment", () => {
    expect(loopDetails("const a = <LoopDetail project={project} name={name} />;")).toEqual([{ line: 1, keyed: false }]);
    expect(loopDetails("const a = <LoopDetail /* key={`${project}/${name}`} */ name={name} />;")).toEqual([
      { line: 1, keyed: false },
    ]);
    expect(loopDetails("const a = (\n  <LoopDetail\n    // key={`${project}/${name}`}\n    name={name}\n  />\n);")).toEqual([
      { line: 2, keyed: false },
    ]);
  });

  it("refuses a key that misses the project or the loop, or holds another value", () => {
    for (const key of ["name", "project", "feed.at", "`${project}/${feed.at}`", "`${project}/${name}/${feed.at}`", "`${project}${name}`"]) {
      expect(loopDetails(`const a = <LoopDetail key={${key}} name={name} />;`), key).toEqual([{ line: 1, keyed: false }]);
    }
  });

  it("accepts the right key, spread over lines and after a prop that holds a `>`", () => {
    const source = "const a = (\n  <LoopDetail\n    onSent={() => (n > 1 ? refresh() : null)}\n    key={`${project}/${name}`}\n    name={name}\n  />\n);";
    expect(loopDetails(source)).toEqual([{ line: 2, keyed: true }]);
    expect(loopDetails("const a = <LoopDetail key={`${project}/${name}`}>x</LoopDetail>;")).toEqual([{ line: 1, keyed: true }]);
  });

  it("does not mistake another component or a commented element for it", () => {
    expect(loopDetails("const a = <LoopDetailLoading name={name} />;")).toEqual([]);
    expect(loopDetails("// <LoopDetail name={name} />\nconst a = 1;")).toEqual([]);
  });

  it("keys every LoopDetail in app.tsx by its project and loop", () => {
    const found = loopDetails(readFileSync(APP, "utf8"));
    expect(found.length).toBeGreaterThan(0);
    const unkeyed = found.filter(({ keyed }) => !keyed).map(({ line }) => `ui/app.tsx:${line}`);
    expect(unkeyed, "Give <LoopDetail> key={`${project}/${name}`} and nothing else (#615)").toEqual([]);
  });
});
