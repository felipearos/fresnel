/**
 * A failed command's answer is always announced, pinned statically (#645).
 *
 * The answer appears away from the focus, which stays on the button, so a
 * screen reader user hears nothing unless it is drawn in a live region. This
 * parses every UI component with the TypeScript compiler and holds each
 * `CommandNotice` of `ui/command.tsx` to sitting inside one: `AnswerLine`,
 * `Answer`, `SaveBanner`, an `Alert`, an element with a literal status or alert
 * role, or a same-file component whose root is one of those.
 *
 * Many are values drawn elsewhere, so the check follows them: out of a
 * function to its calls, into a state or a const to where it is drawn, through
 * an `onX` prop to the setter it was given. What it cannot follow it reports: a
 * false alarm is read by someone, a silent page by nobody.
 *
 * The opposite fault is pinned too: an `AnswerLine` inside another region is
 * announced twice. It sees no further than the file the line is written in, and
 * does not count a bare `aria-live`.
 *
 * It lives here, not under `ui/`, because it needs node's fs and the UI
 * program deliberately carries no node types.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI_DIR = join(import.meta.dirname, "ui");
const NOTICE = "command#CommandNotice";
const LINE = "command#AnswerLine";

/** The shared regions, as `module#name`, and the role that earns each its place (pinned below). */
const REGIONS: Record<string, string> = { [LINE]: "status", "agent-setup#Answer": "status", "rules-ui#SaveBanner": "status", "components/ui/alert#Alert": "alert" };

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
const isFn = (node: ts.Node): node is Fn => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);

const parse = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Remembers an answer per node and name: without it the real sources take the best part of a minute. */
function remember<N extends ts.Node, T>(run: (node: N, name: string) => T): (node: N, name?: string) => T {
  const known = new WeakMap<N, Map<string, T>>();
  return (node, name = "") => {
    const answers = known.get(node) ?? new Map<string, T>();
    known.set(node, answers);
    if (!answers.has(name)) answers.set(name, run(node, name));
    return answers.get(name)!;
  };
}

/** A node and everything under it, depth first. */
const nodes = remember((root: ts.Node): ts.Node[] => {
  const out: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
});

function where(node: ts.Node): string {
  const source = node.getSourceFile();
  return `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
}

/** A source's path without its extension, and an import's path in the same form. */
const moduleOf = (source: ts.SourceFile): string => source.fileName.replace(/\.tsx$/, "");
const resolve = (source: ts.SourceFile, from: string): string =>
  (from.startsWith("@/") ? from.slice(2) : posix.join(posix.dirname(source.fileName), from)).replace(/\.tsx?$/, "");

/** What a name in a source stands for, as `module#name`: the import it is bound to, else the source's own. */
const origin = remember((source: ts.SourceFile, name: string): string => {
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const named = statement.importClause?.namedBindings;
    const found = named && ts.isNamedImports(named) && named.elements.find((element) => element.name.text === name);
    if (found) return `${resolve(source, (statement.moduleSpecifier as ts.StringLiteral).text)}#${(found.propertyName ?? found.name).text}`;
  }
  return `${moduleOf(source)}#${name}`;
});

const nameOf = (fn: Fn): string | undefined =>
  ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : fn.name?.text;

/** The expressions a value may turn out to be: the arms of its conditions, without the parentheses. */
function arms(value: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(value)) return arms(value.expression);
  if (ts.isConditionalExpression(value)) return [...arms(value.whenTrue), ...arms(value.whenFalse)];
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return arms(value.right);
  return [value];
}

/** What a same-file top-level component returns, nothing drawn left out. */
const returned = remember((source: ts.SourceFile, name: string): ts.Expression[] => {
  const declared = source.statements.flatMap((node): (ts.Node | undefined)[] => (ts.isVariableStatement(node) ? node.declarationList.declarations.map((one) => one.initializer) : [node]));
  const fn = declared.find((node): node is Fn => node !== undefined && isFn(node) && nameOf(node) === name);
  if (fn?.body === undefined) return [];
  const values = ts.isBlock(fn.body)
    ? nodes(fn.body).filter(ts.isReturnStatement).filter((node) => ts.findAncestor(node, isFn) === fn).flatMap((node) => node.expression ?? [])
    : [fn.body];
  return values.flatMap(arms).filter((value) => value.kind !== ts.SyntaxKind.NullKeyword);
});

const openingOf = (node: ts.Node): ts.JsxOpeningLikeElement | undefined =>
  ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;

