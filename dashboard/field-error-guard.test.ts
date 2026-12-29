/**
 * A field marked invalid names its error, pinned statically (#644).
 *
 * `aria-invalid` alone tells a screen reader that a field is wrong but not
 * why: the reason is only read out when `aria-describedby` names it. This
 * parses every UI component with the TypeScript compiler and reports each JSX
 * element that carries the first attribute without the second, so comments and
 * class names such as `aria-invalid:border-destructive` cannot fake a hit.
 *
 * The one exemption is a control inside the `Field` of `evals-run-form.tsx`
 * given a `problem`: that component is a `<label>` that holds the error, so
 * the error is already part of the control's name. An `aria-label` or
 * `aria-labelledby` on the control replaces that name, error and all, so it
 * ends the exemption. A bare `<label>` is not exempt, since syntax cannot tell
 * whether the error sits inside it.
 *
 * Known limit: a field that shows an error and never sets `aria-invalid` is not
 * seen.
 *
 * It lives here, not under `ui/`, because it needs node's fs and the UI
 * program deliberately carries no node types.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI_DIR = join(import.meta.dirname, "ui");

/** The home of the label-wrapping `Field`, and how its neighbours import it. */
const FIELD_HOME = "evals-run-form.tsx";
const FIELD_MODULE = "./evals-run-form";

const HINT = "give the error an id and name it in the control's aria-describedby, as UnitField in ui/rules-ui.tsx does";

/** Every non-test `.tsx` source under the UI directory, as a path relative to it. */
function uiSources(dir: string = UI_DIR): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...uiSources(path));
    else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) out.push(relative(UI_DIR, path));
  }
  return out.sort();
}

const parse = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** A node and everything under it, depth first. */
function nodes(root: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

const hasAttribute = (element: ts.JsxOpeningLikeElement, name: string): boolean =>
  element.attributes.properties.some((attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText() === name);

/** Every element of a source that carries `aria-invalid`. */
const invalidElements = (source: ts.SourceFile): ts.JsxOpeningLikeElement[] =>
  nodes(source).filter(ts.isJsxOpeningLikeElement).filter((element) => hasAttribute(element, "aria-invalid"));

/** The names the label-wrapping `Field` goes by in a source: its own in its home, else whatever it is imported as. */
function fieldNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>(source.fileName === FIELD_HOME ? ["Field"] : []);
  for (const node of nodes(source)) {
    if (!ts.isImportSpecifier(node) || (node.propertyName ?? node.name).text !== "Field") continue;
    const from = node.parent.parent.parent.moduleSpecifier;
    if (ts.isStringLiteral(from) && from.text === FIELD_MODULE) names.add(node.name.text);
  }
  return names;
}

/** Whether an element takes its name from a label-wrapping `Field` that is given a `problem`. */
function namedByField(element: ts.JsxOpeningLikeElement, names: Set<string>): boolean {
  if (hasAttribute(element, "aria-label") || hasAttribute(element, "aria-labelledby")) return false;
  // An opening element's parent is its own JsxElement, which is not an ancestor of the control.
  const own: ts.Node = ts.isJsxOpeningElement(element) ? element.parent : element;
  for (let node = own.parent; !ts.isSourceFile(node); node = node.parent) {
    if (!ts.isJsxElement(node)) continue;
    const opening = node.openingElement;
    if (names.has(opening.tagName.getText()) && hasAttribute(opening, "problem")) return true;
  }
  return false;
}

/** Every element marked invalid that does not name its error, as `file:line`. */
function unnamedErrors(source: ts.SourceFile): string[] {
  const names = fieldNames(source);
  return invalidElements(source)
    .filter((element) => !hasAttribute(element, "aria-describedby") && !namedByField(element, names))
    .map((element) => `${source.fileName}:${source.getLineAndCharacterOfPosition(element.getStart(source)).line + 1}`);
}

/** Whether a source's `Field` is an arrow function returning a `<label>` that renders `problem`. */
function fieldLabelsItsProblem(source: ts.SourceFile): boolean {
  const field = nodes(source).filter(ts.isVariableDeclaration).find((node) => node.name.getText() === "Field")?.initializer;
  if (field === undefined || !ts.isArrowFunction(field)) return false;
  const root = ts.isParenthesizedExpression(field.body) ? field.body.expression : field.body;
  if (!ts.isJsxElement(root) || root.openingElement.tagName.getText() !== "label") return false;
  // Rendered as a child: a `problem` that only picks a class name puts no error in the label.
  return root.children.flatMap(nodes).some((node) => ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent) && node.expression !== undefined && ts.isIdentifier(node.expression) && node.expression.text === "problem");
}

