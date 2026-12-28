/**
 * What each module imports, and by which means it could start a process, signal
 * one or write a file, read off its syntax tree (#1266).
 *
 * The facts only: which module may do what is the caller's rule, so nothing
 * here names a module of this repository (`pathOf` knows its two path aliases). Where the text cannot say what is
 * taken (`Bun[name]`, a whole `fs`), the fact is the widest one, since a guard
 * that guesses "harmless" is the one a write path slips through.
 *
 * Parsed, never matched as text: a comment or a string that talks about
 * `Bun.spawn(` is not a use of it. No type checker, so a value is followed
 * through the expression it stands in and not through a variable.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, sep } from "node:path";
import ts from "typescript";

export interface ModuleImport {
  /** As written in the source. */
  specifier: string;
  /** The file it names, relative to the root; null for a package or a builtin. */
  target: string | null;
  /** Erased by the compiler, so it brings no code along. */
  typeOnly: boolean;
}

export interface Module {
  /** Relative to the repo root, with forward slashes: "dashboard/server.ts". */
  file: string;
  imports: ModuleImport[];
  /** Ways it can start a process. */
  starts: string[];
  /** Ways it can signal one. */
  signals: string[];
  /** Ways it can write a file. */
  writes: string[];
  /** Imports nobody can follow: a specifier that is not a plain string, as written (`import(name)`), or a loader handed on (`require`). */
  unreadable: string[];
}

/** In the order a specifier without an extension is tried. */
const SCRIPT_KINDS: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".js": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
};
const EXTENSIONS = Object.keys(SCRIPT_KINDS);

/** The sources a specifier with a compiled extension may name. */
const COMPILED_FROM: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

const STARTING_MODULE = /^(?:(?:node:)?(?:child_process|cluster|worker_threads)|bun:ffi|playwright-core)$/;
const FS_MODULE = /^(?:node:)?fs(?:\/promises)?$/;
const PROCESS_MODULE = /^(?:node:)?process$/;
const SQLITE_MODULE = /^(?:bun|node):sqlite$/;

const BUN_STARTS = new Set(["spawn", "spawnSync", "$"]);
/** `file` because what it returns has a `write` and a `writer`. */
const BUN_WRITES = new Set(["write", "file"]);
/**
 * The members of `Bun` that do neither. One that is on no list counts as both
 * (`Bun.build` writes a bundle, `Bun.openInEditor` starts an editor), so a new
 * API of Bun's needs no edit here to be noticed.
 */
const BUN_HARMLESS = new Set([
  "serve", "sleep", "sleepSync", "env", "argv", "main", "version", "revision", "nanoseconds", "which", "hash", "inspect",
  "peek", "Cookie", "CookieMap", "CryptoHasher", "Glob", "TOML", "YAML", "semver", "password", "randomUUIDv7", "deepEquals",
  "escapeHTML", "stringWidth", "stripANSI", "fileURLToPath", "pathToFileURL", "resolve", "resolveSync", "gzipSync",
  "gunzipSync", "deflateSync", "inflateSync", "readableStreamToText", "readableStreamToJSON", "readableStreamToBytes",
]);

/** The names of `fs` that only read. Every other one counts as a write, so a new writing API needs no edit here. */
const FS_READS = new Set([
  ...["readFile", "readdir", "stat", "lstat", "fstat", "realpath", "readlink", "access", "exists", "opendir", "read", "close"].flatMap(
    (name) => [name, `${name}Sync`],
  ),
  "createReadStream",
  "watch",
  "watchFile",
  "unwatchFile",
  "constants",
  "Stats",
  "Dirent",
  "Dir",
  "FSWatcher",
]);

/** The objects a member is followed from. */
type Origin = "globalThis" | "Bun" | "process";

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type Pattern = ts.ObjectBindingPattern | ts.ObjectLiteralExpression;

/** One name a destructuring takes; null when the text does not say which (`...rest`, `[name]`). */
interface Taken {
  member: string | null;
  /** The pattern the value is taken apart by in turn. */
  nested: Pattern | null;
}