/** An element's `role`: its literal, null when it is computed, undefined when there is none. */
function roleOf(opening: ts.JsxOpeningLikeElement): string | null | undefined {
  const role = opening.attributes.properties.filter(ts.isJsxAttribute).find((attribute) => attribute.name.getText() === "role");
  if (role === undefined) return undefined;
  const value = role.initializer && ts.isJsxExpression(role.initializer) ? role.initializer.expression : role.initializer;
  return value && ts.isStringLiteral(value) ? value.text : null;
}

/** Whether a node is an element that `test` accepts, itself or as the root of a same-file component: on `every` return, or on `some`. */
function drawnAs(node: ts.Node, test: (opening: ts.JsxOpeningLikeElement, key: string) => boolean, on: "every" | "some", seen: string[] = []): boolean {
  const opening = openingOf(node);
  if (opening === undefined) return false;
  const source = node.getSourceFile();
  const name = opening.tagName.getText();
  if (test(opening, origin(source, name))) return true;
  if (/^[a-z]/.test(name) || seen.includes(name) || origin(source, name) !== `${moduleOf(source)}#${name}`) return false;
  const roots = returned(source, name);
  return roots.length > 0 && roots[on]((root) => drawnAs(root, test, on, [...seen, name]));
}

const isRegion = (node: ts.Node, on: "every" | "some"): boolean =>
  drawnAs(node, (opening, key) => {
    const role = roleOf(opening);
    // A role written on the element replaces the one its component would give it.
    return role === undefined ? key in REGIONS : role === "status" || role === "alert";
  }, on);

/** Whether an identifier reads a value, rather than declaring or labelling one. */
function isRead(id: ts.Identifier): boolean {
  const { parent } = id;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isJsxClosingElement(parent) || ts.isTypeQueryNode(parent) || ts.isBindingElement(parent)) return false;
  // `export { x }` changes nothing; under another name, or from another module, it cannot be followed.
  if (ts.isExportSpecifier(parent)) return parent.propertyName !== undefined || parent.parent.parent.moduleSpecifier !== undefined;
  // `{ x }` in an object is the one name that is also a read.
  return ts.isShorthandPropertyAssignment(parent) || (parent as { name?: ts.Node }).name !== id;
}

/** Whether an identifier is only asked about: `x !== null`, `!x`, `x && …`, `x ? … : …`, or an `AnswerLine`'s `answer`, which it compares and never draws. */
function isAsked(id: ts.Identifier): boolean {
  const { parent } = id;
  if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
    const attribute = parent.parent;
    return attribute.name.getText() === "answer" && origin(id.getSourceFile(), attribute.parent.parent.tagName.getText()) === LINE;
  }
  if (ts.isBinaryExpression(parent)) return /^[!=]==?$/.test(parent.operatorToken.getText()) || (parent.operatorToken.getText() === "&&" && parent.left === id);
  return ts.isPrefixUnaryExpression(parent) || ts.isTypeOfExpression(parent) || ts.isIfStatement(parent) || (ts.isConditionalExpression(parent) && parent.condition === id);
}

const strings = remember((source: ts.SourceFile): ts.StringLiteral[] => nodes(source).filter(ts.isStringLiteral));

/** A source's reads by what they stand for, in order: `reads` asks every source once per name it follows, and walking each again outgrew the test's time limit. */
const readsByOrigin = remember((source: ts.SourceFile): Map<string, ts.Identifier[]> => {
  const out = new Map<string, ts.Identifier[]>();
  for (const id of nodes(source).filter(ts.isIdentifier).filter(isRead)) {
    const key = origin(source, id.text);
    out.set(key, [...(out.get(key) ?? []), id]);
  }
  return out;
});

