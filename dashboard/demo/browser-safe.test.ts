/**
 * The demo runs in the visitor's browser (#99), so nothing the router reaches
 * may need Node or Bun. This walks the router's import graph as a bundler
 * would see it — type-only imports erased by the TypeScript transpiler — and
 * names the chain of files that reaches any Node or Bun module, or any file
 * outside `dashboard/` (house rule 3: the dashboard imports no ralph code).
 *
 * It reads files only, so it spawns nothing and needs no `subprocessSuite`.
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const BUILTINS = new Set(builtinModules);

/** A relative specifier's file: the extension a TS import may leave off, or a folder's index. */
function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

/** What survives transpiling: type-only imports and specifiers are gone, as in the browser bundle. */
function valueImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  }).outputText;
  return ts.preProcessFile(output, true, true).importedFiles.map((entry) => entry.fileName);
}

const isServerOnly = (specifier: string): boolean =>
  specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:") || BUILTINS.has(specifier);

interface Walk {
  /** Every file reached, relative to the repository root. */
  files: Set<string>;
  /** Each server-only import, as the chain of files that reached it. */
  offences: string[];
}

function walk(entry: string): Walk {
  const files = new Set<string>();
  const offences: string[] = [];
  const visit = (file: string, chain: string[]): void => {
    const name = relative(ROOT, file);
    if (files.has(name)) return;
    files.add(name);
    const here = [...chain, name];
    for (const specifier of valueImports(file)) {
      if (specifier.startsWith(".")) {
        const target = resolveRelative(file, specifier);
        if (target === null) offences.push(`${here.join(" -> ")} -> ${specifier} (unresolved)`);
        // House rule 3: the dashboard never imports ralph TypeScript from outside it.
        else if (!relative(ROOT, target).startsWith(`dashboard/`)) offences.push(`${here.join(" -> ")} -> ${relative(ROOT, target)} (outside dashboard/)`);
        else visit(target, here);
      } else if (isServerOnly(specifier)) {
        offences.push(`${here.join(" -> ")} -> ${specifier}`);
      }
    }
  };
  visit(resolve(ROOT, entry), []);
  return { files, offences };
}

describe("the demo router is browser-safe", () => {
  it("reaches no Node or Bun module through its imports", () => {
    const { files, offences } = walk("dashboard/demo/router.ts");
    expect(offences).toEqual([]);
    // Proof the walk followed the imports rather than stopping at the entry.
    expect(files).toContain("dashboard/aggregate.ts");
    expect(files).toContain("dashboard/demo/world.ts");
  });

  it("flags a file outside the dashboard", () => {
    const { offences } = walk("dashboard/preview.ts");
    expect(offences.some((offence) => offence.includes("(outside dashboard/)"))).toBe(true);
  });

  it("keeps the ci-health fold the demo shares with the server browser-safe", () => {
    expect(walk("dashboard/ci-health-fold.ts").offences).toEqual([]);
  });

  it("flags a file known to need Node", () => {
    const { offences } = walk("dashboard/ci-health.ts");
    expect(offences.some((offence) => offence.startsWith("dashboard/ci-health.ts -> node:"))).toBe(true);
  });
});
