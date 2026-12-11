/**
 * The form draft session's monopoly on settling a write's answer, pinned
 * statically (#337).
 *
 * A write settles in one place: `ui/form-draft-session.ts` (`settleResult`,
 * `settleWrite`, `settleCommand`, `settleAnswer`, and `useFormDraft` for a
 * form) decides that a cancelled send shows nothing, that a refusal shows its
 * notice, and that an empty answer is an error worded once. A view that checks
 * `kind === "Aborted"` itself, words an empty answer by hand or reaches for
 * `EMPTY_ANSWER` forks that decision again, and the views drift apart the way
 * they did before #335 and #336 brought them together. This parses every UI
 * source with the TypeScript compiler and walks the AST, so comments, JSX text
 * and regex literals cannot hide or fake a hit. Outside the command module and
 * the settle step's home it reports:
 *
 * - a cancel check: `<x>.kind` (or `<x>["kind"]`, or a destructured `kind`)
 *   compared with the string literal Aborted (either
 *   operand order, loose or strict, equal or not), or a `case "Aborted":`
 *   clause;
 * - hand-written empty-answer wording in a string, template or JSX text;
 * - any `EMPTY_ANSWER` identifier: an import, a reference or a re-export.
 *
 * It lives here, not under `ui/`, because it needs node's fs and the UI
 * program deliberately carries no node types. The fixture cases are the
 * deliberately failing inputs that prove each check fires.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI_DIR = join(import.meta.dirname, "ui");

/** The command module and the settle step's home: the only files allowed to settle a write's answer. */
const SETTLE_HOME = new Set(["command-model.ts", "command.tsx", "form-draft-session.ts"]);

const SETTLE_HINT =
  "settle the write through the form draft session instead: settleResult, settleWrite, settleCommand or settleAnswer in form-draft-session.ts, or useFormDraft for a form";

/**
 * The empty-answer wording in use or used before. A new phrasing of the same
 * notice belongs here too, so a reworded copy cannot slip past.
 */
const EMPTY_WORDING = /answered nothing|answered with nothing|empty body|empty answer|answered with an empty/i;

/** Every non-test `.ts`/`.tsx` source under the UI directory, as a path relative to it. */
function uiSources(dir: string = UI_DIR): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...uiSources(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(relative(UI_DIR, path));
    }
  }
  return out.sort();
}

function parse(file: string, text: string): ts.SourceFile {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** Every node of a source, depth first. */
function nodes(source: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const at = (source: ts.SourceFile, node: ts.Node): string =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${node.getText(source).replace(/\s+/g, " ")}`;

/** The expression under any parentheses, `as`, `satisfies`, `<T>` or `!`, none of which change the value. */
function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const isAbortedLiteral = (expression: ts.Expression): boolean => {
  const value = unwrap(expression);
  return (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) && value.text === "Aborted";
};

/** `<x>.kind`, `<x>["kind"]`, or a bare `kind` (destructured from an error): every way a view reads the kind. */
const isKindAccess = (expression: ts.Expression): boolean => {
  const value = unwrap(expression);
  if (ts.isPropertyAccessExpression(value)) return value.name.text === "kind";
  if (ts.isElementAccessExpression(value)) return ts.isStringLiteralLike(value.argumentExpression) && value.argumentExpression.text === "kind";
  return ts.isIdentifier(value) && value.text === "kind";
};

/** Every cancel check in a source: `<x>.kind` compared with "Aborted", or a `case "Aborted":` clause. */
function cancelChecks(source: ts.SourceFile): string[] {
  return nodes(source)
    .filter((node) => {
      if (ts.isCaseClause(node)) return isAbortedLiteral(node.expression);
      if (!ts.isBinaryExpression(node) || !EQUALITY.has(node.operatorToken.kind)) return false;
      return (isKindAccess(node.left) && isAbortedLiteral(node.right)) || (isAbortedLiteral(node.left) && isKindAccess(node.right));
    })
    .map((node) => at(source, node));
}

/**
 * Every piece of literal text that words an empty answer: a string, a
 * template's text (whole, head, middle or tail) or JSX text. Comments are not
 * in the AST, so a comment that names the wording never counts.
 */
function emptyWording(source: ts.SourceFile): string[] {
  return nodes(source)
    .filter((node) => {
      const literal =
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node);
      return literal && EMPTY_WORDING.test(node.text);
    })
    .map((node) => at(source, node));
}

/** Every `EMPTY_ANSWER` identifier: an import specifier, a reference or a re-export. */
function emptyAnswerUses(source: ts.SourceFile): string[] {
  return nodes(source)
    .filter((node) => ts.isIdentifier(node) && node.text === "EMPTY_ANSWER")
    .map((node) => at(source, node));
}

const cancels = (text: string, file = "fixture.tsx"): string[] => cancelChecks(parse(file, text));
const wording = (text: string, file = "fixture.tsx"): string[] => emptyWording(parse(file, text));
const emptyUses = (text: string, file = "fixture.tsx"): string[] => emptyAnswerUses(parse(file, text));

describe("form draft guard fixtures: each check fires", () => {
  it("reports a strict cancel check in either operand order", () => {
    expect(cancels(`if (result.error.kind === "Aborted") return;`)).toHaveLength(1);
    expect(cancels(`if ("Aborted" === result.error.kind) return;`)).toHaveLength(1);
  });

  it("reports a negated, loose or wrapped cancel check", () => {
    expect(cancels(`if (error.kind !== "Aborted") show(error);`)).toHaveLength(1);
    expect(cancels(`if (error.kind == 'Aborted') return;\nif ((error as E).kind != \`Aborted\`) show();`, "fixture.ts")).toHaveLength(2);
  });

  it("reports an element-access or destructured kind compared with Aborted", () => {
    expect(cancels(`if (error["kind"] === "Aborted") return;`)).toHaveLength(1);
    expect(cancels(`const { kind } = result.error;\nif (kind === "Aborted") return;`)).toHaveLength(1);
  });

  it("reports a case \"Aborted\": clause", () => {
    expect(cancels(`switch (error.kind) {\n  case "Aborted":\n    return null;\n  default:\n    return error;\n}`)).toHaveLength(1);
  });

  it("reports the empty-answer wording in a string, in any case", () => {
    expect(wording(`const text = "The server answered nothing.";`)).toHaveLength(1);
    expect(wording(`const text = 'Empty answer from the bridge';`)).toHaveLength(1);
    expect(wording(`throw new Error("the route answered with an empty object");`)).toHaveLength(1);
  });

  it("reports the empty-answer wording in template text", () => {
    expect(wording("const a = `answered with nothing`;")).toHaveLength(1);
    expect(wording("const b = `${verb} got an empty body`;")).toHaveLength(1);
    expect(wording("const c = `${verb}: ${route} answered nothing from ${host}`;")).toHaveLength(1);
    expect(wording("const d = `${verb} — empty answer`;")).toHaveLength(1);
  });

  it("reports the empty-answer wording in JSX text", () => {
    expect(wording(`const V = () => <p>The bridge answered nothing.</p>;`)).toHaveLength(1);
  });

  it("reports EMPTY_ANSWER as an import, an aliased import, a reference and a re-export", () => {
    expect(emptyUses(`import { EMPTY_ANSWER } from "./command-model";`)).toHaveLength(1);
    expect(emptyUses(`import { EMPTY_ANSWER as E } from "./command-model";\nshow(E);`)).toHaveLength(1);
    expect(emptyUses(`const error = model.EMPTY_ANSWER;`)).toHaveLength(1);
    expect(emptyUses(`export { EMPTY_ANSWER } from "./command-model";`, "fixture.ts")).toHaveLength(1);
  });
});

