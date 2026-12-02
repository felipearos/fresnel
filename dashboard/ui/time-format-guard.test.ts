/// <reference types="node" />
// The UI tsconfig carries no Node types; this test alone reads files from disk.
/**
 * The guard for #135: every absolute time the dashboard shows goes through the
 * shared formatter (`time-format.ts`, bound to the global Time zone setting),
 * so no UI code may format a time on its own and quietly fall back to the
 * browser's zone. Syntax alone cannot tell a Date receiver from a number, so
 * `toLocaleString` is banned outright; number formatting uses
 * `Intl.NumberFormat` instead.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI_DIR = fileURLToPath(new URL(".", import.meta.url));
const DASHBOARD_DIR = join(UI_DIR, "..");
const ROOTS = [UI_DIR, join(DASHBOARD_DIR, "demo")];

// Files allowed to format absolute times, relative to dashboard/ui.
const ALLOWED = new Map<string, string>([
  // The shared formatter itself: the one place a time meets the global zone.
  ["time-format.ts", "the shared formatter"],
  // The intake page shows the reporters' Chile clock on purpose, whatever
  // the global zone says.
  ["chile-time.ts", "the intake's Chile clock"],
  // The Time zone setting validates a zone name and draws the picker's clock
  // in the zone being picked, before it becomes the global one.
  ["host-settings-model.ts", "the Time zone setting's own validation and picker clock"],
]);

const FORBIDDEN = [
  /\btoLocaleString\(/,
  /\btoLocaleDateString\(/,
  /\btoLocaleTimeString\(/,
  /\bIntl\.DateTimeFormat\b/,
  /\bnew\s+DateTimeFormat\b/,
  // A hand-cut ISO stamp ("2026-11-04T15:00" → "2026-11-04 15:00") shows UTC
  // as if it were the reader's time, whatever the global zone says.
  /\.replace\(\s*["'`]T["'`]\s*,\s*["'`] ["'`]\s*\)/,
  /\.slice\(\s*0\s*,\s*16\s*\)/,
];

// Files allowed to import the Chile clock, relative to dashboard/ui: the
// intake page alone, whose reporters work on Chile's clock. Any other page
// that borrowed it would show Chile time under a global Time zone setting
// that says otherwise (the Settings page did, #135).
const CHILE_CLOCK_USERS = new Set(["intake.tsx", "intake-model.ts", "intake-trail.ts"]);

// An import, re-export or dynamic import whose path ends in chile-time.
const CHILE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`][^"'`]*\bchile-time(?:\.tsx?)?["'`]/;

/**
 * Blanks comments, keeping line numbers. Over-stripping (a `//` or `/*` inside
 * a string) can only hide an offence, never invent one; a `//` after a colon is
 * kept so a URL in a string does not swallow the rest of its line.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function offences(source: string): Array<{ line: number; text: string }> {
  const original = source.split("\n");
  return stripComments(source)
    .split("\n")
    .flatMap((line, index) =>
      FORBIDDEN.some((pattern) => pattern.test(line)) ? [{ line: index + 1, text: original[index]!.trim() }] : [],
    );
}

function chileImports(source: string): Array<{ line: number; text: string }> {
  const original = source.split("\n");
  return stripComments(source)
    .split("\n")
    .flatMap((line, index) => (CHILE_IMPORT.test(line) ? [{ line: index + 1, text: original[index]!.trim() }] : []));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

describe("time-format guard", () => {
  it("flags a time formatted in code and ignores one in a comment", () => {
    expect(offences("const s = new Date(x).toLocaleString();")).toEqual([
      { line: 1, text: "const s = new Date(x).toLocaleString();" },
    ]);
    expect(offences("// new Date(x).toLocaleString()")).toEqual([]);
    expect(offences("/**\n * new Date(x).toLocaleDateString()\n */\nconst f = new Intl.DateTimeFormat();")).toEqual([
      { line: 4, text: "const f = new Intl.DateTimeFormat();" },
    ]);
    expect(offences('const url = "https://example.org"; d.toLocaleTimeString();')).toHaveLength(1);
  });

  it("flags a hand-cut ISO stamp", () => {
    expect(offences('const s = run.startedAt.slice(0, 16).replace("T", " ");')).toHaveLength(1);
    expect(offences("const s = at.replace('T', ' ');")).toHaveLength(1);
    expect(offences("const s = at.slice(0,16);")).toHaveLength(1);
    expect(offences("const sha = commit.slice(0, 7);")).toEqual([]);
    expect(offences('// at.slice(0, 16).replace("T", " ")')).toEqual([]);
  });

  it("flags an import of the Chile clock in any form", () => {
    expect(chileImports('import { chileDateTime } from "./chile-time";')).toEqual([
      { line: 1, text: 'import { chileDateTime } from "./chile-time";' },
    ]);
    expect(chileImports("import { chileDate } from '../ui/chile-time.ts';")).toHaveLength(1);
    expect(chileImports('export { CHILE_TIME_LABEL } from "./chile-time";')).toHaveLength(1);
    expect(chileImports('const m = await import("./chile-time");')).toHaveLength(1);
    expect(chileImports('import "./chile-time";')).toHaveLength(1);
    expect(chileImports('import { timeFormat } from "./time-format";')).toEqual([]);
    expect(chileImports('// import { chileDate } from "./chile-time";')).toEqual([]);
  });

  it("finds the UI sources and every allowlisted file", () => {
    const files = ROOTS.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(50);
    for (const name of ALLOWED.keys()) expect(existsSync(join(UI_DIR, name)), name).toBe(true);
    for (const name of CHILE_CLOCK_USERS) expect(existsSync(join(UI_DIR, name)), name).toBe(true);
  });

  it("formats absolute times only in the shared formatter and the intake's Chile clock", () => {
    const found = ROOTS.flatMap(sourceFiles)
      .filter((path) => !ALLOWED.has(relative(UI_DIR, path)))
      .flatMap((path) =>
        offences(readFileSync(path, "utf8")).map(
          ({ line, text }) => `${relative(DASHBOARD_DIR, path)}:${line}: ${text}`,
        ),
      );
    expect(
      found,
      `Format absolute times with useTimeFormat() / timeFormat() from dashboard/ui/time-format.ts:\n${found.join("\n")}`,
    ).toEqual([]);
  });

  it("imports the Chile clock only from the intake page", () => {
    const found = ROOTS.flatMap(sourceFiles)
      .filter((path) => !CHILE_CLOCK_USERS.has(relative(UI_DIR, path)))
      .flatMap((path) =>
        chileImports(readFileSync(path, "utf8")).map(({ line, text }) => `${relative(DASHBOARD_DIR, path)}:${line}: ${text}`),
      );
    expect(found, `Only the intake page reads chile-time.ts; format with useTimeFormat() instead:\n${found.join("\n")}`).toEqual([]);
  });
});
