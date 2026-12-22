/// <reference types="node" />
// The UI tsconfig carries no Node types; the source guard reads files from disk.
/**
 * `copyText` and the guard for #620: every copy button goes through it, so
 * none can throw, or stay silent, where the clipboard is missing or refuses.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copy-text";

const UI_DIR = fileURLToPath(new URL(".", import.meta.url));

// Whitespace and line breaks are allowed wherever JavaScript allows them, so
// splitting the access over lines cannot slip past the guard.
const CLIPBOARD = [
  /\bnavigator\s*(?:\?\s*\.|!?\s*\.)\s*clipboard\b/,
  /\bnavigator\s*(?:\?\s*\.\s*)?\[\s*["'`]clipboard["'`]\s*\]/,
  /\{[^{}]*\bclipboard\b[^{}]*\}\s*=\s*(?:(?:window|globalThis)\s*\.\s*)?navigator\b/,
];

/**
 * Drops comments. A `//` after a colon is kept, so a URL in a string does not
 * swallow the rest of its line.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function namesClipboard(source: string): boolean {
  const code = stripComments(source);
  return CLIPBOARD.some((pattern) => pattern.test(code));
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

describe("copyText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hands the exact text over and says it was copied", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const text = "  first line\n\tsecond “line” \n";
    await expect(copyText(text)).resolves.toBe(true);
    expect(writeText.mock.calls).toEqual([[text]]);
  });

  it("says no when the browser refuses", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) } });
    await expect(copyText("x")).resolves.toBe(false);
  });

  it("says no when the write throws before it returns a promise", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: () => {
          throw new Error("blocked");
        },
      },
    });
    await expect(copyText("x")).resolves.toBe(false);
  });

  it("says no when the page has no clipboard", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyText("x")).resolves.toBe(false);
  });
});

describe("clipboard guard", () => {
  it("flags the clipboard API however it is reached, and ignores a comment", () => {
    expect(namesClipboard("navigator.clipboard.writeText(text);")).toBe(true);
    expect(namesClipboard("void navigator?.clipboard?.writeText(text);")).toBe(true);
    expect(namesClipboard("window.navigator\n  .clipboard\n  .writeText(text);")).toBe(true);
    expect(namesClipboard('navigator["clipboard"].writeText(text);')).toBe(true);
    expect(namesClipboard("const { clipboard } = navigator;")).toBe(true);
    expect(namesClipboard("const {\n  clipboard: board,\n  language,\n} = window.navigator;")).toBe(true);
    expect(namesClipboard("// navigator.clipboard")).toBe(false);
    expect(namesClipboard("/**\n * navigator.clipboard\n */\nconst a = 1;")).toBe(false);
    expect(namesClipboard("const { language } = navigator;")).toBe(false);
    expect(namesClipboard("const { clipboard } = icons;")).toBe(false);
  });

  it("finds the clipboard API in copy-text.ts alone", () => {
    const files = sourceFiles(UI_DIR);
    expect(files.length).toBeGreaterThan(50);
    const found = files.filter((path) => namesClipboard(readFileSync(path, "utf8"))).map((path) => relative(UI_DIR, path));
    expect(found, "Copy with copyText() from dashboard/ui/copy-text.ts").toEqual(["copy-text.ts"]);
  });
});