describe("form draft guard fixtures: what must not be reported", () => {
  it("passes \"Aborted\" and the wording that only sit in comments", () => {
    const source = [
      `const V = () => (`,
      `  <p>`,
      `    the PR's state {/* error.kind === "Aborted" — answered nothing */}`,
      `  </p>`,
      `);`,
      `// if (error.kind === "Aborted") return; the server answered with nothing`,
      `/* case "Aborted": an empty body, EMPTY_ANSWER */`,
    ].join("\n");
    expect(cancels(source)).toEqual([]);
    expect(wording(source)).toEqual([]);
    expect(emptyUses(source)).toEqual([]);
  });

  it("passes another kind, a non-kind Aborted and a string that is not a comparison", () => {
    expect(cancels(`if (error.kind === "Malformed") show(error);`)).toEqual([]);
    expect(cancels(`if (state.status === "Aborted") reset();`)).toEqual([]);
    expect(cancels(`const note = "Aborted by the next keystroke";`)).toEqual([]);
  });

  it("passes the settle step's own cancelled outcome", () => {
    expect(cancels(`if (settled.kind === "cancelled") return;\nswitch (settled.kind) { case "cancelled": break; }`)).toEqual([]);
  });

  it("passes wording that only resembles an empty answer and a look-alike identifier", () => {
    expect(wording(`const text = "The bridge answered: nothing to do";`)).toEqual([]);
    expect(emptyUses(`const EMPTY_ANSWERS = [];\nconst label = "EMPTY_ANSWER";`)).toEqual([]);
  });
});

describe("form draft guard over the real UI sources", () => {
  const sources = uiSources().map((file) => ({ file, source: parse(file, readFileSync(join(UI_DIR, file), "utf8")) }));
  const outside = sources.filter(({ file }) => !SETTLE_HOME.has(file));

  it("finds the sources it guards", () => {
    expect(sources.length).toBeGreaterThan(50);
    for (const file of SETTLE_HOME) expect(existsSync(join(UI_DIR, file)), `${file} is gone; update SETTLE_HOME`).toBe(true);
    // The settle step's home does what views may not: proof the checks read real code, not just fixtures.
    const home = sources.find(({ file }) => file === "form-draft-session.ts")!.source;
    expect(cancelChecks(home)).not.toEqual([]);
    expect(emptyAnswerUses(home)).not.toEqual([]);
  });

  it("checks for a cancelled send nowhere outside the settle step", () => {
    expect(outside.flatMap(({ source }) => cancelChecks(source)), `cancel checks outside the settle step; ${SETTLE_HINT}`).toEqual([]);
  });

  it("words an empty answer nowhere outside the settle step", () => {
    expect(outside.flatMap(({ source }) => emptyWording(source)), `hand-written empty-answer wording; ${SETTLE_HINT}`).toEqual([]);
  });

  it("uses EMPTY_ANSWER nowhere outside the settle step", () => {
    expect(outside.flatMap(({ source }) => emptyAnswerUses(source)), `EMPTY_ANSWER outside the settle step; ${SETTLE_HINT}`).toEqual([]);
  });
});