/** Every place that lets an answer onto the page in no region, or that this cannot follow, as `file:line`. */
function unannounced(sources: ts.SourceFile[]): string[] {
  const done = new Map<string, string[]>();
  /** Runs once per key; a cycle meets the empty answer of the round still running. */
  const once = (at: ts.Node, name: string, run: () => string[]): string[] => {
    const key = `${at.getSourceFile().fileName}:${at.pos}:${name}`;
    if (!done.has(key)) {
      done.set(key, []);
      done.set(key, run());
    }
    return done.get(key)!;
  };

  /** Every read of a module's export: by its bound name, or by its own name where the module is reached another way. */
  function reads(key: string): ts.Node[] {
    const [home, name] = key.split("#");
    return sources.flatMap((source) => {
      const loose = strings(source).filter(({ parent, text }) => {
        const bound = ts.isImportDeclaration(parent) ? parent.importClause?.namedBindings : undefined;
        return /^(\.|@\/)/.test(text) && resolve(source, text) === home && (!ts.isImportDeclaration(parent) || (bound !== undefined && ts.isNamespaceImport(bound)));
      });
      const stars = loose.filter((text) => ts.isExportDeclaration(text.parent) && text.parent.exportClause === undefined);
      const direct = readsByOrigin(source).get(key) ?? [];
      const found = loose.length === 0 ? direct : nodes(source).filter(ts.isIdentifier).filter((id) => direct.includes(id) || id.text === name);
      return [...stars, ...found];
    });
  }

  /** A function that returns the answer: each call, or element, of it is a place of its own. */
  const followFunction = (fn: Fn, from: ts.Node): string[] => {
    const name = nameOf(fn);
    if (name === undefined || fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return [where(from)];
    const scope = ts.findAncestor(fn.parent, isFn);
    const bad = once(fn, name, () => followUses(scope ? nodes(scope).filter(ts.isIdentifier).filter((id) => id.text === name && isRead(id)) : reads(`${moduleOf(fn.getSourceFile())}#${name}`), from));
    // A component is mended where it draws the answer; a helper, at the call.
    return bad.length > 0 && /^[A-Z]/.test(name) ? [where(from)] : bad;
  };

  const followUses = (uses: ts.Node[], from: ts.Node): string[] =>
    uses.length === 0 ? [where(from)] : uses.flatMap((use) => {
      const { parent } = use;
      if (ts.isCallExpression(parent) && parent.expression === use) return follow(parent);
      if (ts.isJsxSelfClosingElement(parent)) return follow(parent);
      return ts.isJsxOpeningElement(parent) ? follow(parent.parent) : [where(use)];
    });

  /** A state or a const that holds the answer: each read of it in its scope is drawn in a region, and there is one. */
  const followValue = (name: string, scope: ts.Node, from: ts.Node): string[] => {
    const drawn = nodes(scope).filter(ts.isIdentifier).filter((id) => id.text === name && isRead(id) && !isAsked(id));
    return once(scope, `value ${name}`, () => (drawn.length === 0 ? [where(from)] : drawn.flatMap(follow)));
  };

  /** A `setX` or `onX` handed the answer: to its `useState`, or by way of each caller that passes the prop. */
  function followSetter(name: string, from: ts.Node): string[] {
    for (let fn = ts.findAncestor(from, isFn); fn !== undefined; fn = ts.findAncestor(fn.parent, isFn)) {
      const scope = fn;
      const element = nodes(scope).filter(ts.isBindingElement).find((node) => node.name.getText() === name);
      if (element === undefined) continue;
      const pattern = element.parent;
      if (ts.isArrayBindingPattern(pattern)) {
        const [value] = pattern.elements;
        const state = ts.isVariableDeclaration(pattern.parent) && /^(React\.)?useState\b/.test(pattern.parent.initializer?.getText() ?? "");
        return state && pattern.elements[1] === element && value && ts.isBindingElement(value) ? followValue(value.name.getText(), scope, from) : [where(from)];
      }
      const component = nameOf(scope);
      if (component === undefined || pattern.parent !== scope.parameters[0]) return [where(from)];
      const prop = (element.propertyName ?? element.name).getText();
      return once(scope, prop, () => {
        const uses = reads(`${moduleOf(scope.getSourceFile())}#${component}`);
        return uses.length === 0 ? [where(from)] : uses.flatMap((use) => {
          if (!ts.isJsxOpeningLikeElement(use.parent)) return [where(use)];
          const given = use.parent.attributes.properties.filter(ts.isJsxAttribute).find((attribute) => attribute.name.getText() === prop)?.initializer;
          return given && ts.isJsxExpression(given) && given.expression && ts.isIdentifier(given.expression) ? followSetter(given.expression.text, given) : [where(use)];
        });
      });
    }
    return [where(from)];
  }

  /** Climbs from an answer to the region around it, or to where its value goes next. */
  function follow(answer: ts.Node): string[] {
    for (let node = answer; ; ) {
      const { parent } = node;
      let next = parent;
      if (ts.isJsxElement(parent)) {
        if (isRegion(parent, "every")) return [];
      } else if (ts.isJsxAttribute(parent)) {
        // A prop is not a child, so the element that takes it is skipped as a region: only one around it counts.
        next = openingOf(parent.parent.parent) ?? parent.parent.parent.parent;
      } else if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === node)) {
        const fn = ts.findAncestor(parent, isFn);
        if (fn === undefined) return [where(answer)];
        const call = fn.parent;
        const mapped = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "map";
        // A list's row and a render prop are drawn where they are written.
        if (!mapped && !ts.isJsxExpression(call)) return followFunction(fn, answer);
        next = mapped ? call : fn;
      } else if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
        return followValue(parent.name.text, ts.findAncestor(parent, isFn) ?? parent.getSourceFile(), answer);
      } else if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && /^(set|on)[A-Z]/.test(parent.expression.text)) {
        return followSetter(parent.expression.text, answer);
      } else if (!ts.isJsxExpression(parent) && !ts.isJsxFragment(parent) && !ts.isParenthesizedExpression(parent) && !ts.isConditionalExpression(parent) && !(ts.isBinaryExpression(parent) && /^(&&|\|\||\?\?)$/.test(parent.operatorToken.getText()))) {
        return [where(answer)];
      }
      node = next;
    }
  }

  return [...new Set(reads(NOTICE).flatMap((use) => followUses([use], use)))].sort();
}