const isAccess = (node: ts.Node): node is Access => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** Syntax around an expression that leaves its value as it is: `(x as any)!`. */
const isWrapper = (
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AsExpression | ts.SatisfiesExpression | ts.TypeAssertion | ts.NonNullExpression | ts.ExpressionWithTypeArguments =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isExpressionWithTypeArguments(node);

function unwrap(node: ts.Node): ts.Node {
  let inner = node;
  while (isWrapper(inner)) inner = inner.expression;
  return inner;
}

/** The outermost expression that still has this one's value. */
function wrapped(node: ts.Node): ts.Node {
  let outer = node;
  while (isWrapper(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
  return outer;
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** The member an access names, or null for `x[name]`. */
function memberOf(node: Access): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const argument = unwrap(node.argumentExpression);
  return ts.isStringLiteralLike(argument) ? argument.text : null;
}

function keyOf(name: ts.PropertyName): string | null {
  if (!ts.isComputedPropertyName(name)) return name.text;
  const key = unwrap(name.expression);
  return ts.isStringLiteralLike(key) ? key.text : null;
}

/** Is this object literal the left side of a destructuring assignment, or a part of one? */
function isAssignmentPattern(node: ts.ObjectLiteralExpression): boolean {
  const { parent } = node;
  if (isAssignment(parent) && parent.left === node) {
    // `{ a: { b } = fallback }`: the default is an assignment of its own, inside the outer pattern.
    return true;
  }
  return ts.isPropertyAssignment(parent) && parent.initializer === node && isAssignmentPattern(parent.parent);
}

/** What a destructuring takes, whether it declares names or assigns to them. */
function takenBy(pattern: Pattern): Taken[] {
  if (ts.isObjectBindingPattern(pattern)) {
    return pattern.elements.map((element) => ({
      member: element.dotDotDotToken !== undefined ? null : keyOf(element.propertyName ?? (element.name as ts.Identifier)),
      nested: ts.isObjectBindingPattern(element.name) ? element.name : null,
    }));
  }
  return pattern.properties.map((property) => {
    if (property.name === undefined) return { member: null, nested: null };
    const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
    const target = value !== undefined && isAssignment(value) ? value.left : value;
    return { member: keyOf(property.name), nested: target !== undefined && ts.isObjectLiteralExpression(target) ? target : null };
  });
}

/** The pattern that takes this expression apart on the spot, if one does. */
function patternTaking(node: ts.Node): Pattern | null {
  const outer = wrapped(node);
  const { parent } = outer;
  if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === outer) {
    return ts.isObjectBindingPattern(parent.name) ? parent.name : null;
  }
  // An assignment is itself the whole value again, so only one nobody reads is fully seen.
  if (isAssignment(parent) && parent.right === outer && ts.isExpressionStatement(wrapped(parent).parent)) {
    return ts.isObjectLiteralExpression(parent.left) ? parent.left : null;
  }
  return null;
}

/** The name an expression ends in: `b` for `b` and for `a.b`. */
function lastName(node: ts.Node): string | null {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text;
  return isAccess(inner) ? memberOf(inner) : null;
}

/**
 * Does this expression load a module when it is called? `require`, on its own
 * or as a member (`import.meta.require` is Bun's, `module.require` Node's), or
 * what `createRequire(…)` returns.
 */
function isLoader(node: ts.Node): boolean {
  const inner = unwrap(node);
  return lastName(inner) === "require" || (ts.isCallExpression(inner) && lastName(inner.expression) === "createRequire");
}

/** `import(…)` or `require(…)`. */
const isImportCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || isLoader(node.expression));

/** Is this expression what a call calls? */
function isCalled(node: ts.Node): boolean {
  const outer = wrapped(node);
  return ts.isCallExpression(outer.parent) && outer.parent.expression === outer;
}

/** The plain string an import call names, or null. */
function specifierOf(call: ts.CallExpression): string | null {
  const argument = call.arguments[0];
  return argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : null;
}

/** The expression whose value is the imported module: the `await` around an `import()`, or null when nothing awaits it. */
function moduleValue(call: ts.CallExpression): ts.Node | null {
  if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) return call;
  const { parent } = wrapped(call);
  return ts.isAwaitExpression(parent) ? parent : null;
}

