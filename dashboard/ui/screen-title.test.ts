// @vitest-environment node
/// <reference types="node" />
// The UI tsconfig carries no Node types; the guard below reads source files from disk.
/**
 * The browser title of every screen (#618), and the guard that keeps it set in
 * one place: a page that wrote `document.title` on its own would leave its
 * title behind on the next page, or race the one `App` sets.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import type { Screen } from "./route-tree";
import { documentTitle, INTAKE_NOT_FOUND_TITLE, screenTitle } from "./screen-title";
import { PROJECT_SECTIONS } from "./settings-sections";

const UI_DIR = fileURLToPath(new URL(".", import.meta.url));

/** One row per kind of screen, typed so a new kind fails to compile until it has one. */
const TITLES: { [Page in Screen["page"]]: { screen: Extract<Screen, { page: Page }> | { page: Page }; header: string; tab: string } } = {
  agents: { screen: { page: "agents" }, header: "Agents", tab: "Agents · acme · Ralph dashboard" },
  project: { screen: { page: "project" }, header: "Project", tab: "Project · acme · Ralph dashboard" },
  notifications: { screen: { page: "notifications" }, header: "Notifications", tab: "Notifications · acme · Ralph dashboard" },
  usage: { screen: { page: "usage" }, header: "Usage", tab: "Usage · acme · Ralph dashboard" },
  backlog: { screen: { page: "backlog" }, header: "Backlog", tab: "Backlog · acme · Ralph dashboard" },
  ci: { screen: { page: "ci" }, header: "CI health", tab: "CI health · acme · Ralph dashboard" },
  learnings: { screen: { page: "learnings" }, header: "Learnings", tab: "Learnings · acme · Ralph dashboard" },
  evals: { screen: { page: "evals" }, header: "Evals", tab: "Evals · acme · Ralph dashboard" },
  ownership: { screen: { page: "ownership" }, header: "Ownership", tab: "Ownership · acme · Ralph dashboard" },
  reconciliation: { screen: { page: "reconciliation" }, header: "Reconciliation", tab: "Reconciliation · acme · Ralph dashboard" },
  labels: { screen: { page: "labels" }, header: "Labels", tab: "Labels · acme · Ralph dashboard" },
  loop: { screen: { page: "loop", name: "rafa" }, header: "rafa", tab: "rafa · acme · Ralph dashboard" },
  states: { screen: { page: "states" }, header: "States", tab: "States · acme · Ralph dashboard" },
  settings: { screen: { page: "settings", section: "danger" }, header: "Settings", tab: "Danger zone · acme · Ralph dashboard" },
  "host-settings": {
    screen: { page: "host-settings", section: "accounts" },
    header: "Settings",
    tab: "Claude accounts · Factory settings · Ralph dashboard",
  },
  factory: { screen: { page: "factory" }, header: "All projects", tab: "All projects · Ralph dashboard" },
  landing: { screen: { page: "landing" }, header: "Open a project", tab: "Open a project · Ralph dashboard" },
  intake: { screen: { page: "intake" }, header: "Intake de reportes", tab: "Intake de reportes" },
};

describe("screen titles", () => {
  it.each(Object.values(TITLES))("titles $screen.page in the header and in the tab", ({ screen, header, tab }) => {
    expect(screenTitle(screen as Screen)).toBe(header);
    expect(documentTitle(screen as Screen, "acme")).toBe(tab);
  });

  it("tells two projects' same page apart", () => {
    expect(documentTitle({ page: "backlog" }, "acme")).not.toBe(documentTitle({ page: "backlog" }, "example"));
  });

  it("gives no two screens of a project the same title, its settings sections included", () => {
    const sections = PROJECT_SECTIONS.map(({ id }) => documentTitle({ page: "settings", section: id }, "acme"));
    const others = Object.values(TITLES)
      .filter(({ screen }) => screen.page !== "settings")
      .map(({ tab }) => tab);
    const all = [...others, ...sections];
    expect(all.filter((title, index) => all.indexOf(title) !== index)).toEqual([]);
    expect(sections).toContain("Agents settings · acme · Ralph dashboard");
  });

  it("leaves the project out while none is known", () => {
    expect(documentTitle({ page: "backlog" }, null)).toBe("Backlog · Ralph dashboard");
    expect(documentTitle({ page: "loop", name: "rafa" }, null)).toBe("rafa · Ralph dashboard");
    expect(documentTitle({ page: "settings", section: "gates" }, null)).toBe("Gates · Ralph dashboard");
  });

  it("titles an unknown settings section as General, the page it opens", () => {
    expect(documentTitle({ page: "settings", section: "nope" }, "acme")).toBe("General · acme · Ralph dashboard");
    expect(documentTitle({ page: "host-settings", section: "nope" }, null)).toBe("General · Factory settings · Ralph dashboard");
  });

  it("names the intake deployment's not-found page", () => {
    expect(INTAKE_NOT_FOUND_TITLE).toBe("Página no encontrada");
  });
});

/** Whether an expression is the page's `document`, bare or off the global object. */
function isDocument(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return node.text === "document";
  return ts.isPropertyAccessExpression(node) && node.name.text === "document";
}

/** The lines that assign `document.title`, through the parser, so a comment or a string is not one. */
function titleWrites(name: string, source: string): number[] {
  // Parsing every UI file takes seconds on a loaded host; one that never says `document` cannot write its title.
  if (!source.includes("document")) return [];
  const kind = name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);
  const found: number[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "title" &&
      isDocument(node.left.expression)
    ) {
      found.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("document.title guard", () => {
  it("finds an assignment, and not a read, a comment or another title", () => {
    expect(titleWrites("a.ts", 'const a = 1;\ndocument.title = "x";')).toEqual([2]);
    expect(titleWrites("a.ts", 'window.document.title = "x";')).toEqual([1]);
    expect(titleWrites("a.ts", '// document.title = "x";\nconst a = document.title === "x";\ncard.title = "x";')).toEqual([]);
  });

  it("sets the browser title once, in app.tsx", () => {
    const files = sourceFiles(UI_DIR);
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((path) => titleWrites(path, readFileSync(path, "utf8")).map(() => relative(UI_DIR, path)));
    expect(found, "Give the screen its title in ui/screen-title.ts; only App sets document.title (#618)").toEqual(["app.tsx"]);
  });
});
