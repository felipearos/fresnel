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
  // A sleep's wake time (#133): turns a wall-clock time in the global zone
  // into an instant and back, which the shared formatter does not do.
  ["wake-time.ts", "the wake time's zone arithmetic, always in the zone it is handed"],
]);

// Whitespace and line breaks are allowed wherever JavaScript allows them, so
// splitting a call over lines cannot slip past the guard.
const FORBIDDEN = [
  /\btoLocaleString\s*\(/g,
  /\btoLocaleDateString\s*\(/g,
  /\btoLocaleTimeString\s*\(/g,
  /\bIntl\s*\.\s*DateTimeFormat\b/g,
  /\bnew\s+DateTimeFormat\b/g,
  // A hand-cut ISO stamp ("2026-11-04T15:00" → "2026-11-04 15:00") shows UTC
  // as if it were the reader's time, whatever the global zone says.
  /\.\s*replace\s*\(\s*["'`]T["'`]\s*,\s*["'`] ["'`]\s*\)/g,
  /\.\s*slice\s*\(\s*0\s*,\s*16\s*\)/g,
  // An ISO stamp cut to its first ten characters shows the UTC date as the
  // reader's date: past midnight UTC it reads as tomorrow in the Americas. A
  // day key or a YYYY-MM-DD validation is fine and says so with UTC_DAY_OPT_OUT.
  /\.\s*slice\s*\(\s*0\s*,\s*10\s*\)/g,
];

// The marker comment a legitimate UTC day cut carries on its own line. Read
// from the original line, since comments are stripped before matching. It is
// valid only for a value no one reads as a date: a day key, a calendar shift
// on UTC midnight, or a YYYY-MM-DD validation, so it must name which. Never
// for rendered text: a date a person reads goes through the shared formatter.
const UTC_DAY_OPT_OUT = /\btime-format: utc-day (?:key|shift|validation)\b/;
const UTC_DAY_CUT = FORBIDDEN[FORBIDDEN.length - 1]!;

// The marker a sixteen-character cut of something that is not a time (a hash,
// an id) carries on its own line: syntax cannot tell `sha.slice(0, 16)` from a
// hand-cut ISO stamp. It excuses that cut alone, never a locale call.
const NOT_A_TIME_OPT_OUT = /\btime-format: not-a-time\b/;
const MINUTE_CUT = FORBIDDEN[FORBIDDEN.length - 2]!;

// Files allowed to import the Chile clock, relative to dashboard/ui: the
// intake page alone, whose reporters work on Chile's clock. Any other page
// that borrowed it would show Chile time under a global Time zone setting
// that says otherwise (the Settings page did, #135).
const CHILE_CLOCK_USERS = new Set(["intake.tsx", "intake-metrics-model.ts", "intake-model.ts", "intake-trail.ts"]);

// An import, re-export or dynamic import whose path ends in chile-time, with
// or without an extension (".js" is how ESM spells a ".ts" source).
const CHILE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`][^"'`]*\bchile-time(?:\.[cm]?[jt]sx?)?["'`]/g;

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

type Hit = { line: number; text: string };

/**
 * The lines where a pattern's match starts, matched against the whole
 * comment-stripped source so a call split over lines is still caught. One hit
 * per line, however many matches start on it. `keep` filters a match by its
 * line, for the opt-out marker.
 */
function hits(source: string, patterns: RegExp[], keep: (pattern: RegExp, original: string) => boolean = () => true): Hit[] {
  const original = source.split("\n");
  const stripped = stripComments(source);
  const lines = new Set<number>();
  for (const pattern of patterns) {
    for (const match of stripped.matchAll(pattern)) {
      const index = stripped.slice(0, match.index).split("\n").length - 1;
      if (keep(pattern, original[index]!)) lines.add(index);
    }
  }
  return [...lines].sort((a, b) => a - b).map((index) => ({ line: index + 1, text: original[index]!.trim() }));
}

function offences(source: string): Hit[] {
  return hits(source, FORBIDDEN, (pattern, line) => {
    if (pattern === UTC_DAY_CUT) return !UTC_DAY_OPT_OUT.test(line);
    if (pattern === MINUTE_CUT) return !NOT_A_TIME_OPT_OUT.test(line);
    return true;
  });
}

function chileImports(source: string): Hit[] {
  return hits(source, [CHILE_IMPORT]);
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
    expect(offences("const h = sha.slice(0, 16); // time-format: not-a-time — a hash")).toEqual([]);
    expect(offences("const d = at.slice(0, 10); // time-format: not-a-time")).toHaveLength(1);
    expect(offences("new Date(x).toLocaleString(); // time-format: not-a-time")).toHaveLength(1);
  });

  it("flags a call split over lines, on the line where it starts", () => {
    expect(offences("const a = 1;\nconst s = d.toLocaleString\n();")).toEqual([
      { line: 2, text: "const s = d.toLocaleString" },
    ]);
    expect(offences("const f = new Intl\n  .DateTimeFormat();")).toEqual([{ line: 1, text: "const f = new Intl" }]);
    expect(offences("const s = at\n  .slice(0, 16);")).toEqual([{ line: 2, text: ".slice(0, 16);" }]);
    expect(offences("/* d.toLocaleString\n() */\nconst x = 1;")).toEqual([]);
    expect(offences("d.toLocaleString(); d.toLocaleDateString();")).toHaveLength(1);
  });

  it("flags the UTC day cut unless its line opts out", () => {
    expect(offences("const day = at.slice(0, 10);")).toEqual([{ line: 1, text: "const day = at.slice(0, 10);" }]);
    expect(offences("const day = at.slice( 0 ,10 );")).toHaveLength(1);
    expect(offences("const day = at.slice(0, 10); // time-format: utc-day key — the ledger's day key")).toEqual([]);
    expect(offences("const ok = d.toISOString().slice(0, 10) === s; // time-format: utc-day validation")).toEqual([]);
    expect(offences("return d.toISOString().slice(0, 10); // time-format: utc-day shift")).toEqual([]);
    // A marker that names no use, or a display use, excuses nothing.
    expect(offences("const day = at.slice(0, 10); // time-format: utc-day")).toHaveLength(1);
    expect(offences("<td>{run.startedAt.slice(0, 10)}</td> {/* time-format: utc-day display */}")).toHaveLength(1);
    // The marker excuses only the day cut, not another offence on its line.
    expect(offences("const s = d.toLocaleString(); // time-format: utc-day key")).toHaveLength(1);
    expect(offences("const sha = commit.slice(0, 7);")).toEqual([]);
  });

  it("flags an import of the Chile clock in any form", () => {
    expect(chileImports('import { chileDateTime } from "./chile-time";')).toEqual([
      { line: 1, text: 'import { chileDateTime } from "./chile-time";' },
    ]);
    expect(chileImports("import { chileDate } from '../ui/chile-time.ts';")).toHaveLength(1);
    expect(chileImports('export { CHILE_TIME_LABEL } from "./chile-time";')).toHaveLength(1);
    expect(chileImports('const m = await import("./chile-time");')).toHaveLength(1);
    expect(chileImports('import "./chile-time";')).toHaveLength(1);
    expect(chileImports('import { chileDateTime } from "./chile-time.js";')).toHaveLength(1);
    expect(chileImports("import { chileDate } from '../ui/chile-time.tsx';")).toHaveLength(1);
    expect(chileImports('import { timeFormat } from "./time-format";')).toEqual([]);
    expect(chileImports('// import { chileDate } from "./chile-time";')).toEqual([]);
    expect(chileImports('const a = 1;\nimport { x }\n  from\n  "./chile-time";')).toEqual([{ line: 3, text: "from" }]);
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