/** The other names of `globalThis`, which a module may also give a variable of its own. */
const GLOBAL_ALIASES = new Set(["global", "self"]);

/** The followed object a member of `globalThis` is, or a bare name. */
function globalMember(member: string | null): Origin | null {
  if (member === "Bun" || member === "process" || member === "globalThis") return member;
  return member !== null && GLOBAL_ALIASES.has(member) ? "globalThis" : null;
}

/** Which followed object this expression is, or null. */
function originOf(node: ts.Node): Origin | null {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return globalMember(inner.text);
  if (isAccess(inner)) return originOf(inner.expression) === "globalThis" ? globalMember(memberOf(inner)) : null;
  const call = ts.isAwaitExpression(inner) ? unwrap(inner.expression) : inner;
  if (!isImportCall(call) || moduleValue(call) !== inner) return null;
  const specifier = specifierOf(call);
  if (specifier === null) return null;
  if (specifier === "bun") return "Bun";
  return PROCESS_MODULE.test(specifier) ? "process" : null;
}

/** Which followed object a pattern takes apart, or null. */
function patternOrigin(pattern: Pattern): Origin | null {
  const { parent } = pattern;
  if (ts.isObjectLiteralExpression(pattern)) {
    const assigned = isAssignment(parent) ? originOf(parent.right) : null;
    if (assigned !== null) return assigned;
    const property = isAssignment(parent) ? parent.parent : parent;
    if (!ts.isPropertyAssignment(property) || patternOrigin(property.parent) !== "globalThis") return null;
    return globalMember(keyOf(property.name));
  }
  if (!ts.isVariableDeclaration(parent) && !ts.isParameter(parent) && !ts.isBindingElement(parent)) return null;
  const initial = parent.initializer === undefined ? null : originOf(parent.initializer);
  if (initial !== null || !ts.isBindingElement(parent)) return initial;
  if (!ts.isObjectBindingPattern(parent.parent) || patternOrigin(parent.parent) !== "globalThis") return null;
  return parent.propertyName === undefined ? null : globalMember(keyOf(parent.propertyName));
}

/** Does this identifier read the variable of its name, rather than declare one or name a property? */
function isReference(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) {
    return parent.objectAssignmentInitializer === node || !isAssignmentPattern(parent.parent);
  }
  if (ts.isExportSpecifier(parent)) return (parent.propertyName ?? parent.name) === node;
  if (ts.isQualifiedName(parent)) return parent.left === node;
  // A tag is a component that happens to have the name; an attribute is a key.
  if (ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) return false;
  const named = parent as { name?: ts.Node; propertyName?: ts.Node; label?: ts.Node };
  return named.name !== node && named.propertyName !== node && named.label !== node;
}

/** Is every member taken from this expression in plain sight (or none taken at all)? */
function isTakenInSight(node: ts.Node): boolean {
  const outer = wrapped(node);
  const { parent } = outer;
  if (isAccess(parent) && parent.expression === outer) return memberOf(parent) !== null;
  return ts.isTypeOfExpression(parent) || patternTaking(node) !== null;
}

const isAmbient = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) ?? false);

/** Is this node only for the compiler, so that nothing in it runs? */
function isErased(node: ts.Node): boolean {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || isAmbient(node)) return true;
  if (ts.isHeritageClause(node)) return node.token === ts.SyntaxKind.ImplementsKeyword;
  // `class A extends make(Bun)` and `f<string>` hold a value under a type node's kind.
  return ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node);
}

