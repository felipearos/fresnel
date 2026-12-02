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
];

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

  it("finds the UI sources and every allowlisted file", () => {
    const files = ROOTS.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(50);
    for (const name of ALLOWED.keys()) expect(existsSync(join(UI_DIR, name)), name).toBe(true);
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
});