/** Every `AnswerLine`, or same-file component that is one, inside another region. */
function announcedTwice(sources: ts.SourceFile[]): string[] {
  return sources.flatMap((source) => nodes(source))
    .filter((node) => drawnAs(node, (_, key) => key === LINE, "some"))
    .filter((node) => ts.findAncestor(node.parent, (around) => isRegion(around, "some")) !== undefined)
    .map(where);
}

const IMPORT = `import { AnswerLine, CommandNotice } from "./command";\n`;
const ALERT = `import { Alert } from "@/components/ui/alert";\n`;
const STATE = `const [notice, setNotice] = useState(null); const go = () => setNotice(<CommandNotice />);`;
const fixture = (files: Record<string, string>): ts.SourceFile[] => Object.entries(files).map(([file, text]) => parse(file, text));
const silent = (text: string, others: Record<string, string> = {}): string[] => unannounced(fixture({ "a.tsx": IMPORT + text, ...others }));

describe("command answer guard fixtures: the check fires", () => {
  it.each([
    ["in a plain element, by file and line", `function V() { return <p>\n<CommandNotice /></p>; }`, ["a.tsx:3"]],
    ["exported in no region", `export function V() { return <CommandNotice />; }`, ["a.tsx:2"]],
    ["in a computed role", `const V = () => <p role={role}><CommandNotice /></p>;`, ["a.tsx:2"]],
    ["in an Alert whose role is replaced", `${ALERT}const V = () => <Alert role="note"><CommandNotice /></Alert>;`, ["a.tsx:3"]],
    ["in another component called Alert", `const Alert = (p) => <p>{p.children}</p>;\nconst V = () => <Alert><CommandNotice /></Alert>;`, ["a.tsx:3"]],
    ["in a same-file component that is a region only at times", `const P = (p) => p.a ? <p role="alert" /> : <p />;\nconst V = () => <P><CommandNotice /></P>;`, ["a.tsx:3"]],
    ["set as a state drawn in one region and in one plain element", `function V() { ${STATE}\nreturn <><AnswerLine>{notice}</AnswerLine>\n<p>{notice}</p></>; }`, ["a.tsx:4"]],
    ["set as a state nothing draws, though a neighbour draws its own", `function V() { ${STATE} return null; }\nfunction W() { const [notice, setNotice] = useState(null); return <AnswerLine>{notice}</AnswerLine>; }`, ["a.tsx:2"]],
    ["set as a state an AnswerLine is keyed on but does not draw", `function V() { ${STATE} return <AnswerLine answer={notice}>x</AnswerLine>; }`, ["a.tsx:2"]],
    ["given to a callback nobody passes", `function V({ onNotice }) { onNotice(<CommandNotice />); return null; }`, ["a.tsx:2"]],
    ["given to a callback that ends in a plain element", `function B({ onNotice }) { onNotice(<CommandNotice />); return null; }\nfunction V() { const [said, setSaid] = useState(null); return <>\n<B onNotice={setSaid} /><p>{said}</p></>; }`, ["a.tsx:4"]],
    ["in a prop of a region, which may draw it anywhere", `${ALERT}const V = () => <Alert title={<CommandNotice />}>x</Alert>;`, ["a.tsx:3"]],
    ["kept where it cannot be followed", `const V = () => { ref.current = <CommandNotice />; keep(CommandNotice); };`, ["a.tsx:2"]],
  ])("reports one %s", (_, text, expected) => {
    expect(silent(text)).toEqual(expected);
  });

  it("reports a call of a function that returns one, in the file that imports it", () => {
    const helper = `export function say() { return <CommandNotice />; }\nconst V = () => <AnswerLine>{say()}</AnswerLine>;`;
    expect(silent(helper, { "b.tsx": `import { say as tell } from "./a";\nconst W = () => <p>{tell()}</p>;` })).toEqual(["b.tsx:2"]);
    expect(silent(helper, { "b.tsx": `import * as a from "./a";\nconst W = () => <p>{a.say()}</p>;` })).toEqual(["b.tsx:2"]);
    expect(silent(helper, { "b.tsx": `export * from "./a";` })).toEqual(["b.tsx:1"]);
  });

  it("reports an AnswerLine inside another region, itself or as a component's root", () => {
    const twice = (text: string): string[] => announcedTwice(fixture({ "a.tsx": IMPORT + ALERT + text }));
    expect(twice(`const V = () => <Alert><p><AnswerLine>x</AnswerLine></p></Alert>;`)).toEqual(["a.tsx:3"]);
    expect(twice(`function Said({ x }) { if (!x) return null; return <AnswerLine>{x}</AnswerLine>; }\nconst V = () => <p role="status"><Said /></p>;`)).toEqual(["a.tsx:4"]);
    expect(twice(`const V = () => <><Alert>x</Alert><AnswerLine>x</AnswerLine></>;`)).toEqual([]);
  });
});