/** The names a declaration imports or re-exports for their value: null for the module whole. */
function declaredNames(node: ts.ImportDeclaration | ts.ExportDeclaration): (string | null)[] {
  const names: (string | null)[] = [];
  const clause = ts.isImportDeclaration(node) ? node.importClause : node.exportClause;
  // `import "x"` binds nothing; `export * from "x"` hands on everything.
  if (clause === undefined) return ts.isImportDeclaration(node) ? [] : [null];
  if (ts.isNamespaceExport(clause)) return [null];
  if (ts.isImportClause(clause) && clause.name !== undefined) names.push(null);
  const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause;
  if (bindings === undefined) return names;
  if (ts.isNamespaceImport(bindings)) return [...names, null];
  for (const element of bindings.elements) {
    if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
  }
  return names;
}

function isTypeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
  } else if (node.importClause?.isTypeOnly === true) {
    return true;
  }
  const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
  if (clause === undefined || !(ts.isNamedImports(clause) || ts.isNamedExports(clause))) return false;
  return clause.elements.length > 0 && declaredNames(node).length === 0;
}

/** Which other names of `globalThis` this file declares as variables of its own. */
function declaredAliases(source: ts.SourceFile): Set<string> {
  const declared = new Set<string>();
  // Most files name neither, and the walk is over every node.
  if (![...GLOBAL_ALIASES].some((alias) => source.text.includes(alias))) return declared;
  const visit = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      if (GLOBAL_ALIASES.has(node.name.text)) declared.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return declared;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The facts of one module's text. `file` is relative to `root`, which is only read to resolve the imports. */
export function readModule(file: string, text: string, root: string): Module {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, SCRIPT_KINDS[posix.extname(file)]);
  const imports = new Map<string, ModuleImport>();
  const starts = new Set<string>();
  const signals = new Set<string>();
  const writes = new Set<string>();
  const unreadable = new Set<string>();
  const ownNames = declaredAliases(source);

  const addImport = (specifier: string, typeOnly: boolean): void => {
    const key = `${specifier}\n${typeOnly}`;
    if (!imports.has(key)) imports.set(key, { specifier, target: resolveImport(root, file, specifier), typeOnly });
  };

  const takeBun = (member: string | null): void => {
    // The module's default export is the Bun object itself.
    if (member === null || member === "default") {
      starts.add("Bun");
      writes.add("Bun");
    } else if (BUN_STARTS.has(member)) {
      starts.add(`Bun.${member}`);
    } else if (BUN_WRITES.has(member)) {
      writes.add(`Bun.${member}`);
    } else if (!BUN_HARMLESS.has(member)) {
      starts.add(`Bun.${member}`);
      writes.add(`Bun.${member}`);
    }
  };

  /** The global object out of sight: `Bun` can be taken from it anywhere. */
  const takeGlobal = (): void => {
    starts.add("globalThis");
    writes.add("globalThis");
  };

  const takeFs = (member: string | null): void => {
    if (member === null || member === "default") writes.add("fs");
    else if (!FS_READS.has(member)) writes.add(member);
  };

  /** A module that starts processes counts wherever its name stands, whatever is taken from it. */
  const nameModule = (specifier: string): void => {
    if (!STARTING_MODULE.test(specifier)) return;
    starts.add(/^(?:node:|bun:|playwright)/.test(specifier) ? specifier : `node:${specifier}`);
  };

  /** A value import of `specifier`, by the names it takes. */
  const takeFrom = (specifier: string, names: (string | null)[]): void => {
    nameModule(specifier);
    if (SQLITE_MODULE.test(specifier)) writes.add(specifier);
    if (FS_MODULE.test(specifier)) names.forEach(takeFs);
    if (specifier === "bun") names.forEach(takeBun);
    if (PROCESS_MODULE.test(specifier) && names.includes("kill")) signals.add("process.kill");
  };

  /** Erased code holds no fact, but its imports still say what the module leans on. */
  const visitErased = (node: ts.Node): void => {
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      addImport(node.argument.literal.text, true);
    } else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      if (ts.isStringLiteralLike(node.moduleSpecifier)) addImport(node.moduleSpecifier.text, true);
    }
    ts.forEachChild(node, visitErased);
  };

  /** Returns true when the call's specifier has been judged by the names taken from it. */
  const visitImportCall = (call: ts.CallExpression): boolean => {
    const specifier = specifierOf(call);
    if (specifier === null) {
      unreadable.add(call.getText(source));
      return false;
    }
    addImport(specifier, false);
    const value = moduleValue(call);
    if (specifier === "bun") {
      // An awaited or required one is an expression like `Bun`, judged where it stands.
      if (value === null) takeBun(null);
      return false;
    }
    const pattern = value === null ? null : patternTaking(value);
    takeFrom(specifier, pattern === null ? [null] : takenBy(pattern).map(({ member }) => member));
    return true;
  };

  const visitPattern = (pattern: Pattern): void => {
    const origin = patternOrigin(pattern);
    for (const { member, nested } of takenBy(pattern)) {
      if (origin === "Bun") takeBun(member);
      else if (origin === "globalThis" && member === "Bun" && nested === null) takeBun(null);
      else if (origin === "globalThis" && (member === null || (globalMember(member) === "globalThis" && nested === null))) takeGlobal();
      if (member === "kill") signals.add(origin === "process" ? "process.kill" : ".kill");
    }
  };

  const visitAccess = (node: Access): void => {
    const origin = originOf(node.expression);
    const member = memberOf(node);
    // `Bun[name]` is caught as a `Bun` whose member is out of sight.
    if (origin === "Bun" && member !== null) takeBun(member);
    if (member === "kill") signals.add(origin === "process" ? "process.kill" : ".kill");
  };

  /** A loader that is not called on the spot can load anything, under any name. */
  const visitLoader = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node) || ts.isBindingElement(node)) {
      const taken = node.propertyName ?? node.name;
      // `createRequire` by its own name is judged where it is used.
      if (ts.isIdentifier(taken) && taken.text === "createRequire" && node.propertyName !== undefined) unreadable.add("createRequire");
      if (ts.isBindingElement(node) && ts.isIdentifier(taken) && taken.text === "require") unreadable.add("require");
      return;
    }
    if (ts.isIdentifier(node)) {
      // The name in `a.require` and `a.createRequire` belongs to the access, judged as a whole.
      if (!isReference(node) || (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) return;
    } else if (!isAccess(node) && !ts.isCallExpression(node)) {
      return;
    }
    if (isCalled(node)) return;
    // `require.resolve("x")` and the like name a file and load nothing.
    const { parent } = wrapped(node);
    if (isAccess(parent) && unwrap(parent.expression) === node) return;
    if (isLoader(node)) unreadable.add(ts.isCallExpression(node) ? "createRequire" : "require");
    else if (lastName(node) === "createRequire") unreadable.add("createRequire");
  };

  const visit = (node: ts.Node): void => {
    if (isErased(node)) {
      visitErased(node);
      return;
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) {
        if (!ts.isStringLiteralLike(node.moduleSpecifier)) return;
        const typeOnly = isTypeOnly(node);
        addImport(node.moduleSpecifier.text, typeOnly);
        if (!typeOnly) takeFrom(node.moduleSpecifier.text, declaredNames(node));
        const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : undefined;
        if (bindings !== undefined && ts.isNamedImports(bindings)) bindings.elements.forEach(visitLoader);
        return;
      }
      if (ts.isExportDeclaration(node) && node.isTypeOnly) return;
    }
    if (ts.isExportSpecifier(node) && node.isTypeOnly) return;
    if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        const { expression } = node.moduleReference;
        if (!ts.isStringLiteralLike(expression)) {
          unreadable.add(node.moduleReference.getText(source));
          return;
        }
        addImport(expression.text, node.isTypeOnly);
        if (!node.isTypeOnly) takeFrom(expression.text, [null]);
        return;
      }
      if (node.isTypeOnly) return;
    }
    if (isImportCall(node) && visitImportCall(node)) {
      // The specifier is settled; read again as a loose literal, a destructured `fs` would count whole.
      node.arguments.slice(1).forEach(visit);
      return;
    }
    if (ts.isStringLiteralLike(node)) {
      nameModule(node.text);
      if (FS_MODULE.test(node.text)) takeFs(null);
    }
    if (ts.isNewExpression(node)) {
      const made = unwrap(node.expression);
      const isWorker = ts.isIdentifier(made)
        ? made.text === "Worker"
        : isAccess(made) && memberOf(made) === "Worker" && originOf(made.expression) === "globalThis";
      if (isWorker) starts.add("new Worker");
    }
    if (isAccess(node)) visitAccess(node);
    if (ts.isObjectBindingPattern(node) || (ts.isObjectLiteralExpression(node) && isAssignmentPattern(node))) visitPattern(node);
    if (!isWrapper(node) && originOf(node) === "Bun" && !(ts.isIdentifier(node) && !isReference(node)) && !isTakenInSight(node)) {
      takeBun(null);
    }
    if (!isWrapper(node) && originOf(node) === "globalThis" && !isTakenInSight(node)) {
      if (!ts.isIdentifier(node) || (isReference(node) && !ownNames.has(node.text))) takeGlobal();
    }
    visitLoader(node);
    ts.forEachChild(node, visit);
  };
  visit(source);

  const sorted = (facts: Set<string>): string[] => [...facts].sort(byText);
  return {
    file,
    imports: [...imports.values()].sort((a, b) => byText(a.specifier, b.specifier) || Number(a.typeOnly) - Number(b.typeOnly)),
    starts: sorted(starts),
    signals: sorted(signals),
    writes: sorted(writes),
    unreadable: sorted(unreadable),
  };
}