const report = (text: string, file = "fixture.tsx"): string[] => unnamedErrors(parse(file, text));
const IMPORT = `import { Field } from "./evals-run-form";\n`;

describe("field error guard fixtures: the check fires", () => {
  it("reports a self-closing and an opening element, by file and line", () => {
    expect(report(`const V = () => (\n  <Input aria-invalid={bad} />\n);`)).toEqual(["fixture.tsx:2"]);
    expect(report(`const V = () => <SelectTrigger aria-invalid><SelectValue /></SelectTrigger>;`)).toEqual(["fixture.tsx:1"]);
  });

  it("reports a control in a bare <label>", () => {
    expect(report(`const V = () => <label>Limit <input aria-invalid={bad} /></label>;`)).toHaveLength(1);
  });

  it("reports a control in a Field with no problem", () => {
    expect(report(`${IMPORT}const V = () => <Field label="Name"><Input aria-invalid={bad} /></Field>;`)).toHaveLength(1);
  });

  it("reports a control in another component called Field, defined or imported", () => {
    const view = `const V = () => <Field problem={why}><Input aria-invalid={bad} /></Field>;`;
    expect(report(`const Field = (props) => <div>{props.children}</div>;\n${view}`)).toHaveLength(1);
    expect(report(`import { Field } from "./add-connector";\n${view}`)).toHaveLength(1);
  });

  it("reports a control in a Field whose own name replaces the label's", () => {
    expect(report(`${IMPORT}const V = () => <Field problem={why}><Input aria-label="Family" aria-invalid={bad} /></Field>;`)).toHaveLength(1);
  });

  it("reports a Field that is itself marked invalid: only its children are exempt", () => {
    expect(report(`${IMPORT}const V = () => <Field problem={why} aria-invalid={bad}><Input /></Field>;`)).toHaveLength(1);
  });
});

describe("field error guard fixtures: what must not be reported", () => {
  it("passes an element that names its error", () => {
    expect(report(`const V = () => <Input aria-invalid={bad} aria-describedby={hintId} />;`)).toEqual([]);
  });

  it("passes a control in the label-wrapping Field, at home, imported or renamed", () => {
    const view = `const V = () => <Field problem={why}><Select><SelectTrigger aria-invalid={bad}>x</SelectTrigger></Select></Field>;`;
    expect(report(view, FIELD_HOME)).toEqual([]);
    expect(report(`${IMPORT}${view}`)).toEqual([]);
    expect(report(`import { Field as Row } from "./evals-run-form";\n${view.replaceAll("Field", "Row")}`)).toEqual([]);
  });

  it("passes the words in a comment, a string or a class name", () => {
    expect(report(`// <Input aria-invalid />\nconst V = () => <p className="aria-invalid:border-destructive">{/* <Input aria-invalid /> */}{"<Input aria-invalid />"}</p>;`)).toEqual([]);
  });
});

describe("field error guard over the real UI sources", () => {
  const sources = uiSources().map((file) => parse(file, readFileSync(join(UI_DIR, file), "utf8")));

  it("finds the sources it guards", () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.flatMap(invalidElements).length).toBeGreaterThan(0);
  });

  it("exempts a Field that still is a label holding its problem", () => {
    const home = sources.find((source) => source.fileName === FIELD_HOME);
    expect(home, `${FIELD_HOME} is gone; update FIELD_HOME`).toBeDefined();
    expect(fieldLabelsItsProblem(home!), `Field in ${FIELD_HOME} no longer is a <label> that renders problem; drop its exemption here and name each error in aria-describedby`).toBe(true);
    // The pin itself fires: the error outside the label, or no label at all.
    expect(fieldLabelsItsProblem(parse(FIELD_HOME, `const Field = ({ children, problem }) => <><label>{children}</label>{problem}</>;`))).toBe(false);
    expect(fieldLabelsItsProblem(parse(FIELD_HOME, `const Field = ({ children, problem }) => <label className={problem}>{children}</label>;`))).toBe(false);
  });

  it("marks no field invalid without naming its error", () => {
    expect(sources.flatMap(unnamedErrors), `aria-invalid without aria-describedby; ${HINT}`).toEqual([]);
  });
});