describe("command answer guard fixtures: what must not be reported", () => {
  it.each([
    ["in an AnswerLine, through a condition", `const V = () => <AnswerLine>{bad ? <b><CommandNotice /></b> : null}</AnswerLine>;`],
    ["in an Alert", `${ALERT}const V = () => <Alert><CommandNotice /></Alert>;`],
    ["in a literal role", `const V = () => <p role="alert"><CommandNotice /></p>;`],
    ["in a same-file component whose root is a region", `function Panel({ children }) { return (<p role="alert">{children}</p>); }\nconst V = () => <Panel><CommandNotice /></Panel>;`],
    ["in a list's row, and in a prop, inside a region", `const V = () => <AnswerLine>{all.map((error) => <CommandNotice error={error} />)}<Row end={<CommandNotice />} /></AnswerLine>;`],
    ["set as a state drawn in a region", `function V() { ${STATE} return notice !== null && <AnswerLine>{notice}</AnswerLine>; }`],
    ["set as a state an AnswerLine is keyed on and draws", `function V() { ${STATE} return <AnswerLine answer={notice}>{notice}</AnswerLine>; }`],
    ["given to a callback that ends in a region", `function B({ onNotice }) { onNotice(<CommandNotice />); return null; }\nfunction V() { const [said, setSaid] = useState(null); return <><B onNotice={setSaid} /><AnswerLine>{said}</AnswerLine></>; }`],
  ])("passes one %s", (_, text) => {
    expect(silent(text)).toEqual([]);
  });

  it("passes another component of the same name beside a renamed import", () => {
    expect(unannounced(fixture({ "a.tsx": `import { CommandNotice as Failed } from "./command";\nfunction CommandNotice() { return <p />; }\nconst V = () => <><CommandNotice /><p role="status"><Failed /></p></>;` }))).toEqual([]);
  });
});

describe("command answer guard over the real UI sources", () => {
  const sources = (readdirSync(UI_DIR, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx") && !file.includes("node_modules"))
    .sort()
    .map((file) => parse(file, readFileSync(join(UI_DIR, file), "utf8")));

  it("finds the sources it guards", () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.filter((source) => source.text.includes("<CommandNotice")).length).toBeGreaterThan(10);
  });

  it.each(Object.entries(REGIONS))("counts %s as a region only while its root has role %s", (key, role) => {
    const [home, name] = key.split("#");
    const source = sources.find((candidate) => moduleOf(candidate) === home);
    expect(source, `ui/${home}.tsx is gone; update REGIONS`).toBeDefined();
    const roles = returned(source!, name).map((root) => { const opening = openingOf(root); return opening && roleOf(opening); });
    expect(roles, `${name} in ui/${home}.tsx is no longer a live region; restore its role or drop it from REGIONS`).toEqual([role]);
  });

  it("draws every command's answer in a region", () => {
    expect(unannounced(sources), "CommandNotice in no live region, or where this guard cannot follow it; draw it in AnswerLine (ui/command.tsx)").toEqual([]);
  });

  it("announces no answer twice", () => {
    expect(announcedTwice(sources), "AnswerLine inside another status region or Alert; keep one of the two").toEqual([]);
  });
});