/**
 * Every module under `folders` that is not a test, sorted by file. A folder
 * that is not there throws: a guard over no modules would pass.
 */
export function findModules(root: string, folders: string[]): Module[] {
  const files = new Set<string>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(posix.join(root, folder), { withFileTypes: true })) {
      const path = posix.join(folder, entry.name);
      // A symlink is neither a directory nor a file here, so none is followed.
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "dist" && !entry.name.startsWith(".")) walk(path);
      } else if (entry.isFile() && EXTENSIONS.includes(posix.extname(entry.name)) && !entry.name.includes(".test.")) {
        files.add(path);
      }
    }
  };
  folders.forEach(walk);
  return [...files].sort(byText).map((file) => readModule(file, readFileSync(posix.join(root, file), "utf8"), root));
}

/** The path a specifier stands for, relative to the root and before any extension is tried; null for a package or a builtin. */
function pathOf(root: string, from: string, specifier: string): string | null {
  if (/^\.\.?(?:\/|$)/.test(specifier)) return posix.join(posix.dirname(from), specifier);
  if (specifier.startsWith("@/")) {
    // The two `paths` aliases of dashboard/ui/tsconfig.json and dashboard/site/tsconfig.json.
    if (from.startsWith("dashboard/site/")) return posix.join("dashboard/site/src", specifier.slice(2));
    if (from.startsWith("dashboard/")) return posix.join("dashboard/ui", specifier.slice(2));
  }
  return isAbsolute(specifier) ? relative(root, specifier).split(sep).join("/") : null;
}

/**
 * The file `specifier` names in the module `from`, relative to the root; null
 * for a package or a builtin. One that names no file comes back as written: an
 * import must not drop out of a rule because its file was not found.
 */
export function resolveImport(root: string, from: string, specifier: string): string | null {
  const path = pathOf(root, from, specifier.replace(/\?.*$/s, ""));
  if (path === null) return null;
  const extension = posix.extname(path);
  const stem = path.slice(0, path.length - extension.length);
  const candidates = [
    path,
    ...EXTENSIONS.map((tried) => path + tried),
    ...EXTENSIONS.map((tried) => posix.join(path, `index${tried}`)),
    ...(COMPILED_FROM[extension] ?? []).map((tried) => stem + tried),
  ];
  const isFile = (candidate: string): boolean =>
    statSync(posix.join(root, candidate), { throwIfNoEntry: false })?.isFile() ?? false;
  const found = candidates.find(isFile);
  if (found === undefined) return path;
  // By its real path: a link inside the dashboard to a harness file is that harness file.
  return relative(realpathSync.native(root), realpathSync.native(posix.join(root, found))).split(sep).join("/");
}
